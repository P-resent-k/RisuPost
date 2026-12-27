use super::*;
use super::super::test_peers::{new_node, pair_nodes, spawn_peer_server};
use axum::http::StatusCode;

#[test]
fn manual_verification_keeps_joined_transfers_but_never_hides_new_work_or_warnings() {
    let empty = jsobj! {
        "pulled" => 0.0, "pushed" => 0.0, "diverged" => 0.0, "uncertain" => 0.0,
        "conflicts" => Value::new_arr(), "skipped" => Value::new_arr(),
        "files" => jsobj! {"pulled" => 0.0, "pushed" => 0.0},
    };
    let row = merged(&empty, jsobj! {"pulled" => 1.0, "rowsPulled" => 1.0});
    let files = merged(&empty, jsobj! {"files" => jsobj! {"pulled" => 0.0, "pushed" => 2.0}});
    for prior in [&row, &files] {
        assert!(std::ptr::eq(after_recheck(prior, &empty), prior));
        for fresh in [
            Value::Null, jsobj! {"standby" => true}, jsobj! {"question" => true},
            merged(&empty, jsobj! {"diverged" => 1.0}),
            merged(&empty, jsobj! {"removedHere" => 1.0}),
            merged(&empty, jsobj! {"skipped" => Value::from(vec![Value::from("cha:test")])}),
            merged(&empty, jsobj! {"conflicts" => Value::from(vec![Value::new_obj()])}),
            row.clone(), files.clone(),
        ] {
            assert!(std::ptr::eq(after_recheck(prior, &fresh), &fresh));
        }
    }
}

async fn manual(sync: &Arc<Sync>) -> Resp {
    let req = Request::builder()
        .method("POST")
        .uri("/api/sync/run")
        .header("risu-auth", sync.state.auth.create_jwt())
        .body(axum::body::Body::empty())
        .unwrap();
    ui_routes::run_route(Extension(SyncRef(Arc::downgrade(sync))), req).await
}

#[tokio::test]
async fn manual_run_reports_pause_and_update_instead_of_empty_success() {
    let client = new_node("pause");
    let s = &client.sync;
    s.update_hold.send_replace(Some(Instant::now() + Duration::from_secs(30)));
    assert_eq!(manual(s).await.status(), StatusCode::CONFLICT);
    s.update_hold.send_replace(None);
    s.set_meta("paused", &jsobj! {"at" => now_ms()});
    assert_eq!(manual(s).await.status(), StatusCode::CONFLICT);
    s.set_meta("paused", &Value::Null);
    assert_eq!(manual(s).await.status(), StatusCode::OK);
}

#[tokio::test]
async fn manual_run_after_skipped_background_pass_rechecks_every_peer() {
    let client = new_node("manual");
    let server = new_node("automatic");
    let (url, srv) = spawn_peer_server(&server).await;
    let s = &client.sync;
    pair_nodes(&client, &server, &url, "pass-test");
    let id = &server.sync.device_id;
    s.halt_offline_search();
    // The current-thread runtime can't poll the background task until
    // manual_pass has joined it. The background pass will skip this peer.
    let first = s.sync_background();
    let (previous, reports) = tokio::time::timeout(Duration::from_secs(8), s.manual_pass(false))
        .await.expect("manual pass stalled behind previous pass");
    assert!(!first.await.has(id));
    assert!(!previous.has(id));
    assert!(reports.has(id), "manual request must start its own pass");
    let status = s.vol.lock_or_recover().status.get(id).cloned().unwrap();
    assert!(!matches!(status.get("state").as_str(), Some("error" | "offline")));
    assert!(!s.is_offline_halted());
    ui_routes::forget_pair(s, id.clone(), true);
    tokio::task::yield_now().await;
    srv.abort();
    let _ = srv.await;
}

#[tokio::test]
async fn stale_probe_and_delayed_history_do_not_recreate_forgotten_or_replaced_peer() {
    let client = new_node("old");
    let server = new_node("gone");
    let (url, srv) = spawn_peer_server(&server).await;
    pair_nodes(&client, &server, &url, "old-key");
    let s = &client.sync;
    let id = &server.sync.device_id;
    let old = s.get_peers().get(id).clone();
    let probe = s.connect(&old).await.expect("peer must be reachable");
    let entry = jsobj! {"peerId" => id.as_str(), "ok" => true};
    s.set_meta("peers", &Value::new_obj());
    ui_routes::forget_pair(s, id.clone(), true);
    assert!(s.sync_connected(old.clone(), false, Some(Ok(probe))).await.unwrap().is_none());
    s.paired_history(&old, entry.clone()).await;
    assert!(!s.get_peers().has(id));
    assert!(s.meta("history").is_none());
    {
        let v = s.vol.lock_or_recover();
        assert!(!v.status.contains_key(id));
        assert!(!v.watching.contains_key(id));
        assert!(!v.reconnecting.contains_key(id));
        assert!(!v.files_settled.contains_key(id));
    }
    pair_nodes(&client, &server, &url, "replacement-key");
    assert!(s.sync_peer(old.clone(), false).await.unwrap().is_none());
    s.paired_history(&old, entry.clone()).await;
    assert!(s.meta("history").is_none());
    let fresh = s.get_peers().get(id).clone();
    assert_eq!(fresh.get("token").as_str(), Some("replacement-key"));
    s.paired_history(&fresh, entry).await;
    assert_eq!(s.meta("history").unwrap().as_arr().unwrap().len(), 1);
    srv.abort();
    let _ = srv.await;
}
