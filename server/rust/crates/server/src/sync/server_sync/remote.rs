//! The other device, over HTTP: [`Remote`] as a [`SyncSide`] and [`BlobSide`].

use super::*;

// ── the other device, over HTTP ────────────────────────────────────────────

#[derive(Clone)]
pub(super) struct Remote {
    /// Set only after a positive capability response from the paired server.
    pub(super) local: Option<Weak<Sync>>,
    pub(super) activity: Weak<Sync>,
    pub(super) peer_id: Option<String>,
    pub(super) hold: tokio::sync::watch::Receiver<Option<Instant>>,
    pub(super) client: reqwest::Client,
    pub(super) url: String,
    pub(super) token: String,
}

enum Body {
    None,
    Index(String),
    Catalog(String),
    Packed(Value),
    WholeFile(Value),
    Segment(Value),
    Json(Value),
}

const MAX_CONSECUTIVE_TIMEOUT_SPLITS: usize = 3;
const MAX_CONSECUTIVE_SIZE_SPLITS: usize = 6;
const MAX_TOTAL_TIMEOUT_SPLITS: usize = 16;

pub(super) fn transport_error(path: &str, e: reqwest::Error) -> SyncError {
    // No URLs, raw error strings, IDs or query values in persisted history.
    let stage = match path.split('?').next().and_then(|p| p.strip_prefix("/api/sync/")) {
        Some(p @ ("hello" | "version" | "index" | "entities" | "apply" | "base"
            | "blobs" | "blobs/read" | "blobs/write")) => p,
        Some("apply-blocks") => "apply",
        Some("base/confirm") => "base",
        Some(p) if p.starts_with("watch/") => "watch",
        _ => "sync",
    };
    use std::error::Error;
    use std::io::ErrorKind;
    let io = std::iter::successors(e.source(), |&cause| cause.source())
        .find_map(|cause| cause.downcast_ref::<std::io::Error>().map(std::io::Error::kind));
    let (code, reason) = if e.is_connect() && e.is_timeout() {
        ("CONNECT_TIMEOUT", "connect timeout")
    } else if e.is_timeout() {
        ("RESPONSE_TIMEOUT", "response timeout")
    } else if io == Some(ErrorKind::ConnectionRefused) {
        ("CONNECTION_REFUSED", "connection refused")
    } else if e.is_connect() {
        ("CONNECT_FAILED", "connection failed")
    } else if e.is_body() || e.is_decode() || matches!(io, Some(ErrorKind::ConnectionReset | ErrorKind::BrokenPipe | ErrorKind::UnexpectedEof)) {
        ("INTERRUPTED", "transfer interrupted")
    } else {
        ("REQUEST_FAILED", "request failed")
    };
    SyncError { offline: true, ..SyncError::coded(format!("{stage}: {reason}"), code) }
}

fn is_timeout_error(e: &SyncError) -> bool {
    e.code.as_deref() == Some("RESPONSE_TIMEOUT") || matches!(e.status, Some(408 | 504))
}

fn is_size_error(e: &SyncError) -> bool {
    e.status == Some(413)
}

// A socket can remain open for minutes when a phone changes networks.
// Leave the overall budget for slow links, but stop a silent file batch
// promptly. Do not apply this to document commits or intentional long polls.
const FILE_READ_IDLE: Duration = Duration::from_secs(16);
const FILE_WRITE_IDLE: Duration = Duration::from_secs(30);

fn stalled_batch(path: &str) -> SyncError {
    let op = if path == "/api/sync/blobs/write" { "blobs/write" } else { "blobs/read" };
    SyncError { offline: true, ..SyncError::coded(format!("{op}: response timeout"), "RESPONSE_TIMEOUT") }
}

async fn while_progressing<T>(
    path: &str,
    idle: Duration,
    completed: impl Fn() -> u64,
    future: impl std::future::Future<Output = T>,
) -> Result<T, SyncError> {
    tokio::pin!(future);
    let mut seen = completed();
    loop {
        match tokio::time::timeout(idle, &mut future).await {
            Ok(value) => return Ok(value),
            Err(_) => {
                let current = completed();
                if current <= seen { return Err(stalled_batch(path)); }
                seen = current;
            }
        }
    }
}

pub(super) struct VersionAnswer {
    pub(super) peer_pass: bool,
    pub(super) resting: bool,
    pub(super) blocks: bool,
    pub(super) blob_segments: bool,
    pub(super) drafts: bool,
    pub(super) offers_draft: bool,
    pub(super) version: Value,
    pub(super) can_sync: bool,
    pub(super) send_only: Option<bool>,
    pub(super) revision: Option<u64>,
    pub(super) active: Value,
    pub(super) received: bool,
    pub(super) addresses: Vec<String>,
    pub(super) paused: bool,
    pub(super) ask: bool,
    pub(super) decision: Value,
    pub(super) question: Option<String>,
    /// When the other device was last used (its clock), if it says.
    pub(super) last_used_at: Option<f64>,
    /// Its screens (ready | busy | none); its mode travels as `ask`.
    pub(super) screen: &'static str,
    /// Its clock relative to this one, from the round trip.
    pub(super) clock: Option<decide::Clock>,
}

impl Remote {
    fn track(&self, flow: activity::Flow, batch: activity::Batch, pending: bool) -> activity::Ticket {
        match (self.activity.upgrade(), self.peer_id.as_deref()) {
            (Some(s), Some(id)) => s.track(id, flow, batch, pending),
            _ => activity::Ticket::default(),
        }
    }

    fn previous_frame(&self) -> Option<wire::Frame> {
        let sync = self.local.as_ref()?.upgrade()?;
        let cache = sync.cache.lock_or_reset();
        cache.exchange.received.get(self.peer_id.as_deref()?).cloned()
    }

    async fn call(&self, path: &str, method: reqwest::Method, body: Body, timeout: Duration) -> Result<Value, SyncError> {
        self.call_tracked(path, method, body, timeout, None).await
    }

    async fn call_tracked(&self, path: &str, method: reqwest::Method, body: Body, timeout: Duration, ticket: Option<&activity::Ticket>) -> Result<Value, SyncError> {
        let mut hold = self.hold.clone();
        let paused = || SyncError::coded("Sync paused for update", "SYNC_PAUSED");
        if crate::app_shell::installing() || hold.borrow_and_update().is_some_and(|until| until > Instant::now()) {
            return Err(paused());
        }
        // Cancel pending reads, including a probe of an offline device.
        // Already dispatched writes must finish at the transaction boundary.
        let read = method == reqwest::Method::GET || matches!(path, "/api/sync/entities" | "/api/sync/blobs/read");
        tokio::select! {
            biased;
            _ = hold.wait_for(|v| v.is_some_and(|until| until > Instant::now())), if read => Err(paused()),
            result = self.send_request(path, method, body, timeout, ticket) => result,
        }
    }

    async fn send_request(&self, path: &str, method: reqwest::Method, body: Body, timeout: Duration, ticket: Option<&activity::Ticket>) -> Result<Value, SyncError> {
        let t = Instant::now();
        let mut req = self.client.request(method, format!("{}{path}", self.url)).timeout(timeout);
        if path != "/api/sync/hello" {
            req = req.header(TOKEN_HEADER, self.token.as_str());
        }
        if let Some((counters, segment_state)) = self.progress_header(path) {
            req = req.header(transfer::HEADER, counters);
            if let (Body::Segment(_), Some(state)) = (&body, segment_state) {
                req = req.header(transfer::SEGMENT_STATE_HEADER, state);
            }
        }
        if path == "/api/sync/version" {
            req = req
                .header("x-risu-chat-blocks", "1")
                .header("x-risu-handoff-draft", "1")
                .header("x-risu-send-only", "1")
                .header(segments::CAPABILITY_HEADER, "1");
            if self.activity.upgrade().is_some_and(|s| s.vol.lock_or_recover().presence.resting()) {
                req = req.header("x-risu-resting", "1");
            }
        }
        // Don't compress media. Prefer fast zstd for chat batches and
        // indexes, with gzip available from older devices.
        if path == "/api/sync/blobs/read" {
            req = req.header("accept-encoding", "identity");
        } else if matches!(path, "/api/sync/index" | "/api/sync/entities") {
            req = req.header("accept-encoding", STRUCTURED_ENCODINGS);
        } else if path == "/api/sync/blobs" {
            req = req.header("accept-encoding", "gzip");
        }
        let segment_heavy = matches!(&body, Body::Segment(_)) && timeout >= HEAVY_REQUEST_TIMEOUT;
        let legacy_large = matches!(&body, Body::WholeFile(_));
        let file_idle = if segment_heavy {
            None
        } else {
            match path {
                "/api/sync/blobs/read" => Some(FILE_READ_IDLE),
                "/api/sync/blobs/write" => Some(FILE_WRITE_IDLE),
                _ => None,
            }
        };
        let mut upload = None;
        let mut sent = 0usize;
        req = match body {
            Body::None => req,
            Body::Index(cursor) => req.header(wire::HEADER, cursor),
            Body::Catalog(cursor) => req.header(catalog::HEADER, cursor),
            Body::Packed(v) | Body::WholeFile(v) => {
                // Compress large apply payloads (both Rust and Node body-parser inflate gzip);
                // already-compressed media blobs stay raw.
                let is_apply = matches!(path, "/api/sync/apply" | "/api/sync/apply-blocks");
                let (b, gzip) = if is_apply {
                    tokio::task::spawn_blocking(move || chat_blocks::encode(&v)).await.map_err(|e| SyncError::new(e.to_string()))?
                } else if path == "/api/sync/blobs/write" {
                    let packed = tokio::task::spawn_blocking(move || crate::risusave::pack(&v)).await.map_err(|e| SyncError::new(e.to_string()))?;
                    (packed, false)
                } else {
                    (crate::risusave::pack(&v), false)
                };
                if gzip { req = req.header("content-encoding", "gzip"); }
                sent = b.len();
                req = req.header("content-type", "application/octet-stream");
                if let Some(m) = self.data_meter(path, "send", sent as u64) {
                    if file_idle.is_some() { upload = Some(m.clone()); }
                    req.header("content-length", sent).body(reqwest::Body::wrap_stream(m.stream::<std::io::Error>(b.into())))
                } else {
                    req.body(b)
                }
            }
            Body::Segment(v) => {
                let b = tokio::task::spawn_blocking(move || crate::risusave::pack(&v))
                    .await
                    .map_err(|e| SyncError::new(e.to_string()))?;
                sent = b.len();
                req = req
                    .header(segments::SEGMENT_HEADER, "1")
                    .header("content-type", "application/octet-stream");
                if let Some(m) = self.data_meter(path, "send", sent as u64) {
                    if file_idle.is_some() { upload = Some(m.clone()); }
                    req.header("content-length", sent).body(reqwest::Body::wrap_stream(m.stream::<std::io::Error>(b.into())))
                } else {
                    req.body(b)
                }
            }
            Body::Json(v) => {
                let raw = crate::jsjson::to_vec(&v);
                if path == "/api/sync/base" && raw.len() >= 16 * 1024 {
                    let zipped = tokio::task::spawn_blocking(move || {
                        use std::io::Write;
                        let mut enc = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
                        enc.write_all(&raw).ok()?;
                        let out = enc.finish().ok()?;
                        (out.len() + 256 < raw.len()).then_some(out)
                    })
                    .await
                    .ok()
                    .flatten();
                    if let Some(z) = zipped {
                        sent = z.len();
                        req.header("content-type", "application/json").header("content-encoding", "gzip").body(z)
                    } else {
                        let b = crate::jsjson::to_vec(&v);
                        sent = b.len();
                        req.header("content-type", "application/json").body(b)
                    }
                } else {
                    sent = raw.len();
                    req.header("content-type", "application/json").body(raw)
                }
            }
        };
        // A legacy server reads and packs an entire large file before
        // replying, or persists it before sending the ACK. Preserve its
        // longer header budget. Once receiving data, detect real stalls.
        let resp = match file_idle.filter(|_| !legacy_large) {
            Some(idle) => while_progressing(path, idle, || upload.as_ref().map_or(0, |m| m.completed_bytes()), req.send()).await?,
            None => req.send().await,
        }.map_err(|e| transport_error(path, e))?;
        drop(upload);
        let status = resp.status().as_u16();
        let mut receiving = ticket.filter(|_| (200..300).contains(&status));
        let ct = resp.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
        let bytes = if path == "/api/sync/hello" {
            let mut resp = resp;
            let mut bytes = bytes::BytesMut::new();
            while let Some(chunk) = resp.chunk().await.map_err(|e| transport_error(path, e))? {
                if bytes.len() + chunk.len() > 16384 { return Err(SyncError::offline("Invalid sync greeting")); }
                bytes.extend_from_slice(&chunk);
            }
            bytes.freeze()
        } else if let Some(idle) = file_idle {
            // Also cover small and chunked replies without a progress meter.
            let meter = self.data_meter(path, "receive", resp.content_length().unwrap_or(0));
            let mut resp = resp;
            let mut buf = bytes::BytesMut::new();
            while let Some(chunk) = tokio::time::timeout(idle, resp.chunk()).await
                .map_err(|_| stalled_batch(path))?.map_err(|e| transport_error(path, e))?
            {
                if let Some(t) = receiving.take() { t.receiving(); }
                if let Some(m) = &meter { m.add(chunk.len()); }
                buf.extend_from_slice(&chunk);
            }
            buf.freeze()
        } else if let Some(m) = self.data_meter(path, "receive", resp.content_length().unwrap_or(0)) {
            let mut resp = resp;
            let mut buf = bytes::BytesMut::new();
            while let Some(chunk) = resp.chunk().await.map_err(|e| transport_error(path, e))? {
                if let Some(t) = receiving.take() { t.receiving(); }
                m.add(chunk.len());
                buf.extend_from_slice(&chunk);
            }
            buf.freeze()
        } else {
            resp.bytes().await.map_err(|e| transport_error(path, e))?
        };
        log::debug!("[Sync] call {path}: sent {sent} B, got {} B, {} ms", bytes.len(), t.elapsed().as_millis());
        if !(200..300).contains(&status) {
            let mut e = SyncError::new(format!("{path} answered {status}"));
            e.status = Some(status);
            // Proxies often answer a probe before Wi-Fi or the peer is ready.
            // Only transient probe responses are connectivity failures. Keep
            // authorization and protocol failures visible on identified peers.
            e.offline = path == "/api/sync/version?revision=1" && matches!(status, 408 | 502 | 503 | 504);
            if let Ok(v) = crate::jsjson::parse(&bytes) {
                if let Some(c) = v.get("code").as_str() {
                    e.code = Some(c.to_string());
                }
            }
            return Err(e);
        }
        if ct.contains("application/octet-stream") {
            if bytes.len() >= 64 * 1024 {
                let path_owned = path.to_string();
                tokio::task::spawn_blocking(move || {
                    crate::risusave::unpack(&bytes, false).map_err(|e| SyncError::new(format!("{path_owned}: {}", e.0)))
                })
                .await
                .map_err(|e| SyncError::new(e.to_string()))?
            } else {
                crate::risusave::unpack(&bytes, false).map_err(|e| SyncError::new(format!("{path}: {}", e.0)))
            }
        } else {
            crate::jsjson::parse(&bytes).map_err(|e| SyncError::new(format!("{path}: {e}")))
        }
    }

    pub(super) async fn identify(&self, expected: &str) -> Result<(), SyncError> {
        let hello = self.call("/api/sync/hello", reqwest::Method::GET, Body::None, Duration::from_secs(5)).await
            .map_err(|mut e| {
                // This GET is anonymous. A 404, login page, etc. at a
                // reassigned IP says nothing about the saved pairing.
                if e.code.as_deref() != Some("SYNC_PAUSED") {
                    e.offline = true;
                }
                e
            })?;
        if hello.get("app").as_str() != Some(APP_TAG) || hello.get("deviceId").as_str() != Some(expected) {
            return Err(SyncError { offline: true, ..SyncError::coded("Another device answered at that address.", "OTHER_DEVICE") });
        }
        if hello.get("protocol").as_f64() != Some(PROTOCOL as f64) {
            return Err(SyncError::coded("The other device runs an incompatible version.", "PROTOCOL_MISMATCH"));
        }
        Ok(())
    }

    pub(super) async fn compare_files(&self, local: Arc<catalog::Catalog>) -> Result<(blobs::Listing, blobs::Listing), SyncError> {
        use catalog::Comparison;
        let read = |cursor: String| async move {
            blobs::with_transient_retry(|| self.call("/api/sync/blobs", reqwest::Method::GET, Body::Catalog(cursor.clone()), REQUEST_TIMEOUT)).await
        };
        let value = read(local.request()).await?;
        let first = local.clone();
        let mut result = tokio::task::spawn_blocking(move || first.compare(value)).await.map_err(|e| SyncError::new(e.to_string()))??;
        loop {
            match result {
                Comparison::Done(here, there) => return Ok((here, there)),
                Comparison::Pages(pages) => {
                    let value = read(pages.request()).await?;
                    let local = local.clone();
                    result = tokio::task::spawn_blocking(move || pages.accept(&local, value)).await.map_err(|e| SyncError::new(e.to_string()))??;
                }
            }
        }
    }

    pub(super) async fn watch(&self, last: u64) -> Result<u64, SyncError> {
        let v = self.call(&format!("/api/sync/watch/{last}"), reqwest::Method::GET, Body::None, Duration::from_secs(25)).await?;
        v.get("revision").as_f64().map(|n| n as u64).ok_or_else(|| SyncError::new("No watch revision"))
    }

    pub(super) async fn revision(&self) -> Result<u64, SyncError> {
        let v = self.call("/api/sync/version?revision=1", reqwest::Method::GET, Body::None, Duration::from_secs(5)).await?;
        if v.get("protocol").as_f64() != Some(PROTOCOL as f64) {
            return Err(SyncError::coded("The other device runs an incompatible version.", "PROTOCOL_MISMATCH"));
        }
        v.get("watchRevision").as_f64().map(|n| n as u64).ok_or_else(|| SyncError::new("No watch revision"))
    }

    pub(super) async fn version(&self, timeout: Duration) -> Result<VersionAnswer, SyncError> {
        let sent_at = now_ms();
        let a = self.call("/api/sync/version", reqwest::Method::GET, Body::None, timeout).await?;
        let received_at = now_ms();
        // A device on another protocol would store data it cannot read.
        if a.get("protocol").as_f64() != Some(PROTOCOL as f64) {
            return Err(SyncError::coded("The other device runs an incompatible version.", "PROTOCOL_MISMATCH"));
        }
        Ok(VersionAnswer {
            peer_pass: a.get("peerPass").as_bool() == Some(true),
            resting: a.get("resting").as_bool() == Some(true),
            version: a.get("version").clone(),
            blocks: a.get("chatBlocks").as_f64() == Some(1.0),
            blob_segments: a.get("blobSegments").as_f64() == Some(1.0),
            drafts: a.get("draftTransfer").as_f64() == Some(1.0),
            offers_draft: a.get("draftOffered").as_bool() == Some(true),
            can_sync: a.get("canSync").as_bool().unwrap_or_else(|| a.get("screen").as_str() == Some("ready")),
            send_only: a.get("sendOnly").as_bool(),
            active: a.get("activeDevice").clone(),
            received: a.get("handoffReady").as_bool() == Some(true),
            revision: a.get("watchRevision").as_f64().map(|n| n as u64),
            addresses: unique(a.get("addresses").as_arr().cloned().unwrap_or_default()),
            paused: matches!(a.get("paused"), Value::Bool(true)),
            ask: matches!(a.get("ask"), Value::Bool(true)),
            screen: match a.get("screen").as_str() {
                Some("ready") => "ready",
                Some("busy") => "busy",
                _ => "none",
            },
            decision: if a.get("decision").is_nullish() { Value::Null } else { a.get("decision").clone() },
            question: a.get("question").as_str().map(str::to_string),
            last_used_at: a.get("lastUsedAt").as_f64().filter(|n| n.is_finite()),
            // The other clock minus this one, give or take half the round trip.
            clock: a.get("now").as_f64().filter(|n| n.is_finite()).map(|now| decide::Clock {
                offset: now - (sent_at + received_at) / 2.0,
                uncertainty: (received_at - sent_at) / 2.0,
            }),
        })
    }

    pub(super) async fn question(&self, body: Value) -> Result<Value, SyncError> {
        self.call("/api/sync/question", reqwest::Method::POST, Body::Json(body), PROBE_TIMEOUT).await
    }

    pub(super) async fn segment_read(&self, body: Value, timeout: Duration) -> Result<Value, SyncError> {
        self.call("/api/sync/blobs/read", reqwest::Method::POST, Body::Segment(body), timeout).await
    }

    pub(super) async fn segment_write(&self, body: Value, timeout: Duration) -> Result<Value, SyncError> {
        self.call("/api/sync/blobs/write", reqwest::Method::POST, Body::Segment(body), timeout).await
    }
}

impl Remote {
    async fn fetch_entity_chunk_with_timeout(&self, chunk: &[String], timeout: Duration, retry_delays_ms: &[u64], ticket: &activity::Ticket) -> Result<IndexMap<String, Value>, SyncError> {
        let mut request = jsobj! {"ids" => Value::from(str_vals(chunk))};
        let mut bases = IndexMap::new();
        let frame = self.previous_frame();
        let wanted: Vec<String> = chunk.iter().filter(|id| id.starts_with("chat:") &&
            frame.as_ref().and_then(|f| f.sizes.get(*id)).is_none_or(|n| *n >= chat_blocks::MIN)).cloned().collect();
        if let Some(sync) = self.local.as_ref().and_then(Weak::upgrade).filter(|_| !wanted.is_empty()) {
            bases = ServerLocal(sync.clone(), None).run(move |h| Ok(chat_blocks::bases(h, &wanted))).await?;
            if !bases.is_empty() {
                let shared = bases.clone();
                request.set("blockBases", sync.blocking(move |_| chat_blocks::signatures(&shared)).await);
            }
        }
        let mut attempt = 0usize;
        let v = loop {
            match self.call_tracked("/api/sync/entities", reqwest::Method::POST, Body::Packed(request.clone()), timeout, Some(ticket)).await {
                Ok(v) => break v,
                // Do not retry timed-out chunks multiple times before halving them;
                // let `entities_with_timeout` split immediately (or fail if size 1).
                Err(e) if e.offline && !is_timeout_error(&e) && attempt < retry_delays_ms.len() => {
                    tokio::time::sleep(Duration::from_millis(retry_delays_ms[attempt])).await;
                    attempt += 1;
                }
                Err(e) => return Err(e),
            }
        };
        let mut values: IndexMap<String, Value> = v.get("values").as_obj().map(|o| o.iter().map(|(k, v)| (k.to_string(), v.clone())).collect()).unwrap_or_default();
        let deltas = v.get("chatBlocks").clone();
        if !deltas.is_undefined() {
            let decoded = tokio::task::spawn_blocking(move || chat_blocks::unpack(&bases, &deltas))
                .await.map_err(|e| SyncError::new(e.to_string()))?.ok_or_else(|| SyncError::new("Chat block verification failed"))?;
            for (id, val) in decoded {
                if values.insert(id, val).is_some() { return Err(SyncError::new("Duplicate chat in transfer")); }
            }
        }
        Ok(values)
    }

    async fn entities_with_timeout(&self, ids: Vec<String>, timeout: Duration, retry_delays_ms: &[u64]) -> Result<IndexMap<String, Value>, SyncError> {
        let sizes = self.previous_frame().map(|f| f.sizes);
        self.fetch_batches(ids, timeout, retry_delays_ms, sizes.as_deref()).await
    }

    async fn fetch_batches(
        &self, ids: Vec<String>, timeout: Duration, retry_delays_ms: &[u64], sizes: Option<&HashMap<String, usize>>,
    ) -> Result<IndexMap<String, Value>, SyncError> {
        if ids.is_empty() {
            return Ok(IndexMap::new());
        }
        let total = ids.len() as f64;
        let mut queue: std::collections::VecDeque<_> = entity_chunks(&ids, sizes).into_iter().map(|ids| (ids, None)).collect();
        let mut all = IndexMap::with_capacity(ids.len());
        let mut done = 0usize;
        let mut consecutive_timeout_splits = 0usize;
        let mut consecutive_size_splits = 0usize;
        let mut total_timeout_splits = 0usize;
        // One batch of read-ahead only for measured, small rooms. Never
        // double up unknown sizes, large block bases or a retry after a
        // split. No detached tasks survive cancellation. Consume results
        // in request order, including when the first batch must split.
        let measured = |chunk: &[String]| chunk.iter().all(|id| {
            sizes.and_then(|m| m.get(id)).is_some_and(|n| *n > 0 && *n < chat_blocks::MIN)
        });
        let mut parallel = sizes.is_some() && queue.len() > 1;
        let fetch = async |chunk: &[String]| {
            let ticket = self.track(activity::Flow::Receive, activity::Batch::requested(chunk), true);
            let result = self.fetch_entity_chunk_with_timeout(chunk, timeout, retry_delays_ms, &ticket).await;
            (ticket, result)
        };
        while let Some((chunk, pending)) = queue.pop_front() {
            let (fetching, result) = if let Some(fetched) = pending {
                fetched
            } else if let Some((next, slot)) = queue.front_mut()
                .filter(|(next, ready)| parallel && ready.is_none() && measured(&chunk) && measured(next)) {
                let (first, second) = tokio::join!(fetch(&chunk), fetch(next));
                *slot = Some(second);
                first
            } else {
                fetch(&chunk).await
            };
            if result.is_err() { parallel = false; }
            match result {
                Ok(part) => {
                    fetching.dismiss();
                    consecutive_timeout_splits = 0;
                    consecutive_size_splits = 0;
                    let chunk_len = chunk.len();
                    for (k, v) in part {
                        all.insert(k, v);
                    }
                    done += chunk_len;
                    if let (Some(sync), Some(pid)) = (self.local.as_ref().and_then(Weak::upgrade), self.peer_id.as_deref()) {
                        sync.set_progress(pid, "transfer", done as f64, total, None);
                    }
                }
                Err(e) if chunk.len() > 1 && is_size_error(&e) && consecutive_size_splits < MAX_CONSECUTIVE_SIZE_SPLITS => {
                    fetching.dismiss();
                    consecutive_size_splits += 1;
                    let mid = chunk.len() / 2;
                    let right = chunk[mid..].to_vec();
                    let left = chunk[..mid].to_vec();
                    log::warn!("[Sync] entity chunk ({} items) hit size error ({}); splitting into {} + {}", chunk.len(), e.message, left.len(), right.len());
                    queue.push_front((right, None));
                    queue.push_front((left, None));
                }
                Err(e)
                    if chunk.len() > 1
                        && is_timeout_error(&e)
                        && consecutive_timeout_splits < MAX_CONSECUTIVE_TIMEOUT_SPLITS
                        && total_timeout_splits < MAX_TOTAL_TIMEOUT_SPLITS =>
                {
                    fetching.dismiss();
                    consecutive_timeout_splits += 1;
                    total_timeout_splits += 1;
                    let mid = chunk.len() / 2;
                    let right = chunk[mid..].to_vec();
                    let left = chunk[..mid].to_vec();
                    log::warn!("[Sync] entity chunk ({} items) timed out ({}); splitting into {} + {}", chunk.len(), e.message, left.len(), right.len());
                    queue.push_front((right, None));
                    queue.push_front((left, None));
                }
                Err(e) => return Err(e),
            }
        }
        Ok(all)
    }
}

/// Bound both bytes and item count. Unnegotiated peers keep the original
/// 8-chat / 64-item limit. Hints only affect scheduling; the payload and
/// reconstructed entity are checked independently before either side writes.
fn entity_chunks(ids: &[String], sizes: Option<&HashMap<String, usize>>) -> Vec<Vec<String>> {
    const TARGET: usize = 2 * 1024 * 1024;
    const MAX_IDS: usize = 1024;
    let mut chunks = Vec::new();
    let mut cur = Vec::new();
    let (mut bytes, mut unknown, mut unmeasured_chats) = (0usize, 0, 0);
    for id in ids {
        let hint = sizes.and_then(|m| m.get(id)).copied();
        let unknown_chat = hint.is_none() && id.starts_with("chat:");
        let size = hint.unwrap_or(if unknown_chat { TARGET / 8 } else { TARGET / 64 });
        if !cur.is_empty() && (cur.len() >= MAX_IDS || bytes.saturating_add(size) > TARGET ||
            (unknown_chat && unmeasured_chats >= 8) || (hint.is_none() && unknown >= 64)) {
            chunks.push(std::mem::take(&mut cur));
            (bytes, unknown, unmeasured_chats) = (0, 0, 0);
        }
        bytes = bytes.saturating_add(size);
        unknown += usize::from(hint.is_none());
        unmeasured_chats += usize::from(unknown_chat);
        cur.push(id.clone());
    }
    if !cur.is_empty() { chunks.push(cur); }
    chunks
}

// Hashing message blocks and serializing a large change must not occupy
// the async HTTP worker needed by interactive reads and status updates.
fn apply_message(change: Change, known: Value) -> (&'static str, Value) {
    let mut expect = Obj::with_capacity(change.expect.len());
    for (id, h) in &change.expect {
        expect.push_new(id.as_str().into(), h.as_deref().map(Value::from).unwrap_or(Value::Null));
    }
    let mut upserts = Obj::with_capacity(change.upserts.len());
    let mut deltas = Obj::new();
    for (id, u) in change.upserts {
        let mut o = Obj::with_capacity(3);
        if let Some(delta) = chat_blocks::split(&id, &u.v, known.get(&id)) {
            deltas.insert(id.as_str(), delta);
        } else {
            o.insert("v", u.v);
        }
        o.insert("t", u.t.map(Value::Num).unwrap_or(Value::Undefined));
        if let Some(m) = u.m {
            o.insert("m", Value::Num(m));
        }
        upserts.push_new(id.as_str().into(), Value::from(o));
    }
    let mut body = jsobj! {"expect" => Value::from(expect), "upserts" => Value::from(upserts), "removes" => Value::from(str_vals(&change.removes))};
    if !change.last_interaction.is_empty() {
        let mut o = Obj::new();
        for (cha, at) in &change.last_interaction {
            o.insert(cha.as_str(), Value::Num(*at));
        }
        body.set("lastInteraction", Value::from(o));
    }
    if change.require_ready {
        body.set("requireReady", Value::Bool(true));
    }
    let path = if deltas.is_empty() {
        "/api/sync/apply"
    } else {
        body.set("chatBlocks", Value::from(deltas));
        "/api/sync/apply-blocks"
    };
    (path, body)
}

impl SyncSide for Remote {
    async fn check_automatic(&self, sending_only: bool) -> Result<(), SyncError> {
        // Older peers ignore this query and reply with the usual version
        // object, which contains the same policy fields.
        let v = self.call("/api/sync/version?automatic=1", reqwest::Method::GET, Body::None, PROBE_TIMEOUT).await?;
        if v.get("protocol").as_f64() != Some(PROTOCOL as f64) {
            return Err(SyncError::coded("The other device runs an incompatible version.", "PROTOCOL_MISMATCH"));
        }
        if v.get("paused").as_bool() == Some(true) {
            return Err(SyncError::coded("The other device is resting.", "SYNC_PAUSED"));
        }
        if v.get("ask").as_bool() != Some(false) {
            return Err(SyncError::coded("Sync now requires confirmation.", "SYNC_MODE_CHANGED"));
        }
        let ready = v.get("canSync").as_bool().unwrap_or_else(|| v.get("screen").as_str() == Some("ready"));
        if !(ready || (sending_only && v.get("sendOnly").as_bool() == Some(true))) {
            let mut error = SyncError::coded("The other device is busy.", "SYNC_NOT_READY");
            error.side = Some("remote".into());
            return Err(error);
        }
        Ok(())
    }

    async fn index(&self) -> Result<IndexResult, SyncError> {
        let mut previous = self.previous_frame();
        let mut retry = true;
        loop {
            let cursor = previous.as_ref().map_or("full", |f| f.cursor.as_str()).to_owned();
            let value = match self.call("/api/sync/index", reqwest::Method::GET, Body::Index(cursor), HEAVY_REQUEST_TIMEOUT).await {
                Ok(v) => v,
                Err(e) if retry && e.offline => {
                    retry = false;
                    tokio::time::sleep(Duration::from_millis(600)).await;
                    continue;
                }
                Err(e) => return Err(e),
            };
            let peer = self.peer_id.clone();
            let old = previous.take();
            let can_refetch = old.is_some() && value.has("from");
            let decoded = tokio::task::spawn_blocking(move || wire::decode(&value, peer.as_deref(), old))
                .await.map_err(|e| SyncError::new(e.to_string()))?;
            match decoded {
                Ok((index, frame)) => {
                    if let Some(sync) = self.local.as_ref().and_then(Weak::upgrade) {
                        sync.cache.lock_or_reset().exchange.receive(&index.device_id, frame);
                        sync.touch_cache();
                    }
                    return Ok(index);
                }
                // Re-read once without a cursor. A missing full index must
                // never become a valid empty index and trigger deletions.
                Err(_) if can_refetch => continue,
                Err(e) => return Err(SyncError::new(e)),
            }
        }
    }
    async fn entities(&self, ids: Vec<String>) -> Result<IndexMap<String, Value>, SyncError> {
        self.entities_with_timeout(ids, REQUEST_TIMEOUT, &[350, 1_000]).await
    }
    async fn apply(&self, change: Change) -> Result<ApplyResult, SyncError> {
        let ticket = self.track(activity::Flow::Send, activity::Batch::change(&change), false);
        let mut known = Value::Undefined;
        if self.local.is_some() {
            let requested = chat_blocks::requested(&change);
            if !requested.is_empty() {
                let query = jsobj! {"ids" => Value::new_arr(), "askBlocks" => Value::from(str_vals(&requested))};
                let answer = self.call("/api/sync/entities", reqwest::Method::POST, Body::Packed(query), REQUEST_TIMEOUT).await?;
                known = answer.get("blockBases").clone();
            }
        }
        // Large initial sync pushes can take >5 min on slow Wi-Fi / Tailscale / Android flash.
        let apply_timeout = if change.upserts.len() >= 50 {
            Duration::from_secs(600)
        } else {
            HEAVY_REQUEST_TIMEOUT
        };
        let previous = if change.upserts.len() + change.removes.len() < 50 { self.previous_frame() } else { None };
        let (path, mut body) = if known.is_obj() || change.upserts.len() + change.removes.len() >= 50 {
            tokio::task::spawn_blocking(move || apply_message(change, known)).await.map_err(|e| SyncError::new(e.to_string()))?
        } else {
            apply_message(change, known)
        };
        if let Some(frame) = &previous {
            body.set("indexSince", Value::from(frame.cursor.as_str()));
        }
        let v = self.call(path, reqwest::Method::POST, Body::Packed(body), apply_timeout).await?;
        ticket.applied(v.get("ok").truthy());
        let mut after = None;
        if v.get("ok").truthy() && previous.is_some() && v.get("index").has("from") {
            let value = v.get("index").clone();
            let peer = self.peer_id.clone();
            // A missing, malformed or stale optional delta falls back to
            // the normal GET. Never resend the committed write.
            if let Ok(Ok((index, frame))) = tokio::task::spawn_blocking(move || wire::decode(&value, peer.as_deref(), previous)).await {
                if index.snapshot.is_some() && Some(index.rev.as_str()) == v.get("rev").as_str() {
                    if let Some(sync) = self.local.as_ref().and_then(Weak::upgrade) {
                        sync.cache.lock_or_reset().exchange.receive(&index.device_id, frame);
                        sync.touch_cache();
                    }
                    after = Some(index);
                }
            }
        }
        Ok(ApplyResult {
            ok: v.get("ok").truthy(),
            rev: crate::jsjson::to_js_string(v.get("rev")),
            changed: v.get("changed").as_arr().map(|a| a.iter().map(crate::jsjson::to_js_string).collect()),
            refused: v.get("refused").as_str().map(str::to_string),
            after,
        })
    }
    fn peer_hint(&self) -> Option<&str> { self.peer_id.as_deref() }
    async fn set_base(&self, _peer: &str, base: Arc<Base>, check: session::BaseCheck) -> Result<bool, SyncError> {
        let condition = metadata::base_condition(&check);
        if let Some(frame) = self.previous_frame().filter(|frame| frame.matches(&base)) {
            let confirm = jsobj! {"cursor" => frame.cursor.as_str(), "rev" => frame.rev.as_str(), "condition" => condition.clone()};
            match self.call("/api/sync/base/confirm", reqwest::Method::POST, Body::Json(confirm), REQUEST_TIMEOUT).await {
                Ok(v) if v.get("ok").truthy() => return Ok(true),
                Ok(v) if v.get("stale").as_bool() == Some(true) => return Ok(false),
                Ok(_) => {} // cache expired
                Err(e) if matches!(e.status, Some(404 | 405)) => {}
                Err(e) => return Err(e),
            }
        }
        let body = jsobj! {"base" => store::base_to_value(&base), "condition" => condition};
        let reply = self.call("/api/sync/base", reqwest::Method::POST, Body::Json(body), REQUEST_TIMEOUT).await?;
        if reply.get("stale").as_bool() == Some(true) { return Ok(false); }
        if !reply.get("ok").truthy() { return Err(SyncError::new("sync base not acknowledged")); }
        Ok(true)
    }
}

impl Remote {
    // The user can remove a peer or pause sync while many batches remain.
    // Keep already-dispatched operations atomic, then stop before the next.
    async fn check_file_link(&self) -> Result<(), SyncError> {
        let Some(id) = self.peer_id.clone() else { return Ok(()) };
        let Some(sync) = self.activity.upgrade() else {
            return Err(SyncError::coded("Sync stopped", "SYNC_PAUSED"));
        };
        let token = self.token.clone();
        if sync.blocking(move |s| s.writes_allowed() && s.get_peers().get(&id).get("token").as_str() == Some(&token)).await {
            Ok(())
        } else {
            Err(SyncError::coded("Sync paused before file request", "SYNC_PAUSED"))
        }
    }

    async fn read_files(&self, kind: Kind, names: Vec<String>, large: bool) -> Result<Payload, SyncError> {
        self.check_file_link().await?;
        let fetching = self.track(activity::Flow::Receive, activity::Batch::file_request(kind, &names), true);
        let mut o = Obj::new();
        o.insert(kind.name(), Value::from(str_vals(&names)));
        let request = if large { Body::WholeFile(Value::from(o)) } else { Body::Packed(Value::from(o)) };
        let v = self.call_tracked("/api/sync/blobs/read", reqwest::Method::POST, request, HEAVY_REQUEST_TIMEOUT, Some(&fetching)).await?;
        let data = blobs::payload_of(&v, kind)?;
        fetching.dismiss();
        Ok(data)
    }
}

impl BlobSide for Remote {
    async fn list(&self) -> Result<blobs::Listing, SyncError> {
        let v = self.call("/api/sync/blobs", reqwest::Method::GET, Body::None, REQUEST_TIMEOUT).await?;
        tokio::task::spawn_blocking(move || blobs::Listing::from_value(&v)).await.map_err(|e| SyncError::new(e.to_string()))?
    }
    async fn read(&self, kind: Kind, names: Vec<String>) -> Result<Payload, SyncError> {
        self.read_files(kind, names, false).await
    }
    async fn read_large(&self, kind: Kind, names: Vec<String>) -> Result<Payload, SyncError> {
        self.read_files(kind, names, true).await
    }
    async fn write(&self, kind: Kind, items: Payload) -> Result<u64, SyncError> {
        self.check_file_link().await?;
        let ticket = self.track(activity::Flow::Send, activity::Batch::files(&[(kind, &items)]), false);
        let count = items.len();
        let total_bytes: usize = items.iter().map(|(_, b)| b.len()).sum();
        let timeout = if total_bytes >= 4 * 1024 * 1024 { HEAVY_REQUEST_TIMEOUT } else { REQUEST_TIMEOUT };
        let mut inner = Obj::new();
        for (k, b) in items {
            inner.insert(k, Value::Bin(b));
        }
        let mut o = Obj::new();
        o.insert(kind.name(), Value::from(inner));
        let request = if total_bytes as u64 > blobs::MAX_BATCH_BYTES {
            Body::WholeFile(Value::from(o))
        } else {
            Body::Packed(Value::from(o))
        };
        let v = self.call("/api/sync/blobs/write", reqwest::Method::POST, request, timeout).await?;
        let n = v.get("written").as_f64().filter(|n| n.fract() == 0.0 && (0.0..=count as f64).contains(n))
            .map(|n| n as u64).ok_or_else(|| SyncError::new("invalid sync file acknowledgement"))?;
        ticket.files(n);
        Ok(n)
    }
}

#[cfg(test)]
mod update_tests {
    use super::*;

    #[tokio::test]
    async fn file_idle_timeout_only_interrupts_a_stalled_batch() {
        let ms = Duration::from_millis(25);
        let mut checkpoints = 0;
        let result = while_progressing("/api/sync/blobs/write", ms, || 0, std::future::pending::<()>()).await;
        let err = result.unwrap_err();
        assert!(err.offline && is_timeout_error(&err));
        let progress = std::cell::Cell::new(0);
        let result = while_progressing("/api/sync/blobs/write", ms, || {
            progress.set(progress.get() + 1);
            progress.get()
        }, async {
            tokio::time::sleep(ms * 3).await;
            checkpoints += 1;
        }).await;
        assert!(result.is_ok());
        assert_eq!(checkpoints, 1);
    }

    #[tokio::test]
    async fn update_interrupts_outstanding_reads_and_releases() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let (tx, hold) = tokio::sync::watch::channel(None);
        let remote = Remote {
            local: None,
            activity: Weak::new(),
            peer_id: None,
            client: reqwest::Client::builder().no_proxy().build().unwrap(),
            url: format!("http://{}", listener.local_addr().unwrap()),
            token: String::new(),
            hold,
        };
        let probe = remote.clone();
        let pending = tokio::spawn(async move { probe.version(Duration::from_secs(30)).await });
        let _connection = tokio::time::timeout(Duration::from_secs(5), listener.accept()).await.unwrap().unwrap();
        tx.send_replace(Some(Instant::now() + Duration::from_secs(120)));
        let result = tokio::time::timeout(Duration::from_secs(2), pending).await.unwrap().unwrap();
        assert_eq!(result.err().unwrap().code.as_deref(), Some("SYNC_PAUSED"));
        assert_eq!(remote.index().await.err().unwrap().code.as_deref(), Some("SYNC_PAUSED"));
        drop(listener);
        for release in [None, Some(Instant::now())] {
            tx.send_replace(release);
            assert_ne!(remote.index().await.err().unwrap().code.as_deref(), Some("SYNC_PAUSED"));
        }
    }

    #[test]
    fn entity_chunks_caps_chats_and_other_entities() {
        let mut ids: Vec<String> = (0..40).map(|i| format!("chat:c1:m{i}")).collect();
        ids.extend((0..140).map(|i| format!("char:c{i}")));
        let chunks = entity_chunks(&ids, None);
        assert!(chunks.len() >= 5);
        for chunk in &chunks {
            assert!(chunk.len() <= 64);
            let chats = chunk.iter().filter(|id| id.starts_with("chat:")).count();
            assert!(chats <= 16);
        }
        let flattened: Vec<String> = chunks.into_iter().flatten().collect();
        assert_eq!(flattened, ids);
    }

    fn test_remote(url: String) -> (tokio::sync::watch::Sender<Option<Instant>>, Remote) {
        let (tx, hold) = tokio::sync::watch::channel(None);
        (
            tx,
            Remote {
                local: None,
                activity: Weak::new(),
                peer_id: None,
                client: reqwest::Client::builder().no_proxy().build().unwrap(),
                url,
                token: String::new(),
                hold,
            },
        )
    }

    async fn spawn_entities_mock(
        mode: &'static str,
        max_ok_len: usize,
        seen: Arc<Mutex<Vec<usize>>>,
    ) -> (String, tokio::task::JoinHandle<()>) {
        let app = Router::new().route(
            "/api/sync/entities",
            post(move |body: bytes::Bytes| {
                let seen = seen.clone();
                async move {
                    let parsed = crate::risusave::unpack(&body, false).unwrap();
                    let ids: Vec<String> = parsed
                        .get("ids")
                        .as_arr()
                        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
                        .unwrap_or_default();
                    seen.lock_or_recover().push(ids.len());
                    if ids.len() > max_ok_len {
                        match mode {
                            "413" => return express::error(413, "request entity too large"),
                            "timeout" => {
                                // Only these requests should time out. A busy Windows
                                // runner can take >60 ms even for a successful local
                                // response, spuriously splitting the small batches.
                                std::future::pending::<()>().await;
                            }
                            "500" => return express::error(500, "boom"),
                            _ => {}
                        }
                    }
                    let mut values = Obj::new();
                    for id in ids {
                        values.insert(id.as_str(), Value::from(format!("val:{id}")));
                    }
                    packed(&jsobj! {"values" => Value::from(values)})
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{addr}"), handle)
    }

    #[tokio::test]
    async fn measured_batches_overlap_and_a_split_does_not_reorder_or_repeat_the_next_batch() {
        let barrier = Arc::new(tokio::sync::Barrier::new(2));
        let seen = Arc::new(Mutex::new(Vec::new()));
        let record = seen.clone();
        let app = Router::new().route("/api/sync/entities", post(move |headers: axum::http::HeaderMap, bytes: bytes::Bytes| {
            let barrier = barrier.clone();
            let seen = record.clone();
            async move {
                let body = crate::risusave::unpack(&bytes, false).unwrap();
                let ids = body.get("ids").as_arr().unwrap();
                let first = ids[0].as_str().unwrap();
                seen.lock_or_recover().push((first.to_owned(), ids.len()));
                if ids.len() == 16 {
                    // The second measured batch must start before the
                    // first responds, even on a single-threaded runtime.
                    barrier.wait().await;
                    if first == "chat:c:0" { return express::error(413, "split"); }
                }
                let mut values = Obj::new();
                for id in ids {
                    let key = id.as_str().unwrap();
                    values.insert(key, Value::from(format!("{key}{}", "reply".repeat(256))));
                }
                let result = packed_sync(&jsobj! {"values" => Value::from(values)},
                    header_str(&headers, "accept-encoding") == Some(STRUCTURED_ENCODINGS));
                assert_eq!(header_str(result.headers(), "content-encoding"), Some("zstd"));
                result
            }
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let (_hold, remote) = test_remote(format!("http://{}", listener.local_addr().unwrap()));
        let server = tokio::spawn(async move { let _ = axum::serve(listener, app).await; });
        let ids: Vec<_> = (0..32).map(|n| format!("chat:c:{n}")).collect();
        let sizes = ids.iter().cloned().map(|id| (id, 128 * 1024)).collect();
        let loaded = remote.fetch_batches(ids.clone(), Duration::from_secs(4), &[], Some(&sizes)).await.unwrap();
        server.abort();
        assert_eq!(loaded.keys().collect::<Vec<_>>(), ids.iter().collect::<Vec<_>>());
        for id in ids {
            assert_eq!(loaded[&id].as_str(), Some(format!("{id}{}", "reply".repeat(256)).as_str()));
        }
        let requests = seen.lock_or_recover();
        assert_eq!(requests.len(), 4);
        assert_eq!(requests.iter().filter(|(id, _)| id == "chat:c:16").count(), 1);
    }

    #[test]
    fn compression_is_negotiated_and_small_changes_stay_plain() {
        let large = jsobj! {"messages" => "abc".repeat(4096)};
        for (value, fast) in [(large, false), (jsobj! {"messages" => "small"}, true)] {
            let response = packed_sync(&value, fast);
            assert!(!response.headers().contains_key("content-encoding"));
        }
    }

    #[tokio::test]
    async fn entities_does_not_split_on_connection_refused_or_reset() {
        // 1) Refused connection (closed port): fails quickly without split explosion.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed_url = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);
        let (_hold_tx, remote) = test_remote(closed_url);
        let ids: Vec<String> = (0..16).map(|i| format!("char:c{i}")).collect();
        // Use a timeout longer than Windows' ~2s loopback WSAECONNREFUSED retry
        // so the real OS connection-refused error surfaces rather than request timeout.
        let err = remote.entities_with_timeout(ids.clone(), Duration::from_secs(10), &[10, 10]).await.unwrap_err();
        assert!(err.offline);
        assert!(matches!(err.message.as_str(), "entities: connection refused" | "entities: connection failed"), "{err:?}");
        assert!(!is_timeout_error(&err));

        // 2) Immediate TCP close (fetch failed): retries the single chunk at most 3 times, zero splits.
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let reset_url = format!("http://{}", listener.local_addr().unwrap());
        let accepted = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let acc_c = accepted.clone();
        let srv = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                acc_c.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                drop(stream);
            }
        });
        let (_hold_tx2, remote2) = test_remote(reset_url);
        let err2 = remote2.entities_with_timeout(ids, Duration::from_secs(2), &[5, 5]).await.unwrap_err();
        srv.abort();
        assert!(err2.offline);
        assert!(err2.message.starts_with("entities: ") && !err2.message.contains("127.0.0.1"));
        assert_eq!(accepted.load(std::sync::atomic::Ordering::SeqCst), 3, "must not re-split after 3 transport retries");
    }

    #[tokio::test]
    async fn entities_splits_on_size_and_timeout_and_bounds_persistent_timeouts() {
        let ids8: Vec<String> = (0..8).map(|i| format!("char:c{i}")).collect();

        // 1) HTTP 413 Payload Too Large: halves cleanly until <= 2 and succeeds.
        let seen_413 = Arc::new(Mutex::new(Vec::new()));
        let (url, h) = spawn_entities_mock("413", 2, seen_413.clone()).await;
        let (_t1, r1) = test_remote(url);
        let got = r1.entities_with_timeout(ids8.clone(), Duration::from_secs(2), &[5, 5]).await.unwrap();
        h.abort();
        assert_eq!(got.len(), 8);
        assert_eq!(*seen_413.lock_or_recover(), vec![8, 4, 2, 2, 4, 2, 2]);

        // 2) True request timeout on oversized chunks: splits immediately without 3x retry per chunk.
        let seen_to = Arc::new(Mutex::new(Vec::new()));
        let (url, h) = spawn_entities_mock("timeout", 2, seen_to.clone()).await;
        let (_t2, r2) = test_remote(url);
        let got = r2.entities_with_timeout(ids8.clone(), Duration::from_millis(500), &[5, 5]).await.unwrap();
        h.abort();
        assert_eq!(got.len(), 8);
        assert_eq!(*seen_to.lock_or_recover(), vec![8, 4, 2, 2, 4, 2, 2]);

        // 3) Persistent timeout on every size: bounded by MAX_CONSECUTIVE_TIMEOUT_SPLITS (64 -> 32 -> 16 -> 8, then stop).
        let ids64: Vec<String> = (0..64).map(|i| format!("char:c{i}")).collect();
        let seen_hang = Arc::new(Mutex::new(Vec::new()));
        let (url, h) = spawn_entities_mock("timeout", 0, seen_hang.clone()).await;
        let (_t3, r3) = test_remote(url);
        let err = r3.entities_with_timeout(ids64, Duration::from_millis(500), &[5, 5]).await.unwrap_err();
        h.abort();
        assert!(err.offline);
        assert_eq!(*seen_hang.lock_or_recover(), vec![64, 32, 16, 8]);

        // 4) Non-splittable HTTP 500: single attempt, no split.
        let seen_500 = Arc::new(Mutex::new(Vec::new()));
        let (url, h) = spawn_entities_mock("500", 0, seen_500.clone()).await;
        let (_t4, r4) = test_remote(url);
        let err = r4.entities_with_timeout(ids8, Duration::from_secs(2), &[5, 5]).await.unwrap_err();
        h.abort();
        assert_eq!(err.status, Some(500));
        assert_eq!(*seen_500.lock_or_recover(), vec![8]);
    }
}
