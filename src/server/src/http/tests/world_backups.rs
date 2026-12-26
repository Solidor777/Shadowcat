//! The backups of a world at the HTTP door.

use std::sync::Arc;

use axum::http::Method;

use super::*;
use crate::checkpoint::{BackupScope, CheckpointStore, MakeBackup};
use crate::trash::{Trash, TrashRetention};

/// A server with a backup folder, its GM logged in, and a world of theirs.
async fn with_backups(dir: &std::path::Path) -> (AppState, axum_test::TestServer, Uuid) {
    let trash = Arc::new(Trash::new(dir.join("bin"), TrashRetention::default()));
    let store = Arc::new(CheckpointStore::new(dir.join("worlds"), trash));
    let mut state = initialized_state().await;
    state.ws = crate::ws::WsState::new().with_checkpoints(store);
    state.config = Arc::new(crate::config::Config {
        modules_dir: Some(dir.join("modules").to_string_lossy().to_string()),
        ..crate::config::Config::default()
    });
    seed_user(&state, "gm").await;
    let gm = login_server(&state, "gm").await;
    let world: serde_json::Value = gm
        .post("/api/worlds")
        .json(&serde_json::json!({ "name": "W" }))
        .await
        .json();
    let world = world["id"].as_str().unwrap().parse().unwrap();
    (state, gm, world)
}

/// Makes a checkpoint of the world at the door and returns its id.
async fn checkpoint(gm: &axum_test::TestServer, world: Uuid) -> String {
    let made: serde_json::Value = gm
        .post(&format!("/api/worlds/{world}/backups"))
        .json(&serde_json::json!({ "scope": { "kind": "world" } }))
        .await
        .json();
    made["row"]["id"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn an_item_with_a_path_in_it_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let (_state, gm, world) = with_backups(dir.path()).await;
    let item = checkpoint(&gm, world).await;
    gm.get(&format!("/api/worlds/{world}/backups/{item}/documents"))
        .await
        .assert_status(StatusCode::OK);
    let path = format!("/api/worlds/{world}/backups/..%2F..%2Fx");
    gm.get(&format!("{path}/documents"))
        .await
        .assert_status(StatusCode::NOT_FOUND);
    gm.delete(&path).await.assert_status(StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_damaged_backup_refuses_the_world_restore() {
    let dir = tempfile::tempdir().unwrap();
    let (state, gm, world) = with_backups(dir.path()).await;
    let item = checkpoint(&gm, world).await;
    let file = format!("{item}.documents.json.gz");
    let path = dir.path().join("worlds").join(world.to_string());
    std::fs::write(path.join("checkpoints").join(&file), b"cut short").unwrap();
    let room = state.ws.rooms.get_or_create(state.repo.as_ref(), world);
    let room = room.await.unwrap().unwrap();
    let before = room.current_seq();

    let answer = gm
        .post(&format!("/api/worlds/{world}/backups/{item}/restore"))
        .json(&serde_json::json!({}))
        .expect_failure()
        .await;
    answer.assert_status(StatusCode::UNPROCESSABLE_ENTITY);
    assert!(answer.text().contains(&file), "{}", answer.text());

    assert_eq!(room.current_seq(), before);
    let listed: serde_json::Value = gm.get(&format!("/api/worlds/{world}/backups")).await.json();
    assert_eq!(listed["rows"].as_array().unwrap().len(), 1, "{listed}");
}

#[tokio::test]
async fn deleting_a_world_trashes_its_backups() {
    let dir = tempfile::tempdir().unwrap();
    let (root, bin) = (dir.path().join("worlds"), dir.path().join("bin"));
    let trash = Arc::new(Trash::new(bin.clone(), TrashRetention::default()));
    let store = Arc::new(CheckpointStore::new(root.clone(), trash));
    let mut state = initialized_state().await;
    state.ws = crate::ws::WsState::new().with_checkpoints(store.clone());
    let gm_id = seed_user(&state, "gm").await;
    let gm = login_server(&state, "gm").await;
    let world: serde_json::Value = gm
        .post("/api/worlds")
        .json(&serde_json::json!({ "name": "W" }))
        .await
        .json();
    let world: Uuid = world["id"].as_str().unwrap().parse().unwrap();
    let request = MakeBackup {
        world,
        scope: BackupScope::World,
        name: None,
        tags: Vec::new(),
        made_by: gm_id,
        automatic: None,
        server: None,
        port_forwarding: None,
        now: 1,
    };
    store.make(state.repo.as_ref(), request).await.unwrap();
    assert!(root.join(world.to_string()).exists());

    gm.delete(&format!("/api/worlds/{world}"))
        .await
        .assert_status(StatusCode::NO_CONTENT);
    assert!(!root.join(world.to_string()).exists());
    assert_eq!(std::fs::read_dir(bin).unwrap().count(), 1);
}

/// Makes a checkpoint of the settings at the door and returns its id.
async fn settings_checkpoint(by: &axum_test::TestServer, world: Uuid) -> String {
    let made: serde_json::Value = by
        .post(&format!("/api/worlds/{world}/backups"))
        .json(&serde_json::json!({ "scope": { "kind": "settings" } }))
        .await
        .json();
    made["row"]["id"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn a_module_that_is_gone_is_left_out_and_named() {
    let dir = tempfile::tempdir().unwrap();
    let (state, gm, world) = with_backups(dir.path()).await;
    let modules = dir.path().join("modules");
    let engines = format!(
        r#""engines":{{"shadowcat":"^{}"}}"#,
        env!("CARGO_PKG_VERSION")
    );
    for id in ["mod-a", "mod-b"] {
        std::fs::create_dir_all(modules.join(id)).unwrap();
        let manifest = format!(r#"{{"id":"{id}","version":"1.0.0",{engines}}}"#);
        std::fs::write(modules.join(id).join("module.json"), manifest).unwrap();
    }
    let url = format!("/api/worlds/{world}/enabled-modules");
    let entry = |id: &str| serde_json::json!({ "id": id, "validators_enabled": false });
    gm.put(&url)
        .json(&serde_json::json!([entry("mod-a"), entry("mod-b")]))
        .await
        .assert_status_success();
    let item = settings_checkpoint(&gm, world).await;
    gm.put(&url)
        .json(&serde_json::json!([]))
        .await
        .assert_status_success();
    std::fs::rename(modules.join("mod-b"), dir.path().join("mod-b-gone")).unwrap();
    let restore = format!("/api/worlds/{world}/backups/{item}/restore");
    gm.post(&restore)
        .json(&serde_json::json!({ "documents": [] }))
        .expect_failure()
        .await
        .assert_status(StatusCode::UNPROCESSABLE_ENTITY);
    let room = state.ws.rooms.get_or_create(state.repo.as_ref(), world);
    let (mut frames, _) = room.await.unwrap().unwrap().subscribe();

    let report: serde_json::Value = gm.post(&restore).json(&serde_json::json!({})).await.json();

    let left_out = serde_json::json!([{ "kind": "module", "id": "mod-b" }]);
    assert_eq!(report["left_out"], left_out, "{report}");
    let enabled: serde_json::Value = gm.get(&url).await.json();
    assert_eq!(enabled, serde_json::json!([entry("mod-a")]));
    let mut changes = 0;
    while let Ok(event) = frames.try_recv() {
        if let crate::ws::room::RoomEvent::Other(message) = event {
            let told = matches!(*message, crate::ws::protocol::ServerMsg::ModulesChanged);
            changes += usize::from(told);
        }
    }
    assert_eq!(changes, 1);
}

#[tokio::test]
async fn port_forwarding_goes_with_the_admin() {
    use crate::portmap::runtime::{read_stored_toggle, write_stored_toggle};
    let dir = tempfile::tempdir().unwrap();
    let (state, gm, _) = with_backups(dir.path()).await;
    let password = hash_password("pw").unwrap();
    let admin_id = state
        .repo
        .create_user("admin", Some(&password), ServerRole::Admin, 0)
        .await
        .unwrap();
    let admin = login_server(&state, "admin").await;
    let world: serde_json::Value = admin
        .post("/api/worlds")
        .json(&serde_json::json!({ "name": "Theirs" }))
        .await
        .json();
    let world: Uuid = world["id"].as_str().unwrap().parse().unwrap();
    let gm_id = state.repo.user_by_username("gm").await.unwrap().unwrap().id;
    assert_ne!(gm_id, admin_id);
    let seat = state
        .repo
        .add_member(world, gm_id, crate::data::document::WorldRole::Gm);
    seat.await.unwrap();
    let made: serde_json::Value = admin
        .post("/api/me/agent-keys")
        .json(&serde_json::json!({ "label": "program" }))
        .await
        .json();
    let bearer = format!("Bearer {}", made["key"].as_str().unwrap());
    let program = axum_test::TestServer::new(router(state.clone()).await).unwrap();

    write_stored_toggle(&state.repo, true).await.unwrap();
    let item = settings_checkpoint(&admin, world).await;
    write_stored_toggle(&state.repo, false).await.unwrap();
    let saved = format!("/api/worlds/{world}/backups/{item}/documents");
    let restore = format!("/api/worlds/{world}/backups/{item}/restore");
    let shown = |answer: serde_json::Value| answer["settings"]["port_forwarding"].clone();
    assert_eq!(shown(admin.get(&saved).await.json()), true);
    assert!(shown(gm.get(&saved).await.json()).is_null());
    let by_key = program
        .get(&saved)
        .add_header("authorization", &bearer)
        .await;
    assert!(shown(by_key.json()).is_null());

    gm.post(&restore)
        .json(&serde_json::json!({}))
        .await
        .assert_status_ok();
    program
        .post(&restore)
        .add_header("authorization", &bearer)
        .json(&serde_json::json!({}))
        .await
        .assert_status_ok();
    assert!(!read_stored_toggle(&state.repo).await);
    // The same key at the tools' door.
    let rooms = &state.ws.rooms;
    let entered = rooms.enter_agent(state.repo.as_ref(), world, Uuid::new_v4(), admin_id, 0);
    let (_, session, _) = entered.await.unwrap().unwrap();
    let tool = |name, input| crate::agent::tools::call_tool(&state, &session, name, input);
    let seen = tool("backup_documents", serde_json::json!({ "item": item })).await;
    assert!(shown(seen.unwrap().data.unwrap()).is_null());
    let input = serde_json::json!({ "scope": { "kind": "settings" } });
    let made = tool("backup_create", input).await.unwrap().data.unwrap();
    let made = made["row"]["id"].as_str().unwrap().to_owned();
    let made = format!("/api/worlds/{world}/backups/{made}/documents");
    assert!(shown(admin.get(&made).await.json()).is_null());
    let input = serde_json::json!({ "item": item });
    tool("backup_restore", input).await.unwrap();
    assert!(!read_stored_toggle(&state.repo).await);
    let report: serde_json::Value = admin
        .post(&restore)
        .json(&serde_json::json!({}))
        .await
        .json();
    assert!(read_stored_toggle(&state.repo).await, "{report}");
    let safety = report["safety"]["row"]["id"].as_str().unwrap();
    let safety = format!("/api/worlds/{world}/backups/{safety}/documents");
    assert_eq!(shown(admin.get(&safety).await.json()), false);
}

/// A server admin signed in with a password.
async fn an_admin(state: &AppState) -> (Uuid, axum_test::TestServer) {
    let password = hash_password("pw").unwrap();
    let admin = state
        .repo
        .create_user("admin", Some(&password), ServerRole::Admin, 0)
        .await
        .unwrap();
    (admin, login_server(state, "admin").await)
}

/// A new world of `by`.
async fn a_world(by: &axum_test::TestServer, name: &str) -> Uuid {
    let world: serde_json::Value = by
        .post("/api/worlds")
        .json(&serde_json::json!({ "name": name }))
        .await
        .json();
    world["id"].as_str().unwrap().parse().unwrap()
}

/// An actor with 20 hit points in `world`.
async fn a_hero(by: &axum_test::TestServer, world: Uuid, number: u128) -> Uuid {
    let id = crate::test_ids::test_uuid(number);
    let world_id = world.to_string();
    let system = serde_json::json!({ "hp": 20 });
    let doc = doc_json(id, &world_id, system, gm_only_perms());
    by.post(&format!("/api/worlds/{world}/documents"))
        .json(&doc)
        .await
        .assert_status_ok();
    id
}

/// Takes `hero` from 20 hit points to 3.
async fn wound(by: &axum_test::TestServer, hero: Uuid) {
    let change = serde_json::json!({ "path": "/system/hp", "old": 20, "new": 3 });
    by.patch(&format!("/api/documents/{hero}"))
        .json(&serde_json::json!({ "changes": [change] }))
        .await
        .assert_status_ok();
}

/// The hit points of `hero` now.
async fn hit_points(by: &axum_test::TestServer, hero: Uuid) -> serde_json::Value {
    let doc: serde_json::Value = by.get(&format!("/api/documents/{hero}")).await.json();
    doc["system"]["hp"].clone()
}

/// Makes a server backup at the door and returns its id.
async fn server_backup(admin: &axum_test::TestServer) -> String {
    let made: serde_json::Value = admin
        .post("/api/admin/backups")
        .json(&serde_json::json!({}))
        .await
        .json();
    made["id"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn a_server_backup_puts_every_world_back() {
    let dir = tempfile::tempdir().unwrap();
    let (state, gm, one) = with_backups(dir.path()).await;
    let (admin_id, admin) = an_admin(&state).await;
    let two = a_world(&gm, "X").await;
    let heroes = [a_hero(&gm, one, 1).await, a_hero(&gm, two, 2).await];
    let backup = server_backup(&admin).await;
    for hero in heroes {
        wound(&gm, hero).await;
    }
    let later = a_world(&gm, "Later").await;
    let untouched = a_hero(&gm, later, 3).await;
    wound(&gm, untouched).await;
    let joined = seed_user(&state, "joined").await;
    let seat = state
        .repo
        .add_member(one, joined, crate::data::document::WorldRole::Player);
    seat.await.unwrap();
    admin
        .post("/api/me/agent-keys")
        .json(&serde_json::json!({ "label": "made since" }))
        .await
        .assert_status_success();

    let restore = format!("/api/admin/backups/{backup}/restore");
    let rows: serde_json::Value = admin.post(&restore).await.json();

    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 2, "{rows:?}");
    assert!(rows.iter().all(|row| row["report"]["changed"] == 1));
    for hero in heroes {
        assert_eq!(hit_points(&gm, hero).await, 20);
    }
    assert_eq!(hit_points(&gm, untouched).await, 3);
    assert!(state
        .repo
        .user_by_username("joined")
        .await
        .unwrap()
        .is_some());
    let member = state.repo.member_role(one, joined).await.unwrap();
    assert!(member.is_some());
    assert_eq!(state.repo.list_agent_keys(admin_id).await.unwrap().len(), 1);
}

#[tokio::test]
async fn one_refused_world_does_not_stop_the_others() {
    let dir = tempfile::tempdir().unwrap();
    let (state, gm, one) = with_backups(dir.path()).await;
    let (_, admin) = an_admin(&state).await;
    let two = a_world(&gm, "X").await;
    let heroes = [a_hero(&gm, one, 1).await, a_hero(&gm, two, 2).await];
    let backup = server_backup(&admin).await;
    for hero in heroes {
        wound(&gm, hero).await;
    }
    let held = dir.path().join("worlds").join(one.to_string());
    for entry in std::fs::read_dir(held.join("checkpoints")).unwrap() {
        let path = entry.unwrap().path();
        if path.to_string_lossy().ends_with(".documents.json.gz") {
            std::fs::write(path, b"cut short").unwrap();
        }
    }

    let restore = format!("/api/admin/backups/{backup}/restore");
    let rows: serde_json::Value = admin.post(&restore).await.json();

    // The worlds are in the order of their names: "W", then "X".
    let refused = rows[0]["refused"].as_str().unwrap();
    assert!(refused.contains("damaged"), "{rows}");
    assert!(rows[0]["report"].is_null());
    assert_eq!(rows[1]["report"]["changed"], 1, "{rows}");
    assert_eq!(hit_points(&gm, heroes[0]).await, 3);
    assert_eq!(hit_points(&gm, heroes[1]).await, 20);
}

#[tokio::test]
async fn a_gm_cannot_delete_a_part_of_it() {
    let dir = tempfile::tempdir().unwrap();
    let (state, gm, world) = with_backups(dir.path()).await;
    let (_, admin) = an_admin(&state).await;
    server_backup(&admin).await;
    let backups = format!("/api/worlds/{world}/backups");
    let listed: serde_json::Value = gm.get(&backups).await.json();
    let part = listed["rows"][0]["id"].as_str().unwrap();

    let answer = gm
        .delete(&format!("{backups}/{part}"))
        .expect_failure()
        .await;

    answer.assert_status(StatusCode::CONFLICT);
    assert!(answer.text().contains("an admin can delete it"));
    let after: serde_json::Value = gm.get(&backups).await.json();
    assert_eq!(after, listed);
}

#[tokio::test]
async fn server_backups_are_for_admins() {
    let dir = tempfile::tempdir().unwrap();
    let (state, gm, _) = with_backups(dir.path()).await;
    let (_, admin) = an_admin(&state).await;
    let made: serde_json::Value = admin
        .post("/api/me/agent-keys")
        .json(&serde_json::json!({ "label": "program" }))
        .await
        .json();
    let bearer = format!("Bearer {}", made["key"].as_str().unwrap());
    let program = axum_test::TestServer::new(router(state.clone()).await).unwrap();
    let id = server_backup(&admin).await;
    let one = format!("/api/admin/backups/{id}");
    let calls = [
        (Method::GET, "/api/admin/backups".to_owned()),
        (Method::POST, "/api/admin/backups".to_owned()),
        (Method::POST, format!("{one}/restore")),
        (Method::DELETE, one.clone()),
    ];
    for (method, path) in calls {
        gm.method(method.clone(), &path)
            .json(&serde_json::json!({}))
            .expect_failure()
            .await
            .assert_status(StatusCode::FORBIDDEN);
        program
            .method(method, &path)
            .add_header("authorization", &bearer)
            .json(&serde_json::json!({}))
            .expect_failure()
            .await
            .assert_status(StatusCode::UNAUTHORIZED);
    }
}
