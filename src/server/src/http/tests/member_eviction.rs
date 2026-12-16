//! Tests for which membership edits end a member's open connections.

use super::*;

/// Editing the member row of a server admin, who acts as GM in every world, ends no connection:
/// nothing changes for them.
#[tokio::test]
async fn editing_a_server_admins_member_row_does_not_evict_them() {
    let state = initialized_state().await;
    let admin_id = seed_admin(&state, "root").await;
    seed_user(&state, "gm").await;
    let gm = login_server(&state, "gm").await;
    let world: serde_json::Value = gm
        .post("/api/worlds")
        .json(&serde_json::json!({ "name": "W" }))
        .await
        .json();
    let world_id: Uuid = world["id"].as_str().unwrap().parse().unwrap();
    let room = state
        .ws
        .rooms
        .get_or_create(state.repo.as_ref(), world_id)
        .await
        .unwrap()
        .unwrap();

    gm.post(&format!("/api/worlds/{world_id}/members"))
        .json(&serde_json::json!({ "user": admin_id, "role": "player" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);

    assert_eq!(room.eviction_epoch(admin_id), 0);
}

/// Removing the member row of a server admin ends no connection and says nothing: they keep the
/// access they act with.
#[tokio::test]
async fn removing_a_server_admins_member_row_does_not_evict_them() {
    let state = initialized_state().await;
    let admin_id = seed_admin(&state, "root").await;
    seed_user(&state, "gm").await;
    let gm = login_server(&state, "gm").await;
    let world: serde_json::Value = gm
        .post("/api/worlds")
        .json(&serde_json::json!({ "name": "W" }))
        .await
        .json();
    let world_id: Uuid = world["id"].as_str().unwrap().parse().unwrap();
    let room = state
        .ws
        .rooms
        .get_or_create(state.repo.as_ref(), world_id)
        .await
        .unwrap()
        .unwrap();
    gm.post(&format!("/api/worlds/{world_id}/members"))
        .json(&serde_json::json!({ "user": admin_id, "role": "player" }))
        .await
        .assert_status(StatusCode::NO_CONTENT);

    gm.delete(&format!("/api/worlds/{world_id}/members/{admin_id}"))
        .await
        .assert_status(StatusCode::NO_CONTENT);

    assert_eq!(room.eviction_epoch(admin_id), 0);
}
