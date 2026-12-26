//! `Room::restore`: documents, or a whole world, put back as a backup holds them.

use std::sync::Arc;

use serde_json::{json, Value};
use tempfile::TempDir;

use super::region_triggers::{move_token, place_region, region_notices};
use super::*;
use crate::chat::{build_message_doc, Audience, MessageDraft, MessageKind, Segment};
use crate::checkpoint::{BackupFilter, BackupScope, CheckpointStore, Made, MakeBackup, SavedRow};
use crate::data::asset::{Asset, AssetMeta};
use crate::data::document::{
    CapabilityRequirement, ContractDeclaration, DocRole, Source, Visibility,
};
use crate::data::repository::SavedDocument;
use crate::data::sqlite::world_settings_keys;
use crate::data::world_seed::{is_document_to_back_up, missing_config_ops};
use crate::test_ids::test_uuid;
use crate::trash::{Trash, TrashRetention};
use crate::ws::room::{RestoreOf, RestoreReport};
use crate::ws::test_support::token_engine;

/// A world with a GM and a player, whose room keeps checkpoints.
struct Table {
    /// The store of the world.
    repo: SqliteRepository,
    /// The world.
    world: Uuid,
    /// Its GM.
    gm: PermissionContext,
    /// A player.
    player: PermissionContext,
    /// The room.
    room: Arc<Room>,
    /// The checkpoint store.
    store: Arc<CheckpointStore>,
    /// The folder that holds the checkpoint store's.
    _dir: TempDir,
}

/// A checkpoint store in a folder of its own.
fn checkpoint_store() -> (Arc<CheckpointStore>, TempDir) {
    let dir = TempDir::new().unwrap();
    let bin = dir.path().join("bin");
    let trash = Arc::new(Trash::new(bin, TrashRetention::default()));
    let store = Arc::new(CheckpointStore::new(dir.path().join("root"), trash));
    (store, dir)
}

/// An empty world.
async fn table() -> Table {
    let (repo, world, gm) = repo_with_world().await;
    let user_id = repo
        .create_user("player", None, ServerRole::User, 0)
        .await
        .unwrap();
    repo.add_member(world, user_id, WorldRole::Player)
        .await
        .unwrap();
    let player = PermissionContext {
        user_id,
        world_role: WorldRole::Player,
    };
    let (store, dir) = checkpoint_store();
    let registry = RoomRegistry::new();
    registry.set_checkpoints(store.clone());
    let room = registry.get_or_create(&repo, world).await.unwrap().unwrap();
    Table {
        repo,
        world,
        gm,
        player,
        room,
        store,
        _dir: dir,
    }
}

impl Table {
    /// A document of this type, readable by everyone.
    fn doc(&self, id: u128, doc_type: &str) -> Document {
        let mut doc =
            crate::data::document::tests::world_scoped_doc(self.world, test_uuid(id), doc_type);
        doc.permissions.default = DocRole::Observer;
        doc.system = json!({});
        if doc_type.ends_with("folder") {
            doc.engine = Some(json!({ "sort": 0 }));
        }
        doc
    }

    /// `doc` that lies in `parent`.
    fn doc_in(&self, id: u128, doc_type: &str, parent: u128) -> Document {
        let mut doc = self.doc(id, doc_type);
        doc.parent_id = Some(test_uuid(parent));
        doc
    }

    /// Writes as the GM, under the origin that admits every kind of document.
    async fn write(&self, ops: Vec<Operation>) {
        self.room
            .publish(&self.repo, &self.gm, ops, 2, WriteOrigin::BackupRestore)
            .await
            .unwrap();
    }

    /// Makes these documents.
    async fn make(&self, docs: Vec<Document>) {
        let ops = docs.into_iter().map(|doc| Operation::Create { doc });
        self.write(ops.collect()).await;
    }

    /// The stored document.
    async fn stored(&self, id: u128) -> Document {
        let found = self.repo.get_document(test_uuid(id)).await.unwrap();
        found.expect("the document is there")
    }

    /// Writes `new` at `path` of document `id`.
    async fn set(&self, id: Uuid, path: &str, new: Value) {
        let now = self.repo.get_document(id).await.unwrap().unwrap();
        let now = serde_json::to_value(now).unwrap();
        let change = FieldChange {
            remove: false,
            path: path.into(),
            old: now.pointer(path).cloned().unwrap_or(Value::Null),
            new,
        };
        let changes = vec![change];
        self.write(vec![Operation::Update {
            doc_id: id,
            changes,
        }])
        .await;
    }

    /// Deletes document `id`.
    async fn delete(&self, id: u128) {
        let doc = self.stored(id).await;
        self.write(vec![Operation::Delete { doc }]).await;
    }

    /// Every checkpoint of the world.
    async fn checkpoints(&self) -> usize {
        let filter = BackupFilter {
            limit: 100,
            ..BackupFilter::default()
        };
        let rows = self.store.list(self.world, &filter).await.unwrap().rows;
        rows.len()
    }

    /// What the checkpoint `made` holds.
    async fn held(&self, made: &Made) -> Vec<SavedDocument> {
        let SavedRow::Checkpoint(view) = &made.row else {
            panic!("a checkpoint was made");
        };
        let mut held = Vec::new();
        for entry in self.store.entries(self.world, view.id).await.unwrap() {
            held.push(self.store.read(self.world, entry.backup).await.unwrap());
        }
        held
    }

    /// Makes a checkpoint of the world, and reads it back.
    async fn checkpoint(&self) -> Vec<SavedDocument> {
        let request = MakeBackup {
            world: self.world,
            scope: BackupScope::World,
            name: None,
            tags: Vec::new(),
            made_by: self.gm.user_id,
            automatic: None,
            server: None,
            port_forwarding: None,
            now: 3,
        };
        let made = self.store.make(&self.repo, request).await.unwrap();
        self.held(&made).await
    }

    /// Restores as the GM.
    async fn restore(&self, what: RestoreOf) -> Result<RestoreReport, DataError> {
        self.room.restore(&self.repo, &self.gm, what, 9).await
    }

    /// Every document a backup of the world holds, by id, without the time it was last written.
    async fn all(&self) -> Vec<Document> {
        let read = self.repo.read_saved(self.world, &BackupScope::World);
        let mut docs: Vec<Document> = read
            .await
            .unwrap()
            .documents
            .into_iter()
            .map(|held| held.document)
            .filter(|doc| is_document_to_back_up(&doc.doc_type))
            .collect();
        docs.sort_by_key(|doc| doc.id);
        for doc in &mut docs {
            doc.updated_at = 0;
        }
        docs
    }

    /// A picture of the world, filed in `folder`.
    async fn picture(&self, folder: Option<Uuid>) -> Uuid {
        let id = Uuid::new_v4();
        let asset = Asset {
            id,
            world_id: self.world,
            storage_key: format!("{}/{id}", self.world),
            original_name: "art.png".into(),
            content_type: "image/webp".into(),
            byte_size: 10,
            created_by: None,
            modified_at: 1,
            version: 1,
            folder_id: folder,
            tags: vec![],
            derived_tags: vec![],
            meta: AssetMeta::unprocessed("image/png", 10),
        };
        self.repo.insert_asset(&asset).await.unwrap();
        id
    }

    /// The folder a picture is in.
    async fn folder_of(&self, picture: Uuid) -> Option<Uuid> {
        let asset = self.repo.get_asset(picture).await.unwrap().unwrap();
        asset.folder_id
    }

    /// A chat message.
    fn message(&self, id: u128, at: i64) -> Document {
        let draft = MessageDraft {
            channel: "general".into(),
            actor_owner: None,
            audience: Audience::Public,
            kind: MessageKind::Normal,
            content: vec![Segment::Text {
                text: format!("message {id}"),
            }],
            source: None,
            system: None,
        };
        let mut doc = build_message_doc(self.world, self.gm.user_id, draft, at);
        doc.id = test_uuid(id);
        doc
    }
}

/// Those of `saved` that are one of `ids`.
fn only(saved: &[SavedDocument], ids: &[u128]) -> RestoreOf {
    let ids: Vec<Uuid> = ids.iter().map(|id| test_uuid(*id)).collect();
    let mut held = saved.to_vec();
    held.retain(|held| ids.contains(&held.document.id));
    assert_eq!(held.len(), ids.len());
    RestoreOf::Documents(held)
}

/// A scene's body whose walls players may or may not read.
fn scene_body(walls_visible: bool) -> Value {
    json!({
        "grid": { "kind": "square", "size": 100 }, "levels": [], "backgroundAudio": [],
        "background": null, "wallsVisible": walls_visible
    })
}

#[tokio::test]
async fn a_changed_document_goes_back_and_a_deleted_one_returns() {
    let t = table().await;
    t.make(vec![t.doc(9, "scene"), t.doc(2, "scene")]).await;
    let mut token = t.doc_in(3, "token", 2);
    token.owner = Some(t.player.user_id);
    token
        .permissions
        .users
        .insert(t.player.user_id, DocRole::Owner);
    token.source = Some(Source {
        id: test_uuid(9),
        pack: None,
        version: 1,
    });
    // Made as a client makes them, so that the server derives the token's `base`.
    let docs = [token, t.doc(4, "item"), t.doc(5, "item")];
    let ops = docs.map(|doc| Operation::Create { doc }).to_vec();
    t.room
        .publish(&t.repo, &t.gm, ops, 2, WriteOrigin::Client)
        .await
        .unwrap();
    let saved = t.checkpoint().await;
    let before = [t.stored(3).await, t.stored(4).await];
    assert!(before[0].base.is_some());

    t.delete(3).await;
    t.set(test_uuid(4), "/name", json!("Lamp")).await;
    t.set(test_uuid(5), "/name", json!("Rope")).await;
    t.make(vec![t.doc_in(6, "wall", 2)]).await;
    let report = t.restore(only(&saved, &[3, 4])).await.unwrap();

    assert_eq!((report.changed, report.created, report.removed), (1, 1, 0));
    for (now, then) in [t.stored(3).await, t.stored(4).await]
        .into_iter()
        .zip(before)
    {
        let updated_at = then.updated_at;
        assert_eq!(Document { updated_at, ..now }, then);
    }
    assert_eq!(t.stored(5).await.name.as_deref(), Some("Rope"));
    assert_eq!(t.stored(6).await.parent_id, Some(test_uuid(2)));
}

#[tokio::test]
async fn a_world_goes_back_whole() {
    let t = table().await;
    let config = missing_config_ops(&[], t.world, None, 1);
    t.room
        .publish(&t.repo, &t.gm, config, 1, WriteOrigin::ConfigSeed)
        .await
        .unwrap();
    t.make(vec![
        t.doc(2, "scene"),
        t.message(10, 10),
        t.message(11, 11),
    ])
    .await;
    let saved = t.checkpoint().await;
    let before = t.all().await;

    t.delete(10).await;
    let folder = t.doc(20, "asset_folder");
    t.make(vec![folder, t.message(12, 12)]).await;
    let picture = t.picture(Some(test_uuid(20))).await;
    let dice = t.repo.query_documents(t.world, "dice-settings").await;
    let dice = dice.unwrap()[0].id;
    t.set(dice, "/name", json!("House dice")).await;
    let module = crate::modules::WorldModuleEntry {
        id: "mod-x".into(),
        validators_enabled: false,
    };
    let modules = std::slice::from_ref(&module);
    t.repo
        .set_world_enabled_modules(t.world, modules)
        .await
        .unwrap();
    let members = t.repo.list_members(t.world).await.unwrap().len();
    let dice_before = t.repo.get_document(dice).await.unwrap();

    let report = t.restore(RestoreOf::World(saved)).await.unwrap();

    assert_eq!((report.created, report.removed), (1, 2));
    assert_eq!(t.all().await, before);
    assert_eq!(t.repo.get_document(dice).await.unwrap(), dice_before);
    let enabled = t.repo.world_enabled_modules(t.world).await.unwrap();
    assert_eq!(enabled.len(), 1);
    assert_eq!(t.repo.list_members(t.world).await.unwrap().len(), members);
    assert_eq!(t.folder_of(picture).await, None);
}

#[tokio::test]
async fn a_table_whose_folder_is_gone_goes_to_the_top() {
    let t = table().await;
    let mut held = t.doc_in(2, "table", 1);
    held.engine = Some(json!({ "draw": { "kind": "weighted" }, "rows": [], "description": "" }));
    t.make(vec![t.doc(1, "table_folder"), held]).await;
    let saved = t.checkpoint().await;
    t.delete(1).await;
    t.delete(2).await;

    let report = t.restore(only(&saved, &[2])).await.unwrap();

    assert_eq!(report.moved_to_top, [test_uuid(2)]);
    assert_eq!(t.stored(2).await.parent_id, None);
}

#[tokio::test]
async fn a_token_whose_scene_is_gone_is_refused_and_nothing_changes() {
    let t = table().await;
    t.make(vec![t.doc(2, "scene"), t.doc_in(3, "token", 2)])
        .await;
    let saved = t.checkpoint().await;
    t.delete(2).await;
    let before = (t.all().await, t.room.current_seq(), t.checkpoints().await);

    let refused = t.restore(only(&saved, &[3])).await;

    let Err(DataError::OpFailed(text)) = refused else {
        panic!("refused as invalid: {refused:?}");
    };
    assert!(
        text.contains("token") && text.contains("restore its parent too"),
        "{text}"
    );
    let after = (t.all().await, t.room.current_seq(), t.checkpoints().await);
    assert_eq!(after, before);
}

#[tokio::test]
async fn a_document_swaps_places_with_its_parent() {
    let t = table().await;
    t.make(vec![t.doc(2, "note"), t.doc_in(1, "note", 2)]).await;
    let saved = t.checkpoint().await;
    let before = t.all().await;
    let moved = |id: u128, from: Option<u128>, to: Option<u128>| Operation::Move {
        doc_id: test_uuid(id),
        parent_id: to.map(test_uuid),
        old_parent_id: from.map(test_uuid),
    };
    t.write(vec![moved(1, Some(2), None), moved(2, None, Some(1))])
        .await;

    t.restore(RestoreOf::World(saved)).await.unwrap();

    assert_eq!(t.all().await, before);
}

#[tokio::test]
async fn another_combat_is_active_now() {
    let t = table().await;
    let combat = |id: u128, active: bool| {
        let mut combat = t.doc(id, "combat");
        let engine = combat.engine.as_mut().unwrap();
        engine["scene_id"] = json!(test_uuid(2));
        engine["active"] = json!(active);
        combat
    };
    t.make(vec![t.doc(2, "scene"), combat(10, true)]).await;
    let saved = t.checkpoint().await;
    let before = t.all().await;
    t.set(test_uuid(10), "/engine/active", json!(false)).await;
    t.make(vec![combat(11, true)]).await;

    let report = t.restore(RestoreOf::World(saved)).await.unwrap();

    assert_eq!((report.changed, report.removed), (1, 1));
    assert_eq!(t.all().await, before);
}

#[tokio::test]
async fn times_are_not_compared() {
    let t = table().await;
    t.make(vec![t.doc(1, "item")]).await;
    let saved = t.checkpoint().await;
    t.set(test_uuid(1), "/name", json!("Lamp")).await;
    t.set(test_uuid(1), "/name", Value::Null).await;
    assert_ne!(t.stored(1).await.updated_at, saved[0].document.updated_at);
    let seq = t.room.current_seq();

    let report = t.restore(RestoreOf::World(saved)).await.unwrap();

    assert_eq!((report.changed, report.safety, report.seq), (0, None, seq));
    assert_eq!(t.room.current_seq(), seq);
}

#[tokio::test]
async fn a_token_linked_to_a_newer_actor_stays() {
    let t = table().await;
    t.make(vec![t.doc(1, "actor"), t.doc(2, "scene")]).await;
    let mut token = t.doc_in(3, "token", 2);
    token.engine.as_mut().unwrap()["actor_id"] = json!(test_uuid(1));
    t.make(vec![token]).await;
    let saved = t.checkpoint().await;
    let before = t.all().await;
    t.make(vec![t.doc(6, "actor")]).await;
    t.set(test_uuid(3), "/engine/actor_id", json!(test_uuid(6)))
        .await;

    let report = t.restore(RestoreOf::World(saved)).await.unwrap();

    assert_eq!((report.changed, report.removed), (1, 1));
    assert_eq!(t.all().await, before);
}

#[tokio::test]
async fn no_picture_is_drawn() {
    let t = table().await;
    t.make(vec![t.doc(5, "asset_folder")]).await;
    let old = t.picture(Some(test_uuid(5))).await;
    let spare = t.picture(None).await;
    let mut actor = t.doc(1, "actor");
    actor.engine.as_mut().unwrap()["visual"] = json!({
        "kind": "randomVariant",
        "filter": { "folder": test_uuid(5), "tags": [] },
        "fallback": { "kind": "image", "asset": spare },
    });
    let linked = |id: u128| {
        let mut token = t.doc_in(id, "token", 2);
        token.engine.as_mut().unwrap()["actor_id"] = json!(test_uuid(1));
        token
    };
    // Written as a client writes them, so that the server draws.
    let draw = |docs: Vec<Document>| {
        let ops = docs.into_iter().map(|doc| Operation::Create { doc });
        let ops: Vec<Operation> = ops.collect();
        let (room, repo, gm) = (&t.room, &t.repo, &t.gm);
        async move {
            let sent = room.publish(repo, gm, ops, 2, WriteOrigin::Client);
            sent.await.unwrap();
        }
    };
    draw(vec![actor]).await;
    draw(vec![t.doc(2, "scene"), linked(3), linked(4)]).await;
    let saved = t.checkpoint().await;
    let picture = |token: Document| token.engine.unwrap()["overrides"]["visual"]["asset"].clone();
    assert_eq!(picture(t.stored(3).await), json!(old));

    sqlx::query("UPDATE assets SET folder_id = NULL WHERE id = ?")
        .bind(old.to_string())
        .execute(t.repo.pool())
        .await
        .unwrap();
    let new = t.picture(Some(test_uuid(5))).await;
    draw(vec![linked(6)]).await;
    t.set(
        test_uuid(1),
        "/engine/visual/fallback",
        json!({ "kind": "image", "asset": old }),
    )
    .await;
    t.delete(4).await;
    t.restore(only(&saved, &[1, 4])).await.unwrap();

    assert_eq!(picture(t.stored(3).await), json!(old));
    assert_eq!(picture(t.stored(4).await), json!(old));
    assert_eq!(picture(t.stored(6).await), json!(new));
}

#[tokio::test]
async fn walls_outside_the_restore_follow_their_scene() {
    let t = table().await;
    let mut scene = t.doc(2, "scene");
    scene.engine = Some(scene_body(true));
    t.make(vec![scene]).await;
    let saved = t.checkpoint().await;
    t.set(test_uuid(2), "/engine/wallsVisible", json!(false))
        .await;
    let mut wall = t.doc_in(3, "wall", 2);
    wall.permissions.default = DocRole::None;
    t.make(vec![wall]).await;
    assert_eq!(t.stored(3).await.permissions.default, DocRole::None);

    t.restore(only(&saved, &[2])).await.unwrap();

    assert_eq!(t.stored(3).await.permissions.default, DocRole::Observer);
}

#[tokio::test]
async fn a_restore_can_be_taken_back() {
    let t = table().await;
    t.make(vec![t.doc(1, "item")]).await;
    let saved = t.checkpoint().await;
    t.set(test_uuid(1), "/name", json!("Lamp")).await;
    t.make(vec![t.doc(2, "item")]).await;
    let before = t.all().await;

    let report = t.restore(RestoreOf::World(saved)).await.unwrap();
    assert_ne!(t.all().await, before);
    let safety = t.held(&report.safety.unwrap()).await;
    t.restore(RestoreOf::World(safety)).await.unwrap();

    assert_eq!(t.all().await, before);
}

#[tokio::test]
async fn a_restore_fires_no_triggers() {
    // Slow enough that the glide is still running when the restore ends.
    let mut h = movement_scene_with_speed("unrestricted", false, 0.001).await;
    let effects = json!([
        { "on": "enter", "effect": { "type": "chat_notice", "text": "It creaks", "audience": "public" } },
    ]);
    place_region(&h, 0x900, (1, 0), "terrain", effects).await;
    let (store, _dir) = checkpoint_store();
    let registry = RoomRegistry::new();
    registry.set_checkpoints(store);
    let room = registry.get_or_create(&h.repo, h.world_id).await;
    h.room = room.unwrap().unwrap();
    // The checkpoint has the token in the region, where a move would spring it.
    let mut inside = h.repo.get_document(h.token_id).await.unwrap().unwrap();
    let engine = inside.engine.as_mut().unwrap();
    (engine["x"], engine["y"]) = (json!(h.adj.0), json!(h.adj.1));
    move_token(&h, vec![h.start, h.adj]).await;
    assert_eq!(region_notices(&h).await.len(), 1);
    let token = h.token_id;
    let back = vec![FieldChange {
        remove: false,
        path: "/engine/x".into(),
        old: json!(h.adj.0),
        new: json!(h.start.0),
    }];
    h.room.moving.lock().await.remove(&token);
    let op = Operation::Update {
        doc_id: token,
        changes: back,
    };
    let ops = vec![op];
    let sent = h
        .room
        .publish(&h.repo, &h.gm, ops, 0, WriteOrigin::BackupRestore);
    sent.await.unwrap();
    move_token(&h, vec![h.start, (h.start.0, h.start.1 + 100.0)]).await;
    assert!(h.room.moving.lock().await.contains_key(&token));

    let saved = vec![SavedDocument {
        document: inside,
        named: true,
    }];
    let what = RestoreOf::Documents(saved);
    let report = h.room.restore(&h.repo, &h.gm, what, 9).await.unwrap();

    assert_eq!(h.room.current_seq(), report.seq);
    assert_eq!(region_notices(&h).await.len(), 1);
    assert!(!h.room.moving.lock().await.contains_key(&token));
    assert_eq!(h.committed_pos(token).await, h.adj);
    let scene = h.room.scene.read().await;
    assert_eq!(scene.region_membership_of(token).map(|r| r.len()), Some(1));
    drop(scene);
    move_token(&h, vec![h.adj, h.start]).await;
}

#[tokio::test]
async fn a_player_receives_a_restore_filtered() {
    let t = table().await;
    let mut item = t.doc(1, "item");
    item.system = json!({ "shown": 1, "secret": "the key" });
    item.permissions
        .property_overrides
        .insert("/system/secret".into(), Visibility::GmOnly);
    t.make(vec![item]).await;
    let saved = t.checkpoint().await;
    t.delete(1).await;
    let (mut events, _) = t.room.subscribe();

    t.restore(RestoreOf::World(saved)).await.unwrap();

    let RoomEvent::Event(stored) = events.try_recv().unwrap() else {
        panic!("a command is sent");
    };
    let current = crate::data::permission::load_current_docs(&t.repo, &stored.command).await;
    let defaults = t.repo.world_cap_defaults(t.world).await.unwrap();
    let seen = crate::data::permission::filter_command(
        &stored.command,
        &stored.snapshot,
        &t.player,
        &defaults,
        &current,
        |_| None,
    );
    let seen = serde_json::to_string(&seen).unwrap();
    assert!(
        seen.contains("shown") && !seen.contains("the key"),
        "{seen}"
    );
}

#[tokio::test]
async fn a_large_restore_is_sent_in_parts() {
    let t = table().await;
    let blob = "x".repeat(180 * 1024);
    let docs: Vec<Document> = std::iter::once(t.doc(100, "note"))
        .chain((101..130).map(|id| t.doc_in(id, "note", 100)))
        .map(|mut doc| {
            doc.system = json!({ "blob": blob });
            doc
        })
        .collect();
    t.make(docs).await;
    let saved = t.checkpoint().await;
    let before = t.all().await;
    t.delete(100).await;
    let seq = t.room.current_seq();
    let (mut events, _) = t.room.subscribe();

    let report = t.restore(RestoreOf::World(saved)).await.unwrap();

    assert_eq!(report.seq, seq + 2);
    let mut parts = Vec::new();
    while let Ok(RoomEvent::Event(stored)) = events.try_recv() {
        let made = stored.command.ops.iter().filter_map(|op| match op {
            Operation::Create { doc } => Some(doc.id),
            _ => None,
        });
        parts.push(made.collect::<Vec<_>>());
    }
    assert_eq!(parts.len(), 2);
    assert_eq!(parts[0][0], test_uuid(100));
    assert_eq!(t.all().await, before);
}

#[tokio::test]
async fn a_large_restore_removes_creatures_together_with_their_places_in_a_fight() {
    let t = table().await;
    let mut scene = t.doc(1, "scene");
    scene.engine = Some(json!({
        "grid": { "kind": "square", "size": 100 }, "levels": [], "backgroundAudio": [],
        "background": null
    }));
    let mut combat = t.doc(2, "combat");
    combat.engine = Some(json!({
        "scene_id": test_uuid(1), "active": false, "round": 0, "turn": null,
        "turn_control": "owner_may_end", "order": [],
        "movement": { "resource": null, "interpretation": "per_cell", "enforcement": "none" },
        "effect_cleanup": true, "rewind_restore": true, "forward_restore": false,
        "effect_lifecycle": {}
    }));
    t.make(vec![scene, combat]).await;
    let saved = t.checkpoint().await;
    let before = t.all().await;
    // The tokens come before their combatants by id, and fill more than one command.
    let blob = "x".repeat(180 * 1024);
    let tokens = (100..130).map(|id| {
        let mut token = t.doc_in(id, "token", 1);
        token.engine = Some(token_engine(50.0, 50.0));
        token.system = json!({ "blob": blob });
        token
    });
    let fighters = (100..130).map(|id| {
        let mut fighter = t.doc_in(id + 100, "combatant", 2);
        fighter.engine = Some(json!({
            "kind": { "type": "actor", "token_id": test_uuid(id), "actor_id": null },
            "initiative": null, "tiebreak": 0.0, "resources": {}
        }));
        fighter
    });
    t.make(tokens.chain(fighters).collect()).await;

    let report = t.restore(RestoreOf::World(saved)).await.unwrap();

    assert_eq!(report.removed, 60);
    assert_eq!(t.all().await, before);
}

#[tokio::test]
async fn a_large_restore_removes_a_scene_together_with_its_fight() {
    let t = table().await;
    let saved = t.checkpoint().await;
    let before = t.all().await;
    // By id the scene comes first and its fight last, with more than one command between them.
    let blob = "x".repeat(180 * 1024);
    let mut scene = t.doc(1, "scene");
    scene.engine = Some(json!({
        "grid": { "kind": "square", "size": 100 }, "levels": [], "backgroundAudio": [],
        "background": null
    }));
    let mut combat = t.doc(200, "combat");
    combat.engine = Some(json!({
        "scene_id": test_uuid(1), "active": false, "round": 0, "turn": null,
        "turn_control": "owner_may_end", "order": [],
        "movement": { "resource": null, "interpretation": "per_cell", "enforcement": "none" },
        "effect_cleanup": true, "rewind_restore": true, "forward_restore": false,
        "effect_lifecycle": {}
    }));
    let docs = [scene, combat]
        .into_iter()
        .chain((101..123).map(|id| t.doc(id, "note")))
        .map(|mut doc| {
            doc.system = json!({ "blob": blob });
            doc
        });
    t.make(docs.collect()).await;

    let report = t.restore(RestoreOf::World(saved)).await.unwrap();

    assert_eq!(report.removed, 24);
    assert_eq!(t.all().await, before);
}

/// The five settings rows of the world, `None` for one that is absent.
async fn settings_rows(t: &Table) -> Vec<Option<String>> {
    let mut rows = Vec::new();
    for key in world_settings_keys(t.world) {
        rows.push(t.repo.get_setting(&key).await.unwrap());
    }
    rows
}

/// Writes the permission, contract and module rows, naming `word` in each.
async fn set_rows(t: &Table, word: &str) {
    let caps = serde_json::from_value(json!({ "by_type": { word: {} } })).unwrap();
    t.repo.set_world_cap_defaults(t.world, &caps).await.unwrap();
    let reqs = json!([{ "path_prefix": format!("/system/{word}"), "caps": [] }]);
    let reqs: Vec<CapabilityRequirement> = serde_json::from_value(reqs).unwrap();
    let set = t.repo.set_world_cap_requirements(t.world, &reqs);
    set.await.unwrap();
    let contracts = json!([{ "module_id": word, "version": "1.0.0" }]);
    let contracts: Vec<ContractDeclaration> = serde_json::from_value(contracts).unwrap();
    let set = t.repo.set_world_contract_declarations(t.world, &contracts);
    set.await.unwrap();
    let module = crate::modules::WorldModuleEntry {
        id: word.into(),
        validators_enabled: false,
    };
    let modules = std::slice::from_ref(&module);
    let set = t.repo.set_world_enabled_modules(t.world, modules);
    set.await.unwrap();
}

#[tokio::test]
async fn settings_go_back_and_the_table_goes_on() {
    let t = table().await;
    let config = missing_config_ops(&[], t.world, None, 1);
    t.room
        .publish(&t.repo, &t.gm, config, 1, WriteOrigin::ConfigSeed)
        .await
        .unwrap();
    t.make(vec![
        t.doc(2, "scene"),
        t.doc(3, "scene"),
        t.doc(4, "actor"),
    ])
    .await;
    let of_type = |doc_type: &'static str| t.repo.query_documents(t.world, doc_type);
    let dice = of_type("dice-settings").await.unwrap().remove(0);
    let table_doc = of_type("world-settings").await.unwrap().remove(0).id;
    t.set(table_doc, "/engine/activeScene", json!(test_uuid(2)))
        .await;
    set_rows(&t, "saved").await;
    let saved_rows = settings_rows(&t).await;
    let request = MakeBackup {
        world: t.world,
        scope: BackupScope::Settings,
        name: None,
        tags: Vec::new(),
        made_by: t.gm.user_id,
        automatic: None,
        server: None,
        port_forwarding: None,
        now: 3,
    };
    let made = t.store.make(&t.repo, request).await.unwrap();
    let documents = t.held(&made).await;
    let SavedRow::Checkpoint(view) = &made.row else {
        panic!("a checkpoint was made");
    };
    let held = t.store.settings(t.world, view.id).await.unwrap().unwrap();

    t.set(dice.id, "/engine/mode", json!("success_count")).await;
    t.set(table_doc, "/engine/activeScene", json!(test_uuid(3)))
        .await;
    let paused = json!({ "paused": true, "message": "Snacks", "pauseAudio": false });
    t.set(table_doc, "/engine/session", paused).await;
    t.set(test_uuid(4), "/name", json!("Old Goblin")).await;
    set_rows(&t, "later").await;
    let set = t.repo.set_world_schema_declarations(t.world, &[]);
    set.await.unwrap();

    let what = RestoreOf::Settings {
        documents,
        rows: held.rows,
        port_forwarding: None,
    };
    let report = t.restore(what).await.unwrap();

    assert!(report.safety.is_some());
    let dice_now = t.repo.get_document(dice.id).await.unwrap().unwrap();
    assert_eq!(dice_now.engine, dice.engine);
    assert_eq!(settings_rows(&t).await, saved_rows);
    assert_eq!(t.stored(4).await.name.as_deref(), Some("Old Goblin"));
    let engine = t
        .repo
        .get_document(table_doc)
        .await
        .unwrap()
        .unwrap()
        .engine;
    let engine = engine.unwrap();
    assert_eq!(engine["activeScene"], json!(test_uuid(3)));
    assert_eq!(engine["session"]["paused"], json!(true));
    assert_eq!(engine["session"]["message"], json!("Snacks"));
}
