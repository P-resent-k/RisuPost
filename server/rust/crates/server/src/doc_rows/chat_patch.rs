//! Shared by a deferred local chat save and a peer apply. Only edits to
//! already split, uniquely identified rooms qualify. There is no deletion,
//! reordering or structural change here. A message counter, when present,
//! is committed in the very same transaction as the reply.
use super::*;

pub(crate) struct RoomEdit {
    pub cha: String,
    pub chat: String,
    pub body: Value,
    pub last_interaction: Option<f64>,
}

struct Replacement {
    key: String,
    expected: String,
    hash: String,
    data: Bytes,
}

/// A receipt for one successful, non-structural edit. Contains no messages.
/// It is usable only against the exact preceding document and row hashes.
pub(crate) struct RoomDelta {
    pub generation: u64,
    pub rooms: Vec<(String, String)>,
    pub interactions: HashMap<String, f64>,
    pub counters: Option<Value>,
    changes: Vec<(String, String, String, usize)>,
}

impl RoomDelta {
    pub fn advance(&self, source: &mut RowSource) -> bool {
        advance_rows(source, self.changes.iter().map(|(key, expected, hash, size)| (key, expected, hash, *size)))
    }
}

fn advance_rows<'a>(source: &mut RowSource, rows: impl Iterator<Item = (&'a String, &'a String, &'a String, usize)> + Clone) -> bool {
    if rows.clone().any(|(key, expected, _, _)| source.hash(key) != Some(expected.as_str())) {
        return false;
    }
    for (key, _, next, len) in rows {
        let (hash, size) = source.map.get_mut(key).expect("checked row key");
        source.size = source.size.saturating_sub(*size as u64).saturating_add(len as u64);
        hash.clone_from(next);
        *size = len;
    }
    true
}

#[derive(Default)]
pub struct ChatPatch {
    rows: Vec<Replacement>,
    pub(crate) outlines: Vec<(String, String, Value)>,
    pub(crate) interactions: HashMap<String, f64>,
    pub(crate) counters: Option<Value>,
}

impl ChatPatch {
    fn add(&mut self, key: String, expected: &str, value: &Value) {
        let data = pack_b(value);
        self.rows.push(Replacement { key, expected: expected.to_owned(), hash: sha_hex(&data), data });
    }

    /// Refuse to cross an inline, ambiguous or missing slot. A character
    /// holds only its room outlines, so we need not read any old messages.
    pub(crate) fn prepare(kv: &Kv, src: &RowSource, edits: Vec<RoomEdit>) -> KvResult<Option<Self>> {
        if edits.is_empty() {
            return Ok(None);
        }
        let mut grouped: HashMap<String, Vec<RoomEdit>> = HashMap::new();
        for edit in edits {
            if chat_row_id(&edit.body) != Some(edit.chat.as_str()) || edit.body.get("_stub").truthy() || edit.body.get("_placeholder").truthy() {
                return Ok(None);
            }
            grouped.entry(edit.cha.clone()).or_default().push(edit);
        }
        let mut patch = Self::default();
        for (cha, changes) in grouped {
            let key = row_key(&RowId::Character(cha.clone()));
            let Some(expected) = src.hash(&key) else { return Ok(None) };
            let mut row = src.read_unlocked(kv, &key, false)?;
            let mut character = row.at(1).clone();
            if row.at(0).as_f64() != Some(LAYOUT) || character.get("chaId").as_str() != Some(cha.as_str()) || plain_obj(&character).is_none() {
                return Ok(None);
            }
            let (Some(slots), Some(outlines)) = (row.at(2).as_arr(), character.get("chats").as_arr()) else { return Ok(None) };
            if slots.len() != outlines.len() {
                return Ok(None);
            }
            let mut positions = HashMap::with_capacity(slots.len());
            for (i, slot) in slots.iter().enumerate() {
                let Some(id) = slot.as_str() else { return Ok(None) };
                if outlines[i].get("id").as_str() != Some(id) || positions.insert(id, i).is_some() {
                    return Ok(None);
                }
            }
            let mut rooms = outlines.clone();
            for RoomEdit { chat, body, last_interaction, .. } in changes {
                let Some(i) = positions.remove(chat.as_str()) else { return Ok(None) };
                let room = row_key(&RowId::Chat(cha.clone(), chat.clone()));
                let Some(hash) = src.hash(&room) else { return Ok(None) };
                patch.add(room, hash, &body);
                let outline = view_chat(&body);
                rooms[i] = outline.clone();
                patch.outlines.push((cha.clone(), chat, outline));
                if let Some(at) = last_interaction.filter(|t| t.is_finite()) {
                    let before = character.get("lastInteraction").as_f64().filter(|t| t.is_finite());
                    if before.is_none_or(|t| at > t) {
                        character.set("lastInteraction", Value::Num(at));
                        patch.interactions.insert(cha.clone(), at);
                    }
                }
            }
            character.set("chats", Value::from(rooms));
            row.arr_mut().expect("checked row layout")[1] = character;
            patch.add(key, expected, &row);
        }
        Ok(Some(patch))
    }

    /// A completed reply also increments statics.messages. Only accept the
    /// two known numeric fields on an existing, unsplit root key. Never
    /// compose the root from a client view (it omits private server data).
    pub(crate) fn include_counters(&mut self, kv: &Kv, src: &RowSource, counters: &Value) -> KvResult<bool> {
        fn valid(v: &Value) -> bool {
            plain_obj(v).is_some_and(|o| o.len() == 2)
                && ["messages", "imports"].iter().all(|k| v.get(k).as_f64()
                    .is_some_and(|n| (0.0..=9007199254740991.0).contains(&n) && n.fract() == 0.0))
        }
        if self.counters.is_some() || !valid(counters) { return Ok(false); }
        let Some(expected) = src.hash(ROOT_ROW) else { return Ok(false) };
        let mut root = src.read_unlocked(kv, ROOT_ROW, false)?;
        let old = root.at(2).get("statics");
        if root.at(0).as_f64() != Some(LAYOUT) || !valid(old)
            || old.get("imports").as_f64() != counters.get("imports").as_f64()
            || !root.at(1).as_arr().is_some_and(|keys| keys.iter().filter(|k| k.as_str() == Some("statics")).count() == 1)
            || !root.at(4).as_arr().is_some_and(|keys| keys.iter().all(|k| k.as_str() != Some("statics"))) {
            return Ok(false);
        }
        root.arr_mut().expect("checked root layout")[2].set("statics", counters.clone());
        self.add(ROOT_ROW.to_owned(), expected, &root);
        self.counters = Some(counters.clone());
        Ok(true)
    }

    /// All replacements, including the character's outline and document
    /// fingerprint, share one transaction. An optimistic miss rolls it back.
    pub(super) fn write_in(&self, c: &Connection, threshold: usize) -> KvResult<()> {
        let mut old = HashSet::new();
        let now = now_ms();
        for r in &self.rows {
            if r.expected == r.hash {
                let matches = c.prepare_cached("SELECT 1 FROM doc_rows WHERE id=? AND hash=?")?.exists(params![r.key, r.expected])?;
                if !matches {
                    return Err(kerr("chat row changed before commit"));
                }
                continue;
            }
            put_blob(c, &r.hash, &r.data, threshold)?;
            let written = c.prepare_cached("UPDATE doc_rows SET hash=?, size=?, updated_at=? WHERE id=? AND hash=?")?.execute(params![
                r.hash,
                r.data.len() as i64,
                now,
                r.key,
                r.expected
            ])?;
            if written != 1 {
                return Err(kerr("chat row changed before commit"));
            }
            old.insert(r.expected.clone());
        }
        gc_hashes(c, &old)?;
        bump_meta(c)
    }

    pub(crate) fn advance(&self, source: &mut RowSource) -> bool {
        advance_rows(source, self.rows.iter().map(|r| (&r.key, &r.expected, &r.hash, r.data.len())))
    }

    pub(crate) fn receipt(&self, generation: u64) -> Option<RoomDelta> {
        if self.outlines.len() > 64 {
            return None;
        }
        Some(RoomDelta {
            generation,
            rooms: self.outlines.iter().map(|(cha, chat, _)| (cha.clone(), chat.clone())).collect(),
            interactions: self.interactions.clone(),
            counters: self.counters.clone(),
            changes: self.rows.iter().map(|r| (r.key.clone(), r.expected.clone(), r.hash.clone(), r.data.len())).collect(),
        })
    }
}
