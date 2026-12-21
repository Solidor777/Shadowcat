//! The record of what a person's own change did (`UndoRecord`), as `apply_correlated_intent` writes
//! it into the event log.

use super::token_art::{actor_with, image, linked_token, pool, seed_asset};
use super::*;
use crate::data::membership::PermissionContext;
use crate::data::undo_record::{UndoKind, UndoRecord};

/// Writes `ops` as the GM's own change and returns its record.
async fn own(
    r: &SqliteRepository,
    ctx: &PermissionContext,
    w: Uuid,
    ops: Vec<Operation>,
) -> UndoRecord {
    let tag = WriteTag {
        undo: Some(UndoKind::Own),
        ..WriteTag::default()
    };
    r.apply_correlated_intent(ctx, w, ops, 1, WriteOrigin::Client, tag)
        .await
        .unwrap()
        .stored
        .undo
        .unwrap()
}

/// The change that sets one value of a document.
fn set(doc_id: Uuid, path: &str, old: serde_json::Value, new: serde_json::Value) -> Operation {
    Operation::Update {
        doc_id,
        changes: vec![FieldChange {
            remove: false,
            path: path.into(),
            old,
            new,
        }],
    }
}

/// Creates `docs` and checks that a change that only creates has nothing in its record.
async fn create(r: &SqliteRepository, ctx: &PermissionContext, w: Uuid, docs: &[&Document]) {
    let ops = docs.iter().map(|doc| Operation::Create {
        doc: (*doc).clone(),
    });
    let record = own(r, ctx, w, ops.collect()).await;
    assert!(record.docs.is_empty() && record.by_server.is_empty() && record.files.is_empty());
}

/// The traced documents with the paths of their entries.
fn paths(record: &UndoRecord) -> Vec<(Uuid, Vec<&str>)> {
    record
        .docs
        .iter()
        .map(|doc| {
            (
                doc.doc,
                doc.fields.iter().map(|f| f.path.as_str()).collect(),
            )
        })
        .collect()
}

#[tokio::test]
async fn what_the_server_added_is_marked() {
    let r = repo().await;
    let (w, ctx) = gm_world(&r).await;

    // A new picture of an actor, and the tokens that follow it.
    let art = seed_asset(&r, w, None, &["goblin"]).await;
    let actor = actor_with(w, image(art));
    let tokens = [1, 2].map(|_| linked_token(w, actor.id, None));
    create(&r, &ctx, w, &[&actor, &tokens[0], &tokens[1]]).await;
    let picture = |visual| serde_json::to_value(visual).unwrap();
    let drawn = picture(pool(None, &["goblin"], art));
    let repaint = set(actor.id, "/engine/visual", picture(image(art)), drawn);
    let record = own(&r, &ctx, w, vec![repaint]).await;
    let mut ids = tokens.map(|token| token.id);
    ids.sort_by_key(Uuid::to_string);
    assert_eq!(record.by_server, ids);
    // Both pictures are objects, so the trace names each key that differs.
    let visual = ["asset", "kind", "fallback", "filter"];
    let visual = visual.map(|key| format!("/engine/visual/{key}"));
    let visual = visual.iter().map(String::as_str).collect();
    assert_eq!(
        paths(&record),
        [
            (actor.id, visual),
            (ids[0], vec!["/engine/overrides"]),
            (ids[1], vec!["/engine/overrides"]),
        ]
    );

    // Tables that leave a deleted folder.
    let shelf = table_folder_doc(10, w, "shelf", None);
    let table = table_doc(11, w, Some(shelf.id));
    create(&r, &ctx, w, &[&shelf, &table]).await;
    let record = own(&r, &ctx, w, vec![Operation::Delete { doc: shelf }]).await;
    assert_eq!(record.by_server, [table.id]);
    assert!(record.docs.is_empty());

    // Files that leave a deleted folder, which holds another one.
    let top = folder_doc(20, w, "top", None);
    let inner = folder_doc(21, w, "inner", Some(top.id));
    create(&r, &ctx, w, &[&top, &inner]).await;
    let deep = seed_asset(&r, w, Some(inner.id), &[]).await;
    let record = own(&r, &ctx, w, vec![Operation::Delete { doc: top.clone() }]).await;
    let files: Vec<_> = record.files.iter().map(|f| (f.folder, f.to)).collect();
    assert_eq!(files, [(inner.id, Some(top.id)), (top.id, None)]);
    assert!(record.files.iter().all(|f| f.assets == [deep]));

    // The walls of a scene that shows them now.
    let mut scene = singleton_test_doc(30, w, "scene");
    scene.engine.as_mut().unwrap()["wallsVisible"] = serde_json::json!(false);
    let mut wall = singleton_test_doc(31, w, "wall");
    wall.parent_id = Some(scene.id);
    create(&r, &ctx, w, &[&scene, &wall]).await;
    let show = set(
        scene.id,
        "/engine/wallsVisible",
        serde_json::json!(false),
        serde_json::json!(true),
    );
    let record = own(&r, &ctx, w, vec![show]).await;
    assert_eq!(record.by_server, [wall.id]);
    assert_eq!(
        paths(&record),
        [
            (scene.id, vec!["/engine/wallsVisible"]),
            (wall.id, vec!["/permissions/default"]),
        ]
    );
}

#[tokio::test]
async fn a_row_without_a_record_still_loads() {
    let r = repo().await;
    let (w, ctx) = gm_world(&r).await;
    let actor = world_doc(1, w, serde_json::json!({ "hp": 1 }));
    let made = vec![Operation::Create { doc: actor.clone() }];
    r.apply_intent(&ctx, w, made, 1, WriteOrigin::Client)
        .await
        .unwrap();
    let hit = |old: i32, new: i32| {
        set(
            actor.id,
            "/system/hp",
            serde_json::json!(old),
            serde_json::json!(new),
        )
    };
    let record = own(&r, &ctx, w, vec![hit(1, 2)]).await;

    let rows = sqlx::query("SELECT command_json FROM world_events WHERE world_id = ? ORDER BY seq")
        .bind(w.to_string())
        .fetch_all(r.pool())
        .await
        .unwrap();
    let rows: Vec<String> = rows.iter().map(|row| row.get("command_json")).collect();
    assert!(!rows[0].contains("\"undo\""), "{}", rows[0]);
    let read = |row: &str| StoredCommand::from_stored_json(row).unwrap();
    assert_eq!(read(&rows[0]).undo, None);
    assert_eq!(read(&rows[1]).undo, Some(record));
}
