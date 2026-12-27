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
            Arc::ptr_eq(x, y)
                || (x.len() == y.len()
                    && x.iter().zip(y.iter()).all(|((k1, v1), (k2, v2))| {
                        ((k1.len() == k2.len() && k1.as_ptr() == k2.as_ptr()) || k1 == k2) && same_tree(v1, v2)
                    }))
        }
        (Value::Arr(x), Value::Arr(y)) => Arc::ptr_eq(x, y) || (x.len() == y.len() && x.iter().zip(y.iter()).all(|(p, q)| same_tree(p, q))),
        (Value::Num(x), Value::Num(y)) => x.to_bits() == y.to_bits(),
        (Value::Str(x), Value::Str(y)) => (x.len() == y.len() && x.as_ptr() == y.as_ptr()) || x == y,
        (Value::Bin(x), Value::Bin(y)) => (x.len() == y.len() && x.as_ptr() == y.as_ptr()) || x == y,
        (Value::Ext(t, x), Value::Ext(u, y)) => t == u && ((x.len() == y.len() && x.as_ptr() == y.as_ptr()) || x == y),
        (Value::Bool(x), Value::Bool(y)) => x == y,
        (Value::Null, Value::Null) | (Value::Undefined, Value::Undefined) => true,
        _ => false,
    }
}

/// Ordered key index + watch token for `DecodedCache.plugins` (holds no plugin
/// payloads, so idle/memory eviction of `DecodedCache` frees all plugin values).
pub(super) struct PluginReadMeta {
    watch_id: i64,
    /// `(kv_key, decoded_name)` sorted by `kv_key` (matches SQLite `ORDER BY key`).
    order: Vec<(String, String)>,
}

fn next_plugin_watch_id() -> i64 {
    static NEXT: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(1);
    NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
}

fn install_plugin_read_watch(c: &rusqlite::Connection) -> crate::kv::KvResult<()> {
    c.execute_batch(
        "DROP TRIGGER IF EXISTS temp.sync_plugin_read_insert;
         DROP TRIGGER IF EXISTS temp.sync_plugin_read_delete;
         DROP TRIGGER IF EXISTS temp.sync_plugin_read_update;
         DROP TRIGGER IF EXISTS temp.sync_plugin_read_rename;
         DROP TABLE IF EXISTS temp.sync_plugin_read_changed;
         DROP TABLE IF EXISTS temp.sync_plugin_read_watch;
         CREATE TEMP TABLE sync_plugin_read_watch (watch_id INTEGER, external INTEGER, schema_id INTEGER);
         CREATE TEMP TABLE sync_plugin_read_changed (key TEXT PRIMARY KEY);
         CREATE TEMP TRIGGER sync_plugin_read_bound AFTER INSERT ON sync_plugin_read_changed
         WHEN NEW.rowid >= 512 BEGIN DELETE FROM sync_plugin_read_watch; END;",
    )?;
    let prefix = crate::plugin_storage::PREFIX;
    let marker = crate::plugin_storage::MARKER_KEY;
    for (name, event, key, extra) in [
        ("insert", "INSERT", "NEW.key", "1"),
        ("delete", "DELETE", "OLD.key", "1"),
        ("update", "UPDATE", "NEW.key", "1"),
        ("rename", "UPDATE OF key", "OLD.key", "OLD.key != NEW.key"),
    ] {
        c.execute_batch(&format!(
            "CREATE TEMP TRIGGER sync_plugin_read_{name} AFTER {event} ON main.kv
             WHEN ({extra}) AND {key} >= '{prefix}' AND {key} < 'plugin-storage0' AND {key} <> '{marker}'
               AND EXISTS (SELECT 1 FROM sync_plugin_read_watch)
             BEGIN INSERT INTO sync_plugin_read_changed VALUES ({key}) ON CONFLICT(key) DO NOTHING; END;"
        ))?;
    }
    Ok(())
}

fn arm_plugin_read_watch(c: &rusqlite::Connection, watch_id: i64, stamp: (i64, i64)) -> crate::kv::KvResult<()> {
    c.execute("DELETE FROM sync_plugin_read_changed", [])?;
    c.execute("DELETE FROM sync_plugin_read_watch", [])?;
    c.prepare_cached(
        "INSERT INTO sync_plugin_read_watch VALUES (?, ?, ?)",
    )?
    .execute([watch_id, stamp.0, stamp.1])?;
    Ok(())
}

fn plugin_read_watch_installed(c: &rusqlite::Connection) -> crate::kv::KvResult<bool> {
    c.prepare_cached(
        "SELECT count(*) = 7 FROM sqlite_temp_schema WHERE
         (type = 'table' AND name IN ('sync_plugin_read_watch','sync_plugin_read_changed')) OR
         (type = 'trigger' AND name = 'sync_plugin_read_bound' AND tbl_name = 'sync_plugin_read_changed') OR
         (type = 'trigger' AND tbl_name = 'kv' AND name IN (
            'sync_plugin_read_insert','sync_plugin_read_delete','sync_plugin_read_update','sync_plugin_read_rename'))",
    )?.query_row([], |r| r.get(0))
}

// Hashing and JSON parsing run outside the KV lock. Do not publish an old
// digest if any writer, another read, or a TEMP reset intervened. Failure to
// seed this optional cache simply means the next backup hashes its own rows.
fn publish_plugin_hashes<'a>(
    kv: &crate::kv::Kv,
    watch_id: i64,
    hashes: impl Iterator<Item = (&'a str, &'a [u8; 32])>,
) -> crate::kv::KvResult<()> {
    let mut conn = kv.lock();
    let c = conn.savepoint()?;
    // Pin main as well as temp before comparing the external version.
    c.prepare_cached("SELECT 1 FROM main.kv LIMIT 1")?.exists([])?;
    if plugin_read_watch_installed(&c)? && c.prepare_cached(
        "SELECT 1 FROM sync_plugin_read_watch, pragma_data_version, pragma_schema_version
         WHERE watch_id = ? AND external = data_version AND schema_id = schema_version
         AND NOT EXISTS (SELECT 1 FROM sync_plugin_read_changed)",
    )?.exists([watch_id])? {
        crate::plugin_storage::remember_read_hashes(&c, hashes)?;
    }
    c.commit()
}

fn parse_plugin_raw(name: &str, raw: &[u8]) -> Result<([u8; 32], Value), String> {
    let hash: [u8; 32] = Sha256::digest(raw).into();
    let v = crate::jsjson::parse(String::from_utf8_lossy(raw).as_bytes())
        .map_err(|e| format!("plugin storage value {name} is unreadable: {e}"))?;
    Ok((hash, v))
}

fn parse_plugins_in_parallel(raw_rows: Vec<(usize, String, Vec<u8>)>) -> Result<Vec<(usize, [u8; 32], Value)>, String> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1).min(4);
    if threads < 2 || raw_rows.len() < 16 {
        let mut out = Vec::with_capacity(raw_rows.len());
        for (idx, name, raw) in raw_rows {
            let (hash, v) = parse_plugin_raw(&name, &raw)?;
            out.push((idx, hash, v));
        }
        return Ok(out);
    }
    let next = AtomicUsize::new(0);
    let parts: Vec<Result<Vec<(usize, [u8; 32], Value)>, String>> = std::thread::scope(|sc| {
        let handles: Vec<_> = (0..threads)
            .map(|_| {
                let raw_rows = &raw_rows;
                let next = &next;
                sc.spawn(move || {
                    let mut got = Vec::new();
                    loop {
                        let k = next.fetch_add(1, Ordering::Relaxed);
                        if k >= raw_rows.len() {
                            break;
                        }
                        let (idx, ref name, ref raw) = raw_rows[k];
                        let (hash, v) = parse_plugin_raw(name, raw)?;
                        got.push((idx, hash, v));
                    }
                    Ok(got)
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().unwrap_or_else(|_| Err("plugin parse worker panicked".into())))
            .collect()
    });
    let mut out = Vec::with_capacity(raw_rows.len());
    for part in parts {
        out.extend(part?);
    }
    Ok(out)
}

/// Key-order-insensitive structural equality for deciding whether a composed
/// document already matches the document on disk (ignoring property-order
/// shifts introduced by `decompose`/`compose` or `local_data` key re-insertion).
fn same_doc_content(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Obj(x), Value::Obj(y)) => {
            if Arc::ptr_eq(x, y) {
                return true;
            }
            if x.len() != y.len() || x.has_duplicate_keys() || y.has_duplicate_keys() {
                return false;
            }
            if x.len() > 32 {
                let ymap: HashMap<&str, &Value> = y.iter().map(|(k, v)| (k.as_str(), v)).collect();
                x.iter().all(|(k, v)| ymap.get(k.as_str()).is_some_and(|w| same_doc_content(v, w)))
            } else {
                x.iter().all(|(k, v)| y.get(k.as_str()).is_some_and(|w| same_doc_content(v, w)))
            }
        }
        (Value::Arr(x), Value::Arr(y)) => Arc::ptr_eq(x, y) || (x.len() == y.len() && x.iter().zip(y.iter()).all(|(p, q)| same_doc_content(p, q))),
        (Value::Num(x), Value::Num(y)) => x.to_bits() == y.to_bits(),
        (Value::Str(x), Value::Str(y)) => (x.len() == y.len() && x.as_ptr() == y.as_ptr()) || x == y,
        (Value::Bin(x), Value::Bin(y)) => (x.len() == y.len() && x.as_ptr() == y.as_ptr()) || x == y,
        (Value::Ext(t, x), Value::Ext(u, y)) => t == u && ((x.len() == y.len() && x.as_ptr() == y.as_ptr()) || x == y),
        (Value::Bool(x), Value::Bool(y)) => x == y,
        (Value::Null, Value::Null) | (Value::Undefined, Value::Undefined) => true,
        _ => false,
    }
}

fn projected_chats_untouched(p: &projected::Projection, db: &Value) -> bool {
    let Some(chars) = db.get("characters").as_arr() else { return false };
    for c in chars {
        let Some(cha) = c.get("chaId").as_str() else { return false };
        let Some(chats) = c.get("chats").as_arr() else { return false };
        for v in chats {
            let Some(chat) = v.get("id").as_str() else { return false };
            if p.hash(&format!("chat:{cha}:{chat}"), v).is_none() {
                return false;
            }
        }
    }
    true
}

fn is_reusable_normalized(v: &Value) -> bool {
    match v {
        Value::Undefined | Value::Bin(_) | Value::Ext(..) => false,
        Value::Num(n) => n.is_finite(),
        Value::Arr(a) => a.iter().all(is_reusable_normalized),
        Value::Obj(o) => !o.has_duplicate_keys() && o.values().all(is_reusable_normalized),
        _ => true,
    }
}

fn can_reuse_written_db(ctx: &DbCtx, db: &Value) -> bool {
    if !is_reusable_normalized(db) {
        return false;
    }
    if db.get("botPresets").as_arr().is_some_and(|a| a.iter().any(|v| v.is_object_like() && !v.get("id").truthy())) {
        return false;
    }
    if ctx.kv.get(crate::db::REMOTE_MIGRATION_MARKER).ok().flatten().is_none_or(|m| m.is_empty()) {
        return false;
    }
    let mut probe = db.clone();
    ctx.view_only_safe(&mut probe)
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

    fn read_local_overlay(&mut self) -> Result<Option<Value>, String> {
        if let Some(p) = &self.projected {
            return Ok(Some(p.view.clone()));
        }
        self.ctx.refuse_if_locked().map_err(|e| e.message)?;
        self.ctx.flush_pending(self.st).map_err(|e| e.message)?;
        let Some(fp) = db_fingerprint(self.ctx)? else { return Ok(None) };
        {
            let c = self.sync.cache.lock_or_reset();
            if c.fingerprint.as_deref() == Some(fp.as_slice()) {
                if let Some(db) = &c.db {
                    return Ok(Some(db.clone()));
                }
            }
        }
        if self.ctx.doc.kind() != crate::doc_store::DocKind::Legacy {
            if let Some(view) = self.ctx.doc.load_view_value().map_err(|e| e.to_string())? {
                if crate::archive::find_unmerged(&self.ctx.kv, &view).is_empty() {
                    return Ok(Some(view));
                }
            }
        }
        self.read_raw_db()
    }

    fn replace_raw_db(&mut self, db: Value, plugins: PluginWrites) -> Result<(), String> {
        self.ctx.refuse_if_locked().map_err(|e| e.message)?;
        let t = Instant::now();
        let lap = |what: &str| log::debug!("[Sync] replace: {what} {} ms", t.elapsed().as_millis());
        let has_plugin_writes = !plugins.set.is_empty() || !plugins.remove.is_empty();
        let doc_unchanged = has_plugin_writes && self.pending.archives.is_empty() && self.at.is_some() && match &self.projected {
            Some(p) => same_doc_content(&p.view, &db) && projected_chats_untouched(p, &db),
            None => db_fingerprint(self.ctx)?.is_some_and(|fp| {
                let c = self.sync.cache.lock_or_reset();
                c.fingerprint.as_deref() == Some(fp.as_slice()) && c.db.as_ref().is_some_and(|cur| same_doc_content(cur, &db))
            }),
        };
        if doc_unchanged {
            drop(db);
            self.commit(true, |c| {
                for k in &plugins.remove {
                    crate::plugin_storage::remove(c, k)?;
                }
                for (k, v) in &plugins.set {
                    crate::plugin_storage::set(c, k, v)?;
                }
                Ok(())
            })?;
            lap("plugins-only write");
            return Ok(());
        }
        let encoded = match &self.projected {
            Some(p) => p.prepare(self.ctx.doc.generation(), &db, &self.edits)?,
            None => self.ctx.doc.prepare(&db),
        };
        lap("encode");
        let platform = self.sync.state.cfg.shell_platform.as_str();
        let retained_db = if self.projected.is_none() && !is_mobile_platform(platform)
            && !plugins.set.iter().any(|(k, _)| crate::plugin_storage::RESERVED_KEYS.contains(&k.as_str()))
            && can_reuse_written_db(self.ctx, &db) {
            Some(db)
        } else {
            drop(db);
            None
        };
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
        if let Some(db) = retained_db {
            if let Ok(Some(after)) = db_fingerprint(self.ctx) {
                let mut c = self.sync.cache.lock_or_reset();
                c.fingerprint = Some(after);
                c.db = Some(db);
            }
        }
        // Invalidate stale view + chat store. On desktop with a visible screen,
        // pre-warm the lightweight client view cache so the reloading page's
        // GET /api/read returns from warm memory; skip on mobile or hidden
        // screens to avoid post-sync RAM spikes under OS LMK limits.
        self.ctx.invalidate(self.st);
        if should_prewarm_view_cache(platform, crate::app_shell::screen_visible()) {
            if self.ctx.load_cache_if_missing(self.st, false).unwrap_or(false) {
                let _ = self.ctx.view_bytes(self.st);
                let _ = self.ctx.refresh_etag(self.st);
            }
        }
        Ok(())
    }

    fn plugins_read_all(&mut self) -> Result<IndexMap<String, Value>, String> {
        for attempt in 0..2 {
            let meta = {
                let mut c = self.sync.cache.lock_or_reset();
                c.plugins_meta.take().filter(|m| attempt == 0 && c.plugins.len() == m.order.len())
            };

            enum ReadPlan {
                Unchanged,
                Incremental {
                    watch_id: i64,
                    dirty: Vec<(String, String, Option<Vec<u8>>)>,
                },
                Full {
                    watch_id: i64,
                    rows: Vec<(String, String, Result<([u8; 32], Value), Vec<u8>>)>,
                },
            }

            let plan = {
                // Pin a single WAL snapshot for the version stamp, keys and
                // their values. A concurrent connection may commit while the
                // rows are being read. Never tag older bytes with its version.
                // The savepoint also rolls back any partial TEMP installation.
                let mut connection = self.ctx.kv.lock();
                let c = connection.savepoint().map_err(|e| e.to_string())?;
                if !plugin_read_watch_installed(&c).map_err(|e| e.to_string())? {
                    install_plugin_read_watch(&c).map_err(|e| e.to_string())?;
                }
                let stamp: (i64, i64) = c.prepare_cached(
                    "SELECT data_version, schema_version FROM pragma_data_version, pragma_schema_version"
                ).and_then(|mut s| s.query_row([], |r| Ok((r.get(0)?, r.get(1)?)))).map_err(|e| e.to_string())?;
                let tracked = match &meta {
                    Some(m) => c
                        .prepare_cached(
                            "SELECT 1 FROM sync_plugin_read_watch
                             WHERE watch_id = ? AND external = ? AND schema_id = ?",
                        )
                        .map_err(|e| e.to_string())?
                        .exists([m.watch_id, stamp.0, stamp.1])
                        .map_err(|e| e.to_string())?,
                    None => false,
                };
                let plan = if tracked {
                    let dirty_keys: Vec<String> = c
                        .prepare_cached("SELECT key FROM sync_plugin_read_changed ORDER BY key")
                        .map_err(|e| e.to_string())?
                        .query_map([], |r| r.get(0))
                        .map_err(|e| e.to_string())?
                        .collect::<crate::kv::KvResult<_>>()
                        .map_err(|e| e.to_string())?;
                    if dirty_keys.is_empty() {
                        ReadPlan::Unchanged
                    } else {
                        let mut dirty = Vec::with_capacity(dirty_keys.len());
                        for kv_key in dirty_keys {
                            let bytes = crate::kv::raw::get(&c, &kv_key).map_err(|e| e.to_string())?;
                            let name = crate::plugin_storage::decode_key(&kv_key);
                            dirty.push((kv_key, name, bytes));
                        }
                        let watch_id = next_plugin_watch_id();
                        arm_plugin_read_watch(&c, watch_id, stamp).map_err(|e| e.to_string())?;
                        ReadPlan::Incremental { watch_id, dirty }
                    }
                } else {
                    let mut old = std::mem::take(&mut self.sync.cache.lock_or_reset().plugins);
                    let mut rows = Vec::with_capacity(old.len());
                    crate::plugin_storage::visit_raw_kv(&c, |kv_key, name, bytes| {
                        let entry = if old.is_empty() {
                            Err(bytes.to_vec())
                        } else {
                            match old.remove(&name) {
                                Some((previous, value)) => {
                                    let hash: [u8; 32] = Sha256::digest(bytes).into();
                                    if hash == previous {
                                        Ok((hash, value))
                                    } else {
                                        Err(bytes.to_vec())
                                    }
                                }
                                None => Err(bytes.to_vec()),
                            }
                        };
                        rows.push((kv_key, name, entry));
                    })
                    .map_err(|e| e.to_string())?;
                    drop(old);
                    let watch_id = next_plugin_watch_id();
                    arm_plugin_read_watch(&c, watch_id, stamp).map_err(|e| e.to_string())?;
                    ReadPlan::Full { watch_id, rows }
                };
                c.commit().map_err(|e| e.to_string())?;
                plan
            };

            match plan {
                ReadPlan::Unchanged => {
                    let m = meta.expect("tracked implies meta");
                    let mut cache = self.sync.cache.lock_or_reset();
                    if cache.plugins.len() != m.order.len() {
                        continue;
                    }
                    let mut out = IndexMap::with_capacity(m.order.len());
                    let mut complete = true;
                    for (_, name) in &m.order {
                        if let Some((_, v)) = cache.plugins.get(name) {
                            out.insert(name.clone(), v.clone());
                        } else {
                            complete = false;
                            break;
                        }
                    }
                    if !complete {
                        continue;
                    }
                    cache.plugins_meta = Some(m);
                    return Ok(out);
                }
                ReadPlan::Incremental { watch_id, dirty } => {
                    let mut m = meta.expect("tracked implies meta");
                    let mut parsed = Vec::with_capacity(dirty.len());
                    for (kv_key, name, bytes_opt) in dirty {
                        match bytes_opt {
                            None => parsed.push((kv_key, name, None)),
                            Some(raw) => {
                                let hash: [u8; 32] = Sha256::digest(&raw).into();
                                let reused = self
                                    .sync
                                    .cache
                                    .lock_or_reset()
                                    .plugins
                                    .get(&name)
                                    .filter(|(prev, _)| *prev == hash)
                                    .map(|(_, v)| v.clone());
                                let v = match reused {
                                    Some(cached) => cached,
                                    None => crate::jsjson::parse(String::from_utf8_lossy(&raw).as_bytes())
                                        .map_err(|e| format!("plugin storage value {name} is unreadable: {e}"))?,
                                };
                                parsed.push((kv_key, name, Some((hash, v))));
                            }
                        }
                    }
                    let _ = publish_plugin_hashes(
                        &self.ctx.kv,
                        watch_id,
                        parsed.iter().filter_map(|(key, _, row)| row.as_ref().map(|(hash, _)| (key.as_str(), hash))),
                    );
                    let mut cache = self.sync.cache.lock_or_reset();
                    if cache.plugins.len() != m.order.len() {
                        continue;
                    }
                    for (kv_key, name, entry) in parsed {
                        match entry {
                            None => {
                                if let Ok(pos) = m.order.binary_search_by(|(k, _)| k.as_str().cmp(kv_key.as_str())) {
                                    m.order.remove(pos);
                                }
                                if !m.order.iter().any(|(_, n)| n == &name) {
                                    cache.plugins.remove(&name);
                                }
                            }
                            Some((hash, v)) => {
                                cache.plugins.insert(name.clone(), (hash, v));
                                if let Err(pos) = m.order.binary_search_by(|(k, _)| k.as_str().cmp(kv_key.as_str())) {
                                    m.order.insert(pos, (kv_key, name));
                                }
                            }
                        }
                    }
                    if cache.plugins.len() != m.order.len() {
                        continue;
                    }
                    let mut out = IndexMap::with_capacity(m.order.len());
                    let mut complete = true;
                    for (_, name) in &m.order {
                        if let Some((_, v)) = cache.plugins.get(name) {
                            out.insert(name.clone(), v.clone());
                        } else {
                            complete = false;
                            break;
                        }
                    }
                    if !complete {
                        continue;
                    }
                    m.watch_id = watch_id;
                    cache.plugins_meta = Some(m);
                    return Ok(out);
                }
                ReadPlan::Full { watch_id, rows } => {
                    let total = rows.len();
                    let mut order: Vec<(String, String)> = Vec::with_capacity(total);
                    let mut resolved: Vec<Option<([u8; 32], Value)>> = vec![None; total];
                    let mut raw_to_parse: Vec<(usize, String, Vec<u8>)> = Vec::new();
                    for (idx, (kv_key, name, entry)) in rows.into_iter().enumerate() {
                        match entry {
                            Ok(pair) => resolved[idx] = Some(pair),
                            Err(raw) => raw_to_parse.push((idx, name.clone(), raw)),
                        }
                        order.push((kv_key, name));
                    }
                    for (idx, hash, v) in parse_plugins_in_parallel(raw_to_parse)? {
                        resolved[idx] = Some((hash, v));
                    }
                    if total != 0 {
                        let _ = publish_plugin_hashes(
                            &self.ctx.kv,
                            watch_id,
                            order.iter().zip(&resolved).filter_map(|((key, _), row)| row.as_ref().map(|(hash, _)| (key.as_str(), hash))),
                        );
                    }
                    let mut out = IndexMap::with_capacity(total);
                    let mut next = HashMap::with_capacity(total);
                    for ((_, name), pair) in order.iter().zip(resolved) {
                        let (hash, v) = pair.expect("every plugin row resolved");
                        next.insert(name.clone(), (hash, v.clone()));
                        out.insert(name.clone(), v);
                    }
                    let trackable = next.len() == order.len();
                    let mut cache = self.sync.cache.lock_or_reset();
                    cache.plugins = next;
                    cache.plugins_meta = trackable.then_some(PluginReadMeta { watch_id, order });
                    return Ok(out);
                }
            }
        }
        Err("plugin storage cache invalidated during read".into())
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
    async fn set_base(&self, peer: &str, base: Arc<Base>, check: session::BaseCheck) -> Result<bool, SyncError> {
        let peer = peer.to_string();
        self.0.blocking(move |s| s.save_agreement(&peer, base, Some(check))).await.map_err(SyncError::new)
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
pub(super) mod prewarm_tests {
    use super::*;

    // Both tests temporarily override the same process-wide shell state.
    static SCREEN_VISIBILITY_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    struct VisibleGuard(bool);
    impl Drop for VisibleGuard {
        fn drop(&mut self) {
            crate::app_shell::set_screen_visible(self.0);
        }
    }

    pub(in crate::sync::server_sync) fn make_sync_for_platform(platform: &str) -> (Arc<Sync>, std::path::PathBuf) {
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
            quiet_wake: Arc::new(tokio::sync::Notify::new()),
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
        let _lock = SCREEN_VISIBILITY_LOCK.lock().await;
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

    fn make_sync_with_doc_format(platform: &str, doc_format: &str) -> (Arc<Sync>, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("risupost-host-sync-{platform}-{doc_format}-{}-{}", std::process::id(), crate::auth::random_hex(4)));
        std::fs::create_dir_all(&dir).unwrap();
        let mut env = HashMap::new();
        env.insert("RISUPOST_SHELL_PLATFORM".into(), platform.into());
        env.insert("RISUPOST_DOC_FORMAT".into(), doc_format.into());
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
            quiet_wake: Arc::new(tokio::sync::Notify::new()),
            weak: Mutex::new(Weak::new()),
        });
        *sync.weak.lock_or_recover() = Arc::downgrade(&sync);
        (sync, dir)
    }

    fn sample_chat_db(chat_count: usize) -> Value {
        let chats: Vec<Value> = (0..chat_count)
            .map(|i| {
                jsobj! {
                    "id" => format!("room-{i}"),
                    "name" => format!("Room {i}"),
                    "message" => Value::from(vec![jsobj! {"role" => "user", "data" => format!("msg {i}: {}", "hello ".repeat(64))}])
                }
            })
            .collect();
        let character = jsobj! {
            "chaId" => "char-1",
            "name" => "Alice",
            "chats" => Value::from(chats),
            "chatPage" => 0.0
        };
        jsobj! {
            "language" => "ko",
            "temperature" => 70.0,
            "characters" => Value::from(vec![character]),
            "botPresets" => Value::new_arr()
        }
    }

    #[tokio::test]
    async fn plugins_read_all_tracks_edits_deletes_eviction_external_writes_and_rollbacks() {
        use crate::plugin_storage as plugins;
        let (sync, dir) = make_sync_with_doc_format("windows", "rows");
        let db_path = sync.state.cfg.save_dir().join("risuai.db");
        sync.state
            .with_db({
                let sync = sync.clone();
                let db_path = db_path.clone();
                move |ctx, st| {
                    ctx.kv
                        .tx(|c| {
                            for i in 0..40 {
                                let v = if i % 2 == 0 {
                                    Value::from(format!("payload-{i}-{}", "x".repeat(256)))
                                } else {
                                    jsobj! {"n" => i as f64, "tag" => format!("p{i}")}
                                };
                                plugins::set(c, &format!("k-{i:03}"), &v)?;
                            }
                            Ok(())
                        })
                        .unwrap();

                    let assert_matches_raw = |got: &IndexMap<String, Value>| {
                        let mut raw_order = IndexMap::new();
                        plugins::visit_raw(&ctx.kv.lock(), |k, b| {
                            raw_order.insert(k, crate::jsjson::parse(b).unwrap());
                        })
                        .unwrap();
                        assert_eq!(got.keys().collect::<Vec<_>>(), raw_order.keys().collect::<Vec<_>>(), "key order must match SQLite ORDER BY key");
                        for (k, v) in &raw_order {
                            assert!(got[k].deep_eq(v), "mismatch for {k}");
                        }
                    };

                    let mut host = ServerHost::new(&sync, ctx, st);
                    let first = host.plugins_read_all().unwrap();
                    assert_matches_raw(&first);
                    let watch_before: i64 = ctx.kv.lock().query_row("SELECT watch_id FROM sync_plugin_read_watch", [], |r| r.get(0)).unwrap();

                    // Unchanged read reuses cache without re-arming watch and preserves exact allocations (including Str Bytes ptr).
                    let second = host.plugins_read_all().unwrap();
                    let watch_after: i64 = ctx.kv.lock().query_row("SELECT watch_id FROM sync_plugin_read_watch", [], |r| r.get(0)).unwrap();
                    assert_eq!(watch_before, watch_after, "unchanged read should take the zero-scan fast path");
                    assert_eq!(first["k-000"].as_str().unwrap().as_ptr(), second["k-000"].as_str().unwrap().as_ptr());
                    assert!(first["k-001"].ptr_eq(&second["k-001"]));

                    // Incremental update, insert, delete, and key rename.
                    ctx.kv
                        .tx(|c| {
                            plugins::set(c, "k-005", &Value::from("updated-5"))?;
                            plugins::set(c, "k-new", &jsobj! {"fresh" => true})?;
                            plugins::remove(c, "k-002")?;
                            Ok(())
                        })
                        .unwrap();
                    let dirty_count: i64 = ctx.kv.lock().query_row("SELECT count(*) FROM sync_plugin_read_changed", [], |r| r.get(0)).unwrap();
                    assert_eq!(dirty_count, 3);
                    // Simulate an old parse finishing after a local edit.
                    let changed_key = plugins::kv_key_for("k-005");
                    let stale: [u8; 32] = Sha256::digest(plugins::serialize_value(&first["k-005"])).into();
                    publish_plugin_hashes(&ctx.kv, watch_before, std::iter::once((changed_key.as_str(), &stale))).unwrap();
                    assert!(!ctx.kv.lock().prepare_cached("SELECT 1 FROM plugin_snapshot_hashes WHERE key = ?")
                        .unwrap().exists([&changed_key]).unwrap(), "late publication must not restore the invalidated hash");
                    let third = host.plugins_read_all().unwrap();
                    assert_matches_raw(&third);
                    plugins::SNAPSHOT_HASHED_BYTES.set(0);
                    ctx.kv.tx(|c| plugins::snapshot_to(c, "after-edit")).unwrap();
                    assert_eq!(plugins::SNAPSHOT_HASHED_BYTES.get(), 0, "incremental reads publish edited and new rows");
                    assert_eq!(third["k-000"].as_str().unwrap().as_ptr(), first["k-000"].as_str().unwrap().as_ptr(), "untouched string plugin must stay cached");
                    assert_eq!(third["k-005"].as_str(), Some("updated-5"));
                    assert!(!third.contains_key("k-002"));

                    // Rolled-back transaction must not leave dirty rows or alter cached values.
                    let rolled: crate::kv::KvResult<()> = ctx.kv.tx(|c| {
                        plugins::set(c, "k-000", &Value::from("aborted"))?;
                        Err(rusqlite::Error::InvalidQuery)
                    });
                    assert!(rolled.is_err());
                    let dirty_after_rb: i64 = ctx.kv.lock().query_row("SELECT count(*) FROM sync_plugin_read_changed", [], |r| r.get(0)).unwrap();
                    assert_eq!(dirty_after_rb, 0);
                    let fourth = host.plugins_read_all().unwrap();
                    assert_matches_raw(&fourth);
                    assert_eq!(fourth["k-000"].as_str().unwrap().as_ptr(), first["k-000"].as_str().unwrap().as_ptr());

                    // Invalid JSON surfaces error and recovers cleanly via full scan once repaired.
                    let bad_key = plugins::kv_key_for("k-bad");
                    ctx.kv.set(&bad_key, b"{not-json").unwrap();
                    assert!(host.plugins_read_all().is_err());
                    ctx.kv.set(&bad_key, br#""fixed""#).unwrap();
                    let recovered = host.plugins_read_all().unwrap();
                    assert_matches_raw(&recovered);
                    assert_eq!(recovered["k-bad"].as_str(), Some("fixed"));

                    // DecodedCache eviction falls back cleanly to a full scan.
                    *sync.cache.lock_or_reset() = DecodedCache::default();
                    let after_evict = host.plugins_read_all().unwrap();
                    assert_matches_raw(&after_evict);

                    // External SQLite connection write invalidates watch via pragma_data_version.
                    let pre_external: i64 = ctx.kv.lock().query_row("SELECT watch_id FROM sync_plugin_read_watch", [], |r| r.get(0)).unwrap();
                    {
                        let ext = rusqlite::Connection::open(&db_path).unwrap();
                        plugins::set(&ext, "k-ext", &Value::from("from-other-conn")).unwrap();
                        plugins::set(&ext, "k-005", &Value::from("updated-6")).unwrap();
                    }
                    let old: [u8; 32] = Sha256::digest(br#""updated-5""#).into();
                    publish_plugin_hashes(&ctx.kv, pre_external, std::iter::once((changed_key.as_str(), &old))).unwrap();
                    plugins::SNAPSHOT_HASHED_BYTES.set(0);
                    ctx.kv.tx(|c| plugins::snapshot_to(c, "external")).unwrap();
                    assert!(plugins::SNAPSHOT_HASHED_BYTES.get() > 0, "external writes force a rescan");
                    let updated_blob = format!("{}{}", plugins::BLOB_PREFIX, hex::encode(Sha256::digest(br#""updated-6""#)));
                    assert_eq!(ctx.kv.get(&updated_blob).unwrap().unwrap(), br#""updated-6""#);
                    let after_ext = host.plugins_read_all().unwrap();
                    assert_matches_raw(&after_ext);
                    assert_eq!(after_ext["k-ext"].as_str(), Some("from-other-conn"));

                    // A partial watch must not be treated as a stable cache.
                    ctx.kv.lock().execute_batch("DROP TRIGGER temp.sync_plugin_read_update").unwrap();
                    let key = crate::plugin_storage::kv_key_for("k-000");
                    ctx.kv.lock().execute("UPDATE kv SET value=? WHERE key=?", rusqlite::params![b"123".as_slice(), key]).unwrap();
                    let recovered = host.plugins_read_all().unwrap();
                    assert_matches_raw(&recovered);
                    assert_eq!(recovered["k-000"].as_f64(), Some(123.0));

                    // PRAGMA temp_store change drops TEMP tables; next read rebuilds cleanly.
                    ctx.kv.lock().execute_batch("PRAGMA temp_store = FILE; PRAGMA temp_store = MEMORY;").unwrap();
                    ctx.kv.tx(|c| plugins::set(c, "k-after-temp", &Value::from("ok"))).unwrap();
                    let after_temp = host.plugins_read_all().unwrap();
                    assert_matches_raw(&after_temp);
                    assert_eq!(after_temp["k-after-temp"].as_str(), Some("ok"));

                    // Bulk >512 changes disarm watch via bound trigger and fall back cleanly.
                    ctx.kv
                        .tx(|c| {
                            for i in 0..600 {
                                plugins::set(c, &format!("bulk-{i:04}"), &Value::Num(i as f64))?;
                            }
                            Ok(())
                        })
                        .unwrap();
                    let watch_alive: bool = ctx.kv.lock().prepare_cached("SELECT 1 FROM sync_plugin_read_watch").unwrap().exists([]).unwrap();
                    assert!(!watch_alive, "bound trigger must disarm watch on >512 dirty rows");
                    let after_bulk = host.plugins_read_all().unwrap();
                    assert_matches_raw(&after_bulk);
                }
            })
            .await;
        drop(sync);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn undo_snapshot_plugins_is_sparse_atomic_and_falls_back_safely() {
        use crate::plugin_storage as plugins;
        let (sync, dir) = make_sync_with_doc_format("windows", "rows");
        let db_path = sync.state.cfg.save_dir().join("risuai.db");
        sync.state
            .with_db({
                let db_path = db_path.clone();
                move |ctx, _| {
                    ctx.kv
                        .tx(|c| {
                            for i in 0..50 {
                                plugins::set(c, &format!("p-{i:03}"), &Value::from(format!("val-{i}")))?;
                            }
                            Ok(())
                        })
                        .unwrap();

                    // First call is cold -> full snapshot.
                    assert!(!ctx.kv.tx(undo::snapshot_plugins).unwrap());

                    // 1 edit + 1 insert + 1 delete -> sparse update.
                    ctx.kv
                        .tx(|c| {
                            plugins::set(c, "p-010", &Value::from("edited-10"))?;
                            plugins::set(c, "p-new", &Value::from("added"))?;
                            plugins::remove(c, "p-003")?;
                            Ok(())
                        })
                        .unwrap();
                    let manifest_key = format!("{}{SYNC_UNDO_ID}", plugins::SNAPSHOT_PREFIX);
                    let sparse_ok = ctx
                        .kv
                        .tx(|c| {
                            let before = c.total_changes();
                            let sparse = undo::snapshot_plugins(c)?;
                            assert!(c.total_changes() - before < 16, "sparse plugin undo touched too many rows");
                            Ok(sparse)
                        })
                        .unwrap();
                    assert!(sparse_ok);

                    // Manifest must match a fresh full snapshot byte-for-byte.
                    let sparse_manifest = ctx.kv.get(&manifest_key).unwrap().unwrap();
                    ctx.kv.tx(|c| plugins::snapshot_to(c, "verify-full")).unwrap();
                    let full_manifest = ctx.kv.get(&format!("{}verify-full", plugins::SNAPSHOT_PREFIX)).unwrap().unwrap();
                    assert_eq!(sparse_manifest, full_manifest);
                    ctx.kv.tx(|c| plugins::drop_snapshot(c, "verify-full")).unwrap();
                    // drop_snapshot invokes gc_blobs (touches blobs/snapshots); re-arm watch.
                    let _ = ctx.kv.tx(undo::snapshot_plugins).unwrap();

                    // Rolled-back snapshot preserves dirty set so next commit stays sparse & accurate.
                    ctx.kv.tx(|c| plugins::set(c, "p-020", &Value::from("v2"))).unwrap();
                    let aborted: crate::kv::KvResult<()> = ctx.kv.tx(|c| {
                        assert!(undo::snapshot_plugins(c)?);
                        Err(rusqlite::Error::InvalidQuery)
                    });
                    assert!(aborted.is_err());
                    assert!(ctx.kv.tx(undo::snapshot_plugins).unwrap());

                    // Verify restore_from recovers exact state at p-020 == "v2".
                    ctx.kv.tx(|c| plugins::set(c, "p-020", &Value::from("v3"))).unwrap();
                    ctx.kv.tx(|c| plugins::restore_from(c, SYNC_UNDO_ID)).unwrap();
                    assert_eq!(ctx.kv.tx(|c| plugins::get(c, "p-020")).unwrap().unwrap().as_str(), Some("v2"));
                    assert!(ctx.kv.tx(|c| plugins::get(c, "p-003")).unwrap().is_none());
                    assert_eq!(ctx.kv.tx(|c| plugins::get(c, "p-new")).unwrap().unwrap().as_str(), Some("added"));

                    // Re-arm after restore.
                    let _ = ctx.kv.tx(undo::snapshot_plugins).unwrap();
                    assert!(ctx.kv.tx(undo::snapshot_plugins).unwrap());

                    // External connection write forces fallback.
                    {
                        let ext = rusqlite::Connection::open(&db_path).unwrap();
                        plugins::set(&ext, "p-ext", &Value::from("ext-val")).unwrap();
                    }
                    assert!(!ctx.kv.tx(undo::snapshot_plugins).unwrap());

                    // Deleting snapshot forces fallback.
                    ctx.kv.tx(|c| plugins::drop_snapshot(c, SYNC_UNDO_ID)).unwrap();
                    assert!(!ctx.kv.tx(undo::snapshot_plugins).unwrap());

                    // PRAGMA temp_store reset forces fallback.
                    ctx.kv.lock().execute_batch("PRAGMA temp_store = FILE; PRAGMA temp_store = MEMORY;").unwrap();
                    assert!(!ctx.kv.tx(undo::snapshot_plugins).unwrap());
                    ctx.kv.lock().execute_batch("DROP TRIGGER temp.sync_plugin_undo_update").unwrap();
                    ctx.kv.lock().execute("UPDATE kv SET value = ? WHERE key = ?",
                        rusqlite::params![b"123".as_slice(), plugins::kv_key_for("p-020")]).unwrap();
                    assert!(!ctx.kv.tx(undo::snapshot_plugins).unwrap(), "partial undo watch requires a full map");
                    ctx.kv.tx(|c| plugins::restore_from(c, SYNC_UNDO_ID)).unwrap();
                    assert_eq!(ctx.kv.tx(|c| plugins::get(c, "p-020")).unwrap().unwrap().as_f64(), Some(123.0));
                }
            })
            .await;
        drop(sync);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn plugin_only_apply_skips_document_rewrite_in_rows_and_legacy_modes() {
        use crate::plugin_storage as plugins;
        for doc_format in ["rows", "legacy"] {
            let (sync, dir) = make_sync_with_doc_format("windows", doc_format);
            sync.state
                .with_db({
                    let sync = sync.clone();
                    move |ctx, st| {
                        ctx.kv.set(crate::db::REMOTE_MIGRATION_MARKER, b"done").unwrap();
                        let db = sample_chat_db(4);
                        ctx.doc.write(&ctx.doc.prepare(&db)).unwrap();
                        ctx.kv
                            .tx(|c| {
                                plugins::set(c, "keep", &Value::from("stay-same"))?;
                                plugins::set(c, "drop-me", &Value::from("bye"))?;
                                Ok(())
                            })
                            .unwrap();
                        assert!(ctx.load_cache_if_missing(st, false).unwrap());

                        let mut host = ServerHost::new(&sync, ctx, st);
                        let before_idx = host.index_snapshot().unwrap();
                        let gen_before = ctx.doc.generation();
                        let fp_before = ctx.doc.fingerprint().unwrap();
                        let doc_ts_before = ctx.doc.updated_at().unwrap();

                        let mut change = Change::default();
                        change.expect.insert("plugin:keep".into(), before_idx.entries["plugin:keep"].h.clone());
                        change.expect.insert("plugin:drop-me".into(), before_idx.entries["plugin:drop-me"].h.clone());
                        change.expect.insert("plugin:added".into(), None);
                        change.upserts.insert("plugin:keep".into(), Upsert { v: Value::from("changed-val"), t: Some(100.0), m: Some(100.0) });
                        change.upserts.insert("plugin:added".into(), Upsert { v: jsobj! {"ok" => true}, t: Some(100.0), m: Some(100.0) });
                        change.removes.push("plugin:drop-me".into());

                        let applied = host.apply_snapshot(change).unwrap();
                        assert!(applied.ok, "{doc_format}: apply failed");
                        assert_eq!(ctx.doc.generation(), gen_before, "{doc_format}: plugin-only apply must not rewrite doc");
                        assert_eq!(ctx.doc.fingerprint().unwrap(), fp_before, "{doc_format}: doc fingerprint changed");
                        assert_eq!(ctx.doc.updated_at().unwrap(), doc_ts_before, "{doc_format}: doc updated_at changed");
                        assert!(st.cache.is_some(), "{doc_format}: UI view cache must stay warm on plugin-only sync");
                        assert_eq!(sync.meta("epoch").and_then(|v| v.as_f64()), Some(1.0));
                        assert!(ctx.kv.get(SYNC_UNDO_KEY).unwrap().is_some(), "{doc_format}: undo doc marker missing");

                        assert_eq!(ctx.kv.tx(|c| plugins::get(c, "keep")).unwrap().unwrap().as_str(), Some("changed-val"));
                        assert_eq!(ctx.kv.tx(|c| plugins::get(c, "added")).unwrap().unwrap().get("ok").as_bool(), Some(true));
                        assert!(ctx.kv.tx(|c| plugins::get(c, "drop-me")).unwrap().is_none());

                        // Undo restores previous plugins cleanly.
                        ctx.kv.tx(|c| plugins::restore_from(c, SYNC_UNDO_ID)).unwrap();
                        assert_eq!(ctx.kv.tx(|c| plugins::get(c, "keep")).unwrap().unwrap().as_str(), Some("stay-same"));
                        assert_eq!(ctx.kv.tx(|c| plugins::get(c, "drop-me")).unwrap().unwrap().as_str(), Some("bye"));
                        assert!(ctx.kv.tx(|c| plugins::get(c, "added")).unwrap().is_none());
                    }
                })
                .await;
            drop(sync);
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    #[tokio::test]
    async fn legacy_replace_retains_decoded_cache_on_desktop_only() {
        let _lock = SCREEN_VISIBILITY_LOCK.lock().await;
        let _restore = VisibleGuard(crate::app_shell::screen_visible());
        crate::app_shell::set_screen_visible(false);

        for (platform, expect_retained) in [("windows", !cfg!(any(target_os = "android", target_os = "ios"))), ("android", false)] {
            let (sync, dir) = make_sync_with_doc_format(platform, "legacy");
            sync.state
                .with_db({
                    let sync = sync.clone();
                    move |ctx, st| {
                        ctx.kv.set(crate::db::REMOTE_MIGRATION_MARKER, b"done").unwrap();
                        let db = sample_chat_db(2);
                        let mut host = ServerHost::new(&sync, ctx, st);
                        host.replace_raw_db(db.clone(), PluginWrites::default()).unwrap();
                        let cached = sync.cache.lock_or_reset().db.clone();
                        assert_eq!(cached.is_some(), expect_retained, "platform={platform}");
                        if let Some(c_db) = cached {
                            let read_back = host.read_raw_db().unwrap().unwrap();
                            assert!(c_db.ptr_eq(&read_back), "post-write read_raw_db should reuse retained decoded DB");
                        }
                    }
                })
                .await;
            drop(sync);
            let _ = std::fs::remove_dir_all(dir);
        }
    }

    #[tokio::test]
    async fn synthetic_1500_plugins_chat_exchange_avoids_full_plugin_rescan_and_full_undo() {
        use crate::plugin_storage as plugins;
        let (sync, dir) = make_sync_with_doc_format("windows", "rows");
        sync.state
            .with_db({
                let sync = sync.clone();
                move |ctx, st| {
                    ctx.kv.set(crate::db::REMOTE_MIGRATION_MARKER, b"done").unwrap();
                    let db = sample_chat_db(8);
                    ctx.doc.write(&ctx.doc.prepare(&db)).unwrap();
                    // Populate 1,500 plugins (mix of multi-KB strings and objects) in one transaction.
                    let big_str = "p".repeat(8 * 1024);
                    ctx.kv
                        .tx(|c| {
                            for i in 0..1500 {
                                let v = if i % 3 == 0 {
                                    Value::from(format!("{i}:{big_str}"))
                                } else {
                                    jsobj! {"id" => i as f64, "data" => format!("item-{i}-{}", "z".repeat(128))}
                                };
                                plugins::set(c, &format!("plugin-{i:04}"), &v)?;
                            }
                            Ok(())
                        })
                        .unwrap();

                    let mut host = ServerHost::new(&sync, ctx, st);
                    // Cold index loads all 1,500 plugins once and arms the read watch.
                    let idx0 = host.index_snapshot().unwrap();
                    assert!(idx0.entries.contains_key("plugin:plugin-0000"));
                    assert!(idx0.entries.contains_key("plugin:plugin-1499"));
                    let watch0: i64 = ctx.kv.lock().query_row("SELECT watch_id FROM sync_plugin_read_watch", [], |r| r.get(0)).unwrap();

                    // 1) Existing chat edit via lightweight replace_existing_rooms path.
                    let mut room = host.select_values(&["chat:char-1:room-0".into()]).unwrap().unwrap().swap_remove("chat:char-1:room-0").unwrap();
                    room.set("name", "Room 0 edited".into());
                    let mut c1 = Change::default();
                    c1.expect.insert("chat:char-1:room-0".into(), idx0.entries["chat:char-1:room-0"].h.clone());
                    c1.upserts.insert("chat:char-1:room-0".into(), Upsert { v: room, t: Some(10.0), m: Some(10.0) });
                    plugins::SNAPSHOT_HASHED_BYTES.set(0);
                    let r1 = host.apply_snapshot(c1).unwrap();
                    assert!(r1.ok);
                    assert_eq!(plugins::SNAPSHOT_HASHED_BYTES.get(), 0, "first sync undo must reuse the index digests");
                    ctx.kv.tx(|c| plugins::snapshot_to(c, "rotation")).unwrap();
                    assert_eq!(plugins::SNAPSHOT_HASHED_BYTES.get(), 0, "rotating backup must reuse the same digests");
                    let undo_key = format!("{}{SYNC_UNDO_ID}", plugins::SNAPSHOT_PREFIX);
                    assert_eq!(ctx.kv.get(&undo_key).unwrap().unwrap(), ctx.kv.get(&format!("{}rotation", plugins::SNAPSHOT_PREFIX)).unwrap().unwrap());
                    let plugins_rev_after_first = sync.revisions().unwrap().plugins;

                    // 2) Second existing chat edit must NOT touch plugin undo or rescan 1,500 plugins.
                    let mut room1 = host.select_values(&["chat:char-1:room-1".into()]).unwrap().unwrap().swap_remove("chat:char-1:room-1").unwrap();
                    room1.set("name", "Room 1 edited".into());
                    let idx1 = r1.after.unwrap();
                    let mut c2 = Change::default();
                    c2.expect.insert("chat:char-1:room-1".into(), idx1.entries["chat:char-1:room-1"].h.clone());
                    c2.upserts.insert("chat:char-1:room-1".into(), Upsert { v: room1, t: Some(20.0), m: Some(20.0) });
                    let r2 = host.apply_snapshot(c2).unwrap();
                    assert!(r2.ok);
                    assert_eq!(sync.revisions().unwrap().plugins, plugins_rev_after_first, "chat-only sync must not rewrite plugin undo");

                    // 3) New chat addition (goes through replace_full_db, NOT replace_existing_rooms):
                    //    must reuse cached 1,500 plugins with zero KV plugin rescan and zero plugin writes.
                    let idx2 = r2.after.unwrap();
                    assert!(idx2.entries.contains_key("chat:char-1:room-1"));
                    let mut c3 = Change::default();
                    let new_chat = jsobj! {
                        "id" => "room-new",
                        "name" => "Brand New",
                        "message" => Value::from(vec![jsobj! {"role" => "user", "data" => "hi"}])
                    };
                    c3.expect.insert("chat:char-1:room-new".into(), None);
                    c3.upserts.insert("chat:char-1:room-new".into(), Upsert { v: new_chat, t: Some(30.0), m: Some(30.0) });
                    let r3 = host.apply_snapshot(c3).unwrap();
                    assert!(r3.ok);
                    let watch_after_chats: i64 = ctx.kv.lock().query_row("SELECT watch_id FROM sync_plugin_read_watch", [], |r| r.get(0)).unwrap();
                    assert_eq!(watch_after_chats, watch0, "chat-only exchanges must not rescan 1,500 plugins");
                    assert_eq!(sync.revisions().unwrap().plugins, plugins_rev_after_first, "new-chat replace_full_db must not rewrite plugins");

                    // 4) Edit 1 plugin out of 1,500 -> incremental read + plugin-only skip of doc rewrite + sparse undo.
                    let idx3 = r3.after.unwrap();
                    let gen_before_plugin = ctx.doc.generation();
                    let mut c4 = Change::default();
                    c4.expect.insert("plugin:plugin-0777".into(), idx3.entries["plugin:plugin-0777"].h.clone());
                    c4.upserts.insert("plugin:plugin-0777".into(), Upsert { v: Value::from("single-plugin-update"), t: Some(40.0), m: Some(40.0) });
                    let r4 = host.apply_snapshot(c4).unwrap();
                    assert!(r4.ok);
                    assert_eq!(ctx.doc.generation(), gen_before_plugin, "1-plugin sync must skip rewriting the document");
                    assert_eq!(ctx.kv.tx(|c| plugins::get(c, "plugin-0777")).unwrap().unwrap().as_str(), Some("single-plugin-update"));
                    // Subsequent undo snapshot after a local doc edit updates ONLY the 1 dirty plugin sparsely.
                    let mut edited_db = ctx.doc.load_full_value(true).unwrap().unwrap();
                    edited_db.set("temperature", Value::Num(71.0));
                    ctx.doc.write(&ctx.doc.prepare(&edited_db)).unwrap();
                    assert!(ctx.kv.tx(undo::snapshot_plugins).unwrap(), "undo plugin snapshot after 1-plugin write must be sparse");
                }
            })
            .await;
        drop(sync);
        let _ = std::fs::remove_dir_all(dir);
    }
}
