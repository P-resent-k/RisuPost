//! Track the small set of document rows that moved since the last *undo*
//! snapshot. A full scan here holds the same SQLite connection as chat reads.
//! The watch and its writes are transaction-local in effect: rollback restores
//! the old dirty set, and a reopened connection always starts with a full copy.
use super::{SYNC_UNDO_ID, SYNC_UNDO_KEY};
use crate::doc_rows::SNAP_MARKER;
use crate::doc_store::{DocKind, DocStore};
use crate::kv::KvResult;
use crate::plugin_storage;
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

fn install_plugins(c: &Connection) -> KvResult<()> {
    c.execute_batch(
        "DROP TRIGGER IF EXISTS temp.sync_plugin_undo_insert;
         DROP TRIGGER IF EXISTS temp.sync_plugin_undo_delete;
         DROP TRIGGER IF EXISTS temp.sync_plugin_undo_update;
         DROP TRIGGER IF EXISTS temp.sync_plugin_undo_rename;
         DROP TRIGGER IF EXISTS temp.sync_plugin_undo_backup_insert;
         DROP TRIGGER IF EXISTS temp.sync_plugin_undo_backup_delete;
         DROP TRIGGER IF EXISTS temp.sync_plugin_undo_backup_update;
         DROP TABLE IF EXISTS temp.sync_plugin_undo_changed;
         DROP TABLE IF EXISTS temp.sync_plugin_undo_watch;
         CREATE TEMP TABLE sync_plugin_undo_watch (external INTEGER, schema_id INTEGER);
         CREATE TEMP TABLE sync_plugin_undo_changed (key TEXT PRIMARY KEY);
         CREATE TEMP TRIGGER sync_plugin_undo_bound AFTER INSERT ON sync_plugin_undo_changed
         WHEN NEW.rowid >= 512 BEGIN DELETE FROM sync_plugin_undo_watch; END;",
    )?;
    let prefix = plugin_storage::PREFIX;
    for (name, event, key, extra) in [
        ("insert", "INSERT", "NEW.key", "1"),
        ("delete", "DELETE", "OLD.key", "1"),
        ("update", "UPDATE", "NEW.key", "1"),
        ("rename", "UPDATE OF key", "OLD.key", "OLD.key != NEW.key"),
    ] {
        c.execute_batch(&format!(
            "CREATE TEMP TRIGGER sync_plugin_undo_{name} AFTER {event} ON main.kv
             WHEN ({extra}) AND {key} >= '{prefix}' AND {key} < 'plugin-storage0'
               AND EXISTS (SELECT 1 FROM sync_plugin_undo_watch)
             BEGIN INSERT INTO sync_plugin_undo_changed VALUES ({key}) ON CONFLICT(key) DO NOTHING; END;"
        ))?;
    }
    let map_key = format!("{}{SYNC_UNDO_ID}", plugin_storage::SNAPSHOT_PREFIX);
    let legacy_lo = format!("{}{SYNC_UNDO_ID}/", plugin_storage::SNAPSHOT_PREFIX);
    let legacy_hi = format!("{}{SYNC_UNDO_ID}0", plugin_storage::SNAPSHOT_PREFIX);
    let blob_lo = plugin_storage::BLOB_PREFIX;
    let blob_hi = "plugin-storage-blob0";
    let backup_cond = |col: &str| {
        format!(
            "({col} = '{map_key}' OR ({col} >= '{legacy_lo}' AND {col} < '{legacy_hi}') OR ({col} >= '{blob_lo}' AND {col} < '{blob_hi}'))"
        )
    };
    for (name, event, cond) in [
        ("insert", "INSERT", backup_cond("NEW.key")),
        ("delete", "DELETE", backup_cond("OLD.key")),
        ("update", "UPDATE", format!("{} OR {}", backup_cond("NEW.key"), backup_cond("OLD.key"))),
    ] {
        c.execute_batch(&format!(
            "CREATE TEMP TRIGGER sync_plugin_undo_backup_{name} AFTER {event} ON main.kv
             WHEN {cond}
             BEGIN DELETE FROM sync_plugin_undo_watch; END;"
        ))?;
    }
    Ok(())
}

/// Incrementally update the sync-undo plugin snapshot when only a small set of
/// live `plugin-storage/*` keys changed on this connection; otherwise fall back
/// to a full [`plugin_storage::snapshot_to`]. Transaction-local on rollback.
pub(super) fn snapshot_plugins(c: &Connection) -> KvResult<bool> {
    let complete: bool = c.prepare_cached(
        "SELECT count(*) = 10 FROM sqlite_temp_schema WHERE
         (type = 'table' AND name IN ('sync_plugin_undo_watch','sync_plugin_undo_changed')) OR
         (type = 'trigger' AND name = 'sync_plugin_undo_bound' AND tbl_name = 'sync_plugin_undo_changed') OR
         (type = 'trigger' AND tbl_name = 'kv' AND name IN (
            'sync_plugin_undo_insert','sync_plugin_undo_delete','sync_plugin_undo_update','sync_plugin_undo_rename',
            'sync_plugin_undo_backup_insert','sync_plugin_undo_backup_delete','sync_plugin_undo_backup_update'))",
    )?.query_row([], |r| r.get(0))?;
    if !complete {
        install_plugins(c)?;
    }
    // Legacy chunked values can also change outside kv. The full map
    // builder still reuses fingerprints for ordinary rows in this case.
    let tracked = c
        .prepare_cached(
            "SELECT 1 FROM sync_plugin_undo_watch, pragma_data_version, pragma_schema_version
             WHERE external = data_version AND schema_id = schema_version
             AND NOT EXISTS (SELECT 1 FROM manifest_chunks
                             WHERE manifest_key >= 'plugin-storage/' AND manifest_key < 'plugin-storage0')",
        )?
        .exists([])?;
    c.execute("DELETE FROM sync_plugin_undo_watch", [])?;
    let sparse = if tracked {
        let dirty: Vec<String> = c
            .prepare_cached("SELECT key FROM sync_plugin_undo_changed")?
            .query_map([], |r| r.get(0))?
            .collect::<KvResult<_>>()?;
        plugin_storage::update_snapshot_keys(c, SYNC_UNDO_ID, &dirty)?
    } else {
        false
    };
    if !sparse {
        plugin_storage::snapshot_to(c, SYNC_UNDO_ID)?;
    }
    c.execute_batch(
        "DELETE FROM sync_plugin_undo_changed;
         INSERT INTO sync_plugin_undo_watch SELECT data_version, schema_version FROM pragma_data_version, pragma_schema_version
         WHERE NOT EXISTS (SELECT 1 FROM manifest_chunks
                           WHERE manifest_key >= 'plugin-storage/' AND manifest_key < 'plugin-storage0');",
    )?;
    Ok(sparse)
}
