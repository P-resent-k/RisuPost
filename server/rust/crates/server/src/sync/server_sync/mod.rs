//! Port of `server/node/sync/server-sync.cjs` (PROTOCOL 6): the routes other
//! devices call, the routes this device's UI calls, the background loop, the
//! HTTP client for the other device, and the storage host (inside the
//! storage queue, like Node's `exclusive`).
//!
//! Differences from Node that do not change what goes over the wire or into
//! storage: the decoded database is reused within a pass (keyed by a content
//! fingerprint of `database.bin`, never by time stamps), entity hashes are
//! reused for values that are structurally identical to the previous ones,
//! the question poll only wakes while a question is open, the next file
//! batch is read while the previous one is written, and the database blob
//! and plugin rows sync replaces are written in one transaction.

use crate::lock::LockExt;
use super::blobs::{self, BlobSide, Kind, LocalBlobs, Payload};
use super::decide;

use super::index::{index_to_value, Index};
use super::lan::{self, Lan};
use super::local_data::{self, LocalStore, PluginWrites};
use super::reconcile::Base;
use super::session::{self, LocalSide, Outcome, SyncError, SyncOpts, SyncSide};
use super::store::{self, is_other_devices_rows, ApplyResult, Change, Host, IndexResult, Upsert};
use crate::db::{DbCtx, DbState};
use crate::express::{self, Resp};
use crate::jsobj;
use crate::kv::Kv;
use crate::state::{header_str, AppState};
use crate::value::{Obj, Value};
use axum::extract::{Path, Request};
use axum::routing::{delete, get, post};
use axum::{Extension, Router};
use futures_util::future::{BoxFuture, FutureExt, Shared};
use indexmap::IndexMap;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

// 6 (0.6.0): automatic sync while both devices are on the home or sync
// screen: /version carries { mode, screen }, index entries and applied
// values carry `m`, apply takes requireReady, /question takes standby.
pub const PROTOCOL: u32 = 6;
pub const APP_TAG: &str = "risupost-sync";
const TOKEN_HEADER: &str = "x-sync-token";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(120);
const HEAVY_REQUEST_TIMEOUT: Duration = Duration::from_secs(300);
const DEFAULT_INTERVAL_MS: u64 = 30_000;
const DEFAULT_RELOCATE_INTERVAL_MS: f64 = 60_000.0;
const PROBE_TIMEOUT: Duration = Duration::from_secs(12);
const HEAD_START: Duration = Duration::from_millis(80);
const DEFAULT_QUESTION_POLL_MS: u64 = 1_500;
const SCREEN_SEEN_MS: i64 = 25_000;
/// A screen's report of where it is (/api/sync/presence) holds this long.
const DEFAULT_PRESENCE_TTL_MS: f64 = 25_000.0;
/// After a screen moved, changes made before are dated this soon (notice).
const NOTICE_DELAY: Duration = Duration::from_millis(350);
const MAX_PEER_URLS: usize = 8;
const HISTORY_LIMIT: usize = 200;
const DISCOVER_TIMEOUT: Duration = Duration::from_millis(1000);
const MANUAL_DISCOVER_TIMEOUT: Duration = Duration::from_millis(1800);
/// How long the decoded database and hash cache outlive their last use.
const CACHE_TTL: Duration = Duration::from_secs(45);
pub const SYNC_UNDO_ID: &str = "sync-undo";
pub const SYNC_UNDO_KEY: &str = "database/dbbackup-sync-undo.bin";

fn now_ms() -> f64 {
    crate::auth::now_ms() as f64
}

fn sha256_hex(s: &str) -> String {
    hex::encode(Sha256::digest(s.as_bytes()))
}

fn valid_address(url: &str) -> bool {
    url.len() <= 2048 && (url.starts_with("http://") || url.starts_with("https://"))
        && !url.contains(['\\', '\r', '\n', '\t'])
        && reqwest::Url::parse(url).is_ok_and(|u| {
            u.host_str().is_some() && u.username().is_empty() && u.password().is_none()
                && u.query().is_none() && u.fragment().is_none()
        })
}

/// `unique(urls)`: http(s) strings, deduplicated, at most 8.
fn unique(urls: impl IntoIterator<Item = Value>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for u in urls {
        let Some(s) = u.as_str() else { continue };
        if !valid_address(s) {
            continue;
        }
        if !out.iter().any(|o| o == s) {
            out.push(s.to_string());
        }
    }
    out.truncate(MAX_PEER_URLS);
    out
}

fn str_vals(v: &[String]) -> Vec<Value> {
    v.iter().map(|s| Value::from(s.as_str())).collect()
}

/// urlsOf(peer): every address a paired device is known by, the last one that worked first.
fn urls_of(peer: &Value) -> Vec<String> {
    let mut all = vec![peer.get("url").clone()];
    if let Some(a) = peer.get("urls").as_arr() {
        all.extend(a.iter().cloned());
    }
    unique(all)
}

fn json_resp(status: u16, v: Value) -> Resp {
    express::json_value(status, &v)
}

fn packed(v: &Value) -> Resp {
    express::bytes(200, "application/octet-stream", crate::risusave::pack(v))
}

// This exact offer opts in to fast compression of structured data. A
// gzip-only server can select the second encoding. Never touch media blobs.
const STRUCTURED_ENCODINGS: &str = "zstd, gzip";

fn packed_sync(v: &Value, fast: bool) -> Resp {
    use axum::http::{header, HeaderValue};
    let raw = crate::risusave::pack(v);
    // Avoid a second large scratch allocation for exceptionally large rooms.
    // The normal HTTP layer can still stream those with gzip.
    if fast && (4096..=8 * 1024 * 1024).contains(&raw.len()) {
        if let Ok(data) = zstd::bulk::compress(&raw, 1) {
            if data.len() < raw.len() - raw.len() / 8 {
                let mut response = express::bytes(200, "application/octet-stream", data);
                response.headers_mut().insert(header::CONTENT_ENCODING, HeaderValue::from_static("zstd"));
                response.headers_mut().insert(header::VARY, HeaderValue::from_static("Accept-Encoding"));
                return response;
            }
        }
    }
    express::bytes(200, "application/octet-stream", raw)
}

fn err_resp(e: impl std::fmt::Display) -> Resp {
    express::error(500, e.to_string())
}

// ── metadata (kv `sync/meta/<key>`, JSON) ──────────────────────────────────

pub fn meta_get(kv: &Kv, key: &str) -> Option<Value> {
    let raw = kv.get(&format!("sync/meta/{key}")).ok().flatten()?;
    crate::jsjson::parse(&raw).ok()
}

pub fn meta_set(kv: &Kv, key: &str, v: &Value) {
    if let Err(e) = save_meta(kv, key, v) {
        log::warn!("[Sync] Failed to save {key}: {e}");
    }
}

fn save_meta(kv: &Kv, key: &str, v: &Value) -> Result<(), String> {
    kv.set(&format!("sync/meta/{key}"), &crate::jsjson::to_vec(v)).map_err(|e| e.to_string())
}

// ── volatile state (Node: module-level Maps) ───────────────────────────────

#[derive(Default)]
struct Vol {
    active_probe: Option<Instant>,
    /// Last verified address, for warm paths only. A new address must
    /// identify the peer before it can receive the pairing token.
    verified: HashMap<String, (String, Instant)>,
    status: HashMap<String, Value>,
    progress: Option<Value>,
    activity: activity::Activity,
    transfers: transfer::Transfers,
    settled: HashMap<String, String>,
    relocated_at: HashMap<String, f64>,
    questions: IndexMap<String, Value>,
    decisions: HashMap<String, Value>,
    inbound_questions: IndexMap<String, Value>,
    inbound_decisions: HashMap<String, Value>,
    inbound_paused: HashSet<String>,
    resting_peers: HashSet<String>,
    // A peer that saw us pause needs an explicit resume on the next
    // reachable pass, even when no entities or questions changed.
    resume_pending: HashSet<String>,
    inbound_seen: HashMap<String, f64>,
    inbound_files: HashMap<String, f64>,
    snoozed: HashMap<String, String>,
    screens: IndexMap<String, i64>,
    language: Option<String>,
    presence: handoff::Screens,
    /// The selected address, token, and cancellation handle for each pending long poll.
    watching: HashMap<String, (String, String, tokio::task::AbortHandle)>,
    /// One bounded recovery task per previously live connection.
    reconnecting: HashMap<String, tokio::task::AbortHandle>,
    retries: HashMap<String, reconnect::Retry>,
    /// Peers currently undergoing a quiet low-cost rediscovery probe.
    quiet_probing: HashSet<String>,
    /// Peers currently executing an authenticated sync pass (`sync_peer_inner`).
    active_passes: HashSet<String>,
    turns: coordination::Turns,
    /// An OS network-online event may overtake a delayed retry.
    network_restored: bool,
    last_network_wake: Option<Instant>,
    pending_chats: HashMap<String, Arc<session::PendingChats>>,
    /// Matching (owner, counter) only, never transferable to the next switch.
    received: Option<handoff::Ticket>,
    /// A proxy can accept a watch and buffer it beyond the switch deadline.
    /// Start time and whether this device requested the handoff. Only kept
    /// in memory, reset by the next activation, never compared across clocks.
    handoff_started: Option<(Instant, bool)>,
    // Only for /pause requests made by this UI. A cancelled handoff may
    // reach the server after the user has already chosen the local copy.
    last_activation: Option<(String, u64)>,
    draft: Option<draft::Draft>,
    /// peer id -> versions when files were last exchanged while waiting for the screens
    files_settled: HashMap<String, String>,
    /// device id -> {here, there} while it waits for both devices' screens
    inbound_standby: HashMap<String, Value>,
    /// peer id -> what it was last told about waiting (None: not waiting)
    told_standby: HashMap<String, Option<String>>,
    noticed_version: Option<String>,
    noticing: bool,
    notice_timer: u64,
    /// True once consecutive passes find zero reachable peers: halts background
    /// retries, LAN UDP discovery, and cached DB projections until resumed
    /// (manual sync, network recovery, user activity, new peer/URL or peer contact).
    offline_halted: bool,
    last_activity_retry: Option<Instant>,
    /// Consecutive all-offline passes since the last reachable peer or resume.
    offline_strikes: u8,
    /// Bumped whenever offline search is resumed or an inbound peer contacts us,
    /// preventing an older in-flight `sync_all()` from latching `offline_halted`.
    resume_epoch: u64,
    file_catalog: Arc<Mutex<catalog::Cache>>,
    inlay_audit: Option<Instant>,
    last_ready_observation: Option<revisions::Observation>,
    home_delta: Option<home_delta::Receipt>,
}

impl Vol {
    pub(super) fn has_active_outbound_pass(&self, id: &str) -> bool {
        self.active_passes.contains(id)
            || self.progress.as_ref().is_some_and(|p| p.get("peerId").as_str() == Some(id))
    }

    pub(super) fn has_active_transfer(&self, id: &str) -> bool {
        self.has_active_outbound_pass(id)
            || self.transfers.has_peer(id)
            || self.activity.has_peer(id)
    }
}

#[derive(Default)]
struct DecodedCache {
    snapshot: Option<snapshot::Snapshot>,
    exchange: wire::Exchange,
    base: Option<(String, revisions::Revision, Arc<Base>)>,
    projected: Option<Arc<projected::Projection>>,
    fingerprint: Option<Vec<u8>>,
    db: Option<Value>,
    hashes: HashMap<String, (Value, String)>,
    archive: HashMap<String, ([u8; 32], Value)>,
    plugins: HashMap<String, ([u8; 32], Value)>,
    plugins_meta: Option<host::PluginReadMeta>,
    last_used: Option<Instant>,
}

pub struct Sync {
    state: AppState,
    pub device_id: String,
    pub device_name: String,
    client: reqwest::Client,
    vol: Mutex<Vol>,
    meta_lock: Mutex<()>,
    cache: Mutex<DecodedCache>,
    lan: Arc<Lan>,
    // Process-local only. Expiry recovers if the updating WebView disappears.
    update_hold: tokio::sync::watch::Sender<Option<Instant>>,
    running: Mutex<Option<Shared<BoxFuture<'static, Value>>>>,
    question_wake: Arc<tokio::sync::Notify>,
    peer_event: tokio::sync::watch::Sender<u64>,
    ui_event: tokio::sync::watch::Sender<u64>,
    pass_wake: Arc<tokio::sync::Notify>,
    standby_wake: Arc<tokio::sync::Notify>,
    quiet_wake: Arc<tokio::sync::Notify>,
    weak: Mutex<Weak<Sync>>,
}

impl Drop for Sync {
    fn drop(&mut self) {
        self.lan.disable();
        let mut vol = self.vol.lock_or_recover();
        for (_, (_, _, task)) in vol.watching.drain() {
            task.abort();
        }
        for (_, task) in vol.reconnecting.drain() { task.abort(); }
        drop(vol);
        self.quiet_wake.notify_one();
        self.pass_wake.notify_one();
        self.standby_wake.notify_one();
        self.question_wake.notify_one();
    }
}

fn env_num(state: &AppState, key: &str) -> Option<f64> {
    state.cfg.env.get(key).and_then(|v| v.trim().parse::<f64>().ok())
}

impl Sync {
    fn kv(&self) -> &Kv {
        &self.state.kv
    }

    fn me(&self) -> Arc<Sync> {
        self.weak.lock_or_recover().upgrade().expect("sync alive")
    }

    fn meta(&self, key: &str) -> Option<Value> {
        meta_get(self.kv(), key)
    }
    fn set_meta(&self, key: &str, v: &Value) {
        meta_set(self.kv(), key, v)
    }

    /// Run blocking meta / kv work off the async workers.
    async fn blocking<T: Send + 'static>(&self, f: impl FnOnce(&Sync) -> T + Send + 'static) -> T {
        let me = self.me();
        tokio::task::spawn_blocking(move || f(&me)).await.expect("sync task panicked")
    }

    /// auto (default since 0.6.0; 0.5.0's stored `ask` is not carried over) or ask.
    fn sync_mode(&self) -> &'static str {
        if self.meta("settings").map(|s| s.get("mode").as_str() == Some("ask")).unwrap_or(false) {
            "ask"
        } else {
            "auto"
        }
    }

    fn ask_every_time(&self) -> bool {
        self.sync_mode() == "ask"
    }

    /// ready: at least one screen, every one on home or sync. busy: one is
    /// elsewhere. none: no screen open.
    fn screen_state(&self) -> &'static str {
        self.availability().0
    }

    fn change_margin(&self) -> f64 {
        env_num(&self.state, "POCKETRISU_SYNC_CHANGE_MARGIN_MS").unwrap_or(decide::CHANGE_MARGIN_MS)
    }

    /// When the user last really changed this device's synced data (store.rs refresh).
    fn last_used_at(&self) -> Option<f64> {
        let mut h = MetaOnly(self);
        store::last_used_at(&mut h)
    }

    /// Noticing changes soon after they are made: a change is dated when the
    /// index next looks (store.rs). Passes look only while the other device
    /// answers, so this device also looks on its own once data changed,
    /// whenever none of its screens is in the middle of something (reading
    /// the whole database there would hold up the chat's saves), and shortly
    /// after a screen moved on (`even_if_busy`).
    /// 0.8.6: the data folder is in 0.9.0+'s format (`storage_format`):
    /// this device neither starts passes nor answers other devices' passes,
    /// so an empty database here can never read as deletions there.
    fn locked(&self) -> bool {
        self.state.db.locked()
    }

    pub(super) fn quiet_wake(&self) -> Arc<tokio::sync::Notify> {
        self.quiet_wake.clone()
    }

    pub(super) fn notify_quiet(&self) {
        self.quiet_wake.notify_one();
    }

    pub(super) fn has_active_transfer(&self, id: &str) -> bool {
        self.vol.lock_or_recover().has_active_transfer(id)
    }

    pub(super) fn is_offline_halted(&self) -> bool {
        self.vol.lock_or_recover().offline_halted
    }

    pub(super) fn halt_offline_search(&self) {
        let (already, catalog) = {
            let mut vol = self.vol.lock_or_recover();
            let prev = vol.offline_halted;
            vol.offline_halted = true;
            vol.offline_strikes = 0;
            vol.active_probe = None;
            vol.progress = None;
            vol.verified.clear();
            for (_, (_, _, task)) in vol.watching.drain() {
                task.abort();
            }
            for (_, task) in vol.reconnecting.drain() { task.abort(); }
            (prev, vol.file_catalog.clone())
        };
        let retired = std::mem::take(&mut *self.cache.lock_or_reset());
        let release = move || {
            drop(retired);
            if let Ok(mut c) = catalog.try_lock() { c.evict(); }
            crate::memory::purge_os_allocator();
        };
        if let Ok(rt) = tokio::runtime::Handle::try_current() {
            rt.spawn_blocking(release);
        } else {
            release();
        }
        if !already {
            log::info!("[Sync] No paired devices found on the network; entering low-power quiet rediscovery to save memory.");
        }
        self.notify_quiet();
        self.notify_ui();
    }

    /// Clears the global offline-halt flag after at least one peer responds,
    /// without resetting quiet backoff for other peers that are still offline.
    pub(super) fn clear_offline_halt(&self) {
        let was_halted = {
            let mut vol = self.vol.lock_or_recover();
            vol.offline_strikes = 0;
            let prev = vol.offline_halted;
            if prev {
                vol.offline_halted = false;
                vol.resume_epoch = vol.resume_epoch.wrapping_add(1);
            }
            prev
        };
        if was_halted {
            self.standby_wake.notify_one();
            self.question_wake.notify_one();
            self.notify_ui();
        }
    }

    /// Coalesce native path notifications with the WebView's online event.
    /// A different Wi-Fi network may re-use the previous LAN address.
    /// Invalidate identity hints and old read-only watches, never a write.
    pub(super) fn wake_after_route_change(&self) {
        {
            let mut vol = self.vol.lock_or_recover();
            if vol.last_network_wake.is_some_and(|at| at.elapsed() < Duration::from_millis(700)) { return; }
            vol.last_network_wake = Some(Instant::now());
            vol.network_restored = true;
            vol.verified.clear();
            for (_, (_, _, task)) in vol.watching.drain() { task.abort(); }
            for (_, task) in vol.reconnecting.drain() { task.abort(); }
            for retry in vol.retries.values_mut() {
                retry.reset_for_route_change();
            }
        }
        self.resume_offline_search();
        self.notify_peers();
        self.pass_wake.notify_one();
    }

    pub(super) fn resume_offline_search(&self) {
        let was_halted = {
            let mut vol = self.vol.lock_or_recover();
            vol.offline_strikes = 0;
            vol.resume_epoch = vol.resume_epoch.wrapping_add(1);
            let prev = vol.offline_halted;
            vol.offline_halted = false;
            vol.relocated_at.clear();
            vol.turns.cancel_delays();
            for retry in vol.retries.values_mut() {
                retry.clear_quiet_cooldown();
            }
            prev
        };
        self.notify_quiet();
        if was_halted {
            self.standby_wake.notify_one();
            self.question_wake.notify_one();
            self.notify_ui();
        }
    }

    fn notice(&self, even_if_busy: bool) {
        if self.locked() || self.vol.lock_or_recover().noticing || self.running.lock_or_recover().is_some() {
            return;
        }
        let me = self.me();
        tokio::spawn(async move {
            let (partners, paused) = me.blocking(|s| (s.has_partners(), s.paused_since().is_some())).await;
            if !partners || paused || (!even_if_busy && me.screen_state() == "busy") {
                return;
            }
            let dv = me.blocking(|s| s.data_version()).await;
            {
                let mut vol = me.vol.lock_or_recover();
                if vol.noticing || vol.noticed_version.as_deref() == Some(dv.as_str()) {
                    return;
                }
                vol.noticing = true;
            }
            struct NoticeGuard(Arc<Sync>);
            impl Drop for NoticeGuard {
                fn drop(&mut self) {
                    self.0.vol.lock_or_recover().noticing = false;
                }
            }
            let _guard = NoticeGuard(me.clone());
            let r = ServerLocal(me.clone(), None)
                .run(|h| {
                    store::notice(h)?;
                    Ok(h.sync.data_version())
                })
                .await;
            let mut vol = me.vol.lock_or_recover();
            match r {
                Ok(dv2) => vol.noticed_version = Some(dv2),
                Err(e) => log::warn!("[Sync] Could not look for changes: {}", e.message),
            }
        });
    }

    fn notice_soon(&self) {
        let generation = {
            let mut vol = self.vol.lock_or_recover();
            vol.notice_timer += 1;
            vol.notice_timer
        };
        let weak = self.weak.lock_or_recover().clone();
        tokio::spawn(async move {
            tokio::time::sleep(NOTICE_DELAY).await;
            if let Some(s) = weak.upgrade() {
                if s.vol.lock_or_recover().notice_timer == generation {
                    s.notice(true);
                }
            }
        });
    }

    fn has_partners(&self) -> bool {
        self.get_peers().as_obj().map(|o| !o.is_empty()).unwrap_or(false)
            || self.meta("tokens").and_then(|t| t.as_obj().map(|o| !o.is_empty())).unwrap_or(false)
    }

    // A Lamport counter and device ID converge even on equal counters.
    // Screen IDs are local only. Keep data sync running on resting peers.
    fn activation(&self, incoming: &Value, local_screen: Option<String>) -> Value {
        let _guard = self.meta_lock.lock_or_recover();
        if local_screen.is_none() && self.paused_since().is_some() {
            return Value::Null;
        }
        let old = self.meta("activeDevice").unwrap_or(Value::Null);
        let rank = |v: &Value| {
            let n = v.get("counter").as_f64().unwrap_or(0.0);
            let id = v.get("id").as_str().unwrap_or("");
            if n.fract() != 0.0 || !(1.0..=9007199254740990.0).contains(&n) || id.is_empty() || id.len() > 128 {
                return (0u64, String::new());
            }
            (n as u64, id.to_string())
        };
        let mut opening_local = None;
        let (counter, id) = if let Some(screen) = local_screen {
            if let Some(serial) = incoming.get("serial").as_f64().filter(|v| (1.0..=9007199254740991.0).contains(v)) {
                let mut v = self.vol.lock_or_recover();
                if v.last_activation.as_ref().is_some_and(|(id, n)| id == &screen && *n >= serial as u64) {
                    return Value::Null;
                }
                v.last_activation = Some((screen.clone(), serial as u64));
            }
            opening_local = incoming.get("localSession").as_str().filter(|s| !s.is_empty()).map(str::to_owned);
            self.set_meta("activeScreen", &Value::from(screen));
            (rank(&old).0 + 1, self.device_id.clone())
        } else {
            if rank(incoming) <= rank(&old) { return old; }
            rank(incoming)
        };
        let mut next = jsobj! {"counter" => counter as f64, "id" => id.as_str()};
        if let Some(from) = incoming.get("from").as_str().filter(|f| !f.is_empty() && f.len() <= 128 && *f != id) {
            next.set("from", from.into());
        }
        self.set_meta("activeDevice", &next);
        self.set_meta("receivedTicket", &Value::Null);
        {
            let mut v = self.vol.lock_or_recover();
            v.received = None;
            v.presence.open_local(opening_local.as_deref());
            v.handoff_started = next.has("from").then(|| (Instant::now(), id == self.device_id));
            v.activate_draft(&self.device_id, &next);
        }
        self.notify_peers();
        self.notify_ui();
        if opening_local.is_none() { self.pass_wake.notify_one(); }
        if next.has("from") { self.standby_wake.notify_one(); }
        next
    }

    fn probe_activation(&self, peers: &Value, force: bool) {
        let mut vol = self.vol.lock_or_recover();
        if !force && vol.active_probe.is_some_and(|t| t.elapsed().as_secs() < 10) { return; }
        vol.active_probe = Some(Instant::now());
        drop(vol);
        if let Some(map) = peers.as_obj() {
            for (pid, peer) in map.iter() {
                if !force {
                    let v = self.vol.lock_or_recover();
                    if v.watching.contains_key(pid.as_str())
                        || v.reconnecting.contains_key(pid.as_str())
                        || v.retries.get(pid.as_str()).is_some_and(|r| r.is_quiet())
                    {
                        continue;
                    }
                }
                let peer = peer.clone();
                let s = self.me();
                tokio::spawn(async move {
                    let Some(active) = s.blocking(|s| s.paused_since().is_none()
                        .then(|| s.meta("activeDevice").unwrap_or(Value::Null))).await else { return };
                    if let Ok(answer) = s.signal_peer(&peer, jsobj! {"activation" => active}).await {
                        if answer.has("activation") {
                            s.blocking(move |s| s.activation(answer.get("activation"), None)).await;
                        }
                    }
                });
            }
        }
    }

    fn writes_allowed(&self) -> bool {
        use std::sync::atomic::Ordering::SeqCst;
        !self.locked() && !self.updating() && self.paused_since().is_none()
            && !self.state.stopping.load(SeqCst)
            && !self.state.import_in_progress.load(SeqCst)
            && !self.state.account_import_blocking.load(SeqCst)
            && self.state.import_threads.load(SeqCst) == 0
    }

    fn updating(&self) -> bool {
        crate::app_shell::installing() || self.update_hold.borrow().is_some_and(|until| until > Instant::now())
    }

    fn paused_since(&self) -> Option<f64> {
        self.meta("paused").and_then(|p| p.get("at").as_f64())
    }

    /// Other devices' "what I had open" rows (risuPostDevices), kept in meta
    /// `devices` apart from the database: a change to them alone writes no
    /// database, so no open screen goes stale or reloads; the "continue from
    /// another device" card reads them from /api/sync/status. The database
    /// keeps this device's own row only; rows still in it are overridden.
    fn other_rows(&self) -> Value {
        self.meta("devices").filter(|v| v.is_obj()).unwrap_or_else(Value::new_obj)
    }


    fn with_other_rows(&self, mut db: Value) -> Value {
        let others = self.other_rows();
        let Some(o) = others.as_obj().filter(|o| !o.is_empty()) else { return db };
        let mut rows = db.get("risuPostDevices").as_obj().cloned().unwrap_or_default();
        for (id, row) in o.iter() {
            if id.as_str() != self.device_id {
                rows.insert(id.clone(), row.clone());
            }
        }
        db.set("risuPostDevices", Value::from(rows));
        db
    }

    fn own_row_only(&self, mut next: Value) -> (Value, Value) {
        let rows = next.get("risuPostDevices").as_obj().cloned().unwrap_or_default();
        let mut others = Obj::new();
        let mut own = None;
        for (id, row) in rows.iter() {
            if row.is_undefined() {
                continue;
            }
            if id.as_str() == self.device_id {
                own = Some(row.clone());
            } else {
                others.insert(id.clone(), row.clone());
            }
        }
        match own {
            Some(row) => {
                let mut o = Obj::new();
                o.insert(self.device_id.as_str(), row);
                next.set("risuPostDevices", Value::from(o));
            }
            None => {
                next.delete("risuPostDevices");
            }
        }
        (next, Value::from(others))
    }

    fn bump_epoch(&self) {
        let _g = self.meta_lock.lock_or_recover();
        let n = self.meta("epoch").and_then(|v| v.as_f64()).unwrap_or(0.0);
        self.set_meta("epoch", &Value::Num(n + 1.0));
        self.notify_ui();
        self.notify_peers();
        self.pass_wake.notify_one();
    }

    fn record_history(&self, entry: Value) {
        self.record_history_if_current(entry, None);
    }

    fn record_history_if_current(&self, entry: Value, expected_token: Option<&str>) {
        let _g = self.meta_lock.lock_or_recover();
        if let Some(expected) = expected_token {
            let Some(id) = entry.get("peerId").as_str() else { return };
            if self.get_peers().get(id).get("token").as_str() != Some(expected) {
                return;
            }
        }
        let mut h: Vec<Value> = self.meta("history").and_then(|v| v.as_arr().cloned()).unwrap_or_default();
        h.insert(0, entry);
        h.truncate(HISTORY_LIMIT);
        self.set_meta("history", &Value::from(h));
    }

    fn get_peers(&self) -> Value {
        self.meta("peers").filter(|p| p.is_obj()).unwrap_or_else(Value::new_obj)
    }

    fn save_peer(&self, peer: &Value) {
        let _g = self.meta_lock.lock_or_recover();
        let mut peers = self.get_peers();
        let id = peer.get("id").as_str().unwrap_or("").to_string();
        peers.set(&id, peer.clone());
        self.set_meta("peers", &peers);
    }

    /// A device removed meanwhile stays removed.
    fn update_peer(&self, peer: &Value) {
        let _g = self.meta_lock.lock_or_recover();
        let mut peers = self.get_peers();
        let id = peer.get("id").as_str().unwrap_or("").to_string();
        let current = peers.get(&id);
        if current.is_obj() && current.get("token").as_str() == peer.get("token").as_str() {
            let mut next = peer.clone();
            if !current.has("firstSync") { next.delete("firstSync"); }
            let mut urls = str_vals(&urls_of(&next));
            urls.extend(str_vals(&urls_of(current)));
            next.set("urls", Value::from(str_vals(&unique(urls))));
            peers.set(&id, next);
            self.set_meta("peers", &peers);
        }
    }

    /// Never cache an error as a stable empty database or file set.
    fn sync_version(&self) -> String {
        self.revisions().map(|r| self.version_at(r)).unwrap_or_else(|_| format!("pending:{}|0:retry.{}", rand_f64(), rand_f64()))
    }

    fn data_version(&self) -> String {
        self.revisions().map(|r| self.data_at(r)).unwrap_or_else(|_| format!("pending:{}", rand_f64()))
    }

    /// database.bin's own version (Node `deps.dataVersion()`): its write time, or `pending:` while a save is not written yet.
    fn db_version(&self) -> String {
        if self.state.db.persist_pending() || self.state.db.persist_in_flight() {
            format!("pending:{}:{}", now_ms(), rand_f64())
        } else {
            self.state.db.doc.updated_at().ok().flatten().unwrap_or(0).to_string()
        }
    }



    fn recent_margin(&self) -> f64 {
        // Tests shorten it; two real devices keep the default.
        env_num(&self.state, "POCKETRISU_SYNC_RECENT_MARGIN_MS").unwrap_or(decide::RECENT_MARGIN_MS)
    }

    fn undo_exists(&self) -> bool {
        self.kv().size(SYNC_UNDO_KEY).ok().flatten().is_some()
    }

    fn undo_state(&self) -> Value {
        match self.meta("undo") {
            Some(u) if u.truthy() && self.undo_exists() => jsobj! {"available" => true, "at" => u.get("at").clone()},
            _ => jsobj! {"available" => false, "at" => Value::Null},
        }
    }

    fn copy_label(&self) -> String {
        let lang = self.vol.lock_or_recover().language.clone();
        match lang.as_deref() {
            Some("ko") => "충돌 사본".into(),
            Some("en") => "conflict copy".into(),
            Some(_) => "conflict copy".into(),
            None => "충돌 사본".into(),
        }
    }

    fn touch_cache(&self) {
        // At most one sleeping task per cache, even on an initial transfer
        // with thousands of reads. An evicted cache can start a new timer.
        if self.cache.lock_or_reset().last_used.replace(Instant::now()).is_some() {
            return;
        }
        let weak = self.weak.lock_or_recover().clone();
        tokio::spawn(async move {
            let mut delay = CACHE_TTL;
            loop {
                tokio::time::sleep(delay + Duration::from_millis(50)).await;
                let Some(s) = weak.upgrade() else { return };
                let retired = {
                    let mut c = s.cache.lock_or_reset();
                    let Some(last) = c.last_used else { return };
                    if let Some(remaining) = CACHE_TTL.checked_sub(last.elapsed()) {
                        delay = remaining;
                        continue;
                    }
                    std::mem::take(&mut *c)
                };
                // Releasing a large decoded library and trimming its heap
                // must not monopolize the HTTP runtime used by the WebView.
                let catalog = s.vol.lock_or_recover().file_catalog.clone();
                let _ = tokio::task::spawn_blocking(move || {
                    drop(retired);
                    if !crate::app_shell::screen_visible() {
                        if let Ok(mut c) = catalog.try_lock() { c.evict(); }
                        crate::memory::purge_os_allocator();
                    }
                }).await;
                return;
            }
        });
    }
}

fn rand_f64() -> f64 {
    let mut b = [0u8; 8];
    let _ = getrandom::fill(&mut b);
    (u64::from_le_bytes(b) >> 11) as f64 / (1u64 << 53) as f64
}

macro_rules! sync_or_resp {
    ($r:expr) => {
        match $r.get() {
            Ok(s) => s,
            Err(e) => return e,
        }
    };
}

macro_rules! check_auth {
    ($s:expr, $h:expr) => {
        if let Err(e) = $s.state.check_auth($h) {
            return e;
        }
    };
}

mod host;
mod activity;
mod transfer;
mod commit;
mod undo;
mod files;
#[cfg(test)]
mod test_peers;
mod segments;
mod catalog;
mod revisions;
mod snapshot;
mod wire;
mod metadata;
mod chat_blocks;
mod projected;
mod remote;
mod connect;
mod coordination;
mod reconnect;
mod handoff;
mod home_delta;
mod draft;
mod report;
mod passes;
mod peer_routes;
mod ui_routes;
mod setup;

use host::*;
use remote::*;
use report::*;
use peer_routes::*;
use ui_routes::*;
pub use setup::router;

#[allow(dead_code)]
fn _assert_send() {
    fn is_send<T: Send>(_: T) {}
    let _ = |s: Arc<Sync>| is_send(async move { s.sync_peer(Value::Null, false).await });
    let _: Option<Index> = None;
}
