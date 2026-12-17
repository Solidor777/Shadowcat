//! Proof: the notice that background sounds did not fit under the 16-sound limit reaches the GM's
//! connection and no player's.

use shadowcat_test_support as common;

use common::*;
use futures_util::SinkExt;
use shadowcat::data::repository::Repository;
use std::time::Duration;
use uuid::Uuid;

/// The sounds a world plays at once, plus one that does not fit.
const BACKGROUND_SOUNDS: usize = 17;

/// Makes a scene whose background holds `BACKGROUND_SOUNDS` sounds the active scene.
async fn activate_overfull_scene(h: &Harness, gm: &mut Ws) {
    let scene = test_doc_id(701);
    let items: Vec<_> = (0..BACKGROUND_SOUNDS)
        .map(|_| serde_json::json!({ "kind": "sound", "asset": Uuid::new_v4(), "gain": 1.0 }))
        .collect();
    let mut create = create_doc_op(h.world, 701, None, "scene");
    create["doc"]["engine"]["backgroundAudio"] = serde_json::Value::Array(items);
    gm.send(intent_msg(1, serde_json::json!([create])))
        .await
        .unwrap();
    drain_until_type(gm, "event").await;

    let settings = h
        .repo
        .query_documents(h.world, "world-settings")
        .await
        .unwrap()
        .into_iter()
        .next()
        .expect("the join-time seed created world-settings")
        .id;
    gm.send(intent_msg(
        2,
        serde_json::json!([{
            "op": "update",
            "doc_id": settings,
            "changes": [{ "path": "/engine/activeScene", "old": null, "new": scene, "remove": false }],
        }]),
    ))
    .await
    .unwrap();
}

/// A GM and a player are both in the world when the overfull background starts: only the GM is
/// told which limit it hit.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn timed_only_a_gm_connection_is_told_that_background_sounds_did_not_fit() {
    let h = spawn().await;
    let mut gm = h.connect().await;
    drain_until_type(&mut gm, "welcome").await;
    let (_, cookie) = h.add_player("MOCK_USER_A").await;
    let mut player = h.connect_as(&cookie).await;
    drain_until_type(&mut player, "welcome").await;

    activate_overfull_scene(&h, &mut gm).await;

    let notice = tokio::time::timeout(
        Duration::from_secs(10),
        drain_until_type(&mut gm, "audio_error"),
    )
    .await
    .expect("the GM is told");
    let reason = notice["reason"].as_str().unwrap();
    assert!(reason.contains("at most 16 sounds"), "{reason}");
    assert!(
        reason.contains("1 background sound did not start"),
        "{reason}"
    );

    // The notice has been fanned out to every connection; nothing of the kind is queued for the
    // player.
    while let Ok(frame) = tokio::time::timeout(
        Duration::from_millis(500),
        next_non_presence_frame(&mut player),
    )
    .await
    {
        assert_ne!(
            frame["type"], "audio_error",
            "a player must not get the notice"
        );
    }
}
