//! What a backup reads from the database: the documents of a scope with everything under them, the
//! documents a command would change, and the count of documents by type.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::{BTreeMap, HashSet};

use sqlx::Row;
use uuid::Uuid;

use super::wall_visibility::{post_image, scene_walls_visible};
use super::*;
use crate::checkpoint::{BackupScope, BackupTypeCount};
use crate::data::engine::{TokenVisual, ASSET_FOLDER_DOC_TYPE, TABLE_FOLDER_DOC_TYPE};
use crate::data::permission::paths_overlap;
use crate::data::repository::{SavedDocument, SavedDocuments};
use crate::data::world_seed::{is_document_to_back_up, SETTINGS_DOC_TYPES};

/// The documents that the query of `{roots}` names, and everything under them. `UNION` drops a
/// row already seen, so a document that is its own ancestor ends the walk.
const TREE: &str = "WITH RECURSIVE tree(id) AS (\
    SELECT id FROM documents WHERE world_id = ?1 AND {roots} \
    UNION SELECT d.id FROM documents d JOIN tree t ON d.parent_id = t.id) \
    SELECT d.json AS json FROM documents d JOIN tree t ON d.id = t.id \
    ORDER BY d.created_seq, d.id";

impl SqliteRepository {
    /// Reads the documents of `scope` and everything under them, and for the settings also the
    /// world's settings rows, in one transaction.
    ///
    /// # Errors
    ///
    /// `DataError::NotFound` when a named document is not in the world.
    pub(super) async fn read_saved_documents(
        &self,
        world: Uuid,
        scope: &BackupScope,
    ) -> Result<SavedDocuments, DataError> {
        let (roots, argument) = match scope {
            BackupScope::World => ("?2 IS NULL", None),
            BackupScope::Type { doc_type } => ("doc_type = ?2", Some(doc_type.clone())),
            BackupScope::Documents { ids } => (
                "id IN (SELECT value FROM json_each(?2))",
                Some(serde_json::to_string(ids)?),
            ),
            BackupScope::Settings => (
                "doc_type IN (SELECT value FROM json_each(?2))",
                Some(serde_json::to_string(SETTINGS_DOC_TYPES)?),
            ),
        };
        let ids: HashSet<Uuid> = match scope {
            BackupScope::Documents { ids } => ids.iter().copied().collect(),
            _ => HashSet::new(),
        };
        let mut tx = self.pool.begin().await?;
        let rows = sqlx::query(sqlx::AssertSqlSafe(TREE.replace("{roots}", roots)))
            .bind(world.to_string())
            .bind(argument)
            .fetch_all(&mut *tx)
            .await?;
        let mut documents = Vec::with_capacity(rows.len());
        for row in rows {
            let document: Document = serde_json::from_str(row.get::<String, _>("json").as_str())?;
            let named = match scope {
                BackupScope::World | BackupScope::Settings => true,
                BackupScope::Type { doc_type } => document.doc_type == *doc_type,
                BackupScope::Documents { .. } => ids.contains(&document.id),
            };
            documents.push(SavedDocument { document, named });
        }
        if documents
            .iter()
            .filter(|d| ids.contains(&d.document.id))
            .count()
            != ids.len()
        {
            return Err(DataError::NotFound);
        }
        let mut settings = BTreeMap::new();
        if *scope == BackupScope::Settings {
            for key in world_settings_keys(world) {
                let row = sqlx::query("SELECT value FROM settings WHERE key = ?")
                    .bind(key.as_str())
                    .fetch_optional(&mut *tx)
                    .await?;
                if let Some(row) = row {
                    settings.insert(key, row.get("value"));
                }
            }
        }
        Ok(SavedDocuments {
            documents,
            settings,
        })
    }

    /// The documents that are there now and that one command of `ops` changes or deletes, those
    /// the server writes by itself among them: what is under a deleted document (the tokens
    /// linked to a deleted actor included), the walls of a
    /// scene whose walls turn visible or hidden, and the tokens linked to an actor whose pool of
    /// pictures is saved.
    pub(super) async fn documents_changed(
        &self,
        ops: &[Operation],
    ) -> Result<Vec<Uuid>, DataError> {
        let mut changed = HashSet::new();
        let mut created = Vec::new();
        let mut conn = self.pool.acquire().await?;
        let under = StoredTree::under(&mut conn, &Self::deleted_ids(ops)).await?;
        drop(conn);
        for op in ops {
            match op {
                Operation::Create { doc } => created.push(doc.id),
                Operation::Move { doc_id, .. } => {
                    changed.insert(*doc_id);
                }
                Operation::Delete { doc } => {
                    changed.insert(doc.id);
                    changed.extend(under.descendants_first(doc.id, &HashSet::new()));
                }
                Operation::Update { doc_id, changes } => {
                    changed.insert(*doc_id);
                    let writes =
                        |pointer: &str| changes.iter().any(|ch| paths_overlap(&ch.path, pointer));
                    let walls = writes("/engine/wallsVisible");
                    let pool = writes("/engine/visual");
                    if walls || pool {
                        self.changed_by_setting(*doc_id, ops, walls, pool, &mut changed)
                            .await?;
                    }
                }
            }
        }
        for id in created {
            changed.remove(&id);
        }
        Ok(changed.into_iter().collect())
    }

    /// Adds to `changed` what the server rewrites along with an update of `doc_id` that writes a
    /// scene's wall visibility (`walls`) or an actor's pictures (`pool`).
    async fn changed_by_setting(
        &self,
        doc_id: Uuid,
        ops: &[Operation],
        walls: bool,
        pool: bool,
        changed: &mut HashSet<Uuid>,
    ) -> Result<(), DataError> {
        let Some(stored) = Self::load_document(&self.pool, doc_id).await? else {
            return Ok(());
        };
        let after = post_image(&stored, ops);
        let shows = |doc: &Document| scene_walls_visible(doc) == Some(true);
        if walls && stored.doc_type == "scene" && shows(&stored) != shows(&after) {
            let rows = sqlx::query("SELECT id FROM documents WHERE parent_id = ? AND doc_type = ?")
                .bind(doc_id.to_string())
                .bind("wall")
                .fetch_all(&self.pool)
                .await?;
            insert_ids(rows, changed)?;
        }
        let draws = after
            .engine
            .as_ref()
            .and_then(|engine| engine.get("visual"))
            .and_then(|v| serde_json::from_value::<TokenVisual>(v.clone()).ok())
            .is_some_and(|v| matches!(v, TokenVisual::RandomVariant { .. }));
        if pool && stored.doc_type == "actor" && draws {
            let rows = sqlx::query(
                "SELECT id FROM documents WHERE doc_type = ? \
                 AND json_extract(json, '$.engine.actor_id') = ?",
            )
            .bind("token")
            .bind(doc_id.to_string())
            .fetch_all(&self.pool)
            .await?;
            insert_ids(rows, changed)?;
        }
        Ok(())
    }

    /// How many documents of each type `world` holds now, settings left out. The types of which a document stands
    /// alone (without a parent, in a folder, or under its own type) come first.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// assert!(repo.document_types(uuid::Uuid::nil()).await?.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    pub async fn document_types(&self, world: Uuid) -> Result<Vec<BackupTypeCount>, DataError> {
        let rows = sqlx::query(
            "SELECT d.doc_type AS doc_type, COUNT(*) AS count, \
             MAX(d.parent_id IS NULL OR p.doc_type IN (?2, ?3, d.doc_type)) AS standalone \
             FROM documents d LEFT JOIN documents p ON p.id = d.parent_id \
             WHERE d.world_id = ?1 GROUP BY d.doc_type ORDER BY standalone DESC, d.doc_type",
        )
        .bind(world.to_string())
        .bind(ASSET_FOLDER_DOC_TYPE)
        .bind(TABLE_FOLDER_DOC_TYPE)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .filter(|row| is_document_to_back_up(row.get::<&str, _>("doc_type")))
            .map(|row| BackupTypeCount {
                doc_type: row.get("doc_type"),
                count: u32::try_from(row.get::<i64, _>("count")).unwrap_or(u32::MAX),
                standalone: row.get("standalone"),
            })
            .collect())
    }
}

/// Adds the `id` column of each row to `into`.
fn insert_ids(
    rows: Vec<sqlx::sqlite::SqliteRow>,
    into: &mut HashSet<Uuid>,
) -> Result<(), DataError> {
    for row in rows {
        let id = Uuid::parse_str(row.get::<String, _>("id").as_str())
            .map_err(|e| DataError::OpFailed(e.to_string()))?;
        into.insert(id);
    }
    Ok(())
}
