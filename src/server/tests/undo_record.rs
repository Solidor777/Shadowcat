//! Which writes keep a record of what they did (`StoredCommand::undo`): the ones a person or a
//! program made themselves, and no other. A program's carries its key.

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use shadowcat::data::snapshot::StoredCommand;
use shadowcat::data::undo_record::UndoKind;
use shadowcat_test_support::agent::{call, key_of};
use shadowcat_test_support::{self as common, test_doc_id, Harness, Ws};
use tokio_tungstenite::tungstenite::Message;

/// The scene of the test world.
const SCENE: u128 = 1;

/// A document with the smallest body its type allows, in the scene when `inside`.
fn doc(h: &Harness, id: u128, doc_type: &str, inside: bool) -> Value {
    common::create_doc_op(h.world, id, inside.then_some(SCENE), doc_type)["doc"].take()
}

/// Sends `message` from the browser and returns, for each of the next `count` changes it hears of, the
/// kind of the record in the event log, or `null`.
async fn records(h: &Harness, tab: &mut Ws, message: Value, count: usize) -> Vec<Value> {
    let text = Message::Text(message.to_string());
    tab.send(text).await.unwrap();
    let mut kinds = Vec::new();
    while kinds.len() < count {
        let frame = tab.next().await.unwrap().unwrap();
        let frame: Value = serde_json::from_str(frame.to_text().unwrap()).unwrap();
        assert_ne!(frame["type"], "reject", "{message}: {frame}");
        if frame["type"] == "event" {
            let row: String =
                sqlx::query_scalar("SELECT command_json FROM world_events WHERE seq = ?")
                    .bind(frame["command"]["seq"].as_i64())
                    .fetch_one(h.repo.pool())
                    .await
                    .unwrap();
            let stored = StoredCommand::from_stored_json(&row).unwrap();
            kinds.push(serde_json::to_value(stored.undo.map(|undo| undo.kind)).unwrap());
        }
    }
    kinds
}

/// The change that renames a document that has no name.
fn rename(id: u128) -> Value {
    json!({ "ops": [{ "op": "update", "doc_id": test_doc_id(id), "changes": [
        { "path": "/name", "old": null, "new": "Mira" },
    ] }] })
}

#[tokio::test(flavor = "multi_thread")]
async fn undo_record_only_for_a_change_someone_made() {
    let h = common::spawn().await;
    let key = key_of(&h, &h.cookie).await;
    let mut tab = h.connect().await;
    let mut template = doc(&h, 2, "item", false);
    template["system"] = json!({ "weight": 2 });
    let mut copy = doc(&h, 3, "item", false);
    copy["source"] = json!({ "id": test_doc_id(2), "pack": null, "version": 1 });
    let mut token = doc(&h, 4, "token", true);
    (token["engine"]["x"], token["engine"]["y"]) = (json!(50.0), json!(50.0));
    let mut trap = doc(&h, 5, "region", true);
    trap["engine"]["shape"]["points"] = json!([100.0, 0.0, 200.0, 100.0]);
    let effect = json!({ "type": "chat_notice", "text": "It creaks", "audience": "public" });
    trap["engine"]["triggers"] = json!([{ "on": "enter", "effect": effect }]);
    let mut combat = doc(&h, 8, "combat", false);
    combat["engine"] = json!({
        "scene_id": test_doc_id(SCENE), "active": false, "round": 0, "turn": null,
        "turn_control": "owner_may_end", "order": [test_doc_id(9)],
        "movement": { "resource": null, "interpretation": "per_cell", "enforcement": "none" },
        "effect_cleanup": true, "rewind_restore": true, "forward_restore": false,
        "effect_lifecycle": {},
    });
    let mut fighter = doc(&h, 9, "combatant", false);
    fighter["parent_id"] = json!(test_doc_id(8));
    fighter["engine"] = json!({
        "kind": { "type": "actor", "token_id": test_doc_id(4), "actor_id": null },
        "initiative": 1.0, "tiebreak": 0.0, "resources": {},
    });
    let docs = [
        doc(&h, SCENE, "scene", false),
        template,
        copy,
        token,
        trap,
        doc(&h, 6, "actor", false),
        doc(&h, 7, "actor", false),
        combat,
        fighter,
    ];
    let ops: Vec<Value> = docs
        .iter()
        .map(|doc| json!({ "op": "create", "doc": doc }))
        .collect();
    let message = |kind: &str, id: &str, mut body: Value| {
        body["type"] = json!(kind);
        body[id] = json!(test_doc_id(99));
        body
    };

    let sent = message("intent", "intent_id", json!({ "ops": ops }));
    assert_eq!(records(&h, &mut tab, sent, 1).await, ["own"]);
    let sent = message("intent", "intent_id", rename(6));
    assert_eq!(records(&h, &mut tab, sent, 1).await, ["own"]);
    // The walk, then what the trap says.
    let walk = json!({
        "scene": test_doc_id(SCENE),
        "moves": [{ "token_id": test_doc_id(4), "path": [[50.0, 50.0], [150.0, 50.0]] }],
    });
    let sent = message("move_request", "request_id", walk);
    let made = records(&h, &mut tab, sent, 2).await;
    assert_eq!(made, [json!("move"), Value::Null]);
    let pull = json!({ "child_id": test_doc_id(3) });
    let sent = message("merge_pull", "request_id", pull);
    assert_eq!(records(&h, &mut tab, sent, 1).await, ["merge"]);
    let say = json!({ "channel": "general", "content": "Hello" });
    let sent = message("send_message", "request_id", say);
    assert_eq!(records(&h, &mut tab, sent, 1).await, [Value::Null]);
    let start = json!({ "combat_id": test_doc_id(8) });
    let sent = message("combat_start", "request_id", start);
    assert_eq!(records(&h, &mut tab, sent, 1).await, [Value::Null]);

    // The same change by a program with the person's key is recorded as the key's.
    let last = "SELECT command_json FROM world_events ORDER BY seq DESC LIMIT 1";
    call(&h, &key, "intent", rename(7)).await;
    let row: String = sqlx::query_scalar(last)
        .fetch_one(h.repo.pool())
        .await
        .unwrap();
    assert!(row.contains("Mira"));
    let stored = StoredCommand::from_stored_json(&row).unwrap();
    assert!(stored.key.is_some());
    assert_eq!(stored.undo.map(|undo| undo.kind), Some(UndoKind::Own));
}
