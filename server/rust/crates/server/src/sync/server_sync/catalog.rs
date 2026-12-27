//! Media manifests for the existing missing-file protocol. A file's identity
//! is still its kind, exact name and logical length. Never trust a digest to
//! authorize a write or overwrite a non-empty file.
use super::*;
use crate::inlays::InlayStore;
use crate::kv::{KvResult, CHUNK_MARKER};
use blobs::Listing;
use rusqlite::{Connection, OpenFlags};
use std::sync::Arc;

pub(super) const HEADER: &str = "x-risu-file-index";
const PARTS: usize = 1024;
const PAGE_PARTS: usize = 32;
const SMALL: usize = 512;
type Hash = [u8; 32];

/// Some platforms don't update directory mtimes for in-place repairs.
/// The ordinary writers also bump the in-process generation. The periodic
/// background audit below covers edits by external file managers.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct Inlays {
    generation: u64,
    directory: u128,
}

impl Inlays {
    pub(super) fn stamp(store: &InlayStore) -> Self {
        let directory = match std::fs::metadata(store.dir()).and_then(|m| m.modified()) {
            Ok(t) => t
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => 0,
            // Don't publish a stable empty listing after an IO error.
            Err(_) => rand_f64().to_bits() as u128,
        };
        Self {
            generation: InlayStore::generation(),
            directory,
        }
    }
}

#[derive(Clone, Default)]
struct Part {
    // Kept in byte order so enumeration order and SQLite collation cannot
    // change a fingerprint. Copy only the touched parts on a small edit.
    assets: Vec<(String, u64)>,
    inlays: Vec<(String, u64)>,
    hash: Hash,
    bytes: u64,
}

fn number(name: &str) -> usize {
    let hash = Sha256::digest(name.as_bytes());
    u16::from_be_bytes([hash[0], hash[1]]) as usize % PARTS
}

impl Part {
    fn finish(&mut self) {
        let mut hash = Sha256::new();
        self.bytes = 0;
        for group in [&mut self.assets, &mut self.inlays] {
            group.sort_unstable_by(|a, b| a.0.cmp(&b.0));
            hash.update((group.len() as u64).to_be_bytes());
            for (name, size) in group {
                self.bytes = self.bytes.saturating_add(*size);
                hash.update((name.len() as u64).to_be_bytes());
                hash.update(name.as_bytes());
                hash.update(size.to_be_bytes());
            }
        }
        self.hash = hash.finalize().into();
    }

    fn update(&mut self, name: String, size: Option<u64>) {
        let idx = self.assets.binary_search_by(|(n, _)| n.cmp(&name));
        match (idx, size) {
            (Ok(i), Some(size)) => self.assets[i].1 = size,
            (Err(i), Some(size)) => self.assets.insert(i, (name, size)),
            (Ok(i), None) => {
                self.assets.remove(i);
            }
            (Err(_), None) => {}
        }
    }
}

#[derive(Clone)]
pub(super) struct Catalog {
    parts: Vec<Arc<Part>>,
    root: Hash,
    count: usize,
    bytes: u64,
}

impl Catalog {
    fn new(list: Listing) -> Self {
        let mut parts: Vec<Part> = vec![Part::default(); PARTS];
        for row in list.assets {
            parts[number(&row.0)].assets.push(row);
        }
        for row in list.inlays {
            parts[number(&row.0)].inlays.push(row);
        }
        let parts = parts
            .into_iter()
            .map(|mut part| {
                part.finish();
                Arc::new(part)
            })
            .collect();
        let mut me = Self {
            parts,
            root: [0; 32],
            count: 0,
            bytes: 0,
        };
        me.refresh_root();
        me
    }

    fn refresh_root(&mut self) {
        let mut hash = Sha256::new();
        self.count = 0;
        self.bytes = 0;
        for p in &self.parts {
            hash.update(p.hash);
            self.count += p.assets.len() + p.inlays.len();
            self.bytes = self.bytes.saturating_add(p.bytes);
        }
        self.root = hash.finalize().into();
    }

    fn edit(&mut self, assets: Vec<(String, Option<u64>)>, inlays: Option<Vec<(String, u64)>>) {
        let mut changed = [false; PARTS];
        for (key, size) in assets {
            if !blobs::is_asset_key(&key) {
                continue;
            }
            let i = number(&key);
            Arc::make_mut(&mut self.parts[i]).update(key, size);
            changed[i] = true;
        }
        if let Some(rows) = inlays {
            for (i, p) in self.parts.iter_mut().enumerate() {
                if !p.inlays.is_empty() {
                    Arc::make_mut(p).inlays.clear();
                    changed[i] = true;
                }
            }
            for row in rows {
                let i = number(&row.0);
                Arc::make_mut(&mut self.parts[i]).inlays.push(row);
                changed[i] = true;
            }
        }
        for (part, dirty) in self.parts.iter_mut().zip(changed) {
            if dirty {
                Arc::make_mut(part).finish();
            }
        }
        self.refresh_root();
    }

    fn listing(&self, indices: impl Iterator<Item = usize>) -> Listing {
        let mut out = empty();
        for i in indices {
            out.assets.extend_from_slice(&self.parts[i].assets);
            out.inlays.extend_from_slice(&self.parts[i].inlays);
        }
        out
    }

    pub(super) fn all(&self) -> Listing {
        self.listing(0..PARTS)
    }

    fn hashes(&self) -> Vec<u8> {
        self.parts.iter().flat_map(|p| p.hash).collect()
    }

    pub(super) fn response(&self, request: Option<&str>) -> Result<Value, SyncError> {
        let Some(cursor) = request else {
            return Ok(self.listing(0..PARTS).to_value());
        };
        if let Some(root) = cursor.strip_prefix("v1:") {
            if root == hex::encode(self.root) {
                return Ok(jsobj! {"same" => root, "repairsEmpty" => true});
            }
            if self.count <= SMALL {
                return Ok(self.listing(0..PARTS).to_value());
            }
            return Ok(
                jsobj! {"parts" => Value::Bin(self.hashes().into()), "repairsEmpty" => true},
            );
        }
        let Some(page) = cursor.strip_prefix("p1:") else {
            return Err(invalid());
        };
        let mut indices = Vec::with_capacity(PAGE_PARTS);
        for piece in page.split(',') {
            let n = piece.parse::<usize>().map_err(|_| invalid())?;
            if n >= PARTS
                || indices.len() == PAGE_PARTS
                || indices.last().is_some_and(|prev| *prev >= n)
            {
                return Err(invalid());
            }
            indices.push(n);
        }
        let mut reply = self.listing(indices.into_iter()).to_value();
        reply.set("page", Value::from(page));
        Ok(reply)
    }

    pub(super) fn request(&self) -> String {
        format!("v1:{}", hex::encode(self.root))
    }

    /// Old versions and intermediaries that strip the request header return
    /// an ordinary complete listing. An unrecognized response is never empty.
    pub(super) fn compare(&self, value: Value) -> Result<Comparison, SyncError> {
        if let Some(root) = value.get("same").as_str() {
            if root != hex::encode(self.root) {
                return Err(invalid());
            }
            return Ok(Comparison::Done(empty(), empty()));
        }
        if let Value::Bin(hashes) = value.get("parts") {
            if hashes.len() != PARTS * 32 {
                return Err(invalid());
            }
            let indices: Vec<usize> = hashes
                .chunks_exact(32)
                .enumerate()
                .filter_map(|(i, digest)| (digest != self.parts[i].hash).then_some(i))
                .collect();
            if indices.is_empty() {
                return Ok(Comparison::Done(empty(), empty()));
            }
            return Ok(Comparison::Pages(Pages {
                indices,
                hashes: hashes.clone(),
                here: empty(),
                there: empty(),
                pos: 0,
            }));
        }
        if value.has("page") {
            return Err(invalid());
        }
        let there = Listing::from_value(&value)?;
        Ok(Comparison::Done(self.listing(0..PARTS), there))
    }
}

fn empty() -> Listing {
    Listing {
        repairs_empty: true,
        ..Default::default()
    }
}

fn invalid() -> SyncError {
    SyncError::new("Invalid sync file manifest")
}

pub(super) enum Comparison {
    Done(Listing, Listing),
    Pages(Pages),
}

pub(super) struct Pages {
    indices: Vec<usize>,
    hashes: bytes::Bytes,
    here: Listing,
    there: Listing,
    pos: usize,
}

impl Pages {
    fn current(&self) -> &[usize] {
        &self.indices[self.pos..(self.pos + PAGE_PARTS).min(self.indices.len())]
    }

    pub(super) fn request(&self) -> String {
        format!(
            "p1:{}",
            self.current()
                .iter()
                .map(usize::to_string)
                .collect::<Vec<_>>()
                .join(",")
        )
    }

    pub(super) fn accept(
        mut self,
        catalog: &Catalog,
        value: Value,
    ) -> Result<Comparison, SyncError> {
        if value.get("page").as_str() != Some(&self.request()[3..])
            || value.get("repairsEmpty").as_bool() != Some(true)
        {
            return Err(invalid());
        }
        let rows = Listing::from_value(&value)?;
        let page = self.current().to_vec();
        let indices = &page;
        let mut parts = vec![Part::default(); indices.len()];
        for row in rows.assets {
            let i = indices
                .binary_search(&number(&row.0))
                .map_err(|_| invalid())?;
            parts[i].assets.push(row);
        }
        for row in rows.inlays {
            let i = indices
                .binary_search(&number(&row.0))
                .map_err(|_| invalid())?;
            parts[i].inlays.push(row);
        }
        for (mut p, i) in parts.into_iter().zip(indices.iter().copied()) {
            p.finish();
            if p.hash != self.hashes[i * 32..(i + 1) * 32] {
                return Err(SyncError::coded(
                    "File list changed while comparing",
                    "SYNC_CATALOG_CHANGED",
                ));
            }
            self.here.assets.extend_from_slice(&catalog.parts[i].assets);
            self.here.inlays.extend_from_slice(&catalog.parts[i].inlays);
            self.there.assets.append(&mut p.assets);
            self.there.inlays.append(&mut p.inlays);
        }
        self.pos += indices.len();
        if self.pos == self.indices.len() {
            Ok(Comparison::Done(self.here, self.there))
        } else {
            Ok(Comparison::Pages(self))
        }
    }
}

#[derive(Default)]
pub(super) struct Cache {
    snapshot: Option<(revisions::Revision, Inlays, Arc<Catalog>)>,
    // Keep the small external-edit check when memory pressure or an
    // offline interval releases the full manifest.
    inlay_check: Option<(Inlays, Hash)>,
}

fn inlay_signature(rows: &[(String, u64)]) -> Hash {
    let mut sha = Sha256::new();
    for (name, size) in rows {
        sha.update((name.len() as u64).to_le_bytes());
        sha.update(name.as_bytes());
        sha.update(size.to_le_bytes());
    }
    sha.finalize().into()
}

impl Cache {
    pub(super) fn evict(&mut self) {
        self.snapshot = None;
    }

    fn load(&mut self, kv: &Kv, store: &InlayStore) -> Result<Arc<Catalog>, SyncError> {
        let files = revisions::Revisions::get(kv)
            .map_err(|e| SyncError::new(e.to_string()))?
            .files;
        let stamp = Inlays::stamp(store);
        let next = if let Some((old, inlays, catalog)) = &self.snapshot {
            if *old == files && *inlays == stamp {
                return Ok(catalog.clone());
            }
            let edits = old
                .file_edits(files, kv)
                .map_err(|e| SyncError::new(e.to_string()))?;
            if let Some(edits) = edits {
                let rows = if inlays == &stamp {
                    None
                } else {
                    let rows = store.list_raw().map_err(|e| SyncError::new(e.to_string()))?;
                    self.inlay_check = Some((stamp.clone(), inlay_signature(&rows)));
                    Some(rows)
                };
                let mut next = catalog.as_ref().clone();
                next.edit(edits, rows);
                Some(next)
            } else {
                None
            }
        } else {
            None
        };
        let next = Arc::new(match next {
            Some(next) => next,
            None => {
                // One separate read snapshot in storage order. A cold
                // 100k-file library must not block logins, saves or watches.
                let assets = read_assets(kv).map_err(|e| SyncError::new(e.to_string()))?;
                let inlays = store
                    .list_raw()
                    .map_err(|e| SyncError::new(e.to_string()))?;
                self.inlay_check = Some((stamp.clone(), inlay_signature(&inlays)));
                Catalog::new(Listing {
                    repairs_empty: true,
                    assets,
                    inlays,
                })
            }
        });
        // The comparison is for the version sampled before the read. If a
        // writer raced it, the next listing must apply its delta or rebuild.
        self.snapshot = Some((files, stamp, next.clone()));
        Ok(next)
    }
}

/// The SQL can skip overflow pages for ordinary BLOB lengths. Walking the
/// table once avoids a random table lookup for each randomly named asset.
fn read_assets(kv: &Kv) -> KvResult<Vec<(String, u64)>> {
    fn scan(c: &Connection) -> KvResult<Vec<(String, u64)>> {
        let mut stmt = c.prepare(
            "SELECT key, CASE WHEN typeof(value) = 'blob' AND length(value) = 13 AND value = ?
             THEN coalesce((SELECT sum(length(c.data)) FROM manifest_chunks m
                JOIN chunks c ON c.hash = m.hash WHERE m.manifest_key = kv.key), length(value))
             WHEN typeof(value) = 'text' THEN length(CAST(value AS BLOB))
             ELSE length(value) END FROM kv NOT INDEXED
             WHERE key GLOB 'assets/?*' OR key GLOB 'inlay_meta/?*' OR key GLOB 'coldstorage/?*'",
        )?;
        let rows = stmt.query_map([CHUNK_MARKER], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect()
    }
    if kv.path() == std::path::Path::new(":memory:") {
        return scan(&kv.lock());
    }
    let conn = Connection::open_with_flags(
        kv.path(),
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.busy_timeout(Duration::from_secs(5))?;
    conn.pragma_update(None, "cache_size", -4096)?;
    conn.pragma_update(None, "mmap_size", 0)?;
    scan(&conn)
}

impl Sync {
    pub(super) fn file_catalog(&self) -> Result<Arc<Catalog>, SyncError> {
        let cache = self.vol.lock_or_recover().file_catalog.clone();
        let store = InlayStore::new(&self.state.cfg.save_dir());
        let catalog = cache.lock_or_recover().load(self.kv(), &store)?;
        // This is the local inventory. Never add it to the bytes to transfer:
        // most of these files may already be present on the other device.
        if self.vol.lock_or_recover().activity.inventory(catalog.count, catalog.bytes) {
            self.notify_activity();
        }
        Ok(catalog)
    }

    /// Revisions already include a random connection ID, SQLite data_version
    /// and transaction-local file serial. Never read 100k assets from /version.
    pub(super) fn blob_version(&self, files: revisions::Revision) -> String {
        let store = InlayStore::new(&self.state.cfg.save_dir());
        let stamp = Inlays::stamp(&store);
        if stamp.directory != 0 {
            self.audit_inlays_later(store, stamp.clone());
        }
        format!("r2.{files}.{:x}.{:x}", stamp.generation, stamp.directory)
    }

    fn audit_inlays_later(&self, store: InlayStore, stamp: Inlays) {
        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let cache = {
            let mut vol = self.vol.lock_or_recover();
            let now = Instant::now();
            if vol.inlay_audit.is_none() {
                vol.inlay_audit = Some(now);
            }
            if vol
                .inlay_audit
                .is_some_and(|at| at.elapsed() < Duration::from_secs(30))
            {
                return;
            }
            vol.inlay_audit = Some(now);
            vol.file_catalog.clone()
        };
        let weak = self.weak.lock_or_recover().clone();
        handle.spawn_blocking(move || {
            let current = cache.lock_or_recover().inlay_check.clone();
            let Some((seen, digest)) = current else {
                return;
            };
            if stamp != seen {
                return;
            }
            let Ok(rows) = store.list_raw() else {
                return;
            };
            if digest == inlay_signature(&rows) {
                return;
            }
            if Inlays::stamp(&store) == stamp {
                InlayStore::bump_generation();
                if let Some(s) = weak.upgrade() {
                    s.notify_peers();
                    s.pass_wake.notify_one();
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kv::raw;

    fn sample(n: u32) -> Listing {
        Listing {
            assets: (0..n)
                .map(|i| (format!("assets/{i}.webp"), i as u64))
                .collect(),
            inlays: vec![("첫 파일.webp".into(), 975), ("첫 파일.json".into(), 0)],
            repairs_empty: true,
        }
    }

    fn roundtrip(c: &Catalog, other: &Catalog) -> (Listing, Listing, usize) {
        let first = other.response(Some(&c.request())).unwrap();
        let wire = bytes::Bytes::from(crate::risusave::pack(&first));
        let mut state = c
            .compare(crate::risusave::unpack(&wire, false).unwrap())
            .unwrap();
        let mut n = 0;
        loop {
            match state {
                Comparison::Done(a, b) => return (a, b, n),
                Comparison::Pages(p) => {
                    n += 1;
                    let body = other.response(Some(&p.request())).unwrap();
                    state = p.accept(c, body).unwrap();
                }
            }
        }
    }

    #[test]
    fn compare_only_the_changed_parts_of_106780_assets() {
        let here = Catalog::new(sample(106780));
        let mut there = here.clone();
        let (a, b, requests) = roundtrip(&here, &there);
        assert_eq!((a.assets.len(), b.assets.len(), requests), (0, 0, 0));
        there.edit(
            vec![
                ("assets/added".into(), Some(50)),
                ("assets/3.webp".into(), None),
            ],
            None,
        );
        let (a, b, requests) = roundtrip(&here, &there);
        assert_eq!(requests, 1);
        assert!(a.assets.len() < 400 && b.assets.len() < 400);
        assert!(a.assets.contains(&("assets/3.webp".into(), 3)));
        assert!(b.assets.contains(&("assets/added".into(), 50)));
        let mut reversed = sample(106780);
        reversed.assets.reverse();
        assert_eq!(here.root, Catalog::new(reversed).root);
    }

    #[test]
    fn changed_or_incomplete_pages_cannot_be_acknowledged() {
        let here = Catalog::new(empty());
        let there = Catalog::new(sample(3200));
        let (a, b, pages) = roundtrip(&here, &there);
        assert!(pages > 1 && a.assets.is_empty());
        assert_eq!((b.assets.len(), b.inlays.len()), (3200, 2));
        let begin = || match here
            .compare(there.response(Some(&here.request())).unwrap())
            .unwrap()
        {
            Comparison::Pages(p) => p,
            _ => panic!("missing pages"),
        };
        let p = begin();
        let mut reply = there.response(Some(&p.request())).unwrap();
        reply.set("assets", Value::new_arr());
        let result = p.accept(&here, reply);
        assert_eq!(
            result.err().unwrap().code.as_deref(),
            Some("SYNC_CATALOG_CHANGED")
        );
        assert!(begin()
            .accept(&here, there.response(None).unwrap())
            .is_err());
        assert!(there.response(Some("p1:1,1")).is_err());
        assert!(there.response(Some("p1:1024")).is_err());
        assert!(here.compare(jsobj! {"same" => "not-the-same"}).is_err());
        assert!(here
            .compare(jsobj! {"parts" => Value::Bin(bytes::Bytes::from_static(b"short"))})
            .is_err());
        assert_eq!(
            Listing::from_value(&there.response(None).unwrap())
                .unwrap()
                .assets
                .len(),
            3200
        );
    }

    #[test]
    fn unicode_metadata_keeps_byte_lengths_after_temp_reset_and_after_edits() {
        let kv = Kv::open_in_memory(1024).unwrap();
        let key = "inlay_meta/test";
        let text = r#"{"name":"한글🎨"}"#.as_bytes();
        kv.set_text(key, text).unwrap();
        let store = InlayStore::new(&std::env::temp_dir().join(format!("rp-unicode-{}", crate::auth::random_hex(8))));
        let mut cache = Cache::default();
        let full = cache.load(&kv, &store).unwrap();
        assert_eq!(full.parts[number(key)].assets[0].1, text.len() as u64);
        let before = revisions::Revisions::get(&kv).unwrap().files;
        let more = r#"{"name":"안녕하세요🎉"}"#.as_bytes();
        kv.set_text(key, more).unwrap();
        let after = revisions::Revisions::get(&kv).unwrap().files;
        assert_eq!(before.file_edits(after, &kv).unwrap(), Some(vec![(key.into(), Some(more.len() as u64))]));
        kv.lock().execute_batch("PRAGMA temp_store = FILE; PRAGMA temp_store = MEMORY;").unwrap();
        assert!(before.file_edits(after, &kv).unwrap().is_none());
        let reloaded = cache.load(&kv, &store).unwrap();
        assert_eq!(reloaded.parts[number(key)].assets[0].1, more.len() as u64);
        let audit = cache.inlay_check.clone();
        cache.evict();
        assert!(cache.snapshot.is_none());
        assert_eq!(cache.inlay_check, audit);
        assert_eq!(reloaded.root, cache.load(&kv, &store).unwrap().root);
    }

    #[test]
    fn incremental_refresh_matches_legacy_listing_after_repair_delete_rename_and_rollback() {
        let kv = Kv::open_in_memory(1024).unwrap();
        let dir = std::env::temp_dir().join(format!("rp-catalog-{}", crate::auth::random_hex(8)));
        let store = InlayStore::new(&dir);
        let mut cache = Cache::default();
        let digest = || {
            let rows = crate::assets::list_sync_blobs(&kv)
                .unwrap()
                .into_iter()
                .map(|(k, n)| (k, n as u64))
                .collect();
            Catalog::new(Listing {
                assets: rows,
                ..empty()
            })
            .root
        };
        kv.set("assets/empty", b"").unwrap();
        kv.set("assets/literal", CHUNK_MARKER).unwrap();
        kv.set("inlay_meta/1", b"metadata").unwrap();
        kv.set("coldstorage/1", b"cold").unwrap();
        kv.set("unrelated", b"ignored").unwrap();
        let first = cache.load(&kv, &store).unwrap();
        assert_eq!(first.root, digest());
        let rev = revisions::Revisions::get(&kv).unwrap().files;
        let failed: KvResult<()> = kv.tx(|c| {
            raw::set(c, "assets/rollback", b"never committed", 0)?;
            Err(rusqlite::Error::InvalidQuery)
        });
        assert!(failed.is_err());
        // Inlay generation is shared with concurrent tests. Check the
        // rolled-back SQLite sequence and actual content, not Arc identity.
        assert_eq!(revisions::Revisions::get(&kv).unwrap().files, rev);
        assert_eq!(cache.load(&kv, &store).unwrap().root, first.root);
        assert!(crate::assets::write_if_missing(&kv, "assets/empty", b"restored").unwrap());
        kv.del("coldstorage/1").unwrap();
        kv.lock()
            .execute(
                "UPDATE kv SET key='assets/renamed' WHERE key='inlay_meta/1'",
                [],
            )
            .unwrap();
        kv.tx(|c| raw::set_chunked(c, "assets/chunk", &vec![7; 280_000], 1024))
            .unwrap();
        let next = revisions::Revisions::get(&kv).unwrap().files;
        let changes = rev.file_edits(next, &kv).unwrap().unwrap();
        assert_eq!(changes.len(), 5);
        assert!(changes.contains(&("assets/chunk".to_owned(), Some(280_000))));
        assert_eq!(cache.load(&kv, &store).unwrap().root, digest());
        kv.lock()
            .execute("DELETE FROM temp.sync_file_ring", [])
            .unwrap();
        assert!(rev.file_edits(next, &kv).unwrap().is_none());
        let rows: Vec<_> = (0..5000)
            .map(|i| (format!("assets/many-{i}"), vec![3]))
            .collect();
        kv.set_many(&rows).unwrap();
        let total: i64 = kv
            .lock()
            .query_row("SELECT count(*) FROM temp.sync_file_ring", [], |r| r.get(0))
            .unwrap();
        assert_eq!(total, 4096);
        assert!(next
            .file_edits(revisions::Revisions::get(&kv).unwrap().files, &kv)
            .unwrap()
            .is_none());
        assert_eq!(cache.load(&kv, &store).unwrap().root, digest());
    }

    #[test]
    fn full_snapshot_uses_logical_lengths_and_detects_external_writes() {
        let dir = std::env::temp_dir().join(format!("rp-catalog-{}", crate::auth::random_hex(8)));
        let store = InlayStore::new(&dir);
        let mut cache = Cache::default();
        {
            let kv = Kv::open(&dir, 1024).unwrap();
            kv.set("assets/literal", CHUNK_MARKER).unwrap();
            kv.tx(|c| raw::set_chunked(c, "assets/chunk", &vec![7; 512_000], 1024))
                .unwrap();
            let first = cache.load(&kv, &store).unwrap();
            assert_eq!(first.count, 2);
            assert_eq!(first.bytes, 512_013);
            assert!(first
                .all()
                .assets
                .contains(&("assets/chunk".into(), 512_000)));
            assert!(first.all().assets.contains(&("assets/literal".into(), 13)));
            let other = Connection::open(kv.path()).unwrap();
            other
                .execute(
                    "INSERT INTO kv(key,value) VALUES('assets/from-external',zeroblob(140))",
                    [],
                )
                .unwrap();
            assert_eq!(cache.load(&kv, &store).unwrap().count, 3);
            store.ensure_dir().unwrap();
            std::fs::write(store.dir().join("test.webp"), b"image").unwrap();
            assert_eq!(cache.load(&kv, &store).unwrap().count, 4);
            assert_eq!(cache.load(&kv, &store).unwrap().bytes, 512_158);
            kv.set("assets/literal", b"new").unwrap();
            assert_eq!(cache.load(&kv, &store).unwrap().bytes, 512_148);
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
