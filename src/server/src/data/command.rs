//! This module defines `Command`, `Operation`, `FieldChange` and `WriteOrigin`.
//!
//! `set_pointer`, `remove_pointer` and `apply_field_change` apply a JSON-pointer mutation to a
//! `serde_json::Value`; other modules call them as well.

// Ratchet: every item in this module must carry a doc comment, enforced by
// the two deny attributes below.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;
use uuid::Uuid;

use crate::data::document::Document;
use crate::data::DataError;

/// One field-level change with its pre-image.
///
/// A `set` change (`remove: false`) writes `new` at `path`; its OCC pre-image is
/// `old`. A `remove` change (`remove: true`) deletes the object key at `path`,
/// making it genuinely absent (`null` != absent); `new` is unused (conventionally
/// `Null`) and `old` remains the OCC pre-image of the value being removed.
///
/// Self-inverting for sets. A `remove` inverts to a re-inserting `set` (correct
/// one-way undo: the removed slot is absent afterward, so the inverse's pre-image
/// is `Null`); it is NOT byte-identical under double `invert` because `old: Null`
/// cannot distinguish "was absent" from "was explicitly null", so a set-creating-a-
/// key is not re-derived as a removal. `invert` has no live caller (undo/redo is
/// not wired), so this asymmetry is inert.
///
/// # Examples
///
/// ```
/// use serde_json::json;
/// use shadowcat::data::command::FieldChange;
///
/// let change = FieldChange {
///     path: "/system/hp".into(),
///     old: json!(10),
///     new: json!(7),
///     remove: false,
/// };
/// assert_eq!(change.path, "/system/hp");
/// assert!(!change.remove);
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct FieldChange {
    /// JSON pointer to the field, e.g. `/system/hp`.
    pub path: String,
    /// OCC pre-image: the currently-stored value as the writer last saw it
    /// (`values_semantically_eq` compares it at apply time; a mismatch rejects
    /// the intent). For the `engine` band the stored value is the ingress
    /// normalizer's output, so a mismatch is re-tried against the pre-image
    /// read through that same normalizer (`validation::normalized_engine_pre_image`):
    /// a pre-image omitting keys the store holds as `null` is faithful, one
    /// omitting or disagreeing on a real value is not.
    #[ts(type = "unknown")]
    pub old: Value,
    /// The value to write (unused when `remove` is true).
    #[ts(type = "unknown")]
    pub new: Value,
    /// When true, REMOVE the object key at `path` instead of setting `new`.
    /// Object keys only — array-index removal is rejected (see `remove_pointer`).
    /// Omitted on the wire when false (`#[serde(default)]` on ingest); the
    /// client Zod mirror makes it optional to match.
    #[serde(default, skip_serializing_if = "is_false")]
    pub remove: bool,
}

/// Serde `skip_serializing_if` helper: keeps `remove: false` off the wire.
///
/// # Examples
///
/// ```text
/// is_false(&false) == true   // field omitted
/// ```
fn is_false(b: &bool) -> bool {
    !*b
}

/// A single operation within a command.
///
/// # Examples
///
/// ```
/// use shadowcat::data::command::Operation;
///
/// let op = Operation::Move {
///     doc_id: uuid::Uuid::nil(),
///     parent_id: None,
///     old_parent_id: Some(uuid::Uuid::nil()),
/// };
/// let Operation::Move { parent_id, old_parent_id, .. } = op else { unreachable!() };
/// assert_eq!(parent_id, None);
/// assert_eq!(old_parent_id, Some(uuid::Uuid::nil()));
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Operation {
    /// Insert a whole new document.
    Create {
        /// The full document to insert.
        doc: Document,
    },
    /// Remove a document (carries the full pre-image for invertibility).
    Delete {
        /// The document as it existed at deletion.
        doc: Document,
    },
    /// Field-level changes against an existing document.
    Update {
        /// Target document id.
        doc_id: Uuid,
        /// Ordered field changes, each with its OCC pre-image.
        changes: Vec<FieldChange>,
    },
    /// Re-parent a top-level document: rewrite its envelope `parent_id`.
    ///
    /// The one write path for `parent_id`, which no field-path `Update` can
    /// touch (`required_cap_for_path` maps no capability to envelope fields).
    /// GM-only, and legal exactly where `Create` with the target parent would
    /// be — both enforced at `SqliteRepository::apply_intent`. Never
    /// restructures `embedded`; an id that exists only as an embedded child
    /// has no top-level row and the op is refused there.
    Move {
        /// Target document id.
        doc_id: Uuid,
        /// New parent (`None` = top level).
        parent_id: Option<Uuid>,
        /// OCC pre-image of the current parent; also what `invert` restores.
        old_parent_id: Option<Uuid>,
    },
}

/// A command awaiting a sequence number (constructed by callers).
///
/// # Examples
///
/// ```
/// use shadowcat::data::command::UnsequencedCommand;
///
/// let cmd = UnsequencedCommand {
///     world_id: uuid::Uuid::nil(),
///     author: uuid::Uuid::nil(),
///     ts: 1_700_000_000_000,
///     ops: vec![],
/// };
/// assert_eq!(cmd.ts, 1_700_000_000_000);
/// assert!(cmd.ops.is_empty());
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UnsequencedCommand {
    /// World the command applies to.
    pub world_id: Uuid,
    /// Originating user.
    pub author: Uuid,
    /// Author-side timestamp, Unix epoch milliseconds.
    pub ts: i64,
    /// The operations, applied in order (all-or-nothing).
    pub ops: Vec<Operation>,
}

/// A command that has been assigned a per-world sequence number.
///
/// # Examples
///
/// ```
/// use shadowcat::data::command::Command;
///
/// let cmd = Command {
///     seq: 42,
///     world_id: uuid::Uuid::nil(),
///     author: uuid::Uuid::nil(),
///     ts: 0,
///     ops: vec![],
/// };
/// assert_eq!(cmd.seq, 42); // the client's replay watermark
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct Command {
    /// Per-world monotonic sequence number (the client's replay watermark).
    pub seq: i64,
    /// World the command applied to.
    pub world_id: Uuid,
    /// Originating user.
    pub author: Uuid,
    /// Author-side timestamp, Unix epoch milliseconds.
    pub ts: i64,
    /// The applied operations, in order.
    pub ops: Vec<Operation>,
}

impl Operation {
    /// The inverse operation: Create<->Delete; Update swaps old/new per change,
    /// reversed; Move swaps `parent_id`/`old_parent_id`.
    ///
    /// Operates on the wire `Operation` only — `StoredCommand`/`CommandSnapshot` (server-internal
    /// commit-time redaction state) do not exist at this layer and are not this function's
    /// concern; a caller that resurrects a `StoredCommand`'s `command` via
    /// `invert` must derive a FRESH snapshot for the inverted write, never carry the original's
    /// forward.
    ///
    /// # Examples
    ///
    /// ```
    /// use serde_json::json;
    /// use shadowcat::data::command::{FieldChange, Operation};
    ///
    /// let op = Operation::Update {
    ///     doc_id: uuid::Uuid::nil(),
    ///     changes: vec![FieldChange {
    ///         path: "/system/hp".into(),
    ///         old: json!(10),
    ///         new: json!(7),
    ///         remove: false,
    ///     }],
    /// };
    /// let Operation::Update { changes, .. } = op.invert() else { unreachable!() };
    /// assert_eq!(changes[0].old, json!(7));
    /// assert_eq!(changes[0].new, json!(10));
    /// ```
    pub fn invert(&self) -> Operation {
        match self {
            Operation::Create { doc } => Operation::Delete { doc: doc.clone() },
            Operation::Delete { doc } => Operation::Create { doc: doc.clone() },
            Operation::Update { doc_id, changes } => Operation::Update {
                doc_id: *doc_id,
                changes: changes
                    .iter()
                    .rev()
                    .map(|c| {
                        if c.remove {
                            // Inverse of a key removal: re-set the removed value.
                            // The slot is absent post-removal, so the inverse's OCC
                            // pre-image is Null.
                            FieldChange {
                                path: c.path.clone(),
                                old: Value::Null,
                                new: c.old.clone(),
                                remove: false,
                            }
                        } else {
                            FieldChange {
                                path: c.path.clone(),
                                old: c.new.clone(),
                                new: c.old.clone(),
                                remove: false,
                            }
                        }
                    })
                    .collect(),
            },
            Operation::Move {
                doc_id,
                parent_id,
                old_parent_id,
            } => Operation::Move {
                doc_id: *doc_id,
                parent_id: *old_parent_id,
                old_parent_id: *parent_id,
            },
        }
    }
}

impl UnsequencedCommand {
    /// The inverse command: every op inverted, op order reversed.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::command::UnsequencedCommand;
    ///
    /// let cmd = UnsequencedCommand {
    ///     world_id: uuid::Uuid::nil(),
    ///     author: uuid::Uuid::nil(),
    ///     ts: 0,
    ///     ops: vec![],
    /// };
    /// assert_eq!(cmd.invert().ops.len(), 0);
    /// ```
    pub fn invert(&self) -> UnsequencedCommand {
        UnsequencedCommand {
            world_id: self.world_id,
            author: self.author,
            ts: self.ts,
            ops: self.ops.iter().rev().map(Operation::invert).collect(),
        }
    }
}

impl Command {
    /// Whether the command changes, moves, deletes or makes one of `documents`, or puts a document
    /// into one of them.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::command::Command;
    ///
    /// let nil = uuid::Uuid::nil();
    /// let empty = Command { seq: 1, world_id: nil, author: nil, ts: 0, ops: vec![] };
    /// assert!(!empty.touches(&[nil]));
    /// ```
    pub fn touches(&self, documents: &[Uuid]) -> bool {
        let names = |id: &Uuid| documents.contains(id);
        self.ops.iter().any(|op| match op {
            Operation::Create { doc } => {
                names(&doc.id) || doc.parent_id.as_ref().is_some_and(names)
            }
            Operation::Update { doc_id, .. } => names(doc_id),
            Operation::Delete { doc } => names(&doc.id),
            Operation::Move {
                doc_id, parent_id, ..
            } => names(doc_id) || parent_id.as_ref().is_some_and(names),
        })
    }

    /// Inverse as an unsequenced command (re-applied gets a fresh seq).
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::command::Command;
    ///
    /// let cmd = Command {
    ///     seq: 7,
    ///     world_id: uuid::Uuid::nil(),
    ///     author: uuid::Uuid::nil(),
    ///     ts: 0,
    ///     ops: vec![],
    /// };
    /// let undo = cmd.invert(); // UnsequencedCommand: gets a fresh seq on apply
    /// assert_eq!(undo.world_id, cmd.world_id);
    /// ```
    pub fn invert(&self) -> UnsequencedCommand {
        UnsequencedCommand {
            world_id: self.world_id,
            author: self.author,
            ts: self.ts,
            ops: self.ops.iter().rev().map(Operation::invert).collect(),
        }
    }
}

/// Who originated a write reaching `apply_intent`. A stored `message` doc's
/// `Update` is blanket-rejected for `Client`; `ServerMessageRevision`
/// — set ONLY by the server edit/delete handlers, never derivable from any wire
/// frame — re-opens that path for the sanitized authoritative revision.
/// `CombatTransition` — set ONLY by the combat clock's own write path, never
/// derivable from any wire frame — skips the ordinary per-op capability gates
/// on a batch while every structural/OCC check still runs; it may `Create` a
/// `message` doc (roll results, event messages) but is blanket-rejected from
/// `Update`-ing one, same as `Client`. `ConfigSeed` — set ONLY by the server's
/// world-config seed/refresh path — skips the same capability gates and is the
/// ONLY origin permitted to author the `system-defaults` singleton.
/// `TemplateMerge` — set ONLY by the server-side template-merge intent
/// handlers, never derivable from any wire frame — skips the same per-op
/// capability gates (the handler already derived authorization against the
/// actual computed Update) and is the ONLY origin permitted to write the
/// server-owned `/base` field. `AudioTransport` — set ONLY by the audio
/// transport handler, never derivable from any wire frame — skips the same
/// per-op capability gates (the handler enforces GM-only before constructing
/// an op) and is the ONLY origin permitted to `Update` the `audio-state`
/// singleton (its Create/Delete stay reserved to `ConfigSeed`). `DoorToggle`
/// — set ONLY by `ws::room::Room::toggle_door`, never derivable from any wire
/// frame — skips the same per-op capability gates (the handler enforces reach +
/// visibility, or GM standing, before constructing the op).
///
/// # Examples
///
/// ```
/// use shadowcat::data::command::WriteOrigin;
///
/// let origin = WriteOrigin::CombatTransition;
/// assert!(origin.is_server_authored());
/// assert!(!WriteOrigin::Client.is_server_authored());
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WriteOrigin {
    /// Any wire-derived write (WS intent or HTTP).
    Client,
    /// The server's own sanitized chat edit/delete revision, OR the post-publish
    /// image-enrichment republish (`chat::post_publish::run_pending_enrichments`)
    /// — never derivable from a wire frame.
    ServerMessageRevision,
    /// Server-authored combat clock write: per-op capability gates are
    /// skipped; scope, size, engine, containment, singleton,
    /// one-active-per-scene, schema and OCC checks all run; never derivable
    /// from a wire frame.
    CombatTransition,
    /// Server-authored world-config seed/refresh write (world creation, world
    /// join, enabled-modules change): per-op capability gates are skipped;
    /// scope, size, engine, containment, singleton, schema and OCC checks all
    /// run; never derivable from a wire frame. The ONLY origin permitted to
    /// Create, Update or Delete a `system-defaults` doc.
    ConfigSeed,
    /// Server-authored template-merge write: per-op capability gates are
    /// skipped (the merge intent handler derived authorization against the
    /// actual computed Update before committing it); scope, size, engine,
    /// containment, singleton, schema and OCC checks all run; never derivable
    /// from a wire frame. The ONLY origin permitted to write `/base` — the
    /// server-owned merge snapshot, refreshed whole-band to the template's
    /// current snapshot (`merge::plan::plan_to_update`'s emission contract).
    TemplateMerge,
    /// Server-authored region-trigger write (condition/resource/chat-notice/
    /// teleport effects applied by `ws::room::Room::fire_region_triggers`):
    /// per-op capability gates are skipped; scope, size, engine, containment,
    /// singleton, schema and OCC checks all run; never derivable from a wire
    /// frame. Every trigger effect (`ConditionAdd`/`ConditionRemove`/
    /// `ResourceDelta`/`ChatNotice`/`Teleport`) commits under this origin;
    /// `CombatTransition` belongs to combat state transitions alone.
    Trigger,
    /// Server-authored audio-transport write: per-op capability gates are skipped (the
    /// handler, `audio::transport::handle_transport`, already enforces GM-only before ever
    /// constructing an op); scope, size, engine, containment, singleton, schema and OCC
    /// checks all run; never derivable from a wire frame. The ONLY origin permitted to
    /// `Update` an `audio-state` doc — Create/Delete of that singleton are reserved to
    /// `WriteOrigin::ConfigSeed` (the world-seed path creates it once; the transport handler
    /// never creates or deletes one, only updates the existing singleton).
    AudioTransport,
    /// Server-authored door-toggle write: per-op capability gates are skipped (the
    /// `ClientMsg::ToggleDoor` handler, `ws::room::Room::toggle_door`, already enforces
    /// reach + visibility on the requesting token — or GM standing — before ever
    /// constructing the op); scope, size, engine, containment, singleton, schema and OCC
    /// checks all run; never derivable from a wire frame.
    DoorToggle,
    /// Server-authored module-placement write: per-op capability gates are skipped (the
    /// `ClientMsg::PlaceEffect` handler, `ws::room::Room::place_effect`, already derived the
    /// effect set from a module manifest declaration and vetted the sender against that
    /// declaration's `who` before ever constructing the op); scope, size, engine,
    /// containment, singleton, schema and OCC checks all run; never derivable from a wire
    /// frame. It creates one `region` document per placement, and deletes a placed region whose
    /// declared duration has passed (`ws::room::Room::expire_due_placements`).
    ModulePlacement,
    /// Puts a person's own change back, or does it again: per-op capability gates are skipped
    /// (`ws::room::Room::put_back` has already checked the person's rights on exactly these
    /// operations); scope, size, engine, containment, singleton, schema and OCC checks all run;
    /// never derivable from a wire frame. The documents are written as they were saved
    /// (`keeps_saved_state`).
    Undo,
    /// Writes documents as a backup holds them: per-op capability gates are skipped (the restore
    /// checks who asks); scope, size, engine, containment, singleton, schema and OCC checks all
    /// run; never derivable from a wire frame. The documents are written as they were saved
    /// (`keeps_saved_state`), and no checkpoint is made for the size of the write, since a
    /// restore makes its own.
    BackupRestore,
}

impl WriteOrigin {
    /// Whether this origin is server-authored — set only by a trusted
    /// internal caller, never derivable from any wire frame.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::command::WriteOrigin;
    ///
    /// assert!(!WriteOrigin::Client.is_server_authored());
    /// assert!(WriteOrigin::CombatTransition.is_server_authored());
    /// assert!(WriteOrigin::TemplateMerge.is_server_authored());
    /// assert!(WriteOrigin::AudioTransport.is_server_authored());
    /// assert!(WriteOrigin::DoorToggle.is_server_authored());
    /// assert!(WriteOrigin::ModulePlacement.is_server_authored());
    /// assert!(WriteOrigin::Undo.is_server_authored());
    /// assert!(WriteOrigin::BackupRestore.is_server_authored());
    /// ```
    pub fn is_server_authored(&self) -> bool {
        matches!(
            self,
            WriteOrigin::ServerMessageRevision
                | WriteOrigin::CombatTransition
                | WriteOrigin::ConfigSeed
                | WriteOrigin::TemplateMerge
                | WriteOrigin::Trigger
                | WriteOrigin::AudioTransport
                | WriteOrigin::DoorToggle
                | WriteOrigin::ModulePlacement
                | WriteOrigin::Undo
                | WriteOrigin::BackupRestore
        )
    }

    /// Whether this origin skips `apply_intent`'s ordinary per-op capability
    /// gates (the WRITE_FIELDS floor, the world-level create/delete
    /// authorization, and the Update arm's per-path and declared-capability
    /// checks; the Create arm's declared-capability loop runs for EVERY
    /// origin and is satisfied there by the author's GM access). Scope,
    /// size, engine, containment, singleton, schema and OCC checks run for
    /// every origin. `ServerMessageRevision` deliberately does NOT skip: its
    /// writes pass through a scoped access grant instead.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::command::WriteOrigin;
    ///
    /// assert!(WriteOrigin::CombatTransition.skips_capability_gates());
    /// assert!(WriteOrigin::ConfigSeed.skips_capability_gates());
    /// assert!(WriteOrigin::TemplateMerge.skips_capability_gates());
    /// assert!(WriteOrigin::AudioTransport.skips_capability_gates());
    /// assert!(WriteOrigin::DoorToggle.skips_capability_gates());
    /// assert!(WriteOrigin::ModulePlacement.skips_capability_gates());
    /// assert!(WriteOrigin::Undo.skips_capability_gates());
    /// assert!(!WriteOrigin::ServerMessageRevision.skips_capability_gates());
    /// ```
    pub fn skips_capability_gates(&self) -> bool {
        matches!(
            self,
            WriteOrigin::CombatTransition
                | WriteOrigin::ConfigSeed
                | WriteOrigin::TemplateMerge
                | WriteOrigin::Trigger
                | WriteOrigin::AudioTransport
                | WriteOrigin::DoorToggle
                | WriteOrigin::ModulePlacement
                | WriteOrigin::Undo
                | WriteOrigin::BackupRestore
        )
    }

    /// Whether this origin writes documents as they were saved. Such a write draws no random
    /// picture, neither for a token it writes nor for the tokens linked to an actor it writes, a
    /// document it makes again keeps its saved `base`, permission overrides and combat resources,
    /// and a turn it passes on springs no region trigger.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::command::WriteOrigin;
    ///
    /// assert!(WriteOrigin::Undo.keeps_saved_state());
    /// assert!(!WriteOrigin::Client.keeps_saved_state()); // a new token draws its picture
    /// ```
    pub fn keeps_saved_state(self) -> bool {
        matches!(self, WriteOrigin::Undo | WriteOrigin::BackupRestore)
    }
}

/// Tokenize a non-empty RFC 6901 JSON pointer into its unescaped path segments.
/// A pointer that does not begin with `/` is rejected as `BadPath`; empty path
/// tokens (from a trailing slash) and `-` are treated as literal object keys.
/// Shared by `set_pointer` and `remove_pointer`; their descent semantics differ
/// (set creates missing intermediates, remove treats them as already-absent), so
/// only the tokenization is factored out, not the traversal.
///
/// # Examples
///
/// ```text
/// pointer_tokens("/system/a~1b")? == ["system", "a/b"]   // ~1 unescapes to /
/// ```
pub(crate) fn pointer_tokens(pointer: &str) -> Result<Vec<String>, DataError> {
    if !pointer.starts_with('/') {
        return Err(DataError::BadPath(pointer.to_string()));
    }
    Ok(pointer
        .split('/')
        .skip(1)
        .map(|t| t.replace("~1", "/").replace("~0", "~"))
        .collect())
}

/// Set `new` at JSON-pointer `pointer` in `root`, creating intermediate
/// objects as needed. Existing array indices may be replaced; array growth
/// and `-` append are out of scope (handled by the deferred merge engine).
/// A non-empty pointer must begin with `/` (RFC 6901) or it is rejected as
/// `BadPath`; empty path tokens (from a trailing slash) and `-` are treated
/// as literal object keys.
///
/// # Examples
///
/// ```
/// use serde_json::json;
/// use shadowcat::data::command::set_pointer;
///
/// // Creates missing intermediates, and replaces a null intermediate with an
/// // object (a serialized `Option::None` engine field is `null`, not absent).
/// let mut doc = json!({ "engine": null });
/// set_pointer(&mut doc, "/engine/vision/range", json!(30)).unwrap();
/// assert_eq!(doc, json!({ "engine": { "vision": { "range": 30 } } }));
/// ```
pub fn set_pointer(root: &mut Value, pointer: &str, new: Value) -> Result<(), DataError> {
    if pointer.is_empty() {
        *root = new;
        return Ok(());
    }
    let tokens = pointer_tokens(pointer)?;
    let mut cur = root;
    for (i, tok) in tokens.iter().enumerate() {
        let last = i == tokens.len() - 1;
        if last {
            match cur {
                Value::Object(m) => {
                    m.insert(tok.clone(), new);
                    return Ok(());
                }
                Value::Array(a) => {
                    let idx: usize = tok
                        .parse()
                        .map_err(|_| DataError::BadPath(pointer.to_string()))?;
                    if idx < a.len() {
                        a[idx] = new;
                        return Ok(());
                    }
                    return Err(DataError::BadPath(pointer.to_string()));
                }
                _ => return Err(DataError::BadPath(pointer.to_string())),
            }
        }
        cur = match cur {
            Value::Object(m) => {
                let entry = m
                    .entry(tok.clone())
                    .or_insert_with(|| Value::Object(Default::default()));
                // An explicit `null` intermediate (e.g. an Option<T> field with no
                // `skip_serializing_if`, serialized as `null` rather than omitted) descends
                // the same as a missing key: `remove_pointer` and serde_json reads
                // (`Value::pointer`) already treat a null intermediate as absent, so set now agrees
                // for the intermediate-descent case. Leaf null-vs-absent (the `last` branch above)
                // is unchanged.
                if entry.is_null() {
                    *entry = Value::Object(Default::default());
                }
                entry
            }
            Value::Array(a) => {
                let idx: usize = tok
                    .parse()
                    .map_err(|_| DataError::BadPath(pointer.to_string()))?;
                a.get_mut(idx)
                    .ok_or_else(|| DataError::BadPath(pointer.to_string()))?
            }
            _ => return Err(DataError::BadPath(pointer.to_string())),
        };
    }
    Ok(())
}

/// Remove the object key at JSON-pointer `pointer` from `root`, making it
/// genuinely absent (`null` != absent). Object keys only.
///
/// - Removing an already-absent key — or any key beneath an already-absent OR
///   explicit-`null` intermediate — is a no-op success (no intermediate is
///   created, unlike `set_pointer`).
/// - Array-index removal is rejected as `BadPath`: an array shrinks only via
///   whole-array replacement (a `set_pointer` of the parent), mirroring the merge
///   engine's band-level array handling; a leaf remove has no defined
///   element-shift semantics.
/// - An empty pointer, a missing leading `/`, descent through a scalar, or a
///   non-numeric token into an array are rejected as `BadPath` (matching
///   `set_pointer`'s malformed-path handling).
///
/// # Examples
///
/// ```
/// use serde_json::json;
/// use shadowcat::data::command::remove_pointer;
///
/// let mut doc = json!({ "system": { "hp": 10 } });
/// remove_pointer(&mut doc, "/system/hp").unwrap();
/// assert_eq!(doc, json!({ "system": {} })); // key genuinely absent, not null
///
/// // Array-index removal has no shift semantics — rejected, array unmutated.
/// let mut arr = json!({ "tags": ["a", "b"] });
/// assert!(remove_pointer(&mut arr, "/tags/0").is_err());
/// assert_eq!(arr, json!({ "tags": ["a", "b"] }));
/// ```
pub fn remove_pointer(root: &mut Value, pointer: &str) -> Result<(), DataError> {
    if pointer.is_empty() {
        return Err(DataError::BadPath(pointer.to_string()));
    }
    let tokens = pointer_tokens(pointer)?;
    let mut cur = root;
    for (i, tok) in tokens.iter().enumerate() {
        let last = i == tokens.len() - 1;
        if last {
            return match cur {
                Value::Object(m) => {
                    m.remove(tok);
                    Ok(())
                }
                Value::Array(_) => Err(DataError::BadPath(pointer.to_string())),
                _ => Err(DataError::BadPath(pointer.to_string())),
            };
        }
        cur = match cur {
            // A missing OR explicit-null intermediate means the target is already absent:
            // no-op — uniform with `set_pointer` (descends by creating a container) and serde_json
            // reads, which treat a null intermediate as absent.
            Value::Object(m) => match m.get_mut(tok) {
                Some(v) if !v.is_null() => v,
                _ => return Ok(()),
            },
            Value::Array(a) => {
                let idx: usize = tok
                    .parse()
                    .map_err(|_| DataError::BadPath(pointer.to_string()))?;
                match a.get_mut(idx) {
                    Some(v) => v,
                    None => return Ok(()),
                }
            }
            _ => return Err(DataError::BadPath(pointer.to_string())),
        };
    }
    Ok(())
}

/// Apply one `FieldChange` to a serialized document value. THE mutation rule for a
/// field-path change, stated once for the whole repository: `remove: true` deletes the
/// key at `path` and `new` is unused; anything else sets `new`.
///
/// INVARIANT: every store of document state — the authoritative SQLite rows and every
/// derived mirror of them (`SceneEcs`) — must reach the SAME value for the same change.
/// Restating the `remove`/set branch at a call site is the defect: `new` is constrained
/// by NEITHER the OCC pre-image comparison (which reads `old`) NOR
/// `required_cap_for_path`, so a mirror that unconditionally calls `set_pointer` lands an
/// attacker-chosen value where the store lands absence. On a path authz then reads
/// (`/owner`, `/engine/actor_id`) that divergence hands write-refused documents to
/// whoever `new` names. Call this; do not re-derive it.
///
/// Errors are the underlying pointer ops' (`BadPath` for a malformed path, an array-index
/// removal, or descent through a scalar). The authoritative paths propagate with `?` so a
/// rejected mutation aborts the transaction before commit; a derived mirror — whose input
/// may be already-committed OR client-proposed (`SceneEcs::token_move` mirrors changes
/// that have not yet been authorized) — cannot reject and handles the error locally,
/// at a level chosen by which of the two it is holding.
///
/// # Examples
///
/// ```
/// use serde_json::json;
/// use shadowcat::data::command::{apply_field_change, FieldChange};
///
/// let mut doc = json!({ "system": { "hp": 10 } });
/// apply_field_change(&mut doc, &FieldChange {
///     path: "/system/hp".into(),
///     old: json!(10),
///     new: json!(7),
///     remove: false,
/// }).unwrap();
/// assert_eq!(doc, json!({ "system": { "hp": 7 } }));
///
/// apply_field_change(&mut doc, &FieldChange {
///     path: "/system/hp".into(),
///     old: json!(7),
///     new: json!(null),
///     remove: true,
/// }).unwrap();
/// assert_eq!(doc, json!({ "system": {} }));
/// ```
pub fn apply_field_change(v: &mut Value, ch: &FieldChange) -> Result<(), DataError> {
    if ch.remove {
        remove_pointer(v, &ch.path)
    } else {
        set_pointer(v, &ch.path, ch.new.clone())
    }
}

/// Largest integer magnitude an `f64` represents exactly (2^53); beyond this,
/// adjacent integers alias to the same `f64`, so a Number/variant comparison
/// falling back to `as f64` would silently equate genuinely different values.
pub(crate) const MAX_EXACT_F64_INT: i128 = 1i128 << 53;

/// Structural equality for stored-vs-written JSON value comparisons where a client
/// round-trip may have shifted the `Number` variant: `SqliteRepository::apply_intent`'s
/// validation pass's OCC pre-image check (`actual` vs `FieldChange.old`) and
/// `permission::carried_light_touched`'s ancestor-write subtree comparison. `serde_json::Value::Number`
/// splits whole numbers into `PosInt`/`NegInt` and non-whole numbers into `Float`;
/// an engine field stored as a whole-number `f64` (e.g. `100.0`) serializes to
/// `Float(100.0)`, but a JS client cannot preserve "this was a float" through
/// `JSON.parse`/re-serialize for a whole-number value, so an echoed pre-image
/// comes back as `PosInt(100)`. Raw `==` treats these as unequal, causing a
/// spurious refusal on an otherwise faithful write (e.g. an ordinary token
/// drag after a server-executed `execute_move`, or the `ActorsPanel` vision-range
/// editor's nested `range` field). This function recurses into `Object`/`Array`
/// structure and treats mismatched-variant Number leaves as equal when they
/// represent the same value. Two Numbers that BOTH parse as integers (either
/// PosInt/NegInt variant) are compared EXACTLY as `i128`, with no magnitude
/// limit -- this case never touches `f64`, so distinct large integers (past
/// 2^53) never alias into a false match. The `|n| <= 2^53` exactness guard
/// applies ONLY to the genuinely mixed case, one side an integer and the other
/// a `Float`, where an `f64` comparison is unavoidable because the Float side
/// has no exact integer form; outside that range, or for any non-Number
/// mismatch, it falls back to serde's derived `PartialEq`.
pub(crate) fn values_semantically_eq(a: &serde_json::Value, b: &serde_json::Value) -> bool {
    use serde_json::Value;
    match (a, b) {
        (Value::Object(ma), Value::Object(mb)) => {
            ma.len() == mb.len()
                && ma
                    .iter()
                    .all(|(k, va)| mb.get(k).is_some_and(|vb| values_semantically_eq(va, vb)))
        }
        (Value::Array(xa), Value::Array(xb)) => {
            xa.len() == xb.len()
                && xa
                    .iter()
                    .zip(xb.iter())
                    .all(|(va, vb)| values_semantically_eq(va, vb))
        }
        (Value::Number(na), Value::Number(nb)) => {
            if na == nb {
                return true;
            }
            // Variants differ (one PosInt/NegInt, the other Float, or the pair
            // straddles PosInt/NegInt with mismatched sign representation).
            // Compare numerically only when any integer operand is exactly
            // representable as f64; otherwise trust the exact comparison above.
            let ia = na
                .as_i64()
                .map(|v| v as i128)
                .or_else(|| na.as_u64().map(|v| v as i128));
            let ib = nb
                .as_i64()
                .map(|v| v as i128)
                .or_else(|| nb.as_u64().map(|v| v as i128));
            match (ia, ib) {
                // Both sides parse as integers (PosInt/NegInt pair): i128 holds
                // every i64/u64 value without loss, so compare exactly. Never
                // fall through to f64 here -- two distinct integers past 2^53
                // (e.g. 2^62 vs 2^62 + 1) alias to the same f64 and would
                // falsely compare equal, which is an OCC bypass (a stale
                // pre-image would match a genuinely different stored value).
                (Some(va), Some(vb)) => va == vb,
                // Genuinely mixed case: one side is an integer, the other a
                // Float. f64 comparison is unavoidable here since the Float
                // side has no exact integer representation; only exact when
                // the integer side is within f64's exact range.
                (Some(v), None) | (None, Some(v))
                    if v.unsigned_abs() > MAX_EXACT_F64_INT as u128 =>
                {
                    false
                }
                _ => match (na.as_f64(), nb.as_f64()) {
                    (Some(fa), Some(fb)) => fa == fb,
                    _ => false,
                },
            }
        }
        _ => a == b,
    }
}

#[cfg(test)]
mod tests;
