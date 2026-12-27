//! Small local activity feed. Keep only an allowlist of display metadata.
//! No bodies, plugin keys, setting values or credentials enter status, sync
//! history, peer responses or the on-disk database through this feed.
use super::*;
use std::collections::VecDeque;

const BATCHES: usize = 24;
const SAMPLES: usize = 16;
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

struct Record {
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
}

impl Activity {
    pub fn prune(&mut self) {
        let before = self.rows.len();
        self.rows.retain(|r| r.active || r.updated.elapsed() < KEEP);
        if before != self.rows.len() {
            self.version += 1;
        }
    }

    pub fn forget(&mut self, peer: &str) {
        self.rows.retain(|r| r.peer != peer);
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
        self.rows.push_front(Record { id, peer: peer.into(), updated: Instant::now(), active: true, data });
        id
    }

    fn end(&mut self, id: u64, state: Option<&str>, written: Option<u64>) {
        let Some(idx) = self.rows.iter().position(|r| r.id == id) else {
            return;
        };
        self.version += 1;
        if let Some(state) = state {
            let row = &mut self.rows[idx];
            row.active = false;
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
    fn view(&mut self) -> Value {
        self.prune();
        let rows = self.rows.iter().map(|r| r.data.clone()).collect::<Vec<_>>();
        jsobj! {"version" => self.version as f64, "batches" => Value::from(rows)}
    }
}

// Drop also runs on cancellation, early returns and server shutdown. A
// transient fetch is replaced by the actual apply/write, never counted twice.
#[derive(Default)]
pub(super) struct Ticket {
    sync: Weak<Sync>,
    id: u64,
    total: usize,
    state: Option<&'static str>,
    written: Option<u64>,
}

impl Ticket {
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
            sync.vol.lock_or_recover().activity.end(self.id, self.state, self.written);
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

    pub(super) fn track(&self, peer: &str, flow: Flow, batch: Batch, pending: bool) -> Ticket {
        let total = batch.total;
        if total == 0 || peer.is_empty() {
            return Ticket::default();
        }
        let data = batch.into_value();
        let id = self.vol.lock_or_recover().activity.add(peer, flow, data, pending);
        self.notify_activity();
        Ticket { sync: Arc::downgrade(&self.me()), id, total, state: Some("interrupted"), written: None }
    }
}

/// UI auth only. This route never calls a peer or joins the storage queue.
pub(super) async fn activity_route(Extension(r): Extension<SyncRef>, req: Request) -> Resp {
    let s = sync_or_resp!(r);
    check_auth!(s, req.headers());
    if let Err(e) = locked_refusal(&s) {
        return e;
    }
    let body = s.vol.lock_or_recover().activity.view();
    let mut resp = json_resp(200, body);
    resp.headers_mut().insert(axum::http::header::CACHE_CONTROL, axum::http::HeaderValue::from_static("no-store"));
    resp
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
