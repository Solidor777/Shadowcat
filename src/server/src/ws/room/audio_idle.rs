//! Server-side audio upkeep per room: moving ended tracks on while someone is in the world, and
//! stopping every sound once the world has sat empty.
//!
//! A world with nobody in it plays nothing: `Room::audio_note_empty` starts a grace period when the
//! last person leaves, the sweep stops every active sound when the period runs out, and the next
//! person to enter restarts the active scene's background (`audio::background::on_world_entered`).
//! Someone back inside the grace period keeps the music going. A room created after a server
//! restart starts in the stopped state, so sounds the stored state still lists do not start again
//! when the first person arrives.

use std::sync::Arc;

use super::Room;
use crate::data::engine::WorldSettingsEngine;
use crate::data::repository::Repository;
use uuid::Uuid;

/// How long a world sits empty before every active sound stops, in ms.
pub(crate) const AUDIO_EMPTY_GRACE_MS: i64 = 30_000;

/// How often the sweep looks for ended tracks and for worlds past the grace period. A track that
/// ends moves on at most this long late; a playlist with a fade out moves on early by its fade, so
/// the delay is not heard as a gap.
pub const AUDIO_SWEEP_PERIOD: std::time::Duration = std::time::Duration::from_millis(250);

/// Whether a room's world is playing sound for somebody. Its transitions are
/// `Room::audio_note_entry`, `Room::audio_note_empty` and the sweep's expiry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AudioIdle {
    /// No sound is active and none is owed: the room is new, or the sweep stopped everything.
    /// The next entry restarts the scene background.
    Stopped,
    /// At least one person is in the world.
    Occupied,
    /// The last person left at this server time (ms); the sweep stops everything
    /// `AUDIO_EMPTY_GRACE_MS` later.
    EmptySince(i64),
}

impl Room {
    /// Record that a person's first connection entered the room at `now`, and report whether the
    /// caller must restart the world's audio (`Room::restart_audio`): true from the stopped
    /// state, and from an empty state whose grace period has run out but whose sweep has not yet
    /// stopped anything. Someone entering inside the grace period, or into an occupied room,
    /// changes nothing audible.
    ///
    /// # Examples
    ///
    /// ```text
    /// assert!(room.audio_note_entry(0)); // a new room: restart
    /// assert!(!room.audio_note_entry(1)); // already occupied
    /// ```
    pub(crate) fn audio_note_entry(&self, now: i64) -> bool {
        let mut idle = self.audio_idle.lock().unwrap_or_else(|e| e.into_inner());
        let restart = match *idle {
            AudioIdle::Stopped => true,
            AudioIdle::EmptySince(since) => now - since >= AUDIO_EMPTY_GRACE_MS,
            AudioIdle::Occupied => false,
        };
        *idle = AudioIdle::Occupied;
        restart
    }

    /// Record that the last person left at `now`: starts the grace period. A no-op while anybody
    /// is still connected (checked under the same lock `audio_note_entry` takes) or when sounds
    /// are already stopped.
    ///
    /// # Examples
    ///
    /// ```text
    /// room.audio_note_entry(0);
    /// room.audio_note_empty(5); // grace period starts
    /// assert!(!room.audio_note_entry(6)); // back in time: music keeps going
    /// ```
    pub(crate) fn audio_note_empty(&self, now: i64) {
        let mut idle = self.audio_idle.lock().unwrap_or_else(|e| e.into_inner());
        if *idle == AudioIdle::Occupied && self.presence_online().is_empty() {
            *idle = AudioIdle::EmptySince(now);
        }
    }

    /// Whether the room is inside its grace period. `RoomRegistry::reap_if_empty` keeps such a
    /// room so the sweep can stop its sounds.
    ///
    /// # Examples
    ///
    /// ```text
    /// assert!(!room.audio_holds()); // a new room
    /// ```
    pub(crate) fn audio_holds(&self) -> bool {
        matches!(
            *self.audio_idle.lock().unwrap_or_else(|e| e.into_inner()),
            AudioIdle::EmptySince(_)
        )
    }

    /// Stop whatever the stored state lists as playing and start the active scene's background,
    /// the entry rule for a world whose sounds were stopped.
    ///
    /// # Examples
    ///
    /// ```text
    /// if room.audio_note_entry(now) { room.restart_audio(repo, now).await; }
    /// ```
    pub(crate) async fn restart_audio(&self, repo: &dyn Repository, now: i64) {
        let _guard = self.publish_guard.lock().await;
        let Some(ctx) = crate::data::world_seed::seed_author(repo, self.world_id).await else {
            return;
        };
        let active = self.active_scene().await;
        crate::audio::background::on_world_entered(repo, &ctx, self, self.world_id, active, now)
            .await;
    }

    /// The world's active scene, from the world-settings document.
    pub(super) async fn active_scene(&self) -> Option<Uuid> {
        self.scene
            .read()
            .await
            .world_settings_doc()
            .and_then(|d| crate::data::engine::engine_of::<WorldSettingsEngine>(d).active_scene)
    }

    /// One sweep step at `now`: with somebody in the room, move every ended track on; with nobody
    /// and the grace period run out, stop every sound and return `true` (the caller may then drop
    /// the room, see `RoomRegistry::reap_if_empty`). Takes `publish_guard` only when there is
    /// something to commit, so an idle world never contends with a publish. A world with no GM
    /// member cannot author the commit and keeps its state.
    ///
    /// # Examples
    ///
    /// ```text
    /// let stopped = room.sweep_audio(repo, now).await?;
    /// ```
    pub(crate) async fn sweep_audio(
        &self,
        repo: &dyn Repository,
        now: i64,
    ) -> Result<bool, crate::audio::transport::TransportError> {
        if !self.presence_online().is_empty() {
            if crate::audio::transport::plan_advance(repo, self.world_id, now)
                .await?
                .is_none()
            {
                return Ok(false);
            }
            let _guard = self.publish_guard.lock().await;
            if let Some(ctx) = crate::data::world_seed::seed_author(repo, self.world_id).await {
                crate::audio::transport::advance_ended(repo, &ctx, self, self.world_id, now)
                    .await?;
            }
            return Ok(false);
        }
        let expired = matches!(
            *self.audio_idle.lock().unwrap_or_else(|e| e.into_inner()),
            AudioIdle::EmptySince(since) if now - since >= AUDIO_EMPTY_GRACE_MS
        );
        if !expired {
            return Ok(false);
        }
        let _guard = self.publish_guard.lock().await;
        // Re-check under the guard: an entry that landed meanwhile owns the audio now.
        {
            let mut idle = self.audio_idle.lock().unwrap_or_else(|e| e.into_inner());
            if !matches!(*idle, AudioIdle::EmptySince(since) if now - since >= AUDIO_EMPTY_GRACE_MS)
            {
                return Ok(false);
            }
            *idle = AudioIdle::Stopped;
        }
        if let Some(ctx) = crate::data::world_seed::seed_author(repo, self.world_id).await {
            crate::audio::transport::stop_all(repo, &ctx, self, self.world_id, now).await;
        }
        Ok(true)
    }
}

/// Spawn the background task that runs `Room::sweep_audio` on every live room each `period`,
/// then drops each room whose sounds it just stopped. A failed step is logged and retried on the next
/// tick. The task ends when `shutdown` reports a requested shutdown (or its sender is dropped).
///
/// # Examples
///
/// ```text
/// spawn_audio_sweep(ws.rooms.clone(), repo.clone(), ws.shutdown.clone(), AUDIO_SWEEP_PERIOD);
/// ```
pub fn spawn_audio_sweep(
    rooms: Arc<super::RoomRegistry>,
    repo: Arc<crate::data::sqlite::SqliteRepository>,
    mut shutdown: tokio::sync::watch::Receiver<bool>,
    period: std::time::Duration,
) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(period);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                _ = tick.tick() => {}
                _ = shutdown.wait_for(|requested| *requested) => return,
            }
            let now = crate::ws::time::now_millis();
            for room in rooms.live_rooms() {
                match room.sweep_audio(repo.as_ref(), now).await {
                    Ok(true) => rooms.reap_if_empty(room.world_id),
                    Ok(false) => {}
                    Err(e) => {
                        tracing::warn!(world = %room.world_id, error = %e, "audio sweep failed");
                    }
                }
            }
        }
    });
}
