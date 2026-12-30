//! Undo and redo over real sockets: what each tab receives, which warnings a person gets, and what
//! each refusal says.

use shadowcat_test_support as common;

use common::*;
use futures_util::SinkExt;
use serde_json::{json, Value};
use shadowcat::data::document::WorldRole;
use shadowcat::data::repository::Repository;
use tokio_tungstenite::tungstenite::Message;
use uuid::Uuid;

/// The scene's id.
const SCENE: u128 = 10;
/// The player's token.
const TOKEN: u128 = 11;
/// A second token, owned by nobody.
const OTHER: u128 = 12;
/// The actor the player's token is linked to.
const ACTOR: u128 = 20;
/// The first combat.
const COMBAT: u128 = 30;
/// The second combat.
const SECOND_COMBAT: u128 = 31;

/// A request id.
fn id(n: u64) -> Uuid {
    Uuid::from_u128(u128::from(n))
}

/// Sends a frame.
async fn send(ws: &mut Ws, frame: Value) {
    ws.send(Message::Text(frame.to_string())).await.unwrap();
}

/// The event that confirms the sender's own request `n`.
async fn confirmed(ws: &mut Ws, n: u64) -> Value {
    loop {
        let event = drain_until_event(ws).await;
        if event["intent_id"] == id(n).to_string() {
            return event;
        }
    }
}

/// The event with the number `seq`.
async fn event_at(ws: &mut Ws, seq: &Value) -> Value {
    loop {
        let event = drain_until_event(ws).await;
        if event["command"]["seq"] == *seq {
            return event;
        }
    }
}

/// Writes `ops` as request `n` and returns the change's number.
async fn write(ws: &mut Ws, n: u64, ops: Value) -> Value {
    ws.send(intent_msg(n, ops)).await.unwrap();
    confirmed(ws, n).await["command"]["seq"].clone()
}

/// Deletes a document as request `n` and returns the change's number.
async fn remove(ws: &mut Ws, world: Uuid, n: u64, doc: u128) -> Value {
    let mut op = create_doc_op(world, doc, None, "token");
    op["op"] = json!("delete");
    write(ws, n, json!([op])).await
}

/// Moves a token from `(50, 50)` to `(150, 50)` as request `n` and returns the change's number.
async fn walk(ws: &mut Ws, n: u64, token: u128) -> Value {
    let frame = json!({
        "type": "move_request", "request_id": id(n), "scene": test_doc_id(SCENE),
        "moves": [{ "token_id": test_doc_id(token), "path": [[50.0, 50.0], [150.0, 50.0]] }],
    });
    send(ws, frame).await;
    confirmed(ws, n).await["command"]["seq"].clone()
}

/// A scene on which a player moves without having to see the way.
fn scene(world: Uuid) -> Value {
    let mut op = create_doc_op(world, SCENE, None, "scene");
    op["doc"]["engine"]["vision"] = json!({ "movementRestriction": "unrestricted" });
    op
}

/// Asks, as request `n`, for the change `(seq, change)` to be put back, and returns the answer.
async fn undo(ws: &mut Ws, n: u64, seq: &Value, change: u64) -> Value {
    undo_and_event(ws, n, seq, change).await.0
}

/// `undo`, and the event of the change it wrote when that arrived before the answer.
async fn undo_and_event(ws: &mut Ws, n: u64, seq: &Value, change: u64) -> (Value, Option<Value>) {
    let frame = json!({
        "type": "undo_change", "request_id": id(n), "seq": seq, "change": id(change),
    });
    send(ws, frame).await;
    let mut early = None;
    loop {
        let reply = next_non_presence_frame(ws).await;
        let kind = reply["type"].as_str().unwrap_or_default();
        if kind.starts_with("undo_") && reply["request_id"] == id(n).to_string() {
            return (reply, early);
        }
        if reply["intent_id"] == id(n).to_string() {
            early = Some(reply);
        }
    }
}

/// An operation that changes one value.
fn set(doc: u128, path: &str, old: Value, new: Value) -> Value {
    let change = json!({ "path": path, "old": old, "new": new, "remove": false });
    json!({ "op": "update", "doc_id": test_doc_id(doc), "changes": [change] })
}

/// A token at `(50, 50)` that everyone sees, with `hidden` as its property overrides.
fn token(world: Uuid, n: u128, owner: Option<Uuid>, actor: Option<u128>, hidden: Value) -> Value {
    let mut op = create_owned_token_op(world, n, SCENE, Uuid::nil(), 50.0, 50.0);
    op["doc"]["owner"] = json!(owner);
    op["doc"]["engine"]["actor_id"] = json!(actor.map(test_doc_id));
    op["doc"]["permissions"] =
        json!({ "default": "observer", "users": {}, "property_overrides": hidden });
    op["doc"]["system"] = json!({ "note": "a", "secret": "a" });
    op
}

/// An actor with `default` as everyone's role on it.
fn actor(world: Uuid, default: &str) -> Value {
    let mut op = create_doc_op(world, ACTOR, None, "actor");
    op["doc"]["permissions"] = json!({ "default": default, "users": {}, "property_overrides": {} });
    op
}

/// A server with its GM's tab and a player's tab, the player's id and nothing on the table.
async fn table() -> (Harness, Ws, Uuid, Ws) {
    let h = spawn().await;
    let (player, cookie) = h.add_player("player1").await;
    let mut gm = h.connect().await;
    let mut tab = h.connect_as(&cookie).await;
    drain_until_type(&mut gm, "welcome").await;
    drain_until_type(&mut tab, "welcome").await;
    (h, gm, player, tab)
}

/// Where the document is now, as stored.
async fn stored(h: &Harness, n: u128) -> Option<Value> {
    let doc = h.repo.get_document(test_doc_id(n)).await.unwrap();
    doc.map(|doc| serde_json::to_value(doc).unwrap())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn timed_an_undo_reaches_every_tab_as_an_ordinary_event() {
    let (h, mut gm, _, mut player) = table().await;
    // The harness seats a new account as a player, so it is seated again as a GM.
    let (other, cookie) = h.add_player("gm2").await;
    let seat = format!("http://{}/api/worlds/{}/members/{other}", h.addr, h.world);
    let left = h.client.delete(seat).send().await.unwrap();
    assert!(left.status().is_success());
    h.repo
        .add_member(h.world, other, WorldRole::Gm)
        .await
        .unwrap();
    let mut second = h.connect_as(&cookie).await;
    drain_until_type(&mut second, "welcome").await;

    let hidden = json!({ "/system/secret": "gm_only" });
    let scene = scene(h.world);
    write(
        &mut gm,
        1,
        json!([scene, token(h.world, TOKEN, None, None, hidden)]),
    )
    .await;
    let ops = json!([
        set(TOKEN, "/system/note", json!("a"), json!("b")),
        set(TOKEN, "/system/secret", json!("a"), json!("b")),
    ]);
    let seq = write(&mut gm, 2, ops).await;

    let (reply, early) = undo_and_event(&mut gm, 3, &seq, 2).await;
    assert_eq!(reply["type"], "undo_result", "{reply}");
    assert_eq!(reply["now"]["change"], id(3).to_string());
    assert_eq!(reply["warnings"], json!([]));
    let number = &reply["now"]["seq"];
    let own = match early {
        Some(event) => event,
        None => confirmed(&mut gm, 3).await,
    };
    assert_eq!(own["command"]["seq"], *number);
    let paths = |event: &Value| -> Vec<String> {
        let changes = event["command"]["ops"][0]["changes"].as_array().unwrap();
        let path = |change: &Value| change["path"].as_str().unwrap().to_string();
        changes.iter().map(path).collect()
    };
    let theirs = event_at(&mut second, number).await;
    assert_eq!(theirs["intent_id"], Value::Null);
    assert_eq!(paths(&theirs), ["/system/note", "/system/secret"]);
    assert_eq!(
        paths(&event_at(&mut player, number).await),
        ["/system/note"]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn timed_a_link_to_nothing_warns_and_the_undo_stands() {
    let (h, mut gm, owner, _player) = table().await;
    let ops = json!([
        scene(h.world),
        actor(h.world, "observer"),
        token(h.world, TOKEN, Some(owner), Some(ACTOR), json!({})),
    ]);
    write(&mut gm, 1, ops).await;
    // An actor's delete takes its tokens with it, so a token without its actor is one that was
    // deleted first and comes back.
    let seq = remove(&mut gm, h.world, 2, TOKEN).await;
    remove(&mut gm, h.world, 3, ACTOR).await;

    let reply = undo(&mut gm, 4, &seq, 2).await;
    assert_eq!(reply["type"], "undo_result", "{reply}");
    assert_eq!(
        reply["warnings"],
        json!([{ "kind": "link_gone", "document": test_doc_id(TOKEN), "doc_type": "token",
            "field": "/engine/actor_id" }])
    );
    assert_eq!(stored(&h, TOKEN).await.unwrap()["engine"]["x"], 50.0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn timed_a_player_is_told_nothing_they_may_not_see() {
    let (h, mut gm, owner, mut player) = table().await;
    let ops = json!([
        scene(h.world),
        actor(h.world, "none"),
        token(h.world, TOKEN, Some(owner), Some(ACTOR), json!({})),
        token(
            h.world,
            OTHER,
            Some(owner),
            Some(ACTOR),
            json!({ "/engine/actor_id": "gm_only" })
        ),
    ]);
    write(&mut gm, 1, ops).await;

    // A GM-only field that someone else changed: the person's undo writes over it and says
    // nothing.
    let note = |old: &str, new: &str| set(OTHER, "/system/note", json!(old), json!(new));
    let seq = write(&mut player, 2, json!([note("a", "b")])).await;
    let hide = json!({ "/engine/actor_id": "gm_only", "/system/note": "gm_only" });
    let ops = json!([
        note("b", "c"),
        set(
            OTHER,
            "/permissions/property_overrides",
            json!({ "/engine/actor_id": "gm_only" }),
            hide
        ),
    ]);
    write(&mut gm, 2, ops).await;
    let reply = undo(&mut player, 3, &seq, 2).await;
    assert_eq!(reply["warnings"], json!([]), "{reply}");

    // A link to a document that is hidden from them reads the same as one to a deleted document.
    let ops = json!([set(TOKEN, "/system/note", json!("a"), json!("b"))]);
    let seq = write(&mut player, 4, ops).await;
    let hidden = undo(&mut player, 5, &seq, 4).await;
    assert_eq!(hidden["type"], "undo_result", "{hidden}");
    assert_eq!(hidden["warnings"][0]["field"], "/engine/actor_id");
    let seq = remove(&mut player, h.world, 6, TOKEN).await;
    remove(&mut gm, h.world, 7, ACTOR).await;
    let deleted = undo(&mut player, 8, &seq, 6).await;
    assert_eq!(deleted["warnings"], hidden["warnings"], "{deleted}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn timed_a_paused_session_refuses_a_player_and_not_a_gm() {
    let (h, mut gm, owner, mut player) = table().await;
    let ops = json!([
        scene(h.world),
        token(h.world, TOKEN, Some(owner), None, json!({})),
        token(h.world, OTHER, None, None, json!({})),
    ]);
    write(&mut gm, 1, ops).await;
    let moved = walk(&mut player, 2, TOKEN).await;
    let gm_moved = walk(&mut gm, 3, OTHER).await;

    let settings = h.repo.query_documents(h.world, "world-settings").await;
    let settings = settings.unwrap().remove(0).id;
    let session = |n: u64, old: Value, new: Value| {
        let change = json!({ "path": "/engine/session", "old": old, "new": new, "remove": false });
        intent_msg(
            n,
            json!([{ "op": "update", "doc_id": settings, "changes": [change] }]),
        )
    };
    let paused = json!({ "paused": true });
    gm.send(session(4, Value::Null, paused.clone()))
        .await
        .unwrap();
    confirmed(&mut gm, 4).await;

    let refused = undo(&mut player, 5, &moved, 2).await;
    assert_eq!(
        refused,
        json!({ "type": "undo_error", "request_id": id(5), "reason": "paused", "detail": null })
    );
    assert_eq!(stored(&h, TOKEN).await.unwrap()["engine"]["x"], 150.0);
    let reply = undo(&mut gm, 6, &gm_moved, 3).await;
    assert_eq!(reply["type"], "undo_result", "{reply}");

    gm.send(session(7, paused, Value::Null)).await.unwrap();
    confirmed(&mut gm, 7).await;
    let reply = undo(&mut player, 5, &moved, 2).await;
    assert_eq!(reply["type"], "undo_result", "{reply}");
    assert_eq!(stored(&h, TOKEN).await.unwrap()["engine"]["x"], 50.0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn timed_the_undo_of_a_large_change_has_no_operation_limit() {
    let (h, mut gm, _, _player) = table().await;
    write(&mut gm, 1, json!([scene(h.world)])).await;
    let walls: Vec<Value> = (0..200)
        .map(|n| create_doc_op(h.world, 100 + n, Some(SCENE), "wall"))
        .collect();
    for (n, batch) in (2..).zip(walls.chunks(16)) {
        write(&mut gm, n, json!(batch)).await;
    }
    gm.send(delete_doc(h.world, SCENE)).await.unwrap();
    // `delete_doc` sends request 2, which the first batch of walls used too.
    let seq = loop {
        let event = drain_until_event(&mut gm).await;
        if event["command"]["ops"][0]["op"] == "delete" {
            break event["command"]["seq"].clone();
        }
    };

    let reply = undo(&mut gm, 50, &seq, 2).await;
    assert_eq!(reply["type"], "undo_result", "{reply}");
    assert_eq!(reply["warnings"], json!([]));
    let back = h.repo.query_children(test_doc_id(SCENE)).await.unwrap();
    assert_eq!(back.len(), 200);
}

/// A `combat` of the scene, not started, with these combatants in its order.
fn combat(world: Uuid, n: u128, order: &[u128], active: bool) -> Value {
    let order: Vec<Uuid> = order.iter().map(|n| test_doc_id(*n)).collect();
    let mut op = create_doc_op(world, n, None, "combat");
    op["doc"]["engine"] = json!({
        "scene_id": test_doc_id(SCENE), "active": active, "round": 0, "turn": null,
        "turn_control": "owner_may_end", "order": order,
        "movement": { "resource": null, "interpretation": "per_cell", "enforcement": "none" },
        "effect_cleanup": true, "rewind_restore": true, "forward_restore": false,
        "effect_lifecycle": { "onCombatEnd": null, "onTurnEnd": null, "onAdvance": null }
    });
    op
}

/// A combatant of `COMBAT`.
fn combatant(world: Uuid, n: u128, kind: Value) -> Value {
    let mut op = create_doc_op(world, n, Some(COMBAT), "combatant");
    // A player is held to the turn only by a combatant they may read.
    op["doc"]["permissions"] = json!({
        "default": "observer", "users": {}, "property_overrides": {},
        "capabilities": { "by_role": {}, "by_user": {} },
    });
    op["doc"]["engine"] =
        json!({ "kind": kind, "initiative": null, "tiebreak": 0.0, "resources": {} });
    op
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn timed_each_refusal_has_its_reason() {
    let (h, mut gm, owner, mut player) = table().await;
    let ops = json!([
        scene(h.world),
        token(h.world, TOKEN, Some(owner), None, json!({})),
        token(h.world, OTHER, None, None, json!({})),
    ]);
    write(&mut gm, 1, ops).await;
    let moved = walk(&mut player, 2, TOKEN).await;
    let reason = |reply: &Value| (reply["type"].clone(), reply["reason"].clone());
    let refused = |word: &str| (json!("undo_error"), json!(word));

    let wrong = undo(&mut player, 3, &moved, 99).await;
    assert_eq!(reason(&wrong), refused("invalid"), "{wrong}");

    let of_token =
        |token: u128| json!({ "type": "actor", "token_id": test_doc_id(token), "actor_id": null });
    let ops = json!([
        combat(h.world, COMBAT, &[40, 41], false),
        combatant(h.world, 40, of_token(OTHER)),
        combatant(h.world, 41, of_token(TOKEN)),
    ]);
    write(&mut gm, 4, ops).await;
    let start =
        json!({ "type": "combat_start", "request_id": id(5), "combat_id": test_doc_id(COMBAT) });
    send(&mut gm, start).await;
    drain_until_event(&mut gm).await;
    // The start takes the movement rule from the defaults, so the hard rule is set after it.
    let hard = json!({ "resource": "mp", "interpretation": "per_cell", "enforcement": "hard" });
    let was = json!({ "resource": null, "interpretation": "per_cell", "enforcement": "none" });
    let ops = json!([set(COMBAT, "/engine/movement", was, hard)]);
    write(&mut gm, 9, ops).await;
    let off_turn = undo(&mut player, 6, &moved, 2).await;
    assert_eq!(reason(&off_turn), refused("forbidden"), "{off_turn}");

    // A deleted combat cannot come back while another one runs on its scene.
    gm.send(delete_doc(h.world, COMBAT)).await.unwrap();
    let seq = loop {
        let event = next_non_presence_frame(&mut gm).await;
        if event["command"]["ops"][0]["op"] == "delete" {
            break event["command"]["seq"].clone();
        }
    };
    write(
        &mut gm,
        7,
        json!([combat(h.world, SECOND_COMBAT, &[], true)]),
    )
    .await;
    let in_the_way = undo(&mut gm, 8, &seq, 2).await;
    assert_eq!(reason(&in_the_way), refused("conflict"), "{in_the_way}");
    assert!(in_the_way["detail"].is_string());
}
