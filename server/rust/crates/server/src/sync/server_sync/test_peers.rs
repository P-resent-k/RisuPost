//! Temporary, isolated, loopback-only peers for exercising the real HTTP routes.
use super::*;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

struct TestDir(PathBuf);

impl Drop for TestDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub(super) struct TestNode {
    pub(super) sync: Arc<Sync>,
    // The database must close before deleting its directory on Windows.
    _dir: TestDir,
}

impl Drop for TestNode {
    fn drop(&mut self) {
        self.sync.state.stopping.store(true, Ordering::SeqCst);
        self.sync.lan.disable();
        let mut v = self.sync.vol.lock_or_recover();
        for (_, (_, _, task)) in v.watching.drain() { task.abort(); }
        for (_, task) in v.reconnecting.drain() { task.abort(); }
    }
}

pub(super) fn new_node(tag: &str) -> TestNode {
    static SEQ: AtomicUsize = AtomicUsize::new(1);
    let n = SEQ.fetch_add(1, Ordering::SeqCst);
    let dir = std::env::temp_dir().join(format!("rp-seg-test-{tag}-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(dir.join("save")).unwrap();
    let device_id = format!("dev-{tag}-{n}");
    std::fs::write(dir.join("save").join("__instance_id"), &device_id).unwrap();

    let env: HashMap<String, String> = [
        ("PORT", "0"),
        ("POCKETRISU_HOST", "127.0.0.1"),
        ("RISU_UPDATE_CHECK", "false"),
        ("RISU_TUNNEL_DISABLED", "true"),
        ("POCKETRISU_SYNC_INTERVAL_MS", "3600000"),
        ("RISUPOST_DEFAULT_DATA_DIR", &dir.to_string_lossy()),
    ]
    .into_iter()
    .map(|(k, v)| (k.to_string(), v.to_string()))
    .collect();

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
        format!("Seg-{tag}"),
        lan::discovery_port(&state.cfg.env),
    ));
    let sync = Arc::new(Sync {
        state,
        device_id,
        device_name: format!("Seg-{tag}"),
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
    TestNode { sync, _dir: TestDir(dir) }
}

pub(super) async fn spawn_peer_server(node: &TestNode) -> (String, tokio::task::JoinHandle<()>) {
    let app = peer_routes(Router::new())
        .layer(Extension(SyncRef(Arc::downgrade(&node.sync))))
        .with_state(node.sync.state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    (format!("http://{addr}"), handle)
}

pub(super) fn pair_nodes(client_node: &TestNode, server_node: &TestNode, server_url: &str, token: &str) -> Remote {
    let mut tokens = server_node
        .sync
        .meta("tokens")
        .filter(|t| t.is_obj())
        .unwrap_or_else(Value::new_obj);
    tokens.set(
        &sha256_hex(token),
        jsobj! {
            "deviceId" => client_node.sync.device_id.as_str(),
            "name" => client_node.sync.device_name.as_str(),
            "pairedAt" => now_ms(),
        },
    );
    server_node.sync.set_meta("tokens", &tokens);

    let peer = jsobj! {
        "id" => server_node.sync.device_id.as_str(),
        "name" => server_node.sync.device_name.as_str(),
        "url" => server_url,
        "urls" => Value::from(vec![Value::from(server_url)]),
        "token" => token,
    };
    client_node.sync.save_peer(&peer);
    client_node.sync.remote_for(&peer, server_url)
}
