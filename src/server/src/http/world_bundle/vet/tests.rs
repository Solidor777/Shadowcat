use super::*;
use crate::data::asset::AssetMeta;
use crate::data::world_bundle::{BundleManifest, StagedSibling};
use crate::trash::TrashRetention;
use uuid::Uuid;

/// A trash that removes outright: these tests never inspect trashed files.
fn trash(dir: &Path) -> Trash {
    Trash::new(dir.join("trash"), TrashRetention::Disabled)
}

/// A real PNG file's bytes (an image written by the same encoder an ordinary tool uses).
fn png_bytes() -> Vec<u8> {
    let image = image::RgbaImage::from_pixel(4, 4, image::Rgba([10, 20, 30, 255]));
    let mut out = Vec::new();
    image
        .write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Png)
        .unwrap();
    out
}

/// A real half-second mono 8 kHz PCM WAV file's bytes.
fn wav_bytes() -> Vec<u8> {
    let data_len = 8_000u32;
    let mut wav = Vec::new();
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_len).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&8_000u32.to_le_bytes());
    wav.extend_from_slice(&16_000u32.to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_len.to_le_bytes());
    wav.extend_from_slice(&vec![0u8; data_len as usize]);
    wav
}

/// A real PCM WAV file's bytes that holds no sample, so it has no length.
fn silent_wav() -> Vec<u8> {
    let mut wav = wav_bytes();
    wav.truncate(44);
    wav[4..8].copy_from_slice(&36u32.to_le_bytes());
    wav[40..44].copy_from_slice(&0u32.to_le_bytes());
    wav
}

/// A bundle asset row claiming `content_type`, `byte_size` and `duration_ms`.
fn row(
    name: &str,
    content_type: &str,
    byte_size: i64,
    duration_ms: Option<i64>,
) -> ExportedAssetRow {
    ExportedAssetRow {
        id: Uuid::new_v4(),
        original_name: name.into(),
        content_type: content_type.into(),
        byte_size,
        created_by_username: None,
        modified_at: 0,
        version: 1,
        folder_id: None,
        tags: Vec::new(),
        derived_tags: Vec::new(),
        meta: AssetMeta {
            duration_ms,
            ..AssetMeta::unprocessed(content_type, byte_size)
        },
    }
}

/// Import data holding `rows`, each with the staged canonical bytes written under `dir`.
fn data_with(dir: &Path, rows: Vec<(ExportedAssetRow, Vec<u8>)>) -> WorldImportData {
    let mut data = WorldImportData {
        manifest: BundleManifest {
            schema_version: 1,
            world_id: Uuid::new_v4(),
            world_name: "W".into(),
            world_seq: 0,
            world_created_at: 0,
            world_updated_at: 0,
            exported_at_unix_ms: 0,
            row_counts: Default::default(),
        },
        documents: Vec::new(),
        events: Vec::new(),
        members: Vec::new(),
        invites: Vec::new(),
        assets: Vec::new(),
        fog: Vec::new(),
        settings: Vec::new(),
        staged_assets: Vec::new(),
        staged_siblings: Vec::new(),
        created_asset_dir: false,
    };
    for (row, bytes) in rows {
        let staged = dir.join(format!("{}.import-tmp", row.id));
        std::fs::write(&staged, bytes).unwrap();
        data.staged_assets.push((row.id, staged));
        data.assets.push(row);
    }
    data
}

#[test]
fn a_file_is_stored_with_the_type_and_size_the_server_finds_not_the_ones_the_bundle_claims() {
    let dir = tempfile::tempdir().unwrap();
    let wav = wav_bytes();
    let png = png_bytes();
    let mut data = data_with(
        dir.path(),
        vec![
            (row("tavern.wav", "image/jpeg", 1, Some(500)), wav.clone()),
            (row("map.png", "audio/ogg", 9_999_999, None), png.clone()),
        ],
    );

    let left_out = vet_bundle_assets(
        &mut data,
        crate::config::DEFAULT_IMAGE_MAX_BYTES,
        &trash(dir.path()),
    );

    assert!(left_out.is_empty(), "{left_out:?}");
    assert_eq!(data.assets.len(), 2);
    assert_eq!(data.assets[0].content_type, "audio/wav");
    assert_eq!(data.assets[0].byte_size, wav.len() as i64);
    assert_eq!(data.assets[1].content_type, "image/png");
    assert_eq!(data.assets[1].byte_size, png.len() as i64);
}

#[test]
fn a_sound_is_stored_with_the_length_the_server_measures_not_the_one_the_bundle_claims() {
    let dir = tempfile::tempdir().unwrap();
    let mut data = data_with(
        dir.path(),
        vec![(row("tavern.wav", "audio/wav", 1, Some(99_999)), wav_bytes())],
    );

    let left_out = vet_bundle_assets(
        &mut data,
        crate::config::DEFAULT_IMAGE_MAX_BYTES,
        &trash(dir.path()),
    );

    assert!(left_out.is_empty(), "{left_out:?}");
    let stored = data.assets[0].meta.duration_ms.unwrap();
    assert!((450..=550).contains(&stored), "stored length {stored} ms");
}

#[test]
fn a_damaged_file_is_left_out_with_its_files_and_the_rest_stays() {
    let dir = tempfile::tempdir().unwrap();
    let mut data = data_with(
        dir.path(),
        vec![
            (
                row("broken.png", "image/png", 40, None),
                b"\x89PNG\r\n\x1a\nnot really a picture".to_vec(),
            ),
            (row("map.png", "image/png", 1, None), png_bytes()),
        ],
    );
    let broken = data.staged_assets[0].clone();

    let left_out = vet_bundle_assets(
        &mut data,
        crate::config::DEFAULT_IMAGE_MAX_BYTES,
        &trash(dir.path()),
    );

    assert_eq!(left_out.len(), 1);
    assert_eq!(left_out[0].name, "broken.png");
    assert!(!left_out[0].reason.is_empty());
    assert_eq!(data.assets.len(), 1);
    assert_eq!(data.assets[0].original_name, "map.png");
    assert_eq!(data.staged_assets.len(), 1);
    assert!(
        !broken.1.exists(),
        "the staged file of a left-out asset is gone"
    );
}

#[test]
fn a_sound_whose_row_claims_no_length_or_zero_is_stored_with_the_measured_length() {
    let dir = tempfile::tempdir().unwrap();
    let mut data = data_with(
        dir.path(),
        vec![
            (row("none.wav", "audio/wav", 1, None), wav_bytes()),
            (row("zero.wav", "audio/wav", 1, Some(0)), wav_bytes()),
        ],
    );

    let left_out = vet_bundle_assets(
        &mut data,
        crate::config::DEFAULT_IMAGE_MAX_BYTES,
        &trash(dir.path()),
    );

    assert!(left_out.is_empty(), "{left_out:?}");
    for asset in &data.assets {
        let stored = asset.meta.duration_ms.unwrap();
        assert!((450..=550).contains(&stored), "stored length {stored} ms");
    }
}

#[test]
fn a_sound_with_no_samples_is_left_out_with_the_reason_the_check_gives() {
    let dir = tempfile::tempdir().unwrap();
    let mut data = data_with(
        dir.path(),
        vec![(row("empty.wav", "audio/wav", 1, Some(500)), silent_wav())],
    );

    let left_out = vet_bundle_assets(
        &mut data,
        crate::config::DEFAULT_IMAGE_MAX_BYTES,
        &trash(dir.path()),
    );

    assert_eq!(left_out.len(), 1, "{left_out:?}");
    assert_eq!(
        left_out[0].reason,
        "This audio file is damaged or in a format that cannot be read."
    );
    assert!(data.assets.is_empty());
}

#[test]
fn an_asset_with_a_damaged_companion_file_is_left_out() {
    let dir = tempfile::tempdir().unwrap();
    let mut data = data_with(
        dir.path(),
        vec![(row("map.png", "image/png", 1, None), png_bytes())],
    );
    let id = data.assets[0].id;
    let thumb = dir.path().join(format!("{id}.thumb.import-tmp"));
    std::fs::write(&thumb, b"RIFF\x04\x00\x00\x00WEBPnot really a picture").unwrap();
    data.staged_siblings.push(StagedSibling {
        asset_id: id,
        suffix: ".thumb.webp".into(),
        staged: thumb.clone(),
    });

    let left_out = vet_bundle_assets(
        &mut data,
        crate::config::DEFAULT_IMAGE_MAX_BYTES,
        &trash(dir.path()),
    );

    assert_eq!(left_out.len(), 1);
    assert!(left_out[0]
        .reason
        .starts_with("A file stored with it was refused."));
    assert!(data.assets.is_empty());
    assert!(data.staged_siblings.is_empty());
    assert!(!thumb.exists());
}

#[test]
fn an_image_over_the_size_limit_is_left_out_and_a_small_one_stays() {
    let dir = tempfile::tempdir().unwrap();
    let png = png_bytes();
    let mut data = data_with(
        dir.path(),
        vec![
            (
                row("big.png", "image/png", png.len() as i64, None),
                png.clone(),
            ),
            (row("tavern.wav", "audio/wav", 1, None), wav_bytes()),
        ],
    );

    let left_out = vet_bundle_assets(&mut data, png.len() as u64 - 1, &trash(dir.path()));

    assert_eq!(left_out.len(), 1, "{left_out:?}");
    assert_eq!(left_out[0].name, "big.png");
    assert_eq!(data.assets.len(), 1);
    assert_eq!(data.assets[0].content_type, "audio/wav");
}
