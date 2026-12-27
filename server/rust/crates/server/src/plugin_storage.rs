//! plugin-storage-store.cjs: `pluginCustomStorage` as kv rows
//! `plugin-storage/<base64url(key)>` (UTF-8 JSON), migration out of the DB
//! blob, and the content-addressed snapshot maps that travel with every DB
//! snapshot. Functions take a connection so callers can compose them inside
//! one [`crate::kv::Kv::tx`].

use crate::jsjson;
use crate::kv::{raw, KvResult};
use crate::value::Value;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use rusqlite::{Connection, OptionalExtension};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

pub const PREFIX: &str = "plugin-storage/";
pub const MARKER_KEY: &str = "plugin-storage/__migrated__";
pub const SNAPSHOT_PREFIX: &str = "plugin-storage-snapshot/";
pub const BLOB_PREFIX: &str = "plugin-storage-blob/";

pub fn encode_key(k: &str) -> String {
    URL_SAFE_NO_PAD.encode(k.as_bytes())
}

/// Node `Buffer.from(b64, 'base64')` after `-`→`+`, `_`→`/` (lenient).
pub fn decode_key(kv_key: &str) -> String {
    let enc = kv_key.strip_prefix(PREFIX).unwrap_or(kv_key);
    let b64: String = enc.chars().map(|c| match c {
        '-' => '+',
        '_' => '/',
        c => c,
    }).collect();
    let bytes = crate::auth::node_b64url_decode(&b64);
    let _ = STANDARD;
    String::from_utf8_lossy(&bytes).into_owned()
}

pub fn kv_key_for(k: &str) -> String {
    format!("{PREFIX}{}", encode_key(k))
}

/// `JSON.stringify(value)` ("null" for undefined).
pub fn serialize_value(v: &Value) -> Vec<u8> {
    jsjson::to_vec(v)
}

pub fn list(c: &Connection) -> KvResult<Vec<(String, i64)>> {
    Ok(raw::list_with_sizes(c, PREFIX)?.into_iter().filter(|(k, _)| k != MARKER_KEY).map(|(k, s)| (decode_key(&k), s)).collect())
}

/// One snapshot of the metadata used by /sync/version. Reading the time in
/// the same range scan also keeps the size and time from different writes
/// from being paired when a plugin saves during a probe.
pub fn list_versioned(c: &Connection) -> KvResult<Vec<(String, i64, Option<i64>)>> {
    let mut stmt = c.prepare_cached(
        "SELECT key, LENGTH(value), updated_at FROM kv WHERE key >= ? AND key < ? AND key <> ? ORDER BY key",
    )?;
    let rows = stmt.query_map([PREFIX, "plugin-storage0", MARKER_KEY], |r| {
        Ok((decode_key(&r.get::<_, String>(0)?), r.get::<_, Option<i64>>(1)?.unwrap_or(0), r.get::<_, Option<i64>>(2)?))
    })?;
    rows.collect()
}

/// `GET /api/plugin-storage/all` body: one `JSON.stringify([key, text])` line
/// per row in kv order (= [`entries_raw`]), produced on a reader thread over
/// its own read-only connection and one read transaction, handed over a
/// bounded channel (back-pressure; a dropped body ends the thread). Memory
/// stays at a few rows however large the store is (Node streams it too).
pub fn ndjson_stream(db_path: &std::path::Path) -> Result<axum::body::Body, String> {
    use rusqlite::types::ValueRef;
    use rusqlite::OpenFlags;
    let conn = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(|e| e.to_string())?;
    conn.busy_timeout(std::time::Duration::from_millis(5000)).map_err(|e| e.to_string())?;
    conn.execute_batch("BEGIN").map_err(|e| e.to_string())?;
    // Take the read snapshot now (BEGIN is deferred), before the handler returns.
    conn.query_row("SELECT 1 FROM kv LIMIT 1", [], |_| Ok(())).optional_ok().map_err(|e| e.to_string())?;
    let (tx, rx) = tokio::sync::mpsc::channel::<std::io::Result<bytes::Bytes>>(4);
    std::thread::Builder::new()
        .name("plugin-storage-all".into())
        .spawn(move || {
            let run = || -> Result<(), String> {
                let mut stmt = conn.prepare("SELECT key, value FROM kv WHERE key >= ? AND key < ?").map_err(|e| e.to_string())?;
                let mut rows = stmt.query(rusqlite::params![PREFIX, "plugin-storage0"]).map_err(|e| e.to_string())?;
                let mut buf: Vec<u8> = Vec::with_capacity(64 * 1024);
                while let Some(r) = rows.next().map_err(|e| e.to_string())? {
                    let key: String = r.get(0).map_err(|e| e.to_string())?;
                    if key == MARKER_KEY {
                        continue;
                    }
                    let v = match r.get_ref(1).map_err(|e| e.to_string())? {
                        ValueRef::Blob(b) | ValueRef::Text(b) => String::from_utf8_lossy(b),
                        _ => continue,
                    };
                    buf.push(b'[');
                    buf.extend_from_slice(jsjson::quote(&decode_key(&key)).as_bytes());
                    buf.push(b',');
                    buf.extend_from_slice(jsjson::quote(&v).as_bytes());
                    buf.extend_from_slice(b"]\n");
                    if buf.len() >= 64 * 1024 {
                        let piece = bytes::Bytes::from(std::mem::replace(&mut buf, Vec::with_capacity(64 * 1024)));
                        if tx.blocking_send(Ok(piece)).is_err() {
                            return Ok(());
                        }
                    }
                }
                if !buf.is_empty() {
                    let _ = tx.blocking_send(Ok(bytes::Bytes::from(buf)));
                }
                Ok(())
            };
            if let Err(e) = run() {
                let _ = tx.blocking_send(Err(std::io::Error::other(e)));
            }
        })
        .map_err(|e| e.to_string())?;
    let stream = futures_util::stream::unfold(rx, |mut rx| async move { rx.recv().await.map(|r| (r, rx)) });
    Ok(axum::body::Body::from_stream(stream))
}

trait OptionalOk {
    fn optional_ok(self) -> rusqlite::Result<()>;
}
impl OptionalOk for rusqlite::Result<()> {
    fn optional_ok(self) -> rusqlite::Result<()> {
        match self {
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(()),
            r => r,
        }
    }
}

/// Every value as `(kv_key, decoded_name, raw_bytes)` in kv order.
/// A single ordered read snapshot. Typical plugin rows are ordinary blobs,
/// so hand a borrowed slice to the caller; legacy chunks use the kv decoder.
pub fn visit_raw_kv(c: &Connection, mut visit: impl FnMut(String, String, &[u8])) -> KvResult<()> {
    use rusqlite::types::ValueRef;
    let mut stmt = c.prepare_cached("SELECT key, value FROM kv WHERE key >= ? AND key < ? AND key <> ? ORDER BY key")?;
    let mut rows = stmt.query([PREFIX, "plugin-storage0", MARKER_KEY])?;
    while let Some(r) = rows.next()? {
        let key: String = r.get(0)?;
        let name = decode_key(&key);
        match r.get_ref(1)? {
            ValueRef::Blob(bytes) if bytes != crate::kv::CHUNK_MARKER => visit(key, name, bytes),
            ValueRef::Text(bytes) => visit(key, name, bytes),
            _ => if let Some(bytes) = raw::get(c, &key)? { visit(key, name, &bytes); },
        }
    }
    Ok(())
}

/// Every value as (key, JSON text) in kv order.
pub fn visit_raw(c: &Connection, mut visit: impl FnMut(String, &[u8])) -> KvResult<()> {
    visit_raw_kv(c, |_kv_key, name, bytes| visit(name, bytes))
}

pub fn entries_raw(c: &Connection) -> KvResult<Vec<(String, String)>> {
    let mut out = Vec::new();
    visit_raw(c, |key, bytes| out.push((key, String::from_utf8_lossy(bytes).into_owned())))?;
    Ok(out)
}

pub fn get(c: &Connection, k: &str) -> KvResult<Option<Value>> {
    Ok(raw::get(c, &kv_key_for(k))?.map(|v| jsjson::parse(&v).unwrap_or(Value::Null)))
}
pub fn set(c: &Connection, k: &str, v: &Value) -> KvResult<()> {
    raw::set(c, &kv_key_for(k), &serialize_value(v), usize::MAX)
}
pub fn remove(c: &Connection, k: &str) -> KvResult<()> {
    raw::del(c, &kv_key_for(k))
}
pub fn is_migrated(c: &Connection) -> KvResult<bool> {
    Ok(raw::get(c, MARKER_KEY)?.is_some())
}

pub struct Migration {
    pub migrated: bool,
    pub keys: usize,
    pub bytes: usize,
}

/// Writes every entry of `storage` (an already-normalized `pluginCustomStorage`
/// object) into `kv` inside an existing transaction (used by single-pass backup
/// import after clearing `PREFIX`).
pub fn write_from_obj_in(c: &Connection, storage: &crate::value::Obj) -> KvResult<Migration> {
    if storage.is_empty() {
        return Ok(Migration { migrated: false, keys: 0, bytes: 0 });
    }
    let mut keys = 0usize;
    let mut bytes = 0usize;
    for (k, v) in storage.iter() {
        let kk = kv_key_for(k);
        let buf = serialize_value(v);
        raw::set(c, &kk, &buf, usize::MAX)?;
        keys += 1;
        bytes += buf.len();
    }
    let marker = format!(r#"{{"version":1,"at":{},"keys":{keys}}}"#, crate::auth::now_ms());
    raw::set(c, MARKER_KEY, marker.as_bytes(), usize::MAX)?;
    Ok(Migration { migrated: true, keys, bytes })
}

/// migrateFromDb (one transaction, verified). `snapshot` runs first on a
/// first migration. Caller empties `pluginCustomStorage` when `migrated`.
pub fn migrate_from_db(kv: &crate::kv::Kv, db: &Value, kv_wins_on_remigration: bool, snapshot: impl FnOnce()) -> Result<Migration, String> {
    let Some(storage) = db.get("pluginCustomStorage").as_obj() else {
        return Ok(Migration { migrated: false, keys: 0, bytes: 0 });
    };
    if storage.is_empty() {
        return Ok(Migration { migrated: false, keys: 0, bytes: 0 });
    }
    let remigration = kv.tx(|c| is_migrated(c)).map_err(|e| e.to_string())?;
    if !remigration {
        snapshot();
    }
    kv.tx(|c| {
        let mut expected: Vec<(String, usize)> = Vec::new();
        let mut bytes = 0usize;
        let mut keys = 0usize;
        for (k, v) in storage.iter() {
            let kk = kv_key_for(k);
            if remigration && kv_wins_on_remigration && raw::get(c, &kk)?.is_some() {
                continue;
            }
            keys += 1;
            let buf = serialize_value(v);
            raw::set(c, &kk, &buf, usize::MAX)?;
            bytes += buf.len();
            expected.push((kk, buf.len()));
        }
        let actual: HashMap<String, i64> = raw::list_with_sizes(c, PREFIX)?.into_iter().collect();
        for (k, size) in &expected {
            match actual.get(k) {
                Some(&got) if got as usize == *size => {}
                Some(got) => return Err(rusqlite::Error::ToSqlConversionFailure(format!("plugin-storage migration: size mismatch for {k} ({got} != {size})").into())),
                None => return Err(rusqlite::Error::ToSqlConversionFailure(format!("plugin-storage migration: key missing after write ({k})").into())),
            }
        }
        let marker = format!(r#"{{"version":1,"at":{},"keys":{keys}}}"#, crate::auth::now_ms());
        raw::set(c, MARKER_KEY, marker.as_bytes(), usize::MAX)?;
        Ok(Migration { migrated: true, keys, bytes })
    })
    .map_err(|e| e.to_string())
}

// ── snapshots ────────────────────────────────────────────────────────────

fn map_key(id: &str) -> String {
    format!("{SNAPSHOT_PREFIX}{id}")
}
fn legacy_prefix(id: &str) -> String {
    format!("{SNAPSHOT_PREFIX}{id}/")
}

// A sync read, sync undo and the next rotating backup can all use the same
// fingerprints. Keep them on the connection, not in a process-wide map or
// in the user's database. TEMP writes roll back with the corresponding KV
// changes. Never infer content identity from a timestamp, size or rowid.
fn snapshot_hashes_ready(c: &Connection) -> KvResult<bool> {
    if c.is_autocommit() {
        return Ok(false);
    }
    // Pin the main WAL snapshot before consulting data_version. Avoid
    // installing triggers on a store that has never used plugin storage.
    let has_plugins = c.prepare_cached(
        "SELECT 1 FROM main.kv WHERE key >= ? AND key < ? AND key <> ? LIMIT 1",
    )?.exists([PREFIX, "plugin-storage0", MARKER_KEY])?;
    let installed: i64 = c.prepare_cached(
        "SELECT count(*) FROM sqlite_temp_schema WHERE
         (type = 'table' AND name IN ('plugin_snapshot_hashes','plugin_snapshot_clock')) OR
         (type = 'trigger' AND tbl_name = 'kv' AND name IN (
         'plugin_snapshot_insert','plugin_snapshot_delete','plugin_snapshot_update'))",
    )?.query_row([], |r| r.get(0))?;
    if installed != 5 {
        if installed == 0 && !has_plugins {
            return Ok(false);
        }
        // Rebuild the entire watch if any part went away (e.g. temp_store
        // reset). If TEMP DDL is unavailable, use the ordinary full read.
        c.execute_batch("SAVEPOINT install_plugin_snapshot_watch")?;
        if let Err(e) = c.execute_batch(
            "DROP TRIGGER IF EXISTS temp.plugin_snapshot_insert;
             DROP TRIGGER IF EXISTS temp.plugin_snapshot_delete;
             DROP TRIGGER IF EXISTS temp.plugin_snapshot_update;
             DROP TABLE IF EXISTS temp.plugin_snapshot_hashes;
             DROP TABLE IF EXISTS temp.plugin_snapshot_clock;
             CREATE TEMP TABLE plugin_snapshot_hashes (key TEXT PRIMARY KEY, sha TEXT NOT NULL) WITHOUT ROWID;
             CREATE TEMP TABLE plugin_snapshot_clock (external INTEGER, schema_id INTEGER);
             CREATE TEMP TRIGGER plugin_snapshot_insert AFTER INSERT ON main.kv
             WHEN NEW.key >= 'plugin-storage/' AND NEW.key < 'plugin-storage0'
             BEGIN DELETE FROM plugin_snapshot_hashes WHERE key = NEW.key; END;
             CREATE TEMP TRIGGER plugin_snapshot_delete AFTER DELETE ON main.kv
             WHEN OLD.key >= 'plugin-storage/' AND OLD.key < 'plugin-storage0'
             BEGIN DELETE FROM plugin_snapshot_hashes WHERE key = OLD.key; END;
             CREATE TEMP TRIGGER plugin_snapshot_update AFTER UPDATE ON main.kv
             WHEN (OLD.key >= 'plugin-storage/' AND OLD.key < 'plugin-storage0')
               OR (NEW.key >= 'plugin-storage/' AND NEW.key < 'plugin-storage0')
             BEGIN DELETE FROM plugin_snapshot_hashes WHERE key IN (OLD.key, NEW.key); END;",
        ) {
            c.execute_batch("ROLLBACK TO install_plugin_snapshot_watch; RELEASE install_plugin_snapshot_watch")?;
            log::debug!("[Backup] Plugin fingerprints unavailable; reading live values: {e}");
            return Ok(false);
        }
        c.execute_batch("RELEASE install_plugin_snapshot_watch")?;
    }
    if !c.prepare_cached(
        "SELECT 1 FROM plugin_snapshot_clock, pragma_data_version, pragma_schema_version
         WHERE external = data_version AND schema_id = schema_version",
    )?.exists([])? {
        c.execute_batch(
            "DELETE FROM plugin_snapshot_hashes;
             DELETE FROM plugin_snapshot_clock;
             INSERT INTO plugin_snapshot_clock SELECT data_version, schema_version
             FROM pragma_data_version, pragma_schema_version;",
        )?;
    }
    Ok(true)
}

// A legacy chunk marker depends on two more tables. Only use ordinary
// rows here, even when the reassembled chunk happens to be valid JSON.
// typeof() and length(blob) inspect the record header without fetching
// overflow pages. The migration marker is always read separately.
fn cache_snapshot_hashes<K: AsRef<str>>(c: &Connection, hashes: impl IntoIterator<Item = (K, String)>) -> KvResult<()> {
    let mut insert = c.prepare_cached(
        "INSERT OR IGNORE INTO plugin_snapshot_hashes (key, sha)
         SELECT key, ?2 FROM main.kv WHERE key = ?1
         AND (typeof(value) = 'text' OR (typeof(value) = 'blob'
         AND CASE WHEN length(value) = ?3 THEN value <> ?4 ELSE 1 END))",
    )?;
    for (key, sha) in hashes {
        if key.as_ref() == MARKER_KEY {
            continue;
        }
        insert.execute(rusqlite::params![key.as_ref(), sha, crate::kv::CHUNK_MARKER.len(), crate::kv::CHUNK_MARKER])?;
    }
    Ok(())
}

/// Caller must validate that its read watch is still current in this transaction.
pub(crate) fn remember_read_hashes<'a>(c: &Connection, hashes: impl Iterator<Item = (&'a str, &'a [u8; 32])>) -> KvResult<()> {
    if snapshot_hashes_ready(c)? {
        cache_snapshot_hashes(c, hashes.map(|(key, digest)| (key, hex::encode(digest))))?;
    }
    Ok(())
}

#[cfg(test)]
std::thread_local! {
    pub(crate) static SNAPSHOT_HASHED_BYTES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

fn snapshot_digest(bytes: &[u8]) -> String {
    #[cfg(test)]
    SNAPSHOT_HASHED_BYTES.with(|n| n.set(n.get() + bytes.len()));
    hex::encode(Sha256::digest(bytes))
}

// A digest from a sync read need not have a backup blob yet. Keep the
// first copy in SQLite; no Rust payload allocation.
fn copy_snapshot_blob(c: &Connection, key: &str, blob_key: &str) -> KvResult<()> {
    c.prepare_cached(
        "INSERT OR IGNORE INTO kv (key, value, updated_at)
         SELECT ?1, CAST(value AS BLOB), ?2 FROM kv WHERE key = ?3",
    )?.execute(rusqlite::params![blob_key, crate::auth::now_ms(), key])?;
    Ok(())
}

/// snapshotTo: content-addressed copy of the live plugin rows.
pub fn snapshot_to(c: &Connection, id: &str) -> KvResult<()> {
    use rusqlite::types::ValueRef;
    let cached = snapshot_hashes_ready(c)?;
    raw::del_prefix(c, &legacy_prefix(id))?;
    let mut existing_blobs: HashSet<String> = raw::list(c, BLOB_PREFIX)?.into_iter().collect();
    let mut entries: Vec<Value> = Vec::new();
    let mut marker = Value::Null;
    let mut fresh = Vec::new();
    // SQLite defers the KV table seek until the uncached branch of CASE.
    // Thus a warm backup walks the key index and small TEMP table only.
    let mut stmt = c.prepare_cached(if cached {
        "SELECT k.key, CASE WHEN h.sha IS NULL THEN k.value END, h.sha FROM kv k
         LEFT JOIN plugin_snapshot_hashes h ON h.key = k.key
         WHERE k.key >= ? AND k.key < ? ORDER BY k.key"
    } else {
        "SELECT key, value, NULL FROM kv WHERE key >= ? AND key < ? ORDER BY key"
    })?;
    let mut rows = stmt.query([PREFIX, "plugin-storage0"])?;
    while let Some(r) = rows.next()? {
        let k: String = r.get(0)?;
        if let Some(sha) = r.get::<_, Option<String>>(2)? {
            let blob_key = format!("{BLOB_PREFIX}{sha}");
            if existing_blobs.insert(blob_key.clone()) {
                copy_snapshot_blob(c, &k, &blob_key)?;
            }
            entries.push(Value::from(vec![Value::from(&k[PREFIX.len()..]), Value::from(sha)]));
            continue;
        }
        let owned;
        let bytes: &[u8] = match r.get_ref(1)? {
            ValueRef::Blob(b) if b != crate::kv::CHUNK_MARKER => b,
            ValueRef::Text(b) => b,
            _ => match raw::get(c, &k)? {
                Some(b) => {
                    owned = b;
                    &owned
                }
                None => continue,
            },
        };
        if k == MARKER_KEY {
            marker = Value::from(String::from_utf8_lossy(bytes).into_owned());
            continue;
        }
        let sha = snapshot_digest(bytes);
        if cached {
            fresh.push((k.clone(), sha.clone()));
        }
        let blob_key = format!("{BLOB_PREFIX}{sha}");
        if existing_blobs.insert(blob_key.clone()) {
            raw::insert_ignore(c, &blob_key, bytes)?;
        }
        entries.push(Value::from(vec![Value::from(&k[PREFIX.len()..]), Value::from(sha)]));
    }
    if !fresh.is_empty() {
        cache_snapshot_hashes(c, fresh)?;
    }
    let map = crate::jsobj! {"v" => 2.0, "marker" => marker, "entries" => entries};
    raw::set(c, &map_key(id), &jsjson::to_vec(&map), usize::MAX)
}

/// Incrementally update an existing v2 snapshot map for `dirty_kv_keys` only.
/// Returns `Ok(false)` when no valid v2 map exists and a full [`snapshot_to`] is required.
pub fn update_snapshot_keys(c: &Connection, id: &str, dirty_kv_keys: &[String]) -> KvResult<bool> {
    let Some(map) = read_map(c, id)? else { return Ok(false) };
    if map.get("v").as_f64() != Some(2.0) {
        return Ok(false);
    }
    let Some(raw_entries) = map.get("entries").as_arr() else { return Ok(false) };
    let mut by_key = std::collections::BTreeMap::<String, String>::new();
    for e in raw_entries.iter() {
        let (Some(enc), Some(sha)) = (e.at(0).as_str(), e.at(1).as_str()) else {
            return Ok(false);
        };
        by_key.insert(enc.to_owned(), sha.to_owned());
    }
    if dirty_kv_keys.is_empty() {
        return Ok(true);
    }
    let cached = snapshot_hashes_ready(c)?;
    let mut fresh = Vec::new();
    let mut marker = map.get("marker").clone();
    for kv_key in dirty_kv_keys {
        if kv_key == MARKER_KEY {
            marker = match raw::get(c, MARKER_KEY)? {
                Some(v) => Value::from(String::from_utf8_lossy(&v).into_owned()),
                None => Value::Null,
            };
            continue;
        }
        let Some(enc) = kv_key.strip_prefix(PREFIX) else { continue };
        if cached {
            if let Some(sha) = c.prepare_cached("SELECT sha FROM plugin_snapshot_hashes WHERE key = ?")?
                .query_row([kv_key], |r| r.get::<_, String>(0)).optional()? {
                let blob_key = format!("{BLOB_PREFIX}{sha}");
                if !c.prepare_cached("SELECT 1 FROM kv WHERE key = ?")?.exists([&blob_key])? {
                    copy_snapshot_blob(c, kv_key, &blob_key)?;
                }
                by_key.insert(enc.to_owned(), sha);
                continue;
            }
        }
        match raw::get(c, kv_key)? {
            None => {
                by_key.remove(enc);
            }
            Some(v) => {
                let sha = snapshot_digest(&v);
                if cached {
                    fresh.push((kv_key.as_str(), sha.clone()));
                }
                let blob_key = format!("{BLOB_PREFIX}{sha}");
                if !c.prepare_cached("SELECT 1 FROM kv WHERE key = ?")?.exists([blob_key.as_str()])? {
                    raw::insert_ignore(c, &blob_key, &v)?;
                }
                by_key.insert(enc.to_owned(), sha);
            }
        }
    }
    if !fresh.is_empty() {
        cache_snapshot_hashes(c, fresh)?;
    }
    let entries: Vec<Value> = by_key.into_iter().map(|(enc, sha)| Value::from(vec![Value::from(enc), Value::from(sha)])).collect();
    let next = crate::jsobj! {"v" => 2.0, "marker" => marker, "entries" => entries};
    raw::set(c, &map_key(id), &jsjson::to_vec(&next), usize::MAX)?;
    Ok(true)
}

fn read_map(c: &Connection, id: &str) -> KvResult<Option<Value>> {
    Ok(raw::get(c, &map_key(id))?.and_then(|v| jsjson::parse(&v).ok()).filter(|m| m.get("entries").is_arr()))
}

/// restoreFrom: replace the live plugin rows with the snapshot's.
pub fn restore_from(c: &Connection, id: &str) -> KvResult<()> {
    let map = read_map(c, id)?;
    raw::del_prefix(c, PREFIX)?;
    let Some(map) = map else {
        // legacy layout: copy rows under the snapshot prefix
        for (k, _) in raw::list_with_sizes(c, &legacy_prefix(id))? {
            if let Some(v) = raw::get(c, &k)? {
                raw::set(c, &format!("{PREFIX}{}", &k[legacy_prefix(id).len()..]), &v, usize::MAX)?;
            }
        }
        return Ok(());
    };
    for e in map.get("entries").as_arr().unwrap().iter() {
        let (enc, sha) = (e.at(0).as_str().unwrap_or(""), e.at(1).as_str().unwrap_or(""));
        let Some(v) = raw::get(c, &format!("{BLOB_PREFIX}{sha}"))? else {
            return Err(rusqlite::Error::ToSqlConversionFailure(format!("plugin-storage snapshot {id}: blob {sha} missing for key {enc}").into()));
        };
        raw::set(c, &format!("{PREFIX}{enc}"), &v, usize::MAX)?;
    }
    if let Some(m) = map.get("marker").as_str() {
        raw::set(c, MARKER_KEY, m.as_bytes(), usize::MAX)?;
    }
    Ok(())
}

/// gcBlobs: drop maps whose DB snapshot is gone, then unreferenced blobs.
pub fn gc_blobs(c: &Connection) -> KvResult<usize> {
    let mut referenced: HashSet<String> = HashSet::new();
    for k in raw::list(c, SNAPSHOT_PREFIX)? {
        let id = &k[SNAPSHOT_PREFIX.len()..];
        if id.contains('/') {
            continue;
        }
        if raw::list(c, &format!("database/dbbackup-{id}.bin"))?.is_empty() {
            raw::del(c, &k)?;
            raw::del_prefix(c, &legacy_prefix(id))?;
            continue;
        }
        if let Some(m) = read_map(c, id)? {
            for e in m.get("entries").as_arr().unwrap().iter() {
                if let Some(s) = e.at(1).as_str() {
                    referenced.insert(s.to_string());
                }
            }
        }
    }
    let mut removed = 0;
    for k in raw::list(c, BLOB_PREFIX)? {
        if !referenced.contains(&k[BLOB_PREFIX.len()..]) {
            raw::del(c, &k)?;
            removed += 1;
        }
    }
    Ok(removed)
}

pub fn drop_snapshot(c: &Connection, id: &str) -> KvResult<()> {
    raw::del(c, &map_key(id))?;
    raw::del_prefix(c, &legacy_prefix(id))?;
    gc_blobs(c)?;
    Ok(())
}

/// snapshotSizer: id → (marginal bytes, logical bytes).
pub fn snapshot_sizes(c: &Connection) -> KvResult<HashMap<String, (i64, i64)>> {
    let mut maps: Vec<(String, i64, Vec<String>)> = Vec::new();
    for (k, size) in raw::list_with_sizes(c, SNAPSHOT_PREFIX)? {
        let id = k[SNAPSHOT_PREFIX.len()..].to_string();
        if id.contains('/') {
            continue;
        }
        let shas = read_map(c, &id)?
            .map(|m| m.get("entries").as_arr().unwrap().iter().filter_map(|e| e.at(1).as_str().map(str::to_string)).collect())
            .unwrap_or_default();
        maps.push((id, size, shas));
    }
    let sizes: HashMap<String, i64> = raw::list_with_sizes(c, BLOB_PREFIX)?.into_iter().map(|(k, s)| (k[BLOB_PREFIX.len()..].to_string(), s)).collect();
    let mut referrers: HashMap<&str, usize> = HashMap::new();
    let uniq: Vec<HashSet<&str>> = maps.iter().map(|(_, _, s)| s.iter().map(|x| x.as_str()).collect()).collect();
    for set in &uniq {
        for s in set {
            *referrers.entry(s).or_default() += 1;
        }
    }
    let mut out = HashMap::new();
    for ((id, size, shas), set) in maps.iter().zip(uniq.iter()) {
        let mut bytes = *size;
        for s in set {
            if referrers.get(s) == Some(&1) {
                bytes += sizes.get(*s).copied().unwrap_or(0);
            }
        }
        let logical = size + shas.iter().map(|s| sizes.get(s).copied().unwrap_or(0)).sum::<i64>();
        out.insert(id.clone(), (bytes, logical));
    }
    Ok(out)
}

pub fn legacy_snapshot_bytes(c: &Connection, id: &str) -> KvResult<i64> {
    Ok(raw::list_with_sizes(c, &legacy_prefix(id))?.iter().map(|(_, s)| s).sum())
}

/// Upstream reserved keys (upstream-plugin-storage.cjs RESERVED_KEYS).
pub const RESERVED_KEYS: [&str; 2] = ["_coldpluginIndex", "_coldplugin"];

pub fn has_reserved_keys(storage: &Value) -> bool {
    storage.as_obj().map(|o| RESERVED_KEYS.iter().any(|k| o.contains_key(k))).unwrap_or(false)
}

/// Outcome of folding upstream cold plugin storage back into plain keys.
pub struct UpstreamResolved {
    pub assign: Vec<(String, Value)>,
    pub record: Option<Value>,
    pub restored: usize,
    pub failed: usize,
}

/// resolveUpstreamPluginStorage (upstream-plugin-storage.cjs). `read_cold`
/// returns Ok(None) when an item does not exist, Err when it cannot be read.
pub fn resolve_upstream(storage: &Value, read_cold: &dyn Fn(&str) -> Result<Option<Value>, String>, is_present: &dyn Fn(&str) -> bool, source: &str) -> UpstreamResolved {
    use crate::value::Obj;
    let mut assign: Vec<(String, Value)> = Vec::new();
    let mut assigned: HashSet<String> = HashSet::new();
    let mut record = Obj::new();
    record.insert("source", Value::from(source));
    record.insert("at", Value::Num(crate::auth::now_ms() as f64));
    let mut failed = 0;
    let mut keep = false;
    let reserved = |k: &str| RESERVED_KEYS.contains(&k);
    // key → (large id | json text)
    let mut index: Vec<(String, Result<String, String>)> = Vec::new();
    if storage.has("_coldpluginIndex") {
        let pointer = storage.get("_coldpluginIndex");
        record.insert("pointer", pointer.clone());
        keep = true;
        match pointer.as_str().filter(|s| !s.is_empty()) {
            None => {
                record.insert("pointerError", Value::from("invalid pointer"));
                failed += 1;
            }
            Some(p) => {
                let read = (|| -> Result<(Vec<(String, Result<String, String>)>, usize), String> {
                    let idx = read_cold(p)?.ok_or_else(|| "index item not found".to_string())?;
                    if !idx.is_obj() || idx.get("type").as_str() != Some("risu-plugin-storage-index") {
                        return Err("not a plugin storage index".into());
                    }
                    if idx.get("version").as_f64() != Some(1.0) {
                        return Err(format!("unsupported index version {}", crate::jsjson::to_js_string(idx.get("version"))));
                    }
                    let (Some(entries), Some(trash)) = (idx.get("entries").as_arr(), idx.get("trash").as_arr()) else { return Err("malformed index".into()) };
                    let mut out: Vec<(String, Result<String, String>)> = Vec::new();
                    for e in entries.iter() {
                        let Some(k) = e.get("k").as_str() else { continue };
                        let v = if let Some(l) = e.get("l").as_str() {
                            Ok(l.to_string())
                        } else if let Some(sv) = e.get("s").as_str() {
                            Err(sv.to_string())
                        } else {
                            continue;
                        };
                        out.retain(|(x, _)| x != k);
                        out.push((k.to_string(), v));
                    }
                    Ok((out, trash.len()))
                })();
                match read {
                    Ok((e, t)) => {
                        index = e;
                        record.insert("trashCount", Value::Num(t as f64));
                    }
                    Err(e) => {
                        record.insert("pointerError", Value::from(e));
                        failed += 1;
                    }
                }
            }
        }
    }
    let mut shadowed_index: Vec<String> = Vec::new();
    let mut failed_entries: Vec<Value> = Vec::new();
    for (k, e) in &index {
        if reserved(k) {
            continue;
        }
        if is_present(k) {
            shadowed_index.push(k.clone());
            continue;
        }
        let v = match e {
            Ok(large) => read_cold(large).ok().flatten(),
            Err(json) => crate::jsjson::parse(json.as_bytes()).ok(),
        };
        match v {
            Some(v) => {
                assign.push((k.clone(), v));
                assigned.insert(k.clone());
            }
            None => {
                failed_entries.push(match e {
                    Ok(l) => crate::jsobj! {"k" => k.as_str(), "l" => l.as_str()},
                    Err(_) => crate::jsobj! {"k" => k.as_str()},
                });
                failed += 1;
            }
        }
    }
    let mut legacy_failed = Obj::new();
    let mut shadowed_legacy: Vec<String> = Vec::new();
    if storage.has("_coldplugin") {
        let m = storage.get("_coldplugin");
        match m.as_obj() {
            None => {
                record.insert("invalidLegacyMap", m.clone());
                keep = true;
            }
            Some(map) => {
                for (k, id) in map.iter() {
                    if reserved(k) {
                        continue;
                    }
                    if index.iter().any(|(x, _)| x == k.as_str()) || assigned.contains(k.as_str()) || is_present(k) {
                        shadowed_legacy.push(k.to_string());
                        continue;
                    }
                    let v = id.as_str().filter(|s| !s.is_empty()).and_then(|i| read_cold(i).ok().flatten());
                    match v {
                        None => {
                            legacy_failed.insert(k.clone(), id.clone());
                            failed += 1;
                        }
                        Some(v) => {
                            assign.push((k.to_string(), v));
                            assigned.insert(k.to_string());
                        }
                    }
                }
            }
        }
    }
    let sample = |v: &Vec<String>| Value::from(v.iter().take(200).map(|s| Value::from(s.as_str())).collect::<Vec<_>>());
    if !failed_entries.is_empty() {
        record.insert("failedEntries", Value::from(failed_entries));
    }
    if !legacy_failed.is_empty() {
        record.insert("legacyFailed", Value::from(legacy_failed));
    }
    if !shadowed_index.is_empty() {
        record.insert("shadowedIndexCount", Value::Num(shadowed_index.len() as f64));
        record.insert("shadowedIndexKeys", sample(&shadowed_index));
    }
    if !shadowed_legacy.is_empty() {
        record.insert("shadowedLegacyCount", Value::Num(shadowed_legacy.len() as f64));
        record.insert("shadowedLegacyKeys", sample(&shadowed_legacy));
    }
    if failed > 0 || !shadowed_index.is_empty() || !shadowed_legacy.is_empty() {
        keep = true;
    }
    let restored = assign.len();
    UpstreamResolved { assign, record: keep.then(|| Value::from(record)), restored, failed }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kv::Kv;

    // Verify both the v2 manifest and all referenced bytes independently
    // of the TEMP cache. Return just the work performed by the snapshot.
    fn checked_snapshot(kv: &Kv) -> usize {
        SNAPSHOT_HASHED_BYTES.set(0);
        kv.tx(|c| {
            snapshot_to(c, "check")?;
            let mut entries = Vec::new();
            let mut keys = raw::list(c, PREFIX)?;
            keys.sort();
            let mut marker = Value::Null;
            for key in keys {
                let bytes = raw::get(c, &key)?.unwrap();
                if key == MARKER_KEY {
                    marker = Value::from(String::from_utf8_lossy(&bytes).into_owned());
                    continue;
                }
                let sha = hex::encode(Sha256::digest(&bytes));
                assert_eq!(raw::get(c, &format!("{BLOB_PREFIX}{sha}"))?.unwrap(), bytes);
                entries.push(Value::from(vec![Value::from(&key[PREFIX.len()..]), Value::from(sha)]));
            }
            let expected = crate::jsobj! {"v" => 2.0, "marker" => marker, "entries" => entries};
            assert_eq!(raw::get(c, &map_key("check"))?.unwrap(), jsjson::to_vec(&expected));
            Ok(())
        }).unwrap();
        SNAPSHOT_HASHED_BYTES.get()
    }

    #[test]
    fn snapshot_fingerprints_follow_writes_renames_rollbacks_and_missing_blobs() {
        let kv = Kv::open_in_memory(16).unwrap();
        let a = kv_key_for("a");
        let b = kv_key_for("b");
        let renamed = kv_key_for("renamed");
        kv.set(&a, b"111").unwrap();
        kv.set_text(&b, br#""01234567890""#).unwrap();
        kv.set(MARKER_KEY, b"true").unwrap();
        assert_eq!(checked_snapshot(&kv), 16);
        assert_eq!(checked_snapshot(&kv), 0);

        let aborted = kv.tx(|c| {
            raw::set(c, &a, b"444", usize::MAX)?;
            raw::del(c, &b)?;
            snapshot_to(c, "check")?;
            Err::<(), _>(rusqlite::Error::InvalidQuery)
        });
        assert!(aborted.is_err());
        assert_eq!(checked_snapshot(&kv), 0, "rollback restores live data and its digests");

        // Keep rowid, length and updated_at identical, then change the key.
        kv.lock().execute("UPDATE kv SET value = ? WHERE key = ?", rusqlite::params![b"222".as_slice(), a]).unwrap();
        assert_eq!(checked_snapshot(&kv), 3);
        kv.lock().execute("UPDATE kv SET key = ? WHERE key = ?", [&renamed, &a]).unwrap();
        kv.set(&a, b"333").unwrap();
        kv.del(&b).unwrap();
        kv.set(MARKER_KEY, b"false").unwrap();
        assert_eq!(checked_snapshot(&kv), 6);
        kv.del(&format!("{BLOB_PREFIX}{}", hex::encode(Sha256::digest(b"222")))).unwrap();
        assert_eq!(checked_snapshot(&kv), 0, "missing blob is recopied using the live key");

        kv.lock().execute_batch("DROP TRIGGER temp.plugin_snapshot_update").unwrap();
        kv.lock().execute("UPDATE kv SET value = ? WHERE key = ?", rusqlite::params![b"555".as_slice(), a]).unwrap();
        assert_eq!(checked_snapshot(&kv), 6, "a partial watch cannot be trusted");
        kv.lock().execute_batch("PRAGMA temp_store = FILE; PRAGMA temp_store = MEMORY;").unwrap();
        assert_eq!(checked_snapshot(&kv), 6);
        let other = Kv::open_in_memory(16).unwrap();
        other.set(&a, b"777").unwrap();
        assert_eq!(checked_snapshot(&other), 3, "same key in another database");
        assert_eq!(checked_snapshot(&kv), 0);
    }

    #[test]
    fn snapshot_fingerprints_never_cache_the_chunk_marker() {
        let kv = Kv::open_in_memory(16).unwrap();
        let key = kv_key_for("chunked");
        let data = br#""one chunk longer than sixteen bytes""#;
        kv.tx(|c| raw::set_chunked(c, &key, data, 16)).unwrap();
        kv.set(&kv_key_for("literal"), crate::kv::CHUNK_MARKER).unwrap();
        kv.set(&kv_key_for("ordinary"), br#""01234567890""#).unwrap();
        let uncached = data.len() + crate::kv::CHUNK_MARKER.len();
        assert_eq!(checked_snapshot(&kv), uncached + 13);
        assert_eq!(checked_snapshot(&kv), uncached);
        // The kv row and all its metadata stay identical.
        kv.lock().execute("UPDATE chunks SET data = ?", [b"888".as_slice()]).unwrap();
        assert_eq!(checked_snapshot(&kv), 3 + crate::kv::CHUNK_MARKER.len());
    }

    #[test]
    fn snapshot_falls_back_without_temp_ddl_and_recovers_a_lost_table() {
        let kv = Kv::open_in_memory(16).unwrap();
        kv.set(&kv_key_for("live"), b"123").unwrap();
        // Occupy a TEMP name so CREATE TABLE cannot succeed. No partial
        // triggers or failed transaction should survive the fallback.
        kv.lock().execute_batch("CREATE TEMP VIEW plugin_snapshot_hashes AS SELECT 1").unwrap();
        assert_eq!(checked_snapshot(&kv), 3);
        assert_eq!(checked_snapshot(&kv), 3);
        kv.lock().execute_batch("DROP VIEW temp.plugin_snapshot_hashes").unwrap();
        assert_eq!(checked_snapshot(&kv), 3);
        assert_eq!(checked_snapshot(&kv), 0);
        kv.lock().execute_batch("DROP TABLE temp.plugin_snapshot_hashes").unwrap();
        assert_eq!(checked_snapshot(&kv), 3);
        assert_eq!(checked_snapshot(&kv), 0);
    }

    #[test]
    #[ignore = "112 MiB synthetic plugin store; run explicitly for local profiling"]
    fn profile_first_undo_and_rotating_plugin_backup() {
        use std::time::Instant;
        const COUNT: usize = 1499;
        const TOTAL: usize = 112 * 1024 * 1024;
        let kv = Kv::open_in_memory(usize::MAX).unwrap();
        kv.tx(|c| {
            let mut remaining = TOTAL;
            let mut hashes: Vec<(String, [u8; 32])> = Vec::with_capacity(COUNT);
            for i in 0..COUNT {
                let n = if i == 0 { 24 * 1024 * 1024 } else { remaining / (COUNT - i) };
                remaining -= n;
                let mut value = vec![b'A' + (i % 26) as u8; n];
                value[0] = b'"';
                value[n - 1] = b'"';
                let key = kv_key_for(&format!("plugin-fixture:{i}"));
                raw::set(c, &key, &value, usize::MAX)?;
                hashes.push((key, Sha256::digest(value).into()));
            }
            c.execute_batch("SAVEPOINT cold_backup")?;
            SNAPSHOT_HASHED_BYTES.set(0);
            let start = Instant::now();
            snapshot_to(c, "cold")?;
            let cold = start.elapsed();
            let expected = raw::get(c, &map_key("cold"))?.unwrap();
            assert_eq!(SNAPSHOT_HASHED_BYTES.get(), TOTAL);
            c.execute_batch("ROLLBACK TO cold_backup; RELEASE cold_backup")?;
            SNAPSHOT_HASHED_BYTES.set(0);
            let start = Instant::now();
            remember_read_hashes(c, hashes.iter().map(|(key, sha)| (key.as_str(), sha)))?;
            let publish = start.elapsed();
            let start = Instant::now();
            snapshot_to(c, "first-undo")?;
            let first = start.elapsed();
            let start = Instant::now();
            snapshot_to(c, "first-backup")?;
            let backup = start.elapsed();
            assert_eq!(SNAPSHOT_HASHED_BYTES.get(), 0);
            assert_eq!(raw::get(c, &map_key("first-undo"))?.unwrap(), expected);
            assert_eq!(raw::get(c, &map_key("first-backup"))?.unwrap(), expected);
            eprintln!("112 MiB, {COUNT} rows: cold={cold:?} publish={publish:?} undo={first:?} backup={backup:?}");
            Ok(())
        }).unwrap();
    }

    #[test]
    fn snapshot_to_and_update_snapshot_keys_match_and_restore_chunked_and_plain_rows() {
        let kv = Kv::open_in_memory(16).unwrap();
        kv.tx(|c| {
            set(c, "alpha", &Value::from("plain-1"))?;
            set(c, "beta", &crate::jsobj! {"k" => "v"})?;
            // Simulate a legacy chunked plugin row.
            raw::set_chunked(c, &kv_key_for("chunked"), br#""this-is-chunked-plugin-value-over-16-bytes""#, 16)?;
            raw::set(c, MARKER_KEY, br#"{"version":1,"keys":3}"#, usize::MAX)?;
            Ok(())
        })
        .unwrap();

        kv.tx(|c| snapshot_to(c, "s1")).unwrap();
        // Second snapshot_to skips re-inserting already-stored blobs.
        let changes_on_repeat = kv
            .tx(|c| {
                let before = c.total_changes();
                snapshot_to(c, "s1")?;
                Ok(c.total_changes() - before)
            })
            .unwrap();
        assert_eq!(changes_on_repeat, 1, "repeat snapshot_to should only update the manifest row");

        // Incremental update of 1 edit, 1 insert, 1 delete, and marker update matches full snapshot_to.
        kv.tx(|c| {
            set(c, "alpha", &Value::from("plain-2"))?;
            set(c, "gamma", &Value::from("new-row"))?;
            remove(c, "beta")?;
            raw::set(c, MARKER_KEY, br#"{"version":1,"keys":3,"updated":true}"#, usize::MAX)?;
            let dirty = vec![kv_key_for("alpha"), kv_key_for("gamma"), kv_key_for("beta"), MARKER_KEY.to_string()];
            assert!(update_snapshot_keys(c, "s1", &dirty)?);
            snapshot_to(c, "s2")?;
            Ok(())
        })
        .unwrap();

        let m1 = kv.get(&map_key("s1")).unwrap().unwrap();
        let m2 = kv.get(&map_key("s2")).unwrap().unwrap();
        assert_eq!(m1, m2);

        // Missing or malformed map returns Ok(false).
        assert!(!kv.tx(|c| update_snapshot_keys(c, "missing", &[])).unwrap());
        kv.set(&map_key("bad"), b"not-json").unwrap();
        assert!(!kv.tx(|c| update_snapshot_keys(c, "bad", &[])).unwrap());

        // Restoring s1 recovers exact live rows including the previously chunked value.
        kv.tx(|c| {
            remove(c, "alpha")?;
            remove(c, "gamma")?;
            remove(c, "chunked")?;
            restore_from(c, "s1")?;
            Ok(())
        })
        .unwrap();
        assert_eq!(kv.tx(|c| get(c, "alpha")).unwrap().unwrap().as_str(), Some("plain-2"));
        assert_eq!(kv.tx(|c| get(c, "gamma")).unwrap().unwrap().as_str(), Some("new-row"));
        assert_eq!(kv.tx(|c| get(c, "chunked")).unwrap().unwrap().as_str(), Some("this-is-chunked-plugin-value-over-16-bytes"));
        assert!(kv.tx(|c| get(c, "beta")).unwrap().is_none());
    }
}
