//! This module defines the commit-time redaction snapshot: `StoredCommand`, `CommandSnapshot` and
//! `OpSnapshot`.
//!
//! They carry the policy in force AT COMMIT alongside a `Command`, so replay redaction can compute
//! the recipient's hidden set as `hidden_current ∪ hidden_commit` instead of re-deriving
//! `hidden_commit` from the policy in force at replay time. The types are server-internal: they are
//! never serialized to the wire, and `Operation`, `Command`, `ClientMsg`, `ServerMsg` and their
//! ts-rs/Zod mirrors do not contain them.

// Ratchet: every item in this module must carry a doc comment, enforced by
// the two deny attributes below.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::HashMap;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::combat::transition::TurnRoundBoundary;
use crate::combat::CombatSnapshot;
use crate::data::asset::removal::AssetChanges;
use crate::data::command::Command;
use crate::data::document::{PermissionSet, Visibility};
use crate::data::undo_record::{Spent, UndoKind, UndoRecord};

/// Commit-time redaction inputs for one op in a `Command`, sufficient to compute the
/// commit-time half of redaction WITHOUT any live lookup — no `&Repository`, no actor-lookup
/// closure, by construction (a live parameter cannot be reintroduced here without a loud
/// signature change). Built ONCE per command, from the command's own post-image (never from an
/// op's own per-iteration intermediate state — a per-op snapshot mid-command would leak a value
/// a LATER op in the same command hides).
///
/// # Examples
///
/// ```
/// use shadowcat::data::snapshot::OpSnapshot;
///
/// let snap = OpSnapshot {
///     owner_at_commit: None,
///     doc_type: "note".into(),
///     overrides_at_commit: vec![],
///     retraction_hidden_at_commit: None,
///     created_seq_at_commit: Some(1),
///     permissions_at_commit: None,
///     permissions_before_commit: None,
///     owner_before_commit: None,
/// };
/// assert_eq!(snap.doc_type, "note");
/// assert!(snap.retraction_hidden_at_commit.is_none()); // whole-doc ops need no retraction
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OpSnapshot {
    /// Effective owner at commit (`permission::effective_owner`/`SqliteRepository::
    /// load_effective_owner` evaluated against the post-image's actor-link state). `None` if
    /// the document has no effective owner.
    pub owner_at_commit: Option<Uuid>,
    /// `doc_type` at commit. Carried here too (not just read off `Operation::Create`/`Delete`'s
    /// own `doc`) because `Operation::Update` has no `doc_type` of its own, and
    /// `permission::effective_role`'s token-owner-floor check needs it.
    pub doc_type: String,
    /// The document's permission-override tree at commit: `property_overrides` for the document
    /// itself plus every embedded descendant, addressed identically to the live redaction
    /// walk's convention (`{prefix}/embedded/{key}/{idx}`, built from the POST-image's
    /// `embedded` map). For `Update`, pruned to the ancestor/descendant closure of this op's own
    /// `changes` paths (only an overlapping override can possibly redact THIS op's field-level
    /// deltas) UNLESS `retraction_hidden_at_commit` is `Some`, in which case that field carries
    /// the full, unpruned set separately. For `Create`/`Delete` (whose "changed paths" are the
    /// whole document), this is the full, unpruned set.
    pub overrides_at_commit: Vec<(String, Visibility)>,
    /// Present only when this `Update` op's own `changes` narrow visibility
    /// (`permission::retracts_hidden`): the FULL (unpruned) commit-time hidden-pointer set
    /// for the document, with each pointer's `Visibility` tier retained (never a bare pointer
    /// list — the tier is needed to filter per-recipient via `Access::can_see` at replay time,
    /// not apply the same retraction to every recipient regardless of their own access). Always
    /// `None` for `Create`/`Delete` (a whole-document reveal/removal needs no incremental
    /// retraction of stale client-side field values).
    pub retraction_hidden_at_commit: Option<Vec<(String, Visibility)>>,
    /// Present only for `Update`/`Delete` (a `Create` establishes a fresh generation and needs
    /// no witness): the target document's `documents.created_seq` as read at commit time.
    /// Compared against the CURRENT document's `created_seq` at redaction time; a mismatch means
    /// the id was deleted and recreated since commit, and the op is dropped rather than
    /// redacted-and-delivered against the wrong generation.
    pub created_seq_at_commit: Option<i64>,
    /// The target document's OWN `PermissionSet` at commit — `default`/`users`/`gm_role`/
    /// `capabilities` only; `property_overrides` is always empty here (that data is separately
    /// captured, pruned, in `overrides_at_commit`/`retraction_hidden_at_commit`). `Some` only
    /// for `Update`, whose `Operation` carries no `permissions` of its own to reuse directly
    /// (unlike `Create`/`Delete`, which reuse their own carried `doc.permissions` verbatim).
    /// Feeds the whole-document commit-time `cap::READ` gate via `permission::resolve_access`,
    /// reused unmodified rather than re-derived.
    pub permissions_at_commit: Option<PermissionSet>,
    /// `Update` only: the document's permissions BEFORE this op applied, with
    /// `property_overrides` cleared like `permissions_at_commit`. Feeds
    /// `filter_command`'s READ-transition rule (a recipient who gains READ in
    /// this op receives a synthesized `Create`, one who loses it a `Delete`).
    /// `None` on `Create`/`Delete` and on rows persisted before the field
    /// existed, where the rule stays inert.
    #[serde(default)]
    pub permissions_before_commit: Option<PermissionSet>,
    /// `Update` only: the document's EFFECTIVE owner (`permission::effective_owner`) BEFORE
    /// this op applied — captured the same way as `permissions_before_commit`, at the same
    /// pre-image load point. `owner_at_commit` is the post-image owner and MUST NOT stand in
    /// for this: a `TOKEN_DOC_TYPE` document's whole-document READ can be granted purely by
    /// `effective_role`'s ownership floor, independent of `permissions.default`, so an
    /// `/owner` reassignment is itself a READ transition `filter_command`'s rule must resolve
    /// against the PRE-image owner, not the post-image one both sides would otherwise share.
    /// `None` on `Create`/`Delete` and on rows persisted before the field existed.
    #[serde(default)]
    pub owner_before_commit: Option<Uuid>,
}

/// Commit-time redaction inputs for a whole `Command`, index-aligned with `Command.ops`. Built
/// ONCE per command, after every op in the command has applied.
///
/// # Examples
///
/// ```
/// use shadowcat::data::snapshot::CommandSnapshot;
///
/// let snap = CommandSnapshot {
///     per_op: vec![None],
///     world_gm_at_commit: std::collections::HashMap::new(),
/// };
/// assert_eq!(snap.per_op.len(), 1);
/// assert!(snap.per_op[0].is_none()); // no recorded snapshot: dropped on replay
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CommandSnapshot {
    /// `None` at an index means "no snapshot recorded for this op" — the back-compat case for a
    /// legacy `world_events` row carrying no `snapshot` key. `filter_command` DROPS an op whose
    /// snapshot is `None` on replay, rather than falling back to a live-lookup redaction.
    pub per_op: Vec<Option<OpSnapshot>>,
    /// Whether each of the world's members held GM standing in this world AT THIS COMMAND'S
    /// COMMIT — computed once per command (world role has nothing to do with which documents an
    /// op touches, unlike `overrides_at_commit`). `filter_command` looks up the redacting
    /// recipient's own entry, defaulting to `false` (fail-closed, non-GM) for a user absent from
    /// this map (not yet a world member at commit time).
    pub world_gm_at_commit: HashMap<Uuid, bool>,
}

/// A `Command` paired with its commit-time redaction snapshot. Server-internal transport shape:
/// never serialized to the wire. Persisted into `world_events.command_json` and carried through
/// the room broadcast/ring/resync path in place of a bare `Command`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::command::Command;
/// use shadowcat::data::snapshot::{CommandSnapshot, StoredCommand};
///
/// let command = Command {
///     seq: 1,
///     world_id: uuid::Uuid::nil(),
///     author: uuid::Uuid::nil(),
///     ts: 0,
///     ops: vec![],
/// };
/// let stored = StoredCommand {
///     command: command.clone(),
///     snapshot: CommandSnapshot {
///         per_op: vec![],
///         world_gm_at_commit: std::collections::HashMap::new(),
///     },
///     intent_id: None,
///     key: None,
///     undo: None,
/// };
/// assert_eq!(stored.command, command);
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StoredCommand {
    /// The wire-shaped command.
    pub command: Command,
    /// The commit-time redaction snapshot, index-aligned with `command.ops`.
    pub snapshot: CommandSnapshot,
    /// The id of the client intent that caused this write; `None` for a write no client intent
    /// caused. Sent only to the command's author. A stored row without the key loads as `None`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intent_id: Option<Uuid>,
    /// The id of the agent key whose program made the write; `None` for every other write. Its
    /// `command.author` is the key's owner, so this is what tells the program's work from the
    /// person's own, and one key's from another's. Never sent. A stored row without it loads as
    /// `None`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<Uuid>,
    /// What the write did, for a change that a person or a program made itself; `None` for every
    /// other write. A stored row without the key loads as `None`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undo: Option<UndoRecord>,
}

impl StoredCommand {
    /// Deserialize a `world_events.command_json` row, tolerating a legacy bare-`Command` row
    /// (neither a `command` nor a `snapshot` key at the top level — the two shapes are
    /// structurally disjoint, so `Command`'s own fields never satisfy `StoredCommand`'s). Such a
    /// row is wrapped with an all-`None` `CommandSnapshot` and an empty `world_gm_at_commit` map:
    /// `filter_command` then drops every op in it on replay rather than falling back to a
    /// live-lookup redaction — an accepted cost against undated history, never a silent gap.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::snapshot::StoredCommand;
    ///
    /// // A legacy bare-Command row (no `command`/`snapshot` keys).
    /// let raw = r#"{"seq":1,"world_id":"00000000-0000-0000-0000-000000000000","author":"00000000-0000-0000-0000-000000000000","ts":0,"ops":[]}"#;
    /// let stored = StoredCommand::from_stored_json(raw).unwrap();
    /// assert_eq!(stored.command.seq, 1);
    /// assert!(stored.snapshot.per_op.is_empty()); // no ops to snapshot
    /// ```
    pub fn from_stored_json(raw: &str) -> Result<Self, serde_json::Error> {
        if let Ok(stored) = serde_json::from_str::<StoredCommand>(raw) {
            return Ok(stored);
        }
        let command: Command = serde_json::from_str(raw)?;
        let per_op = vec![None; command.ops.len()];
        Ok(StoredCommand {
            command,
            snapshot: CommandSnapshot {
                per_op,
                world_gm_at_commit: HashMap::new(),
            },
            intent_id: None,
            key: None,
            undo: None,
        })
    }
}

/// How one write is done.
///
/// # Examples
///
/// ```
/// use shadowcat::data::snapshot::WriteTag;
///
/// assert!(!WriteTag::default().preview); // a write is stored unless it is asked not to be
/// ```
#[derive(Debug, Clone, Default)]
pub struct WriteTag {
    /// The client's id for the write, sent back to its author with the event.
    pub intent_id: Option<Uuid>,
    /// Run every check and work out the result, then store nothing.
    pub preview: bool,
    /// Keep a record of what the write did, as this kind, so that it can be put back.
    pub undo: Option<UndoKind>,
    /// The movement that the write spends or gives back, for its record.
    pub spent: Vec<Spent>,
}

/// The turns and rounds an encounter crossed inside a write.
#[derive(Debug, Clone)]
pub(crate) struct TurnPassed {
    /// The encounter as the walk began, which says whose token each combatant is.
    pub(crate) snap: Arc<CombatSnapshot>,
    /// The boundaries, in the order they were crossed.
    pub(crate) plan: Vec<TurnRoundBoundary>,
}

/// What a write did.
///
/// # Examples
///
/// ```
/// use shadowcat::data::snapshot::Applied;
///
/// /// The number of the change.
/// fn number(applied: &Applied) -> i64 {
///     applied.stored.command.seq
/// }
/// ```
#[derive(Debug, Clone)]
pub struct Applied {
    /// The encounters that the write took a creature out of and moved on, whose region triggers
    /// are due at the turns and rounds they crossed.
    pub(crate) turns_passed: Vec<TurnPassed>,
    /// The change as it is stored.
    pub stored: StoredCommand,
    /// Whether a token got a picture drawn at random, which another write of the same operations
    /// draws anew.
    pub drew_picture: bool,
    /// The assets the write deleted and brought back.
    pub assets: AssetChanges,
}

#[cfg(test)]
mod tests;
