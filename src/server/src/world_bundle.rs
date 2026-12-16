//! This module reads and writes the per-world export/import bundle, an uncompressed `.tar` archive
//! of `manifest.json`, one `rows/<table>.jsonl` per table and the `assets/<asset_id>` files.
//!
//! See `data::world_bundle` for the row and manifest types and `http::world_bundle` for the HTTP
//! routes. The module is pure file/tar I/O with no `SqliteRepository` dependency, mirroring
//! `backup`'s separation between row-fetching (data layer) and file format (this module). It is
//! synchronous (the `tar` crate has no async API), and every call in it is CPU/disk-bound, so async
//! callers must run it inside `tokio::task::spawn_blocking`.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;

use thiserror::Error;

use crate::data::world_bundle::{
    BundleManifest, ExportedAssetRow, ExportedDocumentRow, ExportedEventRow, ExportedFogRow,
    ExportedInviteRow, ExportedMemberRow, ExportedSettingRow, WorldExportData, WorldImportData,
    BUNDLE_SCHEMA_VERSION,
};
use crate::trash::Trash;

/// All fallible bundle read/write operations return this.
///
/// # Examples
///
/// ```
/// use shadowcat::world_bundle::WorldBundleError;
///
/// let err = WorldBundleError::RowCountMismatch {
///     table: "documents".to_string(),
///     expected: 3,
///     actual: 2,
/// };
/// assert_eq!(
///     err.to_string(),
///     "row count mismatch for 'documents': manifest promised 3, extracted 2"
/// );
/// ```
#[derive(Debug, Error)]
pub enum WorldBundleError {
    /// A filesystem or tar-stream operation failed.
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    /// A `manifest.json`/`rows/*.jsonl` entry failed to (de)serialize.
    #[error("serialization error: {0}")]
    Serde(#[from] serde_json::Error),
    /// The archive is missing a required entry, or an entry's path/shape is
    /// not one `write_bundle` could have produced.
    #[error("malformed bundle: {0}")]
    Malformed(String),
    /// A `rows/<table>.jsonl` entry's line count did not match the
    /// manifest's promise for that table — extraction stopped before any row
    /// reached a transaction.
    #[error("row count mismatch for '{table}': manifest promised {expected}, extracted {actual}")]
    RowCountMismatch {
        /// The table whose count disagreed.
        table: String,
        /// `manifest.row_counts[table]`.
        expected: usize,
        /// The number of JSONL lines actually read.
        actual: usize,
    },
    /// `manifest.schema_version` is not one this build understands.
    #[error(
        "unsupported bundle schema_version {0} (this server supports {BUNDLE_SCHEMA_VERSION})"
    )]
    UnsupportedSchemaVersion(u32),
}

/// Append one in-memory JSON blob as a tar entry at `name`.
fn append_bytes<W: std::io::Write>(
    builder: &mut tar::Builder<W>,
    name: &str,
    bytes: &[u8],
) -> Result<(), WorldBundleError> {
    let mut header = tar::Header::new_gnu();
    header.set_size(bytes.len() as u64);
    header.set_mode(0o644);
    header.set_mtime(0);
    header.set_cksum();
    builder.append_data(&mut header, name, bytes)?;
    Ok(())
}

/// Serialize `rows` as newline-delimited JSON (one object per line).
fn to_jsonl<T: serde::Serialize>(rows: &[T]) -> Result<Vec<u8>, WorldBundleError> {
    let mut out = Vec::new();
    for row in rows {
        serde_json::to_writer(&mut out, row)?;
        out.push(b'\n');
    }
    Ok(out)
}

/// Build the `.tar` bundle for `data` into `dest`, streaming each `assets`
/// row's bytes directly from `assets_dir.join(<world_id>).join(<asset_id>)`
/// (the standard `storage_key` scheme) — `data.assets` carries no
/// `storage_key` field by design (see
/// `data::world_bundle::ExportedAssetRow`'s doc). `manifest.json` is written
/// FIRST, always — `read_bundle` relies on this ordering to resolve the
/// asset extraction root before any `assets/*` entry arrives.
///
/// Generic over the destination `Write` so a caller can hand this an owned
/// `Vec<u8>` (tests, or a future local-file export), a `File`, or a
/// channel-backed adapter that forwards each tar-internal `write` call
/// straight to an HTTP response body as it happens — `write_bundle` itself
/// never accumulates the whole tar in memory; each asset's bytes flow
/// through `dest` via `std::io::copy`'s bounded internal buffer rather than
/// being read fully into a `Vec` first.
///
/// # Examples
///
/// ```
/// use shadowcat::data::world_bundle::{BundleManifest, WorldExportData};
/// use shadowcat::world_bundle::write_bundle;
///
/// let data = WorldExportData {
///     manifest: BundleManifest {
///         schema_version: shadowcat::data::world_bundle::BUNDLE_SCHEMA_VERSION,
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
///     assets: Vec::new(), // no assets: no on-disk asset bytes need reading
///     fog: Vec::new(),
///     settings: Vec::new(),
/// };
/// // No asset rows means the assets_dir is never touched.
/// let bytes = write_bundle(&data, std::path::Path::new("unused-assets-dir"), Vec::new()).unwrap();
/// assert!(!bytes.is_empty());
/// ```
pub fn write_bundle<W: std::io::Write>(
    data: &WorldExportData,
    assets_dir: &Path,
    dest: W,
) -> Result<W, WorldBundleError> {
    let mut builder = tar::Builder::new(dest);

    let manifest_bytes = serde_json::to_vec(&data.manifest)?;
    append_bytes(&mut builder, "manifest.json", &manifest_bytes)?;

    append_bytes(
        &mut builder,
        "rows/documents.jsonl",
        &to_jsonl(&data.documents)?,
    )?;
    append_bytes(
        &mut builder,
        "rows/world_events.jsonl",
        &to_jsonl(&data.events)?,
    )?;
    append_bytes(
        &mut builder,
        "rows/world_members.jsonl",
        &to_jsonl(&data.members)?,
    )?;
    append_bytes(
        &mut builder,
        "rows/world_invites.jsonl",
        &to_jsonl(&data.invites)?,
    )?;
    append_bytes(&mut builder, "rows/assets.jsonl", &to_jsonl(&data.assets)?)?;
    append_bytes(
        &mut builder,
        "rows/explored_fog.jsonl",
        &to_jsonl(&data.fog)?,
    )?;
    append_bytes(
        &mut builder,
        "rows/settings.jsonl",
        &to_jsonl(&data.settings)?,
    )?;

    for asset in &data.assets {
        let src = assets_dir
            .join(data.manifest.world_id.to_string())
            .join(asset.id.to_string());
        let mut file = std::fs::File::open(&src)?;
        builder.append_file(format!("assets/{}", asset.id), &mut file)?;
        // Siblings are optional per asset (a pass-through upload has no
        // `.orig`; one over the decode bound has no derivatives): only those present
        // travel, under `assets/<id><suffix>`.
        for (suffix, path) in crate::data::asset::process::SIBLING_SUFFIXES
            .iter()
            .zip(crate::data::asset::process::sibling_paths(&src))
        {
            if let Ok(mut sibling) = std::fs::File::open(&path) {
                builder.append_file(format!("assets/{}{suffix}", asset.id), &mut sibling)?;
            }
        }
    }

    builder.into_inner().map_err(WorldBundleError::Io)
}

/// The error for a read that fails inside the archive: the upload is damaged or cut short.
fn damaged(_: std::io::Error) -> WorldBundleError {
    WorldBundleError::Malformed("the file is damaged or cut short".into())
}

/// Writes one archive entry to the new file `staged`. The path is recorded in `staged_files`
/// before the copy starts, so a copy that fails part way leaves a file the caller still cleans up.
/// A failed read is the archive's fault (`Malformed`); a failed write is the server's (`Io`),
/// which `std::io::copy` would not tell apart.
fn stage_entry(
    entry: &mut impl Read,
    staged: &Path,
    staged_files: &mut Vec<std::path::PathBuf>,
) -> Result<(), WorldBundleError> {
    staged_files.push(staged.to_path_buf());
    let mut out = std::fs::File::create(staged)?;
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = entry.read(&mut buf).map_err(damaged)?;
        if n == 0 {
            return Ok(());
        }
        out.write_all(&buf[..n])?;
    }
}

/// Removes what an import staged and did not keep: the staged files go to `trash`, then
/// `world_asset_dir` goes too, only when this import created it (`created_asset_dir`) and it is
/// now empty. A folder that already existed, or one another user has put a file into since, stays.
/// Both `read_bundle` and a refused `http::world_bundle::import_world` use this one rule.
///
/// # Examples
///
/// ```no_run
/// use shadowcat::trash::{Trash, TrashRetention};
/// use shadowcat::world_bundle::discard_import_staging;
///
/// // `no_run`: moves real files into a trash directory.
/// let trash = Trash::new(std::path::PathBuf::from("trash"), TrashRetention::Disabled);
/// discard_import_staging(
///     &trash,
///     &[std::path::PathBuf::from("assets/w/a.import-tmp")],
///     std::path::Path::new("assets/w"),
///     true,
/// );
/// ```
pub fn discard_import_staging(
    trash: &Trash,
    staged: &[std::path::PathBuf],
    world_asset_dir: &Path,
    created_asset_dir: bool,
) {
    for path in staged {
        if let Err(e) = trash.discard_sync(path) {
            tracing::warn!(error = %e, "a staged import file could not be moved to the trash");
        }
    }
    let now_empty = std::fs::read_dir(world_asset_dir)
        .map(|mut entries| entries.next().is_none())
        .unwrap_or(false);
    if created_asset_dir && now_empty {
        if let Err(e) = trash.discard_sync(world_asset_dir) {
            tracing::warn!(error = %e, "the import's asset folder could not be moved to the trash");
        }
    }
}

/// Extract `tar_path` (a bundle the caller has already staged to disk — see
/// `http::world_bundle::import_world`) into a `WorldImportData`.
/// `assets_dir` is the server's asset root (`Config::assets_path()`); each
/// `assets/<id>` entry is staged to
/// `assets_dir.join(<world_id>).join("<id>.<random>.import-tmp")` — the same
/// directory the finalized file will live in, so
/// `SqliteRepository::import_world`'s later rename is same-filesystem.
/// `manifest.json` MUST be the archive's first entry (the invariant
/// `write_bundle` establishes) — the asset extraction root cannot be
/// resolved before the manifest is read, so any entry preceding it is
/// `Malformed`. Refuses (before returning) on a `schema_version` mismatch or
/// a `rows/<table>.jsonl` line count that disagrees with the manifest's own
/// promise — a corrupt/truncated bundle is caught here, before
/// `SqliteRepository::import_world` ever opens a transaction. Staged files of a
/// rejected bundle move into `trash`.
///
/// # Examples
///
/// ```no_run
/// use shadowcat::world_bundle::read_bundle;
/// use shadowcat::trash::{Trash, TrashRetention};
///
/// // `tar_path` must already be staged to disk (see `http::world_bundle::import_world`),
/// // and `assets_dir` is the server's real asset root -- both are on-disk directory trees.
/// let data = read_bundle(
///     std::path::Path::new("upload.tar"),
///     std::path::Path::new("assets"),
///     &Trash::new(std::path::PathBuf::from("trash"), TrashRetention::Disabled),
/// )
/// .unwrap();
/// assert!(data.documents.is_empty());
/// ```
pub fn read_bundle(
    tar_path: &Path,
    assets_dir: &Path,
    trash: &Trash,
) -> Result<WorldImportData, WorldBundleError> {
    let file = std::fs::File::open(tar_path)?;
    let mut archive = tar::Archive::new(file);
    // The tar reader reports a file that is not a tar archive (bad header checksum, short read)
    // as an I/O error; that is the uploader's mistake, not a server fault.
    let not_an_archive =
        |_: std::io::Error| WorldBundleError::Malformed("the file is not a world archive".into());
    let mut entries = archive.entries().map_err(not_an_archive)?;

    let Some(first) = entries.next() else {
        return Err(WorldBundleError::Malformed("empty archive".into()));
    };
    let mut first = first.map_err(not_an_archive)?;
    let first_path = first
        .path()
        .map_err(damaged)?
        .to_string_lossy()
        .replace('\\', "/");
    if first_path != "manifest.json" {
        return Err(WorldBundleError::Malformed(
            "manifest.json must be the first archive entry".into(),
        ));
    }
    let mut manifest_bytes = Vec::new();
    first.read_to_end(&mut manifest_bytes).map_err(damaged)?;
    let manifest: BundleManifest = serde_json::from_slice(&manifest_bytes)?;
    if manifest.schema_version != BUNDLE_SCHEMA_VERSION {
        return Err(WorldBundleError::UnsupportedSchemaVersion(
            manifest.schema_version,
        ));
    }
    drop(first);

    let world_asset_dir = assets_dir.join(manifest.world_id.to_string());
    // A folder this call creates is trashed again when the read fails, but only while it is empty;
    // a folder that already exists stays, whether or not a live world owns it.
    let created_asset_dir = !world_asset_dir.exists();
    std::fs::create_dir_all(&world_asset_dir)?;

    let mut rows: HashMap<&'static str, Vec<u8>> = HashMap::new();
    let mut staged_assets: Vec<(uuid::Uuid, std::path::PathBuf)> = Vec::new();
    // Guards against two `assets/<id>` entries sharing an id: without this,
    // the second entry's staged file would silently overwrite the first in
    // `staged_assets` bookkeeping while its own file leaks as an orphan temp
    // file (never referenced by any `staged_assets` entry, so never cleaned
    // up on the success path either).
    let mut staged_ids: std::collections::HashSet<uuid::Uuid> = std::collections::HashSet::new();
    let mut staged_siblings: Vec<crate::data::world_bundle::StagedSibling> = Vec::new();
    // Every staged file created, including one whose copy failed part way.
    let mut staged_files: Vec<std::path::PathBuf> = Vec::new();
    let mut staged_sibling_keys: std::collections::HashSet<(uuid::Uuid, String)> =
        std::collections::HashSet::new();

    // Runs the per-entry loop behind ONE fallible closure so every early
    // return inside it — not just the duplicate-asset-id rejection, but also
    // a malformed tar entry, a non-UUID asset name, an unrecognized
    // `rows/*.jsonl` path, or any I/O error from `entry?`/`read_to_end`/
    // `stage_entry` copy — reaches the SAME cleanup below. A rejected/failed
    // import must leave no orphan temp files behind, regardless of which
    // check inside the loop is what actually failed.
    let loop_result: Result<(), WorldBundleError> = (|| {
        for entry in entries {
            let mut entry = entry.map_err(damaged)?;
            let path = entry
                .path()
                .map_err(damaged)?
                .to_string_lossy()
                .replace('\\', "/");
            if let Some(name) = path.strip_prefix("assets/") {
                // `<uuid>` is the canonical; `<uuid><suffix>` (suffix from
                // `SIBLING_SUFFIXES`) is a sibling. A uuid contains no `.`,
                // so the first dot splits the two.
                let (id_str, suffix) = match name.split_once('.') {
                    Some((id_str, rest)) => (id_str, Some(format!(".{rest}"))),
                    None => (name, None),
                };
                let id = uuid::Uuid::parse_str(id_str).map_err(|_| {
                    WorldBundleError::Malformed(format!("non-UUID asset entry name: {name}"))
                })?;
                if let Some(suffix) = suffix {
                    if !crate::data::asset::process::SIBLING_SUFFIXES.contains(&suffix.as_str()) {
                        return Err(WorldBundleError::Malformed(format!(
                            "unknown asset sibling suffix: {name}"
                        )));
                    }
                    if !staged_sibling_keys.insert((id, suffix.clone())) {
                        return Err(WorldBundleError::Malformed(format!(
                            "duplicate asset sibling entry in bundle: {name}"
                        )));
                    }
                    let staged = world_asset_dir
                        .join(format!("{id}{suffix}.{}.import-tmp", uuid::Uuid::new_v4()));
                    stage_entry(&mut entry, &staged, &mut staged_files)?;
                    staged_siblings.push(crate::data::world_bundle::StagedSibling {
                        asset_id: id,
                        suffix,
                        staged,
                    });
                    continue;
                }
                if !staged_ids.insert(id) {
                    return Err(WorldBundleError::Malformed(format!(
                        "duplicate asset entry in bundle: {id}"
                    )));
                }
                let staged =
                    world_asset_dir.join(format!("{id}.{}.import-tmp", uuid::Uuid::new_v4()));
                stage_entry(&mut entry, &staged, &mut staged_files)?;
                staged_assets.push((id, staged));
                continue;
            }
            let table = match path.as_str() {
                "rows/documents.jsonl" => "documents",
                "rows/world_events.jsonl" => "world_events",
                "rows/world_members.jsonl" => "world_members",
                "rows/world_invites.jsonl" => "world_invites",
                "rows/assets.jsonl" => "assets",
                "rows/explored_fog.jsonl" => "explored_fog",
                "rows/settings.jsonl" => "settings",
                other => {
                    return Err(WorldBundleError::Malformed(format!(
                        "unrecognized bundle entry: {other}"
                    )))
                }
            };
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes).map_err(damaged)?;
            rows.insert(table, bytes);
        }
        Ok(())
    })();
    // Every failure from here to the end of the function leaves no staged file behind.
    let discard_staged = |trash: &Trash| {
        discard_import_staging(trash, &staged_files, &world_asset_dir, created_asset_dir);
    };
    if let Err(e) = loop_result {
        discard_staged(trash);
        return Err(e);
    }

    fn from_jsonl<T: serde::de::DeserializeOwned>(
        bytes: &[u8],
    ) -> Result<Vec<T>, WorldBundleError> {
        bytes
            .split(|&b| b == b'\n')
            .filter(|line| !line.is_empty())
            .map(|line| serde_json::from_slice(line).map_err(WorldBundleError::from))
            .collect()
    }

    fn take<'a>(
        rows: &'a HashMap<&'static str, Vec<u8>>,
        table: &'static str,
    ) -> Result<&'a [u8], WorldBundleError> {
        rows.get(table)
            .map(Vec::as_slice)
            .ok_or_else(|| WorldBundleError::Malformed(format!("missing rows/{table}.jsonl")))
    }

    let parsed = (|| -> Result<WorldImportData, WorldBundleError> {
        let documents: Vec<ExportedDocumentRow> = from_jsonl(take(&rows, "documents")?)?;
        let events: Vec<ExportedEventRow> = from_jsonl(take(&rows, "world_events")?)?;
        let members: Vec<ExportedMemberRow> = from_jsonl(take(&rows, "world_members")?)?;
        let invites: Vec<ExportedInviteRow> = from_jsonl(take(&rows, "world_invites")?)?;
        let assets: Vec<ExportedAssetRow> = from_jsonl(take(&rows, "assets")?)?;
        let fog: Vec<ExportedFogRow> = from_jsonl(take(&rows, "explored_fog")?)?;
        let settings: Vec<ExportedSettingRow> = from_jsonl(take(&rows, "settings")?)?;

        for (table, actual) in [
            ("documents", documents.len()),
            ("world_events", events.len()),
            ("world_members", members.len()),
            ("world_invites", invites.len()),
            ("assets", assets.len()),
            ("explored_fog", fog.len()),
            ("settings", settings.len()),
        ] {
            let expected = *manifest.row_counts.get(table).ok_or_else(|| {
                WorldBundleError::Malformed(format!("manifest missing row_counts['{table}']"))
            })?;
            if expected != actual {
                return Err(WorldBundleError::RowCountMismatch {
                    table: table.to_string(),
                    expected,
                    actual,
                });
            }
        }

        Ok(WorldImportData {
            manifest,
            documents,
            events,
            members,
            invites,
            assets,
            fog,
            settings,
            staged_assets: Vec::new(),
            staged_siblings: Vec::new(),
            created_asset_dir: false,
        })
    })();
    match parsed {
        Ok(mut data) => {
            data.created_asset_dir = created_asset_dir;
            data.staged_assets = staged_assets;
            data.staged_siblings = staged_siblings;
            Ok(data)
        }
        Err(e) => {
            discard_staged(trash);
            Err(e)
        }
    }
}

#[cfg(test)]
mod tests;
