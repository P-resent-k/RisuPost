//! Replace an idle screen's lazy chat outlines without restarting the app.
//! Offer just one contiguous, small room-only change to its original reader.
//! The reader stays locked out of writes until it has installed the new view.
use super::*;

#[derive(Clone)]
pub(super) struct Previous {
    reader: String,
    epoch: f64,
    etag: Option<String>,
    revision: Option<String>,
}

#[derive(Clone)]
pub(super) struct Receipt {
    before: Previous,
    generation: u64,
    tag: String,
    rooms: Value,
    counters: Option<Value>,
}

impl Previous {
    pub(super) fn capture(sync: &Sync, st: &DbState) -> Option<Self> {
        if st.cache.is_none() || st.current_etag().is_none() || !sync.can_exchange() { return None; }
        let reader = sync.vol.lock_or_recover().presence.sole_reader()?.to_owned();
        let lock = &sync.state.session_lock;
        if !matches!(lock.peek(&reader), "active" | "fresh") || lock.active_id().is_some_and(|v| v != reader) {
            return None;
        }
        let epoch = sync.meta("epoch").and_then(|v| v.as_f64()).unwrap_or(0.);
        Some(Self { reader, epoch, etag: st.etag.clone(), revision: st.revision().cloned() })
    }

    pub(super) fn publish(self, sync: &Sync, ctx: &DbCtx, st: &mut DbState, patch: &crate::doc_rows::ChatPatch) {
        if patch.outlines.is_empty() || patch.outlines.len() > 16 { return; }
        let rooms = Value::from(patch.outlines.iter().map(|(cha, _, outline)| {
            jsobj! {
                "chaId" => cha.as_str(),
                "stub" => crate::db::chat_to_stub(&outline.normalized()),
                "lastInteraction" => patch.interactions.get(cha).copied().map(Value::Num).unwrap_or(Value::Undefined)
            }
        }).collect::<Vec<_>>());
        if crate::jsjson::to_vec(&rooms).len() > 64 * 1024 { return; }
        ctx.issue_patch_revision(st);
        let Some(tag) = st.revision().cloned() else { return };
        sync.vol.lock_or_recover().home_delta = Some(Receipt {
            before: self, generation: ctx.doc.generation(), tag, rooms, counters: patch.counters.clone(),
        });
    }
}

pub(super) async fn update(Extension(r): Extension<SyncRef>, req: Request) -> Resp {
    let s = sync_or_resp!(r);
    check_auth!(s, req.headers());
    let id = header_str(req.headers(), "x-session-id").unwrap_or("").to_owned();
    let (_, body) = match read_json(req).await {
        Ok(v) => v,
        Err(e) => return e,
    };
    let sync = s.clone();
    let result = s.state.with_db(move |ctx, st| {
        if id.is_empty() || !sync.writes_allowed() || !sync.can_exchange() || st.has_uncommitted_chats()
            || ctx.persist_pending() || ctx.persist_in_flight() { return None; }
        let receipt = {
            let vol = sync.vol.lock_or_recover();
            if vol.presence.sole_reader() != Some(id.as_str()) { return None; }
            vol.home_delta.clone()?
        };
        let previous = receipt.before;
        let from = body.get("from").as_str()?;
        let epoch = sync.meta("epoch")?.as_f64()?;
        if id != previous.reader || previous.epoch + 1. != epoch || body.get("epoch").as_f64() != Some(epoch)
            || (previous.etag.as_deref() != Some(from) && previous.revision.as_deref() != Some(from))
            || st.revision() != Some(&receipt.tag) || ctx.doc.generation() != receipt.generation {
            return None;
        }
        if body.has("accepted") {
            if body.get("accepted").as_str()? != receipt.tag || !sync.state.session_lock.acknowledge_view(&id) { return None; }
            sync.vol.lock_or_recover().home_delta = None;
            return Some(jsobj! {"ok" => true});
        }
        let mut offer = jsobj! {"ok" => true, "epoch" => epoch, "tag" => receipt.tag, "rooms" => receipt.rooms};
        if let Some(counters) = receipt.counters { offer.set("counters", counters); }
        Some(offer)
    }).await;
    json_resp(200, result.unwrap_or_else(|| jsobj! {"ok" => false}))
}
