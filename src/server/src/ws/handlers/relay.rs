//! Messages that are shown to the whole world and store no document: pings, emotes, rulers, visual
//! effects and presented notes, with the fog reset and the sound controls. A refused ping, emote,
//! ruler or effect sends a browser nothing: an error would tell a person that a scene or token they
//! may not see exists.

use uuid::Uuid;

use crate::audio::state::AudioError;
use crate::audio::transport::{handle_transport, TransportError};
use crate::commands::{CallCtx, Outcome};
use crate::data::sqlite::SqliteRepository;
use crate::notes::{handle_present_note, PresentNoteError};
use crate::ws::protocol::{
    AudioTransportInput, EmoteInput, PlayVfxInput, PresentNoteInput, ResetExploredFogInput,
    RulerUpdateInput, ScenePingInput, ServerMsg, WsErrorCode,
};
use crate::ws::room::Room;
use crate::ws::ruler::{canonical, origin_admissible, points_admissible, RULER_RATE_PER_MIN};
use crate::ws::vfx::{validate_bounds, vfx_permitted, VfxRequest};
use crate::ws::{scene_broadcast_permitted, AUDIO_RATE_PER_MIN, VFX_RATE_PER_MIN};

/// Pings, and emotes, one person may send in a minute. Each kind has its own budget.
const SIGNALS_PER_MIN: usize = 30;

/// Whether `scene` may be targeted by `ClientMsg::ResetExploredFog`: a `"scene"` document of
/// THIS room's world — mirrors `scene_broadcast_permitted`'s scene-ownership check (no
/// `cap::READ` requirement: the caller is already known to be a GM, who has full authority over
/// the world's own scenes). A deleted scene qualifies while this world holds explored areas of
/// it: they stay after the delete so that the scene can come back with them, and this reset is
/// how they go.
pub(crate) async fn reset_explored_fog_scene_ok(
    scene: Uuid,
    world_id: Uuid,
    repo: &SqliteRepository,
) -> bool {
    match crate::data::repository::Repository::get_document(repo, scene).await {
        Ok(Some(doc)) => {
            doc.doc_type == "scene" && crate::data::document::world_of(&doc) == Some(world_id)
        }
        Ok(None) => repo
            .has_explored_fog(world_id, scene)
            .await
            .unwrap_or(false),
        Err(_) => false,
    }
}

/// Resolve and apply a GM-only explored-fog reset (`ClientMsg::ResetExploredFog`). Refused with
/// the same generic `ServerMsg::Error { code: Forbidden }` frame for a non-GM sender and for a
/// scene absent from this world — mirroring the uniform-rejection shape every other GM-only
/// intent uses, even though a GM's own action naming a scene in their own world discloses
/// nothing new to them. **A `user`-scoped reset is additionally refused outright, with its own
/// distinct `BadMessage` (never `Forbidden` — this is a semantic conflict with the scene's
/// current mode, not an authorization failure) error, when the scene resolves to
/// `FogPooling::Shared`.** Under Shared pooling there is only ONE explored memory for the whole
/// scene — a per-user row is never read (`ws::conn::enrich_vision_explored`'s own key derivation
/// never keys on `user` there), so `Repository::reset_explored_fog(scene, level, Some(user))`
/// would match zero rows while this function still reported success and broadcast
/// `ServerMsg::ExploredFogReset`, letting a GM believe they wiped one player's memory when they
/// changed nothing. The alternative of silently remapping the requested `user` onto the pool
/// sentinel is REJECTED on purpose: "reset this one player" wiping every player's shared memory
/// is worse than refusing outright. The UNSCOPED path (`user: None`) is unaffected and stays
/// exactly as it was — it already deletes every row for the scene regardless of `user_id`,
/// which already includes the pool's own nil-sentinel row. The mode is resolved through the
/// SAME `SceneEcs::resolve_scene` the live `\"vision\"` read path folds `fog_pooling` through
/// (never a second way to learn a scene's mode) — this is GM-gated already (the check above),
/// so the refusal discloses nothing a GM may not already know about their own scene. On success
/// the matching `explored_fog` rows are deleted and `ServerMsg::ExploredFogReset` is broadcast
/// out-of-band to the room via `Room::broadcast_aux` (no seq, mirrors `ScenePing`);
/// `egress_loop`'s dedicated arm arms every connection's own debounced scene-channel re-eval on
/// receipt, so the next `"vision"` push (for every affected connection, including the resetting
/// GM's own) reflects the cleared rows.
pub(crate) async fn handle_reset_explored_fog(
    room: &crate::ws::room::Room,
    repo: &SqliteRepository,
    ctx: &crate::data::membership::PermissionContext,
    world_id: Uuid,
    scene: Uuid,
    user: Option<Uuid>,
    level: Option<String>,
) -> Option<ServerMsg> {
    let forbidden = ServerMsg::Error {
        code: WsErrorCode::Forbidden,
        message: "not authorized to reset explored fog".into(),
    };
    if ctx.world_role != crate::data::document::WorldRole::Gm {
        return Some(forbidden);
    }
    if !reset_explored_fog_scene_ok(scene, world_id, repo).await {
        return Some(forbidden);
    }
    if user.is_some() {
        let pooling = room.scene().read().await.resolve_scene(scene).fog_pooling;
        if pooling == crate::data::engine::FogPooling::Shared {
            return Some(ServerMsg::Error {
                code: WsErrorCode::BadMessage,
                message: "cannot reset one player's explored fog on a shared-pooling scene; \
                          reset the whole scene instead"
                    .into(),
            });
        }
    }
    if repo
        .reset_explored_fog(scene, level.as_deref(), user)
        .await
        .is_err()
    {
        return Some(ServerMsg::Error {
            code: WsErrorCode::Internal,
            message: "failed to reset explored fog".into(),
        });
    }
    room.broadcast_aux(ServerMsg::ExploredFogReset { scene, user, level });
    None
}

/// The `ClientMsg::Emote` payload's maximum byte length (minimum 1, enforced at the call
/// site): 16 bytes covers 1–4 emoji graphemes (a 4-byte code point plus variation
/// selector/ZWJ joiners) while capping the relayed frame size.
pub(crate) const EMOTE_MAX_BYTES: usize = 16;

/// Whether `ctx` may emote over `token` on `scene`: the token must be known to the room's
/// scene ECS, parented to `scene`, and effectively owned by the sender (a GM is exempt from
/// the ownership half, not the scene-membership half). Ownership routes through the SAME
/// `token_effective_owner` rule `handle_pathfind`'s token gate and the write-authz path use —
/// never a forked, looser test. Unlike `scene_broadcast_permitted` this reads the room's in-memory
/// ECS (zero pool reads), and unlike ping a token-less member has NO standing here. Denial is
/// a SILENT drop at the call site, so a non-owner never learns whether `token` exists.
pub(crate) async fn token_emote_permitted(
    room: &Room,
    scene: Uuid,
    token: Uuid,
    ctx: &crate::data::membership::PermissionContext,
) -> bool {
    let is_gm = ctx.world_role == crate::data::document::WorldRole::Gm;
    let s = room.scene().read().await;
    match s.token_scene_and_effective_owner(token) {
        Some((t_scene, owner)) => t_scene == scene && (is_gm || owner == Some(ctx.user_id)),
        None => false,
    }
}

/// Shows a ping at a point of a scene. The budget is checked first, then the scene, which costs one
/// document read. Coordinates are not checked.
pub(crate) async fn scene_ping(call: &CallCtx<'_>, input: ScenePingInput) -> Outcome {
    let ScenePingInput { scene, x, y } = input;
    let user = call.ctx.user_id;
    if !call
        .state
        .ws
        .ping_rate
        .check(user, call.now, SIGNALS_PER_MIN)
    {
        return Outcome::dropped("rate_limited");
    }
    let world = call.room.world_id;
    if !scene_broadcast_permitted(scene, call.ctx, world, call.state.repo.as_ref()).await {
        return Outcome::dropped("forbidden");
    }
    call.room
        .broadcast_aux(ServerMsg::ScenePing { scene, x, y, user });
    Outcome::Done(None)
}

/// Shows an emote over a token. It is authorized on the token, not on the scene
/// (`token_emote_permitted`).
pub(crate) async fn emote(call: &CallCtx<'_>, input: EmoteInput) -> Outcome {
    let EmoteInput {
        scene,
        token,
        emote,
    } = input;
    let user = call.ctx.user_id;
    if !call
        .state
        .ws
        .emote_rate
        .check(user, call.now, SIGNALS_PER_MIN)
    {
        return Outcome::dropped("rate_limited");
    }
    if !token_emote_permitted(call.room, scene, token, call.ctx).await {
        return Outcome::dropped("forbidden");
    }
    if emote.is_empty() || emote.len() > EMOTE_MAX_BYTES {
        return Outcome::dropped("invalid");
    }
    call.room.broadcast_aux(ServerMsg::Emote {
        scene,
        token,
        user,
        emote,
    });
    Outcome::Done(None)
}

/// Shows, moves or takes away the caller's ruler. The limits on the points are checked before the
/// scene, since they cost no read. Every connection gets the frame, the sender's too; `origin` lets
/// the tab that sent it leave it out.
pub(crate) async fn ruler_update(call: &CallCtx<'_>, input: RulerUpdateInput) -> Outcome {
    let RulerUpdateInput {
        scene,
        points,
        active,
        origin,
    } = input;
    let from = call.ctx.user_id;
    if !call
        .state
        .ws
        .ruler_rate
        .check(from, call.now, RULER_RATE_PER_MIN)
    {
        return Outcome::dropped("rate_limited");
    }
    if !points_admissible(&points) || !origin_admissible(&origin) {
        return Outcome::dropped("invalid");
    }
    let world = call.room.world_id;
    if !scene_broadcast_permitted(scene, call.ctx, world, call.state.repo.as_ref()).await {
        return Outcome::dropped("forbidden");
    }
    let (points, active) = canonical(points, active);
    call.room.broadcast_aux(ServerMsg::Ruler {
        from,
        scene,
        points,
        active,
        origin,
    });
    Outcome::Done(None)
}

/// Plays a visual effect once. Its budget is its own, so a burst of effects holds up no ping, emote
/// or message; the limits are checked before the scene, since they cost no read.
pub(crate) async fn play_vfx(call: &CallCtx<'_>, input: PlayVfxInput) -> Outcome {
    let user = call.ctx.user_id;
    if !call
        .state
        .ws
        .vfx_rate
        .check(user, call.now, VFX_RATE_PER_MIN)
    {
        return Outcome::dropped("rate_limited");
    }
    let req = VfxRequest {
        scene: input.scene,
        asset: input.asset,
        x: input.x,
        y: input.y,
        scale: input.scale,
        rotation: input.rotation,
        duration_ms: input.duration_ms,
        sound: input.sound,
        elevation: input.elevation,
    };
    if !validate_bounds(&req) {
        return Outcome::dropped("invalid");
    }
    let world = call.room.world_id;
    if !vfx_permitted(req.scene, call.ctx, world, call.state.repo.as_ref()).await {
        return Outcome::dropped("forbidden");
    }
    call.room.broadcast_aux(ServerMsg::Vfx {
        scene: req.scene,
        user,
        asset: req.asset,
        x: req.x,
        y: req.y,
        scale: req.scale,
        rotation: req.rotation,
        duration_ms: req.duration_ms,
        sound: req.sound,
        elevation: req.elevation,
        id: Uuid::new_v4(),
    });
    Outcome::Done(None)
}

/// Opens a note on everyone's screen. It spends the budget of visual effects.
pub(crate) async fn present_note(call: &CallCtx<'_>, input: PresentNoteInput) -> Outcome {
    let PresentNoteInput {
        request_id,
        note_id,
    } = input;
    let repo = call.state.repo.as_ref();
    let rate = &call.state.ws.vfx_rate;
    match handle_present_note(call.room, repo, call.ctx, rate, note_id, call.now).await {
        Ok(()) => Outcome::Done(None),
        Err(e) => {
            tracing::debug!(world = %call.room.world_id, user = %call.ctx.user_id, ?e, "present_note rejected");
            let reason = match e {
                PresentNoteError::Forbidden => "forbidden",
                PresentNoteError::RateLimited => "rate_limited",
                PresentNoteError::NotFound => "not_found",
                PresentNoteError::NotShared => "invalid",
                PresentNoteError::Data(_) => "internal",
            };
            let message = e.to_string();
            let frame = ServerMsg::ChatError {
                request_id,
                message: message.clone(),
            };
            Outcome::refused(reason, Some(message), frame)
        }
    }
}

/// Makes players forget what they explored. The broadcast that reaches everyone is the
/// confirmation.
pub(crate) async fn reset_explored_fog(
    call: &CallCtx<'_>,
    input: ResetExploredFogInput,
) -> Outcome {
    let ResetExploredFogInput { scene, user, level } = input;
    let repo = call.state.repo.as_ref();
    let world = call.room.world_id;
    match handle_reset_explored_fog(call.room, repo, call.ctx, world, scene, user, level).await {
        None => Outcome::Done(None),
        Some(frame) => {
            let (reason, detail) = match &frame {
                ServerMsg::Error { code, message } => (
                    match code {
                        WsErrorCode::Forbidden => "forbidden",
                        WsErrorCode::BadMessage => "invalid",
                        _ => "internal",
                    },
                    Some(message.clone()),
                ),
                _ => ("internal", None),
            };
            Outcome::refused(reason, detail, frame)
        }
    }
}

/// Plays, pauses, stops, seeks or skips a sound. The change to the world's sound state reaches
/// everyone as an event.
pub(crate) async fn audio_transport(call: &CallCtx<'_>, input: AudioTransportInput) -> Outcome {
    let refused = |reason: &str, message: String| {
        let frame = ServerMsg::AudioError {
            reason: message.clone(),
        };
        Outcome::refused(reason, Some(message), frame)
    };
    let user = call.ctx.user_id;
    if !call
        .state
        .ws
        .audio_rate
        .check(user, call.now, AUDIO_RATE_PER_MIN)
    {
        return refused("rate_limited", "too many audio commands".into());
    }
    let repo = call.state.repo.as_ref();
    match handle_transport(repo, call.ctx, call.room, input.op, call.now).await {
        Ok(()) => Outcome::Done(None),
        Err(e) => {
            let reason = match &e {
                TransportError::Forbidden => "forbidden",
                TransportError::Op(AudioError::UnknownId | AudioError::UnknownPlaylist) => {
                    "not_found"
                }
                TransportError::Op(_) => "invalid",
                TransportError::NoAudioState | TransportError::Internal => "internal",
            };
            refused(reason, e.to_string())
        }
    }
}
