//! A token's move and a door's flip: the checks, the commit and what the room sends for them.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use uuid::Uuid;

use super::{ActiveStream, Room, TriggerReport};
use crate::commands::call::dry_run;
use crate::data::command::{FieldChange, Operation, WriteOrigin};
use crate::data::engine as eng;
use crate::data::membership::PermissionContext;
use crate::data::repository::{Repository, RightToCheck};
use crate::data::snapshot::WriteTag;
use crate::data::undo_record::{Spent, UndoKind};
use crate::data::DataError;
use crate::ws::handlers::documents::MAX_INTENT_OPS_GM;
use crate::ws::protocol::{MoveStreamReply, ServerMsg};

/// The room-facing result of a server-authoritative token move. Production code reads only
/// `frame` (the wire `MoveStream`, already registered in the room's in-flight registry); the
/// other fields restate a subset of `frame`'s content for direct test assertion against the
/// executor's internal outcome and are compiled only for test builds.
pub(crate) struct MoveExecution {
    /// The scene the moved token actually lives in, derived from the ECS — NOT the scene the
    /// request named. Read only by test assertions against the executor's internal outcome
    /// (`frame.scene` carries the same value onto the wire); production code reads `frame` only.
    #[cfg(test)]
    pub scene: Uuid,
    /// The last successfully reached path coordinate (the committed position after the move).
    /// Read only by test assertions (`frame.stop` carries the same value onto the wire).
    #[cfg(test)]
    pub stop: (f64, f64),
    /// Animation duration in milliseconds: the travelled distance converted to grid steps through
    /// the scene shape's `GridShape::world_units_per_cell`, divided by the authored cells-per-second
    /// speed. Zero when `stop == start`. Read only by test assertions.
    #[cfg(test)]
    pub duration_ms: f64,
    /// The full unclipped wire frame, already registered in the room's in-flight registry;
    /// the caller broadcasts it via `broadcast_aux_shared`.
    pub frame: Arc<ServerMsg>,
}

/// What `Room::execute_move` did with the tokens of one request.
pub(crate) struct MovesExecution {
    /// The tokens that were judged, in the request's order, each with its frame.
    pub moves: Vec<MoveExecution>,
    /// The tokens that were refused, each with why.
    pub refused: Vec<(Uuid, DataError)>,
}

/// Grouped inputs to `Room::execute_move`, avoiding a >7-argument signature.
pub(crate) struct MoveRequestInputs {
    /// The scene the request names — checked for agreement against each token's own scene
    /// (`Room::execute_move`'s scene-derivation invariant) but never used to select gate inputs.
    pub scene_id: Uuid,
    /// Each token with its ordered scene-coordinate waypoints, start through goal.
    pub moves: Vec<(Uuid, Vec<(f64, f64)>)>,
    /// Server-authoritative commit timestamp (also `MoveStream.start_server_ms`).
    pub ts: i64,
    /// Correlates the resulting `MoveStream`/`MoveError` with the originating `MoveRequest`.
    pub request_id: Uuid,
}

/// The inputs of `Room::execute_single_move`.
#[cfg(test)]
pub(crate) struct SingleMove {
    /// `MoveRequestInputs::scene_id`.
    pub scene_id: Uuid,
    /// The token being moved.
    pub token: Uuid,
    /// Its waypoints.
    pub path: Vec<(f64, f64)>,
    /// `MoveRequestInputs::ts`.
    pub ts: i64,
    /// `MoveRequestInputs::request_id`.
    pub request_id: Uuid,
}

/// What every token of one move request is judged by.
#[derive(Clone, Copy)]
struct MoveAsked<'a> {
    /// The scene the request names.
    scene_id: Uuid,
    /// The server's clock at the request, for the moving lock.
    now: i64,
    /// The world's capability defaults.
    world_defaults: &'a crate::data::document::WorldCapDefaults,
}

/// One token's move, judged and not yet written.
struct PlannedMove {
    /// The token.
    token: Uuid,
    /// The scene it lives in.
    scene: Uuid,
    /// The position writes; empty when the token gets nowhere.
    changes: Vec<FieldChange>,
    /// Where it ends.
    stop: (f64, f64),
    /// The animation's length in milliseconds.
    duration_ms: f64,
    /// The position samples of the frame.
    samples: Vec<crate::scene::move_stream::PosSamplePt>,
    /// The mover's vision samples.
    mover_vision: Option<Vec<crate::scene::move_stream::VisionSamplePt>>,
    /// The carried light samples.
    mover_light: Option<Vec<crate::scene::move_stream::LightSamplePt>>,
    /// The terrain-weighted cost walked.
    cost: f64,
    /// Whether it stopped short of the goal.
    truncated: bool,
    /// The cells the walk entered, for the region triggers.
    entered: Vec<(i32, i32)>,
    /// Whether a region arrested it at `stop`.
    arrested: bool,
    /// The center cell of `stop`.
    stop_cell: (i32, i32),
    /// The movement to take from the token's combatant.
    spend: Option<ResolvedBudget>,
}

/// Grouped inputs to `Room::toggle_door` (mirroring `MoveRequestInputs`).
pub(crate) struct ToggleDoorInputs {
    /// Correlates a rejection's `ServerMsg::DoorToggleError` with the originating
    /// `ClientMsg::ToggleDoor` (success is the broadcast `Event` echo).
    pub request_id: Uuid,
    /// The scene the request names — checked for agreement against the wall's own derived
    /// `parent_id` (`Room::toggle_door`'s derive-from-the-document rule), never used to
    /// select anything.
    pub scene_id: Uuid,
    /// The wall whose door state flips.
    pub wall_id: Uuid,
    /// The target state.
    pub to: eng::DoorState,
    /// Server-authoritative commit timestamp.
    pub ts: i64,
}

/// How far a token may stand from a door and still flip it, in CELLS (converted to world
/// units at the gate via `GridShape::world_units_per_cell`). On a unit square grid, a token
/// standing in a cell DIAGONALLY adjacent to the door's own cell has its center up to
/// √2 ≈ 1.41 cells from a wall segment sitting at the shared cell boundary; 1.5 is the
/// smallest round number clearing that worst case, so a token in any of the 8 cells
/// surrounding the door's cell can always reach it while a token two cells away (minimum
/// distance 2.0) never can.
pub(crate) const DOOR_REACH_CELLS: f64 = 1.5;

/// Why a `ClientMsg::ToggleDoor` was refused. `Display` yields ONE wording for every variant
/// ("door rejected") — the wire message for a NON-GM caller, because a distinguishable wording
/// would disclose something about the wall/token/scene the requester has no right to learn
/// (does this wall exist, is my token close enough, can I see it, is it secretly `gm_only`,
/// is it locked). A GM caller may instead receive the variant-specific diagnostic text
/// (`door_toggle_wire_message`), mirroring the role-conditioned disclosure discipline
/// `combat::CombatError` already establishes: the role decides disclosure, never the variant.
#[derive(Debug, thiserror::Error)]
pub(crate) enum DoorToggleError {
    /// No scene-hydrated wall document by that id (including a doc of another type).
    #[error("door rejected")]
    UnknownWall,
    /// The request's `scene_id` disagrees with the wall's derived parent scene (or the wall's
    /// scene has no live scene document).
    #[error("door rejected")]
    SceneMismatch,
    /// The requester effectively controls no token parented to the wall's scene.
    #[error("door rejected")]
    NoOwnedToken,
    /// The nearest owned token is farther than `DOOR_REACH_CELLS` from the door's segment.
    #[error("door rejected")]
    OutOfReach,
    /// The door segment's cells fall outside the requester's visible-cell set.
    #[error("door rejected")]
    NotVisible,
    /// The requester holds no engine-tier visibility on the wall document itself (a `gm_only`
    /// wall) — geometric adjacency and sight do not imply this (the visibility raycast is
    /// deliberately permission-blind), which is exactly why the check exists.
    #[error("door rejected")]
    WallNotVisible,
    /// The flip would move onto or off `Locked` (or the wall has no door state at all) — a
    /// non-GM may only flip `Closed`↔`Open`.
    #[error("door rejected")]
    Locked,
    /// An authority input or the commit itself failed (repository/serialization).
    #[error("door rejected")]
    Data(#[from] DataError),
}

/// The error-to-wire conversion `ws::handlers::scene::handle_toggle_door` applies: the caller's ROLE
/// decides disclosure, never the variant — a non-GM gets the uniform `Display` wording
/// (`DoorToggleError`'s own discipline), a GM gets the variant-specific diagnostic (the same
/// GM-only-reachable distinction `CombatRewind`'s wording precedent establishes). Takes the
/// role as an argument because the error value itself carries no role.
pub(crate) fn door_toggle_wire_message(
    err: &DoorToggleError,
    world_role: crate::data::document::WorldRole,
) -> String {
    if world_role != crate::data::document::WorldRole::Gm {
        return err.to_string();
    }
    match err {
        DoorToggleError::UnknownWall => "no such wall",
        DoorToggleError::SceneMismatch => "the wall is not on that scene",
        DoorToggleError::NoOwnedToken => "you control no token in that scene",
        DoorToggleError::OutOfReach => "no token you control is within reach of the door",
        DoorToggleError::NotVisible => "your token cannot see the door",
        DoorToggleError::WallNotVisible => "the wall is hidden from you",
        DoorToggleError::Locked => "the door is locked",
        DoorToggleError::Data(_) => "internal error",
    }
    .to_string()
}

/// The mover's turn-budget state in the token's scene's active combat, built by
/// `budget_gate_for_token` under the caller's scene read guard. Absent (`None` at the call
/// site) means no gate applies at all — no active combat on the scene, or the token names no
/// combatant in it.
pub(crate) struct BudgetGate {
    /// The combatant document to decrement on a successful move.
    combatant_id: Uuid,
    /// The `resource-registry` key `CombatEngine.movement.resource` names.
    resource: String,
    /// The registry's binding for `resource`, or `None` (no registry document,
    /// or no such key) — unresolvable.
    binding: Option<eng::ResourceBinding>,
    /// The combatant's stored `current` for `resource`; `None` = untouched,
    /// which reads as full (the evaluated `max` — the lazy-full rule).
    stored: Option<f64>,
    /// The combatant's formula-host document, cloned under the same guard
    /// (`SceneEcs::combatant_formula_host`).
    host: Option<crate::data::document::Document>,
    /// The scene's `grid.distance.per_cell`, or `None` when absent — `MoveReject::
    /// BudgetUnresolvable` under `Interpretation::PerCell` (there is no distance scale to
    /// convert the resource budget into cells).
    per_cell: Option<f64>,
    /// The combat's round.
    round: u32,
    /// `CombatEngine.turn`: the combatant whose turn it is. A mover that is not this one does not
    /// hold the turn.
    turn: Option<Uuid>,
    /// Whether the gate's REFUSALS and TRUNCATION apply to this caller at all: exactly whether
    /// the caller holds whole-document `cap::READ` on the combatant, resolved by
    /// `SceneEcs::combatant_for_token` through the SAME `effective_owner_via` +
    /// `resolve_access_world` pair `filter_command` uses at document egress — so a
    /// PER-DOCUMENT `permissions.users` grant or override moves this flag in lockstep with what
    /// the caller receives on the wire, both being reads of the same live document.
    ///
    /// The WORLD-level half of that resolution is NOT lockstep, so the parity claim above is
    /// scoped to per-document permissions and does not extend to world capability defaults:
    /// `Room::execute_move` reads `world_cap_defaults` fresh per move, while WS egress reads it
    /// once per connection under a documented takes-effect-on-next-reconnect policy. TWO shapes
    /// are reachable, in opposite directions.
    ///
    /// A world-level READ GRANT reaches this flag before it reaches that connection's egress: the
    /// gate binds a caller whose grant is genuine and already authoritative, and delivery follows
    /// on reconnect. Narrow — it admits nothing egress would not eventually deliver anyway.
    ///
    /// A world-level READ REVOCATION is the inverse, and fails OPEN.
    /// `http::routes::set_world_capability_defaults` REPLACES the whole `WorldCapDefaults` rather
    /// than extending it, so a caller whose `cap::READ` on the combatant came only from a world
    /// grant loses it from this fresh read immediately: `enforced` goes false, the gate stands
    /// down entirely, and that mover moves UNBUDGETED for as long as their still-connected
    /// session's cached defaults keep delivering the document. `resolve_access_world` being
    /// additive (it extends `caps`, never removes) does not bound this — the defaults VALUE it
    /// reads is what shrank. Accepted as a documented residual, not a fixed one: the window is a
    /// gameplay-budget laxity with no disclosure component (the mover reads that combatant
    /// throughout), and it closes on their next reconnect like every other world-defaults change.
    ///
    /// This second shape is specific to THIS gate. `combat::authorize` resolves the same world
    /// defaults fresh per intent and fails CLOSED on the same revocation — it briefly refuses a
    /// legitimate owner rather than admitting anything — so the two must not be reasoned about
    /// as one residual.
    ///
    /// `false` means the caller cannot read that document, so a `MoveReject::NotYourTurn`
    /// refusal or a budget truncation would disclose both the combatant's existence and its
    /// exact numeric budget through move behaviour alone — reachable without owning the hidden
    /// combatant's own token, since `SceneEcs::combatant_for_token`'s `actor_id` fallback
    /// matches ANY token instanced from the same actor. Such a caller moves exactly as if the
    /// token named no combatant. The resource decrement still records the spend: it writes only
    /// that combatant's own document, and `filter_command`'s `Operation::Update` arm drops the
    /// whole op for any recipient lacking `cap::READ` on it, so no value reaches them.
    enforced: bool,
    /// `CombatEngine.movement.interpretation`.
    interpretation: eng::Interpretation,
    /// `CombatEngine.movement.enforcement`.
    enforcement: eng::Enforcement,
}

impl BudgetGate {
    /// Whether the gate's refusals and truncation apply to this caller at
    /// all — see the field's own doc for the full disclosure rationale.
    /// `handle_pathfind` reads this through the accessor rather than the
    /// private field to decide whether a route preview may disclose
    /// `PathResult.budget_cells` for the named token.
    pub(crate) fn enforced(&self) -> bool {
        self.enforced
    }
}

/// `BudgetGate`, once resolved: the evaluated resource numbers (and, under
/// `Interpretation::PerCell`, the per-cell distance) are guaranteed present — every refusal
/// path has already returned before this is constructed. `cost_to_resource`
/// folds the interpretation into one multiplier so both the ceiling (`current /
/// cost_to_resource`) and the post-move decrement (`MoveOutcome.cost * cost_to_resource`) share
/// one conversion: the scene's `per_cell` distance under `PerCell`, or `1.0` under `Spaces`
/// (`MoveOutcome.cost` is already in the same units as the budget).
#[derive(Clone)]
pub(crate) struct ResolvedBudget {
    /// The combatant document to decrement on a successful move.
    combatant_id: Uuid,
    /// The `resource-registry` key to decrement.
    resource: String,
    /// The combatant's current value for `resource` (stored, else the
    /// evaluated full), before this move's decrement.
    current: f64,
    /// The STORED value at gate time; `None` = the entry was absent, so the
    /// decrement's OCC pre-image is Null and its write materializes the entry.
    stored: Option<f64>,
    /// `MoveOutcome.cost` (cells) → resource units.
    cost_to_resource: f64,
    /// The combat's round at gate time.
    round: u32,
    /// The combatant whose turn it was at gate time.
    turn: Option<Uuid>,
}

impl ResolvedBudget {
    /// The mover's remaining movement budget in cells, through the shared
    /// `combat::budget::resource_cells` helper — the same number
    /// `handle_pathfind` discloses as `PathResult.budget_cells` for an
    /// enforced caller, computed from this resolution's own
    /// `current`/`cost_to_resource` rather than a second read of either.
    pub(crate) fn resource_cells(&self) -> f64 {
        crate::combat::budget::resource_cells(self.current, self.cost_to_resource)
    }
}

/// Builds the movement-budget gate inputs for `token` on `token_scene`'s active combat, under
/// the caller's scene read guard: the combat/combatant lookup, the registry binding for the
/// combat's movement resource, the combatant's stored entry and formula-host document, the
/// per-cell scale, and the caller's enforcement standing. `None` means no gate applies at all
/// — no active combat, no movement resource named, or the token names no combatant — and the
/// caller must treat that as "moves freely", never a refusal. Shared by `Room::execute_move`
/// and the route-preview clamp so the two cannot resolve the same budget differently.
pub(crate) fn budget_gate_for_token(
    scene: &crate::scene::SceneEcs,
    token_scene: Uuid,
    token: Uuid,
    ctx: &crate::data::membership::PermissionContext,
    world_defaults: &crate::data::document::WorldCapDefaults,
) -> Option<BudgetGate> {
    let (combat_id, ce) = scene.active_combat_for_scene(token_scene)?;
    let resource = ce.movement.resource.clone()?;
    let (combatant_id, c, access) =
        scene.combatant_for_token(combat_id, token, ctx, world_defaults)?;
    let binding = scene
        .resource_registry_engine()
        .and_then(|r| r.resources.get(&resource).map(|res| res.binding.clone()));
    Some(BudgetGate {
        combatant_id,
        binding,
        stored: c.resources.get(&resource).map(|r| r.current),
        host: scene.combatant_formula_host(&c.kind),
        resource,
        per_cell: scene.scene_per_cell(token_scene),
        round: ce.round,
        turn: ce.turn,
        // See `BudgetGate::enforced`: whole-document `cap::READ` on the
        // combatant, resolved by the shared authority rather than re-derived
        // from any single permission field.
        enforced: access.has(crate::data::permission::cap::READ),
        interpretation: ce.movement.interpretation,
        enforcement: ce.movement.enforcement,
    })
}

/// The gate's decision for one `BudgetGate`.
pub(crate) enum BudgetResolution {
    /// Hard enforcement, an enforced non-GM caller, and the combatant does not
    /// hold the turn — refuse (`MoveReject::NotYourTurn` names the reason).
    NotYourTurn,
    /// The budget cannot be resolved for an ENFORCED caller — no registry
    /// binding for the resource, a `Mirror` binding (a spend cannot decrement
    /// a derived value, and the server never writes the `system` band), a
    /// formula-evaluation failure, or a missing `grid.distance` scale under
    /// `Interpretation::PerCell` — refuse (`MoveReject::BudgetUnresolvable`
    /// names the reason). An EXEMPT caller never reaches this variant.
    Unresolvable,
    /// The move proceeds: `budget_cells` truncates the walk when `Some`
    /// (enforced Hard callers only), and `decrement` records the spend when
    /// `Some` (any caller whose budget resolved — GM and Warn/None included).
    Resolved {
        /// Truncation ceiling in cells.
        budget_cells: Option<f64>,
        /// The post-move decrement, when the budget resolved.
        decrement: Option<ResolvedBudget>,
    },
}

/// Resolves one `BudgetGate` into the gate's decision. The budget itself
/// comes from `combat::budget::resolve_movement_budget` — the ONE resolution
/// the `"combat"` channel (`SceneEcs::resolved_combats`) reads too, deriving
/// the numbers through `combat::eval::resolved_resource` over the combatant's
/// formula host, so the gate, the channel and the clock cannot price a
/// resource differently. An absent stored entry reads as full; the decrement
/// then materializes it. Exemption (a GM, or `enforced: false` — see
/// `BudgetGate::enforced`) skips every refusal and the truncation but still
/// records the decrement when the budget resolves, and degrades an
/// UNRESOLVABLE budget to "move freely, no decrement" — the same outcome as a
/// token bound to no combatant at all.
pub(crate) fn resolve_budget(bg: &BudgetGate, is_gm: bool) -> BudgetResolution {
    let exempt = is_gm || !bg.enforced;
    if !exempt
        && bg.turn != Some(bg.combatant_id)
        && matches!(bg.enforcement, eng::Enforcement::Hard)
    {
        return BudgetResolution::NotYourTurn;
    }
    let budget =
        crate::combat::budget::resolve_movement_budget(&crate::combat::budget::BudgetInputs {
            binding: bg.binding.as_ref(),
            stored: bg.stored,
            host: bg.host.as_ref(),
            interpretation: bg.interpretation,
            per_cell: bg.per_cell,
        });
    match budget {
        Some(mb) => BudgetResolution::Resolved {
            budget_cells: (!exempt && matches!(bg.enforcement, eng::Enforcement::Hard))
                .then(|| mb.cells()),
            decrement: Some(ResolvedBudget {
                combatant_id: bg.combatant_id,
                resource: bg.resource.clone(),
                current: mb.current,
                stored: bg.stored,
                cost_to_resource: mb.cost_to_resource,
                round: bg.round,
                turn: bg.turn,
            }),
        },
        None if exempt => BudgetResolution::Resolved {
            budget_cells: None,
            decrement: None,
        },
        None => BudgetResolution::Unresolvable,
    }
}

/// Grouped trailing inputs to `wire_move_stream`, avoiding a >7-argument signature.
struct WireMoveInputs<'a> {
    /// Final resting position (scene coords).
    stop: (f64, f64),
    /// Total wall-clock animation budget in milliseconds.
    duration_ms: f64,
    /// Ordered position samples along the route.
    samples: &'a [crate::scene::move_stream::PosSamplePt],
    /// Per-sample vision polygons for the mover; `None` for GM movers or a zero-progress move.
    mover_vision: Option<Vec<crate::scene::move_stream::VisionSamplePt>>,
    /// Per-sample carried-light polygons; `None` for a lightless mover, an all-bright scene,
    /// or a zero-progress move.
    mover_light: Option<Vec<crate::scene::move_stream::LightSamplePt>>,
    /// Total terrain-weighted movement cost accumulated over the executed move.
    cost: f64,
    /// `true` when the move stopped before the requested goal.
    truncated: bool,
}

/// Map an executed move to its wire frame. Polygon vertex counts are capped at
/// `MAX_VISION_POLYGON_VERTS` (fail-closed under-reveal: truncation never over-reveals).
fn wire_move_stream(
    request_id: Uuid,
    token_id: Uuid,
    mover: Uuid,
    start_ms: i64,
    scene: Uuid,
    inputs: WireMoveInputs<'_>,
) -> ServerMsg {
    use crate::scene::move_stream::MAX_VISION_POLYGON_VERTS;
    use crate::ws::protocol::{LightSample, VisionSample};

    // Map internal VisionSamplePt → wire VisionSample, capping polygon vertex count.
    // Fail-closed: truncation under-reveals (the mover sees less of the fog sweep) but
    // never over-reveals hidden geometry to the client.
    let mover_vision = inputs.mover_vision.map(|mvs| {
        mvs.into_iter()
            .map(|vs| VisionSample {
                t_ms: vs.t_ms,
                polygons: vs
                    .polygons
                    .into_iter()
                    .map(|poly| {
                        poly.into_iter()
                            .take(MAX_VISION_POLYGON_VERTS)
                            .map(|(x, y)| [x, y])
                            .collect()
                    })
                    .collect(),
            })
            .collect()
    });

    // Same vertex cap for the carried-light polygons: a truncated light polygon lights less,
    // never more, and the per-recipient admission reads the disc, not the polygon.
    let mover_light = inputs.mover_light.map(|mls| {
        mls.into_iter()
            .map(|ls| LightSample {
                t_ms: ls.t_ms,
                pos: [ls.pos.0, ls.pos.1],
                bright: ls.bright,
                dim: ls.dim,
                intensity: ls.intensity,
                falloff: crate::scene::emitters::wire_falloff(ls.falloff),
                color: ls.color,
                angle: ls.angle,
                rotation: ls.rotation,
                polygons: ls
                    .polygons
                    .into_iter()
                    .map(|poly| {
                        poly.into_iter()
                            .take(MAX_VISION_POLYGON_VERTS)
                            .map(|(x, y)| [x, y])
                            .collect()
                    })
                    .collect(),
            })
            .collect()
    });

    ServerMsg::MoveStream(MoveStreamReply {
        request_id,
        token_id,
        mover,
        scene,
        start_server_ms: start_ms as f64,
        duration_ms: inputs.duration_ms,
        stop: [inputs.stop.0, inputs.stop.1],
        samples: inputs
            .samples
            .iter()
            .map(|s| crate::ws::protocol::PosSample {
                t_ms: s.t_ms,
                pos: [s.pos.0, s.pos.1],
            })
            .collect(),
        mover_vision,
        mover_light,
        // Broadcast in-process carries the full authoritative cost; `clip_move_stream`
        // nulls it per recipient at egress for a clipped observer (secrecy: see
        // `ServerMsg::MoveStream.cost` doc).
        cost: Some(inputs.cost),
        // Same trusted-only treatment as `cost`: full value in-process, nulled per
        // recipient at egress for a clipped observer.
        truncated: Some(inputs.truncated),
    })
}

impl Room {
    /// Server-authoritative token move: resolves gate inputs off the ECS read lock, calls the
    /// pure path executor, atomically commits the token to its stop location, and enforces a
    /// per-token `moving` lock so a client cannot re-dispatch while the animation is in flight.
    ///
    /// # Scene derivation (load-bearing)
    ///
    /// The scene every gate input is keyed on — restriction, cell size, visibility mask,
    /// explored blob, walls, and regions — is DERIVED from the token's own `parent_id`
    /// (`SceneEcs::token_move`), never taken from the caller's `scene_id`. Gating a token that
    /// lives in scene A against scene B's walls, mask, and regions is a full bypass of the
    /// movement gate for a token the requester legitimately owns. `Room::publish` takes only
    /// the start and end positions from `SceneEcs::token_move` and refuses a non-GM `Update`
    /// when they differ. `scene_id` is additionally required to agree with the derived scene
    /// (defense in depth — it selects nothing).
    ///
    /// # Critical-section invariant (load-bearing)
    ///
    /// `publish_guard` is held across the ENTIRE validate→commit body: gate-input resolution,
    /// `get_explored` await, the pure executor call, the moving-lock check/set, and
    /// `commit_ops_locked`. This makes the gate decision, the moving-lock check/set, and the
    /// position write one atomic critical section serialized with `publish` — mirrors `publish`'s
    /// discipline exactly. Scene read locks remain scoped and are never held across the
    /// `get_explored` await (no lock across await — the `publish_guard` Mutex is safe to hold
    /// across awaits; the scene RwLock is not).
    ///
    /// # Lock ordering (load-bearing — do NOT reorder)
    ///
    /// 1. Acquire `self.publish_guard` (held for the full body below).
    /// 2. Await `repo.world_cap_defaults(...)` — an input to the budget gate's `cap::READ`
    ///    resolution, which runs under the read guard taken next and so cannot await for it.
    /// 3. Take `self.scene.read()` inside the guard to resolve restriction/cell/visible_cells/
    ///    start AND the combat movement-budget gate (`SceneEcs::active_combat_for_scene` +
    ///    `SceneEcs::combatant_for_token`), all under the same read.
    /// 4. DROP the read guard before any await (no lock across await — mirrors `publish`).
    /// 5. Await `repo.get_explored(...)` for Revealed union (only after the read guard is dropped).
    /// 6. Call the pure `move_exec::execute_move` (lock-free).
    /// 7. Call `commit_ops_locked` — non-reentrant Mutex, guard already held, MUST NOT re-acquire.
    ///    Single acquisition per logical write ensures broadcast order equals seq order.
    ///
    /// # Revealed-union contract
    ///
    /// For `MovementRestriction::Revealed` the `visible` set passed to the executor MUST be
    /// `visible_cells(user, scene, lenient) ∪ explored` — the same union `publish` tests with
    /// `visible.contains(c) || explored.contains(c)`. Passing `visible_cells` alone would over-
    /// restrict, disagreeing with the `publish` gate and breaking Revealed-mode movement.
    ///
    /// # Moving lock
    ///
    /// `moving` maps token → `ActiveStream` (mover, scene, move-end epoch-ms, and the full
    /// in-flight `MoveStream` frame). An absent or expired entry (now >= end) allows the move.
    /// After a successful commit the entry is updated. Lazy expiry — no cleanup timer; a fresh
    /// server reload has no in-memory lock, consistent with the atomic-state invariant (the lock
    /// is a liveness hint, not durable state).
    pub(crate) async fn execute_move(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        req: MoveRequestInputs,
    ) -> Result<MovesExecution, DataError> {
        let MoveRequestInputs {
            scene_id,
            moves,
            ts,
            request_id,
        } = req;
        let mut named = HashSet::new();
        if moves.is_empty()
            || moves.len() > MAX_INTENT_OPS_GM
            || !moves.iter().all(|(token, _)| named.insert(*token))
        {
            return Err(DataError::OpFailed(format!(
                "a move names at least one and at most {MAX_INTENT_OPS_GM} tokens, each once"
            )));
        }

        // Trusted server clock captured before the guard so the moving-lock end epoch is
        // consistent for both the check and the post-commit insert.
        let now = crate::ws::time::now_millis();

        // --- Acquire publish_guard at the top — held for the full validate→commit body ---
        // Mirrors `publish`: the guard serializes all gate decisions, the moving-lock
        // check/set, and the commit against concurrent publishes and execute_move calls.
        // Safe to hold across awaits (tokio Mutex); scene read locks remain scoped below.
        let _guard = self.publish_guard.lock().await;

        // --- World capability defaults, resolved before any scene read guard ---
        // An input to the combat gate's whole-document `cap::READ` resolution
        // (`SceneEcs::combatant_for_token` → `ctx_access` → `resolve_access_world`) and to the
        // visibility mask's observer-vision source admission (`visible_cells_cached` →
        // `gather_vision_sources_in_scene` → `user_access`), both of which run UNDER that guard —
        // and a scene read guard is never held across an await. Propagates its error rather than
        // defaulting: an unresolvable authority input fails closed (the move is refused).
        let world_defaults = repo.world_cap_defaults(self.world_id).await?;
        let asked = MoveAsked {
            scene_id,
            now,
            world_defaults: &world_defaults,
        };

        // Every token is judged against the world before the request writes anything. A refused
        // one is left out and the others go on.
        let mut planned: Vec<PlannedMove> = Vec::new();
        let mut refused = Vec::new();
        // The movement of each combatant: what has been used so far, its budget as the first token
        // found it, and the share of each token.
        let mut taken: HashMap<Uuid, f64> = HashMap::new();
        let mut budgets: Vec<ResolvedBudget> = Vec::new();
        let mut spent: Vec<Spent> = Vec::new();
        for (token, path) in moves {
            match self.plan_move(repo, ctx, asked, token, &path, &taken).await {
                Ok(one) => {
                    if let Some(rb) = &one.spend {
                        // Floored at zero; `rb.current` is what the tokens before this one left.
                        let left = (rb.current - one.cost * rb.cost_to_resource).max(0.0);
                        let amount = rb.current - left;
                        if amount != 0.0 {
                            if !taken.contains_key(&rb.combatant_id) {
                                budgets.push(rb.clone());
                            }
                            *taken.entry(rb.combatant_id).or_default() += amount;
                            spent.push(Spent {
                                token,
                                combatant: rb.combatant_id,
                                amount,
                                round: rb.round,
                                turn: rb.turn,
                            });
                        }
                    }
                    planned.push(one);
                }
                Err(error) => refused.push((token, error)),
            }
        }

        // --- Atomic commit (publish_guard already held — single acquisition, no re-entry) ---
        // PRECONDITION: commit_ops_locked requires the caller to hold publish_guard for its
        // full duration; it is non-reentrant.
        //
        // The position writes commit ALONE under `WriteOrigin::Client` — never bundled with the
        // combat decrement below. `apply_intent`'s ownership/capability check is skipped for every
        // op in a batch whenever ANY op in it carries `CombatTransition`; bundling the two under
        // one origin lets the decrement silently waive the ownership check on the token-position
        // writes, so any authenticated non-GM could move any other player's token once combat is
        // active.
        let ops: Vec<Operation> = planned
            .iter()
            .filter(|one| !one.changes.is_empty())
            .map(|one| Operation::Update {
                doc_id: one.token,
                changes: one.changes.clone(),
            })
            .collect();
        let moved = if ops.is_empty() {
            None
        } else {
            let tag = WriteTag {
                intent_id: Some(request_id),
                undo: Some(UndoKind::Move),
                ..WriteTag::default()
            };
            let command = self
                .commit_ops_locked(repo, ctx, ops, ts, WriteOrigin::Client, tag)
                .await?;
            Some(command.seq)
        };

        // Combat resource decrement: a SEPARATE commit against DIFFERENT documents (the
        // combatants), issued only after the position commit above has succeeded. Each pre-image
        // is read from the gate's own scene snapshot — the position commit touches only tokens, so
        // it cannot have staled it. A conflict here (a concurrent write to a combatant) surfaces
        // as `DataError::Conflict` and does NOT roll back the positions: they are authoritative
        // once they land.
        if let Some(seq) = moved.filter(|_| !budgets.is_empty()) {
            let decrement_ops = budgets
                .iter()
                .map(|rb| Operation::Update {
                    doc_id: rb.combatant_id,
                    changes: vec![FieldChange {
                        remove: false,
                        path: format!("/engine/resources/{}/current", rb.resource),
                        // `None` = the entry was absent at gate time: the OCC pre-image is Null
                        // and this write materializes it.
                        old: match rb.stored {
                            Some(s) => serde_json::json!(s),
                            None => serde_json::Value::Null,
                        },
                        // `rb.current` is what the combatant had before the request.
                        new: serde_json::json!((rb.current - taken[&rb.combatant_id]).max(0.0)),
                    }],
                })
                .collect();
            let tag = WriteTag {
                undo: Some(UndoKind::SpentFor { seq }),
                spent,
                ..WriteTag::default()
            };
            if let Err(err) = self
                .commit_ops_locked(
                    repo,
                    ctx,
                    decrement_ops,
                    ts,
                    WriteOrigin::CombatTransition,
                    tag,
                )
                .await
            {
                tracing::debug!(
                    ?err,
                    "movement-budget decrement commit failed after the positions were committed; \
                     the move stands, the resource spend was not recorded"
                );
            }
        }

        let mut frames = Vec::with_capacity(planned.len());
        for one in &mut planned {
            let frame = Arc::new(wire_move_stream(
                request_id,
                one.token,
                ctx.user_id,
                ts,
                one.scene,
                WireMoveInputs {
                    stop: one.stop,
                    duration_ms: one.duration_ms,
                    samples: &one.samples,
                    mover_vision: one.mover_vision.take(),
                    mover_light: one.mover_light.take(),
                    cost: one.cost,
                    truncated: one.truncated,
                },
            ));
            // Update the moving lock after a successful commit (still inside publish_guard, so
            // the check in `plan_move` and this insert form one atomic check-and-set). Uses the
            // server-owned `now`, never `ts`. Expired entries are pruned so the map stays bounded.
            // Sub-ms floor: ceil().max(1) guarantees end > now for any real move. A token that
            // goes nowhere never holds the lock. Registered BEFORE the region triggers below fire:
            // a teleport trigger ends this token's active stream. In a dry run the token does not
            // move, so nothing may hold back its next move.
            if !one.changes.is_empty() && !dry_run() {
                let mut moving = self.moving.lock().await;
                moving.retain(|_, st| now < st.end_ms);
                moving.insert(
                    one.token,
                    ActiveStream {
                        mover: ctx.user_id,
                        scene: one.scene,
                        end_ms: now + (one.duration_ms.ceil() as i64).max(1),
                        frame: frame.clone(),
                    },
                );
            }
            frames.push(MoveExecution {
                #[cfg(test)]
                scene: one.scene,
                #[cfg(test)]
                stop: one.stop,
                #[cfg(test)]
                duration_ms: one.duration_ms,
                frame,
            });
        }

        // Region triggers, fired AFTER the position commit AND the combat decrement: a
        // `ResourceDelta` trigger can write the very combatant/resource the decrement just
        // wrote, so effects run last and read freshly committed state. A SEPARATE commit under
        // `WriteOrigin::Trigger`, never batched with the client-origin position writes. A token
        // that went nowhere reports nothing, and its skipped membership update means it does NOT
        // heal a stale `SceneEcs::region_membership` entry (e.g. post-restart): healing defers to
        // the first move with real progress.
        for one in planned.into_iter().filter(|one| !one.changes.is_empty()) {
            self.fire_region_triggers(
                repo,
                ctx,
                TriggerReport {
                    scene: one.scene,
                    token: one.token,
                    entered: one.entered,
                    arrest_stop: one.arrested.then_some(one.stop),
                    occupancy: vec![one.stop_cell],
                    enter_only: None,
                    moved_by: moved,
                },
                ts,
                true,
            )
            .await;
            self.fire_attached_region_triggers(repo, ctx, one.token, ts, true)
                .await;
        }

        Ok(MovesExecution {
            moves: frames,
            refused,
        })
    }

    /// `execute_move` for one token: its frame, or why it was refused.
    #[cfg(test)]
    pub(crate) async fn execute_single_move(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        one: SingleMove,
    ) -> Result<MoveExecution, DataError> {
        let inputs = MoveRequestInputs {
            scene_id: one.scene_id,
            moves: vec![(one.token, one.path)],
            ts: one.ts,
            request_id: one.request_id,
        };
        let mut done = self.execute_move(repo, ctx, inputs).await?;
        match done.refused.pop() {
            Some((_, error)) => Err(error),
            None => Ok(done.moves.remove(0)),
        }
    }

    /// Judges one token's move against the world as it stands, writing nothing: every gate of
    /// `execute_move` and, for a token that gets somewhere, the right to write its position.
    /// `taken` is the movement each combatant has already used up in the same request. The caller
    /// holds `publish_guard`.
    ///
    /// # Examples
    ///
    /// ```text
    /// let planned = self.plan_move(repo, ctx, asked, token, &path, &taken).await?;
    /// ```
    async fn plan_move(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        asked: MoveAsked<'_>,
        token: Uuid,
        path: &[(f64, f64)],
        taken: &HashMap<Uuid, f64>,
    ) -> Result<PlannedMove, DataError> {
        use crate::scene::{move_exec, MovementRestriction};
        let MoveAsked {
            scene_id,
            now,
            world_defaults,
        } = asked;

        // --- Moving-lock check (lazy expiry: absent or expired entries are allowed) ---
        // Serialized by publish_guard: no concurrent execute_move for this room can race
        // the check-and-set. Coupling: this lock is intentionally in-memory only. A server
        // restart clears it, consistent with the fact that move state is derived (not durable).
        // The lock prevents a client from queuing multiple moves before the first animation completes.
        {
            let moving = self.moving.lock().await;
            if let Some(st) = moving.get(&token) {
                if now < st.end_ms {
                    return Err(DataError::Forbidden);
                }
            }
        }

        // --- Resolve gate inputs under the ECS read lock ---
        // restriction, cell, visible, and the derived footprint are all resolved while holding
        // the read lock and DROPPED before any await (no lock-across-await; mirrors `publish`).
        let restriction;
        let cell;
        let start;
        let token_scene;
        let visible_cells;
        let is_revealed;
        let is_gm;
        let footprint;
        let grid_kind;
        // The `explored_fog` row the Revealed union reads: the mover's own row under
        // `FogPooling::Individual`, the shared sentinel row under `Shared` — the same key
        // `ws::conn::enrich_vision_explored` accumulates into.
        let explored_key: Uuid;
        // The mover's resolved level id (`""` = ground/a level-less scene), captured under the
        // first guard: explored memory is keyed per level, so the Revealed union reads the
        // mover's OWN floor's memory — a floor the token is not on grants nothing.
        let mover_level: String;
        // The mover's resolved locomotion traits (terrain exemption), resolved in the SAME
        // first guard block as `footprint` and threaded into `MoveGateInputs` — the executor
        // never re-derives them (that struct's caller-resolves invariant). The tags belong to
        // the token/actor, so a GM moving a flying token is priced as flying too: the GM
        // exemption covers the gameplay GATES, never the cost accounting.
        let move_traits: crate::scene::pathfinding::MoveTraits;
        // The per-turn movement-budget gate, resolved off this same read guard (the combat lookup
        // below runs under the same lock as restriction/cell/visible_cells/start). `None` means
        // no active combat on the token's scene, or the token names no combatant in it — either
        // way the caller treats that as "moves freely", never a refusal.
        let budget_gate: Option<BudgetGate>;
        // The stored rotation this move would replace, or `None` when the move must not write
        // one: the resolved scene has `auto_rotate_tokens` off, or the token has
        // `lock_rotation` set. Captured under the first guard so the rotation `FieldChange`'s
        // OCC pre-image is as fresh as the position pre-image.
        let auto_rotate_from: Option<f64>;
        {
            let scene = self.scene.read().await;

            // Resolve the token's OWN scene and its committed position (the `/engine/x,y` band —
            // the sole position source; `/system` never carries position) from one authoritative
            // ECS read. `token_move(token, &[])` is the committed pre-image with no changes
            // applied, so the scene comes from the committed document and never from the client.
            // Fail-closed `None`: not a token entity, no `parent_id` (a parentless doc is never
            // hydrated as a scene entity at all), or no `/engine/x,y`.
            let (owner_scene, committed, _) =
                scene.token_move(token, &[]).ok_or(DataError::Forbidden)?;
            token_scene = owner_scene;
            start = committed;
            // Every gate input below is keyed on `token_scene`, so the request's own `scene_id`
            // selects nothing. Defense in depth: a request that disagrees is refused rather than
            // silently executed against a scene the client did not name.
            if scene_id != token_scene {
                return Err(DataError::Forbidden);
            }

            // An out-of-range footprint refuses the move outright, never clamps — clamping
            // would gate a wider token as a narrower disc, a geometric fail-open.
            let Some(fp) = scene.resolve_token_footprint(token, token_scene) else {
                return Err(DataError::Forbidden);
            };
            footprint = fp;
            let mover_tags = scene.token_movement_tags(token);
            move_traits = crate::scene::pathfinding::MoveTraits {
                ignore_terrain: crate::scene::movement_tags::ignores_terrain_cost(&mover_tags),
                tags: mover_tags,
            };

            let settings = scene.resolve_scene(token_scene);
            auto_rotate_from = scene
                .token_rotation_state(token)
                .filter(|&(_, locked)| {
                    settings.auto_rotate_tokens
                        && crate::scene::rotation_gate::lock_refusal(locked).is_none()
                })
                .map(|(rotation, _)| rotation);
            // Captured under this same read guard for the same reason `cell` is: the explored
            // decode below runs after the guard is dropped. Also feeds `visible_cells_cached`
            // below, so the movement gate's mask is level-scoped to this SAME mover floor.
            let mover_elevation = scene.token_mover_elevation(token);
            grid_kind = settings.grid_kind;
            explored_key =
                crate::scene::explored::explored_fog_key(settings.fog_pooling, ctx.user_id);
            mover_level = crate::scene::elevation::level_of(
                &scene.scene_levels(token_scene),
                mover_elevation,
            )
            .map(|l| l.id.clone())
            .unwrap_or_default();
            // Fail-closed on a `parent_id` with no scene document: `scene_grid_sizes` carries an
            // entry (defaulting to 100) for every live scene, so an absent entry means the scene
            // itself is gone — no authored cell size exists to index the visibility mask, the
            // region field, or the traversal walk against.
            cell = *scene
                .scene_grid_sizes()
                .get(&token_scene)
                .ok_or(DataError::Forbidden)?;

            // GMs are exempt from every gameplay gate here — walls, mask, impassable and arrest —
            // matching `publish`'s own GM "ignore walls" position write. Resource guards
            // (`gate_walk`'s coordinate/sample bounds, the scene-existence refusal) stay
            // unconditional for a GM.
            is_gm = ctx.world_role == crate::data::document::WorldRole::Gm;
            restriction = if is_gm {
                MovementRestriction::Unrestricted
            } else {
                settings.movement_restriction
            };

            // Combat lookup (under this same read guard): the scene's active combat, if
            // any, and this token's combatant in it, if any. Either miss means no gate applies —
            // there is no active combat on the token's own scene, or the token is not fighting in
            // it. `MoveGateInputs.budget` and the turn/resource checks below are resolved from
            // this once the guard is dropped.
            budget_gate = budget_gate_for_token(&scene, token_scene, token, ctx, world_defaults);

            let lenient = settings.partial_cell_leniency;
            is_revealed = matches!(restriction, MovementRestriction::Revealed);

            // Pre-compute the visible set off the read lock. For Revealed, this is only the
            // `visible_cells` half; the explored half is fetched after the guard is dropped
            // (explored fetch is async — holding the read lock across it would violate the
            // no-lock-across-await rule).
            visible_cells = if matches!(restriction, MovementRestriction::Unrestricted) {
                std::collections::BTreeSet::new()
            } else {
                scene.visible_cells_cached(
                    ctx.user_id,
                    ctx.world_role,
                    world_defaults,
                    token_scene,
                    lenient,
                    mover_elevation,
                )
            };
        } // scene read guard dropped here — safe to await (publish_guard still held)

        // --- Combat movement-budget gate: turn ownership + resource resolution ---
        // Resolved from `budget_gate` (computed above, off the scene read guard already
        // dropped). `None` at this point means no gate applies at all — no active combat on the
        // token's scene, or the token names no combatant in it — and both `move_budget_cells`
        // and `resolved_budget` stay `None`.
        let mut move_budget_cells: Option<f64> = None;
        let mut resolved_budget: Option<ResolvedBudget> = None;
        if let Some(bg) = &budget_gate {
            match resolve_budget(bg, is_gm) {
                BudgetResolution::NotYourTurn => {
                    tracing::debug!(
                        combatant = %bg.combatant_id, token = %token, user = %ctx.user_id,
                        reject = ?move_exec::MoveReject::NotYourTurn,
                        "move rejected: not the current turn owner under Hard enforcement"
                    );
                    return Err(DataError::Forbidden);
                }
                BudgetResolution::Unresolvable => {
                    tracing::debug!(
                        combatant = %bg.combatant_id, token = %token, resource = %bg.resource,
                        reject = ?move_exec::MoveReject::BudgetUnresolvable,
                        "move rejected: the movement budget cannot be resolved"
                    );
                    return Err(DataError::Forbidden);
                }
                BudgetResolution::Resolved {
                    budget_cells,
                    mut decrement,
                } => {
                    move_budget_cells = budget_cells;
                    // Tokens of one request can share a combatant: each walks on what the ones
                    // before it left.
                    if let Some(rb) = &mut decrement {
                        let used = taken.get(&rb.combatant_id).copied().unwrap_or(0.0);
                        if used > 0.0 {
                            rb.current -= used;
                            move_budget_cells = budget_cells.map(|_| rb.resource_cells());
                        }
                    }
                    resolved_budget = decrement;
                }
            }
        }

        // --- Revealed union: fetch explored AFTER dropping the scene read guard ---
        // INVARIANT: for Revealed the `visible` set passed to execute_move MUST be
        // visible_cells ∪ explored. Fail-closed: error or missing blob → empty explored set
        // (falls back to visible-only, which is stricter but safe).
        let visible = if is_revealed {
            let mut union = visible_cells;
            let explored = match repo
                .get_explored(token_scene, &mover_level, explored_key)
                .await
            {
                Ok(Some(blob)) => crate::scene::explored::ExploredSet::from_bytes(&blob, grid_kind),
                _ => crate::scene::explored::ExploredSet::new(),
            };
            // Union: insert every explored cell into the visible set.
            for (ci, cj) in explored.iter() {
                union.insert((ci, cj));
            }
            union
        } else {
            visible_cells
        };

        // --- Pure path executor, animation speed, samples, and mover vision ---
        // Re-acquire the read lock now that the explored await is complete. All synchronous
        // work — executor, animation speed, distance/duration, samples, and mover_vision
        // raycasts — runs here before dropping the lock so no lock-across-await occurs.
        // publish_guard remains held for the full body (commit_ops_locked depends on it).
        // Maps MoveReject → DataError::Forbidden (all reject reasons indicate the request
        // is invalid: unknown token, too-long path, bad start, non-adjacent step).
        let outcome;
        let stop_cell;
        let duration_ms;
        let samples;
        let committed_rotation: Option<f64>;
        let mover_vision: Option<Vec<crate::scene::move_stream::VisionSamplePt>>;
        let mover_light: Option<Vec<crate::scene::move_stream::LightSamplePt>>;
        {
            let scene = self.scene.read().await;
            outcome = move_exec::execute_move(
                &scene,
                move_exec::MoveGateInputs {
                    scene: token_scene,
                    restriction,
                    visible: &visible,
                    cell,
                    // The combat's per-turn budget ceiling, or unlimited — resolved above from
                    // `budget_gate` (never `Some` for a caller the gate exempts: a GM, or one
                    // the combatant is hidden from — see `BudgetGate::enforced`).
                    budget: move_budget_cells,
                    traits: move_traits,
                    // The mover's floor, resolved off the token's stored elevation under this
                    // same read guard — never the client's claim (mirrors `footprint`/`traits`).
                    mover_elevation: scene.token_mover_elevation(token),
                },
                token,
                path,
                is_gm,
                footprint,
            )
            .map_err(|_| DataError::Forbidden)?;
            // The move report's occupancy basis for the Exit membership diff: the stop's
            // center cell — the SAME center-cell basis the executor's region gate and the
            // report's `entered` transitions key on (`TriggerReport::occupancy`).
            stop_cell = scene
                .resolve_grid_shape(token_scene, cell)
                .cell_of(outcome.stop);
            // The rotation this move commits, derived once: the streamed facing vision and
            // carried cone light below and the commit's `/engine/rotation` write all read it,
            // so a viewer never sees the stream look along one heading and the commit another.
            committed_rotation = auto_rotate_from
                .map(|current| move_exec::bearing_degrees(start, outcome.stop, current));
            let speed_cells_per_sec = scene.resolved_animation_speed();
            // Animation speed is authored in cells/sec, so the travelled distance converts
            // through the scene shape's per-cell world distance, not its indexing scale.
            let world_per_cell = scene
                .resolve_grid_shape(token_scene, cell)
                .world_units_per_cell();

            // Distance and duration computed here so samples and mover_vision can be built
            // under the same lock — all synchronous, no lock-across-await hazard.
            let distance: f64 = outcome
                .render_path
                .windows(2)
                .map(|w| {
                    let dx = w[1].0 - w[0].0;
                    let dy = w[1].1 - w[0].1;
                    (dx * dx + dy * dy).sqrt()
                })
                .sum();
            duration_ms = if distance < 1e-9 {
                0.0
            } else {
                (distance / world_per_cell) / speed_cells_per_sec * 1000.0
            };

            samples =
                crate::scene::move_stream::sample_path(&outcome.render_path, cell, duration_ms);

            // GM mover → None (no fog to sweep), regardless of restriction mode. Non-GM movers
            // get a per-sample vision polygon at each hypothetical position along the
            // trajectory, including in Unrestricted-mode scenes. Hoisting: `sight_sources`
            // resolves the mover's sources and their committed polygons ONCE per move (the
            // SAME sources + `source_los_poly` the committed `vision` polygons and the egress
            // clip read); each sample re-raycasts only the moving token (`SightSources::los_at`).
            mover_vision = if is_gm {
                None
            } else {
                let mut sight =
                    scene.sight_sources(ctx.user_id, ctx.world_role, world_defaults, token_scene);
                if let Some(rotation) = committed_rotation {
                    sight.turn_source(token, rotation);
                }
                Some(
                    samples
                        .iter()
                        .map(|s| crate::scene::move_stream::VisionSamplePt {
                            t_ms: s.t_ms,
                            polygons: sight
                                .los_at(&[(token, s.pos)])
                                .into_iter()
                                .map(|(_, p)| p.into_owned())
                                .collect(),
                        })
                        .collect(),
                )
            };
            // Carried light: computed only when the mover carries an enabled emission in an
            // environment-lit scene ("cost only on request") — one raycast per sample against
            // the light walls at the token's elevation, hoisted once per move. Not gated on
            // the mover's role: a GM walking a torch-bearer lights the corridor for the
            // players watching it exactly as a player's own move does.
            mover_light = scene
                .mover_light_inputs(token_scene, token, cell, committed_rotation)
                .map(|li| {
                    samples
                        .iter()
                        .map(|s| li.sample_at(s.t_ms, s.pos))
                        .collect()
                });
        } // scene read lock dropped — commit_ops_locked awaits safely under publish_guard

        // A token that gets nowhere (the very first step was blocked) is written nowhere: it has
        // no position writes, spends nothing and reports no cell.
        // Invariant: render_path always contains at least `start` (path.len() >= 2 was
        // validated by execute_move).
        if (outcome.stop.0 - start.0).abs() < 1e-9 && (outcome.stop.1 - start.1).abs() < 1e-9 {
            return Ok(PlannedMove {
                token,
                scene: token_scene,
                changes: Vec::new(),
                stop: start,
                duration_ms: 0.0,
                samples: vec![crate::scene::move_stream::PosSamplePt {
                    t_ms: 0.0,
                    pos: start,
                }],
                mover_vision: None,
                mover_light: None,
                cost: 0.0,
                // Not hardcoded false: the very first step was blocked, so the outcome is
                // truncated. Reading it keeps the wire signal derived from the executor.
                truncated: outcome.truncated,
                entered: Vec::new(),
                arrested: false,
                stop_cell,
                spend: None,
            });
        }

        // The position writes are `/engine/x,y` only — position lives exclusively in the engine
        // band. `old` is keyed on the authoritative ECS-read `start` so the optimistic-concurrency
        // check in `apply_intent` passes as defense-in-depth.
        let mut changes = vec![
            FieldChange {
                remove: false,
                path: "/engine/x".into(),
                old: serde_json::json!(start.0),
                new: serde_json::json!(outcome.stop.0),
            },
            FieldChange {
                remove: false,
                path: "/engine/y".into(),
                old: serde_json::json!(start.1),
                new: serde_json::json!(outcome.stop.1),
            },
        ];
        // Auto-rotate: the facing rides in the SAME `Update` as the position so every viewer
        // sees both change together under one commit. Only reachable past the zero-progress
        // return above, so `start != stop` and the bearing is a real direction. A GM move
        // rotates too: the GM exemption covers gameplay gates, not a cosmetic write.
        if let (Some(current_rotation), Some(new_rotation)) = (auto_rotate_from, committed_rotation)
        {
            changes.push(FieldChange {
                remove: false,
                path: "/engine/rotation".into(),
                old: serde_json::json!(current_rotation),
                new: serde_json::json!(new_rotation),
            });
        }
        // The same authorization `apply_intent` makes, asked for this token alone, so that a
        // token the caller may not move is refused without refusing the others.
        let right = RightToCheck::Update {
            doc: token,
            changes: changes.clone(),
        };
        repo.check_rights(ctx, self.world_id, &[right]).await?;
        Ok(PlannedMove {
            token,
            scene: token_scene,
            changes,
            stop: outcome.stop,
            duration_ms,
            samples,
            mover_vision,
            mover_light,
            cost: outcome.cost,
            truncated: outcome.truncated,
            entered: outcome.entered_cells,
            arrested: outcome.arrested,
            stop_cell,
            spend: resolved_budget,
        })
    }

    /// Flip a wall's door state (`ClientMsg::ToggleDoor`): the ONE positional
    /// authorization + commit path for a non-GM door interaction.
    ///
    /// # Authorization (load-bearing)
    ///
    /// A GM bypasses the positional clauses entirely — matching the documented GM exemption
    /// from every other gameplay gate in this subsystem (`execute_move`'s walls/mask/
    /// impassable/arrest/footprint) — and may additionally set/clear `Locked`. A non-GM is
    /// admitted only when EVERY one of these holds:
    ///
    /// 1. the requester effectively controls at least one token parented to the wall's scene
    ///    (`SceneEcs::token_scene_and_effective_owner` — the SAME effective-ownership rule
    ///    `token_emote_permitted`/`handle_pathfind`'s token gate use, never a forked check);
    /// 2. that token's position is within `DOOR_REACH_CELLS` (converted to world units via
    ///    `GridShape::world_units_per_cell`) of the door segment (`vision::point_segment_distance`,
    ///    the same primitive the footprint-clearance wall check uses);
    /// 3. the token's current visible-cell set (`SceneEcs::visible_cells_cached`, the SAME mask
    ///    the movement gate reads) intersects the door segment's own supercover cells
    ///    (`GridShape::line_traversal`, the same primitive `move_exec`'s wall-crossing test
    ///    uses — never a single-midpoint approximation that could misjudge a wall spanning a
    ///    cell boundary);
    /// 4. the requester holds engine-tier visibility on the WALL DOCUMENT ITSELF
    ///    (`engine_tier_visible(&wall_doc, Some(user))` — the same per-requester authority
    ///    `move_wall_entries`/`region_field` apply). This clause is NOT implied by the visible-cells clause:
    ///    `visible_cells_cached`'s raycast is DELIBERATELY permission-blind (a `gm_only` wall
    ///    still occludes sight for someone who may not know it exists), so a token can be
    ///    geometrically adjacent to and "in sight of" a hidden door's cells while the requester
    ///    has no right to know that door exists. Without this clause a non-GM could toggle —
    ///    and thereby discover the existence and state of — a door the GM authored as hidden.
    /// 5. the wall's CURRENT stored `door` is `Closed`/`Open` (never `Locked`, never absent)
    ///    and `to` is `Closed`/`Open` (never `Locked`) — the "never onto or off `Locked`"
    ///    constraint, enforced here on the handler's own read of the current document.
    ///
    /// `scene_id` is NOT trusted and selects nothing: the authoritative scene is DERIVED from
    /// the wall document's own `parent_id`, and a `scene_id` that disagrees is refused —
    /// `execute_move`'s derive-from-the-document invariant applied to a wall instead of a token.
    ///
    /// # Critical section
    ///
    /// `publish_guard` is held across the whole validate→commit body (mirrors `execute_move`):
    /// the state read, the gate decision, and the commit serialize against every other write,
    /// so two simultaneous toggles resolve sequentially (the second reads the first's committed
    /// state) instead of double-writing from a shared stale pre-image. The scene read guard is
    /// scoped and dropped before the commit (a read guard is never held across an await).
    ///
    /// # Commit shape
    ///
    /// One `Operation::Update` of `/engine/door` via `commit_ops_locked` under
    /// `WriteOrigin::DoorToggle` — the write reaches `apply_intent` already vetted, so
    /// `authorize_update_change` needs NO exemption of any kind (a positional authorization
    /// cannot be expressed as a `FieldChange` classifier: it sees a document id and old/new
    /// values, never where the actor stands or what they can see). The committed Event echo is
    /// the success confirmation; only a rejection produces a dedicated frame
    /// (`ServerMsg::DoorToggleError`, built by `ws::handlers::scene::handle_toggle_door`).
    pub(crate) async fn toggle_door(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        req: ToggleDoorInputs,
    ) -> Result<(), DoorToggleError> {
        let ToggleDoorInputs {
            request_id,
            scene_id,
            wall_id,
            to,
            ts,
        } = req;
        let _guard = self.publish_guard.lock().await;

        let old_door = self.door_check(repo, ctx, scene_id, wall_id, to).await?;

        let new_door = serde_json::to_value(to).map_err(DataError::from)?;
        self.commit_ops_locked(
            repo,
            ctx,
            vec![Operation::Update {
                doc_id: wall_id,
                changes: vec![FieldChange {
                    remove: false,
                    path: "/engine/door".into(),
                    old: old_door,
                    new: new_door,
                }],
            }],
            ts,
            WriteOrigin::DoorToggle,
            WriteTag {
                intent_id: Some(request_id),
                undo: Some(UndoKind::Door),
                ..WriteTag::default()
            },
        )
        .await?;
        Ok(())
    }

    /// The rule for turning a door: whether `ctx` may set wall `wall_id` to `to` (the
    /// ownership, reach, visible-cells, wall-visibility and state-machine clauses of
    /// `toggle_door`; a GM passes them all), and the door state the wall holds now. The caller
    /// holds `publish_guard`. `toggle_door` asks it for a toggle, and an undo of a toggle asks it
    /// for the state it puts back.
    ///
    /// # Examples
    ///
    /// ```text
    /// let old_door = room.door_check(repo, ctx, scene_id, wall_id, DoorState::Open).await?;
    /// ```
    pub(crate) async fn door_check(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        scene_id: Uuid,
        wall_id: Uuid,
        to: eng::DoorState,
    ) -> Result<serde_json::Value, DoorToggleError> {
        let is_gm = ctx.world_role == crate::data::document::WorldRole::Gm;
        // The world capability defaults feed the visible-cells clause's `visible_cells_cached` (its
        // observer-vision source admission reads them under the scene read guard, and a read
        // guard is never held across an await, so the fetch happens first) — the same call
        // `execute_move` makes for its own mask. A GM skips the positional clauses and never
        // needs it. Fails closed: an unresolvable authority input refuses the toggle rather
        // than guessing at it.
        let world_defaults = if is_gm {
            None
        } else {
            Some(repo.world_cap_defaults(self.world_id).await?)
        };

        // The OCC pre-image for the committed write, captured under the same read guard as
        // the gate inputs so both read one consistent ECS snapshot.
        let old_door;
        {
            let ecs = self.scene.read().await;

            // The wall must exist as a scene-hydrated wall document; its scene is
            // DERIVED from its own `parent_id`, and the request's `scene_id` must agree.
            let wall_doc = ecs
                .scene_entity_doc(wall_id)
                .filter(|d| d.doc_type == "wall")
                .ok_or(DoorToggleError::UnknownWall)?;
            let wall_scene = wall_doc.parent_id.ok_or(DoorToggleError::UnknownWall)?;
            if wall_scene != scene_id {
                return Err(DoorToggleError::SceneMismatch);
            }
            let wall = ecs
                .engine_as_cached::<eng::WallEngine>(wall_id, &wall_doc)
                .ok_or(DoorToggleError::UnknownWall)?;

            // Fail-closed on a missing scene document (an absent `scene_grid_sizes` entry
            // means the scene is gone) — never a synthesized grid.
            let cell = *ecs
                .scene_grid_sizes()
                .get(&wall_scene)
                .ok_or(DoorToggleError::SceneMismatch)?;
            let shape = ecs.resolve_grid_shape(wall_scene, cell);

            if !is_gm {
                let user = ctx.user_id;
                // Fetched above for every non-GM, so this is always `Some` here; a miss fails
                // closed rather than guessing at the authority input.
                let Some(defaults) = world_defaults.as_ref() else {
                    return Err(DoorToggleError::Data(DataError::OpFailed(
                        "world defaults unresolved for a non-GM door toggle".into(),
                    )));
                };
                let seg_a = (wall.seg.x1, wall.seg.y1);
                let seg_b = (wall.seg.x2, wall.seg.y2);

                // The ownership and reach clauses: the requester's nearest effectively-owned token in the scene,
                // and its reach. The scan pattern is the same one `compute_audibility`'s
                // emitter loop shaped: enumerate the scene's tokens
                // (`SceneEcs::scene_token_ids`), filter to the requester's own via the shared
                // effective-ownership rule, take the nearest to the segment.
                let mut nearest: Option<(Uuid, f64)> = None;
                for token in ecs.scene_token_ids(wall_scene) {
                    if ecs.token_scene_and_effective_owner(token) != Some((wall_scene, Some(user)))
                    {
                        continue;
                    }
                    let Some(pos) = ecs.token_position(token) else {
                        continue;
                    };
                    let d = crate::scene::vision::point_segment_distance(pos, seg_a, seg_b);
                    if nearest.is_none_or(|(_, best)| d < best) {
                        nearest = Some((token, d));
                    }
                }
                let Some((mover, dist)) = nearest else {
                    return Err(DoorToggleError::NoOwnedToken);
                };
                if dist > DOOR_REACH_CELLS * shape.world_units_per_cell() {
                    return Err(DoorToggleError::OutOfReach);
                }

                // The visible-cells clause: the door segment's own supercover cells must intersect the
                // requester's visible-cell set — the SAME mask the movement gate reads,
                // level-scoped to the nearest token's floor exactly as a move of that token
                // would be.
                let lenient = ecs.resolve_scene(wall_scene).partial_cell_leniency;
                let visible = ecs.visible_cells_cached(
                    user,
                    ctx.world_role,
                    defaults,
                    wall_scene,
                    lenient,
                    ecs.token_mover_elevation(mover),
                );
                let door_in_sight = shape
                    .line_traversal(seg_a, seg_b, cell)
                    .is_some_and(|cells| cells.iter().any(|c| visible.contains(c)));
                if !door_in_sight {
                    return Err(DoorToggleError::NotVisible);
                }

                // The wall-document-visibility clause: engine-tier visibility on the wall DOCUMENT — the one clause that
                // reads the wall's own declared visibility tier rather than a geometric
                // consequence of it (see the method doc for why the visible-cells clause cannot imply it).
                if !crate::scene::engine_tier_visible(&wall_doc, Some(user)) {
                    return Err(DoorToggleError::WallNotVisible);
                }

                // The state-machine clause: flip `Closed`↔`Open` only, never onto or off `Locked`, and a
                // doorless wall has nothing to flip.
                let flippable = matches!(
                    wall.door,
                    Some(eng::DoorState::Closed) | Some(eng::DoorState::Open)
                );
                let admitted_target = matches!(to, eng::DoorState::Closed | eng::DoorState::Open);
                if !flippable || !admitted_target {
                    return Err(DoorToggleError::Locked);
                }
            }

            old_door = wall_doc
                .engine
                .as_ref()
                .and_then(|e| e.get("door").cloned())
                .unwrap_or(serde_json::Value::Null);
        } // scene read guard dropped — commit_ops_locked takes the write guard itself
        Ok(old_door)
    }
}
