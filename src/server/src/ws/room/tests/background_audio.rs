//! These tests cover the active scene's background audio list: starting with the scene, switching
//! between scenes that share an item, live edits of the list, the cap notice and the session hold.

use super::audio_transport::{
    audio_state, playlist_doc, playlist_of, scene_doc, seeded_room, track_of,
};
use super::*;
use crate::audio::transport::{handle_transport, TransportError};
use crate::data::command::{FieldChange, Operation, WriteOrigin};
use crate::data::engine::{
    AudioChannel, BackgroundAudioItem, PlaylistMode, WORLD_SETTINGS_DOC_TYPE,
};
use crate::ws::protocol::{AudioOp, ServerMsg};

/// A world with its room, the GM context and the world-settings document id.
struct Fixture {
    /// The repository holding the world.
    repo: SqliteRepository,
    /// The world id.
    world: Uuid,
    /// The GM context that writes every document.
    ctx: PermissionContext,
    /// The world's open room.
    room: std::sync::Arc<Room>,
    /// The world-settings document id.
    settings: Uuid,
}

/// Seeds a world and opens its room.
async fn fixture() -> Fixture {
    let (repo, world, ctx) = repo_with_world().await;
    let room = seeded_room(&repo, world, &ctx).await;
    let settings = repo
        .query_documents(world, WORLD_SETTINGS_DOC_TYPE)
        .await
        .unwrap()
        .remove(0)
        .id;
    Fixture {
        repo,
        world,
        ctx,
        room,
        settings,
    }
}

impl Fixture {
    /// Creates `docs` in one commit.
    async fn create(&self, docs: Vec<crate::data::document::Document>) {
        self.repo
            .apply_intent(
                &self.ctx,
                self.world,
                docs.into_iter()
                    .map(|doc| Operation::Create { doc })
                    .collect(),
                1,
                WriteOrigin::Client,
            )
            .await
            .unwrap();
    }

    /// Publishes one field change on `doc` at `now`.
    async fn change(
        &self,
        doc: Uuid,
        path: &str,
        old: serde_json::Value,
        new: serde_json::Value,
        now: i64,
    ) {
        self.room
            .publish(
                &self.repo,
                &self.ctx,
                vec![Operation::Update {
                    doc_id: doc,
                    changes: vec![FieldChange {
                        path: path.into(),
                        old,
                        new,
                        remove: false,
                    }],
                }],
                now,
                WriteOrigin::Client,
            )
            .await
            .unwrap();
    }

    /// Makes `to` the active scene (`from` is the one it replaces).
    async fn activate(&self, from: Option<Uuid>, to: Option<Uuid>, now: i64) {
        let id = |v: Option<Uuid>| v.map_or(serde_json::Value::Null, |u| u.to_string().into());
        self.change(self.settings, "/engine/activeScene", id(from), id(to), now)
            .await;
    }

    /// Replaces `scene`'s background list `old` with `new` at `now`.
    async fn edit_list(
        &self,
        scene: Uuid,
        old: &[BackgroundAudioItem],
        new: &[BackgroundAudioItem],
        now: i64,
    ) {
        self.change(
            scene,
            "/engine/backgroundAudio",
            serde_json::to_value(old).unwrap(),
            serde_json::to_value(new).unwrap(),
            now,
        )
        .await;
    }

    /// The `audio-state` entries now playing.
    async fn playing(&self) -> Vec<crate::data::engine::PlayingTrack> {
        audio_state(&self.repo, self.world).await.playing
    }

    /// A GM Play of `playlist` as a whole, at `now`.
    async fn play_by_hand(&self, playlist: Uuid, now: i64) -> Result<(), TransportError> {
        let op = AudioOp::Play {
            playlist: Some(playlist),
            asset: None,
            track_index: None,
            channel: None,
            gain: None,
            loop_: None,
        };
        handle_transport(&self.repo, &self.ctx, &self.room, op, now).await
    }
}

/// A playlist item at `gain`.
fn list_playlist(playlist: Uuid, gain: f64) -> BackgroundAudioItem {
    BackgroundAudioItem::Playlist { playlist, gain }
}

/// A single-sound item at `gain`.
fn list_sound(asset: Uuid, gain: f64) -> BackgroundAudioItem {
    BackgroundAudioItem::Sound { asset, gain }
}

/// Every `AudioError` text broadcast to `rx` so far.
fn notices(rx: &mut tokio::sync::broadcast::Receiver<RoomEvent>) -> Vec<String> {
    let mut out = Vec::new();
    while let Ok(event) = rx.try_recv() {
        if let RoomEvent::Other(msg) = event {
            if let ServerMsg::AudioError { reason } = &*msg {
                out.push(reason.clone());
            }
        }
    }
    out
}

#[tokio::test]
async fn a_scene_switch_keeps_a_shared_item_playing_and_swaps_the_rest() {
    let f = fixture().await;
    let playlist = playlist_doc(f.world);
    let shared = playlist.id;
    let (one, two) = (Uuid::from_u128(1), Uuid::from_u128(2));
    let a = scene_doc(
        f.world,
        vec![list_playlist(shared, 0.6), list_sound(one, 0.5)],
    );
    let b = scene_doc(
        f.world,
        vec![list_playlist(shared, 0.3), list_sound(two, 0.5)],
    );
    let (a_id, b_id) = (a.id, b.id);
    f.create(vec![playlist, a, b]).await;

    f.activate(None, Some(a_id), 2).await;
    let first = f.playing().await;
    assert_eq!(first.len(), 2);
    let kept = first
        .iter()
        .find(|t| t.playlist == Some(shared))
        .unwrap()
        .id;

    f.activate(Some(a_id), Some(b_id), 3).await;
    let now = f.playing().await;
    assert_eq!(now.len(), 2);
    let playlist_entry = now.iter().find(|t| t.playlist == Some(shared)).unwrap();
    assert_eq!(playlist_entry.id, kept, "the shared item is not restarted");
    assert_eq!(playlist_entry.background_gain, Some(0.3));
    assert!(
        (playlist_entry.gain - 0.24).abs() < 1e-9,
        "item volume times the track's own"
    );
    assert!(
        now.iter().all(|t| t.asset != one.to_string()),
        "the first scene's own sound stopped"
    );
    let sound = now.iter().find(|t| t.asset == two.to_string()).unwrap();
    assert!(sound.loop_, "a single sound always loops");
    assert_eq!(sound.channel, AudioChannel::Ambience);
}

#[tokio::test]
async fn an_edit_of_the_active_list_adds_changes_and_removes_without_restarting_the_rest() {
    let f = fixture().await;
    let playlist = playlist_doc(f.world);
    let pid = playlist.id;
    let sound = Uuid::from_u128(7);
    let list = vec![list_playlist(pid, 0.6)];
    let scene = scene_doc(f.world, list.clone());
    let sid = scene.id;
    f.create(vec![playlist, scene]).await;
    f.activate(None, Some(sid), 2).await;
    let id = f.playing().await[0].id;

    let added = vec![list_playlist(pid, 0.6), list_sound(sound, 0.5)];
    f.edit_list(sid, &list, &added, 3).await;
    let now = f.playing().await;
    assert_eq!(now.len(), 2, "the added item starts");
    assert_eq!(
        now.iter().find(|t| t.playlist == Some(pid)).unwrap().id,
        id,
        "an unchanged item keeps playing"
    );

    let louder = vec![list_playlist(pid, 0.2), list_sound(sound, 0.5)];
    f.edit_list(sid, &added, &louder, 4).await;
    let entry = f
        .playing()
        .await
        .into_iter()
        .find(|t| t.playlist == Some(pid))
        .unwrap();
    assert_eq!(entry.id, id);
    assert!(
        (entry.gain - 0.16).abs() < 1e-9,
        "the new volume applies to what plays"
    );

    let only_sound = vec![list_sound(sound, 0.5)];
    f.edit_list(sid, &louder, &only_sound, 5).await;
    let now = f.playing().await;
    assert_eq!(now.len(), 1, "the removed item stops");
    assert_eq!(now[0].asset, sound.to_string());
}

#[tokio::test]
async fn leaving_a_scene_stops_only_what_its_list_started() {
    let f = fixture().await;
    let by_hand = playlist_doc(f.world);
    let hand_id = by_hand.id;
    let playlist = playlist_doc(f.world);
    let scene = scene_doc(f.world, vec![list_playlist(playlist.id, 0.6)]);
    let sid = scene.id;
    f.create(vec![by_hand, playlist, scene]).await;
    f.play_by_hand(hand_id, 1_000).await.unwrap();

    f.activate(None, Some(sid), 2).await;
    assert_eq!(
        f.playing().await.len(),
        2,
        "the list starts its playlist beside the hand-started one"
    );

    f.activate(Some(sid), None, 3).await;
    let left = f.playing().await;
    assert_eq!(left.len(), 1);
    assert_eq!(
        left[0].playlist,
        Some(hand_id),
        "the hand-started entry keeps playing"
    );
}

#[tokio::test]
async fn a_background_that_does_not_fit_under_the_cap_starts_in_part_and_tells_the_gm() {
    let f = fixture().await;
    let tracks = (1..=15).map(|i| track_of(Uuid::from_u128(i))).collect();
    let board = playlist_of(f.world, tracks, PlaylistMode::Soundboard, 0);
    let board_id = board.id;
    let scene = scene_doc(
        f.world,
        vec![
            list_sound(Uuid::from_u128(100), 0.5),
            list_sound(Uuid::from_u128(101), 0.5),
        ],
    );
    let sid = scene.id;
    f.create(vec![board, scene]).await;
    f.play_by_hand(board_id, 1_000).await.unwrap();
    assert_eq!(f.playing().await.len(), 15);

    let (mut rx, _) = f.room.subscribe();
    f.activate(None, Some(sid), 2).await;
    let now = f.playing().await;
    assert_eq!(now.len(), 16, "the first sound fits, the second does not");
    assert_eq!(
        now.iter().filter(|t| t.background_gain.is_some()).count(),
        1
    );
    let told = notices(&mut rx);
    assert_eq!(told.len(), 1);
    assert!(
        told[0].contains("16") && told[0].contains("1 background sound"),
        "{told:?}"
    );
}

#[tokio::test]
async fn play_all_on_a_soundboard_starts_what_fits_and_names_the_limit() {
    let f = fixture().await;
    let tracks = (1..=18).map(|i| track_of(Uuid::from_u128(i))).collect();
    let board = playlist_of(f.world, tracks, PlaylistMode::Soundboard, 0);
    let board_id = board.id;
    f.create(vec![board]).await;

    let err = f.play_by_hand(board_id, 1_000).await.unwrap_err();
    assert!(
        matches!(
            err,
            TransportError::Op(crate::audio::state::AudioError::Cap)
        ),
        "the shortfall is reported"
    );
    assert!(err.to_string().contains("16"), "{err}");
    assert_eq!(f.playing().await.len(), 16, "what fits has started");
}

#[tokio::test]
async fn a_background_that_starts_while_the_session_holds_audio_waits_for_the_resume() {
    let f = fixture().await;
    let playlist = playlist_doc(f.world);
    let scene = scene_doc(f.world, vec![list_playlist(playlist.id, 0.6)]);
    let sid = scene.id;
    f.create(vec![playlist, scene]).await;
    let held = serde_json::json!({ "paused": true, "pauseAudio": true });
    f.change(
        f.settings,
        "/engine/session",
        serde_json::json!(null),
        held.clone(),
        2,
    )
    .await;

    f.activate(None, Some(sid), 3).await;
    let entry = f.playing().await.remove(0);
    assert_eq!(entry.paused_at, Some(3.0));
    assert!(entry.session_paused);

    f.change(
        f.settings,
        "/engine/session",
        held,
        serde_json::json!({ "paused": false, "pauseAudio": true }),
        4,
    )
    .await;
    assert_eq!(
        f.playing().await[0].paused_at,
        None,
        "the resume makes it audible"
    );
}
