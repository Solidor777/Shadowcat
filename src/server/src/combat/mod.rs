//! This module is the server-owned combat clock.
//!
//! It loads a `CombatSnapshot`, runs a pure transition (`transition`), and hands ONE command's ops
//! to `Room`.
//!
//! INVARIANT: every formula a transition acts on is evaluated inside this module tree, through
//! `crate::formula` over the combatant's formula host (`eval`). An evaluation failure skips its one
//! write and surfaces as a GM-only chat notice, so the clock never stops on a bad formula.
//!
//! The transitions `start_with_trigger_plan`, `advance_with_trigger_plan` and
//! `advance_round_with_trigger_plan`, which serve the three intents that cross clock boundaries
//! (`CombatStart`, `CombatAdvance`, `CombatAdvanceRound`), return the boundaries they crossed. `run_intent` passes them to `Room::commit_combat_and_fire`, which hands
//! them to `Room::fire_turn_round_triggers` after the commit. That fires the turn/round-scoped
//! region-trigger family (`scene::regions`) room-side, so the transitions stay pure.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::HashSet;

use uuid::Uuid;

use crate::commands::Outcome;
use crate::data::command::Operation;
use crate::data::document::{WorldCapDefaults, WorldRole};
use crate::data::engine::combat::TurnControl;
use crate::data::membership::PermissionContext;
use crate::data::permission::{
    cap, effective_owner, required_cap_for_path, resolve_access_world, Access,
};
use crate::data::repository::Repository;
use crate::ws::protocol::{
    ClientMsg, CombatInput, CombatResourceInput, CombatResultReply, CombatRollInput,
    CombatSetOrderInput, CombatSetTurnInput, ResourceOp as WireResourceOp, ServerMsg,
};
use crate::ws::room::Room;

pub(crate) mod budget;
pub mod channel;
pub mod effects;
pub(crate) mod eval;
pub mod history;
pub mod ops;
pub mod snapshot;
pub mod transition;

#[cfg(test)]
mod tests;

pub use effects::collect_effects;
pub use snapshot::{load_snapshot, CombatSnapshot, Combatant, CombatantGroup};
/// Test-only seam onto `transition::advance_with_step_count` — see its own
/// doc comment.
#[cfg(test)]
pub(crate) use transition::advance_with_step_count;
pub use transition::{
    advance, end, pause, rebuild_order, resource, rewind, roll, roll_with_groups, sort, start,
    ResourceOp, RollPost,
};
pub(crate) use transition::{
    advance_round_with_trigger_plan, advance_with_trigger_plan, rewind_round, set_order,
    set_turn_with_trigger_plan, start_with_trigger_plan, TurnRoundBoundary,
};

/// Why a combat intent was refused. `Display` yields ONE wording for every
/// variant that could disclose a hidden combatant (`NotFound`, `Forbidden`,
/// `NotRunning`, `Data`): "combat rejected".
///
/// # Examples
///
/// ```
/// use shadowcat::combat::CombatError;
///
/// assert_eq!(CombatError::NotFound.to_string(), "combat rejected");
/// assert_eq!(CombatError::Forbidden.to_string(), "combat rejected");
/// assert_eq!(CombatError::Unrewindable.to_string(), "cannot rewind further");
/// ```
#[derive(Debug, thiserror::Error)]
pub enum CombatError {
    /// Combat, combatant, resource or host not found (or not readable).
    #[error("combat rejected")]
    NotFound,
    /// The actor may not perform this intent.
    #[error("combat rejected")]
    Forbidden,
    /// The combat is not active.
    #[error("combat rejected")]
    NotRunning,
    /// Nothing to advance/rewind (empty order, first record).
    #[error("nothing to do")]
    Empty,
    /// Rewind refused: at the first record or past the retained history.
    #[error("cannot rewind further")]
    Unrewindable,
    /// Rewind refused: the clock state the target boundary describes is not a
    /// valid `CombatEngine` against the combat as it stands now, so applying it
    /// would be refused by the engine-ingress gate and roll the whole command
    /// back. The reachable case is `rewind_restore` off with a target boundary
    /// whose `turn` names a combatant since removed from `/engine/order` — an
    /// exhausted `Event`, which `transition::resolve_event` deletes and drops
    /// from the order, and which only a restore would bring back. Distinct
    /// wording is safe: `CombatRewind` is GM-only (`authorize`), so this text
    /// reaches only a caller who may already read every combatant in the combat.
    /// `CombatRewindRound` also returns it when the retained history cannot show
    /// the target round's first turn is still held (older records were dropped).
    #[error("cannot rewind to that boundary")]
    RewindUnreachable,
    /// A roll failed its caps/parse.
    #[error("{0}")]
    Roll(#[from] crate::chat::rolls::RollError),
    /// Repository failure.
    #[error("combat rejected")]
    Data(#[from] crate::data::DataError),
    /// `CombatRoll` named the same `combatant_id` more than once. Distinct
    /// wording is safe: every named id was already authorized as the
    /// caller's own (or the GM's) by `authorize`, so this discloses nothing
    /// the caller doesn't already know.
    #[error("duplicate combatant in rolls")]
    DuplicateRoll,
    /// `CombatRoll` named a channel that is not in the world's channel
    /// registry. Distinct wording is safe, same as `DuplicateRoll`: the
    /// caller supplied the channel and the registry's keys are member-visible.
    #[error("unknown channel")]
    UnknownChannel,
    /// `CombatSetTurn` named a combatant that is not in the order of the combat. These three
    /// wordings are safe: only a GM reaches them.
    #[error("that combatant is not in the turn order")]
    NotInCombat,
    /// `CombatSetTurn` named an event entry, which resolves by itself and never holds a set turn.
    #[error("an event cannot take a turn")]
    EventTurn,
    /// `CombatSetOrder` did not list the ids of the present order, each once.
    #[error("the order must list each combatant in the turn order once")]
    BadOrder,
    /// The caller's per-minute combat-intent flood budget is exhausted.
    /// Distinct wording (never leaks combat/hidden state, same class as
    /// `SendMessageError::RateLimited`).
    #[error("You are performing combat actions too quickly. Please wait a moment.")]
    RateLimited,
}

/// Dispatches one combat intent frame: checks the caller's flood budget,
/// loads the snapshot, authorizes, resolves the transition's ops, and
/// commits them as ONE server-authored command via `Room::commit_combat`.
/// `Outcome::Done` with a `ServerMsg::CombatResult` on success, addressed to the originator
/// only — the broadcast `Event` remains the state notification;
/// `Outcome::Refused` with a `ServerMsg::CombatError` on refusal, `message` set to
/// `CombatError`'s own `Display` text so every refusal path (including an
/// unrecognized/foreign `combat_id`) renders identically to the sender.
/// `rate` is checked BEFORE the snapshot's multi-query doc read — cheap
/// check first, mirroring `ws::handlers::relay::scene_ping`'s guard order — and
/// spends `MESSAGE_RATE_PER_MIN` against the SAME `WsState::message_rate`
/// counter the chat handlers use: a combat intent costs one snapshot doc
/// read plus a commit, the same order of cost, so the budget is read from
/// its single declaration rather than restated here.
///
/// # Examples
///
/// ```
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::combat::handle_combat_intent;
/// use shadowcat::commands::Outcome;
/// use shadowcat::data::command::{Operation, WriteOrigin};
/// use shadowcat::data::document::{Document, PermissionSet, Scope, WorldRole};
/// use shadowcat::data::engine::combat::{
///     CombatEngine, CombatantEngine, CombatantKind, EffectLifecycleDefaults, Enforcement,
///     Interpretation, MovementRules, TurnControl,
/// };
/// use shadowcat::data::membership::PermissionContext;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::ws::protocol::{ClientMsg, CombatInput};
/// use shadowcat::ws::room::RoomRegistry;
/// use shadowcat::ws::PingRateLimiter;
/// use uuid::Uuid;
///
/// # #[tokio::main]
/// # async fn main() {
/// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
/// let gm = repo
///     .create_user("gm", None, ServerRole::User, 0)
///     .await
///     .unwrap();
/// let world = repo.create_world_owned("w", gm, 0).await.unwrap();
/// let room = RoomRegistry::new()
///     .get_or_create(&repo, world.id)
///     .await
///     .unwrap()
///     .unwrap();
///
/// let combat_id = Uuid::new_v4();
/// let event_id = Uuid::new_v4();
/// let event_engine = CombatantEngine {
///     kind: CombatantKind::Event {
///         lifespan: Some(3),
///         message: None,
///     },
///     initiative: None,
///     tiebreak: 0.0,
///     defeated: false,
///     group: None,
///     resources: Default::default(),
/// };
/// let combat_engine = CombatEngine {
///     scene_id: Uuid::new_v4(),
///     active: false,
///     round: 0,
///     turn: None,
///     turn_control: TurnControl::OwnerMayEnd,
///     order: vec![event_id],
///     movement: MovementRules {
///         resource: None,
///         interpretation: Interpretation::PerCell,
///         enforcement: Enforcement::None,
///     },
///     effect_cleanup: true,
///     effect_link: Default::default(),
///     rewind_restore: true,
///     forward_restore: false,
///     turns_taken: 0,
///     effect_lifecycle: EffectLifecycleDefaults::default(),
/// };
/// let combat_doc = Document {
///     id: combat_id,
///     scope: Scope::World { world_id: world.id },
///     doc_type: "combat".to_string(),
///     schema_version: 1,
///     name: None,
///     source: None,
///     base: None,
///     owner: None,
///     permissions: PermissionSet::default(),
///     embedded: Default::default(),
///     parent_id: None,
///     engine: Some(serde_json::to_value(&combat_engine).unwrap()),
///     system: serde_json::json!({}),
///     created_at: 0,
///     updated_at: 0,
/// };
/// let event_doc = Document {
///     id: event_id,
///     scope: Scope::World { world_id: world.id },
///     doc_type: "combatant".to_string(),
///     schema_version: 1,
///     name: Some("Trap".to_string()),
///     source: None,
///     base: None,
///     owner: None,
///     permissions: PermissionSet::default(),
///     embedded: Default::default(),
///     parent_id: Some(combat_id),
///     engine: Some(serde_json::to_value(&event_engine).unwrap()),
///     system: serde_json::json!({}),
///     created_at: 0,
///     updated_at: 0,
/// };
///
/// let gm_ctx = PermissionContext {
///     user_id: gm,
///     world_role: WorldRole::Gm,
/// };
/// repo.apply_intent(
///     &gm_ctx,
///     world.id,
///     vec![
///         Operation::Create { doc: combat_doc },
///         Operation::Create { doc: event_doc },
///     ],
///     0,
///     WriteOrigin::Client,
/// )
/// .await
/// .unwrap();
///
/// let rate = PingRateLimiter::new();
/// let reply = handle_combat_intent(
///     room.as_ref(),
///     &repo,
///     &gm_ctx,
///     ClientMsg::CombatStart(CombatInput {
///         request_id: Uuid::new_v4(),
///         combat_id,
///     }),
///     1,
///     &rate,
/// )
/// .await;
/// assert!(matches!(reply, Outcome::Done(Some(_))));
/// # }
/// ```
pub async fn handle_combat_intent(
    room: &Room,
    repo: &dyn Repository,
    ctx: &PermissionContext,
    msg: ClientMsg,
    now: i64,
    rate: &crate::ws::PingRateLimiter,
) -> Outcome {
    let (request_id, combat_id) = match &msg {
        ClientMsg::CombatStart(CombatInput {
            request_id,
            combat_id,
        })
        | ClientMsg::CombatPause(CombatInput {
            request_id,
            combat_id,
        })
        | ClientMsg::CombatEnd(CombatInput {
            request_id,
            combat_id,
        })
        | ClientMsg::CombatAdvance(CombatInput {
            request_id,
            combat_id,
        })
        | ClientMsg::CombatRewind(CombatInput {
            request_id,
            combat_id,
        })
        | ClientMsg::CombatAdvanceRound(CombatInput {
            request_id,
            combat_id,
        })
        | ClientMsg::CombatRewindRound(CombatInput {
            request_id,
            combat_id,
        })
        | ClientMsg::CombatSort(CombatInput {
            request_id,
            combat_id,
        })
        | ClientMsg::CombatSetTurn(CombatSetTurnInput {
            request_id,
            combat_id,
            ..
        })
        | ClientMsg::CombatSetOrder(CombatSetOrderInput {
            request_id,
            combat_id,
            ..
        })
        | ClientMsg::CombatRoll(CombatRollInput {
            request_id,
            combat_id,
            ..
        })
        | ClientMsg::CombatResource(CombatResourceInput {
            request_id,
            combat_id,
            ..
        }) => (*request_id, *combat_id),
        // Unreachable: the command list routes only the combat kinds here.
        _ => return Outcome::dropped("invalid"),
    };

    if !rate.check(ctx.user_id, now, crate::ws::MESSAGE_RATE_PER_MIN) {
        return refused(request_id, CombatError::RateLimited);
    }

    match run_intent(room, repo, ctx, msg, combat_id, now).await {
        // The number of a dry run is not the one the real call gets.
        Ok(_) if crate::commands::call::dry_run() => Outcome::Done(None),
        Ok(seq) => {
            let reply = CombatResultReply { request_id, seq };
            Outcome::Done(Some(Box::new(ServerMsg::CombatResult(reply))))
        }
        Err(e) => refused(request_id, e),
    }
}

/// The load → authorize → resolve → commit pipeline for one combat intent,
/// once `combat_id` has been extracted from `msg`. Returns the committed
/// command's `seq` on success, so the caller can answer the originator with a
/// correlated `ServerMsg::CombatResult`. When the transition crossed
/// turn/round boundaries (`CombatStart`/`CombatAdvance`/`CombatAdvanceRound`), the boundary
/// record it returns is fired as turn/round-scoped region triggers by
/// `Room::commit_combat_and_fire`, which commits the transition batch and
/// runs the fire under ONE `publish_guard` acquisition — a queued write from
/// another connection can never interleave between the two. The effect batch
/// is still a SECOND commit under `WriteOrigin::Trigger` (the same split
/// discipline `Room::execute_move`'s position commit and region-trigger
/// effect batch keep): the effect ops' OCC pre-images must read committed
/// post-transition state — `apply_intent` checks each op's pre-image against
/// PRE-BATCH state and applies ops in order, so an effect op folded into the
/// transition's batch with a pre-transition pre-image would not be rejected
/// — it would silently overwrite the transition's own write to the same
/// path. A committed `CombatRewind` or `CombatRewindRound` also re-arms the combat's
/// once-per-turn/round dedup entry (recovery re-runs on the re-crossed
/// boundaries; the triggers riding them must re-fire too).
async fn run_intent(
    room: &Room,
    repo: &dyn Repository,
    ctx: &PermissionContext,
    msg: ClientMsg,
    combat_id: Uuid,
    now: i64,
) -> Result<i64, CombatError> {
    let snap = load_snapshot(repo, room.world_id, combat_id).await?;
    // The world's default capability grants, read ONCE per intent — an input to
    // `authorize`'s whole-document `cap::READ` resolution, which may consult
    // several combatants (`CombatRoll` names a list) and must resolve each
    // against the same grants rather than re-reading them per combatant.
    // Propagates with `?` rather than defaulting: an unresolvable authority
    // input fails closed (`CombatError::Data`, rendered as the same generic
    // "combat rejected" every other refusal is) instead of being guessed at.
    // Read AFTER the snapshot so an unknown/foreign `combat_id` still costs
    // only the snapshot's own existence-hiding refusal.
    let world_defaults = repo.world_cap_defaults(room.world_id).await?;
    authorize(&snap, ctx, &msg, &world_defaults)?;
    // Captured before `build_ops` consumes `msg`: a committed rewind's dedup
    // re-arm rides the commit tail (`CombatTriggerTail::rewind`).
    let rewind = matches!(
        msg,
        ClientMsg::CombatRewind(_) | ClientMsg::CombatRewindRound(_)
    );
    let set_turn = matches!(msg, ClientMsg::CombatSetTurn(_));
    let (ops, boundaries) = build_ops(room, repo, ctx, &snap, msg, now).await?;
    let cmd = room
        .commit_combat_and_fire(
            repo,
            ctx,
            ops,
            now,
            crate::ws::room::CombatTriggerTail {
                snap: &snap,
                plan: boundaries,
                rewind,
                set_turn,
            },
        )
        .await?;
    Ok(cmd.seq)
}

/// The access `ctx` holds on combatant `c`'s document, resolved through the
/// SAME `effective_owner` + `resolve_access_world` pair document egress uses
/// (`filter_command`) and the movement-budget gate reads
/// (`SceneEcs::ctx_access`) — never a hand-rolled readability or ownership
/// predicate. A combatant's hidden state IS whole-document unreadability, so
/// `permissions.users` entries and capability grants decide it here exactly as
/// they do at egress.
///
/// A `combatant` document never carries an actor link (`token_actor_link` is
/// `token`-only), so the no-join `effective_owner(doc, None)` resolution is
/// exact — the same reasoning `scene_broadcast_permitted` states for a scene doc.
///
/// Returns the whole `Access` because `authorize` asks THREE questions of it —
/// whole-document `cap::READ`, effective ownership, and (for the intents that
/// author content on the combatant — `CombatantAct::WritesEngine`) the write
/// capability `required_cap_for_path` maps that write to — and resolving those
/// from different rules is how the answers drift apart.
fn combatant_access(
    c: &Combatant,
    ctx: &PermissionContext,
    world_defaults: &WorldCapDefaults,
) -> Access {
    resolve_access_world(
        ctx.user_id,
        ctx.world_role,
        &c.doc,
        &world_defaults.grants_for(&c.doc.doc_type),
        effective_owner(&c.doc, None),
    )
}

/// The band root every combat transition's combatant write lands under:
/// `transition::roll` writes `/engine/initiative` and `transition::resource`
/// writes `/engine/resources/<key>/current`. `writes_a_content_band` classifies
/// a write path by its BAND, so every path under this root resolves to the same
/// capability and the root is an exact stand-in for either of them.
const COMBATANT_WRITE_BAND: &str = "/engine";

/// What a combat intent does to the combatant document it names, and therefore
/// which capabilities `owns_combatant` demands on it.
enum CombatantAct {
    /// The intent authors no content on the named combatant. `CombatAdvance`
    /// ends the turn its caller holds; the combatant writes
    /// `transition::advance` does produce — `run_boundary`'s `recover`
    /// amounts, effect ticks, an `Event`'s `lifespan` decrement — are
    /// server-COMPUTED consequences of the clock moving, and they land on
    /// whichever combatants the boundary sweep touches, not on one the caller
    /// named or supplied a value for. Authorization is therefore the
    /// turn-ownership gameplay rule (who may end THIS turn) alone: no
    /// per-document write capability of the caller's could gate those writes
    /// coherently, since they reach combatants the caller has no relationship
    /// with at all.
    EndsTurn,
    /// The intent writes the named combatant's `engine` band: `CombatRoll`
    /// through `transition::roll`, `CombatResource` through
    /// `transition::resource`.
    WritesEngine,
}

/// Whether `ctx` may act on combatant `c` as its owner for `act`: it holds
/// whole-document `cap::READ` on that combatant, is its effective owner, and —
/// under `CombatantAct::WritesEngine` — additionally holds the capability
/// writing `COMBATANT_WRITE_BAND` requires, all read off ONE `combatant_access`
/// resolution.
///
/// The `cap::READ` half is the real read authority, not a
/// `permissions.default` test, so a `permissions.users` entry moves it in BOTH
/// directions: a per-user grant on a `default: none` combatant makes its owner
/// able to act (they genuinely receive that document at egress), and a per-user
/// `None` override on a `default: observer` combatant refuses even its `owner`
/// (they never receive it, so admitting their writes would be an authorization
/// hole — these writes commit under `WriteOrigin::CombatTransition`, which
/// waives `apply_intent`'s own ownership check, making `authorize` the sole
/// gate).
///
/// The write half exists because ownership is NOT a proxy for write capability
/// on a combatant: `effective_role`'s ownership floor is scoped to
/// `TOKEN_DOC_TYPE`, so a combatant's owner is floored at nothing and can hold
/// `DocRole::Observer` (`cap::READ` without `cap::WRITE_FIELDS`). The required
/// capability is READ FROM `required_cap_for_path` — the single statement of
/// the path-to-capability rule, and the very check
/// `WriteOrigin::CombatTransition` waives inside `apply_intent` — rather than
/// restated here, so the two cannot answer differently. An unmappable path
/// (`None`) refuses, matching `apply_intent`'s own treatment of one.
///
/// Ownership stays a hard requirement alongside the capability, never an
/// alternative to it: a combat intent is an act BY a combatant's owner, so a
/// non-owner holding `cap::WRITE_FIELDS` may write that document through an
/// ordinary `Intent` but may not drive the clock with it.
fn owns_combatant(
    c: &Combatant,
    ctx: &PermissionContext,
    world_defaults: &WorldCapDefaults,
    act: CombatantAct,
) -> bool {
    let access = combatant_access(c, ctx, world_defaults);
    let may_write = match act {
        CombatantAct::EndsTurn => true,
        CombatantAct::WritesEngine => {
            required_cap_for_path(COMBATANT_WRITE_BAND).is_some_and(|need| access.has(need))
        }
    };
    access.is_owner && access.has(cap::READ) && may_write
}

/// The combatants a `CombatRoll` entry's id names: the one combatant when the
/// id is a combatant's, every member of the group when it is a
/// `combatant-group`'s, and `None` for an id that is neither or a group with no
/// members. `authorize` and `build_ops` both read the expansion from here so
/// the combatants checked are exactly the combatants written.
fn roll_target_combatants(snap: &CombatSnapshot, id: Uuid) -> Option<Vec<&Combatant>> {
    if let Some(c) = snap.combatants.iter().find(|c| c.doc.id == id) {
        return Some(vec![c]);
    }
    if !snap.groups.iter().any(|g| g.doc.id == id) {
        return None;
    }
    let members: Vec<&Combatant> = snap
        .combatants
        .iter()
        .filter(|c| c.engine.group == Some(id))
        .collect();
    (!members.is_empty()).then_some(members)
}

/// Non-GM authorization scope for a combat intent; a GM may always act.
/// `CombatAdvance` additionally admits the CURRENT turn's owner when
/// `turn_control == TurnControl::OwnerMayEnd`. `CombatRoll`/`CombatResource`
/// admit the owner of every NAMED combatant. Every other variant
/// (`CombatStart`/`CombatPause`/`CombatEnd`/`CombatRewind`/`CombatAdvanceRound`/
/// `CombatRewindRound`/`CombatSort`/`CombatSetTurn`/`CombatSetOrder`) is GM-only and consults no combatant at all:
/// a turn's owner may end their own turn but never skip or rewind a round.
///
/// "Owner" here is `owns_combatant`: effective ownership AND whole-document
/// `cap::READ`, both resolved through the shared `resolve_access_world`
/// authority. `CombatRoll`/`CombatResource` pass `CombatantAct::WritesEngine`
/// and therefore additionally demand the capability writing the combatant's
/// `engine` band requires; `CombatAdvance` passes `CombatantAct::EndsTurn` and
/// demands no write capability, because its combatant writes are server-
/// computed clock consequences rather than caller-authored content (see that
/// variant's own doc). This is the ONLY authorization these writes get — they
/// commit under `WriteOrigin::CombatTransition`, which waives `apply_intent`'s
/// own per-op ownership AND capability checks — so a predicate that diverged
/// from those shared authorities would be an authorization hole in one
/// direction and a refusal of a legitimate owner in the other.
///
/// INVARIANT: every refusal here is `CombatError::Forbidden` or
/// `CombatError::NotFound`, which render IDENTICALLY via `CombatError`'s
/// `Display` — this function never leaks which case fired.
fn authorize(
    snap: &CombatSnapshot,
    ctx: &PermissionContext,
    msg: &ClientMsg,
    world_defaults: &WorldCapDefaults,
) -> Result<(), CombatError> {
    if ctx.world_role == WorldRole::Gm {
        return Ok(());
    }
    match msg {
        ClientMsg::CombatAdvance(_) => {
            if snap.engine.turn_control != TurnControl::OwnerMayEnd {
                return Err(CombatError::Forbidden);
            }
            let current = snap
                .engine
                .turn
                .and_then(|id| snap.combatants.iter().find(|c| c.doc.id == id));
            match current {
                Some(c) if owns_combatant(c, ctx, world_defaults, CombatantAct::EndsTurn) => Ok(()),
                _ => Err(CombatError::Forbidden),
            }
        }
        ClientMsg::CombatRoll(CombatRollInput { rolls, .. }) => {
            // An empty `rolls` list has no entry to check ownership
            // against, so the loop below would vacuously succeed for ANY
            // non-GM world member regardless of any relationship to this
            // combat — reject it outright rather than let authorization
            // for "no rolls" fall out of an empty loop.
            if rolls.is_empty() {
                return Err(CombatError::Forbidden);
            }
            for entry in rolls {
                // A group entry stamps its one result on every member, so the
                // caller must own EVERY member; a group the caller owns only
                // in part is refused whole rather than rolled for some.
                let targets = roll_target_combatants(snap, entry.combatant_id)
                    .ok_or(CombatError::NotFound)?;
                if !targets
                    .iter()
                    .all(|c| owns_combatant(c, ctx, world_defaults, CombatantAct::WritesEngine))
                {
                    return Err(CombatError::Forbidden);
                }
            }
            Ok(())
        }
        ClientMsg::CombatResource(CombatResourceInput { combatant_id, .. }) => {
            let c = snap
                .combatants
                .iter()
                .find(|c| c.doc.id == *combatant_id)
                .ok_or(CombatError::NotFound)?;
            if owns_combatant(c, ctx, world_defaults, CombatantAct::WritesEngine) {
                Ok(())
            } else {
                Err(CombatError::Forbidden)
            }
        }
        // CombatStart/CombatPause/CombatEnd/CombatRewind/CombatAdvanceRound/CombatRewindRound/
        // CombatSort/CombatSetTurn/CombatSetOrder: GM-only.
        _ => Err(CombatError::Forbidden),
    }
}

/// Resolves `msg` into the ops for ONE command, dispatching to the matching
/// pure `transition` function (or, for `CombatRoll`, executing the named
/// rolls first via the channel's resolved dice context). Every other
/// refusal (`NotRunning`, `Unrewindable`, `Empty`, roll caps, ...) surfaces
/// from the transition function's/roll executor's own `Result`. The second
/// return half is the transition's turn/round boundary record — non-empty
/// only for `CombatStart`/`CombatAdvance`/`CombatAdvanceRound`, the three intents
/// that cross clock boundaries; `run_intent` fires it as region triggers after the commit.
async fn build_ops(
    room: &Room,
    repo: &dyn Repository,
    ctx: &PermissionContext,
    snap: &CombatSnapshot,
    msg: ClientMsg,
    now: i64,
) -> Result<(Vec<Operation>, Vec<TurnRoundBoundary>), CombatError> {
    match msg {
        ClientMsg::CombatStart(_) => start_with_trigger_plan(snap, now, room.world_id, ctx.user_id),
        ClientMsg::CombatAdvance(_) => {
            advance_with_trigger_plan(snap, room.world_id, ctx.user_id, now)
        }
        ClientMsg::CombatPause(_) => pause(snap).map(|ops| (ops, Vec::new())),
        ClientMsg::CombatEnd(_) => {
            end(snap, room.world_id, ctx.user_id, now).map(|ops| (ops, Vec::new()))
        }
        ClientMsg::CombatAdvanceRound(_) => {
            advance_round_with_trigger_plan(snap, room.world_id, ctx.user_id, now)
        }
        ClientMsg::CombatRewind(_) => rewind(snap, now).map(|ops| (ops, Vec::new())),
        ClientMsg::CombatRewindRound(_) => rewind_round(snap, now).map(|ops| (ops, Vec::new())),
        ClientMsg::CombatSort(_) => sort(snap).map(|ops| (ops, Vec::new())),
        ClientMsg::CombatSetTurn(CombatSetTurnInput { combatant_id, .. }) => {
            set_turn_with_trigger_plan(snap, combatant_id, room.world_id, ctx.user_id, now)
        }
        ClientMsg::CombatSetOrder(CombatSetOrderInput { order, .. }) => {
            set_order(snap, order).map(|ops| (ops, Vec::new()))
        }
        ClientMsg::CombatRoll(CombatRollInput { channel, rolls, .. }) => {
            // INVARIANT: `transition::roll` requires at most one entry per
            // combatant id (its own doc comment names the wire-dispatch
            // layer — this function — as responsible for that); a
            // duplicate would build two `FieldChange`s against the same
            // combatant from one stale pre-image.
            // A group entry is checked through its members, so naming a group
            // and one of its members (or the group twice) is a duplicate too.
            let mut seen = HashSet::new();
            for entry in &rolls {
                let targets = roll_target_combatants(snap, entry.combatant_id)
                    .ok_or(CombatError::NotFound)?;
                for c in targets {
                    if !seen.insert(c.doc.id) {
                        return Err(CombatError::DuplicateRoll);
                    }
                }
            }
            // The channel the results post to (and whose dice context they
            // resolve under) must be a registered channel of this world.
            if !crate::chat::channel_registered(repo, room.world_id, &channel).await? {
                return Err(CombatError::UnknownChannel);
            }
            let dice_ctx = crate::chat::resolve_dice_context(repo, room.world_id, &channel).await;
            let mut posts = Vec::with_capacity(rolls.len());
            let mut group_posts = Vec::new();
            for entry in &rolls {
                // Each entry's references resolve against ITS combatant's
                // formula host — the token-embedded copy or the linked actor,
                // the one precedence rule `eval::formula_host` declares. A
                // combatant with no host resolves every reference as unknown
                // and the intent refuses with the roll error. A group entry
                // rolls ONCE against its first member's host (the group has
                // none of its own) and the single result goes to every member.
                let is_group = !snap
                    .combatants
                    .iter()
                    .any(|c| c.doc.id == entry.combatant_id);
                let host = roll_target_combatants(snap, entry.combatant_id)
                    .and_then(|targets| targets.first().copied())
                    .and_then(|c| eval::formula_host(&snap.hosts, &c.engine.kind));
                let (formula, outcome, spec, raw) =
                    crate::chat::rolls::execute_roll(&entry.notation, dice_ctx, host)?;
                let post = RollPost {
                    formula,
                    outcome,
                    spec,
                    raw,
                };
                if is_group {
                    group_posts.push((entry.combatant_id, post));
                } else {
                    posts.push((entry.combatant_id, post));
                }
            }
            roll_with_groups(
                snap,
                &posts,
                &group_posts,
                room.world_id,
                ctx.user_id,
                &channel,
                now,
            )
            .map(|ops| (ops, Vec::new()))
        }
        ClientMsg::CombatResource(CombatResourceInput {
            combatant_id,
            resource: key,
            op,
            ..
        }) => {
            let op = match op {
                WireResourceOp::Delta { amount } => ResourceOp::Delta { amount },
                WireResourceOp::Set { value } => ResourceOp::Set { value },
            };
            resource(snap, combatant_id, &key, op).map(|ops| (ops, Vec::new()))
        }
        // Unreachable: `run_intent` is called only for the combat
        // variants extracted by `handle_combat_intent`.
        _ => Err(CombatError::Forbidden),
    }
}

/// A refusal of the call `request_id`. The sentence is `CombatError`'s own `Display` text, for a
/// browser and for a program alike.
fn refused(request_id: Uuid, e: CombatError) -> Outcome {
    let reason = match &e {
        CombatError::NotFound | CombatError::UnknownChannel | CombatError::NotInCombat => {
            "not_found"
        }
        CombatError::Forbidden => "forbidden",
        CombatError::NotRunning => "not_running",
        CombatError::RateLimited => "rate_limited",
        CombatError::Empty
        | CombatError::Unrewindable
        | CombatError::RewindUnreachable
        | CombatError::DuplicateRoll
        | CombatError::EventTurn
        | CombatError::BadOrder
        | CombatError::Roll(_) => "invalid",
        CombatError::Data(e) => crate::ws::handlers::data_reason(e),
    };
    let message = e.to_string();
    let frame = ServerMsg::CombatError {
        request_id,
        message: message.clone(),
        reason: None,
    };
    Outcome::refused(reason, Some(message), frame)
}
