use super::*;
use crate::data::document::{Document, Scope};
use crate::data::world_bundle::WorldExportData;
use uuid::Uuid;

fn minimal_document() -> Document {
    Document {
        id: crate::test_ids::test_uuid(1),
        scope: Scope::World {
            world_id: crate::test_ids::test_uuid(9),
        },
        doc_type: "actor".into(),
        schema_version: 1,
        name: None,
        source: None,
        base: None,
        owner: None,
        permissions: Default::default(),
        embedded: Default::default(),
        parent_id: None,
        engine: crate::data::document::tests::default_test_engine("actor"),
        system: serde_json::json!({}),
        created_at: 0,
        updated_at: 0,
    }
}

fn sample_data(world: Uuid) -> WorldExportData {
    use crate::data::world_bundle::{BundleManifest, ExportedDocumentRow, BUNDLE_SCHEMA_VERSION};
    let mut row_counts = std::collections::BTreeMap::new();
    row_counts.insert("documents".to_string(), 1);
    row_counts.insert("world_events".to_string(), 0);
    row_counts.insert("world_members".to_string(), 0);
    row_counts.insert("world_invites".to_string(), 0);
    row_counts.insert("assets".to_string(), 0);
    row_counts.insert("explored_fog".to_string(), 0);
    row_counts.insert("settings".to_string(), 0);
    WorldExportData {
        manifest: BundleManifest {
            schema_version: BUNDLE_SCHEMA_VERSION,
            world_id: world,
            world_name: "W".to_string(),
            world_seq: 5,
            world_created_at: 10,
            world_updated_at: 20,
            exported_at_unix_ms: 30,
            row_counts,
        },
        documents: vec![ExportedDocumentRow {
            document: minimal_document(),
            owner_username: None,
            seq: 1,
            created_seq: 1,
        }],
        events: vec![],
        members: vec![],
        invites: vec![],
        assets: vec![],
        fog: vec![],
        settings: vec![],
    }
}

#[test]
fn write_bundle_with_no_assets_produces_a_readable_manifest_entry() {
    let tmp = tempfile::tempdir().unwrap();
    let world = crate::test_ids::test_uuid(42);
    let data = sample_data(world);

    let bytes = write_bundle(&data, tmp.path(), Vec::new()).unwrap();
    let mut archive = tar::Archive::new(bytes.as_slice());
    let mut entries = archive.entries().unwrap();
    let mut first = entries.next().unwrap().unwrap();
    assert_eq!(first.path().unwrap().to_string_lossy(), "manifest.json");
    let mut buf = Vec::new();
    std::io::Read::read_to_end(&mut first, &mut buf).unwrap();
    let manifest: crate::data::world_bundle::BundleManifest = serde_json::from_slice(&buf).unwrap();
    assert_eq!(manifest.world_id, world);
    assert_eq!(manifest.world_seq, 5);
}

#[test]
fn write_bundle_streams_asset_bytes_from_disk() {
    let tmp = tempfile::tempdir().unwrap();
    let world = crate::test_ids::test_uuid(7);
    let asset_id = crate::test_ids::test_uuid(100);
    let asset_dir = tmp.path().join(world.to_string());
    std::fs::create_dir_all(&asset_dir).unwrap();
    std::fs::write(asset_dir.join(asset_id.to_string()), b"PNGDATA").unwrap();

    let mut data = sample_data(world);
    data.assets
        .push(crate::data::world_bundle::ExportedAssetRow {
            id: asset_id,
            original_name: "token.png".to_string(),
            content_type: "image/png".to_string(),
            byte_size: 7,
            created_by_username: None,
            modified_at: 0,
            version: 1,
            folder_id: None,
            tags: vec![],
            derived_tags: vec![],
            meta: crate::data::asset::AssetMeta::unprocessed("image/png", 7),
        });
    data.manifest.row_counts.insert("assets".to_string(), 1);

    let bytes = write_bundle(&data, tmp.path(), Vec::new()).unwrap();
    let mut archive = tar::Archive::new(bytes.as_slice());
    let found = archive
        .entries()
        .unwrap()
        .map(|e| e.unwrap())
        .any(|e| e.path().unwrap().to_string_lossy() == format!("assets/{asset_id}"));
    assert!(found);
}

#[test]
fn write_bundle_missing_asset_file_errors() {
    let tmp = tempfile::tempdir().unwrap();
    let world = crate::test_ids::test_uuid(8);
    let mut data = sample_data(world);
    data.assets
        .push(crate::data::world_bundle::ExportedAssetRow {
            id: crate::test_ids::test_uuid(200),
            original_name: "missing.png".to_string(),
            content_type: "image/png".to_string(),
            byte_size: 1,
            created_by_username: None,
            modified_at: 0,
            version: 1,
            folder_id: None,
            tags: vec![],
            derived_tags: vec![],
            meta: crate::data::asset::AssetMeta::unprocessed("image/png", 7),
        });
    let err = write_bundle(&data, tmp.path(), Vec::new()).unwrap_err();
    assert!(matches!(err, WorldBundleError::Io(_)));
}

#[test]
fn read_bundle_round_trips_write_bundle_output() {
    let export_tmp = tempfile::tempdir().unwrap();
    let world = crate::test_ids::test_uuid(55);
    let asset_id = crate::test_ids::test_uuid(555);
    let asset_dir = export_tmp.path().join(world.to_string());
    std::fs::create_dir_all(&asset_dir).unwrap();
    std::fs::write(asset_dir.join(asset_id.to_string()), b"BYTES").unwrap();

    let mut data = sample_data(world);
    data.assets
        .push(crate::data::world_bundle::ExportedAssetRow {
            id: asset_id,
            original_name: "a.png".to_string(),
            content_type: "image/png".to_string(),
            byte_size: 5,
            created_by_username: None,
            modified_at: 0,
            version: 1,
            folder_id: None,
            tags: vec![],
            derived_tags: vec![],
            meta: crate::data::asset::AssetMeta::unprocessed("image/png", 7),
        });
    data.manifest.row_counts.insert("assets".to_string(), 1);

    let bytes = write_bundle(&data, export_tmp.path(), Vec::new()).unwrap();
    let tar_path = export_tmp.path().join("bundle.tar");
    std::fs::write(&tar_path, &bytes).unwrap();

    let import_tmp = tempfile::tempdir().unwrap();
    let imported = read_bundle(&tar_path, import_tmp.path(), &test_trash()).unwrap();

    assert_eq!(imported.manifest.world_id, world);
    assert_eq!(imported.documents.len(), 1);
    assert_eq!(imported.staged_assets.len(), 1);
    let (staged_id, staged_path) = &imported.staged_assets[0];
    assert_eq!(*staged_id, asset_id);
    assert_eq!(std::fs::read(staged_path).unwrap(), b"BYTES");
    // Staged file lives beside where the final `<id>` path will live.
    assert_eq!(
        staged_path.parent().unwrap(),
        import_tmp.path().join(world.to_string())
    );
}

#[test]
fn read_bundle_rejects_row_count_mismatch() {
    let tmp = tempfile::tempdir().unwrap();
    let world = crate::test_ids::test_uuid(66);
    let mut data = sample_data(world);
    // Lie about the document count the manifest promises.
    data.manifest.row_counts.insert("documents".to_string(), 2);

    let bytes = write_bundle(&data, tmp.path(), Vec::new()).unwrap();
    let tar_path = tmp.path().join("bad.tar");
    std::fs::write(&tar_path, &bytes).unwrap();

    let import_tmp = tempfile::tempdir().unwrap();
    let err = read_bundle(&tar_path, import_tmp.path(), &test_trash()).unwrap_err();
    assert!(matches!(
        err,
        WorldBundleError::RowCountMismatch {
            table,
            expected: 2,
            actual: 1
        } if table == "documents"
    ));
}

#[test]
fn read_bundle_rejects_unsupported_schema_version() {
    let tmp = tempfile::tempdir().unwrap();
    let world = crate::test_ids::test_uuid(77);
    let mut data = sample_data(world);
    data.manifest.schema_version = BUNDLE_SCHEMA_VERSION + 1;

    let bytes = write_bundle(&data, tmp.path(), Vec::new()).unwrap();
    let tar_path = tmp.path().join("future.tar");
    std::fs::write(&tar_path, &bytes).unwrap();

    let import_tmp = tempfile::tempdir().unwrap();
    let err = read_bundle(&tar_path, import_tmp.path(), &test_trash()).unwrap_err();
    assert!(matches!(
        err,
        WorldBundleError::UnsupportedSchemaVersion(v) if v == BUNDLE_SCHEMA_VERSION + 1
    ));
}

#[test]
fn read_bundle_rejects_archive_not_starting_with_manifest() {
    let tmp = tempfile::tempdir().unwrap();
    let mut builder = tar::Builder::new(Vec::new());
    let mut header = tar::Header::new_gnu();
    header.set_size(3);
    header.set_mode(0o644);
    header.set_cksum();
    builder
        .append_data(&mut header, "rows/documents.jsonl", &b"{}\n"[..])
        .unwrap();
    let bytes = builder.into_inner().unwrap();
    let tar_path = tmp.path().join("wrong_order.tar");
    std::fs::write(&tar_path, &bytes).unwrap();

    let import_tmp = tempfile::tempdir().unwrap();
    let err = read_bundle(&tar_path, import_tmp.path(), &test_trash()).unwrap_err();
    assert!(matches!(err, WorldBundleError::Malformed(_)));
}

#[test]
fn read_bundle_rejects_duplicate_asset_entry_and_cleans_up_staged_files() {
    let tmp = tempfile::tempdir().unwrap();
    let world = crate::test_ids::test_uuid(88);
    let asset_id = crate::test_ids::test_uuid(888);

    let mut row_counts = std::collections::BTreeMap::new();
    for table in [
        "documents",
        "world_events",
        "world_members",
        "world_invites",
        "explored_fog",
        "settings",
    ] {
        row_counts.insert(table.to_string(), 0);
    }
    row_counts.insert("assets".to_string(), 1);
    let manifest = crate::data::world_bundle::BundleManifest {
        schema_version: BUNDLE_SCHEMA_VERSION,
        world_id: world,
        world_name: "Dup".to_string(),
        world_seq: 0,
        world_created_at: 0,
        world_updated_at: 0,
        exported_at_unix_ms: 0,
        row_counts,
    };

    let mut builder = tar::Builder::new(Vec::new());
    append_bytes(
        &mut builder,
        "manifest.json",
        &serde_json::to_vec(&manifest).unwrap(),
    )
    .unwrap();
    for table in [
        "documents",
        "world_events",
        "world_members",
        "world_invites",
        "assets",
        "explored_fog",
        "settings",
    ] {
        append_bytes(&mut builder, &format!("rows/{table}.jsonl"), b"").unwrap();
    }
    // Two entries sharing the same asset id.
    append_bytes(&mut builder, &format!("assets/{asset_id}"), b"FIRST").unwrap();
    append_bytes(&mut builder, &format!("assets/{asset_id}"), b"SECOND").unwrap();
    let bytes = builder.into_inner().unwrap();
    let tar_path = tmp.path().join("dup.tar");
    std::fs::write(&tar_path, &bytes).unwrap();

    let import_tmp = tempfile::tempdir().unwrap();
    let err = read_bundle(&tar_path, import_tmp.path(), &test_trash()).unwrap_err();
    assert!(
        matches!(&err, WorldBundleError::Malformed(m) if m.contains("duplicate asset entry")),
        "unexpected error: {err:?}"
    );

    // The first entry's staged file must be cleaned up, not orphaned, and the folder this read
    // created for a world that does not exist goes with it.
    let world_asset_dir = import_tmp.path().join(world.to_string());
    assert!(
        !world_asset_dir.exists(),
        "duplicate-id rejection must remove any already-staged file and the folder it made"
    );
}

/// A rejected bundle's already staged canonical and sibling files land in the trash. Replacing the
/// discards with outright removals leaves the trash empty; dropping the canonical loop leaves the
/// canonical's staged file in the asset directory; dropping the sibling loop leaves the sibling's.
#[test]
fn read_bundle_trashes_the_staged_files_of_a_rejected_bundle() {
    let tmp = tempfile::tempdir().unwrap();
    let world = crate::test_ids::test_uuid(89);
    let asset_id = crate::test_ids::test_uuid(889);

    let mut row_counts = std::collections::BTreeMap::new();
    for table in [
        "documents",
        "world_events",
        "world_members",
        "world_invites",
        "explored_fog",
        "settings",
    ] {
        row_counts.insert(table.to_string(), 0);
    }
    row_counts.insert("assets".to_string(), 1);
    let manifest = crate::data::world_bundle::BundleManifest {
        schema_version: BUNDLE_SCHEMA_VERSION,
        world_id: world,
        world_name: "Rejected".to_string(),
        world_seq: 0,
        world_created_at: 0,
        world_updated_at: 0,
        exported_at_unix_ms: 0,
        row_counts,
    };

    let mut builder = tar::Builder::new(Vec::new());
    append_bytes(
        &mut builder,
        "manifest.json",
        &serde_json::to_vec(&manifest).unwrap(),
    )
    .unwrap();
    for table in [
        "documents",
        "world_events",
        "world_members",
        "world_invites",
        "assets",
        "explored_fog",
        "settings",
    ] {
        append_bytes(&mut builder, &format!("rows/{table}.jsonl"), b"").unwrap();
    }
    // A canonical and a sibling are staged before the repeated canonical rejects the bundle.
    append_bytes(&mut builder, &format!("assets/{asset_id}"), b"FIRST").unwrap();
    append_bytes(
        &mut builder,
        &format!("assets/{asset_id}.thumb.webp"),
        b"THUMB",
    )
    .unwrap();
    append_bytes(&mut builder, &format!("assets/{asset_id}"), b"SECOND").unwrap();
    let tar_path = tmp.path().join("rejected.tar");
    std::fs::write(&tar_path, builder.into_inner().unwrap()).unwrap();

    let import_tmp = tempfile::tempdir().unwrap();
    let trash_dir = tempfile::tempdir().unwrap();
    let trash = crate::trash::Trash::new(
        trash_dir.path().join("trash"),
        crate::trash::TrashRetention::default(),
    );
    let err = read_bundle(&tar_path, import_tmp.path(), &trash).unwrap_err();
    assert!(matches!(err, WorldBundleError::Malformed(_)), "{err:?}");

    let world_asset_dir = import_tmp.path().join(world.to_string());
    assert!(
        !world_asset_dir.exists(),
        "the folder this read made is gone"
    );
    let mut trashed: Vec<String> = trash
        .list()
        .unwrap()
        .iter()
        .map(|e| {
            e.manifest
                .original_path
                .file_name()
                .unwrap()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    trashed.sort();
    assert_eq!(trashed.len(), 3, "{trashed:?}");
    assert!(
        trashed.contains(&world.to_string()),
        "the folder this read made is trashed with its files: {trashed:?}"
    );
    assert!(
        trashed
            .iter()
            .any(|n| n.starts_with(&format!("{asset_id}.")) && !n.contains(".thumb.webp")),
        "the canonical's staged file is trashed: {trashed:?}"
    );
    assert!(
        trashed.iter().any(|n| n.contains(".thumb.webp.")),
        "the sibling's staged file is trashed: {trashed:?}"
    );
}

#[test]
fn a_pre_pipeline_asset_row_deserializes_with_defaults() {
    // The row shape a bundle written before the pipeline carries: no folder,
    // tags, or metadata keys at all.
    let legacy = serde_json::json!({
        "id": crate::test_ids::test_uuid(100),
        "original_name": "token.png",
        "content_type": "image/png",
        "byte_size": 7,
        "created_by_username": null,
        "created_at": 0,
        "version": 1
    });
    let row: crate::data::world_bundle::ExportedAssetRow =
        serde_json::from_value(legacy).expect("legacy row must still import");
    assert_eq!(row.folder_id, None);
    assert!(row.tags.is_empty() && row.derived_tags.is_empty());
    assert_eq!(row.meta, crate::data::asset::AssetMeta::default());
    assert!(!row.meta.original_retained);
    // A row with only SOME metadata keys also fills the rest from defaults.
    let partial = serde_json::json!({
        "id": crate::test_ids::test_uuid(101),
        "original_name": "x.png",
        "content_type": "image/webp",
        "byte_size": 7,
        "created_by_username": null,
        "created_at": 0,
        "version": 1,
        "width": 4
    });
    let row: crate::data::world_bundle::ExportedAssetRow = serde_json::from_value(partial).unwrap();
    assert_eq!(row.meta.width, Some(4));
    assert_eq!(row.meta.original_content_type, "");
}

#[test]
fn bundle_round_trips_asset_siblings_and_rejects_an_unknown_suffix() {
    let tmp = tempfile::tempdir().unwrap();
    let world = crate::test_ids::test_uuid(7);
    let asset_id = crate::test_ids::test_uuid(100);
    let asset_dir = tmp.path().join(world.to_string());
    std::fs::create_dir_all(&asset_dir).unwrap();
    std::fs::write(asset_dir.join(asset_id.to_string()), b"WEBP").unwrap();
    std::fs::write(asset_dir.join(format!("{asset_id}.orig")), b"PNGORIG").unwrap();
    std::fs::write(asset_dir.join(format!("{asset_id}.thumb.webp")), b"THUMB").unwrap();
    // No preview on disk: only the siblings that exist travel.

    let mut data = sample_data(world);
    data.assets
        .push(crate::data::world_bundle::ExportedAssetRow {
            id: asset_id,
            original_name: "token.png".to_string(),
            content_type: "image/webp".to_string(),
            byte_size: 4,
            created_by_username: None,
            modified_at: 0,
            version: 1,
            folder_id: None,
            tags: vec!["hero".into()],
            derived_tags: vec!["image".into(), "webp".into()],
            meta: crate::data::asset::AssetMeta {
                original_retained: true,
                original_content_type: "image/png".into(),
                original_byte_size: 7,
                ..crate::data::asset::AssetMeta::default()
            },
        });
    data.manifest.row_counts.insert("assets".to_string(), 1);
    let bytes = write_bundle(&data, tmp.path(), Vec::new()).unwrap();

    let mut archive = tar::Archive::new(bytes.as_slice());
    let names: Vec<String> = archive
        .entries()
        .unwrap()
        .map(|e| e.unwrap().path().unwrap().to_string_lossy().to_string())
        .filter(|n| n.starts_with("assets/"))
        .collect();
    assert_eq!(
        names,
        vec![
            format!("assets/{asset_id}"),
            format!("assets/{asset_id}.orig"),
            format!("assets/{asset_id}.thumb.webp"),
        ]
    );

    let tar_path = tmp.path().join("bundle.tar");
    std::fs::write(&tar_path, &bytes).unwrap();
    let import_root = tempfile::tempdir().unwrap();
    let imported = read_bundle(&tar_path, import_root.path(), &test_trash()).unwrap();
    assert_eq!(imported.staged_assets.len(), 1);
    assert_eq!(imported.assets[0].tags, vec!["hero".to_string()]);
    assert!(imported.assets[0].meta.original_retained);
    let mut siblings: Vec<(String, Vec<u8>)> = imported
        .staged_siblings
        .iter()
        .map(|s| (s.suffix.clone(), std::fs::read(&s.staged).unwrap()))
        .collect();
    siblings.sort();
    assert_eq!(
        siblings,
        vec![
            (".orig".to_string(), b"PNGORIG".to_vec()),
            (".thumb.webp".to_string(), b"THUMB".to_vec()),
        ]
    );
    assert!(imported
        .staged_siblings
        .iter()
        .all(|s| s.asset_id == asset_id));

    // An `assets/<id>.<anything else>` entry is malformed, and every staged
    // file is cleaned up on the way out.
    let mut builder = tar::Builder::new(Vec::new());
    let manifest = serde_json::to_vec(&data.manifest).unwrap();
    let mut header = tar::Header::new_gnu();
    header.set_size(manifest.len() as u64);
    header.set_mode(0o644);
    header.set_cksum();
    builder
        .append_data(&mut header, "manifest.json", manifest.as_slice())
        .unwrap();
    let mut header = tar::Header::new_gnu();
    header.set_size(3);
    header.set_mode(0o644);
    header.set_cksum();
    builder
        .append_data(&mut header, format!("assets/{asset_id}.exe"), &b"bad"[..])
        .unwrap();
    let bad = builder.into_inner().unwrap();
    let bad_path = tmp.path().join("bad.tar");
    std::fs::write(&bad_path, &bad).unwrap();
    let bad_root = tempfile::tempdir().unwrap();
    let err = read_bundle(&bad_path, bad_root.path(), &test_trash()).unwrap_err();
    assert!(
        matches!(err, WorldBundleError::Malformed(m) if m.contains("unknown asset sibling suffix"))
    );
    let leftovers = std::fs::read_dir(bad_root.path().join(world.to_string()))
        .map(|d| d.count())
        .unwrap_or(0);
    assert_eq!(leftovers, 0);
}

#[test]
fn a_pre_pooling_fog_row_deserializes_with_the_prior_semantics() {
    // The row shape a bundle written before per-level fog and pooling existed carries: no
    // `level_id`, no `pool` key at all — every such row is a real user's own ground-level
    // memory, so the defaults must reproduce EXACTLY that, not an approximation.
    let legacy = serde_json::json!({
        "scene_id": crate::test_ids::test_uuid(200),
        "username": "mock_player",
        "cells": [1, 0, 1]
    });
    let row: crate::data::world_bundle::ExportedFogRow =
        serde_json::from_value(legacy).expect("a pre-pooling bundle row must still import");
    assert_eq!(row.level_id, "", "absent level_id means the ground level");
    assert!(!row.pool, "absent pool means a real, resolved user");
    assert_eq!(row.username, Some("mock_player".to_string()));
}

/// A trash that removes outright: these tests never inspect trashed files.
fn test_trash() -> crate::trash::Trash {
    crate::trash::Trash::new(
        std::env::temp_dir().join("shadowcat-test-trash"),
        crate::trash::TrashRetention::Disabled,
    )
}

/// A bundle cut short part way through an asset leaves nothing behind in a world folder that
/// already existed: no partly written staged file, and a file another user put there stays.
#[test]
fn read_bundle_of_a_cut_short_bundle_leaves_only_the_files_that_were_there() {
    let tmp = tempfile::tempdir().unwrap();
    let world = crate::test_ids::test_uuid(91);
    let asset_id = crate::test_ids::test_uuid(891);
    let mut row_counts = std::collections::BTreeMap::new();
    row_counts.insert("documents".to_string(), 0);
    let manifest = crate::data::world_bundle::BundleManifest {
        schema_version: BUNDLE_SCHEMA_VERSION,
        world_id: world,
        world_name: "Cut".to_string(),
        world_seq: 0,
        world_created_at: 0,
        world_updated_at: 0,
        exported_at_unix_ms: 0,
        row_counts,
    };
    let mut builder = tar::Builder::new(Vec::new());
    append_bytes(
        &mut builder,
        "manifest.json",
        &serde_json::to_vec(&manifest).unwrap(),
    )
    .unwrap();
    append_bytes(&mut builder, &format!("assets/{asset_id}"), &[7u8; 2000]).unwrap();
    let mut bytes = builder.into_inner().unwrap();
    // The manifest entry takes 1024 bytes; the cut lands inside the asset body.
    bytes.truncate(1024 + 512 + 100);
    let tar_path = tmp.path().join("cut.tar");
    std::fs::write(&tar_path, bytes).unwrap();

    let assets = tempfile::tempdir().unwrap();
    let world_dir = assets.path().join(world.to_string());
    std::fs::create_dir_all(&world_dir).unwrap();
    std::fs::write(world_dir.join("other-file"), b"KEEP").unwrap();
    let trash_dir = tempfile::tempdir().unwrap();
    let trash = crate::trash::Trash::new(
        trash_dir.path().join("trash"),
        crate::trash::TrashRetention::default(),
    );

    let err = read_bundle(&tar_path, assets.path(), &trash).unwrap_err();
    assert!(
        matches!(&err, WorldBundleError::Malformed(m) if m.contains("damaged or cut short")),
        "{err:?}"
    );
    let left: Vec<String> = std::fs::read_dir(&world_dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(left, vec!["other-file".to_string()]);
}

/// The folder an import made is trashed only when it is empty: a file another user put there
/// since stays, and so does the folder.
#[test]
fn discard_import_staging_keeps_a_folder_that_is_no_longer_empty() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("world");
    std::fs::create_dir_all(&dir).unwrap();
    let staged = dir.join("a.import-tmp");
    std::fs::write(&staged, b"STAGED").unwrap();
    std::fs::write(dir.join("other-file"), b"KEEP").unwrap();
    let trash_dir = tempfile::tempdir().unwrap();
    let trash = crate::trash::Trash::new(
        trash_dir.path().join("trash"),
        crate::trash::TrashRetention::default(),
    );

    discard_import_staging(&trash, std::slice::from_ref(&staged), &dir, true);

    assert!(!staged.exists());
    assert!(dir.join("other-file").exists());
}

/// A read that fails part way through an entry is the archive's fault, and the partly written
/// staged file is already on the cleanup list.
#[test]
fn stage_entry_lists_a_partly_written_file_and_blames_a_failed_read_on_the_archive() {
    /// Yields a few bytes, then fails like a damaged archive.
    struct Failing(bool);
    impl Read for Failing {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            if self.0 {
                return Err(std::io::Error::other("damaged"));
            }
            self.0 = true;
            buf[..4].copy_from_slice(b"PART");
            Ok(4)
        }
    }
    let tmp = tempfile::tempdir().unwrap();
    let staged = tmp.path().join("a.import-tmp");
    let mut staged_files = Vec::new();

    let err = stage_entry(&mut Failing(false), &staged, &mut staged_files).unwrap_err();

    assert!(matches!(err, WorldBundleError::Malformed(_)), "{err:?}");
    assert_eq!(std::fs::read(&staged).unwrap(), b"PART");
    assert_eq!(staged_files, vec![staged]);
}
