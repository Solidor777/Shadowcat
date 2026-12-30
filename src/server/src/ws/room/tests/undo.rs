//! `Room::put_back`: a person's own change put back, and done again.

use std::sync::Arc;

use serde_json::{json, Value};

use super::region_triggers::{link_actor, move_token, place_region, region_notices};
use super::*;
use crate::data::asset::{Asset, AssetMeta};
use crate::data::document::{
    CapabilityRequirement, DocRole, SchemaDeclaration, Source, Visibility,
};
use crate::data::snapshot::WriteTag;
use crate::data::undo_record::{Spent, UndoKind, UNDO_KEPT};
use crate::test_ids::test_uuid;
use crate::ws::protocol::{AssetOp, ChangeRef, UndoWarningKind};
use crate::ws::room::undo::{ModuleSource, PutBack, StepRequest, UndoRefusal, UndoRequest};
use crate::ws::test_support::no_assets;

mod leave_fight;

#[tokio::test]
async fn a_history_is_read_from_the_log_and_so_outlasts_the_server() {
    let play = play().await;
    play.make(&play.gm, vec![play.doc(1, "actor")]).await;

    let room = RoomRegistry::new()
        .get_or_create(play.repo, play.world)
        .await
        .unwrap()
        .unwrap();
    let modules = ModuleSource {
        dir: play.modules_dir,
        cache: &play.cache,
    };
    let request = StepRequest {
        request_id: test_uuid(2),
        redo: false,
        ts: 2,
    };
    let done = room.put_back_own(play.repo, &play.gm, modules, no_assets(), request);
    assert!(done.await.unwrap().command.is_some());
    assert!(play
        .repo
        .get_document(test_uuid(1))
        .await
        .unwrap()
        .is_none());
}

/// A world with two GMs and a player in it.
struct Play {
    /// The store. It lives as long as the test program: the walking tests' helper holds it too.
    repo: &'static SqliteRepository,
    /// The world.
    world: Uuid,
    /// Its room.
    room: Arc<Room>,
    /// The GM whose changes are put back.
    gm: PermissionContext,
    /// The other GM.
    other: PermissionContext,
    /// A player.
    player: PermissionContext,
    /// The folder of installed modules.
    modules_dir: &'static std::path::Path,
    /// The scan cache that reads it.
    cache: Arc<crate::modules::ModuleScanCache>,
}

/// An empty folder of installed modules that lives as long as the test.
fn no_modules() -> &'static std::path::Path {
    Box::leak(Box::new(tempfile::tempdir().unwrap())).path()
}

/// The test world.
async fn play() -> Play {
    let (repo, world, gm) = repo_with_world().await;
    let mut people = Vec::new();
    for (name, world_role) in [("other", WorldRole::Gm), ("player", WorldRole::Player)] {
        let user_id = repo
            .create_user(name, None, ServerRole::User, 0)
            .await
            .unwrap();
        repo.add_member(world, user_id, world_role).await.unwrap();
        people.push(PermissionContext {
            user_id,
            world_role,
        });
    }
    let room = RoomRegistry::new()
        .get_or_create(&repo, world)
        .await
        .unwrap()
        .unwrap();
    let player = people.pop().unwrap();
    let other = people.pop().unwrap();
    Play {
        repo: Box::leak(Box::new(repo)),
        world,
        room,
        gm,
        other,
        player,
        modules_dir: no_modules(),
        cache: Arc::new(crate::modules::ModuleScanCache::new()),
    }
}

impl Play {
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

    /// Sends a change as `who`.
    async fn change(&self, who: &PermissionContext, ops: Vec<Operation>) -> ChangeRef {
        let change = Uuid::new_v4();
        let origin = WriteOrigin::Client;
        let sent = self
            .room
            .publish_intent(self.repo, who, change, ops, 1, origin)
            .await;
        ChangeRef {
            seq: sent.unwrap().seq,
            change,
        }
    }

    /// Makes documents as `who`.
    async fn make(&self, who: &PermissionContext, docs: Vec<Document>) -> ChangeRef {
        self.change(
            who,
            docs.into_iter()
                .map(|doc| Operation::Create { doc })
                .collect(),
        )
        .await
    }

    /// An update that writes these values over the stored ones; `None` takes a key out.
    async fn update(&self, id: u128, values: &[(&str, Option<Value>)]) -> Operation {
        let now = serde_json::to_value(self.stored(id).await).unwrap();
        let changes = values.iter().map(|(path, new)| FieldChange {
            path: path.to_string(),
            old: now.pointer(path).cloned().unwrap_or(Value::Null),
            new: new.clone().unwrap_or(Value::Null),
            remove: new.is_none(),
        });
        Operation::Update {
            doc_id: test_uuid(id),
            changes: changes.collect(),
        }
    }

    /// Writes one value as `who`.
    async fn set(&self, who: &PermissionContext, id: u128, path: &str, new: Value) -> ChangeRef {
        let op = self.update(id, &[(path, Some(new))]).await;
        self.change(who, vec![op]).await
    }

    /// Deletes a document as `who`.
    async fn delete(&self, who: &PermissionContext, id: u128) -> ChangeRef {
        let doc = self.stored(id).await;
        self.change(who, vec![Operation::Delete { doc }]).await
    }

    /// Asks for `change` to be put back.
    async fn ask(
        &self,
        who: &PermissionContext,
        change: ChangeRef,
    ) -> Result<PutBack, UndoRefusal> {
        let request = UndoRequest {
            request_id: Uuid::new_v4(),
            change,
            ts: 2,
        };
        let modules = ModuleSource {
            dir: self.modules_dir,
            cache: &self.cache,
        };
        self.room
            .put_back(self.repo, who, modules, no_assets(), request)
            .await
    }

    /// Puts `change` back. Returns the new change and what was noted.
    async fn back(
        &self,
        who: &PermissionContext,
        change: ChangeRef,
    ) -> (ChangeRef, Vec<(UndoWarningKind, Uuid, Option<String>)>) {
        let done = self.ask(who, change).await.unwrap();
        let notes = done
            .notes
            .into_iter()
            .map(|note| (note.kind, note.document, note.field));
        (done.now.expect("something was written"), notes.collect())
    }

    /// The document as it is, if it is there.
    async fn find(&self, id: u128) -> Option<Document> {
        self.repo.get_document(test_uuid(id)).await.unwrap()
    }

    /// The document as it is.
    async fn stored(&self, id: u128) -> Document {
        self.find(id).await.expect("the document is there")
    }

    /// One value of a document.
    async fn value(&self, id: u128, path: &str) -> Option<Value> {
        serde_json::to_value(self.stored(id).await)
            .unwrap()
            .pointer(path)
            .cloned()
    }

    /// All documents of the world but the settings, without the time of their last change.
    async fn all(&self) -> Vec<Document> {
        let mut docs = self.repo.query_all_documents(self.world).await.unwrap();
        for doc in &mut docs {
            doc.updated_at = 0;
        }
        docs.sort_by_key(|doc| doc.id);
        docs
    }

    /// The number of the world's latest change.
    async fn seq(&self) -> i64 {
        self.repo.get_world(self.world).await.unwrap().unwrap().seq
    }

    /// A picture in `folder`.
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

    /// Files a picture somewhere else.
    async fn file(&self, picture: Uuid, folder: Option<Uuid>) {
        sqlx::query("UPDATE assets SET folder_id = ? WHERE id = ?")
            .bind(folder.map(|folder| folder.to_string()))
            .bind(picture.to_string())
            .execute(self.repo.pool())
            .await
            .unwrap();
    }

    /// The folder a picture is in.
    async fn folder_of(&self, picture: Uuid) -> Option<Uuid> {
        self.repo
            .get_asset(picture)
            .await
            .unwrap()
            .unwrap()
            .folder_id
    }

    /// Demands a number at `/system/mechanics/version` of every document of this type.
    async fn demand_version(&self, doc_type: &str) {
        let schema = json!({
            "type": "object", "required": ["version"],
            "properties": { "version": { "type": "number" } },
        });
        let declared = SchemaDeclaration {
            module_id: "example-system".into(),
            version: "1".into(),
            schema_format: 1,
            doc_type: doc_type.into(),
            subtree_pointer: "/system/mechanics".into(),
            schema: serde_json::from_value(schema).unwrap(),
        };
        self.repo
            .set_world_schema_declarations(self.world, &[declared])
            .await
            .unwrap();
    }
}

/// The refusal for every change that can never be put back.
fn never() -> UndoRefusal {
    UndoRefusal::Impossible("that change can't be undone".into())
}

#[tokio::test]
async fn undo_puts_back_the_field_and_leaves_the_rest() {
    let p = play().await;
    p.make(&p.gm, vec![p.doc(1, "item")]).await;
    let change = p.set(&p.gm, 1, "/name", json!("Lamp")).await;
    p.set(&p.other, 1, "/system/hp", json!(7)).await;
    let (_, notes) = p.back(&p.gm, change).await;
    assert_eq!(notes, []);
    assert_eq!(p.stored(1).await.name, None);
    assert_eq!(p.value(1, "/system").await, Some(json!({ "hp": 7 })));
}

#[tokio::test]
async fn a_later_change_of_the_same_field_is_put_back_with_a_note() {
    let p = play().await;
    p.make(&p.gm, vec![p.doc(1, "item")]).await;
    let change = p.set(&p.gm, 1, "/name", json!("Lamp")).await;
    p.set(&p.other, 1, "/name", json!("Torch")).await;
    let (_, notes) = p.back(&p.gm, change).await;
    let field = Some("/name".to_string());
    assert_eq!(
        notes,
        [(UndoWarningKind::ChangedSince, test_uuid(1), field)]
    );
    assert_eq!(p.stored(1).await.name, None);
}

#[tokio::test]
async fn redo_brings_back_what_was_there_before_the_undo() {
    let p = play().await;
    p.make(&p.gm, vec![p.doc(1, "item")]).await;
    let mut change = p.set(&p.gm, 1, "/name", json!("Lamp")).await;
    p.set(&p.other, 1, "/name", json!("Torch")).await;
    for round in 0..4 {
        (change, _) = p.back(&p.gm, change).await;
        assert_eq!(p.stored(1).await.name, None, "undo {round}");
        let notes;
        (change, notes) = p.back(&p.gm, change).await;
        assert_eq!(
            p.stored(1).await.name.as_deref(),
            Some("Torch"),
            "redo {round}"
        );
        assert_eq!(notes, []);
    }
}

#[tokio::test]
async fn an_absent_key_is_absent_again_and_a_null_key_is_null() {
    let p = play().await;
    let mut item = p.doc(1, "item");
    item.system = json!({ "empty": null });
    p.make(
        &p.gm,
        vec![item, p.doc(2, "scene"), p.doc_in(3, "token", 2)],
    )
    .await;
    let before = p.all().await;
    let overrides = json!({ "name": "Mira" });
    let ops = vec![
        p.update(
            1,
            &[
                ("/system/empty", Some(json!(1))),
                ("/system/new", Some(json!(2))),
            ],
        )
        .await,
        p.update(3, &[("/engine/overrides", Some(overrides))]).await,
    ];
    let change = p.change(&p.gm, ops).await;
    assert_eq!(
        p.value(1, "/system").await,
        Some(json!({ "empty": 1, "new": 2 }))
    );
    assert_eq!(
        p.value(3, "/engine/overrides/name").await,
        Some(json!("Mira"))
    );
    let (_, notes) = p.back(&p.gm, change).await;
    assert_eq!(notes, []);
    assert_eq!(p.all().await, before);
}

/// A combat with two combatants in its order, on a scene.
async fn fight(p: &Play) {
    let mut combat = p.doc(10, "combat");
    let engine = combat.engine.as_mut().unwrap();
    engine["scene_id"] = json!(test_uuid(2));
    engine["order"] = json!([test_uuid(11), test_uuid(12)]);
    let fighters = [11, 12].map(|id| p.doc_in(id, "combatant", 10));
    let [first, second] = fighters;
    p.make(&p.gm, vec![p.doc(2, "scene"), combat, first, second])
        .await;
}

/// Adds a combatant to the fight, at the end of its order.
async fn join(p: &Play, who: &PermissionContext, id: u128) -> ChangeRef {
    let mut order = p.value(10, "/engine/order").await.unwrap();
    order.as_array_mut().unwrap().push(json!(test_uuid(id)));
    let ops = vec![
        Operation::Create {
            doc: p.doc_in(id, "combatant", 10),
        },
        p.update(10, &[("/engine/order", Some(order))]).await,
    ];
    p.change(who, ops).await
}

#[tokio::test]
async fn an_added_combatant_goes_out_of_a_rolled_order() {
    let p = play().await;
    fight(&p).await;
    let change = join(&p, &p.gm, 13).await;
    let rolled = json!([test_uuid(12), test_uuid(13), test_uuid(11)]);
    p.set(&p.other, 10, "/engine/order", rolled).await;
    let (_, notes) = p.back(&p.gm, change).await;
    assert_eq!(notes, []);
    let order = p.value(10, "/engine/order").await;
    assert_eq!(order, Some(json!([test_uuid(12), test_uuid(11)])));
    assert!(p.find(13).await.is_none());
}

#[tokio::test]
async fn two_gms_each_add_a_combatant() {
    let p = play().await;
    fight(&p).await;
    let change = join(&p, &p.gm, 13).await;
    join(&p, &p.other, 14).await;
    p.back(&p.gm, change).await;
    let order = p.value(10, "/engine/order").await;
    assert_eq!(
        order,
        Some(json!([test_uuid(11), test_uuid(12), test_uuid(14)]))
    );
    assert!(p.find(13).await.is_none() && p.find(14).await.is_some());
}

/// The world of `movement_scene` as a `Play` whose GM is also the other one, with its token on an
/// actor (document 1) and a trap one cell to the right that makes it prone and says so.
async fn trapped() -> (Play, &'static MovementHandle) {
    let h = movement_scene("unrestricted", false).await;
    let h: &'static MovementHandle = Box::leak(Box::new(h));
    link_actor(h, 1, vec![], json!({})).await;
    let effects = json!([
        { "on": "enter", "effect": { "type": "condition_add", "condition": "prone" } },
        { "on": "enter", "effect": { "type": "chat_notice", "text": "It creaks", "audience": "public" } },
    ]);
    place_region(h, 3, (1, 0), "terrain", effects).await;
    let play = Play {
        repo: &h.repo,
        world: h.world_id,
        room: h.room.clone(),
        gm: h.gm,
        other: h.gm,
        player: h.player,
        modules_dir: no_modules(),
        cache: Arc::new(crate::modules::ModuleScanCache::new()),
    };
    (play, h)
}

#[tokio::test]
async fn one_condition_goes_and_the_traps_stays() {
    let (p, h) = trapped().await;
    let change = p
        .set(&p.gm, 1, "/engine/conditions", json!(["blinded"]))
        .await;
    move_token(h, vec![h.start, h.adj]).await;
    let conditions = p.value(1, "/engine/conditions").await;
    assert_eq!(conditions, Some(json!(["blinded", "prone"])));
    let (_, notes) = p.back(&p.gm, change).await;
    // The fixture's token names a picture that does not exist, which is told on any write to it.
    let picture = Some("/engine/visual/asset".to_string());
    assert_eq!(notes, [(UndoWarningKind::LinkGone, test_uuid(1), picture)]);
    assert_eq!(
        p.value(1, "/engine/conditions").await,
        Some(json!(["prone"]))
    );
}

#[tokio::test]
async fn a_token_put_back_springs_no_trap_and_is_known_to_stand_where_it_is() {
    let (p, h) = trapped().await;
    let place = |x: f64| FieldChange {
        path: "/engine/x".into(),
        old: json!(if x == h.start.0 { h.adj.0 } else { h.start.0 }),
        new: json!(x),
        remove: false,
    };
    let inside = || async {
        let scene = h.room.scene.read().await;
        scene
            .region_membership_of(h.token_id)
            .map(|regions| regions.len())
            .unwrap_or(0)
    };
    let op = Operation::Update {
        doc_id: h.token_id,
        changes: vec![place(h.adj.0)],
    };
    let change = p.change(&p.gm, vec![op]).await;
    assert_eq!((region_notices(h).await.len(), inside().await), (1, 1));

    // Out of the trap and into it again: it says nothing more, and it adds no second condition.
    let (undone, _) = p.back(&p.gm, change).await;
    assert_eq!(h.committed_pos(h.token_id).await, h.start);
    assert_eq!((region_notices(h).await.len(), inside().await), (1, 0));
    p.set(&p.gm, 1, "/engine/conditions", json!([])).await;
    p.back(&p.gm, undone).await;
    assert_eq!(h.committed_pos(h.token_id).await, h.adj);
    assert_eq!((region_notices(h).await.len(), inside().await), (1, 1));
    assert_eq!(p.value(1, "/engine/conditions").await, Some(json!([])));
}

#[tokio::test]
async fn a_deleted_scene_returns_whole() {
    let p = play().await;
    p.make(&p.gm, vec![p.doc(9, "scene")]).await;
    let mut scene = p.doc(2, "scene");
    scene.source = Some(Source {
        id: test_uuid(9),
        pack: None,
        version: 1,
    });
    scene
        .permissions
        .property_overrides
        .insert("/name".into(), Visibility::GmOnly);
    let mut docs = vec![scene];
    docs.extend((100..120).map(|id| p.doc_in(id, "wall", 2)));
    for id in 200..203 {
        let mut token = p.doc_in(id, "token", 2);
        token.owner = Some(p.player.user_id);
        token
            .permissions
            .users
            .insert(p.player.user_id, DocRole::Owner);
        docs.push(token);
    }
    p.make(&p.gm, docs).await;
    let (scene, player) = (test_uuid(2), p.player.user_id);
    p.repo
        .set_explored(p.world, scene, "", player, b"seen")
        .await
        .unwrap();
    let before = p.all().await;
    assert!(p.stored(2).await.base.is_some());

    let change = p.delete(&p.gm, 2).await;
    let without = p.all().await;
    assert_eq!(without.len(), before.len() - 24);
    let (undone, notes) = p.back(&p.gm, change).await;
    assert_eq!(notes, []);
    assert_eq!(p.all().await, before);
    let explored = p.repo.get_explored(scene, "", player).await.unwrap();
    assert_eq!(explored.as_deref(), Some(&b"seen"[..]));
    p.back(&p.gm, undone).await;
    assert_eq!(p.all().await, without);
}

#[tokio::test]
async fn an_actor_is_deleted_and_returned_with_its_linked_tokens() {
    let p = play().await;
    let mut allowed = WorldCapDefaults::default();
    let delete = std::iter::once("core:delete".to_string()).collect();
    let actors = allowed.by_type.entry("actor".into()).or_default();
    actors.by_role.insert(DocRole::Owner, delete);
    p.repo
        .set_world_cap_defaults(p.world, &allowed)
        .await
        .unwrap();
    let mut actor = p.doc(1, "actor");
    actor.owner = Some(p.player.user_id);
    actor
        .permissions
        .users
        .insert(p.player.user_id, DocRole::Owner);
    let art = p.picture(None).await;
    actor.engine = Some(json!({
        "displayName": "Goblin",
        "visual": { "kind": "image", "asset": art },
        "size": { "w": 1.0, "h": 1.0 }, "shape": "square",
        "faction": null, "conditions": [], "prototype": false
    }));
    let mut docs = vec![actor, p.doc(2, "scene"), p.doc(3, "scene")];
    for (id, scene, linked) in [(10, 2, true), (11, 3, true), (12, 3, false)] {
        let mut token = p.doc_in(id, "token", scene);
        let actor_id = linked.then(|| test_uuid(1));
        token.engine = Some(json!({
            "x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0, "rotation": 0.0, "actor_id": actor_id
        }));
        docs.push(token);
    }
    p.make(&p.gm, docs).await;
    let before = p.all().await;

    let change = p.delete(&p.player, 1).await;
    for gone in [1, 10, 11] {
        assert!(p.find(gone).await.is_none(), "{gone} stayed");
    }
    assert!(p.find(12).await.is_some());
    let (_, notes) = p.back(&p.player, change).await;
    assert_eq!(notes, []);
    assert_eq!(p.all().await, before);
}

#[tokio::test]
async fn one_bad_token_does_not_hold_back_a_scene() {
    let p = play().await;
    let mut docs = vec![p.doc(2, "scene")];
    docs.extend((100..300).map(|id| p.doc_in(id, "wall", 2)));
    for id in 300..303 {
        let mut token = p.doc_in(id, "token", 2);
        let version = if id == 301 { json!("old") } else { json!(1) };
        token.system = json!({ "mechanics": { "version": version } });
        docs.push(token);
    }
    p.make(&p.gm, docs).await;
    let mut wanted = p.all().await;
    let change = p.delete(&p.gm, 2).await;
    p.demand_version("token").await;
    let (_, notes) = p.back(&p.gm, change).await;
    assert_eq!(notes, [(UndoWarningKind::NotValid, test_uuid(301), None)]);
    wanted.retain(|doc| doc.id != test_uuid(301));
    assert_eq!(p.all().await, wanted);
}

#[tokio::test]
async fn a_folder_returns_with_its_files() {
    let p = play().await;
    let (folder, inner) = (p.doc(1, "asset_folder"), p.doc_in(2, "asset_folder", 1));
    p.make(&p.gm, vec![folder, inner, p.doc(3, "asset_folder")])
        .await;
    let ids = [1, 2, 3].map(|id| Some(test_uuid(id)));
    let kept = p.picture(ids[0]).await;
    let deep = p.picture(ids[1]).await;
    let moved = p.picture(ids[0]).await;
    let change = p.delete(&p.gm, 1).await;
    assert_eq!(p.folder_of(deep).await, None);
    p.file(moved, ids[2]).await;

    let (mut events, _) = p.room.subscribe();
    let (undone, notes) = p.back(&p.gm, change).await;
    assert_eq!(notes, []);
    let folders = (
        p.folder_of(kept).await,
        p.folder_of(deep).await,
        p.folder_of(moved).await,
    );
    assert_eq!(folders, (ids[0], ids[1], ids[2]));
    let mut told = Vec::new();
    while let Ok(event) = events.try_recv() {
        if let RoomEvent::Other(message) = event {
            if let ServerMsg::AssetChanged { uuid, op, .. } = &*message {
                assert_eq!(*op, AssetOp::Moved);
                told.push(*uuid);
            }
        }
    }
    told.sort();
    let mut returned = [kept, deep];
    returned.sort();
    assert_eq!(told, returned);
    p.back(&p.gm, undone).await;
    assert_eq!((p.find(1).await, p.folder_of(kept).await), (None, None));
}

#[tokio::test]
async fn tables_lifted_out_of_a_folder_go_back_into_it() {
    let p = play().await;
    let mut docs = vec![p.doc(1, "table_folder")];
    for id in [2, 3] {
        let mut table = p.doc_in(id, "table", 1);
        table.engine =
            Some(json!({ "draw": { "kind": "weighted" }, "rows": [], "description": "" }));
        docs.push(table);
    }
    p.make(&p.gm, docs).await;
    let change = p.delete(&p.gm, 1).await;
    assert_eq!(p.stored(2).await.parent_id, None);
    p.delete(&p.other, 3).await;
    let (_, notes) = p.back(&p.gm, change).await;
    assert_eq!(notes, [(UndoWarningKind::Gone, test_uuid(3), None)]);
    assert_eq!(p.stored(2).await.parent_id, Some(test_uuid(1)));
    assert!(p.find(3).await.is_none());
}

#[tokio::test]
async fn a_document_put_into_a_new_folder_leaves_it_again() {
    let p = play().await;
    p.make(&p.gm, vec![p.doc(1, "note"), p.doc_in(2, "note", 1)])
        .await;
    let before = p.all().await;
    let into = Operation::Move {
        doc_id: test_uuid(1),
        parent_id: Some(test_uuid(3)),
        old_parent_id: None,
    };
    let change = p
        .change(
            &p.gm,
            vec![
                Operation::Create {
                    doc: p.doc(3, "note"),
                },
                into,
            ],
        )
        .await;
    let (undone, notes) = p.back(&p.gm, change).await;
    assert_eq!(notes, []);
    assert_eq!(p.all().await, before);
    p.back(&p.gm, undone).await;
    assert_eq!(p.stored(1).await.parent_id, Some(test_uuid(3)));
}

#[tokio::test]
async fn undoing_a_creation_takes_what_others_put_in_it_and_redo_returns_it() {
    let p = play().await;
    let change = p.make(&p.gm, vec![p.doc(1, "note")]).await;
    p.make(&p.other, vec![p.doc_in(2, "note", 1)]).await;
    let before = p.all().await;
    let (undone, notes) = p.back(&p.gm, change).await;
    assert_eq!(
        notes,
        [(UndoWarningKind::RemovedInside, test_uuid(1), None)]
    );
    assert!(p.find(1).await.is_none() && p.find(2).await.is_none());
    p.back(&p.gm, undone).await;
    assert_eq!(p.all().await, before);
}

#[tokio::test]
async fn undoing_a_creation_names_what_ones_own_program_put_in_it() {
    use crate::agent::session::AgentSession;
    use crate::commands::call::{in_call, CallMode, CallScope};

    let p = play().await;
    let change = p.make(&p.gm, vec![p.doc(1, "note")]).await;
    let session = AgentSession::new(Uuid::new_v4(), p.gm.user_id, p.world, 0);
    let scope = Arc::new(CallScope::new(Arc::new(session), CallMode::Commit));
    in_call(scope, p.make(&p.gm, vec![p.doc_in(2, "note", 1)])).await;
    let (_, notes) = p.back(&p.gm, change).await;
    assert_eq!(
        notes,
        [(UndoWarningKind::RemovedInside, test_uuid(1), None)]
    );
    assert!(p.find(1).await.is_none() && p.find(2).await.is_none());
}

#[tokio::test]
async fn a_player_takes_back_what_they_made() {
    let p = play().await;
    let mut allowed = WorldCapDefaults::default();
    let create = std::iter::once("core:create".to_string()).collect();
    let notes = allowed.role_caps.by_type.entry("note".into()).or_default();
    notes.insert(WorldRole::Player, create);
    p.repo
        .set_world_cap_defaults(p.world, &allowed)
        .await
        .unwrap();
    let mut changes = Vec::new();
    for id in 1..5 {
        let mut note = p.doc(id, "note");
        note.owner = Some(p.player.user_id);
        note.permissions
            .users
            .insert(p.player.user_id, DocRole::Owner);
        changes.push(p.make(&p.player, vec![note]).await);
    }
    p.set(&p.gm, 2, "/name", json!("Rumour")).await;
    p.set(&p.gm, 3, "/owner", json!(p.other.user_id)).await;
    p.make(&p.gm, vec![p.doc_in(5, "note", 4)]).await;

    p.back(&p.player, changes[0]).await;
    assert!(p.find(1).await.is_none());
    for (id, change) in (2..5).zip(&changes[1..]) {
        let done = p.ask(&p.player, *change).await.unwrap();
        assert!(done.command.is_none() && done.now.is_none());
        assert_eq!(done.notes.len(), 1);
        assert_eq!(done.notes[0].kind, UndoWarningKind::Kept);
        assert!(p.find(id).await.is_some());
    }
}

#[tokio::test]
async fn an_embedded_item_someone_deleted_is_skipped() {
    let p = play().await;
    let mut actor = p.doc(1, "actor");
    let items = [2, 3].map(|id| p.doc(id, "item"));
    actor.embedded.insert("items".into(), items.to_vec());
    p.make(&p.gm, vec![actor]).await;
    let full = json!({ "uses": 1 });
    let changed = [
        ("/embedded/items/0/system", Some(full.clone())),
        ("/embedded/items/1/system", Some(full)),
    ];
    let op = p.update(1, &changed).await;
    let change = p.change(&p.gm, vec![op]).await;
    let mut items = p.value(1, "/embedded/items").await.unwrap();
    items.as_array_mut().unwrap().remove(0);
    p.set(&p.other, 1, "/embedded/items", items).await;

    let (_, notes) = p.back(&p.gm, change).await;
    // The fixture's actor names a picture that does not exist, which is told on any write to it.
    let kinds: Vec<_> = notes.iter().map(|note| note.0).collect();
    assert_eq!(kinds, [UndoWarningKind::Gone, UndoWarningKind::LinkGone]);
    let items = p.stored(1).await.embedded["items"].clone();
    assert_eq!(items.len(), 1);
    assert_eq!((items[0].id, &items[0].system), (test_uuid(3), &json!({})));
}

#[tokio::test]
async fn linked_tokens_get_their_old_pictures() {
    let p = play().await;
    let folders = [5, 6].map(|id| p.doc(id, "asset_folder"));
    p.make(&p.gm, folders.to_vec()).await;
    let old = p.picture(Some(test_uuid(5))).await;
    let new = p.picture(Some(test_uuid(6))).await;
    let spare = p.picture(None).await;
    let pool = |folder: u128| {
        json!({
            "kind": "randomVariant",
            "filter": { "folder": test_uuid(folder), "tags": [] },
            "fallback": { "kind": "image", "asset": spare },
        })
    };
    let mut actor = p.doc(1, "actor");
    actor.engine.as_mut().unwrap()["visual"] = pool(5);
    let linked = |id: u128| {
        let mut token = p.doc_in(id, "token", 2);
        token.engine.as_mut().unwrap()["actor_id"] = json!(test_uuid(1));
        token
    };
    p.make(&p.gm, vec![actor]).await;
    p.make(&p.gm, vec![p.doc(2, "scene"), linked(3)]).await;
    let picture = || p.value(3, "/engine/overrides/visual/asset");
    assert_eq!(picture().await, Some(json!(old)));

    let change = p.set(&p.gm, 1, "/engine/visual", pool(6)).await;
    assert_eq!(picture().await, Some(json!(new)));
    p.file(old, None).await;
    p.make(&p.other, vec![linked(4)]).await;
    p.back(&p.gm, change).await;
    assert_eq!(picture().await, Some(json!(old)));
    // A token that someone added since keeps the picture it got.
    let theirs = p.value(4, "/engine/overrides/visual/asset").await;
    assert_eq!(theirs, Some(json!(new)));

    // A deleted token comes back with the picture it had, too.
    let change = p.delete(&p.gm, 3).await;
    p.back(&p.gm, change).await;
    assert_eq!(picture().await, Some(json!(old)));
}

#[tokio::test]
async fn what_the_server_changed_needs_a_right_once_someone_changed_it_again() {
    let p = play().await;
    let folders = [5, 6].map(|id| p.doc(id, "asset_folder"));
    p.make(&p.gm, folders.to_vec()).await;
    p.picture(Some(test_uuid(5))).await;
    p.picture(Some(test_uuid(6))).await;
    let spare = p.picture(None).await;
    let pool = |folder: u128| {
        json!({
            "kind": "randomVariant",
            "filter": { "folder": test_uuid(folder), "tags": [] },
            "fallback": { "kind": "image", "asset": spare },
        })
    };
    let mut actor = p.doc(1, "actor");
    actor.owner = Some(p.player.user_id);
    actor
        .permissions
        .users
        .insert(p.player.user_id, DocRole::Owner);
    actor.engine.as_mut().unwrap()["visual"] = pool(5);
    // The token stands for the player's actor, but it is the other GM's.
    let mut token = p.doc_in(3, "token", 2);
    token.engine.as_mut().unwrap()["actor_id"] = json!(test_uuid(1));
    token.owner = Some(p.other.user_id);
    p.make(&p.gm, vec![actor]).await;
    p.make(&p.gm, vec![p.doc(2, "scene"), token]).await;

    // The player's new pool draws the token again, as the server.
    let change = p.set(&p.player, 1, "/engine/visual", pool(6)).await;
    p.set(&p.other, 3, "/name", json!("Theirs")).await;
    let refused = p.ask(&p.player, change).await.err();
    assert!(
        matches!(refused, Some(UndoRefusal::Forbidden(_))),
        "{refused:?}"
    );
}

#[tokio::test]
async fn the_drawn_text_of_a_note_follows_its_source() {
    let p = play().await;
    p.make(&p.gm, vec![p.doc(1, "note")]).await;
    p.set(&p.gm, 1, "/engine/source", json!("One")).await;
    let before = p.all().await;
    let change = p.set(&p.gm, 1, "/engine/source", json!("**Two**")).await;
    assert_ne!(
        p.value(1, "/engine/body").await,
        before[0].engine.as_ref().map(|e| e["body"].clone())
    );
    p.back(&p.gm, change).await;
    assert_eq!(p.all().await, before);
}

#[tokio::test]
async fn the_walls_follow_the_scene() {
    let p = play().await;
    p.make(&p.gm, vec![p.doc(2, "scene"), p.doc_in(3, "wall", 2)])
        .await;
    let before = p.all().await;
    let change = p.set(&p.gm, 2, "/permissions/default", json!("none")).await;
    assert_eq!(p.stored(3).await.permissions.default, DocRole::None);
    p.back(&p.gm, change).await;
    assert_eq!(p.all().await, before);
}

#[tokio::test]
async fn only_the_persons_own_change_can_be_named() {
    let p = play().await;
    p.make(&p.gm, vec![p.doc(1, "item")]).await;
    let own = p.set(&p.gm, 1, "/name", json!("Lamp")).await;
    let theirs = p.set(&p.other, 1, "/name", json!("Torch")).await;
    // What a trap writes has the person's name on it, but no record.
    let op = p.update(1, &[("/name", Some(json!("Ash")))]).await;
    let sprung = p
        .room
        .publish(p.repo, &p.gm, vec![op], 1, WriteOrigin::Trigger)
        .await
        .unwrap();
    // Movement that was used up belongs to the move.
    let op = p.update(1, &[("/name", Some(json!("Dust")))]).await;
    let used_up = Uuid::new_v4();
    let spent = Spent {
        token: test_uuid(2),
        combatant: test_uuid(1),
        amount: 1.0,
        round: 1,
        turn: None,
    };
    let tag = WriteTag {
        intent_id: Some(used_up),
        undo: Some(UndoKind::SpentFor { seq: own.seq }),
        spent: vec![spent],
        ..WriteTag::default()
    };
    let origin = WriteOrigin::Client;
    let spent = p
        .room
        .commit_ops_locked(p.repo, &p.gm, vec![op], 1, origin, tag)
        .await
        .unwrap();

    let before = (p.all().await, p.seq().await);
    let changes = [
        theirs,
        ChangeRef {
            seq: sprung.seq,
            change: own.change,
        },
        ChangeRef {
            seq: spent.seq,
            change: used_up,
        },
        ChangeRef {
            seq: own.seq,
            change: Uuid::new_v4(),
        },
        ChangeRef {
            seq: 999,
            change: own.change,
        },
    ];
    for change in changes {
        assert_eq!(
            p.ask(&p.gm, change).await.unwrap_err(),
            never(),
            "{change:?}"
        );
    }
    assert_eq!((p.all().await, p.seq().await), before);
    p.back(&p.gm, own).await;
}

#[tokio::test]
async fn only_the_latest_100_can_be_named() {
    let p = play().await;
    p.make(&p.other, vec![p.doc(1, "item")]).await;
    let mut changes = Vec::new();
    for turn in 0..=UNDO_KEPT {
        changes.push(
            p.set(&p.gm, 1, &format!("/system/turn{turn}"), json!(turn))
                .await,
        );
    }
    assert_eq!(p.ask(&p.gm, changes[0]).await.unwrap_err(), never());
    let (undone, _) = p.back(&p.gm, changes[1]).await;
    assert_eq!(p.value(1, "/system/turn1").await, None);
    p.back(&p.gm, undone).await;
    assert_eq!(p.value(1, "/system/turn1").await, Some(json!(1)));
}

#[tokio::test]
async fn rights_are_those_of_now() {
    let p = play().await;
    let mut item = p.doc(1, "item");
    item.permissions
        .users
        .insert(p.player.user_id, DocRole::Owner);
    p.make(&p.gm, vec![item]).await;
    let change = p.set(&p.player, 1, "/name", json!("Lamp")).await;
    let everyone = p.value(1, "/permissions/users").await.unwrap();
    let taken = p.set(&p.gm, 1, "/permissions/users", json!({})).await;
    let before = (p.all().await, p.seq().await);
    let refusal = p.ask(&p.player, change).await.unwrap_err();
    assert!(matches!(refusal, UndoRefusal::Forbidden(_)), "{refusal:?}");
    assert_eq!((p.all().await, p.seq().await), before);
    p.back(&p.gm, taken).await;
    assert_eq!(p.value(1, "/permissions/users").await, Some(everyone));
    p.back(&p.player, change).await;
    assert_eq!(p.stored(1).await.name, None);
}

#[tokio::test]
async fn a_declared_capability_does_not_stop_a_return() {
    let p = play().await;
    let mut token = p.doc_in(3, "token", 2);
    token.owner = Some(p.player.user_id);
    token.system = json!({ "vision": 5 });
    p.make(&p.gm, vec![p.doc(2, "scene"), token]).await;
    let needed = CapabilityRequirement {
        path_prefix: "/system/vision".into(),
        caps: std::iter::once("mock:gm_vision".to_string()).collect(),
    };
    p.repo
        .set_world_cap_requirements(p.world, &[needed])
        .await
        .unwrap();
    let before = p.all().await;
    let change = p.delete(&p.player, 3).await;
    p.back(&p.player, change).await;
    assert_eq!(p.all().await, before);
}

#[tokio::test]
async fn a_running_combat_in_the_way_leaves_the_change() {
    let p = play().await;
    let combat = |id: u128| {
        let mut combat = p.doc(id, "combat");
        let engine = combat.engine.as_mut().unwrap();
        engine["scene_id"] = json!(test_uuid(2));
        engine["active"] = json!(true);
        combat
    };
    let mut actor = p.doc(4, "actor");
    actor.system = json!({ "mechanics": { "version": "old" } });
    p.make(&p.gm, vec![p.doc(2, "scene"), combat(3), actor])
        .await;
    let ops = vec![
        Operation::Delete {
            doc: p.stored(3).await,
        },
        Operation::Delete {
            doc: p.stored(4).await,
        },
    ];
    let change = p.change(&p.gm, ops).await;
    p.demand_version("actor").await;
    p.make(&p.other, vec![combat(5)]).await;

    let before = (p.all().await, p.seq().await);
    let refusal = p.ask(&p.gm, change).await.unwrap_err();
    assert!(matches!(refusal, UndoRefusal::NotNow(_)), "{refusal:?}");
    assert_eq!((p.all().await, p.seq().await), before);
    p.delete(&p.other, 5).await;
    let (_, notes) = p.back(&p.gm, change).await;
    assert_eq!(notes, [(UndoWarningKind::NotValid, test_uuid(4), None)]);
    assert!(p.find(3).await.is_some() && p.find(4).await.is_none());
}

#[tokio::test]
async fn naming_a_change_twice_writes_once() {
    let p = play().await;
    p.make(&p.gm, vec![p.doc(1, "item")]).await;
    let change = p.set(&p.gm, 1, "/name", json!("Lamp")).await;
    let (undone, _) = p.back(&p.gm, change).await;
    let before = (p.all().await, p.seq().await);
    let again = p.ask(&p.gm, change).await.unwrap();
    assert!(again.command.is_none());
    assert_eq!(again.now, Some(undone));
    assert_eq!((p.all().await, p.seq().await), before);
}

#[tokio::test]
async fn a_room_opened_later_can_put_it_back() {
    let mut p = play().await;
    p.make(&p.gm, vec![p.doc(1, "item")]).await;
    let change = p.delete(&p.gm, 1).await;
    p.room = RoomRegistry::new()
        .get_or_create(p.repo, p.world)
        .await
        .unwrap()
        .unwrap();
    p.back(&p.gm, change).await;
    assert!(p.find(1).await.is_some());
}

/// The move of document id from one parent to another; None is the top level.
fn moved(id: u128, from: Option<u128>, to: Option<u128>) -> Operation {
    Operation::Move {
        doc_id: test_uuid(id),
        parent_id: to.map(test_uuid),
        old_parent_id: from.map(test_uuid),
    }
}

#[tokio::test]
async fn a_new_note_that_holds_an_older_one_stays() {
    let p = play().await;
    p.make(&p.other, vec![p.doc(3, "note"), p.doc_in(2, "note", 3)])
        .await;
    let made = p.make(&p.gm, vec![p.doc(1, "note")]).await;
    let into = p.change(&p.gm, vec![moved(2, Some(3), Some(1))]).await;
    p.delete(&p.other, 3).await;
    let done = p.ask(&p.gm, into).await.unwrap();
    assert!(done.now.is_none());
    let done = p.ask(&p.gm, made).await.unwrap();
    assert!(done.now.is_none());
    let notes: Vec<_> = done.notes.iter().map(|n| (n.kind, n.document)).collect();
    assert_eq!(notes, [(UndoWarningKind::Kept, test_uuid(1))]);
    assert_eq!(p.stored(2).await.parent_id, Some(test_uuid(1)));
}

#[tokio::test]
async fn a_note_that_cannot_go_back_keeps_the_new_one_it_lies_in() {
    let p = play().await;
    let mut inner = p.doc_in(2, "note", 3);
    inner.system = json!({ "mechanics": { "version": "old" } });
    p.make(&p.other, vec![p.doc(3, "note"), inner]).await;
    let version = p
        .update(2, &[("/system/mechanics/version", Some(json!(1)))])
        .await;
    let made = Operation::Create {
        doc: p.doc(1, "note"),
    };
    let change = p
        .change(&p.gm, vec![made, moved(2, Some(3), Some(1)), version])
        .await;
    p.demand_version("note").await;
    let refusal = p.ask(&p.gm, change).await.unwrap_err();
    assert!(matches!(refusal, UndoRefusal::Impossible(_)), "{refusal:?}");
    assert!(p.find(1).await.is_some());
    assert_eq!(p.stored(2).await.parent_id, Some(test_uuid(1)));
}

#[tokio::test]
async fn a_refused_value_does_not_turn_away_what_goes_back_under_it() {
    let p = play().await;
    let mut held = p.doc_in(6, "note", 4);
    held.system = json!({ "mechanics": { "version": "old" } });
    let mut inner = p.doc_in(7, "note", 6);
    inner.system = json!({ "mechanics": { "version": 1 } });
    p.make(&p.gm, vec![p.doc(4, "note"), p.doc(5, "note"), held, inner])
        .await;
    let version = p
        .update(6, &[("/system/mechanics/version", Some(json!(1)))])
        .await;
    let ops = vec![moved(6, Some(4), Some(5)), moved(7, Some(6), None), version];
    let change = p.change(&p.gm, ops).await;
    p.demand_version("note").await;
    let (_, notes) = p.back(&p.gm, change).await;
    assert_eq!(notes, [(UndoWarningKind::NotValid, test_uuid(6), None)]);
    assert_eq!(p.stored(7).await.parent_id, Some(test_uuid(6)));
}

#[tokio::test]
async fn what_goes_back_under_a_document_that_goes_back_stays() {
    let p = play().await;
    let older = vec![
        p.doc(4, "note"),
        p.doc_in(5, "note", 4),
        p.doc_in(6, "note", 5),
    ];
    p.make(&p.other, older).await;
    let before = p.all().await;
    let made = Operation::Create {
        doc: p.doc(1, "note"),
    };
    let ops = vec![made, moved(5, Some(4), Some(1)), moved(6, Some(5), Some(1))];
    let change = p.change(&p.gm, ops).await;
    let (_, notes) = p.back(&p.gm, change).await;
    assert_eq!(notes, []);
    assert_eq!(p.all().await, before);
}

#[tokio::test]
async fn what_others_put_in_is_named_each_time_it_goes() {
    let p = play().await;
    let change = p.make(&p.gm, vec![p.doc(1, "note")]).await;
    p.make(&p.other, vec![p.doc_in(2, "note", 1)]).await;
    let (undone, _) = p.back(&p.gm, change).await;
    let (redone, _) = p.back(&p.gm, undone).await;
    let (_, notes) = p.back(&p.gm, redone).await;
    let inside = (UndoWarningKind::RemovedInside, test_uuid(1), None);
    assert_eq!(notes, [inside]);
}

#[tokio::test]
async fn a_new_document_others_changed_since_goes_with_a_note() {
    let p = play().await;
    let change = p.make(&p.gm, vec![p.doc(1, "note")]).await;
    p.set(&p.other, 1, "/name", json!("Rumour")).await;
    let (_, notes) = p.back(&p.gm, change).await;
    assert_eq!(notes, [(UndoWarningKind::ChangedSince, test_uuid(1), None)]);
    assert!(p.find(1).await.is_none());
}

#[tokio::test]
async fn a_region_put_back_knows_who_stands_in_it() {
    let (p, h) = trapped().await;
    let inside = || async {
        let scene = h.room.scene.read().await;
        let regions = scene.region_membership_of(h.token_id);
        regions.map(|regions| regions.len()).unwrap_or(0)
    };
    let change = p.delete(&p.gm, 3).await;
    move_token(h, vec![h.start, h.adj]).await;
    assert_eq!(inside().await, 0);
    p.back(&p.gm, change).await;
    assert_eq!(inside().await, 1);
}

#[tokio::test]
async fn a_combat_switched_with_a_bad_document_is_switched_back() {
    let p = play().await;
    let combat = |id: u128, active: bool| {
        let mut combat = p.doc(id, "combat");
        let engine = combat.engine.as_mut().unwrap();
        engine["scene_id"] = json!(test_uuid(2));
        engine["active"] = json!(active);
        combat
    };
    let mut actor = p.doc(30, "actor");
    actor.system = json!({ "mechanics": { "version": "old" } });
    let docs = vec![
        p.doc(2, "scene"),
        combat(10, true),
        combat(20, false),
        actor,
    ];
    p.make(&p.gm, docs).await;
    let ops = vec![
        p.update(10, &[("/engine/active", Some(json!(false)))])
            .await,
        p.update(20, &[("/engine/active", Some(json!(true)))]).await,
        p.update(30, &[("/system/mechanics/version", Some(json!(1)))])
            .await,
    ];
    let change = p.change(&p.gm, ops).await;
    p.demand_version("actor").await;
    let (_, notes) = p.back(&p.gm, change).await;
    assert_eq!(notes, [(UndoWarningKind::NotValid, test_uuid(30), None)]);
    assert_eq!(p.value(10, "/engine/active").await, Some(json!(true)));
    assert_eq!(p.value(20, "/engine/active").await, Some(json!(false)));
}

#[tokio::test]
async fn a_dry_run_leaves_a_running_glide_alone() {
    use crate::agent::session::AgentSession;
    use crate::commands::call::{in_call, CallMode, CallScope};

    let (p, h) = trapped().await;
    let token = serde_json::to_value(p.repo.get_document(h.token_id).await.unwrap()).unwrap();
    let raise = Operation::Update {
        doc_id: h.token_id,
        changes: vec![FieldChange {
            path: "/engine/elevation".into(),
            old: token
                .pointer("/engine/elevation")
                .cloned()
                .unwrap_or(Value::Null),
            new: json!(5),
            remove: false,
        }],
    };
    // One program makes the change and then asks to have it back.
    let session = Arc::new(AgentSession::new(Uuid::new_v4(), p.gm.user_id, p.world, 0));
    let call = |mode| Arc::new(CallScope::new(session.clone(), mode));
    let change = in_call(call(CallMode::Commit), p.change(&p.gm, vec![raise])).await;
    move_token(h, vec![h.start, h.adj]).await;
    let gliding = || async { h.room.moving.lock().await.contains_key(&h.token_id) };
    assert!(gliding().await);
    in_call(call(CallMode::DryRun), p.ask(&p.gm, change))
        .await
        .unwrap();
    assert!(gliding().await);
}

#[tokio::test]
async fn a_validator_that_faults_in_a_try_is_counted_like_any_other_fault() {
    let dir = tempfile::tempdir().unwrap();
    write_room_faulting_module(dir.path(), "mod-x", "item");
    let (repo, world, gm) = repo_with_world().await;
    let repo: &'static SqliteRepository = Box::leak(Box::new(repo.with_modules_dir(dir.path())));
    let room = RoomRegistry::new()
        .get_or_create(repo, world)
        .await
        .unwrap()
        .unwrap();
    let p = Play {
        repo,
        world,
        room,
        gm,
        other: gm,
        player: gm,
        modules_dir: no_modules(),
        cache: Arc::new(crate::modules::ModuleScanCache::new()),
    };
    let mut actor = p.doc(1, "actor");
    actor.system = json!({ "mechanics": { "version": "old" } });
    p.make(&p.gm, vec![actor, room_item_doc(2, world)]).await;
    let ops = vec![
        p.update(1, &[("/system/mechanics/version", Some(json!(1)))])
            .await,
        p.update(2, &[("/system/hp", Some(json!(3)))]).await,
    ];
    let change = p.change(&p.gm, ops).await;
    p.demand_version("actor").await;
    let module = crate::modules::WorldModuleEntry {
        id: "mod-x".into(),
        validators_enabled: true,
    };
    repo.set_world_enabled_modules(world, &[module])
        .await
        .unwrap();
    for _ in 1..crate::sandbox::VALIDATOR_FAULT_LIMIT {
        let create = Operation::Create {
            doc: room_item_doc(3, world),
        };
        let origin = WriteOrigin::Client;
        let refused = repo.apply_intent(&gm, world, vec![create], 1, origin).await;
        assert!(matches!(refused, Err(DataError::Validator(_))));
    }
    let refusal = p.ask(&p.gm, change).await.unwrap_err();
    assert!(matches!(refusal, UndoRefusal::NotNow(_)), "{refusal:?}");
    let entries = repo.world_enabled_modules(world).await.unwrap();
    assert!(!entries[0].validators_enabled);
}

#[tokio::test]
async fn a_document_whose_owner_left_the_server_returns_without_one() {
    let p = play().await;
    let mut note = p.doc(1, "note");
    note.owner = Some(p.player.user_id);
    p.make(&p.gm, vec![note]).await;
    let change = p.delete(&p.gm, 1).await;
    let pool = p.repo.pool().clone();
    crate::auth::session::SqlxSqliteStore::new(pool.clone(), pool)
        .migrate()
        .await
        .unwrap();
    p.repo.delete_user(p.player.user_id).await.unwrap();
    p.back(&p.gm, change).await;
    assert_eq!(p.stored(1).await.owner, None);
}
