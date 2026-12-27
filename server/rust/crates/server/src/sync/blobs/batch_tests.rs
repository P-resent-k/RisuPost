//! Protocol-6 peers with deterministic transport faults. All files are
//! synthetic, and a failed POST can commit a prefix before losing its reply.
use super::*;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tokio::sync::Notify;

type Fault = Box<dyn Fn(usize, &mut Payload) -> Result<(), SyncError> + Send + Sync>;

#[derive(Default)]
struct Peer {
    files: Mutex<BTreeMap<String, Bytes>>,
    reads: Mutex<Vec<Vec<String>>>,
    writes: Mutex<Vec<Vec<String>>>,
    after_read: Option<Fault>,
    before_write: Option<Fault>,
    wait_for_first: Option<Notify>,
    latency: Duration,
    active: AtomicUsize,
    peak: AtomicUsize,
}

impl Peer {
    fn with_files(n: usize) -> Self {
        let files = (0..n).map(|i| (format!("assets/{i:06}"), Bytes::from((i as u32).to_le_bytes().to_vec()))).collect();
        Self { files: Mutex::new(files), ..Default::default() }
    }
}

impl BlobSide for Peer {
    async fn list(&self) -> Result<Listing, SyncError> {
        let assets = self.files.lock().unwrap().iter().map(|(k, v)| (k.clone(), v.len() as u64)).collect();
        Ok(Listing { assets, repairs_empty: true, ..Default::default() })
    }

    async fn read(&self, _: Kind, names: Vec<String>) -> Result<Payload, SyncError> {
        let seq = {
            let mut reads = self.reads.lock().unwrap();
            reads.push(names.clone());
            reads.len()
        };
        if let Some(gate) = &self.wait_for_first {
            if seq == 2 { gate.notified().await; }
        }
        let active = self.active.fetch_add(1, SeqCst) + 1;
        self.peak.fetch_max(active, SeqCst);
        if self.latency.is_zero() { tokio::task::yield_now().await; }
        else { tokio::time::sleep(self.latency).await; }
        self.active.fetch_sub(1, SeqCst);
        let files = self.files.lock().unwrap();
        let mut out: Payload = names.into_iter().filter_map(|k| Some((k.clone(), files.get(&k)?.clone()))).collect();
        if let Some(fault) = &self.after_read { fault(seq, &mut out)?; }
        Ok(out)
    }

    async fn write(&self, _: Kind, mut items: Payload) -> Result<u64, SyncError> {
        tokio::task::yield_now().await;
        let mut writes = self.writes.lock().unwrap();
        writes.push(items.iter().map(|(k, _)| k.clone()).collect());
        let result = self.before_write.as_ref().map(|f| f(writes.len(), &mut items));
        let mut files = self.files.lock().unwrap();
        let mut written = 0;
        for (k, b) in items {
            if let std::collections::btree_map::Entry::Vacant(slot) = files.entry(k) {
                slot.insert(b);
                written += 1;
            }
        }
        if let Some(result) = result { result?; }
        Ok(written)
    }
}

fn status(code: u16) -> SyncError {
    SyncError { status: Some(code), ..SyncError::new("test response") }
}

fn offline(code: &str) -> SyncError {
    SyncError { offline: true, ..SyncError::coded("test transport", code) }
}

fn reject_above(n: usize, error: SyncError) -> Fault {
    Box::new(move |_, data| {
        if data.len() <= n { return Ok(()); }
        data.clear();
        Err(error.clone())
    })
}

#[tokio::test]
async fn a_large_legacy_post_is_not_replayed_blindly_after_a_lost_ack() {
    let from = Peer::default();
    let payload = Bytes::from(vec![72; MAX_BATCH_BYTES as usize + 1]);
    from.files.lock().unwrap().insert("assets/big".into(), payload.clone());
    let to = Peer {
        before_write: Some(Box::new(|_, _| Err(offline("INTERRUPTED")))),
        ..Peer::default()
    };
    assert!(sync_blobs(&from, &to, &|_| {}).await.is_err());
    assert_eq!(to.writes.lock().unwrap().len(), 1);
    assert_eq!(to.files.lock().unwrap().get("assets/big"), Some(&payload));
    let next = sync_blobs(&from, &to, &|_| {}).await.unwrap();
    assert!(!next.incomplete);
    assert_eq!(to.writes.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn tiny_pulls_overlap_two_reads_and_larger_batches_stay_serial() {
    let mut sender = Peer::with_files(16 * MAX_BATCH_ITEMS);
    sender.latency = Duration::from_millis(8);
    let here = sender.list().await.unwrap();
    let started = Instant::now();
    for group in groups(&here.assets, false) {
        sender.read(Kind::Assets, names(group)).await.unwrap();
    }
    let serial = started.elapsed();
    sender.reads.lock().unwrap().clear();
    let receiver = Peer::default();
    let started = Instant::now();
    let counts = sync_blobs(&receiver, &sender, &|_| {}).await.unwrap();
    eprintln!("1024 synthetic files, 8 ms/request: serial reads {serial:?}, pipelined copy {:?}", started.elapsed());
    assert_eq!(sender.peak.load(SeqCst), 2);
    assert_eq!(sender.reads.lock().unwrap().len(), 16);
    assert_eq!(counts, Counts { pulled: 1_024, ..Default::default() });
    assert_eq!(*receiver.files.lock().unwrap(), *sender.files.lock().unwrap());

    let sender = Peer::with_files(4 * MAX_BATCH_ITEMS);
    let data = Bytes::from(vec![7; (SMALL_BATCH as usize / MAX_BATCH_ITEMS) + 1]);
    for value in sender.files.lock().unwrap().values_mut() { *value = data.clone(); }
    let counts = sync_blobs(&Peer::default(), &sender, &|_| {}).await.unwrap();
    assert_eq!(sender.peak.load(SeqCst), 1);
    assert_eq!(counts.pulled, 256);
}

#[tokio::test]
async fn large_catalog_delivers_every_file_once_in_order_with_bounded_requests() {
    const FILES: usize = 106_000;
    const WIDTH: u64 = "assets/000000".len() as u64;
    #[derive(Default)]
    struct Counters {
        reads: AtomicUsize,
        stored: AtomicUsize,
    }
    impl BlobSide for Counters {
        async fn list(&self) -> Result<Listing, SyncError> { panic!("must not re-list for each batch") }
        async fn read(&self, _: Kind, names: Vec<String>) -> Result<Payload, SyncError> {
            assert!(names.len() <= MAX_BATCH_ITEMS);
            self.reads.fetch_add(1, SeqCst);
            tokio::task::yield_now().await;
            Ok(names.into_iter().map(|name| (name.clone(), Bytes::from(name))).collect())
        }
        async fn write(&self, _: Kind, items: Payload) -> Result<u64, SyncError> {
            assert!(items.len() <= MAX_BATCH_ITEMS);
            let start = self.stored.fetch_add(items.len(), SeqCst);
            for (n, (name, data)) in items.iter().enumerate() {
                assert_eq!(name, &format!("assets/{:06}", start + n));
                assert_eq!(name.as_bytes(), &data[..]);
            }
            Ok(items.len() as u64)
        }
    }
    let sender = Counters::default();
    let receiver = Counters::default();
    let assets = (0..FILES).map(|n| (format!("assets/{n:06}"), WIDTH)).collect();
    let last = Mutex::new(Progress::default());
    let result = sync_listings(&receiver, &sender, Listing::default(), Listing { assets, ..Default::default() }, &|p| {
        let mut previous = last.lock().unwrap();
        assert!(previous.files <= p.files && previous.bytes <= p.bytes && p.files <= p.total_files);
        assert_eq!(p.bytes, WIDTH * p.files);
        *previous = p;
    }).await.unwrap();
    assert_eq!(sender.reads.load(SeqCst), FILES.div_ceil(MAX_BATCH_ITEMS));
    assert_eq!(receiver.stored.load(SeqCst), FILES);
    assert_eq!(result, Counts { pulled: FILES as u64, ..Default::default() });
    let last = last.into_inner().unwrap();
    assert_eq!((last.files, last.bytes), (last.total_files, last.total_bytes));
}

#[test]
fn compact_asset_groups_bound_keys_bytes_and_legacy_width() {
    let mut small = vec![("assets/a".to_owned(), 4 * 1024); 106_780];
    assert_eq!(groups(&small, false).count(), 106_780usize.div_ceil(64));
    assert_eq!(groups(&small, true).count(), 106_780usize.div_ceil(256));
    assert!(groups(&small, true).all(|g| g.iter().map(|x| x.1).sum::<u64>() <= PACKED_BYTES));
    small[64].1 = MAX_BATCH_BYTES;
    assert_eq!(groups(&small, true).take(2).map(<[_]>::len).collect::<Vec<_>>(), [64, 1]);
    let keys = vec![("a".repeat(1024), 1); 1024];
    assert_eq!(groups(&keys, true).next().unwrap().len(), PACKED_NAME_BYTES / 1024);
}

#[tokio::test]
async fn packed_assets_both_directions_survive_smaller_peer_limits() {
    for pull in [false, true] {
        for limited in [false, true] {
            let mut sender = Peer::with_files(4 * PACKED_ASSETS + 29);
            let mut receiver = Peer::default();
            if limited {
                let reject = reject_above(128, status(413));
                if pull { sender.after_read = Some(reject); } else { receiver.before_write = Some(reject); }
            }
            let (local, remote) = if pull { (&receiver, &sender) } else { (&sender, &receiver) };
            let result = sync_listings_segmented(
                local, remote, &NoSegments, local.list().await.unwrap(), remote.list().await.unwrap(), &|_| {},
            ).await.unwrap();
            assert!(!result.incomplete);
            assert_eq!(result.pulled + result.pushed, 4 * PACKED_ASSETS as u64 + 29);
            assert_eq!(*sender.files.lock().unwrap(), *receiver.files.lock().unwrap());
            let calls = if pull { &sender.reads } else { &receiver.writes };
            let widths = calls.lock().unwrap().iter().map(Vec::len).collect::<Vec<_>>();
            if limited {
                assert_eq!(&widths[..3], &[512, 256, 128]);
                assert!(widths[2..].iter().all(|&n| n <= 128));
            } else {
                assert_eq!(widths, [512, 512, 512, 512, 29]);
            }
        }
    }
}

#[tokio::test]
async fn size_and_response_timeouts_split_in_both_directions_and_remember_the_limit() {
    for e in [status(413), status(408), status(504), offline("RESPONSE_TIMEOUT")] {
        for pull in [true, false] {
            let mut sender = Peer::with_files(128);
            let mut receiver = Peer::default();
            if pull {
                sender.after_read = Some(reject_above(16, e.clone()));
            } else {
                receiver.before_write = Some(reject_above(16, e.clone()));
            }
            let (local, remote) = if pull { (&receiver, &sender) } else { (&sender, &receiver) };
            let progress = Mutex::new(Vec::new());
            let counts = sync_blobs(local, remote, &|p| progress.lock().unwrap().push(p)).await.unwrap();
            assert!(!counts.incomplete);
            assert_eq!(if pull { counts.pulled } else { counts.pushed }, 128);
            assert_eq!(*sender.files.lock().unwrap(), *receiver.files.lock().unwrap());
            let calls = if pull { &sender.reads } else { &receiver.writes };
            let sizes: Vec<_> = calls.lock().unwrap().iter().map(Vec::len).collect();
            assert_eq!(sizes, [64, 32, 16, 16, 16, 16, 16, 16, 16, 16]);
            let progress = progress.into_inner().unwrap();
            assert!(progress.windows(2).all(|w| w[0].bytes <= w[1].bytes && w[0].files <= w[1].files));
            let last = progress.last().unwrap();
            assert_eq!((last.bytes, last.files), (512, 128));
        }
    }
}

#[tokio::test]
async fn medium_files_reuse_the_successful_byte_limit_after_a_timeout() {
    for pull in [true, false] {
        let mut source = Peer::with_files(4 * MAX_BATCH_ITEMS);
        let data = Bytes::from(vec![8; 64 * 1024]);
        for v in source.files.lock().unwrap().values_mut() { *v = data.clone(); }
        let mut target = Peer::default();
        let limit = reject_above(16, offline("RESPONSE_TIMEOUT"));
        if pull { source.after_read = Some(limit); } else { target.before_write = Some(limit); }
        let (a, b) = if pull { (&target, &source) } else { (&source, &target) };
        let counts = sync_blobs(a, b, &|_| {}).await.unwrap();
        assert!(!counts.incomplete);
        assert_eq!(counts.pulled + counts.pushed, 256);
        assert_eq!(*source.files.lock().unwrap(), *target.files.lock().unwrap());
        let calls = if pull { &source.reads } else { &target.writes };
        let sizes: Vec<_> = calls.lock().unwrap().iter().map(Vec::len).collect();
        assert_eq!(&sizes[..2], [64, 32]);
        assert_eq!(&sizes[2..], [16; 16]);
    }
}

#[tokio::test]
async fn only_a_capable_peer_retries_a_rejected_single_file_as_segments() {
    const KEY: &str = "assets/000001";
    struct Segments<'a> {
        source: &'a Peer,
        target: &'a Peer,
        pull: bool,
        calls: AtomicUsize,
    }
    impl SegmentSide for Segments<'_> {
        async fn transfer_large(
            &self, pull: bool, kind: Kind, name: &str, expected_size: u64,
            progress: &(dyn Fn(u64) + Send + Sync),
        ) -> Result<SegmentOutcome, SyncError> {
            self.calls.fetch_add(1, SeqCst);
            assert_eq!((pull, kind, name), (self.pull, Kind::Assets, KEY));
            let data = self.source.files.lock().unwrap()[name].clone();
            assert_eq!(data.len() as u64, expected_size);
            assert!(expected_size > 0 && expected_size <= MAX_BATCH_BYTES);
            progress(expected_size / 2);
            assert!(self.target.files.lock().unwrap().insert(name.into(), data).is_none());
            progress(expected_size);
            Ok(SegmentOutcome::Written)
        }
    }
    for pull in [true, false] {
        for (capable, size) in [(true, 3 * 1024 * 1024), (false, 3 * 1024 * 1024), (true, 0)] {
            let mut source = Peer::with_files(4);
            source.files.lock().unwrap().insert(KEY.into(), Bytes::from(vec![7; size]));
            let mut target = Peer::default();
            let reject: Fault = Box::new(|_, items| {
                if items.iter().any(|(k, _)| k == KEY) {
                    items.clear();
                    return Err(status(413));
                }
                Ok(())
            });
            if pull { source.after_read = Some(reject); } else { target.before_write = Some(reject); }
            let (a, b) = if pull { (&target, &source) } else { (&source, &target) };
            let seg = Segments { source: &source, target: &target, pull, calls: 0.into() };
            let progress = Mutex::new(Vec::new());
            let record = |p: Progress| progress.lock().unwrap().push(p);
            let result = if capable {
                sync_listings_segmented(a, b, &seg, a.list().await.unwrap(), b.list().await.unwrap(), &record).await
            } else {
                sync_blobs(a, b, &record).await
            };
            if !capable || size == 0 {
                assert_eq!(result.unwrap_err().status, Some(413));
                assert_eq!(seg.calls.load(SeqCst), 0);
                assert!(!target.files.lock().unwrap().contains_key(KEY));
                continue;
            }
            let counts = result.unwrap();
            assert!(!counts.incomplete);
            assert_eq!((counts.pulled, counts.pushed), if pull { (4, 0) } else { (0, 4) });
            assert_eq!(seg.calls.load(SeqCst), 1);
            assert_eq!(*source.files.lock().unwrap(), *target.files.lock().unwrap());
            let progress = progress.into_inner().unwrap();
            assert!(progress.windows(2).all(|w| w[0].bytes <= w[1].bytes));
            let last = progress.last().unwrap();
            assert_eq!((last.files, last.bytes), (4, size as u64 + 12));
            assert_eq!((last.files, last.bytes), (last.total_files, last.total_bytes));
        }
    }
}

#[tokio::test]
async fn an_uncertain_or_partial_post_replays_only_verified_missing_items() {
    for error in [None, Some(status(504)), Some(offline("INTERRUPTED")), Some(offline("RESPONSE_TIMEOUT"))] {
        for committed in [3, 7] {
            let sender = Peer::with_files(7);
            let fail = error.clone();
            let receiver = Peer {
                before_write: Some(Box::new(move |seq, data| {
                    if seq == 1 {
                        data.truncate(committed);
                        if let Some(e) = &fail { return Err(e.clone()); }
                    }
                    Ok(())
                })),
                ..Default::default()
            };
            let counts = sync_blobs(&sender, &receiver, &|_| {}).await.unwrap();
            assert_eq!(counts, Counts { pushed: 7, ..Default::default() });
            let writes = receiver.writes.lock().unwrap();
            let retried: Vec<_> = writes.iter().skip(1).flatten().cloned().collect();
            assert_eq!(retried, writes[0][committed..]);
            assert_eq!(*sender.files.lock().unwrap(), *receiver.files.lock().unwrap());
        }
    }
}

#[tokio::test]
async fn retry_only_missing_cut_or_ambiguous_rows_and_never_publish_truncation() {
    for persistent in [false, true] {
        let mut sender = Peer::with_files(6);
        sender.after_read = Some(Box::new(move |seq, payload| {
            if seq == 1 {
                payload.remove(5);
                payload[2].1 = Bytes::from_static(b"x");
                payload.push((payload[0].0.clone(), Bytes::from_static(b"oops")));
            } else if persistent {
                payload[1].1 = Bytes::new();
            }
            Ok(())
        }));
        let receiver = Peer::default();
        let last = Mutex::new(Progress::default());
        let result = sync_blobs(&receiver, &sender, &|p| *last.lock().unwrap() = p).await.unwrap();
        assert_eq!(result.incomplete, persistent);
        let reads = sender.reads.lock().unwrap();
        assert_eq!(reads.len(), 2);
        assert_eq!(reads[1], ["assets/000000", "assets/000002", "assets/000005"]);
        let last = last.into_inner().unwrap();
        assert_eq!((last.bytes, last.files), if persistent { (20, 5) } else { (24, 6) });
        let files = receiver.files.lock().unwrap();
        assert_eq!(files.contains_key("assets/000002"), !persistent);
        for (k, v) in files.iter() { assert_eq!(v, &sender.files.lock().unwrap()[k]); }
    }
}

#[tokio::test]
async fn verification_does_not_overwrite_a_concurrently_edited_file_even_of_the_same_size() {
    let sender = Peer::with_files(4);
    let receiver = Peer {
        before_write: Some(Box::new(|_, data| {
            data[0].1 = Bytes::from_static(b"edit");
            Err(offline("INTERRUPTED"))
        })),
        ..Default::default()
    };
    let last = Mutex::new(Progress::default());
    let counts = sync_blobs(&sender, &receiver, &|p| *last.lock().unwrap() = p).await.unwrap();
    assert!(counts.incomplete);
    assert_eq!(receiver.writes.lock().unwrap().len(), 1);
    assert_eq!(&receiver.files.lock().unwrap()["assets/000000"][..], b"edit");
    let last = last.into_inner().unwrap();
    assert!(last.files < last.total_files && last.bytes < last.total_bytes);
}

#[tokio::test]
async fn retries_are_bounded_and_transport_auth_and_pause_errors_never_split() {
    let check = |pull: bool, e: SyncError, expected: Vec<usize>| async move {
        let mut sender = Peer::with_files(64);
        let mut receiver = Peer::default();
        if pull { sender.after_read = Some(reject_above(0, e.clone())); }
        else { receiver.before_write = Some(reject_above(0, e.clone())); }
        let (local, remote) = if pull { (&receiver, &sender) } else { (&sender, &receiver) };
        let err = sync_blobs(local, remote, &|_| {}).await.unwrap_err();
        assert_eq!((err.code, err.status), (e.code, e.status));
        let calls = if pull { &sender.reads } else { &receiver.writes };
        assert_eq!(calls.lock().unwrap().iter().map(Vec::len).collect::<Vec<_>>(), expected);
    };
    for pull in [true, false] {
        for e in [status(401), status(403), status(423), status(500), SyncError::coded("paused", "SYNC_PAUSED")] {
            check(pull, e, vec![64]).await;
        }
        check(pull, status(413), vec![64, 32, 16, 8, 4, 2, 1]).await;
        check(pull, offline("RESPONSE_TIMEOUT"), vec![64, 32, 16, 8]).await;
    }
    tokio::join!(
        check(true, offline("CONNECTION_REFUSED"), vec![64; 3]),
        check(false, offline("CONNECT_TIMEOUT"), vec![64; 3]),
    );
}

#[tokio::test]
async fn a_slow_or_failed_prefetch_cannot_hide_or_cancel_a_finished_write() {
    for (slow, count) in [(false, 65), (true, 65), (false, 256), (true, 256)] {
        let mut sender = Peer::with_files(count);
        sender.wait_for_first = slow.then(Notify::new);
        sender.after_read = Some(Box::new(|seq, _| if seq == 2 { Err(status(403)) } else { Ok(()) }));
        let receiver = Peer::default();
        let notify = |p: Progress| {
            if p.files == 64 {
                if let Some(n) = &sender.wait_for_first { n.notify_one(); }
            }
        };
        let error = tokio::time::timeout(std::time::Duration::from_secs(2), sync_blobs(&receiver, &sender, &notify))
            .await.expect("progress must not depend on the next read").unwrap_err();
        assert_eq!(error.status, Some(403));
        assert_eq!(receiver.files.lock().unwrap().len(), 64);
        assert!(sender.reads.lock().unwrap().len() <= 3);
    }
}

fn listed_assets(kv: &Kv) -> Listing {
    Listing {
        assets: crate::assets::list_sync_blobs(kv).unwrap().into_iter().map(|(k, n)| (k, n as u64)).collect(),
        ..Default::default()
    }
}

#[tokio::test]
async fn missing_chunks_or_gaps_cannot_publish_an_apparently_complete_file_or_a_marker() {
    let kv = Arc::new(Kv::open_in_memory(4096).unwrap());
    for key in ["literal", "whole", "partial", "missing", "gap", "bad-type"] {
        kv.set(&format!("assets/{key}"), crate::kv::CHUNK_MARKER).unwrap();
    }
    kv.lock().execute_batch(
        "INSERT INTO chunks (hash,data) VALUES ('a',x'6162'),('b',x'63'),('text','oops');
         INSERT INTO manifest_chunks (manifest_key,seq,hash) VALUES
            ('assets/whole',0,'a'),('assets/whole',1,'b'),
            ('assets/partial',0,'a'),('assets/partial',1,'gone'),
            ('assets/missing',0,'gone'),('assets/gap',0,'a'),('assets/gap',2,'b'),
            ('assets/bad-type',0,'text');",
    ).unwrap();
    let here = listed_assets(&kv);
    let source = LocalBlobs { kv, save_dir: PathBuf::new() };
    let target = Peer::default();
    let result = sync_listings(&source, &target, here, Listing::default(), &|_| {}).await.unwrap();
    assert!(result.incomplete);
    let files = target.files.lock().unwrap();
    assert_eq!(&files["assets/literal"][..], crate::kv::CHUNK_MARKER);
    assert_eq!(&files["assets/whole"][..], b"abc");
    assert_eq!(files.keys().cloned().collect::<Vec<_>>(), ["assets/literal", "assets/whole"]);
    assert_eq!(result.pushed, 2);
}

#[tokio::test]
async fn legacy_sqlite_text_lengths_are_utf8_bytes_on_full_and_incremental_listings() {
    let kv = Arc::new(Kv::open_in_memory(4096).unwrap());
    let key = "inlay_meta/chat";
    let text = "{\"name\":\"한글 😀\"}";
    kv.lock().execute("INSERT INTO kv (key,value) VALUES (?1,?2)", rusqlite::params![key, text]).unwrap();
    let here = listed_assets(&kv);
    let incremental: u64 = kv.lock().query_row(crate::assets::LOGICAL_SIZE_SQL,
        rusqlite::params![crate::kv::CHUNK_MARKER, key], |r| r.get(0)).unwrap();
    assert_eq!((here.assets[0].1, incremental), (text.len() as u64, text.len() as u64));
    let source = LocalBlobs { kv, save_dir: PathBuf::new() };
    let target = Peer::default();
    let result = sync_listings(&source, &target, here, Listing::default(), &|_| {}).await.unwrap();
    assert_eq!(result, Counts { pushed: 1, ..Default::default() });
    assert_eq!(&target.files.lock().unwrap()[key][..], text.as_bytes());
}
