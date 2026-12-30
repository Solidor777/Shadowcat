//! What a person's own change did, kept with the change in the event log so it can be put back.
//!
//! A logged change holds the values the browser sent. They do not tell a missing key from a key
//! that held `null`, and they do not name what the server added. The record holds both. It stays
//! on the server: `StoredCommand` is reduced to its command before anything is sent.

// Ratchet: every item in this module must carry a doc comment, enforced by
// the two deny attributes below.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};
use uuid::Uuid;

use crate::data::asset::removal::RemovedAsset;
use crate::data::command::{values_semantically_eq, FieldChange, Operation};
use crate::data::document::Document;
use crate::data::engine::derived_engine_paths;
use crate::data::permission::TOKEN_DOC_TYPE;
use crate::data::validation::escape_token;
use crate::data::DataError;

/// The keys of a stored document that are never traced: the time of the last write, which every
/// write sets anew, and the parent, which only an `Operation::Move` changes and which that
/// operation holds in both directions.
const UNTRACED: [&str; 2] = ["updated_at", "parent_id"];

/// How many of their changes in a world a person can put back: the latest ones, all their tabs
/// counted together. An undo or a redo is part of the change it began with.
pub const UNDO_KEPT: usize = 100;

/// The key that holds an instance's snapshot of its template. It is traced and written whole: no
/// path below it can be written.
const SNAPSHOT: &str = "base";

/// The key that holds a document's embedded collections.
const EMBEDDED: &str = "embedded";

/// What kind of change a record belongs to.
///
/// # Examples
///
/// ```
/// use shadowcat::data::undo_record::UndoKind;
///
/// /// Whether a person can take the change back by itself.
/// fn stands_alone(kind: UndoKind) -> bool {
///     !matches!(kind, UndoKind::SpentFor { .. } | UndoKind::Hop { .. })
/// }
/// assert!(stands_alone(UndoKind::Own));
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UndoKind {
    /// A change the person sent themselves.
    Own,
    /// A pull from a template or the revert of a copy (`ws::conn::merge_intents`).
    Merge,
    /// A push of a template into its copies.
    Push,
    /// The new position a move gave a token.
    Move,
    /// A door that the person turned (`Room::toggle_door`).
    Door,
    /// A region that the person placed from a module's declaration (`Room::place_declared`).
    Placed {
        /// The token the placement was cast from, when the request named one.
        caster: Option<Uuid>,
    },
    /// The hop of a portal the person chose for a token (`Room::handle_choose_portal`).
    Portal,
    /// The hop of a fixed portal that a region gave a token. It is never taken back on its own.
    Hop {
        /// The number of the change that moved the token onto the portal, which the hop is taken
        /// back with. `None` when the token was sent away where it stood: at a turn or round, or
        /// by a region that another token carries.
        after: Option<i64>,
    },
    /// The movement that a move spent (`UndoRecord::spent`). It is taken back with that move and
    /// never on its own.
    SpentFor {
        /// The number of the change that holds the move's new positions.
        seq: i64,
    },
    /// A change that put another one back, or did it again.
    Reversal {
        /// The number of the person's first change.
        root: i64,
        /// Whether that first change is now taken back.
        undone: bool,
    },
}

impl UndoKind {
    /// Whether a change of this kind is an item of its own in the person's history, and not part of
    /// another one.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::undo_record::UndoKind;
    ///
    /// assert!(UndoKind::Own.is_first_change());
    /// assert!(!UndoKind::Hop { after: Some(4) }.is_first_change());
    /// ```
    pub fn is_first_change(self) -> bool {
        match self {
            Self::Own
            | Self::Merge
            | Self::Push
            | Self::Move
            | Self::Door
            | Self::Placed { .. }
            | Self::Portal => true,
            Self::Hop { .. } | Self::SpentFor { .. } | Self::Reversal { .. } => false,
        }
    }
}

/// The movement a combatant spent on the move of one token.
///
/// # Examples
///
/// ```
/// use shadowcat::data::undo_record::Spent;
///
/// let combatant = uuid::Uuid::nil();
/// let token = uuid::Uuid::nil();
/// let spent = Spent { token, combatant, amount: 5.0, round: 1, turn: Some(combatant) };
/// assert_eq!(spent.turn, Some(spent.combatant)); // it was the mover's own turn
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Spent {
    /// The token that moved.
    pub token: Uuid,
    /// The combatant whose resource went down.
    pub combatant: Uuid,
    /// How much the resource went down by: less than the way cost when it reached zero.
    pub amount: f64,
    /// The combat's round at the move.
    pub round: u32,
    /// The combatant whose turn it was at the move.
    pub turn: Option<Uuid>,
}

/// What one change did, beyond what its operations say.
///
/// # Examples
///
/// ```
/// use shadowcat::data::undo_record::{UndoKind, UndoRecord};
///
/// let record: UndoRecord = serde_json::from_str(r#"{ "kind": "own" }"#).unwrap();
/// assert_eq!(record.kind, UndoKind::Own);
/// assert!(record.docs.is_empty()); // an empty part is left out of the JSON
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UndoRecord {
    /// What kind of change it is.
    pub kind: UndoKind,
    /// The documents that were there before and after and hold something else now.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub docs: Vec<DocTrace>,
    /// The documents that only the server's own operations changed.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub by_server: Vec<Uuid>,
    /// The files that left a deleted folder, in the order the folders were deleted.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<MovedFiles>,
    /// The assets the change deleted.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub removed: Vec<RemovedAsset>,
    /// The assets the change brought back.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub restored: Vec<Uuid>,
    /// The movement that the change spent (`UndoKind::SpentFor`), gave back or spent again
    /// (`UndoKind::Reversal`), one entry for each token.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub spent: Vec<Spent>,
}

/// The files that left one deleted folder.
///
/// # Examples
///
/// ```
/// use shadowcat::data::undo_record::MovedFiles;
///
/// /// How many files a deletion moved.
/// fn count(files: &[MovedFiles]) -> usize {
///     files.iter().map(|moved| moved.assets.len()).sum()
/// }
/// assert_eq!(count(&[]), 0);
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MovedFiles {
    /// The deleted folder.
    pub folder: Uuid,
    /// The folder the files went to; `None` is the top level.
    pub to: Option<Uuid>,
    /// The files.
    pub assets: Vec<Uuid>,
}

/// What one change did to one document.
///
/// # Examples
///
/// ```
/// use shadowcat::data::undo_record::DocTrace;
///
/// /// Whether the change moved a token.
/// fn moved(trace: &DocTrace) -> bool {
///     trace.place.is_some()
/// }
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DocTrace {
    /// The document.
    pub doc: Uuid,
    /// The values that differ.
    pub fields: Vec<FieldTrace>,
    /// Where a token stood before, when the change moved it, also only to another scene.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place: Option<Place>,
}

/// One value that a change replaced.
///
/// # Examples
///
/// ```
/// use shadowcat::data::undo_record::FieldTrace;
///
/// let held_null: FieldTrace = serde_json::from_str(r#"{ "path": "/name", "before": null }"#).unwrap();
/// assert_eq!(held_null.before, Some(serde_json::Value::Null));
/// assert_eq!(held_null.after, None); // the key is gone
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FieldTrace {
    /// Where the value is. Inside an embedded collection the path holds the child's id in place of
    /// its position.
    pub path: String,
    /// The value before. `None` means the key was not there, `Some(Value::Null)` that it held
    /// `null`.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub before: Option<Value>,
    /// The value after, read as `before` is.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub after: Option<Value>,
    /// The position of an embedded child that was added or removed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub index: Option<u32>,
}

/// Where a token stands.
///
/// # Examples
///
/// ```
/// use shadowcat::data::undo_record::Place;
///
/// let place = Place { scene: uuid::Uuid::nil(), x: 50.0, y: 50.0, elevation: None };
/// assert!(place.elevation.is_none()); // on the ground
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Place {
    /// The scene it is on.
    pub scene: Uuid,
    /// Its x position.
    pub x: f64,
    /// Its y position.
    pub y: f64,
    /// Its height above the ground, when it has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub elevation: Option<f64>,
}

/// Reads a key that is there as `Some`, also when it holds `null`: the derived reader turns a
/// `null` into `None`, which means here that the key was absent.
///
/// # Examples
///
/// ```text
/// #[serde(default, deserialize_with = "present")]
/// before: Option<Value>,
/// ```
fn present<'de, D: Deserializer<'de>>(from: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(from).map(Some)
}

/// Whether two values that may be absent are the same.
///
/// # Examples
///
/// ```text
/// assert!(!same(None, Some(&Value::Null)));
/// ```
pub(crate) fn same(a: Option<&Value>, b: Option<&Value>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => values_semantically_eq(a, b),
        _ => false,
    }
}

/// The keys of either object, each once, those of `a` first.
///
/// # Examples
///
/// ```text
/// for key in keys(before, after) { … }
/// ```
fn keys<'a>(a: &'a Map<String, Value>, b: &'a Map<String, Value>) -> Vec<&'a String> {
    a.keys()
        .chain(b.keys().filter(|key| !a.contains_key(*key)))
        .collect()
}

/// The ids of a list of embedded documents, in order. `None` when one has no id or two share one,
/// so that the list cannot be matched by id.
///
/// # Examples
///
/// ```text
/// let ids = child_ids(&list)?;
/// ```
fn child_ids(list: &[Value]) -> Option<Vec<&str>> {
    let mut seen = HashSet::new();
    list.iter()
        .map(|child| {
            child
                .get("id")
                .and_then(Value::as_str)
                .filter(|id| seen.insert(*id))
        })
        .collect()
}

/// What differs between two stored forms of one document, without `updated_at` and `parent_id`.
///
/// It goes down through objects and stops at the first value that differs, so a list is one value,
/// and so is an object that was made or taken away. The children of an embedded collection are
/// matched by id. A value the server works out from others (`derived_engine_paths`) is left out: it
/// is worked out again when its source is put back.
///
/// # Examples
///
/// ```text
/// let fields = trace(&serde_json::to_value(&before)?, &serde_json::to_value(&after)?);
/// ```
pub(crate) fn trace(before: &Value, after: &Value) -> Vec<FieldTrace> {
    let mut out = Vec::new();
    trace_document("", before, after, &mut out);
    out
}

/// `trace` for the document at `at`, the root or an embedded child.
///
/// # Examples
///
/// ```text
/// trace_document("/embedded/items/<id>", old, new, &mut out);
/// ```
fn trace_document(at: &str, before: &Value, after: &Value, out: &mut Vec<FieldTrace>) {
    let (Value::Object(old), Value::Object(new)) = (before, after) else {
        trace_value(at, Some(before), Some(after), &[], out);
        return;
    };
    let doc_type = after.get("doc_type").and_then(Value::as_str).unwrap_or("");
    let derived: Vec<String> = derived_engine_paths(doc_type)
        .iter()
        .map(|path| format!("{at}{path}"))
        .collect();
    for key in keys(old, new) {
        if UNTRACED.contains(&key.as_str()) {
            continue;
        }
        let path = format!("{at}/{}", escape_token(key));
        let (old, new) = (old.get(key), new.get(key));
        if key == EMBEDDED {
            trace_collections(&path, old, new, out);
        } else if key == SNAPSHOT {
            if !same(old, new) {
                out.push(FieldTrace {
                    path,
                    before: old.cloned(),
                    after: new.cloned(),
                    index: None,
                });
            }
        } else {
            trace_value(&path, old, new, &derived, out);
        }
    }
}

/// `trace` for one value; `derived` names the paths that are left out.
///
/// # Examples
///
/// ```text
/// trace_value("/system", old.get("system"), new.get("system"), &derived, &mut out);
/// ```
fn trace_value(
    at: &str,
    before: Option<&Value>,
    after: Option<&Value>,
    derived: &[String],
    out: &mut Vec<FieldTrace>,
) {
    if same(before, after) || derived.iter().any(|path| path == at) {
        return;
    }
    if let (Some(Value::Object(old)), Some(Value::Object(new))) = (before, after) {
        for key in keys(old, new) {
            let path = format!("{at}/{}", escape_token(key));
            trace_value(&path, old.get(key), new.get(key), derived, out);
        }
        return;
    }
    out.push(FieldTrace {
        path: at.to_string(),
        before: before.cloned(),
        after: after.cloned(),
        index: None,
    });
}

/// `trace` for the embedded collections of a document. A collection that is not there reads as an
/// empty one, so the first child of a new collection is an entry of its own.
///
/// # Examples
///
/// ```text
/// trace_collections("/embedded", old.get("embedded"), new.get("embedded"), &mut out);
/// ```
fn trace_collections(
    at: &str,
    before: Option<&Value>,
    after: Option<&Value>,
    out: &mut Vec<FieldTrace>,
) {
    let none = Map::new();
    let old = before.and_then(Value::as_object).unwrap_or(&none);
    let new = after.and_then(Value::as_object).unwrap_or(&none);
    for key in keys(old, new) {
        let path = format!("{at}/{}", escape_token(key));
        let (old, new) = (old.get(key), new.get(key));
        if !same(old, new) && !trace_children(&path, old, new, out) {
            trace_value(&path, old, new, &[], out);
        }
    }
}

/// The children of an embedded collection, none when it is not there. `None` for a value that is
/// no list.
///
/// # Examples
///
/// ```text
/// let old = children_of(before)?;
/// ```
fn children_of(collection: Option<&Value>) -> Option<&[Value]> {
    match collection {
        None => Some(&[]),
        Some(Value::Array(children)) => Some(children),
        Some(_) => None,
    }
}

/// `trace` for one embedded collection, child by child. `false`, with nothing added, when its
/// children cannot be matched by id or when those that stayed changed their order: the collection
/// is one value then.
///
/// # Examples
///
/// ```text
/// let matched = trace_children("/embedded/items", old, new, &mut out);
/// ```
fn trace_children(
    at: &str,
    before: Option<&Value>,
    after: Option<&Value>,
    out: &mut Vec<FieldTrace>,
) -> bool {
    let (Some(old), Some(new)) = (children_of(before), children_of(after)) else {
        return false;
    };
    let (Some(old_ids), Some(new_ids)) = (child_ids(old), child_ids(new)) else {
        return false;
    };
    let stayed = |ids: &[&str], other: &[&str]| -> Vec<String> {
        ids.iter()
            .filter(|id| other.contains(id))
            .map(|id| id.to_string())
            .collect()
    };
    if stayed(&old_ids, &new_ids) != stayed(&new_ids, &old_ids) {
        return false;
    }
    for (index, (id, child)) in old_ids.iter().zip(old).enumerate() {
        let path = format!("{at}/{}", escape_token(id));
        match new_ids.iter().position(|other| other == id) {
            Some(now) => trace_document(&path, child, &new[now], out),
            None => out.push(FieldTrace {
                path,
                before: Some(child.clone()),
                after: None,
                index: Some(index as u32),
            }),
        }
    }
    for (index, (id, child)) in new_ids.iter().zip(new).enumerate() {
        if !old_ids.contains(id) {
            out.push(FieldTrace {
                path: format!("{at}/{}", escape_token(id)),
                before: None,
                after: Some(child.clone()),
                index: Some(index as u32),
            });
        }
    }
    true
}

/// Where a stored token stands; `None` for a document that has no position on a scene.
///
/// # Examples
///
/// ```text
/// let from = place_of(&serde_json::to_value(&token)?);
/// ```
fn place_of(token: &Value) -> Option<Place> {
    let number = |at: &str| token.pointer(at).and_then(Value::as_f64);
    Some(Place {
        scene: token.get("parent_id")?.as_str()?.parse().ok()?,
        x: number("/engine/x")?,
        y: number("/engine/y")?,
        elevation: number("/engine/elevation"),
    })
}

/// The changes that turn `current` into `target`, as one `Operation::Update` writes them. Every
/// `old` is the present value. `updated_at` and `parent_id` are left alone, as `trace` leaves them.
///
/// A list is written whole. An embedded collection is written child by child when both hold the
/// same children in the same order, else whole.
///
/// # Examples
///
/// ```text
/// let changes = changes_between(&serde_json::to_value(&stored)?, &wanted);
/// ```
pub(crate) fn changes_between(current: &Value, target: &Value) -> Vec<FieldChange> {
    let mut out = Vec::new();
    document_changes("", current, target, &mut out);
    out
}

/// `changes_between` for the document at `at`, the root or an embedded child.
///
/// # Examples
///
/// ```text
/// document_changes("/embedded/items/0", now, wanted, &mut out);
/// ```
fn document_changes(at: &str, current: &Value, target: &Value, out: &mut Vec<FieldChange>) {
    let (Value::Object(now), Value::Object(wanted)) = (current, target) else {
        value_changes(at, Some(current), Some(target), out);
        return;
    };
    for key in keys(now, wanted) {
        if UNTRACED.contains(&key.as_str()) {
            continue;
        }
        let path = format!("{at}/{}", escape_token(key));
        let (now, wanted) = (now.get(key), wanted.get(key));
        match (key.as_str(), now, wanted) {
            (EMBEDDED, Some(Value::Object(now)), Some(Value::Object(wanted))) => {
                for name in keys(now, wanted) {
                    let path = format!("{path}/{}", escape_token(name));
                    children_changes(&path, now.get(name), wanted.get(name), out);
                }
            }
            (SNAPSHOT, ..) if !same(now, wanted) => out.push(change(&path, now, wanted)),
            (SNAPSHOT, ..) => {}
            _ => value_changes(&path, now, wanted, out),
        }
    }
}

/// `changes_between` for one embedded collection.
///
/// # Examples
///
/// ```text
/// children_changes("/embedded/items", now.get("items"), wanted.get("items"), &mut out);
/// ```
fn children_changes(
    at: &str,
    current: Option<&Value>,
    target: Option<&Value>,
    out: &mut Vec<FieldChange>,
) {
    if let (Some(Value::Array(now)), Some(Value::Array(wanted))) = (current, target) {
        let ids = child_ids(now);
        if ids.is_some() && ids == child_ids(wanted) {
            for (index, (now, wanted)) in now.iter().zip(wanted).enumerate() {
                document_changes(&format!("{at}/{index}"), now, wanted, out);
            }
            return;
        }
    }
    if !same(current, target) {
        out.push(change(at, current, target));
    }
}

/// `changes_between` for one value.
///
/// # Examples
///
/// ```text
/// value_changes("/system", now.get("system"), wanted.get("system"), &mut out);
/// ```
fn value_changes(
    at: &str,
    current: Option<&Value>,
    target: Option<&Value>,
    out: &mut Vec<FieldChange>,
) {
    if same(current, target) {
        return;
    }
    if let (Some(Value::Object(now)), Some(Value::Object(wanted))) = (current, target) {
        for key in keys(now, wanted) {
            let path = format!("{at}/{}", escape_token(key));
            value_changes(&path, now.get(key), wanted.get(key), out);
        }
        return;
    }
    out.push(change(at, current, target));
}

/// The change that puts `target` at `path`, or takes the key away when there is none.
///
/// # Examples
///
/// ```text
/// out.push(change("/system/hp", Some(&now), None));
/// ```
fn change(path: &str, current: Option<&Value>, target: Option<&Value>) -> FieldChange {
    FieldChange {
        path: path.to_string(),
        old: current.cloned().unwrap_or(Value::Null),
        new: target.cloned().unwrap_or(Value::Null),
        remove: target.is_none(),
    }
}

/// Whether `path` is one of the values that say where on its scene a token is.
///
/// # Examples
///
/// ```text
/// assert!(is_place("/engine/x") && !is_place("/engine/rotation"));
/// ```
pub(crate) fn is_place(path: &str) -> bool {
    matches!(path, "/engine/x" | "/engine/y" | "/engine/elevation")
}

/// Gathers a record while a change is written.
pub(crate) struct UndoDraft {
    /// What kind of change it is.
    kind: UndoKind,
    /// The documents the change was sent for; every other one is the server's own doing.
    sent: HashSet<Uuid>,
    /// Each document as it was when the first write reached it.
    before: HashMap<Uuid, Value>,
    /// The files that left a deleted folder so far.
    files: Vec<MovedFiles>,
    /// The assets deleted.
    removed: Vec<RemovedAsset>,
    /// The assets brought back.
    restored: Vec<Uuid>,
}

impl UndoDraft {
    /// Starts a record for a change that was sent as `ops`, before the server adds its own.
    ///
    /// # Examples
    ///
    /// ```text
    /// let mut draft = tag.undo.map(|kind| UndoDraft::new(kind, &ops));
    /// ```
    pub(crate) fn new(kind: UndoKind, ops: &[Operation]) -> Self {
        let sent = ops
            .iter()
            .map(|op| match op {
                Operation::Create { doc } | Operation::Delete { doc } => doc.id,
                Operation::Update { doc_id, .. } | Operation::Move { doc_id, .. } => *doc_id,
            })
            .collect();
        Self {
            kind,
            sent,
            before: HashMap::new(),
            files: Vec::new(),
            removed: Vec::new(),
            restored: Vec::new(),
        }
    }

    /// Adds the assets the change deleted and those it brought back.
    ///
    /// # Examples
    ///
    /// ```text
    /// draft.assets(removed, restored);
    /// ```
    pub(crate) fn assets(&mut self, removed: Vec<RemovedAsset>, restored: Vec<Uuid>) {
        self.removed = removed;
        self.restored = restored;
    }

    /// Keeps the stored form of a document that is about to be written. Only the first call for a
    /// document counts.
    ///
    /// # Examples
    ///
    /// ```text
    /// draft.keep(&stored)?;
    /// ```
    pub(crate) fn keep(&mut self, doc: &Document) -> Result<(), DataError> {
        if let std::collections::hash_map::Entry::Vacant(slot) = self.before.entry(doc.id) {
            slot.insert(serde_json::to_value(doc)?);
        }
        Ok(())
    }

    /// Adds the files that left a deleted folder.
    ///
    /// # Examples
    ///
    /// ```text
    /// draft.files_moved(Self::delete_document_tx(&mut tx, doc.id).await?);
    /// ```
    pub(crate) fn files_moved(&mut self, moved: Option<MovedFiles>) {
        self.files.extend(moved);
    }

    /// The record of the finished change. `ops` are the operations as they are logged and `after`
    /// the documents as they are now.
    ///
    /// A document the change also created or deleted has no trace: that operation holds all of it.
    ///
    /// # Examples
    ///
    /// ```text
    /// let record = draft.finish(&sequenced.ops, &post_images)?;
    /// ```
    pub(crate) fn finish(
        self,
        ops: &[Operation],
        after: &HashMap<Uuid, Document>,
    ) -> Result<UndoRecord, DataError> {
        let mut whole = HashSet::new();
        let mut updated = Vec::new();
        let mut reparented = HashSet::new();
        let mut by_server = Vec::new();
        let (mut seen, mut named) = (HashSet::new(), HashSet::new());
        for op in ops {
            let id = match op {
                Operation::Create { doc } | Operation::Delete { doc } => {
                    whole.insert(doc.id);
                    doc.id
                }
                Operation::Update { doc_id, .. } => {
                    if seen.insert(*doc_id) {
                        updated.push(*doc_id);
                    }
                    *doc_id
                }
                Operation::Move { doc_id, .. } => {
                    reparented.insert(*doc_id);
                    let token = after
                        .get(doc_id)
                        .is_some_and(|doc| doc.doc_type == TOKEN_DOC_TYPE);
                    if token && seen.insert(*doc_id) {
                        updated.push(*doc_id);
                    }
                    *doc_id
                }
            };
            if !self.sent.contains(&id) && named.insert(id) {
                by_server.push(id);
            }
        }
        let mut docs = Vec::new();
        for id in updated {
            let (Some(before), Some(now)) = (self.before.get(&id), after.get(&id)) else {
                continue;
            };
            if whole.contains(&id) {
                continue;
            }
            let fields = trace(before, &serde_json::to_value(now)?);
            let moved = now.doc_type == TOKEN_DOC_TYPE
                && (reparented.contains(&id)
                    || fields.iter().any(|field| is_place(field.path.as_str())));
            if fields.is_empty() && !moved {
                continue;
            }
            docs.push(DocTrace {
                doc: id,
                fields,
                place: if moved { place_of(before) } else { None },
            });
        }
        Ok(UndoRecord {
            kind: self.kind,
            docs,
            by_server,
            files: self.files,
            removed: self.removed,
            restored: self.restored,
            spent: Vec::new(),
        })
    }
}

#[cfg(test)]
mod tests;
