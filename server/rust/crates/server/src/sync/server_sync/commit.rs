//! One publication boundary for a peer write. Keep the undo point, staged
//! archives, device pointers and published epoch in the same transaction as
//! the document and plugin changes. A failure never announces a new screen.
use super::*;
use crate::kv::{raw, KvResult};
use rusqlite::Connection;

#[derive(Default)]
pub(super) struct Pending {
    pub devices: Option<Value>,
    pub archives: Vec<crate::archive::PreparedRow>,
    pub guard: Option<store::Guard>,
}

fn read(c: &Connection, key: &str) -> KvResult<Option<Value>> {
    raw::get(c, &format!("sync/meta/{key}"))?
        .map(|b| crate::jsjson::parse(&b).map_err(|e| crate::doc_rows::kerr(format!("invalid sync metadata {key}: {e}"))))
        .transpose()
}

fn set(c: &Connection, key: &str, v: &Value, threshold: usize) -> KvResult<()> {
    raw::set(c, &format!("sync/meta/{key}"), &crate::jsjson::to_vec(v), threshold)
}

fn increment(c: &Connection, key: &str, threshold: usize) -> KvResult<()> {
    let n = read(c, key)?.and_then(|v| v.as_f64()).unwrap_or(0.0);
    set(c, key, &Value::Num(n + 1.0), threshold)
}

fn has_document_in(c: &Connection, doc: &dyn crate::doc_store::DocStore) -> KvResult<bool> {
    if doc.kind() == crate::doc_store::DocKind::Legacy {
        c.prepare_cached("SELECT 1 FROM kv WHERE key=?")?.exists([crate::kv::DB_BLOB_KEY])
    } else {
        Ok(crate::doc_rows::read_meta(c)?.is_some_and(|m| m.get("doc").and_then(|d| d.as_bool()).unwrap_or(false)))
    }
}

impl ServerHost<'_> {
    pub(super) fn commit(&self, document: bool, write: impl FnOnce(&Connection) -> KvResult<()>) -> Result<(), String> {
        self.ctx.refuse_if_locked().map_err(|e| e.message)?;
        if document && (self.st.has_uncommitted_chats() || self.ctx.persist_pending() || self.ctx.persist_in_flight()) {
            return Err("Waiting for local chats to finish saving".into());
        }
        let kv = &self.ctx.kv;
        if self.at.is_none() {
            self.sync.revisions()?;
        }
        let threshold = kv.threshold();
        let doc = &self.ctx.doc;
        if !self.sync.writes_allowed() || self.pending.guard.as_ref().is_some_and(|guard| !guard()) {
            return Err("Sync paused before commit".into());
        }
        kv.tx(|c| {
            let at = revisions::Revisions::read(c)?;
            if self.at.is_some_and(|stamp| !stamp.matches(self.ctx, at)) {
                return Err(crate::doc_rows::kerr("sync source changed before commit"));
            }
            let has_document = document && has_document_in(c, doc.as_ref())?;
            let mut undo = None;
            if has_document {
                let version = format!("{}:{}", at.data, doc.generation());
                let saved = read(c, "undo")?;
                let same = saved.as_ref().is_some_and(|v| v.get("version").as_str() == Some(version.as_str()));
                if same && c.prepare_cached("SELECT 1 FROM kv WHERE key=?")?.exists([SYNC_UNDO_KEY])? {
                    undo = saved;
                } else {
                    undo::snapshot(c, doc.as_ref())?;
                    let mut plugins = at.plugins.to_string();
                    if saved.as_ref().and_then(|v| v.get("plugins").as_str()) != Some(plugins.as_str()) {
                        undo::snapshot_plugins(c)?;
                        plugins = revisions::Revisions::read(c)?.plugins.to_string();
                    }
                    undo = Some(jsobj! {"at" => now_ms(), "plugins" => plugins});
                }
            }
            for row in &self.pending.archives {
                row.write_in(c, threshold)?;
            }
            write(c)?;
            if let Some(devices) = &self.pending.devices {
                let old = read(c, "devices")?.unwrap_or_else(Value::new_obj);
                if !old.deep_eq(devices) {
                    set(c, "devices", devices, threshold)?;
                    increment(c, "devicesEpoch", threshold)?;
                }
            }
            if document {
                if let Some(u) = &mut undo {
                    let version = format!("{}:{}", revisions::Revisions::read(c)?.data, doc.generation());
                    u.set("version", Value::from(version));
                }
                set(c, "undo", &undo.unwrap_or(Value::Null), threshold)?;
                increment(c, "epoch", threshold)?;
            }
            Ok(())
        })
        .map_err(|e| format!("Cannot commit sync: {e}"))?;
        if document {
            self.sync.state.session_lock.revoke_all();
            self.sync.vol.lock_or_recover().home_delta = None;
        }
        self.sync.notify_ui();
        self.sync.notify_peers();
        self.sync.pass_wake.notify_one();
        Ok(())
    }
}
