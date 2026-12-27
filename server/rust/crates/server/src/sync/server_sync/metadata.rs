//! Protocol-6 metadata, serialized directly from the ordered maps. Retain
//! the same JSON shape and JS number format so older builds can reopen it.
use super::*;
use crate::jsjson::write_str;

fn nullable(out: &mut Vec<u8>, v: Option<&str>) {
    match v {
        Some(s) => write_str(out, s),
        None => out.extend_from_slice(b"null"),
    }
}

fn number(out: &mut Vec<u8>, key: &[u8], v: Option<f64>) {
    if let Some(n) = v.filter(|n| n.is_finite()) {
        out.extend_from_slice(key);
        out.extend_from_slice(ryu_js::Buffer::new().format(n).as_bytes());
    }
}

pub(super) fn index_bytes(entries: &Index) -> Vec<u8> {
    index_with_private(entries, None)
}

pub(super) fn index_with_private(entries: &Index, private: Option<&IndexMap<String, String>>) -> Vec<u8> {
    let mut out = Vec::with_capacity(entries.len() * 92 + 2);
    out.push(b'{');
    for (i, (id, e)) in entries.iter().enumerate() {
        if i > 0 {
            out.push(b',');
        }
        write_str(&mut out, id);
        out.extend_from_slice(br#":{"h":"#);
        nullable(&mut out, e.h.as_deref());
        number(&mut out, br#","t":"#, e.t);
        if let Some(field) = &e.f {
            out.extend_from_slice(br#","f":"#);
            nullable(&mut out, field.as_deref());
        }
        if let Some(k) = e.k.as_ref().or_else(|| if id.starts_with("char:") { private?.get(id) } else { None }) {
            out.extend_from_slice(br#","k":"#);
            write_str(&mut out, k);
        }
        number(&mut out, br#","m":"#, e.m);
        number(&mut out, br#","l":"#, e.l);
        out.push(b'}');
    }
    out.push(b'}');
    out
}

fn base_bytes(base: &Base) -> Vec<u8> {
    let mut out = Vec::with_capacity(base.len() * 56 + 2);
    out.push(b'{');
    for (i, (id, hash)) in base.iter().enumerate() {
        if i > 0 {
            out.push(b',');
        }
        write_str(&mut out, id);
        out.push(b':');
        write_str(&mut out, hash);
    }
    out.push(b'}');
    out
}

pub(super) fn parse_base(v: &Value) -> Result<Arc<Base>, String> {
    let entries = v.as_obj().ok_or("invalid sync base")?;
    if entries.has_duplicate_keys() { return Err("duplicate sync base key".into()); }
    let mut base = Base::with_capacity(entries.len());
    for (id, hash) in entries.iter() {
        base.insert(id.to_string(), hash.as_str().ok_or("invalid sync base hash")?.to_owned());
    }
    Ok(Arc::new(base))
}

// Protocol 6 peers without snapshots keep their original request shape.
pub(super) fn base_condition(check: &session::BaseCheck) -> Value {
    let Some(snapshot) = &check.snapshot else { return Value::Undefined };
    jsobj! {"previous" => check.previous.as_deref().map(Value::from).unwrap_or(Value::Null), "snapshot" => snapshot.as_str()}
}

pub(super) fn read_condition(body: &Value) -> Result<Option<session::BaseCheck>, ()> {
    let condition = body.get("condition");
    if matches!(condition, Value::Undefined) { return Ok(None); }
    if condition.as_obj().ok_or(())?.has_duplicate_keys() { return Err(()); }
    let snapshot = condition.get("snapshot").as_str().filter(|s| !s.is_empty() && s.len() <= 1024).ok_or(())?;
    let previous = match condition.get("previous") {
        Value::Null => None,
        value => Some(value.as_str().filter(|s| s.len() == 27 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')).ok_or(())?.to_owned()),
    };
    Ok(Some(session::BaseCheck { previous, snapshot: Some(snapshot.to_owned()) }))
}

impl Sync {
    pub(super) fn save_agreement(&self, peer: &str, base: Arc<Base>, check: Option<session::BaseCheck>) -> Result<bool, String> {
        let before = self.revisions()?;
        let current = self.load_agreement(peer)?;
        if current.as_deref() == Some(base.as_ref()) {
            return Ok(self.revisions()?.bases == before.bases);
        }
        let changed = check.as_ref().is_some_and(|g| g.previous != current.as_deref().map(session::base_digest));
        if changed {
            // The other side may be one receipt behind after a disconnect.
            // Only a fresh view of this device can supersede an unexpected
            // agreement. Independent media writes do not invalidate that view.
            let prefix = format!("{}|{}:", self.data_at(before), before.pointers);
            if !check.as_ref().and_then(|g| g.snapshot.as_deref()).is_some_and(|s| s.starts_with(&prefix)) {
                return Ok(false);
            }
        }
        let bytes = base_bytes(&base);
        let key = format!("sync/meta/base/{peer}");
        // Keep sorting, hashing and encoding outside the peer/settings lock.
        // The write transaction rechecks the revision we actually read.
        let _guard = self.meta_lock.lock_or_recover();
        let saved = (|| -> rusqlite::Result<Option<revisions::Revision>> {
            let mut conn = self.kv().lock();
            let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let live = revisions::Revisions::read(&tx)?;
            if before.bases != live.bases || (changed && (live.data != before.data || live.pointers != before.pointers)) {
                return Ok(None);
            }
            tx.prepare_cached("INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at")?
                .execute(rusqlite::params![key, bytes, crate::auth::now_ms() as i64])?;
            let after = revisions::Revisions::read(&tx)?.bases;
            tx.commit()?;
            Ok(Some(after))
        })().map_err(|e| e.to_string())?;
        let Some(after) = saved else { return Ok(false) };
        if before.bases.followed_by(after) {
            self.cache.lock_or_reset().base = Some((peer.to_string(), after, base));
        }
        Ok(true)
    }

    pub(super) fn load_agreement(&self, peer: &str) -> Result<Option<Arc<Base>>, String> {
        let current = self.revisions()?.bases;
        {
            let c = self.cache.lock_or_reset();
            if let Some((id, at, base)) = &c.base {
                if id == peer && *at == current {
                    return Ok(Some(base.clone()));
                }
            }
        }
        let Some(bytes) = self.kv().get(&format!("sync/meta/base/{peer}")).map_err(|e| e.to_string())? else { return Ok(None) };
        let v = crate::jsjson::parse(&bytes).map_err(|e| format!("cannot decode sync base: {e}"))?;
        if v.is_nullish() {
            return Ok(None);
        }
        let base = parse_base(&v)?;
        self.cache.lock_or_reset().base = Some((peer.to_string(), current, base.clone()));
        Ok(Some(base))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::index::{index_to_stored_value, Entry};

    fn sample_base(h: &str) -> Arc<Base> {
        Arc::new(Base::from([("root:temperature".into(), h.to_owned())]))
    }

    #[test]
    fn base_conditions_are_optional_for_legacy_peers_but_checked_when_present() {
        let old = jsobj! {"base" => store::base_to_value(&sample_base("a"))};
        let mut legacy = old.clone();
        legacy.set("condition", base_condition(&session::BaseCheck { previous: None, snapshot: None }));
        assert_eq!(crate::jsjson::to_vec(&old), crate::jsjson::to_vec(&legacy));
        assert!(read_condition(&old).unwrap().is_none());
        assert_eq!(parse_base(old.get("base")).unwrap(), sample_base("a"));
        assert!(parse_base(&jsobj! {"key" => Value::Null}).is_err());
        assert!(read_condition(&jsobj! {"condition" => Value::Null}).is_err());
        assert!(read_condition(&jsobj! {"condition" => jsobj! {"snapshot" => "bad"}}).is_err());
        for previous in [None, Some(session::base_digest(&sample_base("b")))] {
            let check = session::BaseCheck { previous, snapshot: Some("db|2:media".into()) };
            let body = jsobj! {"condition" => base_condition(&check)};
            let roundtrip = read_condition(&body).unwrap().unwrap();
            assert_eq!(roundtrip.previous, check.previous);
            assert_eq!(roundtrip.snapshot, check.snapshot);
        }
    }

    #[tokio::test]
    async fn a_late_receipt_cannot_rewind_an_agreement_after_an_intervening_edit() {
        let (sync, dir) = super::super::host::prewarm_tests::make_sync_for_platform("android");
        let first = sample_base("a");
        let next = sample_base("b");
        let expected = |snapshot: String| Some(session::BaseCheck {
            previous: Some(session::base_digest(&first)), snapshot: Some(snapshot),
        });
        let store = |base, check| sync.save_agreement("other", base, check).unwrap();
        assert!(store(first.clone(), None));
        let old = sync.sync_version();
        sync.kv().set("plugin-storage/test", b"changed").unwrap();
        assert!(store(next.clone(), expected(sync.sync_version())));
        let revision = sync.revisions().unwrap().bases;
        assert!(!store(sample_base("late"), expected(old.clone())));
        assert!(store(next.clone(), expected(old)));
        assert_eq!(sync.load_agreement("other").unwrap(), Some(next));
        assert_eq!(sync.revisions().unwrap().bases, revision);
        let current = sync.sync_version();
        sync.kv().set("assets/image", b"payload").unwrap();
        assert!(store(sample_base("c"), expected(current)));
        let old = sync.sync_version();
        sync.kv().set("sync/meta/devices", b"{}").unwrap();
        assert!(!store(first.clone(), expected(old)));
        assert_eq!(sync.load_agreement("other").unwrap(), Some(sample_base("c")));
        drop(sync);
        assert_eq!(dir.parent(), Some(std::env::temp_dir().as_path()));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn typed_metadata_matches_the_protocol_6_json() {
        let mut entries = Index::new();
        entries.insert(
            "char:한글\n😀".into(),
            Entry { h: Some("a\\b".into()), t: Some(123.0), f: Some(None), m: Some(0.25), k: Some("c\"d".into()), l: Some(1777718271812.0) },
        );
        entries.insert("chat:a:b".into(), Entry { t: Some(42.0), ..Entry::default() });
        entries.insert("list:characters".into(), Entry { f: Some(Some("chaId".into())), ..Entry::default() });
        let base = Base::from([("char:한글\n😀".into(), "a\\b".into()), ("list:characters".into(), "test".into())]);
        assert_eq!(index_bytes(&entries), crate::jsjson::to_vec(&index_to_stored_value(&entries)));
        assert_eq!(base_bytes(&base), crate::jsjson::to_vec(&store::base_to_value(&base)));
    }
}
