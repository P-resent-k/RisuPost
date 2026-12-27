//! Opt-in protocol-6 extension. A full index is always valid; a delta is
//! meaningful only for the exact previously issued cursor. A revision alone
//! is not a cursor: it omits tombstones, timestamps and lastInteraction.
//! Issued frames contain no chat bodies and disappear with the idle cache.
use super::*;
use crate::sync::index::Entry;

pub(super) const HEADER: &str = "x-risu-index-since";
const PEERS: usize = 4;

#[derive(Clone)]
pub(super) struct Frame {
    pub cursor: String,
    pub entries: Arc<Index>,
    pub rev: String,
    pub sizes: Arc<HashMap<String, usize>>,
}

impl Frame {
    fn new(index: &IndexResult) -> Self {
        Self { cursor: uuid::Uuid::new_v4().to_string(), entries: index.entries.clone(), rev: index.rev.clone(), sizes: Arc::default() }
    }

    pub fn matches(&self, base: &Base) -> bool {
        let mut count = 0;
        for (id, entry) in self.entries.iter() {
            if let Some(hash) = &entry.h {
                if base.get(id) != Some(hash) {
                    return false;
                }
                count += 1;
            }
        }
        base.len() == count
    }

    pub fn base(&self) -> Base {
        self.entries.iter().filter_map(|(id, e)| Some((id.clone(), e.h.clone()?))).collect()
    }
}

#[derive(Default)]
pub(super) struct Exchange {
    issued: IndexMap<String, Frame>,
    pub received: IndexMap<String, Frame>,
}

fn put(map: &mut IndexMap<String, Frame>, id: &str, frame: Frame) {
    map.shift_remove(id);
    if map.len() >= PEERS {
        map.shift_remove_index(0);
    }
    map.insert(id.to_owned(), frame);
}

impl Exchange {
    pub fn receive(&mut self, peer: &str, frame: Option<Frame>) {
        if let Some(next) = frame {
            put(&mut self.received, peer, next);
        } else {
            self.received.shift_remove(peer);
        }
    }

    pub fn forget(&mut self, peer: &str) {
        self.issued.shift_remove(peer);
        self.received.shift_remove(peer);
    }

    pub fn issue(&mut self, peer: &str, since: &str, index: &IndexResult) -> (Option<Frame>, Frame) {
        let previous = self.issued.get(peer).filter(|f| f.cursor == since).cloned();
        let current = match previous.as_ref() {
            Some(old) if Arc::ptr_eq(&old.entries, &index.entries) => old.clone(),
            _ => Frame::new(index),
        };
        put(&mut self.issued, peer, current.clone());
        (previous, current)
    }

    pub fn confirmed(&self, peer: &str, body: &Value) -> Option<Frame> {
        let frame = self.issued.get(peer)?;
        (body.get("cursor").as_str()? == frame.cursor && body.get("rev").as_str()? == frame.rev).then(|| frame.clone())
    }
}

// Replacing existing slots, removing missing ones and appending new slots
// must preserve the sender's iteration order (also used for conflict copies).
// Send a full index for an interleaved insertion or a reorder.
fn patchable(old: &Index, new: &Index) -> bool {
    let mut kept = old.keys().filter(|id| new.contains_key(*id));
    for id in new.keys() {
        match kept.next() {
            Some(previous) if id != previous => return false,
            None => break,
            _ => {}
        }
    }
    true
}

fn entry_value(id: &str, e: &Entry, projection: Option<&projected::Projection>) -> Value {
    let mut v = e.to_value();
    if let Some(size) = projection.and_then(|p| p.size(id)) {
        v.set("bytes", Value::Num(size as f64));
    }
    v
}

pub(super) fn encode(index: &IndexResult, frames: Option<(Option<Frame>, Frame)>, projection: Option<&projected::Projection>) -> Value {
    let mut body = jsobj! {
        "deviceId" => index.device_id.as_str(), "rev" => index.rev.as_str(),
        "snapshot" => index.snapshot.as_deref().map(Value::from).unwrap_or(Value::Null)
    };
    let Some((previous, current)) = frames else {
        body.set("entries", index_to_value(&index.entries));
        return body;
    };
    body.set("cursor", Value::from(current.cursor));
    body.set("count", Value::Num(index.entries.len() as f64));
    let same_order = previous.as_ref().is_some_and(|old| {
        Arc::ptr_eq(&old.entries, &index.entries) || (old.entries.len() == index.entries.len() && old.entries.keys().eq(index.entries.keys()))
    });
    if let Some(old) = previous.filter(|old| same_order || patchable(&old.entries, &index.entries)) {
        let mut changed = Obj::new();
        let mut removed = Vec::new();
        if same_order && !Arc::ptr_eq(&old.entries, &index.entries) {
            for ((id, entry), previous) in index.entries.iter().zip(old.entries.values()) {
                if previous != entry {
                    changed.push_new(id.as_str().into(), entry_value(id, entry, projection));
                }
            }
        } else if !same_order {
            for (id, entry) in index.entries.iter() {
                if old.entries.get(id) != Some(entry) {
                    changed.push_new(id.as_str().into(), entry_value(id, entry, projection));
                }
            }
            removed.extend(old.entries.keys().filter(|id| !index.entries.contains_key(*id)).map(|id| Value::from(id.as_str())));
        }
        body.set("from", Value::from(old.cursor));
        body.set("changes", Value::from(changed));
        body.set("removed", Value::from(removed));
    } else {
        let mut entries = Obj::with_capacity(index.entries.len());
        for (id, entry) in index.entries.iter() {
            entries.push_new(id.as_str().into(), entry_value(id, entry, projection));
        }
        body.set("entries", Value::from(entries));
    }
    body
}

pub(super) fn decode(v: &Value, expected_peer: Option<&str>, previous: Option<Frame>) -> Result<(IndexResult, Option<Frame>), String> {
    if !v.as_obj().is_some_and(|obj| !obj.has_duplicate_keys()) {
        return Err("invalid peer index envelope".into());
    }
    let device_id = v.get("deviceId").as_str().filter(|s| !s.is_empty()).ok_or("missing peer id")?;
    if expected_peer.is_some_and(|id| id != device_id) {
        return Err("unexpected sync peer".into());
    }
    let rev = v.get("rev").as_str().ok_or("missing peer revision")?;
    let cursor = v.get("cursor").as_str().filter(|s| uuid::Uuid::parse_str(s).is_ok());
    let delta = v.has("from");
    if v.has("cursor") && cursor.is_none() || !delta && (v.has("changes") || v.has("removed")) {
        return Err("invalid peer index envelope".into());
    }
    let (mut entries, mut sizes, rows) = if delta {
        let old = previous.filter(|f| Some(f.cursor.as_str()) == v.get("from").as_str()).ok_or("unknown index cursor")?;
        if cursor.is_none() || v.has("entries") {
            return Err("invalid index delta".into());
        }
        let rows = v.get("changes").as_obj().ok_or("missing changes")?;
        let removed = v.get("removed").as_arr().ok_or("missing removals")?;
        let mut entries = old.entries;
        let mut sizes = old.sizes;
        if !removed.is_empty() {
            let keys = removed.iter().map(|v| v.as_str().ok_or("invalid removal")).collect::<Result<HashSet<_>, _>>()?;
            if keys.len() != removed.len() || keys.iter().any(|k| !entries.contains_key(*k)) {
                return Err("unknown removal".into());
            }
            if rows.iter().any(|(id, _)| keys.contains(id.as_str())) {
                return Err("index row both removed and updated".into());
            }
            Arc::make_mut(&mut entries).retain(|id, _| !keys.contains(id.as_str()));
            Arc::make_mut(&mut sizes).retain(|id, _| !keys.contains(id.as_str()));
        }
        (entries, sizes, rows)
    } else {
        let rows = v.get("entries").as_obj().ok_or("missing peer index")?;
        (Arc::new(Index::with_capacity(rows.len())), Arc::new(HashMap::new()), rows)
    };
    let mut seen = HashSet::with_capacity(rows.len());
    for (id, value) in rows.iter() {
        // The content revision omits tombstones and timestamps. They still
        // participate in conflict resolution and must not be guessed.
        if id.is_empty()
            || !seen.insert(id.as_str())
            || !value.as_obj().is_some_and(|obj| !obj.has_duplicate_keys())
            || !(matches!(value.get("h"), Value::Null) || value.get("h").as_str().is_some_and(|s| !s.is_empty()))
            || ["t", "m", "l"].iter().any(|k| !value.get(k).is_nullish() && !value.get(k).as_f64().is_some_and(f64::is_finite))
            || (!value.get("f").is_nullish() && value.get("f").as_str().is_none())
        {
            return Err("invalid peer index entry".into());
        }
        let mut entry = Entry::from_value(value)?;
        entry.k = None;
        if let Some(n) = value.get("bytes").as_f64().filter(|n| {
            n.fract() == 0.0
                && *n > 0.0
                && *n < usize::MAX as f64
                && (id.starts_with("chat:") || id.starts_with("char:") || id.starts_with("chats:"))
        }) {
            if sizes.get(id.as_str()) != Some(&(n as usize)) {
                Arc::make_mut(&mut sizes).insert(id.to_string(), n as usize);
            }
        } else if sizes.contains_key(id.as_str()) {
            Arc::make_mut(&mut sizes).remove(id.as_str());
        }
        Arc::make_mut(&mut entries).insert(id.to_string(), entry);
    }
    if cursor.is_some() && v.get("count").as_f64() != Some(entries.len() as f64) {
        return Err("incomplete peer index".into());
    }
    if store::rev_of(&entries) != rev {
        return Err("peer index revision mismatch".into());
    }
    let index = IndexResult {
        snapshot: v.get("snapshot").as_str().map(str::to_owned),
        device_id: device_id.to_owned(),
        rev: rev.to_owned(),
        entries: entries.clone(),
    };
    Ok((index, cursor.map(|c| Frame { cursor: c.to_owned(), entries, rev: rev.to_owned(), sizes })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn index(entries: Index) -> IndexResult {
        IndexResult { device_id: "server".to_owned(), snapshot: Some("v1".to_owned()), rev: store::rev_of(&entries), entries: Arc::new(entries) }
    }

    fn initial() -> IndexResult {
        index((0..100).map(|i| (format!("chat:c:{i}"), Entry { h: Some(format!("h{i}")), t: Some(100.0), ..Entry::default() })).collect())
    }

    fn request(exchange: &mut Exchange, since: &str, ix: &IndexResult) -> Value {
        encode(ix, Some(exchange.issue("client", since, ix)), None)
    }

    #[test]
    fn incremental_roundtrip_preserves_metadata_tombstones_and_order() {
        let mut ex = Exchange::default();
        let first = initial();
        let body = request(&mut ex, "full", &first);
        let (_, prev) = decode(&body, Some("server"), None).unwrap();
        let mut entries = (*first.entries).clone();
        entries["chat:c:1"].m = Some(200.0);
        entries["chat:c:2"].l = Some(201.0);
        entries["chat:c:3"].h = None;
        entries.shift_remove("chat:c:5");
        entries.insert("chat:c:100".into(), Entry { h: Some("added".into()), ..Entry::default() });
        let second = index(entries);
        let patch = request(&mut ex, body.get("cursor").as_str().unwrap(), &second);
        assert!(!patch.has("entries"));
        assert_eq!(patch.get("changes").as_obj().unwrap().len(), 4);
        assert_eq!(patch.get("removed").as_arr().unwrap().len(), 1);
        let (out, new) = decode(&patch, Some("server"), prev).unwrap();
        assert_eq!(out.entries, second.entries);
        assert!(out.entries.keys().eq(second.entries.keys()));
        let new = new.unwrap();
        assert!(new.matches(&new.base()));
        let mut reordered = (*second.entries).clone();
        reordered.swap_indices(1, 2);
        let full = request(&mut ex, &new.cursor, &index(reordered));
        assert!(full.has("entries"));
        assert!(!full.has("changes"));
    }

    #[test]
    fn reject_wrong_device_missing_index_bad_cursor_and_truncated_patch() {
        let mut ex = Exchange::default();
        let first = initial();
        let body = request(&mut ex, "full", &first);
        let (_, prev) = decode(&body, Some("server"), None).unwrap();
        assert!(decode(&body, Some("elsewhere"), None).is_err());
        assert!(decode(&jsobj! {"deviceId" => "server", "rev" => store::rev_of(&Index::new())}, None, None).is_err());
        let mut entries = (*first.entries).clone();
        entries["chat:c:2"].h = Some("changed".into());
        let mut patch = request(&mut ex, body.get("cursor").as_str().unwrap(), &index(entries));
        assert!(decode(&patch, None, None).is_err());
        patch.set("changes", Value::new_obj());
        assert!(decode(&patch, None, prev).is_err());
        assert!(ex.confirmed("client", &body).is_none());
        assert!(ex.confirmed("another", &patch).is_none());
        assert!(ex.confirmed("client", &patch).is_some());
        ex.forget("client");
        assert!(ex.confirmed("client", &patch).is_none());
        assert!(request(&mut ex, patch.get("cursor").as_str().unwrap(), &first).has("entries"));
    }

    #[test]
    fn reject_ambiguous_updates_even_when_the_content_revision_matches() {
        let mut ex = Exchange::default();
        let first = initial();
        let body = request(&mut ex, "full", &first);
        let (_, prev) = decode(&body, None, None).unwrap();
        let id = "chat:c:1";
        let mut patch = request(&mut ex, body.get("cursor").as_str().unwrap(), &first);
        let correct = first.entries[id].to_value();
        let set_change = |patch: &mut Value, entry: Value| {
            let mut map = Obj::new();
            map.insert(id, entry);
            patch.set("changes", Value::from(map));
        };
        set_change(&mut patch, correct.clone());
        assert!(decode(&patch, None, prev.clone()).is_ok());
        patch.set("removed", Value::from(vec![Value::from(id)]));
        assert!(decode(&patch, None, prev.clone()).is_err());
        patch.set("removed", Value::new_arr());
        let mut row = correct.clone();
        row.set("m", Value::Num(f64::NAN));
        set_change(&mut patch, row);
        assert!(decode(&patch, None, prev.clone()).is_err());
        let mut duplicate = correct.as_obj().unwrap().clone();
        duplicate.push_new("h".into(), Value::Null);
        set_change(&mut patch, Value::from(duplicate));
        assert!(decode(&patch, None, prev).is_err());
        let mut full = body;
        full.set("cursor", "bad cursor".into());
        assert!(decode(&full, None, None).is_err());
    }

    #[test]
    fn legacy_response_contains_a_standalone_full_index() {
        let first = initial();
        let body = encode(&first, None, None);
        assert!(!body.has("cursor"));
        let (out, prev) = decode(&body, None, None).unwrap();
        assert_eq!(out.entries, first.entries);
        assert!(prev.is_none());
    }
}
