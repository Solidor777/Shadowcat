//! This module holds the asset rows and tags: the `assets` / `asset_tags` half of
//! `SqliteRepository`, in a sibling `impl` block.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use super::*;
use crate::data::asset::query::{
    AssetCursor, AssetFilter, AssetKind, AssetSort, AssetSortDirection, FolderFilter,
};
use crate::data::asset::tags::{derive, provenance_of, DeriveInput};
use crate::data::asset::{Asset, AssetMeta};
use crate::data::engine::ASSET_FOLDER_DOC_TYPE;
use crate::data::undo_record::MovedFiles;

/// Deepest folder nesting `folder_ancestor_names` walks before giving up on
/// a chain (defensive bound; the write gate keeps the tree acyclic).
const MAX_FOLDER_DEPTH: usize = 64;

/// One `asset_tags` row, in memory.
struct TagRow {
    /// The tag text.
    tag: String,
    /// `true` for a pipeline-derived tag, `false` for a GM-set one.
    derived: bool,
}

/// Split `rows` (already ordered by tag) into `(explicit, derived)` lists.
fn split_tags(rows: impl IntoIterator<Item = TagRow>) -> (Vec<String>, Vec<String>) {
    let mut explicit = Vec::new();
    let mut derived = Vec::new();
    for r in rows {
        if r.derived {
            derived.push(r.tag);
        } else {
            explicit.push(r.tag);
        }
    }
    (explicit, derived)
}

impl SqliteRepository {
    /// Enforces the `asset_folder` placement invariant (a no-op for every
    /// other doc_type): `parent_id`, when set, names an `asset_folder` in the
    /// same scope. `batch` holds the documents this same command already
    /// Created, consulted before the database so an in-batch parent resolves.
    /// Cycle safety is not this helper's job: a Create can only name a parent
    /// that already exists (stored, or earlier in this batch), and a Move's
    /// ancestor walk lives in `SqliteRepository::check_move_acyclic`.
    pub(super) async fn check_asset_folder_parent(
        docs: &mut TxDocuments<'_>,
        doc: &Document,
        batch: &std::collections::HashMap<Uuid, Document>,
    ) -> Result<(), DataError> {
        if doc.doc_type != ASSET_FOLDER_DOC_TYPE {
            return Ok(());
        }
        let Some(pid) = doc.parent_id else {
            return Ok(());
        };
        let stored;
        let parent = match batch.get(&pid) {
            Some(d) => Some(d),
            None => {
                stored = docs.get(pid).await?;
                stored.as_deref()
            }
        };
        if !parent.is_some_and(|p| p.doc_type == ASSET_FOLDER_DOC_TYPE && p.scope == doc.scope) {
            return Err(DataError::OpFailed(
                "asset_folder parent must be an asset_folder in the same world".into(),
            ));
        }
        Ok(())
    }

    /// If `id` is an `asset_folder`, moves every asset filed under it to the
    /// folder's own parent (`NULL` = root) and names them. Runs inside the document-delete
    /// transaction, before the row is removed.
    pub(super) async fn reparent_assets_of_deleted_folder(
        tx: &mut sqlx::SqliteConnection,
        id: Uuid,
    ) -> Result<Option<MovedFiles>, DataError> {
        let row = sqlx::query("SELECT doc_type, parent_id FROM documents WHERE id = ?")
            .bind(id.to_string())
            .fetch_optional(&mut *tx)
            .await?;
        let Some(row) = row else {
            return Ok(None);
        };
        if row.get::<String, _>("doc_type") != ASSET_FOLDER_DOC_TYPE {
            return Ok(None);
        }
        let parent: Option<String> = row.get("parent_id");
        let to = parent
            .as_deref()
            .map(Uuid::parse_str)
            .transpose()
            .map_err(|e| DataError::OpFailed(e.to_string()))?;
        let moved = sqlx::query("UPDATE assets SET folder_id = ? WHERE folder_id = ? RETURNING id")
            .bind(parent)
            .bind(id.to_string())
            .fetch_all(&mut *tx)
            .await?;
        let mut assets = Vec::with_capacity(moved.len());
        for r in moved {
            let asset_id = Uuid::parse_str(r.get::<String, _>("id").as_str())
                .map_err(|e| DataError::OpFailed(e.to_string()))?;
            // The folder-segment tags name ancestors that just changed.
            Self::refresh_derived_tags_tx(&mut *tx, asset_id).await?;
            assets.push(asset_id);
        }
        Ok((!assets.is_empty()).then_some(MovedFiles {
            folder: id,
            to,
            assets,
        }))
    }

    /// `folder_ancestor_names` on a fresh connection.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::sqlite::SqliteRepository;
    ///
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// // The world root has no ancestor folders.
    /// let names = repo.folder_ancestor_names_of(None).await?;
    /// assert!(names.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    pub async fn folder_ancestor_names_of(
        &self,
        folder_id: Option<Uuid>,
    ) -> Result<Vec<String>, DataError> {
        let mut conn = self.pool.acquire().await?;
        Self::folder_ancestor_names(&mut conn, folder_id).await
    }

    /// Root-first names of `folder_id` and its ancestors (empty for `None`,
    /// the world root). Feeds the folder-segment derived tags. A nameless
    /// folder contributes nothing; the walk stops at `MAX_FOLDER_DEPTH`.
    pub(crate) async fn folder_ancestor_names(
        tx: &mut sqlx::SqliteConnection,
        folder_id: Option<Uuid>,
    ) -> Result<Vec<String>, DataError> {
        let mut names = Vec::new();
        let mut cur = folder_id;
        let mut hops = 0;
        while let Some(id) = cur {
            let Some(doc) = Self::load_document(&mut *tx, id).await? else {
                break;
            };
            if let Some(name) = doc.name {
                names.push(name);
            }
            hops += 1;
            if hops > MAX_FOLDER_DEPTH {
                break;
            }
            cur = doc.parent_id;
        }
        names.reverse();
        Ok(names)
    }

    /// Ids of every asset filed in `folder` or any folder beneath it. The
    /// recursive CTE dedupes (`UNION`, never `UNION ALL`): every write path
    /// refuses a parent cycle, but a corrupted row set must terminate this
    /// walk rather than recurse forever.
    pub(crate) async fn assets_in_folder_subtree(
        tx: &mut sqlx::SqliteConnection,
        folder: Uuid,
    ) -> Result<Vec<Uuid>, DataError> {
        let rows = sqlx::query(
            "WITH RECURSIVE sub(id) AS (SELECT ? UNION SELECT d.id FROM documents d \
             JOIN sub ON d.parent_id = sub.id WHERE d.doc_type = 'asset_folder') \
             SELECT a.id AS id FROM assets a WHERE a.folder_id IN (SELECT id FROM sub) \
             ORDER BY a.modified_at, a.id",
        )
        .bind(folder.to_string())
        .fetch_all(&mut *tx)
        .await?;
        rows.iter()
            .map(|r| {
                Uuid::parse_str(r.get::<String, _>("id").as_str())
                    .map_err(|e| DataError::OpFailed(e.to_string()))
            })
            .collect()
    }

    /// `assets_in_folder_subtree` on a fresh connection.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use uuid::Uuid;
    ///
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// // A folder id with no rows under it has an empty subtree.
    /// let assets = repo.assets_in_folder_subtree_of(Uuid::new_v4()).await?;
    /// assert!(assets.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    pub async fn assets_in_folder_subtree_of(&self, folder: Uuid) -> Result<Vec<Uuid>, DataError> {
        let mut conn = self.pool.acquire().await?;
        Self::assets_in_folder_subtree(&mut conn, folder).await
    }

    /// Recompute the derived tags of every asset under `folder` (the folder
    /// itself included) inside `tx` — the folder-segment tags name every
    /// ancestor, so a rename anywhere above an asset changes its set.
    pub(crate) async fn refresh_derived_tags_for_folder_subtree(
        tx: &mut sqlx::SqliteConnection,
        folder: Uuid,
    ) -> Result<(), DataError> {
        for id in Self::assets_in_folder_subtree(&mut *tx, folder).await? {
            Self::refresh_derived_tags_tx(&mut *tx, id).await?;
        }
        Ok(())
    }

    /// GM placement edit of one asset, in one transaction: `name` and
    /// `folder` (`Some(None)` = move to root) when given, the explicit tag
    /// set replaced by `tags` when given, then the derived set refreshed.
    /// `None` when the asset does not exist.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::asset::{Asset, AssetMeta};
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use uuid::Uuid;
    ///
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let world = repo.create_world("w", 0).await?;
    /// let id = Uuid::new_v4();
    /// let asset = Asset {
    ///     id,
    ///     world_id: world.id,
    ///     storage_key: format!("{}/{id}", world.id),
    ///     original_name: "map.png".into(),
    ///     content_type: "image/webp".into(),
    ///     byte_size: 10,
    ///     created_by: None,
    ///     modified_at: 0,
    ///     version: 1,
    ///     folder_id: None,
    ///     tags: vec![],
    ///     derived_tags: vec![],
    ///     meta: AssetMeta::unprocessed("image/png", 10),
    /// };
    /// repo.insert_asset(&asset).await?;
    /// let updated = repo
    ///     .update_asset_placement(id, Some("renamed.png"), None, None)
    ///     .await?
    ///     .unwrap();
    /// assert_eq!(updated.original_name, "renamed.png");
    /// # Ok(())
    /// # }
    /// ```
    pub async fn update_asset_placement(
        &self,
        id: Uuid,
        name: Option<&str>,
        folder: Option<Option<Uuid>>,
        tags: Option<&[String]>,
    ) -> Result<Option<Asset>, DataError> {
        let mut tx = self.pool.begin().await?;
        let exists = sqlx::query("SELECT 1 FROM assets WHERE id = ?")
            .bind(id.to_string())
            .fetch_optional(&mut *tx)
            .await?
            .is_some();
        if !exists {
            return Ok(None);
        }
        if let Some(name) = name {
            sqlx::query("UPDATE assets SET original_name = ? WHERE id = ?")
                .bind(name)
                .bind(id.to_string())
                .execute(&mut *tx)
                .await?;
        }
        if let Some(folder) = folder {
            sqlx::query("UPDATE assets SET folder_id = ? WHERE id = ?")
                .bind(folder.map(|f| f.to_string()))
                .bind(id.to_string())
                .execute(&mut *tx)
                .await?;
        }
        if let Some(tags) = tags {
            sqlx::query("DELETE FROM asset_tags WHERE asset_id = ? AND derived = 0")
                .bind(id.to_string())
                .execute(&mut *tx)
                .await?;
            for tag in tags {
                Self::set_explicit_tag(&mut tx, id, tag).await?;
            }
        }
        Self::refresh_derived_tags_tx(&mut tx, id).await?;
        tx.commit().await?;
        self.get_asset(id).await
    }

    /// Record `tag` as explicit on `id`; a derived row of the same text is
    /// promoted (the GM's intent outranks the derivation).
    async fn set_explicit_tag(
        tx: &mut sqlx::SqliteConnection,
        id: Uuid,
        tag: &str,
    ) -> Result<(), DataError> {
        sqlx::query(
            "INSERT INTO asset_tags (asset_id, tag, derived) VALUES (?, ?, 0) \
             ON CONFLICT(asset_id, tag) DO UPDATE SET derived = 0",
        )
        .bind(id.to_string())
        .bind(tag)
        .execute(&mut *tx)
        .await?;
        Ok(())
    }

    /// GM bulk placement edit, one transaction: every id must belong to
    /// `world` (else `NotFound`, nothing applied); `folder` (`Some(None)` =
    /// root) moves them all; `add_tags` are recorded as explicit;
    /// `remove_tags` drops explicit tags only (a derived tag cannot be
    /// removed — it would come straight back on the next refresh). Returns
    /// the updated assets in `ids` order.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::asset::{Asset, AssetMeta};
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use uuid::Uuid;
    ///
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let world = repo.create_world("w", 0).await?;
    /// let id = Uuid::new_v4();
    /// let asset = Asset {
    ///     id,
    ///     world_id: world.id,
    ///     storage_key: format!("{}/{id}", world.id),
    ///     original_name: "map.png".into(),
    ///     content_type: "image/webp".into(),
    ///     byte_size: 10,
    ///     created_by: None,
    ///     modified_at: 0,
    ///     version: 1,
    ///     folder_id: None,
    ///     tags: vec![],
    ///     derived_tags: vec![],
    ///     meta: AssetMeta::unprocessed("image/png", 10),
    /// };
    /// repo.insert_asset(&asset).await?;
    /// let updated = repo
    ///     .bulk_update_assets(world.id, &[id], None, &["hero".to_string()], &[])
    ///     .await?;
    /// assert_eq!(updated[0].tags, vec!["hero".to_string()]);
    /// # Ok(())
    /// # }
    /// ```
    pub async fn bulk_update_assets(
        &self,
        world: Uuid,
        ids: &[Uuid],
        folder: Option<Option<Uuid>>,
        add_tags: &[String],
        remove_tags: &[String],
    ) -> Result<Vec<Asset>, DataError> {
        let mut tx = self.pool.begin().await?;
        for id in ids {
            let owner: Option<String> = sqlx::query("SELECT world_id FROM assets WHERE id = ?")
                .bind(id.to_string())
                .fetch_optional(&mut *tx)
                .await?
                .map(|r| r.get("world_id"));
            if owner.as_deref() != Some(world.to_string().as_str()) {
                return Err(DataError::NotFound);
            }
        }
        for id in ids {
            if let Some(folder) = folder {
                sqlx::query("UPDATE assets SET folder_id = ? WHERE id = ?")
                    .bind(folder.map(|f| f.to_string()))
                    .bind(id.to_string())
                    .execute(&mut *tx)
                    .await?;
            }
            for tag in add_tags {
                Self::set_explicit_tag(&mut tx, *id, tag).await?;
            }
            for tag in remove_tags {
                sqlx::query(
                    "DELETE FROM asset_tags WHERE asset_id = ? AND tag = ? AND derived = 0",
                )
                .bind(id.to_string())
                .bind(tag)
                .execute(&mut *tx)
                .await?;
            }
            Self::refresh_derived_tags_tx(&mut tx, *id).await?;
        }
        tx.commit().await?;
        let mut out = Vec::with_capacity(ids.len());
        for id in ids {
            if let Some(a) = self.get_asset(*id).await? {
                out.push(a);
            }
        }
        Ok(out)
    }

    /// `refresh_derived_tags_tx` in its own transaction.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::asset::{Asset, AssetMeta};
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use uuid::Uuid;
    ///
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let world = repo.create_world("w", 0).await?;
    /// let id = Uuid::new_v4();
    /// let asset = Asset {
    ///     id,
    ///     world_id: world.id,
    ///     storage_key: format!("{}/{id}", world.id),
    ///     original_name: "map.png".into(),
    ///     content_type: "image/png".into(),
    ///     byte_size: 10,
    ///     created_by: None,
    ///     modified_at: 0,
    ///     version: 1,
    ///     folder_id: None,
    ///     tags: vec![],
    ///     derived_tags: vec![],
    ///     meta: AssetMeta::unprocessed("image/png", 10),
    /// };
    /// repo.insert_asset(&asset).await?;
    /// assert!(repo.get_asset(id).await?.unwrap().derived_tags.is_empty());
    /// repo.refresh_derived_tags(id).await?;
    /// let refreshed = repo.get_asset(id).await?.unwrap();
    /// assert!(refreshed.derived_tags.contains(&"image".to_string()));
    /// # Ok(())
    /// # }
    /// ```
    pub async fn refresh_derived_tags(&self, id: Uuid) -> Result<(), DataError> {
        let mut tx = self.pool.begin().await?;
        Self::refresh_derived_tags_tx(&mut tx, id).await?;
        tx.commit().await?;
        Ok(())
    }

    /// Recomputes and rewrites ONLY the derived (`derived = 1`) tag rows of
    /// asset `id` inside `tx`, from the stored row, its folder chain and the
    /// provenance its current derived set encodes. Explicit tags are untouched.
    pub(crate) async fn refresh_derived_tags_tx(
        tx: &mut sqlx::SqliteConnection,
        id: Uuid,
    ) -> Result<(), DataError> {
        let Some(row) = sqlx::query("SELECT * FROM assets WHERE id = ?")
            .bind(id.to_string())
            .fetch_optional(&mut *tx)
            .await?
        else {
            return Ok(());
        };
        let asset = Self::asset_from_row(&row)?;
        let old_derived: Vec<String> =
            sqlx::query("SELECT tag FROM asset_tags WHERE asset_id = ? AND derived = 1")
                .bind(id.to_string())
                .fetch_all(&mut *tx)
                .await?
                .iter()
                .map(|r| r.get::<String, _>("tag"))
                .collect();
        let folder_names = Self::folder_ancestor_names(&mut *tx, asset.folder_id).await?;
        let derived = derive(DeriveInput {
            content_type: &asset.content_type,
            meta: &asset.meta,
            folder_names: &folder_names,
            provenance: provenance_of(&old_derived),
        });
        sqlx::query("DELETE FROM asset_tags WHERE asset_id = ? AND derived = 1")
            .bind(id.to_string())
            .execute(&mut *tx)
            .await?;
        for tag in derived {
            // An explicit tag of the same text already occupies the primary
            // key; the GM's copy wins, so the derived duplicate is skipped.
            sqlx::query(
                "INSERT OR IGNORE INTO asset_tags (asset_id, tag, derived) VALUES (?, ?, 1)",
            )
            .bind(id.to_string())
            .bind(tag)
            .execute(&mut *tx)
            .await?;
        }
        Ok(())
    }

    /// Insert a new asset record. `version` starts at 1. Tags are NOT written
    /// here — `set_asset_tags` owns both tag sets.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::asset::{Asset, AssetMeta};
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use uuid::Uuid;
    ///
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let world = repo.create_world("w", 0).await?;
    /// let id = Uuid::new_v4();
    /// let asset = Asset {
    ///     id,
    ///     world_id: world.id,
    ///     storage_key: format!("{}/{id}", world.id),
    ///     original_name: "map.png".into(),
    ///     content_type: "image/webp".into(),
    ///     byte_size: 10,
    ///     created_by: None,
    ///     modified_at: 0,
    ///     version: 1,
    ///     folder_id: None,
    ///     tags: vec![],
    ///     derived_tags: vec![],
    ///     meta: AssetMeta::unprocessed("image/png", 10),
    /// };
    /// repo.insert_asset(&asset).await?;
    /// assert!(repo.get_asset(id).await?.is_some());
    /// # Ok(())
    /// # }
    /// ```
    pub async fn insert_asset(&self, a: &Asset) -> Result<(), DataError> {
        sqlx::query(
            "INSERT INTO assets \
             (id, world_id, storage_key, original_name, content_type, byte_size, created_by, \
              modified_at, version, folder_id, width, height, has_alpha, animated, \
              original_content_type, original_byte_size, original_retained, conversion_note, \
              duration_ms, sample_rate, loudness_gain_db, \
              sheet_rows, sheet_cols, sheet_count, sheet_frame_ms, sheet_width, sheet_height) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(a.id.to_string())
        .bind(a.world_id.to_string())
        .bind(&a.storage_key)
        .bind(&a.original_name)
        .bind(&a.content_type)
        .bind(a.byte_size)
        .bind(a.created_by.map(|u| u.to_string()))
        .bind(a.modified_at)
        .bind(a.version)
        .bind(a.folder_id.map(|u| u.to_string()))
        .bind(a.meta.width.map(i64::from))
        .bind(a.meta.height.map(i64::from))
        .bind(i64::from(a.meta.has_alpha))
        .bind(i64::from(a.meta.animated))
        .bind(&a.meta.original_content_type)
        .bind(a.meta.original_byte_size)
        .bind(i64::from(a.meta.original_retained))
        .bind(&a.meta.conversion_note)
        .bind(a.meta.duration_ms)
        .bind(a.meta.sample_rate)
        .bind(a.meta.loudness_gain_db)
        .bind(a.meta.sheet.as_ref().map(|s| i64::from(s.rows)))
        .bind(a.meta.sheet.as_ref().map(|s| i64::from(s.cols)))
        .bind(a.meta.sheet.as_ref().map(|s| i64::from(s.count)))
        .bind(
            a.meta
                .sheet
                .as_ref()
                .map(|s| serde_json::to_string(&s.frame_ms).unwrap_or_default()),
        )
        .bind(a.meta.sheet.as_ref().map(|s| i64::from(s.width)))
        .bind(a.meta.sheet.as_ref().map(|s| i64::from(s.height)))
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Map an `assets` row to the `Asset` struct (uuid columns parse from
    /// TEXT). `tags`/`derived_tags` come back EMPTY — the row carries no tag
    /// columns; callers fill them from `asset_tags`.
    ///
    /// # Examples
    ///
    /// ```text
    /// let asset = Self::asset_from_row(&row)?;
    /// ```
    pub(super) fn asset_from_row(row: &sqlx::sqlite::SqliteRow) -> Result<Asset, DataError> {
        let parse = |s: String| Uuid::parse_str(&s).map_err(|e| DataError::OpFailed(e.to_string()));
        let dim = |v: Option<i64>| v.and_then(|n| u32::try_from(n).ok());
        Ok(Asset {
            id: parse(row.get::<String, _>("id"))?,
            world_id: parse(row.get::<String, _>("world_id"))?,
            storage_key: row.get("storage_key"),
            original_name: row.get("original_name"),
            content_type: row.get("content_type"),
            byte_size: row.get("byte_size"),
            created_by: row
                .get::<Option<String>, _>("created_by")
                .map(parse)
                .transpose()?,
            modified_at: row.get("modified_at"),
            version: row.get("version"),
            folder_id: row
                .get::<Option<String>, _>("folder_id")
                .map(parse)
                .transpose()?,
            tags: Vec::new(),
            derived_tags: Vec::new(),
            meta: AssetMeta {
                width: dim(row.get::<Option<i64>, _>("width")),
                height: dim(row.get::<Option<i64>, _>("height")),
                has_alpha: row.get::<i64, _>("has_alpha") != 0,
                animated: row.get::<i64, _>("animated") != 0,
                original_content_type: row.get("original_content_type"),
                original_byte_size: row.get("original_byte_size"),
                original_retained: row.get::<i64, _>("original_retained") != 0,
                conversion_note: row.get("conversion_note"),
                duration_ms: row.get("duration_ms"),
                sample_rate: row.get("sample_rate"),
                loudness_gain_db: row.get("loudness_gain_db"),
                sheet: {
                    let dim32 = |v: Option<i64>| v.and_then(|n| u32::try_from(n).ok());
                    dim32(row.get::<Option<i64>, _>("sheet_rows")).map(|rows| {
                        crate::data::asset::process::SheetMeta {
                            rows,
                            cols: dim32(row.get::<Option<i64>, _>("sheet_cols")).unwrap_or(0),
                            count: dim32(row.get::<Option<i64>, _>("sheet_count")).unwrap_or(0),
                            frame_ms: row
                                .get::<Option<String>, _>("sheet_frame_ms")
                                .and_then(|s| serde_json::from_str(&s).ok())
                                .unwrap_or_default(),
                            width: dim32(row.get::<Option<i64>, _>("sheet_width")).unwrap_or(0),
                            height: dim32(row.get::<Option<i64>, _>("sheet_height")).unwrap_or(0),
                        }
                    })
                },
            },
        })
    }

    /// Both tag lists for one asset, each ordered by tag.
    async fn load_tags(&self, id: Uuid) -> Result<(Vec<String>, Vec<String>), DataError> {
        let rows =
            sqlx::query("SELECT tag, derived FROM asset_tags WHERE asset_id = ? ORDER BY tag")
                .bind(id.to_string())
                .fetch_all(&self.pool)
                .await?;
        Ok(split_tags(rows.iter().map(|r| TagRow {
            tag: r.get("tag"),
            derived: r.get::<i64, _>("derived") != 0,
        })))
    }

    /// Fetch one asset row by id (tags filled), or `None` if absent.
    ///
    /// # Examples
    ///
    /// ```no_run
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// assert!(repo.get_asset(uuid::Uuid::nil()).await?.is_none());
    /// # Ok(())
    /// # }
    /// ```
    pub async fn get_asset(&self, id: Uuid) -> Result<Option<Asset>, DataError> {
        let row = sqlx::query("SELECT * FROM assets WHERE id = ?")
            .bind(id.to_string())
            .fetch_optional(&self.pool)
            .await?;
        let Some(row) = row else {
            return Ok(None);
        };
        let mut asset = Self::asset_from_row(&row)?;
        let (tags, derived) = self.load_tags(id).await?;
        asset.tags = tags;
        asset.derived_tags = derived;
        Ok(Some(asset))
    }

    /// See `Repository::asset_id_by_name`.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::repository::Repository;
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let found = repo.asset_id_by_name(uuid::Uuid::nil(), "no-such-asset").await?;
    /// assert!(found.is_none());
    /// # Ok(())
    /// # }
    /// ```
    pub async fn asset_id_by_name(
        &self,
        world: Uuid,
        name: &str,
    ) -> Result<Option<Uuid>, DataError> {
        let row = sqlx::query(
            "SELECT id FROM assets WHERE world_id = ? AND LOWER(original_name) = LOWER(?) \
             ORDER BY modified_at LIMIT 1",
        )
        .bind(world.to_string())
        .bind(name)
        .fetch_optional(&self.pool)
        .await?;
        row.map(|r| {
            Uuid::parse_str(&r.get::<String, _>("id"))
                .map_err(|e| DataError::OpFailed(e.to_string()))
        })
        .transpose()
    }

    /// Swap the bytes behind a stable id: rewrites the served-file columns AND
    /// every pipeline-metadata column from `meta`; bumps and returns the new
    /// version.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::asset::{Asset, AssetMeta};
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use uuid::Uuid;
    ///
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let world = repo.create_world("w", 0).await?;
    /// let id = Uuid::new_v4();
    /// let asset = Asset {
    ///     id,
    ///     world_id: world.id,
    ///     storage_key: format!("{}/{id}", world.id),
    ///     original_name: "map.png".into(),
    ///     content_type: "image/webp".into(),
    ///     byte_size: 10,
    ///     created_by: None,
    ///     modified_at: 0,
    ///     version: 1,
    ///     folder_id: None,
    ///     tags: vec![],
    ///     derived_tags: vec![],
    ///     meta: AssetMeta::unprocessed("image/png", 10),
    /// };
    /// repo.insert_asset(&asset).await?;
    /// let new_version = repo
    ///     .replace_asset_bytes(
    ///         id,
    ///         &asset.storage_key,
    ///         "image/webp",
    ///         20,
    ///         &AssetMeta::unprocessed("image/png", 40),
    ///     )
    ///     .await?;
    /// assert_eq!(new_version, 2);
    /// # Ok(())
    /// # }
    /// ```
    pub async fn replace_asset_bytes(
        &self,
        id: Uuid,
        storage_key: &str,
        content_type: &str,
        byte_size: i64,
        meta: &AssetMeta,
    ) -> Result<i64, DataError> {
        let v: i64 = sqlx::query(
            "UPDATE assets SET storage_key = ?, content_type = ?, byte_size = ?, \
             width = ?, height = ?, has_alpha = ?, animated = ?, original_content_type = ?, \
             original_byte_size = ?, original_retained = ?, conversion_note = ?, \
             duration_ms = ?, sample_rate = ?, loudness_gain_db = ?, \
             sheet_rows = ?, sheet_cols = ?, sheet_count = ?, sheet_frame_ms = ?, \
             sheet_width = ?, sheet_height = ?, \
             version = version + 1 \
             WHERE id = ? RETURNING version",
        )
        .bind(storage_key)
        .bind(content_type)
        .bind(byte_size)
        .bind(meta.width.map(i64::from))
        .bind(meta.height.map(i64::from))
        .bind(i64::from(meta.has_alpha))
        .bind(i64::from(meta.animated))
        .bind(&meta.original_content_type)
        .bind(meta.original_byte_size)
        .bind(i64::from(meta.original_retained))
        .bind(&meta.conversion_note)
        .bind(meta.duration_ms)
        .bind(meta.sample_rate)
        .bind(meta.loudness_gain_db)
        .bind(meta.sheet.as_ref().map(|s| i64::from(s.rows)))
        .bind(meta.sheet.as_ref().map(|s| i64::from(s.cols)))
        .bind(meta.sheet.as_ref().map(|s| i64::from(s.count)))
        .bind(
            meta.sheet
                .as_ref()
                .map(|s| serde_json::to_string(&s.frame_ms).unwrap_or_default()),
        )
        .bind(meta.sheet.as_ref().map(|s| i64::from(s.width)))
        .bind(meta.sheet.as_ref().map(|s| i64::from(s.height)))
        .bind(id.to_string())
        .fetch_optional(&self.pool)
        .await?
        .ok_or(DataError::NotFound)?
        .get("version");
        Ok(v)
    }

    /// Replace BOTH tag sets of `id` in one transaction: `explicit` becomes
    /// the GM-set list, `derived` the pipeline list. A tag present in both is
    /// stored once, as explicit (the GM's intent outranks the derivation).
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::asset::{Asset, AssetMeta};
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use uuid::Uuid;
    ///
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let world = repo.create_world("w", 0).await?;
    /// let id = Uuid::new_v4();
    /// let asset = Asset {
    ///     id,
    ///     world_id: world.id,
    ///     storage_key: format!("{}/{id}", world.id),
    ///     original_name: "map.png".into(),
    ///     content_type: "image/webp".into(),
    ///     byte_size: 10,
    ///     created_by: None,
    ///     modified_at: 0,
    ///     version: 1,
    ///     folder_id: None,
    ///     tags: vec![],
    ///     derived_tags: vec![],
    ///     meta: AssetMeta::unprocessed("image/png", 10),
    /// };
    /// repo.insert_asset(&asset).await?;
    /// repo.set_asset_tags(id, &["hero".to_string()], &["image".to_string()])
    ///     .await?;
    /// let got = repo.get_asset(id).await?.unwrap();
    /// assert_eq!(got.tags, vec!["hero".to_string()]);
    /// assert_eq!(got.derived_tags, vec!["image".to_string()]);
    /// # Ok(())
    /// # }
    /// ```
    pub async fn set_asset_tags(
        &self,
        id: Uuid,
        explicit: &[String],
        derived: &[String],
    ) -> Result<(), DataError> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("DELETE FROM asset_tags WHERE asset_id = ?")
            .bind(id.to_string())
            .execute(&mut *tx)
            .await?;
        let mut seen = std::collections::HashSet::new();
        for (tag, is_derived) in explicit
            .iter()
            .map(|t| (t, 0_i64))
            .chain(derived.iter().map(|t| (t, 1_i64)))
        {
            if !seen.insert(tag.as_str()) {
                continue;
            }
            sqlx::query("INSERT INTO asset_tags (asset_id, tag, derived) VALUES (?, ?, ?)")
                .bind(id.to_string())
                .bind(tag)
                .bind(is_derived)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    /// Remove the record, returning it (so the caller can delete the file).
    /// Single atomic `DELETE ... RETURNING` so two concurrent deletes can't both
    /// observe the row and double-fire side effects (file remove + broadcast) —
    /// only the call that actually removes the row gets `Some`. Tag rows go
    /// with the `asset_tags` FK cascade; the returned struct carries none.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::asset::{Asset, AssetMeta};
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use uuid::Uuid;
    ///
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let world = repo.create_world("w", 0).await?;
    /// let id = Uuid::new_v4();
    /// let asset = Asset {
    ///     id,
    ///     world_id: world.id,
    ///     storage_key: format!("{}/{id}", world.id),
    ///     original_name: "map.png".into(),
    ///     content_type: "image/webp".into(),
    ///     byte_size: 10,
    ///     created_by: None,
    ///     modified_at: 0,
    ///     version: 1,
    ///     folder_id: None,
    ///     tags: vec![],
    ///     derived_tags: vec![],
    ///     meta: AssetMeta::unprocessed("image/png", 10),
    /// };
    /// repo.insert_asset(&asset).await?;
    /// let deleted = repo.delete_asset(id).await?.unwrap();
    /// assert_eq!(deleted.id, id);
    /// assert!(repo.get_asset(id).await?.is_none());
    /// // A second delete finds nothing left to remove.
    /// assert!(repo.delete_asset(id).await?.is_none());
    /// # Ok(())
    /// # }
    /// ```
    pub async fn delete_asset(&self, id: Uuid) -> Result<Option<Asset>, DataError> {
        let row = sqlx::query("DELETE FROM assets WHERE id = ? RETURNING *")
            .bind(id.to_string())
            .fetch_optional(&self.pool)
            .await?;
        row.map(|r| Self::asset_from_row(&r)).transpose()
    }

    /// Fill `tags`/`derived_tags` on every asset in `assets` with one query
    /// per 500 ids.
    pub(super) async fn fill_tags(&self, assets: &mut [Asset]) -> Result<(), DataError> {
        for chunk in assets.chunks_mut(500) {
            let mut qb = sqlx::QueryBuilder::<sqlx::Sqlite>::new(
                "SELECT asset_id, tag, derived FROM asset_tags WHERE asset_id IN (",
            );
            let mut sep = qb.separated(", ");
            for a in chunk.iter() {
                sep.push_bind(a.id.to_string());
            }
            qb.push(") ORDER BY tag");
            let rows = qb.build().fetch_all(&self.pool).await?;
            let mut by_asset: std::collections::HashMap<Uuid, Vec<TagRow>> =
                std::collections::HashMap::new();
            for r in rows {
                let asset_id = Uuid::parse_str(r.get::<String, _>("asset_id").as_str())
                    .map_err(|e| DataError::OpFailed(e.to_string()))?;
                by_asset.entry(asset_id).or_default().push(TagRow {
                    tag: r.get("tag"),
                    derived: r.get::<i64, _>("derived") != 0,
                });
            }
            for asset in chunk.iter_mut() {
                let (tags, derived) = split_tags(by_asset.remove(&asset.id).unwrap_or_default());
                asset.tags = tags;
                asset.derived_tags = derived;
            }
        }
        Ok(())
    }

    /// The SQL-side asset query: `filter` narrows, `sort` orders (`sort`'s
    /// key then `id`, ascending), `after` resumes past a keyset position, and
    /// at most `limit` rows come back with tags filled. A recursive folder
    /// scope walks `documents.parent_id` over `asset_folder` rows in a CTE.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::asset::query::AssetFilter;
    /// use shadowcat::data::asset::{Asset, AssetMeta};
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use uuid::Uuid;
    ///
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let world = repo.create_world("w", 0).await?;
    /// let id = Uuid::new_v4();
    /// let asset = Asset {
    ///     id,
    ///     world_id: world.id,
    ///     storage_key: format!("{}/{id}", world.id),
    ///     original_name: "map.png".into(),
    ///     content_type: "image/webp".into(),
    ///     byte_size: 10,
    ///     created_by: None,
    ///     modified_at: 0,
    ///     version: 1,
    ///     folder_id: None,
    ///     tags: vec![],
    ///     derived_tags: vec![],
    ///     meta: AssetMeta::unprocessed("image/png", 10),
    /// };
    /// repo.insert_asset(&asset).await?;
    /// let page = repo
    ///     .query_assets(
    ///         world.id,
    ///         &AssetFilter::default(),
    ///         Default::default(),
    ///         Default::default(),
    ///         None,
    ///         10,
    ///     )
    ///     .await?;
    /// assert_eq!(page.len(), 1);
    /// assert_eq!(page[0].id, id);
    /// # Ok(())
    /// # }
    /// ```
    pub async fn query_assets(
        &self,
        world: Uuid,
        filter: &AssetFilter,
        sort: AssetSort,
        direction: AssetSortDirection,
        after: Option<&AssetCursor>,
        limit: u32,
    ) -> Result<Vec<Asset>, DataError> {
        let Some(mut qb) = Self::asset_query_builder(world, filter, sort, direction, after, limit)?
        else {
            return Ok(Vec::new());
        };
        let rows = qb.build().fetch_all(&self.pool).await?;
        let mut assets: Vec<Asset> = rows
            .iter()
            .map(Self::asset_from_row)
            .collect::<Result<_, _>>()?;
        self.fill_tags(&mut assets).await?;
        Ok(assets)
    }

    /// Builds the `query_assets` SELECT without running it, so a caller already inside a
    /// transaction can run the identical filter on its own connection (the single-writer pool
    /// would deadlock on a second connection acquire). `Ok(None)` means the filter cannot match
    /// anything (its free-text query sanitizes to nothing, or its id set is empty), which
    /// `query_assets` answers with an empty page.
    ///
    /// # Examples
    ///
    /// ```text
    /// let Some(mut qb) = Self::asset_query_builder(world, &filter, sort, direction, None, 10)? else { return Ok(vec![]) };
    /// let rows = qb.build().fetch_all(&mut *conn).await?;
    /// ```
    pub(super) fn asset_query_builder(
        world: Uuid,
        filter: &AssetFilter,
        sort: AssetSort,
        direction: AssetSortDirection,
        after: Option<&AssetCursor>,
        limit: u32,
    ) -> Result<Option<sqlx::QueryBuilder<sqlx::Sqlite>>, DataError> {
        let mut qb = sqlx::QueryBuilder::<sqlx::Sqlite>::new("");
        if let Some(FolderFilter::In {
            folder,
            recursive: true,
        }) = filter.folder
        {
            qb.push("WITH RECURSIVE sub(id) AS (SELECT ");
            qb.push_bind(folder.to_string());
            qb.push(
                " UNION ALL SELECT d.id FROM documents d JOIN sub ON d.parent_id = sub.id                  WHERE d.doc_type = 'asset_folder') ",
            );
        }
        qb.push("SELECT a.* FROM assets a WHERE a.world_id = ");
        qb.push_bind(world.to_string());
        match filter.folder {
            None | Some(FolderFilter::Any) => {}
            Some(FolderFilter::Root) => {
                qb.push(" AND a.folder_id IS NULL");
            }
            Some(FolderFilter::In {
                folder,
                recursive: false,
            }) => {
                qb.push(" AND a.folder_id = ");
                qb.push_bind(folder.to_string());
            }
            Some(FolderFilter::In {
                recursive: true, ..
            }) => {
                qb.push(" AND a.folder_id IN (SELECT id FROM sub)");
            }
        }
        for tag in &filter.tags {
            qb.push(" AND EXISTS (SELECT 1 FROM asset_tags t WHERE t.asset_id = a.id AND t.tag = ");
            qb.push_bind(tag.clone());
            qb.push(")");
        }
        match filter.kind {
            None => {}
            Some(AssetKind::Image) => {
                qb.push(" AND a.content_type LIKE 'image/%'");
            }
            Some(AssetKind::Audio) => {
                qb.push(" AND a.content_type LIKE 'audio/%'");
            }
            Some(AssetKind::Pdf) => {
                qb.push(" AND a.content_type = 'application/pdf'");
            }
            Some(AssetKind::Video) => {
                qb.push(" AND a.content_type LIKE 'video/%'");
            }
            Some(AssetKind::Other) => {
                qb.push(
                    " AND a.content_type NOT LIKE 'image/%' AND a.content_type NOT LIKE 'audio/%'",
                );
            }
        }
        if let Some(ids) = &filter.ids {
            if ids.is_empty() {
                return Ok(None);
            }
            // The world predicate above still applies, so a foreign id matches nothing.
            qb.push(" AND a.id IN (");
            let mut separated = qb.separated(", ");
            for id in ids {
                separated.push_bind(id.to_string());
            }
            separated.push_unseparated(")");
        }
        if let Some(q) = &filter.query {
            // The ONE MATCH sanitizer, shared with `Repository::search`; a
            // `None` (empty/punctuation-only query) mirrors that seam's own
            // posture and yields an empty page rather than reaching FTS5.
            match crate::data::search::build_match(q) {
                None => return Ok(None),
                Some(expr) => {
                    qb.push(
                        " AND a.id IN (SELECT asset_id FROM assets_fts WHERE assets_fts MATCH ",
                    );
                    qb.push_bind(expr);
                    qb.push(")");
                }
            }
        }
        let key = sort.sql_key();
        if let Some(cur) = after {
            qb.push(format!(" AND ({key}, a.id) {} (", direction.sql_after()));
            match sort {
                AssetSort::Name => {
                    qb.push_bind(cur.sort_key.clone());
                }
                AssetSort::Modified | AssetSort::Size => {
                    let n: i64 = cur
                        .sort_key
                        .parse()
                        .map_err(|_| DataError::OpFailed("malformed cursor".into()))?;
                    qb.push_bind(n);
                }
            }
            qb.push(", ");
            qb.push_bind(cur.id.to_string());
            qb.push(")");
        }
        let dir = direction.sql_word();
        qb.push(format!(" ORDER BY {key} {dir}, a.id {dir} LIMIT "));
        qb.push_bind(i64::from(limit));
        Ok(Some(qb))
    }

    /// Stamps `modified_at` on asset `id`; the only write path of that column after insert, used by
    /// the file replace. `NotFound` when no such asset exists.
    ///
    /// # Examples
    ///
    /// ```no_run
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let missing = repo.set_asset_modified_at(uuid::Uuid::nil(), 5).await;
    /// assert!(missing.is_err());
    /// # Ok(())
    /// # }
    /// ```
    pub async fn set_asset_modified_at(&self, id: Uuid, at: i64) -> Result<(), DataError> {
        let updated = sqlx::query("UPDATE assets SET modified_at = ? WHERE id = ?")
            .bind(at)
            .bind(id.to_string())
            .execute(&self.pool)
            .await?
            .rows_affected();
        if updated == 0 {
            return Err(DataError::NotFound);
        }
        Ok(())
    }

    /// All asset rows for `world`, oldest first, tags filled.
    ///
    /// # Examples
    ///
    /// ```no_run
    /// # #[tokio::main]
    /// # async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// let none = repo.list_assets_by_world(uuid::Uuid::nil()).await?;
    /// assert!(none.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    pub async fn list_assets_by_world(&self, world: Uuid) -> Result<Vec<Asset>, DataError> {
        let rows = sqlx::query("SELECT * FROM assets WHERE world_id = ? ORDER BY modified_at, id")
            .bind(world.to_string())
            .fetch_all(&self.pool)
            .await?;
        let mut assets: Vec<Asset> = rows
            .iter()
            .map(Self::asset_from_row)
            .collect::<Result<_, _>>()?;
        self.fill_tags(&mut assets).await?;
        Ok(assets)
    }

    /// Every asset the audio pipeline transcoded (one with a recorded duration and no
    /// `conversion_note`), as `(id, storage_key)` in creation order: the set whose Opus siblings the derivative upgrade
    /// sweep examines.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main] async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::sqlite::SqliteRepository;
    ///
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// assert!(repo.list_transcoded_audio_assets().await?.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    pub async fn list_transcoded_audio_assets(&self) -> Result<Vec<(Uuid, String)>, DataError> {
        let rows = sqlx::query_as::<_, (String, String)>(
            "SELECT id, storage_key FROM assets WHERE duration_ms IS NOT NULL \
             AND conversion_note IS NULL ORDER BY modified_at, id",
        )
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|(id, key)| {
                Uuid::parse_str(&id)
                    .map(|id| (id, key))
                    .map_err(|e| DataError::OpFailed(e.to_string()))
            })
            .collect()
    }

    /// Every asset that may be audio stored without a conversion, as
    /// `(id, storage_key, content_type, version)` in date order: the set the derivative sweep
    /// examines. Audio has a `conversion_note` or no recorded duration. A video or untyped asset has
    /// no duration either, and its bytes decide whether it is audio.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main] async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::sqlite::SqliteRepository;
    ///
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// assert!(repo.list_unconverted_audio_assets().await?.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    pub async fn list_unconverted_audio_assets(
        &self,
    ) -> Result<Vec<(Uuid, String, String, i64)>, DataError> {
        let rows = sqlx::query_as::<_, (String, String, String, i64)>(
            "SELECT id, storage_key, content_type, version FROM assets \
             WHERE (content_type LIKE 'audio/%' OR content_type LIKE 'video/%' \
                    OR content_type = 'application/octet-stream') \
             AND (duration_ms IS NULL OR (content_type LIKE 'audio/%' AND conversion_note IS NOT NULL)) \
             ORDER BY modified_at, id",
        )
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|(id, key, content_type, version)| {
                Uuid::parse_str(&id)
                    .map(|id| (id, key, content_type, version))
                    .map_err(|e| DataError::OpFailed(e.to_string()))
            })
            .collect()
    }

    /// Records that audio asset `id` now has its Opus siblings: sets the content type (which differs
    /// when the audio was stored under a video type), the decoded length and the sample rate, clears `conversion_note` and recomputes the derived tags, in one transaction. The
    /// version stays, because the canonical bytes do not change.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main] async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use uuid::Uuid;
    ///
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// // An asset deleted meanwhile is not an error.
    /// repo.set_audio_converted(Uuid::new_v4(), "audio/wav", 1_000, 48_000).await?;
    /// # Ok(())
    /// # }
    /// ```
    pub async fn set_audio_converted(
        &self,
        id: Uuid,
        content_type: &str,
        duration_ms: i64,
        sample_rate: i64,
    ) -> Result<(), DataError> {
        let mut tx = self.pool.begin().await?;
        sqlx::query(
            "UPDATE assets SET content_type = ?, duration_ms = ?, sample_rate = ?, \
             conversion_note = NULL WHERE id = ?",
        )
        .bind(content_type)
        .bind(duration_ms)
        .bind(sample_rate)
        .bind(id.to_string())
        .execute(&mut *tx)
        .await?;
        Self::refresh_derived_tags_tx(&mut tx, id).await?;
        tx.commit().await?;
        Ok(())
    }

    /// Every audio asset with a recorded duration and no measured loudness correction
    /// (`loudness_gain_db` NULL), as `(id, storage_key)` in creation order: the set the loudness
    /// pass of the upgrade sweep measures.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main] async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::sqlite::SqliteRepository;
    ///
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// assert!(repo.list_unmeasured_audio_assets().await?.is_empty());
    /// # Ok(())
    /// # }
    /// ```
    pub async fn list_unmeasured_audio_assets(&self) -> Result<Vec<(Uuid, String)>, DataError> {
        let rows = sqlx::query_as::<_, (String, String)>(
            "SELECT id, storage_key FROM assets WHERE duration_ms IS NOT NULL \
             AND conversion_note IS NULL AND loudness_gain_db IS NULL ORDER BY modified_at, id",
        )
        .fetch_all(&self.pool)
        .await?;
        rows.into_iter()
            .map(|(id, key)| {
                Uuid::parse_str(&id)
                    .map(|id| (id, key))
                    .map_err(|e| DataError::OpFailed(e.to_string()))
            })
            .collect()
    }

    /// Records the loudness correction of audio asset `id`, in decibels, only while the asset is
    /// still at `version`, the version whose bytes were measured. The version stays, because the
    /// canonical bytes do not change. Returns `false` when the asset was replaced or deleted
    /// meanwhile and nothing was stored.
    ///
    /// # Examples
    ///
    /// ```
    /// # #[tokio::main] async fn main() -> Result<(), shadowcat::data::DataError> {
    /// use shadowcat::data::sqlite::SqliteRepository;
    /// use uuid::Uuid;
    ///
    /// let repo = SqliteRepository::connect("sqlite::memory:").await?;
    /// assert!(!repo.set_audio_loudness(Uuid::new_v4(), 1, 3.5).await?);
    /// # Ok(())
    /// # }
    /// ```
    pub async fn set_audio_loudness(
        &self,
        id: Uuid,
        version: i64,
        gain_db: f64,
    ) -> Result<bool, DataError> {
        let stored =
            sqlx::query("UPDATE assets SET loudness_gain_db = ? WHERE id = ? AND version = ?")
                .bind(gain_db)
                .bind(id.to_string())
                .bind(version)
                .execute(&self.pool)
                .await?;
        Ok(stored.rows_affected() > 0)
    }
}
