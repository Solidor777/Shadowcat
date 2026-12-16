//! The `Room::publish` hook for the active scene's background audio list: it reads the active
//! scene and its list before a write commits and hands the change to
//! `audio::background::on_background_change` after.

use super::Room;
use crate::data::command::Operation;
use crate::data::engine::{engine_of, BackgroundAudioItem, WorldSettingsEngine};
use crate::data::membership::PermissionContext;
use crate::data::repository::Repository;
use uuid::Uuid;

/// What a write found before it committed: the active scene and that scene's background list.
pub(super) struct BackgroundBefore {
    /// The active scene before the write.
    active: Option<Uuid>,
    /// `active`'s background audio list before the write.
    list: Vec<BackgroundAudioItem>,
}

impl Room {
    /// The world's active scene id, from the world-settings document in the scene ECS.
    async fn active_scene_id(&self) -> Option<Uuid> {
        self.scene
            .read()
            .await
            .world_settings_doc()
            .and_then(|d| engine_of::<WorldSettingsEngine>(d).active_scene)
    }

    /// Reads the active scene and its list when `ops` could change either: an update of the
    /// world-settings `/engine` or `/engine/activeScene`, or of the active scene's `/engine` or
    /// `/engine/backgroundAudio` (a whole-engine write covers undo, an import and a module).
    /// `None` when `ops` touch neither. Call before the commit.
    pub(super) async fn background_before(
        &self,
        repo: &dyn Repository,
        ops: &[Operation],
    ) -> Option<BackgroundBefore> {
        let ws_doc_id = self.scene.read().await.world_settings_doc().map(|d| d.id);
        let active = self.active_scene_id().await;
        let touched = ops.iter().any(|op| match op {
            Operation::Update { doc_id, changes } => {
                (Some(*doc_id) == ws_doc_id
                    && changes
                        .iter()
                        .any(|c| c.path == "/engine" || c.path == "/engine/activeScene"))
                    || (Some(*doc_id) == active
                        && changes.iter().any(|c| {
                            c.path == "/engine" || c.path.starts_with("/engine/backgroundAudio")
                        }))
            }
            _ => false,
        });
        if !touched {
            return None;
        }
        let list = match active {
            Some(scene) => {
                crate::audio::background::scene_background(repo, self.world_id, scene).await
            }
            None => Vec::new(),
        };
        Some(BackgroundBefore { active, list })
    }

    /// Applies the change `before` found: reads the active scene and its list after the commit and
    /// runs `audio::background::on_background_change` when either differs.
    pub(super) async fn background_after(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        before: BackgroundBefore,
        ts: i64,
    ) {
        let active = self.active_scene_id().await;
        let list = match active {
            Some(scene) => {
                crate::audio::background::scene_background(repo, self.world_id, scene).await
            }
            None => Vec::new(),
        };
        if active == before.active && list == before.list {
            return;
        }
        crate::audio::background::on_background_change(
            repo,
            ctx,
            self,
            self.world_id,
            &before.list,
            &list,
            ts,
        )
        .await;
    }
}
