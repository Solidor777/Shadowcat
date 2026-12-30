//! The asset part of a write (`IntentWrite::assets`): the rows that go and come inside the
//! write's transaction.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use sqlx::{Row, SqliteConnection};
use uuid::Uuid;

use super::SqliteRepository;
use crate::data::asset::removal::{AssetStore, AssetWrite, RemovedAsset};
use crate::data::asset::Asset;
use crate::data::DataError;

impl SqliteRepository {
    /// Deletes the rows that `write` removes from `world`, those of its folder's subtree among
    /// them, and returns each with its tags and the trash entries planned for its files. An asset
    /// that is already gone is skipped; one of another world is refused as `NotFound`.
    pub(super) async fn delete_asset_rows(
        tx: &mut SqliteConnection,
        world: Uuid,
        write: &AssetWrite<'_>,
    ) -> Result<Vec<RemovedAsset>, DataError> {
        let mut ids = write.remove.clone();
        if let Some(folder) = write.remove_folder {
            ids.extend(Self::assets_in_folder_subtree(&mut *tx, folder).await?);
        }
        let mut removed = Vec::with_capacity(ids.len());
        for id in ids {
            let tags =
                sqlx::query("SELECT tag, derived FROM asset_tags WHERE asset_id = ? ORDER BY tag")
                    .bind(id.to_string())
                    .fetch_all(&mut *tx)
                    .await?;
            let row = sqlx::query("DELETE FROM assets WHERE id = ? RETURNING *")
                .bind(id.to_string())
                .fetch_optional(&mut *tx)
                .await?;
            let Some(row) = row else {
                continue;
            };
            let mut asset = Self::asset_from_row(&row)?;
            if asset.world_id != world {
                return Err(DataError::NotFound);
            }
            for tag in tags {
                let list = if tag.get::<i64, _>("derived") == 0 {
                    &mut asset.tags
                } else {
                    &mut asset.derived_tags
                };
                list.push(tag.get("tag"));
            }
            removed.push(write.store.plan_removal(asset));
        }
        Ok(removed)
    }

    /// Writes the row and tags of a restored asset, one version on so that open clients load it
    /// again, at the top level when its folder is not there. Its derived tags are worked out
    /// anew. `None`, with nothing written, when the id is taken.
    pub(super) async fn insert_restored_asset(
        tx: &mut SqliteConnection,
        removed: &RemovedAsset,
    ) -> Result<Option<Asset>, DataError> {
        let mut asset = removed.asset.clone();
        let taken = sqlx::query("SELECT 1 FROM assets WHERE id = ?")
            .bind(asset.id.to_string())
            .fetch_optional(&mut *tx)
            .await?;
        if taken.is_some() {
            return Ok(None);
        }
        asset.version += 1;
        if let Some(folder) = asset.folder_id {
            let there =
                sqlx::query("SELECT 1 FROM documents WHERE id = ? AND doc_type = 'asset_folder'")
                    .bind(folder.to_string())
                    .fetch_optional(&mut *tx)
                    .await?;
            if there.is_none() {
                asset.folder_id = None;
            }
        }
        // The uploader's account can be deleted while the file is in the trash.
        if let Some(user) = asset.created_by {
            let known = sqlx::query("SELECT 1 FROM users WHERE id = ?")
                .bind(user.to_string())
                .fetch_optional(&mut *tx)
                .await?;
            if known.is_none() {
                asset.created_by = None;
            }
        }
        Self::insert_asset_row(&mut *tx, &asset).await?;
        let tags = asset.tags.iter().map(|tag| (tag, 0_i64));
        let derived = asset.derived_tags.iter().map(|tag| (tag, 1_i64));
        for (tag, is_derived) in tags.chain(derived) {
            sqlx::query(
                "INSERT OR IGNORE INTO asset_tags (asset_id, tag, derived) VALUES (?, ?, ?)",
            )
            .bind(asset.id.to_string())
            .bind(tag)
            .bind(is_derived)
            .execute(&mut *tx)
            .await?;
        }
        Self::refresh_derived_tags_tx(&mut *tx, asset.id).await?;
        Ok(Some(asset))
    }

    /// Writes the rows of those of `restore` whose file is still there, and returns each as it
    /// is now with the record to move its files back by. Moves no file: the write does that just
    /// before it commits (`SqliteRepository::restore_asset_files`).
    pub(super) async fn insert_restored_assets(
        tx: &mut SqliteConnection,
        store: AssetStore<'_>,
        restore: &[RemovedAsset],
    ) -> Result<Vec<(Asset, RemovedAsset)>, DataError> {
        let mut back = Vec::new();
        for removed in restore {
            if !store.holds(removed) {
                continue;
            }
            if let Some(asset) = Self::insert_restored_asset(&mut *tx, removed).await? {
                back.push((asset, removed.clone()));
            }
        }
        Ok(back)
    }

    /// Moves the files of `back` out of the trash. When one cannot be moved, those already moved
    /// go back and the write is refused.
    pub(super) async fn restore_asset_files(
        store: AssetStore<'_>,
        back: &[(Asset, RemovedAsset)],
    ) -> Result<(), DataError> {
        for (at, (_, removed)) in back.iter().enumerate() {
            let failure = match store.restore_files(removed).await {
                Ok(true) => continue,
                Ok(false) => "it was removed from the trash".to_string(),
                Err(error) => error.to_string(),
            };
            for (_, moved) in &back[..=at] {
                store.remove_files(moved).await;
            }
            return Err(DataError::OpFailed(format!(
                "an asset file could not be restored: {failure}"
            )));
        }
        Ok(())
    }
}
