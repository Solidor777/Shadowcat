//! What one change to many documents costs the database.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use super::*;

/// How many steps of its programs the database takes for each document when `n` walls are created,
/// updated, moved to another scene and deleted with that scene, each in one change of a world that
/// holds nothing else.
async fn steps_per_document(n: u128) -> [(&'static str, u64); 4] {
    let r = repo().await;
    let (w, ctx) = gm_world(&r).await;
    let steps = Arc::new(AtomicU64::new(0));
    let counted = steps.clone();
    // The writer pool holds one connection, so every statement of a write is counted.
    let mut conn = r.pool.acquire().await.unwrap();
    let mut handle = conn.lock_handle().await.unwrap();
    handle.set_progress_handler(1, move || {
        counted.fetch_add(1, Ordering::Relaxed);
        true
    });
    drop(handle);
    drop(conn);

    let apply = |ops| async {
        steps.store(0, Ordering::Relaxed);
        r.apply_intent(&ctx, w, ops, 1, WriteOrigin::Client)
            .await
            .unwrap();
        steps.load(Ordering::Relaxed) / n as u64
    };
    let scenes = [1, 2].map(|id| singleton_test_doc(id, w, "scene"));
    apply(scenes.clone().map(|doc| Operation::Create { doc }).into()).await;
    let walls = (0..n).map(|i| Document {
        parent_id: Some(scenes[0].id),
        ..singleton_test_doc(100 + i, w, "wall")
    });
    let walls: Vec<Document> = walls.collect();
    let create = walls.iter().cloned().map(|doc| Operation::Create { doc });
    let update = walls.iter().map(|wall| Operation::Update {
        doc_id: wall.id,
        changes: vec![FieldChange {
            remove: false,
            path: "/system".into(),
            old: serde_json::json!({}),
            new: serde_json::json!({ "text": "a mossy wall" }),
        }],
    });
    let to_other = walls.iter().map(|wall| Operation::Move {
        doc_id: wall.id,
        parent_id: Some(scenes[1].id),
        old_parent_id: Some(scenes[0].id),
    });
    let delete = Operation::Delete {
        doc: scenes[1].clone(),
    };
    [
        ("create", apply(create.collect()).await),
        ("update", apply(update.collect()).await),
        ("move", apply(to_other.collect()).await),
        ("delete", apply(vec![delete]).await),
    ]
}

#[tokio::test]
async fn a_document_costs_the_same_in_a_change_of_many() {
    let few = steps_per_document(40).await;
    let many = steps_per_document(400).await;
    for ((kind, few), (_, many)) in few.into_iter().zip(many) {
        assert!(few > 0, "{kind}: nothing was counted");
        assert!(
            many <= few * 3 / 2,
            "{kind}: {few} steps for each of 40 documents, {many} for each of 400"
        );
    }
}
