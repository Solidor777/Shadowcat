//! The fields of the server replies that carry a named type, so that a JSON Schema can be
//! generated for the result of the request each one answers.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use uuid::Uuid;

use super::{LightSample, MergeOutcome, PosSample, RejectReason, TabToolResult, VisionSample};
use crate::data::search::SearchHit;

/// The fields of `ServerMsg::SearchResult`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct SearchResultReply {
    /// The originating search's correlation token.
    pub request_id: Uuid,
    /// Per-recipient-filtered hits, rank order.
    pub hits: Vec<SearchHit>,
}

/// The fields of `ServerMsg::PathResult`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct PathResultReply {
    /// The originating pathfind's correlation token.
    pub request_id: Uuid,
    /// Ordered cell-center scene points, start through goal inclusive.
    pub path: Vec<(f64, f64)>,
    /// Total route cost in cells (multiply by `grid.distance.perCell`).
    pub cost: f64,
    /// True when an arrest region truncated the route short of the goal.
    pub arrested: bool,
    /// True when the mover's movement budget truncated the route short of
    /// the goal (Hard enforcement; reaches only the requester's own preview).
    pub truncated: bool,
    /// The named token's remaining movement budget in cells, present iff the requester can
    /// READ the combat's combatant for that token (`BudgetGate::enforced`) — regardless of
    /// enforcement mode, so a GM or a `Warn`/`None` mover still sees the number. `None` when
    /// the token names no combatant, the caller cannot read it, or no combat is running.
    pub budget_cells: Option<f64>,
}

/// The fields of `ServerMsg::CombatResult`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct CombatResultReply {
    /// The confirmed combat intent's correlation token.
    pub request_id: Uuid,
    /// The committed command's sequence number — matches the broadcast `Event`'s `seq`.
    pub seq: i64,
}

/// The fields of `ServerMsg::MoveStream`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct MoveStreamReply {
    /// Correlates with the originating `MoveRequest`.
    pub request_id: Uuid,
    /// The token being moved.
    pub token_id: Uuid,
    /// The user who owns the move (mover's user id).
    pub mover: Uuid,
    /// The scene in which the move occurs.
    pub scene: Uuid,
    /// Authoritative server wall-clock time (ms) at which the animation starts.
    /// INVARIANT: must be set before send so all clients sync to the same origin.
    pub start_server_ms: f64,
    /// Total wall-clock animation budget in milliseconds.
    pub duration_ms: f64,
    /// Final resting position (scene coords) after the move completes.
    pub stop: [f64; 2],
    /// Ordered position samples along the route (t=0 is start, t=duration_ms is stop).
    /// INVARIANT: at least one of `samples`/`mover_light` is non-empty — the frame as
    /// broadcast always carries samples (the first at t_ms == 0.0, the starting
    /// cell-center); a per-recipient clip may empty them and keep only the admitted light
    /// (the glow-only frame), or suppress the frame outright when both would be empty.
    pub samples: Vec<PosSample>,
    /// Per-sample vision polygons for the mover only. `None` for observers, who receive
    /// server-clipped position samples and render against their existing authoritative fog;
    /// the client computes no vision. Sending mover vision to observers would leak geometry.
    pub mover_vision: Option<Vec<VisionSample>>,
    /// Per-sample carried-light timeline (`LightSample`): the mover's enabled emission
    /// raycast at each sample position, computed only in an environment-lit scene. Full
    /// for the mover and a plain GM; every other recipient keeps only the samples whose
    /// dim-reach disc intersects their own vision at that instant (the same per-instant
    /// vision the position clip reads), and receives `None` when no sample does.
    pub mover_light: Option<Vec<LightSample>>,
    /// Total terrain-weighted movement cost accumulated over the executed move. The
    /// movement-budget gate (`move_exec::MoveGateInputs::budget`) consumes this quantity; it
    /// equals the route preview's cost (`PathResult.cost`) for the same route.
    /// `Some(cost)` for the mover and a GM (trusted, full information); `None` for a
    /// clipped observer, mirroring `mover_vision`'s null-for-observers treatment — the
    /// authoritative cost may reflect secret-region (`gm_only`) terrain the observer's
    /// clipped `samples` don't show, and disclosing it would let an observer detect hidden
    /// terrain by comparing the visible portion of the move against the reported total.
    pub cost: Option<f64>,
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
    pub truncated: Option<bool>,
}

/// The fields of `ServerMsg::MergeResult`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct MergeResultReply {
    /// The originating intent's correlation token.
    pub request_id: Uuid,
    /// What the merge did (or, for a conflicted first call, would need resolved).
    pub outcome: MergeOutcome,
}

/// Names one change of a person: its place in the world's log and the id of the request that
/// caused it. Both must match for the change to be put back.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::ChangeRef;
///
/// let change = ChangeRef { seq: 7, change: uuid::Uuid::nil() };
/// assert_eq!(serde_json::to_value(change).unwrap()["seq"], 7);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct ChangeRef {
    /// The change's number.
    #[ts(type = "number")]
    pub seq: i64,
    /// The id of the request that caused it.
    pub change: Uuid,
}

/// The fields of `ServerMsg::UndoResult`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct UndoResultReply {
    /// The originating request's correlation token.
    pub request_id: Uuid,
    /// The change that puts this request's work back in its turn; `null` when there was nothing
    /// to write.
    pub now: Option<ChangeRef>,
    /// What did not go back as it was, as far as the person may know it.
    pub warnings: Vec<UndoWarning>,
}

/// The fields of `ServerMsg::UndoError`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../types/generated/")]
pub struct UndoErrorReply {
    /// The originating request's correlation token.
    pub request_id: Uuid,
    /// Why nothing was written. Only `invalid` says that the change can never be put back.
    pub reason: RejectReason,
    /// Player-presentable text; `null` when the session pause refused the request.
    pub detail: Option<String>,
}

/// What did not go back as it was.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::UndoWarningKind;
///
/// let json = serde_json::to_value(UndoWarningKind::MovedToTop).unwrap();
/// assert_eq!(json, "moved_to_top");
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../types/generated/")]
pub enum UndoWarningKind {
    /// Someone had changed this value since. It went back all the same.
    ChangedSince,
    /// The document, or the part of it, is not there any more. It was left out.
    Gone,
    /// The document, or the part of it, is there already. It was left as it is.
    AlreadyThere,
    /// What the document belongs under is not there any more. It was left out.
    NoParent,
    /// What the document lay under is not there any more. It is at the top level now.
    MovedToTop,
    /// What other people had put into the document went with it.
    RemovedInside,
    /// The document that the change had made stays.
    Kept,
    /// The document as it was does not pass the world's checks any more. It was left out.
    NotValid,
    /// Something the document points to is not there any more.
    LinkGone,
    /// A deleted file is gone for good, so it did not come back.
    FileGone,
    /// Someone else, or a region, has moved the token since. It was left where it is.
    MovedSince,
    /// A newer change to this document could not go back, so an older change was taken. Only
    /// `change_undo` and `change_redo` answer it: they take whichever change can go.
    PassedOver,
}

/// One thing that did not go back as it was.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::protocol::{UndoWarning, UndoWarningKind};
///
/// let warning = UndoWarning {
///     kind: UndoWarningKind::Gone,
///     document: uuid::Uuid::nil(),
///     doc_type: "token".into(),
///     field: None,
/// };
/// assert!(warning.field.is_none()); // it is about the whole document
/// ```
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct UndoWarning {
    /// What happened.
    pub kind: UndoWarningKind,
    /// The document.
    pub document: Uuid,
    /// Its type.
    pub doc_type: String,
    /// The part of the document it is about; `null` for the whole document. Inside an embedded
    /// collection the path holds the child's id in place of its position.
    pub field: Option<String>,
}

/// The fields of `ServerMsg::CallCommandResult`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct CallCommandReply {
    /// The originating request's correlation token.
    pub request_id: Uuid,
    /// How the command ended.
    pub result: TabToolResult,
}
