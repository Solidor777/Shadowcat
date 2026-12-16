//! WebSocket wire protocol: client/server message envelopes.
//!
//! JSON text frames, internally tagged on `type`. Generated to TypeScript via
//! ts-rs (CI-enforced sync). Binary encodings are rejected: they bypass the
//! type-generation pipeline and reduce debuggability.

// Ratchet: every item in this module must carry a doc comment, enforced by
// the two deny attributes below.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;
use uuid::Uuid;

use crate::chat::{ActorOwnerRef, Audience, WireRecalcOp};
use crate::data::command::{Command, Operation};
use crate::data::engine::{AudioChannel, DoorState, RegionShape};
use crate::data::search::SearchHit;
use crate::merge::MergeConflict;

/// Default `ClientMsg::DrawTable.count` when the field is omitted on the wire.
fn default_draw_count() -> u32 {
    1
}

/// Client -> server frames.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::ClientMsg;
///
/// // Internally tagged on `type`, matching the TS client's discriminated union.
/// let json = serde_json::to_value(ClientMsg::Pong).unwrap();
/// assert_eq!(json, serde_json::json!({ "type": "pong" }));
/// ```
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientMsg {
    /// First frame after upgrade: names the world and the client's last known seq.
    Hello {
        /// The world to join.
        world: Uuid,
        /// Highest seq the client has applied; `None` = cold start (full sync).
        last_seq: Option<i64>,
    },
    /// A proposed write: a client-chosen `intent_id` for correlation plus the
    /// ops to apply. The server authorizes/validates/sequences them through the
    /// one write path; success broadcasts an `Event`, failure returns `Reject`.
    Intent {
        /// Client-chosen correlation token echoed on `Event`/`Reject`.
        intent_id: Uuid,
        /// The proposed operations, applied all-or-nothing.
        ops: Vec<Operation>,
    },
    /// Explicit gap recovery from the client's sequence guard.
    ResyncRequest {
        /// The first seq to replay, INCLUSIVE — the next seq the client has
        /// not yet applied (both resync tiers deliver `seq >= from_seq`).
        from_seq: i64,
    },
    /// Time calibration ping carrying the client's send timestamp.
    TimePing {
        /// Client send timestamp, echoed back in `TimePong`.
        client_t0: i64,
    },
    /// Heartbeat reply.
    Pong,
    /// A full-text search request, correlated by `request_id`. Opens a live
    /// top-N subscription keyed by `request_id`: the initial `SearchResult` is
    /// followed by `SearchUpdate`s on change until `Unsubscribe`.
    Search {
        /// Correlation token for the result/update/error frames.
        request_id: Uuid,
        /// Raw query text (sanitized server-side into an FTS MATCH).
        query: String,
        /// Maximum hits.
        limit: u32,
        /// Narrows the ranked candidates to the listed doc_types; empty (the
        /// default when a client omits the field) = every type. Refused with
        /// `SearchError` above `data::search::MAX_SEARCH_DOC_TYPES` entries.
        #[serde(default)]
        doc_types: Vec<String>,
    },
    /// Cancel a live search subscription (idempotent; unknown id ignored).
    Unsubscribe {
        /// The live search to cancel.
        request_id: Uuid,
    },
    /// Subscribe to a derived scene channel (the channel names `compute_derived`
    /// matches; the `"identity"` channel exists only in debug builds); unknown channels yield
    /// SceneError.
    /// `as_user` (see-as-player) is **GM-only**: it views the channel as that user; the
    /// server rejects it for non-GMs and resolves the target's role server-side. Omitted/None =
    /// the connection's own view.
    SceneSubscribe {
        /// Correlation token for the derived pushes/errors.
        request_id: Uuid,
        /// Channel name (e.g. "vision").
        channel: String,
        /// GM-only see-as-player target; `None` = the connection's own view.
        #[serde(default)]
        #[ts(optional)]
        as_user: Option<Uuid>,
        /// The level to scope explored-fog accumulation/emission to (`None` ⇒ implicit ground,
        /// `""` on the wire's internal representation — see `enrich_vision_explored`).
        /// Consulted only for the `"vision"` channel; ignored by every other channel.
        #[serde(default)]
        #[ts(optional)]
        level: Option<String>,
    },
    /// Cancel a derived subscription by request id.
    SceneUnsubscribe {
        /// The derived subscription to cancel.
        request_id: Uuid,
    },
    /// A transient location ping at scene coords. Relayed out-of-band to the world
    /// room with the sender stamped; never sequenced, logged, or a document (#3).
    /// Coordinates are not validated; the scene must exist in this world and grant the sender
    /// READ (silent drop otherwise); rate-limited per connection.
    ScenePing {
        /// Scene the ping lands on (must grant the sender READ).
        scene: Uuid,
        /// Scene-coordinate x.
        x: f64,
        /// Scene-coordinate y.
        y: f64,
    },
    /// A transient emote over a token. Relayed out-of-band to the world room with the
    /// sender stamped; never sequenced, logged, or a document (mirrors `ScenePing`).
    /// The token must be parented to `scene` and effectively owned by the sender
    /// (a GM is exempt from the ownership half) — silent drop otherwise; rate-limited
    /// per user on its own budget. `emote` must be 1..=16 bytes (1–4 emoji graphemes).
    Emote {
        /// Scene the token stands on.
        scene: Uuid,
        /// Token the emote plays over (must be effectively owned by the sender).
        token: Uuid,
        /// The emote glyph(s); 1..=16 bytes.
        emote: String,
    },
    /// A transient shared-ruler update: the sender's measured route preview on `scene`, relayed
    /// out-of-band to the world room with the sender stamped (`ServerMsg::Ruler`); never
    /// sequenced, logged, or a document (mirrors `ScenePing`). The scene must exist in this world
    /// and grant the sender READ. `points` holds at most `ws::ruler::MAX_RULER_POINTS` vertices,
    /// every coordinate finite and within `scene::move_exec::MAX_GATE_WALK_COORD`, and `origin` is
    /// at most `ws::ruler::MAX_RULER_ORIGIN_BYTES` bytes. A longer list, or a non-finite
    /// coordinate (JSON carries it as `null`, which `f64` deserialization rejects), fails to
    /// deserialize and the sender alone receives a generic `BadMessage`. A frame with a finite
    /// coordinate past the bound, an over-long `origin`, an unreadable scene, or past the
    /// per-user budget on its own bucket (`ws::ruler::RULER_RATE_PER_MIN`) is dropped silently.
    /// Any update with `active: false` or an empty `points` ends the sender's ruler and is
    /// relayed as the canonical stop (`active: false`, no points; `ws::ruler::canonical`). A
    /// READ-only spectator may send one (unlike `PlayVfx`, which refuses spectators). Every room
    /// member, the sender's own connections included, receives the points unclipped.
    RulerUpdate {
        /// Scene the ruler is measured on (must grant the sender READ).
        scene: Uuid,
        /// The route preview's vertices in scene coordinates, start through goal; a list longer
        /// than `ws::ruler::MAX_RULER_POINTS` fails to deserialize.
        #[serde(deserialize_with = "crate::ws::ruler::deserialize_points")]
        points: Vec<(f64, f64)>,
        /// `false` ends the sender's ruler; an absent value reads as `false`.
        #[serde(default)]
        active: bool,
        /// Opaque token naming the sending connection, relayed unchanged on `ServerMsg::Ruler`
        /// so the originating client can recognize its own frame; an absent value reads as
        /// empty, which no client treats as its own.
        #[serde(default)]
        origin: String,
    },
    /// GM-only: purge `scene::explored::ExploredSet` memory (the persisted `explored_fog`
    /// rows), scoped to `scene` and, when present, to one `user` and/or one `level`. Refused
    /// with a generic `Error { code: Forbidden }` for a non-GM sender or for a scene absent
    /// from this world — the same uniform-rejection shape every other GM-only intent uses.
    /// On success the matching rows are deleted and `ServerMsg::ExploredFogReset` is broadcast
    /// out-of-band to the room so every affected connection's next `"vision"` push reflects the
    /// cleared memory.
    ResetExploredFog {
        /// The scene whose explored memory is reset.
        scene: Uuid,
        /// Limit the reset to one user's memory; `None` clears every user's.
        #[serde(default)]
        #[ts(optional)]
        user: Option<Uuid>,
        /// Limit the reset to one level (`scene::elevation::level_of`'s id); `None` clears
        /// every level.
        #[serde(default)]
        #[ts(optional)]
        level: Option<String>,
    },
    /// A one-shot grid pathfinding request, correlated by `request_id`. `start`/`waypoints` are
    /// scene coords; `waypoints`' LAST element is the goal. The route is mask-bounded for non-GM
    /// requesters.
    ///
    /// `token`, when present, is the token the route is for: the server AUTHORIZES it (effectively
    /// owned by the requester AND parented to `scene`) and then DERIVES the footprint from its
    /// document, IGNORING `footprint_radius` — so a route preview and the authoritative gate cannot
    /// disagree about the mover's size. It is NOT a presence proof: scene presence remains the
    /// separate ownership scan in `handle_pathfind`, which naming a token neither replaces nor
    /// satisfies. When absent, `footprint_radius` (grid units) is honored and the result is an
    /// explicitly hypothetical preview carrying no preview-equals-execution guarantee.
    Pathfind {
        /// Correlation token for `PathResult`/`PathError`.
        request_id: Uuid,
        /// Scene to route on.
        scene: Uuid,
        /// Route origin, scene coords.
        start: (f64, f64),
        /// Intermediate points; the LAST element is the goal, scene coords.
        waypoints: Vec<(f64, f64)>,
        /// Mover radius in grid units, on `scene::footprint::resolve_footprint_cells`'s
        /// convention (a hex scene's radius is the circumscribing radius of the authored hex
        /// count, never a square approximation). IGNORED when `token` is named.
        footprint_radius: f64,
        /// The token the route is for; authorized server-side and the source
        /// of the authoritative footprint (see the variant doc).
        #[serde(default)]
        #[ts(optional)]
        token: Option<Uuid>,
    },
    /// A server-authoritative move request: the client submits the previewed cell-center scene
    /// points (start … goal) for a token it controls. The server validates, executes the move,
    /// and broadcasts `MoveStream` out-of-band to the scene on success, or replies `MoveError`
    /// to the originator on failure. `path` carries the exact route preview so the server can
    /// reproduce the animation.
    MoveRequest {
        /// Correlation token for `MoveError` (success echoes via `MoveStream`).
        request_id: Uuid,
        /// Scene the token moves on.
        scene: Uuid,
        /// The token to move (must be effectively owned by the requester).
        token_id: Uuid,
        /// Ordered cell-center scene points: start … goal (inclusive). Type is `[f64; 2]` not a
        /// tuple so the TS binding emits `[number, number][]` (array literal, not tuple object).
        path: Vec<[f64; 2]>,
    },
    /// Author a chat message. The server sanitizes `content` and CONSTRUCTS the
    /// stored message doc (server-authoritative ingest). The sole message-
    /// authoring path — a client `Create` of a `message` doc is rejected.
    /// `request_id` correlates a rejection back to the sender via `ChatError`
    /// (success is confirmed by the broadcast `Event` echo, same as `Intent`).
    SendMessage {
        /// Correlation token for a `ChatError` rejection.
        request_id: Uuid,
        /// Target channel id.
        channel: String,
        /// Raw message text (sanitized server-side).
        content: String,
        /// Optional in-character attribution (authz-checked server-side).
        #[serde(default)]
        actor_owner: Option<ActorOwnerRef>,
        /// Visibility policy (public / gm-only / whisper).
        #[serde(default)]
        audience: Audience,
        /// Opaque, module-owned payload stored verbatim as the message document's `system`
        /// band. The server never inspects its shape; it is bounded only by the structural
        /// size cap every document's `system` band gets, and it inherits the message's own
        /// audience-derived permissions. `None` stores `{}`.
        #[serde(default)]
        #[ts(optional, type = "unknown")]
        system: Option<serde_json::Value>,
    },
    /// Edit an existing message the requester owns (or any, if GM). The server
    /// re-runs the sanitize+command pipeline; audience/channel are frozen.
    /// `request_id` correlates a rejection back to the sender via `ChatError`.
    EditMessage {
        /// Correlation token for a `ChatError` rejection.
        request_id: Uuid,
        /// The message to edit.
        message_id: Uuid,
        /// Replacement text (re-sanitized server-side).
        content: String,
    },
    /// Soft-delete a message the requester owns (or any, if GM): the doc stays
    /// in the sequenced log as a tombstone (content cleared, deleted_at set).
    /// `request_id` correlates a rejection back to the sender via `ChatError`.
    DeleteMessage {
        /// Correlation token for a `ChatError` rejection.
        request_id: Uuid,
        /// The message to tombstone.
        message_id: Uuid,
    },
    /// GM-only roll correction: locates the targeted `RollEmbed` by `roll_id`
    /// (never by array index) and re-derives it via the dice engine's
    /// `recalculate`, appending an auditable `recalc_history` entry. Same
    /// asymmetric reply protocol as `SendMessage`; a non-GM sender is
    /// rejected via a correlated `ChatError`.
    RecalcRoll {
        /// Correlation token for a `ChatError` rejection.
        request_id: Uuid,
        /// The message carrying the targeted roll.
        message_id: Uuid,
        /// The targeted roll's stable id (`Segment::RollEmbed::roll_id`).
        roll_id: Uuid,
        /// The targeted mutation(s) to apply.
        ops: Vec<WireRecalcOp>,
    },
    /// GM-only reveal or conceal: replaces a stored message's `audience` and
    /// readership permissions (`chat::handle_revise_audience`). Same asymmetric
    /// reply protocol as `SendMessage`; a non-GM sender is rejected via a
    /// correlated `ChatError`.
    ReviseAudience {
        /// Correlation token for a `ChatError` rejection.
        request_id: Uuid,
        /// The message whose audience changes.
        message_id: Uuid,
        /// The replacement readership (public / gm-only / whisper).
        audience: Audience,
    },
    /// Draw one or more rows from a `table` document, posted as ONE
    /// `MessageKind::Roll` message (`Segment::TableDraw`, recursive through
    /// any nested draws). Same asymmetric reply protocol as `SendMessage`;
    /// a refusal (unknown table, no READ, cycle, etc.) is a correlated
    /// `ChatError` to the sender only. See `tables::handle_draw_table`.
    DrawTable {
        /// Correlation token for a `ChatError` rejection.
        request_id: Uuid,
        /// The table to draw from.
        table_id: Uuid,
        /// Target channel id.
        channel: String,
        /// Number of top-level draws (`1..=tables::MAX_TOP_LEVEL_DRAWS`).
        #[serde(default = "default_draw_count")]
        count: u32,
        /// Optional in-character attribution (authz-checked server-side).
        #[serde(default)]
        actor_owner: Option<ActorOwnerRef>,
        /// Visibility policy (public / gm-only / whisper).
        #[serde(default)]
        audience: Audience,
    },
    /// GM-only: tell every connected member's client to open a shared note. Authors no document
    /// and is never sequenced or logged; the server relays `ServerMsg::PresentNote` out-of-band.
    /// A refusal (not a GM, unknown note, note not shared with players, rate limit) is a
    /// correlated `ChatError` to the sender only, the same asymmetric reply protocol as
    /// `SendMessage`. See `notes::handle_present_note`.
    PresentNote {
        /// Correlation token for a `ChatError` rejection.
        request_id: Uuid,
        /// The `note` document to present.
        note_id: Uuid,
    },
    /// Activate a combat: pauses any other active combat on its scene in the same command;
    /// a combat with `turn == None` initializes (round 1, first turn), one with a turn resumes.
    /// A rejection replies `CombatError`, correlated by `request_id`; success is confirmed by
    /// the broadcast `Event` echo.
    CombatStart {
        /// Correlation token for `CombatError`.
        request_id: Uuid,
        /// The combat.
        combat_id: Uuid,
    },
    /// Deactivate a combat; nothing else runs. Same reply protocol as `CombatStart`.
    CombatPause {
        /// Correlation token for `CombatError`.
        request_id: Uuid,
        /// The combat.
        combat_id: Uuid,
    },
    /// Run end-of-combat effect cleanup, then delete the combat (children cascade). Same reply
    /// protocol as `CombatStart`.
    CombatEnd {
        /// Correlation token for `CombatError`.
        request_id: Uuid,
        /// The combat.
        combat_id: Uuid,
    },
    /// End the current turn (GM, or its owner under `OwnerMayEnd`). Same reply protocol as
    /// `CombatStart`.
    CombatAdvance {
        /// Correlation token for `CombatError`.
        request_id: Uuid,
        /// The combat.
        combat_id: Uuid,
    },
    /// Step back one turn record (GM). Same reply protocol as `CombatStart`.
    CombatRewind {
        /// Correlation token for `CombatError`.
        request_id: Uuid,
        /// The combat.
        combat_id: Uuid,
    },
    /// Skip to the first turn of the next round (GM only, never the current turn's owner).
    /// Same reply protocol as `CombatStart`.
    CombatAdvanceRound {
        /// Correlation token for `CombatError`.
        request_id: Uuid,
        /// The combat.
        combat_id: Uuid,
    },
    /// Step back to the first turn of the current round, or of the previous round when already
    /// on a round's first turn (GM only). Same reply protocol as `CombatStart`.
    CombatRewindRound {
        /// Correlation token for `CombatError`.
        request_id: Uuid,
        /// The combat.
        combat_id: Uuid,
    },
    /// Roll initiative for the named combatants on `channel`; posts one message per roll. Same
    /// reply protocol as `CombatStart`.
    CombatRoll {
        /// Correlation token for `CombatError`.
        request_id: Uuid,
        /// The combat.
        combat_id: Uuid,
        /// Chat channel the results post to (dice settings resolve per channel).
        channel: String,
        /// The rolls.
        rolls: Vec<CombatRollEntry>,
    },
    /// Adjust one tracked resource; the server clamps to `[0, max]`. Same reply protocol as
    /// `CombatStart`.
    CombatResource {
        /// Correlation token for `CombatError`.
        request_id: Uuid,
        /// The combat.
        combat_id: Uuid,
        /// Target combatant.
        combatant_id: Uuid,
        /// Registry key.
        resource: String,
        /// Delta or set.
        op: ResourceOp,
    },
    /// Rebuild `order` from initiative without rolling (GM). Same reply protocol as
    /// `CombatStart`.
    CombatSort {
        /// Correlation token for `CombatError`.
        request_id: Uuid,
        /// The combat.
        combat_id: Uuid,
    },
    /// Pull the named instance's template into it: the server computes the 3-way
    /// merge from LIVE documents and, when conflict-free, commits it under
    /// `WriteOrigin::TemplateMerge`. Replies `MergeResult`/`MergeError` correlated by
    /// `request_id`, addressed to the originator only (the `CombatRoll` reply pattern);
    /// a committed merge is additionally confirmed by the ordinary broadcast `Event`
    /// echo. `resolutions` is the stateless two-call flow's second call: the conflict
    /// paths (from a prior `MergePullStatus::Conflicts` reply) whose TEMPLATE side the
    /// user takes. Omitted = the compute-only first call; an empty list is valid and
    /// means "keep the child side of every conflict" (all-mine). The server holds no
    /// session state: a resolutions call RECOMPUTES the merge and rejects a path set
    /// that no longer matches the current conflicts (`MergeErrorKind::StaleResolutions`).
    MergePull {
        /// Correlation token for `MergeResult`/`MergeError`.
        request_id: Uuid,
        /// The instance to merge the template into.
        child_id: Uuid,
        /// Second-call resolutions: the current conflict paths to take the template
        /// side of; every OTHER current conflict keeps the child side.
        #[serde(default)]
        #[ts(optional)]
        resolutions: Option<Vec<String>>,
    },
    /// Push the named template into every same-world instance of it. Same reply
    /// protocol as `MergePull`; the outcome reports each VISIBLE instance
    /// individually (`PushInstanceOutcome`) — an instance the pusher cannot see is
    /// omitted entirely, and every conflict set (pull or push) is filtered to the
    /// paths the requester may see in both documents, hidden ones auto-resolving
    /// child-wins. `resolutions` keys on the INSTANCE id; an instance
    /// absent from the map keeps the child side of every one of its conflicts
    /// (all-mine), mirroring `MergePull`'s empty list.
    MergePush {
        /// Correlation token for `MergeResult`/`MergeError`.
        request_id: Uuid,
        /// The template to push.
        template_id: Uuid,
        /// Second-call resolutions, per instance: the current conflict paths to take
        /// the template side of.
        #[serde(default)]
        #[ts(optional)]
        resolutions: Option<BTreeMap<Uuid, Vec<String>>>,
    },
    /// Reset the named instance's mergeable bands to its template (placement paths
    /// kept). Never conflicts — there is nothing to reconcile — so it always applies
    /// and answers `MergeOutcome::Revert`. Same reply protocol as `MergePull`.
    MergeRevert {
        /// Correlation token for `MergeResult`/`MergeError`.
        request_id: Uuid,
        /// The instance to reset.
        child_id: Uuid,
    },
    /// GM-only audio transport control (play/pause/seek/skip/gain), applied to the world's
    /// `audio-state` singleton under `WriteOrigin::AudioTransport`. No `request_id`: transport
    /// ops are fire-and-forget from the wire's perspective — success is the broadcast `Event`
    /// echo of the `audio-state` Update; failure is a connection-local `AudioError`.
    AudioTransport {
        /// The transport operation to apply.
        op: AudioOp,
    },
    /// Set (or clear) this connection's spatial-audio listening token, independent of the
    /// connection's own owned tokens — a GM preview seam (see `scene::audibility::select_listener`).
    /// Applies to every current and future `"audibility"` scene subscription on this connection;
    /// takes effect on the next debounced re-eval (`ws::conn`'s existing scene-channel sweep).
    AudioListenAs {
        /// The token to listen as, or `None` to clear the override (falls back to
        /// `select_listener`'s owned-token rule).
        token: Option<Uuid>,
    },
    /// A one-shot VFX playback request at scene coords — relayed out-of-band to the world room
    /// with the sender stamped, exactly like `ScenePing`; never sequenced, logged, or a document.
    /// `scene` must exist and grant the sender READ; `x`/`y` finite and inside
    /// `scene::move_exec::MAX_GATE_WALK_COORD`; `scale`, when present, in `(0, 8]`; `duration_ms`,
    /// when present, `<= 60_000`; `asset` non-empty and `<= 128` bytes; `sound`, when present,
    /// likewise. Authorized for any world member with `WorldRole::Gm` or `WorldRole::Player`
    /// (a spectator is refused — a one-shot is a table gesture like a ping); rate-limited per
    /// user on its own budget, separate from ping/emote/message. Silent drop on any denial — no
    /// error frame, so a non-reader never learns whether `scene` exists.
    PlayVfx {
        /// Scene the effect plays on (must grant the sender READ).
        scene: Uuid,
        /// The spritesheet or animated-source asset id.
        asset: String,
        /// Scene-coordinate x.
        x: f64,
        /// Scene-coordinate y.
        y: f64,
        /// Uniform scale multiplier; `None` = the asset's native scale (1).
        #[serde(default)]
        #[ts(optional)]
        scale: Option<f64>,
        /// Rotation in degrees; `None` = unrotated.
        #[serde(default)]
        #[ts(optional)]
        rotation: Option<f64>,
        /// Playback duration cap in ms; `None` = one loop of the asset.
        #[serde(default)]
        #[ts(optional)]
        duration_ms: Option<u32>,
        /// Paired sound asset id; carried through to `ServerMsg::Vfx` and played back through
        /// `AudioApi.playOneShot` by the relaying client.
        #[serde(default)]
        #[ts(optional)]
        sound: Option<String>,
        /// Elevation the effect plays at; the render layer filters by the viewed level.
        #[serde(default)]
        #[ts(optional)]
        elevation: Option<f64>,
    },
    /// A door-toggle request: flip the named wall's `WallEngine::door` between
    /// `Closed` and `Open`. Handled by `ws::room::Room::toggle_door`, which authorizes the
    /// request itself (a non-GM must effectively control a token PHYSICALLY NEAR the door
    /// and able to see its cells, and must hold engine-tier visibility on the wall document
    /// itself; a GM bypasses those positional clauses) and commits the write under
    /// `WriteOrigin::DoorToggle`, so `apply_intent` needs no exemption for it. `scene_id` is
    /// carried for the SAME redundant-defense-in-depth reason `MoveRequest` carries one: the
    /// AUTHORITATIVE scene is derived from the wall document's own `parent_id`, never trusted
    /// from the request, and a mismatch is refused. A rejection replies `DoorToggleError`,
    /// correlated by `request_id`; success is confirmed by the broadcast `Event` echo of the
    /// wall's Update (the same asymmetric reply protocol as `SendMessage`).
    ToggleDoor {
        /// Correlation token for `DoorToggleError`.
        request_id: Uuid,
        /// Scene the wall is expected to be on; checked against the wall's derived
        /// `parent_id`, never used to select anything.
        scene_id: Uuid,
        /// The wall whose door state flips.
        wall_id: Uuid,
        /// The target state. A non-GM may name `Closed`/`Open` only (never `Locked`, and a
        /// wall currently `Locked` refuses a non-GM in either direction); a GM may also
        /// set/clear `Locked`.
        to: DoorState,
    },
    /// A module-placed effect request: place the effect set the named module declared
    /// (`modules::PlacementDecl`) over the area `shape`. Handled by `ws::room::Room::place_effect`,
    /// which resolves the declaration from the world's enabled modules, checks the sender against
    /// the declaration's `who`, clamps `shape` to its limits and commits one `region` Create under
    /// `WriteOrigin::ModulePlacement`. The frame carries the area only: behavior, cost and triggers
    /// come from the manifest, never from the client. A rejection replies `PlaceEffectError`,
    /// correlated by `request_id`; success is confirmed by the broadcast `Event` of the Create.
    PlaceEffect {
        /// Correlation token for `PlaceEffectError`.
        request_id: Uuid,
        /// The installed module's folder id that declares the placement.
        module: String,
        /// The `PlacementDecl::id` within that module.
        placement: String,
        /// The scene the region is created on.
        scene_id: Uuid,
        /// The area the sender chose, scene units.
        shape: RegionShape,
        /// The caster token, required when the declaration's `who` is `caster_owner`.
        #[serde(default)]
        #[ts(optional)]
        caster: Option<Uuid>,
    },
    /// The answer to a `ServerMsg::PortalOffer`: pick destination `choice` (an index into the
    /// offer's options) or decline with `None`. Handled by `ws::room::Room::handle_choose_portal`,
    /// which accepts only the token's effective owner or a GM, and only while the offer is
    /// unexpired and the token still stands in the offering region. An offer answers once,
    /// whether accepted or declined. A refusal replies `PortalChoiceError`, correlated by
    /// `request_id`; success is confirmed by the broadcast `Event` of the teleport's commit
    /// (a decline commits nothing and replies nothing). A non-GM's accept is refused while the
    /// session is paused (`ws::session_pause::blocks_msg`).
    ChoosePortal {
        /// Correlation token for `PortalChoiceError`.
        request_id: Uuid,
        /// The offer being answered (`ServerMsg::PortalOffer::offer_id`).
        offer_id: Uuid,
        /// The chosen option's `PortalOfferOption::index`, or `None` to decline.
        choice: Option<u32>,
    },
    /// Re-issue the portal offer for a token standing in a `PortalChoice` region, so a player
    /// who declined or lost the offer need not step out and back in. Handled by
    /// `ws::room::Room::handle_open_portal` under the same owner-or-GM rule as `ChoosePortal`.
    /// The offer arrives as a `ServerMsg::PortalOffer`; a refusal replies `PortalChoiceError`.
    OpenPortal {
        /// Correlation token for `PortalChoiceError`.
        request_id: Uuid,
        /// The token that stands in the portal region.
        token: Uuid,
    },
}

/// One option of a `ServerMsg::PortalOffer`: what the chooser shows for one destination. The
/// destination's coordinates are never sent, only this index, which `ClientMsg::ChoosePortal`
/// answers with.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::PortalOfferOption;
///
/// let option = PortalOfferOption {
///     index: 0,
///     label: "The Cellar".to_string(),
///     destination_name: None,
///     available: true,
/// };
/// let json = serde_json::to_value(&option).unwrap();
/// assert_eq!(json["label"], "The Cellar");
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct PortalOfferOption {
    /// Position in the authored option list; the value `ChoosePortal::choice` carries.
    pub index: u32,
    /// The GM-authored label.
    pub label: String,
    /// The destination scene's real name; present only when the option's `reveal_scene` is set
    /// and the scene resolved at offer time.
    pub destination_name: Option<String>,
    /// False when the destination scene no longer exists in this world; the chooser shows the
    /// option disabled.
    pub available: bool,
}

/// One audio-transport operation (`ClientMsg::AudioTransport`). GM-only; the server resolves
/// `Play`'s effective asset/channel/gain from the named playlist (or accepts them directly
/// when `playlist` is omitted) — see `audio::state::apply`.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::AudioOp;
///
/// let op = AudioOp::StopAll;
/// let json = serde_json::to_value(&op).unwrap();
/// assert_eq!(json, serde_json::json!({ "type": "stop_all" }));
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AudioOp {
    /// Start a new playing entry, from a playlist track or a direct asset.
    Play {
        /// Source playlist, or `None` for a direct asset play.
        #[serde(default)]
        playlist: Option<Uuid>,
        /// Direct asset id; required when `playlist` is `None`, ignored otherwise unless the
        /// playlist resolution should be overridden (rare — normally left `None`).
        #[serde(default)]
        asset: Option<String>,
        /// Track index within `playlist`; `None` lets the server resolve it (playlist mode's
        /// natural start, e.g. index 0 for `Sequential`, the shuffle order's first pick for
        /// `Shuffle`; naming no track of a `Soundboard` starts every sound of it).
        #[serde(default)]
        track_index: Option<u32>,
        /// Overrides the resolved channel; `None` uses the playlist's own channel (or `Sfx`
        /// for a direct asset play).
        #[serde(default)]
        channel: Option<AudioChannel>,
        /// Overrides the resolved gain; `None` uses the track's own gain (or `1.0` direct).
        #[serde(default)]
        gain: Option<f64>,
        /// Overrides the resolved loop flag; `None` uses the track's own (or `false` direct).
        #[serde(default, rename = "loop")]
        loop_: Option<bool>,
    },
    /// Pause a playing entry in place.
    Pause {
        /// The entry to pause.
        id: Uuid,
    },
    /// Resume a paused entry from where it paused.
    Resume {
        /// The entry to resume.
        id: Uuid,
    },
    /// Stop and remove a playing entry.
    Stop {
        /// The entry to stop.
        id: Uuid,
    },
    /// Stop and remove every playing entry.
    StopAll,
    /// Seek a playing entry to an absolute position.
    Seek {
        /// The entry to seek.
        id: Uuid,
        /// Target position, milliseconds from the track's own start. `u64`, matching every
        /// other duration field on this enum: `ClientMsg` is fully hand-mirrored in
        /// `wire.ts`'s `WireAudioOp` (never through the generated ts-rs binding, which nothing
        /// imports), so the bigint-drift class this codebase otherwise guards against does not
        /// apply to this type — a `u32` here would only under-declare the real range for no
        /// benefit.
        position_ms: u64,
    },
    /// Advance to the next track per the source playlist's mode. GM-only: an EXPLICIT skip,
    /// applied unconditionally, to a looping or a paused entry as well, so a GM's skip button
    /// never silently no-ops.
    Next {
        /// The entry to advance.
        id: Uuid,
    },
    /// Step back to the previous track per the source playlist's mode.
    Prev {
        /// The entry to step back.
        id: Uuid,
    },
    /// A non-looping track reached its natural end on this client. The server moves a track of
    /// known length on by itself (`audio::transport::advance_ended`), so it ignores this report
    /// for such a track. Only a GM's report for a track whose length the server does not know
    /// advances it; a stale id (already advanced) and a looping entry are silent no-ops.
    TrackEnded {
        /// The entry that ended.
        id: Uuid,
    },
    /// Adjust a playing entry's gain without restarting it.
    SetGain {
        /// The entry to adjust.
        id: Uuid,
        /// The new gain, `0..=1` (presentation range; ingress validates finiteness).
        gain: f64,
    },
}

/// One initiative roll within a `ClientMsg::CombatRoll` request.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::CombatRollEntry;
///
/// let entry = CombatRollEntry {
///     combatant_id: uuid::Uuid::nil(),
///     notation: "1d20+3".into(),
/// };
/// let json = serde_json::to_value(&entry).unwrap();
/// assert_eq!(json["notation"], "1d20+3");
/// ```
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct CombatRollEntry {
    /// The combatant to roll initiative for.
    pub combatant_id: Uuid,
    /// Dice notation for the roll (e.g. `1d20+3`), sent as a RAW template:
    /// dotted references (`1d20 + init`) resolve SERVER-side against this
    /// combatant's formula host (its token-embedded actor copy, else its
    /// linked actor) at execution — never pre-substituted by the client.
    /// Pre-substituted literals like `1d20 + 3[init]` remain valid (a
    /// labeled constant is already plain notation).
    pub notation: String,
}

/// How `ClientMsg::CombatResource` adjusts a tracked resource. The server clamps the
/// resulting value to `[0, max]` in both cases.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::ResourceOp;
///
/// let op = ResourceOp::Delta { amount: -2.5 };
/// let json = serde_json::to_value(&op).unwrap();
/// assert_eq!(json, serde_json::json!({ "kind": "delta", "amount": -2.5 }));
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ResourceOp {
    /// Add `amount` to the current value (negative to subtract).
    Delta {
        /// The signed adjustment.
        amount: f64,
    },
    /// Overwrite the current value outright.
    Set {
        /// The value to set.
        value: f64,
    },
}

/// Error categories surfaced over the socket.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::WsErrorCode;
///
/// let json = serde_json::to_value(WsErrorCode::Forbidden).unwrap();
/// assert_eq!(json, serde_json::json!("forbidden"));
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(rename_all = "snake_case")]
pub enum WsErrorCode {
    /// The named world does not exist (or is invisible to the caller).
    WorldNotFound,
    /// The frame failed to parse/validate.
    BadMessage,
    /// The caller lacks the required authority.
    Forbidden,
    /// Unexpected server-side failure (details logged, never echoed).
    Internal,
}

/// Why a member's connection to a world was ended by a membership change.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::EvictionReason;
///
/// let json = serde_json::to_value(EvictionReason::RoleChanged).unwrap();
/// assert_eq!(json, serde_json::json!("role_changed"));
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(rename_all = "snake_case")]
pub enum EvictionReason {
    /// The member's role in this world changed; reconnecting seats them with the new role.
    RoleChanged,
    /// The member was removed from this world.
    Removed,
}

/// Why an `Intent` was rejected. Mirrors the write-path `DataError` categories
/// the client can act on: re-auth, re-read+retry, or fix the payload.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::RejectReason;
///
/// let json = serde_json::to_value(RejectReason::Conflict).unwrap();
/// assert_eq!(json, serde_json::json!("conflict"));
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(rename_all = "snake_case")]
pub enum RejectReason {
    /// Authorization refused — re-auth or give up.
    Forbidden,
    /// OCC pre-image mismatch or duplicate singleton — re-read and retry.
    Conflict,
    /// Anything else: structurally invalid payload, an absent target, or an
    /// internal failure — not retryable without changing the request.
    Invalid,
    /// The session is paused and the refused request is a token move, a portal choice that moves
    /// a token, or a combat control, which a non-GM member may not make until the GM resumes.
    Paused,
}

/// Why a `Pathfind` failed. Carried beside the player-presentable text on `PathError` so a
/// client chooses its notice from a typed value rather than by matching the text.
/// `Unreachable` is also what the server reports for every refusal it deliberately does not
/// distinguish (a caller with no token in the scene, a turn or budget refusal), so a client can
/// never learn more than "no route" from it.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::PathErrorReason;
///
/// let json = serde_json::to_value(PathErrorReason::Exceeded).unwrap();
/// assert_eq!(json, serde_json::json!("exceeded"));
/// assert_eq!(PathErrorReason::Unreachable.message(), "unreachable");
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(rename_all = "snake_case")]
pub enum PathErrorReason {
    /// No route exists for the caller, or the server declines to say why.
    Unreachable,
    /// The request was structurally invalid.
    Invalid,
    /// The search exceeded its node budget before finding a route.
    Exceeded,
}

impl ClientMsg {
    /// The correlation id of a combat intent (`CombatStart`, `CombatPause`, `CombatEnd`,
    /// `CombatAdvance`, `CombatRewind`, `CombatAdvanceRound`, `CombatRewindRound`, `CombatRoll`,
    /// `CombatResource`, `CombatSort`), or `None`
    /// for any other message. The list `ws::session_pause`'s refusal reads; `ws::conn`'s dispatch
    /// match has no wildcard arm, so the compiler forces it to name every new variant, and a test
    /// in `ws::session_pause` pins this list to every `Combat*` variant declared here.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::ws::protocol::ClientMsg;
    /// use uuid::Uuid;
    ///
    /// let start = ClientMsg::CombatStart { request_id: Uuid::nil(), combat_id: Uuid::nil() };
    /// assert_eq!(start.combat_request_id(), Some(Uuid::nil()));
    /// assert_eq!(ClientMsg::Pong.combat_request_id(), None);
    /// ```
    pub fn combat_request_id(&self) -> Option<Uuid> {
        match self {
            ClientMsg::CombatStart { request_id, .. }
            | ClientMsg::CombatPause { request_id, .. }
            | ClientMsg::CombatEnd { request_id, .. }
            | ClientMsg::CombatAdvance { request_id, .. }
            | ClientMsg::CombatRewind { request_id, .. }
            | ClientMsg::CombatAdvanceRound { request_id, .. }
            | ClientMsg::CombatRewindRound { request_id, .. }
            | ClientMsg::CombatSort { request_id, .. }
            | ClientMsg::CombatRoll { request_id, .. }
            | ClientMsg::CombatResource { request_id, .. } => Some(*request_id),
            _ => None,
        }
    }
}

impl PathErrorReason {
    /// The player-presentable text sent beside this reason.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::ws::protocol::PathErrorReason;
    ///
    /// assert_eq!(PathErrorReason::Invalid.message(), "invalid request");
    /// ```
    pub fn message(self) -> &'static str {
        match self {
            PathErrorReason::Unreachable => "unreachable",
            PathErrorReason::Invalid => "invalid request",
            PathErrorReason::Exceeded => "search exceeded",
        }
    }
}

/// The kind of asset mutation an `AssetChanged` frame reports.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::AssetOp;
///
/// let json = serde_json::to_value(AssetOp::Replaced).unwrap();
/// assert_eq!(json, serde_json::json!("replaced"));
/// ```
#[derive(Debug, Clone, Copy, Serialize, Deserialize, TS, PartialEq, Eq)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(rename_all = "snake_case")]
pub enum AssetOp {
    /// A new asset row exists (version 1); listings are stale, no URL changes.
    Created,
    /// The asset's bytes were replaced (version bumped; re-fetch).
    Replaced,
    /// Name, folder or tags changed (version unchanged); listings are stale, no URL changes, and
    /// cached metadata is stale.
    Moved,
    /// The sound's loudness correction was stored (version unchanged). Only a client's cached
    /// correction for the asset is stale: no listing, URL or stage content changes.
    Measured,
    /// The asset row was removed.
    Deleted,
}

/// A single position sample in a `MoveStream` timeline.
/// `t_ms` is elapsed milliseconds from `start_server_ms`; `pos` is the scene-coord
/// cell-center at that instant. INVARIANT: `t_ms >= 0`; samples are ordered by ascending `t_ms`.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::PosSample;
///
/// let sample = PosSample { t_ms: 250.0, pos: [3.0, 4.0] };
/// let json = serde_json::to_value(&sample).unwrap();
/// assert_eq!(json["pos"], serde_json::json!([3.0, 4.0]));
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct PosSample {
    /// Elapsed time in milliseconds from `MoveStream.start_server_ms`.
    pub t_ms: f64,
    /// Scene-coordinate position (x, y) at this sample instant.
    pub pos: [f64; 2],
}

/// A single vision-polygon sample in a `MoveStream` timeline, paired with a `PosSample` by `t_ms`.
/// Ordered `[x,y]` vertices of a visible region at this instant; multiple polygons cover
/// non-contiguous visible regions. Not necessarily convex. Sent only for the mover.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::VisionSample;
///
/// let sample = VisionSample {
///     t_ms: 0.0,
///     polygons: vec![vec![[0.0, 0.0], [1.0, 0.0], [1.0, 1.0]]],
/// };
/// let json = serde_json::to_value(&sample).unwrap();
/// assert_eq!(json["polygons"][0].as_array().unwrap().len(), 3);
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct VisionSample {
    /// Elapsed time in milliseconds — matches the corresponding `PosSample.t_ms`.
    pub t_ms: f64,
    /// Visibility polygons (scene coords) visible at this instant. Each polygon is
    /// an ordered list of [x, y] vertices; multiple polygons cover non-contiguous visible areas.
    pub polygons: Vec<Vec<[f64; 2]>>,
}

/// A single carried-light sample in a `MoveStream` timeline, paired with a `PosSample` by
/// `t_ms`: the mover's resolved carried emission (`SceneEcs::token_light_emission`) raycast at
/// that instant's position through the SAME `scene::emitters::light_polygon` the committed
/// illumination field uses. `pos` is the emitter position and `bright`/`dim` its reaches, all
/// in SCENE units — `dim` is also the per-recipient admission disc
/// (`ws::move_clip::admit_light_samples`); `color` is the packed `0xRRGGBB` tint;
/// `intensity`/`falloff` are the emission's photometric fields, carried so the per-recipient
/// clip can compose this glow into the illumination field at the sample's instant
/// (`SceneEcs::recipient_sight`) from the frame alone — a frame is self-describing, never
/// dependent on a registry entry that may have expired. Present only when the mover carries an
/// enabled emission in an environment-lit scene; per recipient at egress the timeline keeps
/// only the samples whose disc reaches that recipient's vision, and is nulled when none does.
/// Within an admitted timeline the polygons are NOT clipped to the recipient's line of sight —
/// the client intersects them with its own fog, and the glow geometry outside it is the
/// accepted disclosure bounded by the emission's own reach.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::FalloffCurve;
/// use shadowcat::ws::protocol::LightSample;
///
/// let sample = LightSample {
///     t_ms: 0.0,
///     pos: [1.0, 1.0],
///     bright: 5.0,
///     dim: 10.0,
///     intensity: 1.0,
///     falloff: FalloffCurve::Linear,
///     color: 0xffcc00,
///     angle: None,
///     rotation: None,
///     polygons: vec![],
/// };
/// let json = serde_json::to_value(&sample).unwrap();
/// assert_eq!(json["dim"], 10.0);
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct LightSample {
    /// Elapsed time in milliseconds — matches the corresponding `PosSample.t_ms`.
    pub t_ms: f64,
    /// The emitter's scene-coordinate position (x, y) at this instant.
    pub pos: [f64; 2],
    /// Full-brightness reach from `pos`, scene units.
    pub bright: f64,
    /// Dim-light outer reach from `pos`, scene units — the admission disc radius.
    pub dim: f64,
    /// Peak illumination level within `bright`, `[0, 1]` (`LightEmission.intensity`).
    pub intensity: f64,
    /// Taper curve across `(bright, dim]` (`LightEmission.falloff`, linear when unauthored).
    pub falloff: crate::data::engine::FalloffCurve,
    /// Packed `0xRRGGBB` light color.
    pub color: u32,
    /// Cone width in degrees (`LightEmission.angle`); absent for a radial light.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub angle: Option<f64>,
    /// Effective cone direction in degrees at this instant — present exactly when `angle` is,
    /// so a sample is self-describing: for a token-following cone it already holds the
    /// bearer's rotation plus the authored offset. Refines how an already-admitted glow is
    /// shaped; it never changes whether the glow is admitted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub rotation: Option<f64>,
    /// The light's `blocksLight`-occluded illumination polygon(s) at this instant (scene
    /// coords), each an ordered list of [x, y] vertices.
    pub polygons: Vec<Vec<[f64; 2]>>,
}

/// How a `MergePull` resolved.
///
/// In a plain `MergeResult` reply, `Applied` means the merge committed (under
/// `WriteOrigin::TemplateMerge`, through the one write path) and `Conflicts` means
/// NOTHING was written — the conflict set is the client's modal input. In the fresh
/// outcome carried by `MergeErrorKind::StaleResolutions`/`UnknownResolution`,
/// `Applied` instead means "the merge is CURRENTLY conflict-free; the rejected call
/// wrote nothing" — the outcome always describes the merge as recomputed from live
/// documents at reply time.
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::MergePullStatus;
///
/// let json = serde_json::to_value(MergePullStatus::Applied).unwrap();
/// assert_eq!(json, serde_json::json!("applied"));
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(rename_all = "snake_case")]
pub enum MergePullStatus {
    /// The merge was conflict-free (or fully resolved) and committed.
    Applied,
    /// The merge has unresolved conflicts; nothing was written for it.
    Conflicts(Vec<MergeConflict>),
}

/// How a `MergeRevert` resolved. Revert never conflicts (the child's local diffs
/// are discarded outright), so the only outcome is `Applied`; the variant exists so
/// the wire shape of `MergeOutcome::Revert` cannot claim otherwise.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::MergeRevertStatus;
///
/// let json = serde_json::to_value(MergeRevertStatus::Applied).unwrap();
/// assert_eq!(json, serde_json::json!("applied"));
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(rename_all = "snake_case")]
pub enum MergeRevertStatus {
    /// The revert committed.
    Applied,
}

/// How one instance fared in a `MergePush`. `Excluded` means exactly one thing:
/// the instance is VISIBLE to the pusher but not writable by them per the
/// per-path derivation. An instance the pusher cannot see at all is omitted
/// from the outcome — no entry, name, or count — mirroring redaction's
/// existence-hiding.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::PushInstanceStatus;
///
/// let json = serde_json::to_value(PushInstanceStatus::Excluded).unwrap();
/// assert_eq!(json, serde_json::json!("excluded"));
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(rename_all = "snake_case")]
pub enum PushInstanceStatus {
    /// The merge was conflict-free (or fully resolved) and committed.
    Applied,
    /// The merge has unresolved conflicts; nothing was written for this instance.
    /// The conflict set is this instance's modal group, filtered to the conflict
    /// paths the pusher may see in BOTH the instance and the template.
    Conflicts(Vec<MergeConflict>),
    /// The pusher may not merge this instance (visible, but not writable per the
    /// same per-path derivation the write path applies); nothing was written.
    Excluded,
}

/// One instance's entry in a `MergeOutcome::Push` report.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::{PushInstanceOutcome, PushInstanceStatus};
///
/// let outcome = PushInstanceOutcome {
///     instance_id: uuid::Uuid::nil(),
///     name: Some("example-token".into()),
///     status: PushInstanceStatus::Applied,
/// };
/// let json = serde_json::to_value(&outcome).unwrap();
/// assert_eq!(json["status"], "applied");
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct PushInstanceOutcome {
    /// The instance this entry reports.
    pub instance_id: Uuid,
    /// The pusher-VISIBLE display name (the redacted view's `name`, which a `/name`
    /// override may already have nulled) for the modal's group label. `None` only
    /// when redaction itself withholds it — an entry never carries a name the
    /// pusher is not otherwise entitled to read.
    pub name: Option<String>,
    /// What happened to this instance.
    pub status: PushInstanceStatus,
}

/// The outcome of a merge intent, reported by `ServerMsg::MergeResult`.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::{MergeOutcome, MergeRevertStatus};
///
/// let outcome = MergeOutcome::Revert {
///     child_id: uuid::Uuid::nil(),
///     status: MergeRevertStatus::Applied,
/// };
/// let json = serde_json::to_value(&outcome).unwrap();
/// assert_eq!(json["kind"], "revert");
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MergeOutcome {
    /// Outcome of a `MergePull`.
    Pull {
        /// The instance merged into.
        child_id: Uuid,
        /// Applied or conflicted (nothing written).
        status: MergePullStatus,
    },
    /// Outcome of a `MergePush`: one entry per same-world instance of the template
    /// VISIBLE to the pusher (an invisible instance is omitted entirely —
    /// existence-hiding parity with redaction).
    Push {
        /// The template pushed.
        template_id: Uuid,
        /// Per-instance outcomes.
        instances: Vec<PushInstanceOutcome>,
    },
    /// Outcome of a `MergeRevert`.
    Revert {
        /// The instance reset.
        child_id: Uuid,
        /// Always `MergeRevertStatus::Applied`.
        status: MergeRevertStatus,
    },
}

/// Why a merge intent was rejected. `StaleResolutions`, `UnknownResolution` and
/// `Unresolvable` carry the FRESH outcome — the merge as recomputed from live
/// documents at rejection time — so the client re-opens its modal without a
/// round trip; their client-side handling is identical, the distinction is
/// diagnostic.
///
/// Push commit contract: a `MergePush` commits its instances ONE BY ONE, each
/// under the ordinary `Event` broadcast, and is not atomic across instances.
/// Every resolution is validated and folded before the first commit, so a
/// resolutions rejection (`StaleResolutions`/`UnknownResolution`/
/// `Unresolvable`) raised there precedes any write. A rejection raised by a
/// commit itself (an OCC pre-image that no longer holds -> `StaleResolutions`;
/// `Forbidden`; `Internal`) leaves every instance committed before it in
/// place, their `Event`s already broadcast. No per-instance ledger rides the
/// error: the fresh outcome a `StaleResolutions` carries is recomputed from
/// live documents, so an instance committed before the failure reads as
/// `Applied` (in sync, nothing left to write) and the remainder carry their
/// current conflicts. Re-sending the intent commits what remains.
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::MergeErrorKind;
///
/// let json = serde_json::to_value(MergeErrorKind::Internal).unwrap();
/// assert_eq!(json, serde_json::json!("internal"));
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(rename_all = "snake_case")]
pub enum MergeErrorKind {
    /// The named child/template does not exist (or is not part of this world).
    NotFound,
    /// The named child carries no `source` — it is not a stamped instance.
    NotAnInstance,
    /// The requester fails the intent's owner-or-GM gate, or lacks a capability the
    /// computed merge write requires.
    Forbidden,
    /// An instance's stored merge base does not parse as a `MergeBase` snapshot.
    /// Fail-closed (`merge::MergeError::CorruptBase`): nothing was written and the
    /// instance needs human attention.
    CorruptBase,
    /// The documents moved between the conflict report and the resolution call: a
    /// submitted path is no longer a CURRENT conflict path, or the commit's OCC
    /// pre-image no longer held. Carries the fresh outcome.
    StaleResolutions(MergeOutcome),
    /// The request submitted a resolution that can never name a merge conflict — a
    /// path outside the mergeable bands (`/name`, `/engine`, `/system`,
    /// `/embedded`), or, for push, an instance id that is not a visible push target.
    /// Carries the fresh outcome, same as `StaleResolutions`.
    UnknownResolution(MergeOutcome),
    /// A submitted path IS a current conflict, but taking the template's side
    /// there cannot be applied to the current merged shape — the
    /// ancestor/descendant conflict shape, where the instance replaced a
    /// container with a scalar the template edited inside, so the template's
    /// leaf has nowhere to land. Nothing was written. Carries the fresh outcome
    /// (the same conflict set) so the user can choose the instance's side
    /// instead.
    Unresolvable(MergeOutcome),
    /// Unexpected server-side failure (details logged, never echoed).
    Internal,
}

/// Server -> client frames.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::ServerMsg;
///
/// // Internally tagged on `type`, matching the TS client's discriminated union.
/// let json = serde_json::to_value(ServerMsg::Ping).unwrap();
/// assert_eq!(json, serde_json::json!({ "type": "ping" }));
/// ```
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerMsg {
    /// Sent right after a successful join. Carries the world's default capability
    /// grants, the connecting user's world role, and the declarative capability
    /// requirements so the client can replicate access resolution for advisory
    /// UI gating (the server remains authoritative).
    Welcome {
        /// The joined world.
        world: Uuid,
        /// The world's latest committed seq at join time.
        current_seq: i64,
        /// Server wall-clock at send, Unix epoch milliseconds.
        server_time: i64,
        /// The running server's semver (`CARGO_PKG_VERSION`). The client's
        /// load-time engine-compat gate checks each external module's
        /// `engines.shadowcat` range against this; delivered here (authenticated,
        /// per-session) rather than on public `/api/config` to avoid disclosing
        /// the exact build to unauthenticated callers.
        server_version: String,
        /// The world's default per-document capability grants.
        world_default_grants: crate::data::document::CapabilityGrants,
        /// The connecting user's role in this world.
        user_role: crate::data::document::WorldRole,
        /// Declarative path-prefix capability requirements (advisory mirror).
        capability_requirements: Vec<crate::data::document::CapabilityRequirement>,
        /// The world's UI contract declarations, so the client can validate its
        /// loaded module set against the world's declared topology.
        contract_declarations: Vec<crate::data::document::ContractDeclaration>,
        /// The world's structural schema declarations, so the client
        /// can mirror expectations. Informational/parity only — the client Zod
        /// gate validates client-side; this is NOT a client enforcement gate.
        schema_declarations: Vec<crate::data::document::SchemaDeclaration>,
        /// The connecting user's own world-level capabilities — the `core:create` policy
        /// `apply_intent` consults through `WorldCapDefaults::role_has` — projected for their
        /// role via `project_role_caps_for`. Advisory mirror; the server remains authoritative.
        role_capabilities: crate::data::document::RoleCapabilities,
        /// The members with at least one live connection in this world at send time, read from
        /// the same `Room::presence_online` state the `Presence` frames' transitions maintain.
        /// Includes the receiving user (their own connection is counted before this frame is
        /// built). Sent to every member, the audience the member roster already reaches.
        online_users: Vec<Uuid>,
    },
    /// A sequenced broadcast carrying the authoritative command. `intent_id` is
    /// the id of the intent that caused the command, sent only to the command's
    /// author (live and on replay) so the author's client confirms exactly that
    /// prediction. It is `None` for every other recipient and for a write no
    /// client intent caused (chat, moves, combat, audio).
    Event {
        /// The committed, per-recipient-filtered command.
        command: Command,
        /// The causing intent's id for the command's author; `None` otherwise.
        intent_id: Option<Uuid>,
    },
    /// An `Intent` the write path refused, addressed to its originator only.
    Reject {
        /// The refused intent's correlation token.
        intent_id: Uuid,
        /// Why it was refused.
        reason: RejectReason,
        /// Player/GM-presentable detail text — populated for `DataError::OpFailed`/`Validator`
        /// refusals (≤ 512 bytes, control characters stripped at the source that produced the
        /// text — `sandbox::runtime::run_validator` for a validator refusal). Rendered by the
        /// client as a TEXT NODE only, never HTML.
        #[serde(default)]
        detail: Option<String>,
    },
    /// Opens a resync replay range.
    ResyncBegin {
        /// First seq delivered in the replay (inclusive). At least the client's
        /// requested `from_seq`; higher when the server raised it to the user's
        /// resync floor, in which case the replay leaves a gap the client must
        /// close by reloading current state.
        from_seq: i64,
    },
    /// Closes a resync replay range; live delivery resumes after this.
    ResyncEnd {
        /// The authoritative seq after replay; live delivery resumes here.
        current_seq: i64,
    },
    /// Time calibration reply: echoes the client send time, adds the server time.
    TimePong {
        /// Echo of the ping's client send time.
        client_t0: i64,
        /// Server wall-clock at reply, Unix epoch milliseconds.
        server_t: i64,
    },
    /// Heartbeat.
    Ping,
    /// A non-fatal or fatal error, by code.
    Error {
        /// Machine-actionable category.
        code: WsErrorCode,
        /// Player-presentable text (never internal details).
        message: String,
    },
    /// Eviction notice: the recipient's world is being deleted, their
    /// account is being deleted or signed out everywhere, or their membership or
    /// role in this world changed. `user: None` addresses every connection in the
    /// room (world deletion); `Some(id)` addresses only that user's connections
    /// (account eviction goes to every room, a membership or role change to that
    /// world's room only; non-targets skip it silently). The egress loop delivers
    /// this frame, sends a protocol Close, and terminates the connection; the
    /// client does not reconnect that connection on its own. `reason` is set only for a
    /// membership or role change in this world; every other cause leaves it absent. A client
    /// that receives `role_changed` opens a new session, which the server seats with the new
    /// role; for `removed` and for no reason it leaves the world.
    Evicted {
        /// `None` = every connection in the room; `Some(id)` = that user only.
        user: Option<Uuid>,
        /// Why a member's connection ended, when the client should say so.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        reason: Option<EvictionReason>,
    },
    /// Results for the `Search` with this `request_id`. Documents are already
    /// filtered for the recipient.
    SearchResult {
        /// The originating search's correlation token.
        request_id: Uuid,
        /// Per-recipient-filtered hits, rank order.
        hits: Vec<SearchHit>,
    },
    /// The `Search` with this `request_id` failed.
    SearchError {
        /// The failed search's correlation token.
        request_id: Uuid,
        /// Player-presentable failure text.
        message: String,
    },
    /// A live subscription's refreshed top-N (full replace). Documents are
    /// already filtered for the recipient.
    SearchUpdate {
        /// The live subscription's correlation token.
        request_id: Uuid,
        /// The refreshed, per-recipient-filtered top-N (full replace).
        hits: Vec<SearchHit>,
    },
    /// A derived-state push: coalesced, per recipient, ordered after the
    /// document events it reflects via `computed_at_seq`. `payload` is opaque to
    /// the transport (#6).
    SceneDerived {
        /// The subscription's correlation token.
        request_id: Uuid,
        /// The channel this push belongs to.
        channel: String,
        /// The document seq this state was computed at (orders vs events).
        computed_at_seq: i64,
        /// Channel-defined derived state; opaque to the transport.
        #[ts(type = "unknown")]
        payload: serde_json::Value,
    },
    /// A derived subscription failed (e.g. unknown channel).
    SceneError {
        /// The failed subscription's correlation token.
        request_id: Uuid,
        /// Player-presentable failure text.
        message: String,
    },
    /// Out-of-band asset mutation notice. Carries no seq and is never buffered
    /// or resynced; holders re-resolve against the record's `version`.
    AssetChanged {
        /// The mutated asset's id.
        uuid: Uuid,
        /// What happened to it.
        op: AssetOp,
        /// The asset's authoritative version at the time of the mutation: the
        /// bumped version for `Replaced` (the value a receiver's cache-bust
        /// key must converge to), the version the row held immediately
        /// before removal for `Deleted`, `1` for `Created`, and the
        /// unchanged current version for `Moved` and for `Measured` — a real
        /// ordering token in every case, letting a receiver compare it against any listing
        /// snapshot straddling the mutation.
        version: i64,
    },
    /// A relayed location ping: the sender's transient marker at scene coords.
    /// Out-of-band (no seq, never buffered/resynced), mirroring `AssetChanged`.
    ScenePing {
        /// Scene the ping landed on.
        scene: Uuid,
        /// Scene-coordinate x.
        x: f64,
        /// Scene-coordinate y.
        y: f64,
        /// Who pinged (senders receive their own echo).
        user: Uuid,
    },
    /// A GM changed this world's enabled-module set (`http::module_routes::set_world_enabled_modules`
    /// succeeded). Tells every connection to re-run its own module reconcile, the same
    /// per-module-contained load/unload pass the saving GM's client runs directly after a
    /// save. Out-of-band (no seq, never buffered/resynced), mirroring `ScenePing`. Carries no
    /// payload: each client re-fetches the enabled set itself, and "the set changed" is already
    /// visible to every world member through the membership-gated enabled-modules route.
    ModulesChanged,
    /// A member's live-connection count in this world crossed 0->1 or 1->0
    /// (`Room::presence_connect`/`presence_disconnect`). Out-of-band (no seq, never
    /// buffered/resynced), mirroring `ScenePing`, and delivered to every connection in the room:
    /// the audience the member roster in `Welcome` already reaches, and online status is no more
    /// sensitive than membership. Transitions only: the snapshot a late joiner needs rides on
    /// `Welcome::online_users`.
    Presence {
        /// The member whose presence changed.
        user: Uuid,
        /// `true` when the member's first connection opened, `false` when the last one closed.
        online: bool,
    },
    /// A member's roster row: sent when they change their account profile (colour, pronouns or
    /// avatar) and when they are seated in a world (`RoomRegistry::announce_member_seated`).
    /// Out-of-band (no seq, never buffered/resynced), mirroring `Presence`, and delivered to
    /// every connection in each world the member is seated in (for a seating, the one world):
    /// the audience `http::routes::list_members` already reaches with the same fields. It
    /// carries the roster's own projection, so a client applies it exactly as it applies a
    /// roster read: it adds a member the client has not listed and updates one it has. A client
    /// fetches avatar bytes from the avatar route, never from this frame.
    MemberProfile {
        /// The member the row describes.
        user: Uuid,
        /// The member's username, the name the roster and chat show.
        username: String,
        /// Colour accent as `#rrggbb`, or `None` when unset.
        colour: Option<String>,
        /// Pronouns text, or `None` when unset.
        pronouns: Option<String>,
        /// Whether the member has an avatar.
        has_avatar: bool,
    },
    /// A relayed emote: the sender's transient glyph over a token. Out-of-band
    /// (no seq, never buffered/resynced), mirroring `ScenePing`.
    Emote {
        /// Scene the token stands on.
        scene: Uuid,
        /// Token the emote plays over.
        token: Uuid,
        /// Who emoted (senders receive their own echo).
        user: Uuid,
        /// The emote glyph(s).
        emote: String,
    },
    /// A relayed shared ruler: one user's live measured route preview. Out-of-band (no seq, never
    /// buffered/resynced), mirroring `ScenePing`. Delivered unclipped to every
    /// connection in the room, including every connection of the sender's own user; the
    /// originating client recognizes its own frame by `origin`.
    Ruler {
        /// The measuring user (server-stamped, never client-asserted).
        from: Uuid,
        /// Scene the ruler is measured on.
        scene: Uuid,
        /// The route preview's vertices in scene coordinates, start through goal; empty exactly
        /// when `active` is `false`.
        points: Vec<(f64, f64)>,
        /// `false` ends `from`'s ruler for this recipient (`points` is then empty).
        active: bool,
        /// The sending connection's opaque token, relayed unchanged from
        /// `ClientMsg::RulerUpdate::origin`. Not server-verified: a forged value can only make
        /// the client holding that token hide the forger's own ruler.
        origin: String,
    },
    /// A GM's `ResetExploredFog` intent took effect: `scene::explored::ExploredSet` rows for
    /// `scene` (scoped to `user`/`level` exactly as the request was) were deleted. Out-of-band
    /// (no seq, never buffered/resynced), mirroring `ScenePing` — carries only IDs already
    /// known to every room member, no geometry, no explored-cell contents. `egress_loop` arms
    /// this connection's own debounced scene-channel re-eval on receipt (mirroring
    /// `AudioListenAs`'s leading-edge arm) so the affected connection's next `"vision"` push
    /// reflects the cleared rows; delivered to every connection in the room, including the
    /// resetting GM's own, so their client sees the reset too.
    ExploredFogReset {
        /// The scene whose explored memory was reset.
        scene: Uuid,
        /// The user the reset was scoped to, or `None` for every user.
        user: Option<Uuid>,
        /// The level the reset was scoped to, or `None` for every level.
        level: Option<String>,
    },
    /// A region-triggered floating overlay over a token — the server-authored twin of `Emote`,
    /// with its own length bound at INGRESS (`chat::MAX_MESSAGE_CHARS`, the SAME bound
    /// `ChatNotice` uses — never `Emote`'s 16-byte player bound, and never a tighter
    /// server-side cap of its own: `TriggerEffect::ScrollingText`'s own doc explains why). The
    /// CLIENT independently display-truncates a long text to a much shorter limit
    /// (`@shadowcat/render`'s `MAX_OVERLAY_DISPLAY_CHARS`) — the server accepts more than the
    /// overlay ever shows. Out-of-band (no seq, never buffered/resynced). `gm_only` is decided
    /// at fire time (`ws::room::Room::apply_region_trigger_effects`) from the firing region's
    /// `/engine` visibility: `egress_loop` drops the frame for a non-GM connection when set,
    /// mirroring a forced-`GmOnly` `ChatNotice`'s own audience restriction.
    ScrollingText {
        /// Scene the token stands on.
        scene: Uuid,
        /// Token the overlay plays over.
        token: Uuid,
        /// The overlay text.
        text: String,
        /// True when the firing region is not visible to every world member — the frame is
        /// delivered only to GM connections.
        gm_only: bool,
    },
    /// The route for the `Pathfind` with this `request_id`: ordered cell-center scene points
    /// (incl. start + goal) and the total cost in cells (client multiplies `grid.distance.perCell`).
    /// `arrested` is true when an arrest region truncated the route before the requested goal,
    /// `truncated` when the mover's movement budget did — the player-facing route never silently
    /// ends short without telling the client why.
    PathResult {
        /// The originating pathfind's correlation token.
        request_id: Uuid,
        /// Ordered cell-center scene points, start through goal inclusive.
        path: Vec<(f64, f64)>,
        /// Total route cost in cells (multiply by `grid.distance.perCell`).
        cost: f64,
        /// True when an arrest region truncated the route short of the goal.
        arrested: bool,
        /// True when the mover's movement budget truncated the route short of
        /// the goal (Hard enforcement; reaches only the requester's own preview).
        truncated: bool,
        /// The named token's remaining movement budget in cells, present iff the requester can
        /// READ the combat's combatant for that token (`BudgetGate::enforced`) — regardless of
        /// enforcement mode, so a GM or a `Warn`/`None` mover still sees the number. `None` when
        /// the token names no combatant, the caller cannot read it, or no combat is running.
        budget_cells: Option<f64>,
    },
    /// The `Pathfind` with this `request_id` failed (unreachable / invalid request / search exceeded).
    PathError {
        /// The failed pathfind's correlation token.
        request_id: Uuid,
        /// Player-presentable failure text (`PathErrorReason::message`).
        message: String,
        /// The typed failure a client chooses its notice from.
        reason: PathErrorReason,
    },
    /// A `MoveRequest` was rejected (token already moving, caller not owner, malformed path, etc.).
    /// Addressed to the originating connection only; never broadcast.
    MoveError {
        /// The refused move's correlation token.
        request_id: Uuid,
        /// Player-presentable failure text.
        message: String,
        /// `Some(RejectReason::Paused)` when the session pause refused the move; `None` for every
        /// other refusal, whose wording stays uniform.
        #[serde(default)]
        reason: Option<RejectReason>,
    },
    /// A `SendMessage`/`EditMessage`/`DeleteMessage` was rejected. One shared
    /// variant covers all three chat ops: they share a single error enum
    /// (`chat::SendMessageError`) and its player-presentable `Display`; the
    /// failed op is implicit in which request `request_id` belongs to.
    /// Addressed to the originating connection only; never broadcast. `message`
    /// is `SendMessageError`'s `Display` text — authorization/existence/internal
    /// classes are already collapsed to a generic string there (no leak).
    ChatError {
        /// The refused chat op's correlation token.
        request_id: Uuid,
        /// `SendMessageError`'s player-presentable `Display` text.
        message: String,
    },
    /// A combat intent (`CombatStart`/`CombatPause`/`CombatEnd`/`CombatAdvance`/`CombatRewind`/
    /// `CombatAdvanceRound`/`CombatRewindRound`/`CombatRoll`/`CombatResource`/`CombatSort`) was
    /// rejected. One wording for every refusal —
    /// never distinguishes hidden from absent from not-yours. Addressed to the originating
    /// connection only; never broadcast. Success is confirmed by a correlated `CombatResult`.
    CombatError {
        /// The refused combat intent's correlation token.
        request_id: Uuid,
        /// Player-presentable failure text.
        message: String,
        /// `Some(RejectReason::Paused)` when the session pause refused the intent; `None` for
        /// every other refusal, whose wording stays uniform.
        #[serde(default)]
        reason: Option<RejectReason>,
    },
    /// A combat intent was accepted and committed as the sequenced `Event` at `seq`. Addressed to
    /// the originating connection only; never broadcast. The broadcast `Event` remains the state
    /// notification — this frame only correlates it, and may arrive before OR after that `Event`
    /// (`egress_loop` is `biased;` on this connection's own reply channel, ahead of the room
    /// broadcast channel).
    CombatResult {
        /// The confirmed combat intent's correlation token.
        request_id: Uuid,
        /// The committed command's sequence number — matches the broadcast `Event`'s `seq`.
        seq: i64,
    },
    /// A `ToggleDoor` request was rejected. Addressed to the originating connection only;
    /// never broadcast. For a non-GM caller `message` is ONE uniform wording ("door
    /// rejected") across every refusal reason — a distinguishable wording would disclose
    /// whether the wall exists, is near, is visible, or is locked to a caller with no right
    /// to learn any of it (mirroring `CombatError`'s own uniform-wording discipline); a GM
    /// caller may receive a variant-specific diagnostic instead. Success is confirmed by the
    /// broadcast `Event` echo of the wall's Update.
    DoorToggleError {
        /// The refused toggle's correlation token.
        request_id: Uuid,
        /// Player-presentable failure text (role-conditioned — see the variant doc).
        message: String,
    },
    /// A `PlaceEffect` request was rejected. Addressed to the originating connection only; never
    /// broadcast. For a non-GM caller `message` is ONE uniform wording ("placement rejected")
    /// across every refusal reason, so a refusal never discloses whether a module, declaration,
    /// scene or token exists; a GM caller may receive a variant-specific diagnostic. Success is
    /// confirmed by the broadcast `Event` of the region Create.
    PlaceEffectError {
        /// The refused request's correlation token.
        request_id: Uuid,
        /// Player-presentable failure text (role-conditioned, see the variant doc).
        message: String,
    },
    /// A portal region fired a `TriggerEffect::PortalChoice` for `token`: the destinations the
    /// answerer may pick from. Out-of-band (no seq, never buffered or resynced) and ADDRESSED:
    /// `egress_loop` delivers it only to a GM connection and, when `gm_only` is false, to the
    /// connection of `owner` (`ws::conn::portal_offer_admitted`). `gm_only` is set when the
    /// firing region is not visible to every world member, so a secret portal never reveals
    /// itself to a player. A new offer for a token replaces its previous one.
    PortalOffer {
        /// Identifies the offer in `ClientMsg::ChoosePortal`.
        offer_id: Uuid,
        /// The scene the token stands on.
        scene: Uuid,
        /// The token that may take a portal.
        token: Uuid,
        /// The GM-authored heading, if any.
        prompt: Option<String>,
        /// The destinations in display order.
        options: Vec<PortalOfferOption>,
        /// True when only GM connections receive the frame.
        gm_only: bool,
        /// The token's effective owner, the one non-GM recipient of a public offer; `None` for
        /// a token with no owner.
        owner: Option<Uuid>,
    },
    /// A `ChoosePortal` or `OpenPortal` was refused. Addressed to the originating connection
    /// only; never broadcast. For a non-GM caller `message` is ONE uniform wording across every
    /// refusal reason, so a distinguishable wording cannot disclose whether an offer, a token
    /// or a portal exists (`DoorToggleError`'s own discipline); a GM caller may receive a
    /// variant-specific diagnostic. `reason` is `Some(RejectReason::Paused)` when the session
    /// pause refused the answer.
    PortalChoiceError {
        /// The refused request's correlation token.
        request_id: Uuid,
        /// Player-presentable failure text (role-conditioned — see the variant doc).
        message: String,
        /// `Some(RejectReason::Paused)` when the session pause refused the answer; `None` for
        /// every other refusal, whose wording stays uniform.
        #[serde(default)]
        reason: Option<RejectReason>,
    },
    /// Broadcast to the scene, then clipped per recipient at egress: the mover receives the full
    /// trajectory, `mover_vision` and `mover_light`; observers receive only the position samples
    /// their own vision admits, with `mover_vision` nulled and `mover_light` reduced to the
    /// samples whose light reaches them. A recipient reached by the glow alone gets a GLOW-ONLY
    /// frame — `samples` empty, `mover_light` present, `stop`/`duration_ms` at the last admitted
    /// light sample — and a recipient reached by neither receives nothing.
    MoveStream {
        /// Correlates with the originating `MoveRequest`.
        request_id: Uuid,
        /// The token being moved.
        token_id: Uuid,
        /// The user who owns the move (mover's user id).
        mover: Uuid,
        /// The scene in which the move occurs.
        scene: Uuid,
        /// Authoritative server wall-clock time (ms) at which the animation starts.
        /// INVARIANT: must be set before send so all clients sync to the same origin.
        start_server_ms: f64,
        /// Total wall-clock animation budget in milliseconds.
        duration_ms: f64,
        /// Final resting position (scene coords) after the move completes.
        stop: [f64; 2],
        /// Ordered position samples along the route (t=0 is start, t=duration_ms is stop).
        /// INVARIANT: at least one of `samples`/`mover_light` is non-empty — the frame as
        /// broadcast always carries samples (the first at t_ms == 0.0, the starting
        /// cell-center); a per-recipient clip may empty them and keep only the admitted light
        /// (the glow-only frame), or suppress the frame outright when both would be empty.
        samples: Vec<PosSample>,
        /// Per-sample vision polygons for the mover only. `None` for observers, who receive
        /// server-clipped position samples and render against their existing authoritative fog;
        /// the client computes no vision. Sending mover vision to observers would leak geometry.
        mover_vision: Option<Vec<VisionSample>>,
        /// Per-sample carried-light timeline (`LightSample`): the mover's enabled emission
        /// raycast at each sample position, computed only in an environment-lit scene. Full
        /// for the mover and a plain GM; every other recipient keeps only the samples whose
        /// dim-reach disc intersects their own vision at that instant (the same per-instant
        /// vision the position clip reads), and receives `None` when no sample does.
        mover_light: Option<Vec<LightSample>>,
        /// Total terrain-weighted movement cost accumulated over the executed move. The
        /// movement-budget gate (`move_exec::MoveGateInputs::budget`) consumes this quantity; it
        /// equals the route preview's cost (`PathResult.cost`) for the same route.
        /// `Some(cost)` for the mover and a GM (trusted, full information); `None` for a
        /// clipped observer, mirroring `mover_vision`'s null-for-observers treatment — the
        /// authoritative cost may reflect secret-region (`gm_only`) terrain the observer's
        /// clipped `samples` don't show, and disclosing it would let an observer detect hidden
        /// terrain by comparing the visible portion of the move against the reported total.
        cost: Option<f64>,
        /// `true` when the move stopped before the requested goal — wall, mask,
        /// region-impassable, or region-arrest. The authoritative answer: a client cannot
        /// derive it from `stop` alone, because a region-arrest on the FINAL step ends the
        /// move AT the goal coordinate and so is indistinguishable from an untruncated move
        /// by geometry.
        /// `Some(flag)` for the mover and a GM (trusted, full information); `None` for a
        /// clipped observer, on the same grounds as `cost` — the observer's `samples` and
        /// `stop` are already clipped to what they witnessed, so a truthful `truncated` would
        /// disclose whether anything blocked the token BEYOND their vision, revealing the
        /// presence of a wall or a `gm_only` region they cannot see.
        truncated: Option<bool>,
    },
    /// The outcome of a `MergePull`/`MergePush`/`MergeRevert` with this `request_id`.
    /// Addressed to the originating connection only; never broadcast — a merge that
    /// committed additionally arrives as the ordinary broadcast `Event` echo.
    MergeResult {
        /// The originating intent's correlation token.
        request_id: Uuid,
        /// What the merge did (or, for a conflicted first call, would need resolved).
        outcome: MergeOutcome,
    },
    /// A `MergePull`/`MergePush`/`MergeRevert` with this `request_id` was rejected.
    /// Addressed to the originating connection only; never broadcast.
    MergeError {
        /// The refused intent's correlation token.
        request_id: Uuid,
        /// Why it was refused.
        reason: MergeErrorKind,
    },
    /// An `AudioTransport` op was refused (not GM, unknown id, over cap, invalid gain, etc.).
    /// Addressed to the originating connection only, except the server's own notice that
    /// background sounds did not fit under the cap, which every GM connection receives. Carries no `request_id`
    /// — `ClientMsg::AudioTransport` itself carries none, since transport ops are
    /// fire-and-forget on the wire (success is the broadcast `Event` echo).
    AudioError {
        /// Player-presentable failure text (`audio::state::AudioError`'s `Display`, or
        /// "forbidden" for the not-GM case).
        reason: String,
    },
    /// A relayed VFX one-shot: the sender's transient effect at scene coords. Out-of-band (no
    /// seq, never buffered/resynced), mirroring `ScenePing`/`Emote`. `id` is a fresh id per
    /// broadcast, letting the `VfxView` render layer key/evict this exact playback (`oneshot:<id>`)
    /// independent of any document id.
    Vfx {
        /// Scene the effect plays on.
        scene: Uuid,
        /// Who fired it (senders receive their own echo).
        user: Uuid,
        /// The spritesheet or animated-source asset id.
        asset: String,
        /// Scene-coordinate x.
        x: f64,
        /// Scene-coordinate y.
        y: f64,
        /// Uniform scale multiplier; `None` = the asset's native scale (1).
        scale: Option<f64>,
        /// Rotation in degrees; `None` = unrotated.
        rotation: Option<f64>,
        /// Playback duration cap in ms; `None` = one loop of the asset.
        duration_ms: Option<u32>,
        /// Paired sound asset id; carried verbatim (playback wiring is a later integration).
        sound: Option<String>,
        /// Elevation the effect plays at.
        elevation: Option<f64>,
        /// Fresh per-broadcast id — the render layer's one-shot node key (`oneshot:<id>`).
        id: Uuid,
    },
    /// A relayed "the GM is presenting this note" focus signal. Out-of-band (no seq, never
    /// buffered, resynced or logged), mirroring `Vfx`; carries no note content, so a recipient
    /// who cannot read the note fails closed when its client tries to open the sheet.
    PresentNote {
        /// The `note` document being presented.
        note_id: Uuid,
        /// The GM who presented it (server-stamped).
        presented_by: Uuid,
    },
}

impl ServerMsg {
    /// seq of an `Event` frame, else `None`. Only `Event`s are buffered/resynced.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::ws::protocol::ServerMsg;
    ///
    /// // Out-of-band frames carry no seq — egress skips gap/resync logic for them.
    /// assert_eq!(ServerMsg::Ping.event_seq(), None);
    /// ```
    pub fn event_seq(&self) -> Option<i64> {
        match self {
            ServerMsg::Event { command, .. } => Some(command.seq),
            _ => None,
        }
    }

    /// server-stamped ts of an `Event` frame, else `None`.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::ws::protocol::ServerMsg;
    ///
    /// assert_eq!(ServerMsg::Ping.event_ts(), None);
    /// ```
    pub fn event_ts(&self) -> Option<i64> {
        match self {
            ServerMsg::Event { command, .. } => Some(command.ts),
            _ => None,
        }
    }
}

#[cfg(test)]
mod protocol_tests;
