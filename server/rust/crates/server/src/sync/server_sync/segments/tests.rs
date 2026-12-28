use super::*;
use crate::sync::blobs::{Kind, Listing, SegmentOutcome, SegmentSide};
use axum::body::Body as AxumBody;
use axum::http::StatusCode;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use super::super::test_peers::{new_node, pair_nodes, spawn_peer_server};

fn pattern_bytes(len: usize, seed: u8) -> Vec<u8> {
    let mut out = vec![0u8; len];
    let mut x: u32 = 0x1234_5678 ^ (seed as u32).wrapping_mul(0x9E37_79B9);
    for b in &mut out {
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        *b = (x & 0xff) as u8;
    }
    out
}

fn sha256_bytes(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}

#[test]
fn concurrent_slot_users_and_recent_multichunk_uploads_survive_pruning() {
    let root = std::env::temp_dir().join(format!("rp-prune-{}", uuid::Uuid::new_v4()));
    let cfg = staging::StagingConfig { ttl_ms: 600_000, max_slots: 3, max_idle_bytes: 100 };
    let store = StagingStore::with_config(&root, cfg);
    let name = "assets/large.bin";
    let id = StagingStore::slot_id(Direction::Push, "a", Kind::Assets, name);
    let other = StagingStore::slot_id(Direction::Pull, "b", Kind::Assets, name);
    let data = pattern_bytes(400, 42);
    let hash = sha256_bytes(&data);
    let writer = store.acquire_slot(&id);
    let waiting = store.acquire_slot(&id);
    {
        let _lock = writer.lock();
        store.write_chunk(&id, "a", Kind::Assets, name, 400, &hash, 0, &data[..200], 100).unwrap();
    }
    drop(writer);
    store.prune_idle(&other, 700_000);
    assert!(store.part_path(&id).exists(), "a second guard still owns the slot");
    drop(waiting);
    store.prune_idle(&other, 1200);
    assert!(store.part_path(&id).exists(), "between requests a recent upload is still active");
    store.prune_idle(&other, 95_000);
    assert!(!store.part_path(&id).exists(), "expired uploads count against the idle limit");
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn enforcing_idle_byte_budget_preserves_a_large_upload_between_requests() {
    let root = std::env::temp_dir().join(format!("rp-prune-{}", uuid::Uuid::new_v4()));
    let cfg = staging::StagingConfig { ttl_ms: 600_000, max_slots: 4, max_idle_bytes: 100 };
    let store = StagingStore::with_config(&root, cfg);
    let name = "assets/test.bin";
    let slot = |peer| StagingStore::slot_id(Direction::Push, peer, Kind::Assets, name);
    for (peer, size, n, at) in [("live", 400, 200, 1000), ("old", 80, 80, 1500), ("new", 80, 80, 1800)] {
        let data = pattern_bytes(size, 13);
        store.write_chunk(&slot(peer), peer, Kind::Assets, name, size as u64, &sha256_bytes(&data), 0, &data[..n], at).unwrap();
    }
    store.prune_idle(&slot("keep"), 2000);
    assert_eq!(std::fs::metadata(store.part_path(&slot("live"))).unwrap().len(), 200);
    assert!(!store.part_path(&slot("old")).exists());
    assert!(store.part_path(&slot("new")).exists());
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn staging_store_isolation_resume_duplicates_and_bounded_space() {
    let dir = std::env::temp_dir().join(format!("rp-staging-unit-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let cfg = staging::StagingConfig {
        ttl_ms: 10_000,
        max_slots: 3,
        max_idle_bytes: 2048,
    };
    let store = StagingStore::with_config(&dir, cfg);

    // Slot IDs are strictly 64 hex chars and isolate peer, direction, kind, name.
    let s1 = StagingStore::slot_id(Direction::Push, "../peer-a", Kind::Assets, "assets/../../evil.bin");
    let s2 = StagingStore::slot_id(Direction::Push, "../peer-b", Kind::Assets, "assets/../../evil.bin");
    let s3 = StagingStore::slot_id(Direction::Pull, "../peer-a", Kind::Assets, "assets/../../evil.bin");
    assert!(is_sha256_hex(&s1));
    assert_ne!(s1, s2);
    assert_ne!(s1, s3);

    let data = pattern_bytes(1000, 1);
    let sha = sha256_bytes(&data);
    {
        let g = store.acquire_slot(&s1);
        let _lk = g.lock();
        // Gap offset rejected with expected=0
        assert_eq!(
            store.write_chunk(&s1, "p1", Kind::Assets, "assets/a.bin", 1000, &sha, 400, &data[400..800], 1000).unwrap(),
            ChunkWriteOutcome::OffsetMismatch { expected: 0 }
        );
        // Sequential write 0..400
        assert_eq!(
            store.write_chunk(&s1, "p1", Kind::Assets, "assets/a.bin", 1000, &sha, 0, &data[0..400], 1000).unwrap(),
            ChunkWriteOutcome::Advanced(400)
        );
        // Duplicate chunk 0..400 is idempotent
        assert_eq!(
            store.write_chunk(&s1, "p1", Kind::Assets, "assets/a.bin", 1000, &sha, 0, &data[0..400], 1001).unwrap(),
            ChunkWriteOutcome::Advanced(400)
        );
        // Partial overlap 200..700 verifies overlap and appends 400..700
        assert_eq!(
            store.write_chunk(&s1, "p1", Kind::Assets, "assets/a.bin", 1000, &sha, 200, &data[200..700], 1002).unwrap(),
            ChunkWriteOutcome::Advanced(700)
        );
        // Simulate crash leaving extra unflushed tail bytes in .part
        {
            use std::io::Write;
            let mut f = std::fs::OpenOptions::new().append(true).open(store.part_path(&s1)).unwrap();
            f.write_all(b"dangling-tail").unwrap();
        }
        assert_eq!(
            store.prepare_resume(&s1, "p1", Kind::Assets, "assets/a.bin", 1000, &sha, 1005).unwrap(),
            700
        );
        assert_eq!(std::fs::metadata(store.part_path(&s1)).unwrap().len(), 700);

        // Same-size replacement (different sha256) resets offset to 0
        let other = pattern_bytes(1000, 2);
        let other_sha = sha256_bytes(&other);
        assert_eq!(
            store.prepare_resume(&s1, "p1", Kind::Assets, "assets/a.bin", 1000, &other_sha, 1010).unwrap(),
            0
        );
        assert!(!store.part_path(&s1).exists());

        // Write full `other`, corrupt 1 byte on disk, verify_complete must detect & remove staging
        assert_eq!(
            store.write_chunk(&s1, "p1", Kind::Assets, "assets/a.bin", 1000, &other_sha, 0, &other, 1010).unwrap(),
            ChunkWriteOutcome::Advanced(1000)
        );
        {
            let mut f = std::fs::OpenOptions::new().write(true).open(store.part_path(&s1)).unwrap();
            f.seek(SeekFrom::Start(500)).unwrap();
            std::io::Write::write_all(&mut f, &[other[500] ^ 0xff]).unwrap();
        }
        assert_eq!(
            store.verify_complete(&s1, "p1", Kind::Assets, "assets/a.bin", 1000, &other_sha).unwrap(),
            VerifyOutcome::HashMismatch
        );
        assert!(!store.part_path(&s1).exists());
    }

    // Bounded idle space & TTL & orphan cleanup: create 4 idle slots of 900 bytes each (3600 > 2048).
    for i in 0..4u8 {
        let id = StagingStore::slot_id(Direction::Push, "p", Kind::Assets, &format!("assets/f{i}.bin"));
        let bytes = pattern_bytes(900, 10 + i);
        let h = sha256_bytes(&bytes);
        let g = store.acquire_slot(&id);
        let _lk = g.lock();
        store.write_chunk(&id, "p", Kind::Assets, &format!("assets/f{i}.bin"), 900, &h, 0, &bytes, 2000 + i as u64).unwrap();
    }
    // Create an orphan .part with no meta
    let orphan = StagingStore::slot_id(Direction::Push, "p", Kind::Assets, "assets/orphan.bin");
    std::fs::write(store.part_path(&orphan), b"orphan").unwrap();
    // Prune while keeping a new active slot
    let active_id = StagingStore::slot_id(Direction::Push, "p", Kind::Assets, "assets/active.bin");
    let active_guard = store.acquire_slot(&active_id);
    store.prune_idle(&active_id, 2100);
    drop(active_guard);

    assert!(!store.part_path(&orphan).exists(), "orphan .part should be pruned");
    let remaining_parts: Vec<u64> = std::fs::read_dir(store.root())
        .unwrap()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().ends_with(".part"))
        .map(|e| e.metadata().unwrap().len())
        .collect();
    assert!(remaining_parts.len() <= 2, "max_slots=3 minus 1 reserved => <= 2 idle slots");
    assert!(remaining_parts.iter().sum::<u64>() <= cfg.max_idle_bytes);

    // TTL expiration cleans all remaining idle slots
    store.prune_idle(&active_id, 20_000);
    let after_ttl = std::fs::read_dir(store.root())
        .unwrap()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().ends_with(".part"))
        .count();
    assert_eq!(after_ttl, 0);

    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn version_advertises_blob_segments_capability_only_when_requested() {
    let client = new_node("ver-c");
    let server = new_node("ver-s");
    let (url, srv) = spawn_peer_server(&server).await;
    let token = "tok-version-cap";
    let remote = pair_nodes(&client, &server, &url, token);

    let ans = remote.version(Duration::from_secs(5)).await.unwrap();
    assert!(ans.blob_segments, "new client should see blobSegments capability");

    // Legacy client without x-risu-blob-segments header should not receive the field.
    let legacy_resp = client
        .sync
        .client
        .get(format!("{url}/api/sync/version"))
        .header(TOKEN_HEADER, token)
        .send()
        .await
        .unwrap();
    assert_eq!(legacy_resp.status(), StatusCode::OK);
    let body = crate::jsjson::parse(&legacy_resp.bytes().await.unwrap()).unwrap();
    assert!(!body.has("blobSegments"));

    srv.abort();
    let _ = srv.await;
}

#[tokio::test]
async fn bidirectional_large_asset_and_inlay_over_8mib_sync_and_settle() {
    let a = new_node("bi-a");
    let b = new_node("bi-b");
    let (url_b, srv_b) = spawn_peer_server(&b).await;
    let remote_b = pair_nodes(&a, &b, &url_b, "tok-bi-8mib");

    let big_len = (blobs::MAX_BATCH_BYTES as usize) + 1_234_567; // > 9 MiB
    let big_asset_push = pattern_bytes(big_len, 1);
    let big_asset_pull = pattern_bytes(big_len + 321, 2);
    let big_inlay_push = pattern_bytes(big_len + 111, 3);
    let big_inlay_pull = pattern_bytes(big_len + 222, 4);

    // Seed A (push side) + small file
    a.sync.state.kv.set("assets/push-big.bin", &big_asset_push).unwrap();
    a.sync.state.kv.set("assets/small-a.png", b"small-a").unwrap();
    let inlays_a = crate::inlays::InlayStore::new(&a.sync.state.cfg.save_dir());
    inlays_a.write_raw_if_missing("push-big.webp", &big_inlay_push).unwrap();

    // Seed B (pull side) + small file
    b.sync.state.kv.set("assets/pull-big.bin", &big_asset_pull).unwrap();
    b.sync.state.kv.set("assets/small-b.png", b"small-b").unwrap();
    let inlays_b = crate::inlays::InlayStore::new(&b.sync.state.cfg.save_dir());
    inlays_b.write_raw_if_missing("pull-big.webp", &big_inlay_pull).unwrap();

    let here_ver = a.sync.sync_version();
    let there_ver = b.sync.sync_version();
    let (counts, _) = a
        .sync
        .exchange_files(
            &b.sync.device_id,
            &remote_b,
            files::Versions { here: here_ver, there: there_ver },
            true,
        )
        .await
        .unwrap();

    assert!(!counts.incomplete);
    assert_eq!(counts.pulled, 3);
    assert_eq!(counts.pushed, 3);

    // Verify exact content on both sides and chunked storage for large assets.
    assert_eq!(b.sync.state.kv.get("assets/push-big.bin").unwrap().unwrap(), big_asset_push);
    assert!(b.sync.state.kv.is_chunked_key("assets/push-big.bin").unwrap());
    assert_eq!(a.sync.state.kv.get("assets/pull-big.bin").unwrap().unwrap(), big_asset_pull);
    assert!(a.sync.state.kv.is_chunked_key("assets/pull-big.bin").unwrap());
    assert_eq!(inlays_b.read_raw("push-big.webp").unwrap().unwrap(), big_inlay_push);
    assert_eq!(inlays_a.read_raw("pull-big.webp").unwrap().unwrap(), big_inlay_pull);
    assert_eq!(b.sync.state.kv.get("assets/small-a.png").unwrap().as_deref(), Some(&b"small-a"[..]));
    assert_eq!(a.sync.state.kv.get("assets/small-b.png").unwrap().as_deref(), Some(&b"small-b"[..]));

    // No leftover staging parts on either device.
    for node in [&a, &b] {
        let root = node.sync.state.cfg.save_dir().join(staging::STAGING_DIR_NAME);
        if root.exists() {
            assert_eq!(std::fs::read_dir(&root).unwrap().flatten().count(), 0);
        }
    }

    srv_b.abort();
    let _ = srv_b.await;
}

/// Fault-injecting HTTP proxy on 127.0.0.1 that forwards to a real peer server
/// while recording segment chunk offsets and optionally dropping/corrupting requests.
async fn spawn_fault_proxy(
    target_url: String,
    drop_after_chunks: Arc<AtomicUsize>,
    seen_offsets: Arc<Mutex<Vec<u64>>>,
    corrupt_once: Arc<AtomicBool>,
    truncate_once: Arc<AtomicBool>,
) -> (String, tokio::task::JoinHandle<()>) {
    spawn_limited_proxy(target_url, drop_after_chunks, seen_offsets, corrupt_once, truncate_once, u64::MAX).await
}

async fn spawn_limited_proxy(
    target_url: String,
    drop_after_chunks: Arc<AtomicUsize>,
    seen_offsets: Arc<Mutex<Vec<u64>>>,
    corrupt_once: Arc<AtomicBool>,
    truncate_once: Arc<AtomicBool>,
    limit: u64,
) -> (String, tokio::task::JoinHandle<()>) {
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let app = Router::new().fallback(move |req: Request| {
        let target_url = target_url.clone();
        let client = client.clone();
        let drop_after = drop_after_chunks.clone();
        let seen_offsets = seen_offsets.clone();
        let corrupt_once = corrupt_once.clone();
        let truncate_once = truncate_once.clone();
        async move {
            let method = req.method().clone();
            let path_q = req.uri().path_and_query().map(|p| p.as_str()).unwrap_or("/").to_owned();
            let headers = req.headers().clone();
            let body_bytes = axum::body::to_bytes(req.into_body(), 32 * 1024 * 1024).await.unwrap();

            // Inspect segmented chunk requests to track offsets and inject faults.
            let is_chunk_op = if let Ok(v) = crate::risusave::unpack(&body_bytes, false) {
                let seg = v.get("segment");
                if seg.get("op").as_str() == Some("chunk") {
                    if let Some(off) = parse_u64(seg.get("offset")) {
                        seen_offsets.lock_or_recover().push(off);
                    }
                    let len = match seg.get("data") {
                        Value::Bin(data) => data.len() as u64,
                        _ => parse_u64(seg.get("length")).unwrap(),
                    };
                    if len > limit {
                        return axum::response::Response::builder().status(413).body(AxumBody::empty()).unwrap();
                    }
                    true
                } else {
                    false
                }
            } else {
                false
            };

            if is_chunk_op {
                let rem = drop_after.load(Ordering::SeqCst);
                if rem == 1 {
                    drop_after.store(0, Ordering::SeqCst);
                    // Simulate an abruptly truncated/closed connection.
                    return axum::response::Response::builder()
                        .status(200)
                        .header("content-length", "999999")
                        .body(AxumBody::from(b"cut".as_slice()))
                        .unwrap();
                } else if rem > 1 {
                    drop_after.fetch_sub(1, Ordering::SeqCst);
                }
            }

            let mut fwd = client.request(method, format!("{target_url}{path_q}"));
            for (k, v) in headers.iter() {
                if k != axum::http::header::HOST && k != axum::http::header::CONTENT_LENGTH {
                    fwd = fwd.header(k, v);
                }
            }
            let resp = fwd.body(body_bytes.to_vec()).send().await.unwrap();
            let status = resp.status();
            let resp_headers = resp.headers().clone();
            let mut resp_bytes = resp.bytes().await.unwrap().to_vec();

            if is_chunk_op && truncate_once.swap(false, Ordering::SeqCst) {
                let declared = resp_bytes.len();
                resp_bytes.truncate(declared / 2);
                return axum::response::Response::builder()
                    .status(status)
                    .header("content-type", "application/octet-stream")
                    .header("content-length", declared.to_string())
                    .body(AxumBody::from(resp_bytes))
                    .unwrap();
            }

            if is_chunk_op && corrupt_once.swap(false, Ordering::SeqCst) {
                if let Ok(mut parsed) = crate::risusave::unpack(&Bytes::from(resp_bytes.clone()), false) {
                    if let Value::Bin(b) = parsed.get("data") {
                        let mut tampered = b.to_vec();
                        tampered[0] ^= 0xAA;
                        parsed.set("data", Value::Bin(Bytes::from(tampered)));
                        resp_bytes = crate::risusave::pack(&parsed);
                    }
                }
            }

            let mut builder = axum::response::Response::builder().status(status);
            for (k, v) in resp_headers.iter() {
                if k != axum::http::header::CONTENT_LENGTH && k != axum::http::header::TRANSFER_ENCODING {
                    builder = builder.header(k, v);
                }
            }
            builder.body(AxumBody::from(resp_bytes)).unwrap()
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    (format!("http://{addr}"), handle)
}

#[tokio::test]
async fn segment_413_retries_only_the_failed_range_and_bounds_the_minimum() {
    let client = new_node("limited-client");
    let server = new_node("limited-server");
    let (url, srv) = spawn_peer_server(&server).await;
    let data = pattern_bytes(2 * 1024 * 1024 + 100, 42);
    for (i, (pull, limit)) in [(true, 512 * 1024), (false, 512 * 1024), (true, 32 * 1024), (false, 32 * 1024)].into_iter().enumerate() {
        let offsets = Arc::new(Mutex::new(Vec::new()));
        let (proxy_url, proxy) = spawn_limited_proxy(
            url.clone(),
            Arc::new(AtomicUsize::new(0)),
            offsets.clone(),
            Arc::new(AtomicBool::new(false)),
            Arc::new(AtomicBool::new(false)),
            limit,
        ).await;
        let from = if pull { &server } else { &client };
        let to = if pull { &client } else { &server };
        let key = format!("assets/bounded-{i}.bin");
        from.sync.state.kv.set(&key, &data).unwrap();
        let remote = pair_nodes(&client, &server, &proxy_url, "tok-413");
        let tx = Transfer::new(client.sync.clone(), local_blobs(&client.sync), &remote, &server.sync.device_id, "tok-413");
        let outcome = tx.transfer_large(pull, Kind::Assets, &key, data.len() as u64, &|_| {}).await;
        let seen = offsets.lock_or_recover().clone();
        if limit < 64 * 1024 {
            assert_eq!(outcome.unwrap_err().status, Some(413));
            assert_eq!(seen, vec![0; 6]);
            assert!(to.sync.state.kv.get(&key).unwrap().is_none());
        } else {
            assert_eq!(outcome.unwrap(), SegmentOutcome::Written);
            assert_eq!(seen, vec![0, 0, 0, limit, 2 * limit, 3 * limit, 4 * limit]);
            assert_eq!(to.sync.state.kv.get(&key).unwrap().unwrap(), data);
        }
        proxy.abort();
        let _ = proxy.await;
    }
    srv.abort();
    let _ = srv.await;
}

#[tokio::test]
async fn receiver_refreshes_evicted_source_hash_and_advances_from_the_verified_offset() {
    let client = new_node("cold-client");
    let server = new_node("cold-server");
    let (url, srv) = spawn_peer_server(&server).await;
    let remote = pair_nodes(&client, &server, &url, "tok-cold");
    let key = "assets/after-sender-restart";
    let chunk = 128 * 1024;
    let data = pattern_bytes(3 * chunk + 1, 32);
    server.sync.state.kv.set(key, &data).unwrap();
    let chunk_without_head = jsobj! {
        "segment" => jsobj! {
            "v" => 1.0, "op" => "chunk", "kind" => "assets", "name" => key,
            "offset" => 0.0, "length" => chunk as f64,
            "expectedSize" => data.len() as f64, "expectedSha256" => sha256_bytes(&data),
        }
    };
    let err = remote.segment_read(chunk_without_head, REQUEST_TIMEOUT).await.unwrap_err();
    assert_eq!(err.code.as_deref(), Some("SYNC_SEGMENT_REHEAD"));
    let transfer = Transfer::new(client.sync.clone(), local_blobs(&client.sync), &remote, &server.sync.device_id, "tok-cold")
        .with_chunk_size(chunk as u64);
    let offsets = Mutex::new(Vec::new());
    let cache_key = (local_blobs(&server.sync).save_dir, Kind::Assets.name(), key.to_owned());
    let outcome = transfer.transfer_large(true, Kind::Assets, key, data.len() as u64, &|done| {
        offsets.lock_or_recover().push(done);
        if done == chunk as u64 {
            assert!(SOURCE_HASH_CACHE.lock_or_recover().shift_remove(&cache_key).is_some());
        }
    }).await.unwrap();
    assert_eq!(outcome, SegmentOutcome::Written);
    assert_eq!(*offsets.lock_or_recover(), vec![chunk as u64, (chunk * 2) as u64, (chunk * 3) as u64, data.len() as u64]);
    assert_eq!(client.sync.state.kv.get(key).unwrap().unwrap(), data);
    srv.abort();
    let _ = srv.await;
}

#[tokio::test]
async fn segment_push_and_pull_continue_during_unrelated_saves() {
    let client = new_node("save-client");
    let server = new_node("save-server");
    let (url, srv) = spawn_peer_server(&server).await;
    let remote = pair_nodes(&client, &server, &url, "tok-save");
    let tx = Transfer::new(client.sync.clone(), local_blobs(&client.sync), &remote, &server.sync.device_id, "tok-save")
        .with_chunk_size(128 * 1024);
    for (key, pull) in [("assets/while-saving-push", false), ("assets/while-saving-pull", true)] {
        let from = if pull { &server } else { &client };
        let to = if pull { &client } else { &server };
        let data = pattern_bytes(768 * 1024 + 105, 23);
        from.sync.state.kv.set(key, &data).unwrap();
        let outcome = tx.transfer_large(pull, Kind::Assets, key, data.len() as u64, &|done| {
            from.sync.state.kv.set("assets/unrelated", &done.to_le_bytes()).unwrap();
            from.sync.state.kv.tx(|_| Ok(())).unwrap();
        }).await.unwrap();
        assert_eq!(outcome, SegmentOutcome::Written);
        assert_eq!(to.sync.state.kv.get(key).unwrap().unwrap(), data);
    }
    srv.abort();
    let _ = srv.await;
}

#[tokio::test]
async fn pull_and_push_resume_after_interruption_without_restarting_from_zero() {
    let client = new_node("res-c");
    let server = new_node("res-s");
    let (srv_url, srv_h) = spawn_peer_server(&server).await;

    let drop_after = Arc::new(AtomicUsize::new(0));
    let seen_offsets = Arc::new(Mutex::new(Vec::new()));
    let (proxy_url, proxy_h) = spawn_fault_proxy(
        srv_url,
        drop_after.clone(),
        seen_offsets.clone(),
        Arc::new(AtomicBool::new(false)),
        Arc::new(AtomicBool::new(false)),
    )
    .await;
    let remote = pair_nodes(&client, &server, &proxy_url, "tok-resume");

    let chunk = 64 * 1024u64;
    let total = 5 * chunk as usize + 1234;
    let pull_data = pattern_bytes(total, 21);
    let push_data = pattern_bytes(total, 22);

    // 1) PULL resume (Asset): fail on 3rd chunk (after chunks 0 and 1 succeed).
    server.sync.state.kv.set("assets/resume-pull.bin", &pull_data).unwrap();
    drop_after.store(3, Ordering::SeqCst); // allow chunk 0 (3->2), chunk 1 (2->1), drop chunk 2 (1->0)
    let tx = Transfer::new(client.sync.clone(), local_blobs(&client.sync), &remote, &server.sync.device_id, "tok-resume")
        .with_chunk_size(chunk);
    // Note: with_transient_retry tries 3 times; keep drop_after=1 only on 1st attempt or trigger 3 drops!
    // Drop chunks 2, 2(retry1), 2(retry2) by returning an immediate non-retryable or dropping via server stop:
    // Actually, let's verify retry + pause-resume cleanly:
    // Here drop_after=3 drops chunk 2 ONCE, so with_transient_retry recovers automatically on chunk 2 without restarting chunk 0/1!
    // Next we'll test full cross-pass resume where client pauses mid-transfer!
    let outcome = tx.transfer_large(true, Kind::Assets, "assets/resume-pull.bin", total as u64, &|_| {}).await.unwrap();
    assert_eq!(outcome, SegmentOutcome::Written);
    assert_eq!(client.sync.state.kv.get("assets/resume-pull.bin").unwrap().unwrap(), pull_data);
    let offsets = seen_offsets.lock_or_recover().clone();
    // Chunk 0 and Chunk 1 were requested ONCE each; chunk 2 was retried once; chunks 3,4,5 once each.
    assert_eq!(offsets.iter().filter(|&&o| o == 0).count(), 1);
    assert_eq!(offsets.iter().filter(|&&o| o == chunk).count(), 1);
    assert_eq!(offsets.iter().filter(|&&o| o == 2 * chunk).count(), 2);

    // 2) Cross-pass PULL resume (Inlay) across pause/restart!
    seen_offsets.lock_or_recover().clear();
    let inlays_s = crate::inlays::InlayStore::new(&server.sync.state.cfg.save_dir());
    let inlays_c = crate::inlays::InlayStore::new(&client.sync.state.cfg.save_dir());
    inlays_s.write_raw_if_missing("resume-inlay.bin", &pull_data).unwrap();

    // Pause client after 2 chunks via on_chunk_bytes callback!
    let paused_once = AtomicBool::new(false);
    let client_sync = client.sync.clone();
    let err = tx
        .transfer_large(true, Kind::Inlays, "resume-inlay.bin", total as u64, &|done| {
            if done >= 2 * chunk && !paused_once.swap(true, Ordering::SeqCst) {
                client_sync.set_meta("paused", &jsobj! {"at" => now_ms()});
            }
        })
        .await
        .unwrap_err();
    assert_eq!(err.code.as_deref(), Some("SYNC_PAUSED"));
    assert!(inlays_c.read_raw("resume-inlay.bin").unwrap().is_none(), "paused partial must never be published");

    let first_pass = seen_offsets.lock_or_recover().clone();
    assert_eq!(first_pass, vec![0, chunk]);
    seen_offsets.lock_or_recover().clear();

    // Unpause and resume in a brand new Transfer pass: must start directly at 2*chunk!
    client.sync.set_meta("paused", &Value::Null);
    let outcome2 = tx.transfer_large(true, Kind::Inlays, "resume-inlay.bin", total as u64, &|_| {}).await.unwrap();
    assert_eq!(outcome2, SegmentOutcome::Written);
    let second_pass = seen_offsets.lock_or_recover().clone();
    assert_eq!(second_pass[0], 2 * chunk, "pull resume must continue at 2*chunk, not 0");
    assert!(!second_pass.contains(&0) && !second_pass.contains(&chunk));
    assert_eq!(inlays_c.read_raw("resume-inlay.bin").unwrap().unwrap(), pull_data);

    // 3) Cross-pass PUSH resume (Asset) across pause/restart!
    seen_offsets.lock_or_recover().clear();
    client.sync.state.kv.set("assets/resume-push.bin", &push_data).unwrap();
    let paused_push = AtomicBool::new(false);
    let server_sync = server.sync.clone();
    let err_push = tx
        .transfer_large(false, Kind::Assets, "assets/resume-push.bin", total as u64, &|done| {
            if done >= 2 * chunk && !paused_push.swap(true, Ordering::SeqCst) {
                // Pause the REMOTE server after 2 chunks!
                server_sync.set_meta("paused", &jsobj! {"at" => now_ms()});
            }
        })
        .await
        .unwrap_err();
    assert_eq!(err_push.code.as_deref(), Some("SYNC_PAUSED"));
    assert!(server.sync.state.kv.get("assets/resume-push.bin").unwrap().is_none());

    let push_pass1 = seen_offsets.lock_or_recover().clone();
    assert_eq!(push_pass1, vec![0, chunk, 2 * chunk]); // 3rd chunk hit SYNC_PAUSED on server
    seen_offsets.lock_or_recover().clear();

    // Unpause server and resume push: server status returns offset == 2*chunk!
    server.sync.set_meta("paused", &Value::Null);
    let outcome3 = tx.transfer_large(false, Kind::Assets, "assets/resume-push.bin", total as u64, &|_| {}).await.unwrap();
    assert_eq!(outcome3, SegmentOutcome::Written);
    let push_pass2 = seen_offsets.lock_or_recover().clone();
    assert_eq!(push_pass2[0], 2 * chunk, "push resume must continue at 2*chunk, not 0");
    assert!(!push_pass2.contains(&0) && !push_pass2.contains(&chunk));
    assert_eq!(server.sync.state.kv.get("assets/resume-push.bin").unwrap().unwrap(), push_data);

    proxy_h.abort();
    let _ = proxy_h.await;
    srv_h.abort();
    let _ = srv_h.await;
}

#[tokio::test]
async fn served_segments_show_one_live_file_until_final_response_or_verified_commit() {
    let client = new_node("list-c");
    let server = new_node("list-s");
    let (url, srv) = spawn_peer_server(&server).await;
    let remote = pair_nodes(&client, &server, &url, "test-segment-activity");
    let source = "assets/from-server.bin";
    let target = "assets/to-server.bin";
    let bytes = pattern_bytes(130_009, 7);
    let total = bytes.len();
    let hash = sha256_bytes(&bytes);
    server.sync.state.kv.set(source, &bytes).unwrap();

    let check = |file: &str, flow: &str, state: &str| {
        let mut vol = server.sync.vol.lock_or_recover();
        let p = vol.ui_progress();
        let feed = vol.activity.view();
        let rows = feed.get("batches").as_arr().unwrap();
        let matches = rows.iter().filter(|row| {
            row.get("items").as_arr().unwrap()[0].get("name").as_str() == Some(file)
        }).collect::<Vec<_>>();
        assert_eq!(matches.len(), 1, "one detail entry for {file}");
        let row = matches[0];
        assert_eq!(row.get("direction").as_str(), Some(flow));
        assert_eq!(row.get("state").as_str(), Some(state));
        assert_eq!(row.get("count").as_f64(), Some(1.0));
        assert_eq!(row.get("bytes").as_f64(), Some(total as f64));
        assert_eq!(row.get("written").as_f64(), (state == "applied").then_some(1.));
        if state == "working" {
            assert_eq!(p.get("direction").as_str(), Some(flow));
        }
        row.get("id").as_f64().unwrap()
    };

    let tx = Transfer::new(client.sync.clone(), local_blobs(&client.sync), &remote, &server.sync.device_id, "test-segment-activity")
        .with_chunk_size(64 * 1024);
    let observed = Mutex::new(Vec::new());
    let outcome = tx.transfer_large(true, Kind::Assets, source, total as u64, &|done| {
        if done > 0 && done < total as u64 {
            observed.lock_or_recover().push(check("from-server.bin", "send", "working"));
        }
    }).await.unwrap();
    assert_eq!(outcome, SegmentOutcome::Written);
    let sent_id = check("from-server.bin", "send", "provided");
    assert_eq!(*observed.lock_or_recover(), vec![sent_id]);

    let read_piece = |name: &str, offset: f64| remote.segment_read(jsobj! {
        "segment" => jsobj! {
            "v" => 1.0, "op" => "chunk", "kind" => "assets", "name" => name,
            "offset" => offset, "length" => 65536.0, "expectedSize" => total as f64,
            "expectedSha256" => hash.as_str(),
        }
    }, REQUEST_TIMEOUT);
    // A retry of a drained final response retains its original history entry.
    read_piece(source, 65536.).await.unwrap();
    assert_eq!(check("from-server.bin", "send", "provided"), sent_id);

    let missing = "assets/vanished.bin";
    server.sync.state.kv.set(missing, &bytes).unwrap();
    remote.segment_read(jsobj! {
        "segment" => jsobj! {"v" => 1.0, "op" => "head", "kind" => "assets", "name" => missing}
    }, REQUEST_TIMEOUT).await.unwrap();
    read_piece(missing, 0.).await.unwrap();
    let interrupted_id = check("vanished.bin", "send", "working");
    server.sync.state.kv.del(missing).unwrap();
    let error = read_piece(missing, 65536.).await.unwrap_err();
    assert_eq!(error.code.as_deref(), Some("SYNC_SEGMENT_NOT_FOUND"));
    assert_eq!(check("vanished.bin", "send", "interrupted"), interrupted_id);

    let op = |op: &str| jsobj! {
        "v" => 1.0, "op" => op, "kind" => "assets", "name" => target,
        "size" => total as f64, "sha256" => hash.as_str(),
    };
    let request = |seg: Value| remote.segment_write(jsobj! {"segment" => seg}, REQUEST_TIMEOUT);
    let chunk = |offset: usize| {
        let b = &bytes[offset..(offset + 65_536).min(total)];
        let mut seg = op("chunk");
        seg.set("offset", Value::Num(offset as f64));
        seg.set("data", Value::Bin(Bytes::copy_from_slice(b)));
        seg.set("chunkSha256", sha256_bytes(b).into());
        seg.set("finish", Value::Bool(false));
        seg
    };
    request(op("status")).await.unwrap();
    let id = check("to-server.bin", "receive", "working");
    request(chunk(0)).await.unwrap();
    assert_eq!(check("to-server.bin", "receive", "working"), id);
    request(op("abort")).await.unwrap();
    assert_eq!(check("to-server.bin", "receive", "interrupted"), id);
    for offset in [0, 0, 65_536] {
        request(chunk(offset)).await.unwrap();
        assert_eq!(check("to-server.bin", "receive", "working"), id);
        assert!(server.sync.state.kv.get(target).unwrap().is_none());
    }
    assert!(request(op("commit")).await.unwrap().get("committed").truthy());
    assert_eq!(check("to-server.bin", "receive", "applied"), id);
    assert!(request(op("commit")).await.unwrap().get("alreadyExists").truthy());
    assert_eq!(check("to-server.bin", "receive", "applied"), id);
    assert_eq!(server.sync.state.kv.get(target).unwrap().unwrap(), bytes);
    srv.abort();
    let _ = srv.await;
}

#[tokio::test]
async fn same_size_source_replacement_mid_transfer_never_commits_mixed_bytes() {
    let client = new_node("swap-c");
    let server = new_node("swap-s");
    let (url, srv_h) = spawn_peer_server(&server).await;
    let remote = pair_nodes(&client, &server, &url, "tok-swap");

    let chunk = 64 * 1024u64;
    let total = 4 * chunk as usize + 555;
    let file_a = pattern_bytes(total, 31);
    let file_b = pattern_bytes(total, 32);
    assert_eq!(file_a.len(), file_b.len());

    // Pull: replace server asset with same-size file_b after 1st chunk.
    server.sync.state.kv.set("assets/swapped.bin", &file_a).unwrap();
    let swapped = AtomicBool::new(false);
    let server_kv = server.sync.state.kv.clone();
    let file_b_clone = file_b.clone();
    let tx = Transfer::new(client.sync.clone(), local_blobs(&client.sync), &remote, &server.sync.device_id, "tok-swap")
        .with_chunk_size(chunk);
    let out = tx
        .transfer_large(true, Kind::Assets, "assets/swapped.bin", total as u64, &|done| {
            if done >= chunk && !swapped.swap(true, Ordering::SeqCst) {
                server_kv.set("assets/swapped.bin", &file_b_clone).unwrap();
            }
        })
        .await
        .unwrap();
    assert_eq!(out, SegmentOutcome::Incomplete);
    assert!(client.sync.state.kv.get("assets/swapped.bin").unwrap().is_none(), "mixed bytes must never commit");

    // Next pass cleanly pulls file_b from offset 0.
    let out2 = tx.transfer_large(true, Kind::Assets, "assets/swapped.bin", total as u64, &|_| {}).await.unwrap();
    assert_eq!(out2, SegmentOutcome::Written);
    assert_eq!(client.sync.state.kv.get("assets/swapped.bin").unwrap().unwrap(), file_b);

    // Push: replace local inlay with same-size file_b after 1st chunk.
    let inlays_c = crate::inlays::InlayStore::new(&client.sync.state.cfg.save_dir());
    let inlays_s = crate::inlays::InlayStore::new(&server.sync.state.cfg.save_dir());
    inlays_c.ensure_dir().unwrap();
    std::fs::write(inlays_c.dir().join("swapped-inlay.bin"), &file_a).unwrap();
    let swapped_push = AtomicBool::new(false);
    let inlay_path = inlays_c.dir().join("swapped-inlay.bin");
    let file_b_clone2 = file_b.clone();
    let out3 = tx
        .transfer_large(false, Kind::Inlays, "swapped-inlay.bin", total as u64, &|done| {
            if done >= chunk && !swapped_push.swap(true, Ordering::SeqCst) {
                // Ensure mtime/content changes on same-size overwrite.
                std::thread::sleep(Duration::from_millis(20));
                std::fs::write(&inlay_path, &file_b_clone2).unwrap();
            }
        })
        .await
        .unwrap();
    assert_eq!(out3, SegmentOutcome::Incomplete);
    assert!(inlays_s.read_raw("swapped-inlay.bin").unwrap().is_none());

    // Next pass cleanly pushes file_b.
    let out4 = tx.transfer_large(false, Kind::Inlays, "swapped-inlay.bin", total as u64, &|_| {}).await.unwrap();
    assert_eq!(out4, SegmentOutcome::Written);
    assert_eq!(inlays_s.read_raw("swapped-inlay.bin").unwrap().unwrap(), file_b);

    srv_h.abort();
    let _ = srv_h.await;
}

#[tokio::test]
async fn corrupted_and_truncated_chunk_responses_never_commit_corrupt_data() {
    let client = new_node("corrupt-c");
    let server = new_node("corrupt-s");
    let (srv_url, srv_h) = spawn_peer_server(&server).await;

    let corrupt_once = Arc::new(AtomicBool::new(true));
    let truncate_once = Arc::new(AtomicBool::new(false));
    let (proxy_url, proxy_h) = spawn_fault_proxy(
        srv_url,
        Arc::new(AtomicUsize::new(0)),
        Arc::new(Mutex::new(Vec::new())),
        corrupt_once.clone(),
        truncate_once.clone(),
    )
    .await;
    let remote = pair_nodes(&client, &server, &proxy_url, "tok-corrupt");

    let chunk = 64 * 1024u64;
    let data = pattern_bytes(3 * chunk as usize, 41);
    server.sync.state.kv.set("assets/corrupt.bin", &data).unwrap();

    let tx = Transfer::new(client.sync.clone(), local_blobs(&client.sync), &remote, &server.sync.device_id, "tok-corrupt")
        .with_chunk_size(chunk);

    // Tampered chunk bytes fail chunkSha256 check -> Incomplete, nothing committed.
    let out = tx.transfer_large(true, Kind::Assets, "assets/corrupt.bin", data.len() as u64, &|_| {}).await.unwrap();
    assert_eq!(out, SegmentOutcome::Incomplete);
    assert!(client.sync.state.kv.get("assets/corrupt.bin").unwrap().is_none());

    // Truncated HTTP chunk response is retried transparently by with_transient_retry and finishes cleanly.
    truncate_once.store(true, Ordering::SeqCst);
    let out2 = tx.transfer_large(true, Kind::Assets, "assets/corrupt.bin", data.len() as u64, &|_| {}).await.unwrap();
    assert_eq!(out2, SegmentOutcome::Written);
    assert_eq!(client.sync.state.kv.get("assets/corrupt.bin").unwrap().unwrap(), data);

    proxy_h.abort();
    let _ = proxy_h.await;
    srv_h.abort();
    let _ = srv_h.await;
}

#[tokio::test]
async fn source_deleted_pairing_revoked_noclobber_and_zero_repair() {
    let client = new_node("edge-c");
    let server = new_node("edge-s");
    let (url, srv_h) = spawn_peer_server(&server).await;
    let remote = pair_nodes(&client, &server, &url, "tok-edge");

    let chunk = 64 * 1024u64;
    let data = pattern_bytes(3 * chunk as usize + 99, 51);
    let tx = Transfer::new(client.sync.clone(), local_blobs(&client.sync), &remote, &server.sync.device_id, "tok-edge")
        .with_chunk_size(chunk);

    // 1) Source deleted mid-pull -> Incomplete, target absent, staging cleaned.
    server.sync.state.kv.set("assets/vanish.bin", &data).unwrap();
    let deleted = AtomicBool::new(false);
    let server_kv = server.sync.state.kv.clone();
    let out = tx
        .transfer_large(true, Kind::Assets, "assets/vanish.bin", data.len() as u64, &|done| {
            if done >= chunk && !deleted.swap(true, Ordering::SeqCst) {
                server_kv.del("assets/vanish.bin").unwrap();
            }
        })
        .await
        .unwrap();
    assert_eq!(out, SegmentOutcome::Incomplete);
    assert!(client.sync.state.kv.get("assets/vanish.bin").unwrap().is_none());

    // 2) No-clobber: existing non-empty asset on server is NEVER overwritten on push.
    server.sync.state.kv.set("assets/keep.bin", b"original-nonempty").unwrap();
    client.sync.state.kv.set("assets/keep.bin", &data).unwrap();
    let out_keep = tx.transfer_large(false, Kind::Assets, "assets/keep.bin", data.len() as u64, &|_| {}).await.unwrap();
    assert_eq!(out_keep, SegmentOutcome::AlreadyPresent);
    assert_eq!(server.sync.state.kv.get("assets/keep.bin").unwrap().as_deref(), Some(&b"original-nonempty"[..]));

    // 3) Existing 0-byte asset on server IS repaired by large push.
    server.sync.state.kv.set("assets/zero-repair.bin", b"").unwrap();
    client.sync.state.kv.set("assets/zero-repair.bin", &data).unwrap();
    let out_rep = tx.transfer_large(false, Kind::Assets, "assets/zero-repair.bin", data.len() as u64, &|_| {}).await.unwrap();
    assert_eq!(out_rep, SegmentOutcome::Written);
    assert_eq!(server.sync.state.kv.get("assets/zero-repair.bin").unwrap().unwrap(), data);

    // 4) Pairing revoked mid-push -> SYNC_UNAUTHORIZED, target NEVER published!
    client.sync.state.kv.set("assets/revoked.bin", &data).unwrap();
    let revoked = AtomicBool::new(false);
    let server_sync = server.sync.clone();
    let err = tx
        .transfer_large(false, Kind::Assets, "assets/revoked.bin", data.len() as u64, &|done| {
            if done >= chunk && !revoked.swap(true, Ordering::SeqCst) {
                server_sync.set_meta("tokens", &Value::new_obj());
            }
        })
        .await
        .unwrap_err();
    assert_eq!(err.code.as_deref(), Some("SYNC_UNAUTHORIZED"));
    assert!(server.sync.state.kv.get("assets/revoked.bin").unwrap().is_none());

    srv_h.abort();
    let _ = srv_h.await;
}

#[tokio::test]
async fn duplicate_out_of_order_invalid_paths_and_oversized_requests_handled_safely() {
    let client = new_node("proto-c");
    let server = new_node("proto-s");
    let (url, srv_h) = spawn_peer_server(&server).await;
    let token = "tok-proto";
    let remote = pair_nodes(&client, &server, &url, token);

    let data = pattern_bytes(180_000, 61);
    let sha = sha256_bytes(&data);

    // Invalid paths rejected with 400
    for (kind, bad_name) in [("inlays", "../escape.png"), ("inlays", ".hidden"), ("assets", "other/x")] {
        let bad = jsobj! {
            "segment" => jsobj! {
                "v" => 1.0, "op" => "status", "kind" => kind, "name" => bad_name,
                "size" => 100.0, "sha256" => sha.as_str(),
            }
        };
        let err = remote.segment_write(bad, Duration::from_secs(5)).await.unwrap_err();
        assert_eq!(err.status, Some(400), "must reject {kind}:{bad_name}");
    }

    // Oversized Content-Length with segment header rejected with 413
    let resp413 = client
        .sync
        .client
        .post(format!("{url}/api/sync/blobs/write"))
        .header(TOKEN_HEADER, token)
        .header(SEGMENT_HEADER, "1")
        .header("content-type", "application/octet-stream")
        .body(vec![0u8; MAX_SEGMENT_CHUNK + 100 * 1024])
        .send()
        .await
        .unwrap();
    assert_eq!(resp413.status(), StatusCode::PAYLOAD_TOO_LARGE);

    // Out-of-order chunk -> offsetMismatch(0); duplicate chunk -> idempotent; final commit -> Written.
    let c0 = &data[..90_000];
    let c1 = &data[90_000..];
    let make_chunk = |off: usize, bytes: &[u8], finish: bool| {
        let cs = sha256_bytes(bytes);
        jsobj! {
            "segment" => jsobj! {
                "v" => 1.0, "op" => "chunk", "kind" => "assets", "name" => "assets/dup-test.bin",
                "size" => data.len() as f64, "sha256" => sha.as_str(),
                "offset" => off as f64, "chunkSha256" => cs.as_str(),
                "data" => Value::Bin(Bytes::copy_from_slice(bytes)), "finish" => finish,
            }
        }
    };

    // Out-of-order c1 before c0 -> offsetMismatch with offset 0
    let r_ooo = remote.segment_write(make_chunk(90_000, c1, true), Duration::from_secs(5)).await.unwrap();
    assert_eq!(r_ooo.get("offsetMismatch").as_bool(), Some(true));
    assert_eq!(parse_u64(r_ooo.get("offset")), Some(0));

    // Send c0 twice (duplicate retry)
    let r0a = remote.segment_write(make_chunk(0, c0, false), Duration::from_secs(5)).await.unwrap();
    let r0b = remote.segment_write(make_chunk(0, c0, false), Duration::from_secs(5)).await.unwrap();
    assert_eq!(parse_u64(r0a.get("offset")), Some(90_000));
    assert_eq!(parse_u64(r0b.get("offset")), Some(90_000));

    // Send c1 with finish=true -> committed!
    let r1 = remote.segment_write(make_chunk(90_000, c1, true), Duration::from_secs(5)).await.unwrap();
    assert_eq!(r1.get("committed").as_bool(), Some(true));
    assert_eq!(r1.get("written").as_f64(), Some(1.0));
    assert_eq!(server.sync.state.kv.get("assets/dup-test.bin").unwrap().unwrap(), data);

    // Duplicate retry of c1 after commit -> alreadyExists=true, no clobber, no error!
    let r_after = remote.segment_write(make_chunk(90_000, c1, true), Duration::from_secs(5)).await.unwrap();
    assert_eq!(r_after.get("alreadyExists").as_bool(), Some(true));
    assert_eq!(r_after.get("written").as_f64(), Some(0.0));

    // Resume when all bytes were already uploaded (finish=false on last chunk, then fresh Transfer pass commits via explicit op=commit without re-uploading!)
    let full_data = pattern_bytes(130_000, 62);
    let full_sha = sha256_bytes(&full_data);
    client.sync.state.kv.set("assets/staged-full.bin", &full_data).unwrap();
    let pre_upload = jsobj! {
        "segment" => jsobj! {
            "v" => 1.0, "op" => "chunk", "kind" => "assets", "name" => "assets/staged-full.bin",
            "size" => full_data.len() as f64, "sha256" => full_sha.as_str(),
            "offset" => 0.0, "chunkSha256" => full_sha.as_str(),
            "data" => Value::Bin(Bytes::from(full_data.clone())), "finish" => false,
        }
    };
    let r_pre = remote.segment_write(pre_upload, Duration::from_secs(5)).await.unwrap();
    assert_eq!(r_pre.get("committed").as_bool(), Some(false));
    assert!(server.sync.state.kv.get("assets/staged-full.bin").unwrap().is_none());

    let tx = Transfer::new(client.sync.clone(), local_blobs(&client.sync), &remote, &server.sync.device_id, token)
        .with_chunk_size(64 * 1024);
    let commit_out = tx.transfer_large(false, Kind::Assets, "assets/staged-full.bin", full_data.len() as u64, &|_| {}).await.unwrap();
    assert_eq!(commit_out, SegmentOutcome::Written);
    assert_eq!(server.sync.state.kv.get("assets/staged-full.bin").unwrap().unwrap(), full_data);

    // Two different peers pushing the same filename simultaneously stay isolated in separate staging slots,
    // first committer wins and second committer sees no-clobber without byte mixing.
    let client2 = new_node("proto-c2");
    let remote2 = pair_nodes(&client2, &server, &url, "tok-proto-2");
    let data_p1 = pattern_bytes(100_000, 63);
    let data_p2 = pattern_bytes(100_000, 64);
    let sha_p1 = sha256_bytes(&data_p1);
    let sha_p2 = sha256_bytes(&data_p2);
    let mk_peer_chunk = |bytes: &[u8], full_sha: &str, off: usize, finish: bool| {
        let cs = sha256_bytes(bytes);
        jsobj! {
            "segment" => jsobj! {
                "v" => 1.0, "op" => "chunk", "kind" => "inlays", "name" => "shared-race.bin",
                "size" => 100_000.0, "sha256" => full_sha,
                "offset" => off as f64, "chunkSha256" => cs.as_str(),
                "data" => Value::Bin(Bytes::copy_from_slice(bytes)), "finish" => finish,
            }
        }
    };
    // Interleave first halves from peer 1 and peer 2
    assert_eq!(parse_u64(remote.segment_write(mk_peer_chunk(&data_p1[..50_000], &sha_p1, 0, false), Duration::from_secs(5)).await.unwrap().get("offset")), Some(50_000));
    assert_eq!(parse_u64(remote2.segment_write(mk_peer_chunk(&data_p2[..50_000], &sha_p2, 0, false), Duration::from_secs(5)).await.unwrap().get("offset")), Some(50_000));
    // Peer 1 finishes first -> commits data_p1 intact!
    let p1_fin = remote.segment_write(mk_peer_chunk(&data_p1[50_000..], &sha_p1, 50_000, true), Duration::from_secs(5)).await.unwrap();
    assert_eq!(p1_fin.get("committed").as_bool(), Some(true));
    // Peer 2 finishes second -> no-clobber alreadyExists=true, data_p1 untouched!
    let p2_fin = remote2.segment_write(mk_peer_chunk(&data_p2[50_000..], &sha_p2, 50_000, true), Duration::from_secs(5)).await.unwrap();
    assert_eq!(p2_fin.get("alreadyExists").as_bool(), Some(true));
    let inlays_s = crate::inlays::InlayStore::new(&server.sync.state.cfg.save_dir());
    assert_eq!(inlays_s.read_raw("shared-race.bin").unwrap().unwrap(), data_p1);

    srv_h.abort();
    let _ = srv_h.await;
}

#[tokio::test]
async fn legacy_peer_without_r2_never_receives_segmented_requests() {
    let client = new_node("leg-c");
    let saw_segment = Arc::new(AtomicBool::new(false));
    let saw_flag = saw_segment.clone();
    let big_bytes = pattern_bytes((blobs::MAX_BATCH_BYTES as usize) + 4096, 77);
    let big_for_read = big_bytes.clone();
    let big_len = big_bytes.len() as u64;

    let app = Router::new()
        .route(
            "/api/sync/blobs",
            get(move || async move {
                packed(&Listing {
                    repairs_empty: true,
                    assets: vec![("assets/legacy-big.bin".into(), big_len)],
                    inlays: vec![],
                }
                .to_value())
            }),
        )
        .route(
            "/api/sync/blobs/read",
            post(move |req: Request| {
                let saw_flag = saw_flag.clone();
                let big_for_read = big_for_read.clone();
                async move {
                    if header_str(req.headers(), SEGMENT_HEADER) == Some("1") {
                        saw_flag.store(true, Ordering::SeqCst);
                    }
                    let raw = axum::body::to_bytes(req.into_body(), 1024 * 1024).await.unwrap();
                    let body = crate::risusave::unpack(&raw, false).unwrap();
                    if body.has("segment") {
                        saw_flag.store(true, Ordering::SeqCst);
                    }
                    let mut ao = Obj::new();
                    ao.insert("assets/legacy-big.bin", Value::Bin(Bytes::from(big_for_read)));
                    packed(&jsobj! {"assets" => Value::from(ao), "inlays" => Value::new_obj()})
                }
            }),
        )
        .route(
            "/api/sync/version",
            get(|| async move {
                json_resp(200, jsobj! {"protocol" => PROTOCOL as f64, "version" => "d|p|0:r1.999"})
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let srv_h = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let peer = jsobj! {
        "id" => "legacy-162", "name" => "legacy", "url" => url.as_str(),
        "urls" => Value::from(vec![Value::from(url.as_str())]), "token" => "tok-leg",
    };
    client.sync.save_peer(&peer);
    let remote = client.sync.remote_for(&peer, &url);

    let (counts, _) = client
        .sync
        .exchange_files(
            "legacy-162",
            &remote,
            files::Versions { here: client.sync.sync_version(), there: "d|p|0:r1.999".into() },
            false,
        )
        .await
        .unwrap();

    assert!(!saw_segment.load(Ordering::SeqCst), "legacy r1 peer must never receive segmented requests");
    assert_eq!(counts.pulled, 1);
    assert_eq!(client.sync.state.kv.get("assets/legacy-big.bin").unwrap().unwrap(), big_bytes);

    srv_h.abort();
    let _ = srv_h.await;
}
