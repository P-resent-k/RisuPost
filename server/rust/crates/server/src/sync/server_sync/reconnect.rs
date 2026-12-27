//! Wi-Fi can disconnect a watch without producing a browser online event.
//! A save burst must not exhaust every offline strike before the link recovers.
use super::*;

const RETRY_DELAYS_MS: [u64; 4] = [550, 1550, 2900, 5000];

/// A working /version endpoint doesn't mean a gateway will deliver a large
/// /apply. Keep the budget across fresh watches until the pass itself succeeds.
pub(super) struct Retry {
    started: Instant,
    pub attempt: usize,
    pub stopped: Option<Value>,
}

impl Retry {
    fn new() -> Self {
        Self { started: Instant::now(), attempt: 0, stopped: None }
    }

    fn next(&mut self) -> Option<u64> {
        let delay = RETRY_DELAYS_MS.get(self.attempt).copied()?;
        self.attempt += 1;
        Some(delay)
    }
}

impl Sync {
    /// Take over the watch slot so simultaneous failures share the same attempts.
    pub(super) fn retry_link(&self, id: &str, remote: Remote, watcher: Option<tokio::task::Id>) {
        self.start_recovery(id, remote, watcher, None);
    }

    /// Called only after a successful, authenticated version check, never
    /// on a first connection, an authorization failure or an invalid payload.
    pub(super) fn retry_transfer(&self, id: &str, remote: Remote, stopped: Value) {
        self.start_recovery(id, remote, None, Some(stopped));
    }

    fn start_recovery(&self, id: &str, remote: Remote, watcher: Option<tokio::task::Id>, stopped: Option<Value>) {
        let mut v = self.vol.lock_or_recover();
        if v.offline_halted { return; }
        if let Some((url, token, task)) = v.watching.get(id) {
            if url != &remote.url || token != &remote.token || watcher.is_some_and(|w| w != task.id()) {
                return;
            }
        } else if stopped.is_none() {
            return;
        }
        let busy = v.reconnecting.contains_key(id);
        let retry = v.retries.entry(id.to_owned()).or_insert_with(Retry::new);
        if !busy && retry.started.elapsed() >= Duration::from_secs(60) { *retry = Retry::new(); }
        if stopped.is_some() { retry.stopped = stopped; }
        if busy { return; }
        let Some(first_delay) = retry.next() else { return };
        if let Some((_, _, task)) = v.watching.remove(id) {
            if watcher.is_none() { task.abort(); }
        }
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
            let mut delay = first_delay;
            loop {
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
                let Some(s) = weak.upgrade() else { return };
                let mut v = s.vol.lock_or_recover();
                if !v.reconnecting.get(&pid).is_some_and(|t| t.id() == tokio::task::id()) { return; }
                let Some(next) = v.retries.get_mut(&pid).and_then(Retry::next) else { break };
                delay = next;
                drop(v);
                s.notify_ui();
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

#[test]
fn transfer_retries_are_bounded_even_if_version_checks_always_succeed() {
    let mut r = Retry::new();
    for delay in RETRY_DELAYS_MS { assert_eq!(r.next(), Some(delay)); }
    assert_eq!(r.next(), None);
    assert_eq!(r.next(), None);
}
