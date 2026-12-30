//! Deleting assets as one change: the rows, the documents of a deleted folder and the files go
//! together, and the change can be put back (`Room::put_back`).

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use uuid::Uuid;

use super::Room;
use crate::commands::call::{current_call, dry_run};
use crate::data::asset::removal::{AssetChanges, AssetStore, AssetWrite};
use crate::data::command::{Command, Operation, WriteOrigin};
use crate::data::membership::PermissionContext;
use crate::data::repository::{IntentWrite, Repository};
use crate::data::snapshot::WriteTag;
use crate::data::undo_record::UndoKind;
use crate::data::DataError;
use crate::ws::protocol::{AssetOp, ServerMsg};

/// What one delete takes away.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::room::AssetDelete;
///
/// let delete = AssetDelete { assets: vec![uuid::Uuid::nil()], folder: None, change: None };
/// assert!(delete.folder.is_none()); // files only
/// ```
#[derive(Debug, Clone)]
pub struct AssetDelete {
    /// The assets to delete.
    pub assets: Vec<Uuid>,
    /// A folder to delete with everything in it.
    pub folder: Option<Uuid>,
    /// The id a person's tab gave the change. With one, the change can be undone.
    pub change: Option<Uuid>,
}

/// What one write changes: its document operations and, with them, assets.
pub(super) struct WriteParts<'a> {
    /// The document operations.
    pub(super) ops: Vec<Operation>,
    /// The assets taken away and brought back.
    pub(super) assets: Option<AssetWrite<'a>>,
}

impl Room {
    /// Deletes assets, and a folder with them when one is named, as one change. The files go to
    /// the trash. When the trash keeps nothing, a delete of files alone keeps no undo record:
    /// there would be nothing to bring back. The caller holds the read side of the write barrier.
    ///
    /// # Examples
    ///
    /// ```text
    /// let command = room.delete_assets(repo, ctx, store, delete, ts).await?;
    /// ```
    pub async fn delete_assets(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        store: AssetStore<'_>,
        delete: AssetDelete,
        ts: i64,
    ) -> Result<Command, DataError> {
        let ops = match delete.folder {
            Some(folder) => {
                let doc = repo
                    .get_document(folder)
                    .await?
                    .ok_or(DataError::NotFound)?;
                vec![Operation::Delete { doc }]
            }
            None => Vec::new(),
        };
        let undoable = delete.folder.is_some() || store.trash.keeps();
        let tag = WriteTag {
            intent_id: delete.change,
            undo: delete.change.filter(|_| undoable).map(|_| UndoKind::Own),
            ..WriteTag::default()
        };
        let assets = AssetWrite {
            store,
            remove: delete.assets,
            remove_folder: delete.folder,
            restore: Vec::new(),
        };
        let parts = WriteParts {
            ops,
            assets: Some(assets),
        };
        let _guard = self.publish_guard.lock().await;
        self.commit_asset_ops_locked(repo, ctx, parts, ts, WriteOrigin::Client, tag)
            .await
    }

    /// `commit_ops_locked` for a change that also deletes or brings back assets. The caller holds
    /// `publish_guard`.
    pub(super) async fn commit_asset_ops_locked(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        parts: WriteParts<'_>,
        ts: i64,
        origin: WriteOrigin,
        tag: WriteTag,
    ) -> Result<Command, DataError> {
        let WriteParts { ops, assets } = parts;
        let tag = WriteTag {
            preview: dry_run(),
            undo: tag.undo.filter(|_| current_call().is_none()),
            ..tag
        };
        let write = IntentWrite {
            ctx,
            world_id: self.world_id,
            before_commit: self.checkpoint_step(repo, ctx, &ops, ts, origin).await?,
            ops,
            ts,
            origin,
            tag,
            assets,
        };
        self.commit_write_locked(repo, write).await
    }

    /// Tells every open tab which assets a write took away and brought back.
    pub(super) fn tell_of_assets(&self, changes: &AssetChanges) {
        let removed = changes
            .removed
            .iter()
            .map(|gone| (&gone.asset, AssetOp::Deleted));
        let restored = changes.restored.iter().map(|back| (back, AssetOp::Created));
        for (asset, op) in removed.chain(restored) {
            self.broadcast_aux(ServerMsg::AssetChanged {
                uuid: asset.id,
                op,
                version: asset.version,
            });
        }
    }
}
