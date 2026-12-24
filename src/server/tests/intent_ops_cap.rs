//! `ClientMsg::Intent.ops.len()` admission cap.
//!
//! A frame under the byte cap can still carry any number of tiny documents, so the intent handler
//! caps the count: a player's at `MAX_INTENT_DOCS`, the count the frame cap is sized from, and a
//! GM's higher. Both are pinned end-to-end over a real socket.

use futures_util::{SinkExt, StreamExt};
use shadowcat::data::repository::Repository;
use shadowcat_test_support::{self as common, create_doc_op, intent_msg, test_doc_id};

/// Mirrors the private `MAX_INTENT_DOCS`, so the observable wire behavior is pinned against a
/// number that cannot drift from the enforcement site unnoticed.
const MAX_INTENT_DOCS: usize = 16;

/// Mirrors the private `MAX_INTENT_OPS_GM`.
const MAX_INTENT_OPS_GM: usize = 500;

/// Sends one intent creating `count` items over `ws` and returns the frame that answers it.
async fn create_items(h: &common::Harness, ws: &mut common::Ws, count: usize) -> serde_json::Value {
    let _ = ws.next().await; // Welcome
    let ops: Vec<serde_json::Value> = (0..count)
        .map(|i| create_doc_op(h.world, 9_000 + i as u128, None, "item"))
        .collect();
    ws.send(intent_msg(1, serde_json::json!(ops)))
        .await
        .unwrap();
    common::next_non_presence_frame(ws).await
}

/// Asserts that `frame` refuses the intent for carrying more than `limit` operations and that
/// nothing of it was written.
async fn assert_over_cap(h: &common::Harness, frame: serde_json::Value, limit: usize) {
    assert_eq!(frame["type"], "reject", "{frame:?}");
    assert_eq!(frame["reason"], "invalid");
    assert!(
        frame["detail"]
            .as_str()
            .unwrap()
            .contains(&format!("{limit}-op")),
        "detail should cite the limit: {frame:?}"
    );
    assert_eq!(h.repo.get_document(test_doc_id(9_000)).await.unwrap(), None);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn timed_a_gm_intent_over_the_player_cap_is_stored() {
    let h = common::spawn().await;
    let mut ws = h.connect().await;
    let frame = create_items(&h, &mut ws, MAX_INTENT_DOCS + 1).await;
    assert_eq!(frame["type"], "event", "{frame:?}");
    let last = test_doc_id(9_000 + MAX_INTENT_DOCS as u128);
    assert!(h.repo.get_document(last).await.unwrap().is_some());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn timed_a_gm_intent_over_the_gm_cap_is_rejected_before_any_op_is_applied() {
    let h = common::spawn().await;
    let mut ws = h.connect().await;
    let frame = create_items(&h, &mut ws, MAX_INTENT_OPS_GM + 1).await;
    assert_over_cap(&h, frame, MAX_INTENT_OPS_GM).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn timed_a_player_intent_over_the_player_cap_is_rejected() {
    let h = common::spawn().await;
    let (_, cookie) = h.add_player("testuser-player").await;
    let mut ws = h.connect_as(&cookie).await;
    let frame = create_items(&h, &mut ws, MAX_INTENT_DOCS + 1).await;
    assert_over_cap(&h, frame, MAX_INTENT_DOCS).await;
}
