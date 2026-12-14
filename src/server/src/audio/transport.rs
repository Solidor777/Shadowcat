//! This module handles `AudioTransport` frames and the active-scene ambience swap.
//!
//! Handling authorizes (every op except the `TrackEnded` report is GM-only), resolves the one
//! playlist an op could need, applies the pure `state::apply`, and commits the `audio-state` Update
//! under `WriteOrigin::AudioTransport`. The module also holds `on_active_scene`, the server rule
//! that swaps a scene's ambience playlist when `world-settings.activeScene` commits, and
//! `on_session_pause`, which pauses or resumes every playing track when the session pause flips.
//! `ws::room::Room::publish`'s own hooks call both; neither is a client-driven path.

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
/// the client-observed end report any world member may send — its own elapsed-duration gate
/// (in `handle_transport_locked`) is what stops it skipping a track early, so no GM check
/// applies to it. Everything else (state read, apply, commit) runs inside `publish_guard`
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

/// The guarded body `Room::commit_audio_transport` runs with `publish_guard` HELD (never call
/// this directly without the guard — `commit_ops_locked`'s ECS-hydration precondition).
/// `AudioOp::Next` is the GM's EXPLICIT skip and applies unconditionally; `TrackEnded` is the
/// report path and is the ONLY place the elapsed-duration gate exists: a report naming a stale
/// id (already advanced by an earlier report) or arriving before the current track's computed
/// end time is a silent no-op (`Ok(())`, no `AudioError`), which is what makes "the first
/// client's report wins" true without punishing a merely-early second reporter with a visible
/// refusal. When the track's length is unknown only a GM's report advances it, and a track whose
/// playlist was deleted stops when it ends. Elapsed time is pause-aware: `paused_at.unwrap_or(now) - started_at` — paused time
/// is not playback time.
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
                return Ok(()); // stale id: already advanced by an earlier report
            };
            let duration_ms = match Uuid::parse_str(&track.asset) {
                Ok(asset_id) => repo
                    .get_asset(asset_id)
                    .await
                    .map_err(|_| TransportError::Internal)?
                    .and_then(|asset| asset.meta.duration_ms),
                Err(_) => None,
            };
            match duration_ms {
                Some(ms) => {
                    let elapsed = track.paused_at.unwrap_or(now_f) - track.started_at;
                    if elapsed < ms as f64 {
                        return Ok(()); // premature report
                    }
                }
                // With no known length (a file the pipeline could not walk, or a deleted asset)
                // a report cannot be told from an early one, and accepting it from anyone would
                // let any member skip tracks. The GM may skip at any time, so the GM's report
                // is enough.
                None if ctx.world_role == WorldRole::Gm => {}
                None => return Ok(()),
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
        if let Some(ambience) = scene_ambience(repo, world_id, new_id).await {
            let already = next
                .playing
                .iter()
                .any(|t| t.playlist == Some(ambience.playlist));
            if !already {
                if let Ok(Some(pl_doc)) = repo.get_document(ambience.playlist).await {
                    let pl_in_world =
                        matches!(pl_doc.scope, Scope::World { world_id: w } if w == world_id);
                    if pl_in_world && pl_doc.doc_type == PLAYLIST_DOC_TYPE {
                        if let Some(v) = &pl_doc.engine {
                            if let Ok(pl) = serde_json::from_value::<PlaylistEngine>(v.clone()) {
                                let op = AudioOp::Play {
                                    playlist: Some(ambience.playlist),
                                    asset: None,
                                    track_index: None,
                                    channel: Some(AudioChannel::Ambience),
                                    gain: Some(ambience.gain),
                                    loop_: None,
                                };
                                let lookup =
                                    |id: Uuid| (id == ambience.playlist).then(|| pl.clone());
                                if let Ok(applied) =
                                    crate::audio::state::apply(&next, &op, now as f64, &lookup)
                                {
                                    next = applied;
                                }
                            }
                        }
                    }
                }
            }
        }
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
