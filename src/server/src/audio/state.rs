//! The pure `audio-state` transport engine: every `AudioOp` reduces to a fresh `AudioStateEngine`.
//!
//! The reduction is deterministic and performs no I/O, the same posture `combat::transition`'s pure
//! functions take, so the caller pre-fetches the playlist and commits the result itself. `due_ids`
//! names the entries that have played to their end; the caller then takes `advance_ended` for each.

use std::fmt;

use uuid::Uuid;

use crate::data::engine::{
    AudioChannel, AudioStateEngine, FinishedTrack, PlayingTrack, PlaylistEngine, PlaylistMode,
    PlaylistTrack, MAX_FINISHED_TRACKS, MAX_PLAYING_TRACKS,
};
use crate::ws::protocol::AudioOp;

/// Why an `AudioOp` was refused. Player-presentable via `Display`.
///
/// # Examples
///
/// ```
/// use shadowcat::audio::state::AudioError;
///
/// assert_eq!(AudioError::UnknownId.to_string(), "no such playing track");
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AudioError {
    /// The op named a `PlayingTrack.id` that does not exist in the current state (already
    /// stopped, already advanced past, or never existed).
    UnknownId,
    /// `AudioOp::Play` named a `playlist` id the caller could not resolve.
    UnknownPlaylist,
    /// The playlist named by `AudioOp::Play` has no tracks to play.
    EmptyPlaylist,
    /// The resulting `playing` set would exceed `MAX_PLAYING_TRACKS`.
    Cap,
    /// A gain value was non-finite.
    InvalidGain,
}

impl fmt::Display for AudioError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            AudioError::UnknownId => "no such playing track",
            AudioError::UnknownPlaylist => "no such playlist",
            AudioError::EmptyPlaylist => "that playlist has no tracks",
            AudioError::Cap => {
                return write!(
                    f,
                    "a world plays at most {MAX_PLAYING_TRACKS} sounds at once"
                )
            }
            AudioError::InvalidGain => "gain must be a finite number",
        })
    }
}

/// Advance `seed` one step — the LCG `AudioOp::Play` applies to `AudioStateEngine.shuffle_seed`
/// on a fresh Shuffle play, so a world's shuffle order does not repeat identically forever.
/// The seed is still the only input to the order itself, so every client reproduces the
/// current walk from the committed seed exactly.
///
/// # Examples
///
/// ```
/// use shadowcat::audio::state::advance_seed;
///
/// assert_ne!(advance_seed(0), 0);
/// assert_eq!(advance_seed(advance_seed(7)), advance_seed(advance_seed(7)));
/// ```
pub fn advance_seed(seed: u32) -> u32 {
    seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223)
}

/// The seeded shuffle order over `len` track indices: a Fisher–Yates permutation driven by a
/// splitmix32 stream seeded from `shuffle_seed` — deterministic and reproducible by every
/// client from the same seed, never a per-client `Math.random()`, and never the degenerate
/// rotation (seed + ordinal) % len produces (it short-cycles when gcd(seed+1, len) > 1).
///
/// # Examples
///
/// ```
/// use shadowcat::audio::state::seeded_permutation;
///
/// let perm = seeded_permutation(4, 42);
/// let mut sorted = perm.clone();
/// sorted.sort_unstable();
/// assert_eq!(sorted, vec![0, 1, 2, 3]);
/// assert_eq!(seeded_permutation(4, 42), perm); // deterministic
/// ```
pub fn seeded_permutation(len: u32, shuffle_seed: u32) -> Vec<u32> {
    let mut perm: Vec<u32> = (0..len).collect();
    let mut state = shuffle_seed;
    for i in (1..len).rev() {
        // splitmix32 step: a full-period 32-bit generator, so no seed sticks the walk.
        state = state.wrapping_add(0x9E37_79B9);
        let mut z = state;
        z = (z ^ (z >> 16)).wrapping_mul(0x21F0_AAAD);
        z = (z ^ (z >> 15)).wrapping_mul(0x735A_2D97);
        z ^= z >> 15;
        let j = (z as u64 % (i as u64 + 1)) as u32;
        perm.swap(i as usize, j as usize);
    }
    perm
}

/// Resolve the track index `AudioOp::Play`/`Next`/`Prev` should land on, given `mode` and the
/// deterministic `shuffle_seed`. `current` is `None` for a fresh `Play`, `Some(index)` for a
/// `Next`/`Prev` advance from an existing entry. A fresh play starts at the mode's NATURAL
/// first track (0 for ordered modes, the seeded order's first element for `Shuffle`) — never
/// one track in.
fn resolve_track_index(
    playlist: &PlaylistEngine,
    mode: PlaylistMode,
    shuffle_seed: u32,
    current: Option<u32>,
    forward: bool,
) -> Option<u32> {
    let len = playlist.tracks.len();
    if len == 0 {
        return None;
    }
    match mode {
        // A Soundboard one-shot that ends, or is skipped, is stopped. A fresh Soundboard play
        // with no explicit track starts every track, in the caller's `Play` arm.
        PlaylistMode::Soundboard => None,
        PlaylistMode::Sequential => {
            let next = match current {
                // A fresh play starts at the natural first track, never one track in.
                None => 0,
                Some(idx) => {
                    if forward {
                        idx.wrapping_add(1)
                    } else {
                        // (idx + len - 1) % len, not idx.wrapping_sub(1) % len — the wrapping_sub
                        // form turns Prev-from-0 into (2^32 - 1) % len, which only lands on len - 1
                        // when len divides 2^32.
                        (idx + len as u32 - 1) % len as u32
                    }
                }
            };
            // The playlist starts over after the last track.
            Some(next % len as u32)
        }
        PlaylistMode::Shuffle => {
            let perm = seeded_permutation(len as u32, shuffle_seed);
            match current {
                None => Some(perm[0]),
                Some(track_index) => {
                    let pos = perm.iter().position(|&t| t == track_index).unwrap_or(0) as u32;
                    let next = if forward {
                        (pos + 1) % len as u32
                    } else {
                        (pos + len as u32 - 1) % len as u32
                    };
                    Some(perm[next as usize])
                }
            }
        }
    }
}

/// The entry that plays the track at `index` of `pl`, the playlist `id`, from `now` on as the playlist
/// says. `index` must be below the number of tracks.
fn entry_of(id: Uuid, pl: &PlaylistEngine, index: u32, now: f64) -> PlayingTrack {
    let track = &pl.tracks[index as usize];
    let (fade_in_ms, fade_out_ms) = pl.fades(track);
    PlayingTrack {
        id: Uuid::new_v4(),
        playlist: Some(id),
        track_index: index,
        asset: track.asset.clone(),
        channel: pl.channel,
        gain: track.gain,
        loop_: track.loop_,
        synced: track.synced,
        fade_in_ms,
        fade_out_ms,
        started_at: now,
        paused_at: None,
        session_paused: false,
        background_gain: None,
    }
}

/// Apply one `AudioOp` to `state`, returning the fresh post-image or a refusal. Pure and
/// I/O-free: `playlist_lookup` resolves a playlist id to its already-fetched engine body. The
/// caller reads the playlist before calling this: `transport::handle_transport_locked` through
/// `transport::prefetch_playlist`, and `background::start_item` for a scene's background.
///
/// # Examples
///
/// ```
/// use shadowcat::audio::state::apply;
/// use shadowcat::data::engine::{AudioChannel, AudioStateEngine};
/// use shadowcat::ws::protocol::AudioOp;
///
/// let state = AudioStateEngine::default();
/// let op = AudioOp::Play {
///     playlist: None,
///     asset: Some("a1".into()),
///     track_index: None,
///     channel: Some(AudioChannel::Sfx),
///     gain: Some(1.0),
///     loop_: Some(false),
/// };
/// let next = apply(&state, &op, 0.0, &|_| None).unwrap();
/// assert_eq!(next.playing.len(), 1);
/// ```
pub fn apply(
    state: &AudioStateEngine,
    op: &AudioOp,
    now: f64,
    playlist_lookup: &dyn Fn(Uuid) -> Option<PlaylistEngine>,
) -> Result<AudioStateEngine, AudioError> {
    let mut next = state.clone();
    match op {
        AudioOp::Play {
            playlist,
            asset,
            track_index,
            channel,
            gain,
            loop_,
        } => {
            if next.playing.len() >= MAX_PLAYING_TRACKS {
                return Err(AudioError::Cap);
            }
            let source = match playlist {
                Some(pid) => {
                    let pl = playlist_lookup(*pid).ok_or(AudioError::UnknownPlaylist)?;
                    if pl.tracks.is_empty() {
                        return Err(AudioError::EmptyPlaylist);
                    }
                    Some((*pid, pl))
                }
                None => None,
            };
            let entries = match source {
                // A Soundboard play naming no track starts every track as its own entry, as many as
                // fit under `MAX_PLAYING_TRACKS`, in track order: the ones that do not fit do not
                // start (the caller compares the entry counts to tell the GM). The `asset` override
                // is ignored because each sound plays its own track's asset.
                Some((pid, pl)) if pl.mode == PlaylistMode::Soundboard && track_index.is_none() => {
                    let room = MAX_PLAYING_TRACKS - next.playing.len();
                    (0..pl.tracks.len() as u32)
                        .take(room)
                        .map(|idx| entry_of(pid, &pl, idx, now))
                        .collect()
                }
                Some((pid, pl)) => {
                    // A fresh Shuffle play (no explicit track_index) advances the world's
                    // shuffle_seed first, so the order does not repeat identically forever;
                    // the committed seed still drives every client's walk identically.
                    if pl.mode == PlaylistMode::Shuffle && track_index.is_none() {
                        next.shuffle_seed = advance_seed(next.shuffle_seed);
                    }
                    let idx = track_index
                        .or_else(|| {
                            resolve_track_index(&pl, pl.mode, next.shuffle_seed, None, true)
                        })
                        .unwrap_or(0)
                        .min(pl.tracks.len() as u32 - 1);
                    let mut entry = entry_of(pid, &pl, idx, now);
                    if let Some(asset) = asset {
                        entry.asset.clone_from(asset);
                    }
                    vec![entry]
                }
                None => vec![PlayingTrack {
                    id: Uuid::new_v4(),
                    playlist: None,
                    track_index: track_index.unwrap_or(0),
                    asset: asset.clone().ok_or(AudioError::UnknownId)?,
                    channel: AudioChannel::Sfx,
                    gain: 1.0,
                    loop_: false,
                    synced: false,
                    fade_in_ms: 0,
                    fade_out_ms: 0,
                    started_at: now,
                    paused_at: None,
                    session_paused: false,
                    background_gain: None,
                }],
            };
            for mut entry in entries {
                entry.channel = channel.unwrap_or(entry.channel);
                entry.gain = gain.unwrap_or(entry.gain);
                entry.loop_ = loop_.unwrap_or(entry.loop_);
                if !entry.gain.is_finite() {
                    return Err(AudioError::InvalidGain);
                }
                next.playing.push(entry);
            }
        }
        AudioOp::Pause { id } => {
            let track = next
                .playing
                .iter_mut()
                .find(|t| t.id == *id)
                .ok_or(AudioError::UnknownId)?;
            if track.paused_at.is_none() {
                track.paused_at = Some(now);
            }
            each_before(&mut next.finished, *id, |t| {
                t.paused_at.get_or_insert(now);
            });
        }
        AudioOp::Resume { id } => {
            let track = next
                .playing
                .iter_mut()
                .find(|t| t.id == *id)
                .ok_or(AudioError::UnknownId)?;
            resume(track, now);
            each_before(&mut next.finished, *id, |t| resume(t, now));
        }
        AudioOp::Stop { id } => {
            let before = next.playing.len();
            next.playing.retain(|t| t.id != *id);
            if next.playing.len() == before {
                return Err(AudioError::UnknownId);
            }
            forget_before(&mut next.finished, *id);
        }
        AudioOp::StopAll => {
            next.playing.clear();
            next.finished.clear();
        }
        AudioOp::Seek { id, position_ms } => {
            let track = next
                .playing
                .iter_mut()
                .find(|t| t.id == *id)
                .ok_or(AudioError::UnknownId)?;
            track.started_at = now - *position_ms as f64;
            if track.paused_at.is_some() {
                track.paused_at = Some(now);
            }
            forget_before(&mut next.finished, *id);
        }
        AudioOp::Next { id } => advance(&mut next, *id, true, false, now, playlist_lookup)?,
        AudioOp::Prev { id } => advance(&mut next, *id, false, false, now, playlist_lookup)?,
    }
    Ok(next)
}

/// Moves the entry `id` of `next` to the track after it (`forward`) or before it, or removes it when
/// nothing follows. `ended` is a track that played to its end rather than a GM's skip: it leaves a
/// record for late listeners and, with its playlist deleted, stops where a skip is refused.
fn advance(
    next: &mut AudioStateEngine,
    id: Uuid,
    forward: bool,
    ended: bool,
    now: f64,
    playlist_lookup: &dyn Fn(Uuid) -> Option<PlaylistEngine>,
) -> Result<(), AudioError> {
    let pos = next
        .playing
        .iter()
        .position(|t| t.id == id)
        .ok_or(AudioError::UnknownId)?;
    let current = next.playing[pos].clone();
    let pl = match current.playlist {
        // A direct (playlist-less) entry has nothing to advance to: it stops.
        None => None,
        Some(pid) => match playlist_lookup(pid) {
            // A track that ends after its playlist is gone has nothing to advance to. An
            // explicit skip is refused instead, so the GM learns why nothing happened.
            None if !ended => return Err(AudioError::UnknownPlaylist),
            found => found,
        },
    };
    // A soundboard sound, or a playlist with no tracks, has no next track: it stops.
    let follower = pl.and_then(|pl| {
        let seed = next.shuffle_seed;
        let idx = resolve_track_index(&pl, pl.mode, seed, Some(current.track_index), forward)?;
        let mut entry = entry_of(current.playlist?, &pl, idx, now);
        // A track of the scene's background audio stays on its channel and keeps the
        // list item's volume on top of the new track's own.
        if let Some(scale) = current.background_gain {
            entry.channel = current.channel;
            entry.gain *= scale;
            entry.background_gain = Some(scale);
        }
        Some(entry)
    });
    // A skip, and a Synced follower, which starts at once for everyone, end what a late
    // listener still had to hear.
    if ended && !follower.as_ref().is_some_and(|f| f.synced) {
        remember(&mut next.finished, current, follower.as_ref().map(|f| f.id));
    } else {
        forget_before(&mut next.finished, id);
    }
    match follower {
        Some(entry) => next.playing[pos] = entry,
        None => {
            next.playing.remove(pos);
        }
    }
    Ok(())
}

/// `state` after the entry `id` played to its end: the next track of its playlist replaces it, or
/// nothing does when no track follows or its playlist is deleted. The server's own advance
/// (`transport::plan_advance`) takes this step for each entry `due_ids` names; unlike a GM's `Next`
/// it is never refused for a deleted playlist.
///
/// # Examples
///
/// ```
/// use shadowcat::audio::state::advance_ended;
/// use shadowcat::data::engine::AudioStateEngine;
///
/// let state = AudioStateEngine::default();
/// assert!(advance_ended(&state, uuid::Uuid::nil(), 0.0, &|_| None).is_err());
/// ```
pub fn advance_ended(
    state: &AudioStateEngine,
    id: Uuid,
    now: f64,
    playlist_lookup: &dyn Fn(Uuid) -> Option<PlaylistEngine>,
) -> Result<AudioStateEngine, AudioError> {
    let mut next = state.clone();
    advance(&mut next, id, true, true, now, playlist_lookup)?;
    Ok(next)
}

/// Record in `finished` that `entry` reached its end and `next` took its place. Past
/// `MAX_FINISHED_TRACKS` the oldest record is forgotten.
fn remember(finished: &mut Vec<FinishedTrack>, entry: PlayingTrack, next: Option<Uuid>) {
    if finished.len() >= MAX_FINISHED_TRACKS {
        finished.remove(0);
    }
    finished.push(FinishedTrack {
        track: PlayingTrack {
            loop_: false,
            synced: false,
            ..entry
        },
        next,
    });
}

/// Whether a finished sound is kept for a limited time only (`forget_unheard`): a sound effect, and a
/// sound nothing follows, such as a soundboard's on any channel. Music another track follows is kept
/// without a limit, because a listener hears it out however late they are.
pub(super) fn kept_for_a_time(finished: &FinishedTrack) -> bool {
    finished.track.channel == AudioChannel::Sfx || finished.next.is_none()
}

/// Forget the finished sounds that `kept_for_a_time` names once twice their length and `wait_ms` (the
/// world's effect wait) have passed at `now`, so the state stays small in a world that plays short
/// sounds all the time. A listener starts an effect at most `wait_ms` after its trigger, and one whose
/// Loop was cleared may be up to a pass behind the server, so they hear it whole. A paused sound and one
/// with no length (`duration_ms` returns `None`) stay.
///
/// What a slow listener can lose: in a sequential or shuffle playlist of effects each effect waits for
/// the one before it, without the effect wait, and loads only then, so a listener whose files load
/// slowly falls further behind with each. Once they are behind by more than an effect's length and the
/// wait, its end is cut off, and an effect not yet begun by the time it is forgotten is not played. A
/// soundboard's music loses its end in the same way for a listener who begins it later than its length
/// and the wait after its trigger.
///
/// # Examples
///
/// ```
/// use shadowcat::audio::state::forget_unheard;
/// use shadowcat::data::engine::AudioStateEngine;
///
/// let mut state = AudioStateEngine::default();
/// forget_unheard(&mut state, 60_000.0, &|_| Some(1_000), 5_000.0);
/// assert!(state.finished.is_empty());
/// ```
pub fn forget_unheard(
    state: &mut AudioStateEngine,
    now: f64,
    duration_ms: &dyn Fn(&str) -> Option<i64>,
    wait_ms: f64,
) {
    state.finished.retain(|f| {
        let FinishedTrack { track, .. } = f;
        !kept_for_a_time(f)
            || track.paused_at.is_some()
            || duration_ms(&track.asset)
                .is_none_or(|ms| now - track.started_at <= 2.0 * ms as f64 + wait_ms)
    });
}

/// Run `act` on every finished track a late listener hears before the entry `id`: the one it
/// followed, the one before that, and so on. No other sound is touched, so a soundboard's sounds,
/// which follow nothing, stay independent of each other.
fn each_before(finished: &mut [FinishedTrack], id: Uuid, mut act: impl FnMut(&mut PlayingTrack)) {
    let mut follower = id;
    while let Some(f) = finished.iter_mut().find(|f| f.next == Some(follower)) {
        act(&mut f.track);
        follower = f.track.id;
    }
}

/// Forget every finished track a late listener hears before the entry `id` (see `each_before`),
/// so nobody hears them any longer.
fn forget_before(finished: &mut Vec<FinishedTrack>, id: Uuid) {
    let mut before = Vec::new();
    each_before(finished, id, |t| before.push(t.id));
    finished.retain(|f| !before.contains(&f.track.id));
}

/// Resume `track` at `now`: `started_at` moves forward by the time it was paused, so its position
/// continues where it stopped.
fn resume(track: &mut PlayingTrack, now: f64) {
    track.session_paused = false;
    if let Some(paused_at) = track.paused_at.take() {
        track.started_at += now - paused_at;
    }
}

/// Resume the playing entries `wanted` picks, with what late listeners hear before each.
///
/// # Examples
///
/// ```
/// use shadowcat::audio::state::resume_where;
/// use shadowcat::data::engine::AudioStateEngine;
///
/// let mut state = AudioStateEngine::default();
/// resume_where(&mut state, 10.0, |_| true);
/// assert!(state.playing.is_empty());
/// ```
pub fn resume_where(
    state: &mut AudioStateEngine,
    now: f64,
    wanted: impl Fn(&PlayingTrack) -> bool,
) {
    for t in state.playing.iter_mut().filter(|t| wanted(t)) {
        resume(t, now);
        each_before(&mut state.finished, t.id, |f| resume(f, now));
    }
}

/// `state` without anything of `playlist`: its playing entries and the finished tracks late listeners
/// still hear, the scene background's included. The state a track started by hand in a sequential
/// or shuffle playlist is added to, so it takes over for every listener at once.
///
/// # Examples
///
/// ```
/// use shadowcat::audio::state::without_playlist;
/// use shadowcat::data::engine::AudioStateEngine;
///
/// let state = AudioStateEngine::default();
/// assert!(without_playlist(&state, uuid::Uuid::nil()).playing.is_empty());
/// ```
pub fn without_playlist(state: &AudioStateEngine, playlist: Uuid) -> AudioStateEngine {
    let mut next = state.clone();
    next.playing.retain(|t| t.playlist != Some(playlist));
    next.finished.retain(|f| f.track.playlist != Some(playlist));
    next
}

/// The track of `pl` that `entry` plays: the one holding the entry's asset, the nearest to the
/// index the entry remembers when several tracks share the asset (the client's `soundDefault`
/// finds the track the same way), so a track moved, added or removed since the entry started is still found. `None` when
/// no track holds the asset.
///
/// # Examples
///
/// ```
/// use shadowcat::audio::state::source_track;
/// use shadowcat::data::engine::{AudioChannel, PlayingTrack, PlaylistEngine, PlaylistMode};
/// use uuid::Uuid;
///
/// let pl = PlaylistEngine {
///     tracks: vec![],
///     mode: PlaylistMode::Sequential,
///     channel: AudioChannel::Music,
///     fade_in_ms: None,
///     fade_out_ms: None,
///     start_gain: None,
/// };
/// let entry = PlayingTrack {
///     id: Uuid::nil(),
///     playlist: None,
///     track_index: 0,
///     asset: "a".into(),
///     channel: AudioChannel::Music,
///     gain: 1.0,
///     loop_: false,
///     synced: false,
///     fade_in_ms: 0,
///     fade_out_ms: 0,
///     started_at: 0.0,
///     paused_at: None,
///     session_paused: false,
///     background_gain: None,
/// };
/// assert!(source_track(&pl, &entry).is_none());
/// ```
pub fn source_track<'a>(pl: &'a PlaylistEngine, entry: &PlayingTrack) -> Option<&'a PlaylistTrack> {
    pl.tracks
        .iter()
        .enumerate()
        .filter(|(_, track)| track.asset == entry.asset)
        .min_by_key(|(i, _)| i.abs_diff(entry.track_index as usize))
        .map(|(_, track)| track)
}

/// `state` after copying the volume, the loop and synced flags and the fades of each playing entry of `playlist`
/// from the playlist's track it plays, so an edit reaches the track that is playing. The entry
/// remembers the index its track had when it started; a track moved, added or removed since is found
/// again by its asset (`source_track`). An entry whose asset no track holds is left alone. An entry
/// whose loop is cleared is moved to the start of the pass it is in (`duration_ms` gives its asset's
/// length), so it plays that pass to its end and then moves on instead of being due at once; with no
/// known length its start time is kept. The volume of an entry a scene's background list plays stays
/// multiplied by the item's volume. An entry that becomes Synced starts at once for everyone, so
/// what late listeners still had to hear before it is forgotten. The finished entries late listeners
/// still hear get the volume and the fades too.
///
/// # Examples
///
/// ```
/// use shadowcat::audio::state::sync_tracks;
/// use shadowcat::data::engine::{AudioChannel, AudioStateEngine, PlaylistEngine, PlaylistMode};
/// use uuid::Uuid;
///
/// let state = AudioStateEngine::default();
/// let pl = PlaylistEngine {
///     tracks: vec![],
///     mode: PlaylistMode::Sequential,
///     channel: AudioChannel::Music,
///     fade_in_ms: None,
///     fade_out_ms: None,
///     start_gain: None,
/// };
/// assert!(sync_tracks(&state, Uuid::nil(), &pl, 0.0, &|_| None).playing.is_empty());
/// ```
pub fn sync_tracks(
    state: &AudioStateEngine,
    playlist: Uuid,
    pl: &PlaylistEngine,
    now: f64,
    duration_ms: &dyn Fn(&str) -> Option<i64>,
) -> AudioStateEngine {
    let mut next = state.clone();
    for t in heard_mut(&mut next).filter(|t| t.playlist == Some(playlist)) {
        if let Some(track) = source_track(pl, t) {
            (t.fade_in_ms, t.fade_out_ms) = pl.fades(track);
            t.gain = track.gain * t.background_gain.unwrap_or(1.0);
        }
    }
    for t in &mut next.playing {
        if t.playlist != Some(playlist) {
            continue;
        }
        let Some(track) = source_track(pl, t) else {
            continue;
        };
        if track.synced && !t.synced {
            forget_before(&mut next.finished, t.id);
        }
        t.synced = track.synced;
        if track.loop_ == t.loop_ {
            continue;
        }
        if t.loop_ {
            if let Some(duration) = duration_ms(&t.asset).filter(|d| *d > 0) {
                let at = t.paused_at.unwrap_or(now);
                t.started_at = at - (at - t.started_at).rem_euclid(duration as f64);
            }
        }
        t.loop_ = track.loop_;
    }
    next
}

/// The ids of the entries whose track has played to its end by `now`, so the server moves them on.
///
/// An entry is due when it is not paused, does not loop, and its asset's length is known
/// (`duration_ms` returns it): looping and paused entries never move on by themselves, and an
/// entry with no length (its asset is gone or is not a sound) is not due here; `transport::plan_advance` moves it on at once. An entry another
/// track follows (`followed`) is due when its fade out begins (`PlayingTrack::end_fade_ms`), so the
/// next track starts while the old one fades and that fade ends with the track. Any other entry is due
/// at its end.
///
/// # Examples
///
/// ```
/// use shadowcat::audio::state::due_ids;
/// use shadowcat::data::engine::AudioStateEngine;
///
/// let state = AudioStateEngine::default();
/// assert!(due_ids(&state, 10.0, &|_| Some(1000), &|_| true).is_empty());
/// ```
pub fn due_ids(
    state: &AudioStateEngine,
    now: f64,
    duration_ms: &dyn Fn(&PlayingTrack) -> Option<i64>,
    followed: &dyn Fn(&PlayingTrack) -> bool,
) -> Vec<Uuid> {
    state
        .playing
        .iter()
        .filter(|t| t.paused_at.is_none() && !t.loop_)
        .filter(|t| {
            let Some(duration) = duration_ms(t).map(|ms| ms as f64) else {
                return false;
            };
            let lead = if followed(t) {
                t.end_fade_ms(duration)
            } else {
                0.0
            };
            now - t.started_at >= duration - lead
        })
        .map(|t| t.id)
        .collect()
}

/// `state` with every playing track, and every finished one a late listener may still hear, paused
/// at `now`, the session pause's audio half, each newly
/// paused track marked `session_paused`. A track that is already paused (by hand) keeps its
/// original `paused_at` and stays unmarked, so `resume_all` leaves it paused.
///
/// # Examples
///
/// ```
/// use shadowcat::audio::state::pause_all;
/// use shadowcat::data::engine::AudioStateEngine;
///
/// let state = AudioStateEngine::default();
/// assert!(pause_all(&state, 10.0).playing.is_empty());
/// ```
pub fn pause_all(state: &AudioStateEngine, now: f64) -> AudioStateEngine {
    let mut next = state.clone();
    for t in heard_mut(&mut next) {
        hold(t, now);
    }
    next
}

/// `state` with every sound somebody may be hearing that does not sound in `previous` (by entry id)
/// paused at `now` and marked `session_paused`, as `pause_all` does. A sound that `previous` already
/// plays is left as it is, so one the GM started or resumed by hand during the pause keeps playing;
/// one `previous` holds paused but `state` plays is paused again, with what late listeners hear
/// before it.
///
/// # Examples
///
/// ```
/// use shadowcat::audio::state::pause_added;
/// use shadowcat::data::engine::AudioStateEngine;
///
/// let state = AudioStateEngine::default();
/// assert!(pause_added(&state, &state, 10.0).playing.is_empty());
/// ```
pub fn pause_added(
    state: &AudioStateEngine,
    previous: &AudioStateEngine,
    now: f64,
) -> AudioStateEngine {
    let mut next = state.clone();
    let finished = previous.finished.iter().map(|f| &f.track);
    let sounding: Vec<Uuid> = previous
        .playing
        .iter()
        .chain(finished)
        .filter(|p| p.paused_at.is_none())
        .map(|p| p.id)
        .collect();
    for t in heard_mut(&mut next).filter(|t| !sounding.contains(&t.id)) {
        hold(t, now);
    }
    next
}

/// Every sound somebody may be hearing: the playing ones and the finished ones.
pub(super) fn heard_mut(state: &mut AudioStateEngine) -> impl Iterator<Item = &mut PlayingTrack> {
    let finished = state.finished.iter_mut().map(|f| &mut f.track);
    state.playing.iter_mut().chain(finished)
}

/// Pause `track` at `now` for the session pause and mark it `session_paused`; a track already
/// paused (by hand) is left as it is.
fn hold(track: &mut PlayingTrack, now: f64) {
    if track.paused_at.is_none() {
        track.paused_at = Some(now);
        track.session_paused = true;
    }
}

/// `state` with every `session_paused` track resumed at `now`, each track's `started_at` shifted
/// forward by the time it was paused (the `AudioOp::Resume` rule), so every position continues
/// where it stopped. A track the GM paused by hand is not `session_paused` and stays paused.
///
/// # Examples
///
/// ```
/// use shadowcat::audio::state::resume_all;
/// use shadowcat::data::engine::AudioStateEngine;
///
/// let state = AudioStateEngine::default();
/// assert!(resume_all(&state, 10.0).playing.is_empty());
/// ```
pub fn resume_all(state: &AudioStateEngine, now: f64) -> AudioStateEngine {
    let mut next = state.clone();
    for t in heard_mut(&mut next).filter(|t| t.session_paused) {
        resume(t, now);
    }
    next
}

#[cfg(test)]
mod tests;
