//! Port of `server/node/sync/blobs.cjs`: files the database refers to but
//! does not contain — assets (kv rows `assets/*`) and inlay files
//! (`save/inlays/*`). Syncing them is a union: each side fetches what it
//! lacks, including repairs of empty targets. Nonempty files are never
//! replaced or deleted. The local side reads kv and
//! the inlay folder directly, like Node (no dependency on the inlay routes).
//!
//! Over Node: the next batch is read while the previous one is being
//! written, and listing only reads sizes. Tiny downloads can overlap two
//! independent reads after a successful first batch.

use super::session::SyncError;
use crate::kv::Kv;
use crate::value::{Obj, Value};
use bytes::Bytes;
use std::future::Future;
use std::path::PathBuf;
use std::sync::Arc;

pub const ASSET_PREFIX: &str = "assets/";
/// Ordinary requests, filesystem inlays and old peers retain the original
/// limits. One standalone large file uses the negotiated segment protocol.
pub const MAX_BATCH_BYTES: u64 = 8 * 1024 * 1024;
pub const MAX_BATCH_ITEMS: usize = 64;
// Avoid a round trip per handful of thumbnail-sized SQLite rows. Keep this
// fast path far below the ordinary byte limit and bound key memory separately.
const PACKED_ASSETS: usize = 512;
const PACKED_BYTES: u64 = 1024 * 1024;
const PACKED_NAME_BYTES: usize = 128 * 1024;

/// Safe raw inlay file name in `save/inlays/` (matching `InlayStore::is_raw_name`).
pub fn is_inlay_name(name: &str) -> bool {
    crate::inlays::InlayStore::is_raw_name(name)
}

pub fn is_asset_key(key: &str) -> bool {
    crate::assets::is_sync_key(key)
}

#[derive(Default, Clone, Debug)]
pub struct Listing {
    /// Advertised by receivers that can atomically repair zero-length files.
    pub repairs_empty: bool,
    pub assets: Vec<(String, u64)>,
    pub inlays: Vec<(String, u64)>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Assets,
    Inlays,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Kind::Assets => "assets",
            Kind::Inlays => "inlays",
        }
    }
}

impl Listing {
    pub fn to_value(&self) -> Value {
        let pairs = |l: &Vec<(String, u64)>| Value::from(l.iter().map(|(n, s)| Value::from(vec![Value::from(n.as_str()), Value::Num(*s as f64)])).collect::<Vec<_>>());
        let mut o = Obj::new();
        if self.repairs_empty { o.insert("repairsEmpty", Value::Bool(true)); }
        o.insert("assets", pairs(&self.assets));
        o.insert("inlays", pairs(&self.inlays));
        Value::from(o)
    }
    pub fn from_value(v: &Value) -> Result<Listing, SyncError> {
        if !v.as_obj().is_some_and(|o| !o.has_duplicate_keys()) {
            return Err(SyncError::new("invalid sync file listing"));
        }
        let pairs = |kind: Kind| -> Result<Vec<(String, u64)>, SyncError> {
            let rows = v.get(kind.name()).as_arr().ok_or_else(|| SyncError::new("missing file listing"))?;
            let mut seen = std::collections::HashSet::with_capacity(rows.len());
            rows.iter().map(|p| {
                if !p.as_arr().is_some_and(|pair| pair.len() == 2) { return Err(SyncError::new("invalid file listing row")); }
                let name = p.at(0).as_str().ok_or_else(|| SyncError::new("invalid file name"))?;
                let valid = match kind { Kind::Assets => is_asset_key(name), Kind::Inlays => is_inlay_name(name) };
                if !valid || !seen.insert(name) { return Err(SyncError::new("invalid or duplicate sync file")); }
                let size = p.at(1).as_f64().filter(|n| n.fract() == 0.0 && (0.0..=9_007_199_254_740_991.0).contains(n))
                    .ok_or_else(|| SyncError::new("invalid file length"))?;
                Ok((name.to_owned(), size as u64))
            }).collect()
        };
        Ok(Listing { repairs_empty: v.get("repairsEmpty").as_bool() == Some(true), assets: pairs(Kind::Assets)?, inlays: pairs(Kind::Inlays)? })
    }
}

/// `{assets: {key: bytes}, inlays: {name: bytes}}` (one kind per batch).
pub type Payload = Vec<(String, Bytes)>;

pub(super) fn payload_of(body: &Value, kind: Kind) -> Result<Payload, SyncError> {
    if !body.as_obj().is_some_and(|o| !o.has_duplicate_keys()) { return Err(SyncError::new("invalid sync file envelope")); }
    let data = body.get(kind.name());
    if data.is_undefined() { return Ok(Vec::new()); }
    let obj = data.as_obj().filter(|o| !o.has_duplicate_keys())
        .ok_or_else(|| SyncError::new("invalid sync file payload"))?;
    let mut out = Vec::with_capacity(obj.len());
    for (name, data) in obj.iter() {
        let valid = match kind { Kind::Assets => is_asset_key(name.as_str()), Kind::Inlays => is_inlay_name(name.as_str()) };
        if !valid { return Err(SyncError::new("invalid sync file name")); }
        out.push((name.to_string(), bytes_of(data).ok_or_else(|| SyncError::new("invalid sync file body"))?));
    }
    Ok(out)
}

pub fn payload_to_value(kind: Kind, items: &Payload) -> Value {
    let mut inner = Obj::new();
    for (k, b) in items {
        inner.insert(k.as_str(), Value::Bin(b.clone()));
    }
    let mut o = Obj::new();
    o.insert("assets", if kind == Kind::Assets { Value::from(inner.clone()) } else { Value::new_obj() });
    o.insert("inlays", if kind == Kind::Inlays { Value::from(inner) } else { Value::new_obj() });
    Value::from(o)
}

/// `Buffer.from(value)` of what arrived: a binary, or (from JSON-ish senders) an index object / array.
pub fn bytes_of(v: &Value) -> Option<Bytes> {
    match v {
        Value::Bin(b) => Some(b.clone()),
        Value::Str(s) => Some(Bytes::copy_from_slice(s.as_bytes())),
        Value::Arr(a) => a.iter().map(|x| x.as_f64().filter(|n| n.fract() == 0.0 && (0.0..=255.0).contains(n)).map(|n| n as u8))
            .collect::<Option<Vec<u8>>>().map(Bytes::from),
        _ => None,
    }
}

pub trait BlobSide: Sync {
    fn list(&self) -> impl Future<Output = Result<Listing, SyncError>> + Send;
    fn read(&self, kind: Kind, names: Vec<String>) -> impl Future<Output = Result<Payload, SyncError>> + Send;
    fn read_large(&self, kind: Kind, names: Vec<String>) -> impl Future<Output = Result<Payload, SyncError>> + Send {
        self.read(kind, names)
    }
    fn write(&self, kind: Kind, items: Payload) -> impl Future<Output = Result<u64, SyncError>> + Send;
}

/// Result of transferring a single file through bounded, resumable segments.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SegmentOutcome {
    /// Newly stored (or 0-byte repaired) on the receiver.
    Written,
    /// Receiver already had a non-empty file at that key (no-clobber);
    /// callers re-verify with a follow-up listing before settling.
    AlreadyPresent,
    /// Source vanished, changed mid-transfer, or failed verification;
    /// callers retry on the next pass with a fresh listing.
    Incomplete,
}

/// On capable peers only, use segments for files larger than [`MAX_BATCH_BYTES`]
/// and for nonempty single files rejected by the ordinary route with HTTP 413.
pub trait SegmentSide: Sync {
    fn transfer_large(
        &self,
        pull: bool,
        kind: Kind,
        name: &str,
        expected_size: u64,
        on_chunk_bytes: &(dyn Fn(u64) + Send + Sync),
    ) -> impl Future<Output = Result<SegmentOutcome, SyncError>> + Send;
}

struct NoSegments;

impl SegmentSide for NoSegments {
    async fn transfer_large(
        &self,
        _pull: bool,
        _kind: Kind,
        _name: &str,
        _expected_size: u64,
        _on_chunk_bytes: &(dyn Fn(u64) + Send + Sync),
    ) -> Result<SegmentOutcome, SyncError> {
        unreachable!("legacy sync never uses segmented transfer")
    }
}

/// This device's files, through the shared asset / inlay APIs (`assets.rs`,
/// `inlays.rs`, 0절: same name rules and partial-file rename as Node).
#[derive(Clone)]
pub struct LocalBlobs {
    pub kv: Arc<Kv>,
    /// The data folder's `save/` (inlays live in `save/inlays`).
    pub save_dir: PathBuf,
}

impl LocalBlobs {
    fn inlays(&self) -> crate::inlays::InlayStore {
        crate::inlays::InlayStore::new(&self.save_dir)
    }

    pub fn list_sync(&self) -> Result<Listing, String> {
        let assets = crate::assets::list_sync_blobs(&self.kv).map_err(|e| e.to_string())?.into_iter().map(|(k, s)| (k, s.max(0) as u64)).collect();
        let inlays = self.inlays().list_raw().map_err(|e| e.to_string())?;
        Ok(Listing { repairs_empty: true, assets, inlays })
    }

    pub fn read_sync(&self, kind: Kind, names: &[String]) -> Result<Payload, String> {
        let mut out = Vec::new();
        match kind {
            Kind::Assets => {
                out = crate::assets::read_many(&self.kv, names).map_err(|e| e.to_string())?;
            }
            Kind::Inlays => {
                let st = self.inlays();
                for name in names.iter().filter(|n| is_inlay_name(n)) {
                    if let Some(b) = st.read_raw(name).map_err(|e| e.to_string())? {
                        out.push((name.clone(), Bytes::from(b)));
                    }
                }
            }
        }
        Ok(out)
    }

    /// Stores what is missing; never replaces a file this device already has.
    pub fn write_sync(&self, kind: Kind, items: Payload) -> Result<u64, String> {
        let mut written = 0;
        match kind {
            Kind::Assets => {
                written += crate::assets::write_many_if_missing(&self.kv, &items).map_err(|e| e.to_string())?;
            }
            Kind::Inlays => {
                let st = self.inlays();
                written += st.write_raw_many_if_missing(&items).map_err(|e| e.to_string())?;
            }
        }
        Ok(written)
    }
}

impl BlobSide for LocalBlobs {
    async fn list(&self) -> Result<Listing, SyncError> {
        let me = self.clone();
        tokio::task::spawn_blocking(move || me.list_sync()).await.map_err(|e| SyncError::new(e.to_string()))?.map_err(SyncError::new)
    }
    async fn read(&self, kind: Kind, names: Vec<String>) -> Result<Payload, SyncError> {
        let me = self.clone();
        tokio::task::spawn_blocking(move || me.read_sync(kind, &names)).await.map_err(|e| SyncError::new(e.to_string()))?.map_err(SyncError::new)
    }
    async fn write(&self, kind: Kind, items: Payload) -> Result<u64, SyncError> {
        let me = self.clone();
        tokio::task::spawn_blocking(move || me.write_sync(kind, items)).await.map_err(|e| SyncError::new(e.to_string()))?.map_err(SyncError::new)
    }
}

/// Splits (name, size) pairs into groups small enough for one request.
fn groups(mut items: &[(String, u64)], pack_assets: bool) -> impl Iterator<Item = &[(String, u64)]> {
    let limit = if pack_assets { PACKED_ASSETS } else { MAX_BATCH_ITEMS };
    std::iter::from_fn(move || {
        if items.is_empty() { return None; }
        let mut len = 0;
        let mut bytes = 0u64;
        let mut key_bytes = 0usize;
        for (key, size) in items.iter().take(limit) {
            bytes = bytes.saturating_add(*size);
            key_bytes = key_bytes.saturating_add(key.len());
            if len != 0 && bytes > MAX_BATCH_BYTES { break; }
            if len >= MAX_BATCH_ITEMS && (bytes > PACKED_BYTES || key_bytes > PACKED_NAME_BYTES) { break; }
            len += 1;
        }
        let (head, tail) = items.split_at(len);
        items = tail;
        Some(head)
    })
}

pub fn batches(items: &[(String, u64)]) -> Vec<Vec<String>> {
    groups(items, false).map(names).collect()
}

fn names(items: &[(String, u64)]) -> Vec<String> {
    items.iter().map(|(name, _)| name.clone()).collect()
}

#[derive(Default, Clone, Copy, Debug, PartialEq)]
pub struct Counts {
    pub pulled: u64,
    pub pushed: u64,
    /// True when any requested batch returned fewer items than listed (e.g. a file
    /// vanished, was filtered out, or failed to read mid-transfer), so callers
    /// should not mark file sync as settled for the current version pair.
    pub incomplete: bool,
}

impl Counts {
    pub fn to_value(&self) -> Value {
        let mut o = Obj::new();
        o.insert("pulled", Value::Num(self.pulled as f64));
        o.insert("pushed", Value::Num(self.pushed as f64));
        Value::from(o)
    }
}

#[derive(Default, Clone, Copy, Debug)]
pub struct Progress {
    pub bytes: u64,
    pub total_bytes: u64,
    pub files: u64,
    pub total_files: u64,
}

pub(super) async fn with_transient_retry<T, F, Fut>(mut op: F) -> Result<T, SyncError>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<T, SyncError>>,
{
    let delays_ms = [350u64, 1_000];
    let mut attempt = 0usize;
    loop {
        match op().await {
            Ok(v) => return Ok(v),
            Err(e) if e.offline && attempt < delays_ms.len() => {
                tokio::time::sleep(std::time::Duration::from_millis(delays_ms[attempt])).await;
                attempt += 1;
            }
            Err(e) => return Err(e),
        }
    }
}

/// syncBlobs: copies to each side the files only the other has. Each batch
/// is stored as soon as it arrives.
pub async fn sync_blobs<L: BlobSide, R: BlobSide>(local: &L, remote: &R, on_progress: &(dyn Fn(Progress) + Send + Sync)) -> Result<Counts, SyncError> {
    let (here, there) = tokio::join!(local.list(), with_transient_retry(|| remote.list()));
    sync_listings(local, remote, here?, there?, on_progress).await
}

type Plan = Vec<(bool, Kind, Vec<(String, u64)>)>;

/// Consume both listings. Keep only missing items once the group is planned.
/// Each side keeps its own nonempty files even if their lengths differ.
fn plan(here: Listing, there: Listing) -> Plan {
    let mut plan = Vec::new();
    for (kind, mut left, mut right) in [(Kind::Assets, here.assets, there.assets), (Kind::Inlays, here.inlays, there.inlays)] {
        left.sort_unstable_by(|a, b| a.0.cmp(&b.0));
        right.sort_unstable_by(|a, b| a.0.cmp(&b.0));
        let (mut push, mut pull) = (Vec::new(), Vec::new());
        let (mut l, mut r) = (left.into_iter().peekable(), right.into_iter().peekable());
        while let (Some(a), Some(b)) = (l.peek(), r.peek()) {
            match a.0.cmp(&b.0) {
                std::cmp::Ordering::Less => push.push(l.next().unwrap()),
                std::cmp::Ordering::Greater => pull.push(r.next().unwrap()),
                std::cmp::Ordering::Equal => {
                    let a = l.next().unwrap();
                    let b = r.next().unwrap();
                    if a.1 == 0 && b.1 > 0 && here.repairs_empty { pull.push(b); }
                    else if b.1 == 0 && a.1 > 0 && there.repairs_empty { push.push(a); }
                }
            }
        }
        push.extend(l);
        pull.extend(r);
        if !pull.is_empty() { plan.push((true, kind, pull)); }
        if !push.is_empty() { plan.push((false, kind, push)); }
    }
    plan.sort_by_key(|(pull, _, _)| !*pull);
    plan
}

pub(super) async fn sync_listings<L: BlobSide, R: BlobSide>(
    local: &L, remote: &R, here: Listing, there: Listing,
    on_progress: &(dyn Fn(Progress) + Send + Sync),
) -> Result<Counts, SyncError> {
    sync_listings_impl(local, remote, None::<&NoSegments>, u64::MAX, here, there, on_progress).await
}

pub(super) async fn sync_listings_segmented<L: BlobSide, R: BlobSide, S: SegmentSide>(
    local: &L, remote: &R, segments: &S, here: Listing, there: Listing,
    on_progress: &(dyn Fn(Progress) + Send + Sync),
) -> Result<Counts, SyncError> {
    sync_listings_impl(local, remote, Some(segments), MAX_BATCH_BYTES, here, there, on_progress).await
}

// A connection failure happened before the request could be accepted. A
// response timeout or broken response does NOT mean a POST failed to commit.
fn response_timeout(e: &SyncError) -> bool {
    matches!(e.status, Some(408 | 504)) || (e.status.is_none() && e.code.as_deref() == Some("RESPONSE_TIMEOUT"))
}

fn connect_failed(e: &SyncError) -> bool {
    matches!(e.code.as_deref(), Some("CONNECT_TIMEOUT" | "CONNECT_FAILED" | "CONNECTION_REFUSED"))
}

fn interrupted(e: &SyncError) -> bool {
    e.offline && e.status.is_none() && matches!(e.code.as_deref(), None | Some("INTERRUPTED" | "REQUEST_FAILED"))
}

async fn batch_request<T, F, Fut>(writing: bool, mut op: F) -> Result<T, SyncError>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<T, SyncError>>,
{
    let mut waits = [350, 1_000].into_iter();
    loop {
        match op().await {
            Err(e) if (e.offline && e.status.is_none() && connect_failed(&e)) || (!writing && interrupted(&e)) => {
                let Some(ms) = waits.next() else { return Err(e) };
                tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
            }
            result => return result,
        }
    }
}

/// One budget per direction and file kind. Never increase the legacy 64
/// items / 8 MiB limit. Learn a lower count for small-object batches so a
/// strict proxy doesn't reject every subsequent batch in a large library.
#[derive(Default)]
struct BatchRecovery<'a> {
    cap: Option<usize>,
    byte_cap: Option<u64>,
    timeouts: u8,
    probes: u8,
    segments: Option<&'a mut Vec<(String, u64)>>,
}

const SMALL_BATCH: u64 = 512 * 1024;

impl BatchRecovery<'_> {
    fn limit(&self, count: usize, sizes: impl Iterator<Item = u64>) -> usize {
        let count = self.cap.unwrap_or(count).min(count);
        let Some(cap) = self.byte_cap else { return count };
        let mut total = 0u64;
        for (i, n) in sizes.take(count).enumerate() {
            total = total.saturating_add(n);
            if total > cap { return i.max(1); }
        }
        count
    }

    fn defer_single(&mut self, error: &SyncError, name: &str, size: u64) -> bool {
        if error.status != Some(413) || size == 0 { return false; }
        let Some(queue) = &mut self.segments else { return false };
        // Keep only the identity. The segment handler reopens the source
        // and checks its size and digest before publishing the result.
        queue.push((name.to_owned(), size));
        true
    }

    fn split(&mut self, error: &SyncError, count: usize, bytes: u64) -> bool {
        if count < 2 { return false; }
        if response_timeout(error) && self.timeouts < 3 {
            self.timeouts += 1;
        } else if error.status != Some(413) {
            return false;
        }
        if bytes > SMALL_BATCH {
            self.byte_cap = Some(self.byte_cap.unwrap_or(MAX_BATCH_BYTES).min(bytes.div_ceil(2)));
        } else if count >= 8 || error.status == Some(413) {
            self.cap = Some(self.cap.unwrap_or(count).min(count.div_ceil(2)));
        }
        true
    }
}

// A response with duplicate names is ambiguous even if the first value
// happens to have the advertised length. Never persist either copy.
fn unique_payload(payload: Payload) -> std::collections::HashMap<String, Option<Bytes>> {
    let mut by_name = std::collections::HashMap::with_capacity(payload.len());
    for (name, data) in payload {
        by_name.entry(name).and_modify(|v| *v = None).or_insert(Some(data));
    }
    by_name
}

async fn read_batch(
    source: &impl BlobSide, remote: bool, kind: Kind, batch: &[(String, u64)], recovery: &mut BatchRecovery<'_>,
    mut prefetched: Option<Result<Payload, SyncError>>,
) -> Result<(Payload, bool), SyncError> {
    let mut out = Vec::with_capacity(batch.len());
    let mut pending = vec![(batch.iter().collect::<Vec<_>>(), false)];
    let mut incomplete = false;
    while let Some((mut part, retried)) = pending.pop() {
        let cap = recovery.limit(part.len(), part.iter().map(|p| p.1));
        if prefetched.is_none() && cap < part.len() {
            pending.push((part.split_off(cap), retried));
        }
        let keys = || part.iter().map(|(name, _)| name.clone()).collect();
        let result = if let Some(response) = prefetched.take() {
            response
        } else if !remote {
            source.read(kind, keys()).await
        } else if part[0].1 > MAX_BATCH_BYTES {
            batch_request(false, || source.read_large(kind, keys())).await
        } else {
            batch_request(false, || source.read(kind, keys())).await
        };
        let payload = match result {
            Err(e) if remote && part.len() == 1 && recovery.defer_single(&e, &part[0].0, part[0].1) => continue,
            Err(e) if remote && recovery.split(&e, part.len(), part.iter().map(|p| p.1).sum()) => {
                pending.push((part.split_off(part.len() / 2), retried));
                pending.push((part, retried));
                continue;
            }
            other => other?,
        };
        // The ordinary response is ordered. Avoid allocating a hash table
        // for each of the thousands of successful batches in a first sync.
        if payload.len() == part.len() && payload.iter().zip(&part).all(|((k, b), p)| k == &p.0 && b.len() as u64 == p.1) {
            out.extend(payload);
            continue;
        }
        let mut received = unique_payload(payload);
        let requested = part.len();
        part.retain(|(key, size)| match received.remove(key) {
            Some(Some(data)) if data.len() as u64 == *size => {
                out.push((key.clone(), data));
                false
            }
            _ => true,
        });
        incomplete |= !received.is_empty();
        if !part.is_empty() {
            if remote && !retried && part.len() < requested {
                pending.push((part, true));
            } else {
                incomplete = true;
            }
        }
    }
    Ok((out, incomplete))
}

async fn write_batch(
    destination: &impl BlobSide, remote: bool, kind: Kind, payload: Payload, recovery: &mut BatchRecovery<'_>,
    mut record: impl FnMut(u64, u64, bool),
) -> Result<(), SyncError> {
    let mut pending = vec![(payload, false)];
    while let Some((mut part, retried)) = pending.pop() {
        if part.is_empty() { continue; }
        let cap = recovery.limit(part.len(), part.iter().map(|(_, b)| b.len() as u64));
        if cap < part.len() {
            pending.push((part.split_off(cap), retried));
        }
        let len = part.len() as u64;
        let bytes = part.iter().map(|(_, b)| b.len() as u64).sum::<u64>();
        let ordinary = remote && bytes <= MAX_BATCH_BYTES;
        let result = if !remote {
            destination.write(kind, std::mem::take(&mut part)).await
        } else {
            // This also applies to a single legacy file above the batch
            // limit. Never blindly resend a large POST after a lost ACK.
            // A fresh listing on reconnect can see an already-stored file.
            batch_request(true, || destination.write(kind, part.clone())).await
        };
        let loss = match result {
            Ok(n) if n > len => return Err(SyncError::new("invalid file write count")),
            Ok(n) if n == len => { record(n, bytes, false); continue; }
            // An empty acknowledgement is common when a simultaneous pass
            // already delivered this batch. Recompare catalogs once upstream.
            Ok(n) if n == 0 || !ordinary || retried || recovery.probes >= 4 => {
                record(n, 0, true);
                continue;
            }
            Ok(n) => Ok(n),
            Err(e) if ordinary && len == 1 && recovery.defer_single(&e, &part[0].0, bytes) => continue,
            Err(e) if ordinary && e.status == Some(413) && recovery.split(&e, part.len(), bytes) => {
                pending.push((part.split_off(part.len() / 2), retried));
                pending.push((part, retried));
                continue;
            }
            Err(e) if ordinary && recovery.probes < 4 && (response_timeout(&e) || interrupted(&e)) => Err(e),
            Err(e) => return Err(e),
        };

        // Protocol 6 acknowledges only a count. A targeted read, never a
        // full catalog scan, verifies the exact bytes of an uncertain POST.
        // A concurrent nonempty edit must never be overwritten.
        recovery.probes += 1;
        let keys = part.iter().map(|(k, _)| k.clone()).collect();
        let mut seen = match destination.read(kind, keys).await {
            Err(e) if len == 1 && recovery.defer_single(&e, &part[0].0, bytes) => continue,
            result => unique_payload(result?),
        };
        let mut ambiguous = false;
        part.retain(|(key, data)| match seen.remove(key) {
            Some(Some(b)) if &b == data => false,
            Some(Some(b)) if b.is_empty() => true,
            None => true,
            _ => { ambiguous = true; true }
        });
        let verified = len - part.len() as u64;
        if ambiguous || !seen.is_empty() || loss.as_ref().is_ok_and(|&n| n != verified) {
            record(loss.unwrap_or(verified), 0, true);
            continue;
        }
        let remaining = part.iter().map(|(_, b)| b.len() as u64).sum::<u64>();
        if verified > 0 { record(verified, bytes - remaining, false); }
        if part.is_empty() { continue; }
        if let Err(e) = loss {
            if recovery.split(&e, part.len(), remaining) {
                pending.push((part.split_off(part.len() / 2), true));
            } else if retried || (response_timeout(&e) && verified == 0) {
                return Err(e);
            }
        }
        pending.push((part, true));
    }
    Ok(())
}

async fn transfer_batches(
    source: &impl BlobSide, destination: &impl BlobSide, pull: bool, kind: Kind, items: &[(String, u64)],
    fallback: Option<&mut Vec<(String, u64)>>, counts: &mut Counts, progress: &mut Progress,
    on_progress: &(dyn Fn(Progress) + Send + Sync),
) -> Result<(), SyncError> {
    use futures_util::{stream::FuturesOrdered, StreamExt};

    let pack = fallback.is_some() && kind == Kind::Assets;
    let mut batches = groups(items, pack);
    let Some(first) = batches.next() else { return Ok(()) };
    let (mut reads, mut writes) = (BatchRecovery::default(), BatchRecovery::default());
    if pull { reads.segments = fallback; } else { writes.segments = fallback; }
    let mut ready = read_batch(source, pull, kind, first, &mut reads, None).await?;
    // Share latency across small GET-like requests only. No speculative
    // POSTs, detached tasks or extra full-size payloads. A failure or split
    // returns the rest of the queue to serial reads with the learned limit.
    let mut parallel = pull && items.len() >= MAX_BATCH_ITEMS * 3
        && !ready.1 && reads.cap.is_none() && reads.byte_cap.is_none() && reads.timeouts == 0;
    let mut queue = FuturesOrdered::new();
    loop {
        while parallel && queue.len() < 2 {
            let Some(batch) = batches.next() else { break };
            queue.push_back(async move {
                let tiny = batch.len() >= MAX_BATCH_ITEMS && batch.iter().map(|p| p.1).sum::<u64>() <= SMALL_BATCH;
                let response = if tiny {
                    Some(batch_request(false, || source.read(kind, names(batch))).await)
                } else { None };
                (batch, response)
            });
        }
        let (payload, incomplete) = ready;
        counts.incomplete |= incomplete;
        let write = write_batch(destination, !pull, kind, payload, &mut writes, |n, bytes, partial| {
            counts.incomplete |= partial;
            if pull { counts.pulled += n; } else { counts.pushed += n; }
            progress.files += n;
            progress.bytes = progress.bytes.saturating_add(bytes);
            on_progress(*progress);
        });
        let read = async {
            let Some((batch, response)) = queue.next().await.or_else(|| batches.next().map(|b| (b, None))) else {
                return Ok::<_, SyncError>(None);
            };
            let next = read_batch(source, pull, kind, batch, &mut reads, response).await?;
            if next.1 || reads.cap.is_some() || reads.byte_cap.is_some() || reads.timeouts > 0 { parallel = false; }
            Ok(Some(next))
        };
        tokio::pin!(write, read);
        // Never cancel an in-flight write because a speculative read failed.
        // Publish finished progress even if the next read is still stalled.
        let next = tokio::select! {
            biased;
            result = &mut write => { result?; read.await? }
            result = &mut read => { write.await?; result? }
        };
        let Some(next) = next else { return Ok(()) };
        ready = next;
    }
}

async fn sync_listings_impl<L: BlobSide, R: BlobSide, S: SegmentSide>(
    local: &L, remote: &R, segments: Option<&S>, segment_threshold: u64, here: Listing, there: Listing,
    on_progress: &(dyn Fn(Progress) + Send + Sync),
) -> Result<Counts, SyncError> {
    let mut counts = Counts::default();
    let plan = if here.assets.len() + there.assets.len() + here.inlays.len() + there.inlays.len() > 2048 {
        tokio::task::spawn_blocking(move || plan(here, there)).await.map_err(|e| SyncError::new(e.to_string()))?
    } else { plan(here, there) };
    let mut progress = Progress::default();
    for (_, _, items) in &plan {
        for (_, s) in items {
            progress.total_bytes = progress.total_bytes.saturating_add(*s);
            progress.total_files += 1;
        }
    }
    on_progress(progress);
    for (pull, kind, items) in plan {
        let (small, mut large): (Vec<(String, u64)>, Vec<(String, u64)>) = if segments.is_some() {
            items.into_iter().partition(|(_, size)| *size <= segment_threshold)
        } else {
            (items, Vec::new())
        };
        let fallback = segments.map(|_| &mut large);
        if pull {
            transfer_batches(remote, local, true, kind, &small, fallback, &mut counts, &mut progress, on_progress).await?;
        } else {
            transfer_batches(local, remote, false, kind, &small, fallback, &mut counts, &mut progress, on_progress).await?;
        }
        if let Some(seg) = segments {
            use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
            for (name, size) in large {
                let base_bytes = progress.bytes;
                let base_progress = progress;
                let partial = AtomicU64::new(0);
                let outcome = seg
                    .transfer_large(pull, kind, &name, size, &|done_in_file| {
                        // Receiving the last chunk precedes validation and
                        // publication. Only a confirmed write finishes a file.
                        if done_in_file >= size || partial.fetch_max(done_in_file, Relaxed) >= done_in_file {
                            return;
                        }
                        let mut p = base_progress;
                        p.bytes = base_bytes.saturating_add(done_in_file);
                        on_progress(p);
                    })
                    .await?;
                match outcome {
                    SegmentOutcome::Written => {
                        progress.bytes = base_bytes.saturating_add(size);
                        progress.files += 1;
                        if pull {
                            counts.pulled += 1;
                        } else {
                            counts.pushed += 1;
                        }
                    }
                    SegmentOutcome::AlreadyPresent | SegmentOutcome::Incomplete => {
                        counts.incomplete = true;
                        progress.bytes = base_bytes.saturating_add(partial.load(Relaxed));
                    }
                }
                on_progress(progress);
            }
        }
    }
    Ok(counts)
}

#[cfg(test)]
mod batch_tests;

#[cfg(test)]
mod retry_tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn rejects_malformed_lengths_duplicate_rows_and_invalid_payloads() {
        for json in [
            r#"{}"#,
            r#"{"assets":[["assets/a",-1]],"inlays":[]}"#,
            r#"{"assets":[["assets/a",0.5]],"inlays":[]}"#,
            r#"{"assets":[["assets/a",1],["assets/a",2]],"inlays":[]}"#,
            r#"{"assets":[["assets/a",1,2]],"inlays":[]}"#,
            r#"{"assets":[],"inlays":[["../file",2]]}"#,
        ] {
            let v = crate::jsjson::parse(json.as_bytes()).unwrap();
            assert!(Listing::from_value(&v).is_err(), "{json}");
        }
        let invalid = crate::jsjson::parse(br#"{"assets":{"assets/x":null}}"#).unwrap();
        assert!(payload_of(&invalid, Kind::Assets).is_err());
        let invalid = crate::jsjson::parse(br#"{"inlays":42}"#).unwrap();
        assert!(payload_of(&invalid, Kind::Inlays).is_err());
    }

    #[tokio::test]
    async fn retries_transient_offline_errors_and_stops_on_fatal() {
        let attempts = AtomicUsize::new(0);
        let ok = with_transient_retry(|| {
            let n = attempts.fetch_add(1, Ordering::SeqCst);
            async move {
                if n < 2 {
                    Err(SyncError::offline("The operation was aborted due to timeout"))
                } else {
                    Ok(42usize)
                }
            }
        })
        .await
        .unwrap();
        assert_eq!(ok, 42);
        assert_eq!(attempts.load(Ordering::SeqCst), 3);

        let fatal_attempts = AtomicUsize::new(0);
        let err = with_transient_retry(|| {
            fatal_attempts.fetch_add(1, Ordering::SeqCst);
            async move { Err::<usize, _>(SyncError::coded("unauthorized", "SYNC_UNAUTHORIZED")) }
        })
        .await
        .unwrap_err();
        assert_eq!(err.code.as_deref(), Some("SYNC_UNAUTHORIZED"));
        assert_eq!(fatal_attempts.load(Ordering::SeqCst), 1);
    }

    fn temp_save_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("risupost-blobs-unit-{tag}-{}-{}", std::process::id(), crate::auth::random_hex(4)));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[tokio::test]
    async fn sync_blobs_repairs_zero_byte_assets_and_inlays_both_directions() {
        let a = LocalBlobs { kv: Arc::new(Kv::open_in_memory(64).unwrap()), save_dir: temp_save_dir("repair-a") };
        let b = LocalBlobs { kv: Arc::new(Kv::open_in_memory(64).unwrap()), save_dir: temp_save_dir("repair-b") };
        std::fs::create_dir_all(a.save_dir.join("inlays")).unwrap();
        std::fs::create_dir_all(b.save_dir.join("inlays")).unwrap();

        // A has 0-byte asset + 0-byte inlay that B has valid data for (pull repair).
        a.kv.set("assets/pull.png", b"").unwrap();
        b.kv.set("assets/pull.png", b"from-b").unwrap();
        std::fs::write(a.save_dir.join("inlays").join("pull.png"), b"").unwrap();
        std::fs::write(b.save_dir.join("inlays").join("pull.png"), b"inlay-b").unwrap();

        // B has 0-byte asset + 0-byte inlay that A has valid data for (push repair).
        a.kv.set("assets/push.png", b"from-a").unwrap();
        b.kv.set("assets/push.png", b"").unwrap();
        std::fs::write(a.save_dir.join("inlays").join("push.png"), b"inlay-a").unwrap();
        std::fs::write(b.save_dir.join("inlays").join("push.png"), b"").unwrap();

        // Both have valid non-empty data with different contents: must never overwrite.
        a.kv.set("assets/keep.png", b"a-valid").unwrap();
        b.kv.set("assets/keep.png", b"b-valid").unwrap();
        std::fs::write(a.save_dir.join("inlays").join("keep.png"), b"a-inlay").unwrap();
        std::fs::write(b.save_dir.join("inlays").join("keep.png"), b"b-inlay").unwrap();

        let counts = sync_blobs(&a, &b, &|_| {}).await.unwrap();
        assert!(!counts.incomplete);
        assert_eq!((counts.pulled, counts.pushed), (2, 2));
        assert_eq!(a.kv.get("assets/pull.png").unwrap().as_deref(), Some(&b"from-b"[..]));
        assert_eq!(b.kv.get("assets/push.png").unwrap().as_deref(), Some(&b"from-a"[..]));
        assert_eq!(std::fs::read(a.save_dir.join("inlays").join("pull.png")).unwrap(), b"inlay-b");
        assert_eq!(std::fs::read(b.save_dir.join("inlays").join("push.png")).unwrap(), b"inlay-a");
        assert_eq!(a.kv.get("assets/keep.png").unwrap().as_deref(), Some(&b"a-valid"[..]));
        assert_eq!(b.kv.get("assets/keep.png").unwrap().as_deref(), Some(&b"b-valid"[..]));
        assert_eq!(std::fs::read(a.save_dir.join("inlays").join("keep.png")).unwrap(), b"a-inlay");
        assert_eq!(std::fs::read(b.save_dir.join("inlays").join("keep.png")).unwrap(), b"b-inlay");

        let _ = std::fs::remove_dir_all(&a.save_dir);
        let _ = std::fs::remove_dir_all(&b.save_dir);
    }

    #[tokio::test]
    async fn a_truncated_batch_never_leaves_a_nonempty_partial_file_behind() {
        struct Interrupted;
        impl BlobSide for Interrupted {
            async fn list(&self) -> Result<Listing, SyncError> {
                let items = |prefix: &str| ["cut", "missing", "valid"].iter().map(|n| (format!("{prefix}{n}.png"), 5)).collect();
                Ok(Listing { repairs_empty: true, assets: items("assets/"), inlays: items("") })
            }
            async fn read(&self, kind: Kind, _: Vec<String>) -> Result<Payload, SyncError> {
                let prefix = if kind == Kind::Assets { "assets/" } else { "" };
                Ok(vec![
                    (format!("{prefix}cut.png"), Bytes::from_static(b"sh")),
                    (format!("{prefix}other.png"), Bytes::from_static(b"other")),
                    (format!("{prefix}valid.png"), Bytes::from_static(b"valid")),
                ])
            }
            async fn write(&self, _: Kind, _: Payload) -> Result<u64, SyncError> { panic!("unexpected push") }
        }
        let local = LocalBlobs { kv: Arc::new(Kv::open_in_memory(1 << 20).unwrap()), save_dir: temp_save_dir("cut") };
        let result = sync_blobs(&local, &Interrupted, &|_| {}).await.unwrap();
        assert!(result.incomplete);
        assert_eq!(result.pulled, 2);
        assert_eq!(local.kv.get("assets/valid.png").unwrap().unwrap(), b"valid");
        let inlays = local.save_dir.join("inlays");
        assert_eq!(std::fs::read(inlays.join("valid.png")).unwrap(), b"valid");
        for n in ["cut", "missing", "other"] {
            assert!(local.kv.get(&format!("assets/{n}.png")).unwrap().is_none());
            assert!(!inlays.join(format!("{n}.png")).exists());
        }
        let _ = std::fs::remove_dir_all(local.save_dir);
    }

    #[tokio::test]
    async fn sync_blobs_avoids_endless_retry_on_legacy_151_peer_without_masking_incomplete() {
        use std::collections::HashMap;
        use std::sync::Mutex;

        struct Legacy151Peer {
            assets: Mutex<HashMap<String, Bytes>>,
            write_batches: Mutex<Vec<Vec<String>>>,
            drop_absent_writes: bool,
        }
        impl BlobSide for Legacy151Peer {
            async fn list(&self) -> Result<Listing, SyncError> {
                let assets = self.assets.lock().unwrap().iter().map(|(k, v)| (k.clone(), v.len() as u64)).collect();
                Ok(Listing { repairs_empty: false, assets, inlays: Vec::new() })
            }
            async fn read(&self, _kind: Kind, _names: Vec<String>) -> Result<Payload, SyncError> {
                Ok(Vec::new())
            }
            async fn write(&self, _kind: Kind, items: Payload) -> Result<u64, SyncError> {
                self.write_batches.lock().unwrap().push(items.iter().map(|(k, _)| k.clone()).collect());
                let mut map = self.assets.lock().unwrap();
                let mut written = 0u64;
                for (k, v) in items {
                    // Legacy 1.5.1 behavior: skips any existing key, even 0-byte rows.
                    if map.contains_key(&k) {
                        continue;
                    }
                    if self.drop_absent_writes {
                        continue;
                    }
                    map.insert(k, v);
                    written += 1;
                }
                Ok(written)
            }
        }

        let local = LocalBlobs { kv: Arc::new(Kv::open_in_memory(1 << 20).unwrap()), save_dir: temp_save_dir("legacy") };
        local.kv.set("assets/new.png", b"brand-new").unwrap();
        local.kv.set("assets/z-big.png", &vec![1u8; 5000]).unwrap();
        local.kv.set("assets/z-small.png", &vec![2u8; 100]).unwrap();
        local.kv.set("assets/z-mid.png", &vec![3u8; 2000]).unwrap();

        // Case 1: Legacy 1.5.1 peer accepts absent file and ignores 0-byte repairs.
        let mut init = HashMap::new();
        init.insert("assets/z-big.png".to_string(), Bytes::new());
        init.insert("assets/z-small.png".to_string(), Bytes::new());
        init.insert("assets/z-mid.png".to_string(), Bytes::new());
        let peer_ok = Legacy151Peer { assets: Mutex::new(init.clone()), write_batches: Mutex::new(Vec::new()), drop_absent_writes: false };
        let counts = sync_blobs(&local, &peer_ok, &|_| {}).await.unwrap();
        assert!(!counts.incomplete, "legacy 1.5.1 zero-byte refusal must not cause endless retry");
        assert_eq!(counts.pushed, 1);
        let batches = peer_ok.write_batches.lock().unwrap().clone();
        assert_eq!(batches.len(), 1, "do not send repairs to legacy peers");
        assert_eq!(batches[0], vec!["assets/new.png"]);
        let listing = peer_ok.list().await.unwrap().to_value();
        assert!(!listing.has("repairsEmpty"));
        assert!(!Listing::from_value(&listing).unwrap().repairs_empty);
        assert!(Listing::from_value(&local.list().await.unwrap().to_value()).unwrap().repairs_empty);

        // Case 2: Incomplete absent write must NOT be masked even alongside legacy 0-byte rows.
        let peer_drop = Legacy151Peer { assets: Mutex::new(init), write_batches: Mutex::new(Vec::new()), drop_absent_writes: true };
        let counts2 = sync_blobs(&local, &peer_drop, &|_| {}).await.unwrap();
        assert!(counts2.incomplete, "incomplete absent write must stay incomplete");
        assert_eq!(counts2.pushed, 0);

        // Case 3: Both total and partial failures on a repair-capable peer must stay incomplete.
        struct PartialRepairPeer(u64);
        impl BlobSide for PartialRepairPeer {
            async fn list(&self) -> Result<Listing, SyncError> {
                Ok(Listing {
                    repairs_empty: true,
                    assets: vec![
                        ("assets/z-big.png".into(), 0),
                        ("assets/z-small.png".into(), 0),
                        ("assets/z-mid.png".into(), 0),
                        ("assets/new.png".into(), 9),
                    ],
                    inlays: Vec::new(),
                })
            }
            async fn read(&self, _kind: Kind, _names: Vec<String>) -> Result<Payload, SyncError> {
                Ok(Vec::new())
            }
            async fn write(&self, _kind: Kind, items: Payload) -> Result<u64, SyncError> {
                assert_eq!(items.len(), 3);
                Ok(self.0)
            }
        }
        for written in [0, 1, 3] {
            let counts3 = sync_blobs(&local, &PartialRepairPeer(written), &|_| {}).await.unwrap();
            assert_eq!(counts3.incomplete, written < 3);
            assert_eq!(counts3.pushed, written);
        }

        let _ = std::fs::remove_dir_all(&local.save_dir);
    }

    #[tokio::test]
    async fn sync_listings_segmented_routes_only_files_over_max_batch_bytes_to_segment_side() {
        use std::sync::Mutex;

        struct BatchRecorder {
            reads: Mutex<Vec<(Kind, Vec<String>)>>,
            writes: Mutex<Vec<(Kind, Vec<String>)>>,
        }
        impl BlobSide for BatchRecorder {
            async fn list(&self) -> Result<Listing, SyncError> { Ok(Listing::default()) }
            async fn read(&self, kind: Kind, names: Vec<String>) -> Result<Payload, SyncError> {
                self.reads.lock().unwrap().push((kind, names.clone()));
                Ok(names.into_iter().map(|n| (n, Bytes::from(vec![1u8; 4]))).collect())
            }
            async fn write(&self, kind: Kind, items: Payload) -> Result<u64, SyncError> {
                let n = items.len() as u64;
                self.writes.lock().unwrap().push((kind, items.into_iter().map(|(k, _)| k).collect()));
                Ok(n)
            }
        }
        struct FakeSegments {
            calls: Mutex<Vec<(bool, Kind, String, u64)>>,
        }
        impl SegmentSide for FakeSegments {
            async fn transfer_large(
                &self,
                pull: bool,
                kind: Kind,
                name: &str,
                expected_size: u64,
                on_chunk_bytes: &(dyn Fn(u64) + Send + Sync),
            ) -> Result<SegmentOutcome, SyncError> {
                self.calls.lock().unwrap().push((pull, kind, name.to_owned(), expected_size));
                if name.ends_with("present.bin") { return Ok(SegmentOutcome::AlreadyPresent); }
                on_chunk_bytes(expected_size / 2);
                on_chunk_bytes(expected_size);
                Ok(if name.ends_with("inc.bin") { SegmentOutcome::Incomplete } else { SegmentOutcome::Written })
            }
        }

        let local = BatchRecorder { reads: Mutex::default(), writes: Mutex::default() };
        let remote = BatchRecorder { reads: Mutex::default(), writes: Mutex::default() };
        let segs = FakeSegments { calls: Mutex::default() };
        let here = Listing {
            repairs_empty: true,
            assets: vec![("assets/small-push.png".into(), 4), ("assets/big-push.bin".into(), MAX_BATCH_BYTES + 1)],
            inlays: vec![("big-inlay.mp4".into(), MAX_BATCH_BYTES + 500)],
        };
        let there = Listing {
            repairs_empty: true,
            assets: vec![
                ("assets/small-pull.png".into(), 4),
                ("assets/big-pull.bin".into(), MAX_BATCH_BYTES + 10),
                ("assets/big-inc.bin".into(), MAX_BATCH_BYTES + 20),
                ("assets/big-present.bin".into(), MAX_BATCH_BYTES + 30),
            ],
            inlays: vec![],
        };
        let seen_progress = Mutex::new(Vec::new());
        let counts = sync_listings_segmented(&local, &remote, &segs, here, there, &|p| {
            seen_progress.lock().unwrap().push((p.bytes, p.files));
        })
        .await
        .unwrap();

        assert!(counts.incomplete);
        assert_eq!((counts.pulled, counts.pushed), (2, 3));
        assert_eq!(remote.reads.lock().unwrap().len(), 1);
        assert_eq!(remote.reads.lock().unwrap()[0].1, vec!["assets/small-pull.png"]);
        assert_eq!(local.reads.lock().unwrap().len(), 1);
        assert_eq!(local.reads.lock().unwrap()[0].1, vec!["assets/small-push.png"]);

        let seg_calls = segs.calls.lock().unwrap().clone();
        assert_eq!(seg_calls.len(), 5);
        assert!(seg_calls.contains(&(true, Kind::Assets, "assets/big-pull.bin".into(), MAX_BATCH_BYTES + 10)));
        assert!(seg_calls.contains(&(true, Kind::Assets, "assets/big-inc.bin".into(), MAX_BATCH_BYTES + 20)));
        assert!(seg_calls.contains(&(true, Kind::Assets, "assets/big-present.bin".into(), MAX_BATCH_BYTES + 30)));
        assert!(seg_calls.contains(&(false, Kind::Assets, "assets/big-push.bin".into(), MAX_BATCH_BYTES + 1)));
        assert!(seg_calls.contains(&(false, Kind::Inlays, "big-inlay.mp4".into(), MAX_BATCH_BYTES + 500)));

        let prog = seen_progress.lock().unwrap();
        assert!(prog.windows(2).all(|w| w[0].0 <= w[1].0), "progress bytes must be monotonic");
        let committed = 4 + 4 + (MAX_BATCH_BYTES + 1) + (MAX_BATCH_BYTES + 10) + (MAX_BATCH_BYTES + 500);
        assert_eq!(*prog.last().unwrap(), (committed + (MAX_BATCH_BYTES + 20) / 2, 5));
    }
}
