//! Progress follows the authenticated data request. No extra round trips,
//! timers per packet, changes to the commit protocol or user data in headers.
//! All counters are advisory and exist only while the HTTP body is alive.
use super::*;
use axum::body::Body;
use bytes::Bytes;
use futures_util::{stream, StreamExt};
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};

pub(super) const HEADER: &str = "x-risu-sync-progress";
pub(super) const SEGMENT_STATE_HEADER: &str = "x-risu-blob-state";
pub(super) const LARGE: u64 = 128 * 1024;
const BLOCK: usize = 64 * 1024;
const LIMIT: u64 = (1 << 53) - 1;

fn direction(path: &str) -> Option<(&'static str, &'static str)> {
    // Direction as seen by the device serving the request.
    Some(match path {
        "/api/sync/index" => ("compare", ""),
        "/api/sync/entities" => ("transfer", "send"),
        "/api/sync/apply" | "/api/sync/apply-blocks" => ("apply", "receive"),
        "/api/sync/blobs" => ("files", ""),
        "/api/sync/blobs/read" => ("files", "send"),
        "/api/sync/blobs/write" => ("files", "receive"),
        _ => return None,
    })
}

fn encode(p: &Value) -> String {
    let number = |v: &Value| v.as_f64().unwrap_or_default() as u64;
    format!(
        "{} {} {} {} {}",
        p.get("phase").as_str().unwrap_or(""),
        number(p.get("done")),
        number(p.get("total")),
        number(p.get("files").get("done")),
        number(p.get("files").get("total"))
    )
}

fn decode(peer: &str, phase: &str, header: Option<&str>) -> Value {
    let parse = || {
        let mut parts = header.filter(|s| s.len() <= 90)?.split(' ');
        // The URL determines the phase and direction. Never echo a header.
        if parts.next()? != phase {
            return None;
        }
        let number = |x: &str| x.parse::<u64>().ok().filter(|n| *n <= LIMIT);
        let done = number(parts.next()?)?;
        let total = number(parts.next()?)?;
        let files = number(parts.next()?)?;
        let count = number(parts.next()?)?;
        (parts.next().is_none() && done <= total && files <= count)
            .then_some((done, total, files, count))
    };
    let (done, total, files, count) = parse().unwrap_or_default();
    let percent = (done * 100).checked_div(total).unwrap_or(0);
    let mut p = jsobj! {
        "peerId" => peer, "phase" => phase, "percent" => percent as f64, "done" => done as f64,
        "total" => total as f64, "unit" => if phase == "files" { "bytes" } else { "items" },
    };
    if phase == "files" && count != 0 {
        p.set(
            "files",
            jsobj! {"done" => files as f64, "total" => count as f64},
        );
    }
    p
}

#[derive(Default)]
pub(super) struct Transfers {
    serial: u64,
    active: IndexMap<u64, Arc<Stats>>,
}

struct Stats {
    phase: Value,
    direction: &'static str,
    done: AtomicU64,
    total: AtomicU64,
}

impl Transfers {
    pub fn has_peer(&self, id: &str) -> bool {
        self.active.values().any(|s| s.phase.get("peerId").as_str() == Some(id))
    }

    pub(super) fn contains(&self, meter: &Meter) -> bool {
        self.active.get(&meter.id).is_some_and(|stats| Arc::ptr_eq(stats, &meter.stats))
    }

    pub(super) fn has_segment(&self, peer: &str, flow: &str) -> bool {
        self.active.values().any(|s| s.phase.get("segmented").as_bool() == Some(true)
            && s.direction == flow && s.phase.get("peerId").as_str() == Some(peer))
    }

    pub fn view(&self, local: Option<&Value>) -> Value {
        let Some(stats) = self.active.values().rev().find(|s| {
            local.is_none_or(|p| p.get("peerId").as_str() == s.phase.get("peerId").as_str())
        }) else {
            return local.cloned().unwrap_or(Value::Null);
        };
        let mut p = stats.phase.clone();
        if !stats.direction.is_empty() {
            p.set("direction", stats.direction.into());
            let done = stats.done.load(Relaxed);
            let total = stats.total.load(Relaxed);
            if total >= LARGE || done >= LARGE {
                p.set(
                    "batch",
                    jsobj! {"done" => done as f64, "total" => total as f64},
                );
            }
        }
        p
    }

    pub fn forget(&mut self, peer: &str) {
        self.active
            .retain(|_, s| s.phase.get("peerId").as_str() != Some(peer));
    }
}

pub(super) struct Meter {
    id: u64,
    sync: Weak<Sync>,
    stats: Arc<Stats>,
    inbound: bool,
}

impl Drop for Meter {
    fn drop(&mut self) {
        if let Some(s) = self.sync.upgrade() {
            {
                let mut v = s.vol.lock_or_recover();
                v.transfers.active.shift_remove(&self.id);
                if self.inbound {
                    if let Some(peer) = self.stats.phase.get("peerId").as_str() {
                        v.turns.inbound_data(peer, Instant::now());
                    }
                }
            }
            s.notify_activity();
        }
    }
}

impl Sync {
    fn meter(&self, phase: Value, flow: &'static str, inbound: bool) -> Arc<Meter> {
        let stats = Arc::new(Stats {
            phase,
            direction: flow,
            done: AtomicU64::new(0),
            total: AtomicU64::new(0),
        });
        let id = {
            let mut vol = self.vol.lock_or_recover();
            if inbound || stats.phase.has("segmentState") {
                vol.activity.note_step(&stats.phase);
            }
            if inbound {
                if let Some(peer) = stats.phase.get("peerId").as_str() {
                    vol.turns.inbound_data(peer, Instant::now());
                }
            }
            let transfers = &mut vol.transfers;
            transfers.serial = transfers.serial.wrapping_add(1);
            if transfers.active.len() >= 16 {
                transfers.active.shift_remove_index(0);
            }
            transfers.active.insert(transfers.serial, stats.clone());
            transfers.serial
        };
        self.notify_activity();
        Arc::new(Meter {
            id,
            stats,
            inbound,
            sync: Arc::downgrade(&self.me()),
        })
    }

    pub(super) fn incoming_meter(&self, device: &Value, req: &Request) -> Arc<Meter> {
        let (phase, flow) = direction(req.uri().path()).unwrap_or(("compare", ""));
        let peer = device.get("deviceId").as_str().unwrap_or_default();
        let mut counters = decode(peer, phase, header_str(req.headers(), HEADER));
        if phase == "files" && !flow.is_empty() && header_str(req.headers(), segments::SEGMENT_HEADER) == Some("1") {
            counters.set("segmented", Value::Bool(true));
            // Strict allowlist. Do not relay arbitrary peer text to the UI.
            if let Some(state @ ("resuming" | "retrying" | "verifying")) = header_str(req.headers(), SEGMENT_STATE_HEADER) {
                counters.set("segmentState", state.into());
            }
        }
        self.meter(counters, flow, true)
    }
}

impl Remote {
    fn data_progress(&self, path: &str) -> Option<(Arc<Sync>, Value)> {
        direction(path)?;
        let sync = self.activity.upgrade()?;
        let p = sync.vol.lock_or_recover().progress.clone()?;
        (p.get("peerId").as_str() == self.peer_id.as_deref()).then_some((sync, p))
    }

    pub(super) fn progress_header(&self, path: &str) -> Option<(String, Option<String>)> {
        let (_, p) = self.data_progress(path)?;
        Some((encode(&p), p.get("segmentState").as_str().map(str::to_owned)))
    }

    pub(super) fn data_meter(
        &self,
        path: &str,
        flow: &'static str,
        total: u64,
    ) -> Option<Arc<Meter>> {
        if total < LARGE && total != 0 {
            return None;
        }
        let (sync, p) = self.data_progress(path)?;
        let meter = sync.meter(p, flow, false);
        meter.stats.total.store(total, Relaxed);
        Some(meter)
    }
}

fn length(h: &axum::http::HeaderMap) -> u64 {
    header_str(h, "content-length")
        .and_then(|s| s.parse::<u64>().ok())
        .filter(|n| *n <= LIMIT)
        .unwrap_or(0)
}

impl Meter {
    pub(super) fn segment_progress(&self) -> Value {
        let mut phase = self.stats.phase.clone();
        phase.set("direction", self.stats.direction.into());
        phase.set("segmented", Value::Bool(true));
        phase
    }

    pub(super) fn completed_bytes(&self) -> u64 {
        self.stats.done.load(Relaxed)
    }

    pub fn add(&self, n: usize) {
        let before = self.stats.done.fetch_add(n as u64, Relaxed);
        if (before + n as u64) / LARGE != before / LARGE {
            if let Some(s) = self.sync.upgrade() {
                if self.inbound {
                    if let Some(peer) = self.stats.phase.get("peerId").as_str() {
                        s.vol.lock_or_recover().turns.inbound_data(peer, Instant::now());
                    }
                }
                s.notify_activity();
            }
        }
    }

    pub fn receive(self: &Arc<Self>, request: Request) -> Request {
        let size = length(request.headers());
        if size > 0 && size < LARGE {
            return request;
        }
        self.stats.total.store(size, Relaxed);
        let copy = self.clone();
        request.map(move |b| {
            Body::from_stream(b.into_data_stream().inspect(move |frame| {
                if let Ok(bytes) = frame {
                    copy.add(bytes.len());
                }
            }))
        })
    }

    // Split the existing allocation into views. Count bytes as the socket
    // consumes each frame. A cancelled request drops its meter immediately.
    pub fn stream<E>(
        self: Arc<Self>,
        bytes: Bytes,
    ) -> impl futures_util::Stream<Item = Result<Bytes, E>> {
        stream::unfold((self, bytes), |(m, mut b)| async move {
            if b.is_empty() {
                return None;
            }
            let chunk = b.split_to(b.len().min(BLOCK));
            m.add(chunk.len());
            Some((Ok(chunk), (m, b)))
        })
    }

    pub fn send(self: Arc<Self>, response: Resp) -> Resp {
        let size = length(response.headers());
        if size < LARGE {
            return response;
        }
        self.stats.total.store(size, Relaxed);
        response.map(move |b| {
            Body::from_stream(
                b.into_data_stream()
                    .map(move |part| {
                        let meter = self.clone();
                        match part {
                            Ok(data) => meter.stream::<axum::Error>(data).left_stream(),
                            Err(err) => stream::once(async { Err(err) }).right_stream(),
                        }
                    })
                    .flatten(),
            )
        })
    }
}

#[test]
fn remote_progress_is_numeric_bounded_and_always_scoped_to_the_request() {
    let p = decode("phone", "files", Some("files 1200 2400 3 4"));
    assert_eq!(p.get("percent").as_f64(), Some(50.0));
    assert_eq!(encode(&p), "files 1200 2400 3 4");
    for bad in [
        None,
        Some("other 5 9 0 0"),
        Some("files 5 4 0 0"),
        Some("files 0 1 0 0 private"),
        Some("files 0 9999999999999999999 0 0"),
        Some("files -1 1 0 0"),
        Some("files 1 2 9 4"),
    ] {
        let p = decode("phone", "files", bad);
        assert_eq!(encode(&p), "files 0 0 0 0");
        assert_eq!(p.get("peerId").as_str(), Some("phone"));
    }
}
