//! This device's side of a pass: the storage host that runs inside the
//! storage queue ([`ServerHost`]), the decoded-database and hash caches it
//! keeps, and [`ServerLocal`] / [`MetaOnly`] for the session code.

use super::*;

// ── the storage host (runs inside the storage queue) ───────────────────────

/// True when running on Android/iOS (compile-time or shell platform config).
fn is_mobile_platform(shell_platform: &str) -> bool {
    cfg!(any(target_os = "android", target_os = "ios"))
        || shell_platform.eq_ignore_ascii_case("android")
        || shell_platform.eq_ignore_ascii_case("ios")
}

/// Only pre-warm the client DB view cache after sync on non-mobile platforms
/// while the screen is visible; mobile and hidden shells load lazily on demand
/// to avoid post-sync heap spikes under strict OS LMK limits.
fn should_prewarm_view_cache(shell_platform: &str, screen_visible: bool) -> bool {
    !is_mobile_platform(shell_platform) && screen_visible
}

/// Content fingerprint of the database document (`DocStore::fingerprint`;
/// legacy: database.bin's bytes, or the chunk hashes of a chunked value).
fn db_fingerprint(ctx: &DbCtx) -> Result<Option<Vec<u8>>, String> {
    ctx.doc.fingerprint().map_err(|e| e.to_string())
}

/// Structural identity (stricter than content equality: key order and number bits count).
fn same_tree(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Obj(x), Value::Obj(y)) => {
            Arc::ptr_eq(x, y) || (x.len() == y.len() && x.iter().zip(y.iter()).all(|((k1, v1), (k2, v2))| k1 == k2 && same_tree(v1, v2)))
        }
        (Value::Arr(x), Value::Arr(y)) => Arc::ptr_eq(x, y) || (x.len() == y.len() && x.iter().zip(y.iter()).all(|(p, q)| same_tree(p, q))),
        (Value::Num(x), Value::Num(y)) => x.to_bits() == y.to_bits(),
        (Value::Str(x), Value::Str(y)) => x == y,
        (Value::Bin(x), Value::Bin(y)) => x == y,
        (Value::Ext(t, x), Value::Ext(u, y)) => t == u && x == y,
        (Value::Bool(x), Value::Bool(y)) => x == y,
        (Value::Null, Value::Null) | (Value::Undefined, Value::Undefined) => true,
        _ => false,
    }
}

pub(super) struct ServerHost<'a> {
    pub(super) sync: &'a Sync,
    pub(super) ctx: &'a DbCtx,
    pub(super) st: &'a mut DbState,
    pub(super) projected: Option<Arc<projected::Projection>>,
    pub(super) edits: projected::RoomEdits,
    pub(super) at: Option<snapshot::Stamp>,
    pub(super) pending: commit::Pending,
}

impl<'a> ServerHost<'a> {
    fn new(sync: &'a Sync, ctx: &'a DbCtx, st: &'a mut DbState) -> Self {
        Self { sync, ctx, st, projected: None, edits: projected::RoomEdits::default(), at: None, pending: commit::Pending::default() }
    }
}

impl Host for ServerHost<'_> {
    fn device_id(&self) -> String {
        self.sync.device_id.clone()
    }
    fn now(&self) -> f64 {
        now_ms()
    }
    fn read_entities(&mut self, purpose: store::ReadPurpose<'_>) -> Result<crate::sync::entities::Entities, String> {
        if let store::ReadPurpose::Values(ids) = &purpose {
            if let Some(values) = self.select_values(ids)? {
                return Ok(values);
            }
        }
        self.entities_for(purpose)
    }
    fn cached_read(&mut self, purpose: &store::ReadPurpose<'_>, synced: Option<&store::SyncedTimes>) -> Result<Option<store::Indexed>, String> {
        self.cached(purpose, synced)
    }
    fn publish(&mut self, read: &store::Indexed) -> Result<(), String> {
        self.remember(read)
    }
    fn previous(&self) -> Option<store::Indexed> {
        self.previous_index()
    }
    fn load_index(&mut self) -> Result<Index, String> {
        let Some(bytes) = self.ctx.kv.get("sync/meta/index").map_err(|e| e.to_string())? else { return Ok(Index::new()) };
        let value = crate::jsjson::parse(&bytes).map_err(|e| format!("cannot decode sync index: {e}"))?;
        crate::sync::index::index_from_value(&value)
    }
    fn save_index(&mut self, entries: &Index) -> Result<(), String> {
        self.ctx.kv.set("sync/meta/index", &metadata::index_bytes(entries)).map_err(|e| e.to_string())
    }
    fn save_meta(&mut self, key: &str, v: &Value) -> Result<(), String> {
        save_meta(self.sync.kv(), key, v)
    }
    fn read_full_db(&mut self) -> Result<Value, String> {
        let (db, lang) = local_data::read_full_db(self)?;
        self.sync.vol.lock_or_recover().language = lang;
        Ok(self.sync.with_other_rows(db))
    }
    fn bind_guard(&mut self, guard: Option<store::Guard>) {
        self.pending = commit::Pending { guard, ..Default::default() };
    }
    fn replace_existing_rooms(&mut self, change: &Change) -> Result<bool, String> {
        let Some(projected) = &self.projected else { return Ok(false) };
        let Some(patch) = projected.chat_patch(self.ctx, change, &self.sync.device_id)? else { return Ok(false) };
        let previous = home_delta::Previous::capture(self.sync, self.st);
        for (key, value) in &change.upserts {
            if let Some(id) = key.strip_prefix("device:") {
                let devices = self.pending.devices.get_or_insert_with(|| self.sync.other_rows());
                devices.set(id, value.v.clone());
            }
        }
        let generation = self.ctx.doc.generation();
        self.commit(true, |c| self.ctx.doc.write_chat_patch_in(c, &patch))?;
        if self.ctx.accept_peer_rooms(self.st, generation, &patch, |cha, chat| {
            change.upserts.get(&format!("chat:{cha}:{chat}")).map(|u| u.v.clone())
        }) {
            if let Some(previous) = previous {
                previous.publish(self.sync, self.ctx, self.st, &patch);
            }
        } else {
            self.ctx.invalidate(self.st);
            if should_prewarm_view_cache(&self.sync.state.cfg.shell_platform, crate::app_shell::screen_visible()) {
                let _ = self.ctx.load_cache_if_missing(self.st, false);
            }
        }
        self.st.last_room_delta = patch.receipt(generation);
        Ok(true)
    }

    fn replace_full_db(&mut self, db: Value) -> Result<(), String> {
        let (db, devices) = self.sync.own_row_only(db);
        self.pending.devices = Some(devices);
        local_data::replace_full_db(self, db)
    }
    fn get_meta(&mut self, key: &str) -> Option<Value> {
        self.sync.meta(key)
    }
    fn set_meta(&mut self, key: &str, v: &Value) {
        self.sync.set_meta(key, v)
    }
    fn replace_device_rows(&mut self, rows: &IndexMap<String, Value>) -> Result<bool, String> {
        let mut all = self.sync.other_rows();
        for (id, row) in rows {
            all.set(id, row.clone());
        }
        self.pending.devices = Some(all);
        self.commit(false, |_| Ok(()))?;
        Ok(true)
    }
    /// The plugin storage row for plugin values, database.bin for the rest
    /// (a save not written yet is being made now).
    fn changed_at(&mut self, id: &str) -> Option<f64> {
        if let Some(key) = id.strip_prefix("plugin:") {
            return self.ctx.kv.updated_at(&crate::plugin_storage::kv_key_for(key)).ok().flatten().map(|u| u as f64);
        }
        let raw = self.sync.db_version();
        if raw.starts_with("pending:") {
            return None;
        }
        raw.parse::<f64>().ok().filter(|n| *n > 0.0)
    }
    fn hash_entity(&mut self, id: &str, v: &Value) -> String {
        let mut c = self.sync.cache.lock_or_reset();
        if let Some((old, h)) = c.hashes.get(id) {
            if same_tree(old, v) {
                return h.clone();
            }
        }
        drop(c);
        let h = crate::sync::entities::entity_hash(id, v);
        c = self.sync.cache.lock_or_reset();
        c.hashes.insert(id.to_string(), (v.clone(), h.clone()));
        h
    }
    /// Same values as `hash_entity` one by one; the entities the cache does
    /// not answer for are hashed on up to 4 threads (a freshly decoded
    /// database hashes every chat).
    fn hash_entities(&mut self, entities: &crate::sync::entities::Entities) -> Vec<String> {
        let mut out: Vec<Option<String>> = vec![None; entities.len()];
        let mut misses: Vec<usize> = Vec::new();
        {
            let c = self.sync.cache.lock_or_reset();
            for (i, (id, v)) in entities.iter().enumerate() {
                if let Some(hash) = self.projected.as_ref().and_then(|p| p.hash(id, v)) {
                    out[i] = Some(hash.to_owned());
                    continue;
                }
                match c.hashes.get(id) {
                    Some((old, h)) if same_tree(old, v) => out[i] = Some(h.clone()),
                    _ => misses.push(i),
                }
            }
        }
        let computed = hash_in_parallel(entities, &misses);
        let mut c = self.sync.cache.lock_or_reset();
        // A live watch keeps extending the cache lifetime. Do not retain
        // removed plugins, or whole chat bodies superseded by row digests.
        c.hashes.retain(|id, _| entities.contains_key(id) && !(self.projected.is_some() && id.starts_with("chat:")));
        for (&i, h) in misses.iter().zip(computed) {
            let (id, v) = entities.get_index(i).expect("index in range");
            c.hashes.insert(id.clone(), (v.clone(), h.clone()));
            out[i] = Some(h);
        }
        out.into_iter().map(|h| h.expect("every entity hashed")).collect()
    }
}

/// `entity_hash` of `entities[i]` for each i of `which`, in that order.
fn hash_in_parallel(entities: &crate::sync::entities::Entities, which: &[usize]) -> Vec<String> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let one = |i: usize| {
        let (id, v) = entities.get_index(i).expect("index in range");
        crate::sync::entities::entity_hash(id, v)
    };
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1).min(4);
    if threads < 2 || which.len() < 64 {
        return which.iter().map(|&i| one(i)).collect();
    }
    let next = AtomicUsize::new(0);
    let mut slots: Vec<Option<String>> = vec![None; which.len()];
    let parts: Vec<Vec<(usize, String)>> = std::thread::scope(|sc| {
        let handles: Vec<_> = (0..threads)
            .map(|_| {
                sc.spawn(|| {
                    let mut got = Vec::new();
                    loop {
                        let k = next.fetch_add(1, Ordering::Relaxed);
                        if k >= which.len() {
                            break;
                        }
                        got.push((k, one(which[k])));
                    }
                    got
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().unwrap_or_default()).collect()
    });
    for (k, h) in parts.into_iter().flatten() {
        slots[k] = Some(h);
    }
    // A thread that died (cannot happen short of OOM) left gaps: hash those here.
    slots.into_iter().enumerate().map(|(k, h)| h.unwrap_or_else(|| one(which[k]))).collect()
}

impl LocalStore for ServerHost<'_> {
    fn read_raw_db(&mut self) -> Result<Option<Value>, String> {
        if let Some(p) = &self.projected { return Ok(Some(p.view.clone())); }
        // Locked: "no database.bin" must not read as an empty database.
        self.ctx.refuse_if_locked().map_err(|e| e.message)?;
        let t = Instant::now();
        let pending = self.ctx.persist_pending();
        self.ctx.flush_pending(self.st).map_err(|e| e.message)?;
        if pending {
            log::debug!("[Sync] read: flush {} ms", t.elapsed().as_millis());
        }
        let fp = db_fingerprint(self.ctx)?;
        let Some(fp) = fp else { return Ok(None) };
        {
            let c = self.sync.cache.lock_or_reset();
            if c.fingerprint.as_deref() == Some(fp.as_slice()) {
                if let Some(db) = &c.db {
                    return Ok(Some(db.clone()));
                }
            }
        }
        log::debug!("[Sync] read: cache miss after {} ms", t.elapsed().as_millis());
        // Legacy: the stored bytes decoded; the row store: rebuilt from its rows.
        let Some(db) = self.ctx.decode_stored(self.st, false).map_err(|e| e.message)? else { return Ok(None) };
        log::debug!("[Sync] read: decode {} ms", t.elapsed().as_millis());
        let unmerged = !crate::archive::find_unmerged(&self.ctx.kv, &db).is_empty();
        let db = if unmerged { self.ctx.restore_archived_chats_for_disk(self.st, &db, "sync")? } else { db };
        if !unmerged {
            // The decode may have rewritten the blob (id fixes): key the cache by what is stored now.
            if let Ok(Some(after)) = db_fingerprint(self.ctx) {
                let mut c = self.sync.cache.lock_or_reset();
                c.fingerprint = Some(after);
                c.db = Some(db.clone());
            }
        }
        Ok(Some(db))
    }

    fn replace_raw_db(&mut self, db: Value, plugins: PluginWrites) -> Result<(), String> {
        self.ctx.refuse_if_locked().map_err(|e| e.message)?;
        let t = Instant::now();
        let lap = |what: &str| log::debug!("[Sync] replace: {what} {} ms", t.elapsed().as_millis());
        let encoded = match &self.projected {
            Some(p) => p.prepare(self.ctx.doc.generation(), &db, &self.edits)?,
            None => self.ctx.doc.prepare(&db),
        };
        lap("encode");
        drop(db);
        let doc = &self.ctx.doc;
        {
            let mut c = self.sync.cache.lock_or_reset();
            c.fingerprint = None;
            c.db = None;
        }
        self.commit(true, |c| {
            doc.write_in(c, &encoded)?;
            for k in &plugins.remove {
                crate::plugin_storage::remove(c, k)?;
            }
            for (k, v) in &plugins.set {
                crate::plugin_storage::set(c, k, v)?;
            }
            Ok(())
        })?;
        lap("write");
        drop(encoded);
        // Invalidate stale view + chat store. On desktop with a visible screen,
        // pre-warm the lightweight client view cache so the reloading page's
        // GET /api/read returns from warm memory; skip on mobile or hidden
        // screens to avoid post-sync RAM spikes under OS LMK limits.
        self.ctx.invalidate(self.st);
        let platform = self.sync.state.cfg.shell_platform.as_str();
        if should_prewarm_view_cache(platform, crate::app_shell::screen_visible()) {
            if self.ctx.load_cache_if_missing(self.st, false).unwrap_or(false) {
                let _ = self.ctx.view_bytes(self.st);
                let _ = self.ctx.refresh_etag(self.st);
            }
        } else if is_mobile_platform(platform) {
            let _ = crate::memory::purge_os_allocator();
        }
        Ok(())
    }

    fn plugins_read_all(&mut self) -> Result<IndexMap<String, Value>, String> {
        // Reusing a value requires identical bytes. Neither the length
        // nor a millisecond timestamp can distinguish rapid plugin writes.
        let mut old = std::mem::take(&mut self.sync.cache.lock_or_reset().plugins);
        let mut rows = Vec::with_capacity(old.len());
        crate::plugin_storage::visit_raw(&self.ctx.kv.lock(), |key, bytes| {
            let hash: [u8; 32] = Sha256::digest(bytes).into();
            let value = match old.remove(&key) {
                Some((previous, value)) if hash == previous => Ok(value),
                _ => Err(bytes.to_vec()),
            };
            rows.push((key, hash, value));
        }).map_err(|e| e.to_string())?;
        drop(old);
        let mut out = IndexMap::with_capacity(rows.len());
        let mut next = HashMap::with_capacity(rows.len());
        for (k, hash, value) in rows {
            let v = match value {
                Ok(cached) => cached,
                Err(raw) => crate::jsjson::parse(String::from_utf8_lossy(&raw).as_bytes())
                    .map_err(|e| format!("plugin storage value {k} is unreadable: {e}"))?,
            };
            next.insert(k.clone(), (hash, v.clone()));
            out.insert(k, v);
        }
        self.sync.cache.lock_or_reset().plugins = next;
        Ok(out)
    }

    fn archive_read(&mut self, stub: &Value) -> Result<Value, String> {
        let cha = stub.get("chaId").as_str().unwrap_or("").to_string();
        let at = stub.get("archivedAt").as_f64().unwrap_or(0.0) as i64;
        let key = crate::archive::row_key(&cha, at);
        let fingerprint: Option<[u8; 32]> = self.ctx.kv.content_fingerprint(&key)
            .map_err(|e| e.to_string())?.map(|bytes| Sha256::digest(bytes).into());
        if let Some((hash, v)) = self.sync.cache.lock_or_reset().archive.get(&key) {
            if Some(*hash) == fingerprint { return Ok(v.clone()); }
        }
        let name = stub.get("name").as_str().filter(|s| !s.is_empty()).unwrap_or(&cha).to_string();
        match crate::archive::decode_payload(&self.ctx.kv, &cha, at)? {
            Some((payload, _)) => {
                let c = payload.get("character").clone();
                if let Some(hash) = fingerprint {
                    self.sync.cache.lock_or_reset().archive.insert(key, (hash, c.clone()));
                }
                Ok(c)
            }
            None => Err(format!("Deactivated character data missing: {name}")),
        }
    }

    fn archive_write(&mut self, character: &Value) -> Result<Value, String> {
        let cha = character.get("chaId").as_str().unwrap_or("");
        if !crate::archive::is_archivable_cha_id(cha) {
            return Err(format!("Cannot deactivate character {}", crate::jsjson::to_js_string(character.get("chaId"))));
        }
        let row = crate::archive::prepare_row(&self.ctx.kv, cha, &character.normalized())?;
        let stub = row.stub.clone();
        self.pending.archives.push(row);
        Ok(stub)
    }
}

/// This device as a [`LocalSide`]: every call holds the storage queue.
pub(super) struct ServerLocal(pub(super) Arc<Sync>, pub(super) Option<String>);

impl ServerLocal {
    pub(super) async fn run<T: Send + 'static>(&self, f: impl FnOnce(&mut ServerHost) -> Result<T, String> + Send + 'static) -> Result<T, SyncError> {
        let sync = self.0.clone();
        let t = Instant::now();
        let r = self
            .0
            .state
            .with_db(move |ctx, st| {
                log::debug!("[Sync] local: queue wait {} ms", t.elapsed().as_millis());
                let mut host = ServerHost::new(&sync, ctx, st);
                f(&mut host)
            })
            .await;
        log::debug!("[Sync] local: done {} ms", t.elapsed().as_millis());
        self.0.touch_cache();
        r.map_err(SyncError::new)
    }
}

impl SyncSide for ServerLocal {
    async fn check_automatic(&self, _sending_only: bool) -> Result<(), SyncError> {
        if self.0.blocking(|s| s.ask_every_time()).await {
            return Err(SyncError::coded("Sync now requires confirmation.", "SYNC_MODE_CHANGED"));
        }
        Ok(())
    }

    async fn index(&self) -> Result<IndexResult, SyncError> {
        self.run(|h| h.index_snapshot()).await
    }
    async fn entities(&self, ids: Vec<String>) -> Result<IndexMap<String, Value>, SyncError> {
        self.run(move |h| store::entities(h, &ids)).await
    }
    async fn apply(&self, change: Change) -> Result<ApplyResult, SyncError> {
        if self.0.updating() {
            return Err(SyncError::coded("Sync paused for update", "SYNC_PAUSED"));
        }
        let ticket = self.0.track(self.1.as_deref().unwrap_or(""), activity::Flow::Receive, activity::Batch::change(&change), false);
        let result = self.run(move |h| h.apply_snapshot(change)).await?;
        ticket.applied(result.ok);
        Ok(result)
    }
    async fn set_base(&self, peer: &str, base: Arc<Base>) -> Result<(), SyncError> {
        let peer = peer.to_string();
        self.0.blocking(move |s| s.save_agreement(&peer, base)).await.map_err(SyncError::new)
    }
}

impl LocalSide for ServerLocal {
    async fn get_base(&self, peer: &str) -> Result<Option<Arc<Base>>, SyncError> {
        let peer = peer.to_string();
        self.0.blocking(move |s| s.load_agreement(&peer)).await.map_err(SyncError::new)
    }
}

/// A [`Host`] for metadata-only operations (bases).
pub(super) struct MetaOnly<'a>(pub(super) &'a Sync);
impl Host for MetaOnly<'_> {
    fn device_id(&self) -> String {
        self.0.device_id.clone()
    }
    fn now(&self) -> f64 {
        now_ms()
    }
    fn read_full_db(&mut self) -> Result<Value, String> {
        Err("not available".into())
    }
    fn replace_full_db(&mut self, _db: Value) -> Result<(), String> {
        Err("not available".into())
    }
    fn get_meta(&mut self, key: &str) -> Option<Value> {
        self.0.meta(key)
    }
    fn set_meta(&mut self, key: &str, v: &Value) {
        self.0.set_meta(key, v)
    }
}

#[cfg(test)]
mod prewarm_tests {
    use super::*;

    struct VisibleGuard(bool);
    impl Drop for VisibleGuard {
        fn drop(&mut self) {
            crate::app_shell::set_screen_visible(self.0);
        }
    }

    fn make_sync_for_platform(platform: &str) -> (Arc<Sync>, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("risupost-host-prewarm-{platform}-{}-{}", std::process::id(), crate::auth::random_hex(4)));
        std::fs::create_dir_all(&dir).unwrap();
        let mut env = HashMap::new();
        env.insert("RISUPOST_SHELL_PLATFORM".into(), platform.into());
        let cfg = crate::config::Config::from_map(env, dir.clone());
        let state = crate::server::init_state(cfg).unwrap();
        let lan = Arc::new(Lan::new(APP_TAG, "dev-test".into(), "test".into(), 0));
        let sync = Arc::new(Sync {
            state,
            device_id: "dev-test".into(),
            device_name: "test".into(),
            client: reqwest::Client::builder().no_proxy().build().unwrap(),
            vol: Mutex::new(Vol::default()),
            meta_lock: Mutex::new(()),
            cache: Mutex::new(DecodedCache::default()),
            lan,
            update_hold: tokio::sync::watch::channel(None).0,
            running: Mutex::new(None),
            question_wake: Arc::new(tokio::sync::Notify::new()),
            peer_event: tokio::sync::watch::channel(0).0,
            ui_event: tokio::sync::watch::channel(0).0,
            pass_wake: Arc::new(tokio::sync::Notify::new()),
            standby_wake: Arc::new(tokio::sync::Notify::new()),
            weak: Mutex::new(Weak::new()),
        });
        *sync.weak.lock_or_recover() = Arc::downgrade(&sync);
        (sync, dir)
    }

    #[test]
    fn prewarm_policy_skips_mobile_and_hidden() {
        assert!(!should_prewarm_view_cache("android", true));
        assert!(!should_prewarm_view_cache("android", false));
        assert!(!should_prewarm_view_cache("ios", true));
        assert!(!should_prewarm_view_cache("ios", false));
        assert!(!should_prewarm_view_cache("windows", false));
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        {
            assert!(should_prewarm_view_cache("windows", true));
            assert!(should_prewarm_view_cache("", true));
        }
    }

    #[tokio::test]
    async fn undo_reuses_only_an_unchanged_plugin_store() {
        use crate::plugin_storage as plugins;
        let (sync, dir) = make_sync_for_platform("android");
        sync.state.with_db({
            let sync = sync.clone();
            move |ctx, st| {
                let key = plugins::kv_key_for("opaque");
                let manifest = format!("{}{SYNC_UNDO_ID}", plugins::SNAPSHOT_PREFIX);
                let local_write = |t| {
                    let db = jsobj! {"characters" => Value::new_arr(), "temperature" => t};
                    ctx.doc.write(&ctx.doc.prepare(&db)).unwrap();
                };
                local_write(42.0);
                ctx.kv.set(&key, b"first").unwrap();
                let host = ServerHost::new(&sync, ctx, st);
                host.commit(true, |_| Ok(())).unwrap();
                let saved = sync.revisions().unwrap().plugins;
                let first = ctx.kv.get(&manifest).unwrap().unwrap();
                local_write(43.0);
                host.commit(true, |_| Ok(())).unwrap();
                assert_eq!(sync.revisions().unwrap().plugins, saved, "a chat-only write copied the plugin store");
                ctx.kv.set(&key, b"other").unwrap();
                host.commit(true, |_| Ok(())).unwrap();
                let second = ctx.kv.get(&manifest).unwrap().unwrap();
                assert_ne!(first, second);
                ctx.kv.tx(|c| plugins::drop_snapshot(c, SYNC_UNDO_ID)).unwrap();
                local_write(44.0);
                host.commit(true, |_| Ok(())).unwrap();
                assert_eq!(ctx.kv.get(&manifest).unwrap().unwrap(), second);
                ctx.kv.set(&key, b"later").unwrap();
                ctx.kv.tx(|c| plugins::restore_from(c, SYNC_UNDO_ID)).unwrap();
                assert_eq!(ctx.kv.get(&key).unwrap().unwrap().as_slice(), b"other");
            }
        }).await;
        drop(sync);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn failed_epoch_write_rolls_back_the_whole_sync_and_undo() {
        let (sync, dir) = make_sync_for_platform("android");
        sync.state.with_db({
            let sync = sync.clone();
            move |ctx, st| {
                let initial = jsobj! {"characters" => Value::new_arr(), "temperature" => 42.0};
                ctx.doc.write(&ctx.doc.prepare(&initial)).unwrap();
                let raw = ctx.doc.read_encoded().unwrap().unwrap();
                let rev = sync.revisions().unwrap();
                let key = crate::plugin_storage::kv_key_for("test");
                let mut host = ServerHost::new(&sync, ctx, st);
                let archived = jsobj! {"chaId" => "archived", "name" => "test", "chats" => Value::new_arr()};
                let stub = host.archive_write(&archived).unwrap();
                let archive = crate::archive::row_key("archived", stub.get("archivedAt").as_f64().unwrap() as i64);
                host.pending.devices = Some(jsobj! {"peer" => jsobj! {"name" => "Phone"}});
                let next = jsobj! {"temperature" => 98.0, "characters" => Value::new_arr()};
                let writes = || PluginWrites { set: vec![("test".into(), Value::from("changed"))], remove: Vec::new() };
                ctx.kv.lock().execute_batch("CREATE TEMP TRIGGER reject_epoch BEFORE INSERT ON main.kv
                    WHEN NEW.key='sync/meta/epoch' BEGIN SELECT RAISE(ABORT, 'forced epoch failure'); END;").unwrap();
                let error = host.replace_raw_db(next.clone(), writes()).unwrap_err();
                assert!(error.contains("forced epoch failure"), "{error}");
                assert_eq!(ctx.doc.read_encoded().unwrap().unwrap(), raw);
                assert_eq!(sync.revisions().unwrap(), rev);
                for k in [key.as_str(), archive.as_str(), SYNC_UNDO_KEY, "sync/meta/undo", "sync/meta/epoch", "sync/meta/devices", "sync/meta/devicesEpoch"] {
                    assert!(ctx.kv.get(k).unwrap().is_none(), "commit leaked {k}");
                }
                ctx.kv.lock().execute_batch("DROP TRIGGER reject_epoch").unwrap();
                host.replace_raw_db(next, writes()).unwrap();
                assert_ne!(ctx.doc.read_encoded().unwrap().unwrap(), raw);
                for k in [key.as_str(), archive.as_str(), SYNC_UNDO_KEY, "sync/meta/undo", "sync/meta/epoch", "sync/meta/devices", "sync/meta/devicesEpoch"] {
                    assert!(ctx.kv.get(k).unwrap().is_some(), "commit missed {k}");
                }
                assert_eq!(sync.meta("epoch").unwrap().as_f64(), Some(1.0));
            }
        }).await;
        drop(sync);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn replace_raw_db_skips_prewarm_on_mobile_and_hidden_screens() {
        let _restore = VisibleGuard(crate::app_shell::screen_visible());
        let sample = crate::jsjson::parse(br#"{"temperature":80,"characters":[],"botPresets":[]}"#).unwrap();

        // 1) Mobile (android), even when visible: must NOT eagerly pre-warm cache/view_bytes.
        crate::app_shell::set_screen_visible(true);
        let (mobile_sync, mobile_dir) = make_sync_for_platform("android");
        let (m_cache, m_view, m_persisted) = mobile_sync
            .state
            .with_db({
                let sync = mobile_sync.clone();
                let db = sample.clone();
                move |ctx, st| {
                    let mut host = ServerHost::new(&sync, ctx, st);
                    host.replace_raw_db(db, PluginWrites::default()).unwrap();
                    (host.st.cache.is_some(), host.ctx.release_derived(host.st) > 0, host.ctx.doc.size().unwrap().is_some())
                }
            })
            .await;
        assert!(m_persisted);
        assert!(!m_cache, "mobile must not eagerly pre-warm DB cache after replace_raw_db");
        assert!(!m_view, "mobile must not eagerly pre-warm view_bytes after replace_raw_db");
        drop(mobile_sync);
        let _ = std::fs::remove_dir_all(&mobile_dir);

        // 2) Desktop when screen is hidden: must NOT eagerly pre-warm.
        crate::app_shell::set_screen_visible(false);
        let (hidden_sync, hidden_dir) = make_sync_for_platform("windows");
        let (h_cache, h_view, h_persisted) = hidden_sync
            .state
            .with_db({
                let sync = hidden_sync.clone();
                let db = sample.clone();
                move |ctx, st| {
                    let mut host = ServerHost::new(&sync, ctx, st);
                    host.replace_raw_db(db, PluginWrites::default()).unwrap();
                    (host.st.cache.is_some(), host.ctx.release_derived(host.st) > 0, host.ctx.doc.size().unwrap().is_some())
                }
            })
            .await;
        assert!(h_persisted);
        assert!(!h_cache, "hidden screen must not eagerly pre-warm DB cache");
        assert!(!h_view, "hidden screen must not eagerly pre-warm view_bytes");
        drop(hidden_sync);
        let _ = std::fs::remove_dir_all(&hidden_dir);

        // 3) Desktop when screen is visible: pre-warms cache and view_bytes.
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        {
            crate::app_shell::set_screen_visible(true);
            let (desk_sync, desk_dir) = make_sync_for_platform("windows");
            let (d_cache, d_view) = desk_sync
                .state
                .with_db({
                    let sync = desk_sync.clone();
                    let db = sample;
                    move |ctx, st| {
                        let mut host = ServerHost::new(&sync, ctx, st);
                        host.replace_raw_db(db, PluginWrites::default()).unwrap();
                        (host.st.cache.is_some(), host.ctx.release_derived(host.st) > 0)
                    }
                })
                .await;
            assert!(d_cache, "visible desktop should pre-warm DB cache");
            assert!(d_view, "visible desktop should pre-warm view_bytes");
            drop(desk_sync);
            let _ = std::fs::remove_dir_all(&desk_dir);
        }
    }
}
