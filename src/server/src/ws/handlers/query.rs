//! Messages that read and change nothing: the search and the route finder. The answer goes to the
//! caller alone.

use uuid::Uuid;

use crate::commands::{CallCtx, Outcome};
use crate::data::membership::PermissionContext;
use crate::data::repository::Repository;
use crate::data::search::MAX_SEARCH_DOC_TYPES;
use crate::ws::protocol::{
    PathErrorReason, PathResultReply, PathfindInput, SearchInput, SearchResultReply, ServerMsg,
};

/// The `ClientMsg::Pathfind` frame's payload, carried as one value from the ingress match arm
/// into `handle_pathfind`.
///
/// INVARIANT: every field is CLIENT-SUPPLIED and unauthorized at construction. `handle_pathfind`
/// is where each earns trust: `scene` via the non-GM presence gate
/// (`SceneEcs::user_owns_token_in_scene`), `token` via the effective-ownership plus
/// same-scene-parent check, and `footprint_radius` only when no `token` is named — a named token
/// REPLACES it with `SceneEcs::resolve_token_footprint`'s value, so a route preview and the
/// authoritative gate cannot disagree about the mover's size.
///
/// This is deliberately NOT the same type as `scene::RouteRequester` or the parameters of
/// `SceneEcs::pathfind`, even though `scene`/`start`/`waypoints`/`footprint_radius` reach that
/// call: these are the pre-authorization values, and one shared type across the boundary would
/// let a caller forward the frame straight through, skipping the token-derived footprint override.
pub(crate) struct PathfindRequest {
    /// Correlation id echoed on the `PathResult`/`PathError` reply.
    pub(crate) request_id: Uuid,
    /// The scene to route in. Not proof of presence — see the struct INVARIANT.
    pub(crate) scene: Uuid,
    /// The mover's current position, the route's first point.
    pub(crate) start: (f64, f64),
    /// Ordered leg list whose last element is the goal.
    pub(crate) waypoints: Vec<(f64, f64)>,
    /// Hypothetical footprint radius in cells; IGNORED when `token` is `Some`.
    pub(crate) footprint_radius: f64,
    /// Optional footprint source. Authorized before use, and never a presence proof.
    pub(crate) token: Option<Uuid>,
}

/// Builds the `PathError` reply for `reason`, deriving the presentable text from the reason so the
/// two cannot disagree.
pub(crate) fn path_error(request_id: Uuid, reason: PathErrorReason) -> ServerMsg {
    ServerMsg::PathError {
        request_id,
        message: reason.message().to_string(),
        reason,
    }
}

impl From<crate::scene::pathfinding::PathFail> for PathErrorReason {
    /// The one mapping from a pathfinder failure to the wire reason: every `PathFail` reaches the
    /// wire through it, so the presentable text and the typed reason cannot disagree.
    fn from(fail: crate::scene::pathfinding::PathFail) -> Self {
        use crate::scene::pathfinding::PathFail;
        match fail {
            PathFail::Invalid => PathErrorReason::Invalid,
            PathFail::Unreachable => PathErrorReason::Unreachable,
            PathFail::Exceeded => PathErrorReason::Exceeded,
        }
    }
}

/// Resolve and execute a one-shot grid pathfind request.
///
/// INVARIANT (no-lock-across-await): the scene read guard is taken twice — once to read
/// `movement_restriction` (then dropped), and once to call `pathfind` (then dropped again) —
/// so `get_explored` can be awaited between them without holding the lock.
/// INVARIANT (one-shot-to-requester): the reply is placed directly on `etx`; it is never
/// broadcast to the room.
/// INVARIANT (scene presence): a non-GM requester must control a token in the named scene. A
/// `Pathfind` frame MAY name a token (`token`), but that is a footprint source, not a presence
/// proof — it is separately authorized (owned + parented to this scene) and never substitutes for
/// this scan. Without the scan a player can route-preview inside a scene they have never entered:
/// an `unrestricted` scene has no visibility mask to fail closed on, and the returned polyline
/// discloses that scene's `blocksMove` wall layout.
pub(crate) async fn handle_pathfind(
    req: PathfindRequest,
    ctx: &crate::data::membership::PermissionContext,
    room: &crate::ws::room::Room,
    repo: &dyn crate::data::repository::Repository,
) -> ServerMsg {
    let PathfindRequest {
        request_id,
        scene,
        start,
        waypoints,
        footprint_radius,
        token,
    } = req;
    let is_gm = ctx.world_role == crate::data::document::WorldRole::Gm;
    // The non-GM presence gate, ahead of any routing work. `user_owns_token_in_scene` is a
    // document scan routed through `token_effective_owner`, so ownership is the same rule the
    // write-authz and vision paths enforce (per-token override, else the linked actor's owner) —
    // and it costs no raycast, which matters because `Pathfind` is unrate-limited and fires
    // repeatedly during a drag preview. The reply is the same generic `PathError` an out-of-mask
    // route gets: it discloses nothing about whether the scene exists, is walled, or is merely
    // unreachable.
    //
    // Deliberate asymmetry — do NOT "fix" it by forking a looser ownership test: this gate keys
    // on effective OWNERSHIP, while the visibility mask additionally unions tokens the requester
    // holds whole-document `cap::READ` on when `observerVision` is on. A user whose only vision
    // in a scene comes from that observer tier therefore
    // has a mask there but is refused a route preview. That is the fail-closed direction (a route
    // preview is a precursor to moving a token, which observer tier does not grant), and matching
    // the mask's wider source here would hand route previews — and the wall geometry they
    // disclose — to a user who controls nothing in the scene. The below authorization of a named
    // `token` keys on the SAME effective-ownership rule, for the same reason: it is a footprint
    // source, not a wider presence grant.
    if !is_gm {
        let present = {
            let s = room.scene().read().await;
            s.user_owns_token_in_scene(ctx.user_id, scene)
        };
        if !present {
            return path_error(request_id, PathErrorReason::Unreachable);
        }
    }
    // The world's capability grants — an input to the movement-budget clamp's `cap::READ`
    // resolution (`budget_gate_for_token`) and to the mask's observer-vision source admission
    // (`gather_vision_sources_in_scene` via `RouteRequester`), fetched ahead of any scene read
    // guard exactly as
    // `Room::execute_move` fetches it (no await under a guard). Unconditional for the same
    // reason there: whether a combat is running is only knowable under the guard. Fails closed
    // like the executor — an unresolvable authority input refuses the preview generically.
    let world_defaults = match repo.world_cap_defaults(room.world_id).await {
        Ok(wd) => wd,
        Err(_) => {
            return path_error(request_id, PathErrorReason::Unreachable);
        }
    };
    // Check movement_restriction under a short read guard, then drop it. The grid kind is
    // captured in the SAME guard from the `ResolvedScene` already being resolved, so the decode
    // below never re-acquires the lock for it. The mover's level is captured here too: explored
    // memory is keyed per level, and a token-less hypothetical preview routes (and remembers) at
    // ground.
    let (need_explored, grid_kind, mover_level, explored_key) = {
        let s = room.scene().read().await;
        let resolved = s.resolve_scene(scene);
        let levels = s.scene_levels(scene);
        let mover_elevation = match token {
            Some(t) => s.token_mover_elevation(t),
            None => crate::scene::elevation::GROUND,
        };
        (
            !is_gm
                && matches!(
                    resolved.movement_restriction,
                    crate::scene::MovementRestriction::Revealed
                ),
            resolved.grid_kind,
            crate::scene::elevation::level_of(&levels, mover_elevation)
                .map(|l| l.id.clone())
                .unwrap_or_default(),
            crate::scene::explored::explored_fog_key(resolved.fog_pooling, ctx.user_id),
        )
    };
    // Fetch explored (if needed) after the lock is dropped.
    let explored = if need_explored {
        match repo.get_explored(scene, &mover_level, explored_key).await {
            Ok(Some(blob)) => Some(crate::scene::explored::ExploredSet::from_bytes(
                &blob, grid_kind,
            )),
            // Fail closed: Revealed degrades to visible-only on any error/miss.
            _ => None,
        }
    } else {
        None
    };
    // Take a fresh read guard to authorize/derive a named token's footprint (if any) and
    // call pathfind — folded into the SAME guard so the read count is unchanged.
    //
    // The named token is authorized before it is used: effective ownership (the same
    // `token_effective_owner` rule the presence gate and write-authz use — never a forked, looser
    // test) AND membership in the named scene. A caller-supplied token id that skipped either check
    // would be a size oracle, and a cross-scene id would source a footprint from a scene the
    // requester has no presence in. Failure returns the SAME generic PathError an unreachable route
    // gets, disclosing nothing about the token's existence. A GM is exempt from the ownership half
    // (they control the scene) but not from the scene-membership half.
    let s = room.scene().read().await;
    // The mover's resolved locomotion traits, computed ONCE here from the SAME authorized token
    // the footprint derives from (a hypothetical-footprint preview names no mover and is
    // non-exempt; an unauthorized token id fails closed behind the generic error before any
    // tag resolution happens). The router never re-derives them — `PathInputs.traits`'s doc.
    let mut traits = crate::scene::pathfinding::MoveTraits::default();
    let footprint_radius = match token {
        Some(t) => {
            let derived = match s.token_scene_and_effective_owner(t) {
                Some((t_scene, _)) if t_scene != scene => None,
                Some((_, owner)) if !is_gm && owner != Some(ctx.user_id) => None,
                Some(_) => s.resolve_token_footprint(t, scene),
                None => None,
            };
            match derived {
                Some(r) => {
                    let mover_tags = s.token_movement_tags(t);
                    traits = crate::scene::pathfinding::MoveTraits {
                        ignore_terrain: crate::scene::movement_tags::ignores_terrain_cost(
                            &mover_tags,
                        ),
                        tags: mover_tags,
                    };
                    r
                }
                None => {
                    return path_error(request_id, PathErrorReason::Unreachable);
                }
            }
        }
        None => footprint_radius,
    };
    // The movement-budget preview clamp, resolved through the SAME gate the executor uses
    // (`budget_gate_for_token` + `resolve_budget`) for a named, authorized token — a
    // hypothetical-footprint preview names no combatant identity and is never clamped.
    // `NotYourTurn`/`Unresolvable` mirror the executor's refusals behind the one generic
    // wording; `Resolved` yields a ceiling only for an enforced Hard caller, so GM/Warn/
    // None/exempt previews pass no budget and are untouched. The decrement half of a
    // resolution is ignored: a preview commits nothing.
    let mut budget_cells: Option<f64> = None;
    // The reply value disclosed as `PathResult.budget_cells`: present whenever the caller is
    // `enforced` on the named combatant (GM included), regardless of enforcement mode — distinct
    // from `budget_cells` above, which stays the `Hard`-only truncation ceiling `s.pathfind(..)`
    // consumes. The two locals must never share a binding: reusing `budget_cells` for the reply
    // would truncate `Warn`/`None` previews that must render in full.
    let mut reply_budget_cells: Option<f64> = None;
    if let Some(t) = token {
        if let Some(bg) = crate::ws::room::budget_gate_for_token(&s, scene, t, ctx, &world_defaults)
        {
            let enforced = bg.enforced();
            match crate::ws::room::resolve_budget(&bg, is_gm) {
                crate::ws::room::BudgetResolution::NotYourTurn
                | crate::ws::room::BudgetResolution::Unresolvable => {
                    return path_error(request_id, PathErrorReason::Unreachable);
                }
                crate::ws::room::BudgetResolution::Resolved {
                    budget_cells: b,
                    decrement,
                } => {
                    budget_cells = b;
                    if enforced {
                        reply_budget_cells = decrement.map(|d| d.resource_cells());
                    }
                }
            }
        }
    }
    match s.pathfind(
        crate::scene::RouteRequester {
            user: ctx.user_id,
            is_gm,
            world_role: ctx.world_role,
            world_defaults: &world_defaults,
            explored: explored.as_ref(),
        },
        scene,
        start,
        &waypoints,
        crate::scene::RouteMover {
            footprint_radius,
            budget_cells,
            traits,
            // The mover's floor: resolved off the named token's stored elevation (the same
            // re-resolution `footprint_radius` gets above), never the wire's claim; a token-less
            // hypothetical preview routes at ground.
            elevation: match token {
                Some(t) => s.token_mover_elevation(t),
                None => crate::scene::elevation::GROUND,
            },
            token,
        },
    ) {
        Ok(outcome) => ServerMsg::PathResult(PathResultReply {
            request_id,
            path: outcome.path,
            cost: outcome.cost,
            arrested: outcome.arrested,
            truncated: outcome.truncated,
            budget_cells: reply_budget_cells,
        }),
        Err(e) => path_error(request_id, e.into()),
    }
}

/// Finds a route for a token or for a size.
pub(crate) async fn pathfind(call: &CallCtx<'_>, input: PathfindInput) -> Outcome {
    let req = PathfindRequest {
        request_id: input.request_id,
        scene: input.scene,
        start: input.start,
        waypoints: input.waypoints,
        footprint_radius: input.footprint_radius,
        token: input.token,
    };
    let frame = handle_pathfind(req, call.ctx, call.room, call.state.repo.as_ref()).await;
    let ServerMsg::PathError {
        reason, message, ..
    } = &frame
    else {
        return Outcome::Done(Some(Box::new(frame)));
    };
    let word = match reason {
        PathErrorReason::Unreachable => "unreachable",
        PathErrorReason::Invalid => "invalid",
        PathErrorReason::Exceeded => "exceeded",
    };
    let detail = message.clone();
    Outcome::refused(word, Some(detail), frame)
}

/// Searches once and answers with the matches.
pub(crate) async fn search(call: &CallCtx<'_>, input: SearchInput) -> Outcome {
    run_search(
        call.state.repo.as_ref(),
        call.ctx,
        call.room.world_id,
        &input,
    )
    .await
}

/// One search as `ctx` in `world`. A connection's send task calls it too when it starts a live
/// search; that task holds no `CallCtx`, so the parts come one by one.
pub(crate) async fn run_search(
    repo: &dyn Repository,
    ctx: &PermissionContext,
    world: Uuid,
    input: &SearchInput,
) -> Outcome {
    let request_id = input.request_id;
    let refused = |reason: &str, message: &str| {
        let frame = ServerMsg::SearchError {
            request_id,
            message: message.into(),
        };
        Outcome::refused(reason, Some(message.into()), frame)
    };
    if input.doc_types.len() > MAX_SEARCH_DOC_TYPES {
        return refused("invalid", "too many doc types");
    }
    match repo
        .search(ctx, world, &input.query, input.limit, &input.doc_types)
        .await
    {
        Ok(hits) => Outcome::Done(Some(Box::new(ServerMsg::SearchResult(SearchResultReply {
            request_id,
            hits,
        })))),
        Err(error) => {
            tracing::debug!(%world, %request_id, %error, "search failed");
            refused("internal", "search failed")
        }
    }
}
