//! These tests cover GM audio-transport handling and the active scene's background audio list.
//!
//! They also cover the track-ended report gate and the refusal of a playlist from another world.

use super::*;
use crate::audio::transport::{handle_transport, TransportError};
use crate::data::command::{FieldChange, Operation, WriteOrigin};
use crate::data::engine::{
    AudioChannel, AudioStateEngine, BackgroundAudioItem, Grid, PlaylistEngine, PlaylistMode,
    PlaylistTrack, SceneEngine, AUDIO_STATE_DOC_TYPE, PLAYLIST_DOC_TYPE, WORLD_SETTINGS_DOC_TYPE,
};
use crate::data::world_seed::missing_config_ops;
use crate::ws::protocol::AudioOp;

/// Seeds the world's config singletons (including `audio-state`) through the
/// ordinary config-seed path, then opens the world's room.
pub(super) async fn seeded_room(
    repo: &SqliteRepository,
    world: Uuid,
    ctx: &PermissionContext,
) -> std::sync::Arc<Room> {
    let ops = missing_config_ops(&[], world, None, 0);
    repo.apply_intent(ctx, world, ops, 0, WriteOrigin::ConfigSeed)
        .await
        .unwrap();
    let reg = RoomRegistry::new();
    reg.get_or_create(repo, world).await.unwrap().unwrap()
}

/// A one-track playlist document (Sequential, Music channel).
pub(super) fn playlist_doc(world: Uuid) -> crate::data::document::Document {
    let engine = PlaylistEngine {
        tracks: vec![PlaylistTrack {
            asset: "11111111-1111-1111-1111-111111111111".into(),
            name: None,
            gain: 0.8,
            loop_: false,
            synced: false,
            fade_in_ms: None,
            fade_out_ms: None,
        }],
        mode: PlaylistMode::Sequential,
        channel: AudioChannel::Music,
        fade_in_ms: Some(0),
        fade_out_ms: Some(0),
        start_gain: None,
    };
    crate::data::document::Document {
        id: Uuid::new_v4(),
        scope: crate::data::document::Scope::World { world_id: world },
        doc_type: PLAYLIST_DOC_TYPE.into(),
        schema_version: 1,
        name: Some("P".into()),
        source: None,
        base: None,
        owner: None,
        permissions: Default::default(),
        embedded: Default::default(),
        parent_id: None,
        engine: Some(serde_json::to_value(engine).unwrap()),
        system: serde_json::json!({}),
        created_at: 0,
        updated_at: 0,
    }
}

/// A scene document whose `SceneEngine.background_audio` is `list`.
pub(super) fn scene_doc(
    world: Uuid,
    list: Vec<BackgroundAudioItem>,
) -> crate::data::document::Document {
    let engine = SceneEngine {
        grid: Grid {
            kind: "square".into(),
            size: 100.0,
            distance: None,
            opacity: None,
        },
        background: None,
        bounds: None,
        padding: None,
        snap_to_grid: None,
        vision: None,
        lighting: None,
        combat: None,
        levels: Vec::new(),
        background_audio: list,
        walls_visible: None,
        background_offset: None,
        background_scale: None,
    };
    crate::data::document::Document {
        id: Uuid::new_v4(),
        scope: crate::data::document::Scope::World { world_id: world },
        doc_type: "scene".into(),
        schema_version: 1,
        name: Some("S".into()),
        source: None,
        base: None,
        owner: None,
        permissions: Default::default(),
        embedded: Default::default(),
        parent_id: None,
        engine: Some(serde_json::to_value(engine).unwrap()),
        system: serde_json::json!({}),
        created_at: 0,
        updated_at: 0,
    }
}

/// The world's current `AudioStateEngine` (post-image of every committed
/// transport write).
pub(super) async fn audio_state(repo: &SqliteRepository, world: Uuid) -> AudioStateEngine {
    let doc = repo
        .query_documents(world, AUDIO_STATE_DOC_TYPE)
        .await
        .unwrap()
        .into_iter()
        .next()
        .expect("the seed pass created the audio-state singleton");
    crate::data::engine::engine_of(&doc)
}

#[tokio::test]
async fn a_gm_play_through_handle_transport_commits_the_new_playing_entry() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let playlist = playlist_doc(world);
    let playlist_id = playlist.id;
    repo.apply_intent(
        &ctx,
        world,
        vec![Operation::Create { doc: playlist }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let op = AudioOp::Play {
        playlist: Some(playlist_id),
        asset: None,
        track_index: None,
        channel: None,
        gain: None,
        loop_: None,
    };
    handle_transport(&repo, &ctx, &room, op, 1_000)
        .await
        .unwrap();

    let state = audio_state(&repo, world).await;
    assert_eq!(state.playing.len(), 1);
    let entry = &state.playing[0];
    assert_eq!(entry.playlist, Some(playlist_id));
    assert_eq!(entry.asset, "11111111-1111-1111-1111-111111111111");
    assert_eq!(entry.channel, AudioChannel::Music);
    assert_eq!(entry.started_at, 1_000.0);
}

#[tokio::test]
async fn a_player_transport_op_is_forbidden_and_commits_nothing() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let player = repo
        .create_user("p", None, ServerRole::User, 0)
        .await
        .unwrap();
    repo.add_member(world, player, WorldRole::Player)
        .await
        .unwrap();
    let player_ctx = PermissionContext {
        user_id: player,
        world_role: WorldRole::Player,
    };

    let err = handle_transport(&repo, &player_ctx, &room, AudioOp::StopAll, 1_000)
        .await
        .unwrap_err();
    assert!(matches!(err, TransportError::Forbidden));
    assert!(audio_state(&repo, world).await.playing.is_empty());
}

#[tokio::test]
async fn activating_a_scene_starts_its_background_and_leaving_it_stops() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let playlist = playlist_doc(world);
    let playlist_id = playlist.id;
    let scene = scene_doc(
        world,
        vec![BackgroundAudioItem::Playlist {
            playlist: playlist_id,
            gain: 0.6,
        }],
    );
    let scene_id = scene.id;
    repo.apply_intent(
        &ctx,
        world,
        vec![
            Operation::Create { doc: playlist },
            Operation::Create { doc: scene },
        ],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let ws_doc = repo
        .query_documents(world, WORLD_SETTINGS_DOC_TYPE)
        .await
        .unwrap()
        .into_iter()
        .next()
        .expect("the seed pass created world-settings");

    // Activate the scene: the ambience playlist starts playing server-side.
    let activate = FieldChange {
        path: "/engine/activeScene".into(),
        old: serde_json::Value::Null,
        new: serde_json::Value::String(scene_id.to_string()),
        remove: false,
    };
    room.publish(
        &repo,
        &ctx,
        vec![Operation::Update {
            doc_id: ws_doc.id,
            changes: vec![activate],
        }],
        2,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let state = audio_state(&repo, world).await;
    assert_eq!(state.playing.len(), 1);
    let entry = &state.playing[0];
    assert_eq!(entry.playlist, Some(playlist_id));
    assert_eq!(entry.channel, AudioChannel::Ambience);
    assert_eq!(entry.background_gain, Some(0.6));
    assert!((entry.gain - 0.48).abs() < 1e-9);

    // Deactivate: the entry the list started stops (it carries the background mark).
    let deactivate = FieldChange {
        path: "/engine/activeScene".into(),
        old: serde_json::Value::String(scene_id.to_string()),
        new: serde_json::Value::Null,
        remove: false,
    };
    room.publish(
        &repo,
        &ctx,
        vec![Operation::Update {
            doc_id: ws_doc.id,
            changes: vec![deactivate],
        }],
        3,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    assert!(audio_state(&repo, world).await.playing.is_empty());
}

/// An audio asset row with a known `duration_ms` (the TrackEnded gate's duration source).
async fn insert_audio_asset(repo: &SqliteRepository, world: Uuid, id: Uuid, duration_ms: i64) {
    repo.insert_asset(&crate::data::asset::Asset {
        id,
        world_id: world,
        storage_key: format!("{world}/{id}"),
        original_name: "loop.wav".into(),
        content_type: "audio/wav".into(),
        byte_size: 100,
        created_by: None,
        modified_at: 0,
        version: 1,
        folder_id: None,
        tags: vec![],
        derived_tags: vec![],
        meta: crate::data::asset::AssetMeta {
            duration_ms: Some(duration_ms),
            ..crate::data::asset::AssetMeta::unprocessed("audio/wav", 100)
        },
    })
    .await
    .unwrap();
}

/// A one-track Sequential playlist whose track names `asset` directly.
fn playlist_doc_with_asset(world: Uuid, asset: Uuid) -> crate::data::document::Document {
    let mut doc = playlist_doc(world);
    doc.engine = Some(
        serde_json::to_value(PlaylistEngine {
            tracks: vec![PlaylistTrack {
                asset: asset.to_string(),
                name: None,
                gain: 1.0,
                loop_: false,
                synced: false,
                fade_in_ms: None,
                fade_out_ms: None,
            }],
            mode: PlaylistMode::Sequential,
            channel: AudioChannel::Music,
            fade_in_ms: Some(0),
            fade_out_ms: Some(0),
            start_gain: None,
        })
        .unwrap(),
    );
    doc
}

/// Play `playlist_id` through the handler as the GM at `now`.
async fn gm_play(
    repo: &SqliteRepository,
    ctx: &PermissionContext,
    room: &std::sync::Arc<Room>,
    playlist_id: Uuid,
    now: i64,
) {
    let op = AudioOp::Play {
        playlist: Some(playlist_id),
        asset: None,
        track_index: None,
        channel: None,
        gain: None,
        loop_: None,
    };
    handle_transport(repo, ctx, room, op, now).await.unwrap();
}

#[tokio::test]
async fn track_ended_reports_no_longer_move_a_track_of_known_length_on() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let asset = Uuid::new_v4();
    insert_audio_asset(&repo, world, asset, 5_000).await;
    let playlist = playlist_doc_with_asset(world, asset);
    let playlist_id = playlist.id;
    repo.apply_intent(
        &ctx,
        world,
        vec![Operation::Create { doc: playlist }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    gm_play(&repo, &ctx, &room, playlist_id, 1_000).await;
    let first_id = audio_state(&repo, world).await.playing[0].id;

    // Well past the track's end, neither a player's nor the GM's report decides: the server's
    // own advance does.
    let player = repo
        .create_user("p", None, ServerRole::User, 0)
        .await
        .unwrap();
    repo.add_member(world, player, WorldRole::Player)
        .await
        .unwrap();
    let player_ctx = PermissionContext {
        user_id: player,
        world_role: WorldRole::Player,
    };
    for who in [&player_ctx, &ctx] {
        handle_transport(
            &repo,
            who,
            &room,
            AudioOp::TrackEnded { id: first_id },
            60_000,
        )
        .await
        .unwrap();
        assert_eq!(audio_state(&repo, world).await.playing[0].id, first_id);
    }
}

/// Connects the GM to `room` and marks the world occupied at `now`.
fn occupy(room: &Room, ctx: &PermissionContext, now: i64) {
    room.presence_connect(ctx.user_id);
    room.audio_note_entry(now);
}

/// Creates `playlist` with a 5 s asset, plays it at 1000 and returns its first entry id.
async fn playing_five_second_track(
    repo: &SqliteRepository,
    world: Uuid,
    ctx: &PermissionContext,
    room: &std::sync::Arc<Room>,
    loop_: bool,
) -> Uuid {
    let asset = Uuid::new_v4();
    insert_audio_asset(repo, world, asset, 5_000).await;
    let mut playlist = playlist_doc_with_asset(world, asset);
    let mut engine: PlaylistEngine =
        serde_json::from_value(playlist.engine.clone().unwrap()).unwrap();
    engine.tracks[0].loop_ = loop_;
    playlist.engine = Some(serde_json::to_value(engine).unwrap());
    let playlist_id = playlist.id;
    repo.apply_intent(
        ctx,
        world,
        vec![Operation::Create { doc: playlist }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    gm_play(repo, ctx, room, playlist_id, 1_000).await;
    audio_state(repo, world).await.playing[0].id
}

#[tokio::test]
async fn the_sweep_moves_an_ended_track_on_while_someone_is_in_the_world() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let first = playing_five_second_track(&repo, world, &ctx, &room, false).await;
    occupy(&room, &ctx, 1_000);

    assert!(!room.sweep_audio(&repo, 5_999).await.unwrap());
    assert_eq!(audio_state(&repo, world).await.playing[0].id, first);

    assert!(!room.sweep_audio(&repo, 6_000).await.unwrap());
    let after = audio_state(&repo, world).await;
    assert_eq!(after.playing.len(), 1);
    assert_ne!(after.playing[0].id, first, "the next track starts");
    assert_eq!(after.playing[0].started_at, 6_000.0);
}

#[tokio::test]
async fn the_sweep_leaves_a_paused_and_a_looping_track_alone() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let paused = playing_five_second_track(&repo, world, &ctx, &room, false).await;
    occupy(&room, &ctx, 1_000);
    handle_transport(&repo, &ctx, &room, AudioOp::Pause { id: paused }, 2_000)
        .await
        .unwrap();
    room.sweep_audio(&repo, 99_000).await.unwrap();
    assert_eq!(audio_state(&repo, world).await.playing[0].id, paused);

    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let looping = playing_five_second_track(&repo, world, &ctx, &room, true).await;
    occupy(&room, &ctx, 1_000);
    room.sweep_audio(&repo, 99_000).await.unwrap();
    assert_eq!(audio_state(&repo, world).await.playing[0].id, looping);
}

#[tokio::test]
async fn the_sweep_does_not_move_a_track_on_in_an_empty_world() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let first = playing_five_second_track(&repo, world, &ctx, &room, false).await;
    occupy(&room, &ctx, 1_000);
    room.presence_disconnect(ctx.user_id);
    room.audio_note_empty(2_000);
    room.sweep_audio(&repo, 9_000).await.unwrap();
    assert_eq!(audio_state(&repo, world).await.playing[0].id, first);
}

#[tokio::test]
async fn an_empty_world_stops_every_sound_after_thirty_seconds() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    playing_five_second_track(&repo, world, &ctx, &room, true).await;
    occupy(&room, &ctx, 1_000);
    room.presence_disconnect(ctx.user_id);
    room.audio_note_empty(10_000);
    assert!(room.audio_holds());

    assert!(!room.sweep_audio(&repo, 39_999).await.unwrap());
    assert_eq!(audio_state(&repo, world).await.playing.len(), 1);

    assert!(room.sweep_audio(&repo, 40_000).await.unwrap());
    assert!(audio_state(&repo, world).await.playing.is_empty());
    assert!(!room.audio_holds());
}

#[tokio::test]
async fn coming_back_inside_the_grace_period_keeps_the_music() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let first = playing_five_second_track(&repo, world, &ctx, &room, true).await;
    occupy(&room, &ctx, 1_000);
    room.presence_disconnect(ctx.user_id);
    room.audio_note_empty(10_000);

    room.presence_connect(ctx.user_id);
    assert!(
        !room.audio_note_entry(39_999),
        "an entry inside the period asks for no restart"
    );
    room.presence_disconnect(ctx.user_id);
    room.audio_note_empty(39_999);
    // The period restarts from the second departure.
    assert!(!room.sweep_audio(&repo, 60_000).await.unwrap());
    assert_eq!(audio_state(&repo, world).await.playing[0].id, first);
}

/// Creates `playlist` and a scene whose background it is, makes the scene active, and returns
/// the playlist id.
async fn activate_background(
    repo: &SqliteRepository,
    world: Uuid,
    ctx: &PermissionContext,
    room: &Room,
    playlist: crate::data::document::Document,
) -> Uuid {
    let playlist_id = playlist.id;
    let scene = scene_doc(
        world,
        vec![BackgroundAudioItem::Playlist {
            playlist: playlist_id,
            gain: 0.6,
        }],
    );
    let scene_id = scene.id;
    repo.apply_intent(
        ctx,
        world,
        vec![
            Operation::Create { doc: playlist },
            Operation::Create { doc: scene },
        ],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let ws_doc = repo
        .query_documents(world, WORLD_SETTINGS_DOC_TYPE)
        .await
        .unwrap()
        .into_iter()
        .next()
        .unwrap();
    room.publish(
        repo,
        ctx,
        vec![Operation::Update {
            doc_id: ws_doc.id,
            changes: vec![FieldChange {
                path: "/engine/activeScene".into(),
                old: serde_json::Value::Null,
                new: serde_json::Value::String(scene_id.to_string()),
                remove: false,
            }],
        }],
        2,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    playlist_id
}

#[tokio::test]
async fn the_first_entry_after_a_restart_restarts_only_the_scene_background() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let background = activate_background(&repo, world, &ctx, &room, playlist_doc(world)).await;
    let other = playlist_doc(world);
    let other_id = other.id;
    repo.apply_intent(
        &ctx,
        world,
        vec![Operation::Create { doc: other }],
        3,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    gm_play(&repo, &ctx, &room, other_id, 4_000).await;
    let before = audio_state(&repo, world).await;
    assert_eq!(before.playing.len(), 2, "the stored state lists both");
    let old_background = before
        .playing
        .iter()
        .find(|e| e.playlist == Some(background))
        .unwrap()
        .id;

    // A room built after a restart has not seen anyone enter.
    let reg = RoomRegistry::new();
    let fresh = reg.get_or_create(&repo, world).await.unwrap().unwrap();
    fresh.presence_connect(ctx.user_id);
    assert!(fresh.audio_note_entry(9_000));
    fresh.restart_audio(&repo, 9_000).await;

    let after = audio_state(&repo, world).await;
    assert_eq!(after.playing.len(), 1, "everything else stays stopped");
    assert_eq!(after.playing[0].playlist, Some(background));
    assert_ne!(after.playing[0].id, old_background);
    assert_eq!(after.playing[0].started_at, 9_000.0);
}

#[tokio::test]
async fn a_soundboard_background_plays_all_its_sounds_together() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let mut board = playlist_doc(world);
    let mut engine: PlaylistEngine = serde_json::from_value(board.engine.clone().unwrap()).unwrap();
    engine.mode = PlaylistMode::Soundboard;
    engine.tracks = (0..3)
        .map(|_| PlaylistTrack {
            asset: Uuid::new_v4().to_string(),
            name: None,
            gain: 1.0,
            loop_: false,
            synced: false,
            fade_in_ms: None,
            fade_out_ms: None,
        })
        .collect();
    board.engine = Some(serde_json::to_value(engine).unwrap());
    activate_background(&repo, world, &ctx, &room, board).await;
    // Activation itself starts them all.
    assert_eq!(audio_state(&repo, world).await.playing.len(), 3);

    let reg = RoomRegistry::new();
    let fresh = reg.get_or_create(&repo, world).await.unwrap().unwrap();
    fresh.presence_connect(ctx.user_id);
    assert!(fresh.audio_note_entry(9_000));
    fresh.restart_audio(&repo, 9_000).await;
    let after = audio_state(&repo, world).await;
    assert_eq!(after.playing.len(), 3);
    assert!(after.playing.iter().all(|e| e.started_at == 9_000.0));
}

/// An audio asset row whose duration was never probed (`meta.duration_ms == None`) — the
/// reachable state of stored audio that is not converted.
async fn insert_audio_asset_no_duration(repo: &SqliteRepository, world: Uuid, id: Uuid) {
    repo.insert_asset(&crate::data::asset::Asset {
        id,
        world_id: world,
        storage_key: format!("{world}/{id}"),
        original_name: "loop.wav".into(),
        content_type: "audio/wav".into(),
        byte_size: 100,
        created_by: None,
        modified_at: 0,
        version: 1,
        folder_id: None,
        tags: vec![],
        derived_tags: vec![],
        meta: crate::data::asset::AssetMeta::unprocessed("audio/wav", 100),
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn track_ended_with_an_unresolvable_duration_advances_only_for_the_gm() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let asset = Uuid::new_v4();
    insert_audio_asset_no_duration(&repo, world, asset).await;
    let playlist = playlist_doc_with_asset(world, asset);
    let playlist_id = playlist.id;
    repo.apply_intent(
        &ctx,
        world,
        vec![Operation::Create { doc: playlist }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    gm_play(&repo, &ctx, &room, playlist_id, 1_000).await;
    let first_id = audio_state(&repo, world).await.playing[0].id;

    let player = repo
        .create_user("p", None, ServerRole::User, 0)
        .await
        .unwrap();
    repo.add_member(world, player, WorldRole::Player)
        .await
        .unwrap();
    let player_ctx = PermissionContext {
        user_id: player,
        world_role: WorldRole::Player,
    };
    // A report arriving well after any plausible track length still refuses: with no
    // resolvable duration, the report can never be confirmed non-premature.
    handle_transport(
        &repo,
        &player_ctx,
        &room,
        AudioOp::TrackEnded { id: first_id },
        1_000_000,
    )
    .await
    .unwrap();
    assert_eq!(
        audio_state(&repo, world).await.playing[0].id,
        first_id,
        "an unresolvable duration must never let a player's TrackEnded advance the track"
    );

    // The GM may skip at any time, so the GM's own report needs no duration to be trusted.
    handle_transport(
        &repo,
        &ctx,
        &room,
        AudioOp::TrackEnded { id: first_id },
        1_000_001,
    )
    .await
    .unwrap();
    assert_ne!(
        audio_state(&repo, world).await.playing[0].id,
        first_id,
        "the GM's report advances a track of unknown length"
    );
}

#[tokio::test]
async fn the_sweep_stops_a_track_whose_playlist_was_deleted() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let asset = Uuid::new_v4();
    insert_audio_asset(&repo, world, asset, 5_000).await;
    let playlist = playlist_doc_with_asset(world, asset);
    let playlist_id = playlist.id;
    repo.apply_intent(
        &ctx,
        world,
        vec![Operation::Create { doc: playlist }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let stored = repo.get_document(playlist_id).await.unwrap().unwrap();
    gm_play(&repo, &ctx, &room, playlist_id, 1_000).await;
    let id = audio_state(&repo, world).await.playing[0].id;
    repo.apply_intent(
        &ctx,
        world,
        vec![Operation::Delete { doc: stored }],
        2,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    assert_eq!(audio_state(&repo, world).await.playing[0].id, id);
    occupy(&room, &ctx, 1_000);
    room.sweep_audio(&repo, 7_000).await.unwrap();
    assert!(audio_state(&repo, world).await.playing.is_empty());
}

#[tokio::test]
async fn a_gm_next_skips_unconditionally_even_before_the_duration_elapses() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let asset = Uuid::new_v4();
    insert_audio_asset(&repo, world, asset, 60_000).await;
    let playlist = playlist_doc_with_asset(world, asset);
    let playlist_id = playlist.id;
    repo.apply_intent(
        &ctx,
        world,
        vec![Operation::Create { doc: playlist }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    gm_play(&repo, &ctx, &room, playlist_id, 1_000).await;
    let first_id = audio_state(&repo, world).await.playing[0].id;

    // 500ms into a 60s track: the GM's explicit skip advances immediately, no gate.
    handle_transport(&repo, &ctx, &room, AudioOp::Next { id: first_id }, 1_500)
        .await
        .unwrap();
    assert_ne!(audio_state(&repo, world).await.playing[0].id, first_id);
}

#[tokio::test]
async fn a_playlist_from_another_world_is_refused_as_unknown() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    // A playlist belonging to a DIFFERENT world.
    let other = repo.create_world_owned("W2", ctx.user_id, 0).await.unwrap();
    let foreign = playlist_doc(other.id);
    let foreign_id = foreign.id;
    repo.apply_intent(
        &ctx,
        other.id,
        vec![Operation::Create { doc: foreign }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let err = handle_transport(
        &repo,
        &ctx,
        &room,
        AudioOp::Play {
            playlist: Some(foreign_id),
            asset: None,
            track_index: None,
            channel: None,
            gain: None,
            loop_: None,
        },
        1_000,
    )
    .await
    .unwrap_err();
    assert!(matches!(
        err,
        TransportError::Op(crate::audio::state::AudioError::UnknownPlaylist)
    ));
    assert!(audio_state(&repo, world).await.playing.is_empty());
}

/// Starts a one-track playlist, then has the GM write `/engine/session` from `old` to `new`.
async fn play_then_set_session(old: serde_json::Value, new: serde_json::Value) -> SessionAudio {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let playlist = playlist_doc(world);
    let playlist_id = playlist.id;
    repo.apply_intent(
        &ctx,
        world,
        vec![Operation::Create { doc: playlist }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let op = AudioOp::Play {
        playlist: Some(playlist_id),
        asset: None,
        track_index: None,
        channel: None,
        gain: None,
        loop_: None,
    };
    handle_transport(&repo, &ctx, &room, op, 1_000)
        .await
        .unwrap();
    let settings = repo
        .query_documents(world, WORLD_SETTINGS_DOC_TYPE)
        .await
        .unwrap()
        .into_iter()
        .next()
        .expect("the seed pass created the world-settings singleton");
    room.publish(
        &repo,
        &ctx,
        vec![Operation::Update {
            doc_id: settings.id,
            changes: vec![FieldChange {
                remove: false,
                path: "/engine/session".into(),
                old,
                new,
            }],
        }],
        2_000,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    SessionAudio {
        repo,
        world,
        room,
        ctx,
        settings: settings.id,
    }
}

/// What `play_then_set_session` leaves behind for a follow-up write and read.
struct SessionAudio {
    /// The repository holding the world.
    repo: SqliteRepository,
    /// The world id.
    world: Uuid,
    /// The world's open room.
    room: std::sync::Arc<Room>,
    /// The GM context that wrote every document.
    ctx: PermissionContext,
    /// The world-settings document id.
    settings: Uuid,
}

#[tokio::test]
async fn a_session_pause_with_the_audio_switch_on_pauses_every_track() {
    let s = play_then_set_session(
        serde_json::json!(null),
        serde_json::json!({ "paused": true, "pauseAudio": true }),
    )
    .await;
    let state = audio_state(&s.repo, s.world).await;
    assert_eq!(state.playing.len(), 1);
    assert_eq!(state.playing[0].paused_at, Some(2_000.0));
}

#[tokio::test]
async fn resuming_the_session_resumes_the_tracks_it_paused() {
    let paused = serde_json::json!({ "paused": true, "pauseAudio": true });
    let s = play_then_set_session(serde_json::json!(null), paused.clone()).await;
    let started = audio_state(&s.repo, s.world).await.playing[0].started_at;
    s.room
        .publish(
            &s.repo,
            &s.ctx,
            vec![Operation::Update {
                doc_id: s.settings,
                changes: vec![FieldChange {
                    remove: false,
                    path: "/engine/session".into(),
                    old: paused,
                    new: serde_json::json!({ "paused": false, "pauseAudio": true }),
                }],
            }],
            5_000,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
    let track = audio_state(&s.repo, s.world).await.playing.remove(0);
    assert_eq!(track.paused_at, None);
    assert_eq!(track.started_at, started + 3_000.0);
}

#[tokio::test]
async fn resuming_the_session_leaves_a_track_paused_by_hand_paused() {
    let s = play_then_set_session(
        serde_json::json!(null),
        serde_json::json!({ "paused": false, "pauseAudio": true }),
    )
    .await;
    let playlist_track = audio_state(&s.repo, s.world).await.playing[0].id;
    handle_transport(
        &s.repo,
        &s.ctx,
        &s.room,
        AudioOp::Play {
            playlist: None,
            asset: Some("22222222-2222-2222-2222-222222222222".into()),
            track_index: None,
            channel: None,
            gain: None,
            loop_: None,
        },
        2_100,
    )
    .await
    .unwrap();
    let by_hand = audio_state(&s.repo, s.world)
        .await
        .playing
        .iter()
        .find(|t| t.id != playlist_track)
        .expect("the direct play added a second track")
        .id;
    handle_transport(
        &s.repo,
        &s.ctx,
        &s.room,
        AudioOp::Pause { id: by_hand },
        2_500,
    )
    .await
    .unwrap();

    let running = serde_json::json!({ "paused": false, "pauseAudio": true });
    let paused = serde_json::json!({ "paused": true, "pauseAudio": true });
    for (old, new, now) in [
        (running, paused.clone(), 3_000),
        (
            paused.clone(),
            serde_json::json!({ "paused": false, "pauseAudio": true }),
            6_000,
        ),
    ] {
        s.room
            .publish(
                &s.repo,
                &s.ctx,
                vec![Operation::Update {
                    doc_id: s.settings,
                    changes: vec![FieldChange {
                        remove: false,
                        path: "/engine/session".into(),
                        old,
                        new,
                    }],
                }],
                now,
                WriteOrigin::Client,
            )
            .await
            .unwrap();
    }

    let state = audio_state(&s.repo, s.world).await;
    let hand = state.playing.iter().find(|t| t.id == by_hand).unwrap();
    let other = state
        .playing
        .iter()
        .find(|t| t.id == playlist_track)
        .unwrap();
    assert_eq!(
        hand.paused_at,
        Some(2_500.0),
        "the hand-paused track stays paused"
    );
    assert_eq!(
        other.paused_at, None,
        "the session-paused track plays again"
    );
}

#[tokio::test]
async fn a_session_pause_leaves_audio_playing_by_default() {
    let s = play_then_set_session(
        serde_json::json!(null),
        serde_json::json!({ "paused": true }),
    )
    .await;
    let state = audio_state(&s.repo, s.world).await;
    assert_eq!(state.playing.len(), 1);
    assert_eq!(state.playing[0].paused_at, None);
}

/// Publishes the session write `old` to `new` at `now` on `s`'s world.
async fn write_session(s: &SessionAudio, old: serde_json::Value, new: serde_json::Value, now: i64) {
    s.room
        .publish(
            &s.repo,
            &s.ctx,
            vec![Operation::Update {
                doc_id: s.settings,
                changes: vec![FieldChange {
                    remove: false,
                    path: "/engine/session".into(),
                    old,
                    new,
                }],
            }],
            now,
            WriteOrigin::Client,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn unticking_pause_audio_mid_pause_resumes_the_tracks_it_paused() {
    let on = serde_json::json!({ "paused": true, "pauseAudio": true });
    let off = serde_json::json!({ "paused": true, "pauseAudio": false });
    let s = play_then_set_session(serde_json::json!(null), on.clone()).await;
    write_session(&s, on, off.clone(), 4_000).await;
    let track = audio_state(&s.repo, s.world).await.playing.remove(0);
    assert_eq!(
        track.paused_at, None,
        "the untick resumes the flagged track"
    );
    assert!(!track.session_paused, "no marker outlives the switch");
    // The resume that follows leaves the playing track alone.
    write_session(
        &s,
        off,
        serde_json::json!({ "paused": false, "pauseAudio": false }),
        5_000,
    )
    .await;
    let track = audio_state(&s.repo, s.world).await.playing.remove(0);
    assert_eq!(track.paused_at, None);
}

#[tokio::test]
async fn ticking_pause_audio_mid_pause_pauses_every_track() {
    let off = serde_json::json!({ "paused": true });
    let on = serde_json::json!({ "paused": true, "pauseAudio": true });
    let s = play_then_set_session(serde_json::json!(null), off.clone()).await;
    write_session(&s, off, on, 4_000).await;
    let track = audio_state(&s.repo, s.world).await.playing.remove(0);
    assert_eq!(track.paused_at, Some(4_000.0));
}

/// A playlist document with `tracks` in `mode` on the Music channel, fading in and out
/// over `fade_ms`.
pub(super) fn playlist_of(
    world: Uuid,
    tracks: Vec<PlaylistTrack>,
    mode: PlaylistMode,
    fade_ms: u32,
) -> crate::data::document::Document {
    let mut doc = playlist_doc(world);
    doc.engine = Some(
        serde_json::to_value(PlaylistEngine {
            tracks,
            mode,
            channel: AudioChannel::Music,
            fade_in_ms: Some(fade_ms),
            fade_out_ms: Some(fade_ms),
            start_gain: None,
        })
        .unwrap(),
    );
    doc
}

/// A track of the given asset id string, not looping.
pub(super) fn track_of(asset: Uuid) -> PlaylistTrack {
    PlaylistTrack {
        asset: asset.to_string(),
        name: None,
        gain: 1.0,
        loop_: false,
        synced: false,
        fade_in_ms: None,
        fade_out_ms: None,
    }
}

/// Creates `playlist` as the client would.
async fn create_playlist(
    repo: &SqliteRepository,
    world: Uuid,
    ctx: &PermissionContext,
    playlist: crate::data::document::Document,
) -> Uuid {
    let id = playlist.id;
    repo.apply_intent(
        ctx,
        world,
        vec![Operation::Create { doc: playlist }],
        1,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    id
}

/// Writes `tracks` over the playlist's `/engine/tracks` through `Room::publish`, as the sheet does.
async fn write_tracks(
    repo: &SqliteRepository,
    ctx: &PermissionContext,
    room: &Room,
    playlist: Uuid,
    tracks: Vec<PlaylistTrack>,
    now: i64,
) {
    let doc = repo.get_document(playlist).await.unwrap().unwrap();
    let old = doc.engine.unwrap()["tracks"].clone();
    room.publish(
        repo,
        ctx,
        vec![Operation::Update {
            doc_id: playlist,
            changes: vec![FieldChange {
                path: "/engine/tracks".into(),
                old,
                new: serde_json::to_value(tracks).unwrap(),
                remove: false,
            }],
        }],
        now,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn ticking_loop_on_the_playing_track_keeps_it_from_moving_on() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let first = playing_five_second_track(&repo, world, &ctx, &room, false).await;
    occupy(&room, &ctx, 1_000);
    let entry = audio_state(&repo, world).await.playing.remove(0);
    let mut tracks = vec![track_of(entry.asset.parse().unwrap())];
    tracks[0].loop_ = true;
    write_tracks(&repo, &ctx, &room, entry.playlist.unwrap(), tracks, 2_000).await;

    let state = audio_state(&repo, world).await;
    assert_eq!(state.playing[0].id, first, "the entry is not replaced");
    assert!(state.playing[0].loop_);
    room.sweep_audio(&repo, 99_000).await.unwrap();
    assert_eq!(audio_state(&repo, world).await.playing[0].id, first);
}

#[tokio::test]
async fn a_new_fade_reaches_the_track_that_is_playing() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    playing_five_second_track(&repo, world, &ctx, &room, false).await;
    let playlist = audio_state(&repo, world).await.playing[0].playlist.unwrap();
    let change = |path: &str, new: u32| Operation::Update {
        doc_id: playlist,
        changes: vec![FieldChange {
            path: path.into(),
            old: serde_json::json!(0),
            new: serde_json::json!(new),
            remove: false,
        }],
    };
    let ops = vec![
        change("/engine/fadeInMs", 400),
        change("/engine/fadeOutMs", 900),
    ];
    for op in ops {
        room.publish(&repo, &ctx, vec![op], 2_000, WriteOrigin::Client)
            .await
            .unwrap();
    }
    let entry = audio_state(&repo, world).await.playing.remove(0);
    assert_eq!((entry.fade_in_ms, entry.fade_out_ms), (400, 900));
}

#[tokio::test]
async fn clearing_loop_on_a_looping_track_lets_it_finish_its_pass_and_move_on() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let first = playing_five_second_track(&repo, world, &ctx, &room, true).await;
    occupy(&room, &ctx, 1_000);
    let entry = audio_state(&repo, world).await.playing.remove(0);
    let tracks = vec![track_of(entry.asset.parse().unwrap())];
    // 12 s in, a 5 s track is 2 s into its third pass, which started at 11 s.
    write_tracks(&repo, &ctx, &room, entry.playlist.unwrap(), tracks, 13_000).await;

    let state = audio_state(&repo, world).await;
    assert!(!state.playing[0].loop_);
    assert_eq!(state.playing[0].started_at, 11_000.0);
    room.sweep_audio(&repo, 15_999).await.unwrap();
    assert_eq!(audio_state(&repo, world).await.playing[0].id, first);
    room.sweep_audio(&repo, 16_000).await.unwrap();
    assert_ne!(audio_state(&repo, world).await.playing[0].id, first);
}

#[tokio::test]
async fn a_lone_and_a_soundboard_sound_are_removed_when_they_end() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let asset = Uuid::new_v4();
    insert_audio_asset(&repo, world, asset, 5_000).await;
    let op = AudioOp::Play {
        playlist: None,
        asset: Some(asset.to_string()),
        track_index: None,
        channel: None,
        gain: None,
        loop_: None,
    };
    handle_transport(&repo, &ctx, &room, op, 1_000)
        .await
        .unwrap();
    let board = playlist_of(world, vec![track_of(asset)], PlaylistMode::Soundboard, 0);
    let board = create_playlist(&repo, world, &ctx, board).await;
    gm_play(&repo, &ctx, &room, board, 1_000).await;
    occupy(&room, &ctx, 1_000);

    room.sweep_audio(&repo, 5_999).await.unwrap();
    assert_eq!(audio_state(&repo, world).await.playing.len(), 2);
    room.sweep_audio(&repo, 6_000).await.unwrap();
    let ended = audio_state(&repo, world).await;
    assert!(ended.playing.is_empty());
    assert_eq!(ended.finished.len(), 2, "a late listener still hears both");

    handle_transport(&repo, &ctx, &room, AudioOp::StopAll, 6_500)
        .await
        .unwrap();
    assert!(audio_state(&repo, world).await.finished.is_empty());
}

#[tokio::test]
async fn a_change_stays_small_after_an_evening_of_short_sounds() {
    for on_board in [false, true] {
        let (repo, world, ctx) = repo_with_world().await;
        let room = seeded_room(&repo, world, &ctx).await;
        let asset = Uuid::new_v4();
        insert_audio_asset(&repo, world, asset, 1_000).await;
        // The soundboard plays on the Music channel.
        let board = playlist_of(world, vec![track_of(asset)], PlaylistMode::Soundboard, 0);
        let board = create_playlist(&repo, world, &ctx, board).await;
        occupy(&room, &ctx, 0);
        for now in (1..=100).map(|i| i * 2_000) {
            let op = AudioOp::Play {
                playlist: on_board.then_some(board),
                asset: (!on_board).then(|| asset.to_string()),
                track_index: on_board.then_some(0),
                channel: None,
                gain: None,
                loop_: None,
            };
            handle_transport(&repo, &ctx, &room, op, now).await.unwrap();
            room.sweep_audio(&repo, now + 1_000).await.unwrap();
        }
        let events = repo.events_since(world, 0).await.unwrap();
        let size = serde_json::to_string(events.last().unwrap()).unwrap().len();
        assert!(
            size < 5_000,
            "on_board {on_board}: one change takes {size} bytes"
        );
    }
}

/// Creates a playlist of three 5 s tracks in `mode` and plays it at 1000.
async fn playing_three_tracks(
    repo: &SqliteRepository,
    world: Uuid,
    ctx: &PermissionContext,
    room: &std::sync::Arc<Room>,
    mode: PlaylistMode,
) -> Uuid {
    let mut tracks = Vec::new();
    for _ in 0..3 {
        let asset = Uuid::new_v4();
        insert_audio_asset(repo, world, asset, 5_000).await;
        tracks.push(track_of(asset));
    }
    let id = create_playlist(repo, world, ctx, playlist_of(world, tracks, mode, 0)).await;
    gm_play(repo, ctx, room, id, 1_000).await;
    id
}

#[tokio::test]
async fn a_start_by_hand_takes_over_from_all_its_playlist_still_has_to_play() {
    for mode in [PlaylistMode::Sequential, PlaylistMode::Shuffle] {
        let (repo, world, ctx) = repo_with_world().await;
        let room = seeded_room(&repo, world, &ctx).await;
        let other = playing_three_tracks(&repo, world, &ctx, &room, mode).await;
        let pressed = playing_three_tracks(&repo, world, &ctx, &room, mode).await;
        occupy(&room, &ctx, 1_000);
        for now in [6_000, 11_000] {
            room.sweep_audio(&repo, now).await.unwrap();
        }
        let before = audio_state(&repo, world).await;
        assert_eq!(before.finished.len(), 4);

        gm_play(&repo, &ctx, &room, pressed, 15_900).await;
        let after = audio_state(&repo, world).await;
        assert_eq!(after.playing.len(), 2, "{mode:?}: one entry per playlist");
        assert_eq!(after.playing[0], before.playing[0]);
        assert_eq!(after.playing[1].started_at, 15_900.0);
        assert_eq!(after.finished.len(), 2);
        assert!(after
            .finished
            .iter()
            .all(|f| f.track.playlist == Some(other)));
    }
}

#[tokio::test]
async fn a_start_by_hand_takes_over_from_the_tail_of_a_playlist_that_ended() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let pressed = playing_three_tracks(&repo, world, &ctx, &room, PlaylistMode::Sequential).await;
    occupy(&room, &ctx, 1_000);
    let asset = audio_state(&repo, world).await.playing[0].asset.clone();
    write_tracks(&repo, &ctx, &room, pressed, vec![], 2_000).await;
    room.sweep_audio(&repo, 6_000).await.unwrap();
    let ended = audio_state(&repo, world).await;
    assert!(ended.playing.is_empty());
    assert_eq!(ended.finished.len(), 1);

    let tracks = vec![track_of(asset.parse().unwrap())];
    write_tracks(&repo, &ctx, &room, pressed, tracks, 7_000).await;
    gm_play(&repo, &ctx, &room, pressed, 8_000).await;
    let after = audio_state(&repo, world).await;
    assert_eq!(after.playing.len(), 1);
    assert!(after.finished.is_empty());
}

#[tokio::test]
async fn a_soundboard_started_again_leaves_its_sounds_playing() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let board = playing_three_tracks(&repo, world, &ctx, &room, PlaylistMode::Soundboard).await;
    let first = audio_state(&repo, world).await.playing;
    gm_play(&repo, &ctx, &room, board, 2_000).await;
    let after = audio_state(&repo, world).await.playing;
    assert_eq!(after.len(), 6);
    assert_eq!(after[..3], first);
}

#[tokio::test]
async fn ticking_loop_reaches_a_track_that_moved_in_the_playlist() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let first = playing_five_second_track(&repo, world, &ctx, &room, false).await;
    occupy(&room, &ctx, 1_000);
    let entry = audio_state(&repo, world).await.playing.remove(0);
    // One edit adds a track before the playing one and ticks Loop on the playing one.
    let mut moved = track_of(entry.asset.parse().unwrap());
    moved.loop_ = true;
    let tracks = vec![track_of(Uuid::new_v4()), moved];
    write_tracks(&repo, &ctx, &room, entry.playlist.unwrap(), tracks, 2_000).await;

    assert!(audio_state(&repo, world).await.playing[0].loop_);
    room.sweep_audio(&repo, 99_000).await.unwrap();
    assert_eq!(audio_state(&repo, world).await.playing[0].id, first);
}

#[tokio::test]
async fn a_playlist_with_a_fade_out_moves_on_its_fade_before_the_end() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let asset = Uuid::new_v4();
    insert_audio_asset(&repo, world, asset, 5_000).await;
    let list = playlist_of(
        world,
        vec![track_of(asset)],
        PlaylistMode::Sequential,
        2_000,
    );
    let list = create_playlist(&repo, world, &ctx, list).await;
    gm_play(&repo, &ctx, &room, list, 1_000).await;
    let first = audio_state(&repo, world).await.playing[0].id;
    occupy(&room, &ctx, 1_000);

    room.sweep_audio(&repo, 3_999).await.unwrap();
    assert_eq!(audio_state(&repo, world).await.playing[0].id, first);
    room.sweep_audio(&repo, 4_000).await.unwrap();
    assert_ne!(audio_state(&repo, world).await.playing[0].id, first);
}

#[tokio::test]
async fn the_background_enters_paused_while_the_session_is_paused_with_its_audio() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    activate_background(&repo, world, &ctx, &room, playlist_doc(world)).await;
    handle_transport(&repo, &ctx, &room, AudioOp::StopAll, 3_000)
        .await
        .unwrap();
    let settings = repo
        .query_documents(world, WORLD_SETTINGS_DOC_TYPE)
        .await
        .unwrap()
        .into_iter()
        .next()
        .unwrap()
        .id;
    let session = |paused: bool| serde_json::json!({ "paused": paused, "pauseAudio": true });
    let write = |room: std::sync::Arc<Room>, old: serde_json::Value, new: serde_json::Value, ts| {
        let (repo, ctx) = (&repo, &ctx);
        async move {
            room.publish(
                repo,
                ctx,
                vec![Operation::Update {
                    doc_id: settings,
                    changes: vec![FieldChange {
                        remove: false,
                        path: "/engine/session".into(),
                        old,
                        new,
                    }],
                }],
                ts,
                WriteOrigin::Client,
            )
            .await
            .unwrap();
        }
    };
    write(room.clone(), serde_json::json!(null), session(true), 4_000).await;

    // A room built after a restart: somebody enters while the session is held.
    let reg = RoomRegistry::new();
    let fresh = reg.get_or_create(&repo, world).await.unwrap().unwrap();
    fresh.presence_connect(ctx.user_id);
    assert!(fresh.audio_note_entry(9_000));
    fresh.restart_audio(&repo, 9_000).await;
    let held = audio_state(&repo, world).await.playing.remove(0);
    assert_eq!(held.paused_at, Some(9_000.0), "the background waits");
    assert!(held.session_paused);

    write(fresh.clone(), session(true), session(false), 12_000).await;
    let resumed = audio_state(&repo, world).await.playing.remove(0);
    assert_eq!(resumed.paused_at, None);
    assert_eq!(resumed.started_at, 12_000.0);
}

/// The id of the first scene document of the world.
async fn first_scene(repo: &SqliteRepository, world: Uuid) -> Uuid {
    repo.query_documents(world, "scene")
        .await
        .unwrap()
        .into_iter()
        .next()
        .unwrap()
        .id
}

/// Holds the session together with its audio (`pauseAudio`), as a GM pausing for a break does.
async fn hold_session(repo: &SqliteRepository, ctx: &PermissionContext, room: &Room, world: Uuid) {
    let settings = repo
        .query_documents(world, WORLD_SETTINGS_DOC_TYPE)
        .await
        .unwrap()
        .into_iter()
        .next()
        .unwrap()
        .id;
    room.publish(
        repo,
        ctx,
        vec![Operation::Update {
            doc_id: settings,
            changes: vec![FieldChange {
                remove: false,
                path: "/engine/session".into(),
                old: serde_json::json!(null),
                new: serde_json::json!({ "paused": true, "pauseAudio": true }),
            }],
        }],
        4_000,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
}

/// The GM starts a looping sound by hand at `now` and returns its asset id.
async fn gm_starts_a_sound(
    repo: &SqliteRepository,
    ctx: &PermissionContext,
    room: &Room,
    now: i64,
) -> Uuid {
    let asset = Uuid::new_v4();
    handle_transport(
        repo,
        ctx,
        room,
        AudioOp::Play {
            playlist: None,
            asset: Some(asset.to_string()),
            track_index: None,
            channel: Some(AudioChannel::Sfx),
            gain: None,
            loop_: Some(true),
        },
        now,
    )
    .await
    .unwrap();
    asset
}

#[tokio::test]
async fn an_edit_of_the_active_list_during_a_held_pause_holds_only_what_it_starts() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let playlist = activate_background(&repo, world, &ctx, &room, playlist_doc(world)).await;
    let scene = first_scene(&repo, world).await;
    hold_session(&repo, &ctx, &room, world).await;
    let by_hand = gm_starts_a_sound(&repo, &ctx, &room, 5_000).await;
    let before = audio_state(&repo, world).await;
    assert!(before
        .playing
        .iter()
        .any(|t| t.asset == by_hand.to_string() && t.paused_at.is_none()));

    let sound = Uuid::new_v4();
    let item = |playlist: Uuid| serde_json::json!({ "kind": "playlist", "playlist": playlist, "gain": 0.6 });
    room.publish(
        &repo,
        &ctx,
        vec![Operation::Update {
            doc_id: scene,
            changes: vec![FieldChange {
                remove: false,
                path: "/engine/backgroundAudio".into(),
                old: serde_json::json!([item(playlist)]),
                new: serde_json::json!([item(playlist), { "kind": "sound", "asset": sound, "gain": 0.4 }]),
            }],
        }],
        6_000,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let after = audio_state(&repo, world).await;
    let entry = |asset: Uuid| {
        after
            .playing
            .iter()
            .find(|t| t.asset == asset.to_string())
            .unwrap()
    };
    let added = entry(sound);
    assert_eq!(
        (added.paused_at, added.session_paused),
        (Some(6_000.0), true),
        "the new sound waits"
    );
    assert_eq!(
        entry(by_hand).paused_at,
        None,
        "the sound started by hand keeps playing"
    );
    assert_eq!(after.playing.len(), 3);
}

#[tokio::test]
async fn a_scene_switch_during_a_held_pause_holds_only_the_new_background() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    activate_background(&repo, world, &ctx, &room, playlist_doc(world)).await;
    let sound = Uuid::new_v4();
    let other = scene_doc(
        world,
        vec![BackgroundAudioItem::Sound {
            asset: sound,
            gain: 0.4,
        }],
    );
    let other_id = other.id;
    repo.apply_intent(
        &ctx,
        world,
        vec![Operation::Create { doc: other }],
        3,
        WriteOrigin::Client,
    )
    .await
    .unwrap();
    let current = repo
        .query_documents(world, WORLD_SETTINGS_DOC_TYPE)
        .await
        .unwrap()
        .into_iter()
        .next()
        .unwrap();
    let settings = current.id;
    let first =
        crate::data::engine::engine_of::<crate::data::engine::WorldSettingsEngine>(&current)
            .active_scene
            .unwrap();
    hold_session(&repo, &ctx, &room, world).await;
    let by_hand = gm_starts_a_sound(&repo, &ctx, &room, 5_000).await;

    room.publish(
        &repo,
        &ctx,
        vec![Operation::Update {
            doc_id: settings,
            changes: vec![FieldChange {
                remove: false,
                path: "/engine/activeScene".into(),
                old: serde_json::json!(first),
                new: serde_json::json!(other_id),
            }],
        }],
        6_000,
        WriteOrigin::Client,
    )
    .await
    .unwrap();

    let after = audio_state(&repo, world).await;
    let entry = |asset: Uuid| {
        after
            .playing
            .iter()
            .find(|t| t.asset == asset.to_string())
            .unwrap()
    };
    assert_eq!(
        entry(sound).paused_at,
        Some(6_000.0),
        "the new background waits"
    );
    assert_eq!(
        entry(by_hand).paused_at,
        None,
        "the sound started by hand keeps playing"
    );
    assert_eq!(after.playing.len(), 2, "the old background stopped");
}

#[tokio::test]
async fn a_playlist_moves_past_a_track_whose_file_was_deleted() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let (gone, kept) = (Uuid::new_v4(), Uuid::new_v4());
    insert_audio_asset(&repo, world, kept, 5_000).await;
    let list = playlist_of(
        world,
        vec![track_of(gone), track_of(kept)],
        PlaylistMode::Sequential,
        0,
    );
    let list = create_playlist(&repo, world, &ctx, list).await;
    gm_play(&repo, &ctx, &room, list, 1_000).await;
    occupy(&room, &ctx, 1_000);

    room.sweep_audio(&repo, 1_000).await.unwrap();
    let state = audio_state(&repo, world).await;
    assert_eq!(state.playing.len(), 1);
    assert_eq!(state.playing[0].track_index, 1);
}

#[tokio::test]
async fn a_playlist_whose_files_are_all_gone_stops_instead_of_moving_on_again_and_again() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let list = playlist_of(
        world,
        vec![track_of(Uuid::new_v4()), track_of(Uuid::new_v4())],
        PlaylistMode::Sequential,
        0,
    );
    let list = create_playlist(&repo, world, &ctx, list).await;
    gm_play(&repo, &ctx, &room, list, 1_000).await;
    occupy(&room, &ctx, 1_000);

    let first = audio_state(&repo, world).await.playing[0].id;

    room.sweep_audio(&repo, 1_000).await.unwrap();
    let state = audio_state(&repo, world).await;
    assert!(state.playing.is_empty());
    assert_eq!(
        state.finished[0].track.id, first,
        "a listener who has the first track loaded hears it out"
    );
}

#[tokio::test]
async fn a_lone_and_a_soundboard_sound_whose_file_was_deleted_are_removed() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let gone = Uuid::new_v4();
    let op = AudioOp::Play {
        playlist: None,
        asset: Some(gone.to_string()),
        track_index: None,
        channel: None,
        gain: None,
        loop_: None,
    };
    handle_transport(&repo, &ctx, &room, op, 1_000)
        .await
        .unwrap();
    let board = playlist_of(world, vec![track_of(gone)], PlaylistMode::Soundboard, 0);
    let board = create_playlist(&repo, world, &ctx, board).await;
    gm_play(&repo, &ctx, &room, board, 1_000).await;
    assert_eq!(audio_state(&repo, world).await.playing.len(), 2);
    occupy(&room, &ctx, 1_000);

    room.sweep_audio(&repo, 1_000).await.unwrap();
    assert!(audio_state(&repo, world).await.playing.is_empty());
}

#[tokio::test]
async fn a_looping_sound_whose_file_was_deleted_is_removed_and_a_playlist_moves_past_it() {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let (gone, kept) = (Uuid::new_v4(), Uuid::new_v4());
    insert_audio_asset(&repo, world, kept, 5_000).await;
    let op = AudioOp::Play {
        playlist: None,
        asset: Some(gone.to_string()),
        track_index: None,
        channel: None,
        gain: None,
        loop_: Some(true),
    };
    handle_transport(&repo, &ctx, &room, op, 1_000)
        .await
        .unwrap();
    let mut looping_gone = track_of(gone);
    looping_gone.loop_ = true;
    let list = playlist_of(
        world,
        vec![looping_gone, track_of(kept)],
        PlaylistMode::Sequential,
        0,
    );
    let list = create_playlist(&repo, world, &ctx, list).await;
    gm_play(&repo, &ctx, &room, list, 1_000).await;
    occupy(&room, &ctx, 1_000);

    room.sweep_audio(&repo, 1_000).await.unwrap();
    let state = audio_state(&repo, world).await;
    assert_eq!(state.playing.len(), 1, "the lone looping sound is gone");
    assert_eq!(state.playing[0].track_index, 1);
}
