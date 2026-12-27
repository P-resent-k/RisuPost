//! Cooperate when a pair has been registered in both directions. One
//! exchange already pulls AND pushes. Two simultaneous passes would send
//! every new file twice before either side could see the other's commit.
//!
//! This is an advisory hint in an authenticated version reply. Never rely on
//! it to advance a version or a merge base. Old peers simply omit the hint.
use super::*;

// A dropped reply, failed reverse path or an edit concurrent with the other
// device's snapshot must not strand either end until the periodic sweep.
const RECHECK: Duration = Duration::from_millis(1_200);
const MAX_INBOUND_WAIT: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, PartialEq, Eq)]
enum Outbound {
    // Only an automatic probe is allowed to yield the turn.
    Probe,
    // Manual sync, initial adoption, relocation or an exchange in progress.
    Reserved,
}

struct FollowUp {
    first_check: Instant,
    last_data: Option<Instant>,
}

#[derive(Default)]
pub(super) struct Turns {
    outbound: HashMap<String, Outbound>,
    follow_up: HashMap<String, FollowUp>,
}

impl Turns {
    pub(super) fn offered(&self, local: &str, peer: &str) -> bool {
        // When both /version calls cross, exactly one pending probe wins.
        // If the exchange is already underway, it always takes precedence.
        self.outbound.get(peer).is_some_and(|phase| *phase == Outbound::Reserved || local < peer)
    }

    pub(super) fn waiting(&self, id: &str, now: Instant, active: bool) -> bool {
        self.follow_up.get(id).is_some_and(|follow| {
            // The meter may disappear between two chunks. A long transfer
            // can last many minutes, but a stalled request should relinquish
            // the turn after the last real data, not after the first probe.
            now < follow.first_check
                || follow.last_data.is_some_and(|at| now < at + RECHECK)
                || (active && now < follow.last_data.unwrap_or(follow.first_check) + MAX_INBOUND_WAIT)
        })
    }

    pub(super) fn inbound_data(&mut self, id: &str, now: Instant) {
        if let Some(follow) = self.follow_up.get_mut(id) {
            follow.last_data = Some(now);
        }
    }

    fn defer_once(&mut self, id: &str, now: Instant) -> Option<Instant> {
        // Only background passes can yield. On the scheduled recheck run
        // independently even if the other endpoint keeps advertising busy.
        if self.outbound.get(id) != Some(&Outbound::Probe) || self.follow_up.contains_key(id) {
            return None;
        }
        self.outbound.remove(id);
        let until = now + RECHECK;
        self.follow_up.insert(id.to_owned(), FollowUp { first_check: until, last_data: None });
        Some(until)
    }

    pub(super) fn forget(&mut self, id: &str) {
        self.outbound.remove(id);
        self.follow_up.remove(id);
    }

    pub(super) fn cancel_delays(&mut self) {
        self.follow_up.clear();
    }
}

pub(super) struct Attempt {
    sync: Arc<Sync>,
    id: String,
}

impl Attempt {
    pub(super) fn start(sync: &Arc<Sync>, id: &str, may_yield: bool) -> Self {
        let phase = if may_yield { Outbound::Probe } else { Outbound::Reserved };
        sync.vol.lock_or_recover().turns.outbound.insert(id.to_owned(), phase);
        Self { sync: sync.clone(), id: id.to_owned() }
    }
}

impl Drop for Attempt {
    fn drop(&mut self) {
        self.sync.vol.lock_or_recover().turns.outbound.remove(&self.id);
    }
}

impl Sync {
    pub(super) fn other_device_first(&self, id: &str, offer: bool) -> bool {
        let until = {
            let mut v = self.vol.lock_or_recover();
            let turns = &mut v.turns;
            let until = if offer { turns.defer_once(id, Instant::now()) } else { None };
            if until.is_none() {
                turns.follow_up.remove(id);
                if let Some(phase) = turns.outbound.get_mut(id) { *phase = Outbound::Reserved; }
                return false;
            }
            until.unwrap()
        };
        let sync = Arc::downgrade(&self.me());
        let id = id.to_owned();
        tokio::spawn(async move {
            tokio::time::sleep_until(until.into()).await;
            loop {
                let Some(s) = sync.upgrade() else { return };
                if s.state.stopping.load(std::sync::atomic::Ordering::SeqCst) { return; }
                let waiting = {
                    let v = s.vol.lock_or_recover();
                    if v.turns.follow_up.get(&id).map(|f| f.first_check) != Some(until) { return; }
                    let active = v.transfers.has_peer(&id) || v.activity.has_peer(&id);
                    v.turns.waiting(&id, Instant::now(), active)
                };
                if !waiting {
                    s.pass_wake.notify_one();
                    return;
                }
                drop(s);
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
        });
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simultaneous_checks_have_one_owner_and_one_bounded_recheck() {
        let mut a = Turns::default();
        let mut b = Turns::default();
        let now = Instant::now();
        a.outbound.insert("b".into(), Outbound::Probe);
        b.outbound.insert("a".into(), Outbound::Probe);
        assert!(a.offered("a", "b"));
        assert!(!b.offered("b", "a"));
        assert!(!a.offered("a", "c"));
        assert_eq!(b.defer_once("a", now), Some(now + RECHECK));
        assert!(b.waiting("a", now, false));
        assert!(!b.waiting("a", now + RECHECK, false));
        assert!(b.waiting("a", now + RECHECK, true));
        assert!(!b.waiting("a", now + RECHECK + MAX_INBOUND_WAIT, true));
        b.outbound.insert("a".into(), Outbound::Probe);
        assert_eq!(b.defer_once("a", now + RECHECK), None);
        b.outbound.insert("a".into(), Outbound::Reserved);
        assert!(b.offered("b", "a"));
        b.forget("a");
        assert!(!b.offered("b", "a"));
        assert!(!b.waiting("a", now, false));
        assert_eq!(b.defer_once("a", now), None);
    }

    #[test]
    fn keep_one_owner_across_chunk_gaps_and_bound_the_time_since_progress() {
        let mut turns = Turns::default();
        let start = Instant::now();
        turns.outbound.insert("a".into(), Outbound::Probe);
        turns.defer_once("a", start).unwrap();
        for i in 0..90 {
            let now = start + Duration::from_secs(i);
            turns.inbound_data("a", now);
            assert!(turns.waiting("a", now + Duration::from_millis(950), false));
            assert!(!turns.waiting("b", now, true));
        }
        let last = start + Duration::from_secs(89);
        assert!(!turns.waiting("a", last + RECHECK, false));
        assert!(turns.waiting("a", last + Duration::from_secs(29), true));
        assert!(!turns.waiting("a", last + MAX_INBOUND_WAIT, true));
        turns.cancel_delays();
        turns.inbound_data("a", last);
        assert!(!turns.waiting("a", last, true));
    }

    #[test]
    fn non_yielding_pass_advertises_even_before_receiving_a_version_answer() {
        let mut turns = Turns::default();
        turns.outbound.insert("a".into(), Outbound::Reserved);
        assert!(turns.offered("z", "a"));
        assert!(turns.defer_once("a", Instant::now()).is_none());
    }
}
