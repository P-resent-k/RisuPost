//! Building the routes and the sync state, and the background loops.

use super::*;

/// The sync routes (peer + UI) and `/api/session/release`; starts the
/// background loop. Call once, inside the runtime (from `routes::router`).
pub fn router(state: &AppState) -> Router<AppState> {
    let device_id = std::fs::read_to_string(state.cfg.save_dir().join("__instance_id")).map(|s| s.trim().to_string()).unwrap_or_default();
    let device_name = state.cfg.env.get("POCKETRISU_DEVICE_NAME").filter(|s| !s.is_empty()).cloned().unwrap_or_else(hostname);
    // A moved LAN address can now belong to a different device. Never
    // forward pairing headers/passwords through HTTP redirects or a proxy.
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .tcp_nodelay(true)
        .tcp_keepalive(Duration::from_secs(15))
        .pool_max_idle_per_host(6)
        .pool_idle_timeout(Duration::from_secs(60))
        .connect_timeout(Duration::from_secs(12))
        .build()
        .expect("sync HTTP client");
    let lan = Arc::new(Lan::new(APP_TAG, device_id.clone(), device_name.clone(), lan::discovery_port(&state.cfg.env)));
    let sync = Arc::new(Sync {
        state: state.clone(),
        device_id,
        device_name,
        client,
        vol: Mutex::new(Vol::default()),
        meta_lock: Mutex::new(()),
        cache: Mutex::new(DecodedCache::default()),
        lan,
        update_hold: tokio::sync::watch::channel(None).0,
        running: Mutex::new(None),
        question_wake: Arc::new(tokio::sync::Notify::new()),
        peer_event: tokio::sync::watch::channel(crate::auth::now_ms() as u64).0,
        ui_event: tokio::sync::watch::channel(crate::auth::now_ms() as u64).0,
        pass_wake: Arc::new(tokio::sync::Notify::new()),
        standby_wake: Arc::new(tokio::sync::Notify::new()),
        quiet_wake: Arc::new(tokio::sync::Notify::new()),
        weak: Mutex::new(Weak::new()),
    });
    *sync.weak.lock_or_recover() = Arc::downgrade(&sync);
    let relay = sync.meta("settings").is_some_and(|v| v.get("relay").as_bool() == Some(true));
    let persisted_received = sync.meta("receivedTicket").as_ref().and_then(handoff::ticket);
    {
        let mut vol = sync.vol.lock_or_recover();
        vol.presence.relay = relay;
        vol.received = persisted_received;
    }
    // Memory pressure (memory.rs release_memory): drop the decoded database
    // and hash caches; the next pass rebuilds them. Never blocks.
    {
        let weak = Arc::downgrade(&sync);
        crate::memory::add_releaser(move || match weak.upgrade() {
            Some(s) => {
                if let Ok(mut c) = s.cache.try_lock() {
                    *c = DecodedCache::default();
                }
                if let Ok(v) = s.vol.try_lock() {
                    let catalog = v.file_catalog.clone();
                    drop(v);
                    if let Ok(mut c) = catalog.try_lock() { c.evict(); };
                }
                true
            }
            None => false,
        });
    }
    if tokio::runtime::Handle::try_current().is_ok() {
        start(&sync);
    }
    let r = peer_routes(Router::new())
        .route("/api/sync/status", get(status_route))
        .route("/api/sync/activity", get(activity::activity_route))
        .route("/api/sync/handoff-draft", post(draft::local_draft))
        .route("/api/sync/events/{last}", get(events_route))
        .route("/api/sync/peers", post(peers_add))
        .route("/api/sync/peers/{id}", delete(peers_delete))
        .route("/api/sync/peers/{id}/urls", post(peers_urls))
        .route("/api/sync/peers/{id}/first-sync", post(peers_first_sync))
        .route("/api/sync/probe", post(probe_route))
        .route("/api/sync/history", get(history))
        .route("/api/sync/run", post(run_route))
        .route("/api/sync/answer", post(answer))
        .route("/api/sync/settings", post(settings))
        .route("/api/sync/presence", post(presence))
        .route("/api/sync/update-hold", post(update_hold))
        .route("/api/sync/pause", post(pause))
        .route("/api/sync/continue", post(continue_home))
        .route("/api/sync/home-update", post(home_delta::update))
        .route("/api/sync/lan", get(lan_get).post(lan_post))
        .route("/api/sync/undo", post(undo))
        .route("/api/sync/discover", post(discover))
        .route("/api/session/release", post(session_release));
    // The main router owns the only strong reference.
    r.layer(Extension(SyncRef(Arc::downgrade(&sync)))).layer(Extension(SyncOwner(sync)))
}

#[derive(Clone)]
struct SyncOwner(#[allow(dead_code)] Arc<Sync>);

fn hostname() -> String {
    std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")).ok().filter(|s| !s.is_empty()).unwrap_or_else(|| {
        std::fs::read_to_string("/proc/sys/kernel/hostname").map(|s| s.trim().to_string()).unwrap_or_else(|_| "localhost".into())
    })
}

pub(super) fn start(sync: &Arc<Sync>) {
    if cfg!(any(target_os = "android", target_os = "ios")) {
        let weak = Arc::downgrade(sync);
        let mut network = crate::app_shell::network_events();
        let mut epoch = *network.borrow_and_update();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    changed = network.changed() => if changed.is_err() { return; },
                    _ = tokio::time::sleep(Duration::from_secs(60)) => {
                        if weak.strong_count() == 0 { return; }
                        continue;
                    }
                }
                // Let addresses and DNS settle. The latest event is enough.
                tokio::time::sleep(Duration::from_millis(250)).await;
                let current = *network.borrow_and_update();
                let changed_route = std::mem::replace(&mut epoch, current) != current;
                let Some(s) = weak.upgrade() else { return };
                if s.locked() || s.updating() || s.state.stopping.load(std::sync::atomic::Ordering::SeqCst) { continue; }
                if !changed_route {
                    if crate::app_shell::screen_visible() {
                        // The WebView can still be paused. Wake only pending
                        // probes. The rediscovery loop checks explicit pause.
                        s.advance_quiet_discovery(Instant::now());
                    }
                    continue;
                }
                if s.blocking(|s| s.paused_since().is_none() && s.has_partners()).await {
                    s.wake_after_route_change();
                }
            }
        });
    }
    let interval = env_num(&sync.state, "POCKETRISU_SYNC_INTERVAL_MS").filter(|n| *n > 0.0).map(|n| n as u64).unwrap_or(DEFAULT_INTERVAL_MS);
    let poll = env_num(&sync.state, "POCKETRISU_SYNC_QUESTION_POLL_MS").filter(|n| *n > 0.0).map(|n| n as u64).unwrap_or(DEFAULT_QUESTION_POLL_MS);
    let weak = Arc::downgrade(sync);
    tokio::spawn(async move {
        let mut iv = tokio::time::interval(Duration::from_millis(interval));
        iv.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        iv.tick().await;
        loop {
            iv.tick().await;
            let Some(s) = weak.upgrade() else { break };
            s.vol.lock_or_recover().activity.prune();
            // Only lightweight rediscovery runs while all peers are offline.
            if s.is_offline_halted() {
                continue;
            }
            // Fast-skip when this device has no paired peers or inbound tokens
            // so idle single-device installs do zero background sync work.
            let (has_peers, has_partners) = s
                .blocking(|s| {
                    let has_p = s.get_peers().as_obj().map(|o| !o.is_empty()).unwrap_or(false);
                    let has_t = s.meta("tokens").and_then(|t| t.as_obj().map(|o| !o.is_empty())).unwrap_or(false);
                    (has_p, has_p || has_t)
                })
                .await;
            if !has_partners {
                continue;
            }
            if has_peers {
                let f = s.sync_background();
                drop(s);
                f.await;
            }
            if let Some(s) = weak.upgrade() {
                if !s.is_offline_halted() {
                    s.notice(false);
                }
            }
        }
    });
    // A presence change, incoming activation or remote revision can arrive
    // during a pass. Coalesce bursts and run one pass *after* the busy one.
    let weak = Arc::downgrade(sync);
    let wake = sync.pass_wake.clone();
    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = wake.notified() => {}
                _ = tokio::time::sleep(Duration::from_secs(60)) => {
                    if weak.strong_count() == 0 { break; }
                    continue;
                }
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
            let Some(s) = weak.upgrade() else { break };
            if s.is_offline_halted() { continue; }
            let current = s.running.lock_or_recover().clone();
            if let Some(pass) = current { pass.await; }
            // This pass starts after the queued signals. A new wake during
            // the pass still gets its own follow-up.
            let _ = wake.notified().now_or_never();
            s.sync_background().await;
        }
    });
    // Entering standby must interrupt the long idle sleep. A blocked or
    // buffered /watch cannot delay a handoff past the UI's 12 s deadline.
    // Do not issue an immediate follow-up pass on every standby response.
    let weak = Arc::downgrade(sync);
    let wake = sync.standby_wake.clone();
    tokio::spawn(async move {
        let idle_poll = Duration::from_millis(poll.max(30_000));
        loop {
            let Some(s) = weak.upgrade() else { break };
            let (active, fast_handoff) = (s.poll_standby(), s.is_active_handoff());
            drop(s);
            if !active {
                tokio::select! {
                    _ = wake.notified() => {}
                    _ = tokio::time::sleep(idle_poll) => {}
                }
                continue;
            }
            let wait_ms = if fast_handoff { poll.min(400) } else { poll };
            tokio::time::sleep(Duration::from_millis(wait_ms)).await;
            let Some(s) = weak.upgrade() else { break };
            if s.poll_standby() {
                let f = s.sync_background();
                drop(s);
                f.await;
            }
        }
    });
    // Quiet periodic low-cost rediscovery: continues probing offline peers
    // (including when offline_halted evicted DB caches, or on a standalone
    // server with no open screen) using read-only identity + revision checks
    // and throttled LAN discovery, never decoding the database.
    let weak = Arc::downgrade(sync);
    let wake = sync.quiet_wake();
    tokio::spawn(async move {
        loop {
            let Some(s) = weak.upgrade() else { break };
            let next_at = s.run_quiet_rediscovery_step().await;
            drop(s);
            match next_at {
                Some(at) => {
                    let delay = at
                        .saturating_duration_since(Instant::now())
                        .max(Duration::from_millis(25));
                    tokio::select! {
                        _ = wake.notified() => {}
                        _ = tokio::time::sleep(delay) => {}
                    }
                }
                None => {
                    tokio::select! {
                        _ = wake.notified() => {}
                        _ = tokio::time::sleep(Duration::from_secs(60)) => {
                            if weak.strong_count() == 0 { break; }
                        }
                    }
                }
            }
        }
    });
    // An answer given on the other device is picked up within seconds; this
    // loop sleeps on a notification while no question is open.
    let weak = Arc::downgrade(sync);
    tokio::spawn(async move {
        loop {
            let Some(s) = weak.upgrade() else { break };
            let open = !s.is_offline_halted() && !s.vol.lock_or_recover().questions.is_empty();
            if !open {
                let wake = s.question_wake.clone();
                drop(s);
                let notified = wake.notified();
                tokio::select! {
                    _ = notified => {}
                    _ = tokio::time::sleep(Duration::from_secs(3600)) => {}
                }
                continue;
            }
            drop(s);
            tokio::time::sleep(Duration::from_millis(poll)).await;
            let Some(s) = weak.upgrade() else { break };
            if !s.is_offline_halted() && !s.vol.lock_or_recover().questions.is_empty() {
                let f = s.sync_background();
                drop(s);
                f.await;
            }
        }
    });
    let s = sync.clone();
    tokio::spawn(async move {
        let change = s.lan.reconfigure.lock().await;
        let saved = s.blocking(|s| s.meta("lan")).await;
        if let Some(l) = saved.filter(|l| l.get("enabled").truthy()) {
            let port = l.get("port").as_f64().filter(|p| p.fract() == 0.0 && *p >= 0.0 && *p < 65536.0).map(|p| p as u16).unwrap_or(lan::DEFAULT_SYNC_PORT);
            if let Err(e) = s.lan.enable(port, s.lan_router()).await {
                log::warn!("[Sync] Cannot accept devices on the local network: {e}");
            }
        }
        drop(change);
        // Let the initial cold-boot /api/read claim the storage queue first
        // before starting background peer synchronization.
        tokio::time::sleep(Duration::from_millis(1500)).await;
        let f = s.sync_background();
        drop(s);
        f.await;
    });
}
