//! Proof: the session pause applies to the HTTP document routes. While `session.paused` is set on
//! the world-settings document, a player's `PATCH` that moves a token and a `POST` of a combat
//! document are each refused with a 409 saying the game is paused; the GM's same writes go through,
//! and a player's write the pause allows (a token change that leaves its position alone) goes through.

use shadowcat_test_support as common;

use common::*;
use futures_util::SinkExt;
use shadowcat::data::repository::Repository;
use uuid::Uuid;

/// The scene's document id (v4-shaped via `test_doc_id`).
const SCENE: u128 = 10;
/// The player-owned token's id.
const TOKEN: u128 = 11;
/// The combat document's id.
const COMBAT: u128 = 12;
/// A second combat document the GM creates while paused.
const GM_COMBAT: u128 = 13;

/// A `combat` document body bound to `SCENE`, inactive, with no combatants.
fn combat_body(world: Uuid, id: u128) -> serde_json::Value {
    serde_json::json!({
        "id": test_doc_id(id),
        "scope": { "kind": "world", "world_id": world },
        "doc_type": "combat",
        "schema_version": 1,
        "parent_id": null,
        "engine": {
            "scene_id": test_doc_id(SCENE).to_string(), "active": false, "round": 0, "turn": null,
            "turn_control": "owner_may_end", "order": [],
            "movement": { "resource": null, "interpretation": "per_cell", "enforcement": "none" },
            "effect_cleanup": true, "rewind_restore": true, "forward_restore": false,
            "effect_lifecycle": { "onCombatEnd": null, "onTurnEnd": null, "onAdvance": null }
        },
        "system": {},
        "created_at": 0,
        "updated_at": 0,
    })
}

/// A `PATCH` body setting `path` from `old` to `new`.
fn patch_body(path: &str, old: serde_json::Value, new: serde_json::Value) -> serde_json::Value {
    serde_json::json!({ "changes": [{ "path": path, "old": old, "new": new, "remove": false }] })
}

/// While paused, a player's token move and combat create over HTTP are refused with a 409, the
/// GM's same writes succeed, and a player's non-moving token change succeeds.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn timed_a_paused_session_refuses_a_players_http_move_and_combat_write_but_not_the_gms() {
    let h = spawn().await;
    let (player, cookie) = h.add_player("player1").await;
    let mut gm = h.connect().await;
    drain_until_type(&mut gm, "welcome").await;
    gm.send(intent_msg(
        1,
        serde_json::json!([
            create_doc_op(h.world, SCENE, None, "scene"),
            create_owned_token_op(h.world, TOKEN, SCENE, player, 50.0, 50.0),
        ]),
    ))
    .await
    .unwrap();
    drain_until_event(&mut gm).await;

    let settings = h
        .repo
        .query_documents(h.world, "world-settings")
        .await
        .unwrap()
        .into_iter()
        .next()
        .expect("the join-time seed created the world-settings document")
        .id;
    let paused = h
        .client
        .patch(format!("http://{}/api/documents/{settings}", h.addr))
        .json(&patch_body(
            "/engine/session",
            serde_json::Value::Null,
            serde_json::json!({ "paused": true }),
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(paused.status(), 200, "pause: {:?}", paused.text().await);

    let http = reqwest::Client::new();
    let token_url = format!("http://{}/api/documents/{}", h.addr, test_doc_id(TOKEN));
    let player_patch = |body: serde_json::Value| {
        http.patch(&token_url)
            .header("cookie", &cookie)
            .json(&body)
            .send()
    };

    // The player's token move is refused with the pause text.
    let moved = player_patch(patch_body(
        "/engine/x",
        serde_json::json!(50.0),
        serde_json::json!(150.0),
    ))
    .await
    .unwrap();
    assert_eq!(moved.status(), 409);
    assert!(moved.text().await.unwrap().contains("paused"));

    // The player's combat create is refused the same way.
    let combat = http
        .post(format!(
            "http://{}/api/worlds/{}/documents",
            h.addr, h.world
        ))
        .header("cookie", &cookie)
        .json(&combat_body(h.world, COMBAT))
        .send()
        .await
        .unwrap();
    assert_eq!(combat.status(), 409);
    assert!(combat.text().await.unwrap().contains("paused"));

    // A write the pause allows over the socket goes through here: a rename leaves the position.
    let renamed = player_patch(patch_body(
        "/name",
        serde_json::Value::Null,
        serde_json::json!("MOCK_TOKEN_A"),
    ))
    .await
    .unwrap();
    assert_eq!(renamed.status(), 200, "rename: {:?}", renamed.text().await);

    // The GM's token move and combat create go through while paused.
    let gm_moved = h
        .client
        .patch(&token_url)
        .json(&patch_body(
            "/engine/x",
            serde_json::json!(50.0),
            serde_json::json!(150.0),
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(
        gm_moved.status(),
        200,
        "gm move: {:?}",
        gm_moved.text().await
    );
    let gm_combat = h
        .client
        .post(format!(
            "http://{}/api/worlds/{}/documents",
            h.addr, h.world
        ))
        .json(&combat_body(h.world, GM_COMBAT))
        .send()
        .await
        .unwrap();
    assert_eq!(
        gm_combat.status(),
        200,
        "gm combat: {:?}",
        gm_combat.text().await
    );
}
