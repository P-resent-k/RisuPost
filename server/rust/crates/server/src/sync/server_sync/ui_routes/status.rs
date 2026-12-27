//! The UI can poll while a sync commit owns the main SQLite connection.
//! Keep the device rows, both epochs and undo availability at one commit.

use super::*;
use crate::kv::{raw, KvResult, CHUNK_MARKER};
use rusqlite::{params, Connection, OpenFlags};

pub(super) struct Snapshot {
    pub mode: &'static str,
    pub last_used: Option<f64>,
    pub paused: Option<f64>,
    pub epoch: f64,
    pub undo: Value,
    pub peers: Value,
    pub tokens: Value,
    pub active: Option<Value>,
    pub owner: Value,
    pub activation_pending: bool,
    pub devices: Value,
    pub devices_epoch: f64,
}

// Same presence check as Kv::size(...).is_some(), without fetching a raw
// database blob or summing every chunk of a large backup on each poll.
fn has_undo(c: &Connection) -> KvResult<bool> {
    c.prepare_cached(
        "SELECT 1 FROM kv WHERE key = ?1 AND CASE
             WHEN typeof(value) <> 'blob' OR length(value) <> ?2 THEN 1
             WHEN value <> ?3 THEN 1
             ELSE EXISTS (SELECT 1 FROM manifest_chunks m JOIN chunks c ON c.hash = m.hash
                          WHERE m.manifest_key = ?1) END",
    )?
    .exists(params![SYNC_UNDO_KEY, CHUNK_MARKER.len(), CHUNK_MARKER])
}

impl Snapshot {
    pub(super) fn read(kv: &Kv) -> KvResult<Self> {
        let read = |c: &mut Connection| {
            let tx = c.transaction()?;
            let snapshot = Self::read_in(&tx)?;
            tx.commit()?;
            Ok(snapshot)
        };
        if let Some(mut c) = kv.try_lock() {
            return read(&mut c);
        }
        if kv.path() == std::path::Path::new(":memory:") {
            // A second connection would be a different database.
            return read(&mut kv.lock());
        }
        let mut c = Connection::open_with_flags(
            kv.path(),
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        c.busy_timeout(Duration::from_millis(250))?;
        read(&mut c)
    }

    fn read_in(c: &Connection) -> KvResult<Self> {
        // Preserve meta_get's JSON defaults, but a failed SQLite read must
        // never present a paired device as empty or unassigned.
        let meta = |key: &str| -> KvResult<Option<Value>> {
            Ok(raw::get(c, &format!("sync/meta/{key}"))?.and_then(|raw| crate::jsjson::parse(&raw).ok()))
        };
        let object = |key| -> KvResult<Value> { Ok(meta(key)?.filter(Value::is_obj).unwrap_or_else(Value::new_obj)) };
        let ask = meta("settings")?.is_some_and(|s| s.get("mode").as_str() == Some("ask"));
        let last_used = meta("used")?
            .filter(|v| v.get("v").as_f64() == Some(2.0))
            .and_then(|v| v.get("at").as_f64())
            .filter(|at| at.is_finite());
        let undo = match meta("undo")? {
            Some(u) if u.truthy() && has_undo(c)? => jsobj! {"available" => true, "at" => u.get("at").clone()},
            _ => jsobj! {"available" => false, "at" => Value::Null},
        };
        Ok(Self {
            mode: if ask { "ask" } else { "auto" },
            last_used,
            paused: meta("paused")?.and_then(|v| v.get("at").as_f64()),
            epoch: meta("epoch")?.and_then(|v| v.as_f64()).unwrap_or(0.0),
            undo,
            peers: object("peers")?,
            tokens: object("tokens")?,
            active: meta("activeDevice")?,
            owner: meta("activeScreen")?.unwrap_or(Value::Null),
            activation_pending: false,
            devices: object("devices")?,
            devices_epoch: meta("devicesEpoch")?.and_then(|v| v.as_f64()).unwrap_or(0.0),
        })
    }

    pub(super) fn handoff_ready(&self, s: &Sync) -> bool {
        self.active.as_ref().is_some_and(|a| !a.has("from") || s.received(a))
    }

    // Reopening the last active tab creates a new screen ID. It may adopt
    // ownership even while paused, provided no other tab or writer is live.
    pub(super) fn can_adopt(&self, s: &Sync, screen: &str, next: &str) -> bool {
        if screen.trim().is_empty()
            || next.trim().is_empty()
            || s.locked()
            || self.owner.as_str() == Some(next)
            || self.active.as_ref().and_then(|a| a.get("id").as_str()) != Some(s.device_id.as_str())
            || s.state.session_lock.peek(screen) == "stale"
            || !self.handoff_ready(s)
            || s.vol.lock_or_recover().presence.has_other_live_screen(screen, now_ms())
        {
            return false;
        }
        let writer = s.state.session_lock.active_id();
        !writer.as_deref().is_some_and(|id| !id.is_empty() && id != screen)
            && (s.state.session_lock.is_idle() || writer.as_deref() == Some(screen))
    }

    pub(super) fn adopt(self, s: &Sync, screen: &str, next: &str) -> KvResult<Self> {
        // A poll must not queue behind a bulk commit or block another
        // activation. Return the committed owner and let the UI poll again.
        let _guard = match s.meta_lock.try_lock() {
            Ok(g) => g,
            Err(std::sync::TryLockError::Poisoned(p)) => p.into_inner(),
            Err(std::sync::TryLockError::WouldBlock) => return Ok(Self { activation_pending: true, ..self }),
        };
        // Never wait for presence or session locks under the SQLite mutex.
        if !self.can_adopt(s, screen, next) {
            return Self::read(s.kv());
        }
        let Some(mut c) = s.kv().try_lock() else {
            return Ok(Self { activation_pending: true, ..self });
        };
        // A WAL reader may have observed the owner before another activation.
        // Compare the exact ticket and screen in the write transaction.
        let tx = c.transaction()?;
        let mut current = Self::read_in(&tx)?;
        let adopt = self.active.as_ref().zip(current.active.as_ref()).is_some_and(|(a, b)| a.deep_eq(b))
            && self.owner.deep_eq(&current.owner);
        if adopt {
            current.owner = Value::from(next);
            raw::set(&tx, "sync/meta/activeScreen", &crate::jsjson::to_vec(&current.owner), s.kv().threshold())?;
        }
        tx.commit()?;
        drop(c);
        if adopt {
            s.notify_ui();
        }
        Ok(current)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::server_sync::test_peers::new_node;
    use axum::body::{to_bytes, Body};
    use axum::http::StatusCode;

    fn request(s: &Sync, route: &str) -> Request {
        Request::builder()
            .uri(route)
            .header("risu-auth", s.state.auth.create_jwt())
            .header("x-session-id", "session")
            .header("x-activation-screen", "tab")
            .body(Body::empty())
            .unwrap()
    }

    async fn status_with(s: &Arc<Sync>, req: Request) -> Value {
        let response = status_route(Extension(SyncRef(Arc::downgrade(s))), req).await;
        assert_eq!(response.status(), StatusCode::OK);
        crate::jsjson::parse(&to_bytes(response.into_body(), 1 << 20).await.unwrap()).unwrap()
    }

    async fn status(s: &Arc<Sync>) -> Value {
        status_with(s, request(s, "/api/sync/status")).await
    }

    async fn poll_during_write(s: &Arc<Sync>, commit: bool) -> Value {
        // Hold a real WAL write open until both authenticated handlers have
        // answered. A slow reader cannot pass by simply waiting for commit.
        let (ready, started) = tokio::sync::oneshot::channel();
        let (release, wait) = std::sync::mpsc::channel();
        let kv = s.state.kv.clone();
        let writer = tokio::task::spawn_blocking(move || -> KvResult<()> {
            let mut c = kv.lock();
            let tx = c.transaction()?;
            raw::set(&tx, "sync/meta/epoch", b"9", 0)?;
            raw::set(&tx, "sync/meta/devicesEpoch", b"10", 0)?;
            raw::set_chunked(&tx, "sync/meta/devices", br#"{"phone":{"chatId":"new"}}"#, 0)?;
            raw::del(&tx, SYNC_UNDO_KEY)?;
            ready.send(()).unwrap();
            wait.recv_timeout(Duration::from_secs(5)).unwrap();
            if commit { tx.commit() } else { tx.rollback() }
        });
        started.await.unwrap();
        let before = tokio::time::timeout(Duration::from_secs(1), async {
            let r = Extension(SyncRef(Arc::downgrade(s)));
            let activity = activity::activity_route(r, request(s, "/api/sync/activity")).await;
            assert_eq!(activity.status(), StatusCode::OK);
            status(s).await
        }).await.expect("UI polls waited for the writer");
        release.send(()).unwrap();
        writer.await.unwrap().unwrap();
        before
    }

    #[tokio::test]
    async fn polls_see_only_committed_metadata_while_writer_holds_connection() {
        let node = new_node("status-wal");
        let s = &node.sync;
        s.set_meta("activeDevice", &jsobj! {"id" => s.device_id.as_str(), "counter" => 1.0});
        s.set_meta("activeScreen", &"tab".into());
        s.set_meta("settings", &jsobj! {"mode" => "ask"});
        s.set_meta("used", &jsobj! {"v" => 2.0, "at" => 42.0});
        s.set_meta("undo", &jsobj! {"at" => 21.0});
        s.set_meta("epoch", &Value::Num(7.0));
        s.set_meta("devicesEpoch", &Value::Num(8.0));
        s.kv().tx(|c| {
            raw::set_chunked(c, "sync/meta/devices", br#"{"phone":{"chatId":"old"}}"#, 0)?;
            raw::set_chunked(c, SYNC_UNDO_KEY, b"backup", 0)
        }).unwrap();

        let before = poll_during_write(s, false).await;
        assert!(before.deep_eq(&status(s).await), "a rollback changed the visible status");
        assert!(before.deep_eq(&poll_during_write(s, true).await));
        assert_eq!(before.get("deviceId").as_str(), Some(s.device_id.as_str()));
        assert_eq!(before.get("activeScreen").as_str(), Some("tab"));
        assert_eq!(before.get("mode").as_str(), Some("ask"));
        assert_eq!(before.get("lastUsedAt").as_f64(), Some(42.0));
        assert_eq!(before.get("dataEpoch").as_f64(), Some(7.0));
        assert_eq!(before.get("devicesEpoch").as_f64(), Some(8.0));
        assert_eq!(before.get("devices").get("phone").get("chatId").as_str(), Some("old"));
        assert!(before.get("undo").get("available").truthy());
        let after = status(s).await;
        assert_eq!(after.get("dataEpoch").as_f64(), Some(9.0));
        assert_eq!(after.get("devicesEpoch").as_f64(), Some(10.0));
        assert_eq!(after.get("devices").get("phone").get("chatId").as_str(), Some("new"));
        assert!(!after.get("undo").get("available").truthy());
    }

    #[tokio::test]
    async fn busy_writer_defers_screen_adoption_until_an_eligible_poll() {
        let node = new_node("status-defer");
        let s = &node.sync;
        s.set_meta("activeDevice", &jsobj! {"id" => s.device_id.as_str(), "counter" => 1.0});
        s.set_meta("activeScreen", &"closed".into());
        let revision = *s.ui_event.borrow();
        let busy = poll_during_write(s, true).await;
        assert_eq!(busy.get("activationPending").as_bool(), Some(true));
        assert_eq!(busy.get("activeScreen").as_str(), Some("closed"));
        assert_eq!(s.meta("activeScreen").unwrap().as_str(), Some("closed"));
        assert_eq!(*s.ui_event.borrow(), revision);

        // A sync write can revoke the page between the two polls.
        s.state.session_lock.register("session", true);
        assert_eq!(s.state.session_lock.peek("session"), "stale");
        let stale = status(s).await;
        assert!(!stale.has("activationPending"));
        assert_eq!(stale.get("activeScreen").as_str(), Some("closed"));
        assert_eq!(s.meta("activeScreen").unwrap().as_str(), Some("closed"));

        s.state.session_lock.register("session", false);
        let fresh = status(s).await;
        assert!(!fresh.has("activationPending"));
        assert_eq!(fresh.get("activeScreen").as_str(), Some("tab"));
        assert_eq!(s.meta("activeScreen").unwrap().as_str(), Some("tab"));
    }

    #[tokio::test]
    async fn busy_metadata_defers_adoption_without_queuing_a_write() {
        let node = new_node("status-meta");
        let s = &node.sync;
        s.set_meta("activeDevice", &jsobj! {"id" => s.device_id.as_str(), "counter" => 1.0});
        s.set_meta("activeScreen", &"closed".into());
        let (ready, started) = tokio::sync::oneshot::channel();
        let (release, wait) = std::sync::mpsc::channel();
        let holder = s.clone();
        let task = tokio::task::spawn_blocking(move || {
            let _guard = holder.meta_lock.lock_or_recover();
            ready.send(()).unwrap();
            wait.recv_timeout(Duration::from_secs(5)).unwrap();
        });
        started.await.unwrap();
        let busy = tokio::time::timeout(Duration::from_secs(1), status(s)).await.expect("poll waited for metadata");
        release.send(()).unwrap();
        task.await.unwrap();
        assert_eq!(busy.get("activationPending").as_bool(), Some(true));
        assert_eq!(busy.get("activeScreen").as_str(), Some("closed"));
        assert_eq!(s.meta("activeScreen").unwrap().as_str(), Some("closed"));
        let fresh = status(s).await;
        assert!(!fresh.has("activationPending"));
        assert_eq!(fresh.get("activeScreen").as_str(), Some("tab"));
    }

    #[tokio::test]
    async fn missing_or_blank_session_and_locked_storage_cannot_adopt() {
        let mut node = new_node("status-locked");
        let s = &node.sync;
        s.set_meta("activeDevice", &jsobj! {"id" => s.device_id.as_str(), "counter" => 1.0});
        s.set_meta("activeScreen", &"closed".into());
        for session in [None, Some("   ")] {
            let mut req = request(s, "/api/sync/status");
            req.headers_mut().remove("x-session-id");
            if let Some(id) = session {
                req.headers_mut().insert("x-session-id", id.parse().unwrap());
            }
            let poll = status_with(s, req).await;
            assert!(!poll.has("activationPending"));
            assert_eq!(poll.get("activeScreen").as_str(), Some("closed"));
            assert_eq!(s.meta("activeScreen").unwrap().as_str(), Some("closed"));
        }

        // Reopen the test folder with a marker for an unsupported format.
        s.kv().set(crate::storage_format::DOC_META_KEY, br#"{"format":99,"state":"active"}"#).unwrap();
        let locked = crate::server::init_state(s.state.cfg.clone()).unwrap();
        *s.weak.lock_or_recover() = Weak::new();
        Arc::get_mut(&mut node.sync).unwrap().state = locked;
        let s = &node.sync;
        *s.weak.lock_or_recover() = Arc::downgrade(s);
        assert!(s.locked());
        let poll = status(s).await;
        assert!(!poll.has("activationPending"));
        assert_eq!(poll.get("activeScreen").as_str(), Some("closed"));
        assert_eq!(s.meta("activeScreen").unwrap().as_str(), Some("closed"));
    }

    #[tokio::test]
    async fn screen_adoption_rechecks_ticket_owner_and_live_writer() {
        let node = new_node("status-owner");
        let s = &node.sync;
        s.set_meta("activeDevice", &jsobj! {"id" => s.device_id.as_str(), "counter" => 1.0});
        s.set_meta("activeScreen", &"closed".into());
        s.set_meta("paused", &jsobj! {"at" => 123.0});
        let snapshot = Snapshot::read(s.kv()).unwrap();
        assert!(snapshot.can_adopt(s, "session", "tab"));
        s.set_meta("activeDevice", &jsobj! {"id" => s.device_id.as_str(), "counter" => 2.0});
        let fresh = snapshot.adopt(s, "session", "tab").unwrap();
        assert_eq!(fresh.owner.as_str(), Some("closed"));
        s.set_meta("activeScreen", &"reopened".into());
        let fresh = fresh.adopt(s, "session", "tab").unwrap();
        assert_eq!(fresh.owner.as_str(), Some("reopened"));
        assert!(s.state.session_lock.claim("other"));
        fresh.adopt(s, "session", "tab").unwrap();
        assert_eq!(s.meta("activeScreen").unwrap().as_str(), Some("reopened"));
        s.state.session_lock.unclaim("other");
        let fresh = Snapshot::read(s.kv()).unwrap();
        s.vol.lock_or_recover().presence.report("other".into(), "home", now_ms(), 1.0, false);
        fresh.adopt(s, "session", "tab").unwrap();
        assert_eq!(s.meta("activeScreen").unwrap().as_str(), Some("reopened"));
        s.vol.lock_or_recover().presence.report("other".into(), "rest", now_ms(), 2.0, true);

        // A failed adoption must not announce a new owner, even transiently.
        let revision = *s.ui_event.borrow();
        s.kv().lock().pragma_update(None, "query_only", true).unwrap();
        let failed = status_route(Extension(SyncRef(Arc::downgrade(s))), request(s, "/api/sync/status")).await;
        assert_eq!(failed.status(), StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(*s.ui_event.borrow(), revision);
        assert_eq!(s.meta("activeScreen").unwrap().as_str(), Some("reopened"));
        s.kv().lock().pragma_update(None, "query_only", false).unwrap();
        assert_eq!(status(s).await.get("activeScreen").as_str(), Some("tab"));
        assert_eq!(s.meta("activeScreen").unwrap().as_str(), Some("tab"));
    }

    #[test]
    fn memory_store_preserves_metadata_defaults_and_reports_database_errors() {
        let kv = Kv::open_in_memory(0).unwrap();
        kv.set("sync/meta/used", br#"{"v":1,"at":42}"#).unwrap();
        kv.set("sync/meta/peers", b"[]").unwrap();
        kv.set("sync/meta/settings", br#"{"ask":true}"#).unwrap();
        kv.set("sync/meta/undo", br#"{"at":21}"#).unwrap();
        kv.set(SYNC_UNDO_KEY, CHUNK_MARKER).unwrap();
        let snapshot = Snapshot::read(&kv).unwrap();
        assert_eq!(snapshot.last_used, None);
        assert_eq!(snapshot.mode, "auto");
        assert!(snapshot.peers.is_obj());
        assert!(!snapshot.undo.get("available").truthy());
        kv.lock().execute_batch("ALTER TABLE kv RENAME TO unavailable").unwrap();
        assert!(Snapshot::read(&kv).is_err());
    }
}
