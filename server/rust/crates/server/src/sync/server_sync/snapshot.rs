//! A live read, held only while the decoded cache is warm. Storage changes,
//! device pointers and tombstone expiry invalidate the entire read. Media
//! traffic is independent of the entity index.
use super::*;
use crate::sync::store::{Indexed, ReadPurpose};

#[derive(Clone, Copy, PartialEq)]
pub(super) struct Stamp {
    data: revisions::Revision,
    doc: u64,
    pointers: i64,
    index: revisions::Revision,
}

impl Stamp {
    pub(super) fn matches(self, ctx: &DbCtx, r: revisions::Revisions) -> bool {
        self == Self::new(ctx, r)
    }

    fn new(ctx: &DbCtx, r: revisions::Revisions) -> Self {
        Self { data: r.data, doc: ctx.doc.generation(), pointers: r.pointers, index: r.index }
    }

    fn same_data(self, other: Self) -> bool {
        self.data == other.data && self.doc == other.doc && self.pointers == other.pointers
    }
}

#[derive(Clone)]
pub(super) struct Snapshot {
    at: Stamp,
    expires: f64,
    read: Indexed,
    projection: Option<Arc<projected::Projection>>,
}

impl ServerHost<'_> {
    pub(super) fn previous_index(&self) -> Option<Indexed> {
        let at = self.at?;
        let cached = self.sync.cache.lock_or_reset();
        let frame = cached.snapshot.as_ref()?;
        (frame.at.index == at.index).then(|| frame.read.clone())
    }

    fn stamp(&self) -> Result<Stamp, String> {
        Ok(Stamp::new(self.ctx, self.sync.revisions()?))
    }

    pub(super) fn cached(&mut self, purpose: &ReadPurpose<'_>, synced: Option<&store::SyncedTimes>) -> Result<Option<Indexed>, String> {
        self.ctx.refuse_if_locked().map_err(|e| e.message)?;
        self.ctx.flush_pending(self.st).map_err(|e| e.message)?;
        self.ctx.migrate_remote_blocks(self.st).map_err(|e| e.message)?;
        let at = self.stamp()?;
        self.at = Some(at);
        let frame = {
            let mut cache = self.sync.cache.lock_or_reset();
            let Some(frame) = cache.snapshot.as_ref().filter(|f| f.expires >= now_ms()) else { return Ok(None) };
            if frame.at == at && synced.is_none() {
                frame.clone()
            } else if frame.at.index == at.index
                && frame.at.pointers == at.pointers
                && frame.at.data.followed_by(at.data)
                && frame.at.doc.checked_add(1) == Some(at.doc)
                && frame.projection.is_some()
                && self.st.last_room_delta.as_ref().is_some_and(|d| d.generation == frame.at.doc)
            {
                // Consume the stale frame only while holding the storage queue.
                // An outstanding wire reader may still own it. In that case
                // fall back to the general path instead of mutating shared data.
                let old = cache.snapshot.take().expect("validated snapshot");
                cache.projected = None;
                drop(cache);
                self.projected = None;
                let Some(next) = self.advance_rooms(old, synced)? else { return Ok(None) };
                next
            } else {
                return Ok(None);
            }
        };
        self.edits = projected::RoomEdits::default();
        if let Some(p) = &frame.projection {
            if !p.supports(purpose, &mut self.edits) {
                return Ok(None);
            }
        }
        self.projected = frame.projection;
        Ok(Some(frame.read))
    }

    fn advance_rooms(&mut self, mut frame: Snapshot, synced: Option<&store::SyncedTimes>) -> Result<Option<Snapshot>, String> {
        let Some(p) = frame.projection.as_mut().and_then(Arc::get_mut) else { return Ok(None) };
        let Some(values) = Arc::get_mut(&mut frame.read.values) else { return Ok(None) };
        let Some(delta) = &self.st.last_room_delta else { return Ok(None) };
        let Some(hashes) = p.advance_rooms(self.ctx, delta, values) else { return Ok(None) };
        let now = now_ms();
        let entries = Arc::make_mut(&mut frame.read.index.entries);
        let mut updated = false;
        let mut last_edit = 0.0_f64;
        for (cha, at) in &delta.interactions {
            let Some(entry) = entries.get_mut(&format!("char:{cha}")) else { return Ok(None) };
            // lastInteraction is deliberately outside the character digest.
            entry.l = Some(*at);
            updated = true;
        }
        for (id, hash) in hashes {
            let Some(e) = entries.get_mut(&id).filter(|e| e.h.is_some()) else { return Ok(None) };
            if e.h.as_ref() == Some(&hash) {
                continue;
            }
            e.h = Some(hash);
            let times = synced.and_then(|m| m.get(&id));
            e.t = Some(times.and_then(|(t, _)| *t).unwrap_or(now));
            if let Some((_, m)) = times {
                e.m = *m;
            } else if synced.is_none() {
                let stamp = self.changed_at(&id).filter(|t| t.is_finite() && *t > 0.0).unwrap_or(now).min(now);
                e.m = Some(stamp);
                last_edit = last_edit.max(stamp);
            }
            updated = true;
        }
        if updated {
            let bytes = metadata::index_with_private(entries, Some(&frame.read.private_hashes));
            self.ctx.kv.set("sync/meta/index", &bytes).map_err(|e| e.to_string())?;
            if last_edit > 0.0 && last_edit > store::last_used_at(self).unwrap_or(0.0) {
                self.save_meta("used", &jsobj! {"at" => last_edit, "v" => 2.0})?;
            }
            frame.read.index.rev = store::rev_of(entries);
        }
        let stamp = self.stamp()?;
        if !self.at.is_some_and(|at| at.same_data(stamp)) {
            return Err("data changed during chat indexing".into());
        }
        self.at = Some(stamp);
        frame.at = stamp;
        let mut cache = self.sync.cache.lock_or_reset();
        cache.projected = frame.projection.clone();
        cache.snapshot = Some(frame.clone());
        log::debug!("[Sync] advanced chat snapshot without a collection scan");
        Ok(Some(frame))
    }

    pub(super) fn remember(&mut self, read: &Indexed) -> Result<(), String> {
        let at = self.stamp()?;
        if !self.at.is_some_and(|old| old.same_data(at)) {
            // A migration or a simultaneous out-of-process write can change
            // storage while we read it. Never label the old read as the new one.
            return Err("data changed while indexing; retry sync".into());
        }
        let expires =
            read.index.entries.values().filter(|e| e.h.is_none()).filter_map(|e| e.t).fold(f64::INFINITY, f64::min) + store::TOMBSTONE_TTL_MS;
        let next = Snapshot { at, expires, read: read.clone(), projection: self.projected.clone() };
        self.at = Some(at);
        let retired = self.sync.cache.lock_or_reset().snapshot.replace(next);
        drop(retired);
        Ok(())
    }

    pub(super) fn select_values(&mut self, ids: &[String]) -> Result<Option<crate::sync::entities::Entities>, String> {
        let Some(hit) = self.cached(&ReadPurpose::Values(ids), None)? else { return Ok(None) };
        let mut picked = IndexMap::with_capacity(ids.len().min(hit.values.len()));
        for id in ids {
            if let Some(v) = hit.values.get(id) {
                picked.insert(id.clone(), v.clone());
            }
        }
        if let Some(p) = &self.projected {
            if let Err(e) = p.hydrate(self.ctx, &mut picked, ids) {
                let mut cache = self.sync.cache.lock_or_reset();
                cache.snapshot = None;
                cache.projected = None;
                return Err(e);
            }
        }
        Ok(Some(picked))
    }

    pub(super) fn index_snapshot(&mut self) -> Result<IndexResult, String> {
        let mut result = store::index(self)?;
        self.stamp_index(&mut result)?;
        Ok(result)
    }

    fn stamp_index(&self, result: &mut IndexResult) -> Result<(), String> {
        let r = self.sync.revisions()?;
        if self.at != Some(Stamp::new(self.ctx, r)) {
            return Err("data changed while reading the index".into());
        }
        result.snapshot = Some(self.sync.version_at(r));
        Ok(())
    }

    pub(super) fn apply_snapshot(&mut self, change: Change) -> Result<ApplyResult, String> {
        let mut result = store::apply(self, change)?;
        if let Some(index) = result.after.as_mut() {
            // A concurrent change is a reason to fetch a fresh index, never
            // to retry a POST which has already committed.
            if self.stamp_index(index).is_err() {
                result.after = None;
            }
        }
        Ok(result)
    }
}
