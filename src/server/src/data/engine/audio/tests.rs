use super::*;

/// A distinct, valid asset-ref UUID string derived from `i` — every track/entry fixture in
/// this file needs one, since `PlaylistTrack.asset`/`PlayingTrack.asset` are format-checked
/// by `validate_asset_ref` (a placeholder like `"a0"` fails ingress).
fn test_asset(i: usize) -> String {
    format!("00000000-0000-0000-0000-{i:012}")
}

#[test]
fn playlist_engine_rejects_over_cap_tracks() {
    let tracks = (0..=MAX_PLAYLIST_TRACKS)
        .map(|i| PlaylistTrack {
            asset: test_asset(i),
            name: None,
            gain: 1.0,
            loop_: false,
            synced: false,
            fade_in_ms: None,
            fade_out_ms: None,
        })
        .collect();
    let playlist = PlaylistEngine {
        tracks,
        mode: PlaylistMode::Sequential,
        channel: AudioChannel::Music,
        fade_in_ms: Some(0),
        fade_out_ms: Some(0),
        start_gain: None,
    };
    assert!(playlist.validate().is_err());
}

#[test]
fn playlist_engine_rejects_empty_asset_id() {
    let playlist = PlaylistEngine {
        tracks: vec![PlaylistTrack {
            asset: String::new(),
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
    };
    assert!(playlist.validate().is_err());
}

#[test]
fn playlist_engine_rejects_nonfinite_gain() {
    let playlist = PlaylistEngine {
        tracks: vec![PlaylistTrack {
            asset: test_asset(0),
            name: None,
            gain: f64::NAN,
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
    assert!(playlist.validate().is_err());
}

#[test]
fn playlist_engine_rejects_over_cap_fade() {
    let playlist = PlaylistEngine {
        tracks: vec![],
        mode: PlaylistMode::Sequential,
        channel: AudioChannel::Music,
        fade_in_ms: Some(MAX_PLAYLIST_FADE_MS + 1),
        fade_out_ms: Some(MAX_PLAYLIST_FADE_MS + 1),
        start_gain: None,
    };
    assert!(playlist.validate().is_err());
}

#[test]
fn playlist_engine_rejects_a_tracks_over_cap_fade() {
    let mut playlist = fading(AudioChannel::Music, None);
    assert!(playlist.validate().is_ok());
    playlist.tracks[0].fade_out_ms = Some(MAX_PLAYLIST_FADE_MS + 1);
    assert!(playlist.validate().is_err());
}

#[test]
fn playlist_engine_rejects_a_starting_volume_outside_zero_to_one() {
    let mut playlist = fading(AudioChannel::Music, None);
    for (gain, ok) in [(0.0, true), (1.0, true), (1.1, false), (f64::NAN, false)] {
        playlist.start_gain = Some(gain);
        assert_eq!(playlist.validate().is_ok(), ok, "{gain}");
    }
}

/// A one-track playlist on `channel` whose fade in is `fade_in_ms` and whose fade out is not set.
fn fading(channel: AudioChannel, fade_in_ms: Option<u32>) -> PlaylistEngine {
    PlaylistEngine {
        tracks: vec![PlaylistTrack {
            asset: test_asset(0),
            name: None,
            gain: 1.0,
            loop_: false,
            synced: false,
            fade_in_ms: None,
            fade_out_ms: None,
        }],
        mode: PlaylistMode::Sequential,
        channel,
        fade_in_ms,
        fade_out_ms: None,
        start_gain: None,
    }
}

#[test]
fn a_playlist_fades_by_its_channel_until_the_gm_sets_a_time() {
    let fades = |pl: PlaylistEngine| pl.fades(&pl.tracks[0]);
    assert_eq!(fades(fading(AudioChannel::Music, None)), (2_000, 2_000));
    assert_eq!(fades(fading(AudioChannel::Ambience, None)), (2_000, 2_000));
    assert_eq!(fades(fading(AudioChannel::Sfx, None)), (0, 0));
    assert_eq!(fades(fading(AudioChannel::Sfx, Some(500))), (500, 0));
    assert_eq!(fades(fading(AudioChannel::Music, Some(0))), (0, 2_000));
}

#[test]
fn audio_state_engine_rejects_over_cap_playing() {
    let playing = (0..=MAX_PLAYING_TRACKS)
        .map(|i| PlayingTrack {
            id: uuid::Uuid::new_v4(),
            playlist: None,
            track_index: 0,
            asset: test_asset(i),
            channel: AudioChannel::Sfx,
            gain: 1.0,
            loop_: false,
            synced: false,
            fade_in_ms: 0,
            fade_out_ms: 0,
            started_at: 0.0,
            paused_at: None,
            session_paused: false,
            background_gain: None,
        })
        .collect();
    let state = AudioStateEngine {
        playing,
        shuffle_seed: 0,
        finished: vec![],
    };
    assert!(state.validate().is_err());
}

#[test]
fn audio_state_engine_default_is_empty_and_valid() {
    let state = AudioStateEngine::default();
    assert!(state.playing.is_empty());
    assert!(state.validate().is_ok());
}
