//! Read-only path selection. Never race writes: a slow POST could have
//! reached the other device already, even after we dropped its response.
use super::*;
use futures_util::stream::{FuturesUnordered, StreamExt};
use std::future::Future;

pub(super) type Connection = (Value, Remote, VersionAnswer);

/// Give the preferred path a short lead. On immediate failure, start the
/// alternatives immediately. Dropping the queue cancels all losing GETs.
async fn race<T, F>(paths: Vec<F>) -> Result<T, SyncError>
where
    F: Future<Output = Result<T, SyncError>>,
{
    let mut paths = paths.into_iter();
    let mut error = SyncError::offline("No address to reach this device at");
    let Some(first) = paths.next() else { return Err(error) };
    let mut queue = FuturesUnordered::new();
    queue.push(first);
    if paths.len() > 0 {
        tokio::select! {
            Some(result) = queue.next() => match result {
                Ok(value) => return Ok(value),
                Err(e) => error = e,
            },
            _ = tokio::time::sleep(HEAD_START) => {}
        }
        queue.extend(paths);
    }
    while let Some(result) = queue.next().await {
        match result {
            Ok(value) => return Ok(value),
            // Keep an authentication or protocol error in preference to
            // the inevitable timeout of a disused secondary address.
            Err(e) if error.offline => error = e,
            Err(_) => {}
        }
    }
    Err(error)
}

/// Priority rank for direct LAN vs virtual-bridge vs overlay/WAN URLs:
/// 0 = 127.x / 192.168.x / 10.x (typical home/office Wi-Fi & Ethernet)
/// 1 = 172.16-31.x (LAN or Docker/WSL virtual bridges)
/// 2 = Tailscale / WAN / HTTPS relays
fn lan_url_rank(url: &str) -> u8 {
    let Ok(parsed) = reqwest::Url::parse(url) else { return 2 };
    let Some(host) = parsed.host_str() else { return 2 };
    let Ok(ip) = host.parse::<std::net::Ipv4Addr>() else { return 2 };
    let [a, b, _, _] = ip.octets();
    if a == 127 || a == 10 || (a == 192 && b == 168) {
        0
    } else if a == 172 && (16..=31).contains(&b) {
        1
    } else {
        2
    }
}

fn prioritize_lan_urls(known: &[String]) -> Vec<String> {
    let mut ranked: Vec<(u8, usize, String)> = known
        .iter()
        .enumerate()
        .map(|(i, u)| (lan_url_rank(u), i, u.clone()))
        .collect();
    ranked.sort_by_key(|(rank, idx, _)| (*rank, *idx));
    ranked.into_iter().map(|(_, _, u)| u).collect()
}

fn prefer_verified_lan(paths: &mut [String], verified: &str) {
    // A working 172.16/12 Wi-Fi address should not wait behind a dead
    // 192.168/16 or Docker interface on every pass.
    if lan_url_rank(verified) < 2 {
        if let Some(i) = paths.iter().position(|url| url == verified) {
            paths[..=i].rotate_right(1);
        }
    }
}

impl Sync {
    pub(super) fn warm_path(&self, id: &str, url: &str) -> bool {
        let ttl = if url.starts_with("https://") { Duration::from_secs(60) } else { Duration::from_secs(45) };
        self.vol.lock_or_recover().verified.get(id)
            .is_some_and(|(u, at)| u == url && at.elapsed() < ttl)
    }

    pub(super) async fn connect(&self, peer: &Value) -> Result<Connection, SyncError> {
        let known = urls_of(peer);
        let mut ordered = prioritize_lan_urls(&known);
        let id = peer.get("id").as_str().unwrap_or("");
        if let Some(warm) = ordered.iter().find(|url| self.warm_path(id, url)).cloned() {
            prefer_verified_lan(&mut ordered, &warm);
        }
        let checks = ordered.iter().map(|url| {
            let remote = self.remote_for(peer, url);
            // Reuse verified identity on warm LAN paths (45s) and HTTPS (60s);
            // invalidated immediately on any transport error or watch disconnect.
            let verified = self.warm_path(id, url);
            async move {
                if !verified { remote.identify(id).await?; }
                match remote.version(PROBE_TIMEOUT).await {
                    Ok(answer) => Ok((remote, answer, verified)),
                    Err(e) if verified && !e.offline => {
                        // A warm LAN IP can be reassigned within the lease window.
                        // Re-verify identity so another device's 401/404 does not
                        // shadow alternate known URLs or LAN rediscovery.
                        remote.identify(id).await?;
                        Err(e)
                    }
                    Err(e) => Err(e),
                }
            }
        }).collect();
        let (remote, answer, reused) = match race(checks).await {
            Ok(value) => value,
            Err(e) => {
                self.vol.lock_or_recover().verified.remove(id);
                return Err(e);
            }
        };
        let url = &remote.url;
        // Only a real identity check renews the lease. Repeated data traffic
        // must not keep an old LAN address verified forever.
        if !reused {
            self.vol.lock_or_recover().verified.insert(id.to_string(), (url.clone(), Instant::now()));
        }
        let mut all = vec![Value::from(url.as_str())];
        all.extend(str_vals(&known));
        all.extend(str_vals(&answer.addresses));
        let urls = unique(all);
        let mut reached = peer.clone();
        if peer.get("url").as_str() != Some(url.as_str()) || urls != known {
            reached.set("url", Value::from(url.as_str()));
            reached.set("urls", Value::from(str_vals(&urls)));
            let r2 = reached.clone();
            self.blocking(move |s| s.update_peer(&r2)).await;
            if peer.get("url").as_str() != Some(url.as_str()) {
                log::info!("[Sync] {} answered at {url}", passes::peer_label(peer));
            }
        }
        Ok((reached, remote, answer))
    }

    /// Read-only reachability check across every known address of a paired
    /// peer. Always verifies device identity via pre-auth `/api/sync/hello`
    /// before sending the pairing token to `/api/sync/version?revision=1`.
    pub(super) async fn probe_peer_paths(&self, peer: &Value, timeout: Duration) -> Result<String, SyncError> {
        let id = peer.get("id").as_str().unwrap_or("");
        let known = urls_of(peer);
        let ordered = prioritize_lan_urls(&known);
        let checks = ordered
            .iter()
            .map(|url| {
                let remote = self.remote_for(peer, url);
                let expected = id.to_string();
                let url_owned = url.clone();
                async move {
                    let check = async {
                        remote.identify(&expected).await?;
                        remote.revision().await?;
                        Ok::<_, SyncError>(url_owned)
                    };
                    match tokio::time::timeout(timeout, check).await {
                        Ok(res) => res,
                        Err(_) => Err(SyncError::offline("The operation was aborted due to timeout")),
                    }
                }
            })
            .collect();
        race(checks).await
    }

    /// Record a freshly identity-verified URL for an existing pairing without
    /// resurrecting a removed peer or overwriting a newer pairing token.
    pub(super) async fn promote_verified_url(&self, peer: &Value, url: &str) -> bool {
        let id = peer.get("id").as_str().unwrap_or("").to_string();
        let expected_token = peer.get("token").as_str().unwrap_or("").to_string();
        if id.is_empty() || expected_token.is_empty() || !valid_address(url) {
            return false;
        }
        let id_check = id.clone();
        let current = self.blocking(move |s| s.get_peers().get(&id_check).clone()).await;
        if current.get("token").as_str() != Some(expected_token.as_str()) {
            return false;
        }
        self.vol.lock_or_recover().verified.insert(id.clone(), (url.to_string(), Instant::now()));
        let known = urls_of(&current);
        let mut all = vec![Value::from(url)];
        all.extend(str_vals(&known));
        let urls = unique(all);
        if current.get("url").as_str() != Some(url) || urls != known {
            let mut moved = current.clone();
            moved.set("url", Value::from(url));
            moved.set("urls", Value::from(str_vals(&urls)));
            let m2 = moved.clone();
            self.blocking(move |s| s.update_peer(&m2)).await;
            if current.get("url").as_str() != Some(url) {
                log::info!("[Sync] {} answered at {url}", passes::peer_label(&current));
            }
        }
        true
    }

    /// Activation and pause are small control messages. Prefer LAN and warm
    /// verified paths to skip unnecessary /hello roundtrips.
    pub(super) async fn signal_peer(&self, peer: &Value, body: Value) -> Result<Value, SyncError> {
        let id = peer.get("id").as_str().unwrap_or("");
        let paths = prioritize_lan_urls(&urls_of(peer));
        if let Some(warm_url) = paths.iter().find(|u| self.warm_path(id, u)) {
            let remote = self.remote_for(peer, warm_url);
            match remote.question(body.clone()).await {
                Ok(ans) => return Ok(ans),
                Err(_) => {
                    self.vol.lock_or_recover().verified.remove(id);
                }
            }
        }
        let checks = paths.iter().map(|url| {
            let remote = self.remote_for(peer, url);
            async move {
                remote.identify(id).await?;
                Ok(remote)
            }
        }).collect();
        let remote = race(checks).await?;
        self.vol.lock_or_recover().verified.insert(id.to_string(), (remote.url.clone(), Instant::now()));
        remote.question(body).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[tokio::test]
    async fn preferred_fast_path_sends_nothing_else() {
        let attempts = AtomicUsize::new(0);
        let calls = (0..8).map(|n| {
            let attempts = &attempts;
            async move { attempts.fetch_add(1, Ordering::SeqCst); Ok(n) }
        }).collect();
        assert_eq!(race(calls).await.unwrap(), 0);
        assert_eq!(attempts.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn offline_first_path_does_not_block_live_alternative() {
        let calls = (0..3).map(|n| async move {
            match n {
                0 => std::future::pending().await,
                1 => Err(SyncError::offline("offline")),
                _ => Ok(n),
            }
        }).collect();
        let result = tokio::time::timeout(Duration::from_secs(2), race(calls)).await.unwrap();
        assert_eq!(result.unwrap(), 2);
    }

    #[tokio::test]
    async fn report_auth_or_protocol_failure_even_if_alternate_is_offline() {
        let paths = (0..3).map(|n| async move {
            if n == 1 { Err::<(), _>(SyncError::coded("wrong protocol", "PROTOCOL_MISMATCH")) }
            else { Err(SyncError::offline("offline")) }
        }).collect();
        assert_eq!(race(paths).await.unwrap_err().code.as_deref(), Some("PROTOCOL_MISMATCH"));
    }

    #[test]
    fn a_verified_private_route_beats_a_dead_bridge_but_an_overlay_does_not() {
        let mut paths = vec!["http://192.168.1.1".to_owned(), "http://172.17.1.5".to_owned(), "https://100.70.1.4".to_owned()];
        prefer_verified_lan(&mut paths, "http://172.17.1.5");
        assert_eq!(paths[0], "http://172.17.1.5");
        prefer_verified_lan(&mut paths, "https://100.70.1.4");
        assert_eq!(paths[0], "http://172.17.1.5");
    }

    #[test]
    fn prioritizes_direct_lan_urls_ahead_of_overlay_relays() {
        let known = vec![
            "https://100.88.1.2:6137".to_string(),
            "http://192.168.0.25:6137".to_string(),
            "https://example.com".to_string(),
            "http://10.0.0.5:6137".to_string(),
        ];
        assert_eq!(
            prioritize_lan_urls(&known),
            vec![
                "http://192.168.0.25:6137".to_string(),
                "http://10.0.0.5:6137".to_string(),
                "https://100.88.1.2:6137".to_string(),
                "https://example.com".to_string(),
            ]
        );
    }
}
