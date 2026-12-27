//! Port of `server/node/sync/session.cjs`: one sync pass between this device
//! (`local`) and another (`remote`), both behind [`SyncSide`] so `remote` can
//! be an in-memory store in tests and an HTTP client in the server.

use super::decide;
use super::entities::{entity_hash, Entities};
use super::index::Index;
use super::reconcile::{find_shape_mismatches, merge_orders, reconcile, Base, Conflict, Opts, Pick, Side};
use super::store::{ApplyResult, Change, IndexResult, Upsert};
use crate::value::{Obj, Value};
use indexmap::{IndexMap, IndexSet};
use std::future::Future;
use std::borrow::Cow;
use std::sync::Arc;

mod plan;
mod pending;
mod copies;
pub use pending::PendingChats;

pub const MAX_ATTEMPTS: u32 = 4;
pub const FIRST_SYNC_MODES: [&str; 4] = ["adopt-remote", "adopt-local", "merge-local", "merge-remote"];

#[derive(Debug, Clone, Default)]
pub struct SyncError {
    pub message: String,
    pub code: Option<String>,
    /// Network-level failure (Node `isOffline`): timeouts, refused connections, fetch failures.
    pub offline: bool,
    pub status: Option<u16>,
    /// SYNC_NOT_READY: which side's screens refused ("local" | "remote").
    pub side: Option<String>,
}

impl SyncError {
    pub fn new(message: impl Into<String>) -> SyncError {
        SyncError { message: message.into(), ..Default::default() }
    }
    pub fn coded(message: impl Into<String>, code: &str) -> SyncError {
        SyncError { message: message.into(), code: Some(code.into()), ..Default::default() }
    }
    pub fn offline(message: impl Into<String>) -> SyncError {
        SyncError { message: message.into(), offline: true, ..Default::default() }
    }
}

impl std::fmt::Display for SyncError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl From<String> for SyncError {
    fn from(m: String) -> Self {
        SyncError::new(m)
    }
}

/// A conditional agreement is accepted against the base we compared, or
/// against a still-current snapshot when recovering a lost acknowledgement.
/// It never claims that a newer, unseen edit was part of the agreement.
pub struct BaseCheck {
    pub previous: Option<String>,
    pub snapshot: Option<String>,
}

pub(crate) fn base_digest(base: &Base) -> String {
    let mut pairs: Vec<_> = base.iter().map(|(id, h)| (id.as_str(), h.as_str())).collect();
    pairs.sort_by(|a, b| super::entities::js_cmp(a.0, b.0));
    super::entities::hash_pairs(&pairs)
}

pub trait SyncSide: Sync {
    /// The configured peer, when known. The returned index must still
    /// identify this device before any comparison or write.
    fn peer_hint(&self) -> Option<&str> { None }
    fn index(&self) -> impl Future<Output = Result<IndexResult, SyncError>> + Send;
    /// Recheck an automatic exchange after reading the entities. An earlier
    /// version probe can predate a switch to asking before each sync.
    fn check_automatic(&self, _sending_only: bool) -> impl Future<Output = Result<(), SyncError>> + Send {
        std::future::ready(Ok(()))
    }
    fn entities(&self, ids: Vec<String>) -> impl Future<Output = Result<IndexMap<String, Value>, SyncError>> + Send;
    fn apply(&self, change: Change) -> impl Future<Output = Result<ApplyResult, SyncError>> + Send;
    /// False means another pass superseded this one. Re-read both indexes.
    fn set_base(&self, peer: &str, base: Arc<Base>, check: BaseCheck) -> impl Future<Output = Result<bool, SyncError>> + Send;
}

/// The local side also keeps the bases.
pub trait LocalSide: SyncSide {
    fn get_base(&self, peer: &str) -> impl Future<Output = Result<Option<Arc<Base>>, SyncError>> + Send;
}

pub struct SyncOpts<'a> {
    pub first_sync: Option<String>,
    pub copy_label: Box<dyn Fn() -> String + Send + Sync + 'a>,
    pub device_names: IndexMap<String, String>,
    pub now: Option<Box<dyn Fn() -> f64 + Send + Sync + 'a>>,
    pub on_progress: Box<dyn Fn(&str, f64, f64) + Send + Sync + 'a>,
    pub ask: bool,
    pub decision: Option<Value>,
    pub stopped: Arc<dyn Fn() -> bool + Send + Sync>,
    /// Automatic sync (0.6.0): Some(margin) — where both changed, the side
    /// that changed it later wins (decide::change_order).
    pub auto: Option<f64>,
    /// An open chat offered a saved snapshot. Never write back to that side,
    /// even if a retry computes a different plan.
    pub send_only: Option<Side>,
    pub pending_chats: Option<Arc<PendingChats>>,
    /// Asked right before each side writes (this side directly, the other
    /// through apply's requireReady); false aborts with SYNC_NOT_READY.
    pub ready: Option<std::sync::Arc<dyn Fn() -> bool + Send + Sync>>,
    /// Other clock − this clock. None: same clock (tests); Some(None): not
    /// known, `m` times are not carried.
    pub clock: Option<Option<decide::Clock>>,
}

impl<'a> Default for SyncOpts<'a> {
    fn default() -> Self {
        SyncOpts {
            first_sync: None,
            copy_label: Box::new(|| "충돌 사본".to_string()),
            device_names: IndexMap::new(),
            now: None,
            on_progress: Box::new(|_, _, _| {}),
            ask: false,
            decision: None,
            stopped: Arc::new(|| false),
            auto: None,
            send_only: None,
            pending_chats: None,
            ready: None,
            clock: None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Report {
    pub peer: String,
    pub snapshots: (Option<String>, Option<String>),
    pub peer_revision: String,
    pub pulled: usize,
    pub pushed: usize,
    pub removed_here: usize,
    pub removed_there: usize,
    pub conflicts: Vec<Conflict>,
    pub skipped: Vec<String>,
    pub diverged: usize,
    pub attempts: u32,
    pub auto: bool,
    /// Of `pulled`, other devices' "what I had open" rows (no reload needed).
    pub rows_pulled: usize,
    /// Conflicts whose order could not be told (automatic sync).
    pub uncertain: usize,
    /// Conflict id -> name, for the history.
    pub names: IndexMap<String, String>,
}

#[derive(Debug, Clone)]
pub enum Outcome {
    /// Nothing applied; the user must answer.
    Question { peer: String, question: Value, stale: bool, attempts: u32 },
    /// Only device rows differ: nothing applied, nothing asked.
    Quiet { peer: String, attempts: u32 },
    Done(Report),
}

pub async fn sync_once<L: LocalSide, R: SyncSide>(local: &L, remote: &R, opts: &SyncOpts<'_>) -> Result<Outcome, SyncError> {
    let mut attempt = 1;
    let mut peer = remote.peer_hint().filter(|s| !s.is_empty()).map(str::to_owned);
    loop {
        (opts.on_progress)("compare", 0.0, 1.0);
        if peer.is_none() {
            // Discovery only. Do not compare that older frame against a
            // receipt which may have advanced while the request was in flight.
            peer = Some(remote.index().await?.device_id);
        }
        let id = peer.as_deref().filter(|s| !s.is_empty()).ok_or_else(|| SyncError::new("missing peer id"))?;
        if let Some(mut out) = attempt_sync(local, remote, opts, id).await? {
            match &mut out {
                Outcome::Question { attempts, .. } | Outcome::Quiet { attempts, .. } => *attempts = attempt,
                Outcome::Done(r) => r.attempts = attempt,
            }
            return Ok(out);
        }
        if attempt >= MAX_ATTEMPTS {
            return Err(SyncError::coded("Data kept changing during sync; will retry later.", "SYNC_BUSY"));
        }
        attempt += 1;
    }
}

fn live_hashes(entries: &Index) -> Base {
    entries.iter().filter_map(|(id, e)| e.h.clone().map(|h| (id.clone(), h))).collect()
}

fn expectation(index: &Index, upserts: &IndexMap<String, Upsert>, removes: &[String], reused: &IndexSet<String>) -> IndexMap<String, Option<String>> {
    let mut expect = IndexMap::new();
    for id in upserts.keys().chain(removes.iter()).chain(reused.iter()) {
        expect.insert(id.clone(), index.get(id.as_str()).and_then(|e| e.h.clone()));
    }
    expect
}

/// Compare and fetch are separate HTTP requests. A source edit, deletion,
/// or a missing chunk invalidates the entire plan, including a question the
/// user has not yet seen. Never apply an unreviewed newer value under an
/// earlier choice. Check reconstructed block transfers here too.
async fn read_planned(side: &impl SyncSide, index: &IndexResult, mut ids: Vec<String>) -> Result<Option<Entities>, SyncError> {
    ids.retain(|id| index.entries.get(id).is_some_and(|e| e.h.is_some()));
    if ids.is_empty() { return Ok(Some(Entities::new())); }
    let values = side.entities(ids.clone()).await?;
    if values.len() != ids.len() { return Ok(None); }
    let entries = index.entries.clone();
    tokio::task::spawn_blocking(move || {
        for id in ids {
            let v = values.get(&id)?;
            if entries.get(&id)?.h.as_deref()? != entity_hash(&id, v) { return None; }
        }
        Some(values)
    }).await.map_err(|e| SyncError::new(e.to_string()))
}

async fn ask<L: LocalSide, R: SyncSide>(diff: &decide::Diff, li: &IndexResult, ri: &IndexResult, local: &L, remote: &R, stale: bool) -> Result<Option<Outcome>, SyncError> {
    let (lw, rw) = decide::question_wants(diff);
    let (lv, rv) = tokio::join!(read_planned(local, li, lw), read_planned(remote, ri, rw));
    let (Some(lv), Some(rv)) = (lv?, rv?) else { return Ok(None) };
    let question = decide::build_question(diff, &li.entries, &ri.entries, &lv, &rv);
    Ok(Some(Outcome::Question { peer: ri.device_id.clone(), question, stale, attempts: 0 }))
}

async fn after_write(side: &impl SyncSide, wrote: bool, index: Option<IndexResult>) -> Result<Option<IndexResult>, SyncError> {
    if wrote && index.is_none() { return side.index().await.map(Some); }
    Ok(index)
}

async fn attempt_sync<L: LocalSide, R: SyncSide>(local: &L, remote: &R, opts: &SyncOpts<'_>, peer: &str) -> Result<Option<Outcome>, SyncError> {
    let progress = &opts.on_progress;
    // Pin the receipt BEFORE reading either index. Otherwise a concurrent
    // pass can publish a new base between those reads and get rolled back
    // by the older frames, even when the compare-and-set itself succeeds.
    // A pending first-sync choice ignores a forgotten pairing's old base.
    let original_base = if opts.first_sync.is_some() { None } else { local.get_base(peer).await? };
    let (li, ri) = tokio::join!(local.index(), remote.index());
    let (li, ri) = (li?, ri?);
    if ri.device_id != peer || li.device_id == peer || li.device_id.is_empty() {
        return Err(SyncError::new("unexpected sync peer"));
    }
    let pending = opts.pending_chats.as_ref().filter(|_| {
        opts.auto.is_some() && !opts.ask && opts.decision.is_none() && opts.first_sync.is_none()
    });
    let policy = plan::Policy::from(opts);
    let action = {
        let (left, right, mut previous) = (li.clone(), ri.clone(), original_base.clone());
        let retry = pending.cloned().zip(opts.send_only);
        tokio::task::spawn_blocking(move || {
            if let (Some((receipts, source)), Some(base)) = (retry, previous.as_mut()) {
                let (from, to) = if source == Side::Local { (&left, &right) } else { (&right, &left) };
                receipts.compare_from(source, base, &from.entries, &to.entries);
            }
            plan::compare(&left, &right, previous.as_deref(), &policy)
        })
            .await.map_err(|e| SyncError::new(e.to_string()))??
    };
    let plan::Transfer { mut plan, copy_slots, need_local, need_remote, clock } = match action {
        plan::Action::Ask { diff, stale } => return ask(&diff, &li, &ri, local, remote, stale).await,
        plan::Action::Quiet => return Ok(Some(Outcome::Quiet { peer: ri.device_id.clone(), attempts: 0 })),
        plan::Action::Transfer(transfer) => *transfer,
    };
    let not_ready = |side: &str| {
        let mut e = SyncError::coded("Waiting for a screen to finish editing.", "SYNC_NOT_READY");
        e.side = Some(side.to_string());
        e
    };
    if let Some(source) = opts.send_only {
        let reverse = if source == Side::Local { &plan.to_local } else { &plan.to_remote };
        // A copy or list merge writes on both devices. Even a conflict with a
        // clear winner must wait until both devices can participate normally.
        if !reverse.upsert.is_empty() || !reverse.remove.is_empty() || !plan.conflicts.is_empty()
            || !plan.copies.is_empty() || !plan.merges.is_empty() || !plan.skipped.is_empty() {
            return Err(not_ready(source.name()));
        }
    }
    progress("compare", 1.0, 1.0);
    let wanted = (need_local.len() + need_remote.len()) as f64;
    progress("transfer", 0.0, wanted);
    let (local_values, remote_values) = tokio::join!(
        read_planned(local, &li, need_local),
        read_planned(remote, &ri, need_remote)
    );
    let (Some(local_values), Some(remote_values)) = (local_values?, remote_values?) else { return Ok(None) };
    progress("transfer", wanted, wanted);

    let (plan, local_values, remote_values, resolved) = if copy_slots.is_empty() {
        (plan, local_values, remote_values, copies::Resolution::default())
    } else {
        let prior = original_base.clone().filter(|_| opts.auto.is_some() && !opts.ask && opts.decision.is_none());
        let prefer_local = li.device_id < ri.device_id;
        tokio::task::spawn_blocking(move || {
            let resolved = copies::resolve(&mut plan, copy_slots, &local_values, &remote_values, prior.as_deref(), prefer_local);
            (plan, local_values, remote_values, resolved)
        }).await.map_err(|e| SyncError::new(e.to_string()))?
    };

    let time_of = |index: &IndexResult, id: &str| index.entries.get(id).and_then(|e| e.t);
    // When it really changed, converted to the receiving side's clock.
    let changed_of = |index: &IndexResult, id: &str| index.entries.get(id).and_then(|e| e.m);
    let in_local_clock = |m: Option<f64>| -> Option<f64> { clock.and_then(|c| m.filter(|m| m.is_finite()).map(|m| js_round(m - c.offset))) };
    let in_remote_clock = |m: Option<f64>| -> Option<f64> { clock.and_then(|c| m.filter(|m| m.is_finite()).map(|m| js_round(m + c.offset))) };
    let mut to_local: IndexMap<String, Upsert> = IndexMap::new();
    let mut to_remote: IndexMap<String, Upsert> = IndexMap::new();
    for id in &plan.to_local.upsert {
        let Some(v) = remote_values.get(id) else {
            return Ok(None);
        };
        to_local.insert(id.clone(), Upsert { v: v.clone(), t: time_of(&ri, id), m: in_local_clock(changed_of(&ri, id)) });
    }
    for id in &plan.to_remote.upsert {
        let Some(v) = local_values.get(id) else {
            return Ok(None);
        };
        to_remote.insert(id.clone(), Upsert { v: v.clone(), t: time_of(&li, id), m: in_remote_clock(changed_of(&li, id)) });
    }
    for (id, first) in &plan.merges {
        let (a, b) = if *first == Side::Local { (&local_values, &remote_values) } else { (&remote_values, &local_values) };
        let (Some(av), Some(bv)) = (a.get(id), b.get(id)) else {
            return Ok(None);
        };
        let merged = merge_orders(av, bv);
        let t = time_of(&li, id).unwrap_or(0.0).max(time_of(&ri, id).unwrap_or(0.0));
        let m = match (changed_of(&li, id).filter(|m| m.is_finite()), in_local_clock(changed_of(&ri, id))) {
            (Some(a), Some(b)) => Some(a.max(b)),
            (a, b) => a.or(b),
        };
        to_local.insert(id.clone(), Upsert { v: merged.clone(), t: Some(t), m });
        to_remote.insert(id.clone(), Upsert { v: merged, t: Some(t), m: in_remote_clock(m) });
    }
    for (id, loser) in &plan.copies {
        let values = if *loser == Side::Local { &local_values } else { &remote_values };
        let Some(chat) = values.get(id).filter(|c| c.truthy()) else {
            return Ok(None);
        };
        let loser_index = if *loser == Side::Local { &li } else { &ri };
        let loser_id = loser_index.device_id.clone();
        let entity_id = resolved.targets[id].clone();
        let copy_id = entity_id.rsplit_once(':').expect("copy key").1;
        let label = (opts.copy_label)();
        let colon = id.rfind(':').unwrap();
        let from = opts.device_names.get(&loser_id).filter(|n| !n.is_empty()).cloned().unwrap_or(loser_id);
        let mut marker = Obj::new();
        marker.insert("of", Value::from(&id[colon + 1..]));
        marker.insert("from", Value::from(from));
        marker.insert("at", Value::Num(opts.now.as_ref().map(|n| n()).unwrap_or_else(|| crate::auth::now_ms() as f64)));
        let name = chat.get("name");
        let name = if name.is_nullish() { String::new() } else { crate::jsjson::to_js_string(name) };
        let mut copy = match chat {
            Value::Obj(o) => (**o).clone(),
            _ => Obj::new(),
        };
        copy.insert("id", Value::from(copy_id));
        copy.insert("name", Value::from(format!("{name} ({label})").trim_matches(is_js_trim).to_string()));
        copy.insert("syncConflict", Value::from(marker));
        let copy = Value::from(copy);
        let t = time_of(loser_index, id);
        // The copy holds the loser's version: it last changed when that did.
        let m = if *loser == Side::Local { changed_of(&li, id) } else { in_local_clock(changed_of(&ri, id)) };
        to_local.insert(entity_id.clone(), Upsert { v: copy.clone(), t, m });
        to_remote.insert(entity_id, Upsert { v: copy, t, m: in_remote_clock(m) });
    }

    progress("apply", 0.0, 2.0);
    let stop_if_resting = || -> Result<(), SyncError> {
        if (opts.stopped)() {
            return Err(SyncError::coded("This device is resting.", "SYNC_PAUSED"));
        }
        Ok(())
    };
    // A character's lastInteraction (left out of its hash) goes along with
    // whatever of that character this pass moves: both sides keep the later.
    let cha_of = |id: &str| -> Option<String> {
        if let Some(c) = id.strip_prefix("char:") {
            return Some(c.to_string());
        }
        if let Some(c) = id.strip_prefix("chats:") {
            return Some(c.to_string());
        }
        let rest = id.strip_prefix("chat:")?;
        Some(rest[..rest.find(':').unwrap_or(rest.len())].to_string())
    };
    let mut touched: IndexSet<String> = IndexSet::new();
    for id in to_local.keys().chain(to_remote.keys()) {
        if let Some(c) = cha_of(id) {
            touched.insert(c);
        }
    }
    let mut last_interaction: IndexMap<String, f64> = IndexMap::new();
    for cha in &touched {
        let id = format!("char:{cha}");
        let times = [li.entries.get(&id).and_then(|e| e.l), ri.entries.get(&id).and_then(|e| e.l)];
        if let Some(at) = times.into_iter().flatten().filter(|n| n.is_finite()).reduce(f64::max) {
            last_interaction.insert(cha.clone(), at);
        }
    }
    stop_if_resting()?;
    let remove_remote: Vec<String> = plan.to_remote.remove.iter().cloned().collect();
    let remove_local: Vec<String> = plan.to_local.remove.iter().cloned().collect();
    let pushed = to_remote.len();
    let pulled = to_local.len();
    let rows_pulled = to_local.keys().filter(|id| id.starts_with("device:")).count();
    let remote_wrote = !to_remote.is_empty() || !remove_remote.is_empty();
    let local_wrote = !to_local.is_empty() || !remove_local.is_empty();
    if let Some(source) = opts.send_only {
        if (source == Side::Local && local_wrote) || (source == Side::Remote && remote_wrote) {
            return Err(not_ready(source.name()));
        }
    }
    if opts.auto.is_some() && (local_wrote || remote_wrote) {
        remote.check_automatic(opts.send_only == Some(Side::Remote)).await?;
        local.check_automatic(opts.send_only == Some(Side::Local)).await?;
        stop_if_resting()?;
    }
    if opts.ready.as_ref().is_some_and(|ready| !ready()) {
        return Err(not_ready("local"));
    }
    let mut remote_after_write = None;
    let mut local_after_write = None;
    if let (Some(receipts), Some(source), Some(base)) = (pending, opts.send_only, original_base.as_deref()) {
        if source == Side::Local && remote_wrote {
            receipts.offered(source, base, &li.entries, &ri.entries, to_remote.keys());
        } else if source == Side::Remote && local_wrote {
            receipts.offered(source, base, &ri.entries, &li.entries, to_local.keys());
        }
    }
    if remote_wrote {
        let remote_change = Change {
            expect: expectation(&ri.entries, &to_remote, &remove_remote, &resolved.reused),
            upserts: to_remote,
            removes: remove_remote.clone(),
            guard: None,
            require_ready: opts.ready.is_some(),
            last_interaction: last_interaction.clone(),
        };
        let remote_result = remote.apply(remote_change).await?;
        if remote_result.refused.as_deref() == Some("screen") {
            return Err(not_ready("remote"));
        }
        if !remote_result.ok {
            return Ok(None);
        }
        remote_after_write = remote_result.after.filter(|i| i.snapshot.is_some());
    }
    progress("apply", 1.0, 2.0);
    stop_if_resting()?;
    if local_wrote {
        let (ready, stopped) = (opts.ready.clone(), opts.stopped.clone());
        let guard: Option<super::store::Guard> = Some(Box::new(move || !stopped() && ready.as_ref().is_none_or(|r| r())));
        let local_change = Change {
            expect: expectation(&li.entries, &to_local, &remove_local, &resolved.reused),
            upserts: to_local,
            removes: remove_local.clone(),
            guard,
            require_ready: false,
            last_interaction,
        };
        let local_result = local.apply(local_change).await?;
        if local_result.refused.as_deref() == Some("screen") {
            return Err(not_ready("local"));
        }
        if !local_result.ok {
            return Ok(None);
        }
        local_after_write = local_result.after.filter(|i| i.snapshot.is_some());
    }
    progress("apply", 2.0, 2.0);

    let (updated_local, updated_remote) = tokio::join!(
        after_write(local, local_wrote, local_after_write),
        after_write(remote, remote_wrote, remote_after_write)
    );
    let (updated_local, updated_remote) = (updated_local?, updated_remote?);
    let after = updated_local.as_ref().unwrap_or(&li);
    let remote_after = updated_remote.as_ref().unwrap_or(&ri);
    if remote_after.device_id != peer || after.device_id != li.device_id {
        return Err(SyncError::new("unexpected sync peer"));
    }
    let (agreed, diverged, base_unchanged, previous) = {
        let (left, right, updated, remote_updated) = (li.clone(), ri.clone(), after.clone(), remote_after.clone());
        tokio::task::spawn_blocking(move || {
            let (agreed, diverged) = plan::agreement(&left, &right, &updated, &remote_updated, original_base.as_deref());
            let unchanged = !local_wrote && !remote_wrote && original_base.as_deref() == Some(&agreed);
            // A live frame's rev is the same canonical id/hash digest.
            // Avoid sorting an unchanged base again on a receipt retry.
            let previous = if unchanged && diverged == 0 {
                Some(updated.rev.clone())
            } else {
                original_base.as_deref().map(base_digest)
            };
            (Arc::new(agreed), diverged, unchanged, previous)
        }).await.map_err(|e| SyncError::new(e.to_string()))?
    };
    // With reciprocal pairings the remote may have lost the acknowledgement
    // of our previous write. An unchanged local base alone cannot prove the
    // remote has it too. A settled pair skips this whole pass upstream.
    if !base_unchanged || (diverged == 0 && remote_after.snapshot.is_some()) {
        // A lost remote acknowledgement must leave the initiating device's
        // old base intact, so the next pass retries even after both writes.
        stop_if_resting()?;
        let remote_check = BaseCheck { previous: previous.clone(), snapshot: remote_after.snapshot.clone() };
        if !remote.set_base(&after.device_id, agreed.clone(), remote_check).await? { return Ok(None); }
        stop_if_resting()?;
        let local_check = BaseCheck { previous, snapshot: after.snapshot.clone() };
        if !local.set_base(&remote_after.device_id, agreed, local_check).await? { return Ok(None); }
    }
    if let Some(receipts) = &opts.pending_chats { receipts.clear(); }

    // Names for the history: what was settled which way, in words.
    let mut names = IndexMap::new();
    for c in &plan.conflicts {
        let preferred = if c.winner == Some(Side::Remote) { &remote_values } else { &local_values };
        let value = preferred.get(&c.id).or_else(|| local_values.get(&c.id)).or_else(|| remote_values.get(&c.id));
        if let Some(v) = value {
            let name = decide::name_of(&c.id, Some(v));
            if !name.is_empty() {
                names.insert(c.id.clone(), name);
            }
        }
    }
    let uncertain = plan.conflicts.iter().filter(|c| c.uncertain).count();

    Ok(Some(Outcome::Done(Report {
        peer: remote_after.device_id.clone(),
        snapshots: (after.snapshot.clone(), remote_after.snapshot.clone()),
        peer_revision: remote_after.rev.clone(),
        pulled,
        pushed,
        removed_here: remove_local.len(),
        removed_there: remove_remote.len(),
        conflicts: plan.conflicts,
        skipped: plan.skipped,
        diverged,
        attempts: 0,
        auto: opts.auto.is_some(),
        rows_pulled,
        uncertain,
        names,
    })))
}

/// Math.round: halves round toward +Infinity.
fn js_round(n: f64) -> f64 {
    (n + 0.5).floor()
}

fn is_js_trim(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}')
}

/// Conflict list as the report / history JSON carries it.
pub fn conflicts_to_value(conflicts: &[Conflict]) -> Value {
    Value::from(
        conflicts
            .iter()
            .map(|c| {
                let mut o = Obj::new();
                o.insert("id", Value::from(c.id.as_str()));
                o.insert("kind", Value::from(c.kind));
                if let Some(w) = c.winner {
                    o.insert("winner", Value::from(w.name()));
                }
                if c.uncertain {
                    o.insert("uncertain", Value::Bool(true));
                }
                Value::from(o)
            })
            .collect::<Vec<_>>(),
    )
}
