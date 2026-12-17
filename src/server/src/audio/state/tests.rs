use super::*;
use crate::data::engine::{AudioChannel, PlaylistEngine, PlaylistMode, PlaylistTrack};

fn playlist(mode: PlaylistMode, n: usize) -> PlaylistEngine {
    PlaylistEngine {
        tracks: (0..n)
            .map(|i| PlaylistTrack {
                asset: format!("a{i}"),
                name: None,
                gain: 1.0,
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

#[test]
fn play_direct_asset_with_no_playlist() {
    let state = AudioStateEngine::default();
    let op = AudioOp::Play {
        playlist: None,
        asset: Some("a1".into()),
        track_index: None,
        channel: None,
        gain: None,
        loop_: None,
    };
    let next = apply(&state, &op, 100.0, &|_| None).unwrap();
    assert_eq!(next.playing.len(), 1);
    assert_eq!(next.playing[0].asset, "a1");
    assert_eq!(next.playing[0].channel, AudioChannel::Sfx);
    assert_eq!(next.playing[0].started_at, 100.0);
}

#[test]
fn play_from_playlist_resolves_track_gain_and_channel() {
    let pl = playlist(PlaylistMode::Sequential, 3);
    let pid = uuid::Uuid::new_v4();
    let state = AudioStateEngine::default();
    let op = AudioOp::Play {
        playlist: Some(pid),
        asset: None,
        track_index: Some(1),
        channel: None,
        gain: None,
        loop_: None,
    };
    let next = apply(&state, &op, 0.0, &|id| (id == pid).then(|| pl.clone())).unwrap();
    assert_eq!(next.playing[0].asset, "a1");
    assert_eq!(next.playing[0].channel, AudioChannel::Music);
}

#[test]
fn play_over_cap_is_rejected() {
    let mut state = AudioStateEngine::default();
    for i in 0..MAX_PLAYING_TRACKS {
        state.playing.push(PlayingTrack {
            id: uuid::Uuid::new_v4(),
            playlist: None,
            track_index: 0,
            asset: format!("a{i}"),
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
        });
    }
    let op = AudioOp::Play {
        playlist: None,
        asset: Some("over".into()),
        track_index: None,
        channel: None,
        gain: None,
        loop_: None,
    };
    assert_eq!(
        apply(&state, &op, 0.0, &|_| None).unwrap_err(),
        AudioError::Cap
    );
}

#[test]
fn play_unknown_playlist_is_rejected() {
    let state = AudioStateEngine::default();
    let op = AudioOp::Play {
        playlist: Some(uuid::Uuid::new_v4()),
        asset: None,
        track_index: None,
        channel: None,
        gain: None,
        loop_: None,
    };
    assert_eq!(
        apply(&state, &op, 0.0, &|_| None).unwrap_err(),
        AudioError::UnknownPlaylist
    );
}

#[test]
fn play_nonfinite_gain_is_rejected() {
    let state = AudioStateEngine::default();
    let op = AudioOp::Play {
        playlist: None,
        asset: Some("a".into()),
        track_index: None,
        channel: None,
        gain: Some(f64::NAN),
        loop_: None,
    };
    assert_eq!(
        apply(&state, &op, 0.0, &|_| None).unwrap_err(),
        AudioError::InvalidGain
    );
}

#[test]
fn pause_then_resume_shifts_started_at_by_paused_duration() {
    let mut state = AudioStateEngine::default();
    let id = uuid::Uuid::new_v4();
    state.playing.push(PlayingTrack {
        id,
        playlist: None,
        track_index: 0,
        asset: "a".into(),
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
    });
    let paused = apply(&state, &AudioOp::Pause { id }, 1_000.0, &|_| None).unwrap();
    assert_eq!(paused.playing[0].paused_at, Some(1_000.0));
    let resumed = apply(&paused, &AudioOp::Resume { id }, 5_000.0, &|_| None).unwrap();
    assert!(resumed.playing[0].paused_at.is_none());
    // Paused for 4000ms; started_at shifts forward by that much so position keeps continuity.
    assert_eq!(resumed.playing[0].started_at, 4_000.0);
}

#[test]
fn stop_unknown_id_is_rejected() {
    let state = AudioStateEngine::default();
    assert_eq!(
        apply(
            &state,
            &AudioOp::Stop {
                id: uuid::Uuid::new_v4()
            },
            0.0,
            &|_| None
        )
        .unwrap_err(),
        AudioError::UnknownId
    );
}

#[test]
fn stop_all_clears_every_entry() {
    let mut state = AudioStateEngine::default();
    state.playing.push(PlayingTrack {
        id: uuid::Uuid::new_v4(),
        playlist: None,
        track_index: 0,
        asset: "a".into(),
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
    });
    let next = apply(&state, &AudioOp::StopAll, 0.0, &|_| None).unwrap();
    assert!(next.playing.is_empty());
}

#[test]
fn seek_rewrites_started_at_from_position() {
    let mut state = AudioStateEngine::default();
    let id = uuid::Uuid::new_v4();
    state.playing.push(PlayingTrack {
        id,
        playlist: None,
        track_index: 0,
        asset: "a".into(),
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
    });
    let next = apply(
        &state,
        &AudioOp::Seek {
            id,
            position_ms: 30_000,
        },
        100_000.0,
        &|_| None,
    )
    .unwrap();
    assert_eq!(next.playing[0].started_at, 70_000.0);
}

#[test]
fn next_sequential_advances_then_starts_over_after_the_last() {
    let pl = playlist(PlaylistMode::Sequential, 2);
    let pid = uuid::Uuid::new_v4();
    let id = uuid::Uuid::new_v4();
    let mut state = AudioStateEngine::default();
    state.playing.push(PlayingTrack {
        id,
        playlist: Some(pid),
        track_index: 0,
        asset: "a0".into(),
        channel: AudioChannel::Music,
        gain: 1.0,
        loop_: false,
        synced: false,
        fade_in_ms: 0,
        fade_out_ms: 0,
        started_at: 0.0,
        paused_at: None,
        session_paused: false,
        background_gain: None,
    });
    let lookup = |q: uuid::Uuid| (q == pid).then(|| pl.clone());
    let advanced = apply(&state, &AudioOp::Next { id }, 1.0, &lookup).unwrap();
    assert_eq!(advanced.playing[0].track_index, 1);
    assert_ne!(advanced.playing[0].id, id); // fresh id on advance
    let ended = apply(
        &advanced,
        &AudioOp::Next {
            id: advanced.playing[0].id,
        },
        2.0,
        &lookup,
    )
    .unwrap();
    assert_eq!(ended.playing[0].track_index, 0);
}

#[test]
fn next_direct_entry_with_no_playlist_just_stops() {
    let id = uuid::Uuid::new_v4();
    let mut state = AudioStateEngine::default();
    state.playing.push(PlayingTrack {
        id,
        playlist: None,
        track_index: 0,
        asset: "a".into(),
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
    });
    let next = apply(&state, &AudioOp::Next { id }, 1.0, &|_| None).unwrap();
    assert!(next.playing.is_empty());
}

#[test]
fn shuffle_order_is_deterministic_from_the_seed() {
    let pl = playlist(PlaylistMode::Shuffle, 4);
    let pid = uuid::Uuid::new_v4();
    let mut state = AudioStateEngine {
        playing: vec![],
        shuffle_seed: 42,
        finished: vec![],
    };
    let op = AudioOp::Play {
        playlist: Some(pid),
        asset: None,
        track_index: None,
        channel: None,
        gain: None,
        loop_: None,
    };
    let a = apply(&state, &op, 0.0, &|q| (q == pid).then(|| pl.clone())).unwrap();
    state.shuffle_seed = 42;
    let b = apply(&state, &op, 0.0, &|q| (q == pid).then(|| pl.clone())).unwrap();
    // Same seed, same playlist, same call shape ⇒ same resolved starting index every time.
    assert_eq!(a.playing[0].track_index, b.playing[0].track_index);
}

#[test]
fn set_gain_updates_in_place() {
    let mut state = AudioStateEngine::default();
    let id = uuid::Uuid::new_v4();
    state.playing.push(PlayingTrack {
        id,
        playlist: None,
        track_index: 0,
        asset: "a".into(),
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
    });
    let next = apply(&state, &AudioOp::SetGain { id, gain: 0.3 }, 0.0, &|_| None).unwrap();
    assert_eq!(next.playing[0].gain, 0.3);
}

#[test]
fn set_gain_nonfinite_is_rejected() {
    let mut state = AudioStateEngine::default();
    let id = uuid::Uuid::new_v4();
    state.playing.push(PlayingTrack {
        id,
        playlist: None,
        track_index: 0,
        asset: "a".into(),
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
    });
    assert_eq!(
        apply(
            &state,
            &AudioOp::SetGain {
                id,
                gain: f64::INFINITY
            },
            0.0,
            &|_| None
        )
        .unwrap_err(),
        AudioError::InvalidGain
    );
}

#[test]
fn fresh_play_sequential_starts_at_track_zero() {
    let pl = playlist(PlaylistMode::Sequential, 3);
    let pid = uuid::Uuid::new_v4();
    let state = AudioStateEngine::default();
    let op = AudioOp::Play {
        playlist: Some(pid),
        asset: None,
        track_index: None,
        channel: None,
        gain: None,
        loop_: None,
    };
    let next = apply(&state, &op, 0.0, &|q| (q == pid).then(|| pl.clone())).unwrap();
    assert_eq!(next.playing[0].track_index, 0);
    assert_eq!(next.playing[0].asset, "a0");
}

#[test]
fn prev_from_the_first_track_wraps_to_the_last() {
    let pl = playlist(PlaylistMode::Sequential, 3);
    let pid = uuid::Uuid::new_v4();
    let id = uuid::Uuid::new_v4();
    let mut state = AudioStateEngine::default();
    state.playing.push(PlayingTrack {
        id,
        playlist: Some(pid),
        track_index: 0,
        asset: "a0".into(),
        channel: AudioChannel::Music,
        gain: 1.0,
        loop_: false,
        synced: false,
        fade_in_ms: 0,
        fade_out_ms: 0,
        started_at: 0.0,
        paused_at: None,
        session_paused: false,
        background_gain: None,
    });
    let next = apply(&state, &AudioOp::Prev { id }, 1.0, &|q| {
        (q == pid).then(|| pl.clone())
    })
    .unwrap();
    assert_eq!(next.playing[0].track_index, 2);
    assert_eq!(next.playing[0].asset, "a2");
}

#[test]
fn fresh_shuffle_play_starts_at_the_seeded_first_and_advances_the_seed() {
    let pl = playlist(PlaylistMode::Shuffle, 4);
    let pid = uuid::Uuid::new_v4();
    let state = AudioStateEngine {
        playing: vec![],
        shuffle_seed: 7,
        finished: vec![],
    };
    let op = AudioOp::Play {
        playlist: Some(pid),
        asset: None,
        track_index: None,
        channel: None,
        gain: None,
        loop_: None,
    };
    let next = apply(&state, &op, 0.0, &|q| (q == pid).then(|| pl.clone())).unwrap();
    assert_eq!(
        next.playing[0].track_index,
        seeded_permutation(4, advance_seed(7))[0]
    );
    assert_ne!(next.shuffle_seed, state.shuffle_seed);
}

/// Helper: a Play op naming `pid` with every override absent.
fn op_with_playlist(pid: uuid::Uuid) -> AudioOp {
    AudioOp::Play {
        playlist: Some(pid),
        asset: None,
        track_index: None,
        channel: None,
        gain: None,
        loop_: None,
    }
}

#[test]
fn shuffle_next_walk_visits_every_track_exactly_once() {
    for (len, seed) in [(1u32, 0u32), (2, 7), (3, 1), (5, 42), (7, 0x9E37_79B9)] {
        let pl = playlist(PlaylistMode::Shuffle, len as usize);
        let pid = uuid::Uuid::new_v4();
        let lookup = |q: uuid::Uuid| (q == pid).then(|| pl.clone());
        let mut state = AudioStateEngine {
            playing: vec![],
            shuffle_seed: seed,
            finished: vec![],
        };
        // Fresh play lands on the seeded order's first element.
        let first = apply(&state, &op_with_playlist(pid), 0.0, &lookup).unwrap();
        state = first;
        let mut seen: Vec<u32> = vec![state.playing[0].track_index];
        // len - 1 Next advances complete the cycle: every track exactly once.
        for step in 1..len {
            let id = state.playing[0].id;
            state = apply(&state, &AudioOp::Next { id }, step as f64, &lookup).unwrap();
            assert_eq!(
                state.playing.len(),
                1,
                "len {len} seed {seed}: entry survives the walk"
            );
            seen.push(state.playing[0].track_index);
        }
        let mut sorted = seen.clone();
        sorted.sort_unstable();
        assert_eq!(
            sorted,
            (0..len).collect::<Vec<u32>>(),
            "len {len} seed {seed}: full walk covers the playlist"
        );
    }
}

#[test]
fn sequential_fresh_play_does_not_reseed() {
    let pl = playlist(PlaylistMode::Sequential, 3);
    let pid = uuid::Uuid::new_v4();
    let state = AudioStateEngine {
        playing: vec![],
        shuffle_seed: 99,
        finished: vec![],
    };
    let next = apply(&state, &op_with_playlist(pid), 0.0, &|q| {
        (q == pid).then(|| pl.clone())
    })
    .unwrap();
    assert_eq!(next.shuffle_seed, 99);
}

/// A `Play` op naming `playlist` with every override absent and the given `track_index`.
fn play_playlist(playlist: uuid::Uuid, track_index: Option<u32>) -> AudioOp {
    AudioOp::Play {
        playlist: Some(playlist),
        asset: None,
        track_index,
        channel: None,
        gain: None,
        loop_: None,
    }
}

/// A direct-play entry occupying one `playing` slot.
fn filler_entry(i: usize) -> PlayingTrack {
    PlayingTrack {
        id: uuid::Uuid::new_v4(),
        playlist: None,
        track_index: 0,
        asset: format!("filler{i}"),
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
    }
}

#[test]
fn soundboard_play_all_starts_every_track_in_sync() {
    let pl = playlist(PlaylistMode::Soundboard, 4);
    let pid = uuid::Uuid::new_v4();
    let next = apply(
        &AudioStateEngine::default(),
        &play_playlist(pid, None),
        50.0,
        &|id| (id == pid).then(|| pl.clone()),
    )
    .unwrap();
    assert_eq!(next.playing.len(), 4);
    for (i, entry) in next.playing.iter().enumerate() {
        assert_eq!(entry.track_index, i as u32);
        assert_eq!(entry.asset, format!("a{i}"));
        assert_eq!(entry.started_at, 50.0);
        assert_eq!(entry.playlist, Some(pid));
    }
    let mut ids: Vec<_> = next.playing.iter().map(|e| e.id).collect();
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), 4, "every layer carries its own id");
}

#[test]
fn soundboard_play_all_with_too_few_free_slots_starts_the_first_that_fit() {
    let pl = playlist(PlaylistMode::Soundboard, 4);
    let pid = uuid::Uuid::new_v4();
    let mut state = AudioStateEngine::default();
    for i in 0..MAX_PLAYING_TRACKS - 2 {
        state.playing.push(filler_entry(i));
    }
    // Two free slots, four layers: the first two start, the rest do not.
    let next = apply(&state, &play_playlist(pid, None), 0.0, &|id| {
        (id == pid).then(|| pl.clone())
    })
    .unwrap();
    assert_eq!(next.playing.len(), MAX_PLAYING_TRACKS);
    assert_eq!(next.playing[MAX_PLAYING_TRACKS - 1].asset, "a1");
}

#[test]
fn soundboard_next_stops_only_that_sound() {
    let pl = playlist(PlaylistMode::Soundboard, 3);
    let pid = uuid::Uuid::new_v4();
    let lookup = |id: uuid::Uuid| (id == pid).then(|| pl.clone());
    let state = apply(
        &AudioStateEngine::default(),
        &play_playlist(pid, None),
        0.0,
        &lookup,
    )
    .unwrap();
    let target = state.playing[1].id;
    let next = apply(&state, &AudioOp::Next { id: target }, 5.0, &lookup).unwrap();
    assert_eq!(next.playing.len(), 2);
    assert!(next.playing.iter().all(|e| e.id != target));
}

#[test]
fn soundboard_trigger_plays_the_named_track_and_track_ended_removes_it() {
    let pl = playlist(PlaylistMode::Soundboard, 3);
    let pid = uuid::Uuid::new_v4();
    let lookup = |id: uuid::Uuid| (id == pid).then(|| pl.clone());
    let state = apply(
        &AudioStateEngine::default(),
        &play_playlist(pid, Some(2)),
        0.0,
        &lookup,
    )
    .unwrap();
    assert_eq!(state.playing.len(), 1);
    assert_eq!(state.playing[0].asset, "a2");
    assert_eq!(state.playing[0].playlist, Some(pid));
    let id = state.playing[0].id;
    let ended = apply(&state, &AudioOp::TrackEnded { id }, 9.0, &lookup).unwrap();
    assert!(
        ended.playing.is_empty(),
        "a soundboard track is removed, not advanced"
    );
}

/// A playing entry of playlist `pid` at `track_index`, started at `started_at`.
fn playlist_entry(pid: uuid::Uuid, track_index: u32, started_at: f64) -> PlayingTrack {
    PlayingTrack {
        id: uuid::Uuid::new_v4(),
        playlist: Some(pid),
        track_index,
        asset: format!("a{track_index}"),
        channel: AudioChannel::Music,
        gain: 1.0,
        loop_: false,
        synced: false,
        fade_in_ms: 0,
        fade_out_ms: 0,
        started_at,
        paused_at: None,
        session_paused: false,
        background_gain: None,
    }
}

#[test]
fn soundboard_play_all_keeps_each_tracks_own_loop_setting() {
    let mut pl = playlist(PlaylistMode::Soundboard, 3);
    pl.tracks[1].loop_ = true;
    let pid = uuid::Uuid::new_v4();
    let next = apply(
        &AudioStateEngine::default(),
        &play_playlist(pid, None),
        0.0,
        &|id| (id == pid).then(|| pl.clone()),
    )
    .unwrap();
    let loops: Vec<bool> = next.playing.iter().map(|e| e.loop_).collect();
    assert_eq!(loops, vec![false, true, false]);
}

#[test]
fn stopping_a_looping_entry_starts_no_other_track() {
    let pl = playlist(PlaylistMode::Sequential, 3);
    let pid = uuid::Uuid::new_v4();
    let mut entry = playlist_entry(pid, 0, 0.0);
    entry.loop_ = true;
    let id = entry.id;
    let state = AudioStateEngine {
        playing: vec![entry],
        shuffle_seed: 0,
        finished: vec![],
    };
    let next = apply(&state, &AudioOp::Stop { id }, 5.0, &|q| {
        (q == pid).then(|| pl.clone())
    })
    .unwrap();
    assert!(next.playing.is_empty());
}

#[test]
fn next_and_prev_move_a_looping_entry_and_a_paused_entry_on() {
    let pl = playlist(PlaylistMode::Sequential, 3);
    let pid = uuid::Uuid::new_v4();
    let lookup = |q: uuid::Uuid| (q == pid).then(|| pl.clone());
    let mut looping = playlist_entry(pid, 0, 0.0);
    looping.loop_ = true;
    let looping_id = looping.id;
    let mut paused = playlist_entry(pid, 1, 0.0);
    paused.paused_at = Some(2.0);
    let paused_id = paused.id;
    let state = AudioStateEngine {
        playing: vec![looping, paused],
        shuffle_seed: 0,
        finished: vec![],
    };
    let next = apply(&state, &AudioOp::Next { id: looping_id }, 9.0, &lookup).unwrap();
    assert_eq!(next.playing[0].track_index, 1);
    assert_eq!(next.playing[0].started_at, 9.0);
    let prev = apply(&state, &AudioOp::Prev { id: paused_id }, 9.0, &lookup).unwrap();
    assert_eq!(prev.playing[1].track_index, 0);
    assert_eq!(prev.playing[1].paused_at, None, "the new track plays");
}

/// One entry started at 0 whose asset is `duration_ms` long, with the given flags.
fn timed_state(loop_: bool, paused: bool) -> (AudioStateEngine, uuid::Uuid) {
    let mut entry = playlist_entry(uuid::Uuid::new_v4(), 0, 0.0);
    entry.loop_ = loop_;
    entry.paused_at = paused.then_some(1.0);
    let id = entry.id;
    (
        AudioStateEngine {
            playing: vec![entry],
            shuffle_seed: 0,
            finished: vec![],
        },
        id,
    )
}

#[test]
fn due_ids_names_a_playing_track_once_its_length_has_passed() {
    let (state, id) = timed_state(false, false);
    assert!(due_ids(&state, 4_999.0, &|_| Some(5_000), &|_| false).is_empty());
    assert_eq!(
        due_ids(&state, 5_000.0, &|_| Some(5_000), &|_| false),
        vec![id]
    );
}

#[test]
fn due_ids_skips_looping_paused_and_unmeasured_tracks() {
    let (looping, _) = timed_state(true, false);
    let (paused, _) = timed_state(false, true);
    let (unmeasured, _) = timed_state(false, false);
    assert!(due_ids(&looping, 99_000.0, &|_| Some(5_000), &|_| false).is_empty());
    assert!(due_ids(&paused, 99_000.0, &|_| Some(5_000), &|_| false).is_empty());
    assert!(due_ids(&unmeasured, 99_000.0, &|_| None, &|_| false).is_empty());
}

#[test]
fn due_ids_starts_the_next_track_when_the_old_ones_own_fade_out_begins() {
    let (mut state, id) = timed_state(false, false);
    state.playing[0].fade_in_ms = 1_000;
    state.playing[0].fade_out_ms = 2_000;
    let due = |now: f64, length: i64, followed: bool| {
        due_ids(&state, now, &|_| Some(length), &|_| followed) == vec![id]
    };
    assert!(!due(2_999.0, 5_000, true) && due(3_000.0, 5_000, true));
    // Both fades share a track shorter than them: 1 s of fade in and 2 s of fade out of 1.5 s.
    assert!(!due(499.0, 1_500, true) && due(500.0, 1_500, true));
    // Nothing follows a soundboard's sound, so it plays to its end.
    assert!(!due(4_999.0, 5_000, false) && due(5_000.0, 5_000, false));
}

#[test]
fn every_track_starts_with_its_own_fades_or_its_playlists() {
    let pid = uuid::Uuid::new_v4();
    let mut pl = playlist(PlaylistMode::Sequential, 2);
    pl.fade_in_ms = Some(700);
    pl.fade_out_ms = None;
    pl.tracks[0].fade_out_ms = Some(0);
    let fades = |state: &AudioStateEngine| -> Vec<(u32, u32)> {
        let of = |t: &PlayingTrack| (t.fade_in_ms, t.fade_out_ms);
        state.playing.iter().map(of).collect()
    };
    let start = |pl: &PlaylistEngine, state: &AudioStateEngine, op: &AudioOp| {
        apply(state, op, 0.0, &|_| Some(pl.clone())).unwrap()
    };
    let empty = AudioStateEngine::default();
    let first = start(&pl, &empty, &play_playlist(pid, Some(0)));
    assert_eq!(fades(&first), [(700, 0)]);
    let id = first.playing[0].id;
    let second = start(&pl, &first, &AudioOp::Next { id });
    assert_eq!(fades(&second), [(700, 2_000)]);
    pl.mode = PlaylistMode::Soundboard;
    let board = start(&pl, &empty, &play_playlist(pid, None));
    assert_eq!(fades(&board), [(700, 0), (700, 2_000)]);
}

#[test]
fn a_background_entry_keeps_its_channel_and_item_volume_through_an_advance() {
    let mut pl = playlist(PlaylistMode::Sequential, 2);
    pl.tracks[1].gain = 0.5;
    let pid = uuid::Uuid::new_v4();
    let id = uuid::Uuid::new_v4();
    let mut state = AudioStateEngine::default();
    state.playing.push(PlayingTrack {
        id,
        playlist: Some(pid),
        track_index: 0,
        asset: "a0".into(),
        channel: AudioChannel::Ambience,
        gain: 0.4,
        loop_: false,
        synced: false,
        fade_in_ms: 0,
        fade_out_ms: 0,
        started_at: 0.0,
        paused_at: None,
        session_paused: false,
        background_gain: Some(0.4),
    });
    let lookup = |q: uuid::Uuid| (q == pid).then(|| pl.clone());
    for op in [AudioOp::Next { id }, AudioOp::TrackEnded { id }] {
        let advanced = apply(&state, &op, 1.0, &lookup).unwrap();
        let entry = &advanced.playing[0];
        assert_eq!(entry.track_index, 1);
        assert_eq!(
            entry.channel,
            AudioChannel::Ambience,
            "the ambience channel holds"
        );
        assert_eq!(entry.background_gain, Some(0.4));
        assert!(
            (entry.gain - 0.2).abs() < 1e-9,
            "item volume times the new track's gain"
        );
    }
}

#[test]
fn soundboard_play_all_starts_what_fits_under_the_cap() {
    let pl = playlist(PlaylistMode::Soundboard, MAX_PLAYING_TRACKS + 2);
    let pid = uuid::Uuid::new_v4();
    let op = AudioOp::Play {
        playlist: Some(pid),
        asset: None,
        track_index: None,
        channel: None,
        gain: None,
        loop_: None,
    };
    let lookup = |q: uuid::Uuid| (q == pid).then(|| pl.clone());
    let next = apply(&AudioStateEngine::default(), &op, 0.0, &lookup).unwrap();
    assert_eq!(next.playing.len(), MAX_PLAYING_TRACKS);
    assert_eq!(next.playing[0].asset, "a0", "tracks start in order");
    assert!(
        matches!(apply(&next, &op, 1.0, &lookup), Err(AudioError::Cap)),
        "a full world refuses the play"
    );
}

#[test]
fn the_cap_error_names_the_limit() {
    assert!(AudioError::Cap
        .to_string()
        .contains(&MAX_PLAYING_TRACKS.to_string()));
}

#[test]
fn pause_added_holds_an_entry_that_plays_now_but_was_paused_before() {
    let track = PlayingTrack {
        id: Uuid::new_v4(),
        playlist: None,
        track_index: 0,
        asset: Uuid::new_v4().to_string(),
        channel: AudioChannel::Ambience,
        gain: 1.0,
        loop_: true,
        synced: false,
        fade_in_ms: 0,
        fade_out_ms: 0,
        started_at: 0.0,
        paused_at: Some(2.0),
        session_paused: false,
        background_gain: Some(1.0),
    };
    let previous = AudioStateEngine {
        playing: vec![track.clone()],
        shuffle_seed: 0,
        finished: vec![],
    };
    let mut resumed = previous.clone();
    resumed.playing[0].paused_at = None;
    let held = pause_added(&resumed, &previous, 5.0);
    assert_eq!(held.playing[0].paused_at, Some(5.0));
    assert!(held.playing[0].session_paused);
}

#[test]
fn a_played_track_carries_the_synced_flag_of_its_playlist_track() {
    let mut pl = playlist(PlaylistMode::Sequential, 2);
    pl.tracks[1].synced = true;
    let pid = uuid::Uuid::new_v4();
    for (index, expected) in [(0, false), (1, true)] {
        let op = play_playlist(pid, Some(index));
        let next = apply(&AudioStateEngine::default(), &op, 0.0, &|id| {
            (id == pid).then(|| pl.clone())
        })
        .unwrap();
        assert_eq!(next.playing[0].synced, expected);
    }
}

#[test]
fn an_advance_carries_the_synced_flag_of_the_next_track() {
    let mut pl = playlist(PlaylistMode::Sequential, 2);
    pl.tracks[1].synced = true;
    let pid = uuid::Uuid::new_v4();
    let first = apply(
        &AudioStateEngine::default(),
        &play_playlist(pid, Some(0)),
        0.0,
        &|id| (id == pid).then(|| pl.clone()),
    )
    .unwrap();
    let id = first.playing[0].id;
    let next = apply(&first, &AudioOp::Next { id }, 10.0, &|id| {
        (id == pid).then(|| pl.clone())
    })
    .unwrap();
    assert!(next.playing[0].synced);
}

#[test]
fn sync_tracks_mirrors_an_edited_synced_flag_onto_the_playing_entry() {
    let mut pl = playlist(PlaylistMode::Sequential, 1);
    let pid = uuid::Uuid::new_v4();
    let first = apply(
        &AudioStateEngine::default(),
        &play_playlist(pid, Some(0)),
        0.0,
        &|id| (id == pid).then(|| pl.clone()),
    )
    .unwrap();
    assert!(!first.playing[0].synced);
    pl.tracks[0].synced = true;
    let on = sync_tracks(&first, pid, &pl, 5.0, &|_| None);
    assert!(on.playing[0].synced);
    pl.tracks[0].synced = false;
    assert!(!sync_tracks(&on, pid, &pl, 6.0, &|_| None).playing[0].synced);
}

/// A state where the five-second playlist of `pid` moved on by itself twice (entry 0 to 1 to 2) while
/// a soundboard sound ended beside it, with the ids of the three playlist entries and of the sound.
fn moved_on_twice(pid: uuid::Uuid) -> (AudioStateEngine, [uuid::Uuid; 4]) {
    let pl = playlist(PlaylistMode::Sequential, 3);
    let lookup = |q: uuid::Uuid| (q == pid).then(|| pl.clone());
    let mut state = AudioStateEngine::default();
    let first = playlist_entry(pid, 0, 0.0);
    let sound = PlayingTrack {
        playlist: None,
        ..filler_entry(9)
    };
    let (a, s) = (first.id, sound.id);
    state.playing = vec![first, sound];
    let end = |state: &AudioStateEngine, id, now| {
        apply(state, &AudioOp::TrackEnded { id }, now, &lookup).unwrap()
    };
    let state = end(&state, s, 1_000.0);
    let state = end(&state, a, 5_000.0);
    let b = state.playing[0].id;
    let state = end(&state, b, 10_000.0);
    let c = state.playing[0].id;
    (state, [a, b, c, s])
}

/// The ids `state` remembers as finished, with the entry that followed each.
fn finished_ids(state: &AudioStateEngine) -> Vec<(uuid::Uuid, Option<uuid::Uuid>)> {
    state
        .finished
        .iter()
        .map(|f| (f.track.id, f.next))
        .collect()
}

#[test]
fn a_sound_that_ends_by_itself_is_remembered_with_the_entry_that_followed_it() {
    let (state, [a, b, c, s]) = moved_on_twice(uuid::Uuid::new_v4());
    assert_eq!(
        finished_ids(&state),
        vec![(s, None), (a, Some(b)), (b, Some(c))]
    );
}

#[test]
fn a_press_forgets_what_came_before_its_entry_and_no_other_sound() {
    let pid = uuid::Uuid::new_v4();
    let pl = playlist(PlaylistMode::Sequential, 3);
    let (state, [_, _, c, s]) = moved_on_twice(pid);
    for op in [
        AudioOp::Stop { id: c },
        AudioOp::Next { id: c },
        AudioOp::Prev { id: c },
        AudioOp::Seek {
            id: c,
            position_ms: 1_000,
        },
    ] {
        let next = apply(&state, &op, 11_000.0, &|_| Some(pl.clone())).unwrap();
        assert_eq!(finished_ids(&next), vec![(s, None)], "{op:?}");
    }
}

#[test]
fn stop_all_forgets_every_finished_sound_when_nothing_is_playing() {
    let (mut state, _) = moved_on_twice(uuid::Uuid::new_v4());
    state.playing.clear();
    let next = apply(&state, &AudioOp::StopAll, 0.0, &|_| None).unwrap();
    assert_ne!(next, state);
    assert!(next.finished.is_empty());
}

#[test]
fn pause_and_resume_cover_what_came_before_the_entry() {
    let (state, [a, b, c, s]) = moved_on_twice(uuid::Uuid::new_v4());
    let paused = apply(&state, &AudioOp::Pause { id: c }, 11_000.0, &|_| None).unwrap();
    let held = |state: &AudioStateEngine, id| {
        let f = state.finished.iter().find(|f| f.track.id == id).unwrap();
        (f.track.paused_at, f.track.started_at)
    };
    assert_eq!(held(&paused, a), (Some(11_000.0), 0.0));
    assert_eq!(held(&paused, b), (Some(11_000.0), 5_000.0));
    assert_eq!(held(&paused, s).0, None, "another sound plays on");
    let resumed = apply(&paused, &AudioOp::Resume { id: c }, 911_000.0, &|_| None).unwrap();
    assert_eq!(held(&resumed, a), (None, 900_000.0));
}

#[test]
fn the_session_pause_covers_every_finished_sound() {
    let (state, _) = moved_on_twice(uuid::Uuid::new_v4());
    let paused = pause_all(&state, 11_000.0);
    assert!(paused
        .finished
        .iter()
        .all(|f| f.track.session_paused && f.track.paused_at == Some(11_000.0)));
    let resumed = resume_all(&paused, 12_000.0);
    assert!(resumed.finished.iter().all(|f| f.track.paused_at.is_none()));
}

#[test]
fn a_synced_track_forgets_what_came_before_it() {
    let pid = uuid::Uuid::new_v4();
    let (state, [_, _, c, s]) = moved_on_twice(pid);
    let mut pl = playlist(PlaylistMode::Sequential, 3);
    for track in &mut pl.tracks {
        track.synced = true;
    }
    let ticked = sync_tracks(&state, pid, &pl, 11_000.0, &|_| None);
    assert_eq!(finished_ids(&ticked), vec![(s, None)]);
    let ended = AudioOp::TrackEnded { id: c };
    let moved = apply(&state, &ended, 15_000.0, &|_| Some(pl.clone())).unwrap();
    assert_eq!(finished_ids(&moved), vec![(s, None)]);
}

#[test]
fn past_the_cap_the_oldest_record_is_forgotten() {
    let mut finished = Vec::new();
    let sounds: Vec<_> = (0..=MAX_FINISHED_TRACKS).map(filler_entry).collect();
    for sound in &sounds {
        remember(&mut finished, sound.clone(), None);
    }
    assert_eq!(finished.len(), MAX_FINISHED_TRACKS);
    assert_eq!(finished[0].track.id, sounds[1].id);
}

#[test]
fn an_effect_nobody_can_still_hear_is_forgotten_and_a_track_or_a_held_effect_is_not() {
    let music = PlayingTrack {
        channel: AudioChannel::Music,
        ..filler_entry(0)
    };
    let held = PlayingTrack {
        paused_at: Some(500.0),
        ..filler_entry(1)
    };
    let mut state = AudioStateEngine::default();
    for sound in [music.clone(), held.clone(), filler_entry(2)] {
        remember(&mut state.finished, sound, None);
    }
    // A listener can start the 1 s effect 5 s after its trigger; one that looped may be up to one
    // more pass behind.
    forget_unheard(&mut state, 7_000.0, &|_| Some(1_000), 5_000.0);
    assert_eq!(state.finished.len(), 3);
    forget_unheard(&mut state, 7_001.0, &|_| Some(1_000), 5_000.0);
    let left: Vec<_> = state.finished.iter().map(|f| f.track.id).collect();
    assert_eq!(left, vec![music.id, held.id]);
}

#[test]
fn pause_added_holds_a_finished_track_that_was_held_before() {
    let (state, [a, ..]) = moved_on_twice(uuid::Uuid::new_v4());
    let previous = pause_all(&state, 11_000.0);
    let mut resumed = previous.clone();
    resume_where(&mut resumed, 12_000.0, |_| true);
    let held = pause_added(&resumed, &previous, 12_000.0);
    let first = held.finished.iter().find(|f| f.track.id == a).unwrap();
    assert_eq!(first.track.paused_at, Some(12_000.0));
    assert!(first.track.session_paused);
}
