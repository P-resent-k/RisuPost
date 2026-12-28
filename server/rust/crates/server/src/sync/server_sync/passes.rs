//! Passes: connecting to a paired device, questions and answers, one pass
//! per device ([`Sync::sync_peer`]), and pairing.

use super::*;
use super::connect::Connection;
use super::super::reconcile::Side;
use futures_util::stream::{self, StreamExt};

#[cfg(test)]
#[path = "pass_tests.rs"]
mod tests;

struct ActivePassGuard {
    sync: Arc<Sync>,
    id: String,
}

impl Drop for ActivePassGuard {
    fn drop(&mut self) {
        self.sync.vol.lock_or_recover().active_passes.remove(&self.id);
    }
}

/// Sanitize a sync error message for safe display in `lastError` and sync
/// history (including offline diagnostics): strip control/bidi characters,
/// redact any accidental pairing token, and bound length.
pub(super) fn diagnostic_error_for(error: &SyncError, redact_token: Option<&str>) -> Value {
    let raw = match redact_token.filter(|t| !t.is_empty()) {
        Some(tok) if error.message.contains(tok) => error.message.replace(tok, "[redacted]"),
        _ => error.message.clone(),
    };
    let cleaned: String = raw
        .chars()
        .filter(|c| !c.is_control() && !matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
        .take(240)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        Value::Null
    } else {
        Value::from(trimmed)
    }
}

// ── passes ─────────────────────────────────────────────────────────────────

impl Sync {
    pub(super) fn set_progress(&self, peer: &str, phase: &str, done: f64, total: f64, files: Option<(u64, u64)>) {
        let percent = if total > 0.0 { (100.0f64).min((done * 100.0 / total).floor()) } else { 0.0 };
        let mut p = jsobj! {"peerId" => peer, "phase" => phase, "done" => done, "total" => total, "percent" => percent, "unit" => if phase == "files" { "bytes" } else { "items" }};
        if let Some((d, t)) = files {
            p.set("files", jsobj! {"done" => d as f64, "total" => t as f64});
        }
        // Show the start and finish right away. Fast LAN passes can run a
        // dozen phases in one frame. Share their trailing update with meters.
        let first = {
            let mut vol = self.vol.lock_or_recover();
            let first = vol.progress.as_ref().is_none_or(|prev| prev.get("peerId").as_str() != Some(peer));
            vol.activity.note_step(&p);
            vol.progress = Some(p);
            first
        };
        if first {
            self.notify_ui();
        } else {
            self.notify_activity();
        }
    }

    pub(super) fn remote_for(&self, peer: &Value, url: &str) -> Remote {
        Remote {
            local: None,
            activity: Arc::downgrade(&self.me()),
            peer_id: peer.get("id").as_str().map(str::to_string),
            hold: self.update_hold.subscribe(),
            client: self.client.clone(),
            url: url.to_string(),
            token: peer.get("token").as_str().unwrap_or("").to_string(),
        }
    }

    pub(super) async fn discover_relocated_url(&self, peer: &Value) -> Option<String> {
        let interval = self
            .state
            .cfg
            .env
            .get("POCKETRISU_SYNC_RELOCATE_INTERVAL_MS")
            .map(|v| v.trim().parse::<f64>().unwrap_or(f64::NAN))
            .unwrap_or(DEFAULT_RELOCATE_INTERVAL_MS);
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

    async fn relocate(&self, peer: &Value) -> Option<Value> {
        let found_url = self.discover_relocated_url(peer).await?;
        let urls = urls_of(peer);
        if urls.contains(&found_url) {
            return None;
        }
        let mut moved = peer.clone();
        moved.set("url", Value::from(found_url.as_str()));
        let mut all = vec![Value::from(found_url.as_str())];
        all.extend(str_vals(&urls));
        moved.set("urls", Value::from(str_vals(&unique(all))));
        // A discovery reply alone is not evidence that the new route is
        // useful. Verify the target and pairing before changing the saved URL.
        let id = peer.get("id").as_str()?;
        let remote = self.remote_for(peer, &found_url);
        remote.identify(id).await.ok()?;
        remote.revision().await.ok()?;
        if !self.promote_verified_url(peer, &found_url).await {
            return None;
        }
        log::info!("[Sync] {} is now at {found_url}", peer_label(peer));
        Some(moved)
    }

    /// The answer to apply: one given here or on the other device, whichever came first.
    fn decision_for(&self, peer_id: &str, from_remote: &Value) -> Option<(Value, bool)> {
        let vol = self.vol.lock_or_recover();
        let sig = vol.questions.get(peer_id).map(|q| q.get("signature").clone());
        let ok = |d: &Value| d.truthy() && d.get("choice").as_str() != Some("later") && sig.as_ref().map(|s| crate::sync::entities::strict_eq(d.get("signature"), s) && s.is_str_like()).unwrap_or(false);
        let mut cands: Vec<(Value, bool)> = Vec::new();
        if let Some(d) = vol.decisions.get(peer_id).filter(|d| ok(d)) {
            cands.push((d.clone(), true));
        }
        if ok(from_remote) {
            cands.push((from_remote.clone(), false));
        }
        let at = |d: &Value| d.get("at").as_f64().unwrap_or(0.0);
        cands.sort_by(|a, b| at(&a.0).partial_cmp(&at(&b.0)).unwrap_or(std::cmp::Ordering::Equal));
        cands.into_iter().next()
    }

    /// Keeps the other device's copy of this device's question in line.
    /// `held` None = always publish (Node passes `undefined`).
    async fn publish_question(&self, remote: &Remote, peer_id: &str, held: Option<Option<String>>) {
        let q = self.vol.lock_or_recover().questions.get(peer_id).cloned();
        let sig = q.as_ref().and_then(|q| q.get("signature").as_str().map(str::to_string));
        if let Some(h) = held {
            if sig == h {
                return;
            }
        }
        let flipped = q.map(|q| decide::flip_question(&q)).unwrap_or(Value::Null);
        let _ = remote.question(jsobj! {"question" => flipped}).await;
    }

    /// Lets the other device show that (and why) both wait for the screens.
    /// Sent only when it changes; best effort.
    async fn tell_standby(&self, remote: &Remote, peer_id: &str, screens: Option<(&str, &str)>) {
        let key = screens.map(|(h, t)| format!("{h}|{t}"));
        {
            let mut vol = self.vol.lock_or_recover();
            if vol.told_standby.get(peer_id).cloned().unwrap_or(None) == key {
                return;
            }
            vol.told_standby.insert(peer_id.to_string(), key);
        }
        // From the other side, "here" and "there" swap.
        let standby = match screens {
            Some((here, there)) => jsobj! {"here" => there, "there" => here},
            None => Value::Null,
        };
        if remote.question(jsobj! {"standby" => standby}).await.is_err() {
            self.vol.lock_or_recover().told_standby.remove(peer_id);
        }
    }

    fn set_question(&self, peer: &Value, question: Value) {
        let id = peer.get("id").as_str().unwrap_or("").to_string();
        let mut vol = self.vol.lock_or_recover();
        let sig = question.get("signature").clone();
        let created = match vol.questions.get(&id) {
            Some(p) if crate::sync::entities::strict_eq(p.get("signature"), &sig) => p.get("createdAt").clone(),
            _ => Value::Num(now_ms()),
        };
        let mut q = question;
        q.set("peerName", peer.get("name").clone());
        q.set("createdAt", created);
        vol.questions.insert(id.clone(), q);
        if !vol.decisions.get(&id).map(|d| crate::sync::entities::strict_eq(d.get("signature"), &sig)).unwrap_or(false) {
            vol.decisions.remove(&id);
        }
        drop(vol);
        self.question_wake.notify_one();
        self.notify_ui();
    }

    pub(super) async fn sync_peer(&self, peer: Value, relocated: bool) -> Result<Option<Value>, SyncError> {
        let _attempt = coordination::Attempt::start(&self.me(), peer.get("id").as_str().unwrap_or_default(), false);
        self.sync_connected(peer, relocated, None).await
    }

    pub(super) async fn register_paired_peer(&self, peer: &Value) {
        let pid = peer.get("id").as_str().unwrap_or("");
        let saved = peer.clone();
        self.blocking(move |s| s.save_peer(&saved)).await;
        {
            let mut vol = self.vol.lock_or_recover();
            vol.settled.remove(pid);
            vol.files_settled.remove(pid);
            vol.status.remove(pid);
            vol.retries.remove(pid);
            vol.activity.forget(pid);
            vol.transfers.forget(pid);
            vol.resting_peers.remove(pid);
            vol.verified.remove(pid);
            vol.pending_chats.remove(pid);
            vol.turns.forget(pid);
            if let Some(task) = vol.reconnecting.remove(pid) { task.abort(); }
        }
        self.resume_offline_search();
        self.notify_ui();
    }

    /// Reserve the pass before publishing the new peer. Otherwise a background
    /// pass can consume firstSync and its file counts between save and lock,
    /// leaving a successful synchronous POST /api/sync/peers with a null report.
    pub(super) async fn register_and_sync_peer(&self, peer: Value) -> Result<Option<Value>, SyncError> {
        struct RunningGuard<'a> {
            sync: &'a Sync,
            tx: Option<tokio::sync::oneshot::Sender<Value>>,
            payload: Value,
        }
        impl Drop for RunningGuard<'_> {
            fn drop(&mut self) {
                *self.sync.running.lock_or_recover() = None;
                if let Some(tx) = self.tx.take() {
                    let _ = tx.send(std::mem::replace(&mut self.payload, Value::Null));
                }
                self.sync.notify_ui();
            }
        }
        let pid = peer.get("id").as_str().unwrap_or("").to_string();
        loop {
            let acquired: Result<tokio::sync::oneshot::Sender<Value>, Shared<BoxFuture<'static, Value>>> = {
                let mut running = self.running.lock_or_recover();
                if let Some(r) = running.as_ref() {
                    Err(r.clone())
                } else {
                    let (tx, rx) = tokio::sync::oneshot::channel::<Value>();
                    let fut: BoxFuture<'static, Value> = async move { rx.await.unwrap_or(Value::Null) }.boxed();
                    *running = Some(fut.shared());
                    Ok(tx)
                }
            };
            match acquired {
                Ok(tx) => {
                    let mut guard = RunningGuard { sync: self, tx: Some(tx), payload: Value::Null };
                    self.register_paired_peer(&peer).await;
                    let res = self.sync_peer(peer, false).await;
                    let summary = res.as_ref().ok().and_then(|v| v.clone()).unwrap_or(Value::Null);
                    let mut reports = Obj::new();
                    reports.insert(pid, summary);
                    guard.payload = Value::from(reports);
                    drop(guard);
                    return res;
                }
                Err(existing) => {
                    existing.await;
                }
            }
        }
    }

    async fn sync_connected(&self, peer: Value, relocated: bool, probe: Option<Result<Connection, SyncError>>) -> Result<Option<Value>, SyncError> {
        let id = peer.get("id").as_str().unwrap_or("").to_string();
        // Connect probes can complete after the user has removed a link.
        // The session is serialized, but deletion intentionally does not
        // wait behind a slow pass. Do not restart its watches on completion.
        let token = peer.get("token").as_str().unwrap_or_default().to_owned();
        let current = |id: String, token: String| self.blocking(move |s| {
            let peers = s.get_peers();
            let record = peers.get(&id);
            (record.get("token").as_str() == Some(token.as_str()), record.is_obj())
        });
        if !current(id.clone(), token.clone()).await.0 {
            return Ok(None);
        }
        let result = self.run_paired_pass(peer, relocated, probe).await;
        let (same, exists) = current(id.clone(), token).await;
        if !same {
            if !exists { ui_routes::forget_pair(self, id, false); }
            return Ok(None);
        }
        result
    }

    async fn paired_history(&self, peer: &Value, entry: Value) {
        if let Some(token) = peer.get("token").as_str().map(str::to_owned) {
            self.blocking(move |s| s.record_history_if_current(entry, Some(&token))).await;
        }
    }

    async fn run_paired_pass(&self, peer: Value, relocated: bool, probe: Option<Result<Connection, SyncError>>) -> Result<Option<Value>, SyncError> {
        let id = peer.get("id").as_str().unwrap_or("").to_string();
        let before = self.vol.lock_or_recover().status.get(&id).cloned().unwrap_or_else(Value::new_obj);
        let started = now_ms();
        let mut reached = peer.clone();
        if self.updating() { return Ok(None); }
        let mut deferred = false;
        let mut result = self.sync_peer_inner(&id, &before, started, &mut reached, probe, &mut deferred).await;
        if matches!(&result, Err(e) if e.code.as_deref() == Some("SYNC_MODE_CHANGED")) {
            // No writes were dispatched. Re-evaluate once with a fresh
            // version so the user gets the question for the current data.
            self.vol.lock_or_recover().settled.remove(&id);
            result = self.sync_peer_inner(&id, &before, started, &mut reached, None, &mut deferred).await;
        }
        let out = match result {
            Ok(r) => {
                let mut v = self.vol.lock_or_recover();
                if let Some(task) = v.reconnecting.remove(&id) {
                    task.abort();
                }
                if deferred {
                    // A version reply proves connectivity, not that this
                    // device has successfully completed the data transfer.
                    if let Some(retry) = v.retries.get_mut(&id) {
                        retry.clear_quiet_cooldown();
                    }
                    v.status.insert(id.clone(), merged(&before, jsobj! {"state" => "waiting", "lastError" => Value::Null}));
                } else {
                    v.retries.remove(&id);
                }
                Ok(r)
            }
            Err(error) => {
                if error.code.as_deref() == Some("SYNC_NOT_READY") {
                    // A screen moved away from home just before the write;
                    // nothing was written on the side that refused.
                    let (screen, available) = self.availability();
                    let here = if available { "ready" } else { screen };
                    let there = if error.side.as_deref() == Some("remote") { "busy" } else { "ready" };
                    let screens = jsobj! {"here" => here, "there" => there};
                    let mut vol = self.vol.lock_or_recover();
                    vol.settled.remove(&id);
                    vol.status.insert(id.clone(), merged(&before, jsobj! {"state" => "standby", "screens" => screens.clone(), "lastError" => Value::Null}));
                    drop(vol);
                    self.standby_wake.notify_one();
                    self.clear_progress(&id);
                    return Ok(Some(jsobj! {"standby" => true, "screens" => screens, "files" => jsobj! {"pulled" => 0.0, "pushed" => 0.0}}));
                }
                if error.code.as_deref() == Some("SYNC_PAUSED") {
                    let paused_here = self.updating() || self.blocking(|s| s.paused_since()).await.is_some();
                    let mut vol = self.vol.lock_or_recover();
                    vol.settled.remove(&id);
                    let state = if paused_here { before.get("state").as_str().unwrap_or("idle").to_string() } else { "paused".into() };
                    vol.status.insert(id.clone(), merged(&before, jsobj! {"state" => state, "lastError" => Value::Null}));
                    drop(vol);
                    self.clear_progress(&id);
                    return Ok(None);
                }
                let offline = error.offline;
                let stopped = self.vol.lock_or_recover().progress.clone()
                    .filter(|p| p.get("peerId").as_str() == Some(&id));
                let transient_gateway = matches!(error.status, Some(408 | 502 | 503 | 504));
                // An existing recovery already checks every known route and
                // performs LAN discovery. Do not race a second UDP timeout.
                if offline && !relocated && stopped.is_none()
                    && !self.vol.lock_or_recover().reconnecting.contains_key(&id)
                {
                    if let Some(moved) = self.relocate(&reached).await {
                        self.clear_progress(&id);
                        return Box::pin(self.sync_peer(moved, true)).await;
                    }
                }
                // A single lost response (even after the peer committed) need
                // not disturb the separate long poll. Retry a fresh comparison,
                // never the old write. Exclude refusals, format and auth errors.
                if let Some(at) = stopped.as_ref().filter(|_| offline || transient_gateway) {
                    let url = reached.get("url").as_str().unwrap_or("");
                    self.retry_transfer(&id, self.remote_for(&reached, url), at.clone());
                } else if offline || transient_gateway {
                    // A gateway may answer /version before we have a progress
                    // record. Retain its status code and retry the comparison.
                    if self.retry_offline_pass(&id, &reached, error.code.as_deref() == Some("OTHER_DEVICE")) {
                        // A newer authenticated probe won while this failure
                        // was pending. Only a fresh full pass can claim success.
                        self.pass_wake.notify_one();
                        return Ok(None);
                    }
                } else {
                    let mut v = self.vol.lock_or_recover();
                    if let Some(task) = v.reconnecting.remove(&id) {
                        task.abort();
                    }
                    v.retries.remove(&id);
                }
                let msg = error.message.clone();
                let diag = diagnostic_error_for(&error, reached.get("token").as_str());
                self.vol.lock_or_recover().status.insert(
                    id.clone(),
                    merged(&before, jsobj! {"state" => if offline { "offline" } else { "error" }, "lastError" => diag.clone()}),
                );
                if !offline {
                    log::warn!("[Sync] {}: {msg}", peer_label(&peer));
                }
                let repeated_gateway = transient_gateway && before.get("state").as_str() == Some("error")
                    && before.get("lastError").as_str() == diag.as_str();
                if !repeated_gateway && (!offline || before.get("state").as_str() != Some("offline")) {
                    let stopped = stopped.map(|p| jsobj! {"phase" => p.get("phase").clone(), "percent" => p.get("percent").clone()}).unwrap_or(Value::Null);
                    let entry = jsobj! {
                        "at" => started, "durationMs" => now_ms() - started, "peerId" => id.as_str(), "peerName" => reached.get("name").clone(), "direction" => "outgoing",
                        "url" => reached.get("url").clone(), "ok" => false, "offline" => offline, "error" => diag,
                        "stoppedAt" => stopped,
                        "pulled" => 0.0, "pushed" => 0.0, "removedHere" => 0.0, "removedThere" => 0.0, "files" => jsobj! {"pulled" => 0.0, "pushed" => 0.0},
                        "conflictCount" => 0.0, "conflicts" => Value::new_arr(), "changed" => true,
                    };
                    self.paired_history(&reached, entry).await;
                }
                Err(error)
            }
        };
        self.clear_progress(&id);
        out
    }

    fn clear_progress(&self, id: &str) {
        let cleared = {
            let mut vol = self.vol.lock_or_recover();
            if vol.progress.as_ref().map(|p| p.get("peerId").as_str() == Some(id)).unwrap_or(false) {
                vol.progress = None;
                true
            } else {
                false
            }
        };
        if cleared {
            self.notify_ui();
        }
    }

    async fn sync_peer_inner(&self, id: &str, before: &Value, started: f64, reached_out: &mut Value, probe: Option<Result<Connection, SyncError>>, deferred: &mut bool) -> Result<Option<Value>, SyncError> {
        let (reached, mut remote, mut answer) = match probe {
            Some(result) => result?,
            None => self.connect(reached_out).await?,
        };
        if answer.blocks { remote.local = Some(Arc::downgrade(&self.me())); }
        *reached_out = reached.clone();
        self.vol.lock_or_recover().active_passes.insert(id.to_owned());
        let _active_pass = ActivePassGuard { sync: self.me(), id: id.to_owned() };
        self.watch_peer(id, &remote, answer.revision);
        // The version probe tells us the peer's state, not vice versa.
        // Use the verified connection and retry a missed signal next time.
        let resuming = self.vol.lock_or_recover().resume_pending.remove(id);
        if resuming && self.blocking(|s| s.paused_since().is_none()).await {
            if remote.question(jsobj! {"paused" => false}).await.is_err() {
                self.vol.lock_or_recover().resume_pending.insert(id.to_string());
            }
        }
        if answer.revision.is_some() && !answer.paused {
            let other = answer.active.clone();
            let owner = self.blocking(move |s| s.activation(&other, None)).await;
            if owner.has("id") && (owner.get("counter").as_f64() != answer.active.get("counter").as_f64()
                || owner.get("id").as_str() != answer.active.get("id").as_str()) {
                // The previous owner may still be writing. Take the snapshot
                // for this pass only after it knows the new owner's ticket.
                remote.question(jsobj! {"activation" => owner}).await?;
                answer = remote.version(PROBE_TIMEOUT).await?;
            }
        }
        if answer.paused {
            self.vol.lock_or_recover().status.insert(id.to_string(), merged(before, jsobj! {"state" => "paused", "lastError" => Value::Null}));
            return Ok(None);
        }
        {
            let mut vol = self.vol.lock_or_recover();
            if answer.resting && answer.can_sync { vol.resting_peers.insert(id.to_owned()); }
            else { vol.resting_peers.remove(id); }
        }
        let (dv, ask_here) = self.blocking(|s| (s.sync_version(), s.ask_every_time())).await;
        let versions = format!("{dv}|{}", crate::jsjson::to_js_string(&answer.version));
        let first_sync = reached.get("firstSync").clone();
        let asking = !first_sync.truthy() && (ask_here || answer.ask);
        let withdrawn = {
            let mut vol = self.vol.lock_or_recover();
            if !asking && vol.questions.contains_key(id) {
                vol.questions.shift_remove(id);
                vol.decisions.remove(id);
                // Held back for the question; the data is to be merged now.
                vol.settled.remove(id);
                true
            } else {
                false
            }
        };
        if withdrawn {
            // The other device stops showing it too.
            self.publish_question(&remote, id, Some(answer.question.clone())).await;
        }
        let mut decision = if asking { self.decision_for(id, &answer.decision) } else { None };
        // An answer given here after the other side's state was read may be
        // later than one given there meanwhile: read it again; the first wins.
        if let Some((d, true)) = &decision {
            if d.get("at").as_f64().unwrap_or(0.0) >= started {
                let fresh = remote.version(PROBE_TIMEOUT).await?;
                if fresh.paused {
                    self.vol.lock_or_recover().status.insert(id.to_string(), merged(before, jsobj! {"state" => "paused", "lastError" => Value::Null}));
                    return Ok(None);
                }
                decision = self.decision_for(id, &fresh.decision);
            }
        }
        let answered_here = matches!(decision, Some((_, true)));
        if asking {
            self.publish_question(&remote, id, Some(answer.question.clone())).await;
        }
        let (screen, available) = self.availability();
        let blocked = !available || !answer.can_sync;
        let waiting_for_save = blocked && self.pending_ticket(id, &answer).is_some();
        let (settled_now, standby) = {
            let mut vol = self.vol.lock_or_recover();
            let settled = vol.settled.get(id) == Some(&versions) && decision.is_none();
            let standby = settled && waiting_for_save && !vol.questions.contains_key(id) && !vol.inbound_questions.contains_key(id);
            if settled && !standby {
                let state = if vol.questions.contains_key(id) { "waiting" } else { "idle" };
                vol.status.insert(id.to_string(), merged(before, jsobj! {"state" => state, "lastError" => Value::Null}));
            }
            (settled, standby)
        };
        if settled_now && !standby {
            self.other_device_first(id, false);
            self.tell_standby(&remote, id, None).await;
            self.confirm_pass(id, &remote, &answer).await;
            return Ok(None);
        }
        if self.other_device_first(id, answer.peer_pass && !first_sync.truthy() && !asking
            && !blocked && !standby && !self.is_active_handoff() && self.pending_ticket(id, &answer).is_none())
        {
            // The peer already has a bidirectional exchange underway.
            // Do not mark any files or entities synchronized until checked.
            *deferred = true;
            return Ok(None);
        }
        // Files first, so data that arrives next never points at a file this device lacks.
        let t_files = Instant::now();
        let sampled = files::Versions { here: dv.clone(), there: crate::jsjson::to_js_string(&answer.version) };
        let (files, verified) = if settled_now {
            (blobs::Counts::default(), sampled)
        } else {
            self.exchange_files(id, &remote, sampled, answer.blob_segments).await?
        };
        let versions = verified.all();
        log::debug!("[Sync] files {} ms", t_files.elapsed().as_millis());
        // A saved, open chat may send to a fully ready peer. Handoffs still
        // need two checkpoints and a receipt. Old peers retain the old gate.
        let auto = !first_sync.truthy() && !asking;
        let send_only = if auto && blocked && !waiting_for_save {
            match (available, answer.can_sync, answer.send_only) {
                (false, true, Some(_)) if self.source_only() => Some(Side::Local),
                (true, false, Some(true)) => Some(Side::Remote),
                _ => None,
            }
        } else { None };
        let here = if available { "ready" } else { screen };
        let there = if answer.can_sync { "ready" } else { answer.screen };
        if standby || (auto && blocked && send_only.is_none()) {
            let screens = jsobj! {"here" => here, "there" => there};
            if files.pulled > 0 || files.pushed > 0 {
                let entry = jsobj! {
                    "at" => started, "durationMs" => now_ms() - started, "peerId" => id, "peerName" => reached.get("name").clone(), "direction" => "outgoing",
                    "url" => reached.get("url").clone(), "ok" => true, "error" => Value::Null, "pulled" => 0.0, "pushed" => 0.0, "removedHere" => 0.0, "removedThere" => 0.0,
                    "files" => files.to_value(), "conflictCount" => 0.0, "conflicts" => Value::new_arr(), "changed" => true, "standby" => screens.clone(),
                };
                self.paired_history(&reached, entry).await;
            }
            self.vol.lock_or_recover().status.insert(id.to_string(), merged(before, jsobj! {"state" => "standby", "screens" => screens.clone(), "lastError" => Value::Null}));
            self.standby_wake.notify_one();
            self.tell_standby(&remote, id, Some((here, there))).await;
            return Ok(Some(jsobj! {"standby" => true, "screens" => screens, "files" => files.to_value()}));
        }
        let mut device_names = IndexMap::new();
        device_names.insert(self.device_id.clone(), self.device_name.clone());
        device_names.insert(id.to_string(), reached.get("name").as_str().unwrap_or("").to_string());
        let me = self.me();
        let me2 = self.me();
        let me3 = self.me();
        let pid = id.to_string();
        let paired_id = pid.clone();
        let paired_token = remote.token.clone();
        let opts = SyncOpts {
            first_sync: first_sync.as_str().map(str::to_string),
            copy_label: Box::new(move || me.copy_label()),
            device_names,
            now: None,
            on_progress: Box::new(move |phase, done, total| me2.set_progress(&pid, phase, done, total, None)),
            ask: asking,
            decision: decision.as_ref().map(|(d, _)| d.clone()),
            stopped: Arc::new(move || {
                !me3.writes_allowed() || me3.get_peers().get(&paired_id).get("token").as_str() != Some(&paired_token)
            }),
            auto: if auto { Some(self.change_margin()) } else { None },
            send_only,
            pending_chats: Some(self.vol.lock_or_recover().pending_chats.entry(id.to_owned()).or_default().clone()),
            ready: if auto {
                let me4 = self.me();
                Some(Arc::new(move || {
                    (me4.can_exchange() || (send_only == Some(Side::Local) && me4.source_only())) && !me4.ask_every_time()
                }))
            } else {
                None
            },
            clock: Some(answer.clock),
        };
        let local = ServerLocal(self.me(), Some(id.to_owned()));
        let t_once = Instant::now();
        let result = session::sync_once(&local, &remote, &opts).await?;
        if (opts.stopped)() { return Err(SyncError::coded("Sync stopped before completion", "SYNC_PAUSED")); }
        log::debug!("[Sync] sync_once {} ms", t_once.elapsed().as_millis());
        drop(opts);
        match result {
            Outcome::Question { mut question, stale, .. } => {
                // Which device was used more recently, for "recently used first".
                // Read again: the other device dated its latest changes only
                // when this pass read its index.
                let local_at = self.blocking(|s| s.last_used_at()).await;
                let (remote_at, clock) = match remote.version(PROBE_TIMEOUT).await {
                    Ok(fresh) => (fresh.last_used_at, fresh.clock.or(answer.clock)),
                    Err(_) => (answer.last_used_at, answer.clock),
                };
                question.set("recent", decide::recent_of(local_at, remote_at, clock, self.recent_margin()));
                self.set_question(&reached, question);
                self.finish_unapplied(id, &reached, &remote, &versions, decision.is_some(), true, before, started, &files, &answer).await;
                Ok(Some(jsobj! {"question" => true, "stale" => stale, "files" => files.to_value()}))
            }
            Outcome::Quiet { .. } => {
                {
                    let mut vol = self.vol.lock_or_recover();
                    vol.questions.shift_remove(id);
                    vol.decisions.remove(id);
                }
                self.finish_unapplied(id, &reached, &remote, &versions, decision.is_some(), false, before, started, &files, &answer).await;
                self.confirm_pass(id, &remote, &answer).await;
                Ok(None)
            }
            Outcome::Done(report) => {
                let rv = report_value(&report, &files);
                let was_asked = {
                    let mut vol = self.vol.lock_or_recover();
                    let was = vol.questions.contains_key(id);
                    vol.questions.shift_remove(id);
                    vol.decisions.remove(id);
                    vol.snoozed.remove(&format!("out:{id}"));
                    was
                };
                if was_asked || decision.is_some() {
                    self.publish_question(&remote, id, Some(answer.question.clone())).await;
                }
                if first_sync.truthy() {
                    let mut p = reached.clone();
                    p.delete("firstSync");
                    self.blocking(move |s| s.update_peer(&p)).await;
                }
                if files.incomplete {
                    self.vol.lock_or_recover().files_settled.remove(id);
                }
                // Use the versions sampled *with* the final two indexes.
                // A /version probe made after an edit could mark that unseen
                // edit as already synchronized. For old peers which cannot
                // attach a snapshot, a version read after a push is safe
                // only if a subsequent index still has the agreed revision.
                if report.diverged == 0 && !files.incomplete {
                    let here = report.snapshots.0.as_deref().unwrap_or(&dv);
                    let mut there = report.snapshots.1.clone().unwrap_or_else(|| crate::jsjson::to_js_string(&answer.version));
                    if report.snapshots.1.is_none() && report.pushed + report.removed_there > 0 {
                        if let Ok(sample) = remote.version(PROBE_TIMEOUT).await {
                            if !sample.paused && remote.index().await.is_ok_and(|i| i.rev == report.peer_revision) {
                                there = crate::jsjson::to_js_string(&sample.version);
                            }
                        }
                    }
                    if verified.covers(here, &there) {
                        self.vol.lock_or_recover().settled.insert(id.to_string(), format!("{here}|{there}"));
                        self.confirm_pass(id, &remote, &answer).await;
                    } else {
                        // The entity snapshots include files that arrived
                        // after our listings. Wake a pass before handoff.
                        self.vol.lock_or_recover().settled.remove(id);
                        self.pass_wake.notify_one();
                    }
                } else {
                    self.vol.lock_or_recover().settled.remove(id);
                }
                self.vol.lock_or_recover().status.insert(id.to_string(), jsobj! {"state" => "idle", "lastSyncAt" => now_ms(), "lastError" => Value::Null, "lastReport" => summarize(&rv)});
                self.watch_peer(id, &remote, answer.revision);
                self.tell_standby(&remote, id, None).await;
                // What this pass wrote is not a change to notice again.
                if let Some(ours) = &report.snapshots.0 {
                    self.vol.lock_or_recover().noticed_version = ours.rsplit_once('|').map(|(v, _)| v.to_owned());
                }
                let changed = report.pulled + report.pushed + report.removed_here + report.removed_there > 0 || files.pulled + files.pushed > 0;
                if changed {
                    log::info!(
                        "[Sync] {}: pulled {}, pushed {}, removed {}/{}, conflicts {}, files {}/{}",
                        peer_label(&reached), report.pulled, report.pushed, report.removed_here, report.removed_there, report.conflicts.len(), files.pulled, files.pushed
                    );
                }
                let conflicts = rv.get("conflicts").clone();
                let names = rv.get("names").clone();
                let short: Vec<Value> = conflicts.as_arr().map(|a| a.iter().take(20).map(|c| history_conflict(c, &names)).collect()).unwrap_or_default();
                let skipped_groups = rv.get("skipped").as_arr().filter(|a| !a.is_empty()).map(|a| {
                    let characters = a.iter().filter_map(Value::as_str).filter(|key| key.starts_with("cha:") || *key == "key:characters").count();
                    jsobj! {"characters" => characters as f64, "other" => (a.len() - characters) as f64}
                }).unwrap_or(Value::Undefined);
                let entry = jsobj! {
                    "at" => started, "durationMs" => now_ms() - started, "peerId" => id, "peerName" => reached.get("name").clone(), "direction" => "outgoing",
                    "url" => reached.get("url").clone(), "ok" => true, "error" => Value::Null,
                    "pulled" => report.pulled as f64, "pushed" => report.pushed as f64, "removedHere" => report.removed_here as f64, "removedThere" => report.removed_there as f64,
                    "files" => files.to_value(), "conflictCount" => attention_count(&conflicts), "conflicts" => Value::from(short),
                    "answer" => match &decision { Some((d, _)) => jsobj! {"choice" => d.get("choice").clone(), "via" => if d.get("via").is_nullish() { Value::Null } else { d.get("via").clone() }, "at" => d.get("at").clone(), "here" => answered_here}, None => Value::Null },
                    "changed" => changed || !report.conflicts.is_empty(),
                    "mode" => if first_sync.truthy() { "first" } else if auto { "auto" } else { "ask" },
                    "uncertain" => report.uncertain as f64,
                    "skippedGroups" => skipped_groups,
                };
                self.paired_history(&reached, entry).await;
                Ok(Some(rv))
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn finish_unapplied(&self, id: &str, reached: &Value, remote: &Remote, versions: &str, had_decision: bool, is_question: bool, before: &Value, started: f64, files: &blobs::Counts, answer: &VersionAnswer) {
        {
            let mut vol = self.vol.lock_or_recover();
            if had_decision {
                vol.decisions.remove(id);
            }
            if !files.incomplete {
                vol.settled.insert(id.to_string(), versions.to_string());
            }
        }
        let held = if had_decision || is_question { None } else { Some(answer.question.clone()) };
        self.publish_question(remote, id, held).await;
        self.vol.lock_or_recover().status.insert(id.to_string(), merged(before, jsobj! {"state" => if is_question { "waiting" } else { "idle" }, "lastError" => Value::Null}));
        self.tell_standby(remote, id, None).await;
        if files.pulled > 0 || files.pushed > 0 {
            let entry = jsobj! {
                "at" => started, "durationMs" => now_ms() - started, "peerId" => id, "peerName" => reached.get("name").clone(), "direction" => "outgoing",
                "url" => reached.get("url").clone(), "ok" => true, "error" => Value::Null, "pulled" => 0.0, "pushed" => 0.0, "removedHere" => 0.0, "removedThere" => 0.0,
                "files" => files.to_value(), "conflictCount" => 0.0, "conflicts" => Value::new_arr(), "changed" => true, "waiting" => is_question,
            };
            self.paired_history(&reached, entry).await;
        }
    }

    /// One pass over every paired device; never fails. Concurrent callers share the pass.
    pub(super) fn sync_all(&self) -> Shared<BoxFuture<'static, Value>> {
        self.start_pass(false).0
    }

    pub(super) fn sync_background(&self) -> Shared<BoxFuture<'static, Value>> {
        self.start_pass(true).0
    }

    /// A manual run must own a new pass. Merely joining a background pass
    /// can skip every peer on cooldown or use a snapshot from before Save.
    /// A wakeup racing this request may win the slot more than once.
    pub(super) async fn manual_pass(&self, quick: bool) -> (Value, Value) {
        let mut previous = Value::new_obj();
        loop {
            let (pending, started) = self.start_pass(false);
            if started {
                return (previous, pending.await);
            }
            let joined = pending.await;
            if let Some(reports) = joined.as_obj() {
                for (id, report) in reports.iter().filter(|(_, v)| v.truthy()) {
                    let retained = after_recheck(previous.get(id), report).clone();
                    previous.set(id, retained);
                }
            }
            // A late automatic completion may have put back the agreement
            // the user's explicit full repair invalidated.
            if !quick {
                let mut v = self.vol.lock_or_recover();
                v.settled.clear();
                v.files_settled.clear();
            }
            if self.is_offline_halted() {
                self.resume_offline_search();
            }
        }
    }

    fn start_pass(&self, background: bool) -> (Shared<BoxFuture<'static, Value>>, bool) {
        let mut running = self.running.lock_or_recover();
        if let Some(r) = running.as_ref() {
            return (r.clone(), false);
        }
        let me = self.me();
        let fut: BoxFuture<'static, Value> = async move {
            let mut reports = Obj::new();
            let mut ran_any_peer = false;
            let paused = me.blocking(|s| s.paused_since()).await.is_some();
            if !paused && !me.updating() && !me.locked() && (!background || !me.is_offline_halted()) {
                let started_epoch = me.vol.lock_or_recover().resume_epoch;
                let peers = me.blocking(|s| s.get_peers()).await;
                if let Some(o) = peers.as_obj() {
                    // Overlap only the small GETs. The shared database, undo
                    // point, progress and merge bases still have one writer.
                    let now = Instant::now();
                    let inputs: Vec<_> = {
                        let mut v = me.vol.lock_or_recover();
                        let restored = std::mem::take(&mut v.network_restored);
                        let immediate = !background || restored;
                        let mut chosen = Vec::new();
                        for (pid, peer) in o.iter() {
                            if !immediate {
                                if v.reconnecting.contains_key(pid.as_str())
                                    || v.quiet_probing.contains(pid.as_str())
                                    || v.turns.waiting(pid.as_str(), now, v.transfers.has_peer(pid.as_str()) || v.activity.has_peer(pid.as_str()))
                                    || v.retries.get(pid.as_str()).is_some_and(|r| r.quiet_cooling_down(now))
                                {
                                    continue;
                                }
                            } else {
                                if let Some(task) = v.reconnecting.remove(pid.as_str()) {
                                    task.abort();
                                }
                                if let Some(r) = v.retries.get_mut(pid.as_str()) {
                                    r.clear_quiet_cooldown();
                                }
                            }
                            if let Some(retry) = v.retries.get_mut(pid.as_str()) {
                                retry.recovered = false;
                            }
                            chosen.push((pid.clone(), peer.clone()));
                        }
                        chosen
                    };
                    let total_peers = inputs.len();
                    ran_any_peer = total_peers > 0;
                    let mut any_reachable = false;
                    let mut aborted_early = false;
                    let mut ready = stream::iter(inputs).map(|(pid, peer)| {
                        let sync = me.clone();
                        async move {
                            let may_yield = background && !peer.get("firstSync").truthy();
                            let attempt = coordination::Attempt::start(&sync, pid.as_str(), may_yield);
                            let probe = sync.connect(&peer).await;
                            (pid, peer, probe, attempt)
                        }
                    }).buffer_unordered(4);
                    while let Some((pid, peer, probe, _attempt)) = ready.next().await {
                        if me.updating() || me.blocking(|s| s.paused_since().is_some()).await {
                            aborted_early = true;
                            break;
                        }
                        let r = me.sync_connected(peer, false, Some(probe)).await;
                        match &r {
                            Ok(_) => any_reachable = true,
                            Err(e) if !e.offline => any_reachable = true,
                            Err(_) => {}
                        }
                        reports.insert(pid, r.ok().flatten().unwrap_or(Value::Null));
                    }
                    if total_peers > 0 && !aborted_early {
                        if !any_reachable {
                            // Require 3 consecutive all-offline passes (and no concurrent
                            // resume/inbound peer) before latching low-power offline mode
                            // (DB cache eviction; quiet periodic rediscovery still runs).
                            let should_halt = {
                                let mut vol = me.vol.lock_or_recover();
                                let all_offline = o.keys().all(|pid| {
                                    !vol.watching.contains_key(pid.as_str())
                                        && !vol.reconnecting.contains_key(pid.as_str())
                                        && !vol.has_active_transfer(pid.as_str())
                                        && matches!(vol.status.get(pid.as_str()).and_then(|s| s.get("state").as_str()), None | Some("offline"))
                                });
                                if all_offline && vol.resume_epoch == started_epoch && vol.reconnecting.is_empty() {
                                    vol.offline_strikes = vol.offline_strikes.saturating_add(1);
                                    vol.offline_strikes >= 3
                                } else {
                                    false
                                }
                            };
                            if should_halt {
                                me.halt_offline_search();
                            }
                        } else {
                            me.clear_offline_halt();
                        }
                    }
                }
            }
            *me.running.lock_or_recover() = None;
            if ran_any_peer {
                me.notify_ui();
            }
            Value::from(reports)
        }
        .boxed();
        let shared = fut.shared();
        *running = Some(shared.clone());
        // Run it even when nobody awaits.
        let s2 = shared.clone();
        tokio::spawn(async move {
            s2.await;
        });
        (shared, true)
    }

    pub(super) fn question_list(&self, peers: &Value, tokens: &Value) -> Vec<Value> {
        let vol = self.vol.lock_or_recover();
        let mut out = Vec::new();
        for (pid, q) in vol.questions.iter() {
            if !peers.has(pid) {
                continue;
            }
            let sig = q.get("signature").clone();
            let pname = peers.get(pid).get("name");
            let name = if pname.truthy() { pname.clone() } else if q.get("peerName").truthy() { q.get("peerName").clone() } else { Value::from(pid.as_str()) };
            let answered = vol.decisions.get(pid).filter(|d| crate::sync::entities::strict_eq(d.get("signature"), &sig)).map(|d| d.get("choice").clone()).unwrap_or(Value::Null);
            let mut e = q.clone();
            e.set("role", "outgoing".into());
            e.set("peerId", Value::from(pid.as_str()));
            e.set("peerName", name);
            e.set("snoozed", Value::Bool(vol.snoozed.get(&format!("out:{pid}")).map(|s| Some(s.as_str()) == sig.as_str()).unwrap_or(false)));
            e.set("answered", answered);
            e.set("peerPaused", Value::Bool(vol.status.get(pid).map(|s| s.get("state").as_str() == Some("paused")).unwrap_or(false)));
            out.push(e);
        }
        for (did, q) in vol.inbound_questions.iter() {
            let sig = q.get("signature").clone();
            let name = tokens
                .as_obj()
                .and_then(|o| o.values().find(|d| d.get("deviceId").as_str() == Some(did.as_str())).map(|d| d.get("name").clone()))
                .filter(|n| n.truthy())
                .unwrap_or_else(|| Value::from(did.as_str()));
            let answered = vol.inbound_decisions.get(did).map(|d| decide::flip_decision(d).get("choice").clone()).unwrap_or(Value::Null);
            let mut e = q.clone();
            e.set("role", "incoming".into());
            e.set("peerId", Value::from(did.as_str()));
            e.set("peerName", name);
            e.set("snoozed", Value::Bool(vol.snoozed.get(&format!("in:{did}")).map(|s| Some(s.as_str()) == sig.as_str()).unwrap_or(false)));
            e.set("answered", answered);
            e.set("peerPaused", Value::Bool(vol.inbound_paused.contains(did)));
            out.push(e);
        }
        out
    }

    pub(super) async fn probe_address(&self, url: &str) -> Value {
        let start = Instant::now();
        let resp = match self.client.get(format!("{url}/api/sync/hello")).timeout(Duration::from_secs(6)).send().await {
            Ok(r) => r,
            Err(e) => {
                let ms = start.elapsed().as_millis() as f64;
                let (code, msg) = if e.is_timeout() {
                    ("TIMEOUT", "The operation was aborted due to timeout")
                } else {
                    ("UNREACHABLE", "fetch failed")
                };
                return jsobj! {"ok" => false, "code" => code, "error" => msg, "ms" => ms};
            }
        };
        let status = resp.status();
        let mut r = resp;
        let mut bytes = bytes::BytesMut::new();
        while let Some(chunk) = match r.chunk().await {
            Ok(c) => c,
            Err(e) => {
                let ms = start.elapsed().as_millis() as f64;
                let (code, msg) = if e.is_timeout() {
                    ("TIMEOUT", "The operation was aborted due to timeout")
                } else {
                    ("UNREACHABLE", "fetch failed")
                };
                return jsobj! {"ok" => false, "code" => code, "error" => msg, "ms" => ms};
            }
        } {
            if bytes.len() + chunk.len() > 16 * 1024 {
                let ms = start.elapsed().as_millis() as f64;
                return jsobj! {"ok" => false, "code" => "NOT_A_DEVICE", "error" => "That address is not a compatible device.", "ms" => ms};
            }
            bytes.extend_from_slice(&chunk);
        }
        let ms = start.elapsed().as_millis() as f64;
        let hello = crate::jsjson::parse(&bytes).unwrap_or_else(|_| Value::new_obj());
        if !status.is_success() || hello.get("app").as_str() != Some(APP_TAG) {
            return jsobj! {"ok" => false, "code" => "NOT_A_DEVICE", "error" => "That address is not a compatible device.", "ms" => ms};
        }
        let protocol = hello.get("protocol").as_f64();
        let compatible = protocol == Some(PROTOCOL as f64);
        let did = hello.get("deviceId").as_str().unwrap_or("").to_string();
        let name = hello.get("name").as_str().unwrap_or("").to_string();
        let is_self = !did.is_empty() && did == self.device_id;
        let did_check = did.clone();
        let paired = if did_check.is_empty() {
            false
        } else {
            self.blocking(move |s| s.get_peers().has(&did_check)).await
        };
        jsobj! {
            "ok" => true,
            "deviceId" => did.as_str(),
            "name" => name.as_str(),
            "protocol" => protocol.map(Value::Num).unwrap_or(Value::Null),
            "compatible" => compatible,
            "isSelf" => is_self,
            "paired" => paired,
            "ms" => ms,
        }
    }

    pub(super) async fn pair_with(&self, url: &str, password: &str) -> Result<Value, SyncError> {
        let read_bounded = |mut r: reqwest::Response, limit: usize| async move {
            let status = r.status();
            let ok = status.is_success();
            let mut bytes = bytes::BytesMut::new();
            while let Some(chunk) = r.chunk().await.map_err(|e| transport_error("", e))? {
                if bytes.len() + chunk.len() > limit {
                    return Err(SyncError::coded("That address is not a compatible device.", "NOT_A_DEVICE"));
                }
                bytes.extend_from_slice(&chunk);
            }
            Ok::<_, SyncError>((status.as_u16(), ok, crate::jsjson::parse(&bytes).unwrap_or_else(|_| Value::new_obj())))
        };
        // Retry once on transient timeout/connect failure (e.g. Tailscale DERP
        // cold wake-up or phone Wi-Fi radio resume) before surfacing timeout.
        let get_retry = |path: &'static str, timeout: Duration| {
            let client = self.client.clone();
            let full_url = format!("{url}{path}");
            async move {
                for attempt in 0..2 {
                    match client.get(&full_url).timeout(timeout).send().await {
                        Ok(r) => return Ok(r),
                        Err(e) if attempt == 0 => {
                            let _ = e;
                            tokio::time::sleep(Duration::from_millis(600)).await;
                        }
                        Err(e) => return Err(transport_error("", e)),
                    }
                }
                unreachable!()
            }
        };
        let post_retry = |path: &'static str, body: Value, token: Option<&str>, timeout: Duration, retries: usize| {
            let client = self.client.clone();
            let full_url = format!("{url}{path}");
            let payload = crate::jsjson::to_vec(&body);
            let token_owned = token.map(str::to_string);
            async move {
                for attempt in 0..=retries {
                    let mut r = client
                        .post(&full_url)
                        .timeout(timeout)
                        .header("content-type", "application/json")
                        .body(payload.clone());
                    if let Some(ref t) = token_owned {
                        r = r.header("risu-auth", t.as_str());
                    }
                    match r.send().await {
                        Ok(resp) => return Ok(resp),
                        Err(e) if attempt < retries => {
                            let _ = e;
                            tokio::time::sleep(Duration::from_millis(600)).await;
                        }
                        Err(e) => return Err(transport_error("", e)),
                    }
                }
                unreachable!()
            }
        };
        let (_, ok, hello) = read_bounded(get_retry("/api/sync/hello", Duration::from_secs(12)).await?, 16 * 1024).await?;
        if !ok || hello.get("app").as_str() != Some(APP_TAG) {
            return Err(SyncError::coded("That address is not a compatible device.", "NOT_A_DEVICE"));
        }
        if hello.get("protocol").as_f64() != Some(PROTOCOL as f64) {
            return Err(SyncError::coded("The other device runs an incompatible version.", "PROTOCOL_MISMATCH"));
        }
        let (login_status, ok, login) =
            read_bounded(post_retry("/api/login", jsobj! {"password" => sha256_hex(password)}, None, Duration::from_secs(20), 1).await?, 64 * 1024).await?;
        if login_status == 429 {
            return Err(SyncError::coded("Too many login attempts. Please wait 30 seconds and try again.", "RATE_LIMITED"));
        }
        let token = login.get("token");
        if !ok || !token.truthy() {
            return Err(SyncError::coded("The password was not accepted.", "BAD_PASSWORD"));
        }
        let token = crate::jsjson::to_js_string(token);
        let (_, ok, paired) = read_bounded(
            post_retry("/api/sync/pair", jsobj! {"deviceId" => self.device_id.as_str(), "name" => self.device_name.as_str()}, Some(&token), Duration::from_secs(30), 1).await?,
            64 * 1024,
        )
        .await?;
        if !ok || !paired.get("token").truthy() {
            return Err(SyncError::coded("Pairing was refused.", "PAIR_REFUSED"));
        }
        Ok(jsobj! {
            "id" => paired.get("deviceId").clone(), "name" => paired.get("name").clone(), "url" => url, "token" => paired.get("token").clone(),
            "addresses" => if paired.get("addresses").is_arr() { paired.get("addresses").clone() } else { Value::new_arr() },
        })
    }

    pub(super) fn lan_router(self: &Arc<Self>) -> Router {
        let weak = Arc::downgrade(self);
        peer_routes(Router::new())
            .route("/api/login", post(crate::routes::auth::login))
            .fallback(lan_fallback)
            .layer(Extension(SyncRef(weak)))
            .layer(axum::middleware::from_fn(express::express_layer))
            .with_state(self.state.clone())
    }
}

pub(super) fn peer_label(peer: &Value) -> String {
    let n = peer.get("name");
    if n.truthy() {
        crate::jsjson::to_js_string(n)
    } else {
        crate::jsjson::to_js_string(peer.get("id"))
    }
}

trait StrLike {
    fn is_str_like(&self) -> bool;
}
impl StrLike for Value {
    fn is_str_like(&self) -> bool {
        matches!(self, Value::Str(_))
    }
}

async fn lan_fallback(req: Request) -> Resp {
    express::not_found(req).await
}
