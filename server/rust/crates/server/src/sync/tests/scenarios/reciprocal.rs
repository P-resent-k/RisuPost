//! Both devices have an outgoing pairing. A POST may have committed on
//! either side before either initiator gets to its local half of the plan.
use super::*;
use std::sync::atomic::{AtomicBool, AtomicUsize};
use tokio::sync::Barrier;

struct Peer<'a> {
    dev: &'a Dev<MemoryHost>,
    first: AtomicBool,
    crossing: Option<&'a Barrier>,
}

impl<'a> Peer<'a> {
    fn new(dev: &'a Dev<MemoryHost>, crossing: Option<&'a Barrier>) -> Self {
        Self { dev, first: true.into(), crossing }
    }
}

impl SyncSide for Peer<'_> {
    async fn index(&self) -> Result<IndexResult, SyncError> {
        let mut frame = self.dev.index().await?;
        frame.snapshot = Some(hash_value(&self.dev.db()));
        Ok(frame)
    }
    async fn entities(&self, ids: Vec<String>) -> Result<IndexMap<String, Value>, SyncError> {
        self.dev.entities(ids).await
    }
    async fn apply(&self, change: Change) -> Result<ApplyResult, SyncError> {
        if !self.first.swap(false, Ordering::SeqCst) {
            return self.dev.apply(change).await;
        }
        if let Some(gate) = self.crossing { gate.wait().await; }
        let result = self.dev.apply(change).await?;
        assert!(result.ok);
        if let Some(gate) = self.crossing {
            gate.wait().await;
            Ok(result)
        } else {
            Err(SyncError::offline("reply lost after commit"))
        }
    }
    async fn set_base(&self, peer: &str, base: Arc<Base>, check: BaseCheck) -> Result<bool, SyncError> {
        let saved = self.dev.set_base(peer, base, check).await?;
        if self.crossing.is_none() && self.first.swap(false, Ordering::SeqCst) {
            return Err(SyncError::offline("acknowledgement lost after commit"));
        }
        Ok(saved)
    }
}

#[tokio::test]
async fn reverse_pass_repairs_lost_receipt_without_resending_any_entities() {
    let clock: Clock = Arc::new(AtomicI64::new(1_000));
    let (a, b) = paired(&clock).await;
    for (temp, auto) in [(55.0, Some(5_000.)), (66.0, None)] {
        clock.fetch_add(1_000, Ordering::SeqCst);
        b.edit(&["temperature"], |t| *t = Value::Num(temp));
        let opts = SyncOpts { auto, ..Default::default() };
        let failure = sync_once(&a, &Peer::new(&b, None), &opts).await.unwrap_err();
        assert!(failure.offline);
        assert!(same(&a, &b));
        assert_ne!(a.get_base("B").await.unwrap(), b.get_base("A").await.unwrap());
        let other = Peer::new(&a, None);
        other.first.store(false, Ordering::SeqCst);
        let report = done(sync_once(&b, &other, &opts).await.unwrap());
        assert_eq!((report.pushed, report.pulled, report.diverged), (0, 0, 0));
        assert_eq!(a.get_base("B").await.unwrap(), b.get_base("A").await.unwrap());
    }
}

#[tokio::test]
async fn a_new_agreement_during_index_fetch_cannot_be_rolled_back_by_an_old_frame() {
    struct Delayed<'a> {
        a: &'a Dev<MemoryHost>,
        b: &'a Dev<MemoryHost>,
        hint: Option<&'a str>,
        reads: AtomicUsize,
        rejected: AtomicUsize,
    }
    impl SyncSide for Delayed<'_> {
        fn peer_hint(&self) -> Option<&str> { self.hint }
        async fn index(&self) -> Result<IndexResult, SyncError> {
            let mut old = self.b.index().await?;
            old.snapshot = Some(old.rev.clone());
            if self.reads.fetch_add(1, Ordering::SeqCst) == 0 && self.hint != Some("wrong") {
                // The other pass finishes on both sides while this reply
                // with the old index is in the network.
                for dev in [self.a, self.b] {
                    dev.edit(&["temperature"], |t| *t = Value::Num(35.0));
                }
                let fresh = self.b.index().await?;
                let hashes: Base = fresh.entries.iter().filter_map(|(id, e)| Some((id.clone(), e.h.clone()?))).collect();
                store::set_base(&mut *self.a.host.lock().unwrap(), "B", &hashes);
                store::set_base(&mut *self.b.host.lock().unwrap(), "A", &hashes);
            }
            Ok(old)
        }
        async fn entities(&self, _: Vec<String>) -> Result<IndexMap<String, Value>, SyncError> {
            panic!("the newer pass has already converged")
        }
        async fn apply(&self, _: Change) -> Result<ApplyResult, SyncError> {
            panic!("neither device needs a write")
        }
        async fn set_base(&self, peer: &str, base: Arc<Base>, check: BaseCheck) -> Result<bool, SyncError> {
            let current = self.b.get_base(peer).await?;
            if check.previous != current.as_deref().map(crate::sync::session::base_digest)
                && check.snapshot != Some(self.b.index().await?.rev) {
                self.rejected.fetch_add(1, Ordering::SeqCst);
                return Ok(false);
            }
            self.b.set_base(peer, base, check).await
        }
    }
    for hint in [Some("B"), None, Some("wrong")] {
        let clock: Clock = Arc::new(AtomicI64::new(1_000));
        let (a, b) = paired(&clock).await;
        let prior = a.get_base("B").await.unwrap();
        let remote = Delayed { a: &a, b: &b, hint, reads: 0.into(), rejected: 0.into() };
        let opts = SyncOpts { auto: Some(5_000.), ..Default::default() };
        let result = sync_once(&a, &remote, &opts).await;
        if hint == Some("wrong") {
            assert_eq!(result.unwrap_err().message, "unexpected sync peer");
            assert_eq!(a.get_base("B").await.unwrap(), prior);
            assert!(a.get_base("wrong").await.unwrap().is_none());
            assert_eq!(b.get_base("A").await.unwrap(), prior);
            continue;
        }
        let report = done(result.unwrap());
        assert_eq!(report.attempts, if hint.is_some() { 2 } else { 1 });
        assert_eq!(remote.reads.load(Ordering::SeqCst), 2);
        assert_eq!(remote.rejected.load(Ordering::SeqCst), usize::from(hint.is_some()));
        let fresh = a.get_base("B").await.unwrap();
        assert_ne!(fresh, prior);
        assert_eq!(fresh, b.get_base("A").await.unwrap());
        assert_eq!(fresh.unwrap()["root:temperature"], hash_value(&Value::Num(35.0)));
    }
}

async fn divergent() -> (Dev<MemoryHost>, Dev<MemoryHost>) {
    let clock: Clock = Arc::new(AtomicI64::new(1_000));
    let (a, b) = paired(&clock).await;
    for (dev, at, data) in [(&a, 2_000, "from A"), (&b, 20_000, "from B")] {
        clock.store(at, Ordering::SeqCst);
        dev.edit(&["characters", "0", "chats", "0", "message"], |m| {
            push(m, jsobj! {"role" => "user", "data" => data});
        });
        idx_now(dev);
    }
    (a, b)
}

fn conflict_chats(dev: &Dev<MemoryHost>) -> Vec<Value> {
    character(dev, "alice").get("chats").as_arr().unwrap()
        .iter().filter(|chat| chat.has("syncConflict")).cloned().collect()
}

#[tokio::test]
async fn crossing_posts_never_duplicate_a_copy_due_to_label_clock_or_device_alias() {
    let (a, b) = divergent().await;
    let gate = Barrier::new(2);
    let from_a = Peer::new(&b, Some(&gate));
    let from_b = Peer::new(&a, Some(&gate));
    let ko = SyncOpts {
        auto: Some(5000.), now: Some(Box::new(|| 24000.)),
        device_names: IndexMap::from([("A".into(), "폰".into())]), ..Default::default()
    };
    let en = SyncOpts {
        auto: Some(5000.), now: Some(Box::new(|| 24001.)),
        device_names: IndexMap::from([("A".into(), "Phone".into())]),
        copy_label: Box::new(|| "conflict copy".into()), ..Default::default()
    };
    let (left, right) = tokio::time::timeout(std::time::Duration::from_secs(10), async {
        tokio::join!(sync_once(&a, &from_a, &ko), sync_once(&b, &from_b, &en))
    }).await.expect("both initiators must finish");
    assert_eq!(done(left.unwrap()).diverged, 0);
    assert_eq!(done(right.unwrap()).diverged, 0);
    assert!(same(&a, &b));
    assert_eq!(last_data(&chat(&a, "alice", "a1")), "from B");
    let copies = conflict_chats(&a);
    assert_eq!(copies.len(), 1, "a generated copy must not spawn another copy of itself");
    assert_eq!(last_data(&copies[0]), "from A");
    let next = done(run(&a, &b, &ko).await);
    assert_eq!((next.pulled, next.pushed, next.diverged), (0, 0, 0));
}

#[tokio::test]
async fn interrupted_conflict_preserves_edits_to_the_already_received_copy() {
    for edit in [None, Some("message"), Some("rename")] {
        let (a, b) = divergent().await;
        let opts = SyncOpts { auto: Some(5000.), ..Default::default() };
        let failure = sync_once(&a, &Peer::new(&b, None), &opts).await.unwrap_err();
        assert!(failure.offline);
        let copy = conflict_chats(&b).pop().unwrap();
        let id = copy.get("id").as_str().unwrap();
        if let Some(field) = edit {
            b.edit(&["characters", "0", "chats"], |chats| {
                let c = chats.arr_mut().unwrap().iter_mut().find(|c| c.get("id").as_str() == Some(id)).unwrap();
                if field == "message" {
                    edit_chat(c);
                } else {
                    c.set("name", Value::from("Chat 1  (충돌 사본)"));
                }
            });
        }
        let report = done(run(&a, &b, &opts).await);
        assert_eq!(report.diverged, 0);
        assert!(same(&a, &b));
        assert_eq!(last_data(&chat(&a, "alice", "a1")), "from B");
        let copies = conflict_chats(&a);
        assert_eq!(copies.len(), if edit.is_some() { 2 } else { 1 });
        assert!(copies.iter().any(|v| last_data(v) == "from A"));
        if edit == Some("message") {
            assert_eq!(last_data(&chat(&a, "alice", id)), "edited while offline");
        } else if edit == Some("rename") {
            assert_eq!(chat(&a, "alice", id).get("name").as_str(), Some("Chat 1  (충돌 사본)"));
        } else {
            assert!(chat(&a, "alice", id).deep_eq(&copy), "retry rewrote an existing copy");
        }
    }
}

fn edit_chat(chat: &mut Value) {
    let messages = chat.obj_mut().unwrap().get_mut("message").unwrap();
    push(messages, jsobj! {"role" => "user", "data" => "edited while offline"});
}
