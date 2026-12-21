//! Chat: sending, editing, deleting, correcting a roll, changing who may read, and drawing from a
//! table. The event that everyone receives confirms the change; a refusal goes to the caller alone,
//! with text that gives nothing hidden away.

use uuid::Uuid;

use super::data_reason;
use crate::chat::{
    command_message_id, handle_delete_message, handle_edit_message, handle_recalc_roll,
    handle_revise_audience, handle_send_message, run_pending_enrichments, LinkPreviewDeps,
    MessageRequestCtx, PendingEnrichment, PostPublishDeps, RecalcRollError, RecalcRollRequestCtx,
    SendMessageError, WireRecalcOp,
};
use crate::commands::{CallCtx, Outcome};
use crate::data::command::Command;
use crate::tables::{handle_draw_table, DrawTableError, DrawTableRequestCtx};
use crate::ws::protocol::{
    DeleteMessageInput, DrawTableInput, EditMessageInput, RecalcRollInput, ReviseAudienceInput,
    SendMessageInput, ServerMsg,
};
use crate::ws::MESSAGE_RATE_PER_MIN;

/// The parts of the link preview fetcher.
fn preview<'a>(call: &CallCtx<'a>) -> LinkPreviewDeps<'a> {
    LinkPreviewDeps {
        client: &call.state.ws.link_preview_client,
        cache: &call.state.ws.link_preview_cache,
        rate: &call.state.ws.preview_rate,
    }
}

/// What sending and editing need.
fn message_ctx<'a>(call: &CallCtx<'a>) -> MessageRequestCtx<'a> {
    MessageRequestCtx {
        room: call.room,
        repo: call.state.repo.as_ref(),
        ctx: call.ctx,
        rate: &call.state.ws.message_rate,
        vfx_rate: &call.state.ws.vfx_rate,
        preview: preview(call),
        now: call.now,
        budget_per_min: MESSAGE_RATE_PER_MIN,
    }
}

/// What correcting a roll and changing the readers need.
fn revision_ctx<'a>(call: &CallCtx<'a>) -> RecalcRollRequestCtx<'a> {
    RecalcRollRequestCtx {
        room: call.room,
        repo: call.state.repo.as_ref(),
        ctx: call.ctx,
        rate: &call.state.ws.message_rate,
        now: call.now,
        budget_per_min: MESSAGE_RATE_PER_MIN,
    }
}

/// Fetches the link previews and pictures of a message after it is published, in a task of its own,
/// so that the caller does not wait for other sites.
pub(crate) fn spawn_enrichment(
    call: &CallCtx<'_>,
    message_id: Uuid,
    pending: Vec<PendingEnrichment>,
) {
    let state = call.state;
    let deps = PostPublishDeps {
        room: call.room.clone(),
        repo: state.repo.clone(),
        client: state.ws.link_preview_client.clone(),
        assets_root: state.config.assets_path(),
        retain_originals: state.config.retain_originals,
        max_image_bytes: state.config.image_max_bytes,
        write_barrier: state.write_barrier.clone(),
        preview_fetch_locks: state.preview_fetch_locks.clone(),
        trash: state.trash.clone(),
    };
    let world = call.room.world_id;
    tokio::spawn(run_pending_enrichments(deps, message_id, world, pending));
}

/// Ends a call that published `cmd`, and starts what is still to be fetched for its message.
fn published(call: &CallCtx<'_>, cmd: &Command, pending: Vec<PendingEnrichment>) -> Outcome {
    if let (false, Some(message_id)) = (pending.is_empty(), command_message_id(cmd)) {
        spawn_enrichment(call, message_id, pending);
    }
    Outcome::Done(None)
}

/// A refusal with the text that the error shows to a person.
fn refused(call: &CallCtx<'_>, request_id: Uuid, reason: &str, message: String) -> Outcome {
    tracing::debug!(world = %call.room.world_id, user = %call.ctx.user_id, reason, %message, "chat call rejected");
    let frame = ServerMsg::ChatError {
        request_id,
        message: message.clone(),
    };
    Outcome::refused(reason, Some(message), frame)
}

/// The word for an error of sending, editing, deleting or changing the readers.
fn message_reason(e: &SendMessageError) -> &'static str {
    use SendMessageError as E;
    match e {
        E::RateLimited => "rate_limited",
        E::Forbidden | E::ActorNotSpeakable => "forbidden",
        E::NotFound | E::UnknownRecipient | E::UnknownChannel => "not_found",
        E::Empty
        | E::TooLong
        | E::AudienceLocked
        | E::RollImmutable
        | E::NoReplyTarget
        | E::BlindNeedsRoll
        | E::Roll(_) => "invalid",
        E::Data(e) => data_reason(e),
    }
}

/// Posts a message or runs a chat command. A visual effect started from chat posts no message.
pub(crate) async fn send_message(call: &CallCtx<'_>, input: SendMessageInput) -> Outcome {
    let SendMessageInput {
        request_id,
        channel,
        content,
        actor_owner,
        audience,
        system,
    } = input;
    let req = message_ctx(call);
    match handle_send_message(req, channel, content, actor_owner, audience, system).await {
        Ok(Some((cmd, pending))) => published(call, &cmd, pending),
        Ok(None) => Outcome::Done(None),
        Err(e) => refused(call, request_id, message_reason(&e), e.to_string()),
    }
}

/// Replaces the text of a message.
pub(crate) async fn edit_message(call: &CallCtx<'_>, input: EditMessageInput) -> Outcome {
    let EditMessageInput {
        request_id,
        message_id,
        content,
    } = input;
    match handle_edit_message(message_ctx(call), message_id, content).await {
        Ok((cmd, pending)) => published(call, &cmd, pending),
        Err(e) => refused(call, request_id, message_reason(&e), e.to_string()),
    }
}

/// Empties a message and marks it deleted.
pub(crate) async fn delete_message(call: &CallCtx<'_>, input: DeleteMessageInput) -> Outcome {
    let DeleteMessageInput {
        request_id,
        message_id,
    } = input;
    let deleted = handle_delete_message(
        call.room,
        call.state.repo.as_ref(),
        call.ctx,
        &call.state.ws.message_rate,
        message_id,
        call.now,
        MESSAGE_RATE_PER_MIN,
    )
    .await;
    match deleted {
        Ok(_) => Outcome::Done(None),
        Err(e) => refused(call, request_id, message_reason(&e), e.to_string()),
    }
}

/// Changes the dice of a roll that was already made.
pub(crate) async fn recalc_roll(call: &CallCtx<'_>, input: RecalcRollInput) -> Outcome {
    let RecalcRollInput {
        request_id,
        message_id,
        roll_id,
        ops,
    } = input;
    let ops = ops.into_iter().map(WireRecalcOp::into_recalc_op).collect();
    match handle_recalc_roll(revision_ctx(call), message_id, roll_id, ops).await {
        Ok(_) => Outcome::Done(None),
        Err(e) => {
            let reason = match &e {
                RecalcRollError::Forbidden => "forbidden",
                RecalcRollError::NotFound | RecalcRollError::RollNotFound => "not_found",
                RecalcRollError::NoStoredState => "invalid",
                RecalcRollError::RateLimited => "rate_limited",
                RecalcRollError::Data(e) => data_reason(e),
            };
            refused(call, request_id, reason, e.to_string())
        }
    }
}

/// Changes who may read a message.
pub(crate) async fn revise_audience(call: &CallCtx<'_>, input: ReviseAudienceInput) -> Outcome {
    let ReviseAudienceInput {
        request_id,
        message_id,
        audience,
    } = input;
    match handle_revise_audience(revision_ctx(call), message_id, audience).await {
        Ok(_) => Outcome::Done(None),
        Err(e) => refused(call, request_id, message_reason(&e), e.to_string()),
    }
}

/// Draws rows from a table and posts them.
pub(crate) async fn draw_table(call: &CallCtx<'_>, input: DrawTableInput) -> Outcome {
    let DrawTableInput {
        request_id,
        table_id,
        channel,
        count,
        actor_owner,
        audience,
    } = input;
    let req = DrawTableRequestCtx {
        room: call.room,
        repo: call.state.repo.as_ref(),
        ctx: call.ctx,
        rate: &call.state.ws.message_rate,
        preview: preview(call),
        now: call.now,
        budget_per_min: MESSAGE_RATE_PER_MIN,
        #[cfg(test)]
        seed: None,
    };
    match handle_draw_table(req, table_id, channel, count, actor_owner, audience).await {
        Ok((cmd, pending)) => published(call, &cmd, pending),
        Err(e) => {
            use DrawTableError as E;
            let reason = match &e {
                E::RateLimited => "rate_limited",
                E::Forbidden | E::ActorNotSpeakable => "forbidden",
                E::NotFound | E::UnknownChannel | E::UnknownRecipient => "not_found",
                E::TooMany
                | E::TooDeep
                | E::Cycle
                | E::EmptyTable
                | E::MissingAsset
                | E::Roll(_)
                | E::TooLong => "invalid",
                E::Data(e) => data_reason(e),
            };
            refused(call, request_id, reason, e.to_string())
        }
    }
}
