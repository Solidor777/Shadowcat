use super::*;
use crate::data::engine::PlaylistTrack;

/// A playlist of `n` tracks in `mode` whose track `i` plays the asset `Uuid::from_u128(i + 1)`
/// at gain 0.5.
fn playlist(mode: PlaylistMode, n: u128) -> PlaylistEngine {
    PlaylistEngine {
        tracks: (1..=n)
            .map(|i| PlaylistTrack {
                asset: Uuid::from_u128(i).to_string(),
                name: None,
                gain: 0.5,
                loop_: false,
                synced: false,
                fade_in_ms: None,
                fade_out_ms: None,
            })
            .collect(),
        mode,
        channel: AudioChannel::Music,
        fade_in_ms: Some(0),
        fade_out_ms: Some(0),
    }
}

/// A playlist item.
fn pl_item(playlist: Uuid, gain: f64) -> BackgroundAudioItem {
    BackgroundAudioItem::Playlist { playlist, gain }
}

/// A single-sound item.
fn snd_item(n: u128, gain: f64) -> BackgroundAudioItem {
    BackgroundAudioItem::Sound {
        asset: Uuid::from_u128(n),
        gain,
    }
}

#[test]
fn a_new_item_starts_on_the_ambience_channel_and_a_sound_loops() {
    let pid = Uuid::new_v4();
    let lists = HashMap::from([(pid, playlist(PlaylistMode::Sequential, 2))]);
    let after = [snd_item(9, 0.7), pl_item(pid, 0.6)];
    let out = sync(
        &AudioStateEngine::default(),
        &[],
        &after,
        &lists,
        5.0,
        false,
    );
    assert_eq!(out.skipped, 0);
    let [sound, track] = &out.state.playing[..] else {
        panic!("two entries expected");
    };
    assert!(sound.loop_ && sound.playlist.is_none());
    assert_eq!(sound.channel, AudioChannel::Ambience);
    assert_eq!((sound.gain, sound.background_gain), (0.7, Some(0.7)));
    assert_eq!(track.channel, AudioChannel::Ambience);
    assert!((track.gain - 0.3).abs() < 1e-9);
    assert_eq!(track.background_gain, Some(0.6));
}

#[test]
fn a_soundboard_item_starts_every_sound_and_reports_the_ones_that_do_not_fit() {
    let pid = Uuid::new_v4();
    let lists = HashMap::from([(pid, playlist(PlaylistMode::Soundboard, 18))]);
    let out = sync(
        &AudioStateEngine::default(),
        &[],
        &[pl_item(pid, 1.0)],
        &lists,
        0.0,
        false,
    );
    assert_eq!(out.state.playing.len(), MAX_PLAYING_TRACKS);
    assert_eq!(out.skipped, 2);
}

#[test]
fn an_item_on_both_lists_keeps_its_entries_and_takes_the_new_volume() {
    let pid = Uuid::new_v4();
    let lists = HashMap::from([(pid, playlist(PlaylistMode::Sequential, 2))]);
    let before = [pl_item(pid, 0.6), snd_item(9, 0.5)];
    let first = sync(
        &AudioStateEngine::default(),
        &[],
        &before,
        &lists,
        0.0,
        false,
    )
    .state;
    let after = [pl_item(pid, 0.2), snd_item(9, 0.5)];
    let out = sync(&first, &before, &after, &lists, 1.0, false);
    assert_eq!(
        out.state.playing.iter().map(|t| t.id).collect::<Vec<_>>(),
        first.playing.iter().map(|t| t.id).collect::<Vec<_>>()
    );
    assert!((out.state.playing[0].gain - 0.1).abs() < 1e-9);
    assert_eq!(out.state.playing[0].background_gain, Some(0.2));
}

#[test]
fn an_item_that_ended_or_was_stopped_by_hand_does_not_restart_while_it_stays() {
    let list = [snd_item(9, 0.5)];
    let first = sync(
        &AudioStateEngine::default(),
        &[],
        &list,
        &HashMap::new(),
        0.0,
        false,
    )
    .state;
    let mut stopped = first.clone();
    stopped.playing.clear();
    let out = sync(&stopped, &list, &list, &HashMap::new(), 1.0, false);
    assert!(out.state.playing.is_empty());
}

/// The state after the GM starts track `track_index` (`None` = as the mode says) of the playlist
/// `pid` by hand at 0.
fn started_by_hand(
    lists: &HashMap<Uuid, PlaylistEngine>,
    pid: Uuid,
    track_index: Option<u32>,
) -> AudioStateEngine {
    let op = AudioOp::Play {
        playlist: Some(pid),
        asset: None,
        track_index,
        channel: None,
        gain: None,
        loop_: None,
    };
    let lookup = |id: Uuid| lists.get(&id).cloned();
    apply(&AudioStateEngine::default(), &op, 0.0, &lookup).unwrap()
}

#[test]
fn a_scene_does_not_start_a_playlist_the_gm_plays_by_hand_and_leaving_it_keeps_the_gms() {
    let pid = Uuid::new_v4();
    for mode in [PlaylistMode::Sequential, PlaylistMode::Shuffle] {
        let lists = HashMap::from([(pid, playlist(mode, 2))]);
        let state = started_by_hand(&lists, pid, None);
        let list = [pl_item(pid, 0.6), snd_item(9, 0.5)];
        let entered = sync(&state, &[], &list, &lists, 1.0, true).state;
        assert_eq!(entered.playing.len(), 2, "the GM's entry and the sound");
        assert_eq!(entered.playing[0], state.playing[0]);
        let left = sync(&entered, &list, &[], &lists, 2.0, true).state;
        assert_eq!(left.playing, state.playing);
    }
}

#[test]
fn a_scene_starts_the_soundboard_sounds_the_gm_does_not_play_by_hand() {
    let pid = Uuid::new_v4();
    let lists = HashMap::from([(pid, playlist(PlaylistMode::Soundboard, 3))]);
    let state = started_by_hand(&lists, pid, Some(1));
    let entered = sync(&state, &[], &[pl_item(pid, 0.6)], &lists, 1.0, true).state;
    let tracks: Vec<u32> = entered.playing.iter().map(|t| t.track_index).collect();
    assert_eq!(tracks, vec![1, 0, 2]);
}

#[test]
fn an_item_whose_playlist_is_missing_is_skipped_without_a_notice() {
    let out = sync(
        &AudioStateEngine::default(),
        &[],
        &[pl_item(Uuid::new_v4(), 1.0)],
        &HashMap::new(),
        0.0,
        false,
    );
    assert!(out.state.playing.is_empty());
    assert_eq!(out.skipped, 0);
}

#[test]
fn a_scene_switch_starts_an_item_on_both_lists_that_is_not_playing() {
    let list = [snd_item(9, 0.5), snd_item(8, 0.4)];
    let mut state = sync(
        &AudioStateEngine::default(),
        &[],
        &list,
        &HashMap::new(),
        0.0,
        true,
    )
    .state;
    state
        .playing
        .retain(|t| t.asset != Uuid::from_u128(9).to_string());
    let out = sync(&state, &list, &list, &HashMap::new(), 1.0, true);
    assert_eq!(
        out.state.playing.len(),
        2,
        "the stopped shared item starts again"
    );
}

#[test]
fn an_edit_keeps_the_live_volume_of_an_item_whose_volume_did_not_change() {
    let list = [snd_item(9, 0.5)];
    let mut state = sync(
        &AudioStateEngine::default(),
        &[],
        &list,
        &HashMap::new(),
        0.0,
        false,
    )
    .state;
    state.playing[0].gain = 0.1;
    let after = [snd_item(9, 0.5), snd_item(8, 0.4)];
    let edited = sync(&state, &list, &after, &HashMap::new(), 1.0, false).state;
    assert_eq!(edited.playing[0].gain, 0.1, "the Now slider's volume stays");
    assert_eq!(edited.playing.len(), 2, "the added item starts");
    let switched = sync(&state, &list, &after, &HashMap::new(), 1.0, true).state;
    assert_eq!(
        switched.playing[0].gain, 0.5,
        "a scene switch takes the list volume"
    );
}

#[test]
fn a_scene_switch_resumes_a_shared_item_the_gm_paused_and_an_edit_does_not() {
    let list = [snd_item(9, 0.5)];
    let mut state = sync(
        &AudioStateEngine::default(),
        &[],
        &list,
        &HashMap::new(),
        0.0,
        true,
    )
    .state;
    state.playing[0].paused_at = Some(2.0);
    let edited = sync(&state, &list, &list, &HashMap::new(), 5.0, false).state;
    assert_eq!(
        edited.playing[0].paused_at,
        Some(2.0),
        "an edit leaves it paused"
    );
    let switched = sync(&state, &list, &list, &HashMap::new(), 5.0, true).state;
    assert_eq!(switched.playing[0].paused_at, None);
    assert_eq!(
        switched.playing[0].started_at, 3.0,
        "it continues from where it stopped"
    );
}

#[test]
fn leaving_a_scene_forgets_its_finished_sounds_and_keeps_the_gms() {
    let pid = Uuid::new_v4();
    let lists = HashMap::from([(pid, playlist(PlaylistMode::Soundboard, 1))]);
    let list = [pl_item(pid, 0.6)];
    let mut state = sync(&AudioStateEngine::default(), &[], &list, &lists, 0.0, false).state;
    let lookup = |id: Uuid| lists.get(&id).cloned();
    let by_hand = AudioOp::Play {
        playlist: Some(pid),
        asset: None,
        track_index: None,
        channel: None,
        gain: None,
        loop_: None,
    };
    state = apply(&state, &by_hand, 0.0, &lookup).unwrap();
    let kept = state.playing[1].id;
    for id in [state.playing[0].id, kept] {
        state = apply(&state, &AudioOp::TrackEnded { id }, 5.0, &lookup).unwrap();
    }
    assert_eq!(state.finished.len(), 2);
    let left = sync(&state, &list, &[], &lists, 6.0, true).state;
    assert_eq!(left.finished.len(), 1);
    assert_eq!(left.finished[0].track.id, kept);
}
