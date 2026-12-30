//! The handlers as a browser sees them: each function here runs the handler of the same name and gives
//! the frame it sends to the connection.

use super::*;
use crate::commands::Outcome;
use crate::ws::handlers::scene;
use crate::ws::room::{PlaceEffectInputs, ToggleDoorInputs};

/// The frame a browser is sent.
fn frame(outcome: Outcome) -> Option<ServerMsg> {
    outcome.into_frame().map(|frame| *frame)
}

/// `scene::handle_move_request`.
pub(super) async fn handle_move_request(
    room: &Room,
    repo: &dyn Repository,
    ctx: &PermissionContext,
    scene_id: Uuid,
    token_id: Uuid,
    path: Vec<[f64; 2]>,
    request_id: Uuid,
) -> Option<ServerMsg> {
    let moves = vec![crate::ws::protocol::TokenMove { token_id, path }];
    frame(scene::handle_move_request(room, repo, ctx, scene_id, moves, request_id).await)
}

/// `scene::handle_toggle_door`.
pub(super) async fn handle_toggle_door(
    room: &Room,
    repo: &dyn Repository,
    ctx: &PermissionContext,
    req: ToggleDoorInputs,
) -> Option<ServerMsg> {
    frame(scene::handle_toggle_door(room, repo, ctx, req).await)
}

/// `scene::handle_place_effect`.
pub(super) async fn handle_place_effect(
    room: &Room,
    repo: &dyn Repository,
    ctx: &PermissionContext,
    modules_dir: &std::path::Path,
    cache: &Arc<crate::modules::ModuleScanCache>,
    rate: &crate::ws::PingRateLimiter,
    req: PlaceEffectInputs,
) -> Option<ServerMsg> {
    frame(scene::handle_place_effect(room, repo, ctx, modules_dir, cache, rate, req).await)
}

/// `combat::handle_combat_intent`.
pub(super) async fn handle_combat_intent(
    room: &Room,
    repo: &dyn Repository,
    ctx: &PermissionContext,
    msg: ClientMsg,
    now: i64,
    rate: &crate::ws::PingRateLimiter,
) -> Option<ServerMsg> {
    frame(crate::combat::handle_combat_intent(room, repo, ctx, msg, now, rate).await)
}
