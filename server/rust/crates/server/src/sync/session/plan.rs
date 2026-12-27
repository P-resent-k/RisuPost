//! Pure comparison and acknowledgement planning. Neither phase reads the
//! database, waits for a peer or owns the storage queue.
use super::*;
use crate::sync::reconcile::{OrderFn, Plan};

pub(super) struct Policy {
    pub first_sync: Option<String>,
    pub ask: bool,
    pub decision: Option<Value>,
    pub auto: Option<f64>,
    pub clock: Option<Option<decide::Clock>>,
}

impl From<&SyncOpts<'_>> for Policy {
    fn from(opts: &SyncOpts<'_>) -> Self {
        Self { first_sync: opts.first_sync.clone(), ask: opts.ask, decision: opts.decision.clone(), auto: opts.auto, clock: opts.clock }
    }
}

pub(super) enum Action {
    Ask { diff: decide::Diff, stale: bool },
    Quiet,
    Transfer(Box<Transfer>),
}

pub(super) struct Transfer {
    pub plan: Plan,
    pub copy_slots: copies::Candidates,
    pub need_local: Vec<String>,
    pub need_remote: Vec<String>,
    pub clock: Option<decide::Clock>,
}

pub(super) fn compare(li: &IndexResult, ri: &IndexResult, original_base: Option<&Base>, opts: &Policy) -> Result<Action, SyncError> {
    let mut base = original_base.map(Cow::Borrowed);
    let mut prefer: Option<Side> = None;
    let mut picks: IndexMap<String, Pick> = IndexMap::new();
    let mut decided_prefer: Option<Side> = None;
    if let Some(b) = base.as_ref().filter(|_| opts.ask || opts.decision.is_some()) {
        let skipped = find_shape_mismatches(&li.entries, &ri.entries);
        let diff = decide::classify(&li.entries, &ri.entries, b, &skipped);
        if !diff.items.is_empty() {
            let Some(decision) = opts.decision.as_ref() else { return Ok(Action::Ask { diff, stale: false }) };
            if decision.get("signature").as_str() != Some(diff.signature.as_str()) {
                return Ok(Action::Ask { diff, stale: true });
            }
            match decision.get("choice").as_str() {
                Some(c @ ("merge-local" | "merge-remote")) => {
                    decided_prefer = Some(if c == "merge-local" { Side::Local } else { Side::Remote });
                    if let Some(p) = decision.get("picks").as_obj() {
                        for (id, pick) in p.iter() {
                            if let Some(pk) = pick.as_str().and_then(Pick::parse) {
                                picks.insert(id.to_string(), pk);
                            }
                        }
                    }
                }
                Some("take-remote") => base = Some(Cow::Owned(decide::adopt_base(&li.entries, b))),
                Some("take-local") => base = Some(Cow::Owned(decide::adopt_base(&ri.entries, b))),
                _ => return Ok(Action::Ask { diff, stale: false }),
            }
        } else if !diff.quiet.is_empty() && opts.decision.is_none() {
            return Ok(Action::Quiet);
        }
    }
    let base = match base {
        Some(b) => b,
        None => {
            let mode = opts.first_sync.as_deref().filter(|m| FIRST_SYNC_MODES.contains(m));
            Cow::Owned(match mode {
                None => {
                    return Err(SyncError::coded(
                        "These devices have never synced; choose how to combine their data.",
                        "FIRST_SYNC_CHOICE_REQUIRED",
                    ))
                }
                Some("adopt-remote") => live_hashes(&li.entries),
                Some("adopt-local") => live_hashes(&ri.entries),
                Some(m) => {
                    prefer = Some(if m == "merge-local" { Side::Local } else { Side::Remote });
                    Base::new()
                }
            })
        }
    };

    // First sync merge: the preferred side's entries all read as newer.
    let stamped = |index: &Index, side: Side| -> Index {
        match prefer {
            Some(p) => index
                .iter()
                .map(|(id, e)| {
                    let mut e = e.clone();
                    e.t = Some(if side == p { 1.0 } else { 0.0 });
                    (id.clone(), e)
                })
                .collect(),
            None => index.clone(),
        }
    };
    let clock: Option<decide::Clock> = match opts.clock {
        None => Some(decide::Clock { offset: 0.0, uncertainty: 0.0 }),
        Some(c) => c,
    };
    let order: Option<OrderFn> = match opts.auto {
        Some(margin) if prefer.is_none() => {
            let (lm, rm) = (li.entries.clone(), ri.entries.clone());
            Some(std::sync::Arc::new(move |id: &str| {
                decide::change_order(lm.get(id).and_then(|e| e.m), rm.get(id).and_then(|e| e.m), clock, margin)
            }))
        }
        _ => None,
    };
    let ropts = Opts { local_id: li.device_id.clone(), remote_id: ri.device_id.clone(), prefer: decided_prefer, picks, order };
    let plan = if prefer.is_some() {
        reconcile(&stamped(&li.entries, Side::Local), &stamped(&ri.entries, Side::Remote), &base, &ropts)
    } else {
        reconcile(&li.entries, &ri.entries, &base, &ropts)
    };

    let mut need_local: IndexSet<String> = plan.to_remote.upsert.clone();
    let mut need_remote: IndexSet<String> = plan.to_local.upsert.clone();
    for (id, _) in &plan.merges {
        need_local.insert(id.clone());
        need_remote.insert(id.clone());
    }
    let mut copy_slots = copies::Candidates::new();
    for (id, loser) in &plan.copies {
        match loser {
            Side::Local => need_local.insert(id.clone()),
            Side::Remote => need_remote.insert(id.clone()),
        };
        let slots = copies::slots(id, *loser, li, ri);
        // Retry after a lost reply. Verify existing copies before reusing
        // them, even if they are identical on both devices.
        for key in &slots[..slots.len() - 1] {
            if li.entries.get(key).is_some_and(|e| e.h.is_some()) { need_local.insert(key.clone()); }
            if ri.entries.get(key).is_some_and(|e| e.h.is_some()) { need_remote.insert(key.clone()); }
        }
        copy_slots.insert(id.clone(), slots);
    }
    Ok(Action::Transfer(Box::new(Transfer {
        plan,
        copy_slots,
        need_local: need_local.into_iter().collect(),
        need_remote: need_remote.into_iter().collect(),
        clock,
    })))
}

/// Compare the actual live rows even when a concurrent change still carries
/// the previous revision. For matching order this needs no map lookups.
pub(super) fn agreement(
    li: &IndexResult,
    ri: &IndexResult,
    after: &IndexResult,
    remote_after: &IndexResult,
    original_base: Option<&Base>,
) -> (Base, usize) {
    fn live(entries: &Index) -> impl Iterator<Item = (&str, &str)> {
        entries.iter().filter_map(|(id, e)| e.h.as_deref().map(|h| (id.as_str(), h)))
    }
    if after.rev == remote_after.rev && live(&after.entries).eq(live(&remote_after.entries)) {
        return (live_hashes(&after.entries), 0);
    }
    // An unrelated edit can land between the initial index and apply. Forgetting
    // a divergent key's base would turn a deletion into an insertion next pass.
    // Only a hash observed on both sides (or their previous base) is evidence
    // of agreement. Never use the synthetic base from a first-sync choice.
    let carry_divergence = |id: &str, agreed: &mut Base| {
        let l = li.entries.get(id).and_then(|e| e.h.as_ref());
        let r = ri.entries.get(id).and_then(|e| e.h.as_ref());
        let common = if l == r { l } else { original_base.and_then(|base| base.get(id)) };
        if let Some(h) = common {
            agreed.insert(id.to_string(), h.clone());
        }
    };
    let mut agreed = Base::with_capacity(after.entries.len());
    let mut diverged = 0;
    for (id, e) in after.entries.iter() {
        let Some(h) = &e.h else { continue };
        if remote_after.entries.get(id.as_str()).and_then(|r| r.h.as_ref()) == Some(h) {
            agreed.insert(id.clone(), h.clone());
        } else {
            carry_divergence(id, &mut agreed);
            diverged += 1;
        }
    }
    for (id, e) in remote_after.entries.iter() {
        if e.h.is_some() && after.entries.get(id.as_str()).and_then(|x| x.h.as_ref()).is_none() {
            carry_divergence(id, &mut agreed);
            diverged += 1;
        }
    }
    (agreed, diverged)
}
