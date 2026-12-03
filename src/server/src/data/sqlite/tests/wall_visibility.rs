//! Walls are readable by non-GMs only while their scene's `walls_visible` is `true`: the stored
//! role floor follows the flag on create, move and flag change, inside one transaction.

use super::*;
use crate::data::command::{FieldChange, Operation, WriteOrigin};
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
