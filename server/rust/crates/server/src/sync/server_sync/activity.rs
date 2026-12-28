//! Small local activity feed. Keep only an allowlist of display metadata.
//! No bodies, plugin keys, setting values or credentials enter status, sync
//! history, peer responses or the on-disk database through this feed.
use super::*;
use std::collections::VecDeque;

const BATCHES: usize = 24;
const STEPS: usize = 12;
const SAMPLES: usize = 16;
// A segment can span many HTTP requests. Bridge short inter-request gaps
// in the UI only; this lease must never keep a link or a sync pass busy.
const SEGMENT_GAP: Duration = Duration::from_secs(3);
const KEEP: Duration = Duration::from_secs(10 * 60);

#[derive(Clone, Copy)]
pub(super) enum Flow {
    Send,
    Receive,
}

fn short(s: &str) -> String {
    s.chars().filter(|c| !c.is_control() && !matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')).take(80).collect()
}

#[derive(Default)]
pub(super) struct Batch {
    counts: IndexMap<(&'static str, bool), usize>,
    items: Vec<Value>,
    bytes: u64,
    total: usize,
}

impl Batch {
    fn count(&mut self, kind: &'static str, remove: bool) -> bool {
        self.total += 1;
        let count = self.counts.entry((kind, remove)).or_default();
        *count += 1;
        // Keep room for a later category in a large initial transfer.
        if self.items.len() < SAMPLES {
            return true;
        }
        if *count == 1 {
            if let Some(slot) = self.items.iter().rposition(|v| {
                let key = (v.get("kind").as_str().unwrap_or_default(), v.get("remove").truthy());
                self.items
                    .iter()
                    .filter(|item| item.get("kind").as_str() == Some(key.0) && item.get("remove").truthy() == key.1)
                    .nth(1)
                    .is_some()
            }) {
                self.items.swap_remove(slot);
                return true;
            }
        }
        false
    }

    fn entity(&mut self, id: &str, value: Option<&Value>, remove: bool) {
        let kind = if id.starts_with("device:") { "device" } else { decide::kind_of(id) };
        if !self.count(kind, remove) {
            return;
        }
        let mut item = jsobj! {"kind" => kind, "remove" => remove};
        let v = value.unwrap_or(&Value::Undefined);
        let title = if let Some(rest) = id.strip_prefix("chat:") {
            if let Some((cha, chat)) = rest.split_once(':') {
                item.set("cha", short(cha).into());
                item.set("chat", short(chat).into());
            }
            if let Some(messages) = v.get("message").as_arr() {
                item.set("messages", Value::Num(messages.len() as f64));
            }
            v.get("name").as_str()
        } else if let Some(cha) = id.strip_prefix("char:") {
            item.set("cha", short(cha).into());
            v.get("body").get("name").as_str()
        } else if let Some(cha) = id.strip_prefix("chats:") {
            item.set("cha", short(cha).into());
            None
        } else if id.starts_with("item:") && kind != "other" {
            v.get("displayName").as_str().or_else(|| v.get("name").as_str()).or_else(|| v.get("title").as_str())
        } else {
            None
        };
        if let Some(s) = title.filter(|s| !s.is_empty()) {
            item.set("name", short(s).into());
        }
        self.items.push(item);
    }

    pub fn change(change: &Change) -> Self {
        let mut batch = Self::default();
        for id in &change.removes {
            batch.entity(id, None, true);
        }
        for (id, u) in &change.upserts {
            batch.entity(id, Some(&u.v), false);
        }
        batch
    }

    pub fn values(values: &IndexMap<String, Value>) -> Self {
        let mut batch = Self::default();
        for (id, value) in values {
            batch.entity(id, Some(value), false);
        }
        batch
    }

    pub fn requested(ids: &[String]) -> Self {
        let mut batch = Self::default();
        for id in ids {
            batch.entity(id, None, false);
        }
        batch
    }

    fn file(&mut self, kind: Kind, name: &str, size: Option<u64>) {
        let kind = kind.name();
        if let Some(n) = size {
            self.bytes = self.bytes.saturating_add(n);
        }
        if self.count(kind, false) {
            let label = name.rsplit(['/', '\\']).next().unwrap_or("");
            let mut file = jsobj! {"kind" => kind, "name" => short(label)};
            if let Some(n) = size {
                file.set("bytes", Value::Num(n as f64));
            }
            self.items.push(file);
        }
    }

    pub fn files(lists: &[(Kind, &Payload)]) -> Self {
        let mut batch = Self::default();
        for &(kind, items) in lists {
            for (name, b) in items {
                batch.file(kind, name, Some(b.len() as u64));
            }
        }
        batch
    }

    pub fn segment(kind: Kind, name: &str, size: u64) -> Self {
        let mut batch = Self::default();
        batch.file(kind, name, Some(size));
        batch
    }

    pub fn file_request(kind: Kind, names: &[String]) -> Self {
        let mut batch = Self::default();
        for name in names {
            batch.file(kind, name, None);
        }
        batch
    }

    fn into_value(self) -> Value {
        let groups = self
            .counts
            .into_iter()
            .map(|((kind, remove), count)| {
                jsobj! {"kind" => kind, "remove" => remove, "count" => count as f64}
            })
            .collect::<Vec<_>>();
        jsobj! {"count" => self.total as f64, "bytes" => self.bytes as f64, "groups" => Value::from(groups), "items" => Value::from(self.items)}
    }
}

// Local-only identity, never serialized. The slot is scoped to peer, flow,
// kind and path. Distinguish source replacements even at the same size.
struct Segment {
    slot: String,
    hash: String,
    // Some while the matching request or response body is still live.
    sequence: Option<u64>,
    progress: Value,
}

struct Record {
    segment: Option<Segment>,
    id: u64,
    peer: String,
    updated: Instant,
    active: bool,
    data: Value,
}

#[derive(Default)]
pub(super) struct Activity {
    pub version: u64,
    notify_pending: bool,
    rows: VecDeque<Record>,
    steps: VecDeque<(Instant, Value)>,
    inventory: Option<(Instant, Value)>,
}

impl Activity {
    // These totals already exist in the catalog. Never scan storage for UI.
    pub fn inventory(&mut self, files: usize, bytes: u64) -> bool {
        if self.inventory.as_ref().is_some_and(|(time, v)| time.elapsed() < Duration::from_secs(5)
            && v.get("files").as_f64() == Some(files as f64) && v.get("bytes").as_f64() == Some(bytes as f64)) {
            return false;
        }
        self.inventory = Some((Instant::now(), jsobj! {
            "files" => files as f64, "bytes" => bytes as f64, "at" => now_ms(),
        }));
        self.version += 1;
        true
    }

    /// Keep phase changes even if they occurred between UI polls. The small
    /// allowlist deliberately excludes titles, paths, raw errors and tokens.
    pub fn note_step(&mut self, p: &Value) {
        let Some(peer) = p.get("peerId").as_str().filter(|s| !s.is_empty()) else { return };
        let Some(phase @ ("files" | "compare" | "transfer" | "apply")) = p.get("phase").as_str() else { return };
        let total = p.get("total").as_f64().unwrap_or_default();
        let files = p.get("files").get("total").as_f64().unwrap_or_default();
        let step = match (phase, p.get("segmentState").as_str()) {
            ("files", Some(s @ ("resuming" | "verifying" | "retrying"))) => s,
            ("files", _) if total == 0.0 && files == 0.0 => "fileList",
            ("files", _) if p.get("done").as_f64() == Some(total)
                && p.get("files").get("done").as_f64().unwrap_or_default() == files => "fileCheck",
            _ => phase,
        };
        if let Some((time, prev)) = self.steps.iter().find(|(_, item)| item.get("peerId").as_str() == Some(peer)) {
            if time.elapsed() < KEEP && prev.get("phase").as_str() == Some(step)
                && prev.get("total").as_f64() == Some(total) && prev.get("files").as_f64() == Some(files) {
                return;
            }
        }
        self.steps.truncate(STEPS - 1);
        self.steps.push_front((Instant::now(), jsobj! {
            "at" => now_ms(), "peerId" => peer, "phase" => step, "total" => total, "files" => files,
        }));
        self.version += 1;
    }

    pub fn prune(&mut self) {
        let before = self.rows.len();
        self.steps.retain(|(time, _)| time.elapsed() < KEEP);
        if self.inventory.as_ref().is_some_and(|(time, _)| time.elapsed() >= KEEP) {
            self.inventory = None;
        }
        self.rows.retain(|r| (r.active && r.segment.as_ref().is_none_or(|s| s.sequence.is_some())) || r.updated.elapsed() < KEEP);
        if before != self.rows.len() {
            self.version += 1;
        }
    }

    pub fn forget(&mut self, peer: &str) {
        self.rows.retain(|r| r.peer != peer);
        self.steps.retain(|(_, r)| r.get("peerId").as_str() != Some(peer));
        self.inventory = None;
        self.version += 1;
    }

    fn add(&mut self, peer: &str, flow: Flow, mut data: Value, pending: bool) -> u64 {
        self.prune();
        if self.rows.len() == BATCHES {
            if let Some(i) = self.rows.iter().rposition(|r| !r.active) {
                self.rows.remove(i);
            } else {
                self.rows.pop_back();
            }
        }
        self.version += 1;
        let id = self.version;
        data.set("id", Value::Num(id as f64));
        data.set("peerId", peer.into());
        data.set(
            "direction",
            Value::from(match flow {
                Flow::Send => "send",
                Flow::Receive => "receive",
            }),
        );
        data.set("state", Value::from(if pending { "fetching" } else { "working" }));
        data.set("at", Value::Num(now_ms()));
        self.rows.push_front(Record { segment: None, id, peer: peer.into(), updated: Instant::now(), active: true, data });
        id
    }

    fn begin_segment(&mut self, peer: &str, flow: Flow, batch: Batch, slot: &str, hash: &str, progress: Value) -> (u64, u64) {
        if let Some(i) = self.rows.iter().position(|r| r.segment.as_ref().is_some_and(|s| s.slot == slot)
            && (r.active || r.data.get("state").as_str() == Some("interrupted"))) {
            let mut row = self.rows.remove(i).unwrap();
            let part = row.segment.as_mut().unwrap();
            if part.hash == hash && row.data.get("bytes").as_f64() == Some(batch.bytes as f64) {
                // Keep one stable detail row across retries. A late dropped
                // response for the previous range cannot finish the new one.
                let id = row.id;
                self.version += 1;
                part.sequence = Some(self.version);
                part.progress = progress;
                row.active = true;
                row.updated = Instant::now();
                row.data.set("state", "working".into());
                self.rows.push_front(row);
                return (id, self.version);
            }
            row.active = false;
            row.data.set("state", "interrupted".into());
            row.segment = None;
            self.rows.push_front(row);
        }
        let id = self.add(peer, flow, batch.into_value(), false);
        self.rows.front_mut().unwrap().segment = Some(Segment {
            slot: slot.into(), hash: hash.into(), sequence: Some(id), progress,
        });
        (id, id)
    }

    pub(super) fn provided_segment(&self, slot: &str, hash: &str) -> bool {
        self.rows.iter().find(|r| r.segment.as_ref().is_some_and(|s| s.slot == slot))
            .is_some_and(|r| r.data.get("state").as_str() == Some("provided")
                && r.updated.elapsed() < KEEP && r.segment.as_ref().is_some_and(|s| s.hash == hash))
    }

    pub(super) fn interrupt_segment(&mut self, slot: &str) {
        for row in &mut self.rows {
            if row.active && row.segment.as_ref().is_some_and(|s| s.slot == slot) {
                row.active = false;
                row.data.set("state", "interrupted".into());
                self.version += 1;
            }
        }
    }

    fn expire_segments(&mut self, transfers: &transfer::Transfers) {
        for row in &mut self.rows {
            if row.active && row.segment.as_ref().is_some_and(|s| s.sequence.is_none())
                && row.updated.elapsed() >= SEGMENT_GAP
                && !transfers.has_segment(&row.peer, row.data.get("direction").as_str().unwrap_or("")) {
                row.active = false;
                row.data.set("state", "interrupted".into());
                self.version += 1;
            }
        }
    }

    // A request becomes a transfer only when its own response starts.
    // Multiple reads for the same device can arrive out of order.
    fn receiving(&mut self, id: u64) -> bool {
        let Some(row) = self.rows.iter_mut().find(|r| r.id == id && r.active) else { return false };
        if row.data.get("state").as_str() != Some("fetching") { return false; }
        row.data.set("state", "working".into());
        row.updated = Instant::now();
        self.version += 1;
        true
    }

    fn end(&mut self, id: u64, state: Option<&str>, written: Option<u64>) {
        let Some(idx) = self.rows.iter().position(|r| r.id == id) else {
            return;
        };
        self.version += 1;
        if let Some(state) = state {
            let row = &mut self.rows[idx];
            if let Some(part) = &mut row.segment {
                part.sequence = None;
            }
            row.active = row.segment.is_some() && state == "working";
            row.updated = Instant::now();
            row.data.set("state", state.into());
            if let Some(n) = written {
                row.data.set("written", Value::Num(n as f64));
            }
        } else {
            self.rows.remove(idx);
        }
    }

    pub fn active(&self) -> bool {
        self.rows.iter().any(|r| r.active)
    }

    pub fn has_peer(&self, id: &str) -> bool {
        // The HTTP meter already owns the actual inbound request. Keeping
        // an activity row between chunks must not suppress reconnects.
        self.rows.iter().any(|r| r.active && r.segment.is_none() && r.peer == id)
    }
    // The shared status reader needs a small, name-free preview even if a
    // quick exchange was already over by the time it woke up. Item titles
    // and identifiers stay behind the separate authenticated activity read.
    pub fn latest(&self) -> Value {
        let Some(row) = self.rows.iter().find(|r| r.active)
            .or_else(|| self.rows.front().filter(|r| r.updated.elapsed() < KEEP))
        else { return Value::Undefined };
        let mut out = Value::new_obj();
        for field in ["id", "peerId", "direction", "state", "count", "at", "bytes", "written", "groups"] {
            if row.data.has(field) { out.set(field, row.data.get(field).clone()); }
        }
        out
    }
    pub(super) fn view(&mut self) -> Value {
        self.prune();
        let rows = self.rows.iter().map(|r| r.data.clone()).collect::<Vec<_>>();
        let steps = self.steps.iter().map(|(_, step)| step.clone()).collect::<Vec<_>>();
        jsobj! {
            "version" => self.version as f64, "batches" => Value::from(rows),
            "steps" => Value::from(steps),
            "inventory" => self.inventory.as_ref().map(|(_, v)| v.clone()).unwrap_or(Value::Undefined),
        }
    }
}

impl Vol {
    // Refresh before both status and detail samples. Only the last peer's
    // validated numeric counters survive a gap, never the completed HTTP body.
    pub(super) fn ui_progress(&mut self) -> Value {
        self.activity.expire_segments(&self.transfers);
        let live = self.transfers.view(self.progress.as_ref());
        if !live.is_nullish() {
            return live;
        }
        self.activity.rows.iter().filter(|r| r.active)
            .find_map(|r| r.segment.as_ref().map(|s| s.progress.clone()))
            .unwrap_or(Value::Null)
    }
}

// Drop also runs on cancellation, early returns and server shutdown. A
// transient fetch is replaced by the actual apply/write, never counted twice.
#[derive(Default)]
pub(super) struct Ticket {
    sequence: Option<u64>,
    sync: Weak<Sync>,
    id: u64,
    total: usize,
    state: Option<&'static str>,
    written: Option<u64>,
}

impl Ticket {
    pub fn receiving(&self) {
        if let Some(sync) = self.sync.upgrade() {
            let changed = sync.vol.lock_or_recover().activity.receiving(self.id);
            if changed { sync.notify_activity(); }
        }
    }

    pub fn finish(mut self, state: &'static str) {
        self.state = Some(state);
    }
    pub fn files(mut self, n: u64) {
        self.state = Some(if n == self.total as u64 { "applied" } else { "partial" });
        self.written = Some(n);
    }
    pub fn applied(self, ok: bool) {
        self.finish(if ok { "applied" } else { "skipped" });
    }
    pub fn dismiss(mut self) {
        self.state = None;
    }
}

impl Drop for Ticket {
    fn drop(&mut self) {
        if let Some(sync) = self.sync.upgrade() {
            {
                let mut v = sync.vol.lock_or_recover();
                if let Some(seq) = self.sequence {
                    if !v.activity.rows.iter().any(|r| r.id == self.id && r.active
                        && r.segment.as_ref().is_some_and(|s| s.sequence == Some(seq))) {
                        return;
                    }
                }
                v.activity.end(self.id, self.state, self.written);
            }
            sync.notify_activity();
        }
    }
}

impl Sync {
    // A file sync may finish hundreds of batches per second. Publish one
    // trailing event for the burst so a peer that only serves requests also
    // clears its busy indicator. No task is held between transfers.
    pub(super) fn notify_activity(&self) {
        let Ok(rt) = tokio::runtime::Handle::try_current() else {
            return;
        };
        {
            let mut vol = self.vol.lock_or_recover();
            if vol.activity.notify_pending {
                return;
            }
            vol.activity.notify_pending = true;
        }
        let weak = Arc::downgrade(&self.me());
        rt.spawn(async move {
            tokio::time::sleep(Duration::from_millis(350)).await;
            if let Some(s) = weak.upgrade() {
                s.vol.lock_or_recover().activity.notify_pending = false;
                s.notify_ui();
            }
        });
    }

    pub(super) fn track_segment(&self, peer: &str, flow: Flow, batch: Batch, slot: &str, hash: &str, meter: &transfer::Meter) -> Ticket {
        let (id, sequence) = {
            let mut v = self.vol.lock_or_recover();
            // The request may have been forgotten while its blob was read.
            if !v.transfers.contains(meter) {
                return Ticket::default();
            }
            v.activity.begin_segment(peer, flow, batch, slot, hash, meter.segment_progress())
        };
        self.notify_activity();
        Ticket {
            sync: Arc::downgrade(&self.me()), id, sequence: Some(sequence),
            total: 1, state: Some("interrupted"), written: None,
        }
    }

    pub(super) fn track(&self, peer: &str, flow: Flow, batch: Batch, pending: bool) -> Ticket {
        let total = batch.total;
        if total == 0 || peer.is_empty() {
            return Ticket::default();
        }
        let data = batch.into_value();
        let id = self.vol.lock_or_recover().activity.add(peer, flow, data, pending);
        self.notify_activity();
        Ticket { sequence: None, sync: Arc::downgrade(&self.me()), id, total, state: Some("interrupted"), written: None }
    }
}

/// UI auth only. This route never calls a peer or joins the storage queue.
pub(super) async fn activity_route(Extension(r): Extension<SyncRef>, req: Request) -> Resp {
    let s = sync_or_resp!(r);
    check_auth!(s, req.headers());
    if let Err(e) = locked_refusal(&s) {
        return e;
    }
    let body = {
        // Keep the live meter available during long commits, even when
        // /status is waiting for the active editor to finish a handoff.
        let mut v = s.vol.lock_or_recover();
        let progress = v.ui_progress();
        let mut body = v.activity.view();
        body.set("progress", progress);
        body
    };
    let mut resp = json_resp(200, body);
    resp.headers_mut().insert(axum::http::header::CACHE_CONTROL, axum::http::HeaderValue::from_static("no-store"));
    resp
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phase_log_is_local_bounded_deduplicated_and_expires() {
        let mut a = Activity::default();
        assert!(a.inventory(200_000, 4_294_967_300));
        assert!(!a.inventory(200_000, 4_294_967_300));
        for done in 0..40 {
            a.note_step(&jsobj! {
                "peerId" => "pc", "phase" => "files", "done" => done as f64, "total" => 40.0,
                "files" => jsobj! {"done" => done as f64, "total" => 40.0},
                "name" => "secret file", "token" => "secret",
            });
        }
        assert_eq!(a.steps.len(), 1);
        let snapshot = a.view();
        assert_eq!(snapshot.get("inventory").get("bytes").as_f64(), Some(4_294_967_300.0));
        assert!(!crate::jsjson::to_vec(&snapshot).windows(6).any(|w| w == b"secret"));
        for i in 0..50 {
            a.note_step(&jsobj! {"peerId" => "pc", "phase" => "transfer", "total" => i as f64});
        }
        assert_eq!(a.steps.len(), STEPS);
        a.note_step(&jsobj! {"peerId" => "phone", "phase" => "apply"});
        a.forget("pc");
        assert_eq!(a.steps.len(), 1);
        assert!(a.inventory.is_none());
        a.inventory(10, 10);
        a.inventory.as_mut().unwrap().0 -= KEEP;
        a.steps.front_mut().unwrap().0 -= KEEP;
        a.prune();
        assert!(a.steps.is_empty() && a.inventory.is_none());
    }

    #[test]
    fn samples_are_bounded_without_losing_totals_names_or_deletions() {
        let mut b = Batch::default();
        let chat = jsobj! {"name" => "Title", "message" => Value::from(vec![jsobj! {"data" => "private"}])};
        for i in 0..10_000 {
            b.entity(&format!("chat:alice:{i}"), Some(&chat), false);
        }
        b.entity("plugin:sensitive-key", Some(&Value::from("sensitive-value")), false);
        b.entity("root:secret", None, true);
        b.file(Kind::Assets, "assets/private/test.png", Some(2048));
        let result = b.into_value();
        let rendered = crate::jsjson::stringify(&result).unwrap();
        assert!(!rendered.contains("sensitive") && !rendered.contains("private") && !rendered.contains("secret"));
        assert!(rendered.contains("test.png") && rendered.contains("Title"));
        assert_eq!(result.get("count").as_f64(), Some(10_003.0));
        assert_eq!(result.get("bytes").as_f64(), Some(2048.0));
        assert_eq!(result.get("items").as_arr().unwrap().len(), SAMPLES);
        assert_eq!(result.get("groups").at(0).get("count").as_f64(), Some(10_000.0));
        assert!(result.get("groups").at(2).get("remove").truthy());
    }

    #[test]
    fn only_the_ticket_whose_response_started_changes_from_requested_to_receiving() {
        let mut a = Activity::default();
        let early = a.add("phone", Flow::Receive, Value::new_obj(), true);
        let later = a.add("phone", Flow::Receive, Value::new_obj(), true);
        let before = a.version;
        assert!(a.receiving(early));
        assert_eq!(a.rows[0].id, later);
        assert_eq!(a.rows[0].data.get("state").as_str(), Some("fetching"));
        assert_eq!(a.rows[1].data.get("state").as_str(), Some("working"));
        assert!(!a.receiving(early));
        assert_eq!(a.version, before + 1);
        a.forget("phone");
        assert!(!a.receiving(later));
    }

    #[test]
    fn activity_keeps_active_batches_and_expires_or_forgets_finished_work() {
        let mut a = Activity::default();
        let live = a.add("phone", Flow::Receive, Value::new_obj(), true);
        for _ in 0..100 {
            let file = a.add("other", Flow::Send, Value::new_obj(), false);
            a.end(file, Some("partial"), Some(2));
        }
        assert!(a.active());
        assert_eq!(a.rows.len(), BATCHES);
        assert_eq!(a.rows.back().unwrap().id, live);
        a.forget("phone");
        a.end(live, Some("interrupted"), None);
        assert!(!a.active());
        assert_eq!(a.rows.front().unwrap().data.get("written").as_f64(), Some(2.0));
        for row in &mut a.rows {
            row.updated -= KEEP;
        }
        assert_eq!(a.view().get("batches").as_arr().unwrap().len(), 0);
    }

    #[tokio::test]
    async fn segment_preview_cannot_block_reconnect_or_expose_a_path_and_times_out_between_requests() {
        let node = super::super::test_peers::new_node("seg-activity");
        let s = &node.sync;
        let mk_meter = || {
            let request = axum::http::Request::builder().uri("/api/sync/blobs/write")
                .header(transfer::HEADER, "files 1024 4096 0 1")
                .header(segments::SEGMENT_HEADER, "1")
                .body(axum::body::Body::empty()).unwrap();
            s.incoming_meter(&jsobj! {"deviceId" => "pc"}, &request)
        };
        let meter = mk_meter();
        let part = |meter: &transfer::Meter, hash: &str| s.track_segment(
            "pc", Flow::Receive, Batch::segment(Kind::Assets, "assets/personal/한\u{202e}글.png", 4096),
            "test-slot", hash, meter,
        );
        let previous = part(&meter, "private-version");
        let id = previous.id;
        let latest = part(&meter, "private-version");
        assert_eq!(latest.id, id);
        drop(previous);
        latest.finish("working");
        {
            let mut v = s.vol.lock_or_recover();
            v.activity.rows[0].updated -= SEGMENT_GAP;
            assert_eq!(v.ui_progress().get("done").as_f64(), Some(1024.));
            assert!(v.activity.active(), "long uploads must stay visible");
            v.activity.rows[0].updated = Instant::now();
        }
        drop(meter);
        {
            let mut v = s.vol.lock_or_recover();
            assert!(!v.has_active_transfer("pc"));
            let p = v.ui_progress();
            assert_eq!(p.get("direction").as_str(), Some("receive"));
            assert!(p.get("segmented").truthy());
            let public = crate::jsjson::to_vec(&jsobj! {"transfer" => v.activity.latest(), "progress" => p});
            let detail = crate::jsjson::to_vec(&v.activity.view());
            assert!(!String::from_utf8(public).unwrap().contains("한글.png"));
            let text = String::from_utf8(detail).unwrap();
            assert!(text.contains("한글.png"));
            assert!(!text.contains("personal") && !text.contains("private-version") && !text.contains("test-slot"));
            v.activity.rows[0].updated -= SEGMENT_GAP;
            assert!(v.ui_progress().is_nullish());
            assert_eq!(v.activity.latest().get("state").as_str(), Some("interrupted"));
            assert!(!v.activity.active());
        }
        let meter = mk_meter();
        let resumed = part(&meter, "private-version");
        assert_eq!(resumed.id, id);
        let changed = part(&meter, "replacement");
        assert_ne!(changed.id, id);
        resumed.files(1);
        assert_eq!(s.vol.lock_or_recover().activity.latest().get("state").as_str(), Some("working"));
        {
            let mut v = s.vol.lock_or_recover();
            v.activity.forget("pc");
            v.transfers.forget("pc");
        }
        changed.files(1);
        part(&meter, "forgotten").files(1);
        {
            let mut v = s.vol.lock_or_recover();
            assert!(v.ui_progress().is_nullish());
            assert!(v.activity.latest().is_undefined());
        }

        // Small replies can lose their HTTP meter before the body drains.
        // The live ticket also protects commits without a segment header.
        let meter = mk_meter();
        let waiting = part(&meter, "waiting");
        drop(meter);
        {
            let mut v = s.vol.lock_or_recover();
            v.activity.rows[0].updated -= KEEP;
            v.activity.prune();
            assert!(v.ui_progress().get("segmented").truthy());
            assert!(v.activity.active());
        }
        waiting.files(1);
        let mut v = s.vol.lock_or_recover();
        assert!(v.ui_progress().is_nullish());
        assert_eq!(v.activity.latest().get("state").as_str(), Some("applied"));
    }
}
