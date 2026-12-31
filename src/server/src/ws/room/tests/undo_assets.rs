//! `Room::delete_assets` and putting such a delete back.

use std::sync::Arc;

use serde_json::json;

use super::*;
use crate::data::asset::removal::AssetStore;
use crate::data::asset::{Asset, AssetMeta};
use crate::data::document::DocRole;
use crate::test_ids::test_uuid;
use crate::trash::{Trash, TrashRetention};
use crate::ws::protocol::{ChangeRef, UndoWarningKind};
use crate::ws::room::undo::{ModuleSource, PutBack, UndoRefusal, UndoRequest};
use crate::ws::room::AssetDelete;

/// A world with a GM, its asset files and its trash.
struct Files {
    /// The store.
    repo: SqliteRepository,
    /// The world.
    world: Uuid,
    /// Its room.
    room: Arc<Room>,
    /// The GM.
    gm: PermissionContext,
    /// Where the asset files and the trash are.
    dir: tempfile::TempDir,
    /// The server trash.
    trash: Trash,
    /// The scan cache of the empty modules folder.
    cache: Arc<crate::modules::ModuleScanCache>,
}

/// The test world with a trash of this retention.
async fn files(retention: TrashRetention) -> Files {
    let (repo, world, gm) = repo_with_world().await;
    let room = RoomRegistry::new()
        .get_or_create(&repo, world)
        .await
        .unwrap()
        .unwrap();
    let dir = tempfile::tempdir().unwrap();
    let trash = Trash::new(dir.path().join("trash"), retention);
    Files {
        repo,
        world,
        room,
        gm,
        dir,
        trash,
        cache: Arc::new(crate::modules::ModuleScanCache::new()),
    }
}

impl Files {
    /// Where the asset files are.
    fn store<'a>(&'a self, root: &'a std::path::Path) -> AssetStore<'a> {
        AssetStore {
            root,
            trash: &self.trash,
        }
    }

    /// Makes the folder `id`, in `parent` when one is named.
    async fn folder(&self, id: u128, parent: Option<u128>) {
        let mut doc = crate::data::document::tests::world_scoped_doc(
            self.world,
            test_uuid(id),
            "asset_folder",
        );
        doc.permissions.default = DocRole::Observer;
        doc.system = json!({});
        doc.engine = Some(json!({ "sort": 0 }));
        doc.parent_id = parent.map(test_uuid);
        let ops = vec![Operation::Create { doc }];
        self.room
            .publish(&self.repo, &self.gm, ops, 1, WriteOrigin::Client)
            .await
            .unwrap();
    }

    /// The path of the file of the asset `id`.
    fn path(&self, id: u128) -> std::path::PathBuf {
        self.dir
            .path()
            .join(self.world.to_string())
            .join(test_uuid(id).to_string())
    }

    /// Stores the asset `id` with its file, tagged, in the folder when one is named.
    async fn asset(&self, id: u128, folder: Option<u128>) {
        let asset = Asset {
            id: test_uuid(id),
            world_id: self.world,
            storage_key: format!("{}/{}", self.world, test_uuid(id)),
            original_name: format!("{id}.png"),
            content_type: "image/webp".into(),
            byte_size: 3,
            created_by: Some(self.gm.user_id),
            modified_at: 0,
            version: 1,
            folder_id: folder.map(test_uuid),
            tags: vec!["npc".into()],
            derived_tags: vec![],
            meta: AssetMeta::unprocessed("image/png", 3),
        };
        self.repo.insert_asset(&asset).await.unwrap();
        let tags = ["npc".to_string()];
        self.repo
            .set_asset_tags(asset.id, &tags, &[])
            .await
            .unwrap();
        std::fs::create_dir_all(self.path(id).parent().unwrap()).unwrap();
        std::fs::write(self.path(id), b"png").unwrap();
    }

    /// Deletes these assets, and `folder` with its own, as one change of a tab.
    async fn delete(&self, assets: &[u128], folder: Option<u128>) -> ChangeRef {
        let change = Uuid::new_v4();
        let delete = AssetDelete {
            assets: assets.iter().copied().map(test_uuid).collect(),
            folder: folder.map(test_uuid),
            change: Some(change),
        };
        let store = self.store(self.dir.path());
        let done = self
            .room
            .delete_assets(&self.repo, &self.gm, store, delete, 2)
            .await
            .unwrap();
        ChangeRef {
            seq: done.seq,
            change,
        }
    }

    /// Asks for `change` to be put back.
    async fn back(&self, change: ChangeRef) -> Result<PutBack, UndoRefusal> {
        let request = UndoRequest {
            request_id: Uuid::new_v4(),
            change,
            ts: 3,
        };
        let modules = ModuleSource {
            dir: &self.dir.path().join("modules"),
            cache: &self.cache,
        };
        let store = self.store(self.dir.path());
        self.room
            .put_back(&self.repo, &self.gm, modules, store, request)
            .await
    }

    /// The asset `id`, when its row and its file are both there; panics on one without the other.
    async fn find(&self, id: u128) -> Option<Asset> {
        let asset = self.repo.get_asset(test_uuid(id)).await.unwrap();
        assert_eq!(
            asset.is_some(),
            self.path(id).exists(),
            "row and file of {id}"
        );
        asset
    }

    /// Takes the files that the trash holds out of it, as emptying the trash does.
    fn empty_trash(&self, holding: u128) {
        for entry in std::fs::read_dir(self.dir.path().join("trash")).unwrap() {
            let entry = entry.unwrap().path();
            let manifest = std::fs::read_to_string(entry.join("manifest.json")).unwrap();
            if manifest.contains(&test_uuid(holding).to_string()) {
                let aside = self.dir.path().join(format!("emptied-{}", Uuid::new_v4()));
                std::fs::rename(entry, aside).unwrap();
            }
        }
    }
}

/// The new change and the kinds of its notes.
fn done(put_back: Result<PutBack, UndoRefusal>) -> (ChangeRef, Vec<(UndoWarningKind, Uuid)>) {
    let put_back = put_back.unwrap();
    let notes = put_back
        .notes
        .into_iter()
        .map(|note| (note.kind, note.document));
    (
        put_back.now.expect("something was written"),
        notes.collect(),
    )
}

#[tokio::test]
async fn a_delete_of_files_is_undone_and_done_again() {
    let h = files(TrashRetention::default()).await;
    h.asset(1, None).await;
    h.asset(2, None).await;
    let gone = h.delete(&[1, 2], None).await;
    assert!(h.find(1).await.is_none() && h.find(2).await.is_none());

    let (back, notes) = done(h.back(gone).await);
    assert!(notes.is_empty());
    let one = h.find(1).await.unwrap();
    assert_eq!(
        (one.version, one.tags.as_slice()),
        (2, &["npc".to_string()][..])
    );
    assert!(h.find(2).await.is_some());

    done(h.back(back).await);
    assert!(h.find(1).await.is_none() && h.find(2).await.is_none());
}

#[tokio::test]
async fn a_delete_of_files_already_gone_is_refused_and_writes_nothing() {
    let h = files(TrashRetention::default()).await;
    h.asset(1, None).await;
    let gone = h.delete(&[1], None).await;

    let again = AssetDelete {
        assets: vec![test_uuid(1)],
        folder: None,
        change: Some(Uuid::new_v4()),
    };
    let store = h.store(h.dir.path());
    let refusal = h.room.delete_assets(&h.repo, &h.gm, store, again, 3).await;
    assert!(matches!(refusal, Err(DataError::NotFound)));
    let seq = h
        .room
        .current_seq
        .load(std::sync::atomic::Ordering::Acquire);
    assert_eq!(seq, gone.seq, "nothing was written or sent");
}

#[tokio::test]
async fn a_folder_returns_with_its_subfolder_and_their_files() {
    let h = files(TrashRetention::default()).await;
    h.folder(10, None).await;
    h.folder(11, Some(10)).await;
    h.asset(1, Some(10)).await;
    h.asset(2, Some(11)).await;
    let gone = h.delete(&[], Some(10)).await;
    assert!(h.find(1).await.is_none() && h.find(2).await.is_none());

    let (back, notes) = done(h.back(gone).await);
    assert!(notes.is_empty());
    assert_eq!(h.find(1).await.unwrap().folder_id, Some(test_uuid(10)));
    assert_eq!(h.find(2).await.unwrap().folder_id, Some(test_uuid(11)));

    done(h.back(back).await);
    assert!(h.find(1).await.is_none() && h.find(2).await.is_none());
    assert!(h.repo.get_document(test_uuid(10)).await.unwrap().is_none());
}

#[tokio::test]
async fn files_gone_from_the_trash_are_named_and_the_rest_return() {
    let h = files(TrashRetention::default()).await;
    h.asset(1, None).await;
    h.asset(2, None).await;
    let gone = h.delete(&[1, 2], None).await;
    h.empty_trash(1);
    let (_, notes) = done(h.back(gone).await);
    assert_eq!(notes, vec![(UndoWarningKind::FileGone, test_uuid(1))]);
    assert!(h.find(1).await.is_none() && h.find(2).await.is_some());

    let gone = h.delete(&[2], None).await;
    h.empty_trash(2);
    assert!(matches!(
        h.back(gone).await,
        Err(UndoRefusal::Impossible(_))
    ));
}

#[tokio::test]
async fn a_delete_past_a_trash_that_keeps_nothing_has_no_undo() {
    let h = files(TrashRetention::Disabled).await;
    h.asset(1, None).await;
    let gone = h.delete(&[1], None).await;
    assert!(h.find(1).await.is_none());
    assert!(matches!(
        h.back(gone).await,
        Err(UndoRefusal::Impossible(_))
    ));
}
