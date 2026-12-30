//! The checkpoint the server makes before a call changes many documents.

use std::sync::Arc;

use serde_json::{json, Value};
use tempfile::TempDir;

use super::*;
use crate::checkpoint::{BackupFilter, CheckpointStore, CheckpointView, SavedRow};
use crate::data::document::{DocRole, Source};
use crate::test_ids::test_uuid;
use crate::trash::{Trash, TrashRetention};
use crate::ws::conn::merge_intents::handle_merge_intent;
use crate::ws::protocol::{ChangeRef, ClientMsg, MergePushInput, ServerMsg};
use crate::ws::room::undo::{ModuleSource, UndoRefusal, UndoRequest};
use crate::ws::test_support::no_assets;

/// A world whose room makes checkpoints.
struct Big {
    /// The repository.
    repo: SqliteRepository,
    /// The world.
    world: Uuid,
    /// Its GM.
    gm: PermissionContext,
    /// The room.
    room: Arc<Room>,
    /// The store.
    store: Arc<CheckpointStore>,
    /// The folder that holds the store's.
    dir: TempDir,
}

/// A mock document of the world.
fn note(world: Uuid, id: u128) -> Document {
    let mut doc = crate::data::document::tests::world_scoped_doc(world, test_uuid(id), "mock-note");
    doc.permissions.default = DocRole::Observer;
    doc.system = json!({ "hp": 1 });
    doc
}

/// The ids of `count` documents from `from` on.
fn ids(from: u128, count: u128) -> impl Iterator<Item = u128> {
    from..from + count
}

/// A scene with `walls` walls in it.
fn walled(world: Uuid, scene: u128, walls: u128) -> Vec<Document> {
    let wdoc = crate::data::document::tests::world_scoped_doc;
    let mut held = wdoc(world, test_uuid(scene), "scene");
    held.engine = Some(json!({
        "grid": { "kind": "square", "size": 100 }, "levels": [], "backgroundAudio": []
    }));
    let mut docs = vec![held];
    for id in ids(scene + 1, walls) {
        let mut wall = wdoc(world, test_uuid(id), "wall");
        wall.parent_id = Some(test_uuid(scene));
        wall.engine = Some(json!({
            "seg": { "x1": 0, "y1": 0, "x2": 100, "y2": 0 }, "blocksSight": true
        }));
        docs.push(wall);
    }
    docs
}

/// A token on `scene`.
fn token(world: Uuid, id: u128, scene: u128, actor: Option<u128>) -> Document {
    let mut doc = crate::data::document::tests::world_scoped_doc(world, test_uuid(id), "token");
    doc.parent_id = Some(test_uuid(scene));
    doc.engine = Some(token_engine(50.0, 50.0));
    if let Some(actor) = actor {
        doc.engine.as_mut().unwrap()["actor_id"] = json!(test_uuid(actor));
    }
    doc
}

/// A world that holds what `seed` makes, stored without the room.
async fn big(seed: impl FnOnce(Uuid) -> Vec<Document>) -> Big {
    let (repo, world, gm) = repo_with_world().await;
    let ops: Vec<Operation> = seed(world)
        .into_iter()
        .map(|doc| Operation::Create { doc })
        .collect();
    if !ops.is_empty() {
        repo.apply_intent(&gm, world, ops, 1, WriteOrigin::Client)
            .await
            .unwrap();
    }
    let dir = TempDir::new().unwrap();
    let trash = Arc::new(Trash::new(
        dir.path().join("bin"),
        TrashRetention::default(),
    ));
    let store = Arc::new(CheckpointStore::new(dir.path().join("root"), trash));
    let registry = RoomRegistry::new();
    registry.set_checkpoints(store.clone());
    let room = registry.get_or_create(&repo, world).await.unwrap().unwrap();
    Big {
        repo,
        world,
        gm,
        room,
        store,
        dir,
    }
}

impl Big {
    /// The document as it is stored.
    async fn stored(&self, id: u128) -> Document {
        let found = self.repo.get_document(test_uuid(id)).await.unwrap();
        found.expect("the document is there")
    }

    /// An update that writes `new` at `path` over the stored value.
    async fn update(&self, id: u128, path: &str, new: Value) -> Operation {
        let now = serde_json::to_value(self.stored(id).await).unwrap();
        Operation::Update {
            doc_id: test_uuid(id),
            changes: vec![FieldChange {
                remove: false,
                path: path.into(),
                old: now.pointer(path).cloned().unwrap_or(Value::Null),
                new,
            }],
        }
    }

    /// Updates that write `hp` on every one of these.
    async fn hp(&self, which: impl Iterator<Item = u128>, hp: i64) -> Vec<Operation> {
        let mut ops = Vec::new();
        for id in which {
            ops.push(self.update(id, "/system/hp", json!(hp)).await);
        }
        ops
    }

    /// Sends a change as the GM.
    async fn publish(&self, ops: Vec<Operation>) -> Result<Command, DataError> {
        self.room
            .publish(&self.repo, &self.gm, ops, 2, WriteOrigin::Client)
            .await
    }

    /// The checkpoints of the world.
    async fn checkpoints(&self) -> Vec<CheckpointView> {
        let filter = BackupFilter {
            limit: 100,
            ..BackupFilter::default()
        };
        let rows = self.store.list(self.world, &filter).await.unwrap().rows;
        rows.into_iter()
            .filter_map(|row| match row {
                SavedRow::Checkpoint(view) => Some(view),
                _ => None,
            })
            .collect()
    }

    /// `hp` of document `id` as `checkpoint` holds it.
    async fn held_hp(&self, checkpoint: &CheckpointView, id: u128) -> Value {
        let entries = self.store.entries(self.world, checkpoint.id).await.unwrap();
        let entry = entries
            .iter()
            .find(|e| e.document == test_uuid(id))
            .unwrap();
        let saved = self.store.read(self.world, entry.backup).await.unwrap();
        saved.document.system["hp"].clone()
    }

    /// Puts a file where the store's folder is, so that nothing can be saved. The saved
    /// checkpoints are moved out one by one first: Windows refuses to rename a folder while any
    /// program, a virus scan for one, has a file in it open, but lets the file itself be moved.
    fn break_store(&self) {
        let root = self.dir.path().join("root");
        if root.exists() {
            let saved = root.join(self.world.to_string()).join("checkpoints");
            for file in std::fs::read_dir(saved).unwrap() {
                let file = file.unwrap();
                std::fs::rename(file.path(), self.dir.path().join(file.file_name())).unwrap();
            }
            std::fs::rename(&root, self.dir.path().join("aside")).unwrap();
        }
        std::fs::write(root, b"in the way").unwrap();
    }

    /// Takes that file away, so that the store can save again. Earlier checkpoints stay away.
    fn mend_store(&self) {
        let root = self.dir.path().join("root");
        std::fs::rename(root, self.dir.path().join("file")).unwrap();
    }

    /// Asks for `change` to be put back.
    async fn put_back(&self, change: ChangeRef) -> Result<(), UndoRefusal> {
        let cache = Arc::new(crate::modules::ModuleScanCache::new());
        let modules = ModuleSource {
            dir: self.dir.path(),
            cache: &cache,
        };
        let request = UndoRequest {
            request_id: Uuid::new_v4(),
            change,
            ts: 3,
        };
        let done = self
            .room
            .put_back(&self.repo, &self.gm, modules, no_assets(), request);
        done.await.map(|_| ())
    }

    /// Sends a change that can be put back.
    async fn intent(&self, ops: Vec<Operation>) -> ChangeRef {
        let change = Uuid::new_v4();
        let sent =
            self.room
                .publish_intent(&self.repo, &self.gm, change, ops, 2, WriteOrigin::Client);
        ChangeRef {
            seq: sent.await.unwrap().seq,
            change,
        }
    }

    /// How many documents `checkpoint` holds.
    async fn held_count(&self, checkpoint: &CheckpointView) -> usize {
        let entries = self.store.entries(self.world, checkpoint.id).await.unwrap();
        entries.len()
    }
}

#[tokio::test]
async fn a_call_over_100_documents_makes_a_checkpoint_first() {
    let h = big(|world| {
        let mut docs: Vec<_> = ids(1000, 101).map(|id| note(world, id)).collect();
        docs.extend(walled(world, 1, 100));
        docs
    })
    .await;
    let ops = h.hp(ids(1000, 100), 2).await;
    h.publish(ops).await.unwrap();
    assert!(h.checkpoints().await.is_empty());

    let new = ids(5000, 200).map(|id| Operation::Create {
        doc: note(h.world, id),
    });
    h.publish(new.collect()).await.unwrap();
    assert!(h.checkpoints().await.is_empty());

    let ops = h.hp(ids(1000, 101), 3).await;
    h.publish(ops).await.unwrap();
    let made = h.checkpoints().await;
    assert_eq!(made.len(), 1);
    assert_eq!(h.held_count(&made[0]).await, 101);
    assert_eq!(h.held_hp(&made[0], 1000).await, json!(2));

    let scene = h.stored(1).await;
    h.publish(vec![Operation::Delete { doc: scene }])
        .await
        .unwrap();
    assert_eq!(h.checkpoints().await.len(), 2);
}

#[tokio::test]
async fn what_the_server_adds_is_counted() {
    for (linked, expected) in [(99, 0), (100, 1)] {
        let picture = json!({
            "kind": "image", "asset": "11111111-1111-1111-1111-111111111111"
        });
        let h = big(|world| {
            let wdoc = crate::data::document::tests::world_scoped_doc;
            let mut actor = wdoc(world, test_uuid(2000), "actor");
            actor.engine = Some(json!({
                "displayName": "Goblin", "visual": picture,
                "size": { "w": 1.0, "h": 1.0 }, "shape": "square",
                "faction": null, "conditions": [], "prototype": false
            }));
            let mut docs = vec![actor];
            docs.extend(walled(world, 1, 0));
            docs.extend(ids(1000, linked).map(|id| token(world, id, 1, Some(2000))));
            docs
        })
        .await;
        let pool = json!({
            "kind": "randomVariant",
            "filter": { "folder": null, "tags": [] },
            "fallback": picture,
        });
        let op = h.update(2000, "/engine/visual", pool).await;
        h.publish(vec![op]).await.unwrap();
        assert_eq!(h.checkpoints().await.len(), expected, "{linked} tokens");

        let h = big(|world| walled(world, 1, linked)).await;
        let op = h.update(1, "/engine/wallsVisible", json!(true)).await;
        h.publish(vec![op]).await.unwrap();
        assert_eq!(h.checkpoints().await.len(), expected, "{linked} walls");
    }
}

#[tokio::test]
async fn an_undo_whose_checkpoint_fails_can_be_tried_again() {
    let h = big(|world| ids(1000, 101).map(|id| note(world, id)).collect()).await;
    let ops = h.hp(ids(1000, 101), 2).await;
    let changed = h.intent(ops).await;
    h.break_store();
    let refused = h.put_back(changed).await;
    assert!(
        matches!(refused, Err(UndoRefusal::NotNow(_))),
        "{refused:?}"
    );
    assert_eq!(h.stored(1000).await.system["hp"], json!(2));
    h.mend_store();
    h.put_back(changed).await.unwrap();
    assert_eq!(h.stored(1000).await.system["hp"], json!(1));
}

#[tokio::test]
async fn a_refused_large_call_makes_no_checkpoint() {
    let h = big(|world| ids(1000, 101).map(|id| note(world, id)).collect()).await;
    let mut ops = h.hp(ids(1000, 101), 2).await;
    if let Operation::Update { changes, .. } = &mut ops[100] {
        changes[0].old = json!(9);
    }
    let refused = h.publish(ops).await;
    assert!(
        matches!(refused, Err(DataError::Conflict(_))),
        "{refused:?}"
    );
    assert!(h.checkpoints().await.is_empty());
}

#[tokio::test]
async fn a_large_call_whose_checkpoint_fails_is_refused() {
    let h = big(|world| ids(1000, 101).map(|id| note(world, id)).collect()).await;
    h.break_store();
    let ops = h.hp(ids(1000, 101), 2).await;
    let refused = h.publish(ops).await;
    assert!(matches!(refused, Err(DataError::NoBackup)), "{refused:?}");
    assert_eq!(h.stored(1000).await.system["hp"], json!(1));
}

/// A template and `copies` copies of it, the copies from id 1000 on; the template's `hp` has
/// moved on from theirs.
async fn template_with(copies: u128) -> Big {
    let h = big(|world| {
        let template = note(world, 1);
        let mut docs = vec![template];
        for id in ids(1000, copies) {
            let mut copy = note(world, id);
            copy.source = Some(Source {
                id: test_uuid(1),
                pack: None,
                version: 1,
            });
            docs.push(copy);
        }
        docs
    })
    .await;
    let ops = h.hp(ids(1, 1), 2).await;
    h.publish(ops).await.unwrap();
    h
}

/// Pushes the template to its copies.
async fn push(h: &Big) -> ServerMsg {
    let frame = ClientMsg::MergePush(MergePushInput {
        request_id: test_uuid(9),
        template_id: test_uuid(1),
        resolutions: None,
    });
    let reply = handle_merge_intent(&h.room, &h.repo, &h.gm, frame, 3);
    reply.await.expect("a reply")
}

#[tokio::test]
async fn a_push_to_101_copies_makes_a_checkpoint_before_it_starts() {
    let h = template_with(100).await;
    let done = push(&h).await;
    assert!(matches!(done, ServerMsg::MergeResult(_)), "{done:?}");
    assert_eq!(h.stored(1099).await.system["hp"], json!(2));
    assert!(h.checkpoints().await.is_empty());

    let h = template_with(101).await;
    let done = push(&h).await;
    assert!(matches!(done, ServerMsg::MergeResult(_)), "{done:?}");
    let made = h.checkpoints().await;
    assert_eq!(made.len(), 1);
    assert_eq!(h.held_count(&made[0]).await, 101);
    for id in ids(1000, 101) {
        assert_eq!(h.held_hp(&made[0], id).await, json!(1));
        assert_eq!(h.stored(id).await.system["hp"], json!(2));
    }

    let h = template_with(101).await;
    h.break_store();
    let refused = push(&h).await;
    assert!(
        matches!(refused, ServerMsg::MergeError { .. }),
        "{refused:?}"
    );
    for id in ids(1000, 101) {
        assert_eq!(h.stored(id).await.system["hp"], json!(1));
    }
}
