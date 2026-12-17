//! A non-GM connection receives wall documents only while the scene's `walls_visible` is `true`:
//! never in a replay, a live broadcast or a snapshot while it is off, and the add/remove
//! transitions arrive when the flag flips. Server-side sight, light, sound and movement read the
//! wall documents directly and are the same in every state.

use super::*;
use crate::data::command::{FieldChange, Operation};
use crate::data::document::{DocRole, WorldCapDefaults, WorldRole};
use crate::data::membership::PermissionContext;
use crate::data::sqlite::SqliteRepository;

/// A repository with a GM, a player, one world and one scene with no `walls_visible` key; the
/// scene is already stored at seq 1.
async fn wall_world() -> (
    SqliteRepository,
    Uuid,
    PermissionContext,
    PermissionContext,
    Uuid,
) {
    let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    let gm = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let player = repo
        .create_user("pl", None, ServerRole::User, 0)
        .await
        .unwrap();
    let w = repo.create_world_owned("W", gm, 0).await.unwrap();
    repo.add_member(w.id, player, WorldRole::Player)
        .await
        .unwrap();
    let gm_ctx = PermissionContext {
        user_id: gm,
        world_role: WorldRole::Gm,
    };
    let player_ctx = PermissionContext {
        user_id: player,
        world_role: WorldRole::Player,
    };
    let mut scene = crate::data::document::tests::world_scoped_doc(w.id, Uuid::new_v4(), "scene");
    scene.permissions.default = DocRole::Observer;
    scene.engine = crate::data::document::tests::default_test_engine("scene");
    let scene_id = scene.id;
    repo.apply_intent(
        &gm_ctx,
        w.id,
        vec![Operation::Create { doc: scene }],
        0,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    (repo, w.id, gm_ctx, player_ctx, scene_id)
}

/// A wall under `scene` that asks for an observable role floor.
fn wall_under(world: Uuid, scene: Uuid, x: f64) -> crate::data::document::Document {
    let mut wall = crate::data::document::tests::world_scoped_doc(world, Uuid::new_v4(), "wall");
    wall.parent_id = Some(scene);
    wall.permissions.default = DocRole::Observer;
    wall.engine = Some(json!({
        "seg": { "x1": x, "y1": 0.0, "x2": x, "y2": 100.0 },
        "blocksSight": true, "blocksLight": true, "blocksMove": true,
    }));
    wall
}

/// The scene flag write (`old` is the stored value).
fn flag_write(scene: Uuid, old: serde_json::Value, new: serde_json::Value) -> Operation {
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

/// What a recipient is sent for resync frames from `from_seq`: for each `event` frame, the
/// `(seq, op kind, document id)` of every document-carrying op that survived the per-recipient
/// filter.
async fn delivered(
    repo: &SqliteRepository,
    world: Uuid,
    ctx: &PermissionContext,
    from_seq: i64,
) -> Vec<(i64, String, String)> {
    let reg = crate::ws::room::RoomRegistry::new();
    let room = reg.get_or_create(repo, world).await.unwrap().unwrap();
    let frames = room.resync_range(repo, from_seq).await.unwrap();
    let defaults = WorldCapDefaults::default();
    let mut sink = CollectingSink(Vec::new());
    for f in &frames {
        send_room_event(&mut sink, repo, &room, ctx, &defaults, f)
            .await
            .unwrap();
    }
    let mut out = Vec::new();
    for msg in &sink.0 {
        let Message::Text(text) = msg else { continue };
        let v: serde_json::Value = serde_json::from_str(text.as_str()).unwrap();
        if v["type"] != "event" {
            continue;
        }
        let seq = v["command"]["seq"].as_i64().unwrap();
        for op in v["command"]["ops"].as_array().unwrap() {
            let kind = op["op"].as_str().unwrap().to_string();
            let id = op["doc"]["id"]
                .as_str()
                .or_else(|| op["doc_id"].as_str())
                .unwrap_or_default()
                .to_string();
            out.push((seq, kind, id));
        }
    }
    out
}

#[tokio::test]
async fn a_player_is_sent_no_wall_while_the_flag_is_off_and_the_gm_is() {
    let (repo, world, gm, player, scene) = wall_world().await;
    let wall = wall_under(world, scene, 50.0);
    repo.apply_intent(
        &gm,
        world,
        vec![Operation::Create { doc: wall.clone() }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let wall_id = wall.id.to_string();
    let for_player = delivered(&repo, world, &player, 0).await;
    assert!(
        for_player.iter().all(|(_, _, id)| *id != wall_id),
        "a wall in a scene with the flag off must not reach a player: {for_player:?}"
    );
    // The scene itself still reaches the player: the filter is per document, not per command.
    assert!(for_player
        .iter()
        .any(|(_, k, id)| k == "create" && *id == scene.to_string()));
    let for_gm = delivered(&repo, world, &gm, 0).await;
    assert!(for_gm
        .iter()
        .any(|(_, k, id)| k == "create" && *id == wall_id));
}

#[tokio::test]
async fn turning_the_flag_on_sends_the_player_the_walls_and_turning_it_off_removes_them() {
    let (repo, world, gm, player, scene) = wall_world().await;
    let (a, b) = (
        wall_under(world, scene, 10.0),
        wall_under(world, scene, 20.0),
    );
    repo.apply_intent(
        &gm,
        world,
        vec![
            Operation::Create { doc: a.clone() },
            Operation::Create { doc: b.clone() },
        ],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let on = repo
        .apply_intent(
            &gm,
            world,
            vec![flag_write(scene, serde_json::Value::Null, json!(true))],
            2,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    // Replay judges each op against the commit-time AND the current document state, so the add
    // is delivered while the walls are still readable.
    let after_on = delivered(&repo, world, &player, 0).await;
    for wall in [&a, &b] {
        let id = wall.id.to_string();
        let creates: Vec<i64> = after_on
            .iter()
            .filter(|(_, k, i)| k == "create" && *i == id)
            .map(|(s, _, _)| *s)
            .collect();
        assert_eq!(
            creates,
            vec![on.command.seq],
            "one add, at the flag-on command"
        );
    }
    let off = repo
        .apply_intent(
            &gm,
            world,
            vec![flag_write(scene, json!(true), json!(false))],
            3,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    let after_off = delivered(&repo, world, &player, on.command.seq).await;
    for wall in [&a, &b] {
        let id = wall.id.to_string();
        assert!(
            after_off
                .iter()
                .any(|(s, k, i)| *s == off.command.seq && k == "delete" && *i == id),
            "the removal arrives at the flag-off command: {after_off:?}"
        );
    }
}

/// The sight, light, sound, per-requester routing and authoritative routing wall sets.
type WallSets = (
    Vec<crate::scene::elevation::WallEntry>,
    Vec<crate::scene::elevation::WallEntry>,
    Vec<crate::scene::elevation::WallEntry>,
    Vec<crate::scene::elevation::WallEntry>,
    Vec<crate::scene::elevation::WallEntry>,
);

/// Every server-side wall set a scene computation reads, from the stored documents.
async fn wall_sets(repo: &SqliteRepository, world: Uuid, scene: Uuid, viewer: Uuid) -> WallSets {
    let ecs =
        crate::scene::SceneEcs::from_documents(repo.query_scene_entities(world).await.unwrap(), 0);
    (
        ecs.sight_wall_entries(scene),
        ecs.light_wall_entries(scene),
        ecs.sound_wall_entries(scene),
        ecs.move_wall_entries(scene, Some(viewer)),
        ecs.move_wall_entries(scene, None),
    )
}

#[tokio::test]
async fn sight_light_sound_and_movement_walls_are_the_same_in_every_state() {
    let (repo, world, gm, player, scene) = wall_world().await;
    let wall = wall_under(world, scene, 50.0);
    repo.apply_intent(
        &gm,
        world,
        vec![Operation::Create { doc: wall }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let absent = wall_sets(&repo, world, scene, player.user_id).await;
    repo.apply_intent(
        &gm,
        world,
        vec![flag_write(scene, serde_json::Value::Null, json!(true))],
        2,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let on = wall_sets(&repo, world, scene, player.user_id).await;
    repo.apply_intent(
        &gm,
        world,
        vec![flag_write(scene, json!(true), json!(false))],
        3,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let off = wall_sets(&repo, world, scene, player.user_id).await;
    assert_eq!(absent.0.len(), 1, "control: the wall is in the sight set");
    assert_eq!(
        absent.3.len(),
        1,
        "control: the wall is in the player's routing set"
    );
    assert_eq!(absent, on);
    assert_eq!(absent, off);
}

/// A wall under `scene` that carries `door` and asks for a GM-only role floor.
fn door_under(world: Uuid, scene: Uuid, x: f64, door: &str) -> crate::data::document::Document {
    let mut wall = wall_under(world, scene, x);
    wall.permissions.default = DocRole::None;
    wall.engine.as_mut().unwrap()["door"] = json!(door);
    wall
}

/// The write that sets or clears a wall's `engine.door`.
fn door_write(
    wall: Uuid,
    remove: bool,
    old: serde_json::Value,
    new: serde_json::Value,
) -> Operation {
    Operation::Update {
        doc_id: wall,
        changes: vec![FieldChange {
            remove,
            path: "/engine/door".into(),
            old,
            new,
        }],
    }
}

#[tokio::test]
async fn a_player_is_sent_the_door_walls_but_not_the_plain_walls_of_a_hidden_scene() {
    let (repo, world, gm, player, scene) = wall_world().await;
    let (plain, door) = (
        wall_under(world, scene, 10.0),
        door_under(world, scene, 20.0, "closed"),
    );
    repo.apply_intent(
        &gm,
        world,
        vec![
            Operation::Create { doc: plain.clone() },
            Operation::Create { doc: door.clone() },
        ],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let for_player = delivered(&repo, world, &player, 0).await;
    assert!(for_player
        .iter()
        .any(|(_, k, id)| k == "create" && *id == door.id.to_string()));
    assert!(for_player
        .iter()
        .all(|(_, _, id)| *id != plain.id.to_string()));
    let for_gm = delivered(&repo, world, &gm, 0).await;
    for wall in [&plain, &door] {
        assert!(for_gm
            .iter()
            .any(|(_, k, id)| k == "create" && *id == wall.id.to_string()));
    }
}

#[tokio::test]
async fn setting_a_door_sends_the_player_the_wall_and_clearing_it_removes_it() {
    let (repo, world, gm, player, scene) = wall_world().await;
    let wall = wall_under(world, scene, 10.0);
    repo.apply_intent(
        &gm,
        world,
        vec![Operation::Create { doc: wall.clone() }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let id = wall.id.to_string();
    let set = repo
        .apply_intent(
            &gm,
            world,
            vec![door_write(
                wall.id,
                false,
                serde_json::Value::Null,
                json!("closed"),
            )],
            2,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    let after_set = delivered(&repo, world, &player, 0).await;
    assert!(
        after_set
            .iter()
            .any(|(s, k, i)| *s == set.command.seq && k == "create" && *i == id),
        "the door edit adds the wall to the player: {after_set:?}"
    );
    let clear = repo
        .apply_intent(
            &gm,
            world,
            vec![door_write(
                wall.id,
                true,
                json!("closed"),
                serde_json::Value::Null,
            )],
            3,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    let after_clear = delivered(&repo, world, &player, set.command.seq).await;
    assert!(
        after_clear
            .iter()
            .any(|(s, k, i)| *s == clear.command.seq && k == "delete" && *i == id),
        "clearing the door removes the wall from the player: {after_clear:?}"
    );
}

#[tokio::test]
async fn a_player_opens_a_door_on_a_hidden_scene_and_is_sent_the_door_wall_and_the_change() {
    let (repo, room, _gm, player, scene_id, wall_id) =
        super::door_toggle::door_room("closed").await;
    let world = room.world_id;
    let before = delivered(&repo, world, &player, 0).await;
    assert!(
        before
            .iter()
            .any(|(_, k, id)| k == "create" && *id == wall_id.to_string()),
        "control: the door wall is in the player's replay while the scene hides walls: {before:?}"
    );
    let reply = handle_toggle_door(
        &room,
        repo.as_ref(),
        &player,
        super::door_toggle::door_req(
            crate::test_ids::test_uuid(0xD2F0),
            scene_id,
            wall_id,
            crate::data::engine::DoorState::Open,
        ),
    )
    .await;
    assert!(reply.is_none(), "the toggle succeeds: {reply:?}");
    let after = delivered(&repo, world, &player, 0).await;
    assert!(
        after
            .iter()
            .any(|(_, k, id)| k == "update" && *id == wall_id.to_string()),
        "the door change reaches the player: {after:?}"
    );
}

#[tokio::test]
async fn timed_a_world_stored_before_the_rule_sends_a_player_only_the_allowed_walls_after_startup()
{
    let dir = tempfile::tempdir().unwrap();
    let url = format!(
        "sqlite://{}?mode=rwc",
        dir.path().join("walls.db").to_string_lossy()
    );
    let (gm, player, plain, door);
    {
        let repo = SqliteRepository::connect(&url).await.unwrap();
        let gm_id = repo
            .create_user("gm", None, ServerRole::User, 0)
            .await
            .unwrap();
        let player_id = repo
            .create_user("pl", None, ServerRole::User, 0)
            .await
            .unwrap();
        let w = repo.create_world_owned("W", gm_id, 0).await.unwrap();
        repo.add_member(w.id, player_id, WorldRole::Player)
            .await
            .unwrap();
        gm = PermissionContext {
            user_id: gm_id,
            world_role: WorldRole::Gm,
        };
        player = PermissionContext {
            user_id: player_id,
            world_role: WorldRole::Player,
        };
        let mut scene =
            crate::data::document::tests::world_scoped_doc(w.id, Uuid::new_v4(), "scene");
        scene.permissions.default = DocRole::Observer;
        let mut engine = crate::data::document::tests::default_test_engine("scene").unwrap();
        engine["wallsVisible"] = json!(true);
        scene.engine = Some(engine);
        let plain_wall = wall_under(w.id, scene.id, 50.0);
        let door_wall = door_under(w.id, scene.id, 80.0, "closed");
        plain = plain_wall.id;
        door = door_wall.id;
        repo.apply_intent(
            &gm,
            w.id,
            vec![
                Operation::Create { doc: scene.clone() },
                Operation::Create { doc: plain_wall },
                Operation::Create { doc: door_wall },
            ],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
        // The state a build without the rule leaves behind: the scene hides its walls while
        // every wall is still stored readable.
        sqlx::query("UPDATE documents SET json = json_set(json, '$.engine.wallsVisible', json('false')) WHERE id = ?")
            .bind(scene.id.to_string())
            .execute(repo.pool())
            .await
            .unwrap();
        assert_eq!(
            repo.get_document(plain)
                .await
                .unwrap()
                .unwrap()
                .permissions
                .default,
            DocRole::Observer
        );
        repo.pool().close().await;
    }

    let repo = SqliteRepository::connect(&url).await.unwrap();
    // The snapshot path decides per stored document: the player may read the door wall and not
    // the plain wall; the GM reads both.
    let defaults = WorldCapDefaults::default();
    let can_read = |ctx: &PermissionContext, doc: &crate::data::document::Document| {
        crate::data::permission::resolve_access_world(
            ctx.user_id,
            ctx.world_role,
            doc,
            &defaults.grants_for(&doc.doc_type),
            None,
        )
        .has(crate::data::permission::cap::READ)
    };
    let plain_doc = repo.get_document(plain).await.unwrap().unwrap();
    let door_doc = repo.get_document(door).await.unwrap().unwrap();
    assert!(!can_read(&player, &plain_doc));
    assert!(can_read(&player, &door_doc));
    assert!(can_read(&gm, &plain_doc));
    // The stored floor is what the snapshot and every live broadcast decide from.
    assert_eq!(
        repo.get_document(plain)
            .await
            .unwrap()
            .unwrap()
            .permissions
            .default,
        DocRole::None
    );
    assert_eq!(
        repo.get_document(door)
            .await
            .unwrap()
            .unwrap()
            .permissions
            .default,
        DocRole::Observer
    );
}

/// A world on disk whose log holds the Create of a plain wall and of a door wall while their
/// scene shows walls, then a stored scene flag of `false` (the state a build without the rule
/// leaves), reopened so startup realignment makes the plain wall GM-only without logging a
/// command. Returns the reopened repository with the world, both contexts, the plain wall's
/// id and the door wall's id.
async fn restarted_world_with_logged_plain_wall() -> (
    tempfile::TempDir,
    SqliteRepository,
    Uuid,
    PermissionContext,
    PermissionContext,
    Uuid,
    Uuid,
) {
    let dir = tempfile::tempdir().unwrap();
    let url = format!(
        "sqlite://{}?mode=rwc",
        dir.path().join("walls.db").to_string_lossy()
    );
    let (world, gm, player, plain, door);
    {
        let repo = SqliteRepository::connect(&url).await.unwrap();
        let gm_id = repo
            .create_user("gm", None, ServerRole::User, 0)
            .await
            .unwrap();
        let player_id = repo
            .create_user("pl", None, ServerRole::User, 0)
            .await
            .unwrap();
        let w = repo.create_world_owned("W", gm_id, 0).await.unwrap();
        repo.add_member(w.id, player_id, WorldRole::Player)
            .await
            .unwrap();
        world = w.id;
        gm = PermissionContext {
            user_id: gm_id,
            world_role: WorldRole::Gm,
        };
        player = PermissionContext {
            user_id: player_id,
            world_role: WorldRole::Player,
        };
        let mut scene =
            crate::data::document::tests::world_scoped_doc(w.id, Uuid::new_v4(), "scene");
        scene.permissions.default = DocRole::Observer;
        let mut engine = crate::data::document::tests::default_test_engine("scene").unwrap();
        engine["wallsVisible"] = json!(true);
        scene.engine = Some(engine);
        let plain_wall = wall_under(w.id, scene.id, 50.0);
        let door_wall = door_under(w.id, scene.id, 80.0, "closed");
        plain = plain_wall.id;
        door = door_wall.id;
        repo.apply_intent(
            &gm,
            w.id,
            vec![
                Operation::Create { doc: scene.clone() },
                Operation::Create { doc: plain_wall },
                Operation::Create { doc: door_wall },
            ],
            0,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
        sqlx::query("UPDATE documents SET json = json_set(json, '$.engine.wallsVisible', json('false')) WHERE id = ?")
            .bind(scene.id.to_string())
            .execute(repo.pool())
            .await
            .unwrap();
        repo.pool().close().await;
    }
    let repo = SqliteRepository::connect(&url).await.unwrap();
    (dir, repo, world, gm, player, plain, door)
}

#[tokio::test]
async fn timed_a_resync_after_startup_realignment_sends_a_player_no_logged_plain_wall() {
    let (_dir, repo, world, gm, player, plain, door) =
        restarted_world_with_logged_plain_wall().await;
    let for_player = delivered(&repo, world, &player, 0).await;
    assert!(
        for_player.iter().all(|(_, _, id)| *id != plain.to_string()),
        "the realigned plain wall must not replay to a player: {for_player:?}"
    );
    assert!(
        for_player
            .iter()
            .any(|(_, k, id)| k == "create" && *id == door.to_string()),
        "the door wall still replays: {for_player:?}"
    );
    let for_gm = delivered(&repo, world, &gm, 0).await;
    for wall in [plain, door] {
        assert!(
            for_gm
                .iter()
                .any(|(_, k, id)| k == "create" && *id == wall.to_string()),
            "the GM still receives every wall: {for_gm:?}"
        );
    }
}

#[tokio::test]
async fn timed_a_live_update_of_a_realigned_plain_wall_reaches_the_gm_and_not_the_player() {
    let (_dir, repo, world, gm, player, plain, _door) =
        restarted_world_with_logged_plain_wall().await;
    let stored = repo
        .apply_intent(
            &gm,
            world,
            vec![Operation::Update {
                doc_id: plain,
                changes: vec![FieldChange {
                    remove: false,
                    path: "/engine/blocksMove".into(),
                    old: json!(true),
                    new: json!(false),
                }],
            }],
            1,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    let reg = crate::ws::room::RoomRegistry::new();
    let room = reg.get_or_create(&repo, world).await.unwrap().unwrap();
    let event = crate::ws::room::RoomEvent::Event(std::sync::Arc::new(stored));
    let defaults = WorldCapDefaults::default();
    let ops_for = |ctx: PermissionContext| {
        let (repo, room, defaults, event) = (&repo, &room, &defaults, &event);
        async move {
            let mut sink = CollectingSink(Vec::new());
            send_room_event(&mut sink, repo, room, &ctx, defaults, event)
                .await
                .unwrap();
            let Message::Text(text) = &sink.0[0] else {
                panic!("one text frame")
            };
            let v: serde_json::Value = serde_json::from_str(text.as_str()).unwrap();
            v["command"]["ops"].as_array().unwrap().len()
        }
    };
    assert_eq!(ops_for(gm).await, 1, "the GM receives the update");
    assert_eq!(ops_for(player).await, 0, "the player receives nothing");
}
