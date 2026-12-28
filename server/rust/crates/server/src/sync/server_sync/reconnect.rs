//! Wi-Fi can disconnect a watch without producing a browser online event.
//! A save burst must not exhaust every offline strike before the link recovers.
//! After the 4 fast recovery attempts finish, offline peers transition to a
//! quiet periodic low-cost rediscovery schedule (read-only identity + revision
//! probes across known addresses plus throttled LAN UDP discovery) without
//! decoding the database or spinning the UI.
use super::*;
use futures_util::stream::{self, StreamExt};
use std::sync::atomic::Ordering::SeqCst;

const RETRY_DELAYS_MS: [u64; 4] = [550, 1550, 2900, 5000];
const QUIET_DELAYS_MS: [u64; 3] = [15_000, 30_000, 60_000];
// A visible ready screen is explicitly waiting for the other device.
// Bound the gap even when both sides have gone into low-power mode.
const READY_RECHECK_MS: u64 = 6_000;
const FAST_PROBE_TIMEOUT: Duration = Duration::from_secs(4);
const QUIET_PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const FAST_RELOCATE_INTERVAL_MS: f64 = 3_000.0;
const READY_RELOCATE_INTERVAL_MS: f64 = 12_000.0;
const INBOUND_WAKE_COOLDOWN: Duration = Duration::from_secs(60);
const PASS_PENDING_GRACE: Duration = Duration::from_secs(5);
const INBOUND_TRANSFER_WAIT_STEP: Duration = Duration::from_millis(250);
const INBOUND_TRANSFER_MAX_WAITS: u8 = 8;

/// A working /version endpoint doesn't mean a gateway will deliver a large
/// /apply. Keep the budget across fresh watches until the pass itself succeeds.
pub(super) struct Retry {
    started: Instant,
    pub attempt: usize,
    pub stopped: Option<Value>,
    quiet: bool,
    quiet_attempt: usize,
    // Set only by an authenticated recovery probe. The next selected
    // comparison consumes it, even when that comparison also fails.
    pub(super) recovered: bool,
    next_quiet_at: Option<Instant>,
    /// Set when a lightweight probe or inbound contact releases a quiet peer
    /// for one real pass without discarding its quiet backoff progress.
    pass_pending_since: Option<Instant>,
    /// Per-peer cooldown for inbound-triggered wakes so one-way reachability
    /// never loops outbound probes on every inbound request.
    last_inbound_wake: Option<Instant>,
}

impl Retry {
    pub(super) fn new() -> Self {
        Self {
            started: Instant::now(),
            attempt: 0,
            stopped: None,
            quiet: false,
            quiet_attempt: 0,
            recovered: false,
            next_quiet_at: None,
            pass_pending_since: None,
            last_inbound_wake: None,
        }
    }

    #[cfg(test)]
    pub(super) fn next(&mut self) -> Option<u64> {
        self.next_with(&RETRY_DELAYS_MS)
    }

    fn next_with(&mut self, delays: &[u64]) -> Option<u64> {
        let delay = delays.get(self.attempt).copied()?;
        self.attempt += 1;
        Some(delay)
    }

    pub(super) fn is_quiet(&self) -> bool {
        self.quiet
    }

    pub(super) fn quiet_due(&self, now: Instant) -> bool {
        if !self.quiet {
            return false;
        }
        if let Some(since) = self.pass_pending_since {
            return now.saturating_duration_since(since) >= PASS_PENDING_GRACE;
        }
        self.next_quiet_at.is_none_or(|at| now >= at)
    }

    pub(super) fn quiet_cooling_down(&self, now: Instant) -> bool {
        self.quiet && self.next_quiet_at.is_some_and(|at| now < at)
    }

    pub(super) fn next_quiet_at(&self) -> Option<Instant> {
        self.quiet.then_some(self.next_quiet_at).flatten()
    }

    fn next_quiet_wake_at(&self) -> Option<Instant> {
        if !self.quiet {
            return None;
        }
        if let Some(since) = self.pass_pending_since {
            return Some(since + PASS_PENDING_GRACE);
        }
        self.next_quiet_at
    }

    pub(super) fn schedule_quiet(&mut self, now: Instant, override_ms: Option<u64>) -> Duration {
        self.quiet = true;
        self.pass_pending_since = None;
        let ms = override_ms.unwrap_or_else(|| {
            let idx = self.quiet_attempt.min(QUIET_DELAYS_MS.len() - 1);
            QUIET_DELAYS_MS[idx]
        });
        self.quiet_attempt = self.quiet_attempt.saturating_add(1);
        let delay = Duration::from_millis(ms.max(1));
        self.next_quiet_at = Some(now + delay);
        delay
    }

    /// Release a quiet peer for one real sync pass after a lightweight probe
    /// succeeded, preserving `quiet`, `quiet_attempt`, and `attempt` so a
    /// failing full pass continues the quiet backoff instead of restarting a
    /// 4-attempt burst.
    pub(super) fn release_quiet_for_pass(&mut self, now: Instant) {
        self.quiet = true;
        self.next_quiet_at = None;
        self.pass_pending_since = Some(now);
    }

    /// Allow an authenticated inbound contact from this peer to wake one
    /// outbound pass immediately, subject to a per-peer cooldown so one-way
    /// reachability cannot cause an outbound ping-pong storm.
    pub(super) fn allow_inbound_wake(&mut self, now: Instant) -> bool {
        if !self.quiet {
            return false;
        }
        if self.pass_pending_since.is_some_and(|since| now.saturating_duration_since(since) < PASS_PENDING_GRACE) {
            return false;
        }
        if self.last_inbound_wake.is_some_and(|at| now.saturating_duration_since(at) < INBOUND_WAKE_COOLDOWN) {
            return false;
        }
        self.last_inbound_wake = Some(now);
        self.release_quiet_for_pass(now);
        true
    }

    pub(super) fn clamp_quiet_deadline(&mut self, deadline: Instant) -> bool {
        if self.quiet && self.pass_pending_since.is_none() && self.next_quiet_at.is_some_and(|at| at > deadline) {
            self.next_quiet_at = Some(deadline);
            true
        } else {
            false
        }
    }

    pub(super) fn clear_quiet_cooldown(&mut self) {
        self.quiet = false;
        self.recovered = false;
        self.quiet_attempt = 0;
        self.next_quiet_at = None;
        self.pass_pending_since = None;
        self.last_inbound_wake = None;
    }

    pub(super) fn reset_for_route_change(&mut self) {
        self.started = Instant::now();
        self.attempt = 0;
        self.clear_quiet_cooldown();
    }
}

struct QuietProbeGuard {
    sync: Arc<Sync>,
    ids: Vec<String>,
}

impl Drop for QuietProbeGuard {
    fn drop(&mut self) {
        let mut v = self.sync.vol.lock_or_recover();
        for id in &self.ids {
            v.quiet_probing.remove(id);
        }
    }
}

impl Sync {
    fn retry_delays_ms(&self) -> [u64; 4] {
        if let Some(raw) = self.state.cfg.env.get("POCKETRISU_SYNC_RETRY_DELAYS_MS") {
            let parsed: Vec<u64> = raw
                .split(',')
                .filter_map(|s| s.trim().parse::<u64>().ok().filter(|n| *n > 0))
                .collect();
            if parsed.len() == 4 {
                return [parsed[0], parsed[1], parsed[2], parsed[3]];
            }
        }
        RETRY_DELAYS_MS
    }

    fn quiet_retry_override_ms(&self) -> Option<u64> {
        env_num(&self.state, "POCKETRISU_SYNC_QUIET_RETRY_MS")
            .filter(|n| n.is_finite() && *n > 0.0)
            .map(|n| (n as u64).clamp(1, 3_600_000))
            .or_else(|| (crate::app_shell::screen_visible() && self.availability().0 == "ready").then_some(READY_RECHECK_MS))
    }

    fn recovery_probe_timeout(&self, default: Duration) -> Duration {
        env_num(&self.state, "POCKETRISU_SYNC_PROBE_TIMEOUT_MS")
            .filter(|n| n.is_finite() && *n > 0.0)
            .map(|n| Duration::from_millis(n as u64))
            .unwrap_or(default)
    }

    /// Pulls any long quiet backoff deadline in to at most `READY_RECHECK_MS`
    /// when a screen enters `home`, `sync`, or `rest`, without clearing attempt
    /// budgets or triggering an immediate storm on repeated heartbeats.
    pub(super) fn shorten_quiet_backoff(&self) {
        let target_ms = self
            .quiet_retry_override_ms()
            .unwrap_or(READY_RECHECK_MS)
            .min(READY_RECHECK_MS);
        self.advance_quiet_discovery(Instant::now() + Duration::from_millis(target_ms.max(1)));
    }

    pub(super) fn advance_quiet_discovery(&self, deadline: Instant) {
        let shortened = {
            let mut v = self.vol.lock_or_recover();
            let mut changed = false;
            for retry in v.retries.values_mut() {
                if retry.clamp_quiet_deadline(deadline) {
                    changed = true;
                }
            }
            changed
        };
        if shortened {
            self.notify_quiet();
            self.notify_ui();
        }
    }

    fn quiet_relocate_interval_ms(&self) -> f64 {
        if crate::app_shell::screen_visible() && self.availability().0 == "ready" {
            READY_RELOCATE_INTERVAL_MS
        } else {
            DEFAULT_RELOCATE_INTERVAL_MS
        }
    }

    async fn discover_relocated_url_with_interval(&self, peer: &Value, max_interval_ms: f64) -> Option<String> {
        let env_interval = self
            .state
            .cfg
            .env
            .get("POCKETRISU_SYNC_RELOCATE_INTERVAL_MS")
            .and_then(|v| v.trim().parse::<f64>().ok())
            .filter(|v| v.is_finite() && *v >= 0.0);
        let interval = match env_interval {
            Some(v) => v.min(max_interval_ms),
            None => max_interval_ms,
        };
        let id = peer.get("id").as_str().unwrap_or("").to_string();
        if id.is_empty() {
            return None;
        }
        {
            let mut vol = self.vol.lock_or_recover();
            let last = vol.relocated_at.get(&id).copied().unwrap_or(0.0);
            if now_ms() - last < interval {
                return None;
            }
            vol.relocated_at.insert(id.clone(), now_ms());
        }
        let found = self.lan.discover_peer(&id, DISCOVER_TIMEOUT).await?;
        Some(found.2)
    }

    /// Take over the watch slot so simultaneous failures share the same attempts.
    /// Returns `false` only when a standalone watch drop is deferred because a
    /// transfer for this peer is currently active.
    pub(super) fn retry_link(&self, id: &str, remote: Remote, watcher: Option<tokio::task::Id>) -> bool {
        self.start_recovery(id, remote, watcher, None)
    }

    /// Called only after a successful, authenticated version check, never
    /// on a first connection, an authorization failure or an invalid payload.
    pub(super) fn retry_transfer(&self, id: &str, remote: Remote, stopped: Value) {
        let _ = self.start_recovery(id, remote, None, Some(stopped));
    }

    /// An earlier /version can finish LAN discovery after the independent
    /// watch recovery has verified the new route. Check under the same lock
    /// that installs the cooldown so the old result cannot postpone that pass.
    /// Returns true only if a newly authenticated comparison is already due.
    pub(super) fn retry_offline_pass(&self, id: &str, peer: &Value, other_device: bool) -> bool {
        let override_ms = self.quiet_retry_override_ms();
        let mut v = self.vol.lock_or_recover();
        if v.reconnecting.contains_key(id) {
            return false;
        }
        if v.retries.get(id).is_some_and(|r| r.recovered) {
            return true;
        }
        if v.watching.contains_key(id) && !other_device {
            drop(v);
            let url = peer.get("url").as_str().unwrap_or("");
            self.retry_link(id, self.remote_for(peer, url), None);
        } else {
            v.retries.entry(id.to_owned()).or_insert_with(Retry::new)
                .schedule_quiet(Instant::now(), override_ms);
            drop(v);
            self.notify_quiet();
        }
        false
    }

    fn start_recovery(&self, id: &str, remote: Remote, watcher: Option<tokio::task::Id>, stopped: Option<Value>) -> bool {
        if self.state.stopping.load(SeqCst) || self.locked() {
            return true;
        }
        let updating = self.updating();
        let delays = self.retry_delays_ms();
        let quiet_override = self.quiet_retry_override_ms();
        let mut v = self.vol.lock_or_recover();
        // A standalone long-poll drop must never disrupt an active transfer.
        if watcher.is_some() && v.has_active_transfer(id) {
            return false;
        }
        // A second failure must not arm a quiet timer over a live recovery.
        if v.reconnecting.contains_key(id) {
            if let Some(at) = stopped {
                v.retries.entry(id.to_owned()).or_insert_with(Retry::new).stopped = Some(at);
            }
            return true;
        }
        if updating || v.offline_halted {
            let retry = v.retries.entry(id.to_owned()).or_insert_with(Retry::new);
            if stopped.is_some() {
                retry.stopped = stopped;
            }
            retry.schedule_quiet(Instant::now(), quiet_override);
            drop(v);
            self.notify_quiet();
            return true;
        }
        let had_matching_watch = if let Some((url, token, task)) = v.watching.get(id) {
            if url != &remote.url || token != &remote.token || watcher.is_some_and(|w| w != task.id()) {
                return true;
            }
            true
        } else {
            false
        };
        if !had_matching_watch && stopped.is_none() {
            let retry = v.retries.entry(id.to_owned()).or_insert_with(Retry::new);
            retry.schedule_quiet(Instant::now(), quiet_override);
            drop(v);
            self.notify_quiet();
            return true;
        }
        let retry = v.retries.entry(id.to_owned()).or_insert_with(Retry::new);
        if !retry.quiet && retry.attempt < delays.len() && retry.started.elapsed() >= Duration::from_secs(60) {
            *retry = Retry::new();
        }
        if stopped.is_some() {
            retry.stopped = stopped;
        }
        // Once the 4 fast attempts have been spent (or the peer is already in
        // quiet mode), stay on the low-cost quiet backoff schedule instead of
        // spinning a new 4-attempt burst.
        let Some(first_delay) = (!retry.quiet).then(|| retry.next_with(&delays)).flatten() else {
            retry.schedule_quiet(Instant::now(), quiet_override);
            if let Some((_, _, task)) = v.watching.remove(id) {
                if watcher.is_none() {
                    task.abort();
                }
            }
            v.verified.remove(id);
            drop(v);
            self.notify_quiet();
            self.notify_ui();
            return true;
        };
        if let Some((_, _, task)) = v.watching.remove(id) {
            if watcher.is_none() {
                task.abort();
            }
        }
        v.verified.remove(id);
        if let Some(status) = v.status.get_mut(id) {
            if matches!(status.get("state").as_str(), Some("idle" | "standby")) {
                status.set("state", Value::from("offline"));
            }
        }
        let weak = self.weak.lock_or_recover().clone();
        let pid = id.to_owned();
        let expected_token = remote.token.clone();
        let task = tokio::spawn(async move {
            let mut reached = false;
            let mut schedule_quiet_on_exit = false;
            let mut inbound_waits: u8 = 0;
            let mut delay = first_delay;
            loop {
                tokio::time::sleep(Duration::from_millis(delay)).await;
                let (s, current, wait_inbound) = {
                    let Some(s) = weak.upgrade() else { return };
                    if s.state.stopping.load(SeqCst) || s.locked() {
                        break;
                    }
                    if s.updating() {
                        schedule_quiet_on_exit = true;
                        break;
                    }
                    if s.is_offline_halted() {
                        schedule_quiet_on_exit = true;
                        break;
                    }
                    let (active_outbound, active_any) = {
                        let v = s.vol.lock_or_recover();
                        (v.has_active_outbound_pass(&pid), v.has_active_transfer(&pid))
                    };
                    if active_outbound {
                        break;
                    }
                    if active_any {
                        (s, Value::Null, true)
                    } else {
                        let key = pid.clone();
                        let current = s
                            .blocking(move |s| {
                                if s.paused_since().is_some() {
                                    return Value::Null;
                                }
                                s.get_peers().get(&key).clone()
                            })
                            .await;
                        if current.get("token").as_str() != Some(expected_token.as_str()) {
                            break;
                        }
                        (s, current, false)
                    }
                };
                if wait_inbound {
                    inbound_waits = inbound_waits.saturating_add(1);
                    if inbound_waits >= INBOUND_TRANSFER_MAX_WAITS {
                        schedule_quiet_on_exit = true;
                        break;
                    }
                    delay = INBOUND_TRANSFER_WAIT_STEP.as_millis() as u64;
                    continue;
                }
                inbound_waits = 0;
                let is_final_fast_attempt = s
                    .vol
                    .lock_or_recover()
                    .retries
                    .get(&pid)
                    .is_some_and(|r| r.attempt >= delays.len());
                let relocate_interval_ms = if is_final_fast_attempt {
                    0.0
                } else {
                    FAST_RELOCATE_INTERVAL_MS
                };
                let probe_timeout = s.recovery_probe_timeout(FAST_PROBE_TIMEOUT);
                match s.recover_probe_peer_with_relocate(&pid, &current, probe_timeout, relocate_interval_ms).await {
                    Ok(found_url) => {
                        if s.state.stopping.load(SeqCst) || s.locked() || s.updating() {
                            schedule_quiet_on_exit = s.updating();
                            break;
                        }
                        if s.blocking(|s| s.paused_since().is_some()).await {
                            break;
                        }
                        if s.promote_verified_url(&current, &found_url).await {
                            reached = true;
                        }
                        break;
                    }
                    Err(e) if !e.offline => {
                        // Permanent auth or protocol error: stop retrying and
                        // surface the diagnostic reason.
                        let key = pid.clone();
                        let still_paired = s
                            .blocking(move |s| {
                                s.get_peers().get(&key).get("token").as_str() == Some(expected_token.as_str())
                            })
                            .await;
                        if still_paired {
                            s.record_probe_hard_error(&pid, &current, &e).await;
                        }
                        break;
                    }
                    Err(e) => {
                        s.update_offline_diagnostic(&pid, &current, &e);
                    }
                }
                let mut v = s.vol.lock_or_recover();
                if !v.reconnecting.get(&pid).is_some_and(|t| t.id() == tokio::task::id()) {
                    return;
                }
                let Some(next) = v.retries.get_mut(&pid).and_then(|r| r.next_with(&delays)) else {
                    schedule_quiet_on_exit = true;
                    break;
                };
                delay = next;
                drop(v);
                s.notify_ui();
            }
            let Some(s) = weak.upgrade() else { return };
            let exit_quiet_override = s.quiet_retry_override_ms();
            let mut wake_pass = false;
            let mut wake_quiet = false;
            {
                let mut v = s.vol.lock_or_recover();
                if !v.reconnecting.get(&pid).is_some_and(|t| t.id() == tokio::task::id()) {
                    return;
                }
                v.reconnecting.remove(&pid);
                if reached {
                    if let Some(r) = v.retries.get_mut(&pid) {
                        r.clear_quiet_cooldown();
                        r.recovered = true;
                    }
                    wake_pass = !v.offline_halted;
                } else if schedule_quiet_on_exit {
                    let retry = v.retries.entry(pid.clone()).or_insert_with(Retry::new);
                    retry.schedule_quiet(Instant::now(), exit_quiet_override);
                    wake_quiet = true;
                }
            }
            if reached {
                if wake_pass {
                    // The remote revision can be unchanged after a local save.
                    s.pass_wake.notify_one();
                } else {
                    s.resume_after_quiet_hit();
                }
            } else if wake_quiet {
                s.notify_quiet();
            }
            s.notify_ui();
        });
        v.reconnecting.insert(id.to_owned(), task.abort_handle());
        drop(v);
        self.notify_ui();
        true
    }

    /// Read-only reachability check across all known addresses of `peer` (with
    /// pre-auth `/api/sync/hello` ID verification before sending any token),
    /// falling back to throttled LAN UDP discovery + pre-auth ID verification.
    #[cfg(test)]
    pub(super) async fn recover_probe_peer(&self, id: &str, peer: &Value, timeout: Duration) -> Result<String, SyncError> {
        self.recover_probe_peer_with_relocate(id, peer, timeout, DEFAULT_RELOCATE_INTERVAL_MS).await
    }

    async fn recover_probe_peer_with_relocate(
        &self,
        id: &str,
        peer: &Value,
        timeout: Duration,
        relocate_interval_ms: f64,
    ) -> Result<String, SyncError> {
        match self.probe_peer_paths(peer, timeout).await {
            Ok(url) => return Ok(url),
            Err(e) if !e.offline => return Err(e),
            Err(first_err) => {
                // Known addresses all failed (or another device now owns the old
                // IP). Try a throttled LAN UDP discovery and verify identity
                // before sending the pairing token.
                let Some(found_url) = self.discover_relocated_url_with_interval(peer, relocate_interval_ms).await else {
                    return Err(first_err);
                };
                let remote = self.remote_for(peer, &found_url);
                let check = async {
                    remote.identify(id).await?;
                    remote.revision().await?;
                    Ok::<_, SyncError>(found_url)
                };
                match tokio::time::timeout(timeout, check).await {
                    Ok(Ok(url)) => Ok(url),
                    Ok(Err(e)) if !e.offline => Err(e),
                    _ => Err(first_err),
                }
            }
        }
    }

    fn update_offline_diagnostic(&self, pid: &str, peer: &Value, error: &SyncError) {
        let diag = passes::diagnostic_error_for(error, peer.get("token").as_str());
        let mut v = self.vol.lock_or_recover();
        let entry = v
            .status
            .entry(pid.to_owned())
            .or_insert_with(|| jsobj! {"state" => "offline"});
        if entry.get("state").as_str() == Some("offline") {
            entry.set("lastError", diag);
        }
    }

    async fn record_probe_hard_error(&self, pid: &str, peer: &Value, error: &SyncError) {
        let diag = passes::diagnostic_error_for(error, peer.get("token").as_str());
        let record_hist = {
            let mut v = self.vol.lock_or_recover();
            v.retries.remove(pid);
            let before = v.status.get(pid).cloned().unwrap_or_else(Value::new_obj);
            let changed = before.get("state").as_str() != Some("error")
                || before.get("lastError").as_str() != diag.as_str();
            v.status.insert(
                pid.to_owned(),
                merged(&before, jsobj! {"state" => "error", "lastError" => diag.clone()}),
            );
            changed
        };
        if record_hist {
            log::warn!("[Sync] {}: {}", passes::peer_label(peer), error.message);
            let now = now_ms();
            let entry = jsobj! {
                "at" => now, "durationMs" => 0.0, "peerId" => pid, "peerName" => peer.get("name").clone(),
                "direction" => "outgoing", "url" => peer.get("url").clone(), "ok" => false, "offline" => false,
                "error" => diag, "stoppedAt" => Value::Null,
                "pulled" => 0.0, "pushed" => 0.0, "removedHere" => 0.0, "removedThere" => 0.0,
                "files" => jsobj! {"pulled" => 0.0, "pushed" => 0.0},
                "conflictCount" => 0.0, "conflicts" => Value::new_arr(), "changed" => true,
            };
            self.blocking(move |s| s.record_history(entry)).await;
        }
        self.notify_ui();
    }

    fn resume_after_quiet_hit(&self) {
        let was_halted = {
            let mut v = self.vol.lock_or_recover();
            v.offline_strikes = 0;
            v.resume_epoch = v.resume_epoch.wrapping_add(1);
            let prev = v.offline_halted;
            v.offline_halted = false;
            prev
        };
        self.pass_wake.notify_one();
        if was_halted {
            self.standby_wake.notify_one();
            self.question_wake.notify_one();
            self.notify_ui();
        }
    }

    /// Execute one quiet low-cost rediscovery step across due offline peers.
    /// Never reads or decodes the database, never fakes a connected state, and
    /// returns the earliest future deadline to sleep until (if any).
    pub(super) async fn run_quiet_rediscovery_step(&self) -> Option<Instant> {
        if self.state.stopping.load(SeqCst) {
            return None;
        }
        if self.updating() || self.locked() {
            return Some(Instant::now() + Duration::from_secs(5));
        }
        let (paused, peers) = self
            .blocking(|s| (s.paused_since().is_some(), s.get_peers()))
            .await;
        if paused {
            return Some(Instant::now() + Duration::from_secs(5));
        }
        let Some(peer_map) = peers.as_obj().filter(|o| !o.is_empty()) else {
            let mut v = self.vol.lock_or_recover();
            v.retries.clear();
            return None;
        };
        let now = Instant::now();
        let quiet_override = self.quiet_retry_override_ms();
        let (started_epoch, due, earliest_future) = {
            let mut v = self.vol.lock_or_recover();
            v.retries.retain(|pid, _| peer_map.contains_key(pid.as_str()));
            let halted = v.offline_halted;
            let mut due: Vec<(String, Value)> = Vec::new();
            let mut earliest: Option<Instant> = None;
            for (pid, peer) in peer_map.iter() {
                let id = pid.as_str();
                if v.watching.contains_key(id) || v.reconnecting.contains_key(id) || v.quiet_probing.contains(id) {
                    continue;
                }
                if v.has_active_transfer(id) {
                    // An incoming batch may be in flight when a pending
                    // outbound probe comes due. Do not lose its timer.
                    if halted || v.retries.get(id).is_some_and(Retry::is_quiet) {
                        let at = now + Duration::from_secs(2);
                        earliest = Some(earliest.map_or(at, |cur| cur.min(at)));
                    }
                    continue;
                }
                let is_hard_error = v
                    .status
                    .get(id)
                    .is_some_and(|st| st.get("state").as_str() == Some("error"))
                    && !v.retries.get(id).is_some_and(Retry::is_quiet);
                if is_hard_error {
                    continue;
                }
                if let Some(retry) = v.retries.get(id) {
                    if retry.quiet_due(now) {
                        due.push((id.to_owned(), peer.clone()));
                    } else if let Some(at) = retry.next_quiet_wake_at() {
                        earliest = Some(earliest.map_or(at, |cur| cur.min(at)));
                    } else if halted {
                        let retry = v.retries.entry(id.to_owned()).or_insert_with(Retry::new);
                        retry.schedule_quiet(now, quiet_override);
                        if let Some(at) = retry.next_quiet_wake_at() {
                            earliest = Some(earliest.map_or(at, |cur| cur.min(at)));
                        }
                    }
                } else if halted {
                    // Halted without an explicit per-peer schedule (e.g. direct halt).
                    due.push((id.to_owned(), peer.clone()));
                }
            }
            for (pid, _) in &due {
                v.quiet_probing.insert(pid.clone());
            }
            (v.resume_epoch, due, earliest)
        };
        if due.is_empty() {
            return earliest_future;
        }
        let mut guard = QuietProbeGuard {
            sync: self.me(),
            ids: due.iter().map(|(pid, _)| pid.clone()).collect(),
        };
        let timeout = self.recovery_probe_timeout(QUIET_PROBE_TIMEOUT);
        let relocate_interval_ms = self.quiet_relocate_interval_ms();
        let me = self.me();
        let mut results = stream::iter(due)
            .map(|(pid, peer)| {
                let sync = me.clone();
                async move {
                    let expected_token = peer.get("token").as_str().unwrap_or("").to_string();
                    let res = sync.recover_probe_peer_with_relocate(&pid, &peer, timeout, relocate_interval_ms).await;
                    (pid, peer, expected_token, res)
                }
            })
            .buffer_unordered(4);

        let mut any_reached = false;
        let mut any_offline_failure = false;
        while let Some((pid, peer, expected_token, res)) = results.next().await {
            if self.state.stopping.load(SeqCst) || self.locked() || self.updating() {
                break;
            }
            let key = pid.clone();
            let token_check = expected_token.clone();
            let (still_paired, paused_now) = self
                .blocking(move |s| {
                    let paired = s.get_peers().get(&key).get("token").as_str() == Some(token_check.as_str());
                    (paired, s.paused_since().is_some())
                })
                .await;
            // A manual run or network wake can supersede a pending GET.
            // Never let that older failure revoke its new watch or retry.
            let superseded = {
                let mut v = self.vol.lock_or_recover();
                v.quiet_probing.remove(&pid);
                v.watching.contains_key(&pid) || v.reconnecting.contains_key(&pid)
                    || (!v.offline_halted && !v.retries.get(&pid).is_some_and(Retry::is_quiet))
            };
            guard.ids.retain(|id| id != &pid);
            if superseded || !still_paired || paused_now {
                continue;
            }
            match res {
                Ok(found_url) => {
                    if self.promote_verified_url(&peer, &found_url).await {
                        {
                            let mut v = self.vol.lock_or_recover();
                            if let Some(r) = v.retries.get_mut(&pid) {
                                r.release_quiet_for_pass(Instant::now());
                                r.recovered = true;
                            }
                        }
                        any_reached = true;
                        // A slow third device must not delay a working pair.
                        self.resume_after_quiet_hit();
                    }
                }
                Err(e) if !e.offline => {
                    self.record_probe_hard_error(&pid, &peer, &e).await;
                }
                Err(e) => {
                    any_offline_failure = true;
                    let diag = passes::diagnostic_error_for(&e, Some(expected_token.as_str()));
                    let mut v = self.vol.lock_or_recover();
                    let retry = v.retries.entry(pid.clone()).or_insert_with(Retry::new);
                    retry.schedule_quiet(Instant::now(), quiet_override);
                    let entry = v
                        .status
                        .entry(pid.clone())
                        .or_insert_with(|| jsobj! {"state" => "offline"});
                    if entry.get("state").as_str() == Some("offline") {
                        entry.set("lastError", diag);
                    }
                }
            }
        }
        drop(guard);

        if !any_reached && any_offline_failure {
            let should_halt = {
                let mut v = self.vol.lock_or_recover();
                let all_offline = peer_map.keys().all(|pid| {
                    let id = pid.as_str();
                    !v.watching.contains_key(id)
                        && !v.reconnecting.contains_key(id)
                        && !v.has_active_transfer(id)
                        && matches!(
                            v.status.get(id).and_then(|st| st.get("state").as_str()),
                            None | Some("offline")
                        )
                });
                if !v.offline_halted
                    && all_offline
                    && v.resume_epoch == started_epoch
                    && v.reconnecting.is_empty()
                {
                    v.offline_strikes = v.offline_strikes.saturating_add(1);
                    v.offline_strikes >= 3
                } else {
                    false
                }
            };
            if should_halt {
                self.halt_offline_search();
            }
        }

        let v = self.vol.lock_or_recover();
        v.retries
            .values()
            .filter_map(Retry::next_quiet_wake_at)
            .min()
    }
}

#[test]
fn transfer_retries_are_bounded_even_if_version_checks_always_succeed() {
    let mut r = Retry::new();
    for delay in RETRY_DELAYS_MS {
        assert_eq!(r.next(), Some(delay));
    }
    assert_eq!(r.next(), None);
    assert_eq!(r.next(), None);
}

#[cfg(test)]
#[path = "reconnect_tests.rs"]
mod reconnect_tests;
