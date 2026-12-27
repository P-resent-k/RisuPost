//! Change tracking for this SQLite connection. A sync write, a regular save,
//! a raw plugin transaction and an import must invalidate exactly the same
//! caches. TEMP triggers track committed changes even when two writes share
//! the same length and timestamp. No schema migration or per-file journal.
use super::*;
use rusqlite::{Connection, Result as SqlResult};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Revision {
    instance: i64,
    external: i64,
    serial: i64,
}

impl Revision {
    pub(super) fn followed_by(self, next: Self) -> bool {
        self.instance == next.instance && self.external == next.external && self.serial.checked_add(1) == Some(next.serial)
    }
}

impl std::fmt::Display for Revision {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:x}.{:x}.{:x}", self.instance, self.external, self.serial)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Revisions {
    pub data: Revision,
    pub plugins: Revision,
    pub files: Revision,
    pub pointers: i64,
    pub index: Revision,
    pub bases: Revision,
}

impl Revisions {
    pub(super) fn read(c: &Connection) -> SqlResult<Self> {
        // A write made by a different connection conservatively invalidates
        // everything. Writes on this connection only affect their own domain.
        c.prepare_cached(
            "SELECT instance, data_version, data, files, pointers, idx, bases, plugins
             FROM temp.sync_clocks, pragma_data_version",
        )?
        .query_row([], |r| {
            let instance = r.get(0)?;
            let external = r.get(1)?;
            let revision = |serial| Revision { instance, external, serial };
            Ok(Self {
                data: revision(r.get(2)?),
                files: revision(r.get(3)?),
                pointers: r.get(4)?,
                index: revision(r.get(5)?),
                bases: revision(r.get(6)?),
                plugins: revision(r.get(7)?),
            })
        })
    }

    fn install(c: &Connection) -> SqlResult<()> {
        // Only installed after sync is actually used. Changing temp_store
        // drops all TEMP objects. A new instance cannot reuse the old keys.
        c.execute_batch(
            "CREATE TEMP TABLE IF NOT EXISTS sync_clocks (
                instance INTEGER, data INTEGER, files INTEGER, pointers INTEGER, idx INTEGER, bases INTEGER, plugins INTEGER
             );
             INSERT INTO sync_clocks SELECT random(),0,0,0,0,0,0 WHERE NOT EXISTS (SELECT 1 FROM sync_clocks);",
        )?;
        for (name, event, key, condition) in [
            ("insert", "INSERT", "NEW.key", "1"),
            ("delete", "DELETE", "OLD.key", "1"),
            ("update", "UPDATE", "NEW.key", "1"),
            ("rename", "UPDATE OF key", "OLD.key", "OLD.key != NEW.key"),
        ] {
            let data = format!("({key} IN ('database/database.bin','doc/meta') OR {key} GLOB 'plugin-storage/*' OR {key} GLOB 'archive/*' OR {key} GLOB 'archive-meta/*')");
            // Include changes to the undo manifest and its backing blobs. A
            // chat-only edit can reuse a complete plugin snapshot unchanged.
            let plugins = format!(
                "({key} GLOB 'plugin-storage/*' OR {key} = 'plugin-storage-snapshot/{SYNC_UNDO_ID}' OR {key} GLOB 'plugin-storage-blob/*')"
            );
            let files = crate::assets::SYNC_PREFIXES.iter().map(|p| format!("{key} GLOB '{p}*'")).collect::<Vec<_>>().join(" OR ");
            c.execute_batch(&format!(
                "CREATE TEMP TRIGGER IF NOT EXISTS sync_track_{name} AFTER {event} ON main.kv
                 WHEN {condition} AND ({data} OR {files} OR {plugins} OR {key} IN ('sync/meta/devices','sync/meta/index') OR {key} GLOB 'sync/meta/base/*')
                 BEGIN
                     UPDATE sync_clocks SET
                     data = data + {data},
                     plugins = plugins + {plugins},
                         files = files + ({files}),
                         pointers = pointers + ({key} = 'sync/meta/devices'),
                         idx = idx + ({key} = 'sync/meta/index'),
                         bases = bases + ({key} GLOB 'sync/meta/base/*');
                 END;"
            ))?;
        }
        Ok(())
    }

    pub(super) fn get(kv: &Kv) -> SqlResult<Self> {
        let c = kv.lock();
        Self::read(&c).or_else(|_| {
            Self::install(&c)?;
            Self::read(&c)
        })
    }
}

impl Sync {
    pub(super) fn revisions(&self) -> Result<Revisions, String> {
        Revisions::get(self.kv()).map_err(|e| format!("read sync revisions: {e}"))
    }

    pub(super) fn data_at(&self, r: Revisions) -> String {
        format!("{}:{}|{}", self.db_version(), self.state.db.doc.generation(), r.data)
    }

    pub(super) fn version_at(&self, r: Revisions) -> String {
        format!("{}|{}:{}", self.data_at(r), r.pointers, self.blob_version(r.files))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_committed_writes_in_the_right_domain_invalidate_sync_caches() {
        let kv = Kv::open_in_memory(0).unwrap();
        let read = || Revisions::get(&kv).unwrap();
        let start = read();
        kv.set("sync/meta/history", b"[]").unwrap();
        kv.set("plugin-storage-snapshot/x", b"old").unwrap();
        kv.tx(|_| Ok(())).unwrap();
        assert_eq!(read(), start);
        kv.set("plugin-storage/a", b"11").unwrap();
        let plugin = read();
        assert_ne!(plugin.data, start.data);
        kv.lock().execute("UPDATE kv SET value=x'3232' WHERE key='plugin-storage/a'", []).unwrap();
        assert_ne!(read().data, plugin.data);
        assert_eq!(read().files, start.files);
        let good = read();
        let _: SqlResult<()> = kv.tx(|c| {
            c.execute("DELETE FROM kv", [])?;
            Err(rusqlite::Error::InvalidQuery)
        });
        assert_eq!(good, read());
        kv.set("assets/a", b"x").unwrap();
        assert_ne!(read().files, start.files);
        assert_eq!(read().data, good.data);
        kv.lock().execute("UPDATE kv SET key='untracked' WHERE key='plugin-storage/a'", []).unwrap();
        assert_ne!(read().data, good.data);
        let previous = read();
        kv.lock().execute_batch("PRAGMA temp_store = MEMORY; PRAGMA temp_store = FILE;").unwrap();
        assert_ne!(read().data, previous.data);
    }
}
