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

impl Sync {
    pub(super) fn save_agreement(&self, peer: &str, base: Arc<Base>) -> Result<(), String> {
        let bytes = base_bytes(&base);
        let _guard = self.meta_lock.lock_or_recover();
        let before = self.revisions()?.bases;
        self.kv().set(&format!("sync/meta/base/{peer}"), &bytes).map_err(|e| e.to_string())?;
        let after = self.revisions()?.bases;
        if before.followed_by(after) {
            self.cache.lock_or_reset().base = Some((peer.to_string(), after, base));
        }
        Ok(())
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
        let entries = v.as_obj().ok_or("invalid sync base")?;
        let mut base = Base::with_capacity(entries.len());
        for (id, hash) in entries.iter() {
            base.insert(id.to_string(), hash.as_str().ok_or("invalid sync base hash")?.to_owned());
        }
        let base = Arc::new(base);
        self.cache.lock_or_reset().base = Some((peer.to_string(), current, base.clone()));
        Ok(Some(base))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::index::{index_to_stored_value, Entry};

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
