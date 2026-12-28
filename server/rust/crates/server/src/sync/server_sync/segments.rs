//! Bidirectional segmented transfer and resume for large sync files
//! and smaller files rejected with HTTP 413 by a size-limited link.
//!
//! Runs exclusively over the existing authenticated `/api/sync/blobs/read` and
//! `/api/sync/blobs/write` routes (preserving LAN allowlists, pairing auth,
//! pause/format gates, no-compression media handling, and live transfer meters)
//! for peers that explicitly advertise `blobSegments`. Legacy v1.6.2
//! and earlier peers never receive segmented requests.

mod staging;
#[cfg(test)]
mod tests;

use super::*;
use blobs::{Kind, LocalBlobs, SegmentOutcome, SegmentSide};
use bytes::Bytes;
use staging::{ChunkWriteOutcome, Direction, StagingStore, VerifyOutcome, is_sha256_hex, parse_u64};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::sync::atomic::{AtomicU64, Ordering};

pub(super) const CAPABILITY_HEADER: &str = "x-risu-blob-segments";
pub(super) const SEGMENT_HEADER: &str = "x-risu-blob-segment";
pub(super) const DEFAULT_SEGMENT_CHUNK: u64 = 2 * 1024 * 1024;
pub(super) const MAX_SEGMENT_CHUNK: usize = 4 * 1024 * 1024;
const MAX_SEGMENT_REQUEST_BYTES: u64 = MAX_SEGMENT_CHUNK as u64 + 64 * 1024;
const SOURCE_READ_PIECE: usize = 256 * 1024;
const SOURCE_HASH_CACHE_CAP: usize = 64;

/// Reject obviously oversized segmented requests without buffering their body.
/// Drains up to a small bounded prefix so the sender receives the 413 response
/// cleanly on Windows/TCP instead of an abrupt connection reset.
pub(super) async fn reject_oversized(req: Request) -> Resp {
    use futures_util::StreamExt;
    const MAX_DRAIN: usize = MAX_SEGMENT_CHUNK + 2 * 1024 * 1024;
    let mut drained = 0usize;
    let mut stream = req.into_body().into_data_stream();
    while drained < MAX_DRAIN {
        match stream.next().await {
            Some(Ok(chunk)) => drained = drained.saturating_add(chunk.len()),
            _ => break,
        }
    }
    express::error(413, "request entity too large")
}

/// Reject obviously oversized segmented requests before reading their body.
pub(super) fn request_too_large(headers: &axum::http::HeaderMap) -> bool {
    header_str(headers, "content-length")
        .and_then(|v| v.trim().parse::<u64>().ok())
        .is_some_and(|n| n > MAX_SEGMENT_REQUEST_BYTES)
}

fn parse_kind(v: &Value) -> Option<Kind> {
    match v.as_str()? {
        "assets" => Some(Kind::Assets),
        "inlays" => Some(Kind::Inlays),
        _ => None,
    }
}

fn is_valid_name(kind: Kind, name: &str) -> bool {
    match kind {
        Kind::Assets => blobs::is_asset_key(name),
        Kind::Inlays => blobs::is_inlay_name(name),
    }
}

fn now_ms_u64() -> u64 {
    crate::auth::now_ms().max(0) as u64
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum SourceStamp {
    Asset(crate::assets::SyncBlobMeta),
    Inlay {
        len: u64,
        modified_ns: u128,
        ident: (u64, u64),
    },
}

fn inlay_stamp(md: &std::fs::Metadata) -> SourceStamp {
    let modified_ns = md
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    #[cfg(unix)]
    let ident = {
        use std::os::unix::fs::MetadataExt;
        (md.dev(), md.ino())
    };
    #[cfg(not(unix))]
    let ident = {
        let created_ns = md
            .created()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        ((created_ns >> 64) as u64, created_ns as u64)
    };
    SourceStamp::Inlay { len: md.len(), modified_ns, ident }
}

type SourceCacheKey = (PathBuf, &'static str, String);

static SOURCE_HASH_CACHE: LazyLock<Mutex<IndexMap<SourceCacheKey, (SourceStamp, String)>>> =
    LazyLock::new(|| Mutex::new(IndexMap::new()));

fn cache_put_hash(save_dir: &Path, kind: Kind, name: &str, stamp: SourceStamp, sha256: String) {
    let mut cache = SOURCE_HASH_CACHE.lock_or_recover();
    let key = (save_dir.to_path_buf(), kind.name(), name.to_owned());
    cache.shift_remove(&key);
    if cache.len() >= SOURCE_HASH_CACHE_CAP {
        cache.shift_remove_index(0);
    }
    cache.insert(key, (stamp, sha256));
}

fn cache_get_hash(save_dir: &Path, kind: Kind, name: &str, stamp: &SourceStamp) -> Option<String> {
    let cache = SOURCE_HASH_CACHE.lock_or_recover();
    let key = (save_dir.to_path_buf(), kind.name(), name.to_owned());
    cache.get(&key).filter(|(s, _)| s == stamp).map(|(_, h)| h.clone())
}

fn hash_local_source(store: &LocalBlobs, kind: Kind, name: &str) -> Result<Option<(u64, SourceStamp, String)>, String> {
    if !is_valid_name(kind, name) {
        return Ok(None);
    }
    match kind {
        Kind::Assets => {
            let Some((meta, digest)) = crate::assets::hash_sync_blob(&store.kv, name).map_err(|e| e.to_string())? else {
                return Ok(None);
            };
            let len = meta.len;
            Ok(Some((len, SourceStamp::Asset(meta), hex::encode(digest))))
        }
        Kind::Inlays => {
            let path = crate::inlays::InlayStore::new(&store.save_dir).dir().join(name);
            let md = match std::fs::symlink_metadata(&path) {
                Ok(m) if m.is_file() => m,
                Ok(_) => return Ok(None),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(e) => return Err(e.to_string()),
            };
            let mut f = match File::open(&path) {
                Ok(f) => f,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(e) => return Err(e.to_string()),
            };
            let before = inlay_stamp(&f.metadata().map_err(|e| e.to_string())?);
            let expected_len = md.len();
            let mut hasher = Sha256::new();
            let mut buf = vec![0u8; SOURCE_READ_PIECE];
            let mut total = 0u64;
            loop {
                match f.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        hasher.update(&buf[..n]);
                        total += n as u64;
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(e) => return Err(e.to_string()),
                }
            }
            let after = inlay_stamp(&f.metadata().map_err(|e| e.to_string())?);
            if before != after || total != expected_len {
                return Err("SYNC_SEGMENT_SOURCE_CHANGED".into());
            }
            Ok(Some((total, before, hex::encode(hasher.finalize()))))
        }
    }
}

fn read_local_chunk(
    store: &LocalBlobs,
    kind: Kind,
    name: &str,
    offset: u64,
    max_len: usize,
) -> Result<Option<(u64, SourceStamp, Vec<u8>)>, String> {
    if !is_valid_name(kind, name) {
        return Ok(None);
    }
    match kind {
        Kind::Assets => {
            let Some((meta, data)) = crate::assets::read_sync_range(&store.kv, name, offset, max_len).map_err(|e| e.to_string())? else {
                return Ok(None);
            };
            let len = meta.len;
            Ok(Some((len, SourceStamp::Asset(meta), data)))
        }
        Kind::Inlays => {
            let path = crate::inlays::InlayStore::new(&store.save_dir).dir().join(name);
            let md = match std::fs::symlink_metadata(&path) {
                Ok(m) if m.is_file() => m,
                Ok(_) => return Ok(None),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(e) => return Err(e.to_string()),
            };
            let mut f = match File::open(&path) {
                Ok(f) => f,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(e) => return Err(e.to_string()),
            };
            let before = inlay_stamp(&f.metadata().map_err(|e| e.to_string())?);
            let total_len = md.len();
            if offset >= total_len || max_len == 0 {
                return Ok(Some((total_len, before, Vec::new())));
            }
            let want = (total_len - offset).min(max_len as u64) as usize;
            let mut buf = vec![0u8; want];
            f.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
            f.read_exact(&mut buf).map_err(|e| {
                if e.kind() == std::io::ErrorKind::UnexpectedEof {
                    "SYNC_SEGMENT_SOURCE_CHANGED".to_owned()
                } else {
                    e.to_string()
                }
            })?;
            let after = inlay_stamp(&f.metadata().map_err(|e| e.to_string())?);
            if before != after {
                return Err("SYNC_SEGMENT_SOURCE_CHANGED".into());
            }
            Ok(Some((total_len, before, buf)))
        }
    }
}

fn target_exists_nonempty(store: &LocalBlobs, kind: Kind, name: &str) -> Result<bool, String> {
    if !is_valid_name(kind, name) {
        return Ok(false);
    }
    match kind {
        Kind::Assets => Ok(crate::assets::sync_blob_meta(&store.kv, name)
            .map_err(|e| e.to_string())?
            .is_some_and(|m| m.len > 0)),
        Kind::Inlays => Ok(crate::inlays::InlayStore::new(&store.save_dir)
            .raw_file_size(name)
            .map_err(|e| e.to_string())?
            .is_some_and(|sz| sz > 0)),
    }
}

fn commit_staged_file(store: &LocalBlobs, kind: Kind, name: &str, expected_len: u64, part_path: &Path) -> Result<bool, String> {
    match kind {
        Kind::Assets => {
            let mut f = File::open(part_path).map_err(|e| e.to_string())?;
            crate::assets::write_stream_if_missing(&store.kv, name, expected_len, &mut f).map_err(|e| e.to_string())
        }
        Kind::Inlays => crate::inlays::InlayStore::new(&store.save_dir)
            .commit_staged_raw_if_missing(name, part_path)
            .map_err(|e| e.to_string()),
    }
}

fn bad_request(msg: &str) -> Resp {
    json_resp(400, jsobj! {"error" => msg, "code" => "SYNC_SEGMENT_INVALID"})
}

fn source_changed_resp() -> Resp {
    json_resp(409, jsobj! {"error" => "Source file changed during transfer", "code" => "SYNC_SEGMENT_SOURCE_CHANGED"})
}

fn not_found_resp() -> Resp {
    json_resp(404, jsobj! {"error" => "Source file not found", "code" => "SYNC_SEGMENT_NOT_FOUND"})
}

fn packed_no_transform(v: &Value) -> Resp {
    let mut resp = express::bytes(200, "application/octet-stream", crate::risusave::pack(v));
    resp.headers_mut().insert(axum::http::header::CACHE_CONTROL, axum::http::HeaderValue::from_static("no-transform"));
    resp
}

// ── Server handlers (called from peer_routes::{blobs_read, blobs_write}) ──

pub(super) async fn handle_read(
    s: &Arc<Sync>,
    device: &Value,
    meter: Arc<transfer::Meter>,
    body: Value,
) -> Resp {
    if !body.as_obj().is_some_and(|o| !o.has_duplicate_keys()) {
        return bad_request("Malformed segment read envelope");
    }
    let seg = body.get("segment");
    if !seg.as_obj().is_some_and(|o| !o.has_duplicate_keys()) || seg.get("v").as_f64() != Some(1.0) {
        return bad_request("Malformed segment read request");
    }
    let Some(op) = seg.get("op").as_str().map(str::to_owned) else {
        return bad_request("Missing segment read op");
    };
    let Some(kind) = parse_kind(seg.get("kind")) else {
        return bad_request("Invalid segment kind");
    };
    let Some(name) = seg.get("name").as_str().filter(|n| is_valid_name(kind, n)).map(str::to_owned) else {
        return bad_request("Invalid segment file name");
    };
    let did = device.get("deviceId").as_str().unwrap_or("").to_owned();

    match op.as_str() {
        "head" => {
            let expected_size = if seg.get("expectedSize").is_nullish() {
                None
            } else {
                let Some(sz) = parse_u64(seg.get("expectedSize")).filter(|n| *n > 0) else {
                    return bad_request("Invalid expectedSize");
                };
                Some(sz)
            };
            let res = s
                .blocking(move |s| -> Result<Option<(u64, String)>, String> {
                    let lb = local_blobs(s);
                    let hashed = hash_local_source(&lb, kind, &name)?;
                    if let Some((size, stamp, sha256)) = hashed {
                        cache_put_hash(&lb.save_dir, kind, &name, stamp, sha256.clone());
                        Ok(Some((size, sha256)))
                    } else {
                        Ok(None)
                    }
                })
                .await;
            match res {
                Ok(Some((size, sha256))) => {
                    if size == 0 || expected_size.is_some_and(|exp| exp != size) {
                        return source_changed_resp();
                    }
                    packed_no_transform(&jsobj! {
                        "v" => 1.0,
                        "size" => size as f64,
                        "sha256" => sha256.as_str(),
                        "chunkSize" => DEFAULT_SEGMENT_CHUNK as f64,
                    })
                }
                Ok(None) => not_found_resp(),
                Err(e) if e == "SYNC_SEGMENT_SOURCE_CHANGED" => source_changed_resp(),
                Err(e) => err_resp(e),
            }
        }
        "chunk" => {
            let Some(offset) = parse_u64(seg.get("offset")) else {
                return bad_request("Invalid segment offset");
            };
            let Some(length) = parse_u64(seg.get("length")).filter(|n| *n >= 1 && *n <= MAX_SEGMENT_CHUNK as u64) else {
                return bad_request("Invalid segment length");
            };
            let Some(expected_size) = parse_u64(seg.get("expectedSize")).filter(|n| *n > 0 && offset < *n) else {
                return bad_request("Invalid segment expectedSize");
            };
            let Some(expected_sha256) = seg.get("expectedSha256").as_str().filter(|h| is_sha256_hex(h)).map(str::to_owned) else {
                return bad_request("Invalid expectedSha256");
            };
            let want = length.min(expected_size - offset) as usize;
            let name_for_ticket = name.clone();
            let sha_for_reply = expected_sha256.clone();
            let read_res = s
                .blocking(move |s| -> Result<Result<Vec<u8>, Resp>, String> {
                    let lb = local_blobs(s);
                    let Some((total_size, stamp, data)) = read_local_chunk(&lb, kind, &name, offset, want)? else {
                        return Ok(Err(not_found_resp()));
                    };
                    if total_size != expected_size || data.len() != want {
                        return Ok(Err(source_changed_resp()));
                    }
                    let Some(known) = cache_get_hash(&lb.save_dir, kind, &name, &stamp) else {
                        // A restart or cache eviction loses the head. A multi-GiB
                        // rehash here can exceed the chunk timeout several times.
                        return Err("SYNC_SEGMENT_REHEAD".into());
                    };
                    if known != expected_sha256 {
                        return Ok(Err(source_changed_resp()));
                    }
                    Ok(Ok(data))
                })
                .await;
            let slot = StagingStore::slot_id(Direction::Pull, &did, kind, &name_for_ticket);
            let failed = |response| {
                s.vol.lock_or_recover().activity.interrupt_segment(&slot);
                response
            };
            let data = match read_res {
                Ok(Ok(d)) => d,
                Err(e) if e == "SYNC_SEGMENT_REHEAD" => return json_resp(409, jsobj! {"error" => "Refresh file identity", "code" => "SYNC_SEGMENT_REHEAD"}),
                Ok(Err(resp)) => return failed(resp),
                Err(e) if e == "SYNC_SEGMENT_SOURCE_CHANGED" => return failed(source_changed_resp()),
                Err(e) => return failed(err_resp(e)),
            };
            // A lost final response may already have been fully served. Keep
            // that same history entry; a fresh request starting at zero is new.
            let last = offset + want as u64 == expected_size;
            let ticket = if last && offset > 0 && s.vol.lock_or_recover().activity.provided_segment(&slot, &sha_for_reply) {
                activity::Ticket::default()
            } else {
                s.track_segment(
                    &did, activity::Flow::Send, activity::Batch::segment(kind, &name_for_ticket, expected_size),
                    &slot, &sha_for_reply, &meter,
                )
            };
            let packed_res = tokio::task::spawn_blocking(move || {
                let chunk_sha = hex::encode(Sha256::digest(&data));
                let payload = jsobj! {
                    "v" => 1.0,
                    "offset" => offset as f64,
                    "size" => expected_size as f64,
                    "sha256" => sha_for_reply.as_str(),
                    "chunkSha256" => chunk_sha.as_str(),
                    "data" => Value::Bin(Bytes::from(data)),
                };
                crate::risusave::pack(&payload)
            })
            .await;
            let bytes = match packed_res {
                Ok(b) => b,
                Err(e) => return err_resp(e.to_string()),
            };
            let mut remaining = bytes.len();
            let mut resp = express::bytes(200, "application/octet-stream", bytes);
            resp.headers_mut().insert(axum::http::header::CACHE_CONTROL, axum::http::HeaderValue::from_static("no-transform"));
            // Hold the ticket until the body has actually been consumed, even
            // for a final chunk too small for a nonzero byte meter. A cancelled
            // stream drops the ticket as interrupted. The peer alone can
            // confirm its own disk write.
            let mut pending = Some(ticket);
            meter.send(resp).map(move |body| {
                use futures_util::StreamExt;
                axum::body::Body::from_stream(body.into_data_stream().inspect(move |frame| {
                    if let Ok(data) = frame {
                        remaining = remaining.saturating_sub(data.len());
                        if remaining == 0 {
                            if let Some(t) = pending.take() {
                                t.finish(if last { "provided" } else { "working" });
                            }
                        }
                    }
                }))
            })
        }
        _ => bad_request("Unsupported segment read op"),
    }
}

pub(super) async fn handle_write(
    s: &Arc<Sync>,
    device: &Value,
    permit: peer_routes::PeerPermit,
    meter: Arc<transfer::Meter>,
    body: Value,
) -> Resp {
    if !body.as_obj().is_some_and(|o| !o.has_duplicate_keys()) {
        return bad_request("Malformed segment write envelope");
    }
    let seg = body.get("segment");
    if !seg.as_obj().is_some_and(|o| !o.has_duplicate_keys()) || seg.get("v").as_f64() != Some(1.0) {
        return bad_request("Malformed segment write request");
    }
    let Some(op) = seg.get("op").as_str().map(str::to_owned) else {
        return bad_request("Missing segment write op");
    };
    let Some(kind) = parse_kind(seg.get("kind")) else {
        return bad_request("Invalid segment kind");
    };
    let Some(name) = seg.get("name").as_str().filter(|n| is_valid_name(kind, n)).map(str::to_owned) else {
        return bad_request("Invalid segment file name");
    };
    let Some(size) = parse_u64(seg.get("size")).filter(|n| *n > 0) else {
        return bad_request("Invalid segment size");
    };
    let Some(sha256) = seg.get("sha256").as_str().filter(|h| is_sha256_hex(h)).map(str::to_owned) else {
        return bad_request("Invalid segment sha256");
    };
    let peer_id = device.get("deviceId").as_str().unwrap_or("").to_owned();
    if peer_id.is_empty() {
        return json_resp(401, jsobj! {"error" => "Unknown sync device", "code" => "SYNC_UNAUTHORIZED"});
    }

    // Parse op-specific fields up front before spawning blocking work.
    enum WriteOp {
        Status,
        Abort,
        Commit,
        Chunk {
            offset: u64,
            data: Bytes,
            chunk_sha256: String,
            finish: bool,
        },
    }
    let parsed_op = match op.as_str() {
        "status" => WriteOp::Status,
        "abort" => WriteOp::Abort,
        "commit" => WriteOp::Commit,
        "chunk" => {
            let Some(offset) = parse_u64(seg.get("offset")) else {
                return bad_request("Invalid chunk offset");
            };
            let Some(data) = blobs::bytes_of(seg.get("data")).filter(|b| !b.is_empty() && b.len() <= MAX_SEGMENT_CHUNK) else {
                return bad_request("Invalid chunk data");
            };
            if offset.checked_add(data.len() as u64).is_none_or(|end| end > size) {
                return bad_request("Chunk out of file bounds");
            }
            let Some(chunk_sha256) = seg.get("chunkSha256").as_str().filter(|h| is_sha256_hex(h)).map(str::to_owned) else {
                return bad_request("Invalid chunkSha256");
            };
            let finish = seg.get("finish").as_bool() == Some(true);
            WriteOp::Chunk { offset, data, chunk_sha256, finish }
        }
        _ => return bad_request("Unsupported segment write op"),
    };
    drop(body);

    let peer_for_inbound = peer_id.clone();
    let outcome = s
        .blocking(move |s| -> Result<Resp, Resp> {
            let check_permit = |s: &Sync, check_writes: bool| -> Result<(), Resp> {
                if !permit.paired(s) {
                    return Err(json_resp(401, jsobj! {"error" => "Pairing removed", "code" => "SYNC_UNAUTHORIZED"}));
                }
                if check_writes && !s.writes_allowed() {
                    return Err(json_resp(409, jsobj! {"error" => "Sync paused before file write", "code" => "SYNC_PAUSED"}));
                }
                Ok(())
            };

            let lb = local_blobs(s);
            let staging = StagingStore::new(&lb.save_dir);
            let slot_id = StagingStore::slot_id(Direction::Push, &peer_id, kind, &name);
            let guard = staging.acquire_slot(&slot_id);
            let _slot_lock = guard.lock();

            if matches!(parsed_op, WriteOp::Abort) {
                check_permit(s, false)?;
                staging.remove_slot(&slot_id);
                s.vol.lock_or_recover().activity.interrupt_segment(&slot_id);
                return Ok(json_resp(200, jsobj! {"v" => 1.0, "aborted" => true}));
            }

            if let Err(e) = check_permit(s, true) {
                s.vol.lock_or_recover().activity.interrupt_segment(&slot_id);
                return Err(e);
            }

            if target_exists_nonempty(&lb, kind, &name).map_err(err_resp)? {
                staging.remove_slot(&slot_id);
                s.vol.lock_or_recover().activity.interrupt_segment(&slot_id);
                return Ok(json_resp(200, jsobj! {
                    "v" => 1.0,
                    "alreadyExists" => true,
                    "committed" => false,
                    "written" => 0.0,
                }));
            }

            let ticket = s.track_segment(
                &peer_id, activity::Flow::Receive, activity::Batch::segment(kind, &name, size),
                &slot_id, &sha256, &meter,
            );
            let finalize = |s: &Sync, ticket: activity::Ticket| -> Result<Resp, Resp> {
                match staging.verify_complete(&slot_id, &peer_id, kind, &name, size, &sha256).map_err(err_resp)? {
                    VerifyOutcome::Incomplete(actual) => {
                        return Ok(json_resp(200, jsobj! {
                            "v" => 1.0,
                            "offsetMismatch" => true,
                            "offset" => actual as f64,
                            "committed" => false,
                            "written" => 0.0,
                        }));
                    }
                    VerifyOutcome::HashMismatch => {
                        return Err(json_resp(409, jsobj! {
                            "error" => "Staged file integrity check failed",
                            "code" => "SYNC_SEGMENT_HASH_MISMATCH",
                        }));
                    }
                    VerifyOutcome::Verified(part_path) => {
                        // Recheck pairing & write gate immediately before publishing to storage.
                        check_permit(s, true)?;
                        let written = commit_staged_file(&lb, kind, &name, size, &part_path).map_err(err_resp)?;
                        staging.remove_slot(&slot_id);
                        if written {
                            ticket.files(1);
                            *s.vol.lock_or_recover().inbound_files.entry(peer_for_inbound.clone()).or_insert(0.0) += 1.0;
                        } else {
                            ticket.finish("skipped");
                        }
                        Ok(json_resp(200, jsobj! {
                            "v" => 1.0,
                            "offset" => size as f64,
                            "committed" => written,
                            "written" => if written { 1.0 } else { 0.0 },
                            "alreadyExists" => !written,
                        }))
                    }
                }
            };

            let now = now_ms_u64();
            match parsed_op {
                WriteOp::Status => {
                    let offset = staging
                        .prepare_resume(&slot_id, &peer_id, kind, &name, size, &sha256, now)
                        .map_err(err_resp)?;
                    ticket.finish("working");
                    Ok(json_resp(200, jsobj! {
                        "v" => 1.0,
                        "offset" => offset as f64,
                        "chunkSize" => DEFAULT_SEGMENT_CHUNK as f64,
                        "alreadyExists" => false,
                    }))
                }
                WriteOp::Chunk { offset, data, chunk_sha256, finish } => {
                    if hex::encode(Sha256::digest(&data)) != chunk_sha256 {
                        return Err(json_resp(400, jsobj! {
                            "error" => "Segment chunk digest mismatch",
                            "code" => "SYNC_SEGMENT_BAD_CHUNK",
                        }));
                    }
                    match staging
                        .write_chunk(&slot_id, &peer_id, kind, &name, size, &sha256, offset, &data, now)
                        .map_err(err_resp)?
                    {
                        ChunkWriteOutcome::OffsetMismatch { expected } => Ok(json_resp(200, jsobj! {
                            "v" => 1.0,
                            "offsetMismatch" => true,
                            "offset" => expected as f64,
                            "committed" => false,
                            "written" => 0.0,
                        })),
                        ChunkWriteOutcome::Corrupt => Err(json_resp(409, jsobj! {
                            "error" => "Staged segment corruption detected",
                            "code" => "SYNC_SEGMENT_CORRUPT",
                        })),
                        ChunkWriteOutcome::Advanced(written) => {
                            if finish && written == size {
                                finalize(s, ticket)
                            } else {
                                ticket.finish("working");
                                Ok(json_resp(200, jsobj! {
                                    "v" => 1.0,
                                    "offset" => written as f64,
                                    "committed" => false,
                                    "written" => 0.0,
                                    "alreadyExists" => false,
                                }))
                            }
                        }
                    }
                }
                WriteOp::Commit => finalize(s, ticket),
                WriteOp::Abort => unreachable!(),
            }
        })
        .await;

    match outcome {
        Ok(resp) | Err(resp) => resp,
    }
}

// ── Client transfer coordinator (implements blobs::SegmentSide) ───────────

pub(super) struct Transfer<'a> {
    sync: Arc<Sync>,
    store: LocalBlobs,
    remote: &'a Remote,
    peer: String,
    token: String,
    chunk_size: AtomicU64,
}

impl<'a> Transfer<'a> {
    pub(super) fn new(sync: Arc<Sync>, store: LocalBlobs, remote: &'a Remote, peer: &str, token: &str) -> Self {
        Self {
            sync,
            store,
            remote,
            peer: peer.to_owned(),
            token: token.to_owned(),
            chunk_size: AtomicU64::new(DEFAULT_SEGMENT_CHUNK),
        }
    }

    #[cfg(test)]
    fn with_chunk_size(self, chunk_size: u64) -> Self {
        self.chunk_size.store(chunk_size.clamp(1, MAX_SEGMENT_CHUNK as u64), Ordering::Relaxed);
        self
    }

    // Keep the negotiated limit across files in this pass. A proxy can
    // reject a short final chunk too, so shrink the actual request and
    // retry only its unacknowledged offset. No retry below the floor.
    fn shrink_after_413(&self, error: &SyncError, attempted: u64) -> bool {
        const FLOOR: u64 = 64 * 1024;
        if error.status != Some(413) || attempted <= FLOOR {
            return false;
        }
        self.chunk_size.fetch_min((attempted / 2).max(FLOOR), Ordering::Relaxed);
        true
    }

    // Retain the whole-file direction through disk I/O and retry backoff,
    // when no HTTP body exists. Keep names exclusively in the activity feed.
    fn show_stage(&self, pull: bool, stage: Option<&'static str>) {
        {
            let mut vol = self.sync.vol.lock_or_recover();
            let Some(p) = vol.progress.as_mut().filter(|p|
                p.get("phase").as_str() == Some("files") && p.get("peerId").as_str() == Some(self.peer.as_str())
            ) else { return };
            p.set("segmented", Value::Bool(true));
            p.set("direction", if pull { "receive" } else { "send" }.into());
            if let Some(stage) = stage {
                p.set("segmentState", stage.into());
            } else {
                p.delete("segmentState");
            }
        }
        self.sync.notify_activity();
    }

    async fn retry<F, Fut>(&self, pull: bool, mut op: F) -> Result<Value, SyncError>
    where
        F: FnMut() -> Fut,
        Fut: std::future::Future<Output = Result<Value, SyncError>>,
    {
        blobs::with_transient_retry(|| {
            let request = op();
            async move {
                let response = request.await;
                if response.as_ref().is_err_and(|e| e.offline) {
                    self.show_stage(pull, Some("retrying"));
                }
                response
            }
        }).await
    }

    async fn check_allowed(&self) -> Result<(), SyncError> {
        let peer = self.peer.clone();
        let token = self.token.clone();
        self.sync
            .blocking(move |s| {
                if !s.writes_allowed() || s.get_peers().get(&peer).get("token").as_str() != Some(&token) {
                    Err(SyncError::coded("Sync paused during file transfer", "SYNC_PAUSED"))
                } else {
                    Ok(())
                }
            })
            .await
    }

    // Only a head request may trigger a full source scan. Its time budget
    // is intentionally longer than the silence limit of an individual chunk.
    async fn pull_head(&self, kind: Kind, name: &str, expected_size: u64) -> Result<Option<(String, u64)>, SyncError> {
        self.check_allowed().await?;
        let head_req = jsobj! {
            "segment" => jsobj! {
                "v" => 1.0,
                "op" => "head",
                "kind" => kind.name(),
                "name" => name,
                "expectedSize" => expected_size as f64,
            }
        };
        let head = match self.retry(true, || self.remote.segment_read(head_req.clone(), HEAVY_REQUEST_TIMEOUT)).await {
            Ok(v) => v,
            Err(e) if matches!(e.code.as_deref(), Some("SYNC_SEGMENT_NOT_FOUND" | "SYNC_SEGMENT_SOURCE_CHANGED")) => {
                return Ok(None);
            }
            Err(e) => return Err(e),
        };
        let Some(remote_size) = parse_u64(head.get("size")) else {
            return Err(SyncError::new("invalid segment head size"));
        };
        let Some(sha256) = head.get("sha256").as_str().filter(|h| is_sha256_hex(h)).map(str::to_owned) else {
            return Err(SyncError::new("invalid segment head digest"));
        };
        if remote_size != expected_size {
            return Ok(None);
        }
        let server_chunk = parse_u64(head.get("chunkSize")).unwrap_or(DEFAULT_SEGMENT_CHUNK);
        let server_chunk = server_chunk.clamp(1, MAX_SEGMENT_CHUNK as u64);
        Ok(Some((sha256, server_chunk)))
    }

    async fn pull_large(
        &self,
        kind: Kind,
        name: &str,
        expected_size: u64,
        on_chunk_bytes: &(dyn Fn(u64) + Send + std::marker::Sync),
    ) -> Result<SegmentOutcome, SyncError> {
        if expected_size == 0 || !is_valid_name(kind, name) {
            return Ok(SegmentOutcome::Incomplete);
        }
        self.check_allowed().await?;

        let slot_id = StagingStore::slot_id(Direction::Pull, &self.peer, kind, name);
        // Pin this slot across network waits without holding a blocking
        // mutex. Concurrent cleanup must not evict a large ongoing pull.
        let _pin = StagingStore::new(&self.store.save_dir).acquire_slot(&slot_id);
        let store = self.store.clone();
        let name_owned = name.to_owned();
        let slot_for_check = slot_id.clone();
        let already = tokio::task::spawn_blocking(move || -> Result<bool, String> {
            if target_exists_nonempty(&store, kind, &name_owned)? {
                let staging = StagingStore::new(&store.save_dir);
                let g = staging.acquire_slot(&slot_for_check);
                let _lock = g.lock();
                staging.remove_slot(&slot_for_check);
                return Ok(true);
            }
            Ok(false)
        })
        .await
        .map_err(|e| SyncError::new(e.to_string()))?
        .map_err(SyncError::new)?;
        if already {
            return Ok(SegmentOutcome::AlreadyPresent);
        }

        // 1) Fetch authoritative source size & content SHA-256.
        let Some((sha256, mut server_chunk)) = self.pull_head(kind, name, expected_size).await? else {
            self.remove_pull_slot(&slot_id).await;
            return Ok(SegmentOutcome::Incomplete);
        };

        // 2) Resume existing staging slot if (peer, kind, name, size, sha256) match.
        let mut offset = {
            let store = self.store.clone();
            let slot = slot_id.clone();
            let peer = self.peer.clone();
            let name_o = name.to_owned();
            let sha_o = sha256.clone();
            tokio::task::spawn_blocking(move || {
                let staging = StagingStore::new(&store.save_dir);
                let g = staging.acquire_slot(&slot);
                let _lock = g.lock();
                staging.prepare_resume(&slot, &peer, kind, &name_o, expected_size, &sha_o, now_ms_u64())
            })
            .await
            .map_err(|e| SyncError::new(e.to_string()))?
            .map_err(|e| SyncError::new(e.to_string()))?
        };
        if offset > 0 {
            on_chunk_bytes(offset);
        }

        self.show_stage(true, (offset > 0).then_some("resuming"));

        // 3) Pull remaining bounded chunks.
        let mut refreshed_head = false;
        while offset < expected_size {
            self.check_allowed().await?;
            let want = (expected_size - offset).min(server_chunk).min(self.chunk_size.load(Ordering::Relaxed));
            let req = jsobj! {
                "segment" => jsobj! {
                    "v" => 1.0,
                    "op" => "chunk",
                    "kind" => kind.name(),
                    "name" => name,
                    "offset" => offset as f64,
                    "length" => want as f64,
                    "expectedSize" => expected_size as f64,
                    "expectedSha256" => sha256.as_str(),
                }
            };
            let reply = match self.retry(true, || self.remote.segment_read(req.clone(), REQUEST_TIMEOUT)).await {
                Ok(v) => v,
                Err(e) if !refreshed_head && e.code.as_deref() == Some("SYNC_SEGMENT_REHEAD") => {
                    refreshed_head = true;
                    self.show_stage(true, Some("resuming"));
                    match self.pull_head(kind, name, expected_size).await? {
                        Some((hash, limit)) if hash == sha256 => {
                            server_chunk = limit;
                            continue;
                        }
                        _ => {
                            self.remove_pull_slot(&slot_id).await;
                            return Ok(SegmentOutcome::Incomplete);
                        }
                    }
                }
                Err(e) if self.shrink_after_413(&e, want) => {
                    self.show_stage(true, Some("retrying"));
                    continue;
                }
                Err(e) if matches!(e.code.as_deref(), Some("SYNC_SEGMENT_NOT_FOUND" | "SYNC_SEGMENT_SOURCE_CHANGED")) => {
                    self.remove_pull_slot(&slot_id).await;
                    return Ok(SegmentOutcome::Incomplete);
                }
                Err(e) => return Err(e),
            };
            let valid_header = reply.get("v").as_f64() == Some(1.0)
                && parse_u64(reply.get("offset")) == Some(offset)
                && parse_u64(reply.get("size")) == Some(expected_size)
                && reply.get("sha256").as_str() == Some(sha256.as_str());
            let Some(chunk_sha) = reply.get("chunkSha256").as_str().filter(|h| is_sha256_hex(h)).map(str::to_owned) else {
                self.remove_pull_slot(&slot_id).await;
                return Ok(SegmentOutcome::Incomplete);
            };
            let Some(data) = blobs::bytes_of(reply.get("data")) else {
                self.remove_pull_slot(&slot_id).await;
                return Ok(SegmentOutcome::Incomplete);
            };
            if !valid_header || data.len() as u64 != want {
                self.remove_pull_slot(&slot_id).await;
                return Ok(SegmentOutcome::Incomplete);
            }

            let store = self.store.clone();
            let slot = slot_id.clone();
            let peer = self.peer.clone();
            let name_o = name.to_owned();
            let sha_o = sha256.clone();
            let write_res = tokio::task::spawn_blocking(move || -> Result<Option<u64>, String> {
                if hex::encode(Sha256::digest(&data)) != chunk_sha {
                    return Ok(None);
                }
                let staging = StagingStore::new(&store.save_dir);
                let g = staging.acquire_slot(&slot);
                let _lock = g.lock();
                match staging
                    .write_chunk(&slot, &peer, kind, &name_o, expected_size, &sha_o, offset, &data, now_ms_u64())
                    .map_err(|e| e.to_string())?
                {
                    ChunkWriteOutcome::Advanced(next) => Ok(Some(next)),
                    ChunkWriteOutcome::OffsetMismatch { .. } | ChunkWriteOutcome::Corrupt => {
                        staging.remove_slot(&slot);
                        Ok(None)
                    }
                }
            })
            .await
            .map_err(|e| SyncError::new(e.to_string()))?
            .map_err(SyncError::new)?;

            let Some(next) = write_res else {
                self.remove_pull_slot(&slot_id).await;
                return Ok(SegmentOutcome::Incomplete);
            };
            offset = next;
            on_chunk_bytes(offset);
            self.show_stage(true, None);
        }

        self.show_stage(true, Some("verifying"));
        // 4) Full-file integrity check + re-verify auth/pause + atomic no-clobber commit.
        let store = self.store.clone();
        let slot = slot_id.clone();
        let peer = self.peer.clone();
        let token = self.token.clone();
        let name_o = name.to_owned();
        let sha_o = sha256.clone();
        let outcome = self
            .sync
            .blocking(move |s| -> Result<SegmentOutcome, SyncError> {
                let staging = StagingStore::new(&store.save_dir);
                let g = staging.acquire_slot(&slot);
                let _lock = g.lock();
                let part_path = match staging
                    .verify_complete(&slot, &peer, kind, &name_o, expected_size, &sha_o)
                    .map_err(|e| SyncError::new(e.to_string()))?
                {
                    VerifyOutcome::Verified(p) => p,
                    VerifyOutcome::Incomplete(_) | VerifyOutcome::HashMismatch => {
                        staging.remove_slot(&slot);
                        return Ok(SegmentOutcome::Incomplete);
                    }
                };
                if !s.writes_allowed() || s.get_peers().get(&peer).get("token").as_str() != Some(&token) {
                    return Err(SyncError::coded("Sync paused before file commit", "SYNC_PAUSED"));
                }
                let written = commit_staged_file(&store, kind, &name_o, expected_size, &part_path)
                    .map_err(SyncError::new)?;
                staging.remove_slot(&slot);
                if written {
                    Ok(SegmentOutcome::Written)
                } else {
                    Ok(SegmentOutcome::AlreadyPresent)
                }
            })
            .await?;

        Ok(outcome)
    }

    async fn remove_pull_slot(&self, slot_id: &str) {
        let save_dir = self.store.save_dir.clone();
        let slot = slot_id.to_owned();
        let _ = tokio::task::spawn_blocking(move || {
            let staging = StagingStore::new(&save_dir);
            let g = staging.acquire_slot(&slot);
            let _lock = g.lock();
            staging.remove_slot(&slot);
        })
        .await;
    }

    async fn push_large(
        &self,
        kind: Kind,
        name: &str,
        expected_size: u64,
        on_chunk_bytes: &(dyn Fn(u64) + Send + std::marker::Sync),
    ) -> Result<SegmentOutcome, SyncError> {
        if expected_size == 0 || !is_valid_name(kind, name) {
            return Ok(SegmentOutcome::Incomplete);
        }
        self.check_allowed().await?;

        // 1) Hash local source file in O(1) RAM.
        let store = self.store.clone();
        let name_o = name.to_owned();
        let source = tokio::task::spawn_blocking(move || hash_local_source(&store, kind, &name_o))
            .await
            .map_err(|e| SyncError::new(e.to_string()))?;
        let (size, initial_stamp, sha256) = match source {
            Ok(Some((sz, st, h))) if sz == expected_size => (sz, st, h),
            Ok(_) => return Ok(SegmentOutcome::Incomplete),
            Err(e) if e == "SYNC_SEGMENT_SOURCE_CHANGED" => return Ok(SegmentOutcome::Incomplete),
            Err(e) => return Err(SyncError::new(e)),
        };

        // 2) Ask remote for resume offset (or immediate no-clobber skip).
        let status_req = jsobj! {
            "segment" => jsobj! {
                "v" => 1.0,
                "op" => "status",
                "kind" => kind.name(),
                "name" => name,
                "size" => size as f64,
                "sha256" => sha256.as_str(),
            }
        };
        let status = self.retry(false, || self.remote.segment_write(status_req.clone(), REQUEST_TIMEOUT)).await?;
        if status.get("alreadyExists").as_bool() == Some(true) {
            return Ok(SegmentOutcome::AlreadyPresent);
        }
        let Some(mut offset) = parse_u64(status.get("offset")).filter(|o| *o <= size) else {
            return Err(SyncError::new("invalid segment status offset"));
        };
        let server_chunk = parse_u64(status.get("chunkSize")).unwrap_or(DEFAULT_SEGMENT_CHUNK);
        let server_chunk = server_chunk.clamp(1, MAX_SEGMENT_CHUNK as u64);
        if offset > 0 {
            on_chunk_bytes(offset);
        }

        self.show_stage(false, (offset > 0).then_some("resuming"));

        // 3) Stream bounded chunks to remote.
        let mut resyncs = 0usize;
        while offset < size {
            self.check_allowed().await?;
            let want = (size - offset).min(server_chunk).min(self.chunk_size.load(Ordering::Relaxed)) as usize;
            let store = self.store.clone();
            let name_o = name.to_owned();
            let read_res = tokio::task::spawn_blocking(move || read_local_chunk(&store, kind, &name_o, offset, want))
                .await
                .map_err(|e| SyncError::new(e.to_string()))?;
            let chunk = match read_res {
                Ok(Some((cur_size, cur_stamp, data)))
                    if cur_size == size && cur_stamp == initial_stamp && data.len() == want =>
                {
                    data
                }
                Ok(_) | Err(_) => {
                    self.abort_remote(kind, name, size, &sha256).await;
                    return Ok(SegmentOutcome::Incomplete);
                }
            };
            let chunk_sha = hex::encode(Sha256::digest(&chunk));
            let chunk_req = jsobj! {
                "segment" => jsobj! {
                    "v" => 1.0,
                    "op" => "chunk",
                    "kind" => kind.name(),
                    "name" => name,
                    "size" => size as f64,
                    "sha256" => sha256.as_str(),
                    "offset" => offset as f64,
                    "chunkSha256" => chunk_sha.as_str(),
                    "data" => Value::Bin(Bytes::from(chunk)),
                    "finish" => false,
                }
            };
            let reply = match self.retry(false, || self.remote.segment_write(chunk_req.clone(), REQUEST_TIMEOUT)).await {
                Ok(v) => v,
                Err(e) if self.shrink_after_413(&e, want as u64) => {
                    self.show_stage(false, Some("retrying"));
                    continue;
                }
                Err(e) if matches!(e.code.as_deref(), Some("SYNC_SEGMENT_HASH_MISMATCH" | "SYNC_SEGMENT_CORRUPT")) => {
                    return Ok(SegmentOutcome::Incomplete);
                }
                Err(e) => return Err(e),
            };
            if reply.get("alreadyExists").as_bool() == Some(true) {
                return Ok(SegmentOutcome::AlreadyPresent);
            }
            if reply.get("offsetMismatch").as_bool() == Some(true) {
                let Some(expected) = parse_u64(reply.get("offset")).filter(|o| *o <= size) else {
                    return Ok(SegmentOutcome::Incomplete);
                };
                if resyncs >= 3 {
                    return Ok(SegmentOutcome::Incomplete);
                }
                resyncs += 1;
                offset = expected;
                on_chunk_bytes(offset);
                self.show_stage(false, Some("resuming"));
                continue;
            }
            let Some(next) = parse_u64(reply.get("offset")).filter(|o| *o >= offset + want as u64 && *o <= size) else {
                return Err(SyncError::new("invalid segment write acknowledgement"));
            };
            offset = next;
            on_chunk_bytes(offset);
            self.show_stage(false, None);
        }

        // A separate commit keeps network stall detection on the last
        // upload. Only disk verification/publication needs the long timeout.
        self.show_stage(false, Some("verifying"));
        let commit_req = jsobj! {
            "segment" => jsobj! {
                "v" => 1.0,
                "op" => "commit",
                "kind" => kind.name(),
                "name" => name,
                "size" => size as f64,
                "sha256" => sha256.as_str(),
            }
        };
        let reply = match self.retry(false, || self.remote.segment_write(commit_req.clone(), HEAVY_REQUEST_TIMEOUT)).await {
            Ok(v) => v,
            Err(e) if matches!(e.code.as_deref(), Some("SYNC_SEGMENT_HASH_MISMATCH" | "SYNC_SEGMENT_CORRUPT")) => {
                return Ok(SegmentOutcome::Incomplete);
            }
            Err(e) => return Err(e),
        };
        if reply.get("alreadyExists").as_bool() == Some(true) {
            return Ok(SegmentOutcome::AlreadyPresent);
        }
        if reply.get("offsetMismatch").as_bool() == Some(true) {
            return Ok(SegmentOutcome::Incomplete);
        }
        if reply.get("committed").as_bool() == Some(true) && reply.get("written").as_f64() == Some(1.0) {
            Ok(SegmentOutcome::Written)
        } else {
            Ok(SegmentOutcome::Incomplete)
        }
    }

    async fn abort_remote(&self, kind: Kind, name: &str, size: u64, sha256: &str) {
        let req = jsobj! {
            "segment" => jsobj! {
                "v" => 1.0,
                "op" => "abort",
                "kind" => kind.name(),
                "name" => name,
                "size" => size as f64,
                "sha256" => sha256,
            }
        };
        let _ = self.remote.segment_write(req, PROBE_TIMEOUT).await;
    }
}

impl SegmentSide for Transfer<'_> {
    async fn transfer_large(
        &self,
        pull: bool,
        kind: Kind,
        name: &str,
        expected_size: u64,
        on_chunk_bytes: &(dyn Fn(u64) + Send + std::marker::Sync),
    ) -> Result<SegmentOutcome, SyncError> {
        self.show_stage(pull, None);
        let flow = if pull { activity::Flow::Receive } else { activity::Flow::Send };
        let ticket = self.sync.track(&self.peer, flow, activity::Batch::segment(kind, name, expected_size), false);
        let outcome = if pull {
            self.pull_large(kind, name, expected_size, on_chunk_bytes).await?
        } else {
            self.push_large(kind, name, expected_size, on_chunk_bytes).await?
        };
        match outcome {
            SegmentOutcome::Written if pull => ticket.files(1),
            SegmentOutcome::Written => ticket.finish("provided"),
            SegmentOutcome::AlreadyPresent => ticket.dismiss(),
            SegmentOutcome::Incomplete => ticket.finish("interrupted"),
        }
        Ok(outcome)
    }
}
