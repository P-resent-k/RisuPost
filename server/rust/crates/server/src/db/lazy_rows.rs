//! On a large, already-normalized row database keep only the lightweight
//! chat outline and pending writes. Structural edits, archives and unusual
//! shapes fall back to materializing the chat store. Outlines may guide a
//! split but must never be encoded as chat bodies.
use super::*;
use crate::doc_rows::{self, row_key, RowSource};
use crate::doc_store::PreparedDoc;

// An ordinary send also changes the message count and the open time of
// its owner. Require identical key order and shared subtrees everywhere
// else. A moved room, new field, preset change etc. uses the full splitter.
fn same_except(a: &Value, b: &Value, except: &[&str]) -> bool {
    let (Some(a), Some(b)) = (a.as_obj(), b.as_obj()) else { return false };
    !a.has_duplicate_keys() && !b.has_duplicate_keys() && a.len() == b.len()
        && a.iter().zip(b.iter()).all(|((key, x), (other, y))| {
            key == other && (except.contains(&key.as_str()) || same_value(x, y))
        })
}

fn changed_interactions(old: &Value, view: &Value, writes: &ChatStore) -> Option<HashMap<String, f64>> {
    let mut changed = HashMap::new();
    if old.ptr_eq(view) { return Some(changed); }
    if !same_except(old, view, &["characters", "statics"]) { return None; }
    let (before, after) = (old.get("characters"), view.get("characters"));
    if before.ptr_eq(after) { return Some(changed); }
    let (before, after) = (before.as_arr()?, after.as_arr()?);
    if before.len() != after.len() { return None; }
    for (a, b) in before.iter().zip(after.iter()) {
        if a.ptr_eq(b) { continue; }
        let id = b.get("chaId").as_str()?;
        if !writes.contains_key(id) || !same_except(a, b, &["lastInteraction"]) { return None; }
        let at = b.get("lastInteraction").as_f64()?;
        if !at.is_finite() || at <= a.get("lastInteraction").as_f64()? || changed.insert(id.to_owned(), at).is_some() {
            return None;
        }
    }
    Some(changed)
}

pub(super) struct LazyRows {
    source: RowSource,
    outlines: ChatStore,
    pub(super) writes: ChatStore,
}

pub(crate) enum DeferredChatPlan {
    Missing,
    InMemory(Value),
    DiskRow { key: String, hash: String },
}

fn has_any_stub(full: &Value) -> bool {
    full.get("characters")
        .as_arr()
        .map(|chars| {
            chars.iter().any(|c| {
                chats_of(c).iter().any(|ch| matches!(ch.get("_stub"), Value::Bool(true)))
            })
        })
        .unwrap_or(false)
}

impl LazyRows {
    pub(super) fn from_view(ctx: &DbCtx, db: &Value) -> Option<Self> {
        Self::from_view_with_source(ctx, db, None)
    }

    pub(super) fn from_view_with_source(ctx: &DbCtx, db: &Value, source: Option<RowSource>) -> Option<Self> {
        if ctx.doc.verifies_writes() { return None; }
        let chars = db.get("characters").as_arr()?;
        let count = chars.iter().map(|c| chats_of(c).len()).sum::<usize>();
        let total_size = match &source {
            Some(s) => s.total_size(),
            None if count >= 16 => 0,
            None => ctx.doc.size().ok().flatten().unwrap_or(0).max(0) as u64,
        };
        if count < 16 && total_size < (4 << 20) { return None; }
        let source = match source {
            Some(s) => s,
            None => RowSource::live(&ctx.kv.lock()).ok()?,
        };
        let mut outlines = ChatStore::with_capacity(chars.len());
        for c in chars {
            let cha = c.get("chaId").as_str()?.to_owned();
            let mut rooms = HashMap::new();
            for v in chats_of(c) {
                let id = v.get("id").as_str()?.to_owned();
                source.hash(&row_key(&RowId::Chat(cha.clone(), id.clone())))?;
                if v.get("_stub").truthy() || !v.get("message").is_arr()
                    || rooms.insert(id, doc_rows::view_chat(v)).is_some() { return None; }
            }
            if outlines.insert(cha, rooms).is_some() { return None; }
        }
        Some(Self { source, outlines, writes: ChatStore::new() })
    }

    fn read(&self, ctx: &DbCtx, cha: &str, id: &str) -> DbResult<Value> {
        if let Some(body) = self.writes.get(cha).and_then(|m| m.get(id)) { return Ok(body.clone()); }
        let key = row_key(&RowId::Chat(cha.to_owned(), id.to_owned()));
        let body = self.source.read_unlocked(&ctx.kv, &key, true)?;
        if body.get("id").as_str() != Some(id) || !body.get("message").is_arr() || body.get("_stub").truthy() {
            return Err("chat body does not match its row".to_owned().into());
        }
        Ok(body)
    }

    fn plan_read(&self, cha: &str, id: &str) -> DeferredChatPlan {
        if let Some(body) = self.writes.get(cha).and_then(|m| m.get(id)) {
            return DeferredChatPlan::InMemory(body.clone());
        }
        let key = row_key(&RowId::Chat(cha.to_owned(), id.to_owned()));
        match self.source.hash(&key) {
            Some(hash) => DeferredChatPlan::DiskRow { key, hash: hash.to_owned() },
            None => DeferredChatPlan::Missing,
        }
    }

    fn same_rooms(&self, view: &Value) -> bool {
        let Some(chars) = view.get("characters").as_arr() else { return false };
        if chars.len() != self.outlines.len() { return false; }
        let mut seen = HashSet::new();
        for c in chars {
            let Some(cha) = c.get("chaId").as_str() else { return false };
            let Some(rooms) = self.outlines.get(cha) else { return false };
            if !seen.insert(cha) || rooms.len() != chats_of(c).len() { return false; }
            let mut ids = HashSet::new();
            for ch in chats_of(c) {
                let Some(id) = ch.get("id").as_str() else { return false };
                if !ids.insert(id) || !rooms.contains_key(id) || ch.get("_stub").as_bool() != Some(true) || ch.has("message") {
                    return false;
                }
            }
        }
        true
    }
}

impl DbCtx {
    /// A full save (including the first upload to a new device) used to keep
    /// every chat body resident until the next cache eviction. The first
    /// single-room edit then encoded the whole collection again. Admit only a
    /// complete, unchanged document that could take the lazy path on restart.
    pub(crate) fn bind_written_rooms(&self, st: &mut DbState, written: &Value, full: &Value, view: &Value) -> bool {
        if self.doc.kind() != DocKind::Rows(doc_rows::FORMAT) || !written.ptr_eq(full)
            || st.has_uncommitted_chats() || !st.unlisted_posts.is_empty() || !st.retained_chats.is_empty() {
            return false;
        }
        let Some(rows) = LazyRows::from_view(self, written) else { return false };
        let mut initial = written.clone();
        if !self.view_only_safe(&mut initial) || !rows.same_rooms(view) { return false; }
        st.rows_base = Some(RowsBase { gen: self.doc.generation(), view: view.clone(), chats: HashMap::new() });
        st.chat_store = None;
        st.lazy_rows = Some(rows);
        st.last_room_delta = None;
        st.deferred_blob = None;
        st.warm_started = false;
        st.warm_slot = None;
        true
    }

    /// Bind a chat-content POST and its optional send counters to the same
    /// on-disk row generation and merge stub fields as reassemble() does.
    fn persist_room_edits(&self, st: &mut DbState, view: &Value) -> DbResult<bool> {
        let Some(lazy) = st.lazy_rows.as_mut() else { return Ok(false) };
        let Some(base) = st.rows_base.as_mut() else { return Ok(false) };
        if base.gen != self.doc.generation() || lazy.writes.is_empty()
            || self.doc.kind() != DocKind::Rows(doc_rows::FORMAT) || self.doc.verifies_writes() {
            return Ok(false);
        }
        let Some(chars) = view.get("characters").as_arr() else { return Ok(false) };
        let Some(times) = changed_interactions(&base.view, view, &lazy.writes) else { return Ok(false) };
        let mut edits = Vec::new();
        for (cha, rooms) in &lazy.writes {
            let Some(c) = chars.iter().find(|c| c.get("chaId").as_str() == Some(cha)) else { return Ok(false) };
            for (chat, body) in rooms {
                let Some(stub) = chats_of(c).iter().find(|ch| ch.get("id").as_str() == Some(chat)) else { return Ok(false) };
                if stub.get("_stub").as_bool() != Some(true) || stub.has("message") || body.get("id").as_str() != Some(chat) {
                    return Ok(false);
                }
                edits.push(doc_rows::RoomEdit {
                    cha: cha.clone(), chat: chat.clone(), body: merge_chat_stub(stub, Some(body)), last_interaction: times.get(cha).copied(),
                });
            }
        }
        let Some(mut patch) = doc_rows::ChatPatch::prepare(&self.kv, &lazy.source, edits)? else { return Ok(false) };
        if patch.interactions != times { return Ok(false); }
        if !same_value(base.view.get("statics"), view.get("statics"))
            && !patch.include_counters(&self.kv, &lazy.source, view.get("statics"))? {
            return Ok(false);
        }
        self.kv.tx(|c| self.doc.write_chat_patch_in(c, &patch))?;
        // This patch was created from this very source under storage_queue.
        if !patch.advance(&mut lazy.source) { return Err("inconsistent local chat row source".into()); }
        st.last_room_delta = patch.receipt(base.gen);
        for (cha, chat, outline) in patch.outlines {
            lazy.outlines.entry(cha).or_default().insert(chat, outline);
        }
        lazy.writes.clear();
        base.gen = self.doc.generation();
        base.view = view.clone();
        st.deferred_blob = None;
        Ok(true)
    }

    /// Advance a clean screen to a committed peer edit. Never rebind a
    /// screen with pending changes, an old generation or a different layout.
    pub(crate) fn accept_peer_rooms(
        &self, st: &mut DbState, generation: u64, patch: &doc_rows::ChatPatch,
        body: impl Fn(&str, &str) -> Option<Value>,
    ) -> bool {
        if st.has_uncommitted_chats() || !st.retained_chats.is_empty() { return false; }
        let (Some(base), Some(cache)) = (&mut st.rows_base, &st.cache) else { return false };
        if base.gen != generation || !cache.ptr_eq(&base.view) { return false; }
        if st.lazy_rows.is_none() && st.chat_store.is_none() { return false; }
        let mut next = cache.clone();
        if let Some(counters) = &patch.counters {
            if !next.has("statics") { return false; }
            next.set("statics", counters.clone());
        }
        let Some(chars) = next.obj_mut().and_then(|o| o.get_mut("characters")).and_then(Value::arr_mut) else { return false };
        for (cha, chat, outline) in &patch.outlines {
            let Some(character) = chars.iter_mut().find(|c| c.get("chaId").as_str() == Some(cha)) else { return false };
            if let Some(at) = patch.interactions.get(cha) { character.set("lastInteraction", Value::Num(*at)); }
            let Some(rooms) = character.obj_mut().and_then(|o| o.get_mut("chats")).and_then(Value::arr_mut) else { return false };
            let Some(stub) = rooms.iter_mut().find(|ch| ch.get("id").as_str() == Some(chat)) else { return false };
            let outline = outline.normalized();
            *stub = chat_to_stub(&outline);
            if let Some(lazy) = &mut st.lazy_rows {
                let Some(slot) = lazy.outlines.get_mut(cha).and_then(|rooms| rooms.get_mut(chat)) else { return false };
                *slot = outline;
            }
            // Small databases and previously opened rooms may already be
            // decoded. Advance the disk baseline and the body together so
            // the next local patch cannot reintroduce the old messages.
            if let Some(store) = &mut st.chat_store {
                let Some(slot) = store.get_mut(cha).and_then(|rooms| rooms.get_mut(chat)) else { return false };
                let Some(original) = base.chats.get_mut(cha).and_then(|rooms| rooms.get_mut(chat)) else { return false };
                let Some(replacement) = body(cha, chat) else { return false };
                if !slot.ptr_eq(original) || replacement.get("id").as_str() != Some(chat) || !replacement.get("message").is_arr() {
                    return false;
                }
                *original = replacement.clone();
                *slot = replacement;
            }
        }
        if let Some(lazy) = &mut st.lazy_rows {
            if !patch.advance(&mut lazy.source) { return false; }
        }
        base.gen = self.doc.generation();
        base.view = next.clone();
        st.deferred_blob = None;
        st.warm_started = false;
        st.warm_slot = None;
        st.etag = None;
        self.set_cache(st, next, None);
        true
    }

    pub(crate) fn has_clean_row_view(&self, st: &DbState) -> bool {
        st.cache.as_ref().zip(st.rows_base.as_ref()).is_some_and(|(cache, base)| {
            base.gen == self.doc.generation() && cache.ptr_eq(&base.view)
        })
    }

    pub(crate) fn has_deferred_chat(&self, st: &DbState, cha: &str, id: &str) -> bool {
        if st.chat_store.is_some()
            || !st.rows_base.as_ref().is_some_and(|b| b.gen == self.doc.generation())
            || !st.lazy_rows.as_ref().and_then(|r| r.outlines.get(cha)).is_some_and(|m| m.contains_key(id))
        {
            return false;
        }
        let Some(cache) = st.cache.as_ref() else { return false };
        if st.rows_base.as_ref().is_some_and(|b| cache.ptr_eq(&b.view)) {
            return true;
        }
        // Dirty view (e.g. pending PATCH): only serve deferred row while the chat
        // is still present as a stub in `st.cache` (not deleted or replaced inline).
        cache
            .get("characters")
            .as_arr()
            .and_then(|chars| chars.iter().find(|c| c.get("chaId").as_str() == Some(cha)))
            .and_then(|c| chats_of(c).iter().find(|ch| ch.get("id").as_str() == Some(id)))
            .is_some_and(|ch| ch.get("_stub").as_bool() == Some(true) && !ch.has("message"))
    }

    pub(crate) fn deferred_chat(&self, st: &DbState, cha: &str, id: &str) -> DbResult<Option<Value>> {
        self.refuse_if_locked()?;
        if !self.has_deferred_chat(st, cha, id) { return Ok(None); }
        st.lazy_rows.as_ref().map(|r| r.read(self, cha, id)).transpose()
    }

    /// Resolves a deferred chat under `storage_queue` without reading or
    /// decoding the row blob, so callers can release `storage_queue` first.
    pub(crate) fn plan_deferred_chat(&self, st: &DbState, cha: &str, id: &str) -> DbResult<DeferredChatPlan> {
        self.refuse_if_locked()?;
        if !self.has_deferred_chat(st, cha, id) { return Ok(DeferredChatPlan::Missing); }
        Ok(st.lazy_rows.as_ref().map(|r| r.plan_read(cha, id)).unwrap_or(DeferredChatPlan::Missing))
    }

    /// True when a clean, generation-matched row view can read a single split
    /// chat row directly from `doc_rows` without waiting for `ensure_chat_store`
    /// (e.g. while `warm_chat_store` runs or when one unusual chat disabled `lazy_rows`).
    pub(crate) fn can_direct_read_chat_row(&self, st: &DbState) -> bool {
        st.chat_store.is_none()
            && st.lazy_rows.is_none()
            && self.doc.kind() != DocKind::Legacy
            && !self.persist_pending()
            && !self.persist_in_flight()
            && self.has_clean_row_view(st)
            && !st.has_uncommitted_chats()
            && st.retained_chats.is_empty()
    }

    pub(crate) fn stage_chat(&self, st: &mut DbState, cha: String, id: String, chat: Value) {
        if let Some(lazy) = &mut st.lazy_rows {
            lazy.writes.entry(cha).or_default().insert(id, chat);
        } else {
            st.chat_store.get_or_insert_with(HashMap::new).entry(cha).or_default().insert(id, chat);
        }
    }

    pub(super) fn persist_loaded_rows(&self, st: &mut DbState, view: &Value) -> DbResult<bool> {
        if st.lazy_rows.is_none() { return Ok(false); }
        let started = Instant::now();
        if st.chat_store.is_some() || !st.pending_activations.is_empty() || !st.unlisted_posts.is_empty() {
            return Ok(false);
        }
        if self.persist_room_edits(st, view)? { return Ok(true); }
        let Some(lazy) = &st.lazy_rows else { return Ok(false) };
        if !lazy.same_rooms(view) { return Ok(false); }
        let changes = self.rows_changes(st, view);
        if changes.everything { return Ok(false); }
        let compared = Instant::now();
        let mut store = lazy.outlines.clone();
        let mut keep = HashSet::new();
        // A name/folder change from PATCH touches only the stub. Read its
        // original body too, so the metadata cannot displace the messages.
        for (cha, rooms) in &mut store {
            for (id, slot) in rooms {
                let row = RowId::Chat(cha.clone(), id.clone());
                if changes.rows.contains(&row) {
                    *slot = lazy.read(self, cha, id)?;
                } else {
                    keep.insert(row_key(&row));
                }
            }
        }
        let merged = reassemble(view, Some(&store));
        let hydrated_at = Instant::now();
        let full = self.manifests.hydrate(&merged)?;
        let hydrated = Instant::now();
        if has_any_stub(&full) || !find_stub_flag_loss(&full).is_empty() { return Ok(false); }
        let wanted: HashSet<String> = changes.rows.iter().map(row_key).collect();
        let split = doc_rows::split(&full, &|key| wanted.contains(key) || lazy.source.hash(key).is_none());
        // Check the actual result, including the splitter's inline fallback.
        // Every outline must be represented by exactly one retained slot.
        let mut retained = 0;
        for (key, bytes) in &split.rows {
            if keep.contains(key) {
                if bytes.is_some() { return Ok(false); }
                retained += 1;
            }
        }
        if retained != keep.len() { return Ok(false); }
        log::debug!("[Persist] lazy split ({} of {} rows encoded, {} bytes)", split.rows.iter().filter(|r| r.1.is_some()).count(), split.rows.len(), split.encoded_len());
        let prepared = PreparedDoc::from_split(split);
        let split_at = Instant::now();
        self.doc.write(&prepared).map_err(|e| DbError { message: e.to_string(), attempted_size: Some(prepared.len()) })?;
        // Rebuild only the map and the small stubs. If that cannot be done,
        // the next read decodes from the now committed document.
        let written = Instant::now();
        st.lazy_rows = LazyRows::from_view(self, &full);
        st.deferred_blob = None;
        st.rows_base = Some(RowsBase { gen: self.doc.generation(), view: view.clone(), chats: HashMap::new() });
        log::debug!("[Persist] rows: compare {} ms, rebuild {} ms, assets {} ms, split {} ms, commit {} ms, refresh {} ms",
            (compared - started).as_millis(), (hydrated_at - compared).as_millis(),
            (hydrated - hydrated_at).as_millis(), (split_at - hydrated).as_millis(),
            (written - split_at).as_millis(), written.elapsed().as_millis());
        Ok(true)
    }
}
