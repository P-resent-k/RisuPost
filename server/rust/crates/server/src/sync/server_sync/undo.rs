//! Track the small set of document rows that moved since the last *undo*
//! snapshot. A full scan here holds the same SQLite connection as chat reads.
//! The watch and its writes are transaction-local in effect: rollback restores
//! the old dirty set, and a reopened connection always starts with a full copy.
use super::SYNC_UNDO_KEY;
use crate::doc_rows::SNAP_MARKER;
use crate::doc_store::{DocKind, DocStore};
use crate::kv::KvResult;
use rusqlite::{params, Connection};

fn install(c: &Connection) -> KvResult<()> {
    c.execute_batch(
        "CREATE TEMP TABLE sync_undo_watch (external INTEGER, schema_id INTEGER);
         CREATE TEMP TABLE sync_undo_changed (id TEXT PRIMARY KEY);
         CREATE TEMP TRIGGER sync_undo_bound AFTER INSERT ON sync_undo_changed
         WHEN NEW.rowid >= 512 BEGIN DELETE FROM sync_undo_watch; END;",
    )?;
    for (name, event, id, changed) in [
        ("insert", "INSERT", "NEW.id", "1"),
        ("delete", "DELETE", "OLD.id", "1"),
        ("update", "UPDATE", "NEW.id", "NEW.id != OLD.id OR NEW.hash != OLD.hash"),
        ("rename", "UPDATE OF id", "OLD.id", "NEW.id != OLD.id"),
    ] {
        c.execute_batch(&format!(
            "CREATE TEMP TRIGGER sync_undo_row_{name} AFTER {event} ON main.doc_rows
             WHEN ({changed}) AND EXISTS (SELECT 1 FROM sync_undo_watch)
             BEGIN INSERT INTO sync_undo_changed VALUES ({id}) ON CONFLICT(id) DO NOTHING; END;"
        ))?;
    }
    // A restore/import or a change to the snapshot itself must fall back to
    // the normal complete copy. Other backups have their own independent ids.
    for (name, event, affected) in
        [("insert", "INSERT", "NEW.snap"), ("delete", "DELETE", "OLD.snap"), ("update", "UPDATE", "NEW.snap, OLD.snap")]
    {
        c.execute_batch(&format!(
            "CREATE TEMP TRIGGER sync_undo_backup_{name} AFTER {event} ON main.doc_snapshot_rows
             WHEN '{SYNC_UNDO_KEY}' IN ({affected})
             BEGIN DELETE FROM sync_undo_watch; END;"
        ))?;
    }
    Ok(())
}

/// Called inside the same write transaction as the incoming edits. The usual
/// backup marker and doc_snapshot_rows remain readable by older servers.
pub(super) fn snapshot(c: &Connection, doc: &dyn DocStore) -> KvResult<bool> {
    if doc.kind() == DocKind::Legacy {
        doc.snapshot_to_in(c, SYNC_UNDO_KEY)?;
        return Ok(false);
    }
    if !c.prepare_cached("SELECT 1 FROM sqlite_temp_schema WHERE type='table' AND name='sync_undo_watch'")?.exists([])? {
        install(c)?;
    }
    let tracked = c
        .prepare_cached(
            "SELECT 1 FROM sync_undo_watch, pragma_data_version, pragma_schema_version
         WHERE external = data_version AND schema_id = schema_version",
        )?
        .exists([])?;
    c.execute("DELETE FROM sync_undo_watch", [])?;
    let sparse = tracked
        && c.prepare_cached("UPDATE kv SET updated_at = ? WHERE key = ? AND value = ?")?.execute(params![
            crate::auth::now_ms(),
            SYNC_UNDO_KEY,
            SNAP_MARKER
        ])? == 1;

    if sparse {
        c.prepare_cached(
            "DELETE FROM doc_snapshot_rows WHERE snap = ? AND id IN
             (SELECT id FROM sync_undo_changed s WHERE NOT EXISTS (SELECT 1 FROM doc_rows d WHERE d.id = s.id))",
        )?
        .execute([SYNC_UNDO_KEY])?;
        // CROSS JOIN keeps the bounded dirty set as the outer loop.
        c.prepare_cached(
            "INSERT INTO doc_snapshot_rows (snap, id, hash)
             SELECT ?, d.id, d.hash FROM sync_undo_changed s CROSS JOIN doc_rows d WHERE d.id = s.id
             ON CONFLICT(snap, id) DO UPDATE SET hash = excluded.hash WHERE doc_snapshot_rows.hash <> excluded.hash",
        )?
        .execute([SYNC_UNDO_KEY])?;
    } else {
        doc.snapshot_to_in(c, SYNC_UNDO_KEY)?;
    }
    c.execute_batch(
        "DELETE FROM sync_undo_changed;
         INSERT INTO sync_undo_watch SELECT data_version, schema_version FROM pragma_data_version, pragma_schema_version;",
    )?;
    Ok(sparse)
}
