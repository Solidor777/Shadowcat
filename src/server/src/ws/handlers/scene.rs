//! What happens on a scene: moves, doors, placed effects and portals. The event or the broadcast that
//! everyone receives confirms the change. The text of a refusal depends on the caller's role: a
//! player gets one fixed sentence, which tells nothing about what the map hides.

use std::sync::Arc;

use uuid::Uuid;

use super::{data_detail, data_reason};
use crate::commands::{CallCtx, Outcome};
use crate::ws::protocol::{
    ChoosePortalInput, MoveRequestInput, OpenPortalInput, PlaceEffectInput, ServerMsg,
    ToggleDoorInput, TokenMove,
};
use crate::ws::room::{DoorToggleError, PlaceEffectInputs, PortalChoiceError, ToggleDoorInputs};
use crate::ws::time::now_millis;

/// Resolve and execute a server-authoritative move request.
///
/// INVARIANT (broadcast-not-requester): for each token that may move, broadcasts its `MoveStream`
/// out-of-band to the room via `Room::broadcast_aux_shared` (no seq, mirrors `ScenePing`). No
/// success frame is returned to the requester's `etx` — the broadcast IS the notification. The
/// atomic position `Event` from `commit_ops_locked` carries the authoritative position update for
/// document-store sync.
/// INVARIANT (no-geometry-leak): a refused token is answered with a generic
/// `MoveError { message: "move rejected" }` to `etx` only — no path geometry or vision state
/// is disclosed. The reply is a refusal when every token is refused, else part of a success.
/// INVARIANT (mover_vision): each frame's `ServerMsg::MoveStream.mover_vision` is `None` for
/// GM movers (no fog to sweep) and `Some` for player movers; the mapping to wire `VisionSample`
/// (per-polygon vertex capping, fail-closed under-reveal) lives in `Room::execute_move`'s frame
/// construction.
pub(crate) async fn handle_move_request(
    room: &crate::ws::room::Room,
    repo: &dyn crate::data::repository::Repository,
    ctx: &crate::data::membership::PermissionContext,
    scene_id: Uuid,
    // Each token's ordered cell-center scene points: start … goal as `[f64; 2]` wire arrays.
    moves: Vec<TokenMove>,
    request_id: Uuid,
) -> Outcome {
    // Convert wire `[f64; 2]` arrays to the internal `(f64, f64)` tuple representation
    // expected by `Room::execute_move`.
    let asked: Vec<Uuid> = moves.iter().map(|one| one.token_id).collect();
    let moves = moves
        .into_iter()
        .map(|one| {
            let path = one.path.iter().map(|p| (p[0], p[1])).collect();
            (one.token_id, path)
        })
        .collect();
    // Single clock capture: `now` is used both as the committed event timestamp and as
    // `start_server_ms` so the animation origin equals the commit instant — a second
    // `now_millis()` call after `execute_move` returns (after the DB write) would drift
    // `start_server_ms` forward from the actual commit timestamp.
    let now = now_millis();
    let refusal = |tokens| ServerMsg::MoveError {
        request_id,
        tokens,
        message: "move rejected".into(),
        reason: None,
    };
    let inputs = crate::ws::room::MoveRequestInputs {
        scene_id,
        moves,
        ts: now,
        request_id,
    };
    match room.execute_move(repo, ctx, inputs).await {
        Ok(done) => {
            let moved = !done.moves.is_empty();
            for one in done.moves {
                room.broadcast_aux_shared(one.frame);
            }
            let mut refused = done.refused.into_iter();
            let Some((first, error)) = refused.next() else {
                // No success frame to the requester: the broadcast is the notification.
                return Outcome::Done(None);
            };
            let tokens = std::iter::once(first)
                .chain(refused.map(|(token, _)| token))
                .collect();
            let frame = refusal(tokens);
            if moved {
                Outcome::Done(Some(Box::new(frame)))
            } else {
                Outcome::refused(data_reason(&error), data_detail(&error), frame)
            }
        }
        Err(e) => Outcome::refused(data_reason(&e), data_detail(&e), refusal(asked)),
    }
}

/// Resolve and apply a door-toggle request (`ClientMsg::ToggleDoor`). The gate + commit live
/// in `Room::toggle_door`; this wrapper owns only the reply shape: on success, NOTHING is
/// returned to the requester's `etx` — the broadcast `Event` echo of the wall's Update is the
/// confirmation (the chat-ops asymmetric pattern, mirrored from `SendMessage`); on rejection,
/// a `DoorToggleError` to this connection only, whose message is role-conditioned through
/// `door_toggle_wire_message` (uniform "door rejected" for a non-GM — the variant itself would
/// disclose wall existence/reach/visibility/lock state the requester may not learn).
pub(crate) async fn handle_toggle_door(
    room: &crate::ws::room::Room,
    repo: &dyn crate::data::repository::Repository,
    ctx: &crate::data::membership::PermissionContext,
    req: crate::ws::room::ToggleDoorInputs,
) -> Outcome {
    let request_id = req.request_id;
    match room.toggle_door(repo, ctx, req).await {
        Ok(()) => Outcome::Done(None),
        Err(e) => {
            let reason = match &e {
                DoorToggleError::UnknownWall => "not_found",
                DoorToggleError::NoOwnedToken
                | DoorToggleError::OutOfReach
                | DoorToggleError::NotVisible
                | DoorToggleError::WallNotVisible => "forbidden",
                DoorToggleError::SceneMismatch | DoorToggleError::Locked => "invalid",
                DoorToggleError::Data(e) => data_reason(e),
            };
            let message = crate::ws::room::door_toggle_wire_message(&e, ctx.world_role);
            let frame = ServerMsg::DoorToggleError {
                request_id,
                message: message.clone(),
            };
            Outcome::refused(reason, Some(message), frame)
        }
    }
}

/// Resolve and apply a module-placed effect request (`ClientMsg::PlaceEffect`). The gate and
/// commit live in `Room::place_effect`; this wrapper owns the rate check and the reply shape: on
/// success NOTHING is returned (the broadcast `Event` of the region Create is the confirmation);
/// on rejection a `PlaceEffectError` to this connection only, whose message is role-conditioned
/// through `place_effect_wire_message`.
///
/// # Examples
///
/// ```text
/// let reply = handle_place_effect(&room, repo, &ctx, &modules_dir, &cache, &rate, req).await;
/// ```
pub(crate) async fn handle_place_effect(
    room: &crate::ws::room::Room,
    repo: &dyn crate::data::repository::Repository,
    ctx: &crate::data::membership::PermissionContext,
    modules_dir: &std::path::Path,
    cache: &Arc<crate::modules::ModuleScanCache>,
    rate: &crate::ws::PingRateLimiter,
    req: crate::ws::room::PlaceEffectInputs,
) -> Outcome {
    let request_id = req.request_id;
    let result = if rate.check(ctx.user_id, req.ts, crate::ws::MESSAGE_RATE_PER_MIN) {
        room.place_effect(repo, ctx, modules_dir, cache, req).await
    } else {
        Err(crate::ws::room::PlaceEffectError::RateLimited)
    };
    match result {
        Ok(()) => Outcome::Done(None),
        Err(e) => {
            use crate::ws::room::PlaceEffectError as E;
            let reason = match &e {
                E::UnknownPlacement | E::UnknownScene => "not_found",
                E::NotPermitted | E::CasterNotOwned => "forbidden",
                E::AreaRefused | E::OutOfRange | E::InvalidRegion(_) => "invalid",
                E::RateLimited => "rate_limited",
                E::Data(e) => data_reason(e),
            };
            let message = crate::ws::room::place_effect_wire_message(&e, ctx.world_role);
            let frame = ServerMsg::PlaceEffectError {
                request_id,
                message: message.clone(),
            };
            Outcome::refused(reason, Some(message), frame)
        }
    }
}

/// Spends one hit of `user_id`'s shared write budget (`WsState::message_rate`) for a
/// `ClientMsg::OpenPortal` or `ClientMsg::ChoosePortal`, before the request takes the world's
/// `publish_guard`. Refuses with `PortalChoiceError::RateLimited` once the budget is spent, so a
/// request loop cannot stall every other write in the world.
pub(crate) fn portal_rate_check(
    rate: &crate::ws::PingRateLimiter,
    user_id: Uuid,
) -> Result<(), crate::ws::room::PortalChoiceError> {
    if rate.check(user_id, now_millis(), crate::ws::MESSAGE_RATE_PER_MIN) {
        Ok(())
    } else {
        Err(crate::ws::room::PortalChoiceError::RateLimited)
    }
}

/// The refusal frame for a portal request's outcome: `None` on success, else a correlated
/// `PortalChoiceError` whose text is role-conditioned through `portal_choice_wire_message`
/// (uniform for a non-GM).
pub(crate) fn portal_error_frame(
    request_id: Uuid,
    outcome: Result<(), crate::ws::room::PortalChoiceError>,
    ctx: &crate::data::membership::PermissionContext,
) -> Option<ServerMsg> {
    outcome.err().map(|e| ServerMsg::PortalChoiceError {
        request_id,
        message: crate::ws::room::portal_choice_wire_message(&e, ctx.world_role),
        reason: None,
    })
}

/// Moves tokens, each along its path.
pub(crate) async fn move_request(call: &CallCtx<'_>, input: MoveRequestInput) -> Outcome {
    let MoveRequestInput {
        request_id,
        scene,
        moves,
    } = input;
    let repo = call.state.repo.as_ref();
    handle_move_request(call.room, repo, call.ctx, scene, moves, request_id).await
}

/// Opens, closes or locks a door.
pub(crate) async fn toggle_door(call: &CallCtx<'_>, input: ToggleDoorInput) -> Outcome {
    let req = ToggleDoorInputs {
        request_id: input.request_id,
        scene_id: input.scene_id,
        wall_id: input.wall_id,
        to: input.to,
        ts: call.now,
    };
    handle_toggle_door(call.room, call.state.repo.as_ref(), call.ctx, req).await
}

/// Places an area that an enabled module declares.
pub(crate) async fn place_effect(call: &CallCtx<'_>, input: PlaceEffectInput) -> Outcome {
    let req = PlaceEffectInputs {
        request_id: input.request_id,
        module: input.module,
        placement: input.placement,
        scene_id: input.scene_id,
        shape: input.shape,
        caster: input.caster,
        ts: call.now,
    };
    handle_place_effect(
        call.room,
        call.state.repo.as_ref(),
        call.ctx,
        &call.state.config.modules_path(),
        &call.state.ws.module_scan_cache,
        &call.state.ws.message_rate,
        req,
    )
    .await
}

/// The outcome of a portal request.
fn portal_outcome(
    call: &CallCtx<'_>,
    request_id: Uuid,
    result: Result<(), PortalChoiceError>,
) -> Outcome {
    let reason = match &result {
        Ok(()) => return Outcome::Done(None),
        Err(PortalChoiceError::UnknownOffer | PortalChoiceError::NoPortal) => "not_found",
        Err(PortalChoiceError::NotAuthorized) => "forbidden",
        Err(PortalChoiceError::TokenMoved) => "conflict",
        Err(PortalChoiceError::BadChoice) => "invalid",
        Err(PortalChoiceError::RateLimited) => "rate_limited",
        Err(PortalChoiceError::Data(e)) => data_reason(e),
    };
    match portal_error_frame(request_id, result, call.ctx) {
        Some(frame) => {
            let detail = match &frame {
                ServerMsg::PortalChoiceError { message, .. } => Some(message.clone()),
                _ => None,
            };
            Outcome::refused(reason, detail, frame)
        }
        None => Outcome::Done(None),
    }
}

/// Answers an offer to pass through a portal, or declines it, which changes nothing.
pub(crate) async fn choose_portal(call: &CallCtx<'_>, input: ChoosePortalInput) -> Outcome {
    let ChoosePortalInput {
        request_id,
        offer_id,
        choice,
    } = input;
    let result = match portal_rate_check(&call.state.ws.message_rate, call.ctx.user_id) {
        Ok(()) => {
            let repo = call.state.repo.as_ref();
            call.room
                .handle_choose_portal(repo, call.ctx, offer_id, choice, call.now, request_id)
                .await
        }
        Err(e) => Err(e),
    };
    portal_outcome(call, request_id, result)
}

/// Asks for the offer of the portal a token stands in.
pub(crate) async fn open_portal(call: &CallCtx<'_>, input: OpenPortalInput) -> Outcome {
    let OpenPortalInput { request_id, token } = input;
    let result = match portal_rate_check(&call.state.ws.message_rate, call.ctx.user_id) {
        Ok(()) => {
            let repo = call.state.repo.as_ref();
            call.room
                .handle_open_portal(repo, call.ctx, token, call.now)
                .await
        }
        Err(e) => Err(e),
    };
    portal_outcome(call, request_id, result)
}
