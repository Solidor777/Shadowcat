//! Proof: a world's music survives its last person leaving for a moment. The connection handler
//! starts the empty-world period when the last connection closes and the room stays registered
//! for it, so someone coming back inside the period finds the same sound still playing.

use shadowcat_test_support as common;

use common::*;
use futures_util::SinkExt;
use shadowcat::data::repository::Repository;
use std::time::Duration;
use tokio_tungstenite::tungstenite::Message;
use uuid::Uuid;

/// The ids of the world's playing entries, read from the stored `audio-state` document.
async fn playing_ids(h: &Harness) -> Vec<String> {
    let doc = h
        .repo
        .query_documents(h.world, "audio-state")
        .await
        .unwrap()
        .into_iter()
        .next()
        .expect("the join-time seed created the audio-state document");
    doc.engine.unwrap()["playing"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["id"].as_str().unwrap().to_string())
        .collect()
}

/// Waits until `ready` holds, polling the real clock.
async fn eventually(what: &str, mut ready: impl FnMut() -> bool) {
    for _ in 0..100 {
        if ready() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("{what}");
}

/// The GM starts a looping sound and leaves. The room stays registered, and a return within the
/// period finds the same entry (an entry restarted by the entry rule would carry a new id).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn timed_the_music_is_still_playing_when_the_gm_comes_back_within_the_period() {
    let h = spawn().await;
    let mut gm = h.connect().await;
    drain_until_type(&mut gm, "welcome").await;
    gm.send(Message::Text(
        serde_json::json!({
            "type": "audio_transport",
            "op": {
                "type": "play",
                "asset": Uuid::new_v4(),
                "channel": "ambience",
                "loop": true,
            },
        })
        .to_string(),
    ))
    .await
    .unwrap();
    let mut ids = Vec::new();
    for _ in 0..100 {
        ids = playing_ids(&h).await;
        if !ids.is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(ids.len(), 1, "the sound started");

    gm.close(None).await.unwrap();
    drop(gm);
    let room =
        h.ws.rooms
            .get(h.world)
            .expect("the room exists while the GM is in");
    eventually("the room never saw the GM leave", || {
        room.presence_online().is_empty()
    })
    .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(
        h.ws.rooms.get(h.world).is_some(),
        "an empty room inside the period stays registered"
    );

    let mut back = h.connect().await;
    drain_until_type(&mut back, "welcome").await;
    assert_eq!(playing_ids(&h).await, ids, "the same sound still plays");
}
