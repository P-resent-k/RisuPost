use super::*;
use axum::http::StatusCode;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

struct TestSync {
    sync: Arc<Sync>,
    dir: std::path::PathBuf,
}

impl Drop for TestSync {
    fn drop(&mut self) {
        self.sync.state.stopping.store(true, Ordering::SeqCst);
        self.sync.lan.disable();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn new_test_sync(tag: &str, extra_env: &[(&str, &str)]) -> TestSync {
    static SEQ: AtomicUsize = AtomicUsize::new(1);
    let n = SEQ.fetch_add(1, Ordering::SeqCst);
    let dir = std::env::temp_dir().join(format!("rp-reconnect-test-{tag}-{}-{n}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("save")).unwrap();
    let device_id = format!("dev-{tag}-{n}");
    std::fs::write(dir.join("save").join("__instance_id"), &device_id).unwrap();

    let mut env: HashMap<String, String> = [
        ("PORT", "0"),
        ("POCKETRISU_HOST", "127.0.0.1"),
        ("RISU_UPDATE_CHECK", "false"),
        ("RISU_TUNNEL_DISABLED", "true"),
        ("POCKETRISU_SYNC_INTERVAL_MS", "3600000"),
        ("POCKETRISU_SYNC_RELOCATE_INTERVAL_MS", "60000"),
        ("POCKETRISU_SYNC_PROBE_TIMEOUT_MS", "1000"),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_string(), v.to_string()))
    .collect();
    env.insert("RISUPOST_DEFAULT_DATA_DIR".into(), dir.to_string_lossy().into_owned());
    for (k, v) in extra_env {
        env.insert((*k).to_string(), (*v).to_string());
    }

    let cfg = crate::config::Config::from_map(env, dir.clone());
    let state = crate::server::init_state(cfg).expect("init test AppState");
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(2))
        .build()
        .unwrap();
    let lan = Arc::new(Lan::new(
        APP_TAG,
        device_id.clone(),
        format!("Test-{tag}"),
        lan::discovery_port(&state.cfg.env),
    ));
    let sync = Arc::new(Sync {
        state,
        device_id,
        device_name: format!("Test-{tag}"),
        client,
        vol: Mutex::new(Vol::default()),
        meta_lock: Mutex::new(()),
        cache: Mutex::new(DecodedCache::default()),
        lan,
        update_hold: tokio::sync::watch::channel(None).0,
        running: Mutex::new(None),
        question_wake: Arc::new(tokio::sync::Notify::new()),
        peer_event: tokio::sync::watch::channel(1).0,
        ui_event: tokio::sync::watch::channel(1).0,
        pass_wake: Arc::new(tokio::sync::Notify::new()),
        standby_wake: Arc::new(tokio::sync::Notify::new()),
        quiet_wake: Arc::new(tokio::sync::Notify::new()),
        weak: Mutex::new(Weak::new()),
    });
    *sync.weak.lock_or_recover() = Arc::downgrade(&sync);
    TestSync { sync, dir }
}

fn save_test_peer(sync: &Sync, id: &str, url: &str, urls: &[&str], token: &str) -> Value {
    let mut all = vec![Value::from(url)];
    for u in urls {
        all.push(Value::from(*u));
    }
    let peer = jsobj! {
        "id" => id,
        "name" => id,
        "url" => url,
        "urls" => Value::from(all),
        "token" => token,
    };
    sync.save_peer(&peer);
    peer
}

async fn bind_unused_url() -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    drop(listener);
    format!("http://{addr}")
}

struct MockPeerServer {
    url: String,
    online: Arc<AtomicBool>,
    hello_hits: Arc<AtomicUsize>,
    revision_hits: Arc<AtomicUsize>,
    version_hits: Arc<AtomicUsize>,
    token_seen: Arc<AtomicBool>,
    watch_fail: Arc<AtomicBool>,
    version_status: Arc<Mutex<Option<u16>>>,
    revision_status: Arc<Mutex<Option<u16>>>,
    handle: tokio::task::JoinHandle<()>,
}

impl Drop for MockPeerServer {
    fn drop(&mut self) {
        self.handle.abort();
    }
}

async fn spawn_mock_peer(device_id: &str, expected_token: &str, online_initially: bool) -> MockPeerServer {
    let online = Arc::new(AtomicBool::new(online_initially));
    let hello_hits = Arc::new(AtomicUsize::new(0));
    let revision_hits = Arc::new(AtomicUsize::new(0));
    let version_hits = Arc::new(AtomicUsize::new(0));
    let token_seen = Arc::new(AtomicBool::new(false));
    let watch_fail = Arc::new(AtomicBool::new(false));
    let version_status: Arc<Mutex<Option<u16>>> = Arc::new(Mutex::new(None));
    let revision_status: Arc<Mutex<Option<u16>>> = Arc::new(Mutex::new(None));

    let did = device_id.to_string();
    let tok = expected_token.to_string();

    let o1 = online.clone();
    let h1 = hello_hits.clone();
    let t1 = token_seen.clone();
    let d1 = did.clone();

    let o2 = online.clone();
    let r2 = revision_hits.clone();
    let v2 = version_hits.clone();
    let t2 = token_seen.clone();
    let vs2 = version_status.clone();
    let rs2 = revision_status.clone();
    let tok2 = tok.clone();

    let o3 = online.clone();
    let wf3 = watch_fail.clone();
    let t3 = token_seen.clone();
    let tok3 = tok.clone();

    let app = Router::new()
        .route(
            "/api/sync/hello",
            get(move |req: Request| {
                let online = o1.clone();
                let hits = h1.clone();
                let token_seen = t1.clone();
                let did = d1.clone();
                async move {
                    if req.headers().contains_key(TOKEN_HEADER) {
                        token_seen.store(true, Ordering::SeqCst);
                    }
                    hits.fetch_add(1, Ordering::SeqCst);
                    if !online.load(Ordering::SeqCst) {
                        std::future::pending::<()>().await;
                    }
                    json_resp(
                        200,
                        jsobj! {
                            "app" => APP_TAG,
                            "protocol" => PROTOCOL as f64,
                            "deviceId" => did.as_str(),
                            "name" => did.as_str(),
                        },
                    )
                }
            }),
        )
        .route(
            "/api/sync/version",
            get(move |req: Request| {
                let online = o2.clone();
                let rev_hits = r2.clone();
                let ver_hits = v2.clone();
                let token_seen = t2.clone();
                let vs = vs2.clone();
                let rs = rs2.clone();
                let expected = tok2.clone();
                async move {
                    if req.headers().contains_key(TOKEN_HEADER) {
                        token_seen.store(true, Ordering::SeqCst);
                    }
                    if !online.load(Ordering::SeqCst) {
                        std::future::pending::<()>().await;
                    }
                    let is_rev = req.uri().query() == Some("revision=1");
                    if is_rev {
                        rev_hits.fetch_add(1, Ordering::SeqCst);
                        if let Some(code) = *rs.lock_or_recover() {
                            return json_resp(code, jsobj! {"error" => "forced revision status", "code" => if code == 401 { "SYNC_UNAUTHORIZED" } else { "ERR" }});
                        }
                    } else {
                        ver_hits.fetch_add(1, Ordering::SeqCst);
                        if let Some(code) = *vs.lock_or_recover() {
                            return json_resp(code, jsobj! {"error" => "forced version status", "code" => if code == 401 { "SYNC_UNAUTHORIZED" } else { "ERR" }});
                        }
                    }
                    if header_str(req.headers(), TOKEN_HEADER) != Some(expected.as_str()) {
                        return json_resp(401, jsobj! {"error" => "Unknown sync token", "code" => "SYNC_UNAUTHORIZED"});
                    }
                    if is_rev {
                        return json_resp(200, jsobj! {"protocol" => PROTOCOL as f64, "watchRevision" => 7.0});
                    }
                    json_resp(
                        200,
                        jsobj! {
                            "version" => "0|0:empty",
                            "protocol" => PROTOCOL as f64,
                            "addresses" => Value::new_arr(),
                            "ask" => false,
                            "mode" => "auto",
                            "screen" => "ready",
                            "canSync" => true,
                            "watchRevision" => 7.0,
                            "paused" => true,
                        },
                    )
                }
            }),
        )
        .route(
            "/api/sync/watch/{last}",
            get(move |req: Request| {
                let online = o3.clone();
                let wf = wf3.clone();
                let token_seen = t3.clone();
                let expected = tok3.clone();
                async move {
                    if req.headers().contains_key(TOKEN_HEADER) {
                        token_seen.store(true, Ordering::SeqCst);
                    }
                    if !online.load(Ordering::SeqCst) || wf.load(Ordering::SeqCst) {
                        std::future::pending::<()>().await;
                    }
                    if header_str(req.headers(), TOKEN_HEADER) != Some(expected.as_str()) {
                        return json_resp(401, jsobj! {"error" => "Unknown sync token", "code" => "SYNC_UNAUTHORIZED"});
                    }
                    json_resp(200, jsobj! {"revision" => 7.0})
                }
            }),
        );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    MockPeerServer {
        url: format!("http://{addr}"),
        online,
        hello_hits,
        revision_hits,
        version_hits,
        token_seen,
        watch_fail,
        version_status,
        revision_status,
        handle,
    }
}

async fn wait_until(timeout: Duration, mut pred: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if pred() {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    pred()
}

#[test]
fn reconnect_retry_schedule_transitions_from_4_fast_attempts_to_bounded_quiet_backoff() {
    let mut r = Retry::new();
    for (idx, delay) in RETRY_DELAYS_MS.iter().enumerate() {
        assert_eq!(r.next(), Some(*delay));
        assert_eq!(r.attempt, idx + 1);
        assert!(!r.is_quiet());
    }
    assert_eq!(r.next(), None);

    let t0 = Instant::now();
    assert_eq!(r.schedule_quiet(t0, None), Duration::from_millis(15_000));
    assert!(r.is_quiet());
    assert!(r.quiet_cooling_down(t0 + Duration::from_secs(5)));
    assert!(!r.quiet_due(t0 + Duration::from_secs(5)));
    assert!(r.quiet_due(t0 + Duration::from_secs(15)));

    assert_eq!(r.schedule_quiet(t0, None), Duration::from_millis(30_000));
    assert_eq!(r.schedule_quiet(t0, None), Duration::from_millis(60_000));
    assert_eq!(r.schedule_quiet(t0, None), Duration::from_millis(60_000));
    assert_eq!(r.schedule_quiet(t0, None), Duration::from_millis(60_000));

    r.clear_quiet_cooldown();
    assert!(!r.is_quiet());
    assert!(!r.quiet_cooling_down(t0));
    assert_eq!(r.next_quiet_at(), None);
}

#[tokio::test]
async fn reconnect_recovers_after_4_fast_attempts_via_quiet_rediscovery_without_user_action() {
    let ts = new_test_sync(
        "after4",
        &[
            ("POCKETRISU_SYNC_RETRY_DELAYS_MS", "20,20,20,20"),
            ("POCKETRISU_SYNC_QUIET_RETRY_MS", "80"),
            ("POCKETRISU_SYNC_PROBE_TIMEOUT_MS", "120"),
        ],
    );
    let peer_srv = spawn_mock_peer("peer-a", "tok-a", false).await;
    let peer = save_test_peer(&ts.sync, "peer-a", &peer_srv.url, &[], "tok-a");

    // Simulate a previously live watch that drops while the peer is offline.
    let dummy_watch = tokio::spawn(std::future::pending::<()>());
    let watch_id = dummy_watch.id();
    {
        let mut v = ts.sync.vol.lock_or_recover();
        v.status.insert("peer-a".into(), jsobj! {"state" => "idle"});
        v.watching.insert(
            "peer-a".into(),
            (peer_srv.url.clone(), "tok-a".into(), dummy_watch.abort_handle()),
        );
    }

    setup::start(&ts.sync);
    ts.sync.retry_link("peer-a", ts.sync.remote_for(&peer, &peer_srv.url), Some(watch_id));

    // Wait for all 4 fast attempts to exhaust and transition into quiet mode.
    let entered_quiet = wait_until(Duration::from_secs(4), || {
        let v = ts.sync.vol.lock_or_recover();
        !v.reconnecting.contains_key("peer-a")
            && v.retries.get("peer-a").is_some_and(|r| r.attempt == 4 && r.is_quiet())
    })
    .await;
    assert!(entered_quiet, "must exit 4 fast attempts into quiet periodic rediscovery");
    assert_eq!(
        ts.sync.vol.lock_or_recover().status.get("peer-a").and_then(|s| s.get("state").as_str()),
        Some("offline"),
        "must not fake connected state while peer is offline"
    );

    // Bring peer online without any user click or presence event.
    peer_srv.online.store(true, Ordering::SeqCst);

    // Quiet rediscovery wakes a real pass; mock returns paused:true so authentic
    // post-sync state becomes "paused" and retries are cleared.
    let recovered = wait_until(Duration::from_secs(5), || {
        let v = ts.sync.vol.lock_or_recover();
        v.status.get("peer-a").and_then(|s| s.get("state").as_str()) == Some("paused")
            && !v.retries.contains_key("peer-a")
            && !v.offline_halted
    })
    .await;
    assert!(recovered, "peer must recover automatically after 4 fast attempts without user action");
    assert!(peer_srv.version_hits.load(Ordering::SeqCst) >= 1);
}

#[tokio::test]
async fn reconnect_initial_offline_and_halted_state_recover_without_decoding_db() {
    let ts = new_test_sync(
        "halted",
        &[
            ("POCKETRISU_SYNC_QUIET_RETRY_MS", "60"),
            ("POCKETRISU_SYNC_PROBE_TIMEOUT_MS", "120"),
        ],
    );
    let peer_srv = spawn_mock_peer("peer-init", "tok-init", false).await;
    save_test_peer(&ts.sync, "peer-init", &peer_srv.url, &[], "tok-init");

    // Initial offline pass (no prior watch) must schedule quiet recovery.
    ts.sync.sync_background().await;
    {
        let v = ts.sync.vol.lock_or_recover();
        assert!(v.retries.get("peer-init").is_some_and(Retry::is_quiet));
        assert_eq!(v.status.get("peer-init").and_then(|s| s.get("state").as_str()), Some("offline"));
        assert!(
            v.status.get("peer-init").and_then(|s| s.get("lastError").as_str()).is_some(),
            "offline pass must expose safe diagnostic lastError"
        );
    }

    // Force offline_halted (3 strikes) and verify DB cache stays empty.
    ts.sync.halt_offline_search();
    assert!(ts.sync.is_offline_halted());
    assert!(ts.sync.cache.lock_or_reset().db.is_none());

    // While still offline, quiet step probes without decoding DB and keeps offline_halted.
    {
        let mut v = ts.sync.vol.lock_or_recover();
        if let Some(r) = v.retries.get_mut("peer-init") {
            r.schedule_quiet(Instant::now() - Duration::from_secs(1), Some(1));
        }
    }
    let next = ts.sync.run_quiet_rediscovery_step().await;
    assert!(next.is_some());
    assert!(ts.sync.is_offline_halted());
    assert!(ts.sync.cache.lock_or_reset().db.is_none());

    // Now peer comes online while offline_halted == true.
    peer_srv.online.store(true, Ordering::SeqCst);
    {
        let mut v = ts.sync.vol.lock_or_recover();
        if let Some(r) = v.retries.get_mut("peer-init") {
            r.schedule_quiet(Instant::now() - Duration::from_secs(1), Some(1));
        }
    }
    let _ = ts.sync.run_quiet_rediscovery_step().await;
    assert!(!ts.sync.is_offline_halted(), "quiet hit must clear offline_halted");
    // Must not falsely mark connected before the real sync pass runs!
    assert_eq!(
        ts.sync.vol.lock_or_recover().status.get("peer-init").and_then(|s| s.get("state").as_str()),
        Some("offline"),
        "quiet probe alone must never fake connected state before real pass"
    );

    // Real pass now runs and authenticates full state.
    ts.sync.sync_background().await;
    assert_eq!(
        ts.sync.vol.lock_or_recover().status.get("peer-init").and_then(|s| s.get("state").as_str()),
        Some("paused")
    );
}

#[tokio::test]
async fn reconnect_switches_to_alternate_confirmed_address_and_verifies_id_before_token() {
    let ts = new_test_sync("alturl", &[("POCKETRISU_SYNC_PROBE_TIMEOUT_MS", "500")]);
    // Primary URL belongs to a DIFFERENT device (e.g., DHCP IP reassignment).
    let wrong_dev = spawn_mock_peer("some-other-device", "wrong-tok", true).await;
    // Secondary known URL is our real peer.
    let real_peer = spawn_mock_peer("peer-real", "secret-tok", true).await;
    save_test_peer(
        &ts.sync,
        "peer-real",
        &wrong_dev.url,
        &[&real_peer.url],
        "secret-tok",
    );

    // Put peer in quiet recovery due now.
    {
        let mut v = ts.sync.vol.lock_or_recover();
        let mut r = Retry::new();
        r.schedule_quiet(Instant::now() - Duration::from_secs(1), Some(1));
        v.retries.insert("peer-real".into(), r);
    }

    let _ = ts.sync.run_quiet_rediscovery_step().await;

    // Security invariant: wrong device must NEVER receive x-sync-token!
    assert!(wrong_dev.hello_hits.load(Ordering::SeqCst) >= 1);
    assert!(
        !wrong_dev.token_seen.load(Ordering::SeqCst),
        "pairing token must NEVER be sent to a device that failed pre-auth /hello ID check"
    );

    // Real peer on alternate known address was verified and promoted to primary URL.
    assert!(real_peer.hello_hits.load(Ordering::SeqCst) >= 1);
    assert!(real_peer.revision_hits.load(Ordering::SeqCst) >= 1);
    let saved_url = ts
        .sync
        .get_peers()
        .get("peer-real")
        .get("url")
        .as_str()
        .map(str::to_string);
    assert_eq!(saved_url.as_deref(), Some(real_peer.url.as_str()));
}

#[tokio::test]
async fn reconnect_warm_path_reassignment_falls_back_to_alternate_url() {
    let ts = new_test_sync("warmreassign", &[]);
    let wrong_dev = spawn_mock_peer("stranger-device", "stranger-tok", true).await;
    *wrong_dev.version_status.lock_or_recover() = Some(StatusCode::NOT_FOUND.as_u16());
    let real_peer = spawn_mock_peer("peer-warm", "tok-warm", true).await;
    let peer = save_test_peer(
        &ts.sync,
        "peer-warm",
        &wrong_dev.url,
        &[&real_peer.url],
        "tok-warm",
    );

    // Seed warm verified cache pointing at the now-reassigned primary URL.
    ts.sync
        .vol
        .lock_or_recover()
        .verified
        .insert("peer-warm".into(), (wrong_dev.url.clone(), Instant::now()));

    let (reached, remote, _ans) = ts.sync.connect(&peer).await.expect("must fail over to alternate URL");
    assert_eq!(remote.url, real_peer.url);
    assert_eq!(reached.get("url").as_str(), Some(real_peer.url.as_str()));
}

#[tokio::test]
async fn reconnect_rediscovers_moved_peer_via_lan_udp_with_pre_auth_id_verification() {
    // Pick an ephemeral UDP port for isolated discovery.
    let probe_sock = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    let disc_port = probe_sock.local_addr().unwrap().port();
    drop(probe_sock);
    let port_str = disc_port.to_string();

    let ts = new_test_sync(
        "udp",
        &[
            ("POCKETRISU_SYNC_DISCOVERY_PORT", &port_str),
            ("POCKETRISU_SYNC_RELOCATE_INTERVAL_MS", "0"),
            ("POCKETRISU_SYNC_PROBE_TIMEOUT_MS", "500"),
        ],
    );
    let dead_url = bind_unused_url().await;
    let real_peer = spawn_mock_peer("peer-moved", "tok-moved", true).await;
    let real_port: u16 = reqwest::Url::parse(&real_peer.url).unwrap().port().unwrap();
    let peer = save_test_peer(&ts.sync, "peer-moved", &dead_url, &[], "tok-moved");

    // Start a tiny UDP responder that answers discovery probes with the peer's new port.
    let udp_sock = tokio::net::UdpSocket::bind(("127.0.0.1", disc_port)).await.unwrap();
    let reply = serde_json::to_vec(&serde_json::json!({
        "app": APP_TAG,
        "deviceId": "peer-moved",
        "name": "Moved Peer",
        "port": real_port,
    }))
    .unwrap();
    let responder = tokio::spawn(async move {
        let mut buf = [0u8; 512];
        while let Ok((n, from)) = udp_sock.recv_from(&mut buf).await {
            if &buf[..n] == lan::PROBE {
                let _ = udp_sock.send_to(&reply, from).await;
            }
        }
    });

    let found = ts
        .sync
        .recover_probe_peer("peer-moved", &peer, Duration::from_secs(2))
        .await
        .expect("must relocate via LAN UDP and verify identity");
    responder.abort();

    assert_eq!(found, real_peer.url);
    assert!(real_peer.hello_hits.load(Ordering::SeqCst) >= 1);
    assert!(real_peer.revision_hits.load(Ordering::SeqCst) >= 1);
}

#[tokio::test]
async fn reconnect_manual_and_network_recovery_bypass_quiet_cooldown_immediately() {
    let ts = new_test_sync(
        "immediate",
        &[
            ("POCKETRISU_SYNC_QUIET_RETRY_MS", "60000"),
            ("POCKETRISU_SYNC_PROBE_TIMEOUT_MS", "500"),
        ],
    );
    let peer_srv = spawn_mock_peer("peer-imm", "tok-imm", false).await;
    save_test_peer(&ts.sync, "peer-imm", &peer_srv.url, &[], "tok-imm");

    // Put peer into long 60s quiet cooldown + offline_halted.
    {
        let mut v = ts.sync.vol.lock_or_recover();
        let mut r = Retry::new();
        r.schedule_quiet(Instant::now(), Some(60_000));
        v.retries.insert("peer-imm".into(), r);
        v.offline_halted = true;
    }

    // Bring peer online and simulate network-online event.
    peer_srv.online.store(true, Ordering::SeqCst);
    ts.sync.resume_offline_search();
    ts.sync.vol.lock_or_recover().network_restored = true;
    let started = Instant::now();
    ts.sync.sync_background().await;
    assert!(started.elapsed() < Duration::from_secs(3), "network recovery must not wait 60s");
    assert_eq!(
        ts.sync.vol.lock_or_recover().status.get("peer-imm").and_then(|s| s.get("state").as_str()),
        Some("paused")
    );

    // Now test manual sync bypassing a 60s quiet cooldown.
    {
        let mut v = ts.sync.vol.lock_or_recover();
        let mut r = Retry::new();
        r.schedule_quiet(Instant::now(), Some(60_000));
        v.retries.insert("peer-imm".into(), r);
        v.status.insert("peer-imm".into(), jsobj! {"state" => "offline"});
    }
    ts.sync.resume_offline_search();
    let started = Instant::now();
    ts.sync.sync_all().await;
    assert!(started.elapsed() < Duration::from_secs(3), "manual sync must not wait 60s");
    assert_eq!(
        ts.sync.vol.lock_or_recover().status.get("peer-imm").and_then(|s| s.get("state").as_str()),
        Some("paused")
    );
}

#[tokio::test]
async fn reconnect_prevents_retry_storms_while_another_peer_stays_active() {
    let ts = new_test_sync(
        "nostorm",
        &[
            ("POCKETRISU_SYNC_QUIET_RETRY_MS", "60000"),
            ("POCKETRISU_SYNC_PROBE_TIMEOUT_MS", "300"),
        ],
    );
    let peer_a = spawn_mock_peer("peer-online", "tok-on", true).await;
    let peer_b = spawn_mock_peer("peer-down", "tok-down", false).await;
    save_test_peer(&ts.sync, "peer-online", &peer_a.url, &[], "tok-on");
    save_test_peer(&ts.sync, "peer-down", &peer_b.url, &[], "tok-down");

    // Put peer_b in 60s quiet cooldown.
    {
        let mut v = ts.sync.vol.lock_or_recover();
        let mut r = Retry::new();
        r.schedule_quiet(Instant::now(), Some(60_000));
        v.retries.insert("peer-down".into(), r);
    }

    let peers = ts.sync.get_peers();
    for _ in 0..5 {
        ts.sync.sync_background().await;
        ts.sync.probe_activation(&peers, false);
    }
    tokio::time::sleep(Duration::from_millis(50)).await;

    assert_eq!(
        peer_b.hello_hits.load(Ordering::SeqCst),
        0,
        "cooling-down offline peer must not be hammered by background passes or probe_activation"
    );
    assert!(peer_a.version_hits.load(Ordering::SeqCst) >= 1);
    assert!(!ts.sync.is_offline_halted());
}

#[tokio::test]
async fn reconnect_respects_pause_update_hold_unpair_and_hard_auth_error() {
    let ts = new_test_sync("guards", &[("POCKETRISU_SYNC_PROBE_TIMEOUT_MS", "300")]);
    let peer_srv = spawn_mock_peer("peer-g", "tok-g", true).await;
    save_test_peer(&ts.sync, "peer-g", &peer_srv.url, &[], "tok-g");

    let arm_due = |sync: &Sync| {
        let mut v = sync.vol.lock_or_recover();
        let mut r = Retry::new();
        r.schedule_quiet(Instant::now() - Duration::from_secs(1), Some(1));
        v.retries.insert("peer-g".into(), r);
    };

    // 1. Paused: zero probes sent.
    arm_due(&ts.sync);
    ts.sync.set_meta("paused", &jsobj! {"at" => now_ms()});
    let _ = ts.sync.run_quiet_rediscovery_step().await;
    assert_eq!(peer_srv.hello_hits.load(Ordering::SeqCst), 0, "must not probe while paused");
    ts.sync.set_meta("paused", &Value::Null);

    // 2. Update hold: zero probes sent.
    arm_due(&ts.sync);
    ts.sync.update_hold.send_replace(Some(Instant::now() + Duration::from_secs(60)));
    let _ = ts.sync.run_quiet_rediscovery_step().await;
    assert_eq!(peer_srv.hello_hits.load(Ordering::SeqCst), 0, "must not probe during update hold");
    ts.sync.update_hold.send_replace(None);

    // 3. Hard 401 auth error: stops quiet probing and sets state="error" with lastError.
    arm_due(&ts.sync);
    *peer_srv.revision_status.lock_or_recover() = Some(401);
    let _ = ts.sync.run_quiet_rediscovery_step().await;
    {
        let v = ts.sync.vol.lock_or_recover();
        assert!(!v.retries.contains_key("peer-g"), "401 must clear quiet retries");
        assert_eq!(v.status.get("peer-g").and_then(|s| s.get("state").as_str()), Some("error"));
        assert!(v.status.get("peer-g").and_then(|s| s.get("lastError").as_str()).is_some());
    }
    let hits_after_401 = peer_srv.hello_hits.load(Ordering::SeqCst);
    let _ = ts.sync.run_quiet_rediscovery_step().await;
    assert_eq!(
        peer_srv.hello_hits.load(Ordering::SeqCst),
        hits_after_401,
        "must not keep probing after hard 401 error"
    );

    // 4. Unpair removes retries and sends zero probes.
    arm_due(&ts.sync);
    ts.sync.set_meta("peers", &Value::new_obj());
    let next = ts.sync.run_quiet_rediscovery_step().await;
    assert!(next.is_none());
    assert!(ts.sync.vol.lock_or_recover().retries.is_empty());
}

#[tokio::test]
async fn reconnect_standalone_long_poll_drop_does_not_disrupt_active_transfer() {
    let ts = new_test_sync("watchxfer", &[("POCKETRISU_SYNC_RETRY_DELAYS_MS", "20,20,20,20")]);
    let peer_srv = spawn_mock_peer("peer-tx", "tok-tx", true).await;
    peer_srv.watch_fail.store(true, Ordering::SeqCst);
    let peer = save_test_peer(&ts.sync, "peer-tx", &peer_srv.url, &[], "tok-tx");

    // Simulate an active transfer in progress for peer-tx.
    {
        let mut v = ts.sync.vol.lock_or_recover();
        v.status.insert("peer-tx".into(), jsobj! {"state" => "idle"});
        v.active_passes.insert("peer-tx".into());
    }

    let remote = ts.sync.remote_for(&peer, &peer_srv.url);
    ts.sync.watch_peer("peer-tx", &remote, Some(7));

    // Even if revision check fails while transfer is active, watch must not
    // call retry_link or flip status to offline.
    let watcher_id = ts
        .sync
        .vol
        .lock_or_recover()
        .watching
        .get("peer-tx")
        .map(|(_, _, h)| h.id());
    ts.sync.retry_link("peer-tx", remote.clone(), watcher_id);

    {
        let v = ts.sync.vol.lock_or_recover();
        assert!(!v.reconnecting.contains_key("peer-tx"), "active transfer must block watcher retry_link");
        assert_eq!(
            v.status.get("peer-tx").and_then(|s| s.get("state").as_str()),
            Some("idle"),
            "active transfer must not be marked offline by a standalone watch drop"
        );
    }

    // Also verify incoming transfer meter counts as active transfer.
    {
        let mut v = ts.sync.vol.lock_or_recover();
        v.active_passes.remove("peer-tx");
        assert!(!v.has_active_transfer("peer-tx"));
    }
    let req = Request::builder().uri("/api/sync/blobs/write").body(axum::body::Body::empty()).unwrap();
    let meter = ts.sync.incoming_meter(&jsobj! {"deviceId" => "peer-tx"}, &req);
    assert!(ts.sync.has_active_transfer("peer-tx"));
    drop(meter);
    assert!(!ts.sync.has_active_transfer("peer-tx"));
}

#[tokio::test]
async fn reconnect_offline_diagnostic_error_is_preserved_and_sanitized() {
    let ts = new_test_sync("diag", &[]);
    let dead_url = bind_unused_url().await;
    let peer = save_test_peer(&ts.sync, "peer-diag", &dead_url, &[], "super-secret-token");

    let err = ts.sync.sync_peer(peer, false).await.unwrap_err();
    assert!(err.offline);

    let status = ts.sync.vol.lock_or_recover().status.get("peer-diag").cloned().unwrap();
    assert_eq!(status.get("state").as_str(), Some("offline"));
    let last_err = status.get("lastError").as_str().expect("offline must preserve diagnostic lastError");
    assert!(!last_err.is_empty());

    let hist = ts.sync.meta("history").expect("history recorded");
    let first = hist.as_arr().unwrap().first().unwrap();
    assert_eq!(first.get("offline").as_bool(), Some(true));
    assert_eq!(first.get("error").as_str(), Some(last_err));

    // Sanitization check: strips control/bidi chars, redacts token, bounds length.
    let nasty = SyncError::offline(format!(
        "boom\r\n\u{202e} super-secret-token {}",
        "x".repeat(400)
    ));
    let sanitized = passes::diagnostic_error_for(&nasty, Some("super-secret-token"));
    let s = sanitized.as_str().unwrap();
    assert!(!s.contains('\r') && !s.contains('\n') && !s.contains('\u{202e}'));
    assert!(!s.contains("super-secret-token"));
    assert!(s.contains("[redacted]"));
    assert!(s.chars().count() <= 240);
}

#[tokio::test]
async fn reconnect_late_offline_result_cannot_delay_an_authenticated_recovery() {
    // Model the ordering when /watch and a simultaneous /version both
    // disconnect. The watch probe wins while the old pass is in LAN discovery.
    let ts = new_test_sync("late-offline", &[
        ("POCKETRISU_SYNC_RETRY_DELAYS_MS", "10,20,30,40"),
        ("POCKETRISU_SYNC_QUIET_RETRY_MS", "60000"),
    ]);
    let srv = spawn_mock_peer("back", "token", true).await;
    let peer = save_test_peer(&ts.sync, "back", &srv.url, &[], "token");
    let watch = tokio::spawn(std::future::pending::<()>());
    {
        let mut v = ts.sync.vol.lock_or_recover();
        v.watching.insert("back".into(), (srv.url.clone(), "token".into(), watch.abort_handle()));
        v.status.insert("back".into(), jsobj! {"state" => "idle"});
    }
    assert!(ts.sync.retry_link("back", ts.sync.remote_for(&peer, &srv.url), Some(watch.id())));
    tokio::time::timeout(Duration::from_secs(3), ts.sync.pass_wake.notified()).await.unwrap();
    watch.abort();
    // The old /version failure is delivered *after* a successful revision
    // probe but before the notified pass can acquire the single-flight slot.
    ts.sync.retry_offline_pass("back", &peer, false);
    {
        let v = ts.sync.vol.lock_or_recover();
        assert!(!v.retries["back"].quiet_cooling_down(Instant::now()));
        assert_eq!(v.status["back"].get("state").as_str(), Some("offline"));
    }
    ts.sync.sync_background().await;
    let v = ts.sync.vol.lock_or_recover();
    assert_eq!(v.status["back"].get("state").as_str(), Some("paused")); // real full /version
    assert!(!v.retries.contains_key("back"));
}

#[tokio::test]
async fn reconnect_does_not_fake_connected_when_probe_succeeds_but_full_version_fails() {
    let ts = new_test_sync("nofake", &[("POCKETRISU_SYNC_PROBE_TIMEOUT_MS", "500")]);
    let peer_srv = spawn_mock_peer("peer-flaky", "tok-flaky", true).await;
    // Pre-auth hello + ?revision=1 succeed, but full /api/sync/version fails with 503.
    *peer_srv.version_status.lock_or_recover() = Some(503);
    save_test_peer(&ts.sync, "peer-flaky", &peer_srv.url, &[], "tok-flaky");
    {
        let mut v = ts.sync.vol.lock_or_recover();
        let mut r = Retry::new();
        r.schedule_quiet(Instant::now() - Duration::from_secs(1), Some(1));
        v.retries.insert("peer-flaky".into(), r);
        v.status.insert("peer-flaky".into(), jsobj! {"state" => "offline"});
    }

    let _ = ts.sync.run_quiet_rediscovery_step().await;
    // Still not marked idle before real pass.
    assert_eq!(
        ts.sync.vol.lock_or_recover().status.get("peer-flaky").and_then(|s| s.get("state").as_str()),
        Some("offline")
    );

    // Real pass fails with 503 -> state must reflect real error, never "idle".
    ts.sync.sync_background().await;
    assert_eq!(
        ts.sync.vol.lock_or_recover().status.get("peer-flaky").and_then(|s| s.get("state").as_str()),
        Some("error")
    );
    let due_now = || {
        let mut v = ts.sync.vol.lock_or_recover();
        let r = v.retries.get_mut("peer-flaky").expect("a proxy outage remains retryable");
        assert!(r.is_quiet());
        r.schedule_quiet(Instant::now() - Duration::from_secs(1), Some(1));
    };
    due_now();
    *peer_srv.revision_status.lock_or_recover() = Some(502);
    ts.sync.run_quiet_rediscovery_step().await;
    due_now();
    *peer_srv.revision_status.lock_or_recover() = None;
    *peer_srv.version_status.lock_or_recover() = None;
    ts.sync.run_quiet_rediscovery_step().await;
    ts.sync.sync_background().await;
    let v = ts.sync.vol.lock_or_recover();
    assert!(!v.retries.contains_key("peer-flaky"));
    assert_eq!(v.status["peer-flaky"].get("state").as_str(), Some("paused")); // mock's actual state
}

#[tokio::test]
async fn reconnect_resolves_dual_offline_halted_across_two_real_sync_servers() {
    let dev_a = new_test_sync("dual-a", &[("POCKETRISU_SYNC_PROBE_TIMEOUT_MS", "1000")]);
    let dev_b = new_test_sync("dual-b", &[("POCKETRISU_SYNC_PROBE_TIMEOUT_MS", "1000")]);

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr_b = listener.local_addr().unwrap();
    let url_b = format!("http://{addr_b}");
    let app_b = dev_b.sync.lan_router();
    let srv_b = tokio::spawn(async move {
        let _ = axum::serve(listener, app_b).await;
    });

    // Pair dev_a -> dev_b with real hashed sync token.
    let token = "dual-recovery-token";
    let mut tokens = Value::new_obj();
    tokens.set(
        &sha256_hex(token),
        jsobj! {"deviceId" => dev_a.sync.device_id.as_str(), "name" => "DevA", "pairedAt" => now_ms()},
    );
    dev_b.sync.set_meta("tokens", &tokens);
    save_test_peer(&dev_a.sync, &dev_b.sync.device_id, &url_b, &[], token);

    // Put BOTH devices into offline_halted (simulating long disconnect on both sides).
    dev_a.sync.halt_offline_search();
    dev_b.sync.halt_offline_search();
    assert!(dev_a.sync.is_offline_halted());
    assert!(dev_b.sync.is_offline_halted());

    // Quiet rediscovery on Device A runs while halted and contacts Device B.
    let _ = dev_a.sync.run_quiet_rediscovery_step().await;

    assert!(!dev_a.sync.is_offline_halted(), "Device A must exit offline_halted on quiet hit");
    assert!(
        !dev_b.sync.is_offline_halted(),
        "Device B must exit offline_halted when Device A's authenticated quiet probe arrives"
    );

    srv_b.abort();
}

#[tokio::test]
async fn reconnect_transfer_retry_transitions_to_quiet_after_4_attempts_without_burst_loop() {
    let ts = new_test_sync(
        "xferquiet",
        &[
            ("POCKETRISU_SYNC_RETRY_DELAYS_MS", "15,15,15,15"),
            ("POCKETRISU_SYNC_QUIET_RETRY_MS", "5000"),
            ("POCKETRISU_SYNC_PROBE_TIMEOUT_MS", "200"),
        ],
    );
    let peer_srv = spawn_mock_peer("peer-xfer", "tok-xfer", true).await;
    let peer = save_test_peer(&ts.sync, "peer-xfer", &peer_srv.url, &[], "tok-xfer");
    let stopped = jsobj! {"peerId" => "peer-xfer", "phase" => "apply", "percent" => 50.0};

    // Exhaust the 4 fast transfer retry attempts (simulating /version OK while /apply keeps failing).
    for expected_attempt in 1..=4 {
        ts.sync.retry_transfer("peer-xfer", ts.sync.remote_for(&peer, &peer_srv.url), stopped.clone());
        let done = wait_until(Duration::from_secs(2), || {
            let v = ts.sync.vol.lock_or_recover();
            !v.reconnecting.contains_key("peer-xfer")
                && v.retries.get("peer-xfer").is_some_and(|r| r.attempt == expected_attempt)
        })
        .await;
        assert!(done, "fast transfer attempt {expected_attempt} should complete");
    }

    // 5th failure must NOT start another fast reconnecting burst — it must enter quiet mode.
    ts.sync.retry_transfer("peer-xfer", ts.sync.remote_for(&peer, &peer_srv.url), stopped.clone());
    {
        let v = ts.sync.vol.lock_or_recover();
        assert!(
            !v.reconnecting.contains_key("peer-xfer"),
            "must not re-enter fast reconnecting burst after 4 attempts"
        );
        let r = v.retries.get("peer-xfer").expect("retry state kept for quiet backoff");
        assert_eq!(r.attempt, 4);
        assert!(r.is_quiet());
        assert_eq!(r.stopped.as_ref().and_then(|s| s.get("phase").as_str()), Some("apply"));
    }
}

#[tokio::test]
async fn reconnect_fast_recovery_relocates_moved_peer_despite_default_60s_throttle() {
    let probe_sock = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    let disc_port = probe_sock.local_addr().unwrap().port();
    drop(probe_sock);
    let port_str = disc_port.to_string();

    // Keep the production 60s POCKETRISU_SYNC_RELOCATE_INTERVAL_MS default.
    let ts = new_test_sync(
        "relocfast",
        &[
            ("POCKETRISU_SYNC_DISCOVERY_PORT", &port_str),
            ("POCKETRISU_SYNC_RELOCATE_INTERVAL_MS", "60000"),
            ("POCKETRISU_SYNC_RETRY_DELAYS_MS", "80,120,120,120"),
            ("POCKETRISU_SYNC_PROBE_TIMEOUT_MS", "250"),
        ],
    );
    let dead_url = bind_unused_url().await;
    let peer = save_test_peer(&ts.sync, "peer-reloc", &dead_url, &[], "tok-reloc");
    let stopped = jsobj! {"peerId" => "peer-reloc", "phase" => "files", "percent" => 40.0};

    // Start fast recovery while the moved peer is not up yet: attempt 1 records
    // vol.relocated_at["peer-reloc"] and fails UDP discovery.
    ts.sync.retry_transfer("peer-reloc", ts.sync.remote_for(&peer, &dead_url), stopped);
    let tried_first_udp = wait_until(Duration::from_secs(2), || {
        ts.sync.vol.lock_or_recover().relocated_at.contains_key("peer-reloc")
    })
    .await;
    assert!(tried_first_udp, "attempt 1 should record initial UDP relocation probe");

    // Bring up the moved peer on a new port + UDP responder after attempt 1 began.
    tokio::time::sleep(Duration::from_millis(200)).await;
    let moved_peer = spawn_mock_peer("peer-reloc", "tok-reloc", true).await;
    let moved_port = reqwest::Url::parse(&moved_peer.url).unwrap().port().unwrap();
    let udp_sock = tokio::net::UdpSocket::bind(("127.0.0.1", disc_port)).await.unwrap();
    let reply = serde_json::to_vec(&serde_json::json!({
        "app": APP_TAG,
        "deviceId": "peer-reloc",
        "name": "Moved Peer",
        "port": moved_port,
    }))
    .unwrap();
    let responder = tokio::spawn(async move {
        let mut buf = [0u8; 512];
        while let Ok((n, from)) = udp_sock.recv_from(&mut buf).await {
            if &buf[..n] == lan::PROBE {
                let _ = udp_sock.send_to(&reply, from).await;
            }
        }
    });

    // Attempts 2..=4 must NOT be blocked by the 60s throttle; they must find
    // the moved peer and promote its verified URL before falling into quiet mode.
    let relocated = wait_until(Duration::from_secs(5), || {
        ts.sync
            .get_peers()
            .get("peer-reloc")
            .get("url")
            .as_str()
            == Some(moved_peer.url.as_str())
    })
    .await;
    assert!(relocated, "fast recovery must relocate moved peer despite 60s default throttle");
    let finished = wait_until(Duration::from_secs(2), || {
        !ts.sync.vol.lock_or_recover().reconnecting.contains_key("peer-reloc")
    })
    .await;
    assert!(finished);
    assert!(
        !ts.sync.vol.lock_or_recover().retries.get("peer-reloc").is_some_and(Retry::is_quiet),
        "relocated peer must not drop into quiet mode"
    );

    // Also verify ready-screen quiet rediscovery relocates at 12s (not 60s)
    // while busy-screen background quiet keeps the 60s throttle.
    save_test_peer(&ts.sync, "peer-reloc", &dead_url, &[], "tok-reloc");
    {
        let mut v = ts.sync.vol.lock_or_recover();
        v.presence.report("s1".into(), "other", now_ms(), 1.0, false);
        v.relocated_at.insert("peer-reloc".into(), now_ms() - 13_000.0);
        let mut r = Retry::new();
        r.schedule_quiet(Instant::now() - Duration::from_secs(1), Some(1));
        v.retries.insert("peer-reloc".into(), r);
    }
    let _ = ts.sync.run_quiet_rediscovery_step().await;
    assert_eq!(
        ts.sync.get_peers().get("peer-reloc").get("url").as_str(),
        Some(dead_url.as_str()),
        "busy background quiet rediscovery must keep 60s UDP throttle"
    );

    {
        let mut v = ts.sync.vol.lock_or_recover();
        v.presence.report("s1".into(), "home", now_ms(), 2.0, true);
        v.relocated_at.insert("peer-reloc".into(), now_ms() - 13_000.0);
        let mut r = Retry::new();
        r.schedule_quiet(Instant::now() - Duration::from_secs(1), Some(1));
        v.retries.insert("peer-reloc".into(), r);
    }
    let _ = ts.sync.run_quiet_rediscovery_step().await;
    responder.abort();
    assert_eq!(
        ts.sync.get_peers().get("peer-reloc").get("url").as_str(),
        Some(moved_peer.url.as_str()),
        "visible ready quiet rediscovery must relocate after 12s instead of waiting 60s"
    );
}

#[tokio::test]
async fn reconnect_inbound_peer_contact_wakes_quiet_peer_without_ping_pong() {
    let ts = new_test_sync(
        "inboundwake",
        &[
            ("POCKETRISU_SYNC_QUIET_RETRY_MS", "60000"),
            ("POCKETRISU_SYNC_PROBE_TIMEOUT_MS", "300"),
        ],
    );
    let peer_b = spawn_mock_peer("peer-b", "tok-b-out", true).await;
    let peer_c = spawn_mock_peer("peer-c", "tok-c-out", false).await;
    save_test_peer(&ts.sync, "peer-b", &peer_b.url, &[], "tok-b-out");
    save_test_peer(&ts.sync, "peer-c", &peer_c.url, &[], "tok-c-out");

    let mut tokens = Value::new_obj();
    tokens.set(
        &sha256_hex("tok-b-in"),
        jsobj! {"deviceId" => "peer-b", "name" => "PeerB", "pairedAt" => now_ms()},
    );
    ts.sync.set_meta("tokens", &tokens);

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = ts.sync.lan_router();
    let srv = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    setup::start(&ts.sync);

    // Case 1: Both peers in 60s quiet cooldown and offline_halted == true.
    {
        let mut v = ts.sync.vol.lock_or_recover();
        let mut rb = Retry::new();
        rb.schedule_quiet(Instant::now(), Some(60_000));
        v.retries.insert("peer-b".into(), rb);
        v.status.insert("peer-b".into(), jsobj! {"state" => "offline"});
        let mut rc = Retry::new();
        rc.schedule_quiet(Instant::now(), Some(60_000));
        v.retries.insert("peer-c".into(), rc);
        v.status.insert("peer-c".into(), jsobj! {"state" => "offline"});
        v.offline_halted = true;
    }

    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let resp = client
        .get(format!("http://{addr}/api/sync/version?revision=1"))
        .header(TOKEN_HEADER, "tok-b-in")
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    let woke_b = wait_until(Duration::from_secs(3), || {
        let v = ts.sync.vol.lock_or_recover();
        !v.offline_halted
            && v.status.get("peer-b").and_then(|s| s.get("state").as_str()) == Some("paused")
            && !v.retries.contains_key("peer-b")
    })
    .await;
    assert!(woke_b, "inbound contact from peer-b must clear its quiet cooldown and wake outbound pass");
    assert!(peer_b.version_hits.load(Ordering::SeqCst) >= 1);
    assert_eq!(
        peer_c.hello_hits.load(Ordering::SeqCst),
        0,
        "unrelated cooling-down offline peer-c must not be hammered"
    );

    // Case 2: offline_halted == false (another peer online), peer-b back in 60s quiet cooldown.
    let before_hits = peer_b.version_hits.load(Ordering::SeqCst);
    {
        let mut v = ts.sync.vol.lock_or_recover();
        v.watching.clear();
        let mut rb = Retry::new();
        rb.schedule_quiet(Instant::now(), Some(60_000));
        v.retries.insert("peer-b".into(), rb);
        v.status.insert("peer-b".into(), jsobj! {"state" => "offline"});
        v.offline_halted = false;
    }
    let resp = client
        .get(format!("http://{addr}/api/sync/version?revision=1"))
        .header(TOKEN_HEADER, "tok-b-in")
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);

    let woke_b_not_halted = wait_until(Duration::from_secs(3), || {
        peer_b.version_hits.load(Ordering::SeqCst) > before_hits
            && ts.sync.vol.lock_or_recover().status.get("peer-b").and_then(|s| s.get("state").as_str())
                == Some("paused")
    })
    .await;
    assert!(woke_b_not_halted, "inbound contact must wake quiet peer even when offline_halted is false");

    // Case 3: One-way reachability (peer-b calls us repeatedly, but outbound to peer-b fails).
    // Must wake at most once and NOT ping-pong on subsequent inbound requests.
    *peer_b.version_status.lock_or_recover() = Some(503);
    {
        let mut v = ts.sync.vol.lock_or_recover();
        for (_, (_, _, task)) in v.watching.drain() {
            task.abort();
        }
        let mut rb = Retry::new();
        rb.schedule_quiet(Instant::now(), Some(60_000));
        v.retries.insert("peer-b".into(), rb);
        v.status.insert("peer-b".into(), jsobj! {"state" => "offline"});
    }
    let _ = client
        .get(format!("http://{addr}/api/sync/version?revision=1"))
        .header(TOKEN_HEADER, "tok-b-in")
        .send()
        .await
        .unwrap();
    // Wait for that single outbound attempt to fail and reschedule quiet cooldown.
    let cooled_down = wait_until(Duration::from_secs(3), || {
        let v = ts.sync.vol.lock_or_recover();
        v.retries.get("peer-b").is_some_and(|r| r.quiet_cooling_down(Instant::now()))
    })
    .await;
    assert!(cooled_down, "failed outbound pass should return peer-b to quiet cooldown");
    let hits_after_first = peer_b.version_hits.load(Ordering::SeqCst);

    // Burst of 5 inbound requests must NOT trigger additional outbound probes.
    for _ in 0..5 {
        let r = client
            .get(format!("http://{addr}/api/sync/version?revision=1"))
            .header(TOKEN_HEADER, "tok-b-in")
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::OK);
    }
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(
        peer_b.version_hits.load(Ordering::SeqCst),
        hits_after_first,
        "repeated inbound requests during one-way outage must not cause outbound ping-pong"
    );

    srv.abort();
}

#[tokio::test]
async fn reconnect_flaky_gateway_preserves_quiet_backoff_without_restarting_4_attempt_burst() {
    let ts = new_test_sync(
        "flaky4",
        &[
            ("POCKETRISU_SYNC_RETRY_DELAYS_MS", "20,20,20,20"),
            ("POCKETRISU_SYNC_PROBE_TIMEOUT_MS", "400"),
        ],
    );
    let peer_srv = spawn_mock_peer("peer-gw", "tok-gw", true).await;
    // Lightweight probe (?revision=1) returns 200, full /version returns 503.
    *peer_srv.version_status.lock_or_recover() = Some(503);
    let peer = save_test_peer(&ts.sync, "peer-gw", &peer_srv.url, &[], "tok-gw");

    // Simulate 4 fast attempts exhausted > 60s ago and 1st quiet backoff (15s) now due.
    {
        let mut v = ts.sync.vol.lock_or_recover();
        v.presence.report("chat".into(), "other", now_ms(), 1.0, false);
        let mut r = Retry::new();
        r.started = Instant::now() - Duration::from_secs(65);
        r.attempt = 4;
        r.schedule_quiet(Instant::now() - Duration::from_secs(16), None);
        v.retries.insert("peer-gw".into(), r);
        v.status.insert("peer-gw".into(), jsobj! {"state" => "offline"});
    }

    // Quiet probe succeeds on ?revision=1: must release peer for one pass WITHOUT
    // resetting quiet, quiet_attempt, or attempt.
    let _ = ts.sync.run_quiet_rediscovery_step().await;
    {
        let v = ts.sync.vol.lock_or_recover();
        let r = v.retries.get("peer-gw").expect("retry state preserved after lightweight probe");
        assert!(r.is_quiet(), "lightweight probe alone must keep quiet flag set");
        assert_eq!(r.attempt, 4);
        assert!(!r.quiet_cooling_down(Instant::now()), "peer must be eligible for woken pass");
        assert!(!r.quiet_due(Instant::now()), "must not tight-loop quiet probes while pass wakes");
    }

    // Full pass fails with 503 -> must advance quiet backoff to 30s (tier 2), not reset to 15s.
    ts.sync.sync_background().await;
    {
        let v = ts.sync.vol.lock_or_recover();
        assert!(!v.reconnecting.contains_key("peer-gw"));
        let r = v.retries.get("peer-gw").expect("retry state retained");
        assert!(r.is_quiet());
        assert_eq!(r.attempt, 4);
        let remaining = r.next_quiet_at().expect("quiet scheduled").saturating_duration_since(Instant::now());
        assert!(
            remaining > Duration::from_secs(20),
            "backoff must advance to 30s tier instead of resetting to 15s (remaining={remaining:?})"
        );
    }

    // Simulate mid-transfer failure (retry_transfer) after lightweight probe released the peer,
    // with started > 60s ago: must NOT reset Retry::new() or spin a new 4-attempt burst.
    {
        let mut v = ts.sync.vol.lock_or_recover();
        let r = v.retries.get_mut("peer-gw").unwrap();
        r.release_quiet_for_pass(Instant::now());
    }
    let stopped = jsobj! {"peerId" => "peer-gw", "phase" => "apply", "percent" => 60.0};
    ts.sync.retry_transfer("peer-gw", ts.sync.remote_for(&peer, &peer_srv.url), stopped);
    {
        let v = ts.sync.vol.lock_or_recover();
        assert!(
            !v.reconnecting.contains_key("peer-gw"),
            "must NOT restart a 4-attempt fast burst after 60s when attempts were exhausted"
        );
        let r = v.retries.get("peer-gw").expect("retry state retained");
        assert!(r.is_quiet());
        assert_eq!(r.attempt, 4);
        let remaining = r.next_quiet_at().expect("quiet scheduled").saturating_duration_since(Instant::now());
        assert!(
            remaining > Duration::from_secs(45),
            "backoff must advance to 60s tier (remaining={remaining:?})"
        );
    }
}

#[tokio::test]
async fn reconnect_inbound_transfer_during_recovery_and_watch_drop_does_not_strand_offline() {
    let ts = new_test_sync(
        "inboundxfer",
        &[
            ("POCKETRISU_SYNC_RETRY_DELAYS_MS", "80,80,80,80"),
            ("POCKETRISU_SYNC_QUIET_RETRY_MS", "5000"),
            ("POCKETRISU_SYNC_PROBE_TIMEOUT_MS", "300"),
        ],
    );
    let peer_srv = spawn_mock_peer("peer-inb", "tok-inb", true).await;
    let peer = save_test_peer(&ts.sync, "peer-inb", &peer_srv.url, &[], "tok-inb");

    // 1. Standalone watch drop while an inbound meter is active must return false
    //    so watch_peer stays alive instead of dropping the watch and stranding offline.
    let dummy_watch = tokio::spawn(std::future::pending::<()>());
    let watch_id = dummy_watch.id();
    {
        let mut v = ts.sync.vol.lock_or_recover();
        v.status.insert("peer-inb".into(), jsobj! {"state" => "idle"});
        v.watching.insert(
            "peer-inb".into(),
            (peer_srv.url.clone(), "tok-inb".into(), dummy_watch.abort_handle()),
        );
    }
    let req = Request::builder().uri("/api/sync/blobs/read").body(axum::body::Body::empty()).unwrap();
    let meter = ts.sync.incoming_meter(&jsobj! {"deviceId" => "peer-inb"}, &req);
    assert!(
        !ts.sync.retry_link("peer-inb", ts.sync.remote_for(&peer, &peer_srv.url), Some(watch_id)),
        "watch drop during active inbound transfer must be deferred"
    );
    {
        let v = ts.sync.vol.lock_or_recover();
        assert!(v.watching.contains_key("peer-inb"));
        assert!(!v.reconnecting.contains_key("peer-inb"));
        assert_eq!(v.status.get("peer-inb").and_then(|s| s.get("state").as_str()), Some("idle"));
    }
    drop(meter);

    // 2. Start fast recovery, then overlap an inbound blobs/read meter across the
    //    first retry wake: must NOT probe while meter is held, and once released must
    //    resume recovery instead of silently exiting with no watch and no quiet timer.
    assert!(ts.sync.retry_link("peer-inb", ts.sync.remote_for(&peer, &peer_srv.url), Some(watch_id)));
    let req2 = Request::builder().uri("/api/sync/blobs/read").body(axum::body::Body::empty()).unwrap();
    let meter2 = ts.sync.incoming_meter(&jsobj! {"deviceId" => "peer-inb"}, &req2);
    tokio::time::sleep(Duration::from_millis(220)).await;
    assert_eq!(
        peer_srv.hello_hits.load(Ordering::SeqCst),
        0,
        "start_recovery must not probe peer while an inbound transfer is active"
    );
    drop(meter2);

    let recovered = wait_until(Duration::from_secs(3), || {
        let v = ts.sync.vol.lock_or_recover();
        !v.reconnecting.contains_key("peer-inb") && peer_srv.revision_hits.load(Ordering::SeqCst) >= 1
    })
    .await;
    assert!(recovered, "start_recovery must resume and probe once inbound transfer ends");

    // 3. If an inbound transfer outlasts the short wait budget (>2s), start_recovery
    //    must exit into quiet mode (is_quiet == true) rather than leaving peer stranded.
    peer_srv.online.store(false, Ordering::SeqCst);
    let stopped = jsobj! {"peerId" => "peer-inb", "phase" => "files", "percent" => 10.0};
    ts.sync.vol.lock_or_recover().retries.remove("peer-inb");
    ts.sync.retry_transfer("peer-inb", ts.sync.remote_for(&peer, &peer_srv.url), stopped);
    let req3 = Request::builder().uri("/api/sync/blobs/read").body(axum::body::Body::empty()).unwrap();
    let meter3 = ts.sync.incoming_meter(&jsobj! {"deviceId" => "peer-inb"}, &req3);
    let fell_back_to_quiet = wait_until(Duration::from_secs(4), || {
        let v = ts.sync.vol.lock_or_recover();
        !v.reconnecting.contains_key("peer-inb")
            && v.retries.get("peer-inb").is_some_and(Retry::is_quiet)
    })
    .await;
    drop(meter3);
    assert!(
        fell_back_to_quiet,
        "long inbound transfer during start_recovery must transition to quiet recovery, never strand offline"
    );
}

#[tokio::test]
async fn reconnect_presence_home_sync_and_rest_shortens_quiet_backoff_immediately() {
    let ts = new_test_sync("shortback", &[("POCKETRISU_SYNC_PROBE_TIMEOUT_MS", "300")]);
    let dead_url = bind_unused_url().await;
    save_test_peer(&ts.sync, "peer-p", &dead_url, &[], "tok-p");

    let jwt = ts.sync.state.auth.create_jwt();
    let post_presence = |sync: &Arc<Sync>, payload: Value| {
        let sync = sync.clone();
        let jwt = jwt.clone();
        async move {
            let body = crate::jsjson::to_vec(&payload);
            let req = Request::builder()
                .method("POST")
                .uri("/api/sync/presence")
                .header("risu-auth", jwt)
                .header("content-type", "application/json")
                .header("content-length", body.len().to_string())
                .header("x-session-id", "sess-1")
                .body(axum::body::Body::from(body))
                .unwrap();
            let resp = presence(Extension(SyncRef(Arc::downgrade(&sync))), req).await;
            assert_eq!(resp.status(), StatusCode::OK);
        }
    };

    // Start in chat ("other") with a 60s quiet backoff.
    post_presence(&ts.sync, jsobj! {"screen" => "other", "serial" => 1.0, "flushed" => false}).await;
    {
        let mut v = ts.sync.vol.lock_or_recover();
        let mut r = Retry::new();
        r.schedule_quiet(Instant::now(), Some(60_000));
        v.retries.insert("peer-p".into(), r);
    }

    // Moving to "home" without resume/saved/resting must pull next_quiet_at to <= 6s.
    post_presence(&ts.sync, jsobj! {"screen" => "home", "serial" => 2.0, "flushed" => true}).await;
    {
        let v = ts.sync.vol.lock_or_recover();
        let rem = v.retries["peer-p"]
            .next_quiet_at()
            .expect("quiet deadline kept")
            .saturating_duration_since(Instant::now());
        assert!(
            rem <= Duration::from_millis(READY_RECHECK_MS + 500),
            "moving to home must clamp 60s quiet backoff to <=6s (rem={rem:?})"
        );
    }

    // Ordinary heartbeat on the same screen must NOT reset an already-short deadline.
    let short_deadline = Instant::now() + Duration::from_secs(2);
    {
        let mut v = ts.sync.vol.lock_or_recover();
        v.retries.get_mut("peer-p").unwrap().clamp_quiet_deadline(short_deadline);
    }
    post_presence(&ts.sync, jsobj! {"screen" => "home", "serial" => 3.0, "flushed" => true}).await;
    {
        let v = ts.sync.vol.lock_or_recover();
        assert_eq!(v.retries["peer-p"].next_quiet_at(), Some(short_deadline));
    }

    // Moving from "other" to "sync" settings must also pull next_quiet_at to <= 6s.
    post_presence(&ts.sync, jsobj! {"screen" => "other", "serial" => 4.0, "flushed" => false}).await;
    {
        let mut v = ts.sync.vol.lock_or_recover();
        v.retries.get_mut("peer-p").unwrap().schedule_quiet(Instant::now(), Some(60_000));
    }
    post_presence(&ts.sync, jsobj! {"screen" => "sync", "serial" => 5.0, "flushed" => true}).await;
    {
        let v = ts.sync.vol.lock_or_recover();
        let rem = v.retries["peer-p"]
            .next_quiet_at()
            .expect("quiet deadline kept")
            .saturating_duration_since(Instant::now());
        assert!(
            rem <= Duration::from_millis(READY_RECHECK_MS + 500),
            "moving to sync settings must clamp 60s quiet backoff to <=6s (rem={rem:?})"
        );
    }

    // Entering rest via presence (resting: true, offline_halted == false) must clamp to <= 6s.
    post_presence(&ts.sync, jsobj! {"screen" => "other", "serial" => 6.0, "flushed" => false}).await;
    {
        let mut v = ts.sync.vol.lock_or_recover();
        v.retries.get_mut("peer-p").unwrap().schedule_quiet(Instant::now(), Some(60_000));
    }
    post_presence(&ts.sync, jsobj! {"screen" => "hidden", "serial" => 7.0, "flushed" => true, "resting" => true}).await;
    {
        let v = ts.sync.vol.lock_or_recover();
        let rem = v.retries["peer-p"]
            .next_quiet_at()
            .expect("quiet deadline kept")
            .saturating_duration_since(Instant::now());
        assert!(
            rem <= Duration::from_millis(READY_RECHECK_MS + 500),
            "entering rest via presence must clamp 60s quiet backoff to <=6s (rem={rem:?})"
        );
    }

    // Entering rest via rest_after_save must also clamp 60s quiet backoff to <= 6s.
    post_presence(&ts.sync, jsobj! {"screen" => "other", "serial" => 8.0, "flushed" => false}).await;
    {
        let mut v = ts.sync.vol.lock_or_recover();
        v.retries.get_mut("peer-p").unwrap().schedule_quiet(Instant::now(), Some(60_000));
    }
    ts.sync.rest_after_save("sess-1", Some(9.0));
    {
        let v = ts.sync.vol.lock_or_recover();
        let rem = v.retries["peer-p"]
            .next_quiet_at()
            .expect("quiet deadline kept")
            .saturating_duration_since(Instant::now());
        assert!(
            rem <= Duration::from_millis(READY_RECHECK_MS + 500),
            "entering rest via rest_after_save must clamp 60s quiet backoff to <=6s (rem={rem:?})"
        );
    }

    // Phone network recovery via wake_after_route_change resets exhausted attempts,
    // aborts stale recovery, clears offline_halted and relocated_at immediately.
    {
        let mut v = ts.sync.vol.lock_or_recover();
        let r = v.retries.get_mut("peer-p").unwrap();
        r.attempt = 4;
        r.schedule_quiet(Instant::now(), Some(60_000));
        v.offline_halted = true;
        v.relocated_at.insert("peer-p".into(), now_ms());
    }
    ts.sync.wake_after_route_change();
    {
        let v = ts.sync.vol.lock_or_recover();
        assert!(!v.offline_halted);
        assert!(v.network_restored);
        assert!(v.relocated_at.is_empty());
        let r = v.retries.get("peer-p").unwrap();
        assert_eq!(r.attempt, 0);
        assert!(!r.is_quiet());
        assert_eq!(r.next_quiet_at(), None);
    }
}
