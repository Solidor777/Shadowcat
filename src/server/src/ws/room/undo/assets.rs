//! What putting a change back does to assets: the deleted ones return from the trash, and those a
//! reversal had returned go there again. Only a GM's change deletes assets.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use uuid::Uuid;

use super::build::Plan;
use super::{refused_by, UndoRefusal};
use crate::data::asset::removal::{AssetStore, AssetWrite, RemovedAsset};
use crate::data::command::Operation;
use crate::data::document::WorldRole;
use crate::data::membership::PermissionContext;
use crate::data::repository::Repository;
use crate::data::undo_record::UndoRecord;
use crate::data::DataError;
use crate::ws::protocol::{UndoWarning, UndoWarningKind};

/// The type a warning about an asset names; an asset is no document.
pub(super) const ASSET_NOTE_TYPE: &str = "asset";

/// The assets a `Plan` brings back and takes away.
#[derive(Default)]
pub(super) struct AssetPlan {
    /// Those to bring back.
    restore: Vec<RemovedAsset>,
    /// Those to delete again.
    remove: Vec<Uuid>,
}

impl AssetPlan {
    /// Whether no asset is written.
    ///
    /// # Examples
    ///
    /// ```text
    /// assert!(AssetPlan::default().is_empty());
    /// ```
    pub(super) fn is_empty(&self) -> bool {
        self.restore.is_empty() && self.remove.is_empty()
    }

    /// The asset part of the write, when there is one.
    ///
    /// # Examples
    ///
    /// ```text
    /// let part = plan.assets.write(store);
    /// ```
    pub(super) fn write<'a>(&self, store: AssetStore<'a>) -> Option<AssetWrite<'a>> {
        (!self.is_empty()).then(|| AssetWrite {
            store,
            remove: self.remove.clone(),
            remove_folder: None,
            restore: self.restore.clone(),
        })
    }
}

/// Adds to `plan` the assets that taking back `record` writes, with a note for each one that is
/// gone for good or that returns to the top level because its folder is not there.
///
/// # Errors
///
/// `Forbidden` for a person who is not a GM; `Impossible` when nothing but files that are gone
/// for good would come back.
///
/// # Examples
///
/// ```text
/// plan_assets(repo, ctx, store, record, &mut plan).await?;
/// ```
pub(super) async fn plan_assets(
    repo: &dyn Repository,
    ctx: &PermissionContext,
    store: AssetStore<'_>,
    record: &UndoRecord,
    plan: &mut Plan,
) -> Result<(), UndoRefusal> {
    if record.removed.is_empty() && record.restored.is_empty() {
        return Ok(());
    }
    if ctx.world_role != WorldRole::Gm {
        return Err(refused_by(
            DataError::Forbidden,
            "only a GM may change files",
        ));
    }
    let returning: Vec<Uuid> = plan
        .groups
        .iter()
        .flat_map(|group| &group.ops)
        .filter_map(|op| match op {
            Operation::Create { doc } => Some(doc.id),
            _ => None,
        })
        .collect();
    for removed in &record.removed {
        let id = removed.asset.id;
        let note = |kind| UndoWarning {
            kind,
            document: id,
            doc_type: ASSET_NOTE_TYPE.to_string(),
            field: None,
        };
        if !store.holds(removed) {
            plan.notes.push(note(UndoWarningKind::FileGone));
            continue;
        }
        if let Some(folder) = removed.asset.folder_id {
            let there = returning.contains(&folder)
                || repo
                    .get_document(folder)
                    .await
                    .map_err(super::not_now)?
                    .is_some();
            if !there {
                plan.notes.push(note(UndoWarningKind::MovedToTop));
            }
        }
        plan.assets.restore.push(removed.clone());
    }
    plan.assets.remove = record.restored.clone();
    if plan.groups.is_empty() && plan.assets.is_empty() && !record.removed.is_empty() {
        return Err(UndoRefusal::Impossible(
            "the deleted files are gone for good".to_string(),
        ));
    }
    Ok(())
}
