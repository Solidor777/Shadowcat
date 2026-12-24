//! The backups of a world at the HTTP door.

use std::sync::Arc;

use super::*;
use crate::checkpoint::{BackupScope, CheckpointStore, MakeBackup};
use crate::trash::{Trash, TrashRetention};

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
