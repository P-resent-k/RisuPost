//! Wi-Fi can disconnect a watch without producing a browser online event.
//! A save burst must not exhaust every offline strike before the link recovers.
use super::*;

const RETRY_DELAYS_MS: [u64; 4] = [550, 1550, 2900, 5000];

impl Sync {
    /// Only a previously established watch can arm a short retry window.
    /// Take over its slot so simultaneous failures share the same attempts.
    pub(super) fn retry_link(&self, id: &str, remote: Remote, watcher: Option<tokio::task::Id>) {
        let mut v = self.vol.lock_or_recover();
        let Some((url, token, task)) = v.watching.get(id) else {
            return;
        };
        if url != &remote.url
            || token != &remote.token
            || watcher.is_some_and(|w| w != task.id())
            || v.offline_halted
            || v.reconnecting.contains_key(id)
        {
            return;
        }
        if watcher.is_none() {
            task.abort();
        }
        v.watching.remove(id);
        v.verified.remove(id);
        if let Some(status) = v.status.get_mut(id) {
            if matches!(status.get("state").as_str(), Some("idle" | "standby")) {
                status.set("state", Value::from("offline"));
            }
        }
        let weak = self.weak.lock_or_recover().clone();
        let pid = id.to_owned();
        let task = tokio::spawn(async move {
            let mut reached = false;
            for delay in RETRY_DELAYS_MS {
                tokio::time::sleep(Duration::from_millis(delay)).await;
                {
                    let Some(s) = weak.upgrade() else { return };
                    if s.updating() || s.locked() || s.is_offline_halted() {
                        break;
                    }
                    let key = pid.clone();
                    let current = s
                        .blocking(move |s| {
                            if s.paused_since().is_some() {
                                return Value::Null;
                            }
                            s.get_peers().get(&key).clone()
                        })
                        .await;
                    if current.get("token").as_str() != Some(&remote.token)
                        || current.get("url").as_str() != Some(&remote.url)
                    {
                        break;
                    }
                }
                // The LAN address may now belong to another device. Check
                // identity first, then confirm the pairing is still valid.
                let check = async {
                    remote.identify(&pid).await?;
                    remote.revision().await
                };
                match tokio::time::timeout(Duration::from_secs(2), check).await {
                    Ok(Ok(_)) => {
                        reached = true;
                        break;
                    }
                    Ok(Err(e)) if !e.offline || e.code.as_deref() == Some("OTHER_DEVICE") => break,
                    _ => {}
                }
            }
            let Some(s) = weak.upgrade() else { return };
            let mut v = s.vol.lock_or_recover();
            if v.reconnecting
                .get(&pid)
                .is_some_and(|t| t.id() == tokio::task::id())
            {
                v.reconnecting.remove(&pid);
                if reached && !v.offline_halted {
                    // The remote revision can be unchanged after a local save.
                    s.pass_wake.notify_one();
                }
                drop(v);
                s.notify_ui();
            }
        });
        v.reconnecting.insert(id.to_owned(), task.abort_handle());
        drop(v);
        self.notify_ui();
    }
}
