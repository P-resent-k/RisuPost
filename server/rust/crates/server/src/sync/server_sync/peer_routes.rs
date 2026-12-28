//! Routes other devices call (pairing, version, index, entities, apply,
//! files, base). Reached through [`SyncRef`], a weak reference.

use super::*;

// ── routes ─────────────────────────────────────────────────────────────────

/// Handlers reach the sync state through a weak reference, so the LAN
/// listener never keeps a stopped server alive.
#[derive(Clone)]
pub(super) struct SyncRef(pub(super) Weak<Sync>);

impl SyncRef {
    pub(super) fn get(&self) -> Result<Arc<Sync>, Resp> {
        self.0.upgrade().ok_or_else(|| express::error(503, "Sync is shutting down"))
    }
}

pub(super) fn peer_routes(r: Router<AppState>) -> Router<AppState> {
    r.route("/api/sync/hello", get(hello))
        .route("/api/sync/pair", post(pair))
        .route("/api/sync/version", get(version))
        .route("/api/sync/watch/{last}", get(watch))
        .route("/api/sync/question", post(question_in))
        .route("/api/sync/index", get(index_route))
        .route("/api/sync/entities", post(entities_route))
        .route("/api/sync/apply", post(apply_route))
        .route("/api/sync/apply-blocks", post(apply_route))
        .route("/api/sync/blobs", get(blobs_list))
        .route("/api/sync/blobs/read", post(blobs_read))
        .route("/api/sync/blobs/write", post(blobs_write))
        .route("/api/sync/base", post(base_route))
        .route("/api/sync/base/confirm", post(confirm_base))
}


// ── routes other devices call ──

fn authorize_device(s: &Sync, h: &axum::http::HeaderMap) -> Result<Value, Resp> {
    let token = header_str(h, TOKEN_HEADER).unwrap_or("");
    let device = if token.is_empty() { None } else { s.meta("tokens").map(|t| t.get(&sha256_hex(token)).clone()).filter(|d| d.truthy()) };
    match device {
        Some(d) => {
            let can_wake = !s.locked() && !s.updating() && s.paused_since().is_none();
            let (was_halted, woke_peer) = {
                let mut vol = s.vol.lock_or_recover();
                let did = d.get("deviceId").as_str().unwrap_or("");
                vol.inbound_seen.insert(did.to_string(), now_ms());
                vol.offline_strikes = 0;
                vol.resume_epoch = vol.resume_epoch.wrapping_add(1);
                let prev = vol.offline_halted;
                if prev {
                    vol.offline_halted = false;
                    vol.relocated_at.clear();
                }
                let woke_peer = can_wake
                    && !did.is_empty()
                    && vol.retries.get_mut(did).is_some_and(|r| r.allow_inbound_wake(Instant::now()));
                if woke_peer {
                    vol.relocated_at.remove(did);
                }
                (prev, woke_peer)
            };
            if was_halted || woke_peer {
                s.pass_wake.notify_one();
            }
            if was_halted {
                s.notify_quiet();
                s.standby_wake.notify_one();
                s.question_wake.notify_one();
                s.notify_ui();
            }
            Ok(d)
        }
        None => Err(json_resp(401, jsobj! {"error" => "Unknown sync token", "code" => "SYNC_UNAUTHORIZED"})),
    }
}

/// 0.8.6: every data route (ours and the other device's) on a folder in
/// 0.9.0+'s format answers `409 NEW_STORAGE_FORMAT`.
pub(super) fn locked_refusal(s: &Sync) -> Result<(), Resp> {
    match &s.state.db.format_lock {
        Some(l) => Err(crate::storage_format::refusal(l)),
        None => Ok(()),
    }
}

fn paused_refusal(s: &Sync) -> Result<(), Resp> {
    if s.updating() || s.paused_since().is_some() {
        return Err(json_resp(409, jsobj! {"error" => "This device is resting.", "code" => "SYNC_PAUSED"}));
    }
    Ok(())
}

/// Auth (+ resting check) on the blocking pool; returns the device row.
async fn peer_gate(s: &Arc<Sync>, h: &axum::http::HeaderMap, refuse_paused: bool) -> Result<Value, Resp> {
    let h = h.clone();
    s.blocking(move |s| {
        let d = authorize_device(s, &h)?;
        locked_refusal(s)?;
        if refuse_paused {
            paused_refusal(s)?;
            // 1.5.1 announces a pause but omits the resume signal. An
            // authenticated data exchange also proves the peer resumed.
            // Watch, status and question traffic can continue while paused.
            if let Some(id) = d.get("deviceId").as_str() {
                let resumed = s.vol.lock_or_recover().inbound_paused.remove(id);
                if resumed {
                    s.notify_ui();
                }
            }
        }
        Ok(d)
    })
    .await
}

async fn read_packed(req: Request) -> Result<Value, Resp> {
    let (parts, b) = req.into_parts();
    match crate::body::parse_js(&parts.headers, b).await? {
        crate::body::JsBody::Raw(bytes) if bytes.len() >= 64 * 1024 => {
            tokio::task::spawn_blocking(move || crate::risusave::unpack(&bytes, false))
                .await
                .map_err(|_| express::error(500, "Cannot decode sync body"))?
                .map_err(|e| express::error(500, e.0))
        }
        crate::body::JsBody::Raw(bytes) => crate::risusave::unpack(&bytes, false).map_err(|e| express::error(500, e.0)),
        _ => Err(express::error(500, "Data read, but end of buffer not reached")),
    }
}

pub(super) async fn read_json(req: Request) -> Result<(axum::http::HeaderMap, Value), Resp> {
    let (parts, b) = req.into_parts();
    let body = match crate::body::parse_js(&parts.headers, b).await? {
        crate::body::JsBody::Json(v) => v,
        _ => Value::new_obj(),
    };
    Ok((parts.headers, body))
}

pub(super) async fn hello(Extension(r): Extension<SyncRef>) -> Resp {
    let s = sync_or_resp!(r);
    json_resp(200, jsobj! {"app" => APP_TAG, "protocol" => PROTOCOL as f64, "deviceId" => s.device_id.as_str(), "name" => s.device_name.as_str()})
}

pub(super) async fn pair(Extension(r): Extension<SyncRef>, req: Request) -> Resp {
    let s = sync_or_resp!(r);
    if let Err(e) = s.state.check_auth(req.headers()) {
        return e;
    }
    if let Err(e) = locked_refusal(&s) {
        return e;
    }
    let (_, body) = match read_json(req).await {
        Ok(v) => v,
        Err(e) => return e,
    };
    let Some(peer_id) = body.get("deviceId").as_str().filter(|s| !s.is_empty()).map(str::to_string) else {
        return json_resp(400, jsobj! {"error" => "deviceId is required"});
    };
    let name = if body.get("name").is_nullish() { String::new() } else { crate::jsjson::to_js_string(body.get("name")) };
    let token = crate::auth::random_hex(32);
    let t2 = token.clone();
    let addresses = s.blocking(move |s| {
        let _g = s.meta_lock.lock_or_recover();
        let mut tokens = s.meta("tokens").filter(|t| t.is_obj()).unwrap_or_else(Value::new_obj);
        if let Some(o) = tokens.obj_mut() {
            o.retain(|_, d| d.get("deviceId").as_str() != Some(peer_id.as_str()));
            o.insert(sha256_hex(&t2), jsobj! {"deviceId" => peer_id.as_str(), "name" => name.as_str(), "pairedAt" => now_ms()});
        }
        s.set_meta("tokens", &tokens);
        drop(_g);
        let mut vol = s.vol.lock_or_recover();
        vol.activity.forget(&peer_id);
        vol.transfers.forget(&peer_id);
        vol.resting_peers.remove(&peer_id);
        drop(vol);
        s.lan.own_addresses()
    })
    .await;
    json_resp(200, jsobj! {"token" => token.as_str(), "deviceId" => s.device_id.as_str(), "name" => s.device_name.as_str(), "addresses" => Value::from(str_vals(&addresses))})
}

async fn watch(Extension(r): Extension<SyncRef>, Path(last): Path<u64>, req: Request) -> Resp {
    let s = sync_or_resp!(r);
    if let Err(e) = peer_gate(&s, req.headers(), false).await { return e; }
    let receiver = s.peer_event.subscribe();
    drop(s);
    handoff::wait_change(receiver, last).await
}

pub(super) async fn version(Extension(r): Extension<SyncRef>, req: Request) -> Resp {
    let s = sync_or_resp!(r);
    let device = match peer_gate(&s, req.headers(), false).await {
        Ok(d) => d,
        Err(e) => return e,
    };
    let did = device.get("deviceId").as_str().unwrap_or("").to_string();
    let revision = *s.peer_event.borrow();
    // A peer whose network drops long polls can read the same counter on
    // the normal version URL. No DB scan or conversation data in this reply.
    if req.uri().query() == Some("revision=1") {
        let mut response = json_resp(200, jsobj! {"protocol" => PROTOCOL as f64, "watchRevision" => revision as f64});
        response.headers_mut().insert(axum::http::header::CACHE_CONTROL, axum::http::HeaderValue::from_static("no-store"));
        return response;
    }
    // Only a pass that is about to write calls this. No DB snapshot,
    // file listing or conversation metadata is needed for this check.
    if req.uri().query() == Some("automatic=1") {
        let (paused, ask) = s.blocking(|s| (s.updating() || s.paused_since().is_some(), s.ask_every_time())).await;
        let mut response = json_resp(200, jsobj! {
            "protocol" => PROTOCOL as f64, "paused" => paused, "ask" => ask, "canSync" => s.can_exchange(),
            "sendOnly" => s.source_only(),
        });
        response.headers_mut().insert(axum::http::header::CACHE_CONTROL, axum::http::HeaderValue::from_static("no-store"));
        return response;
    }
    let (paused, dv, mode, last_used, active, addresses) = s
        .blocking(|s| {
            let paused = s.updating() || s.paused_since().is_some();
            let version = s.sync_version();
            let mode = s.sync_mode();
            let last_used = if paused { None } else { s.last_used_at() };
            let active = s.meta("activeDevice").unwrap_or(Value::Null);
            (paused, version, mode, last_used, active, s.lan.own_addresses())
        })
        .await;
    let ask = mode == "ask";
    let (screen, can_sync) = s.availability();
    let (resting, changed) = {
        let mut v = s.vol.lock_or_recover();
        let changed = if header_str(req.headers(), "x-risu-resting") == Some("1") {
            v.resting_peers.insert(did.clone())
        } else { v.resting_peers.remove(&did) };
        (v.presence.resting(), changed)
    };
    if changed { s.notify_ui(); }
    let received = s.received(&active);
    let drafts = header_str(req.headers(), "x-risu-handoff-draft") == Some("1");
    let offered = drafts && can_sync && !paused && s.draft_offered(&did, &active);
    let addresses = Value::from(str_vals(&addresses));
    if paused {
        return json_resp(200, jsobj! {"protocol" => PROTOCOL as f64, "paused" => true, "addresses" => addresses, "watchRevision" => revision as f64});
    }
    let vol = s.vol.lock_or_recover();
    let decision = vol.inbound_decisions.get(&did).cloned().unwrap_or(Value::Null);
    let peer_pass = can_sync && !ask && vol.turns.offered(&s.device_id, &did);
    let question = vol.inbound_questions.get(&did).map(|q| q.get("signature").clone()).filter(|v| !v.is_undefined()).unwrap_or(Value::Null);
    drop(vol);
    // lastUsedAt / now: when this device was last used, and its clock now
    // (the asking device estimates the clock difference from it).
    json_resp(
        200,
        jsobj! {
            "version" => dv.as_str(), "protocol" => PROTOCOL as f64, "addresses" => addresses, "ask" => ask,
            "mode" => mode, "screen" => screen, "canSync" => can_sync, "watchRevision" => revision as f64,
            "resting" => resting,
            "peerPass" => if peer_pass { Value::Bool(true) } else { Value::Undefined },
            "sendOnly" => if header_str(req.headers(), "x-risu-send-only") == Some("1") { Value::Bool(s.source_only()) } else { Value::Undefined },
            "activeDevice" => active, "handoffReady" => received,
            "draftTransfer" => if drafts { Value::Num(1.0) } else { Value::Undefined },
            "draftOffered" => if offered { Value::Bool(true) } else { Value::Undefined },
            "chatBlocks" => if header_str(req.headers(), "x-risu-chat-blocks") == Some("1") && s.state.db.doc.kind() != crate::doc_store::DocKind::Legacy { Value::Num(1.0) } else { Value::Undefined },
            "blobSegments" => if header_str(req.headers(), segments::CAPABILITY_HEADER) == Some("1") { Value::Num(1.0) } else { Value::Undefined },
            "lastUsedAt" => last_used.map(Value::Num).unwrap_or(Value::Null), "now" => now_ms(),
            "decision" => decision, "question" => question,
        },
    )
}

async fn question_in(Extension(r): Extension<SyncRef>, req: Request) -> Resp {
    let s = sync_or_resp!(r);
    let device = match peer_gate(&s, req.headers(), false).await {
        Ok(d) => d,
        Err(e) => return e,
    };
    let did = device.get("deviceId").as_str().unwrap_or("").to_string();
    let (_, body) = match read_json(req).await {
        Ok(v) => v,
        Err(e) => return e,
    };
    if body.has("readDraft") {
        let draft = s.blocking(move |s| s.read_draft(&did, &body)).await;
        let mut reply = json_resp(200, jsobj! {"draft" => draft});
        reply.headers_mut().insert(axum::http::header::CACHE_CONTROL, axum::http::HeaderValue::from_static("no-store"));
        return reply;
    }
    if body.has("handoffAck") {
        let accepted = s.blocking(move |s| {
            let active = body.get("handoffAck");
            let matching_version = body.get("snapshot").as_str() == Some(s.sync_version().as_str());
            let source = active.get("from").as_str() == Some(did.as_str());
            let relay = body.get("relayed").as_bool() == Some(true) && active.get("id").as_str() != Some(did.as_str());
            matching_version && (source || relay) && s.paused_since().is_none() && !s.updating() && s.can_exchange() && s.receive(active, if source { body.get("draft") } else { &Value::Undefined })
        }).await;
        return json_resp(200, jsobj! {"ok" => true, "accepted" => accepted});
    }
    if body.has("activation") {
        let active = s.blocking(move |s| s.activation(body.get("activation"), None)).await;
        return json_resp(200, jsobj! {"ok" => true, "activation" => active});
    }
    let mut vol = s.vol.lock_or_recover();
    if body.has("standby") {
        let st = body.get("standby");
        let valid = |v: &Value| matches!(v.as_str(), Some("ready" | "busy" | "none"));
        if st.truthy() && valid(st.get("here")) && valid(st.get("there")) {
            vol.inbound_standby.insert(did.clone(), jsobj! {"here" => st.get("here").clone(), "there" => st.get("there").clone()});
        } else {
            vol.inbound_standby.remove(&did);
        }
    }
    if let Value::Bool(p) = body.get("paused") {
        if *p {
            vol.inbound_paused.insert(did.clone());
        } else {
            vol.inbound_paused.remove(&did);
        }
    }
    if body.has("question") {
        let q = body.get("question");
        let question = if q.truthy() && q.get("signature").as_str().is_some() { Some(q.clone()) } else { None };
        match &question {
            Some(q) => {
                vol.inbound_questions.insert(did.clone(), q.clone());
            }
            None => {
                vol.inbound_questions.shift_remove(&did);
            }
        }
        // An answer to an earlier question no longer applies.
        let qsig = question.as_ref().map(|q| q.get("signature").clone());
        let keep = vol.inbound_decisions.get(&did).map(|d| qsig.as_ref().map(|qs| crate::sync::entities::strict_eq(d.get("signature"), qs)).unwrap_or(d.get("signature").is_undefined())).unwrap_or(true);
        if !keep {
            vol.inbound_decisions.remove(&did);
        }
    }
    drop(vol);
    if body.has("question") || body.has("standby") || body.has("paused") { s.notify_ui(); }
    json_resp(200, jsobj! {"ok" => true})
}

/// Peer data routes run the store inside the storage queue.
async fn with_store<T: Send + 'static>(s: &Arc<Sync>, f: impl FnOnce(&mut ServerHost) -> Result<T, String> + Send + 'static) -> Result<T, Resp> {
    let local = ServerLocal(s.clone(), None);
    local.run(f).await.map_err(|e| err_resp(e.message))
}

async fn index_route(Extension(r): Extension<SyncRef>, req: Request) -> Resp {
    let s = sync_or_resp!(r);
    let device = match peer_gate(&s, req.headers(), true).await {
        Ok(d) => d,
        Err(e) => return e,
    };
    let _meter = s.incoming_meter(&device, &req);
    let peer = device.get("deviceId").as_str().unwrap_or("").to_owned();
    let since = header_str(req.headers(), wire::HEADER).map(str::to_owned);
    let fast = header_str(req.headers(), "accept-encoding") == Some(STRUCTURED_ENCODINGS);
    let (index, projection) = match with_store(&s, |h| Ok((h.index_snapshot()?, h.projected.clone()))).await {
        Ok(v) => v,
        Err(e) => return e,
    };
    let frames = since.map(|cursor| s.cache.lock_or_reset().exchange.issue(&peer, &cursor, &index));
    let mut response = s.blocking(move |_| packed_sync(&wire::encode(&index, frames, projection.as_deref()), fast)).await;
    response.headers_mut().insert(axum::http::header::CACHE_CONTROL, axum::http::HeaderValue::from_static("no-store"));
    response
}

async fn entities_route(Extension(r): Extension<SyncRef>, req: Request) -> Resp {
    let s = sync_or_resp!(r);
    let device = match peer_gate(&s, req.headers(), true).await { Ok(d) => d, Err(e) => return e };
    let meter = s.incoming_meter(&device, &req);
    let fast = header_str(req.headers(), "accept-encoding") == Some(STRUCTURED_ENCODINGS);
    let body = match read_packed(req).await {
        Ok(v) => v,
        Err(e) => return e,
    };
    let ids: Vec<String> = body.get("ids").as_arr().map(|a| a.iter().map(crate::jsjson::to_js_string).collect()).unwrap_or_default();
    if let Some(wanted) = body.get("askBlocks").as_arr() {
        if !ids.is_empty() || wanted.len() > chat_blocks::MAX_CHATS {
            return err_resp("invalid block request");
        }
        let wanted: Vec<String> = wanted.iter().filter_map(|id| id.as_str().map(str::to_owned)).collect();
        let bases = match with_store(&s, move |h| Ok(chat_blocks::bases(h, &wanted))).await {
            Ok(b) => b,
            Err(e) => return e,
        };
        let result = s.blocking(move |_| chat_blocks::signatures(&bases)).await;
        return packed(&jsobj! {"values" => Value::new_obj(), "blockBases" => result});
    }
    let values = match with_store(&s, move |h| store::entities(h, &ids)).await {
        Ok(v) => v,
        Err(e) => return e,
    };
    let ticket = s.track(device.get("deviceId").as_str().unwrap_or(""), activity::Flow::Send, activity::Batch::values(&values), false);
    let known = body.get("blockBases").clone();
    let response = s.blocking(move |_| {
        let mut full = Obj::with_capacity(values.len());
        let mut deltas = Obj::new();
        for (k, v) in values {
            if deltas.len() < chat_blocks::MAX_CHATS {
                if let Some(delta) = chat_blocks::split(&k, &v, known.get(&k)) {
                    deltas.insert(k, delta);
                    continue;
                }
            }
            full.push_new(k.into(), v);
        }
        let mut reply = jsobj! {"values" => Value::from(full)};
        if !deltas.is_empty() { reply.set("chatBlocks", Value::from(deltas)); }
        packed_sync(&reply, fast)
    }).await;
    ticket.finish("provided");
    meter.send(response)
}

/// `{expect, upserts, removes}` as sent; anything malformed is refused whole.
/// Decoding a large request can take seconds. Recheck the exact pairing
/// that authorized it at the point where a worker can actually write.
pub(super) struct PeerPermit {
    token_key: String,
    device_id: String,
}

impl PeerPermit {
    fn new(headers: &axum::http::HeaderMap, device: &Value) -> Self {
        Self {
            token_key: sha256_hex(header_str(headers, TOKEN_HEADER).unwrap_or("")),
            device_id: device.get("deviceId").as_str().unwrap_or("").to_owned(),
        }
    }

    pub(super) fn paired(&self, s: &Sync) -> bool {
        !self.device_id.is_empty() && s.meta("tokens").is_some_and(|tokens| {
            tokens.get(&self.token_key).get("deviceId").as_str() == Some(self.device_id.as_str())
        })
    }
}

fn parse_change(body: &Value, partial: bool) -> Result<Change, String> {
    if !body.as_obj().is_some_and(|o| !o.has_duplicate_keys()) {
        return Err("Malformed sync change".into());
    }
    let mut change = Change::default();
    if let Some(o) = body.get("expect").as_obj() {
        if o.has_duplicate_keys() { return Err("Duplicate sync expectation".into()); }
        for (id, h) in o.iter() {
            let h = match h {
                Value::Str(s) => Some(s.to_string()),
                Value::Null => None,
                _ => return Err("Invalid expected hash".into()),
            };
            change.expect.insert(id.to_string(), h);
        }
    } else if !body.get("expect").is_nullish() {
        return Err("expect is not an object".into());
    }
    if let Some(o) = body.get("upserts").as_obj() {
        if o.has_duplicate_keys() { return Err("Duplicate sync upsert".into()); }
        for (id, u) in o.iter() {
            if !u.as_obj().is_some_and(|o| !o.has_duplicate_keys()) || !change.expect.contains_key(id.as_str())
                || (u.get("v").is_undefined() && !(partial && body.get("chatBlocks").has(id.as_str()))) {
                return Err(format!("Incomplete sync upsert {id}"));
            }
            change.upserts.insert(id.to_string(), Upsert { v: u.get("v").clone(), t: u.get("t").as_f64().filter(|t| t.is_finite()), m: u.get("m").as_f64().filter(|m| m.is_finite()) });
        }
    } else if !body.get("upserts").is_nullish() {
        return Err("upserts is not an object".into());
    }
    if let Some(a) = body.get("removes").as_arr() {
        let mut seen = HashSet::with_capacity(a.len());
        for item in a {
            let id = item.as_str().ok_or("Invalid sync deletion")?;
            if !change.expect.contains_key(id) || change.upserts.contains_key(id) || !seen.insert(id) {
                return Err(format!("Conflicting or unguarded sync deletion {id}"));
            }
            change.removes.push(id.to_owned());
        }
    } else if !body.get("removes").is_nullish() {
        return Err("removes is not an array".into());
    }
    change.require_ready = matches!(body.get("requireReady"), Value::Bool(true));
    if let Some(o) = body.get("lastInteraction").as_obj() {
        for (cha, at) in o.iter() {
            if let Value::Num(n) = at {
                if n.is_finite() {
                    change.last_interaction.insert(cha.to_string(), *n);
                }
            }
        }
    }
    Ok(change)
}

async fn apply_route(Extension(r): Extension<SyncRef>, req: Request) -> Resp {
    let s = sync_or_resp!(r);
    let partial = req.uri().path() == "/api/sync/apply-blocks";
    let device = match peer_gate(&s, req.headers(), true).await {
        Ok(d) => d,
        Err(e) => return e,
    };
    let permit = PeerPermit::new(req.headers(), &device);
    let meter = s.incoming_meter(&device, &req);
    let body = match read_packed(meter.receive(req)).await {
        Ok(v) => v,
        Err(e) => return e,
    };
    // Separate endpoint: an older peer must never interpret a missing
    // upsert value as an ordinary replacement.
    let mut change = match parse_change(&body, partial) {
        Ok(c) => c,
        Err(e) => return json_resp(400, jsobj! {"error" => e}),
    };
    let deltas = body.get("chatBlocks").clone();
    let since = body.get("indexSince").as_str().filter(|c| uuid::Uuid::parse_str(c).is_ok()).map(str::to_owned);
    if !partial && !deltas.is_undefined() { return err_resp("chat blocks on legacy endpoint"); }
    drop(body);
    if partial {
        let ids = match chat_blocks::basis_ids(&change, &deltas) {
            Ok(ids) => ids,
            Err(e) => return json_resp(400, jsobj! {"error" => e}),
        };
        let wanted = ids.clone();
        let bases = match with_store(&s, move |h| Ok(chat_blocks::bases(h, &wanted))).await {
            Ok(bases) => bases,
            Err(e) => return e,
        };
        // Reassemble and verify long histories off the storage queue. Apply
        // still checks the expected hashes, device and screen at commit.
        let Some(decoded) = s.blocking(move |_| chat_blocks::unpack(&bases, &deltas)).await else {
            return json_resp(200, ApplyResult { ok: false, rev: String::new(), changed: Some(ids), refused: None, after: None }.to_value());
        };
        for (id, room) in decoded {
            let Some(upsert) = change.upserts.get_mut(&id) else { return err_resp("unbound chat block") };
            upsert.v = room;
        }
        if change.upserts.values().any(|u| u.v.is_undefined()) { return err_resp("incomplete chat blocks"); }
    }
    // Automatic sync: written only while this device's screens all still are
    // on the home or sync screen, checked with no save in between.
    let require_ready = change.require_ready;
    let me = s.clone();
    change.guard = Some(Box::new(move || {
        permit.paired(&me) && me.writes_allowed()
            && (!require_ready || (me.can_exchange() && !me.ask_every_time()))
    }));
    let (n_up, n_rm) = (change.upserts.len(), change.removes.len());
    let ticket = s.track(device.get("deviceId").as_str().unwrap_or(""), activity::Flow::Receive, activity::Batch::change(&change), false);
    // Only other devices' open-chat rows: nothing on screen changed here.
    let rows_only = n_rm == 0 && is_other_devices_rows(change.upserts.keys(), &s.device_id);
    let (result, projection) = match with_store(&s, move |h| {
        let applied = h.apply_snapshot(change)?;
        Ok((applied, h.projected.clone()))
    }).await {
        Ok(r) => r,
        Err(e) => return e,
    };
    ticket.applied(result.ok);
    if result.ok && (n_up > 0 || n_rm > 0) {
        let did = device.get("deviceId").as_str().unwrap_or("").to_string();
        let files = s.vol.lock_or_recover().inbound_files.remove(&did).unwrap_or(0.0);
        let entry = jsobj! {
            "at" => now_ms(), "durationMs" => Value::Null, "peerId" => did.as_str(), "peerName" => device.get("name").clone(), "direction" => "incoming",
            "ok" => true, "error" => Value::Null, "pulled" => n_up as f64, "pushed" => 0.0, "removedHere" => n_rm as f64, "removedThere" => 0.0,
            "files" => jsobj! {"pulled" => files, "pushed" => 0.0}, "conflictCount" => 0.0, "conflicts" => Value::new_arr(), "changed" => !rows_only || files > 0.0,
        };
        s.blocking(move |s| s.record_history(entry)).await;
    }
    let mut reply = result.to_value();
    if let (Some(since), Some(index)) = (since, result.after) {
        let peer = device.get("deviceId").as_str().unwrap_or("");
        let frames = s.cache.lock_or_reset().exchange.issue(peer, &since, &index);
        if frames.0.is_some() {
            // Reuse the normal, validated cursor format. Large first transfers
            // and old clients keep the separate, compressed index request.
            return s.blocking(move |_| {
                let delta = wire::encode(&index, Some(frames), projection.as_deref());
                if delta.has("from") { reply.set("index", delta); }
                packed(&reply)
            }).await;
        }
    }
    json_resp(200, reply)
}

pub(super) fn local_blobs(s: &Sync) -> LocalBlobs {
    LocalBlobs { kv: s.state.kv.clone(), save_dir: s.state.cfg.save_dir() }
}

async fn blobs_list(Extension(r): Extension<SyncRef>, req: Request) -> Resp {
    let s = sync_or_resp!(r);
    let device = match peer_gate(&s, req.headers(), true).await { Ok(d) => d, Err(e) => return e };
    let _meter = s.incoming_meter(&device, &req);
    if let Err(e) = s.flush_before_files().await {
        if e.code.as_deref() == Some("SYNC_PAUSED") {
            return json_resp(409, jsobj! {"error" => "Sync paused before saving", "code" => "SYNC_PAUSED"});
        }
        // Keep local filesystem details out of responses to the peer.
        log::warn!("[Sync] Could not save before file exchange: {}", e.message);
        return err_resp("Could not save local changes before file transfer");
    }
    let cursor = header_str(req.headers(), catalog::HEADER).map(str::to_owned);
    s.blocking(move |s| {
        let catalog = match s.file_catalog() {
            Ok(c) => c,
            Err(e) => return err_resp(e),
        };
        match catalog.response(cursor.as_deref()) {
            Ok(v) => {
                let mut response = packed(&v);
                response.headers_mut().insert(axum::http::header::CACHE_CONTROL, axum::http::HeaderValue::from_static("no-store"));
                response.headers_mut().append(axum::http::header::VARY, axum::http::HeaderValue::from_static(catalog::HEADER));
                response
            }
            Err(e) => express::error(400, e.message),
        }
    }).await
}

async fn blobs_read(Extension(r): Extension<SyncRef>, req: Request) -> Resp {
    let s = sync_or_resp!(r);
    let device = match peer_gate(&s, req.headers(), true).await { Ok(d) => d, Err(e) => return e };
    let meter = s.incoming_meter(&device, &req);
    let is_segment = header_str(req.headers(), segments::SEGMENT_HEADER) == Some("1");
    if is_segment && segments::request_too_large(req.headers()) {
        return segments::reject_oversized(req).await;
    }
    let body = match read_packed(req).await {
        Ok(v) => v,
        Err(e) => return e,
    };
    if is_segment || body.has("segment") {
        return segments::handle_read(&s, &device, meter, body).await;
    }
    let names = |k: &str| -> Vec<String> { body.get(k).as_arr().map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default() };
    let lb = local_blobs(&s);
    let (a, i) = (names("assets"), names("inlays"));
    let assets = if a.is_empty() {
        Vec::new()
    } else {
        match lb.read(Kind::Assets, a).await {
            Ok(p) => p,
            Err(e) => return err_resp(e),
        }
    };
    let inlays = if i.is_empty() {
        Vec::new()
    } else {
        match lb.read(Kind::Inlays, i).await {
            Ok(p) => p,
            Err(e) => return err_resp(e),
        }
    };
    let batch = activity::Batch::files(&[(Kind::Assets, &assets), (Kind::Inlays, &inlays)]);
    let ticket = s.track(device.get("deviceId").as_str().unwrap_or(""), activity::Flow::Send, batch, false);
    let mut ao = Obj::new();
    for (k, b) in assets {
        ao.insert(k, Value::Bin(b));
    }
    let mut io = Obj::new();
    for (k, b) in inlays {
        io.insert(k, Value::Bin(b));
    }
    let payload = jsobj! {"assets" => Value::from(ao), "inlays" => Value::from(io)};
    let bytes = match tokio::task::spawn_blocking(move || crate::risusave::pack(&payload)).await {
        Ok(bytes) => bytes,
        Err(e) => return err_resp(e.to_string()),
    };
    ticket.finish("provided");
    let mut resp = express::bytes(200, "application/octet-stream", bytes);
    resp.headers_mut().insert(axum::http::header::CACHE_CONTROL, axum::http::HeaderValue::from_static("no-transform"));
    meter.send(resp)
}

async fn blobs_write(Extension(r): Extension<SyncRef>, req: Request) -> Resp {
    let s = sync_or_resp!(r);
    let device = match peer_gate(&s, req.headers(), true).await {
        Ok(d) => d,
        Err(e) => return e,
    };
    let permit = PeerPermit::new(req.headers(), &device);
    let meter = s.incoming_meter(&device, &req);
    let is_segment = header_str(req.headers(), segments::SEGMENT_HEADER) == Some("1");
    if is_segment && segments::request_too_large(req.headers()) {
        return segments::reject_oversized(req).await;
    }
    let body = match read_packed(meter.receive(req)).await {
        Ok(v) => v,
        Err(e) => return e,
    };
    if is_segment || body.has("segment") {
        return segments::handle_write(&s, &device, permit, meter, body).await;
    }
    let (Ok(a), Ok(i)) = (blobs::payload_of(&body, Kind::Assets), blobs::payload_of(&body, Kind::Inlays)) else {
        return json_resp(400, jsobj! {"error" => "Malformed sync file payload"});
    };
    drop(body);
    let batch = activity::Batch::files(&[(Kind::Assets, &a), (Kind::Inlays, &i)]);
    let ticket = s.track(device.get("deviceId").as_str().unwrap_or(""), activity::Flow::Receive, batch, false);
    let result = s.blocking(move |s| {
        let lb = local_blobs(s);
        let mut written = 0;
        for (kind, items) in [(Kind::Assets, a), (Kind::Inlays, i)] {
            if items.is_empty() { continue; }
            if !permit.paired(s) {
                return Err(json_resp(401, jsobj! {"error" => "Pairing removed", "code" => "SYNC_UNAUTHORIZED"}));
            }
            if !s.writes_allowed() {
                return Err(json_resp(409, jsobj! {"error" => "Sync paused before file write", "code" => "SYNC_PAUSED"}));
            }
            written += lb.write_sync(kind, items).map_err(err_resp)?;
        }
        Ok(written)
    }).await;
    let written = match result {
        Ok(n) => n,
        Err(e) => return e,
    };
    ticket.files(written);
    if written > 0 {
        let did = device.get("deviceId").as_str().unwrap_or("").to_string();
        *s.vol.lock_or_recover().inbound_files.entry(did).or_insert(0.0) += written as f64;
    }
    json_resp(200, jsobj! {"written" => written as f64})
}

/// Confirm the exact frame we served. Reconstructing it from the current
/// local state instead could swallow an edit made after the index read.
async fn confirm_base(Extension(r): Extension<SyncRef>, req: Request) -> Resp {
    let s = sync_or_resp!(r);
    let device = match peer_gate(&s, req.headers(), false).await {
        Ok(d) => d,
        Err(e) => return e,
    };
    let permit = PeerPermit::new(req.headers(), &device);
    let (_, body) = match read_json(req).await {
        Ok(v) => v,
        Err(e) => return e,
    };
    let peer = device.get("deviceId").as_str().unwrap_or("").to_string();
    let Some(frame) = s.cache.lock_or_reset().exchange.confirmed(&peer, &body) else {
        return json_resp(200, jsobj! {"ok" => false});
    };
    let Ok(check) = metadata::read_condition(&body) else {
        return json_resp(400, jsobj! {"error" => "Malformed sync base condition"});
    };
    match s.blocking(move |s| {
        if !permit.paired(s) { return Err("Pairing removed before confirmation".into()); }
        s.save_agreement(&peer, Arc::new(frame.base()), check)
    }).await {
        Ok(true) => json_resp(200, jsobj! {"ok" => true}),
        Ok(false) => json_resp(200, jsobj! {"ok" => false, "stale" => true}),
        Err(e) => err_resp(e),
    }
}

async fn base_route(Extension(r): Extension<SyncRef>, req: Request) -> Resp {
    let s = sync_or_resp!(r);
    // Not refused while resting: it records what a pass already applied here.
    let device = match peer_gate(&s, req.headers(), false).await {
        Ok(d) => d,
        Err(e) => return e,
    };
    let permit = PeerPermit::new(req.headers(), &device);
    let (_, body) = match read_json(req).await {
        Ok(v) => v,
        Err(e) => return e,
    };
    let did = device.get("deviceId").as_str().unwrap_or("").to_string();
    let base = body.get("base").clone();
    let Ok(check) = metadata::read_condition(&body) else {
        return json_resp(400, jsobj! {"error" => "Malformed sync base condition"});
    };
    let Ok(base) = metadata::parse_base(&base) else {
        return json_resp(400, jsobj! {"error" => "Malformed sync base"});
    };
    match s.blocking(move |s| {
        if !permit.paired(s) { return Err("Pairing removed before confirmation".into()); }
        s.save_agreement(&did, base, check)
    }).await {
        Ok(true) => json_resp(200, jsobj! {"ok" => true}),
        Ok(false) => json_resp(200, jsobj! {"ok" => false, "stale" => true}),
        Err(e) => err_resp(e),
    }
}

#[cfg(test)]
mod change_tests {
    use super::*;

    #[test]
    fn rejects_missing_values_unguarded_or_conflicting_changes() {
        for json in [
            r#"{"upserts":{"root:x":{"v":2}}}"#,
            r#"{"expect":{"root:x":null},"upserts":{"root:x":{}}}"#,
            r#"{"expect":{"root:x":1},"upserts":{"root:x":{"v":2}}}"#,
            r#"{"expect":{},"removes":["root:x"]}"#,
            r#"{"expect":{"root:x":"a"},"removes":["root:x","root:x"]}"#,
            r#"{"expect":{"root:x":"a"},"upserts":{"root:x":{"v":3}},"removes":["root:x"]}"#,
            r#"{"removes":"root:x"}"#,
        ] {
            let body = crate::jsjson::parse(json.as_bytes()).unwrap();
            assert!(parse_change(&body, false).is_err(), "{json}");
        }
        let full = crate::jsjson::parse(br#"{"expect":{"root:a":null,"root:b":"b"},"upserts":{"root:a":{"v":null}},"removes":["root:b"]}"#).unwrap();
        assert!(parse_change(&full, false).is_ok());
        let delta = crate::jsjson::parse(br#"{"expect":{"chat:c:r":"a"},"upserts":{"chat:c:r":{}},"chatBlocks":{"chat:c:r":{}}}"#).unwrap();
        assert!(parse_change(&delta, false).is_err());
        assert!(parse_change(&delta, true).is_ok());
    }
}
