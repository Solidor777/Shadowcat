//! Changes to documents: the general write, the undo of one's own change and the three merges
//! between a template and its copies.

use std::sync::Arc;

use super::{data_detail, data_reason};
use crate::commands::{CallCtx, Outcome};
use crate::data::asset::removal::AssetStore;
use crate::data::command::WriteOrigin;
use crate::data::document::WorldRole;
use crate::ws::conn::merge_intents::handle_merge_intent;
use crate::ws::protocol::{
    ChangeRef, ChangeStepInput, ClientMsg, IntentInput, MergeErrorKind, RejectReason, ServerMsg,
    UndoChangeInput, UndoErrorReply, UndoResultReply,
};
use crate::ws::room::undo::{ModuleSource, PutBack, StepRequest, UndoRefusal, UndoRequest};
use crate::ws::session_pause;
use uuid::Uuid;

/// The most operations a player's `Intent` may carry, and the count `WS_MAX_MESSAGE_BYTES` is
/// sized from: that many documents, each at its three-block cap (`system`+`engine`+`base`, see
/// `MAX_DOCUMENT_BLOCK_BYTES`). Embedded children have no cap of their own on count or depth; the
/// frame's byte limit bounds them.
pub(crate) const MAX_INTENT_DOCS: usize = 16;

/// The most operations a GM's `Intent` may carry: preparing a scene writes hundreds of small
/// documents as one change. The frame's byte limit is the same as for a player.
pub(crate) const MAX_INTENT_OPS_GM: usize = 500;

/// Map a write-path error to the client-actionable reject category, plus an optional
/// player-presentable detail string carried on `ServerMsg::Reject.detail`.
pub(crate) fn reject_reason(e: &crate::data::DataError) -> (RejectReason, Option<String>) {
    use crate::data::DataError::*;
    match e {
        Forbidden => (RejectReason::Forbidden, None),
        Conflict(_) => (RejectReason::Conflict, None),
        OpFailed(m) => (RejectReason::Invalid, Some(m.clone())),
        NoBackup => (RejectReason::Invalid, Some(e.to_string())),
        Validator(fault) => (
            RejectReason::Invalid,
            Some(format!("validator {} faulted", fault.module)),
        ),
        _ => (RejectReason::Invalid, None),
    }
}

/// Changes documents. The event that everyone receives confirms the change.
///
/// Every write from a caller is published as `WriteOrigin::Client`: the message has no field that
/// could choose another origin, so the origins of the server's own writes stay out of reach.
pub(crate) async fn intent(call: &CallCtx<'_>, input: IntentInput) -> Outcome {
    let IntentInput { intent_id, ops } = input;
    let rejected = |reason: RejectReason, detail: Option<String>| ServerMsg::Reject {
        intent_id,
        reason,
        detail,
    };
    // Checked before any operation is authorized: a frame of tiny documents can pass the byte
    // limit and still hold any number of them.
    let limit = match call.ctx.world_role {
        WorldRole::Gm => MAX_INTENT_OPS_GM,
        _ => MAX_INTENT_DOCS,
    };
    if ops.len() > limit {
        let detail = Some(format!(
            "intent carries {} ops, exceeding the {limit}-op limit",
            ops.len()
        ));
        let frame = rejected(RejectReason::Invalid, detail.clone());
        return Outcome::refused("invalid", detail, frame);
    }
    // Only the server writes chat messages (`chat::send_message`).
    if crate::chat::ops_target_message(&ops) {
        let detail = Some("chat messages are not written as documents".into());
        return Outcome::refused("forbidden", detail, rejected(RejectReason::Forbidden, None));
    }
    let repo = call.state.repo.as_ref();
    let paused = session_pause::intent_refusal(call.room, repo, call.ctx, intent_id, &ops).await;
    if let Some(frame) = paused {
        return Outcome::refused("paused", None, Arc::unwrap_or_clone(frame));
    }
    let origin = WriteOrigin::Client;
    let published = call
        .room
        .publish_intent(repo, call.ctx, intent_id, ops, call.now, origin)
        .await;
    match published {
        Ok(_) => Outcome::Done(None),
        Err(e) => {
            let (reason, detail) = reject_reason(&e);
            tracing::debug!(world = %call.room.world_id, %intent_id, ?reason, error = ?e, "intent rejected");
            Outcome::refused(data_reason(&e), data_detail(&e), rejected(reason, detail))
        }
    }
}

/// Puts one of the caller's own changes back, or does it again (`Room::put_back`). It always
/// answers; what was written reaches everyone as an event.
pub(crate) async fn undo_change(call: &CallCtx<'_>, input: UndoChangeInput) -> Outcome {
    let modules_dir = call.state.config.modules_path();
    let modules = module_source(call, &modules_dir);
    let req = UndoRequest {
        request_id: input.request_id,
        change: ChangeRef {
            seq: input.seq,
            change: input.change,
        },
        ts: call.now,
    };
    let repo = call.state.repo.as_ref();
    let assets_dir = call.state.config.assets_path();
    let store = asset_store(call, &assets_dir);
    // Held across the write, which moves asset files.
    let _files = call.state.write_barrier.read().await;
    let done = call
        .room
        .put_back(repo, call.ctx, modules, store, req)
        .await;
    undo_answer(input.request_id, done)
}

/// Takes back the caller's own newest change (`Room::put_back_own`). It always answers.
pub(crate) async fn change_undo(call: &CallCtx<'_>, input: ChangeStepInput) -> Outcome {
    step(call, false, input).await
}

/// Does again the change that was taken back last (`Room::put_back_own`). It always answers.
pub(crate) async fn change_redo(call: &CallCtx<'_>, input: ChangeStepInput) -> Outcome {
    step(call, true, input).await
}

/// One step through the caller's own history, forwards with `redo`.
async fn step(call: &CallCtx<'_>, redo: bool, input: ChangeStepInput) -> Outcome {
    let modules_dir = call.state.config.modules_path();
    let modules = module_source(call, &modules_dir);
    let repo = call.state.repo.as_ref();
    let assets_dir = call.state.config.assets_path();
    let store = asset_store(call, &assets_dir);
    let req = StepRequest {
        request_id: input.request_id,
        redo,
        ts: call.now,
    };
    // Held across the write, which moves asset files.
    let _files = call.state.write_barrier.read().await;
    let done = call
        .room
        .put_back_own(repo, call.ctx, modules, store, req)
        .await;
    undo_answer(input.request_id, done)
}

/// The installed modules of the server, in the folder `dir`.
fn module_source<'a>(call: &CallCtx<'a>, dir: &'a std::path::Path) -> ModuleSource<'a> {
    ModuleSource {
        dir,
        cache: &call.state.ws.module_scan_cache,
    }
}

/// The server's asset files, in the folder `root`, and its trash.
fn asset_store<'a>(call: &CallCtx<'a>, root: &'a std::path::Path) -> AssetStore<'a> {
    AssetStore {
        root,
        trash: &call.state.trash,
    }
}

/// The reply to the request `request_id` to put a change back.
fn undo_answer(request_id: Uuid, done: Result<PutBack, UndoRefusal>) -> Outcome {
    match done {
        Ok(done) => Outcome::Done(Some(Box::new(ServerMsg::UndoResult(UndoResultReply {
            request_id,
            now: done.now,
            warnings: done.notes,
        })))),
        Err(refusal) => {
            let (word, reason, detail) = match refusal {
                UndoRefusal::Impossible(text) => ("invalid", RejectReason::Invalid, text),
                UndoRefusal::Forbidden(text) => ("forbidden", RejectReason::Forbidden, text),
                UndoRefusal::NotNow(text) => ("conflict", RejectReason::Conflict, text),
            };
            let frame = ServerMsg::UndoError(UndoErrorReply {
                request_id,
                reason,
                detail: Some(detail.clone()),
            });
            Outcome::refused(word, Some(detail), frame)
        }
    }
}

/// Merges a template into a copy, a copy's template into every copy, or sets a copy back to its
/// template. It always answers: the result holds the conflicts, which no event carries.
pub(crate) async fn merge(call: &CallCtx<'_>, msg: ClientMsg) -> Outcome {
    let repo = call.state.repo.as_ref();
    let Some(frame) = handle_merge_intent(call.room, repo, call.ctx, msg, call.now).await else {
        return Outcome::dropped("invalid");
    };
    let ServerMsg::MergeError { reason, .. } = &frame else {
        return Outcome::Done(Some(Box::new(frame)));
    };
    let (word, detail) = match reason {
        MergeErrorKind::NotFound => ("not_found", "no such document in this world"),
        MergeErrorKind::NotAnInstance => ("invalid", "the document is not a copy of a template"),
        MergeErrorKind::Forbidden => ("forbidden", "you may not change that document"),
        MergeErrorKind::CorruptBase => ("invalid", "the copy's record of its template is damaged"),
        MergeErrorKind::StaleResolutions(_) => (
            "conflict",
            "the documents changed since the conflicts were listed",
        ),
        MergeErrorKind::UnknownResolution(_) => ("invalid", "a resolution names no conflict"),
        MergeErrorKind::Unresolvable(_) => (
            "invalid",
            "the template's side cannot be taken at that path",
        ),
        MergeErrorKind::Internal => ("internal", "the merge failed"),
    };
    Outcome::refused(word, Some(detail.into()), frame)
}
