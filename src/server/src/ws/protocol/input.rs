//! The input types of the client messages: one per `ClientMsg` kind that has fields, with the
//! eight combat requests that name only a combat sharing `CombatInput`. A named type is what a
//! JSON Schema and a TypeScript type can be generated from; the frame on the wire is the enum's
//! `type` tag beside these fields.

use std::collections::BTreeMap;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;
use uuid::Uuid;

use super::{AudioOp, CombatRollEntry, ResourceOp};
use crate::chat::{ActorOwnerRef, Audience, WireRecalcOp};
use crate::data::command::Operation;
use crate::data::engine::{DoorState, RegionShape};

/// Default `DrawTableInput::count` when the field is omitted on the wire.
fn default_draw_count() -> u32 {
    1
}

/// The fields of `ClientMsg::Hello`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct HelloInput {
    /// The world to join.
    pub world: Uuid,
    /// Highest seq the client has applied; `None` = cold start (full sync).
    pub last_seq: Option<i64>,
}

/// The fields of `ClientMsg::Intent`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct IntentInput {
    /// Client-chosen correlation token echoed on `Event`/`Reject`.
    pub intent_id: Uuid,
    /// The proposed operations, applied all-or-nothing.
    pub ops: Vec<Operation>,
}

/// The fields of `ClientMsg::ResyncRequest`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct ResyncRequestInput {
    /// The first seq to replay, INCLUSIVE — the next seq the client has
    /// not yet applied (both resync tiers deliver `seq >= from_seq`).
    pub from_seq: i64,
}

/// The fields of `ClientMsg::TimePing`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct TimePingInput {
    /// Client send timestamp, echoed back in `TimePong`.
    pub client_t0: i64,
}

/// The fields of `ClientMsg::Search`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct SearchInput {
    /// Correlation token for the result/update/error frames.
    pub request_id: Uuid,
    /// Raw query text (sanitized server-side into an FTS MATCH).
    pub query: String,
    /// Maximum hits.
    pub limit: u32,
    /// Narrows the ranked candidates to the listed doc_types; empty (the
    /// default when a client omits the field) = every type. Refused with
    /// `SearchError` above `data::search::MAX_SEARCH_DOC_TYPES` entries.
    #[serde(default)]
    pub doc_types: Vec<String>,
}

/// The fields of `ClientMsg::Unsubscribe`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct UnsubscribeInput {
    /// The live search to cancel.
    pub request_id: Uuid,
}

/// The fields of `ClientMsg::SceneSubscribe`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct SceneSubscribeInput {
    /// Correlation token for the derived pushes/errors.
    pub request_id: Uuid,
    /// Channel name (e.g. "vision").
    pub channel: String,
    /// GM-only see-as-player target; `None` = the connection's own view.
    #[serde(default)]
    #[ts(optional)]
    pub as_user: Option<Uuid>,
    /// The level to scope explored-fog accumulation/emission to (`None` ⇒ implicit ground,
    /// `""` on the wire's internal representation — see `enrich_vision_explored`).
    /// Consulted only for the `"vision"` channel; ignored by every other channel.
    #[serde(default)]
    #[ts(optional)]
    pub level: Option<String>,
}

/// The fields of `ClientMsg::SceneUnsubscribe`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct SceneUnsubscribeInput {
    /// The derived subscription to cancel.
    pub request_id: Uuid,
}

/// The fields of `ClientMsg::ScenePing`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct ScenePingInput {
    /// Scene the ping lands on (must grant the sender READ).
    pub scene: Uuid,
    /// Scene-coordinate x.
    pub x: f64,
    /// Scene-coordinate y.
    pub y: f64,
}

/// The fields of `ClientMsg::Emote`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct EmoteInput {
    /// Scene the token stands on.
    pub scene: Uuid,
    /// Token the emote plays over (must be effectively owned by the sender).
    pub token: Uuid,
    /// The emote glyph(s); 1..=16 bytes.
    pub emote: String,
}

/// The fields of `ClientMsg::RulerUpdate`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct RulerUpdateInput {
    /// Scene the ruler is measured on (must grant the sender READ).
    pub scene: Uuid,
    /// The route preview's vertices in scene coordinates, start through goal; a list longer
    /// than `ws::ruler::MAX_RULER_POINTS` fails to deserialize.
    #[serde(deserialize_with = "crate::ws::ruler::deserialize_points")]
    #[schemars(with = "Vec<[f64; 2]>")]
    pub points: Vec<(f64, f64)>,
    /// `false` ends the sender's ruler; an absent value reads as `false`.
    #[serde(default)]
    pub active: bool,
    /// Opaque token naming the sending connection, relayed unchanged on `ServerMsg::Ruler`
    /// so the originating client can recognize its own frame; an absent value reads as
    /// empty, which no client treats as its own.
    #[serde(default)]
    pub origin: String,
}

/// The fields of `ClientMsg::ResetExploredFog`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct ResetExploredFogInput {
    /// The scene whose explored memory is reset.
    pub scene: Uuid,
    /// Limit the reset to one user's memory; `None` clears every user's.
    #[serde(default)]
    #[ts(optional)]
    pub user: Option<Uuid>,
    /// Limit the reset to one level (`scene::elevation::level_of`'s id); `None` clears
    /// every level.
    #[serde(default)]
    #[ts(optional)]
    pub level: Option<String>,
}

/// The fields of `ClientMsg::Pathfind`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct PathfindInput {
    /// Correlation token for `PathResult`/`PathError`.
    pub request_id: Uuid,
    /// Scene to route on.
    pub scene: Uuid,
    /// Route origin, scene coords.
    pub start: (f64, f64),
    /// Intermediate points; the LAST element is the goal, scene coords.
    pub waypoints: Vec<(f64, f64)>,
    /// Mover radius in grid units, on `scene::footprint::resolve_footprint_cells`'s
    /// convention (a hex scene's radius is the circumscribing radius of the authored hex
    /// count, never a square approximation). IGNORED when `token` is named.
    pub footprint_radius: f64,
    /// The token the route is for; authorized server-side and the source
    /// of the authoritative footprint (see the variant doc).
    #[serde(default)]
    #[ts(optional)]
    pub token: Option<Uuid>,
}

/// The fields of `ClientMsg::MoveRequest`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct MoveRequestInput {
    /// Correlation token for `MoveError` (success echoes via `MoveStream`).
    pub request_id: Uuid,
    /// Scene the tokens move on.
    pub scene: Uuid,
    /// The tokens to move, each named once: at least one, at most as many as the operations of one
    /// intent of a GM (`MAX_INTENT_OPS_GM`). They are one change.
    pub moves: Vec<TokenMove>,
}

/// The way one token of a `ClientMsg::MoveRequest` goes.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct TokenMove {
    /// The token to move (must be effectively owned by the requester).
    pub token_id: Uuid,
    /// Ordered cell-center scene points: start … goal (inclusive). Type is `[f64; 2]` not a
    /// tuple so the TS binding emits `[number, number][]` (array literal, not tuple object).
    pub path: Vec<[f64; 2]>,
}

/// The fields of `ClientMsg::SendMessage`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct SendMessageInput {
    /// Correlation token for a `ChatError` rejection.
    pub request_id: Uuid,
    /// Target channel id.
    pub channel: String,
    /// Raw message text (sanitized server-side).
    pub content: String,
    /// Optional in-character attribution (authz-checked server-side).
    #[serde(default)]
    pub actor_owner: Option<ActorOwnerRef>,
    /// Visibility policy (public / gm-only / whisper).
    #[serde(default)]
    pub audience: Audience,
    /// Opaque, module-owned payload stored verbatim as the message document's `system`
    /// band. The server never inspects its shape; it is bounded only by the structural
    /// size cap every document's `system` band gets, and it inherits the message's own
    /// audience-derived permissions. `None` stores `{}`.
    #[serde(default)]
    #[ts(optional, type = "unknown")]
    pub system: Option<serde_json::Value>,
}

/// The fields of `ClientMsg::EditMessage`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct EditMessageInput {
    /// Correlation token for a `ChatError` rejection.
    pub request_id: Uuid,
    /// The message to edit.
    pub message_id: Uuid,
    /// Replacement text (re-sanitized server-side).
    pub content: String,
}

/// The fields of `ClientMsg::DeleteMessage`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct DeleteMessageInput {
    /// Correlation token for a `ChatError` rejection.
    pub request_id: Uuid,
    /// The message to tombstone.
    pub message_id: Uuid,
}

/// The fields of `ClientMsg::RecalcRoll`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct RecalcRollInput {
    /// Correlation token for a `ChatError` rejection.
    pub request_id: Uuid,
    /// The message carrying the targeted roll.
    pub message_id: Uuid,
    /// The targeted roll's stable id (`Segment::RollEmbed::roll_id`).
    pub roll_id: Uuid,
    /// The targeted mutation(s) to apply.
    pub ops: Vec<WireRecalcOp>,
}

/// The fields of `ClientMsg::ReviseAudience`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct ReviseAudienceInput {
    /// Correlation token for a `ChatError` rejection.
    pub request_id: Uuid,
    /// The message whose audience changes.
    pub message_id: Uuid,
    /// The replacement readership (public / gm-only / whisper).
    pub audience: Audience,
}

/// The fields of `ClientMsg::DrawTable`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct DrawTableInput {
    /// Correlation token for a `ChatError` rejection.
    pub request_id: Uuid,
    /// The table to draw from.
    pub table_id: Uuid,
    /// Target channel id.
    pub channel: String,
    /// Number of top-level draws (`1..=tables::MAX_TOP_LEVEL_DRAWS`).
    #[serde(default = "default_draw_count")]
    pub count: u32,
    /// Optional in-character attribution (authz-checked server-side).
    #[serde(default)]
    pub actor_owner: Option<ActorOwnerRef>,
    /// Visibility policy (public / gm-only / whisper).
    #[serde(default)]
    pub audience: Audience,
}

/// The fields of `ClientMsg::PresentNote`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct PresentNoteInput {
    /// Correlation token for a `ChatError` rejection.
    pub request_id: Uuid,
    /// The `note` document to present.
    pub note_id: Uuid,
}

/// The fields of the combat requests that name a combat and nothing else.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct CombatInput {
    /// Correlation token for `CombatError`.
    pub request_id: Uuid,
    /// The combat.
    pub combat_id: Uuid,
}

/// The fields of `ClientMsg::CombatRoll`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct CombatRollInput {
    /// Correlation token for `CombatError`.
    pub request_id: Uuid,
    /// The combat.
    pub combat_id: Uuid,
    /// Chat channel the results post to (dice settings resolve per channel).
    pub channel: String,
    /// The rolls.
    pub rolls: Vec<CombatRollEntry>,
}

/// The fields of `ClientMsg::CombatResource`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct CombatResourceInput {
    /// Correlation token for `CombatError`.
    pub request_id: Uuid,
    /// The combat.
    pub combat_id: Uuid,
    /// Target combatant.
    pub combatant_id: Uuid,
    /// Registry key.
    pub resource: String,
    /// Delta or set.
    pub op: ResourceOp,
}

/// The fields of `ClientMsg::CombatSetTurn`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct CombatSetTurnInput {
    /// Correlation token for `CombatError`.
    pub request_id: Uuid,
    /// The combat.
    pub combat_id: Uuid,
    /// The combatant who takes the turn.
    pub combatant_id: Uuid,
}

/// The fields of `ClientMsg::CombatSetOrder`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct CombatSetOrderInput {
    /// Correlation token for `CombatError`.
    pub request_id: Uuid,
    /// The combat.
    pub combat_id: Uuid,
    /// Every combatant id of the present order, each once, in the new order.
    pub order: Vec<Uuid>,
}

/// The fields of `ClientMsg::MergePull`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct MergePullInput {
    /// Correlation token for `MergeResult`/`MergeError`.
    pub request_id: Uuid,
    /// The instance to merge the template into.
    pub child_id: Uuid,
    /// Second-call resolutions: the current conflict paths to take the template
    /// side of; every OTHER current conflict keeps the child side.
    #[serde(default)]
    #[ts(optional)]
    pub resolutions: Option<Vec<String>>,
}

/// The fields of `ClientMsg::MergePush`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct MergePushInput {
    /// Correlation token for `MergeResult`/`MergeError`.
    pub request_id: Uuid,
    /// The template to push.
    pub template_id: Uuid,
    /// Second-call resolutions, per instance: the current conflict paths to take
    /// the template side of.
    #[serde(default)]
    #[ts(optional)]
    pub resolutions: Option<BTreeMap<Uuid, Vec<String>>>,
}

/// The fields of `ClientMsg::MergeRevert`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct MergeRevertInput {
    /// Correlation token for `MergeResult`/`MergeError`.
    pub request_id: Uuid,
    /// The instance to reset.
    pub child_id: Uuid,
}

/// The fields of `ClientMsg::AudioTransport`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct AudioTransportInput {
    /// The transport operation to apply.
    pub op: AudioOp,
}

/// The fields of `ClientMsg::AudioListenAs`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct AudioListenAsInput {
    /// The token to listen as, or `None` to clear the override (falls back to
    /// `select_listener`'s owned-token rule).
    pub token: Option<Uuid>,
}

/// The fields of `ClientMsg::PlayVfx`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct PlayVfxInput {
    /// Scene the effect plays on (must grant the sender READ).
    pub scene: Uuid,
    /// The spritesheet or animated-source asset id.
    pub asset: String,
    /// Scene-coordinate x.
    pub x: f64,
    /// Scene-coordinate y.
    pub y: f64,
    /// Uniform scale multiplier; `None` = the asset's native scale (1).
    #[serde(default)]
    #[ts(optional)]
    pub scale: Option<f64>,
    /// Rotation in degrees; `None` = unrotated.
    #[serde(default)]
    #[ts(optional)]
    pub rotation: Option<f64>,
    /// Playback duration cap in ms; `None` = one loop of the asset.
    #[serde(default)]
    #[ts(optional)]
    pub duration_ms: Option<u32>,
    /// Paired sound asset id; carried through to `ServerMsg::Vfx` and played back through
    /// `AudioApi.playOneShot` by the relaying client.
    #[serde(default)]
    #[ts(optional)]
    pub sound: Option<String>,
    /// Elevation the effect plays at; the render layer filters by the viewed level.
    #[serde(default)]
    #[ts(optional)]
    pub elevation: Option<f64>,
}

/// The fields of `ClientMsg::ToggleDoor`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct ToggleDoorInput {
    /// Correlation token for `DoorToggleError`.
    pub request_id: Uuid,
    /// Scene the wall is expected to be on; checked against the wall's derived
    /// `parent_id`, never used to select anything.
    pub scene_id: Uuid,
    /// The wall whose door state flips.
    pub wall_id: Uuid,
    /// The target state. A non-GM may name `Closed`/`Open` only (never `Locked`, and a
    /// wall currently `Locked` refuses a non-GM in either direction); a GM may also
    /// set/clear `Locked`.
    pub to: DoorState,
}

/// The fields of `ClientMsg::PlaceEffect`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct PlaceEffectInput {
    /// Correlation token for `PlaceEffectError`.
    pub request_id: Uuid,
    /// The installed module's folder id that declares the placement.
    pub module: String,
    /// The `PlacementDecl::id` within that module.
    pub placement: String,
    /// The scene the region is created on.
    pub scene_id: Uuid,
    /// The area the sender chose, scene units.
    pub shape: RegionShape,
    /// The caster token, required when the declaration's `who` is `caster_owner`.
    #[serde(default)]
    #[ts(optional)]
    pub caster: Option<Uuid>,
}

/// The fields of `ClientMsg::ChoosePortal`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct ChoosePortalInput {
    /// Correlation token for `PortalChoiceError`.
    pub request_id: Uuid,
    /// The offer being answered (`ServerMsg::PortalOffer::offer_id`).
    pub offer_id: Uuid,
    /// The chosen option's `PortalOfferOption::index`, or `None` to decline.
    pub choice: Option<u32>,
}

/// The fields of `ClientMsg::UndoChange`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct UndoChangeInput {
    /// Correlation token for `UndoResult`/`UndoError`. The change the request writes carries it
    /// as its `intent_id`.
    pub request_id: Uuid,
    /// The number of the change to put back.
    #[ts(type = "number")]
    pub seq: i64,
    /// The id of the request that caused it.
    pub change: Uuid,
}

/// The fields of `ClientMsg::ChangeUndo` and `ClientMsg::ChangeRedo`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct ChangeStepInput {
    /// Correlation token for `UndoResult`/`UndoError`. The change the request writes carries it
    /// as its `intent_id`.
    pub request_id: Uuid,
}

/// The fields of `ClientMsg::OpenPortal`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct OpenPortalInput {
    /// Correlation token for `PortalChoiceError`.
    pub request_id: Uuid,
    /// The token that stands in the portal region.
    pub token: Uuid,
}

/// One tool a browser tab offers, as `ClientMsg::TabRegister` declares it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct TabToolDecl {
    /// The name a caller uses: lower-case letters, digits, `_` and `-`, at most 64. A module's
    /// tool is named `<module id>__<name>`.
    pub name: String,
    /// What the tool does, for the program that reads the tool list.
    pub description: String,
    /// The JSON Schema of the tool's input, of an object.
    #[ts(type = "unknown")]
    pub input: Value,
    /// Whether the tool changes or shows something.
    pub changes: bool,
}

/// The fields of `ClientMsg::TabRegister`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct TabRegisterInput {
    /// Every tool of the tab; the list takes the place of the one sent before.
    pub tools: Vec<TabToolDecl>,
    /// How long ago the tab last had focus, in ms: 0 while it has it. Absent when it never had
    /// it, which leaves what the server already knows. It keeps the tab a person looks at first
    /// in line when every tab registers anew after the connection comes back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub focused_ms_ago: Option<u64>,
}

/// Declares a `bool` that is always `value`, so that the two forms of `TabToolResult` can be told
/// apart by their `ok` field.
macro_rules! constant_bool {
    ($(#[$doc:meta])* $name:ident = $value:literal) => {
        $(#[$doc])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
        #[serde(try_from = "bool", into = "bool")]
        pub struct $name;

        impl TryFrom<bool> for $name {
            type Error = &'static str;

            fn try_from(value: bool) -> Result<Self, Self::Error> {
                match value {
                    $value => Ok(Self),
                    _ => Err("the other value of ok"),
                }
            }
        }

        impl From<$name> for bool {
            fn from(_: $name) -> bool {
                $value
            }
        }
    };
}

constant_bool!(
    /// The `ok` of a tool that did its work: `true`.
    Succeeded = true
);
constant_bool!(
    /// The `ok` of a tool that refused or failed: `false`.
    Failed = false
);

/// A picture that comes with a tool's answer. An agent is sent it as a picture of its own, not as
/// part of the answer's text.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::TabImage;
///
/// let image = TabImage { mime_type: "image/png".into(), data: "iVBORw0KGgo=".into() };
/// assert_eq!(serde_json::to_value(image).unwrap()["mime_type"], "image/png");
/// ```
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct TabImage {
    /// Its media type, such as `image/png`.
    pub mime_type: String,
    /// Its bytes in base64.
    pub data: String,
}

/// How a tab tool ended.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::TabToolResult;
///
/// let done: TabToolResult = serde_json::from_str(r#"{"ok":true,"value":3}"#).unwrap();
/// assert!(matches!(done, TabToolResult::Done { .. }));
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(untagged)]
pub enum TabToolResult {
    /// It did its work.
    Done {
        /// Always `true`.
        #[ts(type = "true")]
        ok: Succeeded,
        /// What it answered; `null` when it answered nothing.
        #[serde(default)]
        #[ts(type = "unknown")]
        value: Value,
        /// The picture it made, when it made one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        image: Option<TabImage>,
    },
    /// It refused or failed.
    Refused {
        /// Always `false`.
        #[ts(type = "false")]
        ok: Failed,
        /// A short fixed word, such as `invalid` or `failed`.
        reason: String,
        /// The sentence that explains it, when there is one.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        detail: Option<String>,
    },
}

/// The fields of `ClientMsg::TabResult`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct TabResultInput {
    /// The `ServerMsg::TabCall::call_id` this answers.
    pub call_id: Uuid,
    /// How the tool ended.
    pub result: TabToolResult,
}

/// The fields of `ClientMsg::CallCommand`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct CallCommandInput {
    /// Correlation token for `CallCommandResult`.
    pub request_id: Uuid,
    /// The command that was added while the server runs.
    pub name: String,
    /// Its input: an object, which may name a tab of the sender in `tab`.
    #[ts(type = "unknown")]
    pub input: Value,
}
