//! The backups of a world at the HTTP door.

use std::sync::Arc;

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
