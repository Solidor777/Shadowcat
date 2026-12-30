//! These tests exercise `conn::merge_intents`'s wire-dispatch layer
//! (`merge_intents::handle_merge_intent`).
//!
//! They cover the stateless two-call flow, the owner-or-GM and per-path authorization
//! derivations, push's per-instance visibility/capability outcomes, and the
//! `WriteOrigin::TemplateMerge` commit's broadcast/redaction behaviour.
//!
//! The fixture pattern mirrors the harness construction of `combat_intents`.

use super::*;
use crate::auth::role::ServerRole;
use crate::data::command::{FieldChange, Operation};
use crate::data::document::{DocRole, Document, Source, Visibility, WorldRole};
use crate::data::membership::PermissionContext;
use crate::data::permission::filter_command;
use crate::data::DataError;
use crate::merge::{MergeBase, ParentKind};
use crate::modules::ModuleScanCache;
use crate::ws::conn::merge_intents::{commit_error, handle_merge_intent};
use crate::ws::protocol::ChangeRef;
use crate::ws::protocol::{
    MergeErrorKind, MergeOutcome, MergePullInput, MergePullStatus, MergePushInput,
    MergeResultReply, MergeRevertInput, MergeRevertStatus, PushInstanceStatus, UndoWarningKind,
};
use crate::ws::room::undo::{ModuleSource, UndoRefusal, UndoRequest};
use crate::ws::room::{Room, RoomRegistry};
use crate::ws::test_support::no_assets;
use std::collections::BTreeMap;

/// A GM, a player, and an unrelated bystander in one world, with a live room.
struct Harness {
    /// The backing repository.
    repo: Arc<SqliteRepository>,
    /// The world's room.
    room: Arc<Room>,
    /// GM permission context.
    gm: PermissionContext,
    /// Player permission context.
    player: PermissionContext,
    /// Bystander permission context: a world member with no relationship to any
    /// fixture document.
    bystander: PermissionContext,
    /// The world the fixture lives in.
    world_id: Uuid,
    /// Cached `WorldCapDefaults`, for `filter_command`.
    world_defaults: crate::data::document::WorldCapDefaults,
}

impl Harness {
    /// The current stored document `id`.
    async fn get(&self, id: Uuid) -> Document {
        self.repo.get_document(id).await.unwrap().expect("document")
    }

    /// Create `doc` via a GM-authored `Operation::Create` through the one write
    /// path (which derives the instance's `base` at ingest).
    async fn create(&self, doc: Document) {
        self.room
            .publish(
                self.repo.as_ref(),
                &self.gm,
                vec![Operation::Create { doc }],
                0,
                WriteOrigin::Client,
            )
            .await
            .unwrap();
    }

    /// Whole-band `/system` rewrite of `id` as the GM.
    async fn set_system(&self, id: Uuid, system: serde_json::Value) {
        let cur = self.get(id).await;
        self.room
            .publish(
                self.repo.as_ref(),
                &self.gm,
                vec![Operation::Update {
                    doc_id: id,
                    changes: vec![FieldChange {
                        path: "/system".into(),
                        old: cur.system.clone(),
                        new: system,
                        remove: false,
                    }],
                }],
                0,
                WriteOrigin::Client,
            )
            .await
            .unwrap();
    }

    /// Whole-map `/permissions/property_overrides` rewrite of `id` as the GM.
    async fn set_overrides(&self, id: Uuid, overrides: &[(&str, Visibility)]) {
        let cur = self.get(id).await;
        let new: std::collections::BTreeMap<String, Visibility> = overrides
            .iter()
            .map(|(p, v)| ((*p).to_string(), v.clone()))
            .collect();
        self.room
            .publish(
                self.repo.as_ref(),
                &self.gm,
                vec![Operation::Update {
                    doc_id: id,
                    changes: vec![FieldChange {
                        path: "/permissions/property_overrides".into(),
                        old: serde_json::to_value(&cur.permissions.property_overrides).unwrap(),
                        new: serde_json::to_value(&new).unwrap(),
                        remove: false,
                    }],
                }],
                0,
                WriteOrigin::Client,
            )
            .await
            .unwrap();
    }

    /// Whole-collection `/embedded/items` rewrite of `id` as the GM.
    async fn set_items(&self, id: Uuid, items: Vec<Document>) {
        let cur = self.get(id).await;
        let old = cur
            .embedded
            .get("items")
            .map_or(serde_json::Value::Null, |kids| {
                serde_json::to_value(kids).unwrap()
            });
        self.room
            .publish(
                self.repo.as_ref(),
                &self.gm,
                vec![Operation::Update {
                    doc_id: id,
                    changes: vec![FieldChange {
                        path: "/embedded/items".into(),
                        old,
                        new: serde_json::to_value(&items).unwrap(),
                        remove: false,
                    }],
                }],
                0,
                WriteOrigin::Client,
            )
            .await
            .unwrap();
    }
}

/// An embedded `actor` child `id` with `system`, optionally stamped from
/// template child `from`.
fn embedded_child(
    world: Uuid,
    id: Uuid,
    from: Option<Uuid>,
    system: serde_json::Value,
) -> Document {
    let mut d = crate::data::document::tests::world_scoped_doc(world, id, "actor");
    d.source = from.map(|id| Source {
        id,
        pack: None,
        version: 1,
    });
    d.system = system;
    d
}

/// Build the base harness: world + GM + player + bystander + room.
async fn merge_harness() -> Harness {
    let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
    let gm_id = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", gm_id, 0).await.unwrap();
    let player_id = repo
        .create_user("player", None, ServerRole::User, 0)
        .await
        .unwrap();
    repo.add_member(world.id, player_id, WorldRole::Player)
        .await
        .unwrap();
    let bystander_id = repo
        .create_user("bystander", None, ServerRole::User, 0)
        .await
        .unwrap();
    repo.add_member(world.id, bystander_id, WorldRole::Player)
        .await
        .unwrap();
    let reg = RoomRegistry::new();
    let room = reg
        .get_or_create(repo.as_ref(), world.id)
        .await
        .unwrap()
        .unwrap();
    let world_defaults = repo.world_cap_defaults(world.id).await.unwrap();
    Harness {
        repo,
        room,
        gm: PermissionContext {
            user_id: gm_id,
            world_role: WorldRole::Gm,
        },
        player: PermissionContext {
            user_id: player_id,
            world_role: WorldRole::Player,
        },
        bystander: PermissionContext {
            user_id: bystander_id,
            world_role: WorldRole::Player,
        },
        world_id: world.id,
        world_defaults,
    }
}

/// An `actor` template document: owned by `owner`, visible to the world at
/// `default`, with `system` as its game band.
fn template_doc(
    world: Uuid,
    id: Uuid,
    owner: Uuid,
    default: DocRole,
    system: serde_json::Value,
) -> Document {
    let mut d = crate::data::document::tests::world_scoped_doc(world, id, "actor");
    d.owner = Some(owner);
    d.permissions.default = default;
    d.system = system;
    d
}

/// An instance of `template_id`: `source` set, owned by `owner`, visible to the
/// world at `default`. The stored `base` is NOT set here — Create derives it.
fn instance_doc(
    world: Uuid,
    id: Uuid,
    template_id: Uuid,
    owner: Uuid,
    default: DocRole,
    system: serde_json::Value,
) -> Document {
    let mut d = crate::data::document::tests::world_scoped_doc(world, id, "actor");
    d.source = Some(Source {
        id: template_id,
        pack: None,
        version: 1,
    });
    d.owner = Some(owner);
    d.permissions.default = default;
    d.system = system;
    d
}

/// The player-pullable fixture: a template the player can read (default
/// Observer) and a player-owned instance of it, both with `system` {"hp": 10}.
/// Returns (template_id, child_id).
async fn player_pullable(h: &Harness, template_id: Uuid, child_id: Uuid) -> (Uuid, Uuid) {
    let mut template = template_doc(
        h.world_id,
        template_id,
        h.gm.user_id,
        DocRole::Observer,
        json!({ "hp": 10 }),
    );
    template.name = Some("Template".into());
    h.create(template).await;
    let mut child = instance_doc(
        h.world_id,
        child_id,
        template_id,
        h.player.user_id,
        DocRole::Observer,
        json!({ "hp": 10 }),
    );
    child.name = Some("Instance".into());
    child
        .permissions
        .users
        .insert(h.player.user_id, DocRole::Owner);
    h.create(child).await;
    (template_id, child_id)
}

/// Extract the single `Pull` outcome's status from a `MergeResult` reply.
fn pull_status(reply: ServerMsg) -> MergePullStatus {
    match reply {
        ServerMsg::MergeResult(MergeResultReply {
            outcome: MergeOutcome::Pull { status, .. },
            ..
        }) => status,
        other => panic!("expected a MergeResult::Pull, got {other:?}"),
    }
}

/// Extract the `MergeErrorKind` from a `MergeError` reply.
fn error_reason(reply: ServerMsg) -> MergeErrorKind {
    match reply {
        ServerMsg::MergeError { reason, .. } => reason,
        other => panic!("expected a MergeError, got {other:?}"),
    }
}

/// A clean pull (only the template diverged) applies immediately: the child
/// takes the template's value and its `base` refreshes to the template's
/// current snapshot.
#[tokio::test]
async fn pull_clean_applies_and_refreshes_base() {
    let h = merge_harness().await;
    let (template, child) = player_pullable(
        &h,
        crate::test_ids::test_uuid(0xE101),
        crate::test_ids::test_uuid(0xE102),
    )
    .await;
    h.set_system(template, json!({ "hp": 12 })).await;

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(1),
            child_id: child,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    assert!(
        matches!(pull_status(reply), MergePullStatus::Applied),
        "a conflict-free pull applies"
    );

    let after = h.get(child).await;
    assert_eq!(after.system, json!({ "hp": 12 }));
    let base: MergeBase =
        serde_json::from_value(after.base.clone().expect("base refreshed")).unwrap();
    assert_eq!(
        base.system,
        json!({ "hp": 12 }),
        "base is the template snapshot"
    );
}

/// Puts back the command that the merge request `request` wrote, as `ctx`, and returns the change
/// that puts it back in its turn.
async fn put_back(h: &Harness, ctx: &PermissionContext, seq: i64, request: Uuid) -> ChangeRef {
    let (dir, cache) = (std::env::temp_dir(), Arc::new(ModuleScanCache::new()));
    let modules = ModuleSource {
        dir: &dir,
        cache: &cache,
    };
    let req = UndoRequest {
        request_id: Uuid::new_v4(),
        change: ChangeRef {
            seq,
            change: request,
        },
        ts: 0,
    };
    let done = h
        .room
        .put_back(h.repo.as_ref(), ctx, modules, no_assets(), req)
        .await;
    done.expect("put back").now.expect("something was written")
}

/// A player's pull is one change of theirs: an undo gives the instance its values and its `base`
/// back, and a redo pulls again.
#[tokio::test]
async fn a_pull_is_undone_and_done_again() {
    let h = merge_harness().await;
    let (template, child) = player_pullable(
        &h,
        crate::test_ids::test_uuid(0xE1F1),
        crate::test_ids::test_uuid(0xE1F2),
    )
    .await;
    h.set_system(template, json!({ "hp": 12 })).await;
    let before = h.get(child).await;
    let request = crate::test_ids::test_uuid(1);
    let frame = ClientMsg::MergePull(MergePullInput {
        request_id: request,
        child_id: child,
        resolutions: None,
    });
    handle_merge_intent(&h.room, h.repo.as_ref(), &h.player, frame, 0)
        .await
        .expect("a reply");

    let undone = put_back(&h, &h.player, h.room.current_seq(), request).await;
    let after = h.get(child).await;
    assert_eq!(after.system, before.system);
    assert_eq!(after.base, before.base);

    put_back(&h, &h.player, undone.seq, undone.change).await;
    assert_eq!(h.get(child).await.system, json!({ "hp": 12 }));
}

/// The visibility rule of `doc` for `path`.
fn rule(doc: &Document, path: &str) -> Option<Visibility> {
    doc.permissions.property_overrides.get(path).cloned()
}

/// An undo and a redo of a pull put the values back and leave the copy's visibility rules as they
/// are: the rule the pull added stays, as strict as the GM has made it since, so what the GM wrote
/// under it stays hidden.
#[tokio::test]
async fn undoing_a_pull_keeps_the_visibility_rules_of_the_copy() {
    let h = merge_harness().await;
    let (template, child) = player_pullable(
        &h,
        crate::test_ids::test_uuid(0xE1F3),
        crate::test_ids::test_uuid(0xE1F4),
    )
    .await;
    h.set_system(template, json!({ "hp": 12 })).await;
    h.set_overrides(template, &[("/system/note", Visibility::OwnerOrGm)])
        .await;
    let request = crate::test_ids::test_uuid(1);
    let frame = ClientMsg::MergePull(MergePullInput {
        request_id: request,
        child_id: child,
        resolutions: None,
    });
    handle_merge_intent(&h.room, h.repo.as_ref(), &h.player, frame, 0)
        .await
        .expect("a reply");
    let seq = h.room.current_seq();
    h.set_overrides(child, &[("/system/note", Visibility::GmOnly)])
        .await;
    h.set_system(child, json!({ "hp": 12, "note": "secret" }))
        .await;

    let undone = put_back(&h, &h.player, seq, request).await;
    let after = h.get(child).await;
    assert_eq!(after.system, json!({ "hp": 10, "note": "secret" }));
    assert_eq!(rule(&after, "/system/note"), Some(Visibility::GmOnly));

    put_back(&h, &h.player, undone.seq, undone.change).await;
    let after = h.get(child).await;
    assert_eq!(after.system, json!({ "hp": 12, "note": "secret" }));
    assert_eq!(rule(&after, "/system/note"), Some(Visibility::GmOnly));
}

/// The same holds for an embedded document of the copy, whose rules lie inside the collection that
/// a pull writes as a whole.
#[tokio::test]
async fn undoing_a_pull_keeps_the_visibility_rules_of_embedded_documents() {
    let h = merge_harness().await;
    let (template, child) = (
        crate::test_ids::test_uuid(0xE1F5),
        crate::test_ids::test_uuid(0xE1F6),
    );
    let (item, copy) = (
        crate::test_ids::test_uuid(0xE1F7),
        crate::test_ids::test_uuid(0xE1F8),
    );
    let gm = h.gm.user_id;
    let mut original = embedded_child(h.world_id, item, None, json!({ "qty": 1 }));
    let mut doc = template_doc(h.world_id, template, gm, DocRole::Observer, json!({}));
    doc.embedded.insert("items".into(), vec![original.clone()]);
    h.create(doc).await;
    let mut doc = instance_doc(
        h.world_id,
        child,
        template,
        gm,
        DocRole::Observer,
        json!({}),
    );
    let stamped = embedded_child(h.world_id, copy, Some(item), json!({ "qty": 1 }));
    doc.embedded.insert("items".into(), vec![stamped]);
    h.create(doc).await;
    original.system = json!({ "qty": 2 });
    original
        .permissions
        .property_overrides
        .insert("/system/note".into(), Visibility::GmOnly);
    h.set_items(template, vec![original]).await;
    let request = crate::test_ids::test_uuid(1);
    let frame = ClientMsg::MergePull(MergePullInput {
        request_id: request,
        child_id: child,
        resolutions: None,
    });
    handle_merge_intent(&h.room, h.repo.as_ref(), &h.gm, frame, 0)
        .await
        .expect("a reply");
    let seq = h.room.current_seq();
    let mut items = h.get(child).await.embedded["items"].clone();
    items[0]
        .permissions
        .property_overrides
        .insert("/system/qty".into(), Visibility::GmOnly);
    h.set_items(child, items).await;
    let kept = h.get(child).await.embedded["items"][0]
        .permissions
        .property_overrides
        .clone();
    assert_eq!(kept.len(), 2);

    let undone = put_back(&h, &h.gm, seq, request).await;
    let after = h.get(child).await.embedded["items"][0].clone();
    assert_eq!(after.system, json!({ "qty": 1 }));
    assert_eq!(after.permissions.property_overrides, kept);

    put_back(&h, &h.gm, undone.seq, undone.change).await;
    let after = h.get(child).await.embedded["items"][0].clone();
    assert_eq!(after.system, json!({ "qty": 2 }));
    assert_eq!(after.permissions.property_overrides, kept);
}

/// A pull that kept the copy's own side wrote no value the player needs a right for. Its undo still
/// takes what the pull takes now: the copy being theirs, and the template readable.
#[tokio::test]
async fn undoing_a_pull_is_refused_to_someone_who_could_not_pull_now() {
    let h = merge_harness().await;
    let (template, child) = player_pullable(
        &h,
        crate::test_ids::test_uuid(0xE1F9),
        crate::test_ids::test_uuid(0xE1FA),
    )
    .await;
    h.set_system(template, json!({ "hp": 12 })).await;
    h.set_system(child, json!({ "hp": 11 })).await;
    let request = crate::test_ids::test_uuid(1);
    let frame = ClientMsg::MergePull(MergePullInput {
        request_id: request,
        child_id: child,
        resolutions: Some(Vec::new()),
    });
    handle_merge_intent(&h.room, h.repo.as_ref(), &h.player, frame, 0)
        .await
        .expect("a reply");
    let seq = h.room.current_seq();
    let (dir, cache) = (std::env::temp_dir(), Arc::new(ModuleScanCache::new()));
    let undo = || {
        let modules = ModuleSource {
            dir: &dir,
            cache: &cache,
        };
        let req = UndoRequest {
            request_id: Uuid::new_v4(),
            change: ChangeRef {
                seq,
                change: request,
            },
            ts: 0,
        };
        h.room
            .put_back(h.repo.as_ref(), &h.player, modules, no_assets(), req)
    };
    let set = |id: Uuid, path: &'static str, old: serde_json::Value, new: serde_json::Value| {
        let op = Operation::Update {
            doc_id: id,
            changes: vec![FieldChange {
                path: path.into(),
                old,
                new,
                remove: false,
            }],
        };
        h.room
            .publish(h.repo.as_ref(), &h.gm, vec![op], 0, WriteOrigin::Client)
    };

    let path = "/permissions/default";
    set(template, path, json!("observer"), json!("none"))
        .await
        .unwrap();
    assert!(matches!(undo().await, Err(UndoRefusal::Forbidden(_))));
    set(template, path, json!("none"), json!("observer"))
        .await
        .unwrap();
    let owner = json!(h.player.user_id);
    set(child, "/owner", owner, json!(h.gm.user_id))
        .await
        .unwrap();
    assert!(matches!(undo().await, Err(UndoRefusal::Forbidden(_))));
}

/// A push's writes carry the request's id, so the pusher's client knows them for its own and drops
/// what it had undone.
#[tokio::test]
async fn a_push_writes_under_the_request_id() {
    let h = merge_harness().await;
    let (template, ..) = push_matrix(&h).await;
    let seq = h.room.current_seq();
    let request = crate::test_ids::test_uuid(1);
    let frame = ClientMsg::MergePush(MergePushInput {
        request_id: request,
        template_id: template,
        resolutions: Some(BTreeMap::new()),
    });
    handle_merge_intent(&h.room, h.repo.as_ref(), &h.player, frame, 0)
        .await
        .expect("a reply");
    let written = h.repo.stored_command(h.world_id, seq + 1).await.unwrap();
    assert_eq!(written.expect("a write").intent_id, Some(request));
}

/// A conflicted pull writes nothing and reports the conflict set; the
/// resolutions call recomputes, takes the template side of the resolved path,
/// and commits.
#[tokio::test]
async fn pull_conflicted_reports_then_resolutions_apply() {
    let h = merge_harness().await;
    let (template, child) = player_pullable(
        &h,
        crate::test_ids::test_uuid(0xE111),
        crate::test_ids::test_uuid(0xE112),
    )
    .await;
    h.set_system(template, json!({ "hp": 12 })).await;
    h.set_system(child, json!({ "hp": 11 })).await;

    let first = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(1),
            child_id: child,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    let MergePullStatus::Conflicts(conflicts) = pull_status(first) else {
        panic!("expected Conflicts");
    };
    assert_eq!(conflicts.len(), 1);
    assert_eq!(conflicts[0].path, "/system/hp");
    assert_eq!(
        h.get(child).await.system,
        json!({ "hp": 11 }),
        "a conflicted first call writes nothing"
    );

    let second = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(2),
            child_id: child,
            resolutions: Some(vec!["/system/hp".to_string()]),
        }),
        0,
    )
    .await
    .expect("a reply");
    assert!(matches!(pull_status(second), MergePullStatus::Applied));
    assert_eq!(
        h.get(child).await.system,
        json!({ "hp": 12 }),
        "theirs taken"
    );
}

/// A resolutions path off the mergeable surface can never have been a conflict:
/// `UnknownResolution`, carrying the fresh (still conflicted) outcome.
#[tokio::test]
async fn pull_resolutions_off_surface_path_is_unknown_resolution() {
    let h = merge_harness().await;
    let (template, child) = player_pullable(
        &h,
        crate::test_ids::test_uuid(0xE121),
        crate::test_ids::test_uuid(0xE122),
    )
    .await;
    h.set_system(template, json!({ "hp": 12 })).await;
    h.set_system(child, json!({ "hp": 11 })).await;

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(1),
            child_id: child,
            resolutions: Some(vec!["/permissions/default".to_string()]),
        }),
        0,
    )
    .await
    .expect("a reply");
    let MergeErrorKind::UnknownResolution(MergeOutcome::Pull { status, .. }) = error_reason(reply)
    else {
        panic!("expected UnknownResolution carrying a Pull outcome");
    };
    assert!(
        matches!(status, MergePullStatus::Conflicts(_)),
        "the fresh outcome carries the current conflict set"
    );
    assert_eq!(
        h.get(child).await.system,
        json!({ "hp": 11 }),
        "nothing written"
    );
}

/// A resolutions call whose paths no longer match the recomputed conflict set —
/// the conflict was resolved away by an interleaving edit between the two
/// calls — is refused as `StaleResolutions` carrying the fresh outcome.
#[tokio::test]
async fn pull_resolutions_made_stale_by_an_interleaving_edit() {
    let h = merge_harness().await;
    let (template, child) = player_pullable(
        &h,
        crate::test_ids::test_uuid(0xE131),
        crate::test_ids::test_uuid(0xE132),
    )
    .await;
    h.set_system(template, json!({ "hp": 12 })).await;
    h.set_system(child, json!({ "hp": 11 })).await;

    let first = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(1),
            child_id: child,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    assert!(matches!(pull_status(first), MergePullStatus::Conflicts(_)));

    // The child moves to the template's value between calls: `/system/hp` is no
    // longer a conflict path.
    h.set_system(child, json!({ "hp": 12 })).await;

    let second = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(2),
            child_id: child,
            resolutions: Some(vec!["/system/hp".to_string()]),
        }),
        0,
    )
    .await
    .expect("a reply");
    let MergeErrorKind::StaleResolutions(MergeOutcome::Pull { status, .. }) = error_reason(second)
    else {
        panic!("expected StaleResolutions carrying a Pull outcome");
    };
    assert!(
        matches!(status, MergePullStatus::Applied),
        "the fresh outcome reports the merge is now conflict-free"
    );
}

/// Pull is refused for a requester who is neither the child's effective owner
/// nor a GM — same `Forbidden` whether or not they can read the document.
#[tokio::test]
async fn pull_forbidden_for_non_owner_non_gm() {
    let h = merge_harness().await;
    let (template, _) = player_pullable(
        &h,
        crate::test_ids::test_uuid(0xE141),
        crate::test_ids::test_uuid(0xE142),
    )
    .await;
    // A GM-owned, world-visible instance of the same template: the player can
    // READ it but is not its owner.
    let foreign = instance_doc(
        h.world_id,
        crate::test_ids::test_uuid(0xE143),
        template,
        h.gm.user_id,
        DocRole::Observer,
        json!({ "hp": 10 }),
    );
    h.create(foreign).await;

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(1),
            child_id: crate::test_ids::test_uuid(0xE143),
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    assert!(matches!(error_reason(reply), MergeErrorKind::Forbidden));
}

/// A GM may pull into an instance owned by a player (the GM short-circuit is
/// owner-equivalent).
#[tokio::test]
async fn pull_allowed_for_gm() {
    let h = merge_harness().await;
    let (template, child) = player_pullable(
        &h,
        crate::test_ids::test_uuid(0xE151),
        crate::test_ids::test_uuid(0xE152),
    )
    .await;
    h.set_system(template, json!({ "hp": 12 })).await;

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(1),
            child_id: child,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    assert!(matches!(pull_status(reply), MergePullStatus::Applied));
    assert_eq!(h.get(child).await.system, json!({ "hp": 12 }));
}

/// The per-path derivation refuses a pull whose computed Update writes a path
/// the requester cannot write: the player's Owner floor grants WRITE_FIELDS but
/// not MANAGE_EMBEDDED, and the template added an embedded child since the
/// stamp, so the merge's `/embedded/items` whole-collection write exceeds the
/// player's capabilities — `Forbidden`, nothing written.
#[tokio::test]
async fn pull_forbidden_when_the_computed_update_exceeds_the_requesters_capabilities() {
    let h = merge_harness().await;
    let (template, child) = player_pullable(
        &h,
        crate::test_ids::test_uuid(0xE161),
        crate::test_ids::test_uuid(0xE162),
    )
    .await;

    // Post-stamp, the template gains an embedded item.
    let item = {
        let mut d = crate::data::document::tests::world_scoped_doc(
            h.world_id,
            crate::test_ids::test_uuid(0xE163),
            "item",
        );
        d.system = json!({ "qty": 1 });
        d
    };
    h.room
        .publish(
            h.repo.as_ref(),
            &h.gm,
            vec![Operation::Update {
                doc_id: template,
                changes: vec![FieldChange {
                    path: "/embedded/items".into(),
                    old: serde_json::Value::Null,
                    new: json!([serde_json::to_value(&item).unwrap()]),
                    remove: false,
                }],
            }],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(1),
            child_id: child,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    assert!(matches!(error_reason(reply), MergeErrorKind::Forbidden));
    assert!(h.get(child).await.embedded.is_empty(), "nothing written");

    // Control: the same merge succeeds for the GM (every capability), and the
    // template-added child is restamped into the instance.
    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(2),
            child_id: child,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    assert!(matches!(pull_status(reply), MergePullStatus::Applied));
    let items = &h.get(child).await.embedded["items"];
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].system, json!({ "qty": 1 }));
}

/// `MergeRevert` never asks: on a conflicted instance it resets the mergeable
/// bands to the template outright and replies `Revert { Applied }`.
#[tokio::test]
async fn revert_applies_to_a_conflicted_instance_without_asking() {
    let h = merge_harness().await;
    let (template, child) = player_pullable(
        &h,
        crate::test_ids::test_uuid(0xE171),
        crate::test_ids::test_uuid(0xE172),
    )
    .await;
    h.set_system(template, json!({ "hp": 12 })).await;
    h.set_system(child, json!({ "hp": 11 })).await;

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergeRevert(MergeRevertInput {
            request_id: crate::test_ids::test_uuid(1),
            child_id: child,
        }),
        0,
    )
    .await
    .expect("a reply");
    match reply {
        ServerMsg::MergeResult(MergeResultReply {
            outcome:
                MergeOutcome::Revert {
                    status: MergeRevertStatus::Applied,
                    ..
                },
            ..
        }) => {}
        other => panic!("expected MergeResult::Revert Applied, got {other:?}"),
    }
    assert_eq!(
        h.get(child).await.system,
        json!({ "hp": 12 }),
        "the child's local diff is discarded"
    );
}

/// Revert derives authorization the same way pull does: a bystander is refused.
#[tokio::test]
async fn revert_forbidden_for_non_owner() {
    let h = merge_harness().await;
    let (template, child) = player_pullable(
        &h,
        crate::test_ids::test_uuid(0xE181),
        crate::test_ids::test_uuid(0xE182),
    )
    .await;
    h.set_system(template, json!({ "hp": 12 })).await;

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.bystander,
        ClientMsg::MergeRevert(MergeRevertInput {
            request_id: crate::test_ids::test_uuid(1),
            child_id: child,
        }),
        0,
    )
    .await
    .expect("a reply");
    assert!(matches!(error_reason(reply), MergeErrorKind::Forbidden));
    assert_eq!(
        h.get(child).await.system,
        json!({ "hp": 10 }),
        "nothing written"
    );
}

/// Pull distinguishes a missing child (`NotFound`) from a child that was never
/// stamped (`NotAnInstance`).
#[tokio::test]
async fn pull_not_found_and_not_an_instance() {
    let h = merge_harness().await;
    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(1),
            child_id: crate::test_ids::test_uuid(0xDEAD),
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    assert!(matches!(error_reason(reply), MergeErrorKind::NotFound));

    let plain = template_doc(
        h.world_id,
        crate::test_ids::test_uuid(0xE191),
        h.player.user_id,
        DocRole::Observer,
        json!({ "hp": 10 }),
    );
    h.create(plain).await;
    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(2),
            child_id: crate::test_ids::test_uuid(0xE191),
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    assert!(matches!(error_reason(reply), MergeErrorKind::NotAnInstance));
}

/// The push fixture: a player-OWNED template (users entry + MANAGE_EMBEDDED
/// grant) and four instances — player-owned (writable), player-owned and
/// locally diverged (conflicted), GM-owned world-visible (not writable), and
/// GM-owned hidden (not visible). Returns (template, clean, conflicted,
/// visible_locked, hidden).
async fn push_matrix(h: &Harness) -> (Uuid, Uuid, Uuid, Uuid, Uuid) {
    let (template, clean, conflicted, visible_locked, hidden) = (
        crate::test_ids::test_uuid(0xE201),
        crate::test_ids::test_uuid(0xE202),
        crate::test_ids::test_uuid(0xE203),
        crate::test_ids::test_uuid(0xE204),
        crate::test_ids::test_uuid(0xE205),
    );
    let mut tmpl = template_doc(
        h.world_id,
        template,
        h.player.user_id,
        DocRole::Observer,
        json!({ "hp": 10 }),
    );
    tmpl.name = Some("PushTemplate".into());
    tmpl.permissions
        .users
        .insert(h.player.user_id, DocRole::Owner);
    tmpl.permissions
        .capabilities
        .by_user
        .entry(h.player.user_id)
        .or_default()
        .insert(crate::data::permission::cap::MANAGE_EMBEDDED.to_string());
    h.create(tmpl).await;

    let mut a = instance_doc(
        h.world_id,
        clean,
        template,
        h.player.user_id,
        DocRole::Observer,
        json!({ "hp": 10 }),
    );
    a.name = Some("Clean".into());
    a.permissions.users.insert(h.player.user_id, DocRole::Owner);
    h.create(a).await;

    let mut b = instance_doc(
        h.world_id,
        conflicted,
        template,
        h.player.user_id,
        DocRole::Observer,
        json!({ "hp": 10 }),
    );
    b.name = Some("Conflicted".into());
    b.permissions.users.insert(h.player.user_id, DocRole::Owner);
    h.create(b).await;

    let mut c = instance_doc(
        h.world_id,
        visible_locked,
        template,
        h.gm.user_id,
        DocRole::Observer,
        json!({ "hp": 10 }),
    );
    c.name = Some("VisibleLocked".into());
    h.create(c).await;

    let mut d = instance_doc(
        h.world_id,
        hidden,
        template,
        h.gm.user_id,
        DocRole::None,
        json!({ "hp": 10 }),
    );
    d.name = Some("Hidden".into());
    h.create(d).await;

    // Post-stamp template divergence: every instance has a pending parent-side
    // change; `conflicted` additionally diverged locally.
    h.set_system(template, json!({ "hp": 12 })).await;
    h.set_system(conflicted, json!({ "hp": 11 })).await;

    (template, clean, conflicted, visible_locked, hidden)
}

/// One player's push across the four-instance matrix: the writable clean
/// instance reads as `Applied` (conflict-free), the writable conflicted one reports its
/// conflict set, neither is written, the visible-but-not-writable one is `Excluded`
/// (carrying the pusher-visible name), and the not-visible one is OMITTED from
/// the outcome entirely — no entry, name, or count (true existence-hiding
/// parity with redaction: the pusher's store never contained it).
#[tokio::test]
async fn push_mixed_visibility_and_capability_outcomes() {
    let h = merge_harness().await;
    let (template, clean, conflicted, visible_locked, hidden) = push_matrix(&h).await;

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePush(MergePushInput {
            request_id: crate::test_ids::test_uuid(1),
            template_id: template,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    let ServerMsg::MergeResult(MergeResultReply {
        outcome: MergeOutcome::Push { instances, .. },
        ..
    }) = reply
    else {
        panic!("expected a MergeResult::Push");
    };
    assert_eq!(
        instances.len(),
        3,
        "the invisible instance has no entry at all"
    );
    let entry = |id: Uuid| instances.iter().find(|e| e.instance_id == id).unwrap();

    assert!(matches!(entry(clean).status, PushInstanceStatus::Applied));
    assert_eq!(
        h.get(clean).await.system,
        json!({ "hp": 10 }),
        "the clean instance waits for the choice on the conflicted one"
    );

    let PushInstanceStatus::Conflicts(conflicts) = &entry(conflicted).status else {
        panic!("conflicted instance must report Conflicts");
    };
    assert_eq!(conflicts.len(), 1);
    assert_eq!(conflicts[0].path, "/system/hp");
    assert_eq!(
        h.get(conflicted).await.system,
        json!({ "hp": 11 }),
        "conflicted instance not written on a first call"
    );

    assert!(matches!(
        entry(visible_locked).status,
        PushInstanceStatus::Excluded
    ));
    assert_eq!(entry(visible_locked).name.as_deref(), Some("VisibleLocked"));

    assert!(
        instances.iter().all(|e| e.instance_id != hidden),
        "a hidden instance is omitted — no id, no name, no count beyond the visible set"
    );
    assert_eq!(
        h.get(hidden).await.system,
        json!({ "hp": 10 }),
        "hidden untouched"
    );
}

/// The second push call folds the per-instance resolutions in: the conflicted
/// instance commits with the template side taken; the already-clean instance
/// re-applies harmlessly; the excluded instances stay excluded.
#[tokio::test]
async fn push_resolutions_second_call_applies() {
    let h = merge_harness().await;
    let (template, clean, conflicted, _, _) = push_matrix(&h).await;

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePush(MergePushInput {
            request_id: crate::test_ids::test_uuid(1),
            template_id: template,
            resolutions: Some(
                [(conflicted, vec!["/system/hp".to_string()])]
                    .into_iter()
                    .collect(),
            ),
        }),
        0,
    )
    .await
    .expect("a reply");
    let ServerMsg::MergeResult(MergeResultReply {
        outcome: MergeOutcome::Push { instances, .. },
        ..
    }) = reply
    else {
        panic!("expected a MergeResult::Push");
    };
    let entry = |id: Uuid| instances.iter().find(|e| e.instance_id == id).unwrap();
    assert!(matches!(
        entry(conflicted).status,
        PushInstanceStatus::Applied
    ));
    assert!(matches!(entry(clean).status, PushInstanceStatus::Applied));
    assert_eq!(
        h.get(conflicted).await.system,
        json!({ "hp": 12 }),
        "theirs taken"
    );
}

/// A resolutions map key that names no visible push target (here: the hidden
/// instance, whose existence is never disclosed) is `UnknownResolution` — the
/// same refusal an outright-unknown id gets — and the carried fresh outcome
/// discloses nothing about it: no entry at all.
#[tokio::test]
async fn push_resolutions_for_an_invisible_instance_is_unknown_resolution() {
    let h = merge_harness().await;
    let (template, _, _, _, hidden) = push_matrix(&h).await;

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePush(MergePushInput {
            request_id: crate::test_ids::test_uuid(1),
            template_id: template,
            resolutions: Some(
                [(hidden, vec!["/system/hp".to_string()])]
                    .into_iter()
                    .collect(),
            ),
        }),
        0,
    )
    .await
    .expect("a reply");
    let MergeErrorKind::UnknownResolution(MergeOutcome::Push { instances, .. }) =
        error_reason(reply)
    else {
        panic!("expected UnknownResolution carrying a Push outcome");
    };
    assert!(
        instances.iter().all(|e| e.instance_id != hidden),
        "the fresh outcome omits the hidden instance entirely"
    );
}

/// Push is refused for a requester who is not the template's effective owner
/// (and not GM), even when they can read the template.
#[tokio::test]
async fn push_forbidden_for_non_template_owner() {
    let h = merge_harness().await;
    let (template, _, _, _, _) = push_matrix(&h).await;

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.bystander,
        ClientMsg::MergePush(MergePushInput {
            request_id: crate::test_ids::test_uuid(1),
            template_id: template,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    assert!(matches!(error_reason(reply), MergeErrorKind::Forbidden));
}

/// Push names a template: a missing one is `NotFound` (there is no
/// `NotAnInstance` case — the target is not an instance).
#[tokio::test]
async fn push_not_found_for_a_missing_template() {
    let h = merge_harness().await;
    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::MergePush(MergePushInput {
            request_id: crate::test_ids::test_uuid(1),
            template_id: crate::test_ids::test_uuid(0xDEAD),
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    assert!(matches!(error_reason(reply), MergeErrorKind::NotFound));
}

/// An instance whose stored `base` does not parse as a `MergeBase` fails the
/// WHOLE push closed (`CorruptBase`) before anything is written — including
/// its clean sibling.
#[tokio::test]
async fn push_corrupt_base_fails_closed_before_any_write() {
    let h = merge_harness().await;
    let (template, clean, corrupt) = (
        crate::test_ids::test_uuid(0xE301),
        crate::test_ids::test_uuid(0xE302),
        crate::test_ids::test_uuid(0xE303),
    );
    h.create(template_doc(
        h.world_id,
        template,
        h.gm.user_id,
        DocRole::Observer,
        json!({ "hp": 10 }),
    ))
    .await;
    h.create(instance_doc(
        h.world_id,
        clean,
        template,
        h.gm.user_id,
        DocRole::Observer,
        json!({ "hp": 10 }),
    ))
    .await;
    // A legacy/corrupted row: `base` present but not a MergeBase. Seeded raw —
    // the ingest gates correctly refuse such a write, so only
    // `seed_document_unvalidated` can represent it.
    let mut bad = instance_doc(
        h.world_id,
        corrupt,
        template,
        h.gm.user_id,
        DocRole::Observer,
        json!({ "hp": 10 }),
    );
    bad.base = Some(json!("corrupt"));
    h.repo.seed_document_unvalidated(&bad).await.unwrap();
    h.set_system(template, json!({ "hp": 12 })).await;

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::MergePush(MergePushInput {
            request_id: crate::test_ids::test_uuid(1),
            template_id: template,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    assert!(matches!(error_reason(reply), MergeErrorKind::CorruptBase));
    assert_eq!(
        h.get(clean).await.system,
        json!({ "hp": 10 }),
        "the corrupt sibling aborts the push before the clean instance is written"
    );
}

/// The committed merge write goes through the one write path: it lands in the
/// sequenced broadcast like any other command, and per-recipient filtering
/// treats it identically to a client-dispatched Update — a bystander's view of
/// the whole-band `/system` change has the `gm_only` subtree stripped, and the
/// `/base` change (hardcoded `OwnerOrGm`) is dropped for them entirely, while
/// the GM's view carries both.
#[tokio::test]
async fn merge_commits_broadcast_and_redact_like_a_client_update() {
    let h = merge_harness().await;
    let (template, child) = (
        crate::test_ids::test_uuid(0xE401),
        crate::test_ids::test_uuid(0xE402),
    );
    let mut tmpl = template_doc(
        h.world_id,
        template,
        h.gm.user_id,
        DocRole::Observer,
        json!({ "hp": 10, "secret": "S1" }),
    );
    tmpl.name = Some("Template".into());
    h.create(tmpl).await;
    let mut c = instance_doc(
        h.world_id,
        child,
        template,
        h.player.user_id,
        DocRole::Observer,
        json!({ "hp": 10, "secret": "S1" }),
    );
    c.name = Some("Instance".into());
    c.permissions.users.insert(h.player.user_id, DocRole::Owner);
    c.permissions.property_overrides.insert(
        "/system/secret".into(),
        crate::data::document::Visibility::GmOnly,
    );
    h.create(c).await;
    h.set_system(template, json!({ "hp": 12, "secret": "S1" }))
        .await;

    let (mut rx, _) = h.room.subscribe();
    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(1),
            child_id: child,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    assert!(matches!(pull_status(reply), MergePullStatus::Applied));

    // The committed command arrived on the room broadcast as an ordinary
    // sequenced event.
    let ev = loop {
        match rx.recv().await.unwrap() {
            crate::ws::room::RoomEvent::Event(ev) => break (*ev).clone(),
            crate::ws::room::RoomEvent::Other(_) => continue,
        }
    };
    assert_eq!(ev.command.ops.len(), 1);
    let Operation::Update { doc_id, changes } = &ev.command.ops[0] else {
        panic!("expected one Update op");
    };
    assert_eq!(*doc_id, child);
    let paths: Vec<&str> = changes.iter().map(|c| c.path.as_str()).collect();
    assert!(paths.contains(&"/system"), "got {paths:?}");
    assert!(paths.contains(&"/base"), "got {paths:?}");

    let current = crate::data::permission::load_current_docs(h.repo.as_ref(), &ev.command).await;

    let gm_view = filter_command(
        &ev.command,
        &ev.snapshot,
        &h.gm,
        &h.world_defaults,
        &current,
        |_| None,
    );
    let Operation::Update {
        changes: gm_changes,
        ..
    } = &gm_view.ops[0]
    else {
        panic!("GM view keeps the Update");
    };
    let gm_paths: Vec<&str> = gm_changes.iter().map(|c| c.path.as_str()).collect();
    assert!(gm_paths.contains(&"/base"));
    let gm_system = gm_changes.iter().find(|c| c.path == "/system").unwrap();
    assert_eq!(
        gm_system.new["secret"],
        json!("S1"),
        "the GM sees the hidden field"
    );

    let bystander_view = filter_command(
        &ev.command,
        &ev.snapshot,
        &h.bystander,
        &h.world_defaults,
        &current,
        |_| None,
    );
    let Operation::Update {
        changes: by_changes,
        ..
    } = &bystander_view.ops[0]
    else {
        panic!("bystander view keeps the Update");
    };
    assert!(
        !by_changes.iter().any(|c| c.path == "/base"),
        "the OwnerOrGm /base change is dropped for a bystander"
    );
    let by_system = by_changes.iter().find(|c| c.path == "/system").unwrap();
    assert!(
        by_system.new.get("secret").is_none() && by_system.old.get("secret").is_none(),
        "the gm_only subtree is stripped from the whole-band change"
    );
    assert_eq!(by_system.new["hp"], json!(12), "the visible half survives");
}

/// The hidden-conflict fixture: a template and a player-owned instance whose
/// `/system/secret` is `gm_only`-overridden on BOTH documents, both sides
/// having diverged from the snapshot (`S1` → template `S2`, child `S3`).
/// Returns (template_id, child_id).
async fn hidden_conflict_pair(h: &Harness, template_id: Uuid, child_id: Uuid) -> (Uuid, Uuid) {
    let mut template = template_doc(
        h.world_id,
        template_id,
        h.gm.user_id,
        DocRole::Observer,
        json!({ "hp": 10, "secret": "S1" }),
    );
    template
        .permissions
        .property_overrides
        .insert("/system/secret".into(), Visibility::GmOnly);
    h.create(template).await;
    let mut child = instance_doc(
        h.world_id,
        child_id,
        template_id,
        h.player.user_id,
        DocRole::Observer,
        json!({ "hp": 10, "secret": "S1" }),
    );
    child
        .permissions
        .users
        .insert(h.player.user_id, DocRole::Owner);
    child
        .permissions
        .property_overrides
        .insert("/system/secret".into(), Visibility::GmOnly);
    h.create(child).await;
    h.set_system(template_id, json!({ "hp": 10, "secret": "S2" }))
        .await;
    h.set_system(child_id, json!({ "hp": 10, "secret": "S3" }))
        .await;
    (template_id, child_id)
}

/// A conflict on a path hidden from the requester in either document is
/// removed from the replied conflict set and auto-resolves child-wins: a
/// non-GM owner pulling with a `gm_only` conflict on both documents gets an
/// Applied reply whose frame carries neither side's hidden value, and the
/// committed document keeps the child's side.
#[tokio::test]
async fn pull_hides_a_gm_only_conflict_from_a_non_gm_owner_and_applies_child_wins() {
    let h = merge_harness().await;
    let (_, child) = hidden_conflict_pair(
        &h,
        crate::test_ids::test_uuid(0xE501),
        crate::test_ids::test_uuid(0xE502),
    )
    .await;

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(1),
            child_id: child,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    let wire = serde_json::to_string(&reply).unwrap();
    assert!(
        !wire.contains("S2") && !wire.contains("S3"),
        "the hidden values never appear in the frame: {wire}"
    );
    assert!(
        matches!(pull_status(reply), MergePullStatus::Applied),
        "the hidden conflict leaves the visible set empty, so the pull applies"
    );
    assert_eq!(
        h.get(child).await.system,
        json!({ "hp": 10, "secret": "S3" }),
        "the hidden conflict auto-resolved child-wins in the committed document"
    );
}

/// Same pair, GM requester: a GM sees every property tier, so the conflict is
/// reported normally and nothing is written on the first call.
#[tokio::test]
async fn pull_reports_the_gm_only_conflict_to_a_gm() {
    let h = merge_harness().await;
    let (_, child) = hidden_conflict_pair(
        &h,
        crate::test_ids::test_uuid(0xE511),
        crate::test_ids::test_uuid(0xE512),
    )
    .await;

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(1),
            child_id: child,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    let MergePullStatus::Conflicts(conflicts) = pull_status(reply) else {
        panic!("a GM sees the hidden conflict");
    };
    assert_eq!(conflicts.len(), 1);
    assert_eq!(conflicts[0].path, "/system/secret");
    assert_eq!(
        h.get(child).await.system,
        json!({ "hp": 10, "secret": "S3" }),
        "a conflicted first call writes nothing"
    );
}

/// Push, hidden-conflict half: the instance's `/system/secret` is
/// `owner_or_gm`-overridden and the pusher is the TEMPLATE's owner — neither
/// the instance's owner nor a GM — so the conflict is withheld from the reply
/// and the child-wins default lands in the committed document. The GM control
/// on a fresh pair sees the conflict normally.
#[tokio::test]
async fn push_hides_an_owner_or_gm_conflict_from_a_non_owner_pusher() {
    let h = merge_harness().await;
    let (template, visible) = (
        crate::test_ids::test_uuid(0xE521),
        crate::test_ids::test_uuid(0xE522),
    );
    let mut tmpl = template_doc(
        h.world_id,
        template,
        h.player.user_id,
        DocRole::Observer,
        json!({ "hp": 10, "secret": "S1" }),
    );
    tmpl.permissions
        .users
        .insert(h.player.user_id, DocRole::Owner);
    tmpl.permissions
        .capabilities
        .by_user
        .entry(h.player.user_id)
        .or_default()
        .insert(crate::data::permission::cap::MANAGE_EMBEDDED.to_string());
    h.create(tmpl).await;
    let mut inst = instance_doc(
        h.world_id,
        visible,
        template,
        h.gm.user_id,
        DocRole::Observer,
        json!({ "hp": 10, "secret": "S1" }),
    );
    inst.permissions
        .property_overrides
        .insert("/system/secret".into(), Visibility::OwnerOrGm);
    h.create(inst).await;
    h.set_system(template, json!({ "hp": 10, "secret": "S2" }))
        .await;
    h.set_system(visible, json!({ "hp": 10, "secret": "S3" }))
        .await;

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePush(MergePushInput {
            request_id: crate::test_ids::test_uuid(1),
            template_id: template,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    let wire = serde_json::to_string(&reply).unwrap();
    assert!(
        !wire.contains("S2") && !wire.contains("S3"),
        "the hidden values never appear in the frame: {wire}"
    );
    let ServerMsg::MergeResult(MergeResultReply {
        outcome: MergeOutcome::Push { instances, .. },
        ..
    }) = reply
    else {
        panic!("expected a MergeResult::Push");
    };
    assert_eq!(instances.len(), 1);
    assert!(
        matches!(instances[0].status, PushInstanceStatus::Applied),
        "the hidden conflict leaves the visible set empty, so the push applies"
    );
    assert_eq!(
        h.get(visible).await.system,
        json!({ "hp": 10, "secret": "S3" }),
        "the child-wins default landed in the committed document"
    );

    // GM control on a fresh pair: the same divergence is a reported conflict.
    let (template2, visible2) = (
        crate::test_ids::test_uuid(0xE523),
        crate::test_ids::test_uuid(0xE524),
    );
    let mut tmpl2 = template_doc(
        h.world_id,
        template2,
        h.player.user_id,
        DocRole::Observer,
        json!({ "hp": 10, "secret": "S1" }),
    );
    tmpl2
        .permissions
        .users
        .insert(h.player.user_id, DocRole::Owner);
    h.create(tmpl2).await;
    let mut inst2 = instance_doc(
        h.world_id,
        visible2,
        template2,
        h.gm.user_id,
        DocRole::Observer,
        json!({ "hp": 10, "secret": "S1" }),
    );
    inst2
        .permissions
        .property_overrides
        .insert("/system/secret".into(), Visibility::OwnerOrGm);
    h.create(inst2).await;
    h.set_system(template2, json!({ "hp": 10, "secret": "S2" }))
        .await;
    h.set_system(visible2, json!({ "hp": 10, "secret": "S3" }))
        .await;

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::MergePush(MergePushInput {
            request_id: crate::test_ids::test_uuid(2),
            template_id: template2,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    let ServerMsg::MergeResult(MergeResultReply {
        outcome: MergeOutcome::Push { instances, .. },
        ..
    }) = reply
    else {
        panic!("expected a MergeResult::Push");
    };
    let PushInstanceStatus::Conflicts(conflicts) = &instances[0].status else {
        panic!("a GM pusher sees the owner_or_gm conflict");
    };
    assert_eq!(conflicts.len(), 1);
    assert_eq!(conflicts[0].path, "/system/secret");
}

/// A server-origin merge whose plan rewrites a WHOLE embedded collection
/// commits through the write path's post-image checks: the restamped children
/// `plan_to_update` emits never carry a `base`.
#[tokio::test]
async fn template_merge_whole_collection_write_carries_no_embedded_base() {
    let h = merge_harness().await;
    let (template, child) = player_pullable(
        &h,
        crate::test_ids::test_uuid(0xE531),
        crate::test_ids::test_uuid(0xE532),
    )
    .await;

    // Post-stamp, the template gains an embedded item — the pull's
    // `/embedded/items` whole-collection write restamps it into the instance.
    let item = {
        let mut d = crate::data::document::tests::world_scoped_doc(
            h.world_id,
            crate::test_ids::test_uuid(0xE533),
            "item",
        );
        d.system = json!({ "qty": 1 });
        d
    };
    h.room
        .publish(
            h.repo.as_ref(),
            &h.gm,
            vec![Operation::Update {
                doc_id: template,
                changes: vec![FieldChange {
                    path: "/embedded/items".into(),
                    old: serde_json::Value::Null,
                    new: json!([serde_json::to_value(&item).unwrap()]),
                    remove: false,
                }],
            }],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(1),
            child_id: child,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    assert!(matches!(pull_status(reply), MergePullStatus::Applied));
    let items = &h.get(child).await.embedded["items"];
    assert_eq!(items.len(), 1, "the template-added child was restamped in");
    assert!(
        items[0].base.is_none(),
        "a restamped/merged embedded child never carries a base"
    );
}

/// `commit_error`'s mapping, directly: an OCC pre-image mismatch recomputes
/// the merge via `fresh` and replies `StaleResolutions` carrying that outcome
/// (or, when the recompute itself fails, ITS reason); `Forbidden` passes
/// through untouched; anything else collapses to `Internal`.
#[tokio::test]
async fn commit_error_maps_write_failures_to_the_merge_error_vocabulary() {
    let outcome = || MergeOutcome::Revert {
        child_id: crate::test_ids::test_uuid(1),
        status: MergeRevertStatus::Applied,
    };

    let reply = commit_error(
        crate::test_ids::test_uuid(9),
        DataError::Conflict("stale pre-image".into()),
        || async { Ok(outcome()) },
    )
    .await;
    let ServerMsg::MergeError {
        reason: MergeErrorKind::StaleResolutions(o),
        ..
    } = reply
    else {
        panic!("an OCC conflict maps to StaleResolutions, got {reply:?}");
    };
    assert_eq!(o, outcome(), "carries the recomputed outcome");

    let reply = commit_error(
        crate::test_ids::test_uuid(9),
        DataError::Conflict("stale pre-image".into()),
        || async { Err(MergeErrorKind::NotFound) },
    )
    .await;
    assert!(
        matches!(error_reason(reply), MergeErrorKind::NotFound),
        "a failed recompute surfaces its own reason"
    );

    let reply = commit_error(
        crate::test_ids::test_uuid(9),
        DataError::Forbidden,
        || async { Ok(outcome()) },
    )
    .await;
    assert!(
        matches!(error_reason(reply), MergeErrorKind::Forbidden),
        "Forbidden passes through"
    );

    let reply = commit_error(
        crate::test_ids::test_uuid(9),
        DataError::NotFound,
        || async { Ok(outcome()) },
    )
    .await;
    assert!(
        matches!(error_reason(reply), MergeErrorKind::Internal),
        "any other failure collapses to Internal"
    );
}

/// Hidden-conflict filtering addresses embedded children by IDENTITY, not by
/// index: the instance's first child is template-deleted and unchanged (so
/// the merge drops it, shifting every later child's OUTPUT index down by
/// one), and the second child's `gm_only` `/system/secret` conflicts. The
/// conflict is withheld from a non-GM owner and auto-resolves child-wins,
/// even though the child's live index and its conflict-path index disagree.
#[tokio::test]
async fn pull_withholds_a_hidden_embedded_conflict_behind_a_dropped_sibling() {
    let h = merge_harness().await;
    let (template, child) = (
        crate::test_ids::test_uuid(0xE601),
        crate::test_ids::test_uuid(0xE602),
    );
    let (t_a, t_b) = (
        crate::test_ids::test_uuid(0xE603),
        crate::test_ids::test_uuid(0xE604),
    );
    let (i_a, i_b) = (
        crate::test_ids::test_uuid(0xE605),
        crate::test_ids::test_uuid(0xE606),
    );

    let mut tmpl = template_doc(
        h.world_id,
        template,
        h.gm.user_id,
        DocRole::Observer,
        json!({}),
    );
    tmpl.embedded.insert(
        "items".into(),
        vec![
            embedded_child(h.world_id, t_a, None, json!({ "hp": 1 })),
            embedded_child(h.world_id, t_b, None, json!({ "hp": 1, "secret": "S1" })),
        ],
    );
    h.create(tmpl).await;
    let mut inst = instance_doc(
        h.world_id,
        child,
        template,
        h.player.user_id,
        DocRole::Observer,
        json!({}),
    );
    inst.permissions
        .users
        .insert(h.player.user_id, DocRole::Owner);
    inst.permissions
        .capabilities
        .by_user
        .entry(h.player.user_id)
        .or_default()
        .insert(crate::data::permission::cap::MANAGE_EMBEDDED.to_string());
    let mut i_b_doc = embedded_child(
        h.world_id,
        i_b,
        Some(t_b),
        json!({ "hp": 1, "secret": "S1" }),
    );
    i_b_doc
        .permissions
        .property_overrides
        .insert("/system/secret".into(), Visibility::GmOnly);
    inst.embedded.insert(
        "items".into(),
        vec![
            embedded_child(h.world_id, i_a, Some(t_a), json!({ "hp": 1 })),
            i_b_doc,
        ],
    );
    h.create(inst).await;

    // The template deletes T_a and edits T_b's secret; the instance edits
    // I_b's secret. I_a is unchanged, so the merge drops it.
    h.set_items(
        template,
        vec![embedded_child(
            h.world_id,
            t_b,
            None,
            json!({ "hp": 1, "secret": "S2" }),
        )],
    )
    .await;
    let live = h.get(child).await;
    let mut edited = live.embedded["items"].clone();
    edited[1].system = json!({ "hp": 1, "secret": "S3" });
    h.set_items(child, edited).await;

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(1),
            child_id: child,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    let wire = serde_json::to_string(&reply).unwrap();
    assert!(
        !wire.contains("S2") && !wire.contains("S3"),
        "the hidden values never appear in the frame: {wire}"
    );
    assert!(
        matches!(pull_status(reply), MergePullStatus::Applied),
        "the withheld conflict leaves the visible set empty, so the pull applies"
    );
    let items = &h.get(child).await.embedded["items"];
    assert_eq!(
        items.len(),
        1,
        "the unchanged template-deleted child was dropped"
    );
    assert_eq!(items[0].id, i_b);
    assert_eq!(
        items[0].system,
        json!({ "hp": 1, "secret": "S3" }),
        "the hidden conflict auto-resolved child-wins"
    );
}

/// Same identity rule on the TEMPLATE side: the template reorders its
/// children so the child whose `/system/secret` is `gm_only` on the template
/// sits at a template index different from its correlated instance child's
/// output index. The hidden template value never reaches the instance or the
/// wire.
#[tokio::test]
async fn pull_withholds_a_hidden_template_side_conflict_behind_a_template_reorder() {
    let h = merge_harness().await;
    let (template, child) = (
        crate::test_ids::test_uuid(0xE611),
        crate::test_ids::test_uuid(0xE612),
    );
    let (t_a, t_b) = (
        crate::test_ids::test_uuid(0xE613),
        crate::test_ids::test_uuid(0xE614),
    );
    let (i_a, i_b) = (
        crate::test_ids::test_uuid(0xE615),
        crate::test_ids::test_uuid(0xE616),
    );

    let mut t_a_doc = embedded_child(h.world_id, t_a, None, json!({ "hp": 1, "secret": "S1" }));
    t_a_doc
        .permissions
        .property_overrides
        .insert("/system/secret".into(), Visibility::GmOnly);
    let mut tmpl = template_doc(
        h.world_id,
        template,
        h.gm.user_id,
        DocRole::Observer,
        json!({}),
    );
    tmpl.embedded.insert(
        "items".into(),
        vec![
            t_a_doc.clone(),
            embedded_child(h.world_id, t_b, None, json!({ "hp": 1 })),
        ],
    );
    h.create(tmpl).await;
    let mut inst = instance_doc(
        h.world_id,
        child,
        template,
        h.player.user_id,
        DocRole::Observer,
        json!({}),
    );
    inst.permissions
        .users
        .insert(h.player.user_id, DocRole::Owner);
    inst.permissions
        .capabilities
        .by_user
        .entry(h.player.user_id)
        .or_default()
        .insert(crate::data::permission::cap::MANAGE_EMBEDDED.to_string());
    inst.embedded.insert(
        "items".into(),
        vec![
            embedded_child(
                h.world_id,
                i_a,
                Some(t_a),
                json!({ "hp": 1, "secret": "S1" }),
            ),
            embedded_child(h.world_id, i_b, Some(t_b), json!({ "hp": 1 })),
        ],
    );
    h.create(inst).await;

    // Reorder the template to [T_b, T_a] and edit T_a's secret; the instance
    // edits I_a's secret too, so the pair conflicts on a template-hidden path.
    t_a_doc.system = json!({ "hp": 1, "secret": "S2" });
    h.set_items(
        template,
        vec![
            embedded_child(h.world_id, t_b, None, json!({ "hp": 1 })),
            t_a_doc,
        ],
    )
    .await;
    let live = h.get(child).await;
    let mut edited = live.embedded["items"].clone();
    edited[0].system = json!({ "hp": 1, "secret": "S3" });
    h.set_items(child, edited).await;

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(1),
            child_id: child,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    let wire = serde_json::to_string(&reply).unwrap();
    assert!(
        !wire.contains("S2"),
        "the template's hidden value never appears in the frame: {wire}"
    );
    assert!(matches!(pull_status(reply), MergePullStatus::Applied));
    let items = &h.get(child).await.embedded["items"];
    assert_eq!(items.len(), 2);
    assert_eq!(items[0].id, i_a, "instance order is preserved");
    assert_eq!(
        items[0].system,
        json!({ "hp": 1, "secret": "S3" }),
        "the instance keeps its own value on the template-hidden path"
    );
}

/// The hidden-field fixture for the parent-side rule: a GM-owned template
/// carrying a `gm_only` `/system/gm_secret` and an `owner_or_gm`
/// `/system/owner_note` (both hidden from the player, who is neither the
/// template's owner nor a GM) plus a visible `/system/hp`; a player-owned
/// instance stamped from it with no overrides of its own. Returns
/// (template_id, child_id).
async fn template_hidden_pair(h: &Harness, template_id: Uuid, child_id: Uuid) -> (Uuid, Uuid) {
    let mut template = template_doc(
        h.world_id,
        template_id,
        h.gm.user_id,
        DocRole::Observer,
        json!({ "hp": 10, "gm_secret": "S1", "owner_note": "N1" }),
    );
    template
        .permissions
        .property_overrides
        .insert("/system/gm_secret".into(), Visibility::GmOnly);
    template
        .permissions
        .property_overrides
        .insert("/system/owner_note".into(), Visibility::OwnerOrGm);
    h.create(template).await;
    let mut child = instance_doc(
        h.world_id,
        child_id,
        template_id,
        h.player.user_id,
        DocRole::Observer,
        json!({ "hp": 10, "gm_secret": "S1", "owner_note": "N1" }),
    );
    child
        .permissions
        .users
        .insert(h.player.user_id, DocRole::Owner);
    child
        .permissions
        .capabilities
        .by_user
        .entry(h.player.user_id)
        .or_default()
        .insert(crate::data::permission::cap::MANAGE_EMBEDDED.to_string());
    h.create(child).await;
    (template_id, child_id)
}

/// The stored `base` is ONE canonical value: the FULL, unredacted template
/// snapshot with the template's recorded policy verbatim (`snapshot_base`),
/// whichever seat ran the merge that wrote it. Proves the write path stores
/// the full snapshot (not the writer's view of it): under a
/// requester-relative snapshot this fails for any non-GM writer.
async fn assert_base_is_the_full_snapshot(h: &Harness, template: Uuid, child: Uuid) {
    let t = h.get(template).await;
    let stored = h
        .get(child)
        .await
        .base
        .expect("a merge write refreshes base");
    // This helper checks snapshot CONTENT parity only; the recorded
    // `owner_standing` is a separate, per-writer access fact tested on its
    // own (see the `owner_standing` tests below), so carry the stored
    // value's own standing into `expected` rather than asserting one here.
    let standing = stored
        .get("owner_standing")
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    let mut expected = serde_json::to_value(crate::merge::snapshot_base(&t)).unwrap();
    expected
        .as_object_mut()
        .expect("a snapshot serializes to an object")
        .insert("owner_standing".to_string(), standing);
    assert!(
        crate::merge::tree::structural_diff(&stored, &expected).is_empty(),
        "stored base {stored} is the full template snapshot {expected}"
    );
}

/// `filter_properties` of the stored document `id` under `ctx`'s resolved
/// access — the view egress delivers to that seat.
async fn seat_view(h: &Harness, ctx: &PermissionContext, id: Uuid) -> Document {
    let d = h.get(id).await;
    let owner = h.repo.effective_owner_of(&d).await.unwrap();
    let access = crate::data::permission::resolve_access_world(
        ctx.user_id,
        ctx.world_role,
        &d,
        &h.world_defaults.grants_for(&d.doc_type),
        owner,
    );
    crate::data::permission::filter_properties(&d, &access).unwrap()
}

/// The template is `default: DocRole::None` — nobody but the GM (and whoever
/// is individually listed) may READ it. The instance's owner is a `Stranger`
/// on that template (`permission::owner_standing`), so the recorded policy
/// hides the WHOLE `/base` snapshot from them — not just the paths the
/// template happens to hide — while the GM's view carries it in full.
#[tokio::test]
async fn a_stranger_instance_owner_never_receives_base_even_after_a_gm_push() {
    let h = merge_harness().await;
    let (template, child) = (
        crate::test_ids::test_uuid(0xE921),
        crate::test_ids::test_uuid(0xE922),
    );
    h.create(template_doc(
        h.world_id,
        template,
        h.gm.user_id,
        DocRole::None,
        json!({ "hp": 10 }),
    ))
    .await;
    let mut inst = instance_doc(
        h.world_id,
        child,
        template,
        h.player.user_id,
        DocRole::Observer,
        json!({ "hp": 10 }),
    );
    inst.permissions
        .users
        .insert(h.player.user_id, DocRole::Owner);
    h.create(inst).await;
    assert!(
        seat_view(&h, &h.player, child).await.base.is_none(),
        "the Create derivation already records a Stranger standing"
    );

    // The GM edits the template and pushes the change to the instance.
    h.set_system(template, json!({ "hp": 20 })).await;
    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::MergePush(MergePushInput {
            request_id: crate::test_ids::test_uuid(1),
            template_id: template,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    let ServerMsg::MergeResult(MergeResultReply {
        outcome: MergeOutcome::Push { instances, .. },
        ..
    }) = &reply
    else {
        panic!("expected a MergeResult::Push, got {reply:?}");
    };
    assert_eq!(instances.len(), 1);
    assert!(matches!(instances[0].status, PushInstanceStatus::Applied));

    let player_view = seat_view(&h, &h.player, child).await;
    assert!(
        player_view.base.is_none(),
        "a Stranger owner receives no /base at all after the push: {:?}",
        player_view.base
    );
    let gm_view = seat_view(&h, &h.gm, child).await;
    assert!(
        gm_view.base.is_some(),
        "the GM's view carries the full snapshot"
    );
}

/// One seat's `syncState` parity, computed the way the client's `syncState`
/// actually computes it: that seat's egress view of the stored base, read
/// through `MergeBase`'s own defaults (the client's `normalizeBase`),
/// structurally equals `snapshot_base` of that seat's egress view of the
/// template — recorded policy INCLUDED, since the stored snapshot's policy
/// is the template's own carried verbatim (`propagate_overrides`), so it
/// agrees key for key rather than needing exclusion — so the client's badge
/// reads up-to-date for this seat. Placement exclusions are not applied
/// here: every fixture in this file uses `doc_type: "actor"`, whose
/// exclusion set is empty. Pinned per seat because the two views are cut by
/// different policies (the snapshot's recorded one and the template's
/// current one) and must still agree.
async fn assert_sync_state_parity(
    h: &Harness,
    ctx: &PermissionContext,
    template: Uuid,
    child: Uuid,
) {
    let template_view = seat_view(h, ctx, template).await;
    let expected = serde_json::to_value(crate::merge::snapshot_base(&template_view)).unwrap();
    let base_view = seat_view(h, ctx, child)
        .await
        .base
        .expect("an owner-or-GM seat receives base");
    let normalized: MergeBase = serde_json::from_value(base_view).expect("a redacted base parses");
    let normalized = serde_json::to_value(normalized).unwrap();
    assert!(
        crate::merge::tree::structural_diff(&normalized, &expected).is_empty(),
        "this seat's view of the stored base {normalized} equals its view of the template {expected}"
    );
}

/// The parent side of a pull is the template as the REQUESTER sees it: the
/// template's hidden edits (`gm_only`, `owner_or_gm`) never move into the
/// instance's content and never appear in the reply. The refreshed `/base` is
/// the FULL template's snapshot, and the requester's egress view of it is
/// cut by the policy the snapshot records — so the client's sync badge, which
/// diffs its view of `base` against its redacted store view of the template,
/// reads up-to-date for every seat.
#[tokio::test]
async fn pull_never_moves_template_hidden_values_and_stores_the_full_snapshot() {
    let h = merge_harness().await;
    let (template, child) = template_hidden_pair(
        &h,
        crate::test_ids::test_uuid(0xE701),
        crate::test_ids::test_uuid(0xE702),
    )
    .await;
    h.set_system(
        template,
        json!({ "hp": 11, "gm_secret": "S2", "owner_note": "N2" }),
    )
    .await;

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(1),
            child_id: child,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    let wire = serde_json::to_string(&reply).unwrap();
    assert!(
        !wire.contains("S2") && !wire.contains("N2"),
        "the hidden template values never appear in the frame: {wire}"
    );
    assert!(matches!(pull_status(reply), MergePullStatus::Applied));
    let stored = h.get(child).await;
    assert_eq!(
        stored.system,
        json!({ "hp": 11, "gm_secret": "S1", "owner_note": "N1" }),
        "only the visible edit moved; the instance's own hidden-path values stay"
    );
    assert_base_is_the_full_snapshot(&h, template, child).await;
    let base_view = seat_view(&h, &h.player, child)
        .await
        .base
        .expect("the instance owner receives base");
    let base_wire = serde_json::to_string(&base_view).unwrap();
    assert!(
        !base_wire.contains("S2")
            && !base_wire.contains("N2")
            && base_view["system"].get("gm_secret").is_none()
            && base_view["system"].get("owner_note").is_none(),
        "the requester's egress view of the snapshot carries nothing they cannot see: {base_wire}"
    );
    assert_sync_state_parity(&h, &h.player, template, child).await;
    assert_sync_state_parity(&h, &h.gm, template, child).await;

    // A GM's pull of the same pair is unchanged: the GM sees everything.
    let (template2, child2) = template_hidden_pair(
        &h,
        crate::test_ids::test_uuid(0xE703),
        crate::test_ids::test_uuid(0xE704),
    )
    .await;
    h.set_system(
        template2,
        json!({ "hp": 11, "gm_secret": "S2", "owner_note": "N2" }),
    )
    .await;
    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(2),
            child_id: child2,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    assert!(matches!(pull_status(reply), MergePullStatus::Applied));
    assert_eq!(
        h.get(child2).await.system,
        json!({ "hp": 11, "gm_secret": "S2", "owner_note": "N2" })
    );
    assert_base_is_the_full_snapshot(&h, template2, child2).await;
    assert_sync_state_parity(&h, &h.gm, template2, child2).await;
    assert_sync_state_parity(&h, &h.player, template2, child2).await;
}

/// Revert resets only what the requester can see of the template: the
/// instance's values on template-hidden paths survive the reset, and the
/// refreshed `/base` is the full snapshot, cut per seat at egress.
#[tokio::test]
async fn revert_keeps_the_instances_values_on_template_hidden_paths() {
    let h = merge_harness().await;
    let (template, child) = template_hidden_pair(
        &h,
        crate::test_ids::test_uuid(0xE711),
        crate::test_ids::test_uuid(0xE712),
    )
    .await;
    h.set_system(
        template,
        json!({ "hp": 11, "gm_secret": "S2", "owner_note": "N2" }),
    )
    .await;
    h.set_system(
        child,
        json!({ "hp": 5, "gm_secret": "S3", "owner_note": "N3", "extra": true }),
    )
    .await;

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergeRevert(MergeRevertInput {
            request_id: crate::test_ids::test_uuid(1),
            child_id: child,
        }),
        0,
    )
    .await
    .expect("a reply");
    let wire = serde_json::to_string(&reply).unwrap();
    assert!(!wire.contains("S2") && !wire.contains("N2"), "{wire}");
    assert!(matches!(
        reply,
        ServerMsg::MergeResult(MergeResultReply {
            outcome: MergeOutcome::Revert { .. },
            ..
        })
    ));
    assert_eq!(
        h.get(child).await.system,
        json!({ "hp": 11, "gm_secret": "S3", "owner_note": "N3" }),
        "visible paths reset to the template; hidden-path values are the instance's own"
    );
    assert_base_is_the_full_snapshot(&h, template, child).await;
    assert_sync_state_parity(&h, &h.player, template, child).await;
    assert_sync_state_parity(&h, &h.gm, template, child).await;
}

/// Push, parent-side rule: the pusher owns the template but a `gm_only`
/// field on it is still hidden from them; the instance (owned by someone
/// else) hides an `owner_or_gm` field from the pusher. Neither hidden value
/// moves or appears on the wire; the instance's `/base` snapshots the FULL
/// template, and the instance owner's egress view of it omits the template's
/// hidden field.
#[tokio::test]
async fn push_never_moves_template_hidden_values_into_an_instance_the_pusher_cannot_fully_see() {
    let h = merge_harness().await;
    let (template, instance) = (
        crate::test_ids::test_uuid(0xE721),
        crate::test_ids::test_uuid(0xE722),
    );
    let mut tmpl = template_doc(
        h.world_id,
        template,
        h.player.user_id,
        DocRole::Observer,
        json!({ "hp": 10, "gm_secret": "S1", "mine": "M1" }),
    );
    tmpl.permissions
        .users
        .insert(h.player.user_id, DocRole::Owner);
    tmpl.permissions
        .property_overrides
        .insert("/system/gm_secret".into(), Visibility::GmOnly);
    tmpl.permissions
        .capabilities
        .by_user
        .entry(h.player.user_id)
        .or_default()
        .insert(crate::data::permission::cap::MANAGE_EMBEDDED.to_string());
    h.create(tmpl).await;
    let mut inst = instance_doc(
        h.world_id,
        instance,
        template,
        h.bystander.user_id,
        DocRole::Observer,
        json!({ "hp": 10, "gm_secret": "S1", "mine": "M1" }),
    );
    inst.permissions
        .property_overrides
        .insert("/system/mine".into(), Visibility::OwnerOrGm);
    let caps = inst
        .permissions
        .capabilities
        .by_user
        .entry(h.player.user_id)
        .or_default();
    caps.insert(crate::data::permission::cap::WRITE_FIELDS.to_string());
    caps.insert(crate::data::permission::cap::MANAGE_EMBEDDED.to_string());
    h.create(inst).await;
    // The GM edits the template's hidden field; the pusher's own visible
    // edits are `hp` and `mine`; the instance's owner diverged on `mine`.
    h.set_system(
        template,
        json!({ "hp": 11, "gm_secret": "S2", "mine": "M2" }),
    )
    .await;
    h.set_system(
        instance,
        json!({ "hp": 10, "gm_secret": "S1", "mine": "M3" }),
    )
    .await;

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePush(MergePushInput {
            request_id: crate::test_ids::test_uuid(1),
            template_id: template,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    let wire = serde_json::to_string(&reply).unwrap();
    assert!(
        !wire.contains("S2") && !wire.contains("M2") && !wire.contains("M3"),
        "no hidden value on either side appears in the frame: {wire}"
    );
    let ServerMsg::MergeResult(MergeResultReply {
        outcome: MergeOutcome::Push { instances, .. },
        ..
    }) = reply
    else {
        panic!("expected a MergeResult::Push");
    };
    assert_eq!(instances.len(), 1);
    assert!(matches!(instances[0].status, PushInstanceStatus::Applied));
    assert_eq!(
        h.get(instance).await.system,
        json!({ "hp": 11, "gm_secret": "S1", "mine": "M3" }),
        "hp moved; the template-hidden gm_secret did not; the child-hidden conflict stayed child-wins"
    );
    assert_base_is_the_full_snapshot(&h, template, instance).await;
    let owner_base = seat_view(&h, &h.bystander, instance)
        .await
        .base
        .expect("the instance owner receives base");
    assert!(
        owner_base["system"].get("gm_secret").is_none()
            && !serde_json::to_string(&owner_base).unwrap().contains("S2"),
        "the instance owner's view of the snapshot omits the template's gm_only value: {owner_base}"
    );
    assert!(
        seat_view(&h, &h.player, instance).await.base.is_none(),
        "the pusher, neither owner nor GM of the instance, receives no base at all"
    );
    assert_sync_state_parity(&h, &h.bystander, template, instance).await;
    assert_sync_state_parity(&h, &h.gm, template, instance).await;
}

/// A resolution whose "take template" cannot be applied to the current merged
/// shape — the instance replaced `/system/obj` with a scalar while the
/// template edited `/system/obj/x`, so the conflict sits at the template's
/// path with nowhere to write — is rejected as `Unresolvable` carrying the
/// fresh conflict set. The connection survives (the release profile aborts on
/// panic, so this path may never panic) and the instance is untouched.
#[tokio::test]
async fn pull_resolution_under_an_ancestor_descendant_conflict_is_rejected_not_fatal() {
    let h = merge_harness().await;
    let (template, child) = (
        crate::test_ids::test_uuid(0xE801),
        crate::test_ids::test_uuid(0xE802),
    );
    h.create(template_doc(
        h.world_id,
        template,
        h.gm.user_id,
        DocRole::Observer,
        json!({ "obj": { "x": 1 } }),
    ))
    .await;
    let mut inst = instance_doc(
        h.world_id,
        child,
        template,
        h.player.user_id,
        DocRole::Observer,
        json!({ "obj": { "x": 1 } }),
    );
    inst.permissions
        .users
        .insert(h.player.user_id, DocRole::Owner);
    h.create(inst).await;
    h.set_system(template, json!({ "obj": { "x": 2 } })).await;
    h.set_system(child, json!({ "obj": 5 })).await;

    let first = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(1),
            child_id: child,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    let MergePullStatus::Conflicts(conflicts) = pull_status(first) else {
        panic!("the overlap is reported as a conflict at the template's path");
    };
    assert_eq!(conflicts.len(), 1);
    assert_eq!(conflicts[0].path, "/system/obj/x");

    let second = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(2),
            child_id: child,
            resolutions: Some(vec!["/system/obj/x".into()]),
        }),
        0,
    )
    .await
    .expect("a reply, not an abort");
    let MergeErrorKind::Unresolvable(fresh) = error_reason(second) else {
        panic!("taking the template under a scalar is rejected as Unresolvable");
    };
    assert!(
        matches!(fresh, MergeOutcome::Pull { status: MergePullStatus::Conflicts(ref c), .. } if c.len() == 1),
        "the rejection carries the fresh conflict set: {fresh:?}"
    );
    assert_eq!(
        h.get(child).await.system,
        json!({ "obj": 5 }),
        "nothing was written"
    );

    // The same connection keeps working: choosing the instance's side applies.
    let third = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(3),
            child_id: child,
            resolutions: Some(vec![]),
        }),
        0,
    )
    .await
    .expect("a reply");
    assert!(matches!(pull_status(third), MergePullStatus::Applied));
}

/// A template the requester cannot READ is reported exactly like a missing one
/// (`NotFound`, never `Forbidden`): the instance's `source` id must not confirm
/// that a document the requester cannot see exists.
#[tokio::test]
async fn pull_against_an_unreadable_template_is_not_found() {
    let h = merge_harness().await;
    let (template, child) = (
        crate::test_ids::test_uuid(0xE811),
        crate::test_ids::test_uuid(0xE812),
    );
    h.create(template_doc(
        h.world_id,
        template,
        h.gm.user_id,
        DocRole::None,
        json!({ "hp": 10 }),
    ))
    .await;
    let mut inst = instance_doc(
        h.world_id,
        child,
        template,
        h.player.user_id,
        DocRole::Observer,
        json!({ "hp": 10 }),
    );
    inst.permissions
        .users
        .insert(h.player.user_id, DocRole::Owner);
    h.create(inst).await;

    for msg in [
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(1),
            child_id: child,
            resolutions: None,
        }),
        ClientMsg::MergeRevert(MergeRevertInput {
            request_id: crate::test_ids::test_uuid(2),
            child_id: child,
        }),
    ] {
        let reply = handle_merge_intent(&h.room, h.repo.as_ref(), &h.player, msg, 0)
            .await
            .expect("a reply");
        assert!(
            matches!(error_reason(reply), MergeErrorKind::NotFound),
            "an unreadable template is indistinguishable from a missing one"
        );
    }
}

/// An instance already in sync with its template yields a merge with no
/// changes: the reply is `Applied` and NOTHING is published — the world's
/// sequence does not advance, so a clean instance costs no `Event` per
/// pull (or per push resolution round).
#[tokio::test]
async fn pull_on_an_in_sync_instance_publishes_nothing() {
    let h = merge_harness().await;
    let (template, child) = player_pullable(
        &h,
        crate::test_ids::test_uuid(0xE821),
        crate::test_ids::test_uuid(0xE822),
    )
    .await;
    h.set_system(template, json!({ "hp": 12 })).await;
    let pull = |request_id: u128| {
        ClientMsg::MergePull(MergePullInput {
            request_id: crate::test_ids::test_uuid(request_id),
            child_id: child,
            resolutions: None,
        })
    };

    let first = handle_merge_intent(&h.room, h.repo.as_ref(), &h.player, pull(1), 0)
        .await
        .expect("a reply");
    assert!(matches!(pull_status(first), MergePullStatus::Applied));
    let seq_after_first = h.room.current_seq();
    assert_eq!(h.get(child).await.system, json!({ "hp": 12 }));

    let second = handle_merge_intent(&h.room, h.repo.as_ref(), &h.player, pull(2), 0)
        .await
        .expect("a reply");
    assert!(matches!(pull_status(second), MergePullStatus::Applied));
    assert_eq!(
        h.room.current_seq(),
        seq_after_first,
        "an in-sync pull publishes no Event"
    );
}

/// Ping-pong: the stored `/base` is one canonical value, so consecutive
/// pulls by seats with different views of the template never rewrite each
/// other's snapshot. After a GM's pull lands the template's edit, the
/// player's pull and the GM's second pull each publish NOTHING (the room
/// sequence stands still), and both seats' `syncState` parity holds
/// throughout. Under a requester-relative snapshot the player's pull would
/// write its narrower view out and the GM's badge would flip back.
#[tokio::test]
async fn gm_pull_then_player_pull_on_an_in_sync_instance_publishes_nothing() {
    let h = merge_harness().await;
    let (template, child) = template_hidden_pair(
        &h,
        crate::test_ids::test_uuid(0xE901),
        crate::test_ids::test_uuid(0xE902),
    )
    .await;
    h.set_system(
        template,
        json!({ "hp": 11, "gm_secret": "S2", "owner_note": "N2" }),
    )
    .await;
    let pull = |ctx: &'static str, request: u128| {
        let ctx = match ctx {
            "gm" => &h.gm,
            _ => &h.player,
        };
        handle_merge_intent(
            &h.room,
            h.repo.as_ref(),
            ctx,
            ClientMsg::MergePull(MergePullInput {
                request_id: crate::test_ids::test_uuid(request),
                child_id: child,
                resolutions: None,
            }),
            0,
        )
    };

    let before = h.room.current_seq();
    assert!(matches!(
        pull("gm", 1).await.map(pull_status),
        Some(MergePullStatus::Applied)
    ));
    let after_gm = h.room.current_seq();
    assert_eq!(
        after_gm,
        before + 1,
        "the GM's pull commits the template's edit"
    );
    assert_base_is_the_full_snapshot(&h, template, child).await;
    assert_sync_state_parity(&h, &h.gm, template, child).await;
    assert_sync_state_parity(&h, &h.player, template, child).await;

    assert!(matches!(
        pull("player", 2).await.map(pull_status),
        Some(MergePullStatus::Applied)
    ));
    assert_eq!(
        h.room.current_seq(),
        after_gm,
        "the player's pull on the in-sync instance publishes nothing"
    );
    assert_base_is_the_full_snapshot(&h, template, child).await;
    assert_sync_state_parity(&h, &h.gm, template, child).await;
    assert_sync_state_parity(&h, &h.player, template, child).await;

    assert!(matches!(
        pull("gm", 3).await.map(pull_status),
        Some(MergePullStatus::Applied)
    ));
    assert_eq!(
        h.room.current_seq(),
        after_gm,
        "the GM's second pull publishes nothing either"
    );
    assert_sync_state_parity(&h, &h.gm, template, child).await;
    assert_sync_state_parity(&h, &h.player, template, child).await;
}

/// Recipient secrecy: a GM's push of a `gm_only` template value lands on a
/// player-owned instance HIDDEN — the template's policy propagates onto the
/// instance WITH THE MERGE WRITE (the template hid the field only after the
/// instance was stamped, so the stamp carried no such policy) — so the
/// instance owner's egress of the `Event` (`/system` and `/base` deltas), of
/// the stored document (`/system`, `/base`) and of any `MergeResult` never
/// carries the value, while the GM's does.
#[tokio::test]
async fn gm_push_of_a_gm_only_template_value_never_reaches_the_instance_owner() {
    let h = merge_harness().await;
    let (template, child) = (
        crate::test_ids::test_uuid(0xE911),
        crate::test_ids::test_uuid(0xE912),
    );
    h.create(template_doc(
        h.world_id,
        template,
        h.gm.user_id,
        DocRole::Observer,
        json!({ "hp": 10, "gm_secret": "S1" }),
    ))
    .await;
    let mut inst = instance_doc(
        h.world_id,
        child,
        template,
        h.player.user_id,
        DocRole::Observer,
        json!({ "hp": 10, "gm_secret": "S1" }),
    );
    inst.permissions
        .users
        .insert(h.player.user_id, DocRole::Owner);
    h.create(inst).await;
    assert!(
        h.get(child).await.permissions.property_overrides.is_empty(),
        "the stamp carried no policy: the template had none yet"
    );
    // The GM now hides the field on the template and edits it.
    h.set_overrides(template, &[("/system/gm_secret", Visibility::GmOnly)])
        .await;
    h.set_system(template, json!({ "hp": 10, "gm_secret": "S2" }))
        .await;

    let (mut rx, _) = h.room.subscribe();
    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.gm,
        ClientMsg::MergePush(MergePushInput {
            request_id: crate::test_ids::test_uuid(1),
            template_id: template,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    let ServerMsg::MergeResult(MergeResultReply {
        outcome: MergeOutcome::Push { instances, .. },
        ..
    }) = &reply
    else {
        panic!("expected a MergeResult::Push, got {reply:?}");
    };
    assert_eq!(instances.len(), 1);
    assert!(matches!(instances[0].status, PushInstanceStatus::Applied));
    // The reply is addressed to the pusher alone; with the merge applied it
    // carries no conflict payload for anyone to read the value from.
    let wire = serde_json::to_string(&reply).unwrap();
    assert!(
        !wire.contains("S2"),
        "an applied push discloses no values: {wire}"
    );

    let ev = loop {
        match rx.recv().await.unwrap() {
            crate::ws::room::RoomEvent::Event(ev) => break (*ev).clone(),
            crate::ws::room::RoomEvent::Other(_) => continue,
        }
    };
    let current = crate::data::permission::load_current_docs(h.repo.as_ref(), &ev.command).await;
    let owner_event = serde_json::to_string(&filter_command(
        &ev.command,
        &ev.snapshot,
        &h.player,
        &h.world_defaults,
        &current,
        |_| None,
    ))
    .unwrap();
    assert!(
        !owner_event.contains("S2"),
        "the instance owner's Event egress never carries the value: {owner_event}"
    );
    let gm_event = serde_json::to_string(&filter_command(
        &ev.command,
        &ev.snapshot,
        &h.gm,
        &h.world_defaults,
        &current,
        |_| None,
    ))
    .unwrap();
    assert!(
        gm_event.contains("S2"),
        "the GM's Event egress carries it: {gm_event}"
    );

    let stored = h.get(child).await;
    assert_eq!(stored.system["gm_secret"], json!("S2"), "the value landed");
    assert_eq!(
        stored
            .permissions
            .property_overrides
            .get("/system/gm_secret"),
        Some(&Visibility::GmOnly),
        "and landed hidden: the template's policy propagated onto the instance"
    );
    let owner_doc = serde_json::to_string(&seat_view(&h, &h.player, child).await).unwrap();
    assert!(
        !owner_doc.contains("S2"),
        "the instance owner's document egress (system and base) omits it: {owner_doc}"
    );
    let gm_doc = seat_view(&h, &h.gm, child).await;
    assert_eq!(gm_doc.system["gm_secret"], json!("S2"));
    assert_eq!(gm_doc.base.unwrap()["system"]["gm_secret"], json!("S2"));
    assert_sync_state_parity(&h, &h.player, template, child).await;
    assert_sync_state_parity(&h, &h.gm, template, child).await;
}

/// A template owner who is NOT the instance's owner pushes: every non-owner
/// requester's child-side hidden set carries the synthetic `/base` entry, so
/// a withhold rule of "any hidden pointer at all" would silently swallow
/// every template-deleted-but-changed child conflict for every such push.
/// With no overrides anywhere, the conflict is reported.
#[tokio::test]
async fn non_owner_template_owner_push_reports_a_template_deleted_child_conflict() {
    let h = merge_harness().await;
    let (template, instance) = (
        crate::test_ids::test_uuid(0xEA01),
        crate::test_ids::test_uuid(0xEA02),
    );
    let (t_a, i_a) = (
        crate::test_ids::test_uuid(0xEA03),
        crate::test_ids::test_uuid(0xEA04),
    );
    let mut tmpl = template_doc(
        h.world_id,
        template,
        h.player.user_id,
        DocRole::Observer,
        json!({}),
    );
    tmpl.permissions
        .users
        .insert(h.player.user_id, DocRole::Owner);
    tmpl.permissions
        .capabilities
        .by_user
        .entry(h.player.user_id)
        .or_default()
        .insert(crate::data::permission::cap::MANAGE_EMBEDDED.to_string());
    tmpl.embedded.insert(
        "items".into(),
        vec![embedded_child(h.world_id, t_a, None, json!({ "hp": 1 }))],
    );
    h.create(tmpl).await;
    let mut inst = instance_doc(
        h.world_id,
        instance,
        template,
        h.bystander.user_id,
        DocRole::Observer,
        json!({}),
    );
    let caps = inst
        .permissions
        .capabilities
        .by_user
        .entry(h.player.user_id)
        .or_default();
    caps.insert(crate::data::permission::cap::WRITE_FIELDS.to_string());
    caps.insert(crate::data::permission::cap::MANAGE_EMBEDDED.to_string());
    inst.embedded.insert(
        "items".into(),
        vec![embedded_child(
            h.world_id,
            i_a,
            Some(t_a),
            json!({ "hp": 1 }),
        )],
    );
    h.create(inst).await;
    // The template deletes T_a; the instance edits I_a.
    h.set_items(template, vec![]).await;
    h.set_items(
        instance,
        vec![embedded_child(
            h.world_id,
            i_a,
            Some(t_a),
            json!({ "hp": 5 }),
        )],
    )
    .await;

    let reply = handle_merge_intent(
        &h.room,
        h.repo.as_ref(),
        &h.player,
        ClientMsg::MergePush(MergePushInput {
            request_id: crate::test_ids::test_uuid(1),
            template_id: template,
            resolutions: None,
        }),
        0,
    )
    .await
    .expect("a reply");
    let ServerMsg::MergeResult(MergeResultReply {
        outcome: MergeOutcome::Push { instances, .. },
        ..
    }) = reply
    else {
        panic!("expected a MergeResult::Push, got {reply:?}");
    };
    assert_eq!(instances.len(), 1);
    let PushInstanceStatus::Conflicts(conflicts) = &instances[0].status else {
        panic!(
            "the template-deleted, instance-changed child is a reported conflict, got {:?}",
            instances[0].status
        );
    };
    assert_eq!(conflicts.len(), 1);
    assert_eq!(conflicts[0].path, "/embedded/items/0");
    assert!(matches!(conflicts[0].parent_kind, ParentKind::Delete));
}

/// A `token` document with the rotation lock as given, optionally stamped from `from`, owned by
/// `owner` with the Owner role.
fn lockable_token(
    world: Uuid,
    id: Uuid,
    from: Option<Uuid>,
    owner: Uuid,
    lock_rotation: bool,
) -> Document {
    let mut d = crate::data::document::tests::world_scoped_doc(world, id, "token");
    d.engine = crate::data::document::tests::default_test_engine("token");
    d.engine.as_mut().unwrap()["lock_rotation"] = json!(lock_rotation);
    d.source = from.map(|id| Source {
        id,
        pack: None,
        version: 1,
    });
    d.owner = Some(owner);
    d.permissions.default = DocRole::Observer;
    d.permissions.users.insert(owner, DocRole::Owner);
    d
}

/// A template cannot carry a player past the rotation lock a GM set: when the template later
/// clears the lock, the owner's pull of it is refused and writes nothing, while the GM's pull of
/// the same template applies.
#[tokio::test]
async fn a_pull_cannot_clear_a_rotation_lock_for_a_player() {
    let h = merge_harness().await;
    let template = crate::test_ids::test_uuid(0xE171);
    let child = crate::test_ids::test_uuid(0xE172);
    h.create(lockable_token(
        h.world_id,
        template,
        None,
        h.gm.user_id,
        true,
    ))
    .await;
    h.create(lockable_token(
        h.world_id,
        child,
        Some(template),
        h.player.user_id,
        true,
    ))
    .await;
    h.room
        .publish(
            h.repo.as_ref(),
            &h.gm,
            vec![Operation::Update {
                doc_id: template,
                changes: vec![FieldChange {
                    path: "/engine/lock_rotation".into(),
                    old: json!(true),
                    new: json!(false),
                    remove: false,
                }],
            }],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();

    let pull = |ctx: PermissionContext, n: u128| {
        let h = &h;
        async move {
            handle_merge_intent(
                &h.room,
                h.repo.as_ref(),
                &ctx,
                ClientMsg::MergePull(MergePullInput {
                    request_id: crate::test_ids::test_uuid(n),
                    child_id: child,
                    resolutions: None,
                }),
                0,
            )
            .await
            .expect("a reply")
        }
    };
    let reply = pull(h.player, 1).await;
    assert!(
        matches!(error_reason(reply), MergeErrorKind::Forbidden),
        "a player's pull that clears the lock is refused"
    );
    assert_eq!(
        h.get(child).await.engine.unwrap()["lock_rotation"],
        json!(true),
        "nothing written"
    );

    let reply = pull(h.gm, 2).await;
    assert!(matches!(pull_status(reply), MergePullStatus::Applied));
    assert_eq!(
        h.get(child).await.engine.unwrap()["lock_rotation"],
        json!(false),
        "the GM's pull applies the template's cleared lock"
    );
}

/// Sends `ctx`'s push of `template` and returns each copy's outcome.
async fn push(
    h: &Harness,
    ctx: &PermissionContext,
    template: Uuid,
    request_id: Uuid,
    resolutions: Option<BTreeMap<Uuid, Vec<String>>>,
) -> Vec<(Uuid, PushInstanceStatus)> {
    let frame = ClientMsg::MergePush(MergePushInput {
        request_id,
        template_id: template,
        resolutions,
    });
    let reply = handle_merge_intent(&h.room, h.repo.as_ref(), ctx, frame, 0).await;
    let Some(ServerMsg::MergeResult(MergeResultReply {
        outcome: MergeOutcome::Push { instances, .. },
        ..
    })) = reply
    else {
        panic!("expected a MergeResult::Push");
    };
    instances
        .into_iter()
        .map(|entry| (entry.instance_id, entry.status))
        .collect()
}

/// A push to several copies is one change: one undo takes all of them back, and one redo pushes
/// again.
#[tokio::test]
async fn a_push_is_one_change_that_is_undone_and_done_again() {
    let h = merge_harness().await;
    let (template, clean, conflicted, ..) = push_matrix(&h).await;
    let seq = h.room.current_seq();
    let request = crate::test_ids::test_uuid(1);
    let theirs = [(conflicted, vec!["/system/hp".to_string()])];
    push(&h, &h.player, template, request, Some(theirs.into())).await;
    assert_eq!(h.room.current_seq(), seq + 1, "one command for both copies");

    let undone = put_back(&h, &h.player, seq + 1, request).await;
    assert_eq!(h.get(clean).await.system, json!({ "hp": 10 }));
    assert_eq!(h.get(conflicted).await.system, json!({ "hp": 11 }));

    put_back(&h, &h.player, undone.seq, undone.change).await;
    assert_eq!(h.get(clean).await.system, json!({ "hp": 12 }));
    assert_eq!(h.get(conflicted).await.system, json!({ "hp": 12 }));
}

/// The template's owner may undo a push into copies they may change but do not own. A copy changed
/// since goes back with a warning, and one deleted since is left out with a warning.
#[tokio::test]
async fn a_push_is_undone_by_who_may_push_over_later_changes() {
    let h = merge_harness().await;
    let (template, ..) = push_matrix(&h).await;
    let (changed, deleted) = (
        crate::test_ids::test_uuid(0xE206),
        crate::test_ids::test_uuid(0xE207),
    );
    for id in [changed, deleted] {
        let mut copy = instance_doc(
            h.world_id,
            id,
            template,
            h.gm.user_id,
            DocRole::Observer,
            json!({ "hp": 12 }),
        );
        copy.permissions
            .users
            .insert(h.player.user_id, DocRole::Owner);
        h.create(copy).await;
    }
    h.set_system(template, json!({ "hp": 13 })).await;
    let request = crate::test_ids::test_uuid(1);
    push(&h, &h.player, template, request, Some(BTreeMap::new())).await;
    let seq = h.room.current_seq();
    assert_eq!(h.get(changed).await.system, json!({ "hp": 13 }));

    h.set_system(changed, json!({ "hp": 99 })).await;
    let doc = h.get(deleted).await;
    let delete = Operation::Delete { doc };
    h.room
        .publish(h.repo.as_ref(), &h.gm, vec![delete], 0, WriteOrigin::Client)
        .await
        .unwrap();

    let (dir, cache) = (std::env::temp_dir(), Arc::new(ModuleScanCache::new()));
    let modules = ModuleSource {
        dir: &dir,
        cache: &cache,
    };
    let req = UndoRequest {
        request_id: Uuid::new_v4(),
        change: ChangeRef {
            seq,
            change: request,
        },
        ts: 0,
    };
    let done = h
        .room
        .put_back(h.repo.as_ref(), &h.player, modules, no_assets(), req)
        .await;
    let warnings = done.expect("put back").notes;
    assert_eq!(h.get(changed).await.system, json!({ "hp": 12 }));
    let warned = |id: Uuid, kind: UndoWarningKind| {
        warnings.iter().any(|w| w.document == id && w.kind == kind)
    };
    assert!(
        warned(changed, UndoWarningKind::ChangedSince),
        "{warnings:?}"
    );
    assert!(warned(deleted, UndoWarningKind::Gone), "{warnings:?}");
}
