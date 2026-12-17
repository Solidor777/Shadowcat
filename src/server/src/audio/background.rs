//! The active scene's background audio: the list of sounds and playlists a scene keeps playing.
//!
//! `SceneEngine.background_audio` is a list of items (`BackgroundAudioItem`); the server keeps the
//! `audio-state` entries that play it. An entry started for the list carries
//! `PlayingTrack.background_gain`, which marks it as the list's and holds the item's volume, so a
//! playlist's advance keeps the volume and the ambience channel and leaving the scene stops only
//! those entries: sounds and playlists the GM started by hand never carry it and keep playing.
//! `sync` is the pure rule that turns the list before a change into the list after it: items
//! that left the list stop; when the scene changed, every item with no entry starts and every item on
//! both lists takes the new volume and resumes if the GM paused it; when only the active scene's list was edited, items that joined
//! it start, items whose volume changed take it, and every other item is left as it is, so a live
//! volume the GM set stays and an item that ended or was stopped by hand does not restart.
//! `on_background_change` runs it when the active scene or the active scene's
//! list changes, and `on_world_entered` when somebody enters a world whose sounds were stopped.
//! Sounds that do not fit under `MAX_PLAYING_TRACKS` do not start, and every GM is told.

use std::collections::{HashMap, HashSet};

use uuid::Uuid;

use crate::audio::state::{apply, resume_where, source_track, AudioError};
use crate::audio::transport::{commit_audio_state, read_playlist};
use crate::data::document::Scope;
use crate::data::engine::{
    self as eng, AudioChannel, AudioStateEngine, BackgroundAudioItem, PlaylistEngine, PlaylistMode,
    AUDIO_STATE_DOC_TYPE, MAX_PLAYING_TRACKS,
};
use crate::data::membership::PermissionContext;
use crate::data::repository::Repository;
use crate::ws::protocol::{AudioOp, ServerMsg};
use crate::ws::room::Room;

/// What a list item is, for telling whether an item is on both of two lists and which playing
/// entries belong to it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum ItemKey {
    /// A single sound, by asset id.
    Sound(Uuid),
    /// A playlist, by document id.
    Playlist(Uuid),
}

/// The key of a list item.
fn item_key(item: &BackgroundAudioItem) -> ItemKey {
    match item {
        BackgroundAudioItem::Sound { asset, .. } => ItemKey::Sound(*asset),
        BackgroundAudioItem::Playlist { playlist, .. } => ItemKey::Playlist(*playlist),
    }
}

/// The key of the list item a playing entry was started for, or `None` for an entry the list did
/// not start.
fn entry_key(entry: &eng::PlayingTrack) -> Option<ItemKey> {
    entry.background_gain?;
    match entry.playlist {
        Some(pid) => Some(ItemKey::Playlist(pid)),
        None => Uuid::parse_str(&entry.asset).ok().map(ItemKey::Sound),
    }
}

/// Whether `entry` plays the list item `key`: the list started it for the item, or it is of the
/// item's playlist, whoever started that.
fn plays(entry: &eng::PlayingTrack, key: ItemKey) -> bool {
    entry_key(entry) == Some(key)
        || matches!(key, ItemKey::Playlist(pid) if entry.playlist == Some(pid))
}

/// The outcome of `sync`.
///
/// # Examples
///
/// ```
/// use std::collections::HashMap;
/// use shadowcat::audio::background::sync;
/// use shadowcat::data::engine::AudioStateEngine;
///
/// let synced = sync(&AudioStateEngine::default(), &[], &[], &HashMap::new(), 0.0, true);
/// assert_eq!(synced.skipped, 0);
/// assert!(synced.state.playing.is_empty());
/// ```
#[derive(Debug, Clone, PartialEq)]
pub struct Synced {
    /// The audio state with the list's starts, stops and volume changes applied.
    pub state: AudioStateEngine,
    /// How many sounds did not start because the world already plays `MAX_PLAYING_TRACKS`.
    pub skipped: usize,
}

/// The audio state for a background list that goes from `before` to `after`.
///
/// Entries the list started (`PlayingTrack.background_gain` set) whose item is not on `after` are
/// removed, the finished ones a late listener still hears included. `scene_changed` says `after` is
/// another scene's list. An item on `after` that has entries keeps them and takes the new volume (the
/// item's volume times the track's own gain, for a playlist the track found by `source_track`) when
/// `scene_changed` or when its volume differs from the one on `before`; when `scene_changed` its
/// paused entries resume, those of its playlist the GM started by hand too. An item on `after` that has
/// no entries starts, in list order, when `scene_changed` or when it was not on `before`: a single
/// sound loops; a playlist starts as `AudioOp::Play` starts it, so a soundboard plays all its sounds,
/// the ones that fit; every entry is on the ambience channel. A playlist the GM plays by hand stays the
/// GM's and does not start a second time; of a soundboard, only the sounds the GM does not play start.
/// `playlists` holds the playlists of
/// `after`'s playlist items; an item whose playlist is missing or empty does not start. Pure: no I/O.
///
/// # Examples
///
/// ```
/// use std::collections::HashMap;
/// use shadowcat::audio::background::sync;
/// use shadowcat::data::engine::{AudioStateEngine, BackgroundAudioItem};
///
/// let sound = BackgroundAudioItem::Sound { asset: uuid::Uuid::new_v4(), gain: 0.5 };
/// let synced = sync(&AudioStateEngine::default(), &[], &[sound], &HashMap::new(), 0.0, true);
/// assert_eq!(synced.state.playing.len(), 1);
/// assert_eq!(synced.state.playing[0].background_gain, Some(0.5));
/// assert!(synced.state.playing[0].loop_);
/// ```
pub fn sync(
    state: &AudioStateEngine,
    before: &[BackgroundAudioItem],
    after: &[BackgroundAudioItem],
    playlists: &HashMap<Uuid, PlaylistEngine>,
    now: f64,
    scene_changed: bool,
) -> Synced {
    let mut next = state.clone();
    let keep: HashSet<ItemKey> = after.iter().map(item_key).collect();
    let stays = |t: &eng::PlayingTrack| entry_key(t).is_none_or(|k| keep.contains(&k));
    next.playing.retain(&stays);
    next.finished.retain(|f| stays(&f.track));
    let mut was: HashMap<ItemKey, f64> = HashMap::new();
    for item in before {
        was.entry(item_key(item)).or_insert(item.gain());
    }
    let mut handled = HashSet::new();
    let mut skipped = 0;
    for item in after {
        let key = item_key(item);
        if !handled.insert(key) {
            continue;
        }
        if scene_changed {
            resume_where(&mut next, now, |t| plays(t, key));
        }
        if next.playing.iter().any(|t| entry_key(t) == Some(key)) {
            if scene_changed || was.get(&key) != Some(&item.gain()) {
                set_volume(&mut next, key, item.gain(), playlists);
            }
        } else if scene_changed || !was.contains_key(&key) {
            skipped += start_item(&mut next, item, playlists, now);
        }
    }
    Synced {
        state: next,
        skipped,
    }
}

/// Give every entry of the item `key` the volume `gain`: the entry's gain becomes the item's
/// volume times the track's own gain (a single sound has none).
fn set_volume(
    state: &mut AudioStateEngine,
    key: ItemKey,
    gain: f64,
    playlists: &HashMap<Uuid, PlaylistEngine>,
) {
    for entry in state
        .playing
        .iter_mut()
        .filter(|t| entry_key(t) == Some(key))
    {
        let own = match key {
            ItemKey::Sound(_) => 1.0,
            ItemKey::Playlist(pid) => {
                let Some(track) = playlists.get(&pid).and_then(|pl| source_track(pl, entry)) else {
                    continue;
                };
                track.gain
            }
        };
        entry.background_gain = Some(gain);
        entry.gain = own * gain;
    }
}

/// Start `item` in `state`, marking the entries it adds. A sequential or shuffle playlist the GM
/// plays by hand already is not started again, nor is a sound of a soundboard the GM plays. Returns
/// how many sounds did not start because the cap was reached.
fn start_item(
    state: &mut AudioStateEngine,
    item: &BackgroundAudioItem,
    playlists: &HashMap<Uuid, PlaylistEngine>,
    now: f64,
) -> usize {
    let play = |playlist, asset, track_index, loop_| AudioOp::Play {
        playlist,
        asset,
        track_index,
        channel: Some(AudioChannel::Ambience),
        gain: None,
        loop_,
    };
    let ops = match item {
        BackgroundAudioItem::Sound { asset, .. } => {
            vec![play(None, Some(asset.to_string()), None, Some(true))]
        }
        BackgroundAudioItem::Playlist { playlist, .. } => {
            let Some(pl) = playlists.get(playlist) else {
                return 0;
            };
            let by_hand: Vec<_> = state
                .playing
                .iter()
                .filter(|t| t.playlist == Some(*playlist))
                .collect();
            let start = |index| play(Some(*playlist), None, index, None);
            if pl.mode == PlaylistMode::Soundboard {
                let playing: Vec<_> = by_hand.iter().filter_map(|t| source_track(pl, t)).collect();
                (0..)
                    .zip(&pl.tracks)
                    .filter(|(_, track)| !playing.iter().any(|p| std::ptr::eq(*p, *track)))
                    .map(|(index, _)| start(Some(index)))
                    .collect()
            } else if by_hand.is_empty() {
                vec![start(None)]
            } else {
                vec![]
            }
        }
    };
    let lookup = |id: Uuid| playlists.get(&id).cloned();
    let mut skipped = 0;
    for op in ops {
        match apply(state, &op, now, &lookup) {
            Ok(applied) => {
                *state = applied;
                if let Some(entry) = state.playing.last_mut() {
                    entry.background_gain = Some(item.gain());
                    entry.gain *= item.gain();
                }
            }
            Err(AudioError::Cap) => skipped += 1,
            Err(_) => return 0,
        }
    }
    skipped
}

/// The text that tells the GM `skipped` background sounds did not start.
///
/// # Examples
///
/// ```
/// use shadowcat::audio::background::skipped_notice;
///
/// assert!(skipped_notice(2).contains("2 background sounds"));
/// ```
pub fn skipped_notice(skipped: usize) -> String {
    let plural = if skipped == 1 { "" } else { "s" };
    format!(
        "A world plays at most {MAX_PLAYING_TRACKS} sounds at once: {skipped} background sound{plural} did not start"
    )
}

/// `scene`'s background audio list, or an empty list on any read or parse failure, or when the
/// document does not belong to `world_id` (fail-closed, the shape `read_playlist` takes).
pub(crate) async fn scene_background(
    repo: &dyn Repository,
    world_id: Uuid,
    scene: Uuid,
) -> Vec<BackgroundAudioItem> {
    let Some(doc) = repo.get_document(scene).await.ok().flatten() else {
        return Vec::new();
    };
    if !matches!(doc.scope, Scope::World { world_id: w } if w == world_id) {
        return Vec::new();
    }
    doc.engine
        .and_then(|v| serde_json::from_value::<eng::SceneEngine>(v).ok())
        .map(|s| s.background_audio)
        .unwrap_or_default()
}

/// The playlists `items` name, read from the world's documents.
async fn read_playlists(
    repo: &dyn Repository,
    world_id: Uuid,
    items: &[BackgroundAudioItem],
) -> HashMap<Uuid, PlaylistEngine> {
    let mut found = HashMap::new();
    for item in items {
        let BackgroundAudioItem::Playlist { playlist, .. } = item else {
            continue;
        };
        if found.contains_key(playlist) {
            continue;
        }
        if let Ok(Some(pl)) = read_playlist(repo, world_id, *playlist).await {
            found.insert(*playlist, pl);
        }
    }
    found
}

/// Commit `state` (the `audio-state` document's current body `current` replaced), pausing the
/// entries `synced` added while the session is paused together with its audio so a background
/// that starts, or resumes on a scene switch, is heard when the session resumes (entries already
/// playing, sounds the GM started or resumed by hand among them, are left as they are), then tell the GMs when sounds were left out.
async fn commit_synced(
    repo: &dyn Repository,
    ctx: &PermissionContext,
    room: &Room,
    doc: &crate::data::document::Document,
    current: &AudioStateEngine,
    synced: Synced,
    now: i64,
) {
    let mut next = synced.state;
    let session = room.session_state().await;
    if session.paused && session.pause_audio {
        next = crate::audio::state::pause_added(&next, current, now as f64);
    }
    let _ = commit_audio_state(repo, ctx, room, doc, current, &next, now).await;
    if synced.skipped > 0 {
        room.broadcast_aux(ServerMsg::AudioError {
            reason: skipped_notice(synced.skipped),
        });
    }
}

/// Server rule: a write moved the world's active scene or edited the active scene's background
/// audio list. `before` is the list the write found and `after` the list it left (equal when only
/// the scene switched to one with the same list); `scene_changed` says the active scene differs:
/// stop, start and re-volume the entries as `sync` says. Called from
/// `Room::publish` with `publish_guard` held, and best-effort: the write itself has committed
/// already, so any read, parse or commit failure leaves the audio as it was.
pub(crate) async fn on_background_change(
    repo: &dyn Repository,
    ctx: &PermissionContext,
    room: &Room,
    before: &[BackgroundAudioItem],
    after: &[BackgroundAudioItem],
    scene_changed: bool,
    now: i64,
) {
    let world_id = room.world_id;
    let Ok(docs) = repo.query_documents(world_id, AUDIO_STATE_DOC_TYPE).await else {
        return;
    };
    let Some(doc) = docs.into_iter().next() else {
        return;
    };
    let state: AudioStateEngine = eng::engine_of(&doc);
    let playlists = read_playlists(repo, world_id, after).await;
    let synced = sync(&state, before, after, &playlists, now as f64, scene_changed);
    commit_synced(repo, ctx, room, &doc, &state, synced, now).await;
}

/// Server rule: when somebody enters a world whose sounds were stopped (the world sat empty past
/// the grace period, or the server restarted), stop whatever the stored state still lists as
/// playing and start the active scene's background audio list. Everything else stays stopped.
/// Called with `publish_guard` held and best-effort like `on_background_change`.
pub(crate) async fn on_world_entered(
    repo: &dyn Repository,
    ctx: &PermissionContext,
    room: &Room,
    world_id: Uuid,
    active_scene: Option<Uuid>,
    now: i64,
) {
    let Ok(docs) = repo.query_documents(world_id, AUDIO_STATE_DOC_TYPE).await else {
        return;
    };
    let Some(doc) = docs.into_iter().next() else {
        return;
    };
    let state: AudioStateEngine = eng::engine_of(&doc);
    let mut stopped = state.clone();
    stopped.playing.clear();
    stopped.finished.clear();
    let list = match active_scene {
        Some(scene) => scene_background(repo, world_id, scene).await,
        None => Vec::new(),
    };
    let playlists = read_playlists(repo, world_id, &list).await;
    let synced = sync(&stopped, &[], &list, &playlists, now as f64, true);
    commit_synced(repo, ctx, room, &doc, &state, synced, now).await;
}

#[cfg(test)]
mod tests;
