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
