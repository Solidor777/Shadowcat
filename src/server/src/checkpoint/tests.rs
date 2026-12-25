//! The store of backups and checkpoints.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::json;
use tempfile::TempDir;
use uuid::Uuid;

use super::*;
use crate::auth::role::ServerRole;
use crate::chat::{build_message_doc, Audience, MessageDraft, MessageKind, Segment};
use crate::config::Config;
use crate::data::command::{FieldChange, Operation, WriteOrigin};
use crate::data::document::tests::world_scoped_doc;
use crate::data::document::{Document, WorldRole};
use crate::data::membership::PermissionContext;
use crate::data::repository::Repository;
use crate::data::sqlite::SqliteRepository;
use crate::data::world_seed::{missing_config_ops, SETTINGS_DOC_TYPES};
use crate::test_ids::test_uuid;
use crate::trash::Trash;

/// A world with a store of its own.
struct Held {
    /// The repository.
    repo: SqliteRepository,
    /// The world.
    world: Uuid,
    /// Its GM.
    gm: PermissionContext,
    /// The folder of the store.
    root: TempDir,
    /// The folder of the trash.
    bin: TempDir,
    /// The store.
    store: CheckpointStore,
}

/// A new world and store.
async fn held() -> Held {
    let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    let user_id = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", user_id, 0).await.unwrap().id;
    let (root, bin) = (TempDir::new().unwrap(), TempDir::new().unwrap());
    let store = store_on(root.path(), bin.path());
    Held {
        repo,
        world,
        gm: PermissionContext {
            user_id,
            world_role: WorldRole::Gm,
        },
        root,
        bin,
        store,
    }
}

/// A store on these folders.
fn store_on(root: &Path, bin: &Path) -> CheckpointStore {
    let config = Config {
        trash_dir: Some(bin.to_string_lossy().into_owned()),
        ..Config::default()
    };
    CheckpointStore::new(root.to_path_buf(), Arc::new(Trash::from_config(&config)))
}

/// The files of `dir`, by name; none when the folder is not there.
fn names(dir: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

impl Held {
    /// A document of this type.
    fn doc(&self, id: u128, doc_type: &str) -> Document {
        let mut doc = world_scoped_doc(self.world, test_uuid(id), doc_type);
        doc.system = json!({ "hp": 1 });
        doc
    }

    /// Writes documents.
    async fn create(&self, docs: Vec<Document>) {
        let ops = docs
            .into_iter()
            .map(|doc| Operation::Create { doc })
            .collect();
        self.repo
            .apply_intent(&self.gm, self.world, ops, 1, WriteOrigin::Client)
            .await
            .unwrap();
    }

    /// Writes `hp` of a document.
    async fn set_hp(&self, id: u128, hp: i64) {
        let doc = self
            .repo
            .get_document(test_uuid(id))
            .await
            .unwrap()
            .unwrap();
        let op = Operation::Update {
            doc_id: doc.id,
            changes: vec![FieldChange {
                remove: false,
                path: "/system/hp".into(),
                old: doc.system["hp"].clone(),
                new: json!(hp),
            }],
        };
        self.repo
            .apply_intent(&self.gm, self.world, vec![op], 1, WriteOrigin::Client)
            .await
            .unwrap();
    }

    /// Asks the store to save `scope`.
    async fn save(&self, scope: BackupScope, automatic: Option<AutomaticReason>, now: i64) -> Made {
        let request = MakeBackup {
            world: self.world,
            scope,
            name: None,
            tags: Vec::new(),
            made_by: self.gm.user_id,
            automatic,
            server: None,
            port_forwarding: None,
            now,
        };
        self.store.make(&self.repo, request).await.unwrap()
    }

    /// The checkpoint a person makes of the whole world.
    async fn checkpoint(&self, now: i64) -> CheckpointView {
        match self.save(BackupScope::World, None, now).await.row {
            SavedRow::Checkpoint(view) => view,
            row => panic!("{row:?}"),
        }
    }

    /// Everything the store lists.
    async fn rows(&self) -> Vec<SavedRow> {
        let filter = BackupFilter {
            limit: 500,
            ..BackupFilter::default()
        };
        self.store.list(self.world, &filter).await.unwrap().rows
    }

    /// The listed checkpoints.
    async fn checkpoints(&self) -> Vec<CheckpointView> {
        let rows = self.rows().await.into_iter();
        rows.filter_map(|row| match row {
            SavedRow::Checkpoint(view) => Some(view),
            _ => None,
        })
        .collect()
    }

    /// A folder of the world in the store.
    fn folder(&self, name: &str) -> PathBuf {
        self.root.path().join(self.world.to_string()).join(name)
    }

    /// The backup of the first version of document `id` in a checkpoint.
    async fn saved(&self, checkpoint: Uuid, id: u128) -> BackupId {
        let entries = self.store.entries(self.world, checkpoint).await.unwrap();
        let entry = entries.iter().find(|e| e.document == test_uuid(id));
        entry.expect("the document is listed").backup
    }
}

#[tokio::test]
async fn one_document_is_a_backup_and_a_scene_with_walls_is_a_checkpoint() {
    let h = held().await;
    let mut scene = h.doc(1, "scene");
    scene.engine = Some(json!({
        "grid": { "kind": "square", "size": 100 }, "levels": [], "backgroundAudio": []
    }));
    let mut wall = h.doc(2, "wall");
    wall.parent_id = Some(scene.id);
    wall.engine = Some(json!({
        "seg": { "x1": 0, "y1": 0, "x2": 100, "y2": 0 }, "blocksSight": true
    }));
    let whisper = h.doc(3, "mock-whisper");
    h.create(vec![
        scene,
        wall,
        whisper,
        h.doc(4, "mock-note"),
        h.doc(5, "mock-note"),
    ])
    .await;
    h.repo
        .set_world_enabled_modules(h.world, &[])
        .await
        .unwrap();
    let ids = |ids: &[u128]| BackupScope::Documents {
        ids: ids.iter().map(|&id| test_uuid(id)).collect(),
    };
    let one = h.save(ids(&[4]), None, 2).await.row;
    assert!(matches!(one, SavedRow::Backup(_)), "{one:?}");
    let group = h.save(ids(&[1]), None, 2).await.row;
    let SavedRow::Checkpoint(group) = group else {
        panic!("{group:?}")
    };
    assert_eq!(group.types.get("wall"), Some(&1));
    let typed = BackupScope::Type {
        doc_type: "mock-note".into(),
    };
    let typed = h.save(typed, None, 2).await.row;
    assert!(matches!(typed, SavedRow::Checkpoint(_)), "{typed:?}");

    let world = h.checkpoint(3).await;
    h.saved(world.id, 3).await;
}

#[tokio::test]
async fn settings_are_only_in_the_settings_scope() {
    let h = held().await;
    let seed = missing_config_ops(&[], h.world, None, 1);
    h.repo
        .apply_intent(&h.gm, h.world, seed, 1, WriteOrigin::ConfigSeed)
        .await
        .unwrap();
    h.create(vec![h.doc(1, "mock-note")]).await;
    h.repo
        .set_world_enabled_modules(h.world, &[])
        .await
        .unwrap();
    let apart =
        |doc_type: &str| SETTINGS_DOC_TYPES.contains(&doc_type) || doc_type == "system-defaults";
    let world = h.checkpoint(2).await;
    assert!(!world.types.keys().any(|t| apart(t)), "{:?}", world.types);
    assert_eq!(h.store.settings(h.world, world.id).await.unwrap(), None);
    let types = h.repo.document_types(h.world).await.unwrap();
    assert!(!types.iter().any(|t| apart(&t.doc_type)), "{types:?}");

    let SavedRow::Checkpoint(settings) = h.save(BackupScope::Settings, None, 3).await.row else {
        panic!("the settings are a checkpoint")
    };
    let mut held: Vec<&str> = settings.types.keys().map(String::as_str).collect();
    let mut seven = SETTINGS_DOC_TYPES.to_vec();
    held.sort_unstable();
    seven.sort_unstable();
    assert_eq!((held, seven.len()), (seven.clone(), 7));
    let held = h.store.settings(h.world, settings.id).await.unwrap();
    let rows = held.expect("a checkpoint of the settings").rows;
    assert!(!rows.is_empty());
    assert_eq!(h.checkpoints().await, vec![world]);
    let of_settings = BackupFilter {
        scope: Some("settings".into()),
        limit: 10,
        ..BackupFilter::default()
    };
    let listed = h.store.list(h.world, &of_settings).await.unwrap().rows;
    assert_eq!(listed, vec![SavedRow::Checkpoint(settings)]);

    let dice = h
        .repo
        .query_documents(h.world, "dice-settings")
        .await
        .unwrap();
    for scope in [
        BackupScope::Type {
            doc_type: "dice-settings".into(),
        },
        BackupScope::Documents {
            ids: vec![dice[0].id],
        },
    ] {
        let request = MakeBackup {
            world: h.world,
            scope,
            name: None,
            tags: Vec::new(),
            made_by: h.gm.user_id,
            automatic: None,
            server: None,
            port_forwarding: None,
            now: 4,
        };
        let refused = h.store.make(&h.repo, request).await;
        assert!(
            matches!(refused, Err(BackupFault::Invalid(_))),
            "{refused:?}"
        );
    }
}

#[tokio::test]
async fn an_unchanged_document_is_not_saved_again() {
    let h = held().await;
    h.create(vec![h.doc(1, "mock-note")]).await;
    let one = BackupScope::Documents {
        ids: vec![test_uuid(1)],
    };
    let first = h.save(one.clone(), None, 1).await;
    let second = h.save(one, None, 2).await;
    assert!(!first.unchanged && second.unchanged);
    assert_eq!(first.row, second.row);
}

#[tokio::test]
async fn a_checkpoint_without_its_own_file_is_not_listed() {
    let h = held().await;
    h.create(vec![h.doc(1, "mock-note")]).await;
    let cut = h.checkpoint(1).await;
    let own = h.folder("checkpoints").join(format!("{}.json", cut.id));
    std::fs::rename(own, h.root.path().join("aside")).unwrap();
    assert!(h.rows().await.is_empty());
}

#[tokio::test]
async fn a_damaged_file_is_named_and_the_rest_is_listed() {
    let h = held().await;
    h.create(vec![h.doc(1, "mock-note")]).await;
    let sound = h.checkpoint(1).await;
    h.set_hp(1, 2).await;
    let cut = h.checkpoint(2).await;
    let list = h
        .folder("checkpoints")
        .join(format!("{}.list.json.gz", cut.id));
    let bytes = std::fs::read(&list).unwrap();
    std::fs::write(&list, &bytes[..bytes.len() / 2]).unwrap();

    let rows = h.rows().await;
    let damaged = rows.iter().any(|row| {
        matches!(row, SavedRow::Damaged { id, .. } if *id == Some(SavedId::Checkpoint(cut.id)))
    });
    assert!(damaged, "{rows:?}");
    assert_eq!(h.checkpoints().await, vec![sound.clone()]);
    let read = h.store.entries(h.world, cut.id).await;
    assert!(matches!(read, Err(BackupFault::Damaged { .. })), "{read:?}");

    let file = h
        .folder("checkpoints")
        .join(format!("{}.documents.json.gz", sound.id));
    let mut bytes = std::fs::read(&file).unwrap();
    let middle = bytes.len() / 2;
    bytes[middle] ^= 0x55;
    std::fs::write(&file, bytes).unwrap();
    let backup = h.saved(sound.id, 1).await;
    let read = h.store.read(h.world, backup).await;
    assert!(matches!(read, Err(BackupFault::Damaged { .. })), "{read:?}");

    // Well packed, but no document.
    let one = BackupScope::Documents {
        ids: vec![test_uuid(1)],
    };
    let SavedRow::Backup(single) = h.save(one, None, 3).await.row else {
        panic!("one document is a backup")
    };
    let file = h.folder("backups").join(format!("{}.json.gz", single.id));
    std::fs::write(&file, super::files::pack(b"not a document").unwrap()).unwrap();
    let read = h.store.read(h.world, single.id).await;
    assert!(matches!(read, Err(BackupFault::Damaged { .. })), "{read:?}");
}

#[tokio::test]
async fn a_deleted_checkpoint_is_one_entry_in_the_trash() {
    let h = held().await;
    h.create(vec![h.doc(1, "mock-note"), h.doc(2, "mock-note")])
        .await;
    let one = BackupScope::Documents {
        ids: vec![test_uuid(1)],
    };
    let SavedRow::Backup(single) = h.save(one, None, 1).await.row else {
        panic!("one document is a backup")
    };
    let checkpoint = h.checkpoint(2).await;
    h.store
        .delete(h.world, SavedId::Checkpoint(checkpoint.id))
        .await
        .unwrap();
    assert!(names(&h.folder("checkpoints")).is_empty());
    assert_eq!(names(h.bin.path()).len(), 1);
    h.store.read(h.world, single.id).await.unwrap();
}

#[tokio::test]
async fn the_versions_of_a_document() {
    let h = held().await;
    h.create(vec![h.doc(1, "mock-note"), h.doc(2, "mock-note")])
        .await;
    let one = BackupScope::Documents {
        ids: vec![test_uuid(1)],
    };
    h.save(one, None, 1).await;
    let first = h.checkpoint(2).await;
    let second = h.checkpoint(3).await;
    let of_one = BackupFilter {
        document: Some(test_uuid(1)),
        limit: 10,
        ..BackupFilter::default()
    };
    let versions = || async {
        let page = h.store.list(h.world, &of_one).await.unwrap();
        let views = page.rows.into_iter().map(|row| match row {
            SavedRow::Backup(view) => view,
            row => panic!("{row:?}"),
        });
        views.collect::<Vec<_>>()
    };
    let same = versions().await;
    assert_eq!(same.len(), 1);
    let mut named: Vec<Uuid> = same[0].checkpoints.iter().map(|c| c.id).collect();
    let mut both = vec![first.id, second.id];
    named.sort();
    both.sort();
    assert_eq!(named, both);

    h.set_hp(1, 2).await;
    h.checkpoint(4).await;
    let two = versions().await;
    assert_eq!(two.len(), 2);
    // The newer one lies only in a checkpoint.
    let new = h.store.read(h.world, two[0].id).await.unwrap().document;
    let old = h.store.read(h.world, two[1].id).await.unwrap().document;
    assert_eq!(
        (&new.system["hp"], &old.system["hp"]),
        (&json!(2), &json!(1))
    );
    let alone = h.store.delete(h.world, SavedId::Backup(two[0].id)).await;
    assert!(matches!(alone, Err(BackupFault::NotFound)), "{alone:?}");
    assert!(!two[0].alone && two[1].alone);

    // Naming it makes it a single backup as well, which stays without the checkpoint.
    let item = SavedId::Backup(two[0].id);
    let named = h
        .store
        .update(h.world, item, Some("Hurt".into()), None)
        .await;
    assert!(
        matches!(named, Ok(SavedRow::Backup(ref view)) if view.alone),
        "{named:?}"
    );
    for view in h.checkpoints().await {
        let gone = SavedId::Checkpoint(view.id);
        h.store.delete(h.world, gone).await.unwrap();
    }
    let kept = versions().await;
    assert_eq!((kept[0].id, kept[0].name.as_str()), (two[0].id, "Hurt"));
    h.store.read(h.world, kept[0].id).await.unwrap();
}

#[tokio::test]
async fn the_oldest_server_made_one_is_dropped() {
    let h = held().await;
    h.create(vec![h.doc(1, "mock-note")]).await;
    let asked = h.checkpoint(0).await;
    let server = Some(AutomaticReason::BeforeRestore);
    let one = BackupScope::Documents {
        ids: vec![test_uuid(1)],
    };
    let single = |rows: &[SavedRow]| {
        let backups = rows.iter().filter(|r| matches!(r, SavedRow::Backup(_)));
        backups.count()
    };
    let settings = || async {
        let filter = BackupFilter {
            scope: Some("settings".into()),
            limit: 100,
            ..BackupFilter::default()
        };
        h.store.list(h.world, &filter).await.unwrap().rows.len()
    };
    for number in 1..=20 {
        h.save(BackupScope::World, server, number).await;
        h.save(BackupScope::Settings, server, number).await;
        h.set_hp(1, number + 1).await;
        h.save(one.clone(), server, number).await;
    }
    h.save(BackupScope::World, server, 21).await;
    h.store.drop_old(h.world).await.unwrap();
    let left = h.checkpoints().await;
    assert_eq!(left.len(), 21);
    assert!(left.iter().all(|c| c.made_at != 1), "{left:?}");
    assert!(left.iter().any(|c| c.id == asked.id));
    assert_eq!((single(&h.rows().await), settings().await), (20, 20));

    h.set_hp(1, 100).await;
    h.save(one.clone(), server, 22).await;
    h.save(BackupScope::World, server, 22).await;
    h.store.drop_old(h.world).await.unwrap();
    assert_eq!(h.checkpoints().await.len(), 21);
    assert_eq!((single(&h.rows().await), settings().await), (20, 20));

    // A name or a tag makes the oldest ones a person's, so newer ones do not push them out.
    let rows = h.rows().await;
    let checkpoint = rows.iter().rev().find_map(|row| match row {
        SavedRow::Checkpoint(v) if v.automatic.is_some() => Some(SavedId::Checkpoint(v.id)),
        _ => None,
    });
    let backup = rows.iter().rev().find_map(|row| match row {
        SavedRow::Backup(v) if v.automatic.is_some() => Some(SavedId::Backup(v.id)),
        _ => None,
    });
    let (checkpoint, backup) = (checkpoint.unwrap(), backup.unwrap());
    let name = Some("Kept".to_string());
    h.store
        .update(h.world, checkpoint, name, None)
        .await
        .unwrap();
    let tags = Some(vec!["keep".to_string()]);
    h.store.update(h.world, backup, None, tags).await.unwrap();
    for number in 23..=24 {
        h.set_hp(1, number + 100).await;
        h.save(one.clone(), server, number).await;
        h.save(BackupScope::World, server, number).await;
    }
    h.store.drop_old(h.world).await.unwrap();
    let kept = h.rows().await;
    let persons = |id: SavedId| {
        kept.iter().any(|row| match row {
            SavedRow::Checkpoint(v) => SavedId::Checkpoint(v.id) == id && v.automatic.is_none(),
            SavedRow::Backup(v) => SavedId::Backup(v.id) == id && v.automatic.is_none(),
            SavedRow::Damaged { .. } => false,
        })
    };
    assert!(persons(checkpoint) && persons(backup), "{kept:?}");
}

#[tokio::test]
async fn a_token_and_a_message_are_listed_by_the_name_a_gm_knows() {
    let h = held().await;
    let mut actor = h.doc(1, "actor");
    actor.name = Some("Bram".into());
    let mut scene = h.doc(2, "scene");
    scene.name = Some("Cellar".into());
    let mut linked = h.doc(3, "token");
    linked.parent_id = Some(scene.id);
    linked.engine.as_mut().unwrap()["actor_id"] = json!(actor.id);
    let mut instanced = h.doc(4, "token");
    instanced.parent_id = Some(scene.id);
    let mut copy = h.doc(5, "actor");
    copy.name = None;
    copy.engine.as_mut().unwrap()["displayName"] = json!("Goblin");
    instanced.embedded.insert("actor".into(), vec![copy]);
    let draft = MessageDraft {
        channel: "ooc".into(),
        actor_owner: None,
        audience: Audience::Public,
        kind: MessageKind::Normal,
        content: vec![Segment::Text {
            text: "The door at the far end of the cellar creaks open".into(),
        }],
        source: None,
        system: None,
    };
    let message = build_message_doc(h.world, h.gm.user_id, draft, 1);
    let said = message.id;
    let docs = vec![actor, scene, linked, instanced, message];
    let ops = docs.into_iter().map(|doc| Operation::Create { doc });
    h.repo
        .apply_intent(&h.gm, h.world, ops.collect(), 1, WriteOrigin::BackupRestore)
        .await
        .unwrap();
    let first_words = "The door at the far end of the…";

    let world = h.checkpoint(2).await;
    let entries = h.store.entries(h.world, world.id).await.unwrap();
    let name = |id: Uuid| {
        let entry = entries.iter().find(|e| e.document == id).unwrap();
        entry.name.clone()
    };
    assert_eq!(name(test_uuid(3)).as_deref(), Some("Bram"));
    assert_eq!(name(test_uuid(4)).as_deref(), Some("Goblin"));
    assert_eq!(name(said).as_deref(), Some(first_words));

    // A backup of one token, whose actor lies only in the world.
    let one = BackupScope::Documents {
        ids: vec![test_uuid(3)],
    };
    let SavedRow::Backup(view) = h.save(one, None, 3).await.row else {
        panic!("a backup was made");
    };
    assert_eq!(
        (view.document_name.as_deref(), view.name.as_str()),
        (Some("Bram"), "Bram")
    );
    let entry = h.store.entry(h.world, view.id).await.unwrap();
    assert_eq!(entry.name.as_deref(), Some("Bram"));
    // The same version saved again takes the name its actor has by then.
    h.repo
        .apply_intent(
            &h.gm,
            h.world,
            vec![Operation::Update {
                doc_id: test_uuid(1),
                changes: vec![FieldChange {
                    path: "/name".into(),
                    old: json!("Bram"),
                    new: json!("Bran"),
                    remove: false,
                }],
            }],
            4,
            WriteOrigin::BackupRestore,
        )
        .await
        .unwrap();
    let one = BackupScope::Documents {
        ids: vec![test_uuid(3)],
    };
    let SavedRow::Backup(again) = h.save(one, None, 5).await.row else {
        panic!("a backup was made");
    };
    assert_eq!(
        (again.id, again.document_name.as_deref()),
        (view.id, Some("Bran"))
    );
}

#[tokio::test]
async fn a_type_added_by_a_module_is_listed_with_its_count() {
    let h = held().await;
    h.create(vec![h.doc(1, "mock-vehicle"), h.doc(2, "mock-vehicle")])
        .await;
    let checkpoint = h.checkpoint(1).await;
    assert_eq!(checkpoint.types.get("mock-vehicle"), Some(&2));
    let types = h.repo.document_types(h.world).await.unwrap();
    let vehicle = types.iter().find(|t| t.doc_type == "mock-vehicle").unwrap();
    assert_eq!((vehicle.count, vehicle.standalone), (2, true));
}

#[test]
fn only_ids_become_paths() {
    let document = test_uuid(1);
    for text in ["..", "a/b", "C:\\x", "", "x.00"] {
        assert!(text.parse::<SavedId>().is_err(), "{text}");
    }
    let good = format!("{document}.{}", "ab".repeat(16));
    assert!(good.parse::<SavedId>().is_ok());
    for text in [
        format!("{good}/.."),
        format!("{document}.{}", "a".repeat(31)),
        format!("{document}/.{}", "ab".repeat(16)),
    ] {
        assert!(text.parse::<SavedId>().is_err(), "{text}");
    }
}

#[tokio::test]
async fn names_and_tags_live_in_the_files() {
    let h = held().await;
    h.create(vec![h.doc(1, "mock-note")]).await;
    let made = h.checkpoint(1).await;
    let id = SavedId::Checkpoint(made.id);
    h.store
        .update(h.world, id, Some("Before".into()), Some(vec!["a".into()]))
        .await
        .unwrap();
    let again = store_on(h.root.path(), h.bin.path());
    let filter = BackupFilter {
        limit: 10,
        ..BackupFilter::default()
    };
    let rows = again.list(h.world, &filter).await.unwrap().rows;
    let SavedRow::Checkpoint(view) = &rows[0] else {
        panic!("{rows:?}")
    };
    assert_eq!(
        (view.name.as_str(), &view.tags[..]),
        ("Before", &["a".to_string()][..])
    );
}
