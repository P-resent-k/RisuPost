//! A recipient can commit a saved chat just before the acknowledgement
//! connection drops. Its exact copy is then an intermediate version of
//! the sender's next edit, even though the durable base is still older.
use super::*;
use crate::lock::LockExt;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const LIMIT: usize = 32;
const TTL: Duration = Duration::from_secs(120);

struct Pending {
    source: Side,
    at: Instant,
    // Chat id -> (last durable base, offered body, receiving side before dispatch).
    chats: IndexMap<String, (String, String, String)>,
}

/// Short-lived, per-pair evidence. No message bodies or persistent changes.
#[derive(Default)]
pub struct PendingChats(Mutex<Option<Pending>>);

impl PendingChats {
    pub(super) fn clear(&self) {
        *self.0.lock_or_recover() = None;
    }

    pub(super) fn offered<'a>(
        &self,
        source: Side,
        base: &Base,
        from: &Index,
        to: &Index,
        ids: impl Iterator<Item = &'a String>,
    ) {
        let mut state = self.0.lock_or_recover();
        let retry = state
            .as_ref()
            .filter(|p| p.source == source && p.at.elapsed() <= TTL);
        let mut chats = IndexMap::new();
        for id in ids
            .filter(|id| id.starts_with("chat:") && id.len() <= 512)
            .take(LIMIT)
        {
            let Some(previous) = base.get(id) else {
                continue;
            };
            let Some(sent) = from.get(id).and_then(|e| e.h.as_ref()) else {
                continue;
            };
            let Some(received) = to.get(id).and_then(|e| e.h.as_ref()) else {
                continue;
            };
            // If another attempt also loses its reply, the receiver can
            // still be at the previous offered version. Never learn an
            // unrelated recipient edit as an intermediate version.
            let known = retry
                .and_then(|p| p.chats.get(id))
                .is_some_and(|(old, offered, prior)| {
                    old == previous && (received == offered || received == prior)
                });
            if received != previous && !known {
                continue;
            }
            chats.insert(
                id.clone(),
                (previous.clone(), sent.clone(), received.clone()),
            );
        }
        *state = (!chats.is_empty()).then(|| Pending {
            source,
            at: Instant::now(),
            chats,
        });
    }

    /// Change only the comparison for matching, still-live chats in the
    /// same direction. The actual base advances only after both writes and
    /// the regular peer acknowledgement. A different edit stays a conflict.
    pub(super) fn compare_from(
        &self,
        source: Side,
        base: &mut Arc<Base>,
        from: &Index,
        to: &Index,
    ) {
        let mut state = self.0.lock_or_recover();
        let Some(pending) = state.as_mut() else {
            return;
        };
        if pending.source != source || pending.at.elapsed() > TTL {
            *state = None;
            return;
        }
        pending.chats.retain(|id, (previous, sent, received)| {
            let Some(actual) = to.get(id).and_then(|e| e.h.as_ref()) else {
                return false;
            };
            if base.get(id) != Some(previous)
                || (actual != sent && actual != received)
                || from.get(id).and_then(|e| e.h.as_ref()).is_none()
            {
                return false;
            }
            if actual != previous {
                Arc::make_mut(base).insert(id.clone(), actual.clone());
            }
            true
        });
    }
}
