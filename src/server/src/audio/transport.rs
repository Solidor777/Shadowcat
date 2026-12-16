//! This module handles `AudioTransport` frames and the active-scene ambience swap.
//!
//! Handling authorizes (every op is GM-only except the `TrackEnded` report, which only moves a
//! track of unknown length on), resolves the one
//! playlist an op could need, applies the pure `state::apply`, and commits the `audio-state` Update
//! under `WriteOrigin::AudioTransport`. The module also holds `on_active_scene`, the server rule
//! that swaps a scene's ambience playlist when `world-settings.activeScene` commits, and
//! `on_session_pause`, which pauses or resumes every playing track when the session pause flips.
//! `ws::room::Room::publish`'s own hooks call both; neither is a client-driven path. The server
//! also moves ended tracks on by itself (`plan_advance`, `advance_ended`), stops every sound
//! (`stop_all`) once a world has sat empty, and restarts the active scene's background
//! (`on_world_entered`) when somebody enters a world whose sounds were stopped; `ws::room`'s
//! audio sweep and the connection handler drive those.

use std::collections::HashMap;
use std::fmt;

use uuid::Uuid;

use crate::data::command::{FieldChange, Operation, WriteOrigin};
use crate::data::document::{Scope, WorldRole};
use crate::data::engine::{
    self as eng, AudioChannel, AudioStateEngine, PlaylistEngine, SessionState,
    AUDIO_STATE_DOC_TYPE, PLAYLIST_DOC_TYPE,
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
        // A failed read is an error, never an absent playlist: an absent one stops an ended track.
        let found = repo
            .get_document(pid)
            .await
            .map_err(|_| TransportError::Internal)?;
        if let Some(doc) = found {
            let in_world = matches!(doc.scope, Scope::World { world_id: w } if w == world_id);
            if in_world && doc.doc_type == PLAYLIST_DOC_TYPE {
                if let Some(v) = &doc.engine {
                    if let Ok(pl) = serde_json::from_value::<PlaylistEngine>(v.clone()) {
                        cache.insert(pid, pl);
                    }
                }
            }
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

/// The length in ms of `asset`'s audio, or `None` when the pipeline recorded none (a file it could
/// not walk, a deleted asset, or an id that is not an asset id).
async fn asset_duration_ms(
    repo: &dyn Repository,
    asset: &str,
) -> Result<Option<i64>, TransportError> {
    let Ok(asset_id) = Uuid::parse_str(asset) else {
        return Ok(None);
    };
    Ok(repo
        .get_asset(asset_id)
        .await
        .map_err(|_| TransportError::Internal)?
        .and_then(|a| a.meta.duration_ms))
}

/// The guarded body `Room::commit_audio_transport` runs with `publish_guard` HELD (never call
/// this directly without the guard — `commit_ops_locked`'s ECS-hydration precondition).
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
            if asset_duration_ms(repo, &track.asset).await?.is_some()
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
    let next =
        crate::audio::state::apply(&state, &op, now_f, &lookup).map_err(TransportError::Op)?;
    commit_audio_state(repo, ctx, room, &doc, &state, &next, now).await
}

/// Shared commit tail: writes `next` over `current` at `/engine` on `doc`, under
/// `WriteOrigin::AudioTransport`, IFF the two differ (an unchanged state — e.g. `on_active_scene`
/// finding nothing to swap — commits nothing).
async fn commit_audio_state(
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
    let change = FieldChange {
        path: "/engine".into(),
        old: doc.engine.clone().unwrap_or(serde_json::Value::Null),
        new: serde_json::to_value(next).map_err(|_| TransportError::Internal)?,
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

/// Server rule: when the world's active scene changes (`world-settings.activeScene` commits,
/// detected by `Room::publish`'s own hook — see that function's own doc), stop the PREVIOUS
/// scene's ambience entries (matched by playlist id) and start the NEW scene's ambience
/// playlist, if it declares one and it is not already playing. Best-effort: any read/parse
/// failure along the way silently skips that half (never blocks the activeScene write itself,
/// which has already committed by the time this runs). Called from `publish` with
/// `publish_guard` already held — it must NOT re-acquire it (tokio Mutex is non-reentrant),
/// which is why it never routes through `Room::commit_audio_transport`.
pub(crate) async fn on_active_scene(
    repo: &dyn Repository,
    ctx: &PermissionContext,
    room: &Room,
    world_id: Uuid,
    old_active: Option<Uuid>,
    new_active: Option<Uuid>,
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

    if let Some(old_id) = old_active {
        if let Some(ambience) = scene_ambience(repo, world_id, old_id).await {
            next.playing
                .retain(|t| t.playlist != Some(ambience.playlist));
        }
    }
    if let Some(new_id) = new_active {
        start_scene_ambience(repo, world_id, &mut next, new_id, now).await;
    }

    let _ = commit_audio_state(repo, ctx, room, &doc, &state, &next, now).await;
}

/// Server rule: when the session pause flips, pause or resume the world's playing audio. A pause
/// (`before.paused` false, `after.paused` true) pauses every track when `after.pause_audio` is
/// set, marking each track it paused `session_paused`; a resume (true to false) resumes only the
/// `session_paused` tracks. The decision keys on whether audio is HELD (`paused && pause_audio`)
/// before and after the write, so flipping the audio switch during a pause pauses or resumes the
/// flagged tracks at once and no `session_paused` marker outlives the pause. A hand-paused track
/// stays paused, and a world whose GM left audio alone is never touched. Called from
/// `Room::publish` with `publish_guard` held, and best-effort like `on_active_scene`: the pause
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

/// Start `scene`'s ambience playlist in `next`, unless it declares none or already plays. A
/// soundboard playlist starts every sound at once (`AudioOp::Play` naming no track). Best-effort:
/// a read, parse or cap failure leaves `next` unchanged.
async fn start_scene_ambience(
    repo: &dyn Repository,
    world_id: Uuid,
    next: &mut AudioStateEngine,
    scene: Uuid,
    now: i64,
) {
    let Some(ambience) = scene_ambience(repo, world_id, scene).await else {
        return;
    };
    if next
        .playing
        .iter()
        .any(|t| t.playlist == Some(ambience.playlist))
    {
        return;
    }
    let Ok(Some(pl_doc)) = repo.get_document(ambience.playlist).await else {
        return;
    };
    let in_world = matches!(pl_doc.scope, Scope::World { world_id: w } if w == world_id);
    if !in_world || pl_doc.doc_type != PLAYLIST_DOC_TYPE {
        return;
    }
    let Some(pl) = pl_doc
        .engine
        .and_then(|v| serde_json::from_value::<PlaylistEngine>(v).ok())
    else {
        return;
    };
    let op = AudioOp::Play {
        playlist: Some(ambience.playlist),
        asset: None,
        track_index: None,
        channel: Some(AudioChannel::Ambience),
        gain: Some(ambience.gain),
        loop_: None,
    };
    let lookup = |id: Uuid| (id == ambience.playlist).then(|| pl.clone());
    if let Ok(applied) = crate::audio::state::apply(next, &op, now as f64, &lookup) {
        *next = applied;
    }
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
    let _ = commit_audio_state(repo, ctx, room, &doc, &state, &next, now).await;
}

/// Server rule: when somebody enters a world whose sounds were stopped (the world sat empty past
/// the grace period, or the server restarted), stop whatever the stored state still lists as
/// playing and start the active scene's ambience playlist, the scene's background. Everything
/// else stays stopped. Called with `publish_guard` held and best-effort like `on_active_scene`.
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
    let mut next = state.clone();
    next.playing.clear();
    if let Some(scene) = active_scene {
        start_scene_ambience(repo, world_id, &mut next, scene, now).await;
    }
    let _ = commit_audio_state(repo, ctx, room, &doc, &state, &next, now).await;
}

/// The post-image after moving on every entry that has played to its end by `now`, with the
/// `audio-state` document and its current state; `None` when no entry is due. Reads only:
/// `advance_ended` commits it, and the sweep calls this without the guard to skip an idle world
/// cheaply. A due entry takes the same step a GM's Next takes (`AudioOp::TrackEnded`): the next
/// track of a sequential or shuffle playlist, or removal for a soundboard sound and a lone sound.
/// An entry of a crossfading playlist is due its `fade_ms` early (see `state::due_ids`).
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
    // Nothing that can end by itself: skip the asset and playlist reads.
    if !state
        .playing
        .iter()
        .any(|t| t.paused_at.is_none() && !t.loop_)
    {
        return Ok(None);
    }
    let mut durations: HashMap<String, Option<i64>> = HashMap::new();
    let mut playlists: HashMap<Uuid, PlaylistEngine> = HashMap::new();
    for t in state
        .playing
        .iter()
        .filter(|t| t.paused_at.is_none() && !t.loop_)
    {
        if !durations.contains_key(&t.asset) {
            durations.insert(t.asset.clone(), asset_duration_ms(repo, &t.asset).await?);
        }
        if let Some(pid) = t.playlist {
            if !playlists.contains_key(&pid) {
                let found =
                    prefetch_playlist(repo, world_id, &state, &AudioOp::Next { id: t.id }).await?;
                playlists.extend(found);
            }
        }
    }
    let due = crate::audio::state::due_ids(
        &state,
        now as f64,
        &|t| durations.get(&t.asset).copied().flatten(),
        &|t| {
            t.playlist
                .and_then(|pid| playlists.get(&pid))
                .filter(|pl| pl.mode != eng::PlaylistMode::Soundboard)
                .map_or(0, |pl| pl.fade_ms)
        },
    );
    if due.is_empty() {
        return Ok(None);
    }
    let lookup = |id: Uuid| playlists.get(&id).cloned();
    let mut next = state.clone();
    for id in due {
        next = crate::audio::state::apply(&next, &AudioOp::TrackEnded { id }, now as f64, &lookup)
            .map_err(TransportError::Op)?;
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

/// `scene`'s `SceneEngine.ambience`, or `None` on any read/parse failure, absence, or the
/// document not belonging to `world_id` (fail-closed, same shape `prefetch_playlist`'s own
/// scope check takes).
async fn scene_ambience(
    repo: &dyn Repository,
    world_id: Uuid,
    scene: Uuid,
) -> Option<eng::scene::SceneAmbience> {
    let doc = repo.get_document(scene).await.ok().flatten()?;
    if !matches!(doc.scope, Scope::World { world_id: w } if w == world_id) {
        return None;
    }
    let v = doc.engine?;
    serde_json::from_value::<eng::SceneEngine>(v).ok()?.ambience
}
