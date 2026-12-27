//! Port of `server/node/sync/local-data.cjs` + `device-settings.cjs`: data a
//! device keeps outside its database object but syncs like the rest (plugin
//! storage rows, deactivated characters' archive rows) is folded into the
//! database the sync sees and split back out when sync replaces it. Keys
//! that belong to one device (display settings) never travel.

use super::entities::{compose, decompose, hash_value, PLUGIN_STORAGE};
use crate::value::{Obj, Value};
use indexmap::IndexMap;

pub const ARCHIVED: &str = "$syncArchived";
pub const STUBS: &str = "nodeOnlyArchivedCharacters";

/// device-settings.cjs DEVICE_SETTINGS (both devices must use the same list).
pub const DEVICE_SETTINGS: &[&str] = &[
    "language", "theme", "themePresetsId", "colorScheme", "colorSchemeName", "textTheme", "customTextTheme", "font", "customFont",
    "lineHeight", "zoomsize", "iconsize", "textAreaSize", "textAreaTextSize", "sideBarSize", "assetWidth", "animationSpeed",
    "memoryLimitThickness", "settingsCloseButtonSize", "waifuWidth", "waifuWidth2", "nodeOnlyStandardChatWidth", "heightMode",
    "fullScreen", "classicMaxWidth", "betaMobileGUI", "menuSideBar", "useLegacyGUI", "hamburgerButtonBottom",
    "hideLeftBarCollapseButton", "hotkeys", "sendKeyPC", "sendKeyMobile", "sendWithEnter", "playMessage",
    "playMessageOnTranslateEnd", "messageSound", "messageSoundVolume", "translateSound", "translateSoundVolume", "notification",
    "keepSessionAlive",
];

const DERIVED_STUB_FIELDS: &[&str] = &["chaId", "name", "image", "tags", "lastInteraction", "archivedAt", "bytes", "chatCount", "chatIds", "nickname", "creation_date"];
const LOCAL_ONLY_KEYS: &[&str] = &[STUBS, "pluginCustomStorage"];

fn is_derived(k: &str) -> bool {
    DERIVED_STUB_FIELDS.contains(&k)
}

fn pick(v: &Value, keep: impl Fn(&str) -> bool) -> Obj {
    let mut o = Obj::new();
    if let Some(src) = v.as_obj() {
        for (k, x) in src.iter() {
            if keep(k) {
                o.push_new(k.clone(), x.clone());
            }
        }
    }
    o
}

pub fn marker_of(stub: &Value) -> Obj {
    pick(stub, |k| !is_derived(k))
}
pub fn derived_of(stub: &Value) -> Obj {
    pick(stub, is_derived)
}

fn is_archived(c: &Value) -> bool {
    c.is_object_like() && c.get(ARCHIVED).is_object_like()
}

/// canonicalHash: a character the way sync would store it.
pub fn canonical_hash(character: &Value) -> Result<String, String> {
    let mut db = Obj::new();
    db.insert("characters", Value::from(vec![character.clone()]));
    let composed = compose(&decompose(&Value::from(db))).map_err(|e| e.0)?;
    Ok(hash_value(composed.get("characters")))
}

/// Storage behind local-data (server.cjs deps / the in-memory test double).
pub trait LocalStore {
    /// Stored database object, or None when there is none.
    fn read_raw_db(&mut self) -> Result<Option<Value>, String>;
    /// Local-only fields preserved across a sync replace (DEVICE_SETTINGS,
    /// pluginCustomStorage, nodeOnlyArchivedCharacters). Row stores can serve
    /// a lightweight view without decoding untouched chat bodies.
    fn read_local_overlay(&mut self) -> Result<Option<Value>, String> {
        self.read_raw_db()
    }
    /// Replace the database; `plugins` = the full plugin storage set it goes with.
    fn replace_raw_db(&mut self, db: Value, plugins: PluginWrites) -> Result<(), String>;
    fn plugins_read_all(&mut self) -> Result<IndexMap<String, Value>, String>;
    fn archive_read(&mut self, stub: &Value) -> Result<Value, String>;
    /// Stores a new verified row; returns the stub that points at it.
    fn archive_write(&mut self, character: &Value) -> Result<Value, String>;
}

/// Plugin rows to change together with the database.
#[derive(Default)]
pub struct PluginWrites {
    pub remove: Vec<String>,
    pub set: Vec<(String, Value)>,
}

pub fn stubs_of(db: &Value) -> Vec<Value> {
    crate::archive::archived_stubs(db)
}

pub(super) fn stub_usable(s: &Value) -> bool {
    s.get("chaId").as_str().is_some() && crate::archive::is_valid_archived_at(s.get("archivedAt"))
}

/// readFullDb: the database as sync sees it. Also returns this device's language.
pub fn read_full_db(store: &mut dyn LocalStore) -> Result<(Value, Option<String>), String> {
    let db = store.read_raw_db()?.unwrap_or_else(Value::new_obj);
    let language = db.get("language").as_str().map(str::to_string);
    let mut shared = match &db {
        Value::Obj(o) => (**o).clone(),
        _ => Obj::new(),
    };
    for k in LOCAL_ONLY_KEYS.iter().chain(DEVICE_SETTINGS.iter()) {
        shared.remove(k);
    }
    let active_slice = db.get("characters").as_arr().map(Vec::as_slice).unwrap_or(&[]);
    let archived = read_archived(store, &db, active_slice)?;
    if !archived.is_empty() {
        let chars = db.get("characters");
        if !chars.is_undefined() && !chars.is_arr() {
            return Err("The character list is damaged; deactivated characters cannot be synced.".into());
        }
        let mut all = Vec::with_capacity(active_slice.len() + archived.len());
        all.extend(active_slice.iter().cloned());
        all.extend(archived);
        shared.insert("characters", Value::from(all));
    }
    let values = store.plugins_read_all()?;
    if !values.is_empty() {
        let mut p = Obj::with_capacity(values.len());
        for (k, v) in values {
            p.push_new(k.into(), v);
        }
        shared.insert(PLUGIN_STORAGE, Value::from(p));
    }
    Ok((Value::from(shared), language))
}

fn read_archived(store: &mut dyn LocalStore, db: &Value, active: &[Value]) -> Result<Vec<Value>, String> {
    let stubs = stubs_of(db);
    if stubs.is_empty() {
        return Ok(Vec::new());
    }
    let mut taken: Vec<Value> = active.iter().map(|c| c.get("chaId").clone()).collect();
    let mut out = Vec::new();
    for stub in stubs {
        let cha = stub.get("chaId").clone();
        if taken.iter().any(|t| super::entities::strict_eq(t, &cha)) {
            continue;
        }
        taken.push(cha);
        // Fails the whole pass when a row is unreadable: leaving the
        // character out would read as a deletion on the other device.
        let body = store.archive_read(&stub)?;
        let mut c = match body {
            Value::Obj(o) => (*o).clone(),
            _ => Obj::new(),
        };
        c.insert(ARCHIVED, Value::from(marker_of(&stub)));
        out.push(Value::from(c));
    }
    Ok(out)
}

fn row_for(store: &mut dyn LocalStore, body: &Value, current: Option<&Value>) -> Result<Obj, String> {
    if let Some(cur) = current {
        if let Ok(stored) = store.archive_read(cur) {
            if super::entities::strict_eq(&stored, body) || canonical_hash(&stored)? == canonical_hash(body)? {
                return Ok(derived_of(cur));
            }
        }
    }
    Ok(derived_of(&store.archive_write(body)?))
}

/// Exact equivalent of `hash_value(h) != hash_value(v)` with O(1) fast paths
/// for shared allocations (including string/binary `Bytes` slices) and primitives.
fn plugin_value_differs(h: &Value, v: &Value) -> bool {
    match (h, v) {
        (Value::Obj(x), Value::Obj(y)) if std::sync::Arc::ptr_eq(x, y) => false,
        (Value::Arr(x), Value::Arr(y)) if std::sync::Arc::ptr_eq(x, y) => false,
        (Value::Str(x), Value::Str(y)) => {
            if x.len() != y.len() {
                return true;
            }
            if x.as_ptr() == y.as_ptr() {
                return false;
            }
            x != y
        }
        (Value::Bin(x), Value::Bin(y)) => {
            if x.len() != y.len() {
                return true;
            }
            if x.as_ptr() == y.as_ptr() {
                return false;
            }
            x != y
        }
        (Value::Ext(t, x), Value::Ext(u, y)) if t == u && x.len() == y.len() && x.as_ptr() == y.as_ptr() => false,
        (Value::Num(x), Value::Num(y)) if x.to_bits() == y.to_bits() => false,
        (Value::Bool(x), Value::Bool(y)) => x != y,
        (Value::Null, Value::Null)
        | (Value::Undefined, Value::Undefined)
        | (Value::Null, Value::Undefined)
        | (Value::Undefined, Value::Null) => false,
        _ => hash_value(h) != hash_value(v),
    }
}

/// replaceFullDb: split the synced database back into its parts.
pub fn replace_full_db(store: &mut dyn LocalStore, next: Value) -> Result<(), String> {
    let plugin_values = next.get(PLUGIN_STORAGE).clone();
    let characters_next = next.get("characters").clone();
    let mut merged = match next {
        Value::Obj(o) => std::sync::Arc::unwrap_or_clone(o),
        _ => Obj::new(),
    };
    merged.remove(PLUGIN_STORAGE);
    let current = store.read_local_overlay()?.unwrap_or_else(Value::new_obj);
    let kept = std::iter::once("pluginCustomStorage").chain(DEVICE_SETTINGS.iter().copied());
    for key in kept {
        if current.has(key) {
            merged.insert(key, current.get(key).clone());
        } else {
            merged.remove(key);
        }
    }

    let current_stubs = stubs_of(&current);
    let unusable: Vec<Value> = current.get(STUBS).as_arr().map(|a| a.iter().filter(|s| !(s.truthy() && stub_usable(s))).cloned().collect()).unwrap_or_default();
    if let Some(chars) = characters_next.as_arr() {
        if chars.iter().any(is_archived) || !unusable.is_empty() || current.has(STUBS) {
            let by_id: IndexMap<String, Value> = current_stubs.iter().map(|s| (s.get("chaId").as_str().unwrap_or("").to_string(), s.clone())).collect();
            let mut active = Vec::with_capacity(chars.len());
            let mut stubs = Vec::new();
            // Rows first: a stub must never point at a row not written yet.
            for character in chars.iter() {
                if !is_archived(character) {
                    active.push(character.clone());
                    continue;
                }
                let marker = character.get(ARCHIVED).clone();
                let mut body = character.as_obj().cloned().unwrap_or_default();
                body.remove(ARCHIVED);
                let body = Value::from(body);
                let current = body.get("chaId").as_str().and_then(|c| by_id.get(c));
                let mut stub = row_for(store, &body, current)?;
                for (k, v) in marker_of(&marker).iter() {
                    stub.insert(k.clone(), v.clone());
                }
                stubs.push(Value::from(stub));
            }
            merged.insert("characters", Value::from(active));
            if !stubs.is_empty() || !unusable.is_empty() || current.has(STUBS) {
                let mut all = stubs;
                all.extend(unusable);
                merged.insert(STUBS, Value::from(all));
            }
        }
    } else if current.has(STUBS) {
        merged.insert(STUBS, current.get(STUBS).clone());
    }

    let have = store.plugins_read_all()?;
    let mut writes = PluginWrites::default();
    let empty_plugins = Obj::new();
    let want_plugins = plugin_values.as_obj().unwrap_or(&empty_plugins);
    if !have.is_empty() {
        let wanted: std::collections::HashSet<&str> = want_plugins.iter().map(|(k, _)| k.as_str()).collect();
        for k in have.keys() {
            if !wanted.contains(k.as_str()) {
                writes.remove.push(k.clone());
            }
        }
    }
    for (k, v) in want_plugins.iter() {
        let differs = match have.get(k.as_str()) {
            None => true,
            Some(h) => plugin_value_differs(h, v),
        };
        if differs {
            writes.set.push((k.to_string(), v.clone()));
        }
    }
    store.replace_raw_db(Value::from(merged), writes)
}

/// Plugin storage and archive rows in memory (createMemoryLocalData), for tests.
pub struct MemoryLocal {
    pub db: Value,
    pub plugins: IndexMap<String, Value>,
    pub rows: IndexMap<String, Value>,
    pub now: std::sync::Arc<std::sync::atomic::AtomicI64>,
    pub fail_reads: bool,
}

impl LocalStore for MemoryLocal {
    fn read_raw_db(&mut self) -> Result<Option<Value>, String> {
        Ok(Some(self.db.clone()))
    }
    fn replace_raw_db(&mut self, db: Value, plugins: PluginWrites) -> Result<(), String> {
        self.db = super::store::json_clone(&db);
        for k in plugins.remove {
            self.plugins.shift_remove(&k);
        }
        for (k, v) in plugins.set {
            self.plugins.insert(k, super::store::json_clone(&v));
        }
        Ok(())
    }
    fn plugins_read_all(&mut self) -> Result<IndexMap<String, Value>, String> {
        Ok(self.plugins.iter().map(|(k, v)| (k.clone(), super::store::json_clone(v))).collect())
    }
    fn archive_read(&mut self, stub: &Value) -> Result<Value, String> {
        if self.fail_reads {
            return Err("archive row unreadable".into());
        }
        let key = format!("{}/{}", stub.get("chaId").as_str().unwrap_or(""), crate::jsjson::to_js_string(stub.get("archivedAt")));
        self.rows.get(&key).map(super::store::json_clone).ok_or_else(|| format!("archive row missing: {key}"))
    }
    fn archive_write(&mut self, character: &Value) -> Result<Value, String> {
        let chats = character.get("chats");
        if !chats.is_nullish() && !chats.is_arr() {
            // The Node test double fails the same way: `(character.chats ?? []).map`.
            return Err("(character.chats ?? []).map is not a function".into());
        }
        let cha = character.get("chaId").as_str().unwrap_or("").to_string();
        let mut at = self.now.load(std::sync::atomic::Ordering::SeqCst);
        while self.rows.contains_key(&format!("{cha}/{at}")) {
            at += 1;
        }
        self.rows.insert(format!("{cha}/{at}"), super::store::json_clone(character));
        let mut s = Obj::new();
        s.insert("chaId", Value::from(cha.as_str()));
        s.insert("name", Value::from(character.get("name").as_str().unwrap_or("")));
        s.insert("archivedAt", Value::Num(at as f64));
        s.insert("bytes", Value::Num(crate::jsjson::stringify(character).map(|j| j.encode_utf16().count()).unwrap_or(0) as f64));
        s.insert("chatIds", Value::from(character.get("chats").as_arr().map(|a| a.iter().map(|c| c.get("id").clone()).collect::<Vec<_>>()).unwrap_or_default()));
        Ok(Value::from(s))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jsobj;

    #[test]
    fn plugin_value_differs_matches_hash_value_for_all_variants() {
        let shared_str = Value::from("same-string-payload");
        let same_str_other_alloc = Value::from(String::from("same-string-payload"));
        let diff_str_same_len = Value::from("same-string-payloae");
        let diff_str_len = Value::from("short");
        let shared_obj = jsobj! {"a" => 1.0, "b" => "x"};
        let same_obj_other_order = jsobj! {"b" => "x", "a" => 1.0};
        let diff_obj = jsobj! {"a" => 2.0, "b" => "x"};
        let shared_arr = Value::from(vec![Value::Num(1.0), Value::Bool(true)]);
        let shared_bin = Value::Bin(bytes::Bytes::from_static(b"abc"));
        let same_bin_other = Value::Bin(bytes::Bytes::from(vec![b'a', b'b', b'c']));
        let diff_bin = Value::Bin(bytes::Bytes::from_static(b"abd"));

        let pairs: Vec<(Value, Value)> = vec![
            (shared_str.clone(), shared_str.clone()),
            (shared_str.clone(), same_str_other_alloc),
            (shared_str.clone(), diff_str_same_len),
            (shared_str, diff_str_len),
            (shared_obj.clone(), shared_obj.clone()),
            (shared_obj.clone(), same_obj_other_order),
            (shared_obj, diff_obj),
            (shared_arr.clone(), shared_arr),
            (shared_bin.clone(), shared_bin.clone()),
            (shared_bin.clone(), same_bin_other),
            (shared_bin, diff_bin),
            (Value::Num(0.0), Value::Num(-0.0)),
            (Value::Num(f64::NAN), Value::Num(f64::NAN)),
            (Value::Num(1.0), Value::Num(2.0)),
            (Value::Bool(true), Value::Bool(true)),
            (Value::Bool(true), Value::Bool(false)),
            (Value::Null, Value::Null),
            (Value::Null, Value::Undefined),
            (Value::Undefined, Value::Null),
            (Value::Null, Value::Bool(false)),
        ];
        for (a, b) in pairs {
            assert_eq!(plugin_value_differs(&a, &b), hash_value(&a) != hash_value(&b));
        }
    }

    #[test]
    fn replace_full_db_uses_read_local_overlay_without_calling_read_raw_db() {
        struct OverlayOnlyStore {
            overlay: Value,
            plugins: IndexMap<String, Value>,
            raw_reads: usize,
            replaced_db: Option<Value>,
            writes: Option<PluginWrites>,
        }
        impl LocalStore for OverlayOnlyStore {
            fn read_raw_db(&mut self) -> Result<Option<Value>, String> {
                self.raw_reads += 1;
                Err("read_raw_db should not be called by replace_full_db".into())
            }
            fn read_local_overlay(&mut self) -> Result<Option<Value>, String> {
                Ok(Some(self.overlay.clone()))
            }
            fn replace_raw_db(&mut self, db: Value, plugins: PluginWrites) -> Result<(), String> {
                self.replaced_db = Some(db);
                self.writes = Some(plugins);
                Ok(())
            }
            fn plugins_read_all(&mut self) -> Result<IndexMap<String, Value>, String> {
                Ok(self.plugins.clone())
            }
            fn archive_read(&mut self, _stub: &Value) -> Result<Value, String> {
                Err("unexpected archive_read".into())
            }
            fn archive_write(&mut self, _character: &Value) -> Result<Value, String> {
                Err("unexpected archive_write".into())
            }
        }

        let kept_plugin = Value::from("unchanged-large-string");
        let mut plugins = IndexMap::new();
        plugins.insert("same".into(), kept_plugin.clone());
        plugins.insert("gone".into(), Value::from("old"));

        let mut store = OverlayOnlyStore {
            overlay: jsobj! {"language" => "ko", "theme" => "dark"},
            plugins,
            raw_reads: 0,
            replaced_db: None,
            writes: None,
        };
        let next = jsobj! {
            "temperature" => 80.0,
            "characters" => Value::new_arr(),
            "$pluginStorage" => jsobj! {"same" => kept_plugin, "added" => "new-val"}
        };
        replace_full_db(&mut store, next).unwrap();
        assert_eq!(store.raw_reads, 0);
        let db = store.replaced_db.unwrap();
        assert_eq!(db.get("language").as_str(), Some("ko"));
        assert_eq!(db.get("theme").as_str(), Some("dark"));
        assert_eq!(db.get("temperature").as_f64(), Some(80.0));
        let writes = store.writes.unwrap();
        assert_eq!(writes.remove, vec!["gone".to_string()]);
        assert_eq!(writes.set.len(), 1);
        assert_eq!(writes.set[0].0, "added");
    }
}
