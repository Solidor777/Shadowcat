//! What the sound and the session pause do about a committed write: `Room::before_write` reads the
//! state they compare with, and `Room::after_write` carries the difference out. `Room::publish` and
//! `Room::put_back` both commit between the two.

use super::background_audio::BackgroundBefore;
use super::Room;
use crate::commands::call::{dry_run, note_follow_on};
use crate::data::command::Operation;
use crate::data::engine::SessionState;
use crate::data::membership::PermissionContext;
use crate::data::repository::Repository;
use uuid::Uuid;

/// What sound and the session pause found before a write.
pub(super) struct BeforeWrite {
    /// The session state, when the write touches the world settings.
    session: Option<SessionState>,
    /// The active scene and its sounds, when the write could change either.
    background: Option<BackgroundBefore>,
    /// The playlists whose played settings the write changes.
    playlists: Vec<Uuid>,
}

impl Room {
    /// Reads what `after_write` compares with. Call before `ops` commit, under `publish_guard`.
    ///
    /// # Examples
    ///
    /// ```text
    /// let before = self.before_write(repo, &ops).await;
    /// let command = self.commit_ops_locked(repo, ctx, ops, ts, origin, tag).await?;
    /// self.after_write(repo, ctx, before, ts).await;
    /// ```
    pub(super) async fn before_write(
        &self,
        repo: &dyn Repository,
        ops: &[Operation],
    ) -> BeforeWrite {
        BeforeWrite {
            session: self.session_before_write(ops).await,
            background: self.background_before(repo, ops).await,
            playlists: crate::audio::transport::playlist_track_writes(ops),
        }
    }

    /// Lets the playing sounds follow a committed write: a pause or resume of the session, a new
    /// active scene or sound list, and new playlist settings. A dry run only notes them.
    ///
    /// # Examples
    ///
    /// ```text
    /// self.after_write(repo, ctx, before, ts).await;
    /// ```
    pub(super) async fn after_write(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        before: BeforeWrite,
        ts: i64,
    ) {
        let BeforeWrite {
            session,
            background,
            playlists,
        } = before;
        if dry_run() {
            if session.is_some() {
                note_follow_on(
                    "pause or resume the sounds that play, if the session pause changes",
                );
            }
            if background.is_some() {
                note_follow_on(
                    "change the background sound, if the active scene or its list changes",
                );
            }
            if !playlists.is_empty() {
                note_follow_on("pass new playlist settings on to the tracks that play");
            }
            return;
        }
        if let Some(before) = session {
            let after = self.session_state().await;
            crate::audio::transport::on_session_pause(
                repo,
                ctx,
                self,
                self.world_id,
                &before,
                &after,
                ts,
            )
            .await;
        }
        if let Some(before) = background {
            self.background_after(repo, ctx, before, ts).await;
        }
        for playlist in playlists {
            crate::audio::transport::on_playlist_tracks(
                repo,
                ctx,
                self,
                self.world_id,
                playlist,
                ts,
            )
            .await;
        }
    }
}
