//! Changes to documents: the general write and the three merges between a template and its copies.

use std::sync::Arc;

use super::{data_detail, data_reason};
use crate::commands::{CallCtx, Outcome};
use crate::data::command::WriteOrigin;
use crate::ws::conn::merge_intents::handle_merge_intent;
use crate::ws::protocol::{ClientMsg, IntentInput, MergeErrorKind, RejectReason, ServerMsg};
use crate::ws::session_pause;

/// Sizing assumption for the largest *legitimate* client-authored `Intent` frame this
/// protocol admits: one document at its three-block cap (`system`+`engine`+`base`, see
/// `MAX_DOCUMENT_BLOCK_BYTES`). This crate places no explicit cap on `ClientMsg::Intent.ops`'s
/// length or on embedded-child count/depth, so a batch of several such documents (e.g. a
/// multi-select move/duplicate) is the realistic upper bound a legitimate client sends in one
/// frame — sized generously below at `WS_MAX_MESSAGE_BYTES`, never assumed unbounded.
pub(crate) const MAX_INTENT_DOCS: usize = 16;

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
    // The byte limit of a frame is derived from this count, so both bound the same quantity. It is
    // checked before any operation is authorized: a frame of tiny documents can pass the byte
    // limit and still hold any number of them.
    if ops.len() > MAX_INTENT_DOCS {
        let detail = Some(format!(
            "intent carries {} ops, exceeding the {MAX_INTENT_DOCS}-op limit",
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
