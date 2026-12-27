//! Disk-backed staging store for resumable large-file sync transfers.
//!
//! Security & safety invariants:
//! - Staging file names are strictly SHA-256 hex digests of `(direction, peer, kind, name)`.
//!   User-provided keys/filenames are NEVER mapped directly into filesystem paths.
//! - Every slot metadata file stores `(kind, name, peer, size, sha256, written, updated_at)`
//!   and is atomically updated via temp-file + rename so crashes never leave half-written JSON.
//! - Same-size source replacement is caught both by `sha256` binding in metadata and by
//!   mandatory full-file streaming SHA-256 verification before commit.
//! - Idle/abandoned staging slots are bounded by TTL, max entry count, and max total idle bytes
//!   while never blocking a single active transfer of arbitrary size.

use crate::sync::blobs::Kind;
use crate::value::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, Weak};

pub(super) const STAGING_DIR_NAME: &str = ".sync-segments";
pub(super) const DEFAULT_TTL_MS: u64 = 24 * 60 * 60 * 1000;
pub(super) const DEFAULT_MAX_SLOTS: usize = 16;
pub(super) const DEFAULT_MAX_IDLE_BYTES: u64 = 256 * 1024 * 1024;
const ORPHAN_TMP_GRACE_MS: u64 = 5 * 60 * 1000;
const VERIFY_PIECE: usize = 256 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Direction {
    Pull,
    Push,
}

impl Direction {
    fn tag(self) -> &'static str {
        match self {
            Direction::Pull => "pull",
            Direction::Push => "push",
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) struct StagingConfig {
    pub ttl_ms: u64,
    pub max_slots: usize,
    pub max_idle_bytes: u64,
}

impl Default for StagingConfig {
    fn default() -> Self {
        Self {
            ttl_ms: DEFAULT_TTL_MS,
            max_slots: DEFAULT_MAX_SLOTS,
            max_idle_bytes: DEFAULT_MAX_IDLE_BYTES,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct SlotMeta {
    pub kind: Kind,
    pub name: String,
    pub peer: String,
    pub size: u64,
    pub sha256: String,
    pub written: u64,
    pub updated_at: u64,
}

impl SlotMeta {
    fn to_json_bytes(&self) -> Vec<u8> {
        let v = crate::jsobj! {
            "v" => 1.0,
            "kind" => self.kind.name(),
            "name" => self.name.as_str(),
            "peer" => self.peer.as_str(),
            "size" => self.size as f64,
            "sha256" => self.sha256.as_str(),
            "written" => self.written as f64,
            "updatedAt" => self.updated_at as f64,
        };
        crate::jsjson::to_vec(&v)
    }

    fn from_json_bytes(raw: &[u8]) -> Option<Self> {
        let v = crate::jsjson::parse(raw).ok()?;
        if !v.as_obj().is_some_and(|o| !o.has_duplicate_keys()) {
            return None;
        }
        if v.get("v").as_f64() != Some(1.0) {
            return None;
        }
        let kind = match v.get("kind").as_str()? {
            "assets" => Kind::Assets,
            "inlays" => Kind::Inlays,
            _ => return None,
        };
        let name = v.get("name").as_str()?.to_owned();
        let peer = v.get("peer").as_str()?.to_owned();
        let size = parse_u64(v.get("size"))?;
        let sha256 = v.get("sha256").as_str()?.to_owned();
        let written = parse_u64(v.get("written"))?;
        let updated_at = parse_u64(v.get("updatedAt"))?;
        if size == 0 || written > size || !is_sha256_hex(&sha256) || peer.is_empty() {
            return None;
        }
        Some(Self { kind, name, peer, size, sha256, written, updated_at })
    }

    fn matches(&self, peer: &str, kind: Kind, name: &str, size: u64, sha256: &str) -> bool {
        self.peer == peer && self.kind == kind && self.name == name && self.size == size && self.sha256 == sha256
    }
}

pub(super) fn parse_u64(v: &Value) -> Option<u64> {
    v.as_f64()
        .filter(|n| n.is_finite() && n.fract() == 0.0 && (0.0..=9_007_199_254_740_991.0).contains(n))
        .map(|n| n as u64)
}

pub(super) fn is_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

#[derive(Default)]
struct DirState {
    // A guard may be waiting for another request on the same slot. Only
    // the final guard dropping makes it eligible for pruning.
    slots: HashMap<String, Weak<Mutex<()>>>,
}

static DIR_STATES: LazyLock<Mutex<HashMap<PathBuf, Weak<Mutex<DirState>>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn dir_state(root: &Path) -> Arc<Mutex<DirState>> {
    let mut map = DIR_STATES.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(state) = map.get(root).and_then(Weak::upgrade) {
        return state;
    }
    map.retain(|_, weak| weak.strong_count() != 0);
    let state = Arc::new(Mutex::new(DirState::default()));
    map.insert(root.to_owned(), Arc::downgrade(&state));
    state
}

pub(super) struct SlotGuard {
    _state: Arc<Mutex<DirState>>,
    _lock: Arc<Mutex<()>>,
}

impl SlotGuard {
    /// Acquire the exclusive per-slot mutex for the duration of a blocking operation.
    pub(super) fn lock(&self) -> std::sync::MutexGuard<'_, ()> {
        self._lock.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum ChunkWriteOutcome {
    Advanced(u64),
    OffsetMismatch { expected: u64 },
    Corrupt,
}

#[derive(Clone, Debug)]
pub(super) struct StagingStore {
    root: PathBuf,
    cfg: StagingConfig,
}

impl StagingStore {
    pub(super) fn new(save_dir: &Path) -> Self {
        Self::with_config(save_dir, StagingConfig::default())
    }

    pub(super) fn with_config(save_dir: &Path, cfg: StagingConfig) -> Self {
        Self { root: save_dir.join(STAGING_DIR_NAME), cfg }
    }

    #[cfg(test)]
    pub(super) fn root(&self) -> &Path {
        &self.root
    }

    /// Deterministic 64-char lowercase hex slot ID. User-supplied strings NEVER
    /// enter any path component.
    pub(super) fn slot_id(dir: Direction, peer: &str, kind: Kind, name: &str) -> String {
        let mut h = Sha256::new();
        h.update(b"seg-v1\0");
        h.update(dir.tag().as_bytes());
        h.update(b"\0");
        h.update(peer.as_bytes());
        h.update(b"\0");
        h.update(kind.name().as_bytes());
        h.update(b"\0");
        h.update(name.as_bytes());
        hex::encode(h.finalize())
    }

    pub(super) fn part_path(&self, slot_id: &str) -> PathBuf {
        debug_assert!(is_sha256_hex(slot_id));
        self.root.join(format!("{slot_id}.part"))
    }

    fn meta_path(&self, slot_id: &str) -> PathBuf {
        debug_assert!(is_sha256_hex(slot_id));
        self.root.join(format!("{slot_id}.meta.json"))
    }

    pub(super) fn acquire_slot(&self, slot_id: &str) -> SlotGuard {
        let state = dir_state(&self.root);
        let lock = {
            let mut st = state.lock().unwrap_or_else(|e| e.into_inner());
            st.slots.retain(|_, weak| weak.strong_count() != 0);
            st.slots.get(slot_id).and_then(Weak::upgrade).unwrap_or_else(|| {
                let lock = Arc::new(Mutex::new(()));
                st.slots.insert(slot_id.to_owned(), Arc::downgrade(&lock));
                lock
            })
        };
        SlotGuard { _state: state, _lock: lock }
    }

    fn ensure_root(&self) -> io::Result<()> {
        std::fs::create_dir_all(&self.root)
    }

    fn read_meta(&self, slot_id: &str) -> Option<SlotMeta> {
        let raw = std::fs::read(self.meta_path(slot_id)).ok()?;
        SlotMeta::from_json_bytes(&raw)
    }

    fn write_meta_atomic(&self, slot_id: &str, meta: &SlotMeta) -> io::Result<()> {
        self.ensure_root()?;
        let tmp = self.root.join(format!(".tmp-{slot_id}-{}", uuid::Uuid::new_v4()));
        let target = self.meta_path(slot_id);
        let bytes = meta.to_json_bytes();
        let res = (|| -> io::Result<()> {
            let mut f = File::create(&tmp)?;
            f.write_all(&bytes)?;
            f.flush()?;
            drop(f);
            std::fs::rename(&tmp, &target)
        })();
        if res.is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
        res
    }

    pub(super) fn remove_slot(&self, slot_id: &str) {
        let _ = std::fs::remove_file(self.part_path(slot_id));
        let _ = std::fs::remove_file(self.meta_path(slot_id));
    }

    /// Inspect a slot and return the verified resumable offset for `(peer, kind, name, size, sha256)`.
    /// Resets/removes the slot if an older transfer for the same key had a different size or sha256,
    /// or if the on-disk `.part` file is shorter than recorded metadata.
    pub(super) fn prepare_resume(
        &self,
        slot_id: &str,
        peer: &str,
        kind: Kind,
        name: &str,
        size: u64,
        sha256: &str,
        now_ms: u64,
    ) -> io::Result<u64> {
        self.prune_idle(slot_id, now_ms);
        let part = self.part_path(slot_id);
        let Some(meta) = self.read_meta(slot_id) else {
            self.remove_slot(slot_id);
            return Ok(0);
        };
        if !meta.matches(peer, kind, name, size, sha256)
            || now_ms.saturating_sub(meta.updated_at) > self.cfg.ttl_ms
        {
            self.remove_slot(slot_id);
            return Ok(0);
        }
        let Ok(md) = std::fs::symlink_metadata(&part) else {
            self.remove_slot(slot_id);
            return Ok(0);
        };
        if !md.is_file() || md.len() < meta.written {
            self.remove_slot(slot_id);
            return Ok(0);
        }
        if md.len() > meta.written {
            // Crash after writing tail bytes but before updating metadata: truncate back safely.
            let f = OpenOptions::new().write(true).open(&part)?;
            f.set_len(meta.written)?;
        }
        Ok(meta.written)
    }

    /// Write a single bounded chunk to a slot with idempotent duplicate handling and
    /// offset-mismatch reporting. Callers must hold `SlotGuard::lock()`.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn write_chunk(
        &self,
        slot_id: &str,
        peer: &str,
        kind: Kind,
        name: &str,
        size: u64,
        sha256: &str,
        offset: u64,
        data: &[u8],
        now_ms: u64,
    ) -> io::Result<ChunkWriteOutcome> {
        if data.is_empty() || offset.saturating_add(data.len() as u64) > size {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "segment chunk out of bounds"));
        }
        let existing = self.read_meta(slot_id);
        let part = self.part_path(slot_id);
        let mut current_written = match &existing {
            Some(m) if m.matches(peer, kind, name, size, sha256) => {
                match std::fs::symlink_metadata(&part) {
                    Ok(md) if md.is_file() && md.len() >= m.written => {
                        if md.len() > m.written {
                            let f = OpenOptions::new().write(true).open(&part)?;
                            f.set_len(m.written)?;
                        }
                        m.written
                    }
                    _ => {
                        self.remove_slot(slot_id);
                        0
                    }
                }
            }
            Some(_) => {
                // Different size or sha256 (e.g. same-size replacement): never mix bytes.
                self.remove_slot(slot_id);
                if offset > 0 {
                    return Ok(ChunkWriteOutcome::OffsetMismatch { expected: 0 });
                }
                0
            }
            None => {
                if part.exists() {
                    let _ = std::fs::remove_file(&part);
                }
                0
            }
        };

        if offset > current_written {
            return Ok(ChunkWriteOutcome::OffsetMismatch { expected: current_written });
        }

        if current_written == 0 {
            self.prune_idle(slot_id, now_ms);
            self.ensure_root()?;
        }

        let end = offset + data.len() as u64;
        if offset < current_written {
            // Duplicate or partially overlapping retry: verify overlap matches existing bytes!
            let overlap_end = end.min(current_written);
            let overlap_len = (overlap_end - offset) as usize;
            let mut f = OpenOptions::new().read(true).write(true).open(&part)?;
            f.seek(SeekFrom::Start(offset))?;
            let mut prev = vec![0u8; overlap_len];
            f.read_exact(&mut prev)?;
            if prev != data[..overlap_len] {
                drop(f);
                self.remove_slot(slot_id);
                return Ok(ChunkWriteOutcome::Corrupt);
            }
            if end <= current_written {
                // Exact duplicate chunk: refresh timestamp and succeed idempotently.
                let meta = SlotMeta {
                    kind,
                    name: name.to_owned(),
                    peer: peer.to_owned(),
                    size,
                    sha256: sha256.to_owned(),
                    written: current_written,
                    updated_at: now_ms,
                };
                drop(f);
                self.write_meta_atomic(slot_id, &meta)?;
                return Ok(ChunkWriteOutcome::Advanced(current_written));
            }
            // Write only the non-overlapping suffix.
            let suffix = &data[overlap_len..];
            f.seek(SeekFrom::Start(current_written))?;
            if let Err(e) = f.write_all(suffix).and_then(|_| f.flush()) {
                let _ = f.set_len(current_written);
                return Err(e);
            }
            current_written = end;
            drop(f);
        } else {
            // Fast path: sequential append at offset == current_written.
            let mut f = OpenOptions::new().create(true).read(true).write(true).open(&part)?;
            if current_written == 0 {
                f.set_len(0)?;
            }
            f.seek(SeekFrom::Start(offset))?;
            if let Err(e) = f.write_all(data).and_then(|_| f.flush()) {
                let _ = f.set_len(current_written);
                return Err(e);
            }
            current_written = end;
            drop(f);
        }

        let meta = SlotMeta {
            kind,
            name: name.to_owned(),
            peer: peer.to_owned(),
            size,
            sha256: sha256.to_owned(),
            written: current_written,
            updated_at: now_ms,
        };
        self.write_meta_atomic(slot_id, &meta)?;
        Ok(ChunkWriteOutcome::Advanced(current_written))
    }

    /// Verify a complete staged file by streaming it in 256 KiB pieces (O(1) RAM),
    /// confirming exact metadata match, exact file length, and full SHA-256 equality.
    pub(super) fn verify_complete(
        &self,
        slot_id: &str,
        peer: &str,
        kind: Kind,
        name: &str,
        size: u64,
        sha256: &str,
    ) -> io::Result<VerifyOutcome> {
        let Some(meta) = self.read_meta(slot_id) else {
            return Ok(VerifyOutcome::Incomplete(0));
        };
        if !meta.matches(peer, kind, name, size, sha256) {
            self.remove_slot(slot_id);
            return Ok(VerifyOutcome::Incomplete(0));
        }
        let part = self.part_path(slot_id);
        let Ok(md) = std::fs::symlink_metadata(&part) else {
            self.remove_slot(slot_id);
            return Ok(VerifyOutcome::Incomplete(0));
        };
        if !md.is_file() || md.len() < meta.written {
            self.remove_slot(slot_id);
            return Ok(VerifyOutcome::Incomplete(0));
        }
        if meta.written < size {
            return Ok(VerifyOutcome::Incomplete(meta.written));
        }
        if md.len() != size {
            let f = OpenOptions::new().write(true).open(&part)?;
            f.set_len(size)?;
        }
        let mut f = File::open(&part)?;
        let mut hasher = Sha256::new();
        let mut buf = vec![0u8; VERIFY_PIECE];
        let mut total = 0u64;
        loop {
            match f.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    hasher.update(&buf[..n]);
                    total += n as u64;
                }
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(e),
            }
        }
        drop(f);
        if total != size || hex::encode(hasher.finalize()) != sha256 {
            self.remove_slot(slot_id);
            return Ok(VerifyOutcome::HashMismatch);
        }
        Ok(VerifyOutcome::Verified(part))
    }

    /// Prune expired, orphaned, and over-budget inactive staging slots so disk usage
    /// cannot grow unboundedly, while never deleting active slots or `keep_slot`.
    pub(super) fn prune_idle(&self, keep_slot: &str, now_ms: u64) {
        let Ok(rd) = std::fs::read_dir(&self.root) else { return };
        let state = dir_state(&self.root);
        // Freeze new acquisitions only for the short metadata sweep. A
        // snapshot taken before scanning can miss a slot acquired halfway
        // through the scan and delete a just-written chunk as an orphan.
        // We never wait for a slot mutex while holding this directory lock.
        let mut st = state.lock().unwrap_or_else(|e| e.into_inner());
        st.slots.retain(|_, weak| weak.strong_count() != 0);
        // Keep protection stable for the entire scan even if the last
        // writer drops its guard after we skip its metadata.
        let is_protected = |id: &str| id == keep_slot || st.slots.contains_key(id);

        let mut parts: HashMap<String, u64> = HashMap::new();
        let mut metas: HashMap<String, Option<SlotMeta>> = HashMap::new();

        for entry in rd.flatten() {
            let Ok(name) = entry.file_name().into_string() else { continue };
            let path = entry.path();
            let Ok(md) = entry.metadata() else { continue };
            if !md.is_file() {
                continue;
            }
            if name.starts_with(".tmp-") {
                let age_ms = md
                    .modified()
                    .ok()
                    .and_then(|t| std::time::SystemTime::now().duration_since(t).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                if age_ms > ORPHAN_TMP_GRACE_MS {
                    let _ = std::fs::remove_file(&path);
                }
                continue;
            }
            if let Some(id) = name.strip_suffix(".part").filter(|s| is_sha256_hex(s)) {
                parts.insert(id.to_owned(), md.len());
            } else if let Some(id) = name.strip_suffix(".meta.json").filter(|s| is_sha256_hex(s)) {
                if !is_protected(id) {
                    metas.insert(id.to_owned(), self.read_meta(id));
                }
            } else {
                let _ = std::fs::remove_file(&path);
            }
        }

        // Remove orphan parts and orphan/corrupt metas (skipping protected slots).
        for id in parts.keys() {
            if !is_protected(id) && !metas.contains_key(id) {
                self.remove_slot(id);
            }
        }
        let mut candidates = Vec::new();
        for (id, meta_opt) in metas {
            if is_protected(&id) {
                continue;
            }
            let Some(meta) = meta_opt else {
                self.remove_slot(&id);
                continue;
            };
            let Some(&part_len) = parts.get(&id) else {
                self.remove_slot(&id);
                continue;
            };
            if now_ms.saturating_sub(meta.updated_at) > self.cfg.ttl_ms {
                self.remove_slot(&id);
                continue;
            }
            // A PUSH has separate HTTP requests. Between two chunks the
            // receiver holds no per-slot lock. Do not evict a live large
            // transfer merely because another peer starts a file. This
            // grace still counts towards the slot limit.
            let recently_writing = meta.size > self.cfg.max_idle_bytes
                && now_ms.saturating_sub(meta.updated_at) <= 90_000;
            candidates.push((id, meta.updated_at, recently_writing, part_len));
        }

        // Evict oldest inactive slots until both entry count and idle byte budget are respected.
        // Evict ordinary idle slots first. Removing a transfer still in
        // its inter-chunk grace period cannot help the idle byte budget.
        candidates.sort_by_key(|(_, updated, recent, _)| (*recent, *updated));
        let mut idle_bytes: u64 = candidates.iter().filter(|(_, _, recent, _)| !recent)
            .map(|(_, _, _, b)| *b).sum();
        let reserved = 1usize; // reserve room for keep_slot
        let max_idle_slots = self.cfg.max_slots.saturating_sub(reserved);
        let mut remaining = candidates.len();
        for (id, _, recent, bytes) in candidates {
            if remaining <= max_idle_slots && (recent || idle_bytes <= self.cfg.max_idle_bytes) {
                break;
            }
            self.remove_slot(&id);
            remaining -= 1;
            if !recent { idle_bytes = idle_bytes.saturating_sub(bytes); }
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum VerifyOutcome {
    Verified(PathBuf),
    Incomplete(u64),
    HashMismatch,
}
