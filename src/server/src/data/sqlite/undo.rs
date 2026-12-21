//! The reads and the file moves behind putting a person's own change back: the change itself, the
//! changes after it, the rights on what is to be written, and the files of a folder that returned.
//!
//! It is a sibling `impl` block, the same way the `notes` submodule holds `check_note_parent`.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use futures_util::TryStreamExt;

use super::*;
use crate::data::asset::Asset;
use crate::data::undo_record::{UndoKind, UNDO_KEPT};

/// Whether `command` changes, moves, deletes or makes one of `documents`, or puts a document into
/// one of them.
///
/// # Examples
///
/// ```text
/// if touches(&stored.command, documents) { out.push(stored.command); }
/// ```
fn touches(command: &Command, documents: &[Uuid]) -> bool {
    let names = |id: &Uuid| documents.contains(id);
    command.ops.iter().any(|op| match op {
        Operation::Create { doc } => names(&doc.id) || doc.parent_id.as_ref().is_some_and(names),
        Operation::Update { doc_id, .. } => names(doc_id),
        Operation::Delete { doc } => names(&doc.id),
        Operation::Move {
            doc_id, parent_id, ..
        } => names(doc_id) || parent_id.as_ref().is_some_and(names),
    })
}

impl SqliteRepository {
    /// `Repository::stored_command`.
    pub(super) async fn stored_command(
        &self,
        world: Uuid,
        seq: i64,
    ) -> Result<Option<StoredCommand>, DataError> {
        let row =
            sqlx::query("SELECT command_json FROM world_events WHERE world_id = ? AND seq = ?")
                .bind(world.to_string())
                .bind(seq)
                .fetch_optional(&self.pool)
                .await?;
        row.map(|r| {
            StoredCommand::from_stored_json(r.get::<String, _>("command_json").as_str())
                .map_err(DataError::from)
        })
        .transpose()
    }

    /// `Repository::own_changes_after`.
    pub(super) async fn own_changes_after(
        &self,
        world: Uuid,
        author: Uuid,
        seq: i64,
    ) -> Result<Vec<StoredCommand>, DataError> {
        let mut rows = sqlx::query(
            "SELECT command_json FROM world_events WHERE world_id = ? AND seq > ? \
             AND author_id = ? AND json_type(command_json, '$.undo') IS NOT NULL ORDER BY seq",
        )
        .bind(world.to_string())
        .bind(seq)
        .bind(author.to_string())
        .fetch(&self.pool);
        let mut changes = Vec::new();
        let mut first = 0;
        while let Some(row) = rows.try_next().await? {
            let stored =
                StoredCommand::from_stored_json(row.get::<String, _>("command_json").as_str())?;
            let follows = matches!(
                stored.undo.as_ref().map(|record| record.kind),
                Some(UndoKind::Reversal { .. } | UndoKind::SpentFor { .. })
            );
            changes.push(stored);
            if !follows {
                first += 1;
                if first == UNDO_KEPT {
                    break;
                }
            }
        }
        Ok(changes)
    }

    /// `Repository::changed_by_others`.
    pub(super) async fn changed_by_others(
        &self,
        world: Uuid,
        author: Uuid,
        after: i64,
        documents: &[Uuid],
    ) -> Result<Vec<Command>, DataError> {
        let ids: Vec<String> = documents.iter().map(Uuid::to_string).collect();
        let mut rows = sqlx::query(
            "SELECT command_json FROM world_events WHERE world_id = ? AND seq > ? \
             AND author_id <> ? ORDER BY seq",
        )
        .bind(world.to_string())
        .bind(after)
        .bind(author.to_string())
        .fetch(&self.pool);
        let mut commands = Vec::new();
        while let Some(row) = rows.try_next().await? {
            let json = row.get::<String, _>("command_json");
            // Most rows name none of them, and reading a row as JSON is the slow part.
            if !ids.iter().any(|id| json.contains(id)) {
                continue;
            }
            let command = StoredCommand::from_stored_json(&json)?.command;
            if touches(&command, documents) {
                commands.push(command);
            }
        }
        Ok(commands)
    }

    /// `Repository::folder_has_files`.
    pub(super) async fn folder_has_files(&self, folder: Uuid) -> Result<bool, DataError> {
        Ok(
            sqlx::query("SELECT 1 FROM assets WHERE folder_id = ? LIMIT 1")
                .bind(folder.to_string())
                .fetch_optional(&self.pool)
                .await?
                .is_some(),
        )
    }

    /// `Repository::return_files`.
    pub(super) async fn return_files(
        &self,
        world: Uuid,
        moved: &[MovedFiles],
    ) -> Result<Vec<Asset>, DataError> {
        let mut tx = self.pool.begin().await?;
        let mut returned: Vec<Uuid> = Vec::new();
        // The deletion went from the innermost folder outwards, so a file of an inner folder is
        // in the entry of every folder it passed. The way back is the other way round.
        for files in moved.iter().rev() {
            for asset in &files.assets {
                let went_back = sqlx::query(
                    "UPDATE assets SET folder_id = ? \
                     WHERE id = ? AND world_id = ? AND folder_id IS ? RETURNING id",
                )
                .bind(files.folder.to_string())
                .bind(asset.to_string())
                .bind(world.to_string())
                .bind(files.to.map(|to| to.to_string()))
                .fetch_optional(&mut *tx)
                .await?
                .is_some();
                if went_back && !returned.contains(asset) {
                    returned.push(*asset);
                }
            }
        }
        for asset in &returned {
            Self::refresh_derived_tags_tx(&mut tx, *asset).await?;
        }
        tx.commit().await?;
        let mut assets = Vec::with_capacity(returned.len());
        for id in returned {
            assets.extend(self.get_asset(id).await?);
        }
        Ok(assets)
    }

    /// `Repository::check_rights`.
    pub(super) async fn check_rights(
        &self,
        ctx: &PermissionContext,
        world: Uuid,
        wanted: &[RightToCheck],
    ) -> Result<(), DataError> {
        let origin = WriteOrigin::Client;
        let world_defaults = self.world_cap_defaults(world).await?;
        let world_reqs = self.world_cap_requirements(world).await?;
        let owner_controls = world_owner_token_controls(self, world).await?;
        for right in wanted {
            match right {
                RightToCheck::Create(doc) => {
                    authorize_create_intent(
                        &self.pool,
                        ctx,
                        doc,
                        origin,
                        &world_defaults,
                        &world_reqs,
                        &owner_controls,
                    )
                    .await?;
                }
                RightToCheck::Delete(doc) => {
                    authorize_delete(&self.pool, ctx, doc, origin, &world_defaults).await?;
                }
                RightToCheck::Reparent(id) => {
                    let doc = self.get_document(*id).await?.ok_or(DataError::NotFound)?;
                    authorize_reparent(&self.pool, ctx, &doc, origin, &world_defaults).await?;
                }
                RightToCheck::Update { doc, changes } => {
                    let cur = self.get_document(*doc).await?.ok_or(DataError::NotFound)?;
                    let (access, is_server_message_revision) =
                        authorize_update_access(&self.pool, ctx, &cur, origin, &world_defaults)
                            .await?;
                    let whole = serde_json::to_value(&cur)?;
                    let op = UpdateAuthzContext {
                        ctx,
                        cur: &cur,
                        origin,
                        world_reqs: &world_reqs,
                        access: &access,
                        owner_controls: &owner_controls,
                        is_server_message_revision,
                    };
                    for change in changes {
                        authorize_update_change(&op, change, &whole)?;
                    }
                }
            }
        }
        Ok(())
    }
}
