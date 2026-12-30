//! `change_undo` and `change_redo`: a program takes back and repeats the changes of its own key, and
//! those alone.

use serde_json::{json, Value};
use shadowcat::data::repository::Repository;
use shadowcat_test_support::agent::{call, key_of, refusal};
use shadowcat_test_support::{self as common, test_doc_id, Harness};

/// A world with the documents `1..=3`, made by the person's tab, and two keys of the person.
async fn world() -> (Harness, String, String) {
    let h = common::spawn().await;
    let keys = (key_of(&h, &h.cookie).await, key_of(&h, &h.cookie).await);
    let mut tab = h.connect().await;
    let ops: Vec<Value> = (1..=3)
        .map(|id| common::create_doc_op(h.world, id, None, "actor"))
        .collect();
    tab_change(&mut tab, 1, json!(ops)).await;
    (h, keys.0, keys.1)
}

/// Sends a change from the person's tab and returns its number.
async fn tab_change(tab: &mut common::Ws, n: u64, ops: Value) -> i64 {
    use futures_util::SinkExt;
    tab.send(common::intent_msg(n, ops)).await.unwrap();
    loop {
        let event = common::drain_until_event(tab).await;
        if event["intent_id"] == uuid::Uuid::from_u128(u128::from(n)).to_string() {
            return event["command"]["seq"].as_i64().unwrap();
        }
    }
}

/// The operations that write `new` over the name `old` of document `id`.
fn rename(id: u128, old: Option<&str>, new: &str) -> Value {
    json!([{ "op": "update", "doc_id": test_doc_id(id), "changes": [
        { "path": "/name", "old": old, "new": new },
    ] }])
}

/// The key renames document `id`.
async fn key_renames(h: &Harness, key: &str, id: u128, old: Option<&str>, new: &str) {
    call(h, key, "intent", json!({ "ops": rename(id, old, new) })).await;
}

/// The stored name of document `id`.
async fn name(h: &Harness, id: u128) -> Option<String> {
    let doc = h.repo.get_document(test_doc_id(id)).await.unwrap();
    doc.unwrap().name
}

/// The kinds of the warnings an answer carries.
fn warnings(answer: &Value) -> Vec<&str> {
    let told = answer["reply"]["warnings"].as_array().unwrap();
    told.iter().map(|w| w["kind"].as_str().unwrap()).collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn timed_a_key_takes_back_and_repeats_its_own_changes_alone() {
    let (h, key, other) = world().await;
    key_renames(&h, &key, 1, None, "Mira").await;
    key_renames(&h, &other, 2, None, "Brin").await;
    let mut tab = h.connect().await;
    tab_change(&mut tab, 2, rename(3, None, "Cato")).await;

    call(&h, &key, "change_undo", json!({})).await;
    assert_eq!(name(&h, 1).await, None);
    assert_eq!(name(&h, 2).await.as_deref(), Some("Brin"));
    assert_eq!(name(&h, 3).await.as_deref(), Some("Cato"));
    let none = refusal(&h, &key, "change_undo", json!({})).await;
    assert!(none.to_string().contains("nothing to undo"), "{none}");

    call(&h, &key, "change_redo", json!({})).await;
    assert_eq!(name(&h, 1).await.as_deref(), Some("Mira"));
    let none = refusal(&h, &key, "change_redo", json!({})).await;
    assert!(none.to_string().contains("nothing to redo"), "{none}");

    // A new change of the key leaves nothing to redo.
    call(&h, &key, "change_undo", json!({})).await;
    key_renames(&h, &key, 1, None, "Dara").await;
    let none = refusal(&h, &key, "change_redo", json!({})).await;
    assert!(none.to_string().contains("nothing to redo"), "{none}");
}

#[tokio::test(flavor = "multi_thread")]
async fn timed_a_change_with_nothing_left_to_take_back_is_passed_over() {
    let (h, key, _) = world().await;
    key_renames(&h, &key, 1, None, "Mira").await;
    key_renames(&h, &key, 2, None, "Brin").await;
    // The person overwrites the first and deletes the second.
    let mut tab = h.connect().await;
    tab_change(&mut tab, 2, rename(1, Some("Mira"), "Cato")).await;
    let mut gone = common::create_doc_op(h.world, 2, None, "actor");
    gone["op"] = json!("delete");
    gone["doc"] = serde_json::to_value(h.repo.get_document(test_doc_id(2)).await.unwrap()).unwrap();
    tab_change(&mut tab, 3, json!([gone])).await;

    // The older change goes back, and both what was passed over and what it took are told.
    let answer = call(&h, &key, "change_undo", json!({})).await;
    assert_eq!(name(&h, 1).await, None);
    let told = warnings(&answer);
    assert!(told.contains(&"passed_over"), "{answer}");
    assert!(told.contains(&"changed_since"), "{answer}");
}

#[tokio::test(flavor = "multi_thread")]
async fn timed_a_key_holds_100_changes_and_uses_up_none_of_the_persons() {
    let (h, key, _) = world().await;
    let mut tab = h.connect().await;
    let theirs = tab_change(&mut tab, 2, rename(3, None, "Cato")).await;
    let mut old = None;
    for n in 0..101 {
        let new = format!("name {n}");
        key_renames(&h, &key, 1, old.as_deref(), &new).await;
        old = Some(new);
    }

    for _ in 0..100 {
        call(&h, &key, "change_undo", json!({})).await;
    }
    refusal(&h, &key, "change_undo", json!({})).await;
    assert_eq!(name(&h, 1).await.as_deref(), Some("name 0"));

    use futures_util::SinkExt;
    let request = uuid::Uuid::from_u128(3);
    let undo = json!({
        "type": "undo_change", "request_id": request, "seq": theirs,
        "change": uuid::Uuid::from_u128(2),
    });
    let text = tokio_tungstenite::tungstenite::Message::Text(undo.to_string());
    tab.send(text).await.unwrap();
    let answer = common::drain_until_type(&mut tab, "undo_result").await;
    assert_eq!(answer["request_id"], request.to_string());
    assert_eq!(name(&h, 3).await, None);
}
