//! Port of `server/node/session-lock.cjs` (single-writer session lock).
//! Pure state machine; the async idle wait lives in [`SessionLock::when_idle`].

use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tokio::sync::Notify;

const MAX_TRACKED_BOOTS: usize = 50;
// A crashed page must not block an otherwise ready device indefinitely.
const LOADING_TTL: Duration = Duration::from_secs(30);

struct LoadingPage {
    session: String,
    page: String,
    since: Instant,
}

#[derive(Clone, Debug, PartialEq)]
struct Active {
    id: Option<String>,
    last_write_at: i64,
}

#[derive(Default)]
struct Inner {
    active: Option<Active>,
    /// Insertion-ordered (id, boot ms; 0 = booted before every write).
    boots: VecDeque<(String, i64)>,
    loading: VecDeque<LoadingPage>,
    claimed_from: VecDeque<(String, Option<Active>)>,
    running: usize,
}

#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub struct WriteCheck {
    pub ok: bool,
    pub took_over: bool,
    pub passive: bool,
}

pub struct SessionLock {
    inner: Mutex<Inner>,
    idle: Notify,
    now: fn() -> i64,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

impl Default for SessionLock {
    fn default() -> Self {
        Self::new()
    }
}

impl Inner {
    fn boot(&self, id: &str) -> Option<i64> {
        self.boots.iter().find(|(k, _)| k == id).map(|(_, v)| *v)
    }
}

impl SessionLock {
    pub fn new() -> Self {
        SessionLock { inner: Mutex::new(Inner::default()), idle: Notify::new(), now: now_ms }
    }

    #[cfg(test)]
    fn with_clock(now: fn() -> i64) -> Self {
        SessionLock { inner: Mutex::new(Inner::default()), idle: Notify::new(), now }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    // A reload keeps the tab's writer ID. The previous page may still have
    // an in-flight "saved" heartbeat, so match the document as well. This
    // only gates automatic sync, never grants or renews write authority.
    pub(crate) fn begin_loading(&self, id: &str, page: &str) -> bool {
        if id.is_empty() || id.len() > 256 || page.is_empty() || page.len() > 80 {
            return false;
        }
        let mut s = self.lock();
        s.loading.retain(|p| p.session != id && p.since.elapsed() < LOADING_TTL);
        s.loading.push_back(LoadingPage { session: id.into(), page: page.into(), since: Instant::now() });
        if s.loading.len() > MAX_TRACKED_BOOTS { s.loading.pop_front(); }
        true
    }

    pub(crate) fn reading_view(&self, id: &str, page: &str) {
        if page.is_empty() { return; }
        if let Some(p) = self.lock().loading.iter_mut().find(|p| p.session == id && p.page == page) {
            p.since = Instant::now();
        }
    }

    pub(crate) fn finish_loading(&self, id: &str, page: &str) {
        if page.is_empty() { return; }
        self.lock().loading.retain(|p| p.session != id || p.page != page);
    }

    pub(crate) fn screen_loading(&self) -> bool {
        let mut s = self.lock();
        s.loading.retain(|p| p.since.elapsed() < LOADING_TTL);
        !s.loading.is_empty()
    }

    pub fn register(&self, id: &str, missed_writes: bool) {
        if id.is_empty() {
            return;
        }
        let now = (self.now)();
        let mut s = self.lock();
        s.boots.retain(|(k, _)| k != id);
        s.claimed_from.retain(|(k, _)| k != id);
        s.boots.push_back((id.to_string(), if missed_writes { 0 } else { now }));
        if s.boots.len() > MAX_TRACKED_BOOTS {
            s.boots.pop_front();
        }
        if missed_writes {
            if s.active.as_ref().and_then(|a| a.id.as_deref()) == Some(id) {
                s.active = Some(Active { id: None, last_write_at: now });
            }
            return;
        }
        if s.active.is_none() {
            s.active = Some(Active { id: Some(id.to_string()), last_write_at: now });
        }
    }

    pub fn check_write(&self, id: &str, user_active: bool) -> WriteCheck {
        let ok = WriteCheck { ok: true, ..Default::default() };
        if id.is_empty() {
            return ok;
        }
        let now = (self.now)();
        let mut s = self.lock();
        let Some(active) = s.active.clone() else {
            if s.boot(id) == Some(0) {
                return WriteCheck::default();
            }
            s.active = Some(Active { id: Some(id.to_string()), last_write_at: now });
            return ok;
        };
        if active.id.as_deref() == Some(id) {
            s.active.as_mut().unwrap().last_write_at = now;
            return ok;
        }
        let fresh = matches!(s.boot(id), Some(b) if b > active.last_write_at);
        if fresh && user_active {
            s.active = Some(Active { id: Some(id.to_string()), last_write_at: now });
            return WriteCheck { ok: true, took_over: true, passive: false };
        }
        if fresh {
            return WriteCheck { ok: true, took_over: false, passive: true };
        }
        WriteCheck::default()
    }

    pub fn revoke_all(&self) {
        let now = (self.now)();
        self.lock().active = Some(Active { id: None, last_write_at: now });
    }

    pub fn claim(&self, id: &str) -> bool {
        let now = (self.now)();
        let mut s = self.lock();
        if id.is_empty() || s.boot(id).is_some() {
            return false;
        }
        let prev = s.active.clone();
        s.claimed_from.retain(|(k, _)| k != id);
        s.claimed_from.push_back((id.to_string(), prev));
        if s.claimed_from.len() > MAX_TRACKED_BOOTS {
            s.claimed_from.pop_front();
        }
        s.active = Some(Active { id: Some(id.to_string()), last_write_at: now });
        true
    }

    pub fn unclaim(&self, id: &str) {
        let mut s = self.lock();
        let Some(pos) = s.claimed_from.iter().position(|(k, _)| k == id) else { return };
        let (_, replaced) = s.claimed_from.remove(pos).unwrap();
        if s.active.as_ref().and_then(|a| a.id.as_deref()) == Some(id) {
            s.active = replaced;
            return;
        }
        for (_, holder) in s.claimed_from.iter_mut() {
            if holder.as_ref().and_then(|h| h.id.as_deref()) == Some(id) {
                *holder = replaced.clone();
            }
        }
    }

    pub fn write_started(&self) {
        self.lock().running += 1;
    }

    pub fn write_ended(&self) {
        let mut s = self.lock();
        if s.running > 0 {
            s.running -= 1;
        }
        if s.running == 0 {
            drop(s);
            self.idle.notify_waiters();
        }
    }

    pub fn is_idle(&self) -> bool {
        self.lock().running == 0
    }

    /// True once nothing is under way, false after `timeout`.
    pub async fn when_idle(&self, timeout: Duration) -> bool {
        let notified = self.idle.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        if self.is_idle() {
            return true;
        }
        tokio::time::timeout(timeout, notified).await.is_ok()
    }

    /// release(id): the holder set itself aside; its last write still counts.
    pub fn release(&self, id: &str) -> bool {
        let mut s = self.lock();
        match s.active.as_mut() {
            Some(a) if !id.is_empty() && a.id.as_deref() == Some(id) => {
                a.id = None;
                true
            }
            _ => false,
        }
    }

    pub fn active_id(&self) -> Option<String> {
        self.lock().active.as_ref().and_then(|a| a.id.clone())
    }

    /// Keep a loaded home screen only if it has missed no writes and does
    /// not displace another holder. A new database read is required otherwise.
    pub fn keep_current(&self, id: &str) -> bool {
        let mut s = self.lock();
        if id.is_empty() || s.running != 0 { return false; }
        let Some(boot) = s.boot(id).filter(|b| *b > 0) else { return false; };
        let Some(active) = s.active.as_mut() else { return false; };
        if let Some(holder) = active.id.as_deref() {
            return holder == id;
        }
        if boot <= active.last_write_at { return false; }
        *active = Active { id: Some(id.to_owned()), last_write_at: (self.now)() };
        true
    }

    /// Equivalent to a fresh read after a peer write. Called only after the
    /// screen has acknowledged the exact replacement view under storage_queue.
    /// Never displace a writer, or create a registration for an unknown tab.
    pub(crate) fn acknowledge_view(&self, id: &str) -> bool {
        let mut s = self.lock();
        let now = (self.now)();
        if id.is_empty() || s.running != 0 || !s.active.as_ref().is_some_and(|a| a.id.is_none() && a.last_write_at < now) {
            return false;
        }
        let Some((_, boot)) = s.boots.iter_mut().find(|(k, _)| k == id) else { return false; };
        if *boot == 0 { return false; }
        *boot = now;
        true
    }

    /// 'active' | 'stale' | 'free' | 'unknown' | 'fresh'
    pub fn peek(&self, id: &str) -> &'static str {
        if id.is_empty() {
            return "active";
        }
        let s = self.lock();
        let Some(active) = &s.active else {
            return if s.boot(id) == Some(0) { "stale" } else { "free" };
        };
        if active.id.as_deref() == Some(id) {
            return "active";
        }
        match s.boot(id) {
            None => "unknown",
            Some(b) if b > active.last_write_at => "fresh",
            Some(_) => "stale",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicI64, Ordering};
    static CLOCK: AtomicI64 = AtomicI64::new(1000);
    fn clock() -> i64 {
        CLOCK.load(Ordering::SeqCst)
    }
    fn tick() {
        CLOCK.fetch_add(10, Ordering::SeqCst);
    }

    #[test]
    fn loading_gate_is_document_scoped_bounded_and_never_grants_write_access() {
        let lock = SessionLock::new();
        lock.register("one", false);
        assert!(!lock.begin_loading("one", ""));
        assert!(!lock.begin_loading("", "old"));
        assert!(lock.begin_loading("one", "old"));
        assert!(lock.begin_loading("one", "new"));
        assert!(lock.begin_loading("two", "other"));
        lock.finish_loading("two", "other");
        lock.finish_loading("one", "old");
        lock.finish_loading("two", "new");
        assert!(lock.screen_loading());
        lock.revoke_all();
        lock.finish_loading("one", "new");
        lock.reading_view("one", "new");
        assert!(!lock.screen_loading());
        assert!(!lock.check_write("one", true).ok);
        assert!(lock.begin_loading("one", "crashed"));
        lock.lock().loading[0].since = Instant::now() - LOADING_TTL;
        assert!(!lock.screen_loading());
        assert!(!lock.check_write("one", true).ok);
    }

    #[test]
    fn acknowledging_view_only_refreshes_a_registered_reader() {
        let lock = SessionLock::new();
        lock.register("home", false);
        assert!(!lock.acknowledge_view("home"));
        lock.revoke_all();
        lock.lock().active.as_mut().unwrap().last_write_at = 1;
        assert!(!lock.acknowledge_view("unknown"));
        lock.write_started();
        assert!(!lock.acknowledge_view("home"));
        lock.write_ended();
        assert!(lock.acknowledge_view("home"));
        assert_eq!(lock.active_id(), None);
        assert_eq!(lock.peek("home"), "fresh");
        assert!(lock.claim("another"));
        assert!(!lock.acknowledge_view("home"));
    }

    #[test]
    fn keep_current_never_displaces_a_writer_or_revives_a_stale_screen() {
        let l = SessionLock::new();
        assert!(!l.keep_current("unknown"));
        l.register("A", false);
        assert!(l.keep_current("A"));
        l.register("B", false);
        assert!(!l.keep_current("B"));
        l.write_started();
        assert!(!l.keep_current("A"));
        l.write_ended();
        l.revoke_all();
        assert!(!l.keep_current("A"));
        l.register("late", true);
        assert!(!l.keep_current("late"));
        let mut state = l.lock();
        state.active.as_mut().unwrap().last_write_at = 1;
        drop(state);
        assert!(l.keep_current("B"));
        assert_eq!(l.active_id().as_deref(), Some("B"));
    }

    #[test]
    fn serial_switch() {
        let l = SessionLock::with_clock(clock);
        l.register("A", false);
        tick();
        assert!(l.check_write("A", true).ok);
        tick();
        l.register("B", false);
        tick();
        assert_eq!(l.peek("B"), "fresh");
        let r = l.check_write("B", false);
        assert!(r.ok && r.passive);
        let r = l.check_write("B", true);
        assert!(r.ok && r.took_over);
        tick();
        assert!(!l.check_write("A", true).ok);
        assert_eq!(l.peek("A"), "stale");
        assert!(l.claim("C"));
        assert!(!l.claim("B"));
        l.unclaim("C");
        assert_eq!(l.active_id().as_deref(), Some("B"));
    }
}
