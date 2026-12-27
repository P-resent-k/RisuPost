use super::*;
use sha2::{Digest, Sha256};

const MIB: usize = 1024 * 1024;
const BLOCK: usize = 2 * MIB;
const CDC: &[usize] = &[12 * 1024, 28 * 1024, 15 * 1024, 22 * 1024, 23 * 1024];

struct TestDb {
    dir: PathBuf,
    _test: std::sync::MutexGuard<'static, ()>,
}

impl TestDb {
    fn new() -> Self {
        // A trim drops the whole index, including any other active fixture.
        static SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let guard = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        let dir = std::env::temp_dir().join(format!("risupost-range-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        Self { dir, _test: guard }
    }

    fn open(&self) -> Kv {
        let kv = Kv::open(&self.dir, 1024).unwrap();
        // Stand in for server_sync::revisions without starting a server.
        kv.lock().execute_batch("CREATE TEMP TABLE sync_clocks AS SELECT random() AS instance").unwrap();
        kv
    }
}

impl Drop for TestDb {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

// Build a valid deduplicated manifest. Only one period is materialized on
// disk, even when the logical file and its offsets span multiple GiB.
fn manifest(kv: &Kv, key: &str, sizes: &[usize], min_bytes: u64, seed: u8) -> (u64, Vec<u8>) {
    let mut pattern = Vec::new();
    let mut hashes = Vec::new();
    kv.tx(|c| {
        c.execute("DELETE FROM manifest_chunks WHERE manifest_key = ?", [key])?;
        for (i, &n) in sizes.iter().enumerate() {
            let data = vec![seed.wrapping_add(i as u8); n];
            let hash = hex::encode(Sha256::digest(&data));
            c.execute("INSERT OR IGNORE INTO chunks(hash, data) VALUES (?, ?)", params![hash, data])?;
            hashes.push(hash);
            pattern.extend(data);
        }
        let mut add = c.prepare("INSERT INTO manifest_chunks(manifest_key, seq, hash) VALUES (?, ?, ?)")?;
        let count = min_bytes.div_ceil(pattern.len() as u64) * sizes.len() as u64;
        for seq in 0..count {
            add.execute(params![key, seq, hashes[seq as usize % hashes.len()]])?;
        }
        c.execute("INSERT OR REPLACE INTO kv(key, value, updated_at) VALUES (?, ?, 10)", params![key, crate::kv::CHUNK_MARKER])?;
        Ok(())
    }).unwrap();
    (min_bytes.div_ceil(pattern.len() as u64) * pattern.len() as u64, pattern)
}

fn verify_pattern(bytes: &[u8], pattern: &[u8], offset: u64) {
    let mut start = (offset % pattern.len() as u64) as usize;
    let mut checked = 0;
    while checked < bytes.len() {
        let n = (pattern.len() - start).min(bytes.len() - checked);
        assert!(bytes[checked..checked + n] == pattern[start..start + n], "wrong bytes at {}", offset + checked as u64);
        checked += n;
        start = 0;
    }
}

#[test]
fn indexed_ranges_use_current_manifest_even_after_same_size_replacement_and_damage() {
    let root = TestDb::new();
    let kv = root.open();
    let key = "assets/swapped.dat";
    let (size, original) = manifest(&kv, key, CDC, 6 * MIB as u64, 11);
    let stamp = range_index::stamp(&kv).unwrap();
    let (meta, _) = hash_sync_blob(&kv, key).unwrap().unwrap();
    let offset = size - BLOCK as u64 - 53;
    let index = range_index::get(&stamp, key).unwrap();
    let mut reordered = Vec::new();
    reordered.extend_from_slice(&original[original.len() - CDC[4]..]);
    reordered.extend_from_slice(&original[CDC[0]..original.len() - CDC[4]]);
    reordered.extend_from_slice(&original[..CDC[0]]);
    let swap = "UPDATE manifest_chunks SET hash = CASE seq % 5 WHEN 0 THEN ?1 ELSE ?2 END
                WHERE manifest_key = ?3 AND seq % 5 IN (0, 4)";
    let a = hex::encode(Sha256::digest(&original[..CDC[0]]));
    let b = hex::encode(Sha256::digest(&original[original.len() - CDC[4]..]));
    with_read_snapshot(&kv, |c| {
        let (window, base) = index.window(c, key, offset, BLOCK)?.unwrap();
        assert!(base > 0 && window.chunks.len() < 180);
        // Change the lengths before the requested window, preserving the
        // KV rowid, timestamp, total file size and number of chunks.
        std::thread::scope(|scope| {
            scope.spawn(|| kv.lock().execute(swap, params![b, a, key]).unwrap()).join().unwrap()
        });
        let (_, old) = read_window(c, key, window, base, offset, BLOCK)?.unwrap();
        verify_pattern(&old, &original, offset);
        Ok(())
    }).unwrap();
    assert_ne!(range_index::stamp(&kv).unwrap(), stamp);
    let (current, bytes) = read_sync_range(&kv, key, offset, BLOCK).unwrap().unwrap();
    assert_eq!(current, meta);
    verify_pattern(&bytes, &reordered, offset);
    let after = range_index::stamp(&kv).unwrap();
    let external = rusqlite::Connection::open(kv.path()).unwrap();
    external.execute(swap, params![a, b, key]).unwrap();
    assert_ne!(range_index::stamp(&kv).unwrap(), after);
    verify_pattern(&read_sync_range(&kv, key, offset, BLOCK).unwrap().unwrap().1, &original, offset);
    // Race the public API with writes. Both snapshots have identical KV metadata.
    let expected = |bytes: &[u8]| bytes.iter().copied().cycle()
        .skip((offset % bytes.len() as u64) as usize).take(128 * 1024).collect::<Vec<_>>();
    let versions = [expected(&original), expected(&reordered)];
    assert_ne!(versions[0], versions[1]);
    for i in 0..8 {
        let barrier = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            let writer = scope.spawn(|| {
                let (x, y) = if i % 2 == 0 { (&b, &a) } else { (&a, &b) };
                barrier.wait();
                kv.lock().execute(swap, params![x, y, key]).unwrap();
            });
            barrier.wait();
            let (_, bytes) = read_sync_range(&kv, key, offset, versions[0].len()).unwrap().unwrap();
            assert!(versions.contains(&bytes), "mixed content on pass {i}");
            writer.join().unwrap();
        });
        let (_, current) = read_sync_range(&kv, key, offset, versions[0].len()).unwrap().unwrap();
        assert!(current == versions[1 - i % 2]);
    }
    // A hole outside the requested range must invalidate the entire index.
    external.execute("DELETE FROM manifest_chunks WHERE manifest_key = ? AND seq = 3", [key]).unwrap();
    assert!(read_sync_range(&kv, key, offset, BLOCK).unwrap().is_none());
    assert!(hash_sync_blob(&kv, key).unwrap().is_none());
}

#[test]
fn ranges_cross_four_gib_and_survive_trim_temp_reset_and_reopening_the_same_path() {
    let root = TestDb::new();
    let kv = root.open();
    let key = "assets/big.dat";
    let boundary = 1u64 << 32;
    let (size, pattern) = manifest(&kv, key, &[BLOCK, BLOCK - 37], boundary + 1, 7);
    for (off, limit) in [(0, BLOCK), (boundary - 999, 2000), (size - 7, 200), (u64::MAX, 1024), (0, 0)] {
        let (meta, bytes) = read_sync_range(&kv, key, off, limit).unwrap().unwrap();
        assert_eq!(meta.len, size);
        assert_eq!(bytes.len() as u64, size.saturating_sub(off).min(limit as u64));
        verify_pattern(&bytes, &pattern, off);
    }
    let first = range_index::stamp(&kv).unwrap();
    assert!(range_index::get(&first, key).is_some());
    range_index::release();
    assert!(range_index::get(&first, key).is_none());
    assert!(kv.try_shrink_memory());
    let off = boundary - 99;
    verify_pattern(&read_sync_range(&kv, key, off, 150).unwrap().unwrap().1, &pattern, off);
    assert!(range_index::get(&first, key).is_some());
    kv.lock().execute_batch("PRAGMA temp_store = MEMORY; PRAGMA temp_store = FILE").unwrap();
    assert!(range_index::stamp(&kv).is_none());
    verify_pattern(&read_sync_range(&kv, key, off, 150).unwrap().unwrap().1, &pattern, off);
    let path = kv.path().to_path_buf();
    drop(kv);
    // No cached reader or transaction may keep the original DB open.
    std::fs::rename(path, root.dir.join("before-restart.db")).unwrap();
    let kv = root.open();
    let (new_size, new_pattern) = manifest(&kv, key, &[BLOCK - 37, BLOCK], boundary + 1, 92);
    assert_eq!(new_size, size);
    assert_ne!(range_index::stamp(&kv).unwrap(), first);
    verify_pattern(&read_sync_range(&kv, key, off, 150).unwrap().unwrap().1, &new_pattern, off);
}

#[test]
fn plain_range_does_not_cache_bytes_and_rechecks_rewrites_and_deletes() {
    let root = TestDb::new();
    let kv = root.open();
    let key = "assets/plain.dat";
    kv.set(key, &vec![0xa1; 3 * MIB]).unwrap();
    let off = BLOCK as u64 - 13;
    let (original, bytes) = read_sync_range(&kv, key, off, 4096).unwrap().unwrap();
    assert_eq!(bytes, [0xa1; 4096]);
    let stamp = range_index::stamp(&kv).unwrap();
    // Repeated peer authorization and status reads don't invalidate the index.
    for _ in 0..6 {
        kv.get("sync/meta/tokens").unwrap();
        assert_eq!(range_index::stamp(&kv).unwrap(), stamp);
    }
    kv.lock().execute("UPDATE kv SET value = ? WHERE key = ?", params![vec![0xb2u8; 3 * MIB], key]).unwrap();
    let (current, bytes) = read_sync_range(&kv, key, off, 4096).unwrap().unwrap();
    assert_eq!(current, original);
    assert_eq!(bytes, [0xb2; 4096]);
    kv.del(key).unwrap();
    assert!(read_sync_range(&kv, key, off, 100).unwrap().is_none());
}

#[test]
fn measure_segment_reads() {
    if std::env::var_os("RISUPOST_TEST_ASSET_RANGE_BENCH").is_none() { return; }
    let root = TestDb::new();
    let kv = root.open();
    let plain = "assets/plain.dat";
    kv.lock().execute("INSERT INTO kv(key, value) VALUES (?, zeroblob(?))", params![plain, 128 * MIB]).unwrap();
    for (key, size, sizes) in [
        (plain, 128 * MIB, &[][..]),
        ("assets/small.dat", 128 * MIB, CDC),
        ("assets/fixed.dat", 2048 * MIB, &[BLOCK][..]),
        ("assets/variable.dat", 2048 * MIB, CDC),
    ] {
        let (size, pattern) = if sizes.is_empty() {
            (size as u64, vec![0u8; BLOCK])
        } else {
            manifest(&kv, key, sizes, size as u64, 17)
        };
        let mut times = Vec::new();
        for i in 0..17u64 {
            let off = i * (size - BLOCK as u64) / 16;
            let started = std::time::Instant::now();
            let (meta, bytes) = read_sync_range(&kv, key, off, BLOCK).unwrap().unwrap();
            times.push(started.elapsed().as_micros());
            assert_eq!(meta.len, size);
            assert_eq!(bytes.len(), BLOCK);
            verify_pattern(&bytes, &pattern, off);
        }
        eprintln!("range: {key} size={size} first={}us next16={}us tail={}us",
            times[0], times[1..].iter().sum::<u128>(), times[16]);
        if key == "assets/variable.dat" {
            let started = std::time::Instant::now();
            let mut offset = 0;
            while offset < size {
                let (meta, bytes) = read_sync_range(&kv, key, offset, BLOCK).unwrap().unwrap();
                assert_eq!(meta.len, size);
                assert_eq!(bytes.len() as u64, (size - offset).min(BLOCK as u64));
                verify_pattern(&bytes, &pattern, offset);
                offset += bytes.len() as u64;
            }
            eprintln!("range: {key} verified {offset} sequential bytes in {:?}", started.elapsed());
        }
    }
}
