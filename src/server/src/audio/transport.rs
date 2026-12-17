//! This module handles `AudioTransport` frames and the server's own audio commits.
//!
//! Handling authorizes (every op is GM-only except the `TrackEnded` report, which only moves a
//! track of unknown length on), resolves the one
//! playlist an op could need, applies the pure `state::apply`, and commits the `audio-state` Update
//! under `WriteOrigin::AudioTransport`. The module also holds `on_session_pause`, which pauses or
//! resumes every playing track when the session pause flips; `ws::room::Room::publish`'s own hook
//! calls it, and it is not a client-driven path. The server also moves ended tracks on by itself
//! (`plan_advance`, `advance_ended`) and stops every sound (`stop_all`) once a world has sat
//! empty; `ws::room`'s audio sweep and the connection handler drive those. The active scene's
//! background audio list lives in `audio::background`.

use std::collections::HashMap;
use std::fmt;

use uuid::Uuid;

use crate::data::command::{FieldChange, Operation, WriteOrigin};
use crate::data::document::{Scope, WorldRole};
use crate::data::engine::{
    self as eng, AudioChannel, AudioStateEngine, PlaylistEngine, SessionState, WorldSettingsEngine,
    AUDIO_STATE_DOC_TYPE, DEFAULT_LATE_SOUND_WAIT_SECS, PLAYLIST_DOC_TYPE, WORLD_SETTINGS_DOC_TYPE,
};
use crate::data::membership::PermissionContext;
use crate::data::repository::Repository;
use crate::ws::protocol::AudioOp;
use crate::ws::room::Room;

/// Refusal reasons `handle_transport` surfaces via `ServerMsg::AudioError.reason`
/// (player-presentable `Display`).
#[derive(Debug)]
pub(crate) enum TransportError {
    /// The caller is not a GM (and the op is not a member-reportable `TrackEnded`).
    Forbidden,
    /// This world has no `audio-state` document yet (should not arise once every world is
    /// seeded with one; defensive for a world that never re-seeded).
    NoAudioState,
    /// A repository read/write failed.
    Internal,
    /// The pure engine refused the op (see `audio::state::AudioError`).
    Op(crate::audio::state::AudioError),
}

impl fmt::Display for TransportError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            TransportError::Forbidden => f.write_str("forbidden"),
            TransportError::NoAudioState => f.write_str("this world has no audio state yet"),
            TransportError::Internal => f.write_str("internal error"),
            TransportError::Op(e) => write!(f, "{e}"),
        }
    }
}

/// The playlist document `pid` of this world, parsed; `None` when it is absent, belongs to another
/// world, is not a playlist or does not parse. A failed read is an error, never an absent
/// playlist: an absent one stops an ended track.
pub(super) async fn read_playlist(
    repo: &dyn Repository,
    world_id: Uuid,
    pid: Uuid,
) -> Result<Option<PlaylistEngine>, TransportError> {
    let found = repo
        .get_document(pid)
        .await
        .map_err(|_| TransportError::Internal)?;
    let Some(doc) = found else {
        return Ok(None);
    };
    let in_world = matches!(doc.scope, Scope::World { world_id: w } if w == world_id);
    if !in_world || doc.doc_type != PLAYLIST_DOC_TYPE {
        return Ok(None);
    }
    Ok(doc
        .engine
        .and_then(|v| serde_json::from_value::<PlaylistEngine>(v).ok()))
}

/// The one playlist `op` could need, pre-fetched here (async) so the pure `state::apply` stays
/// I/O-free: `Play` names it directly; `Next`/`Prev`/`TrackEnded` need the advancing entry's
/// OWN `playlist` field, read from `state` before the fetch. A playlist document from ANOTHER
/// world never enters the cache (fail-closed — a GM of world A playing world B's playlist
/// would otherwise leak its track list's asset ids into A's audio-state).
async fn prefetch_playlist(
    repo: &dyn Repository,
    world_id: Uuid,
    state: &AudioStateEngine,
    op: &AudioOp,
) -> Result<HashMap<Uuid, PlaylistEngine>, TransportError> {
    let needed = match op {
        AudioOp::Play {
            playlist: Some(pid),
            ..
        } => Some(*pid),
        AudioOp::Next { id } | AudioOp::Prev { id } | AudioOp::TrackEnded { id } => state
            .playing
            .iter()
            .find(|t| t.id == *id)
            .and_then(|t| t.playlist),
        _ => None,
    };
    let mut cache = HashMap::new();
    if let Some(pid) = needed {
        if let Some(pl) = read_playlist(repo, world_id, pid).await? {
            cache.insert(pid, pl);
        }
    }
    Ok(cache)
}

/// Entry point for `ClientMsg::AudioTransport` (`ws::conn`'s arm). Per-op authorization:
/// every op but `TrackEnded` is GM-only (the transport is the GM's console); `TrackEnded` is
/// the end report any world member may send — `handle_transport_locked` ignores it unless it is
/// a GM's report for a track of unknown length, so no GM check applies up front. Everything else (state read, apply, commit) runs inside `publish_guard`
/// via `Room::commit_audio_transport` — the same serialized-section discipline
/// `commit_combat` follows, so two transports can never interleave a stale read with the
/// other's commit.
pub(crate) async fn handle_transport(
    repo: &dyn Repository,
    ctx: &PermissionContext,
    room: &Room,
    op: AudioOp,
    now: i64,
) -> Result<(), TransportError> {
    if !matches!(op, AudioOp::TrackEnded { .. }) && ctx.world_role != WorldRole::Gm {
        return Err(TransportError::Forbidden);
    }
    room.commit_audio_transport(repo, ctx, op, now).await
}

/// What the server knows of an audio asset's length.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AssetLength {
    /// The asset row is gone (the file was deleted); nothing can play it.
    Missing,
    /// The asset exists but the pipeline recorded no length (a file it could not walk, or an id
    /// that is not an asset id).
    Unknown,
    /// The recorded length, ms.
    Known(i64),
}

impl AssetLength {
    /// The length when it is known.
    fn known(self) -> Option<i64> {
        match self {
            AssetLength::Known(ms) => Some(ms),
            _ => None,
        }
    }
}

/// The length of `asset`'s audio as the server knows it.
async fn asset_length(repo: &dyn Repository, asset: &str) -> Result<AssetLength, TransportError> {
    let Ok(asset_id) = Uuid::parse_str(asset) else {
        return Ok(AssetLength::Unknown);
    };
    Ok(
        match repo
            .get_asset(asset_id)
            .await
            .map_err(|_| TransportError::Internal)?
        {
            None => AssetLength::Missing,
            Some(a) => a
                .meta
                .duration_ms
                .map_or(AssetLength::Unknown, AssetLength::Known),
        },
    )
}

/// The guarded body `Room::commit_audio_transport` runs with `publish_guard` HELD (never call
/// this directly without the guard — `commit_ops_locked`'s ECS-hydration precondition).
/// `AudioOp::Play` of a sequential or shuffle playlist replaces whatever that playlist plays.
/// `AudioOp::Next` is the GM's EXPLICIT skip and applies unconditionally. `TrackEnded` is the
/// client-observed end report and counts only for a track whose length the server does not know,
/// and only from a GM: with a known length the server's own advance (`advance_ended`) decides
/// when a track ends, so every other report, and every report naming a stale id or a looping
/// track, is a silent no-op (`Ok(())`, no `AudioError`). A track whose playlist was deleted stops
/// when it ends.
pub(crate) async fn handle_transport_locked(
    repo: &dyn Repository,
    ctx: &PermissionContext,
    room: &Room,
    world_id: Uuid,
    op: AudioOp,
    now: i64,
) -> Result<(), TransportError> {
    let docs = repo
        .query_documents(world_id, AUDIO_STATE_DOC_TYPE)
        .await
        .map_err(|_| TransportError::Internal)?;
    let doc = docs
        .into_iter()
        .next()
        .ok_or(TransportError::NoAudioState)?;
    let state: AudioStateEngine = eng::engine_of(&doc);
    let now_f = now as f64;

    let op = match op {
        AudioOp::TrackEnded { id } => {
            let Some(track) = state.playing.iter().find(|t| t.id == id) else {
                return Ok(()); // stale id: already advanced
            };
            // A looping track repeats until someone skips or stops it.
            if track.loop_ {
                return Ok(());
            }
            // A known length means `advance_ended` moves the track on; a report cannot tell a
            // late end from an early one, so only a GM's report is trusted for an unknown length.
            if asset_length(repo, &track.asset).await?.known().is_some()
                || ctx.world_role != WorldRole::Gm
            {
                return Ok(());
            }
            AudioOp::TrackEnded { id }
        }
        other => other,
    };

    let cache = prefetch_playlist(repo, world_id, &state, &op).await?;
    let lookup = |id: Uuid| cache.get(&id).cloned();
    // A start by hand takes over from what its playlist still has to play. A soundboard's sounds
    // are independent of each other.
    let base = match &op {
        AudioOp::Play {
            playlist: Some(pid),
            ..
        } if cache
            .get(pid)
            .is_some_and(|pl| pl.mode != eng::PlaylistMode::Soundboard) =>
        {
            crate::audio::state::without_playlist(&state, *pid)
        }
        _ => state.clone(),
    };
    let next =
        crate::audio::state::apply(&base, &op, now_f, &lookup).map_err(TransportError::Op)?;
    // A soundboard Play all starts what fits under the cap; the shortfall is committed and then
    // reported to the GM who asked.
    let wanted = match &op {
        AudioOp::Play {
            playlist: Some(pid),
            track_index: None,
            ..
        } => cache
            .get(pid)
            .filter(|pl| pl.mode == eng::PlaylistMode::Soundboard)
            .map_or(1, |pl| pl.tracks.len()),
        _ => 1,
    };
    let short =
        matches!(op, AudioOp::Play { .. }) && next.playing.len() - base.playing.len() < wanted;
    commit_audio_state(repo, ctx, room, &doc, &state, &next, now).await?;
    if short {
        return Err(TransportError::Op(crate::audio::state::AudioError::Cap));
    }
    Ok(())
}

/// `next` without the finished effects nobody can still hear (`state::forget_unheard`). A failed read
/// keeps what it concerns.
async fn without_unheard(
    repo: &dyn Repository,
    world_id: Uuid,
    next: &AudioStateEngine,
    now: i64,
) -> AudioStateEngine {
    let mut next = next.clone();
    let mut lengths: HashMap<String, i64> = HashMap::new();
    for f in &next.finished {
        if f.track.channel != AudioChannel::Sfx || lengths.contains_key(&f.track.asset) {
            continue;
        }
        if let Ok(AssetLength::Known(ms)) = asset_length(repo, &f.track.asset).await {
            lengths.insert(f.track.asset.clone(), ms);
        }
    }
    if lengths.is_empty() {
        return next;
    }
    let Ok(docs) = repo
        .query_documents(world_id, WORLD_SETTINGS_DOC_TYPE)
        .await
    else {
        return next;
    };
    let wait_secs = docs
        .first()
        .and_then(|doc| eng::engine_of::<WorldSettingsEngine>(doc).audio)
        .and_then(|audio| audio.late_sound_wait_secs)
        .unwrap_or(DEFAULT_LATE_SOUND_WAIT_SECS);
    let length = |asset: &str| lengths.get(asset).copied();
    crate::audio::state::forget_unheard(&mut next, now as f64, &length, wait_secs * 1000.0);
    next
}

/// Shared commit tail: writes `next`, without the effects nobody can still hear, over `current` at
/// `/engine` on `doc`, under `WriteOrigin::AudioTransport`, IFF the two differ (an unchanged state —
/// e.g. `on_session_pause` finding nothing to swap — commits nothing). Each commit sends and stores
/// the whole state twice (before and after), so its size is the size of every change.
pub(super) async fn commit_audio_state(
    repo: &dyn Repository,
    ctx: &PermissionContext,
    room: &Room,
    doc: &crate::data::document::Document,
    current: &AudioStateEngine,
    next: &AudioStateEngine,
    now: i64,
) -> Result<(), TransportError> {
    if next == current {
        return Ok(());
    }
    let next = without_unheard(repo, room.world_id, next, now).await;
    let change = FieldChange {
        path: "/engine".into(),
        old: doc.engine.clone().unwrap_or(serde_json::Value::Null),
        new: serde_json::to_value(&next).map_err(|_| TransportError::Internal)?,
        remove: false,
    };
    room.commit_ops_locked(
        repo,
        ctx,
        vec![Operation::Update {
            doc_id: doc.id,
            changes: vec![change],
        }],
        now,
        WriteOrigin::AudioTransport,
        None,
    )
    .await
    .map_err(|_| TransportError::Internal)?;
    Ok(())
}

/// Server rule: when the session pause flips, pause or resume the world's playing audio. A pause
/// (`before.paused` false, `after.paused` true) pauses every track when `after.pause_audio` is
/// set, marking each track it paused `session_paused`; a resume (true to false) resumes only the
/// `session_paused` tracks. The decision keys on whether audio is HELD (`paused && pause_audio`)
/// before and after the write, so flipping the audio switch during a pause pauses or resumes the
/// flagged tracks at once and no `session_paused` marker outlives the pause. A hand-paused track
/// stays paused, and a world whose GM left audio alone is never touched. Called from
/// `Room::publish` with `publish_guard` held, and best-effort: the pause
/// write itself has committed already, so a failed audio commit never undoes it.
pub(crate) async fn on_session_pause(
    repo: &dyn Repository,
    ctx: &PermissionContext,
    room: &Room,
    world_id: Uuid,
    before: &SessionState,
    after: &SessionState,
    now: i64,
) {
    let held_before = before.paused && before.pause_audio;
    let held_after = after.paused && after.pause_audio;
    let pausing = !held_before && held_after;
    if !pausing && !(held_before && !held_after) {
        return;
    }
    let Ok(docs) = repo.query_documents(world_id, AUDIO_STATE_DOC_TYPE).await else {
        return;
    };
    let Some(doc) = docs.into_iter().next() else {
        return;
    };
    let state: AudioStateEngine = eng::engine_of(&doc);
    let next = if pausing {
        crate::audio::state::pause_all(&state, now as f64)
    } else {
        crate::audio::state::resume_all(&state, now as f64)
    };
    let _ = commit_audio_state(repo, ctx, room, &doc, &state, &next, now).await;
}

/// Server rule: stop every active sound, as one commit. Called with `publish_guard` held, by the
/// sweep that finds a world empty for `AUDIO_EMPTY_GRACE_MS`.
pub(crate) async fn stop_all(
    repo: &dyn Repository,
    ctx: &PermissionContext,
    room: &Room,
    world_id: Uuid,
    now: i64,
) {
    let Ok(docs) = repo.query_documents(world_id, AUDIO_STATE_DOC_TYPE).await else {
        return;
    };
    let Some(doc) = docs.into_iter().next() else {
        return;
    };
    let state: AudioStateEngine = eng::engine_of(&doc);
    let mut next = state.clone();
    next.playing.clear();
    next.finished.clear();
    let _ = commit_audio_state(repo, ctx, room, &doc, &state, &next, now).await;
}

/// The post-image after moving on every entry that has played to its end by `now`, with the
/// `audio-state` document and its current state; `None` when no entry is due. Reads only:
/// `advance_ended` commits it, and the sweep calls this without the guard to skip an idle world
/// cheaply. A due entry takes the same step a GM's Next takes (`AudioOp::TrackEnded`): the next
/// track of a sequential or shuffle playlist, or removal for a soundboard sound and a lone sound.
/// An entry another track follows is due when its fade out begins (see `state::due_ids`). An entry
/// whose asset was deleted is due at once, looping or not; the playlist then moves on to a track
/// whose asset exists, and stops when none does.
pub(crate) async fn plan_advance(
    repo: &dyn Repository,
    world_id: Uuid,
    now: i64,
) -> Result<
    Option<(
        crate::data::document::Document,
        AudioStateEngine,
        AudioStateEngine,
    )>,
    TransportError,
> {
    let docs = repo
        .query_documents(world_id, AUDIO_STATE_DOC_TYPE)
        .await
        .map_err(|_| TransportError::Internal)?;
    let doc = docs
        .into_iter()
        .next()
        .ok_or(TransportError::NoAudioState)?;
    let state: AudioStateEngine = eng::engine_of(&doc);
    // Nothing playing: skip the asset and playlist reads.
    if !state.playing.iter().any(|t| t.paused_at.is_none()) {
        return Ok(None);
    }
    let mut lengths: HashMap<String, AssetLength> = HashMap::new();
    let mut playlists: HashMap<Uuid, PlaylistEngine> = HashMap::new();
    for t in state.playing.iter().filter(|t| t.paused_at.is_none()) {
        if !lengths.contains_key(&t.asset) {
            lengths.insert(t.asset.clone(), asset_length(repo, &t.asset).await?);
        }
        if let Some(pid) = t.playlist {
            if !playlists.contains_key(&pid) {
                let found =
                    prefetch_playlist(repo, world_id, &state, &AudioOp::Next { id: t.id }).await?;
                playlists.extend(found);
            }
        }
    }
    let mut due = crate::audio::state::due_ids(
        &state,
        now as f64,
        &|t| lengths.get(&t.asset).and_then(|l| l.known()),
        &|t| {
            t.playlist
                .and_then(|pid| playlists.get(&pid))
                .is_some_and(|pl| pl.mode != eng::PlaylistMode::Soundboard)
        },
    );
    due.extend(
        state
            .playing
            .iter()
            .filter(|t| t.paused_at.is_none())
            .filter(|t| lengths.get(&t.asset) == Some(&AssetLength::Missing))
            .map(|t| t.id),
    );
    if due.is_empty() {
        return Ok(None);
    }
    let lookup = |id: Uuid| playlists.get(&id).cloned();
    let mut next = state.clone();
    for id in due {
        let budget = next
            .playing
            .iter()
            .find(|t| t.id == id)
            .and_then(|t| t.playlist)
            .and_then(|pid| playlists.get(&pid))
            .map_or(1, |pl| pl.tracks.len().max(1));
        let mut current = id;
        let mut tries = 0;
        while let Some(pos) = next.playing.iter().position(|t| t.id == current) {
            let before = next.playing.len();
            next = crate::audio::state::apply(
                &next,
                &AudioOp::TrackEnded { id: current },
                now as f64,
                &lookup,
            )
            .map_err(TransportError::Op)?;
            if next.playing.len() != before {
                break;
            }
            let moved = next.playing[pos].clone();
            if !lengths.contains_key(&moved.asset) {
                lengths.insert(moved.asset.clone(), asset_length(repo, &moved.asset).await?);
            }
            if lengths.get(&moved.asset) != Some(&AssetLength::Missing) {
                break;
            }
            // The track it landed on has no file either: try the next one, and end the playlist
            // once every track has been tried. A listener still hears out the tracks before it,
            // so the entry is taken off rather than stopped.
            tries += 1;
            if tries >= budget {
                next.playing.remove(pos);
                break;
            }
            current = moved.id;
        }
    }
    Ok(Some((doc, state, next)))
}

/// Commit `plan_advance`'s result. Called with `publish_guard` HELD, and plans again under the
/// guard so a transport that landed since the unguarded look is never overwritten.
pub(crate) async fn advance_ended(
    repo: &dyn Repository,
    ctx: &PermissionContext,
    room: &Room,
    world_id: Uuid,
    now: i64,
) -> Result<(), TransportError> {
    if let Some((doc, state, next)) = plan_advance(repo, world_id, now).await? {
        commit_audio_state(repo, ctx, room, &doc, &state, &next, now).await?;
    }
    Ok(())
}

/// Where a playlist keeps what its playing tracks follow: the tracks themselves (their volumes with
/// them), and the fades (with the
/// channel their default depends on) of a track that sets none of its own.
const PLAYED_PATHS: [&str; 4] = [
    "/engine/tracks",
    "/engine/fadeInMs",
    "/engine/fadeOutMs",
    "/engine/channel",
];

/// The documents `ops` write a playlist's tracks or fades of (an `Update` with a change at or under one
/// of `PLAYED_PATHS`). `Room::publish` hands each to `on_playlist_tracks` after the commit.
pub(crate) fn playlist_track_writes(ops: &[Operation]) -> Vec<Uuid> {
    ops.iter()
        .filter_map(|op| match op {
            Operation::Update { doc_id, changes }
                if changes
                    .iter()
                    .any(|c| PLAYED_PATHS.iter().any(|p| c.path.starts_with(p))) =>
            {
                Some(*doc_id)
            }
            _ => None,
        })
        .collect()
}

/// Server rule: when a playlist's tracks or fades were written, copy each track's volume, Loop, Synced and
/// fades to the entry that is playing it (`state::sync_tracks`), so the settings apply to the track that is
/// playing for everyone listening and for the server's decision to move on. Called from
/// `Room::publish` with `publish_guard` held, and best-effort like `on_session_pause`: the write
/// itself has committed already. A document that is not a playlist of this world changes nothing.
pub(crate) async fn on_playlist_tracks(
    repo: &dyn Repository,
    ctx: &PermissionContext,
    room: &Room,
    world_id: Uuid,
    playlist: Uuid,
    now: i64,
) {
    let Ok(docs) = repo.query_documents(world_id, AUDIO_STATE_DOC_TYPE).await else {
        return;
    };
    let Some(doc) = docs.into_iter().next() else {
        return;
    };
    let state: AudioStateEngine = eng::engine_of(&doc);
    let finished = state.finished.iter().map(|f| &f.track);
    let mut heard = state.playing.iter().chain(finished);
    if !heard.any(|t| t.playlist == Some(playlist)) {
        return;
    }
    let Ok(cache) = prefetch_playlist(
        repo,
        world_id,
        &state,
        &AudioOp::Play {
            playlist: Some(playlist),
            asset: None,
            track_index: None,
            channel: None,
            gain: None,
            loop_: None,
        },
    )
    .await
    else {
        return;
    };
    let Some(pl) = cache.get(&playlist) else {
        return;
    };
    let mut lengths: HashMap<String, i64> = HashMap::new();
    for t in state
        .playing
        .iter()
        .filter(|t| t.playlist == Some(playlist))
    {
        if let Ok(AssetLength::Known(ms)) = asset_length(repo, &t.asset).await {
            lengths.insert(t.asset.clone(), ms);
        }
    }
    let next = crate::audio::state::sync_tracks(&state, playlist, pl, now as f64, &|a| {
        lengths.get(a).copied()
    });
    let _ = commit_audio_state(repo, ctx, room, &doc, &state, &next, now).await;
}
