//! Sparse byte offsets for segmented transfers. SQLite's manifest primary
//! key is (manifest_key, seq). Seek by sequence, then fetch only the rows
//! covering the requested range from the *current* read transaction.
use super::{Kv, KvResult, SyncBlobMeta, SyncRowLayout};
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::VecDeque;
use std::sync::{Arc, LazyLock, Mutex, Once};

const MIN_STRIDE: usize = 64;
const MAX_ENTRIES: usize = 8;
const MAX_POINTS: usize = 32 * 1024; // 256 KiB per entry, no payloads or open handles.

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Stamp {
    instance: i64,
    external: i64,
    schema: i64,
    writes: u64,
    #[cfg(unix)]
    file: (u64, u64),
    #[cfg(not(unix))]
    file: std::time::SystemTime,
}

/// The existing sync clock supplies a random identity for this connection
/// even when a database is reopened at the same path. total_changes also
/// covers direct edits to chunks and manifest_chunks. data_version must be
/// sampled on this same persistent connection, never on a fresh WAL reader.
/// If the clock hasn't been installed (or TEMP was reset), use a full scan.
pub(super) fn stamp(kv: &Kv) -> Option<Stamp> {
    if kv.path() == std::path::Path::new(":memory:") { return None; }
    let md = std::fs::metadata(kv.path()).ok()?;
    #[cfg(unix)]
    let file = {
        use std::os::unix::fs::MetadataExt;
        (md.dev(), md.ino())
    };
    #[cfg(not(unix))]
    let file = md.created().ok()?;
    let c = kv.lock();
    if !c.is_autocommit() { return None; }
    let mut read = c.prepare_cached(
        "SELECT instance, data_version, schema_version FROM temp.sync_clocks, pragma_data_version, pragma_schema_version",
    ).ok()?;
    read.query_row([], |r| Ok(Stamp {
        instance: r.get(0)?, external: r.get(1)?, schema: r.get(2)?, writes: c.total_changes(), file,
    })).ok()
}

pub(super) struct Index {
    stamp: Stamp,
    key: String,
    meta: SyncBlobMeta,
    ty: String,
    stride: usize,
    starts: Vec<u64>,
}

static INDEXES: LazyLock<Mutex<VecDeque<Arc<Index>>>> = LazyLock::new(|| Mutex::new(VecDeque::new()));

pub(super) fn get(stamp: &Stamp, key: &str) -> Option<Arc<Index>> {
    INDEXES.lock().unwrap_or_else(|e| e.into_inner()).iter()
        .find(|e| e.key == key && &e.stamp == stamp).cloned()
}

pub(super) fn release() -> bool {
    if let Ok(mut entries) = INDEXES.try_lock() { entries.clear(); }
    true
}

pub(super) fn remember(stamp: Option<Stamp>, key: &str, layout: &SyncRowLayout) {
    let Some(stamp) = stamp else { return };
    if layout.meta.len < super::STREAM_MIN_BYTES as u64 || !matches!(layout.ty.as_str(), "blob" | "text") { return; }
    static HOOK: Once = Once::new();
    HOOK.call_once(|| crate::memory::add_releaser(release));
    let mut start = 0;
    let stride = layout.chunks.len().div_ceil(MAX_POINTS).max(MIN_STRIDE);
    let mut starts = Vec::with_capacity(layout.chunks.len().div_ceil(stride));
    for group in layout.chunks.chunks(stride) {
        starts.push(start);
        start += group.iter().map(|(_, n)| *n as u64).sum::<u64>();
    }
    let mut entries = INDEXES.lock().unwrap_or_else(|e| e.into_inner());
    entries.retain(|e| e.key != key || e.stamp.instance != stamp.instance);
    if entries.len() == MAX_ENTRIES { entries.pop_back(); }
    entries.push_front(Arc::new(Index {
        stamp, key: key.to_owned(), meta: layout.meta.clone(), ty: layout.ty.clone(), stride, starts,
    }));
}

impl Index {
    pub(super) fn window(&self, c: &Connection, key: &str, offset: u64, max_len: usize) -> KvResult<Option<(SyncRowLayout, u64)>> {
        // updated_at follows the payload in the SQLite record. Selecting it
        // on each plain range walks the entire overflow-page chain each time.
        let header: Option<(i64, String)> = c.prepare_cached("SELECT rowid, typeof(value) FROM kv WHERE key = ?")?
            .query_row([key], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
        if !header.is_some_and(|(id, ty)| id == self.meta.rowid && ty == self.ty) { return Ok(None); }
        let mut layout = SyncRowLayout { meta: self.meta.clone(), ty: self.ty.clone(), chunks: Vec::new() };
        if !self.meta.is_chunked || max_len == 0 || offset >= self.meta.len { return Ok(Some((layout, 0))); }
        let group = self.starts.partition_point(|&v| v <= offset).saturating_sub(1);
        let start = self.starts[group];
        let end = offset.saturating_add(max_len as u64).min(self.meta.len);
        let Some((rows, bytes)) = chunks(c, key, Some((group * self.stride, end - start)))? else { return Ok(None) };
        if bytes < end - start || bytes > self.meta.len - start { return Ok(None); }
        layout.chunks = rows;
        Ok(Some((layout, start)))
    }
}

/// Full validation on a cold read. Indexed ranges recheck every touched
/// sequence and resolve rowids afresh, including after WAL checkpoints.
type Rows = (Vec<(i64, usize)>, u64);
pub(super) fn chunks(c: &Connection, key: &str, window: Option<(usize, u64)>) -> KvResult<Option<Rows>> {
    let first = window.map(|(seq, _)| seq as i64);
    let mut stmt = c.prepare_cached(
        "SELECT m.seq, c.rowid, CASE WHEN typeof(c.data) = 'blob' THEN LENGTH(c.data) ELSE NULL END
         FROM manifest_chunks m LEFT JOIN chunks c ON c.hash = m.hash
         WHERE m.manifest_key = ? AND m.seq >= ? ORDER BY m.seq",
    )?;
    let mut rows = stmt.query(params![key, first.unwrap_or(i64::MIN)])?;
    let mut chunks = Vec::new();
    let mut bytes = 0u64;
    while let Some(row) = rows.next()? {
        let seq: i64 = row.get(0)?;
        let (Some(id), Some(len)) = (row.get::<_, Option<i64>>(1)?, row.get::<_, Option<i64>>(2)?) else {
            return Ok(None);
        };
        if seq != first.unwrap_or(0) + chunks.len() as i64 || len < 0 { return Ok(None); }
        let Some(next) = bytes.checked_add(len as u64) else { return Ok(None) };
        bytes = next;
        chunks.push((id, len as usize));
        if window.is_some_and(|(_, need)| bytes >= need) { break; }
    }
    Ok(Some((chunks, bytes)))
}
