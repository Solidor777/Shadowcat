//! This module defines the per-world export/import row types and `BundleManifest`.
//!
//! The rows are the on-disk-bundle-portable form of the five FK-scoped tables whose rows
//! `SqliteRepository::delete_world` removes by FK cascade (here they are read instead), the FK-less
//! `explored_fog` table it purges via an explicit `DELETE`, and the world's five keyed `settings`
//! rows. `crate::world_bundle` builds the tar file format from them.
//!
//! A `users(id)` reference is exported as a portable username string, never a raw id (source and
//! target servers do not share a `users` table). It is resolved back to a target-local id (or
//! degraded to `NULL` or a row drop when unresolved) only at import time, in
//! `SqliteRepository::import_world`.
//!
//! Search state is rebuilt from a document's or asset's own content and is never carried across
//! servers: `documents_fts_public`, `documents_fts_gm` and `assets_fts` are never exported or
//! imported directly. On the target, a document's FTS rows come from `reindex_document_fts` and
//! `assets_fts` rows from the SQL triggers on the `assets` and `asset_tags` inserts.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::BTreeMap;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::data::document::{Document, WorldRole};

/// Bundle format version. Bumped whenever `BundleManifest`'s or a row type's
/// shape changes in a way `world_bundle::read_bundle` cannot tolerate;
/// import refuses cleanly on a mismatch rather than attempting a migration.
pub const BUNDLE_SCHEMA_VERSION: u32 = 1;

/// `manifest.json`'s root: the exported world's identity/watermark plus
/// per-table row counts `world_bundle::read_bundle` cross-checks against what
/// it actually extracted before any row reaches a transaction.
///
/// # Examples
///
/// ```
/// use shadowcat::data::world_bundle::BundleManifest;
///
/// let manifest = BundleManifest {
///     schema_version: 1,
///     world_id: uuid::Uuid::new_v4(),
///     world_name: "W".to_string(),
///     world_seq: 0,
///     world_created_at: 0,
///     world_updated_at: 0,
///     exported_at_unix_ms: 0,
///     row_counts: Default::default(),
/// };
/// let json = serde_json::to_string(&manifest).unwrap();
/// let round_tripped: BundleManifest = serde_json::from_str(&json).unwrap();
/// assert_eq!(round_tripped, manifest);
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BundleManifest {
    /// Bundle format version; import refuses cleanly on a mismatch.
    pub schema_version: u32,
    /// The exported world's id, preserved verbatim into `worlds.id` on
    /// import — never remapped.
    pub world_id: Uuid,
    /// The exported world's display name.
    pub world_name: String,
    /// The exported world's monotonic event-sequence watermark
    /// (`worlds.seq`). Preserved verbatim: the bundle's `world_events` rows
    /// carry `seq` values up to this watermark, and a reset-to-zero import
    /// would let the next live command in the imported world collide with an
    /// already-imported historical event's sequence number.
    pub world_seq: i64,
    /// The exported world's `created_at` (Unix epoch milliseconds).
    pub world_created_at: i64,
    /// The exported world's `updated_at` (Unix epoch milliseconds).
    pub world_updated_at: i64,
    /// Export time, Unix epoch milliseconds.
    pub exported_at_unix_ms: i64,
    /// Row count per exported table, keyed by the same table-name strings
    /// used for each `rows/<table>.jsonl` bundle entry ("documents",
    /// "world_events", "world_members", "world_invites", "assets",
    /// "explored_fog", "settings").
    pub row_counts: BTreeMap<String, usize>,
}

/// One exported `documents` row. `document.owner` is ALWAYS `None` in the
/// exported copy — the source owner (if any) is carried instead as
/// `owner_username`, a portable string a target server resolves
/// independently (see `SqliteRepository::import_world`). `seq`/`created_seq`
/// are the DB-only columns `Document` itself does not carry; both must be
/// preserved independently (unlike the live write path's `upsert_document`,
/// where a fresh Create always sets `seq == created_seq`), or a later
/// `created_seq_at_commit` redaction-generation check would see the wrong
/// generation.
///
/// # Examples
///
/// ```
/// use shadowcat::data::document::Document;
/// use shadowcat::data::world_bundle::ExportedDocumentRow;
///
/// let document: Document = serde_json::from_value(serde_json::json!({
///     "id": "00000000-0000-0000-0000-000000000001",
///     "scope": { "kind": "world", "world_id": "00000000-0000-0000-0000-0000000000aa" },
///     "doc_type": "item",
///     "schema_version": 1,
///     "system": {},
///     "created_at": 0,
///     "updated_at": 0
/// })).unwrap();
/// let row = ExportedDocumentRow {
///     document,
///     owner_username: Some("mock_gm".to_string()),
///     seq: 1,
///     created_seq: 1,
/// };
/// assert_eq!(row.seq, row.created_seq); // a fresh export's document was never re-created
/// ```
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportedDocumentRow {
    /// The document envelope, with `owner` nulled (see `owner_username`).
    pub document: Document,
    /// The source server's owner's username, or `None` if the document had
    /// no owner. Resolved to a target-local id (or `NULL` if unresolvable)
    /// at import time, in the same lockstep the column and the JSON body's
    /// `owner` field are always kept in.
    pub owner_username: Option<String>,
    /// `documents.seq` at export time.
    pub seq: i64,
    /// `documents.created_seq` at export time.
    pub created_seq: i64,
}

/// One exported `world_events` row. `command_json` is carried byte-for-byte —
/// a historical audit/replay payload, never rewritten.
///
/// # Examples
///
/// ```
/// use shadowcat::data::world_bundle::ExportedEventRow;
///
/// let row = ExportedEventRow {
///     seq: 1,
///     author_username: Some("mock_gm".to_string()),
///     ts: 0,
///     command_json: "{}".to_string(),
/// };
/// assert_eq!(row.seq, 1);
/// ```
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportedEventRow {
    /// `world_events.seq`.
    pub seq: i64,
    /// The source server's author's username, or `None` for a system/
    /// already-unattributed event.
    pub author_username: Option<String>,
    /// `world_events.ts`.
    pub ts: i64,
    /// `world_events.command_json`, verbatim.
    pub command_json: String,
}

/// One exported `world_members` row. `world_members.user_id` is `NOT NULL`
/// (`ON DELETE CASCADE`, not `SET NULL`), so `username` here is a plain
/// `String`, not the `Option<String>` shape used by columns that CAN degrade
/// to `NULL` on the target (`owner_username`, `author_username`,
/// `created_by_username`, `consumed_by_username`): an unresolvable username
/// here has no `NULL` to degrade to, so `SqliteRepository::import_world`
/// drops the row entirely rather than seat a membership for nobody. Similar
/// in spirit to `ExportedFogRow.username`'s own skip-on-unresolved path, but
/// `ExportedFogRow.username` is `Option<String>` for an UNRELATED reason (a
/// pool row legitimately carries none) — see that type's own doc rather than
/// assuming the two are the same shape.
///
/// # Examples
///
/// ```
/// use shadowcat::data::document::WorldRole;
/// use shadowcat::data::world_bundle::ExportedMemberRow;
///
/// let row = ExportedMemberRow { username: "mock_gm".to_string(), role: WorldRole::Gm };
/// assert_eq!(row.role, WorldRole::Gm);
/// ```
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportedMemberRow {
    /// The member's username.
    pub username: String,
    /// The member's role in the exported world.
    pub role: WorldRole,
}

/// One exported `world_invites` row.
///
/// # Examples
///
/// ```
/// use shadowcat::data::document::WorldRole;
/// use shadowcat::data::world_bundle::ExportedInviteRow;
///
/// let row = ExportedInviteRow {
///     id: uuid::Uuid::new_v4(),
///     secret_hash: "$argon2id$mock".to_string(),
///     role: WorldRole::Player,
///     created_by_username: Some("mock_gm".to_string()),
///     created_at: 0,
///     expires_at: 1000,
///     revoked_at: None,
///     consumed_at: None,
///     consumed_by_username: None,
/// };
/// assert!(row.consumed_at.is_none()); // not yet redeemed
/// ```
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportedInviteRow {
    /// Invite id, preserved verbatim (selector half of the invite code).
    pub id: Uuid,
    /// PHC hash over the code's verifier half; the code itself was never
    /// stored.
    pub secret_hash: String,
    /// Role granted on redemption.
    pub role: WorldRole,
    /// The minting GM's username, or `None`.
    pub created_by_username: Option<String>,
    /// Mint time, Unix epoch milliseconds.
    pub created_at: i64,
    /// Expiry, Unix epoch milliseconds.
    pub expires_at: i64,
    /// Revocation time, if revoked.
    pub revoked_at: Option<i64>,
    /// Redemption time, if redeemed.
    pub consumed_at: Option<i64>,
    /// The redeeming user's username, or `None`.
    pub consumed_by_username: Option<String>,
}

/// One exported `assets` row. `storage_key` is NOT preserved — import
/// recomputes the standard `"{world_id}/{asset_id}"` scheme at extraction
/// time (the world id is preserved verbatim across export/import).
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::AssetMeta;
/// use shadowcat::data::world_bundle::ExportedAssetRow;
///
/// let row = ExportedAssetRow {
///     id: uuid::Uuid::new_v4(),
///     original_name: "token.png".to_string(),
///     content_type: "image/png".to_string(),
///     byte_size: 2048,
///     created_by_username: Some("mock_gm".to_string()),
///     modified_at: 0,
///     version: 1,
///     folder_id: None,
///     tags: vec!["mock".to_string()],
///     derived_tags: Vec::new(),
///     meta: AssetMeta::default(),
/// };
/// assert_eq!(row.folder_id, None); // world root
/// ```
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportedAssetRow {
    /// Asset id (stable across rename/replace on the source; preserved
    /// verbatim).
    pub id: Uuid,
    /// Filename as uploaded (display only).
    pub original_name: String,
    /// MIME type recorded at upload.
    pub content_type: String,
    /// Size of the stored bytes.
    pub byte_size: i64,
    /// The uploading user's username, or `None` if the source account was
    /// already deleted at export time.
    pub created_by_username: Option<String>,
    /// Last upload or file replace, Unix epoch milliseconds. Older bundle files name this field
    /// `created_at`, which the alias still reads.
    #[serde(alias = "created_at")]
    pub modified_at: i64,
    /// Replace-count watermark; preserved verbatim into the new row's ETag
    /// basis.
    pub version: i64,
    /// Containing `asset_folder` document (exported as an ordinary document);
    /// `None` = world root. Defaults for a bundle written before folders existed.
    #[serde(default)]
    pub folder_id: Option<Uuid>,
    /// GM-set tags.
    #[serde(default)]
    pub tags: Vec<String>,
    /// Pipeline-derived tags, carried verbatim (the target recomputes nothing
    /// at import; a later commit/move refreshes them).
    #[serde(default)]
    pub derived_tags: Vec<String>,
    /// Pipeline metadata, flattened; a bundle written before the pipeline
    /// carries none and gets `AssetMeta::default()`.
    #[serde(default, flatten)]
    pub meta: crate::data::asset::AssetMeta,
}

/// One staged sibling artifact (`assets/<id><suffix>` in the bundle): the
/// retained original or a derivative, extracted beside its canonical.
///
/// # Examples
///
/// ```
/// use shadowcat::data::world_bundle::StagedSibling;
///
/// let sibling = StagedSibling {
///     asset_id: uuid::Uuid::new_v4(),
///     suffix: ".thumb.webp".to_string(),
///     staged: std::path::PathBuf::from("assets").join("mock.import-tmp"),
/// };
/// assert_eq!(sibling.suffix, ".thumb.webp");
/// ```
#[derive(Debug, Clone)]
pub struct StagedSibling {
    /// The canonical asset this file belongs to.
    pub asset_id: Uuid,
    /// One of `data::asset::process::SIBLING_SUFFIXES`.
    pub suffix: String,
    /// The staged temp path (same directory as the final file).
    pub staged: PathBuf,
}

/// One exported `explored_fog` row. `user_id` has no FK but is `NOT NULL`.
/// Two DIFFERENT reasons a row carries no `username`, and they must never be
/// conflated: a shared/pooled scene's `Uuid::nil()` bucket row (`pool: true`,
/// classified at export time from the actual `user_id` value, never guessed
/// at from `username` being absent) and an orphan row whose real `user_id`
/// no longer resolves to a live account (`pool: false`, `username: None` —
/// theoretically possible since this table carries no FK, even though
/// `delete_user` already purges a deleted account's own rows on the
/// ordinary path). `SqliteRepository::import_world` skips-and-counts the
/// latter into `ImportSummary::skipped_fog`, the SAME accounting
/// `ExportedMemberRow`'s unresolvable case uses; the former always inserts
/// under the nil sentinel, never counted as skipped. `level_id`/`pool` are
/// `#[serde(default)]` so a bundle written before per-level fog and pooling
/// existed still imports: every such row predates both, so `level_id: ""`
/// (the scene's implicit ground level) and `pool: false` (every row was a
/// real, resolved user) are the exact prior semantics, not an approximation.
///
/// # Examples
///
/// ```
/// use shadowcat::data::world_bundle::ExportedFogRow;
///
/// let row = ExportedFogRow {
///     scene_id: uuid::Uuid::new_v4(),
///     level_id: "".to_string(),
///     pool: false,
///     username: Some("mock_player".to_string()),
///     cells: vec![1, 0, 1],
/// };
/// assert_eq!(row.cells.len(), 3);
/// ```
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportedFogRow {
    /// The scene the explored-cell memory belongs to.
    pub scene_id: Uuid,
    /// The level the memory belongs to (`""` = the scene's implicit ground level).
    #[serde(default)]
    pub level_id: String,
    /// Whether this row is the scene's Shared-mode pool bucket (`Uuid::nil()` sentinel) rather
    /// than one real user's own memory. Decided at export time from the row's actual `user_id`
    /// — see the type doc for why this must never be inferred from `username`.
    #[serde(default)]
    pub pool: bool,
    /// The remembering user's username; `None` for a `pool` row (no user to name) OR an orphan
    /// row (`user_id` unresolvable on the SOURCE server) — see the type doc.
    pub username: Option<String>,
    /// The serialized explored-cell blob, verbatim.
    pub cells: Vec<u8>,
}

/// One exported per-world `settings` row (keyed via `world_settings_keys`).
/// The key already embeds the world id (e.g. `"world_caps:{world_id}"`);
/// since the world id is preserved verbatim on import, the key is
/// reinserted unchanged.
///
/// # Examples
///
/// ```
/// use shadowcat::data::world_bundle::ExportedSettingRow;
///
/// let row = ExportedSettingRow { key: "world_caps:mock".to_string(), value: "{}".to_string() };
/// assert_eq!(row.key, "world_caps:mock");
/// ```
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportedSettingRow {
    /// The settings key, e.g. `"world_schemas:<world_id>"`.
    pub key: String,
    /// The raw JSON value string stored under `key`.
    pub value: String,
}

/// Every row `SqliteRepository::export_world_rows` reads for one world, ready
/// for `world_bundle::write_bundle` to serialize. Asset BYTES are not
/// included here — the writer streams them directly from
/// `Config::assets_path()` via each row's `id`, so a large world's asset
/// bytes are never buffered twice.
///
/// # Examples
///
/// ```
/// use shadowcat::data::world_bundle::{BundleManifest, WorldExportData};
///
/// let data = WorldExportData {
///     manifest: BundleManifest {
///         schema_version: 1,
///         world_id: uuid::Uuid::new_v4(),
///         world_name: "W".to_string(),
///         world_seq: 0,
///         world_created_at: 0,
///         world_updated_at: 0,
///         exported_at_unix_ms: 0,
///         row_counts: Default::default(),
///     },
///     documents: Vec::new(),
///     events: Vec::new(),
///     members: Vec::new(),
///     invites: Vec::new(),
///     assets: Vec::new(),
///     fog: Vec::new(),
///     settings: Vec::new(),
/// };
/// assert!(data.documents.is_empty());
/// ```
#[derive(Debug, Clone)]
pub struct WorldExportData {
    /// The manifest, with `row_counts` already filled from the vectors
    /// below.
    pub manifest: BundleManifest,
    /// Exported `documents` rows.
    pub documents: Vec<ExportedDocumentRow>,
    /// Exported `world_events` rows.
    pub events: Vec<ExportedEventRow>,
    /// Exported `world_members` rows.
    pub members: Vec<ExportedMemberRow>,
    /// Exported `world_invites` rows.
    pub invites: Vec<ExportedInviteRow>,
    /// Exported `assets` rows (metadata only; bytes are streamed
    /// separately).
    pub assets: Vec<ExportedAssetRow>,
    /// Exported `explored_fog` rows.
    pub fog: Vec<ExportedFogRow>,
    /// Exported per-world `settings` rows.
    pub settings: Vec<ExportedSettingRow>,
}

/// Every row `world_bundle::read_bundle` extracted from an uploaded `.tar`,
/// ready for `SqliteRepository::import_world` to insert in one transaction.
///
/// # Examples
///
/// ```
/// use shadowcat::data::world_bundle::{BundleManifest, WorldImportData};
///
/// let data = WorldImportData {
///     manifest: BundleManifest {
///         schema_version: 1,
///         world_id: uuid::Uuid::new_v4(),
///         world_name: "W".to_string(),
///         world_seq: 0,
///         world_created_at: 0,
///         world_updated_at: 0,
///         exported_at_unix_ms: 0,
///         row_counts: Default::default(),
///     },
///     documents: Vec::new(),
///     events: Vec::new(),
///     members: Vec::new(),
///     invites: Vec::new(),
///     assets: Vec::new(),
///     fog: Vec::new(),
///     settings: Vec::new(),
///     staged_assets: Vec::new(),
///     staged_siblings: Vec::new(),
///     created_asset_dir: false,
/// };
/// assert!(data.staged_assets.is_empty());
/// ```
#[derive(Debug, Clone)]
pub struct WorldImportData {
    /// The bundle's manifest (already schema-version- and row-count-checked).
    pub manifest: BundleManifest,
    /// Extracted `documents` rows.
    pub documents: Vec<ExportedDocumentRow>,
    /// Extracted `world_events` rows.
    pub events: Vec<ExportedEventRow>,
    /// Extracted `world_members` rows.
    pub members: Vec<ExportedMemberRow>,
    /// Extracted `world_invites` rows.
    pub invites: Vec<ExportedInviteRow>,
    /// Extracted `assets` rows (metadata; bytes are staged on disk, see
    /// `staged_assets`).
    pub assets: Vec<ExportedAssetRow>,
    /// Extracted `explored_fog` rows.
    pub fog: Vec<ExportedFogRow>,
    /// Extracted per-world `settings` rows.
    pub settings: Vec<ExportedSettingRow>,
    /// One `(asset_id, staged_tmp_path)` pair per extracted `assets/<id>` tar
    /// entry — bytes already on disk, in the SAME directory their final path
    /// will live in (so `SqliteRepository::import_world`'s finalize step is
    /// a same-filesystem rename), named `"<asset_id>.<random>.import-tmp"`.
    /// `import_world` renames each into place after every DB row has been
    /// accepted by the transaction but BEFORE that transaction commits — the
    /// safer of the two orders, since it guarantees a committed/visible
    /// world's `assets` rows never reference a not-yet-finalized file; a
    /// rename failure at that point still aborts and rolls back the whole
    /// transaction.
    pub staged_assets: Vec<(Uuid, PathBuf)>,
    /// Sibling artifacts (`assets/<id>.orig|.thumb.webp|.preview.webp`),
    /// staged the same way and finalized to `<id><suffix>` beside their
    /// canonical. A missing `.orig` for a row that claims
    /// `original_retained` clears that flag at import.
    pub staged_siblings: Vec<StagedSibling>,
    /// True when extraction created the world's asset folder (it did not exist before), so a
    /// refused import may remove it again once it is empty.
    pub created_asset_dir: bool,
}

/// One asset a world import left out because a file of it failed the upload check.
///
/// # Examples
///
/// ```
/// use shadowcat::data::world_bundle::LeftOutAsset;
///
/// let left_out = LeftOutAsset { name: "tavern.ogg".into(), reason: "The length of this sound is missing.".into() };
/// assert_eq!(left_out.name, "tavern.ogg");
/// ```
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LeftOutAsset {
    /// The asset's file name as the bundle records it.
    pub name: String,
    /// Why it was left out, in plain words.
    pub reason: String,
}

/// The outcome of a successful `SqliteRepository::import_world` call. Rows
/// dropped because their `users(id)` reference did not resolve on the target
/// (`world_members`/`explored_fog` — the two `NOT NULL` user columns with no
/// `SET NULL` degradation, see `ExportedMemberRow`/`ExportedFogRow`) are
/// counted rather than silently absorbed, so the triggering admin can see
/// exactly what was dropped.
///
/// # Examples
///
/// ```
/// use shadowcat::data::world_bundle::ImportSummary;
///
/// let summary = ImportSummary { world_id: uuid::Uuid::new_v4(), skipped_members: 0, skipped_fog: 0, left_out: Vec::new() };
/// assert_eq!(summary.skipped_members, 0);
/// ```
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportSummary {
    /// The imported world's id (== the bundle's `manifest.world_id`).
    pub world_id: Uuid,
    /// `world_members` rows dropped because their username did not resolve.
    pub skipped_members: usize,
    /// `explored_fog` rows dropped because their username did not resolve — never counts a
    /// `pool` row (see `ExportedFogRow`), which needs no username to import.
    pub skipped_fog: usize,
    /// Assets left out because a file of them failed the upload check. Filled by
    /// `http::world_bundle::import_world`; `SqliteRepository::import_world` leaves it empty.
    #[serde(default)]
    pub left_out: Vec<LeftOutAsset>,
}

#[cfg(test)]
mod tests;
