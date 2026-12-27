use super::*;
use crate::doc_store::DocOptions;
use crate::sync::entities::compose;
use crate::risusave;

fn database() -> (DbCtx, Value) {
    let kv = Arc::new(Kv::open_in_memory(1024).unwrap());
    let options = DocOptions { want_rows: true, ..Default::default() };
    let ctx = DbCtx::with_options(kv, None, 300_000, 30_000, options).unwrap();
    let chats = (0..12).map(|i| {
        jsobj! {
            "id" => format!("room/{i}%"), "name" => format!("room {i}"),
            "message" => Value::from(vec![jsobj! {"data" => format!("{i}: {}", "내용".repeat(600)), "role" => "user"}]),
            "note" => "kept", "postMemory" => jsobj! {"cards" => Value::new_arr()},
            "postArt" => jsobj! {"items" => Value::from(vec![jsobj! {"ref" => "{{inlay::xyz}}"}])}
        }
    }).collect::<Vec<_>>();
    let character = jsobj! {"chaId" => "c/가%", "name" => "은서", "chats" => Value::from(chats), "chatPage" => 3.0};
    let db = jsobj! {"characters" => Value::from(vec![character]), "temperature" => 60.0};
    ctx.doc.write(&ctx.doc.prepare(&db)).unwrap();
    (ctx, db)
}

fn project(ctx: &DbCtx) -> Option<Projection> {
    Projection::make(ctx, ctx.doc.fingerprint().unwrap().unwrap(), None).unwrap()
}

#[test]
fn cold_and_cached_outlines_have_the_full_index_and_return_real_requested_bodies() {
    let (ctx, db) = database();
    let all = decompose(&db);
    for _ in 0..2 {
        let p = project(&ctx).unwrap();
        let mut entries = decompose(&p.view);
        assert!(p.valid(&entries));
        for (id, value) in &entries {
            let hash = p.hash(id, value).map(str::to_owned).unwrap_or_else(|| entity_hash(id, value));
            assert_eq!(hash, entity_hash(id, &all[id]));
        }
        let id = "chat:c/가%:room/9%".to_owned();
        assert!(entries[&id].get("message").as_arr().unwrap().is_empty());
        p.hydrate(&ctx, &mut entries, std::slice::from_ref(&id)).unwrap();
        assert_eq!(risusave::pack(&entries[&id]), risusave::pack(&all[&id]));
    }
}

#[test]
fn rewriting_one_room_preserves_all_other_bodies_and_rejects_an_unknown_replacement() {
    let (ctx, db) = database();
    let p = project(&ctx).unwrap();
    let mut full = decompose(&db);
    let mut short = decompose(&p.view);
    let id = "chat:c/가%:room/3%".to_owned();
    let mut edited = full[&id].clone();
    edited.set("note", "new note".into());
    full.insert(id.clone(), edited.clone());
    short.insert(id.clone(), edited);
    let next = compose(&short).unwrap();
    let gen = ctx.doc.generation();
    assert!(p.prepare(gen, &next, &RoomEdits::default()).is_err());
    let writes = p.prepare(gen, &next, &RoomEdits { replacements: HashSet::from([id]), ..Default::default() }).unwrap();
    assert_eq!(writes.split().unwrap().rows.iter().filter(|(_, data)| data.is_none()).count(), 11);
    ctx.doc.write(&writes).unwrap();
    assert_eq!(ctx.doc.read_encoded().unwrap().unwrap(), risusave::encode_legacy(&compose(&full).unwrap()));
    assert!(p.prepare(ctx.doc.generation(), &next, &RoomEdits::default()).is_err());
    let again = project(&ctx).unwrap();
    assert_eq!(again.rows["chat:c/가%:room/3%"].entity_hash, entity_hash("chat:c/가%:room/3%", &full["chat:c/가%:room/3%"]));
}

#[test]
fn projected_structural_edits_only_replace_explicit_rooms_and_retain_bodies() {
    let (ctx, db) = database();
    let p = project(&ctx).unwrap();
    let mut full = decompose(&db);
    let mut short = decompose(&p.view);
    let old = "chat:c/가%:room/1%".to_owned();
    let new = "chat:c/가%:new".to_owned();
    let mut body = full[&old].clone();
    body.set("id", "new".into());
    let mut change = Change::default();
    change.upserts.insert(new.clone(), Upsert { v: body.clone(), t: None, m: None });
    change.upserts.insert("root:temperature".to_owned(), Upsert { v: Value::Num(12.0), t: None, m: None });
    change.removes.push(old.clone());
    let mut edits = RoomEdits::default();
    assert!(p.supports(&ReadPurpose::Apply(&change), &mut edits));
    for map in [&mut short, &mut full] {
        map.shift_remove(&old);
        map.insert("root:temperature".into(), Value::Num(12.0));
        map.insert(new.clone(), body.clone());
    }
    let next = compose(&short).unwrap();
    let gen = ctx.doc.generation();
    assert!(p.prepare(gen, &next, &RoomEdits::default()).is_err());
    let writes = p.prepare(gen, &next, &edits).unwrap();
    assert_eq!(writes.split().unwrap().rows.iter().filter(|(_, data)| data.is_none()).count(), 11);
    ctx.doc.write(&writes).unwrap();
    assert_eq!(ctx.doc.read_encoded().unwrap().unwrap(), risusave::encode_legacy(&compose(&full).unwrap()));
    body.set("_placeholder", Value::Bool(true));
    change.upserts.get_mut(&new).unwrap().v = body;
    assert!(!p.supports(&ReadPurpose::Apply(&change), &mut RoomEdits::default()));
}

#[test]
fn undo_tracks_inserts_deletes_and_rolled_back_copies() {
    use crate::sync::server_sync::undo;
    let (ctx, db) = database();
    let snapshot = || ctx.kv.tx(|c| undo::snapshot(c, ctx.doc.as_ref())).unwrap();
    assert!(!snapshot());
    let mut entries = decompose(&db);
    let mut moved = entries.shift_remove("chat:c/가%:room/1%").unwrap();
    moved.set("id", "renamed".into());
    entries.insert("chat:c/가%:renamed".into(), moved);
    entries.get_mut("chat:c/가%:room/3%").unwrap().set("name", "changed".into());
    let changed = compose(&entries).unwrap();
    ctx.doc.write(&ctx.doc.prepare(&changed)).unwrap();
    let expected = ctx.doc.read_encoded().unwrap().unwrap();
    let rolled_back: crate::kv::KvResult<()> = ctx.kv.tx(|c| {
        assert!(undo::snapshot(c, ctx.doc.as_ref())?);
        Err(rusqlite::Error::InvalidQuery)
    });
    assert!(rolled_back.is_err());
    assert!(snapshot());
    ctx.doc.write(&ctx.doc.prepare(&db)).unwrap();
    ctx.kv.tx(|c| ctx.doc.restore_from_in(c, SYNC_UNDO_KEY)).unwrap();
    assert_eq!(ctx.doc.read_encoded().unwrap().unwrap(), expected);
    assert!(snapshot());
}

#[test]
fn undo_falls_back_after_reset_damage_or_a_large_change_set() {
    use crate::sync::server_sync::undo;
    let (ctx, _) = database();
    let snapshot = || ctx.kv.tx(|c| undo::snapshot(c, ctx.doc.as_ref())).unwrap();
    assert!(!snapshot());
    assert!(snapshot());
    ctx.kv.lock().execute("DELETE FROM doc_snapshot_rows WHERE snap=?", [SYNC_UNDO_KEY]).unwrap();
    assert!(!snapshot());
    ctx.kv.lock().execute_batch("PRAGMA temp_store = FILE; PRAGMA temp_store = MEMORY;").unwrap();
    assert!(!snapshot());
    assert!(snapshot());
    ctx.kv.tx(|c| {
        c.execute_batch(
            "WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM nums WHERE n<1000)
             INSERT INTO doc_rows(id, hash, size, updated_at) SELECT 'temp-row-'||n, 'temp', 1, 1 FROM nums;
             DELETE FROM doc_rows WHERE id LIKE 'temp-row-%';"
        )?;
        let dirty: i64 = c.query_row("SELECT count(1) FROM sync_undo_changed", [], |r| r.get(0))?;
        assert_eq!(dirty, 512);
        Ok(())
    }).unwrap();
    assert!(!snapshot());
    assert!(snapshot());
    let mismatches: i64 = ctx.kv.lock().query_row(
        "SELECT count(*) FROM doc_rows d WHERE NOT EXISTS (SELECT 1 FROM doc_snapshot_rows s WHERE s.snap=? AND s.id=d.id AND s.hash=d.hash)",
        [SYNC_UNDO_KEY], |r| r.get(0),
    ).unwrap();
    assert_eq!(mismatches, 0);
}

#[test]
fn undo_replaces_only_different_rows_and_restores_the_exact_snapshot() {
    let (ctx, db) = database();
    let key = SYNC_UNDO_KEY;
    ctx.kv.tx(|c| ctx.doc.snapshot_to_in(c, key)).unwrap();
    let mut entries = decompose(&db);
    entries.shift_remove("chat:c/가%:room/1%");
    let mut added = entries["chat:c/가%:room/0%"].clone();
    added.set("id", Value::from("added"));
    entries.insert("chat:c/가%:added".into(), added);
    entries.get_mut("chat:c/가%:room/5%").unwrap().set("note", "second".into());
    ctx.doc.write(&ctx.doc.prepare(&compose(&entries).unwrap())).unwrap();
    let saved = ctx.doc.read_encoded().unwrap().unwrap();
    ctx.kv.tx(|c| {
        let before = c.total_changes();
        ctx.doc.snapshot_to_in(c, key)?;
        assert!(c.total_changes() - before < 10, "unchanged snapshot rows were rewritten");
        Ok(())
    }).unwrap();
    ctx.doc.write(&ctx.doc.prepare(&db)).unwrap();
    ctx.kv.tx(|c| ctx.doc.restore_from_in(c, key)).unwrap();
    assert_eq!(ctx.doc.read_encoded().unwrap().unwrap(), saved);
}

#[test]
fn room_only_patch_may_include_a_peer_pointer_but_never_our_own() {
    let (ctx, db) = database();
    let projection = project(&ctx).unwrap();
    let id = "chat:c/가%:room/3%";
    let mut change = Change::default();
    let mut body = decompose(&db)[id].clone();
    body.set("note", "new".into());
    change.upserts.insert(id.into(), Upsert { v: body, t: None, m: None });
    change.upserts.insert("device:phone".into(), Upsert { v: jsobj! {"chaId" => "c/가%"}, t: None, m: None });
    let patch = projection.chat_patch(&ctx, &change, "desktop").unwrap().unwrap();
    assert_eq!(patch.outlines.len(), 1);
    assert!(projection.chat_patch(&ctx, &change, "phone").unwrap().is_none());
    change.upserts.insert("device:".into(), Upsert { v: Value::Null, t: None, m: None });
    assert!(projection.chat_patch(&ctx, &change, "desktop").unwrap().is_none());
}

#[test]
fn materialized_home_advances_the_body_and_preserves_it_across_a_local_save() {
    let (ctx, db) = database();
    ctx.kv.set(crate::db::REMOTE_MIGRATION_MARKER, b"done").unwrap();
    let mut st = DbState::default();
    assert!(ctx.load_cache_if_missing(&mut st, false).unwrap());
    ctx.ensure_chat_store(&mut st).unwrap();
    let original = decompose(&db);
    let id = "chat:c/가%:room/3%";
    let mut body = original[id].clone();
    body.set("name", "renamed on phone".into());
    body.set("message", Value::from(vec![jsobj! {"role" => "user", "data" => "arrived"}]));
    let mut change = Change::default();
    change.upserts.insert(id.into(), Upsert { v: body.clone(), t: None, m: None });
    change.last_interaction.insert("c/가%".into(), 42.);
    let patch = project(&ctx).unwrap().chat_patch(&ctx, &change, "desktop").unwrap().unwrap();
    let generation = ctx.doc.generation();
    ctx.kv.tx(|c| ctx.doc.write_chat_patch_in(c, &patch)).unwrap();
    assert!(ctx.accept_peer_rooms(&mut st, generation, &patch, |_, _| Some(body.clone())));
    assert!(!ctx.accept_peer_rooms(&mut st, generation, &patch, |_, _| None));
    let mut view = st.cache.as_ref().unwrap().clone();
    let owner = view.get("characters").at(0);
    assert_eq!(owner.get("lastInteraction").as_f64(), Some(42.));
    assert_eq!(owner.get("chats").at(3).get("name").as_str(), Some("renamed on phone"));
    assert_eq!(risusave::pack(&st.chat_store.as_ref().unwrap()["c/가%"]["room/3%"]), risusave::pack(&body));
    view.set("temperature", Value::Num(55.));
    ctx.commit_patch(&mut st, view, &["temperature".into()], true);
    ctx.persist_cache_with_chats(&mut st).unwrap();
    let actual = decompose(&ctx.doc.load_full_value(true).unwrap().unwrap());
    assert_eq!(risusave::pack(&actual[id]), risusave::pack(&body));
    let other = "chat:c/가%:room/2%";
    assert_eq!(risusave::pack(&actual[other]), risusave::pack(&original[other]));
}

#[test]
fn row_patch_updates_real_chat_and_outline_without_losing_other_rows() {
    let (ctx, db) = database();
    let before = project(&ctx).unwrap();
    let id = "chat:c/가%:room/3%";
    let mut body = decompose(&db)[id].clone();
    body.set("name", "new name".into());
    body.set("note", "real message retained".into());
    let mut change = Change::default();
    change.upserts.insert(id.to_owned(), Upsert { v: body.clone(), t: None, m: None });
    change.last_interaction.insert("c/가%".to_string(), 123.0);
    let patch = before.chat_patch(&ctx, &change, "this").unwrap().unwrap();
    ctx.kv.tx(|c| ctx.doc.write_chat_patch_in(c, &patch)).unwrap();
    let after = Projection::make(&ctx, ctx.doc.fingerprint().unwrap().unwrap(), Some(&before)).unwrap().unwrap();
    let fresh = project(&ctx).unwrap();
    assert_eq!(risusave::pack(&after.view), risusave::pack(&fresh.view));
    assert_eq!(after.rows[id].outline.get("name").as_str(), Some("new name"));
    assert_eq!(after.view.get("characters").at(0).get("lastInteraction").as_f64(), Some(123.0));
    let full = decompose(&ctx.doc.load_full_value(true).unwrap().unwrap());
    let original = decompose(&db);
    for (room, row) in &after.rows {
        let expected = if room == id { &body } else { &original[room] };
        assert_eq!(risusave::pack(&full[room]), risusave::pack(expected));
        assert_eq!(row.entity_hash, entity_hash(room, expected));
    }
    assert!(ctx.kv.tx(|c| ctx.doc.write_chat_patch_in(c, &patch)).is_err());
}

#[test]
fn reply_counters_match_full_projection_and_never_replace_unrelated_fields() {
    let (ctx, mut db) = database();
    db.set("statics", jsobj! {"messages" => 29., "imports" => 2.});
    db.set("private", jsobj! {"keep" => "on this device"});
    ctx.doc.write(&ctx.doc.prepare(&db)).unwrap();
    let mut before = project(&ctx).unwrap();
    let mut values = decompose(&before.view);
    let id = "chat:c/가%:room/3%";
    let mut body = decompose(&db)[id].clone();
    body.set("note", "reply".into());
    let mut change = Change::default();
    change.upserts.insert(id.into(), Upsert { v: body, t: None, m: None });
    for v in [
        jsobj! {"messages" => 30., "imports" => 3.},
        jsobj! {"messages" => 30., "imports" => 2., "other" => true},
        jsobj! {"messages" => -1., "imports" => 2.},
        Value::Null,
    ] {
        change.upserts.insert("root:statics".into(), Upsert { v, t: None, m: None });
        assert!(before.chat_patch(&ctx, &change, "desktop").unwrap().is_none());
    }
    let updated = jsobj! {"messages" => 30., "imports" => 2.};
    change.upserts.insert("root:statics".into(), Upsert { v: updated.clone(), t: None, m: None });
    let patch = before.chat_patch(&ctx, &change, "desktop").unwrap().unwrap();
    let delta = patch.receipt(ctx.doc.generation()).unwrap();
    ctx.kv.tx(|c| ctx.doc.write_chat_patch_in(c, &patch)).unwrap();
    let hashes = before.advance_rooms(&ctx, &delta, &mut values).unwrap();
    assert!(hashes.contains(&("root:statics".into(), entity_hash("root:statics", &updated))));
    assert!(values["root:statics"].deep_eq(&updated));
    assert_eq!(risusave::pack(&before.view), risusave::pack(&project(&ctx).unwrap().view));
    let disk = ctx.doc.load_full_value(true).unwrap().unwrap();
    assert!(disk.get("statics").deep_eq(&updated));
    assert!(disk.get("private").deep_eq(db.get("private")));
    assert_eq!(decompose(&disk)[id].get("note").as_str(), Some("reply"));
}

#[test]
fn advancing_a_room_receipt_matches_full_projection_and_rejects_replay() {
    let (ctx, db) = database();
    let mut before = project(&ctx).unwrap();
    let mut values = decompose(&before.view);
    let mut change = Change::default();
    let original = decompose(&db);
    for n in [0, 3, 10] {
        let id = format!("chat:c/가%:room/{n}%");
        let mut body = original[&id].clone();
        body.set("name", Value::from(format!("edited {n}")));
        body.set("message", Value::from(vec![jsobj! {"role" => "user", "data" => format!("new {n}")}]));
        change.upserts.insert(id, Upsert { v: body, t: Some(12.0), m: Some(10.0) });
    }
    change.last_interaction.insert("c/가%".to_owned(), 1234.0);
    let patch = before.chat_patch(&ctx, &change, "this").unwrap().unwrap();
    let delta = patch.receipt(ctx.doc.generation()).unwrap();
    ctx.kv.tx(|c| ctx.doc.write_chat_patch_in(c, &patch)).unwrap();
    let hashes = before.advance_rooms(&ctx, &delta, &mut values).unwrap();
    assert_eq!(hashes.len(), 3);
    let fresh = project(&ctx).unwrap();
    assert_eq!(risusave::pack(&before.view), risusave::pack(&fresh.view));
    assert!(before.valid(&values));
    for (id, val) in decompose(&fresh.view) {
        assert_eq!(risusave::pack(&values[&id]), risusave::pack(&val));
        if id.starts_with("chat:") {
            assert_eq!(before.rows[&id].entity_hash, fresh.rows[&id].entity_hash);
            assert_eq!(before.size(&id), fresh.size(&id));
        }
    }
    assert!(before.advance_rooms(&ctx, &delta, &mut values).is_none());
}

#[test]
fn single_room_decode_is_consumed_once_and_never_hides_damaged_storage() {
    let (ctx, db) = database();
    let id = "chat:c/가%:room/3%".to_owned();
    let ids = std::slice::from_ref(&id);
    let mut p = project(&ctx).unwrap();
    let mut values = decompose(&p.view);
    let mut body = decompose(&db)[&id].clone();
    let messages = (0..256).map(|i| jsobj! {
        "role" => "user", "data" => format!("{i}:{}", "test".repeat(300))
    }).collect::<Vec<_>>();
    body.set("message", Value::from(messages));
    let mut change = Change::default();
    change.upserts.insert(id.clone(), Upsert { v: body.clone(), t: None, m: None });
    let patch = p.chat_patch(&ctx, &change, "this").unwrap().unwrap();
    let delta = patch.receipt(ctx.doc.generation()).unwrap();
    ctx.kv.tx(|c| ctx.doc.write_chat_patch_in(c, &patch)).unwrap();
    p.advance_rooms(&ctx, &delta, &mut values).unwrap();
    let expected = p.recent.lock_or_recover().as_ref().unwrap().body.clone();
    let mut selected = Entities::new();
    p.hydrate(&ctx, &mut selected, ids).unwrap();
    assert!(expected.ptr_eq(&selected[&id]));
    assert!(p.recent.lock_or_recover().is_none());
    assert_eq!(risusave::pack(&selected[&id]), risusave::pack(&body));
    // A normal read can supply the next block-apply request, but the
    // second read must still find any corruption, even at identical size.
    p.hydrate(&ctx, &mut selected, ids).unwrap();
    assert!(!expected.ptr_eq(&selected[&id]));
    assert!(p.recent.lock_or_recover().is_some());
    let hash = p.source.hash(&p.rows[&id].key).unwrap();
    assert_eq!(ctx.kv.lock().execute("UPDATE doc_blobs SET data=zeroblob(size) WHERE hash=?", [hash]).unwrap(), 1);
    selected.clear();
    assert!(p.hydrate(&ctx, &mut selected, ids).unwrap_err().contains("damaged"));
    assert!(selected.is_empty());
    assert!(p.recent.lock_or_recover().is_none());
}

#[test]
fn recent_decode_expires_and_never_crosses_rooms_or_bulk_requests() {
    let (ctx, db) = database();
    let p = project(&ctx).unwrap();
    let original = decompose(&db);
    let a = "chat:c/가%:room/1%".to_owned();
    let b = "chat:c/가%:room/2%".to_owned();
    let mut out = Entities::new();
    for (id, expired) in [(&a, true), (&b, false)] {
        let mut at = Instant::now();
        if expired { at -= Duration::from_secs(6); }
        *p.recent.lock_or_recover() = Some(RecentRoom {
            id: id.clone(), entity_hash: p.rows[&a].entity_hash.clone(), body: original[&b].clone(), at,
        });
        p.hydrate(&ctx, &mut out, std::slice::from_ref(&a)).unwrap();
        assert_eq!(risusave::pack(&out[&a]), risusave::pack(&original[&a]));
        assert!(p.recent.lock_or_recover().is_none());
    }
    p.hydrate(&ctx, &mut out, &[a.clone(), b.clone()]).unwrap();
    assert_eq!(risusave::pack(&out[&b]), risusave::pack(&original[&b]));
    assert!(p.recent.lock_or_recover().is_none());
    assert!(RecentRoom::new(&a, &p.rows[&a], &original[&a], 1024 * 1024 + 1).is_none());
}

#[test]
fn row_patch_rolls_back_the_first_write_if_a_later_room_changed() {
    let (ctx, db) = database();
    let p = project(&ctx).unwrap();
    let full = decompose(&db);
    let edit = |rooms: &[usize], note: &str| {
        let mut change = Change::default();
        for n in rooms {
            let id = format!("chat:c/가%:room/{n}%");
            let mut body = full[&id].clone();
            body.set("note", Value::from(note));
            change.upserts.insert(id, Upsert { v: body, t: None, m: None });
        }
        p.chat_patch(&ctx, &change, "this").unwrap().unwrap()
    };
    let stale = edit(&[0, 1], "stale edit");
    let recent = edit(&[1], "latest edit");
    ctx.kv.tx(|c| ctx.doc.write_chat_patch_in(c, &recent)).unwrap();
    let good = ctx.doc.read_encoded().unwrap().unwrap();
    assert!(ctx.kv.tx(|c| ctx.doc.write_chat_patch_in(c, &stale)).is_err());
    assert_eq!(good, ctx.doc.read_encoded().unwrap().unwrap());
}

#[test]
fn fallback_for_missing_ids_inline_chats_and_archived_characters() {
    let (ctx, db) = database();
    for room in [jsobj! {"name" => "no id", "message" => Value::new_arr()}, jsobj! {"id" => "no messages"}] {
        let c = jsobj! {"chaId" => "c", "chats" => Value::from(vec![room])};
        let db = jsobj! {"characters" => Value::from(vec![c])};
        ctx.doc.write(&ctx.doc.prepare(&db)).unwrap();
        assert!(project(&ctx).is_none());
    }
    let mut archived = db;
    archived.set(local_data::STUBS, Value::from(vec![jsobj! {"chaId" => "other"}]));
    ctx.doc.write(&ctx.doc.prepare(&archived)).unwrap();
    assert!(project(&ctx).is_none());
}
