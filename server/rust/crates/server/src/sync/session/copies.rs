//! A conflict can be interrupted after the first write, or both partners
//! can create the same copy before either sees the other's write.
use super::*;
use crate::sync::reconcile::Plan;
use sha2::{Digest, Sha256};

/// Keep the v1 ID for the first slot. If a user edited an earlier copy of
/// this exact conflict, reserve a new slot instead of overwriting that edit.
/// Fetch occupied slots as ordinary, hash-checked entities before applying.
pub(super) fn slots(id: &str, loser: Side, li: &IndexResult, ri: &IndexResult) -> Vec<String> {
    let (lost, won) = if loser == Side::Local { (li, ri) } else { (ri, li) };
    let mut seed = Sha256::new();
    seed.update(b"risupost-conflict-copy-v1\0");
    seed.update(lost.device_id.as_bytes());
    seed.update([0]);
    seed.update(id.as_bytes());
    for index in [lost, won] {
        seed.update([0]);
        seed.update(index.entries[id].h.as_deref().unwrap_or_default().as_bytes());
    }
    let (prefix, _) = id.rsplit_once(':').expect("chat key");
    let mut candidates = Vec::new();
    for n in 0u64.. {
        let mut h = seed.clone();
        if n > 0 {
            h.update([0]);
            h.update(n.to_be_bytes());
        }
        let mut b = [0u8; 16];
        b.copy_from_slice(&h.finalize()[..16]);
        b[6] = (b[6] & 0x0f) | 0x50;
        b[8] = (b[8] & 0x3f) | 0x80;
        let key = format!("{prefix}:{}", uuid::Uuid::from_bytes(b));
        let occupied = [li, ri].iter().any(|i| i.entries.get(&key).is_some_and(|e| e.h.is_some()));
        candidates.push(key);
        if !occupied { break; }
    }
    candidates
}

/// Invert exactly the fields added by the conflict-copy writer. This is
/// only for deciding whether another copy is necessary. All chat data and
/// user changes, including a renamed chat, still have to match in full.
fn original(id: &str, copy: &Value) -> Option<Value> {
    let key = id.rsplit_once(':')?.1;
    if uuid::Uuid::parse_str(key).ok()?.get_version_num() != 5 || copy.get("id").as_str()? != key {
        return None;
    }
    let marker = copy.get("syncConflict");
    let source = marker.get("of").as_str()?;
    if marker.as_obj()?.len() != 3 || source.is_empty() || source == key
        || !marker.get("at").as_f64()?.is_finite() || marker.get("from").as_str()?.is_empty() {
        return None;
    }
    let name = copy.get("name").as_str()?;
    let stem = name.strip_suffix("(충돌 사본)").or_else(|| name.strip_suffix("(conflict copy)"))?;
    // The writer adds one separator and trims the whole generated label.
    // Keep any trailing spaces in the original name as actual user input.
    let stem = if stem.is_empty() { "" } else { stem.strip_suffix(' ')? };
    let mut v = copy.clone();
    v.delete("syncConflict");
    v.set("name", Value::from(stem));
    v.set("id", Value::from(source));
    Some(v)
}

pub(super) type Candidates = IndexMap<String, Vec<String>>;

#[derive(Default)]
pub(super) struct Resolution {
    pub targets: IndexMap<String, String>,
    pub reused: IndexSet<String>,
}

/// Match only unacknowledged, independently generated copies. Edits to an
/// already agreed room, explicit choices and different bodies keep the
/// normal conflict policy. The lower device ID supplies the display fields
/// on both initiators regardless of their clocks or labels.
pub(super) fn resolve(
    plan: &mut Plan, slots: Candidates, local: &Entities, remote: &Entities,
    unconfirmed: Option<&Base>, prefer_local: bool,
) -> Resolution {
    let mut result = Resolution::default();
    let mut duplicates = IndexSet::new();
    for (id, loser) in &plan.copies {
        if unconfirmed.is_some_and(|base| !base.contains_key(id)) {
            if let (Some(a), Some(b)) = (local.get(id), remote.get(id)) {
                if let (Some(left), Some(right)) = (original(id, a), original(id, b)) {
                    if left.deep_eq(&right) {
                        duplicates.insert(id.clone());
                        continue;
                    }
                }
            }
        }
        let values = if *loser == Side::Local { local } else { remote };
        let candidates = &slots[id];
        let (free, occupied) = candidates.split_last().expect("one unoccupied slot");
        if !occupied.is_empty() {
            let mut expected = values[id].clone();
            expected.delete("syncConflict");
            let name = expected.get("name").as_str().unwrap_or_default().trim_start_matches(is_js_trim).to_owned();
            expected.set("name", Value::from(name));
            if let Some(existing) = occupied.iter().find(|&key| {
                if plan.to_local.remove.contains(key) || plan.to_remote.remove.contains(key) { return false; }
                let mut seen = false;
                for copy in [local.get(key), remote.get(key)].into_iter().flatten() {
                    if !original(key, copy).is_some_and(|v| v.deep_eq(&expected)) { return false; }
                    seen = true;
                }
                seen
            }) {
                // The indexed copy is already present or moving in the
                // regular plan. Check it again at commit before replacing
                // the losing original, even if the copy needs no write.
                result.reused.insert(existing.clone());
                continue;
            }
        }
        result.targets.insert(id.clone(), free.clone());
    }
    if !duplicates.is_empty() {
        plan.conflicts.retain(|c| !duplicates.contains(&c.id));
        for id in duplicates {
            let (target, other) = if prefer_local { (&mut plan.to_remote, &mut plan.to_local) }
                else { (&mut plan.to_local, &mut plan.to_remote) };
            other.upsert.shift_remove(&id);
            target.upsert.insert(id);
        }
    }
    plan.copies.retain(|(id, _)| result.targets.contains_key(id));
    result
}
