//! Messages sent over a real connection, from the frame a client writes to the frames the other
//! connections read. This pins the wiring between the socket and the handlers of these kinds; what
//! each handler decides is tested beside the handler.

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use shadowcat::chat::MessageEngine;
use shadowcat::data::repository::Repository;
use shadowcat_test_support::{
    create_doc_op, drain_until_event, drain_until_type, intent_msg, spawn, test_doc_id, Harness, Ws,
};
use tokio_tungstenite::tungstenite::Message;
use uuid::Uuid;

/// The scene the messages name.
const SCENE: u128 = 10;
/// A note the players can read.
const SHARED_NOTE: u128 = 11;
/// A note only the GM can read.
const PRIVATE_NOTE: u128 = 12;

/// A create op for a note whose players hold `role`.
fn note_op(world: Uuid, id: u128, role: &str) -> Value {
    let mut op = create_doc_op(world, id, None, "note");
    op["doc"]["engine"] = json!({ "source": "A page" });
    op["doc"]["permissions"] = json!({ "default": role, "users": {}, "property_overrides": {} });
    op
}

/// The GM and one player on a world with a scene every member can read and the two notes.
async fn table() -> (Harness, Ws, Ws) {
    let h = spawn().await;
    let (_, cookie) = h.add_player("player1").await;
    let mut gm = h.connect().await;
    let mut player = h.connect_as(&cookie).await;
    drain_until_type(&mut gm, "welcome").await;
    drain_until_type(&mut player, "welcome").await;
    let mut scene = create_doc_op(h.world, SCENE, None, "scene");
    scene["doc"]["permissions"] =
        json!({ "default": "observer", "users": {}, "property_overrides": {} });
    let ops = json!([
        scene,
        note_op(h.world, SHARED_NOTE, "observer"),
        note_op(h.world, PRIVATE_NOTE, "none"),
    ]);
    gm.send(intent_msg(1, ops)).await.unwrap();
    drain_until_event(&mut gm).await;
    drain_until_event(&mut player).await;
    (h, gm, player)
}

/// Sends `frame` as text.
async fn send(ws: &mut Ws, frame: Value) {
    ws.send(Message::Text(frame.to_string())).await.unwrap();
}

/// Sends a scene ping as the GM and returns the types of the frames `player` reads before it. The
/// player reads frames in the order the server sent them, so this is everything the player got.
async fn types_before_a_ping(gm: &mut Ws, player: &mut Ws) -> Vec<String> {
    let ping = json!({ "type": "scene_ping", "scene": test_doc_id(SCENE), "x": 1.0, "y": 1.0 });
    send(gm, ping).await;
    let mut seen = Vec::new();
    loop {
        let frame = player.next().await.unwrap().unwrap();
        let frame: Value = serde_json::from_str(frame.to_text().unwrap()).unwrap();
        match frame["type"].as_str().unwrap() {
            "scene_ping" => return seen,
            other => seen.push(other.to_string()),
        }
    }
}

/// Posts a message as the GM, lets `player` receive it, and returns its id.
async fn post(gm: &mut Ws, player: &mut Ws, text: &str) -> Uuid {
    let frame = json!({
        "type": "send_message", "request_id": Uuid::from_u128(100), "channel": "general",
        "content": text, "actor_owner": null,
    });
    send(gm, frame).await;
    let event = drain_until_event(player).await;
    serde_json::from_value(event["command"]["ops"][0]["doc"]["id"].clone()).unwrap()
}

/// The stored body of message `id`.
async fn stored(h: &Harness, id: Uuid) -> MessageEngine {
    let doc = h.repo.get_document(id).await.unwrap().unwrap();
    serde_json::from_value(doc.engine.unwrap()).unwrap()
}

#[tokio::test]
async fn timed_play_vfx_reaches_the_other_connection() {
    let (_h, mut gm, mut player) = table().await;
    let frame = json!({
        "type": "play_vfx", "scene": test_doc_id(SCENE), "asset": "spark", "x": 1.5, "y": 2.5,
    });
    send(&mut gm, frame.clone()).await;
    let vfx = drain_until_type(&mut player, "vfx").await;
    for field in ["scene", "asset", "x", "y"] {
        assert_eq!(vfx[field], frame[field], "{field}");
    }
}

#[tokio::test]
async fn timed_edit_message_replaces_the_text() {
    let (h, mut gm, mut player) = table().await;
    let id = post(&mut gm, &mut player, "first").await;
    let frame = json!({
        "type": "edit_message", "request_id": Uuid::from_u128(101), "message_id": id,
        "content": "second",
    });
    send(&mut gm, frame).await;
    let event = drain_until_event(&mut player).await;
    assert_eq!(event["command"]["ops"][0]["doc_id"], json!(id));
    assert_eq!(stored(&h, id).await.source.as_deref(), Some("second"));
}

#[tokio::test]
async fn timed_delete_message_marks_it_deleted() {
    let (h, mut gm, mut player) = table().await;
    let id = post(&mut gm, &mut player, "a secret").await;
    let frame = json!({
        "type": "delete_message", "request_id": Uuid::from_u128(102), "message_id": id,
    });
    send(&mut gm, frame).await;
    let event = drain_until_event(&mut player).await;
    assert_eq!(event["command"]["ops"][0]["doc_id"], json!(id));
    let message = stored(&h, id).await;
    assert!(message.deleted_at.is_some());
    assert!(message.content.is_empty());
}

#[tokio::test]
async fn timed_present_note_reaches_a_reader() {
    let (_h, mut gm, mut player) = table().await;
    let present = |id: u128| {
        json!({
            "type": "present_note", "request_id": Uuid::from_u128(id), "note_id": test_doc_id(id),
        })
    };
    send(&mut gm, present(SHARED_NOTE)).await;
    let shown = drain_until_type(&mut player, "present_note").await;
    assert_eq!(shown["note_id"], json!(test_doc_id(SHARED_NOTE)));

    send(&mut gm, present(PRIVATE_NOTE)).await;
    let refused = drain_until_type(&mut gm, "chat_error").await;
    assert_eq!(refused["request_id"], json!(Uuid::from_u128(PRIVATE_NOTE)));
    let seen = types_before_a_ping(&mut gm, &mut player).await;
    assert!(!seen.contains(&"present_note".to_string()), "{seen:?}");
}

#[tokio::test]
async fn timed_pathfind_answers_the_asker_only() {
    let (_h, mut gm, mut player) = table().await;
    let frame = json!({
        "type": "pathfind", "request_id": Uuid::from_u128(103), "scene": test_doc_id(SCENE),
        "start": [50.0, 50.0], "waypoints": [[250.0, 50.0]], "footprint_radius": 0.5,
    });
    send(&mut gm, frame).await;
    let route = drain_until_type(&mut gm, "path_result").await;
    assert_eq!(route["request_id"], json!(Uuid::from_u128(103)));
    let seen = types_before_a_ping(&mut gm, &mut player).await;
    assert!(seen.is_empty(), "{seen:?}");
}
