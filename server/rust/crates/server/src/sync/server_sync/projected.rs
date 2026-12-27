//! Content-addressed chat rows for protocol 6. The outline is used only
//! inside a storage-queue call. A requested value is always read from disk.
//! When applying a chat edit we can retain an untouched row only if it is
//! still the exact outline allocation we indexed under that character/id.
//! Any ambiguous shape or structural change uses the full document path.
use super::*;

#[cfg(test)]
#[path = "projected_tests.rs"]
mod tests;
use crate::doc_rows::{self, RowSource};
use crate::doc_store::{DocKind, PreparedDoc, RowId};
use crate::sync::entities::{decompose, entity_hash, key_field_of, Entities};
use crate::sync::store::ReadPurpose;

// A disposable local cache, keyed by SHA-256 of the *stored* row bytes.
// Change this key if normalization or the protocol entity hash changes.
const HASHES: &str = "sync/meta/chat-row-entities-v1";

struct Row {
    key: String,
    outline: Value,
    entity_hash: String,
}

/// A single edit is commonly decoded for an index and immediately requested
/// for transfer, or read twice for a block signature and its subsequent apply.
/// Hand the immutable decode to just the next read in this projection. A hit
/// still requires a fresh, verified read of the exact stored bytes.
struct RecentRoom {
    at: Instant,
    id: String,
    entity_hash: String,
    body: Value,
}

impl RecentRoom {
    fn new(id: &str, row: &Row, body: &Value, size: usize) -> Option<Self> {
        if !(chat_blocks::MIN..=1024 * 1024).contains(&size) { return None; }
        let messages = body.get("message").as_arr()?;
        // Avoid keeping large collections of tiny objects or metadata blobs.
        if !(32..=4096).contains(&messages.len())
            || messages.iter().map(|m| m.get("data").as_str().map_or(0, str::len)).sum::<usize>() < size / 2 {
            return None;
        }
        Some(Self { at: Instant::now(), id: id.to_owned(), entity_hash: row.entity_hash.clone(), body: body.clone() })
    }
}

pub(super) struct Projection {
    generation: u64,
    fingerprint: Vec<u8>,
    source: RowSource,
    rows: HashMap<String, Row>,
    recent: Mutex<Option<RecentRoom>>,
    pub(super) view: Value,
}

fn valid_digest(d: &str) -> bool {
    d.len() == 27 && d.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

#[derive(Default)]
pub(super) struct RoomEdits {
    replacements: HashSet<String>,
    removals: HashSet<String>,
}

fn complete_room(v: &Value) -> bool {
    v.get("message").is_arr() && !v.get("_stub").truthy() && !v.get("_placeholder").truthy()
}

fn can_project(purpose: &ReadPurpose<'_>) -> bool {
    let ReadPurpose::Apply(change) = purpose else { return true };
    // Replacing a complete character tree, mixing inline chats, or moving
    // a character into the archive requires its full (non-outline) rooms.
    if change.removes.iter().any(|id| id == "root:characters" || id.starts_with("char:")) { return false; }
    change.upserts.iter().all(|(id, upsert)| {
        if let Some(chat) = id.strip_prefix("chat:") {
            return complete_room(&upsert.v) && chat.split_once(':').is_some_and(|(cha, id)| {
                !cha.is_empty() && !id.is_empty() && !id.contains(':') && Some(id) == upsert.v.get("id").as_str()
            });
        }
        if let Some(cha) = id.strip_prefix("char:") {
            let body = upsert.v.get("body");
            return !cha.is_empty() && !cha.contains(':') && body.get("chaId").as_str() == Some(cha)
                && !upsert.v.get("inlineChats").truthy() && !body.has(local_data::ARCHIVED) && !body.has("chats");
        }
        id != "root:characters" && id != "root:nodeOnlyArchivedCharacters"
    })
}

impl Projection {
    fn make(ctx: &DbCtx, fp: Vec<u8>, old: Option<&Self>) -> Result<Option<Self>, String> {
        let generation = ctx.doc.generation();
        let (source, mut view) = {
            let c = ctx.kv.lock();
            let src = RowSource::live(&c).map_err(|e| e.to_string())?;
            let view = doc_rows::refreshed_view(&c, &src, old.map(|p| (&p.source, &p.view))).map_err(|e| e.to_string())?;
            (src, view)
        };
        // No migration, archived-character composition, duplicate ids,
        // embedded chat body, hybrid stub or implicit id creation here.
        if view.get("botPresets").as_arr().is_some_and(|a| a.iter().any(|v| v.is_object_like() && !v.get("id").truthy()))
            || view.get(local_data::STUBS).as_arr().is_some_and(|a| a.iter().any(|stub| !local_data::stub_usable(stub)))
            || !ctx.view_only_safe(&mut view) {
            return Ok(None);
        }
        let Some(chars) = view.get("characters").as_arr() else { return Ok(None) };
        if key_field_of(chars, &["chaId"]).is_none() { return Ok(None); }
        let mut slots = Vec::new();
        for c in chars {
            let cha = c.get("chaId").as_str().unwrap_or_default();
            if c.has(local_data::ARCHIVED) { return Ok(None); }
            let Some(chats) = c.get("chats").as_arr() else { return Ok(None) };
            if !chats.is_empty() && key_field_of(chats, &["id"]).is_none() { return Ok(None); }
            for v in chats {
                let chat = v.get("id").as_str().unwrap_or_default();
                let key = doc_rows::row_key(&RowId::Chat(cha.to_owned(), chat.to_owned()));
                let Some(content) = source.hash(&key) else { return Ok(None) };
                slots.push((format!("chat:{cha}:{chat}"), key, content.to_owned(), v.clone()));
            }
        }
        if slots.is_empty() { return Ok(None); }
        // The on-disk digests are only a cold-start hint. A warm edit must
        // not read and rewrite a second full index for a single changed row.
        let previous: HashMap<String, String> = if old.is_none() {
            ctx.kv.get(HASHES).ok().flatten().and_then(|v| serde_json::from_slice(&v).ok()).unwrap_or_default()
        } else { HashMap::new() };
        let mut digests = old.is_none().then(|| IndexMap::with_capacity(slots.len()));
        let mut rows = HashMap::with_capacity(slots.len());
        let mut decoded = 0;
        for (id, key, content, outline) in slots {
            let known = old.and_then(|p| {
                let row = p.rows.get(&id)?;
                (row.key == key && p.source.hash(&key) == Some(content.as_str())).then_some(&row.entity_hash)
            }).or_else(|| previous.get(&content).filter(|v| valid_digest(v)));
            let digest = match known {
                Some(h) => h.clone(),
                None => {
                    // At most one new chat body is retained while indexing.
                    let bytes = source.verified_bytes(&ctx.kv.lock(), &key).map_err(|e| e.to_string())?;
                    let body = RowSource::decode(&key, &bytes, true).map_err(|e| e.to_string())?;
                    if body.get("id").as_str() != outline.get("id").as_str() || !body.get("message").is_arr() {
                        return Ok(None);
                    }
                    decoded += 1;
                    entity_hash(&id, &body)
                }
            };
            if let Some(hashes) = &mut digests { hashes.insert(content, digest.clone()); }
            rows.insert(id, Row { key, outline, entity_hash: digest });
        }
        if generation != ctx.doc.generation() { return Err("document changed while indexing chat rows".into()); }
        if let Some(hashes) = digests.filter(|d| decoded > 0 || previous.len() != d.len()) {
            let _ = ctx.kv.set(HASHES, &crate::jsjson::to_vec(&store::base_to_value(&hashes)));
        }
        log::debug!("[Sync] indexed {} chat rows, decoded {decoded}", rows.len());
        Ok(Some(Self { generation, fingerprint: fp, source, rows, recent: Mutex::new(None), view }))
    }

    pub(super) fn hash(&self, id: &str, v: &Value) -> Option<&str> {
        let row = self.rows.get(id)?;
        row.outline.ptr_eq(v).then_some(row.entity_hash.as_str())
    }

    pub(super) fn size(&self, id: &str) -> Option<usize> {
        // The character row contains the body, the room order and every
        // outline, so it also bounds either of the two metadata entities.
        if let Some(cha) = id.strip_prefix("char:").or_else(|| id.strip_prefix("chats:")) {
            return self.source.live_size(&doc_rows::row_key(&RowId::Character(cha.to_owned())));
        }
        self.source.live_size(&self.rows.get(id)?.key)
    }

    /// Advance a private snapshot using the receipt of exactly one committed
    /// row patch. Re-read only the changed bodies, from their new content
    /// hashes. On any mismatch the caller drops this snapshot and reindexes.
    pub(super) fn advance_rooms(
        &mut self, ctx: &DbCtx, delta: &doc_rows::RoomDelta, values: &mut Entities,
    ) -> Option<Vec<(String, String)>> {
        // This is the only mutation of the projection's verified row hashes.
        *self.recent.lock_or_recover() = None;
        if self.generation != delta.generation || !delta.advance(&mut self.source) { return None; }
        let mut hashes = Vec::with_capacity(delta.rooms.len());
        if let Some(counters) = &delta.counters {
            *values.get_mut("root:statics")? = counters.clone();
            self.view.set("statics", counters.clone());
            hashes.push(("root:statics".to_owned(), entity_hash("root:statics", counters)));
        }
        let chars = self.view.obj_mut()?.get_mut("characters")?.arr_mut()?;
        for (cha, chat) in &delta.rooms {
            let id = format!("chat:{cha}:{chat}");
            let row = self.rows.get_mut(&id)?;
            let slot = values.get_mut(&id)?;
            if !row.outline.ptr_eq(slot) { return None; }
            let bytes = self.source.verified_bytes(&ctx.kv.lock(), &row.key).ok()?;
            let body = RowSource::decode(&row.key, &bytes, true).ok()?;
            if body.get("id").as_str() != Some(chat) || !body.get("message").is_arr() { return None; }
            let c = chars.iter_mut().find(|c| c.get("chaId").as_str() == Some(cha))?;
            if let Some(at) = delta.interactions.get(cha) {
                c.set("lastInteraction", Value::Num(*at));
                let entity = values.get_mut(&format!("char:{cha}"))?;
                entity.obj_mut()?.get_mut("body")?.set("lastInteraction", Value::Num(*at));
            }
            let rooms = c.obj_mut()?.get_mut("chats")?.arr_mut()?;
            let outline = rooms.iter_mut().find(|v| v.get("id").as_str() == Some(chat))?;
            if !row.outline.ptr_eq(outline) { return None; }
            row.outline = doc_rows::view_chat(&body);
            row.entity_hash = entity_hash(&id, &body);
            if delta.rooms.len() == 1 {
                *self.recent.lock_or_recover() = RecentRoom::new(&id, row, &body, bytes.len());
            }
            *outline = row.outline.clone();
            *values.get_mut(&id)? = row.outline.clone();
            hashes.push((id, row.entity_hash.clone()));
        }
        self.generation = ctx.doc.generation();
        self.fingerprint = ctx.doc.fingerprint().ok()??;
        Some(hashes)
    }

    fn valid(&self, entities: &Entities) -> bool {
        self.rows.iter().all(|(id, row)| entities.get(id).is_some_and(|v| row.outline.ptr_eq(v)))
    }

    pub(super) fn supports(&self, purpose: &ReadPurpose<'_>, edits: &mut RoomEdits) -> bool {
        if !can_project(purpose) { return false; }
        if let ReadPurpose::Apply(change) = purpose {
            if let Some(stubs) = self.view.get(local_data::STUBS).as_arr().filter(|s| !s.is_empty()) {
                let archived: HashSet<_> = stubs.iter().filter_map(|s| s.get("chaId").as_str()).collect();
                if change.upserts.keys().chain(&change.removes).any(|id| {
                    let Some((kind, rest)) = id.split_once(':') else { return true };
                    matches!(kind, "char" | "chats" | "chat") && archived.contains(rest.split(':').next().unwrap_or(""))
                }) { return false; }
            }
            edits.replacements.extend(change.upserts.keys().filter(|id| id.starts_with("chat:")).cloned());
            edits.removals.extend(change.removes.iter().filter(|id| id.starts_with("chat:")).cloned());
        }
        true
    }

    pub(super) fn hydrate(&self, ctx: &DbCtx, entities: &mut Entities, ids: &[String]) -> Result<(), String> {
        let mut recent = self.recent.lock_or_recover().take();
        for id in ids {
            if let Some(row) = self.rows.get(id) {
                let bytes = self.source.verified_bytes(&ctx.kv.lock(), &row.key).map_err(|e| e.to_string())?;
                if let Some(hit) = recent.take().filter(|r| r.id == *id && r.entity_hash == row.entity_hash && r.at.elapsed() < Duration::from_secs(5)) {
                    entities.insert(id.clone(), hit.body);
                    continue;
                }
                let body = RowSource::decode(&row.key, &bytes, true).map_err(|e| e.to_string())?;
                if entity_hash(id, &body) != row.entity_hash {
                    // Repair a corrupt local digest cache on the next pass.
                    let _ = ctx.kv.del(HASHES);
                    return Err("chat row changed during sync".into());
                }
                if ids.len() == 1 {
                    *self.recent.lock_or_recover() = RecentRoom::new(id, row, &body, bytes.len());
                }
                entities.insert(id.clone(), body);
            }
        }
        Ok(())
    }

    pub(super) fn chat_patch(&self, ctx: &DbCtx, change: &Change, own: &str) -> Result<Option<doc_rows::ChatPatch>, String> {
        if self.generation != ctx.doc.generation() || !change.removes.is_empty() || change.upserts.len() > 64 {
            return Ok(None);
        }
        let mut edits = Vec::with_capacity(change.upserts.len());
        let mut touched = HashSet::new();
        for (id, upsert) in &change.upserts {
            // Other devices' resume pointers live in a separate metadata row.
            // The host publishes these in the same transaction as the rooms.
            if id.strip_prefix("device:").is_some_and(|peer| !peer.is_empty() && peer != own) { continue; }
            if id == "root:statics" { continue; }
            let Some((cha, chat)) = id.strip_prefix("chat:").and_then(|s| s.split_once(':')) else { return Ok(None) };
            if !self.rows.contains_key(id) || cha.is_empty() || chat.contains(':') { return Ok(None); }
            touched.insert(cha);
            edits.push(doc_rows::RoomEdit {
                cha: cha.to_owned(), chat: chat.to_owned(), body: upsert.v.clone(), last_interaction: change.last_interaction.get(cha).copied(),
            });
        }
        if edits.is_empty() || change.last_interaction.keys().any(|id| !touched.contains(id.as_str())) { return Ok(None); }
        let Some(mut patch) = doc_rows::ChatPatch::prepare(&ctx.kv, &self.source, edits).map_err(|e| e.to_string())? else {
            return Ok(None);
        };
        if let Some(stats) = change.upserts.get("root:statics") {
            if !patch.include_counters(&ctx.kv, &self.source, &stats.v).map_err(|e| e.to_string())? { return Ok(None); }
        }
        Ok(Some(patch))
    }

    pub(super) fn prepare(&self, gen: u64, db: &Value, edits: &RoomEdits) -> Result<PreparedDoc, String> {
        if gen != self.generation { return Err("document changed during sync".into()); }
        let mut seen = HashSet::new();
        let mut retain = HashSet::new();
        for c in db.get("characters").as_arr().into_iter().flatten() {
            let cha = c.get("chaId").as_str().ok_or("missing character id")?;
            for v in c.get("chats").as_arr().into_iter().flatten() {
                let id = format!("chat:{cha}:{}", v.get("id").as_str().ok_or("missing chat id")?);
                if let Some(row) = self.rows.get(&id).filter(|r| r.outline.ptr_eq(v)) {
                    retain.insert(row.key.as_str());
                } else if !edits.replacements.contains(&id) || !complete_room(v) {
                    return Err("unverified chat replacement during sync".into());
                }
                if !seen.insert(id) { return Err("duplicate chat during sync".into()); }
            }
        }
        if self.rows.keys().any(|id| !seen.contains(id) && !edits.removals.contains(id))
            || edits.replacements.iter().any(|id| !seen.contains(id))
            || edits.removals.iter().any(|id| seen.contains(id)) {
            return Err("chat membership changed during sync".into());
        }
        let split = doc_rows::split(db, &|key| !retain.contains(key));
        if split.rows.iter().filter(|(_, enc)| enc.is_none()).count() != retain.len() {
            return Err("could not retain all untouched chat rows".into());
        }
        Ok(PreparedDoc::from_split(split))
    }
}

impl ServerHost<'_> {
    pub(super) fn entities_for(&mut self, purpose: ReadPurpose<'_>) -> Result<Entities, String> {
        self.projected = None;
        self.edits = RoomEdits::default();
        if self.ctx.doc.kind() == DocKind::Rows(doc_rows::FORMAT) && !self.ctx.doc.verifies_writes() && can_project(&purpose) {
            self.ctx.refuse_if_locked().map_err(|e| e.message)?;
            self.ctx.flush_pending(self.st).map_err(|e| e.message)?;
            self.ctx.migrate_remote_blocks(self.st).map_err(|e| e.message)?;
            if let Some(fp) = self.ctx.doc.fingerprint().map_err(|e| e.to_string())? {
                let old = self.sync.cache.lock_or_reset().projected.clone();
                let projected = match old.clone().filter(|p| p.generation == self.ctx.doc.generation() && p.fingerprint == fp) {
                    Some(p) => Some(p),
                    None => {
                        let next = Projection::make(self.ctx, fp, old.as_deref())?.map(Arc::new);
                        self.sync.cache.lock_or_reset().projected = next.clone();
                        next
                    }
                };
                if let Some(p) = projected {
                    if p.supports(&purpose, &mut self.edits) {
                        self.projected = Some(p.clone());
                        let mut entities = decompose(&self.read_full_db()?);
                        if p.valid(&entities) {
                            if let ReadPurpose::Values(ids) = purpose {
                                if let Err(e) = p.hydrate(self.ctx, &mut entities, ids) {
                                    self.sync.cache.lock_or_reset().projected = None;
                                    return Err(e);
                                }
                            }
                            let mut cache = self.sync.cache.lock_or_reset();
                            if cache.db.take().is_some() {
                                cache.fingerprint = None;
                                cache.hashes.retain(|id, _| !id.starts_with("chat:"));
                            }
                            return Ok(entities);
                        }
                        self.projected = None;
                    }
                }
            }
        }
        Ok(decompose(&self.read_full_db()?))
    }
}
