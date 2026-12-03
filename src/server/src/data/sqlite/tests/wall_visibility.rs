//! Walls are readable by non-GMs only while their scene's `walls_visible` is `true`: the stored
//! role floor follows the flag on create, move and flag change, inside one transaction.

use super::*;
use crate::data::command::{FieldChange, Operation, UnsequencedCommand, WriteOrigin};
use crate::data::document::{DocRole, WorldRole};
use crate::data::membership::PermissionContext;
use crate::data::DataError;

/// A `scene` document with `walls_visible` as given (`None` omits the key).
fn scene_with(id: u128, world: Uuid, walls_visible: Option<bool>) -> Document {
    let mut d = world_doc(id, world, serde_json::json!({}));
    d.doc_type = "scene".into();
    let mut engine = crate::data::document::tests::default_test_engine("scene").unwrap();
    if let Some(flag) = walls_visible {
        engine["wallsVisible"] = serde_json::json!(flag);
    }
    d.engine = Some(engine);
    d
}

/// A `wall` document under `scene` that asks for `default` as its role floor.
fn wall_in(id: u128, world: Uuid, scene: Uuid, default: DocRole) -> Document {
    let mut d = world_doc(id, world, serde_json::json!({}));
    d.doc_type = "wall".into();
    d.parent_id = Some(scene);
    d.permissions.default = default;
    d.engine = Some(serde_json::json!({
        "seg": { "x1": 0.0, "y1": 0.0, "x2": 100.0, "y2": 0.0 },
        "blocksMove": true,
    }));
    d
}

/// The scene flag write, as the settings editor sends it (`old` is the stored value).
fn set_flag(scene: Uuid, old: serde_json::Value, new: serde_json::Value) -> Operation {
    Operation::Update {
        doc_id: scene,
        changes: vec![FieldChange {
            remove: false,
            path: "/engine/wallsVisible".into(),
            old,
            new,
        }],
    }
}

/// A world with a GM, returning the repository, the GM context and the world id.
async fn gm_world() -> (SqliteRepository, PermissionContext, Uuid) {
    let r = repo().await;
    let gm = r
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = r.create_world_owned("W", gm, 0).await.unwrap();
    let ctx = PermissionContext {
        user_id: gm,
        world_role: WorldRole::Gm,
    };
    (r, ctx, w.id)
}

/// The stored role floor of `id`.
async fn floor(r: &SqliteRepository, id: Uuid) -> DocRole {
    r.get_document(id)
        .await
        .unwrap()
        .unwrap()
        .permissions
        .default
}

#[test]
fn wall_default_role_is_observer_only_for_an_explicit_true() {
    assert_eq!(wall_default_role(Some(true), false), DocRole::Observer);
    assert_eq!(wall_default_role(Some(false), false), DocRole::None);
    assert_eq!(wall_default_role(None, false), DocRole::None);
}

#[test]
fn wall_default_role_is_observer_for_a_door_whatever_the_flag() {
    for flag in [None, Some(false), Some(true)] {
        assert_eq!(wall_default_role(flag, true), DocRole::Observer);
    }
}

#[tokio::test]
async fn a_wall_created_in_a_scene_without_the_flag_is_forced_gm_only() {
    let (r, ctx, w) = gm_world().await;
    let scene = scene_with(1, w, None);
    let wall = wall_in(2, w, scene.id, DocRole::Observer);
    let cmd = r
        .apply_intent(
            &ctx,
            w,
            vec![
                Operation::Create { doc: scene.clone() },
                Operation::Create { doc: wall.clone() },
            ],
            1,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    assert_eq!(floor(&r, wall.id).await, DocRole::None);
    // The broadcast command carries the forced floor, so every recipient's filter sees it.
    assert!(cmd.command.ops.iter().any(|op| matches!(
        op,
        Operation::Create { doc } if doc.id == wall.id && doc.permissions.default == DocRole::None
    )));
}

#[tokio::test]
async fn a_wall_created_in_a_scene_showing_walls_is_observable() {
    let (r, ctx, w) = gm_world().await;
    let scene = scene_with(1, w, Some(true));
    let wall = wall_in(2, w, scene.id, DocRole::None);
    r.apply_intent(
        &ctx,
        w,
        vec![
            Operation::Create { doc: scene },
            Operation::Create { doc: wall.clone() },
        ],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    assert_eq!(floor(&r, wall.id).await, DocRole::Observer);
}

#[tokio::test]
async fn changing_the_flag_rewrites_every_wall_of_that_scene_only() {
    let (r, ctx, w) = gm_world().await;
    let scene = scene_with(1, w, None);
    let other = scene_with(2, w, None);
    let (a, b, c) = (
        wall_in(3, w, scene.id, DocRole::Observer),
        wall_in(4, w, scene.id, DocRole::Observer),
        wall_in(5, w, other.id, DocRole::Observer),
    );
    r.apply_intent(
        &ctx,
        w,
        vec![
            Operation::Create { doc: scene.clone() },
            Operation::Create { doc: other },
            Operation::Create { doc: a.clone() },
            Operation::Create { doc: b.clone() },
            Operation::Create { doc: c.clone() },
        ],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let on = r
        .apply_intent(
            &ctx,
            w,
            vec![set_flag(
                scene.id,
                serde_json::Value::Null,
                serde_json::json!(true),
            )],
            2,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    assert_eq!(floor(&r, a.id).await, DocRole::Observer);
    assert_eq!(floor(&r, b.id).await, DocRole::Observer);
    // The wall rewrites ride the same command as the scene write.
    assert_eq!(on.command.ops.len(), 3);

    r.apply_intent(
        &ctx,
        w,
        vec![set_flag(
            scene.id,
            serde_json::json!(true),
            serde_json::json!(false),
        )],
        3,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    assert_eq!(floor(&r, a.id).await, DocRole::None);
    assert_eq!(floor(&r, b.id).await, DocRole::None);
    // A wall of another scene is untouched by this scene's flag.
    assert_eq!(floor(&r, c.id).await, DocRole::None);
}

#[tokio::test]
async fn a_wall_created_in_the_same_batch_as_the_flag_change_takes_the_new_flag() {
    let (r, ctx, w) = gm_world().await;
    let scene = scene_with(1, w, None);
    r.apply_intent(
        &ctx,
        w,
        vec![Operation::Create { doc: scene.clone() }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let wall = wall_in(2, w, scene.id, DocRole::None);
    r.apply_intent(
        &ctx,
        w,
        vec![
            set_flag(scene.id, serde_json::Value::Null, serde_json::json!(true)),
            Operation::Create { doc: wall.clone() },
        ],
        2,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    assert_eq!(floor(&r, wall.id).await, DocRole::Observer);
}

#[tokio::test]
async fn a_failed_batch_leaves_the_flag_and_the_walls_unchanged() {
    let (r, ctx, w) = gm_world().await;
    let scene = scene_with(1, w, None);
    let wall = wall_in(2, w, scene.id, DocRole::Observer);
    r.apply_intent(
        &ctx,
        w,
        vec![
            Operation::Create { doc: scene.clone() },
            Operation::Create { doc: wall.clone() },
        ],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    // The second op conflicts (wrong pre-image), so the whole batch rolls back: neither the
    // flag nor the wall rewrite is committed.
    let res = r
        .apply_intent(
            &ctx,
            w,
            vec![
                set_flag(scene.id, serde_json::Value::Null, serde_json::json!(true)),
                set_flag(
                    scene.id,
                    serde_json::json!("stale"),
                    serde_json::json!(true),
                ),
            ],
            2,
            WriteOrigin::Client,
        )
        .await;
    assert!(matches!(res, Err(DataError::Conflict(_))));
    assert_eq!(floor(&r, wall.id).await, DocRole::None);
    let stored = r.get_document(scene.id).await.unwrap().unwrap();
    assert_ne!(stored.engine.unwrap()["wallsVisible"].as_bool(), Some(true));
}

#[tokio::test]
async fn moving_a_wall_into_a_scene_adopts_that_scenes_floor() {
    let (r, ctx, w) = gm_world().await;
    let shown = scene_with(1, w, Some(true));
    let hidden = scene_with(2, w, None);
    let wall = wall_in(3, w, shown.id, DocRole::None);
    r.apply_intent(
        &ctx,
        w,
        vec![
            Operation::Create { doc: shown.clone() },
            Operation::Create {
                doc: hidden.clone(),
            },
            Operation::Create { doc: wall.clone() },
        ],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    assert_eq!(floor(&r, wall.id).await, DocRole::Observer);
    r.apply_intent(
        &ctx,
        w,
        vec![Operation::Move {
            doc_id: wall.id,
            parent_id: Some(hidden.id),
            old_parent_id: Some(shown.id),
        }],
        2,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    assert_eq!(floor(&r, wall.id).await, DocRole::None);
}

/// A wall under `scene` whose `engine.door` is `door`, asking for a GM-only floor.
fn door_in(id: u128, world: Uuid, scene: Uuid, door: &str) -> Document {
    let mut d = wall_in(id, world, scene, DocRole::None);
    d.engine.as_mut().unwrap()["door"] = serde_json::json!(door);
    d
}

/// The write that sets `engine.door` on a wall (`old` is the stored value).
fn set_door(wall: Uuid, old: serde_json::Value, new: serde_json::Value) -> Operation {
    Operation::Update {
        doc_id: wall,
        changes: vec![FieldChange {
            remove: false,
            path: "/engine/door".into(),
            old,
            new,
        }],
    }
}

#[tokio::test]
async fn a_door_created_in_a_hidden_scene_is_observable_and_a_plain_wall_is_not() {
    let (r, ctx, w) = gm_world().await;
    let scene = scene_with(1, w, None);
    let door = door_in(2, w, scene.id, "closed");
    let plain = wall_in(3, w, scene.id, DocRole::Observer);
    r.apply_intent(
        &ctx,
        w,
        vec![
            Operation::Create { doc: scene },
            Operation::Create { doc: door.clone() },
            Operation::Create { doc: plain.clone() },
        ],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    assert_eq!(floor(&r, door.id).await, DocRole::Observer);
    assert_eq!(floor(&r, plain.id).await, DocRole::None);
}

#[tokio::test]
async fn a_flag_flip_leaves_door_walls_observable() {
    let (r, ctx, w) = gm_world().await;
    let scene = scene_with(1, w, Some(true));
    let door = door_in(2, w, scene.id, "locked");
    let plain = wall_in(3, w, scene.id, DocRole::Observer);
    r.apply_intent(
        &ctx,
        w,
        vec![
            Operation::Create { doc: scene.clone() },
            Operation::Create { doc: door.clone() },
            Operation::Create { doc: plain.clone() },
        ],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let off = r
        .apply_intent(
            &ctx,
            w,
            vec![set_flag(
                scene.id,
                serde_json::json!(true),
                serde_json::json!(false),
            )],
            2,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    assert_eq!(floor(&r, door.id).await, DocRole::Observer);
    assert_eq!(floor(&r, plain.id).await, DocRole::None);
    // Only the plain wall's rewrite rides along with the scene write.
    assert_eq!(off.command.ops.len(), 2);
}

#[tokio::test]
async fn setting_and_clearing_a_door_moves_a_wall_between_the_two_cases() {
    let (r, ctx, w) = gm_world().await;
    let scene = scene_with(1, w, None);
    let wall = wall_in(2, w, scene.id, DocRole::None);
    r.apply_intent(
        &ctx,
        w,
        vec![
            Operation::Create { doc: scene },
            Operation::Create { doc: wall.clone() },
        ],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    assert_eq!(floor(&r, wall.id).await, DocRole::None);

    let on = r
        .apply_intent(
            &ctx,
            w,
            vec![set_door(
                wall.id,
                serde_json::Value::Null,
                serde_json::json!("closed"),
            )],
            2,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    assert_eq!(floor(&r, wall.id).await, DocRole::Observer);
    // The floor rewrite rides the same command as the door edit.
    assert_eq!(on.command.ops.len(), 2);

    // A door changing state is still a door: no floor rewrite.
    let toggled = r
        .apply_intent(
            &ctx,
            w,
            vec![set_door(
                wall.id,
                serde_json::json!("closed"),
                serde_json::json!("open"),
            )],
            3,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    assert_eq!(toggled.command.ops.len(), 1);
    assert_eq!(floor(&r, wall.id).await, DocRole::Observer);

    r.apply_intent(
        &ctx,
        w,
        vec![Operation::Update {
            doc_id: wall.id,
            changes: vec![FieldChange {
                remove: true,
                path: "/engine/door".into(),
                old: serde_json::json!("open"),
                new: serde_json::Value::Null,
            }],
        }],
        4,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    assert_eq!(floor(&r, wall.id).await, DocRole::None);
}

#[tokio::test]
async fn a_door_set_in_a_scene_showing_walls_changes_nothing() {
    let (r, ctx, w) = gm_world().await;
    let scene = scene_with(1, w, Some(true));
    let wall = wall_in(2, w, scene.id, DocRole::None);
    r.apply_intent(
        &ctx,
        w,
        vec![
            Operation::Create { doc: scene },
            Operation::Create { doc: wall.clone() },
        ],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let cmd = r
        .apply_intent(
            &ctx,
            w,
            vec![set_door(
                wall.id,
                serde_json::Value::Null,
                serde_json::json!("closed"),
            )],
            2,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    assert_eq!(cmd.command.ops.len(), 1);
    assert_eq!(floor(&r, wall.id).await, DocRole::Observer);
}

#[tokio::test]
async fn a_failed_batch_leaves_a_door_edit_and_the_floor_unchanged() {
    let (r, ctx, w) = gm_world().await;
    let scene = scene_with(1, w, None);
    let wall = wall_in(2, w, scene.id, DocRole::None);
    r.apply_intent(
        &ctx,
        w,
        vec![
            Operation::Create { doc: scene },
            Operation::Create { doc: wall.clone() },
        ],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let res = r
        .apply_intent(
            &ctx,
            w,
            vec![
                set_door(
                    wall.id,
                    serde_json::Value::Null,
                    serde_json::json!("closed"),
                ),
                set_door(
                    wall.id,
                    serde_json::json!("stale"),
                    serde_json::json!("open"),
                ),
            ],
            2,
            WriteOrigin::Client,
        )
        .await;
    assert!(matches!(res, Err(DataError::Conflict(_))));
    assert_eq!(floor(&r, wall.id).await, DocRole::None);
    let stored = r.get_document(wall.id).await.unwrap().unwrap();
    assert!(stored
        .engine
        .unwrap()
        .get("door")
        .is_none_or(|d| d.is_null()));
}

#[tokio::test]
async fn a_door_wall_moved_into_a_hidden_scene_stays_observable() {
    let (r, ctx, w) = gm_world().await;
    let shown = scene_with(1, w, Some(true));
    let hidden = scene_with(2, w, None);
    let door = door_in(3, w, shown.id, "closed");
    let plain = wall_in(4, w, shown.id, DocRole::None);
    r.apply_intent(
        &ctx,
        w,
        vec![
            Operation::Create { doc: shown.clone() },
            Operation::Create {
                doc: hidden.clone(),
            },
            Operation::Create { doc: door.clone() },
            Operation::Create { doc: plain.clone() },
        ],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let moves = [door.id, plain.id]
        .into_iter()
        .map(|id| Operation::Move {
            doc_id: id,
            parent_id: Some(hidden.id),
            old_parent_id: Some(shown.id),
        })
        .collect();
    r.apply_intent(&ctx, w, moves, 2, WriteOrigin::Client)
        .await
        .unwrap();
    assert_eq!(floor(&r, door.id).await, DocRole::Observer);
    assert_eq!(floor(&r, plain.id).await, DocRole::None);
}

#[tokio::test]
async fn a_player_door_toggle_appends_no_floor_rewrite() {
    let (r, ctx, w) = gm_world().await;
    let scene = scene_with(1, w, None);
    let door = door_in(2, w, scene.id, "closed");
    r.apply_intent(
        &ctx,
        w,
        vec![
            Operation::Create { doc: scene },
            Operation::Create { doc: door.clone() },
        ],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let cmd = r
        .apply_intent(
            &ctx,
            w,
            vec![set_door(
                door.id,
                serde_json::json!("closed"),
                serde_json::json!("open"),
            )],
            2,
            WriteOrigin::DoorToggle,
        )
        .await
        .unwrap();
    assert_eq!(cmd.command.ops.len(), 1);
    assert_eq!(floor(&r, door.id).await, DocRole::Observer);
}

/// Every stored document row as (id, json), ordered by id.
async fn stored_rows(r: &SqliteRepository) -> Vec<(String, String)> {
    sqlx::query_as("SELECT id, json FROM documents ORDER BY id")
        .fetch_all(r.pool())
        .await
        .unwrap()
}

/// Seeds a world whose walls violate the rule, straight into storage (no ingress gate), and
/// returns the world id with the ids of: the plain wall of a hidden scene stored readable, the
/// door of a hidden scene stored GM-only, the plain wall of a showing scene stored GM-only, the
/// plain wall of a showing scene stored readable (already correct) and a plain wall with no
/// scene stored readable.
async fn seed_violating_world(r: &SqliteRepository) -> (Uuid, [Uuid; 5]) {
    let gm = r
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = r.create_world_owned("W", gm, 0).await.unwrap().id;
    let hidden = scene_with(1, w, None);
    let shown = scene_with(2, w, Some(true));
    let hidden_plain = wall_in(3, w, hidden.id, DocRole::Observer);
    let hidden_door = door_in(4, w, hidden.id, "closed");
    let shown_plain = wall_in(5, w, shown.id, DocRole::None);
    let shown_ok = wall_in(6, w, shown.id, DocRole::Observer);
    let mut orphan = wall_in(7, w, hidden.id, DocRole::Observer);
    orphan.parent_id = None;
    for doc in [
        &hidden,
        &shown,
        &hidden_plain,
        &hidden_door,
        &shown_plain,
        &shown_ok,
        &orphan,
    ] {
        r.seed_document_unvalidated(doc).await.unwrap();
    }
    (
        w,
        [
            hidden_plain.id,
            hidden_door.id,
            shown_plain.id,
            shown_ok.id,
            orphan.id,
        ],
    )
}

/// The floors the rule gives the walls of `seed_violating_world`, in the same order.
const SEEDED_RULE_FLOORS: [DocRole; 5] = [
    DocRole::None,
    DocRole::Observer,
    DocRole::Observer,
    DocRole::Observer,
    DocRole::None,
];

#[tokio::test]
async fn startup_applies_the_rule_to_walls_stored_before_it_and_a_second_start_changes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let url = format!(
        "sqlite://{}?mode=rwc",
        dir.path().join("walls.db").to_string_lossy()
    );
    let ids;
    {
        let r = SqliteRepository::connect(&url).await.unwrap();
        let (_, seeded) = seed_violating_world(&r).await;
        ids = seeded;
        // The stored world violates the rule until the next start.
        assert_eq!(floor(&r, ids[0]).await, DocRole::Observer);
        assert_eq!(floor(&r, ids[1]).await, DocRole::None);
        r.pool().close().await;
    }
    let after_first = {
        let r = SqliteRepository::connect(&url).await.unwrap();
        for (id, want) in ids.iter().zip(SEEDED_RULE_FLOORS) {
            assert_eq!(floor(&r, *id).await, want);
        }
        let rows = stored_rows(&r).await;
        r.pool().close().await;
        rows
    };
    let r = SqliteRepository::connect(&url).await.unwrap();
    assert_eq!(stored_rows(&r).await, after_first);
}

#[tokio::test]
async fn startup_realignment_is_all_or_nothing() {
    let r = repo().await;
    let (_, ids) = seed_violating_world(&r).await;
    // A wall row that cannot be read as a document aborts the pass; no earlier rewrite stays.
    sqlx::query(
        "INSERT INTO documents (id, scope_kind, doc_type, schema_version, seq, created_seq, json, \
         created_at, updated_at) VALUES (?, 'world', 'wall', 1, 0, 0, '{}', 0, 0)",
    )
    .bind(Uuid::from_u128(99).to_string())
    .execute(r.pool())
    .await
    .unwrap();
    let before = stored_rows(&r).await;
    let mut tx = r.pool().begin().await.unwrap();
    assert!(SqliteRepository::realign_stored_walls(&mut tx, None)
        .await
        .is_err());
    drop(tx);
    assert_eq!(stored_rows(&r).await, before);
    assert_eq!(floor(&r, ids[0]).await, DocRole::Observer);
}

#[tokio::test]
async fn an_imported_world_has_the_rule_applied_to_its_walls() {
    let src = repo().await;
    let (w, ids) = seed_violating_world(&src).await;
    let export = src.export_world_rows(w).await.unwrap();
    let target = repo().await;
    let import_data = crate::data::world_bundle::WorldImportData {
        manifest: export.manifest.clone(),
        documents: export.documents.clone(),
        events: export.events.clone(),
        members: export.members.clone(),
        invites: export.invites.clone(),
        assets: export.assets.clone(),
        fog: export.fog.clone(),
        settings: export.settings.clone(),
        staged_assets: Vec::new(),
        staged_siblings: vec![],
    };
    target
        .import_world(import_data, &test_trash())
        .await
        .unwrap();
    for (id, want) in ids.iter().zip(SEEDED_RULE_FLOORS) {
        assert_eq!(floor(&target, *id).await, want);
    }
}

/// A trash that removes outright: these tests never inspect trashed files.
fn test_trash() -> crate::trash::Trash {
    crate::trash::Trash::new(
        std::env::temp_dir().join("shadowcat-test-trash"),
        crate::trash::TrashRetention::Disabled,
    )
}

/// A command of `ops` by `author`.
fn command(world: Uuid, author: Uuid, ops: Vec<Operation>) -> UnsequencedCommand {
    UnsequencedCommand {
        world_id: world,
        author,
        ts: 1,
        ops,
    }
}

#[tokio::test]
async fn the_replay_path_applies_the_rule_on_create_update_and_move() {
    let (r, ctx, w) = gm_world().await;
    let hidden = scene_with(1, w, None);
    let shown = scene_with(2, w, Some(true));
    let created = wall_in(3, w, hidden.id, DocRole::Observer);
    let by_update = wall_in(4, w, hidden.id, DocRole::None);
    let by_move = wall_in(5, w, shown.id, DocRole::None);
    let door = door_in(6, w, hidden.id, "closed");
    r.apply_command(command(
        w,
        ctx.user_id,
        vec![
            Operation::Create {
                doc: hidden.clone(),
            },
            Operation::Create { doc: shown.clone() },
            Operation::Create {
                doc: created.clone(),
            },
            Operation::Create {
                doc: by_update.clone(),
            },
            Operation::Create {
                doc: by_move.clone(),
            },
            Operation::Create { doc: door.clone() },
        ],
    ))
    .await
    .unwrap();
    // Create: a readable wall in a hidden scene is stored GM-only; a door stays readable.
    assert_eq!(floor(&r, created.id).await, DocRole::None);
    assert_eq!(floor(&r, by_move.id).await, DocRole::Observer);
    assert_eq!(floor(&r, door.id).await, DocRole::Observer);

    // Update: a replayed write of the floor does not take effect.
    let cmd = r
        .apply_command(command(
            w,
            ctx.user_id,
            vec![Operation::Update {
                doc_id: by_update.id,
                changes: vec![FieldChange {
                    remove: false,
                    path: "/permissions/default".into(),
                    old: serde_json::to_value(DocRole::None).unwrap(),
                    new: serde_json::json!("observer"),
                }],
            }],
        ))
        .await
        .unwrap();
    assert_eq!(floor(&r, by_update.id).await, DocRole::None);
    // The replayed write itself carries the rule's value: no second change.
    assert_eq!(cmd.command.ops.len(), 1);

    // Move: a readable wall moved into a hidden scene is rewritten.
    r.apply_command(command(
        w,
        ctx.user_id,
        vec![Operation::Move {
            doc_id: by_move.id,
            parent_id: Some(hidden.id),
            old_parent_id: Some(shown.id),
        }],
    ))
    .await
    .unwrap();
    assert_eq!(floor(&r, by_move.id).await, DocRole::None);

    // A flag change replayed through the same path rewrites the scene's walls.
    r.apply_command(command(
        w,
        ctx.user_id,
        vec![set_flag(
            hidden.id,
            serde_json::Value::Null,
            serde_json::json!(true),
        )],
    ))
    .await
    .unwrap();
    assert_eq!(floor(&r, created.id).await, DocRole::Observer);
    assert_eq!(floor(&r, by_move.id).await, DocRole::Observer);
}

#[tokio::test]
async fn a_gm_edit_of_a_hidden_plain_walls_floor_does_not_take_effect() {
    let (r, ctx, w) = gm_world().await;
    let scene = scene_with(1, w, None);
    let wall = wall_in(2, w, scene.id, DocRole::None);
    r.apply_intent(
        &ctx,
        w,
        vec![
            Operation::Create { doc: scene },
            Operation::Create { doc: wall.clone() },
        ],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let cmd = r
        .apply_intent(
            &ctx,
            w,
            vec![Operation::Update {
                doc_id: wall.id,
                changes: vec![FieldChange {
                    remove: false,
                    path: "/permissions/default".into(),
                    old: serde_json::to_value(DocRole::None).unwrap(),
                    new: serde_json::to_value(DocRole::Observer).unwrap(),
                }],
            }],
            2,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    assert_eq!(floor(&r, wall.id).await, DocRole::None);
    // The GM gets the command back with their own change carrying the rule's value: one
    // change, whose `new` is the GM-only floor, so the write succeeds and changes nothing.
    assert_eq!(cmd.command.ops.len(), 1);
    assert!(matches!(
        &cmd.command.ops[0],
        Operation::Update { changes, .. }
            if changes[0].new == serde_json::to_value(DocRole::None).unwrap()
    ));

    // The whole permissions object.
    let mut readable = wall.permissions.clone();
    readable.default = DocRole::Observer;
    r.apply_intent(
        &ctx,
        w,
        vec![Operation::Update {
            doc_id: wall.id,
            changes: vec![FieldChange {
                remove: false,
                path: "/permissions".into(),
                old: serde_json::to_value(&wall.permissions).unwrap(),
                new: serde_json::to_value(&readable).unwrap(),
            }],
        }],
        3,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    assert_eq!(floor(&r, wall.id).await, DocRole::None);
}

#[tokio::test]
async fn a_gm_edit_of_a_door_walls_floor_cannot_hide_it() {
    let (r, ctx, w) = gm_world().await;
    let scene = scene_with(1, w, None);
    let door = door_in(2, w, scene.id, "closed");
    r.apply_intent(
        &ctx,
        w,
        vec![
            Operation::Create { doc: scene },
            Operation::Create { doc: door.clone() },
        ],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    r.apply_intent(
        &ctx,
        w,
        vec![Operation::Update {
            doc_id: door.id,
            changes: vec![FieldChange {
                remove: false,
                path: "/permissions/default".into(),
                old: serde_json::json!("observer"),
                new: serde_json::json!("none"),
            }],
        }],
        2,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    assert_eq!(floor(&r, door.id).await, DocRole::Observer);
}
