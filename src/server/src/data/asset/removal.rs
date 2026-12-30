//! Deleting assets and bringing them back as part of a write: the files go to the server trash
//! and come back from it, and the rows go and come with the same transaction as the write's
//! documents (`IntentWrite::assets`).
//!
//! The order of the two keeps a crash from leaving a row without its file. A removal commits the
//! rows, then moves the files; a restore moves the files, then commits the rows. The trash ids are
//! reserved before the move and kept in the change's undo record, so a file that was never moved
//! counts as restored (`Trash::restore`).

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::process::SIBLING_SUFFIXES;
use super::{discard_asset_files, Asset};
use crate::trash::{EntryId, Trash};

/// Where asset files are and where they go when they are deleted.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::removal::AssetStore;
/// use shadowcat::trash::{Trash, TrashRetention};
///
/// let trash = Trash::new(std::path::PathBuf::from("trash"), TrashRetention::default());
/// let store = AssetStore { root: std::path::Path::new("assets"), trash: &trash };
/// assert!(store.trash.keeps());
/// ```
#[derive(Debug, Clone, Copy)]
pub struct AssetStore<'a> {
    /// The directory the storage keys are under.
    pub root: &'a Path,
    /// The server trash.
    pub trash: &'a Trash,
}

/// One file of a deleted asset and the trash entry it went to.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::removal::TrashedFile;
///
/// let file = TrashedFile { suffix: String::new(), entry: "1-a".into() };
/// assert!(file.suffix.is_empty()); // the asset's own file, not a sibling of it
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TrashedFile {
    /// What follows the storage key in the file's name: empty for the asset's own file, else one
    /// of `SIBLING_SUFFIXES`.
    pub suffix: String,
    /// The id of the trash entry.
    pub entry: String,
}

/// A deleted asset: its record as it was, and where its files went.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::removal::RemovedAsset;
///
/// /// Whether nothing of the asset was kept.
/// fn gone_at_once(removed: &RemovedAsset) -> bool {
///     removed.files.is_empty()
/// }
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RemovedAsset {
    /// The record, with both tag lists.
    pub asset: Asset,
    /// The files that were moved to the trash. Empty when the trash keeps nothing.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<TrashedFile>,
}

/// The assets that one write deletes and brings back.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::removal::{AssetStore, AssetWrite};
/// use shadowcat::trash::{Trash, TrashRetention};
///
/// let trash = Trash::new(std::path::PathBuf::from("trash"), TrashRetention::default());
/// let write = AssetWrite {
///     store: AssetStore { root: std::path::Path::new("assets"), trash: &trash },
///     remove: vec![uuid::Uuid::nil()],
///     remove_folder: None,
///     restore: Vec::new(),
/// };
/// assert_eq!(write.remove.len(), 1);
/// ```
#[derive(Debug, Clone)]
pub struct AssetWrite<'a> {
    /// Where the files are.
    pub store: AssetStore<'a>,
    /// Assets to delete. One that is already gone is skipped.
    pub remove: Vec<Uuid>,
    /// A folder whose assets, its subfolders' among them, are deleted too.
    pub remove_folder: Option<Uuid>,
    /// Assets to bring back. One whose file is gone, or whose id is taken, is skipped.
    pub restore: Vec<RemovedAsset>,
}

/// The assets that a write deleted and brought back.
///
/// # Examples
///
/// ```
/// let changes = shadowcat::data::asset::removal::AssetChanges::default();
/// assert!(changes.removed.is_empty() && changes.restored.is_empty());
/// ```
#[derive(Debug, Clone, Default)]
pub struct AssetChanges {
    /// The deleted ones, with where their files went.
    pub removed: Vec<RemovedAsset>,
    /// The ones brought back, as they are now.
    pub restored: Vec<Asset>,
}

impl AssetStore<'_> {
    /// The path of the file of `asset` whose name ends in `suffix`.
    ///
    /// # Examples
    ///
    /// ```text
    /// let original = store.path(&asset, ".orig");
    /// ```
    fn path(&self, asset: &Asset, suffix: &str) -> PathBuf {
        let mut path = self.root.join(&asset.storage_key).into_os_string();
        path.push(suffix);
        PathBuf::from(path)
    }

    /// The record of removing `asset`: a trash id for each of its files that is there, none when
    /// the trash keeps nothing. Moves nothing.
    ///
    /// # Examples
    ///
    /// ```text
    /// let removed = store.plan_removal(asset);
    /// ```
    pub(crate) fn plan_removal(&self, asset: Asset) -> RemovedAsset {
        let files = std::iter::once("")
            .chain(SIBLING_SUFFIXES)
            .filter(|suffix| self.trash.keeps() && self.path(&asset, suffix).exists())
            .map(|suffix| TrashedFile {
                suffix: suffix.to_string(),
                entry: Trash::reserve().as_str().to_string(),
            })
            .collect();
        RemovedAsset { asset, files }
    }

    /// Moves the files of a removed asset to their trash entries, or removes them when none were
    /// planned. A failure is logged and leaves the file where it is: its row is already gone.
    ///
    /// # Examples
    ///
    /// ```text
    /// store.remove_files(&removed).await;
    /// ```
    pub(crate) async fn remove_files(&self, removed: &RemovedAsset) {
        let mut failed = Vec::new();
        if removed.files.is_empty() {
            let canonical = self.path(&removed.asset, "");
            failed.extend(
                discard_asset_files(self.trash, &canonical)
                    .await
                    .into_iter()
                    .filter_map(|(path, result)| result.err().map(|error| (path, error))),
            );
        }
        for file in &removed.files {
            let path = self.path(&removed.asset, &file.suffix);
            let result = match file.entry.parse::<EntryId>() {
                Ok(entry) => self.trash.discard_as(&entry, &path).await,
                Err(error) => Err(std::io::Error::other(error)),
            };
            if let Err(error) = result {
                failed.push((path, error));
            }
        }
        for (path, error) in failed {
            tracing::warn!(path = %path.display(), %error, "an asset file could not be removed");
        }
    }

    /// Whether [`AssetStore::restore_files`] would bring the asset's own file back.
    ///
    /// # Examples
    ///
    /// ```text
    /// let (back, gone) = removed.partition(|r| store.holds(r));
    /// ```
    pub(crate) fn holds(&self, removed: &RemovedAsset) -> bool {
        removed.files.iter().any(|file| {
            file.suffix.is_empty()
                && file
                    .entry
                    .parse::<EntryId>()
                    .is_ok_and(|entry| self.trash.holds(&entry, &self.path(&removed.asset, "")))
        })
    }

    /// Moves the files of a removed asset back. `false`, with nothing moved, when its own file is
    /// gone for good. A sibling file that is gone is left out.
    ///
    /// # Examples
    ///
    /// ```text
    /// if store.restore_files(&removed).await? { /* insert the row */ }
    /// ```
    pub(crate) async fn restore_files(&self, removed: &RemovedAsset) -> std::io::Result<bool> {
        if !self.holds(removed) {
            return Ok(false);
        }
        for file in &removed.files {
            let entry: EntryId = file.entry.parse().map_err(std::io::Error::other)?;
            let path = self.path(&removed.asset, &file.suffix);
            if !self.trash.restore(&entry, &path).await? && file.suffix.is_empty() {
                return Ok(false);
            }
        }
        Ok(true)
    }
}
