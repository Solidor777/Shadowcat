//! This module checks every asset file of an imported bundle before the import stores any of it.
//!
//! A bundle is untrusted input: the type, size and sound length its rows claim are not believed,
//! and each is replaced by what the check finds. Each file goes through `process_staged`, the
//! check every upload of that type gets, on a scratch copy so the staged bytes stay as they
//! arrived. An asset any of whose files fails is left out of the import, with a name and a reason
//! for the GM.

use std::io::Read;
use std::path::Path;

use crate::data::asset::process::audio::AudioContainers;
use crate::data::asset::process::{process_staged, sibling_paths, with_suffix};
use crate::data::asset::AssetError;
use crate::data::world_bundle::{ExportedAssetRow, LeftOutAsset, WorldImportData};
use crate::http::assets::{detect_audio_type, detect_image_type, label_content_type};
use crate::trash::Trash;

/// Bytes read from the start of a file for the type sniff; `detect_image_type` and
/// `detect_audio_type` look at no more than this.
const SNIFF_BYTES: u64 = 12;

/// File-name suffix of the scratch copy a check runs on. It is none of `SIBLING_SUFFIXES`, so the
/// scratch copy's own derivatives never land on a bundle file.
const SCRATCH_SUFFIX: &str = ".vet-tmp";

/// Why a file that could not be read at all is left out.
const UNREADABLE: &str = "The file could not be read.";

/// Checks every asset of `data` and removes each one that fails, returning what was left out.
///
/// A removed asset loses its row, its staged canonical and its staged siblings (the files move
/// into `trash`). A kept asset's row takes the type and size found in its canonical file, and a
/// sound's length as the server measured it. BLOCKING (decoding is CPU-bound); the caller runs it
/// on the blocking pool.
///
/// An asset row with no staged canonical is kept as it is: `SqliteRepository::import_world`
/// refuses a bundle holding one.
pub(super) fn vet_bundle_assets(
    data: &mut WorldImportData,
    max_image_bytes: u64,
    trash: &Trash,
) -> Vec<LeftOutAsset> {
    let mut left_out = Vec::new();
    let mut kept = Vec::with_capacity(data.assets.len());
    for mut row in std::mem::take(&mut data.assets) {
        let Some(canonical) = data
            .staged_assets
            .iter()
            .find(|(id, _)| *id == row.id)
            .map(|(_, path)| path.clone())
        else {
            kept.push(row);
            continue;
        };
        let siblings: Vec<_> = data
            .staged_siblings
            .iter()
            .filter(|s| s.asset_id == row.id)
            .map(|s| s.staged.clone())
            .collect();
        match vet_asset(&mut row, &canonical, &siblings, max_image_bytes, trash) {
            Ok(()) => kept.push(row),
            Err(reason) => {
                tracing::info!(asset = %row.id, %reason, "a bundle asset was left out of the import");
                for path in std::iter::once(&canonical).chain(&siblings) {
                    if let Err(e) = trash.discard_sync(path) {
                        tracing::warn!(error = %e, "a left-out import file could not be moved to the trash");
                    }
                }
                data.staged_assets.retain(|(id, _)| *id != row.id);
                data.staged_siblings.retain(|s| s.asset_id != row.id);
                left_out.push(LeftOutAsset {
                    name: row.original_name.clone(),
                    reason,
                });
            }
        }
    }
    data.assets = kept;
    left_out
}

/// Checks one asset's files and, when they pass, sets the row's type, size and (for a sound) length
/// from its canonical. The `Err` is the reason for the GM.
fn vet_asset(
    row: &mut ExportedAssetRow,
    canonical: &Path,
    siblings: &[std::path::PathBuf],
    max_image_bytes: u64,
    trash: &Trash,
) -> Result<(), String> {
    let (found_type, size, measured_ms) =
        check_file(canonical, Some(&row.content_type), max_image_bytes, trash)?;
    // The server moves a playing track on once its stored length has passed, so the stored length
    // is the one the check measured. `process_staged` refuses a sound whose length it cannot read.
    if found_type.starts_with("audio/") {
        row.meta.duration_ms = measured_ms;
    }
    for sibling in siblings {
        check_file(sibling, None, max_image_bytes, trash)
            .map_err(|reason| format!("A file stored with it was refused. {reason}"))?;
    }
    row.content_type = found_type;
    row.byte_size = size;
    Ok(())
}

/// Runs the upload check on a scratch copy of `path` and returns the type the bytes prove, the
/// size of the file and the length the check measured (a sound only). `declared` is the type the
/// bundle claims, used only as a label where the bytes have no signature of their own. An image
/// larger than `max_image_bytes` fails the check. The scratch
/// copy and everything the check wrote beside it move into `trash`.
fn check_file(
    path: &Path,
    declared: Option<&str>,
    max_image_bytes: u64,
    trash: &Trash,
) -> Result<(String, i64, Option<i64>), String> {
    let unreadable = |e: std::io::Error| {
        tracing::warn!(error = %e, path = %path.display(), "a bundle file could not be read for its check");
        UNREADABLE.to_string()
    };
    let size = std::fs::metadata(path).map_err(unreadable)?.len() as i64;
    let mut head = Vec::new();
    std::fs::File::open(path)
        .and_then(|f| f.take(SNIFF_BYTES).read_to_end(&mut head))
        .map_err(unreadable)?;
    let label = label_content_type(detect_image_type(&head), detect_audio_type(&head), declared);
    let scratch = with_suffix(path, SCRATCH_SUFFIX);
    std::fs::copy(path, &scratch).map_err(unreadable)?;
    let outcome = process_staged(
        &scratch,
        &label,
        size,
        false,
        AudioContainers::default(),
        max_image_bytes,
        trash,
    );
    for leftover in std::iter::once(scratch.clone()).chain(sibling_paths(&scratch)) {
        if leftover.exists() {
            if let Err(e) = trash.discard_sync(&leftover) {
                tracing::warn!(error = %e, "a scratch file of an import check could not be moved to the trash");
            }
        }
    }
    match outcome {
        // `original_content_type` is the type `identify` proved, for a converted file and a
        // pass-through alike.
        Ok(processed) => Ok((
            processed.meta.original_content_type,
            size,
            processed.meta.duration_ms,
        )),
        Err(AssetError::Rejected(reason)) => Err(reason),
        Err(e) => {
            tracing::warn!(error = %e, path = %path.display(), "a bundle file's check failed");
            Err(UNREADABLE.into())
        }
    }
}

#[cfg(test)]
mod tests;
