//! This test checks that a world bundle round trip carries `playlist` documents and the
//! `audio-state` singleton.
//!
//! `export_world_rows` selects the world's `documents` rows with no `doc_type` filter.
use super::*;
use crate::data::document::PermissionSet;
use crate::data::engine::{
    AudioChannel, AudioStateEngine, PlaylistEngine, PlaylistMode, PlaylistTrack,
    AUDIO_STATE_DOC_TYPE, PLAYLIST_DOC_TYPE,
};
use crate::data::world_seed::missing_config_ops;

/// One real playlist engine body (a single track), so the round-trip compares
/// genuine content rather than a default.
fn playlist_engine() -> PlaylistEngine {
    PlaylistEngine {
        tracks: vec![PlaylistTrack {
            asset: "11111111-1111-1111-1111-111111111111".into(),
            name: Some("Tavern".into()),
            gain: 0.8,
            loop_: true,
            synced: false,
            fade_in_ms: None,
            fade_out_ms: None,
        }],
        mode: PlaylistMode::Sequential,
        channel: AudioChannel::Music,
        fade_in_ms: Some(1500),
        fade_out_ms: Some(1500),
        start_gain: None,
    }
}

#[tokio::test]
async fn bundle_export_import_carries_playlists_and_the_audio_state_singleton() {
    // Source world, seeded through the ordinary config-seed path.
    let src = repo().await;
    let (world, ctx) = gm_world(&src).await;
    let ops = missing_config_ops(&[], world, None, 0);
    src.apply_intent(&ctx, world, ops, 0, WriteOrigin::ConfigSeed)
        .await
        .unwrap();

    // A playlist through the ordinary client write path (standard write rules).
    let playlist = tests_engine_doc(
        PermissionSet::default(),
        PLAYLIST_DOC_TYPE,
        serde_json::to_value(playlist_engine()).unwrap(),
    );
    let playlist = Document {
        scope: Scope::World { world_id: world },
        ..playlist
    };
    let playlist_id = playlist.id;
    src.apply_intent(
        &ctx,
        world,
        vec![Operation::Create { doc: playlist }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    // Mutate the singleton's seed away from the default, so the import
    // assertion distinguishes "carried from the source world" from
    // "re-seeded fresh at import" (import re-seeds nothing, so the carried
    // value must survive).
    let state_doc = src
        .query_documents(world, AUDIO_STATE_DOC_TYPE)
        .await
        .unwrap()
        .into_iter()
        .next()
        .expect("the seed pass created the audio-state singleton");
    let mutated = AudioStateEngine {
        shuffle_seed: 7,
        ..AudioStateEngine::default()
    };
    src.apply_intent(
        &ctx,
        world,
        vec![Operation::Update {
            doc_id: state_doc.id,
            changes: vec![FieldChange {
                path: "/engine".into(),
                old: state_doc.engine.clone().unwrap(),
                new: serde_json::to_value(&mutated).unwrap(),
                remove: false,
            }],
        }],
        2,
        WriteOrigin::AudioTransport,
    )
    .await
    .unwrap();

    let export = src.export_world_rows(world).await.unwrap();

    // Target: a fresh repository holding the same GM username (member rows
    // re-resolve by name), no world.
    let target = repo().await;
    target
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let import_data = crate::data::world_bundle::WorldImportData {
        manifest: export.manifest,
        documents: export.documents,
        events: export.events,
        members: export.members,
        invites: export.invites,
        assets: export.assets,
        fog: export.fog,
        settings: export.settings,
        staged_assets: vec![],
        staged_siblings: vec![],
        created_asset_dir: false,
    };
    target
        .import_world(import_data, &test_trash())
        .await
        .unwrap();

    let imported_playlists = target
        .query_documents(world, PLAYLIST_DOC_TYPE)
        .await
        .unwrap();
    assert_eq!(imported_playlists.len(), 1);
    assert_eq!(imported_playlists[0].id, playlist_id);
    assert_eq!(
        imported_playlists[0].engine.clone().unwrap(),
        serde_json::to_value(playlist_engine()).unwrap()
    );

    let imported_states = target
        .query_documents(world, AUDIO_STATE_DOC_TYPE)
        .await
        .unwrap();
    assert_eq!(imported_states.len(), 1);
    let carried: AudioStateEngine =
        serde_json::from_value(imported_states[0].engine.clone().unwrap()).unwrap();
    assert_eq!(carried.shuffle_seed, 7);
}

/// A trash that removes outright: these tests never inspect trashed files.
fn test_trash() -> crate::trash::Trash {
    crate::trash::Trash::new(
        std::env::temp_dir().join("shadowcat-test-trash"),
        crate::trash::TrashRetention::Disabled,
    )
}

/// A bundle row for a sound with no stored length is refused whole, and the same row with a length
/// imports: every stored sound has a length the server can wait out.
#[tokio::test]
async fn a_bundle_sound_without_a_length_is_refused_on_import() {
    use crate::data::asset::{Asset, AssetMeta};

    let src = repo().await;
    let (world, _ctx) = gm_world(&src).await;
    let id = Uuid::from_u128(0xA0D10);
    src.insert_asset(&Asset {
        id,
        world_id: world,
        storage_key: format!("{world}/{id}"),
        original_name: "tavern.ogg".into(),
        content_type: "audio/ogg".into(),
        byte_size: 4,
        created_by: None,
        modified_at: 0,
        version: 1,
        folder_id: None,
        tags: vec![],
        derived_tags: vec![],
        meta: AssetMeta::unprocessed("audio/ogg", 4),
    })
    .await
    .unwrap();
    let export = src.export_world_rows(world).await.unwrap();
    let dir = tempfile::tempdir().unwrap();
    let staged = dir.path().join(format!("{id}.import-tmp"));
    std::fs::write(&staged, b"data").unwrap();
    let data = |duration_ms: Option<i64>| {
        let mut assets = export.assets.clone();
        assets[0].meta.duration_ms = duration_ms;
        crate::data::world_bundle::WorldImportData {
            manifest: export.manifest.clone(),
            documents: export.documents.clone(),
            events: export.events.clone(),
            members: export.members.clone(),
            invites: export.invites.clone(),
            assets,
            fog: export.fog.clone(),
            settings: export.settings.clone(),
            staged_assets: vec![(id, staged.clone())],
            staged_siblings: vec![],
            created_asset_dir: false,
        }
    };

    let target = repo().await;
    target
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let refused = target.import_world(data(None), &test_trash()).await;
    assert!(
        matches!(&refused, Err(DataError::OpFailed(m)) if m.contains("length")),
        "{refused:?}"
    );
    assert!(target.get_asset(id).await.unwrap().is_none());
    target
        .import_world(data(Some(1_000)), &test_trash())
        .await
        .unwrap();
    let stored = target.get_asset(id).await.unwrap().unwrap();
    assert_eq!(stored.meta.duration_ms, Some(1_000));
}
