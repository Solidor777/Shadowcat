//! This module is the authorization and redaction core: it resolves access and filters documents
//! and commands per recipient.

// Ratchet: every item in this module must carry a doc comment, enforced by
// the two deny attributes below.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::{BTreeSet, HashMap};

use uuid::Uuid;

use crate::data::command::{Command, FieldChange, Operation};
use crate::data::document::{
    CapabilityGrants, CapabilityRequirement, DocRole, Document, OwnerStanding, PermissionSet,
    RoleCapabilities, RoleCaps, Visibility, WorldCapDefaults, WorldRole,
};
use crate::data::engine::OwnerTokenControls;
use crate::data::membership::PermissionContext;
use crate::data::repository::Repository;
use crate::data::snapshot::{CommandSnapshot, OpSnapshot};
use crate::data::DataError;
use crate::merge::bands::{EmbeddedBaseChild, MergeBase, StoredBase};
use crate::ws::room::Room;

pub mod cap {
    //! This module names the built-in capabilities the server understands.
    //!
    //! Modules may grant additional namespaced capabilities (`<ns>:<verb>`); the server treats
    //! those as strings and `Access::has` looks a capability up by that string.

    /// See the document at all (whole-doc egress gate).
    pub const READ: &str = "core:read";
    /// Write `/name`, `/engine/…`, `/system/…` field paths.
    pub const WRITE_FIELDS: &str = "core:write_fields";
    /// Add/remove/replace embedded child documents.
    pub const MANAGE_EMBEDDED: &str = "core:manage_embedded";
    /// Delete the document.
    pub const DELETE: &str = "core:delete";
    /// Write `/permissions` and `/owner`.
    pub const EDIT_PERMISSIONS: &str = "core:edit_permissions";
    /// World-level: create a document of a doc_type (no document exists yet,
    /// so this is granted via `RoleCaps`, never per-document).
    pub const CREATE: &str = "core:create";
}

/// The `doc_type` whose ownership resolves through a link to an actor document.
pub const TOKEN_DOC_TYPE: &str = "token";

/// The actor document a token LINKS to (`engine.actor_id`), or `None` for a raw
/// or INSTANCED token. THE definition of the link rule, which the client's
/// `resolveTokenActor` mirrors as a preview: only `engine.actor_id` is a link —
/// an instanced token's `embedded.actor[0]` is a frozen placement-time copy and
/// is deliberately NOT a link, so it can never re-derive ownership from stale
/// embedded state.
/// # Examples
///
/// ```
/// use shadowcat::data::document::Document;
/// use shadowcat::data::permission::token_actor_link;
///
/// let token: Document = serde_json::from_value(serde_json::json!({
///     "id": "00000000-0000-0000-0000-000000000001",
///     "scope": { "kind": "world", "world_id": "00000000-0000-0000-0000-0000000000aa" },
///     "doc_type": "token",
///     "schema_version": 1,
///     "engine": { "x": 0.0, "y": 0.0, "actor_id": "00000000-0000-0000-0000-000000000002" },
///     "system": {},
///     "created_at": 0,
///     "updated_at": 0
/// })).unwrap();
/// // Only a `token`'s engine.actor_id is a link; other doc_types yield None.
/// assert!(token_actor_link(&token).is_some());
/// ```
pub fn token_actor_link(doc: &Document) -> Option<Uuid> {
    if doc.doc_type != TOKEN_DOC_TYPE {
        return None;
    }
    doc.engine
        .as_ref()?
        .get("actor_id")?
        .as_str()
        .and_then(|s| Uuid::parse_str(s).ok())
}

/// The user a document effectively belongs to — the SINGLE ownership rule every
/// consumer (write authz, scene vision/mask ownership, redaction) resolves
/// through. A second, divergent notion of "owner" is a fork; there is one.
///
/// `doc.owner` is the explicit per-document override (`None` means unset, never
/// a sentinel colliding with a real user id). A `token` with no override
/// inherits its LINKED actor's owner, resolved LIVE on every call — nothing is
/// stamped, so re-assigning an actor's owner re-owns every linked token at once.
///
/// Fail-closed: no link, a dangling link (`linked_actor: None`), a
/// `linked_actor` that is not the document `token_actor_link` names or lives
/// in a different scope, and an unowned actor all resolve to `None` — no
/// owner, therefore no owner-derived capability. Degenerate input
/// under-permits, never default-allows.
///
/// `linked_actor` MUST be the document `token_actor_link(doc)` names; the
/// identity/type re-check below rejects any other document rather than trusting
/// the caller's join.
/// # Examples
///
/// ```
/// use shadowcat::data::document::Document;
/// use shadowcat::data::permission::effective_owner;
///
/// let mut token: Document = serde_json::from_value(serde_json::json!({
///     "id": "00000000-0000-0000-0000-000000000001",
///     "scope": { "kind": "world", "world_id": "00000000-0000-0000-0000-0000000000aa" },
///     "doc_type": "token",
///     "schema_version": 1,
///     "system": {},
///     "created_at": 0,
///     "updated_at": 0
/// })).unwrap();
///
/// // No own owner, no link, no actor: unowned.
/// assert_eq!(effective_owner(&token, None), None);
/// // The token's OWN owner always wins over any linked actor's.
/// let user = uuid::Uuid::new_v4();
/// token.owner = Some(user);
/// assert_eq!(effective_owner(&token, None), Some(user));
/// ```
pub fn effective_owner(doc: &Document, linked_actor: Option<&Document>) -> Option<Uuid> {
    if let Some(own) = doc.owner {
        return Some(own);
    }
    let link = token_actor_link(doc)?;
    let actor = linked_actor?;
    if actor.id != link || actor.doc_type != "actor" || actor.scope != doc.scope {
        return None;
    }
    actor.owner
}

/// `effective_owner` joined through a caller-supplied in-memory actor source
/// (the room's `SceneEcs` actor table on the WS/HTTP write-read hot paths, or
/// `|_| None` where no such table exists). Never queries the pool — egress
/// relies on this no-pool-query-on-hot-path property.
///
/// # Examples
///
/// ```
/// use shadowcat::data::document::Document;
/// use shadowcat::data::permission::effective_owner_via;
///
/// let token: Document = serde_json::from_value(serde_json::json!({
///     "id": "00000000-0000-0000-0000-000000000001",
///     "scope": { "kind": "world", "world_id": "00000000-0000-0000-0000-0000000000aa" },
///     "doc_type": "token",
///     "schema_version": 1,
///     "system": {},
///     "created_at": 0,
///     "updated_at": 0
/// })).unwrap();
///
/// // No in-memory actor table entries: `|_| None` -- no link, no owner.
/// assert_eq!(effective_owner_via(&token, &|_: &uuid::Uuid| None), None);
/// ```
pub fn effective_owner_via<'a>(
    doc: &Document,
    actor_lookup: &impl Fn(&Uuid) -> Option<&'a Document>,
) -> Option<Uuid> {
    let linked = token_actor_link(doc).and_then(|l| actor_lookup(&l));
    effective_owner(doc, linked)
}

/// A document's current state, as loaded for redaction: its live envelope plus its
/// `documents.created_seq` generation marker. The marker is compared against
/// `OpSnapshot::created_seq_at_commit` to detect a document id reused since a replayed
/// command's commit (the id was deleted and a new document created at the same id).
///
/// # Examples
///
/// ```
/// use shadowcat::data::document::Document;
/// use shadowcat::data::permission::CurrentDoc;
///
/// let doc: Document = serde_json::from_value(serde_json::json!({
///     "id": "00000000-0000-0000-0000-000000000001",
///     "scope": { "kind": "world", "world_id": "00000000-0000-0000-0000-0000000000aa" },
///     "doc_type": "item",
///     "schema_version": 1,
///     "system": {},
///     "created_at": 0,
///     "updated_at": 0
/// })).unwrap();
/// let current = CurrentDoc { doc, created_seq: 1 };
/// assert_eq!(current.created_seq, 1);
/// ```
pub struct CurrentDoc {
    /// The document's current envelope.
    pub doc: Document,
    /// `documents.created_seq` — this id's current generation marker.
    pub created_seq: i64,
}

/// Current documents for every `Update`, `Create`, and `Delete` op in `cmd`, keyed by the op's
/// own doc_id (a `Create`'s newly-created id; an `Update`/`Delete`'s existing target). A missing
/// key means the document does not currently exist at that id; `filter_command` drops the
/// corresponding op. The whole-document commit∧current access gate applies uniformly to all three
/// op kinds (see `filter_command`'s doc comment), so `Create`/`Delete` need a current-state read
/// just as `Update` does — the gate cannot be evaluated for any of the three without one. Hoisted
/// out of the redaction core so it can be awaited ONCE, before any scene-guard scope is entered —
/// one pool read per distinct doc_id in `cmd`, per recipient.
///
/// # Examples
///
/// ```
/// use shadowcat::data::command::{Command, Operation};
/// use shadowcat::data::permission::load_current_docs;
/// use shadowcat::data::sqlite::SqliteRepository;
///
/// # #[tokio::main] async fn main() {
/// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
/// let missing_id = uuid::Uuid::new_v4();
/// let cmd = Command {
///     seq: 1,
///     world_id: uuid::Uuid::new_v4(),
///     author: uuid::Uuid::new_v4(),
///     ts: 0,
///     ops: vec![Operation::Update { doc_id: missing_id, changes: vec![] }],
/// };
/// let current = load_current_docs(&repo, &cmd).await;
/// assert!(!current.contains_key(&missing_id)); // no such document exists
/// # }
/// ```
pub async fn load_current_docs(repo: &dyn Repository, cmd: &Command) -> HashMap<Uuid, CurrentDoc> {
    let mut out = HashMap::new();
    for op in &cmd.ops {
        let doc_id = match op {
            Operation::Update { doc_id, .. } => *doc_id,
            Operation::Create { doc } => doc.id,
            Operation::Delete { doc } => doc.id,
            Operation::Move { doc_id, .. } => *doc_id,
        };
        if let std::collections::hash_map::Entry::Vacant(e) = out.entry(doc_id) {
            if let Ok(Some((doc, created_seq))) = repo.get_document_with_created_seq(doc_id).await {
                e.insert(CurrentDoc { doc, created_seq });
            }
        }
    }
    out
}

/// A `CommandSnapshot` for `cmd` whose commit-time state mirrors `current`'s live state, scoped
/// to the single recipient named by `ctx`. Its sole caller is `filter_for_caller`, for the changes
/// that a request has just made: those `http::routes::write_ops` returns, and those the agent door
/// lists in the answer of a tool call. They carry no persisted commit-time snapshot, and they are
/// shown by the rights that hold when the answer is written. A tool call can make several changes,
/// some of them by the server (the effects of a region), so for the earlier ones that is a moment
/// after they were stored: the caller sees no more than a read of the documents would show now. `ws::conn`'s live-broadcast and
/// replay paths instead carry the real, persisted commit-time snapshot end to end
/// (`ws::conn::send_filtered_event` reads `StoredCommand.snapshot` directly) and never call this
/// function. `world_gm_at_commit` carries exactly the one entry `filter_command` ever looks up
/// for a given `ctx`: `ctx.user_id -> (ctx.world_role == WorldRole::Gm)`.
///
/// ASSUMPTION, not a guarantee: `permissions_before_commit`/`owner_before_commit` are left
/// `None`, so `filter_command`'s READ-transition rule never fires for this recipient's own
/// read-back. This relies on the author's write already having current READ on the document by
/// the time it succeeded — true for the ordinary case (the write itself required at least
/// `cap::WRITE_FIELDS`, which every built-in `DocRole` floor pairs with `cap::READ`), but NOT
/// airtight against a deployment granting `cap::EDIT_PERMISSIONS` via `capabilities.by_user`/
/// `by_role` without `cap::READ` alongside it — an author whose own write flips their OWN READ
/// from denied to granted would see their read-back silently no-op client-side once, since no
/// transition is synthesized here.
///
/// # Examples
///
/// ```
/// use shadowcat::data::command::{Command, Operation};
/// use shadowcat::data::document::WorldRole;
/// use shadowcat::data::membership::PermissionContext;
/// use shadowcat::data::permission::mirror_current_snapshot;
///
/// let missing_id = uuid::Uuid::new_v4();
/// let cmd = Command {
///     seq: 1,
///     world_id: uuid::Uuid::new_v4(),
///     author: uuid::Uuid::new_v4(),
///     ts: 0,
///     ops: vec![Operation::Update { doc_id: missing_id, changes: vec![] }],
/// };
/// let ctx = PermissionContext { user_id: uuid::Uuid::new_v4(), world_role: WorldRole::Gm };
/// let current = std::collections::HashMap::new();
/// let snapshot = mirror_current_snapshot(&cmd, &ctx, &current, &|_: &uuid::Uuid| None);
/// // No current document at that id -> no snapshot recorded for the op.
/// assert!(snapshot.per_op[0].is_none());
/// ```
pub fn mirror_current_snapshot<'a>(
    cmd: &Command,
    ctx: &PermissionContext,
    current: &HashMap<Uuid, CurrentDoc>,
    actor_lookup: &impl Fn(&Uuid) -> Option<&'a Document>,
) -> CommandSnapshot {
    let mut per_op = Vec::with_capacity(cmd.ops.len());
    for op in &cmd.ops {
        let target_doc: Option<&Document> = match op {
            Operation::Update { doc_id, .. } => current.get(doc_id).map(|c| &c.doc),
            Operation::Create { doc } => Some(doc),
            Operation::Delete { doc } => Some(doc),
            Operation::Move { doc_id, .. } => current.get(doc_id).map(|c| &c.doc),
        };
        let Some(d) = target_doc else {
            per_op.push(None);
            continue;
        };
        // Best-effort: a document reaching this function has already passed
        // `validation::validate_property_overrides` at its own write time, so this classifier
        // never meets a genuinely unclassifiable override outside a poisoned test fixture.
        let mut overrides = Vec::new();
        let _ = collect_overrides(d, "", &mut overrides);
        let touches_perms = matches!(
            op,
            Operation::Update { changes, .. } if retracts_hidden(&d.doc_type, changes)
        );
        per_op.push(Some(OpSnapshot {
            owner_at_commit: effective_owner_via(d, actor_lookup),
            doc_type: d.doc_type.clone(),
            overrides_at_commit: overrides.clone(),
            retraction_hidden_at_commit: if touches_perms { Some(overrides) } else { None },
            created_seq_at_commit: None,
            permissions_at_commit: Some(PermissionSet {
                property_overrides: Default::default(),
                ..d.permissions.clone()
            }),
            // Commit time and now are the SAME instant here (see this function's own doc
            // comment), so there is no distinct pre-image to report: the READ-transition
            // rule needs a snapshot from BEFORE this op, which this mirror never had.
            permissions_before_commit: None,
            owner_before_commit: None,
        }));
    }
    CommandSnapshot {
        per_op,
        world_gm_at_commit: HashMap::from([(ctx.user_id, ctx.world_role == WorldRole::Gm)]),
    }
}

/// The four CONTENT bands of a `Document`. Redaction operates on these and never on
/// the structural envelope (`id`, `scope`, `doc_type`, `schema_version`, `source`,
/// `owner`, `permissions`, `parent_id`, `embedded`, `created_at`, `updated_at`), whose
/// fields are either required or carry access-control meaning. This is the
/// EGRESS-side set; the client-writable subset is `WRITABLE_BANDS`. `base` is
/// redactable (a snapshot may echo content hidden elsewhere in the document) but
/// server-owned, so it is deliberately NOT in the write-side set.
pub const REDACTABLE_BANDS: [&str; 4] = ["name", "engine", "system", "base"];

/// The CLIENT-writable content bands: exactly the set `required_cap_for_path`
/// maps to `cap::WRITE_FIELDS`. A strict subset of `REDACTABLE_BANDS` — `base`
/// is server-owned (derived at Create by `merge::bands::derive_create_base`;
/// refreshed whole-band by server merge writes under
/// `WriteOrigin::TemplateMerge`) and therefore absent here: `/base` maps to
/// no capability, the same posture as `/source`. The two lists are stated
/// separately so that asymmetry is a deliberate, visible decision rather than
/// a shared constant both sides read for different meanings.
const WRITABLE_BANDS: [&str; 3] = ["name", "engine", "system"];

/// Whether a content band is a CONTAINER, i.e. has an interior a JSON pointer can descend
/// into. `name` is a display string — a leaf — so `/name/...` names nothing at all. Both
/// the write-capability rule (`required_cap_for_path`) and the egress classifier
/// (`redaction_target`) read this one statement of the rule; each then applies its own
/// boundary handling to the residual segment, which is where the two legitimately differ.
fn band_has_interior(band: &str) -> bool {
    band != "name"
}

/// Whether `path` writes a CLIENT-writable content band whole, or writes into one.
/// The same set is the MERGEABLE surface: `merge::bands::recorded_overrides` keeps
/// exactly the overrides this admits as a snapshot's recorded policy and as the
/// policy `propagate_overrides` carries onto an instance, and the ingest walk
/// (`validation::check_base_node_shape`) and the egress reader (`base_policy`)
/// admit no other recorded pointer.
///
/// Derived from `WRITABLE_BANDS`, the write-side band list: `base` is absent by
/// design — redactable at egress but server-owned, so a `/base` path maps to no
/// capability and is rejected for every client origin. Only the leaf rule
/// (`band_has_interior`) remains shared with `redaction_target`; the band set is
/// not, and must not be — the redactable set legitimately contains one more band
/// than the writable set. The residual-segment rule, by contrast, IS shared in
/// effect (though not by symbol): a residual of bare `/` names no segment at
/// all, so `/system/` is refused here exactly as `redaction_target` refuses it —
/// a `FieldChange` path and a `property_overrides` key are different fields on
/// different structures with different validators, but neither treats an empty
/// trailing segment as naming a path.
pub(crate) fn writes_a_content_band(path: &str) -> bool {
    WRITABLE_BANDS.iter().any(|band| writes_band(path, band))
}

/// Whether `path` writes the content band `band` whole, or writes into it. The ONE
/// statement of the band-prefix rule: `writes_a_content_band` folds it over
/// `WRITABLE_BANDS`, `targets_engine_band` applies it to the engine band alone.
fn writes_band(path: &str, band: &str) -> bool {
    let Some(rest) = path.strip_prefix('/') else {
        return false;
    };
    rest == band
        || (band_has_interior(band)
            && rest
                .strip_prefix(band)
                .is_some_and(|tail| tail.starts_with('/') && tail.len() > 1))
}

/// Whether `path` writes the typed `engine` band of the document itself or of an
/// embedded child at any depth (`/engine…`, `/embedded/<coll>/<idx>/engine…`) — the
/// band `engine::normalize_engine_opt` re-serializes at ingress, so a value stored
/// there is the normalizer's output rather than the client's input. Consumed by
/// `validation::normalized_engine_pre_image` to decide which OCC pre-images are read
/// through that normalizer; every other band stores client input verbatim and gets
/// no such reading. Hops are stripped by the same `strip_embedded_hops`
/// `is_base_content_residual` descends with, so the two cannot disagree on what a
/// hop is.
pub(crate) fn targets_engine_band(path: &str) -> bool {
    strip_embedded_hops(path).is_some_and(|rest| writes_band(&rest, "engine"))
}

/// Whether `path` writes the opaque `system` band of the document itself or of an
/// embedded child at any depth (`/system…`, `/embedded/<coll>/<idx>/system…`) — the
/// any-depth band-membership shape `targets_engine_band` owns for the engine band,
/// stated once for the `system` band so `SqliteRepository::apply_intent`'s
/// sandboxed-validator pre-pass and every future caller classify an embedded-child
/// `system` write identically rather than re-deriving (and silently top-level-only)
/// the hop-stripping. FAIL-CLOSED on every `/embedded…` boundary shape: a whole-map
/// rewrite (`/embedded`), a whole-collection rewrite (`/embedded/widgets` — the
/// shape `merge::plan::plan_to_update` emits), or a whole-child replacement
/// (`/embedded/widgets/0`) replaces children's `system` bands wholesale without
/// stripping to a provable band, and classifies TRUE so the validator pass judges
/// the post-image's own walk of those children.
pub(crate) fn targets_system_band(path: &str) -> bool {
    // Whole-map rewrite: replaces every embedded child (and every child's
    // `system` band) wholesale. `strip_embedded_hops` leaves it unstripped (no
    // trailing separator), so it is decided here, first.
    if path == "/embedded" {
        return true;
    }
    match strip_embedded_hops(path) {
        // Stripped to a residual: TRUE iff the residual is provably inside the
        // `system` band; a residual inside `engine`/`name`/any other band is
        // the only FALSE outcome.
        Some(rest) => writes_band(&rest, "system"),
        // Failed to strip to a provable band: any `/embedded/…` shape (a
        // whole-collection rewrite or a whole-child replacement) CAN carry
        // children's `system` bands wholesale — classify TRUE fail-closed.
        None => path.starts_with("/embedded/"),
    }
}

/// Strip zero or more `/embedded/<coll>/<idx>` hops off `path`, returning the
/// residual (always starting with `/`). Each hop requires BOTH a collection name
/// and an index segment to keep descending, so a path naming a whole collection
/// (`/embedded/item`) or a whole record (`/embedded/item/0`) yields `None`.
fn strip_embedded_hops(path: &str) -> Option<String> {
    let mut rest = path.to_string();
    while let Some(after_embedded) = rest.strip_prefix("/embedded/") {
        let (_collection, after_collection) = after_embedded.split_once('/')?;
        let (_index, after_index) = after_collection.split_once('/')?;
        rest = format!("/{after_index}");
    }
    Some(rest)
}

/// The capability required to write a document field at `path`, or `None` when
/// the path targets an immutable envelope field (not patchable via `Update`).
/// # Examples
///
/// ```
/// use shadowcat::data::permission::{cap, required_cap_for_path};
///
/// assert_eq!(required_cap_for_path("/system/hp"), Some(cap::WRITE_FIELDS));
/// assert_eq!(required_cap_for_path("/permissions/default"), Some(cap::EDIT_PERMISSIONS));
/// assert_eq!(required_cap_for_path("/source"), None); // immutable: no cap reaches it
/// assert_eq!(required_cap_for_path("/base"), None); // server-owned: no cap reaches it
/// ```
pub fn required_cap_for_path(path: &str) -> Option<&'static str> {
    if writes_a_content_band(path) {
        Some(cap::WRITE_FIELDS)
    } else if path == "/embedded" || path.starts_with("/embedded/") {
        Some(cap::MANAGE_EMBEDDED)
    } else if path == "/permissions" || path.starts_with("/permissions/") {
        Some(cap::EDIT_PERMISSIONS)
    } else if path == "/owner" {
        // `/owner` is the ownership override the effective-owner rule reads, so it
        // is an access-control field: writing it re-targets who may write the
        // document. Gated by EDIT_PERMISSIONS — which the `DocRole::Owner` floor
        // does NOT include — so an owner (effective or explicit) can never
        // re-assign, retain, or steal ownership; only a GM (or an explicit
        // EDIT_PERMISSIONS grant) can. A leaf: `/owner/...` has no sub-path.
        Some(cap::EDIT_PERMISSIONS)
    } else {
        None
    }
}

/// The absolute JSON pointers whose values decide a document's carried-light emission — the
/// payload set `SceneEcs::token_light_emission` reads: a TOKEN's `/engine/overrides/light` plus
/// each embedded actor copy's `/embedded/actor/<i>/engine/light`; an ACTOR's `/engine/light`.
/// Embedded indices are enumerated from both the current document and the write's new value,
/// because an ancestor write can introduce a new embedded actor wholesale.
///
/// Deliberately NOT in this set: `/engine/actor_id`, the join key. Retargeting a token's link to
/// an actor that carries an emission acquires that emission without tripping the gate — that is
/// the ordinary link flow (the token also takes the actor's name/visual/vision), and only
/// emissions a GM already authored are acquirable through it.
fn carried_light_pointers(
    doc_type: &str,
    whole: &serde_json::Value,
    path: &str,
    new: &serde_json::Value,
) -> Vec<String> {
    let mut out = Vec::new();
    match doc_type {
        "token" => {
            out.push("/engine/overrides/light".to_string());
            out.extend(embedded_actor_pointers(whole, path, new, "/engine/light"));
        }
        "actor" => out.push("/engine/light".to_string()),
        _ => {}
    }
    out.sort();
    out.dedup();
    out
}

/// `suffix` addressed under each embedded actor copy of a token: `/embedded/actor/<i>{suffix}`.
/// Indices are enumerated from both the current document (`whole`) and the write's new value
/// (`new`, which carries embedded actors only when `path` is `/embedded` or `/embedded/actor`),
/// because an ancestor write can introduce a new embedded actor wholesale. The one enumeration
/// `carried_light_pointers` and `facing_vision_pointers` share, so the two GM-only pointer
/// sets cover embedded copies by the same rule.
fn embedded_actor_pointers(
    whole: &serde_json::Value,
    path: &str,
    new: &serde_json::Value,
    suffix: &str,
) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(arr) = whole.pointer("/embedded/actor").and_then(|v| v.as_array()) {
        out.extend((0..arr.len()).map(|i| format!("/embedded/actor/{i}{suffix}")));
    }
    let new_actors: Option<&Vec<serde_json::Value>> = if path == "/embedded" {
        new.pointer("/actor").and_then(|v| v.as_array())
    } else if path == "/embedded/actor" {
        new.as_array()
    } else {
        None
    };
    if let Some(arr) = new_actors {
        out.extend((0..arr.len()).map(|i| format!("/embedded/actor/{i}{suffix}")));
    }
    out
}

/// Normalize a pointer read for emission comparison: absent and explicit `null` are the same
/// "no emission" state.
fn non_null(value: Option<&serde_json::Value>) -> Option<&serde_json::Value> {
    value.filter(|v| !v.is_null())
}

/// Whether a field change (`path`, `remove`, `new`) applied to a document whose current JSON is
/// `whole` creates, changes, or removes a carried-light emission. Value-aware: a DIRECT write at
/// or below an emission pointer always counts (a removal of the override restores the actor's
/// emission — a change); an ANCESTOR write (`/engine`, `/engine/overrides`, `/embedded/…`)
/// counts only when the emission subtree actually differs.
///
/// This exists because a carried emission joins the SHARED illumination field every viewer's
/// lit mask and movement gate read (`SceneEcs::scene_lights`) — unlike every other
/// owner-writable field (name/visual/size/shape/vision are presentation or self-scoped), so an
/// owner writing it would edit other players' secrecy masks. `apply_intent` refuses such writes
/// from non-GMs.
///
/// # Examples
///
/// ```
/// use shadowcat::data::permission::carried_light_touched;
///
/// let tok = serde_json::json!({ "engine": { "x": 0.0, "overrides": { "light": null } } });
/// // Direct override writes always count.
/// assert!(carried_light_touched("token", "/engine/overrides/light", false, &tok, &serde_json::json!({"enabled": true})));
/// // An ancestor write counts only when the emission subtree changes.
/// assert!(!carried_light_touched("token", "/engine/overrides", false, &tok, &serde_json::json!({"light": null})));
/// assert!(carried_light_touched("token", "/engine/overrides", false, &tok, &serde_json::json!({"light": {"enabled": true}})));
/// // Other doc_types never count.
/// assert!(!carried_light_touched("scene", "/engine/light", false, &tok, &serde_json::json!({"enabled": true})));
/// ```
pub fn carried_light_touched(
    doc_type: &str,
    path: &str,
    remove: bool,
    whole: &serde_json::Value,
    new: &serde_json::Value,
) -> bool {
    for e in carried_light_pointers(doc_type, whole, path, new) {
        // Direct write at/below the emission pointer: always a touch (even a same-value write —
        // conservative, and the caller's GM gate makes conservatism cheap).
        if path == e || path.starts_with(&format!("{e}/")) {
            return true;
        }
        // Ancestor write covering the pointer: compare the emission subtree old vs new.
        if e.len() > path.len() && e.starts_with(path) && e.as_bytes()[path.len()] == b'/' {
            let old_v = non_null(whole.pointer(&e));
            let new_v = if remove {
                // Removing the ancestor drops the whole subtree: a touch iff an emission existed.
                None
            } else {
                non_null(new.pointer(&e[path.len()..]))
            };
            // Numeric-aware: a whole-number `f64` round-tripped through a JS client
            // shifts serde_json Number variant, so a faithful echo of a GM-authored
            // emission must NOT read as a change (`values_semantically_eq`, the same
            // comparison the OCC pre-image check uses).
            let equal = match (old_v, new_v) {
                (None, None) => true,
                (Some(a), Some(b)) => crate::data::command::values_semantically_eq(a, b),
                _ => false,
            };
            if !equal {
                return true;
            }
        }
    }
    false
}

/// Whether a document BODY being created carries a non-null carried-light emission
/// (`apply_intent`'s Create arm — Create writes the whole body at once, so there is no field
/// path to classify). Complements `carried_light_touched`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::permission::carried_light_in_body;
///
/// let with = serde_json::json!({ "engine": { "light": { "enabled": true } } });
/// let without = serde_json::json!({ "engine": { "light": null } });
/// assert!(carried_light_in_body("actor", &with));
/// assert!(!carried_light_in_body("actor", &without));
/// ```
pub fn carried_light_in_body(doc_type: &str, doc_json: &serde_json::Value) -> bool {
    carried_light_pointers(doc_type, doc_json, "/__none__", &serde_json::Value::Null)
        .iter()
        .any(|p| doc_json.pointer(p).is_some_and(|v| !v.is_null()))
}

/// The pointer of a token's secret-identity flag (`TokenEngine::identity_hidden`). The one
/// symbol the write gate (`identity_hidden_touched`, `identity_hidden_in_body`) and the egress
/// synthesis (`identity_hidden_pointers`) both read.
const IDENTITY_HIDDEN_POINTER: &str = "/engine/identity_hidden";

/// Whether a JSON value reads as an enabled boolean flag (the secret-identity and rotation-lock
/// flags): absent, `null` and `false` are the same "off" state.
fn flag_on(value: Option<&serde_json::Value>) -> bool {
    value.and_then(serde_json::Value::as_bool).unwrap_or(false)
}

/// Whether a field change (`path`, `remove`, `new`) applied to a token whose current JSON is
/// `whole` sets, changes or removes the secret-identity flag. A DIRECT write at the flag's
/// pointer always counts; an ANCESTOR write (`/engine`) counts only when the flag's effective
/// value (absent reads as `false`) differs. Only `token` documents carry the flag.
///
/// This exists because the flag decides what every OTHER viewer perceives of the token (see
/// `identity_hidden_pointers`), so it is a GM-only write exactly like a carried emission
/// (`carried_light_touched`): the owner's `WRITE_FIELDS` floor must not reach it.
/// `apply_intent` refuses such writes from non-GMs.
///
/// # Examples
///
/// ```
/// use shadowcat::data::permission::identity_hidden_touched;
///
/// let tok = serde_json::json!({ "engine": { "x": 0.0, "identity_hidden": false } });
/// assert!(identity_hidden_touched("token", "/engine/identity_hidden", false, &tok, &serde_json::json!(true)));
/// // An ancestor write counts only when the flag's value changes.
/// assert!(!identity_hidden_touched("token", "/engine", false, &tok, &serde_json::json!({"x": 1.0, "identity_hidden": false})));
/// assert!(identity_hidden_touched("token", "/engine", false, &tok, &serde_json::json!({"x": 1.0, "identity_hidden": true})));
/// // Other doc_types never count.
/// assert!(!identity_hidden_touched("actor", "/engine/identity_hidden", false, &tok, &serde_json::json!(true)));
/// ```
pub fn identity_hidden_touched(
    doc_type: &str,
    path: &str,
    remove: bool,
    whole: &serde_json::Value,
    new: &serde_json::Value,
) -> bool {
    if doc_type != TOKEN_DOC_TYPE {
        return false;
    }
    if path == IDENTITY_HIDDEN_POINTER {
        return true;
    }
    let e = IDENTITY_HIDDEN_POINTER;
    if e.len() > path.len() && e.starts_with(path) && e.as_bytes()[path.len()] == b'/' {
        let old_on = flag_on(whole.pointer(e));
        let new_on = !remove && flag_on(new.pointer(&e[path.len()..]));
        return old_on != new_on;
    }
    false
}

/// Whether a document BODY being created carries an enabled secret-identity flag
/// (`apply_intent`'s Create arm — Create writes the whole body at once, so there is no field
/// path to classify). Complements `identity_hidden_touched`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::permission::identity_hidden_in_body;
///
/// let on = serde_json::json!({ "engine": { "identity_hidden": true } });
/// let off = serde_json::json!({ "engine": { "identity_hidden": false } });
/// assert!(identity_hidden_in_body("token", &on));
/// assert!(!identity_hidden_in_body("token", &off));
/// assert!(!identity_hidden_in_body("actor", &on));
/// ```
pub fn identity_hidden_in_body(doc_type: &str, doc_json: &serde_json::Value) -> bool {
    doc_type == TOKEN_DOC_TYPE && flag_on(doc_json.pointer(IDENTITY_HIDDEN_POINTER))
}

/// The pointer of a token's rotation lock (`TokenEngine::lock_rotation`). The one symbol the
/// write gate (`rotation_lock_touched`, `rotation_lock_in_body`) reads.
const ROTATION_LOCK_POINTER: &str = "/engine/lock_rotation";

/// Whether a field change (`path`, `remove`, `new`) applied to a token whose current JSON is
/// `whole` changes the rotation lock's effective value (absent reads as `false`). Value-aware at
/// every level: a write that restates the current value, directly at the flag's pointer or
/// through an ancestor (`/engine`), is not a touch. Only `token` documents carry the lock.
///
/// This exists because the lock binds a player's rotation of the token
/// (`scene::rotation_gate::rotation_refusal`): an owner holds `WRITE_FIELDS` on the token, so
/// without this gate they could clear the lock and then rotate. `apply_intent` refuses such
/// writes from non-GMs, the same way it refuses the secret-identity flag
/// (`identity_hidden_touched`).
///
/// # Examples
///
/// ```
/// use shadowcat::data::permission::rotation_lock_touched;
///
/// let tok = serde_json::json!({ "engine": { "x": 0.0, "lock_rotation": true } });
/// assert!(rotation_lock_touched("token", "/engine/lock_rotation", false, &tok, &serde_json::json!(false)));
/// // Restating the stored value is not a touch.
/// assert!(!rotation_lock_touched("token", "/engine/lock_rotation", false, &tok, &serde_json::json!(true)));
/// // An ancestor write counts only when the lock's value changes.
/// assert!(!rotation_lock_touched("token", "/engine", false, &tok, &serde_json::json!({"x": 1.0, "lock_rotation": true})));
/// assert!(rotation_lock_touched("token", "/engine", false, &tok, &serde_json::json!({"x": 1.0})));
/// // Other doc_types never count.
/// assert!(!rotation_lock_touched("actor", "/engine/lock_rotation", false, &tok, &serde_json::json!(false)));
/// ```
pub fn rotation_lock_touched(
    doc_type: &str,
    path: &str,
    remove: bool,
    whole: &serde_json::Value,
    new: &serde_json::Value,
) -> bool {
    doc_type == TOKEN_DOC_TYPE
        && pointer_value_changed(ROTATION_LOCK_POINTER, path, remove, whole, new, |v| {
            flag_on(v).then_some(serde_json::Value::Bool(true))
        })
}

/// Whether a field change (`path`, `remove`, `new`) applied to a document whose current JSON is
/// `whole` changes the value at `pointer`, as `norm` reads it (`norm` maps the raw value, or
/// `None` when absent, to its effective value, so two spellings of the same state compare equal;
/// it also reads a sub-value of a write below `pointer`). Covers a write at `pointer`, below it
/// and above it (an ancestor write such as `/engine` carries the pointer's value inside `new`).
/// Compared with `values_semantically_eq`, the numeric-variant-aware equality the OCC pre-image
/// check uses, so a whole-number `f64` round-tripped through a JS client does not read as a
/// change.
fn pointer_value_changed(
    pointer: &str,
    path: &str,
    remove: bool,
    whole: &serde_json::Value,
    new: &serde_json::Value,
    norm: fn(Option<&serde_json::Value>) -> Option<serde_json::Value>,
) -> bool {
    let (old_raw, new_raw) = if path == pointer || is_descendant(path, pointer) {
        // A write at or below the pointer: the changed subtree is `path` itself.
        (whole.pointer(path), (!remove).then_some(new))
    } else if is_descendant(pointer, path) {
        // An ancestor write: the pointer's value is read out of the new subtree.
        (
            whole.pointer(pointer),
            (!remove)
                .then(|| new.pointer(&pointer[path.len()..]))
                .flatten(),
        )
    } else {
        return false;
    };
    match (norm(old_raw), norm(new_raw)) {
        (None, None) => false,
        (Some(a), Some(b)) => !crate::data::command::values_semantically_eq(&a, &b),
        _ => true,
    }
}

/// Each facing-limited-vision pointer only a GM may write, per doc_type: a token's own field, a
/// token's `overrides` field, the field of each embedded actor copy of an instanced token
/// (`embedded_actor_pointers`), and an actor's field (`SceneEcs::token_facing_vision` resolves
/// the token's own, then the override, then the linked actor's or the embedded copy's). A player
/// who owns the document would otherwise widen their own arc and defeat the GM's facing
/// restriction. `whole`, `path` and `new` enumerate the embedded copies as
/// `carried_light_pointers` does.
fn facing_vision_pointers(
    doc_type: &str,
    whole: &serde_json::Value,
    path: &str,
    new: &serde_json::Value,
) -> Vec<String> {
    match doc_type {
        TOKEN_DOC_TYPE => {
            let mut out = vec![
                "/engine/facing_vision".to_string(),
                "/engine/overrides/facing_vision".to_string(),
            ];
            out.extend(embedded_actor_pointers(
                whole,
                path,
                new,
                "/engine/facing_vision",
            ));
            out.sort();
            out.dedup();
            out
        }
        "actor" => vec!["/engine/facing_vision".to_string()],
        _ => Vec::new(),
    }
}

/// A JSON value's effective facing arc: absent and `null` are the same "unset" state.
fn present_value(value: Option<&serde_json::Value>) -> Option<serde_json::Value> {
    value.filter(|v| !v.is_null()).cloned()
}

/// Whether a field change (`path`, `remove`, `new`) applied to a document whose current JSON is
/// `whole` changes a facing-limited-vision field (`facing_vision_pointers`). Value-aware at every
/// level: restating the current value, directly or through an ancestor write (`/engine`,
/// `/engine/overrides`), is not a touch.
///
/// This exists because the facing arc bounds what a token sees (`SceneEcs::token_facing_vision`):
/// an owner holds `WRITE_FIELDS` on the document, so without this gate they could widen the arc
/// to 360 degrees. `apply_intent` refuses such writes from non-GMs.
///
/// # Examples
///
/// ```
/// use shadowcat::data::permission::facing_vision_touched;
///
/// let tok = serde_json::json!({ "engine": { "facing_vision": { "arc": 90.0, "near": 0.0 } } });
/// let wide = serde_json::json!({ "arc": 360.0, "near": 0.0 });
/// assert!(facing_vision_touched("token", "/engine/facing_vision", false, &tok, &wide));
/// // Restating the stored value is not a touch.
/// let same = serde_json::json!({ "arc": 90.0, "near": 0.0 });
/// assert!(!facing_vision_touched("token", "/engine/facing_vision", false, &tok, &same));
/// // Other doc_types never count.
/// assert!(!facing_vision_touched("scene", "/engine/facing_vision", false, &tok, &wide));
/// ```
pub fn facing_vision_touched(
    doc_type: &str,
    path: &str,
    remove: bool,
    whole: &serde_json::Value,
    new: &serde_json::Value,
) -> bool {
    facing_vision_pointers(doc_type, whole, path, new)
        .iter()
        .any(|p| pointer_value_changed(p, path, remove, whole, new, present_value))
}

/// Whether a document BODY being created carries a facing-limited-vision field
/// (`facing_vision_pointers`; `apply_intent`'s Create arm). Complements `facing_vision_touched`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::permission::facing_vision_in_body;
///
/// let with = serde_json::json!({ "engine": { "facing_vision": { "arc": 90.0, "near": 0.0 } } });
/// let without = serde_json::json!({ "engine": { "facing_vision": null } });
/// assert!(facing_vision_in_body("token", &with));
/// assert!(!facing_vision_in_body("token", &without));
/// ```
pub fn facing_vision_in_body(doc_type: &str, doc_json: &serde_json::Value) -> bool {
    facing_vision_pointers(doc_type, doc_json, "/__none__", &serde_json::Value::Null)
        .iter()
        .any(|p| present_value(doc_json.pointer(p)).is_some())
}

/// Whether a document BODY being created carries an enabled rotation lock (`apply_intent`'s
/// Create arm — Create writes the whole body at once, so there is no field path to classify).
/// Complements `rotation_lock_touched`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::permission::rotation_lock_in_body;
///
/// let on = serde_json::json!({ "engine": { "lock_rotation": true } });
/// let off = serde_json::json!({ "engine": { "lock_rotation": false } });
/// assert!(rotation_lock_in_body("token", &on));
/// assert!(!rotation_lock_in_body("token", &off));
/// assert!(!rotation_lock_in_body("actor", &on));
/// ```
pub fn rotation_lock_in_body(doc_type: &str, doc_json: &serde_json::Value) -> bool {
    doc_type == TOKEN_DOC_TYPE && flag_on(doc_json.pointer(ROTATION_LOCK_POINTER))
}

/// Whether a field change touches any engine field only a GM may write: a carried-light emission
/// (`carried_light_touched`), the secret-identity flag (`identity_hidden_touched`), the
/// rotation lock (`rotation_lock_touched`) or a facing-limited-vision field
/// (`facing_vision_touched`). The one predicate every non-GM Update path reads —
/// `apply_intent` and the template-merge authorization — so a new GM-only field is added here
/// once and no path can disagree about the list. A Create checks the body instead
/// (`gm_only_field_in_body`).
///
/// # Examples
///
/// ```
/// use shadowcat::data::permission::gm_only_field_touched;
///
/// let tok = serde_json::json!({ "engine": { "x": 0.0, "lock_rotation": false } });
/// assert!(gm_only_field_touched("token", "/engine/lock_rotation", false, &tok, &serde_json::json!(true)));
/// assert!(!gm_only_field_touched("token", "/engine/x", false, &tok, &serde_json::json!(5.0)));
/// ```
pub fn gm_only_field_touched(
    doc_type: &str,
    path: &str,
    remove: bool,
    whole: &serde_json::Value,
    new: &serde_json::Value,
) -> bool {
    carried_light_touched(doc_type, path, remove, whole, new)
        || identity_hidden_touched(doc_type, path, remove, whole, new)
        || rotation_lock_touched(doc_type, path, remove, whole, new)
        || facing_vision_touched(doc_type, path, remove, whole, new)
}

/// Whether a document BODY being created carries any engine field only a GM may write
/// (`carried_light_in_body`, `identity_hidden_in_body`, `rotation_lock_in_body`,
/// `facing_vision_in_body`). The Create-arm counterpart of `gm_only_field_touched`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::permission::gm_only_field_in_body;
///
/// let locked = serde_json::json!({ "engine": { "lock_rotation": true } });
/// let plain = serde_json::json!({ "engine": { "lock_rotation": false } });
/// assert!(gm_only_field_in_body("token", &locked));
/// assert!(!gm_only_field_in_body("token", &plain));
/// ```
pub fn gm_only_field_in_body(doc_type: &str, doc_json: &serde_json::Value) -> bool {
    carried_light_in_body(doc_type, doc_json)
        || identity_hidden_in_body(doc_type, doc_json)
        || rotation_lock_in_body(doc_type, doc_json)
        || facing_vision_in_body(doc_type, doc_json)
}

/// The token override pointers whose control `controls` switches off for owners: vision →
/// `vision`, movement → `movement`, disposition → `disposition`, effects → `aura`, `sound` and
/// `vfx`. Empty for every other `doc_type` and for controls that are all on.
fn owner_control_pointers(doc_type: &str, controls: &OwnerTokenControls) -> Vec<&'static str> {
    if doc_type != TOKEN_DOC_TYPE {
        return Vec::new();
    }
    let mut out = Vec::new();
    if !controls.vision_allowed() {
        out.push("/engine/overrides/vision");
    }
    if !controls.movement_allowed() {
        out.push("/engine/overrides/movement");
    }
    if !controls.disposition_allowed() {
        out.push("/engine/overrides/disposition");
    }
    if !controls.effects_allowed() {
        out.extend([
            "/engine/overrides/aura",
            "/engine/overrides/sound",
            "/engine/overrides/vfx",
        ]);
    }
    out
}

/// Whether a field change (`path`, `remove`, `new`) applied to a token whose current JSON is
/// `whole` changes an override field the world has switched off for owners
/// (`owner_control_pointers`). Value-aware like `gm_only_field_touched`: restating the current
/// value, directly or through an ancestor write (`/engine`, `/engine/overrides`), is not a touch.
/// Callers apply it to a non-GM author only; the GM is never limited.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::OwnerTokenControls;
/// use shadowcat::data::permission::owner_control_refused;
///
/// let tok = serde_json::json!({ "engine": { "overrides": { "disposition": "friendly" } } });
/// let off = OwnerTokenControls { disposition: Some(false), ..Default::default() };
/// let hostile = serde_json::json!("hostile");
/// assert!(owner_control_refused("token", "/engine/overrides/disposition", false, &tok, &hostile, &off));
/// assert!(!owner_control_refused("token", "/engine/overrides/disposition", false, &tok, &hostile, &OwnerTokenControls::default()));
/// ```
pub fn owner_control_refused(
    doc_type: &str,
    path: &str,
    remove: bool,
    whole: &serde_json::Value,
    new: &serde_json::Value,
    controls: &OwnerTokenControls,
) -> bool {
    owner_control_pointers(doc_type, controls)
        .iter()
        .any(|p| pointer_value_changed(p, path, remove, whole, new, present_value))
}

/// Whether a document BODY being created carries an override field the world has switched off
/// for owners (`owner_control_pointers`). The Create-arm counterpart of `owner_control_refused`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::OwnerTokenControls;
/// use shadowcat::data::permission::owner_control_in_body_refused;
///
/// let body = serde_json::json!({ "engine": { "overrides": { "disposition": "hostile" } } });
/// let off = OwnerTokenControls { disposition: Some(false), ..Default::default() };
/// assert!(owner_control_in_body_refused("token", &body, &off));
/// assert!(!owner_control_in_body_refused("token", &body, &OwnerTokenControls::default()));
/// ```
pub fn owner_control_in_body_refused(
    doc_type: &str,
    doc_json: &serde_json::Value,
    controls: &OwnerTokenControls,
) -> bool {
    owner_control_pointers(doc_type, controls)
        .iter()
        .any(|p| present_value(doc_json.pointer(p)).is_some())
}

/// The world's owner token controls, read from its `world-settings` document; every control on
/// when the world has none. The one loader the `apply_intent` authorization and the
/// template-merge authorization both read, so the two cannot disagree on the switches. A stored
/// body that does not parse is an error, never a fallback to "all on": this feeds a write gate.
///
/// # Examples
///
/// ```no_run
/// use shadowcat::data::permission::world_owner_token_controls;
/// use shadowcat::data::repository::Repository;
///
/// async fn demo(repo: &dyn Repository, world: uuid::Uuid) {
///     let controls = world_owner_token_controls(repo, world).await.unwrap();
///     assert!(controls.vision_allowed());
/// }
/// ```
pub async fn world_owner_token_controls(
    repo: &dyn Repository,
    world_id: Uuid,
) -> Result<OwnerTokenControls, crate::data::DataError> {
    let docs = repo
        .query_documents(world_id, crate::data::engine::WORLD_SETTINGS_DOC_TYPE)
        .await?;
    let Some(engine) = docs.into_iter().find_map(|d| d.engine) else {
        return Ok(OwnerTokenControls::default());
    };
    let settings: crate::data::engine::WorldSettingsEngine = serde_json::from_value(engine)?;
    Ok(settings.owner_token_controls.unwrap_or_default())
}

/// The pointers a secret-identity token withholds from every recipient below `OwnerOrGm`: the
/// envelope `name`, the token's own `visual`, the override fields that carry a presented
/// identity (`visual`, `name`, `disposition`), and `actor_id` — a linked token's visual,
/// faction border and disposition all resolve through that link, and a token document has no
/// `faction` field of its own, so withholding the link is what closes the border signal. Every
/// entry is a `redaction_target`-classified pointer (`/name` a `Band`, the rest `Within`).
const IDENTITY_HIDDEN_POINTERS: [&str; 6] = [
    "/name",
    "/engine/visual",
    "/engine/overrides/visual",
    "/engine/overrides/name",
    "/engine/overrides/disposition",
    "/engine/actor_id",
];

/// The embedded collection an instanced token's actor copy lives in (`Document::embedded` key).
const EMBEDDED_ACTOR_COLLECTION: &str = "actor";

/// The pointers, relative to one embedded actor copy, that name what the copy is: the envelope
/// `name`, the engine's `displayName` (the non-secret fallback label, which still names the
/// creature), `visual` and `faction` (the border colour). `identity_hidden_pointers` prefixes
/// each with `/embedded/actor/<i>` for every copy of a secret-identity token. The copy's other
/// engine fields (size, shape, conditions, light, vision, movement) stay: footprint, rendering
/// and the movement gate read them for every viewer and none of them names the creature.
const IDENTITY_HIDDEN_COPY_POINTERS: [&str; 4] = [
    "/name",
    "/engine/displayName",
    "/engine/visual",
    "/engine/faction",
];

/// Whether `doc` is a token whose secret-identity flag is on. The one predicate
/// `identity_hidden_pointers` (egress redaction), `filter_command`'s flag-flip reveal and the
/// combat expiry note's publicity check all read, so a public line never names what egress
/// withholds.
pub(crate) fn is_identity_hidden_token(doc: &Document) -> bool {
    doc.doc_type == TOKEN_DOC_TYPE
        && flag_on(doc.engine.as_ref().and_then(|e| e.get("identity_hidden")))
}

/// The `OwnerOrGm` entries a secret-identity token adds to its own redaction policy, empty for
/// every other document: its own `IDENTITY_HIDDEN_POINTERS` plus the identity pointers of each
/// embedded actor copy of an instanced token (`IDENTITY_HIDDEN_COPY_POINTERS`) — the copy
/// carries the same name, visual and faction the token's `actor_id` link would resolve to, so
/// withholding only the link would leave an instanced token fully identified. Called by
/// `own_overrides`, the one function every egress and merge path reaches a document's own
/// hidden set through, so no call site can miss it. Reads the raw `engine` JSON rather than
/// deserializing a `TokenEngine`: `own_overrides` runs for every `doc_type` and must not
/// assume one document's shape.
fn identity_hidden_pointers(doc: &Document) -> impl Iterator<Item = (String, Visibility)> {
    let pointers = if is_identity_hidden_token(doc) {
        identity_pointers(doc)
    } else {
        Vec::new()
    };
    pointers.into_iter().map(|p| (p, Visibility::OwnerOrGm))
}

/// Every pointer the secret-identity flag governs on a token (`IDENTITY_HIDDEN_POINTERS` plus
/// `IDENTITY_HIDDEN_COPY_POINTERS` for each embedded actor copy), whatever the flag's current
/// value; empty for any other `doc_type`. `identity_hidden_pointers` is this set while the flag
/// is on, and the reveal half of `filter_command`'s flag-flip delivery re-sends exactly this set
/// once the flag is off, so the two cannot disagree about which fields the flag covers.
fn identity_pointers(doc: &Document) -> Vec<String> {
    if doc.doc_type != TOKEN_DOC_TYPE {
        return Vec::new();
    }
    let copies = doc
        .embedded
        .get(EMBEDDED_ACTOR_COLLECTION)
        .map_or(0, Vec::len);
    let own = IDENTITY_HIDDEN_POINTERS.iter().map(|p| (*p).to_string());
    let copy_identity = (0..copies).flat_map(|i| {
        IDENTITY_HIDDEN_COPY_POINTERS
            .iter()
            .map(move |p| format!("/embedded/{EMBEDDED_ACTOR_COLLECTION}/{i}{p}"))
    });
    own.chain(copy_identity).collect()
}

/// The pointer of a token's secret-identity flag.
const IDENTITY_FLAG_POINTER: &str = "/engine/identity_hidden";

/// Whether an `Update` to a `doc_type` document changes what a non-owner may hold without
/// being a whole-document READ transition: a write into `permissions`, or (on a token) a write
/// that overlaps the secret-identity flag (`IDENTITY_FLAG_POINTER`, directly or through an
/// ancestor such as `/engine`). Such an op captures the commit-time hidden set
/// (`OpSnapshot::retraction_hidden_at_commit`) so `filter_command` can null what a recipient
/// already holds and may no longer see. The one decision both snapshot builders and
/// `filter_command` read.
pub(crate) fn retracts_hidden(doc_type: &str, changes: &[FieldChange]) -> bool {
    changes.iter().any(|c| {
        touches_permissions(&c.path)
            || (doc_type == TOKEN_DOC_TYPE && paths_overlap(&c.path, IDENTITY_FLAG_POINTER))
    })
}

/// What a `property_overrides` pointer targets, and therefore how egress removes it.
///
/// # Examples
///
/// ```
/// use shadowcat::data::permission::{redaction_target, RedactionTarget};
///
/// assert_eq!(redaction_target("/system"), Some(RedactionTarget::Band));
/// assert_eq!(redaction_target("/system/hp"), Some(RedactionTarget::Within));
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RedactionTarget {
    /// A whole band. Nulled in place: dropping the key would fail re-deserialization
    /// for a required field, and for an `Option` field would be indistinguishable from
    /// a document that never carried one, breaking the client's stable envelope shape.
    Band,
    /// A path inside a band, landing in an untyped `serde_json::Value` or an `Option`.
    /// Redacted with a pointer strip, whose terminal step differs by container: an object
    /// key is removed, where callers rely on true key absence; an array element is nulled in
    /// place, because removal would renumber every later element. See `strip_pointer`.
    Within,
}

/// Classify a `property_overrides` pointer, or `None` when nothing may redact it.
///
/// INVARIANT: a `Within` result guarantees the STRIP lands in untyped or optional data,
/// never on a required field — that is what makes it provably non-destructive to
/// deserialization. A `Band` result carries no such guarantee and does not need one: it
/// nulls the field in place, which is precisely why `system` (required, not an `Option`)
/// is handled that way rather than stripped.
///
/// Both properties are what the ingress gate and the egress filter must agree on. They
/// agree by reading THIS function: two implementations kept in sync only by inspection
/// can silently diverge on an input neither author checked, and reading one shared
/// function is what prevents that.
///
/// One thing is shared with `required_cap_for_path` as a symbol rather than by
/// inspection: the leaf rule (`band_has_interior`, which is why `/name/...`
/// classifies as `None`). The band set is deliberately NOT shared: redaction
/// reads `REDACTABLE_BANDS` (egress), the write side reads `WRITABLE_BANDS` —
/// `base` is redactable but server-owned, so it is in the former and not the
/// latter. Everything else is deliberately unshared, because the two classify
/// different input domains: `required_cap_for_path` classifies a `FieldChange`
/// path, `redaction_target` classifies a `property_overrides` map key. Same
/// JSON-pointer syntax, different fields on different structures, gated by
/// different validators — so they are NOT required to agree string-for-string
/// in general, though on an empty trailing segment (`/system/`) both refuse it.
///
/// `base`'s interior does NOT get the ordinary "any residual is `Within`" treatment the
/// other three bands get, because `base`'s content is not an arbitrary untyped tree —
/// it is a `merge::bands::MergeBase`/`EmbeddedBaseChild`, a shape with its OWN required
/// structural keys (`embedded`, the recorded policy map, `sourceId` on a record) that
/// `validation::check_base_node_shape` enforces at every depth. Stripping one of those via
/// an ordinary object-key removal (`RedactionTarget::Within`'s own terminal step) would
/// violate the INVARIANT this doc comment opens with — the removed key is required, not
/// optional/untyped, for the shape a `base` snapshot is supposed to hold. `is_base_content_residual`
/// is the base-specific residual test: it admits only a path that lands on `name`/`engine`/`system`
/// content, at the root or recursively through `/embedded/<coll>/<idx>` hops (each hop needs
/// BOTH segments to keep descending — naming a whole collection or a whole record is
/// structural, refused same as `embedded`/`propertyOverrides`/`sourceId`/`owner_standing`
/// themselves). Refusing these at THIS classifier is what closes them at
/// `validation::validate_property_overrides`, the write-side chokepoint that already calls
/// this function — no client-writable path can ever store an override that would corrupt a
/// `base` snapshot's own shape at egress.
///
/// A pointer may lead with one or more `/embedded/<coll>/<idx>` hops, each addressing a child
/// document: the pointer classifies as the residual does inside that child (a child's `/name`
/// is a `Band`, its `/system/hp` is `Within`). A hop needs a collection, a NUMERIC index and a
/// residual, so a pointer naming the whole map, a collection or a whole child, or a residual
/// that names a structural envelope field of the child, is refused. `redact_pointers` nulls a
/// `Band` at the hop's path and strips a `Within` there, so an embedded pointer is removed by
/// the same step as a top-level one.
/// # Examples
///
/// ```
/// use shadowcat::data::permission::{redaction_target, RedactionTarget};
///
/// assert_eq!(redaction_target("/system"), Some(RedactionTarget::Band));
/// assert_eq!(redaction_target("/system/hp"), Some(RedactionTarget::Within));
/// assert_eq!(redaction_target("/permissions/default"), None);
/// assert_eq!(redaction_target("/base/system/hp"), Some(RedactionTarget::Within));
/// assert_eq!(redaction_target("/base/embedded"), None);
/// assert_eq!(redaction_target("/embedded/actor/0/name"), Some(RedactionTarget::Band));
/// assert_eq!(redaction_target("/embedded/actor/0/engine/faction"), Some(RedactionTarget::Within));
/// assert_eq!(redaction_target("/embedded/actor/0"), None);
/// ```
pub fn redaction_target(pointer: &str) -> Option<RedactionTarget> {
    let rest = pointer.strip_prefix('/')?;
    if let Some(hop) = rest.strip_prefix("embedded/") {
        // One `/embedded/<coll>/<idx>` hop addresses a child document inside this one: the
        // pointer is classified by what it names INSIDE that child, recursively, so a child's
        // own `/name` is a `Band` and a path into its bands is `Within`. A pointer naming the
        // whole map, a whole collection or a whole child (a hop missing its collection,
        // its numeric index or its residual) fails here, as does a residual that names a
        // structural envelope field of the child.
        let (collection, after_collection) = hop.split_once('/')?;
        let (index, residual) = after_collection.split_once('/')?;
        if collection.is_empty() || residual.is_empty() || index.parse::<usize>().is_err() {
            return None;
        }
        return redaction_target(&format!("/{residual}"));
    }
    for band in REDACTABLE_BANDS {
        if rest == band {
            return Some(RedactionTarget::Band);
        }
        if band_has_interior(band) {
            if let Some(inner) = rest.strip_prefix(band) {
                if let Some(tail) = inner.strip_prefix('/') {
                    if !tail.is_empty() && (band != "base" || is_base_content_residual(inner)) {
                        return Some(RedactionTarget::Within);
                    }
                }
            }
        }
    }
    None
}

/// Whether `residual` (a `/base` pointer's trailing path, always starting with `/`) names
/// CONTENT within a stored base snapshot rather than one of the snapshot's own STRUCTURAL
/// keys. Strips zero or more `/embedded/<coll>/<idx>` hops (`strip_embedded_hops` —
/// naming a whole collection or a whole record fails to strip and is refused) then
/// requires what remains to match `writes_a_content_band` (`/name`, `/engine…`,
/// `/system…`, the same three bands `MergeBase`/`EmbeddedBaseChild` record as content).
/// Everything else a `check_base_node_shape`-valid node carries at any depth (`embedded`
/// itself, the record's policy map, `sourceId`, the root's `owner_standing`) fails this
/// test and is refused, since removing any of them would leave a shape
/// `check_base_node_shape` itself would reject.
fn is_base_content_residual(residual: &str) -> bool {
    strip_embedded_hops(residual).is_some_and(|rest| writes_a_content_band(&rest))
}

#[cfg(test)]
mod required_cap_tests;

#[cfg(test)]
mod role_caps_tests;

/// Whether `p` is a descendant of `ancestor` on a JSON-pointer boundary
/// (`/a/b` is a descendant of `/a`, but `/ab` is not).
fn is_descendant(p: &str, ancestor: &str) -> bool {
    p.len() > ancestor.len()
        && p.as_bytes()[ancestor.len()] == b'/'
        && p.as_bytes()[..ancestor.len()] == *ancestor.as_bytes()
}

/// Whether two JSON-pointer paths overlap as subtrees: equal, or either is a
/// descendant of the other.
/// Consumed cross-module by `SqliteRepository::build_op_snapshot` to prune an Update op's
/// commit-time override set to its own changed-paths closure.
pub(crate) fn paths_overlap(a: &str, b: &str) -> bool {
    a == b || is_descendant(a, b) || is_descendant(b, a)
}

/// Additional capabilities required to write `path`, declared by the world's
/// capability requirements, on top of `required_cap_for_path`'s structural base.
/// A requirement matches when the change path **overlaps** its prefix in either
/// direction: the change writes into the protected subtree (descendant), is the
/// prefix exactly, OR is an ancestor that *covers* the protected subtree (writing
/// `/system` replaces `/system/vision` wholesale). The ancestor case is
/// security-critical — a descendant-only check is bypassable by a coarse parent
/// write. This over-approximates (an ancestor write that does not touch the
/// protected leaf still demands the cap), the safe direction for an authz gate.
/// Boundary-matched, so `/system/visionmode` does not match `/system/vision`.
/// # Examples
///
/// ```
/// use shadowcat::data::document::CapabilityRequirement;
/// use shadowcat::data::permission::declared_caps_for_path;
///
/// let reqs = vec![CapabilityRequirement {
///     path_prefix: "/engine/vision".into(),
///     caps: ["module:edit_vision".to_string()].into(),
/// }];
/// assert_eq!(declared_caps_for_path("/engine/vision/range", &reqs), vec!["module:edit_vision"]);
/// assert!(declared_caps_for_path("/system/hp", &reqs).is_empty());
/// ```
pub fn declared_caps_for_path<'a>(path: &str, reqs: &'a [CapabilityRequirement]) -> Vec<&'a str> {
    let mut out = Vec::new();
    for req in reqs {
        if paths_overlap(path, &req.path_prefix) {
            out.extend(req.caps.iter().map(String::as_str));
        }
    }
    out
}

/// Capabilities required to create/replace a whole document body, declared by the
/// world's capability requirements. A requirement applies when its protected path
/// is **present** in `doc_json` — the Create path writes the entire body at once,
/// so a populated protected subtree must be authorized exactly as an Update to it
/// would be. Closes the create-time bypass of declarative requirements.
///
/// # Examples
///
/// ```
/// use shadowcat::data::document::CapabilityRequirement;
/// use shadowcat::data::permission::declared_caps_for_document;
///
/// let reqs = vec![CapabilityRequirement {
///     path_prefix: "/engine/vision".into(),
///     caps: ["module:edit_vision".to_string()].into(),
/// }];
/// // Create-time: a requirement applies iff its protected path is PRESENT in the body.
/// let with = serde_json::json!({ "engine": { "vision": { "range": 30 } } });
/// let without = serde_json::json!({ "engine": { "x": 0 } });
/// assert_eq!(declared_caps_for_document(&with, &reqs), vec!["module:edit_vision"]);
/// assert!(declared_caps_for_document(&without, &reqs).is_empty());
/// ```
pub fn declared_caps_for_document<'a>(
    doc_json: &serde_json::Value,
    reqs: &'a [CapabilityRequirement],
) -> Vec<&'a str> {
    let mut out = Vec::new();
    for req in reqs {
        if doc_json.pointer(&req.path_prefix).is_some() {
            out.extend(req.caps.iter().map(String::as_str));
        }
    }
    out
}

/// A user's effective capabilities on a document. `all` is the GM/admin
/// unconditional short-circuit (holds every capability); when the document
/// caps the GM via `gm_role`, that GM resolves `caps`/`all` like any other
/// actor through the same role-floor logic (`all: false`, a real populated
/// `caps` set), so `caps` is not exclusively "for a non-GM". `see_gm_only`
/// drives `GmOnly` redaction and stays `true` for any `WorldRole::Gm` actor
/// regardless of `gm_role` — property-tier visibility is unaffected by the
/// whole-document capability cap. `is_owner` additionally admits the
/// `OwnerOrGm` tier (a player still sees their own hidden PC's name) WITHOUT
/// widening to `GmOnly`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::permission::{cap, Access};
///
/// let access = Access {
///     caps: [cap::READ.to_string()].into(),
///     all: false,
///     see_gm_only: false,
///     is_owner: false,
///     user_id: None,
/// };
/// assert!(access.has(cap::READ));
/// assert!(!access.has(cap::WRITE_FIELDS));
/// ```
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Access {
    /// Capabilities this user holds on the document (unioned role + user grants).
    pub caps: BTreeSet<String>,
    /// Unconditional everything (the un-capped GM/admin short-circuit); `has`
    /// returns true for every capability when set.
    pub all: bool,
    /// Passes the `GmOnly` property tier; stays true for any `WorldRole::Gm`
    /// even when `gm_role` caps their whole-document access.
    pub see_gm_only: bool,
    /// The recipient is the document's EFFECTIVE owner; admits the `OwnerOrGm`
    /// property tier without widening to `GmOnly`.
    pub is_owner: bool,
    /// The resolving user's id; the only input to `Visibility::Recipients`
    /// membership. `None` marks a viewer-less `Access` (the public search
    /// index), which can never match a recipient list.
    pub user_id: Option<Uuid>,
}

impl Access {
    /// Whether the user holds capability `c` (GM holds everything).
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::permission::{cap, Access};
    ///
    /// let access = Access {
    ///     caps: [cap::READ.to_string()].into(),
    ///     all: false,
    ///     see_gm_only: false,
    ///     is_owner: false,
    ///     user_id: None,
    /// };
    /// assert!(access.has(cap::READ));
    /// assert!(!access.has(cap::DELETE));
    /// ```
    pub fn has(&self, c: &str) -> bool {
        self.all || self.caps.contains(c)
    }

    /// Whether a property declared at visibility tier `v` is readable by this
    /// recipient. `GmOnly` requires the GM short-circuit; `OwnerOrGm` also admits
    /// the document owner. The single redaction predicate (`filter_properties`,
    /// `collect_hidden`).
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::document::Visibility;
    /// use shadowcat::data::permission::Access;
    ///
    /// let owner = Access {
    ///     caps: Default::default(),
    ///     all: false,
    ///     see_gm_only: false,
    ///     is_owner: true,
    ///     user_id: None,
    /// };
    /// assert!(owner.can_see(&Visibility::OwnerOrGm)); // owner sees their own hidden fields
    /// assert!(!owner.can_see(&Visibility::GmOnly));   // without widening to GM-only
    /// ```
    pub fn can_see(&self, v: &Visibility) -> bool {
        match v {
            Visibility::All => true,
            Visibility::GmOnly => self.see_gm_only,
            Visibility::OwnerOrGm => self.see_gm_only || self.is_owner,
            Visibility::Recipients { recipients } => {
                self.user_id.is_some_and(|u| recipients.contains(&u))
            }
        }
    }
}

/// The built-in capability floor for a `DocRole` (before additive grants).
fn role_floor(role: DocRole) -> BTreeSet<String> {
    let mut s = BTreeSet::new();
    match role {
        DocRole::Owner => {
            s.insert(cap::READ.to_string());
            s.insert(cap::WRITE_FIELDS.to_string());
        }
        DocRole::Observer => {
            s.insert(cap::READ.to_string());
        }
        DocRole::None => {}
    }
    s
}

/// Whether `user` holds the token owner floor on `doc`: `doc` is a token and `user` is
/// its effective owner (the per-token `owner` override, else the linked actor's owner —
/// see `effective_owner`). The one test behind both the `DocRole::Owner` floor in
/// `effective_role` and the `cap::DELETE` grant in `resolve_access`, so the two cannot
/// disagree on who an owner is. No other `doc_type` has an owner floor.
fn holds_token_owner_floor(user: Uuid, doc: &Document, effective_owner: Option<Uuid>) -> bool {
    doc.doc_type == TOKEN_DOC_TYPE && effective_owner == Some(user)
}

/// The document-level role this actor effectively holds, or `None` when they
/// hold the unconditional GM/admin all-access short-circuit — no single role
/// applies, because every capability is granted regardless. Shared by
/// `resolve_access` (which turns this into an `Access`) and
/// `resolve_access_world` (which needs the SAME effective role to layer
/// world-default grants consistently — recomputing it independently from
/// `doc.permissions.default` would silently diverge for a GM whose access is
/// capped via `gm_role`).
fn effective_role(
    user: Uuid,
    world_role: WorldRole,
    doc: &Document,
    effective_owner: Option<Uuid>,
) -> Option<DocRole> {
    // Effective ownership of a TOKEN floors that user at `DocRole::Owner`
    // (READ + WRITE_FIELDS), so a player can move a token assigned to them
    // without the GM stamping a per-token `permissions.users` entry. Scoped to
    // `token`: on every other doc_type `owner` keeps its existing
    // provenance-only meaning and grants no capability. `DocRole` orders
    // Owner < Observer < None, so `min` only ever strengthens — a document's
    // own stronger grant is never downgraded by this floor.
    //
    // The token owner floor is READ + WRITE_FIELDS (`role_floor`) plus DELETE of
    // that token (added in `resolve_access` from `holds_token_owner_floor`, so it
    // follows the same owner test and never reaches a stamped Owner or any other
    // doc_type). MANAGE_EMBEDDED and EDIT_PERMISSIONS are not in the floor. The
    // floored role is the same role that then selects additive capability grants,
    // so an effective owner also picks up `permissions.capabilities.by_role[Owner]`
    // and the world's `by_role[Owner]` — up to and including MANAGE_EMBEDDED /
    // EDIT_PERMISSIONS if a deployment grants them there. Intended: it is exactly
    // what a stamped `permissions.users[user] = Owner` yields for those
    // capabilities, so inherited and stamped ownership cannot diverge. Nothing
    // else widens out of the box (the shipped `by_role` maps are empty); a
    // deployment that populates `by_role[Owner]` is choosing to hand every Owner
    // that capability.
    //
    // CONSEQUENCE a deployment must weigh before granting `by_role[Owner] ⊇
    // EDIT_PERMISSIONS`: that reaches `/owner`, so an effective owner can write
    // `/owner = self`, which PINS the token — the override wins, and a GM
    // re-assigning the actor no longer re-owns it, silently defeating the
    // inheritance mechanism. The same grant reaches `/permissions`, so they can
    // also lock the GM out of the document entirely. Parity with a stamped owner
    // holds exactly; the Owner POPULATION is "every player with an assigned actor", not a
    // hand-enumerated set.
    let owner_floor = holds_token_owner_floor(user, doc, effective_owner);
    let floor = |r: DocRole| {
        if owner_floor {
            r.min(DocRole::Owner)
        } else {
            r
        }
    };
    if world_role == WorldRole::Gm {
        let fallback = doc.permissions.gm_role?;
        return Some(floor(
            doc.permissions
                .users
                .get(&user)
                .copied()
                .unwrap_or(fallback),
        ));
    }
    Some(floor(
        doc.permissions
            .users
            .get(&user)
            .copied()
            .unwrap_or(doc.permissions.default),
    ))
}

/// Resolve a user's effective capabilities on a document. A world GM (or
/// server admin, which resolves to GM) holds every capability UNLESS the
/// document's `gm_role` caps them to an ordinary per-document role (see
/// `effective_role`) — used by restricted-audience chat messages. Otherwise
/// the user's `DocRole` (per-user, else the document default) seeds a
/// built-in floor that the document's additive grants (`by_role`, `by_user`)
/// widen.
///
/// The caller MUST resolve `effective_owner` from its source before calling:
/// the ECS actor table (ws egress), a batched prefetch (list route),
/// `effective_owner_of` / `load_effective_owner` (single-doc routes, search,
/// write path). Passing the literal `doc.owner` is correct ONLY for document
/// types that can never carry an actor link (e.g. scene pings, region
/// fields) — for any other type it under-permits, treating an inheriting
/// owner as a stranger.
/// # Examples
///
/// ```
/// use shadowcat::data::document::{Document, WorldRole};
/// use shadowcat::data::permission::{cap, resolve_access};
///
/// let doc: Document = serde_json::from_value(serde_json::json!({
///     "id": "00000000-0000-0000-0000-000000000001",
///     "scope": { "kind": "world", "world_id": "00000000-0000-0000-0000-0000000000aa" },
///     "doc_type": "note",
///     "schema_version": 1,
///     "system": {},
///     "created_at": 0,
///     "updated_at": 0
/// })).unwrap();
///
/// // Default PermissionSet denies: a player gets no READ (fail-closed) ...
/// let player = uuid::Uuid::new_v4();
/// assert!(!resolve_access(player, WorldRole::Player, &doc, None).has(cap::READ));
/// // ... while a GM (no gm_role cap set) short-circuits to everything.
/// assert!(resolve_access(player, WorldRole::Gm, &doc, None).all);
/// ```
pub fn resolve_access(
    user: Uuid,
    world_role: WorldRole,
    doc: &Document,
    effective_owner: Option<Uuid>,
) -> Access {
    let Some(role) = effective_role(user, world_role, doc, effective_owner) else {
        return Access {
            caps: BTreeSet::new(),
            all: true,
            see_gm_only: true,
            is_owner: true,
            user_id: Some(user),
        };
    };
    let mut caps = role_floor(role);
    // A token's effective owner may delete that token. The grant is keyed on the
    // token owner floor, not on `DocRole::Owner`: a stamped `permissions.users`
    // Owner on a token, or an Owner of any other doc_type, gains nothing here.
    if holds_token_owner_floor(user, doc, effective_owner) {
        caps.insert(cap::DELETE.to_string());
    }
    if let Some(extra) = doc.permissions.capabilities.by_role.get(&role) {
        caps.extend(extra.iter().cloned());
    }
    if let Some(extra) = doc.permissions.capabilities.by_user.get(&user) {
        caps.extend(extra.iter().cloned());
    }
    Access {
        caps,
        all: false,
        // A GM capped via `gm_role` remains the GM for property-tier
        // (`GmOnly`/`OwnerOrGm`) visibility purposes even though their
        // whole-document READ is now floor-gated like anyone else's.
        see_gm_only: world_role == WorldRole::Gm,
        // Same rule as the capability floor: the OwnerOrGm redaction tier admits
        // the EFFECTIVE owner, so ownership means one thing across authz and
        // redaction.
        is_owner: effective_owner == Some(user),
        user_id: Some(user),
    }
}

/// `resolve_access` plus a world's default capability grants, layered
/// additively on top of the per-document resolution (unaffected when
/// `resolve_access` already returned the unconditional GM short-circuit).
/// World defaults let a deployment grant, e.g., every Owner in a world
/// `core:manage_embedded` without editing each document. Uses the SAME
/// `effective_role` as `resolve_access` — including a `gm_role`-capped GM's
/// fallback role — so a world-level grant for that role also applies to them.
///
/// Same `effective_owner` resolution contract as `resolve_access`: the
/// caller must resolve it from its source, and a literal `doc.owner` is
/// correct only for document types that can never carry an actor link.
/// # Examples
///
/// ```
/// use shadowcat::data::document::{DocRole, Document, WorldCapDefaults, WorldRole};
/// use shadowcat::data::permission::resolve_access_world;
///
/// let mut doc: Document = serde_json::from_value(serde_json::json!({
///     "id": "00000000-0000-0000-0000-000000000001",
///     "scope": { "kind": "world", "world_id": "00000000-0000-0000-0000-0000000000aa" },
///     "doc_type": "note",
///     "schema_version": 1,
///     "system": {},
///     "created_at": 0,
///     "updated_at": 0
/// })).unwrap();
/// doc.permissions.default = DocRole::Observer;
///
/// // A world-level by_role grant layers onto the per-document role floor.
/// let mut defaults = WorldCapDefaults::default();
/// defaults.all.by_role.entry(DocRole::Observer).or_default().insert("module:x".into());
///
/// let player = uuid::Uuid::new_v4();
/// let grants = defaults.grants_for(&doc.doc_type); // world defaults, projected per doc_type
/// let access = resolve_access_world(player, WorldRole::Player, &doc, &grants, None);
/// assert!(access.has("module:x"));
/// ```
pub fn resolve_access_world(
    user: Uuid,
    world_role: WorldRole,
    doc: &Document,
    world_grants: &CapabilityGrants,
    effective_owner: Option<Uuid>,
) -> Access {
    let mut access = resolve_access(user, world_role, doc, effective_owner);
    if access.all {
        return access;
    }
    let role = effective_role(user, world_role, doc, effective_owner)
        .expect("access.all was false, so effective_role returned Some (see resolve_access)");
    if let Some(extra) = world_grants.by_role.get(&role) {
        access.caps.extend(extra.iter().cloned());
    }
    if let Some(extra) = world_grants.by_user.get(&user) {
        access.caps.extend(extra.iter().cloned());
    }
    access
}

/// Project world-default grants down to what a single user needs to replicate
/// access resolution client-side: the per-role tiers (world policy, no PII) plus
/// **only** this user's own per-user grants. Other users' UUIDs and grants are
/// dropped — the full `by_user` map must never cross to a client.
/// # Examples
///
/// ```
/// use shadowcat::data::document::CapabilityGrants;
/// use shadowcat::data::permission::project_grants_for;
///
/// let me = uuid::Uuid::new_v4();
/// let other = uuid::Uuid::new_v4();
/// let mut grants = CapabilityGrants::default();
/// grants.by_user.entry(me).or_default().insert("module:x".into());
/// grants.by_user.entry(other).or_default().insert("module:y".into());
///
/// // Only the recipient's own by_user entry survives projection.
/// let mine = project_grants_for(&grants, me);
/// assert!(mine.by_user.contains_key(&me));
/// assert!(!mine.by_user.contains_key(&other));
/// ```
pub fn project_grants_for(grants: &CapabilityGrants, user: Uuid) -> CapabilityGrants {
    CapabilityGrants {
        by_role: grants.by_role.clone(),
        by_user: grants
            .by_user
            .get(&user)
            .map(|caps| std::iter::once((user, caps.clone())).collect())
            .unwrap_or_default(),
    }
}

/// Project world-level `RoleCaps` down to a single role's own capabilities — nothing about
/// any other role crosses (a Player projection never carries the Gm's `by_type` entries).
/// # Examples
///
/// ```
/// use shadowcat::data::document::{RoleCaps, WorldRole};
/// use shadowcat::data::permission::project_role_caps_for;
///
/// let mut caps = RoleCaps::default();
/// caps.all.entry(WorldRole::Player).or_default().insert("core:create".into());
/// caps.all.entry(WorldRole::Gm).or_default().insert("core:manage_world".into());
///
/// let mine = project_role_caps_for(&caps, WorldRole::Player);
/// assert!(mine.all.contains("core:create"));
/// assert!(!mine.all.contains("core:manage_world"));
/// ```
pub fn project_role_caps_for(caps: &RoleCaps, role: WorldRole) -> RoleCapabilities {
    RoleCapabilities {
        all: caps.all.get(&role).cloned().unwrap_or_default(),
        by_type: caps
            .by_type
            .iter()
            .filter_map(|(doc_type, by_role)| {
                by_role
                    .get(&role)
                    .map(|set| (doc_type.clone(), set.clone()))
            })
            .collect(),
    }
}

/// A redaction input the classifier could not place in a content band. Egress
/// withholds rather than guessing: the alternatives are shipping a document whose
/// structural envelope was silently rewritten, or panicking the request.
///
/// # Examples
///
/// ```
/// use shadowcat::data::permission::RedactionError;
///
/// let err = RedactionError { pointer: "/permissions/default".to_string() };
/// assert_eq!(err.to_string(), "unclassifiable redaction pointer /permissions/default");
/// ```
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RedactionError {
    /// The pointer that could not be classified.
    pub pointer: String,
}

impl std::fmt::Display for RedactionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "unclassifiable redaction pointer {}", self.pointer)
    }
}

impl std::error::Error for RedactionError {}

/// Whether any entry of `tiers` is a `Visibility::Recipients` list. A GM's
/// `see_gm_only` sight short-circuits redaction for every other tier, but a
/// recipient list admits by exact membership and never by role, so a document
/// or command carrying one cannot take the short-circuit: it goes through
/// `Access::can_see` like any other recipient's view.
fn has_recipients_tier<'a>(tiers: impl IntoIterator<Item = &'a Visibility>) -> bool {
    tiers
        .into_iter()
        .any(|v| matches!(v, Visibility::Recipients { .. }))
}

/// `has_recipients_tier` over `doc`'s own overrides and, recursively, every
/// embedded child's.
fn holds_recipients_tier(doc: &Document) -> bool {
    has_recipients_tier(doc.permissions.property_overrides.values())
        || doc.embedded.values().flatten().any(holds_recipients_tier)
}

/// Produce the recipient's view of a document: when `access.see_gm_only` is
/// false, strip every property whose override is `GmOnly`. A document holding
/// a `Visibility::Recipients` tier is filtered for every recipient, a GM
/// included, since that tier never admits by role. Fails closed with
/// `RedactionError` when a `property_overrides` pointer cannot be classified by
/// `redaction_target` — withholding, never guessing at what the pointer meant.
/// # Examples
///
/// ```
/// use shadowcat::data::document::Document;
/// use shadowcat::data::permission::{filter_properties, Access};
///
/// let doc: Document = serde_json::from_value(serde_json::json!({
///     "id": "00000000-0000-0000-0000-000000000001",
///     "scope": { "kind": "world", "world_id": "00000000-0000-0000-0000-0000000000aa" },
///     "doc_type": "note",
///     "schema_version": 1,
///     "permissions": {
///         "default": "observer",
///         "users": {},
///         "property_overrides": { "/system/secret": "gm_only" },
///         "capabilities": { "by_role": {}, "by_user": {} },
///         "gm_role": null
///     },
///     "system": { "secret": "MOCK_SECRET_A", "public": 1 },
///     "created_at": 0,
///     "updated_at": 0
/// })).unwrap();
///
/// let observer = Access {
///     caps: Default::default(),
///     all: false,
///     see_gm_only: false,
///     is_owner: false,
///     user_id: None,
/// };
/// let filtered = filter_properties(&doc, &observer).unwrap();
/// assert!(filtered.system.get("secret").is_none()); // stripped BEFORE transmission
/// assert_eq!(filtered.system["public"], 1);
/// ```
pub fn filter_properties(doc: &Document, access: &Access) -> Result<Document, RedactionError> {
    let mut out = doc.clone();
    if access.see_gm_only && !holds_recipients_tier(doc) {
        return Ok(out);
    }
    // Each embedded child carries its own `property_overrides`, independent of the
    // parent's. A non-GM recipient must not see any GmOnly field at any depth, so
    // recurse with the same recipient access (the `see_gm_only` flag is the
    // recipient's, applied at every level) before stripping the parent's own.
    let embedded = std::mem::take(&mut out.embedded);
    out.embedded = embedded
        .into_iter()
        .map(|(k, v)| -> Result<_, RedactionError> {
            let children = v
                .into_iter()
                .map(|c| filter_properties(&c, access))
                .collect::<Result<Vec<_>, _>>()?;
            Ok((k, children))
        })
        .collect::<Result<_, _>>()?;
    let hidden = hidden_own_pointers(doc, access)?;
    for tier in out.permissions.property_overrides.values_mut() {
        if let Visibility::Recipients { recipients } = tier {
            if !access.user_id.is_some_and(|u| recipients.contains(&u)) {
                recipients.clear();
            }
        }
    }
    let mut whole = serde_json::to_value(&out).expect("document serializes");
    redact_pointers(&mut whole, &hidden)?;
    serde_json::from_value(whole).map_err(|_| RedactionError {
        pointer: "<document>".to_string(),
    })
}

/// Remove every `hidden` pointer from `whole`, a serialized document-shaped
/// tree, the one way egress removes a hidden value: a `RedactionTarget::Band`
/// pointer nulls the band in place, a `Within` pointer strips the value
/// (`strip_pointer`), an unclassifiable pointer fails closed. THE single
/// redaction step: `filter_properties` applies it to a whole document under
/// the recipient's hidden set, and `merge::plan::merge3` applies it to a
/// stored `base` snapshot's band tree under the TEMPLATE's hidden set, so
/// the base and parent sides of a merge are reduced by one procedure and
/// agree on what the requester may see.
pub(crate) fn redact_pointers(
    whole: &mut serde_json::Value,
    hidden: &[String],
) -> Result<(), RedactionError> {
    for pointer in hidden {
        match redaction_target(pointer) {
            Some(RedactionTarget::Band) => {
                if let Some(f) = whole.pointer_mut(pointer) {
                    *f = serde_json::Value::Null;
                }
            }
            Some(RedactionTarget::Within) => strip_pointer(whole, pointer),
            None => {
                return Err(RedactionError {
                    pointer: pointer.clone(),
                })
            }
        }
    }
    Ok(())
}

/// Every `(pointer, tier)` pair of `doc`'s OWN redaction policy at THIS level, pointers
/// relative to `doc`'s own root: its `property_overrides`, each classified via
/// `redaction_target` (fail closed on an unclassifiable pointer), the hardcoded `/base`
/// entry, the secret-identity set of a token whose `identity_hidden` flag is on
/// (`identity_hidden_pointers`), and the `/base` snapshot's RECORDED policy (`base_policy`). No embedded recursion
/// through the live children — this is the one per-document statement of "what this
/// document hides", which `collect_overrides` walks positionally through embedded descendants
/// and `filter_properties`/`hidden_own_pointers` read at a single level.
///
/// `base` is a snapshot of the TEMPLATE's bands (full, unredacted — `merge::bands::snapshot_base`
/// of the template at the last merge write; the stamped document's own bands at Create). Three
/// rules govern its egress, all from this function: (1) the whole band is hardcoded
/// `OwnerOrGm`, unconditional and non-overridable, so no recipient outside the owner-or-GM
/// pair ever receives the raw snapshot; (2) the whole band is `GmOnly` when the snapshot
/// records that the instance's owner held no READ on the template
/// (`StoredBase::owner_standing` is `OwnerStanding::Stranger`), so the owner receives no
/// template content through `/base` at all; (3) inside it, every pointer the snapshot's own
/// recorded `property_overrides` name is hidden at the recorded tier — the policy the
/// TEMPLATE carried over that content, verbatim, stored WITH the content by `snapshot_base`
/// (`MergeBase::property_overrides`, `EmbeddedBaseChild::property_overrides`, the embedded
/// records addressed at their positions in the snapshot) — evaluated under the recorded
/// standing (`OwnerStanding::relate`): a recorded `OwnerOrGm` is the template owner's tier,
/// so it admits the instance's owner only when that owner is the template's owner too. The
/// owner therefore receives `/base` minus exactly what the template hid FROM THEM, with no
/// template lookup on the egress path. The synthetic `/base` entries are never classified
/// (they are hardcoded, not user-supplied); a recorded entry is classified as
/// `/base{pointer}`, which is what egress strips.
///
/// Classifies every REAL override pointer via `redaction_target` eagerly (not only the hidden
/// ones): safe because every document reaching this function has already passed
/// `validation::validate_property_overrides` at its OWN write time (both `apply_command` and
/// `apply_intent` call it on the full post-image, recursing into every embedded descendant,
/// before any document reaches storage) — an unclassifiable REAL override pointer cannot exist
/// in persisted data. Still returns `Result` to fail closed on pre-validation legacy/hand-seeded
/// data.
fn own_overrides(doc: &Document) -> Result<Vec<(String, Visibility)>, RedactionError> {
    let mut out = Vec::with_capacity(doc.permissions.property_overrides.len() + 1);
    for (p, v) in &doc.permissions.property_overrides {
        if redaction_target(p).is_none() {
            return Err(RedactionError { pointer: p.clone() });
        }
        out.push((p.clone(), v.clone()));
    }
    out.push(("/base".to_string(), Visibility::OwnerOrGm));
    // Both synthesized and author-set entries for one pointer stay in `out`:
    // `hidden_from_overrides` hides a pointer when ANY entry's tier is unseen, so the stricter
    // tier wins without a merge step.
    out.extend(identity_hidden_pointers(doc));
    if let Some(base) = &doc.base {
        let stored: StoredBase =
            serde_json::from_value(base.clone()).map_err(|_| RedactionError {
                pointer: "/base".to_string(),
            })?;
        if stored.owner_standing == OwnerStanding::Stranger {
            out.push(("/base".to_string(), Visibility::GmOnly));
        }
        base_policy(&stored.snapshot, "/base", stored.owner_standing, &mut out)?;
    }
    Ok(out)
}

/// The policy a `base` snapshot's ROOT records over its own content
/// (`MergeBase::property_overrides`), each entry emitted as `{prefix}{pointer}`
/// at the recorded tier related to `standing` (`OwnerStanding::relate`), then
/// recursing into the records under `embedded` at their snapshot positions
/// (`{prefix}/embedded/<coll>/<k>`) via `base_policy_child`, under the same
/// standing. `standing` is the ROOT's `owner_standing` (`StoredBase`),
/// resolved by the caller — a `Stranger` root's whole-band `GmOnly` floor is
/// pushed by the caller before this runs, not here, since it applies to the
/// WHOLE band regardless of whether the snapshot records any policy at all.
///
/// Reads `node` through `MergeBase`, the same typed deserializer
/// `validation::check_base_node_shape` validates at ingest and `compute_pull`/
/// `plan_to_update` read at merge time — never raw JSON. Because
/// `MergeBase`/`EmbeddedBaseChild` carry no field defaults, the CALLER's
/// `serde_json::from_value::<StoredBase>` step is where every one of
/// `check_base_node_shape`'s required-key rules is enforced (a node that is
/// not an object, a policy map or `embedded` map that is absent or malformed,
/// a tier that does not parse as a `Visibility`) — a coalesced absence there
/// (reading a missing policy map as "nothing hidden") is silent
/// under-redaction, not a parse failure the caller ever sees, so this function
/// itself has no fallible shape step left: the only remaining fail-closed
/// check is `writes_a_content_band`, since a typed `property_overrides` key is
/// an arbitrary `String` the deserializer does not constrain to a mergeable
/// band pointer.
fn base_policy(
    root: &MergeBase,
    prefix: &str,
    standing: OwnerStanding,
    out: &mut Vec<(String, Visibility)>,
) -> Result<(), RedactionError> {
    collect_band_policy(&root.property_overrides, prefix, standing, out)?;
    for (coll, records) in &root.embedded {
        for (k, record) in records.iter().enumerate() {
            base_policy_child(
                record,
                &format!("{prefix}/embedded/{coll}/{k}"),
                standing,
                out,
            )?;
        }
    }
    Ok(())
}

/// `base_policy`'s recursive step for an `EmbeddedBaseChild` record: the
/// record's own `propertyOverrides`, then its own `embedded` records at their
/// snapshot positions, under the SAME standing the root resolved (a record
/// never carries its own `owner_standing` — that key lives only at the root).
fn base_policy_child(
    node: &EmbeddedBaseChild,
    prefix: &str,
    standing: OwnerStanding,
    out: &mut Vec<(String, Visibility)>,
) -> Result<(), RedactionError> {
    collect_band_policy(&node.property_overrides, prefix, standing, out)?;
    for (coll, records) in &node.embedded {
        for (k, record) in records.iter().enumerate() {
            base_policy_child(
                record,
                &format!("{prefix}/embedded/{coll}/{k}"),
                standing,
                out,
            )?;
        }
    }
    Ok(())
}

/// Emit one `({prefix}{pointer}, tier)` pair per entry of a snapshot node's
/// recorded policy map, fail-closed on a pointer naming no mergeable band —
/// the one shape `MergeBase`/`EmbeddedBaseChild`'s typed deserializer does not
/// itself constrain, since a policy map key is an arbitrary `String`.
fn collect_band_policy(
    policy: &std::collections::BTreeMap<String, Visibility>,
    prefix: &str,
    standing: OwnerStanding,
    out: &mut Vec<(String, Visibility)>,
) -> Result<(), RedactionError> {
    for (p, tier) in policy {
        let pointer = format!("{prefix}{p}");
        if !writes_a_content_band(p) {
            return Err(RedactionError { pointer });
        }
        out.push((pointer, standing.relate(tier.clone())));
    }
    Ok(())
}

/// The `OwnerStanding` of an instance's effective owner on the instance's
/// template: `resolve_access_world` for that user on the template — the same
/// resolution every egress site performs, never a literal `owner`
/// comparison — then `Owner` when the access holds `cap::READ` and
/// `is_owner`, `Reader` with `READ` alone, `Stranger` otherwise. `owner` is
/// `None` for an instance with no effective owner or an owner with no world
/// membership (no `WorldRole` to resolve under), which is `Stranger`: fail
/// closed — `/base` for such an instance reaches a GM alone either way, and
/// an owner assigned later is re-resolved by the next merge write. Both
/// writers of a stored base call this — `apply_intent`'s Create arm and
/// `ws::conn::merge_intents` — so the standing is decided in one place.
///
/// # Examples
///
/// ```
/// use shadowcat::data::document::{CapabilityGrants, Document, OwnerStanding};
/// use shadowcat::data::permission::owner_standing;
///
/// let template: Document = serde_json::from_value(serde_json::json!({
///     "id": "00000000-0000-0000-0000-000000000001",
///     "scope": { "kind": "world", "world_id": "00000000-0000-0000-0000-0000000000aa" },
///     "doc_type": "actor",
///     "schema_version": 1,
///     "system": {},
///     "created_at": 0,
///     "updated_at": 0
/// })).unwrap();
///
/// // No effective owner: fail-closed to Stranger.
/// let standing = owner_standing(None, &template, &CapabilityGrants::default(), None);
/// assert_eq!(standing, OwnerStanding::Stranger);
/// ```
pub fn owner_standing(
    owner: Option<(Uuid, WorldRole)>,
    template: &Document,
    world_grants: &CapabilityGrants,
    template_owner: Option<Uuid>,
) -> OwnerStanding {
    let Some((user, role)) = owner else {
        return OwnerStanding::Stranger;
    };
    let access = resolve_access_world(user, role, template, world_grants, template_owner);
    if !access.has(cap::READ) {
        OwnerStanding::Stranger
    } else if access.is_owner {
        OwnerStanding::Owner
    } else {
        OwnerStanding::Reader
    }
}

/// The pointers of `doc`'s OWN properties (this level only, relative to `doc`'s root) that
/// `access` may NOT see — `own_overrides` filtered through `Access::can_see`. The per-document
/// visibility primitive `filter_properties` strips by and the merge engine's per-document
/// visibility oracle (`merge::visibility::RequesterView`) consults by document IDENTITY at every
/// embedded depth, so egress and the merge answer "what does this recipient not see here" from
/// one function rather than two same-shaped copies.
pub(crate) fn hidden_own_pointers(
    doc: &Document,
    access: &Access,
) -> Result<Vec<String>, RedactionError> {
    Ok(hidden_from_overrides(&own_overrides(doc)?, access))
}

/// Collect every `(absolute_pointer, tier)` pair in `doc`'s own `property_overrides`, plus the
/// hardcoded `/base` `OwnerOrGm` entry (`own_overrides` at each level), recursing into
/// embedded descendants (parent-absolute addressing: a child at `embedded[key][i]` contributes
/// `/embedded/<key>/<i>{pointer}` — the SAME positional addressing `filter_properties`'s own
/// recursion uses). Access-independent: every override regardless of tier, so ONE traversal
/// feeds BOTH the live redaction path (`collect_hidden`, via `hidden_from_overrides`) and
/// commit-time snapshot construction (`OpSnapshot::overrides_at_commit`) — they cannot diverge
/// on how an embedded index is addressed because they share this one walk. Positional
/// addressing is the LIVE document's index space: a consumer whose paths live in another
/// index space (the merge's OUTPUT-indexed conflict paths) must not compare against it — it
/// reads `hidden_own_pointers` per correlated document instead.
pub(crate) fn collect_overrides(
    doc: &Document,
    prefix: &str,
    out: &mut Vec<(String, Visibility)>,
) -> Result<(), RedactionError> {
    for (p, v) in own_overrides(doc)? {
        out.push((format!("{prefix}{p}"), v));
    }
    for (key, children) in &doc.embedded {
        for (idx, child) in children.iter().enumerate() {
            collect_overrides(child, &format!("{prefix}/embedded/{key}/{idx}"), out)?;
        }
    }
    Ok(())
}

/// Filter `overrides` (as produced by `collect_overrides`) down to the absolute pointers
/// `access` may NOT see — the `can_see`-filtering half of the traversal split.
fn hidden_from_overrides(overrides: &[(String, Visibility)], access: &Access) -> Vec<String> {
    overrides
        .iter()
        .filter(|(_, v)| !access.can_see(v))
        .map(|(p, _)| p.clone())
        .collect()
}

/// Lets `Update`-delta redaction honor hidden fields at any embedded depth — the same coverage
/// `filter_properties` gives whole-document egress. A thin wrapper: `collect_overrides` performs
/// the traversal (and classification), `hidden_from_overrides` performs the `can_see` filter —
/// kept as one function because this is `filter_command`'s ONE call site's exact shape.
fn collect_hidden(
    doc: &Document,
    access: &Access,
    prefix: &str,
    out: &mut Vec<String>,
) -> Result<(), RedactionError> {
    let mut overrides = Vec::new();
    collect_overrides(doc, prefix, &mut overrides)?;
    out.extend(hidden_from_overrides(&overrides, access));
    Ok(())
}

/// Whether a change path writes into any document's envelope `permissions` (top-level
/// or embedded) — a `permissions` path segment. Triggers retroactive redaction so a
/// just-hidden field is retracted from recipients who can no longer see it. A `system`
/// field literally named `permissions` over-triggers, which is safe (it only re-nulls
/// already-hidden fields).
/// One of the two triggers of `retracts_hidden`; also gates `scrub_recipient_lists`.
fn touches_permissions(path: &str) -> bool {
    path.split('/').any(|seg| seg == "permissions")
}

/// `cmd` as the user of `ctx` may see it, for an answer to one caller.
///
/// `snapshot` holds the rights of the moment the command was stored: an older event is shown by those,
/// as on the live stream. `None` stands for a command that was made just now, whose rights are the
/// present ones.
pub(crate) async fn filter_for_caller(
    repo: &dyn Repository,
    room: &Room,
    ctx: &PermissionContext,
    cmd: &Command,
    snapshot: Option<&CommandSnapshot>,
) -> Result<Command, DataError> {
    let world_defaults = repo.world_cap_defaults(cmd.world_id).await?;
    let current = load_current_docs(repo, cmd).await;
    let ecs = room.scene().read().await;
    let actor_lookup = |id: &Uuid| ecs.actor(id);
    let present;
    let snapshot = match snapshot {
        Some(stored) => stored,
        None => {
            present = mirror_current_snapshot(cmd, ctx, &current, &actor_lookup);
            &present
        }
    };
    Ok(filter_command(
        cmd,
        snapshot,
        ctx,
        &world_defaults,
        &current,
        actor_lookup,
    ))
}

/// The recipient's view of a broadcast command: ops on unreadable documents are dropped,
/// GmOnly/OwnerOrGm properties/changes stripped. seq/world/author/ts are preserved so the
/// recipient's sequence guard never sees a false gap — a fully redacted command keeps its seq
/// with empty ops.
///
/// Redaction is the CONJUNCTION of two views: what was permitted at commit (`snapshot`) and what
/// is permitted now (`current`) — never fewer checks than either view alone would apply. A
/// pointer is redacted iff it was hidden at commit OR is hidden now; a whole op is dropped
/// unless BOTH the commit-time and current-time whole-document `cap::READ` gate admit it — this
/// asymmetry-closing gate applies uniformly to `Create`/`Update`/`Delete`, not just `Update`
/// (a recipient denied at a document's Create commit-time but currently permitted must not see
/// a LATER Update to the same doc_id either, or they receive field-level data for a document
/// they were never told exists).
///
/// `effective_owner_via` is joined through a caller-supplied in-memory actor source, so this
/// never queries the pool for the CURRENT-time half. The loads this needs (`current`, from
/// `load_current_docs`) are hoisted and awaited by the caller BEFORE calling in. The commit-time
/// half never queries anything live — it is fully derived from `snapshot`, by construction (no
/// live-state parameter exists on this function to reintroduce one from).
///
/// World capability GRANTS (`world_defaults`) are never snapshotted — both halves of the READ
/// conjunction resolve access via `resolve_access_world` with the SAME live `world_defaults`,
/// differing only in the document state, owner, and world ROLE (`world_role_commit` vs
/// `ctx.world_role`) each half carries. World ROLE (GM standing) IS snapshotted, via
/// `world_role_commit`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::command::{Command, Operation};
/// use shadowcat::data::document::{Document, WorldCapDefaults, WorldRole};
/// use shadowcat::data::membership::PermissionContext;
/// use shadowcat::data::permission::{filter_command, mirror_current_snapshot};
///
/// let doc: Document = serde_json::from_value(serde_json::json!({
///     "id": "00000000-0000-0000-0000-000000000001",
///     "scope": { "kind": "world", "world_id": "00000000-0000-0000-0000-0000000000aa" },
///     "doc_type": "item",
///     "schema_version": 1,
///     "system": {},
///     "created_at": 0,
///     "updated_at": 0
/// })).unwrap();
/// let doc_id = doc.id;
/// let cmd = Command {
///     seq: 1,
///     world_id: uuid::Uuid::new_v4(),
///     author: uuid::Uuid::new_v4(),
///     ts: 0,
///     ops: vec![Operation::Create { doc }],
/// };
/// let ctx = PermissionContext { user_id: uuid::Uuid::new_v4(), world_role: WorldRole::Gm };
/// let current = std::collections::HashMap::new();
/// let snapshot = mirror_current_snapshot(&cmd, &ctx, &current, &|_: &uuid::Uuid| None);
///
/// let filtered = filter_command(&cmd, &snapshot, &ctx, &WorldCapDefaults::default(), &current, |_| None);
/// // A GM's unconditional access admits the op at both commit and now.
/// assert_eq!(filtered.ops.len(), 1);
/// assert!(matches!(&filtered.ops[0], Operation::Create { doc } if doc.id == doc_id));
/// ```
pub fn filter_command<'a>(
    cmd: &Command,
    snapshot: &CommandSnapshot,
    ctx: &PermissionContext,
    world_defaults: &WorldCapDefaults,
    current: &HashMap<Uuid, CurrentDoc>,
    actor_lookup: impl Fn(&Uuid) -> Option<&'a Document>,
) -> Command {
    // The LAST `Update` op index per `doc_id`. `permissions_before_commit`/
    // `permissions_at_commit`/`owner_before_commit`/`owner_at_commit` are batch-start/
    // batch-end aggregates (captured once per `doc_id`, not per op — see
    // `SqliteRepository::build_op_snapshot`'s callers), so every same-`doc_id` `Update` op in
    // `cmd` resolves an IDENTICAL READ transition. Only the last such op may synthesize the
    // transition's `Create`/`Delete`, or a command with N same-`doc_id` Updates would deliver
    // N duplicate synthesized entries for one doc id.
    let mut last_update_idx_for_doc: HashMap<Uuid, usize> = HashMap::new();
    for (idx, op) in cmd.ops.iter().enumerate() {
        if let Operation::Update { doc_id, .. } = op {
            last_update_idx_for_doc.insert(*doc_id, idx);
        }
    }
    let mut out_ops = Vec::with_capacity(cmd.ops.len());
    for (idx, op) in cmd.ops.iter().enumerate() {
        // A `None` per-op snapshot entry (a legacy `world_events` row carrying no recorded
        // snapshot) drops the op on replay rather than falling back to a live-lookup redaction.
        let Some(op_snapshot) = snapshot.per_op.get(idx).and_then(|s| s.as_ref()) else {
            continue;
        };
        let gm_at_commit = snapshot
            .world_gm_at_commit
            .get(&ctx.user_id)
            .copied()
            .unwrap_or(false);
        let world_role_commit = if gm_at_commit {
            WorldRole::Gm
        } else {
            WorldRole::Player
        };
        match op {
            Operation::Create { doc } => {
                // World capability GRANTS stay current-only at BOTH halves of the READ
                // conjunction (world ROLE is still commit-scoped via `world_role_commit`) — the
                // same live `world_defaults` layered onto `access_current` below.
                let access_commit = resolve_access_world(
                    ctx.user_id,
                    world_role_commit,
                    doc,
                    &world_defaults.grants_for(&doc.doc_type),
                    op_snapshot.owner_at_commit,
                );
                let owner_current = effective_owner_via(doc, &actor_lookup);
                let access_current = resolve_access_world(
                    ctx.user_id,
                    ctx.world_role,
                    doc,
                    &world_defaults.grants_for(&doc.doc_type),
                    owner_current,
                );
                if !access_commit.has(cap::READ) || !access_current.has(cap::READ) {
                    continue;
                }
                // The stored document is the current-time authority: a rewrite that wrote no
                // command (startup realignment, an import) leaves the logged image stale, and a
                // replayed Create must not deliver a document this recipient may not read now.
                // A stored row of another generation (the id was reused) is not this document.
                if let Some(cur) = current.get(&doc.id) {
                    if op_snapshot
                        .created_seq_at_commit
                        .is_none_or(|seq| seq == cur.created_seq)
                    {
                        let stored_access = resolve_access_world(
                            ctx.user_id,
                            ctx.world_role,
                            &cur.doc,
                            &world_defaults.grants_for(&cur.doc.doc_type),
                            effective_owner_via(&cur.doc, &actor_lookup),
                        );
                        if !stored_access.has(cap::READ) {
                            continue;
                        }
                    }
                }
                match filter_properties(doc, &access_current) {
                    Ok(filtered) => out_ops.push(Operation::Create { doc: filtered }),
                    Err(e) => {
                        tracing::warn!(doc_id = %doc.id, error = %e, "redaction failed; dropping Create op for recipient");
                    }
                }
            }
            Operation::Move { doc_id, .. } => {
                // A Move carries only envelope placement (ids) — no content
                // band rides it, so redaction reduces to the whole-document
                // READ conjunction: delivered iff READ at commit AND READ
                // now, the same two gates the Update arm resolves. No
                // transition synthesis is needed: `resolve_access_world`
                // never consults `parent_id`, and a Move changes neither
                // `permissions` nor `owner`, so its own before/commit halves
                // are identical by construction — a same-batch permission
                // change synthesizes through that Update op's own arm.
                let Some(cur) = current.get(doc_id) else {
                    continue;
                };
                if let Some(commit_seq) = op_snapshot.created_seq_at_commit {
                    if cur.created_seq != commit_seq {
                        continue;
                    }
                }
                let commit_doc = Document {
                    doc_type: op_snapshot.doc_type.clone(),
                    permissions: op_snapshot
                        .permissions_at_commit
                        .clone()
                        .unwrap_or_default(),
                    ..cur.doc.clone()
                };
                let access_commit = resolve_access_world(
                    ctx.user_id,
                    world_role_commit,
                    &commit_doc,
                    &world_defaults.grants_for(&commit_doc.doc_type),
                    op_snapshot.owner_at_commit,
                );
                let owner_current = effective_owner_via(&cur.doc, &actor_lookup);
                let access_current = resolve_access_world(
                    ctx.user_id,
                    ctx.world_role,
                    &cur.doc,
                    &world_defaults.grants_for(&cur.doc.doc_type),
                    owner_current,
                );
                if access_commit.has(cap::READ) && access_current.has(cap::READ) {
                    out_ops.push(op.clone());
                }
            }
            Operation::Delete { doc } => {
                // Existence check is INVERTED vs Update: a Delete's current doc is EXPECTED to
                // be absent (that is the point of the op). The created_seq mismatch check
                // applies only when a current doc DOES exist (the id was reused).
                if let Some(commit_seq) = op_snapshot.created_seq_at_commit {
                    if let Some(cur) = current.get(&doc.id) {
                        if cur.created_seq != commit_seq {
                            continue;
                        }
                    }
                }
                // World capability GRANTS stay current-only at BOTH halves of the READ
                // conjunction (world ROLE is still commit-scoped via `world_role_commit`).
                let access_commit = resolve_access_world(
                    ctx.user_id,
                    world_role_commit,
                    doc,
                    &world_defaults.grants_for(&doc.doc_type),
                    op_snapshot.owner_at_commit,
                );
                let owner_current = effective_owner_via(doc, &actor_lookup);
                let access_current = resolve_access_world(
                    ctx.user_id,
                    ctx.world_role,
                    doc,
                    &world_defaults.grants_for(&doc.doc_type),
                    owner_current,
                );
                if !access_commit.has(cap::READ) || !access_current.has(cap::READ) {
                    continue;
                }
                match filter_properties(doc, &access_current) {
                    Ok(filtered) => out_ops.push(Operation::Delete { doc: filtered }),
                    Err(e) => {
                        tracing::warn!(doc_id = %doc.id, error = %e, "redaction failed; dropping Delete op for recipient");
                    }
                }
            }
            Operation::Update { doc_id, changes } => {
                // Absent = does not currently exist → drop.
                let Some(cur) = current.get(doc_id) else {
                    continue;
                };
                if let Some(commit_seq) = op_snapshot.created_seq_at_commit {
                    if cur.created_seq != commit_seq {
                        continue;
                    }
                }
                let commit_doc = Document {
                    doc_type: op_snapshot.doc_type.clone(),
                    permissions: op_snapshot
                        .permissions_at_commit
                        .clone()
                        .unwrap_or_default(),
                    ..cur.doc.clone()
                };
                // World capability GRANTS stay current-only at BOTH halves of the READ
                // conjunction (world ROLE is still commit-scoped via `world_role_commit`).
                // Update never changes doc_type, so `commit_doc.doc_type` and `cur.doc.doc_type`
                // agree; kept on `commit_doc` to pair with the rest of this half's arguments.
                let access_commit = resolve_access_world(
                    ctx.user_id,
                    world_role_commit,
                    &commit_doc,
                    &world_defaults.grants_for(&commit_doc.doc_type),
                    op_snapshot.owner_at_commit,
                );
                let owner_current = effective_owner_via(&cur.doc, &actor_lookup);
                let access_current = resolve_access_world(
                    ctx.user_id,
                    ctx.world_role,
                    &cur.doc,
                    &world_defaults.grants_for(&cur.doc.doc_type),
                    owner_current,
                );
                // READ-transition synthesis: a permission change that grants or revokes
                // this recipient's whole-document READ cannot travel as a field delta —
                // a recipient who never received the Create drops an Update for an
                // unknown id, and one who loses READ would otherwise keep a stale copy.
                // Scoped to THIS op's own before→commit transition; the current-time
                // half still gates delivery of a synthesized Create, and a synthesized
                // Delete carries a stub so nothing hidden rides it.
                //
                // `access_before` uses `owner_before_commit` (the PRE-image effective owner),
                // never `owner_at_commit`: for `TOKEN_DOC_TYPE`, `effective_role`'s ownership
                // floor grants whole-document READ purely from `effective_owner`, independent
                // of `permissions.default`, so an `/owner` reassignment is itself a READ
                // transition. Resolving `access_before` against the POST-image owner (as
                // both sides would then share) makes that transition structurally invisible —
                // `read_before`/`read_commit` always agree, so an old owner losing a token
                // never gets a synthesized `Delete` and a new owner gaining one purely by
                // ownership never gets a synthesized `Create`. `owner_before_commit`'s own
                // doc comment states this precisely.
                if let Some(before_perms) = &op_snapshot.permissions_before_commit {
                    let before_doc = Document {
                        permissions: before_perms.clone(),
                        ..commit_doc.clone()
                    };
                    let access_before = resolve_access_world(
                        ctx.user_id,
                        world_role_commit,
                        &before_doc,
                        &world_defaults.grants_for(&before_doc.doc_type),
                        op_snapshot.owner_before_commit,
                    );
                    let read_before = access_before.has(cap::READ);
                    let read_commit = access_commit.has(cap::READ);
                    if read_before != read_commit {
                        // `permissions_before_commit`/`permissions_at_commit`/
                        // `owner_before_commit`/`owner_at_commit` are batch-start/batch-end
                        // aggregates shared by every same-`doc_id` `Update` op in `cmd` (see
                        // `last_update_idx_for_doc`'s own comment), so every one of them
                        // resolves this SAME transition. Only the last one may synthesize —
                        // an earlier one is dropped outright (never falls through to the
                        // ordinary field-delta path below): that path assumes the recipient
                        // already has whatever access this SAME aggregate snapshot implies,
                        // which is exactly the assumption a genuine transition violates for
                        // every op before the one that actually delivers it.
                        if last_update_idx_for_doc.get(doc_id) == Some(&idx) {
                            if !read_before && read_commit {
                                if access_current.has(cap::READ) {
                                    match filter_properties(&cur.doc, &access_current) {
                                        Ok(filtered) => {
                                            out_ops.push(Operation::Create { doc: filtered })
                                        }
                                        Err(e) => {
                                            tracing::warn!(doc_id = %doc_id, error = %e, "redaction failed; dropping synthesized Create for recipient");
                                        }
                                    }
                                }
                            } else {
                                // No `access_current` gate here, unlike the Create branch above
                                // — intentional, not an oversight. A resync always replays a
                                // full contiguous range: if a LATER command in that same range
                                // re-grants READ, its own commit-time snapshot produces a
                                // compensating synthesized `Create`, so the recipient's final
                                // state still converges correctly even though this Delete fires
                                // unconditionally on the transition alone.
                                out_ops.push(Operation::Delete {
                                    doc: delete_stub(&cur.doc),
                                });
                            }
                        }
                        continue;
                    }
                }
                if !access_commit.has(cap::READ) || !access_current.has(cap::READ) {
                    continue;
                }
                let kept: Vec<FieldChange> = if access_current.see_gm_only
                    && access_commit.see_gm_only
                    && !holds_recipients_tier(&cur.doc)
                    && !has_recipients_tier(op_snapshot.overrides_at_commit.iter().map(|(_, v)| v))
                    && !has_recipients_tier(
                        op_snapshot
                            .retraction_hidden_at_commit
                            .iter()
                            .flatten()
                            .map(|(_, v)| v),
                    ) {
                    changes.clone()
                } else {
                    let mut hidden_current = Vec::new();
                    if let Err(e) =
                        collect_hidden(&cur.doc, &access_current, "", &mut hidden_current)
                    {
                        tracing::warn!(doc_id = %doc_id, error = %e, "redaction failed; dropping Update op for recipient");
                        continue;
                    }
                    let hidden_commit =
                        hidden_from_overrides(&op_snapshot.overrides_at_commit, &access_commit);
                    let mut hidden = hidden_current;
                    hidden.extend(hidden_commit);
                    hidden.sort();
                    hidden.dedup();
                    let mut kept: Vec<FieldChange> = changes
                        .iter()
                        .filter_map(|ch| redact_change(ch, &hidden))
                        .map(|ch| scrub_recipient_lists(ch, access_current.user_id))
                        .collect();
                    // Retraction: use this command's OWN commit-time hidden set, filtered
                    // through THIS recipient's commit-time access only — never the union, and
                    // never whatever is live now. Each retracting command owns its own
                    // retraction moment.
                    if retracts_hidden(&commit_doc.doc_type, changes) {
                        if let Some(retraction) = &op_snapshot.retraction_hidden_at_commit {
                            for ptr in hidden_from_overrides(retraction, &access_commit) {
                                kept.push(FieldChange {
                                    remove: false,
                                    path: ptr,
                                    old: serde_json::Value::Null,
                                    new: serde_json::Value::Null,
                                });
                            }
                        }
                    }
                    // Reveal: a flag flip to off leaves a recipient holding the stripped
                    // copy, so every identity pointer it may now see is re-sent with its
                    // current value. A pointer another override still hides stays out.
                    if retracts_hidden(&commit_doc.doc_type, changes)
                        && !is_identity_hidden_token(&cur.doc)
                    {
                        let whole = serde_json::to_value(&cur.doc).unwrap_or_default();
                        for ptr in identity_pointers(&cur.doc) {
                            let covered = hidden
                                .iter()
                                .any(|h| *h == ptr || ptr.starts_with(&format!("{h}/")));
                            if let (false, Some(value)) = (covered, whole.pointer(&ptr)) {
                                kept.push(FieldChange {
                                    remove: false,
                                    path: ptr,
                                    old: serde_json::Value::Null,
                                    new: value.clone(),
                                });
                            }
                        }
                    }
                    kept
                };
                out_ops.push(Operation::Update {
                    doc_id: *doc_id,
                    changes: kept,
                });
            }
        }
    }
    Command {
        seq: cmd.seq,
        world_id: cmd.world_id,
        author: cmd.author,
        ts: cmd.ts,
        ops: out_ops,
    }
}

/// The envelope-only shape a recipient losing READ receives as a `Delete`: identity and
/// placement (`id`, `doc_type`, `scope`, `parent_id`, `schema_version`, timestamps) with
/// every content band emptied and fail-closed default permissions, so the retraction
/// itself discloses nothing the recipient may no longer see.
fn delete_stub(doc: &Document) -> Document {
    Document {
        name: None,
        source: None,
        base: None,
        owner: None,
        permissions: PermissionSet::default(),
        embedded: Default::default(),
        engine: None,
        system: serde_json::Value::Object(Default::default()),
        ..doc.clone()
    }
}

/// Empty every `Visibility::Recipients` list in a permission-writing `FieldChange` that the
/// viewer is not on, in both `old` and `new`. A `property_overrides` value of that tier names
/// the users a field is for, so a copy of the write that reaches anyone else must not carry the
/// ids; `filter_properties` applies the same rule to a whole document's own overrides, so a
/// Create and an Update disclose the same thing. The key stays, since the tier it sits under
/// still resolves to "not this viewer". A change whose path does not touch `permissions`
/// is returned unchanged.
fn scrub_recipient_lists(mut ch: FieldChange, viewer: Option<Uuid>) -> FieldChange {
    /// Clears the `recipients` array of every object in `value` that has one and does not list
    /// `viewer`. An object is a `Visibility::Recipients` value exactly when its only key is
    /// `recipients`, the untagged wire form.
    fn walk(value: &mut serde_json::Value, viewer: Option<Uuid>) {
        match value {
            serde_json::Value::Object(map) => {
                if map.len() == 1 {
                    if let Some(serde_json::Value::Array(list)) = map.get_mut("recipients") {
                        let listed = viewer.is_some_and(|u| {
                            list.iter().any(|v| v.as_str() == Some(&u.to_string()))
                        });
                        if !listed {
                            list.clear();
                        }
                        return;
                    }
                }
                map.values_mut().for_each(|v| walk(v, viewer));
            }
            serde_json::Value::Array(items) => items.iter_mut().for_each(|v| walk(v, viewer)),
            _ => {}
        }
    }
    if touches_permissions(&ch.path) {
        walk(&mut ch.old, viewer);
        walk(&mut ch.new, viewer);
    }
    ch
}

/// Redact one `FieldChange` for a recipient who cannot see GM-only properties,
/// using the same subtree semantics as `filter_properties` (exact-pointer
/// matching would leak nested fields):
/// - if the change targets a GM-only pointer or any descendant of one, the
///   change carries hidden data and is dropped entirely (`None`);
/// - if the change writes an ancestor of a GM-only pointer, the hidden subtree
///   is stripped from both the pre-image (`old`) and the new value.
fn redact_change(ch: &FieldChange, gm_only: &[String]) -> Option<FieldChange> {
    for ov in gm_only {
        if &ch.path == ov || ch.path.starts_with(&format!("{ov}/")) {
            return None;
        }
    }
    let mut old = ch.old.clone();
    let mut new = ch.new.clone();
    let mut changed = false;
    let prefix = format!("{}/", ch.path);
    for ov in gm_only {
        if let Some(rel) = ov.strip_prefix(&prefix) {
            let rel_ptr = format!("/{rel}");
            strip_pointer(&mut old, &rel_ptr);
            strip_pointer(&mut new, &rel_ptr);
            changed = true;
        }
    }
    if changed {
        // Preserve the removal flag: redacting a nested GM-only subtree out of an
        // ancestor-targeting change must not downgrade a key REMOVAL into a set-to-null
        // (`null` != absent) for the recipient. Only `old`/`new` are stripped.
        Some(FieldChange {
            remove: ch.remove,
            path: ch.path.clone(),
            old,
            new,
        })
    } else {
        Some(ch.clone())
    }
}

/// Remove the value a `RedactionTarget::Within` pointer names, if present.
///
/// Both the descent and the terminal step handle an ARRAY container by index, because a
/// pointer segment carries no evidence of which it names: `/system/inventory/0` is an
/// object key `"0"` for one document and an array index for the next, so refusing index
/// segments at ingress is not decidable and skipping them at egress ships the hidden value.
/// A no-op here is a silent fail-open — this is a secrecy gate, so every classified pointer
/// must actually be acted on.
///
/// The terminal step differs by container, deliberately:
/// - an object key is REMOVED (true absence, which is what `Within`'s callers rely on);
/// - an array element is set to `Null` in place, never removed. Removal renumbers every
///   later element, so a recipient's copy would disagree with the authoritative array on
///   what index a value lives at; `remove_pointer` refuses leaf index removal for that same
///   reason, leaving whole-array replacement as the only way an array changes length.
fn strip_pointer(root: &mut serde_json::Value, pointer: &str) {
    let tokens: Vec<String> = pointer
        .split('/')
        .skip(1)
        .map(|t| t.replace("~1", "/").replace("~0", "~"))
        .collect();
    if tokens.is_empty() {
        return;
    }
    let mut cur = root;
    for tok in &tokens[..tokens.len() - 1] {
        let next = match cur {
            serde_json::Value::Object(m) => m.get_mut(tok),
            serde_json::Value::Array(a) => match tok.parse::<usize>() {
                Ok(idx) => a.get_mut(idx),
                Err(_) => return,
            },
            _ => return,
        };
        match next {
            Some(v) => cur = v,
            None => return,
        }
    }
    let last = &tokens[tokens.len() - 1];
    match cur {
        serde_json::Value::Object(m) => {
            m.remove(last);
        }
        serde_json::Value::Array(a) => {
            if let Ok(idx) = last.parse::<usize>() {
                if let Some(slot) = a.get_mut(idx) {
                    *slot = serde_json::Value::Null;
                }
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests;
