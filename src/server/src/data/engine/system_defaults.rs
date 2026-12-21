//! This module defines the engine band for `system-defaults`.
//!
//! The band holds the active system module's declared defaults for every world setting. It is
//! resolved as the innermost non-engine layer of every settings chain (engine literal →
//! system → world → scene). Every leaf is optional; absent and `null` both mean "fall through".

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::combat::CombatDefaults;
use super::scene::{
    DiagonalRule, EasingMode, EnvironmentLight, FacingTurnRule, FogPooling, LightMode,
    MovementModel, MovementRestriction,
};

/// `Option`-lifted twin of `WorldSceneDefaults`; a field added there without
/// a twin here fails `world_scene_defaults_and_overlay_share_a_field_set`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::system_defaults::SceneDefaultsOverlay;
///
/// let overlay = SceneDefaultsOverlay { fog: Some(true), ..Default::default() };
/// assert_eq!(overlay.fog, Some(true));
/// assert!(overlay.light_mode.is_none()); // absent: falls through to the next layer
/// ```
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase", default)]
pub struct SceneDefaultsOverlay {
    /// Overrides `WorldSceneDefaults.los_restriction`.
    #[ts(optional = nullable)]
    pub los_restriction: Option<bool>,
    /// Overrides `WorldSceneDefaults.fog`.
    #[ts(optional = nullable)]
    pub fog: Option<bool>,
    /// Overrides `WorldSceneDefaults.lighting_enabled`.
    #[ts(optional = nullable)]
    pub lighting_enabled: Option<bool>,
    /// Overrides `WorldSceneDefaults.light_mode`.
    #[ts(optional = nullable)]
    pub light_mode: Option<LightMode>,
    /// Overrides `WorldSceneDefaults.environment`.
    #[ts(optional = nullable)]
    pub environment: Option<EnvironmentLight>,
    /// Overrides `WorldSceneDefaults.observer_vision`.
    #[ts(optional = nullable)]
    pub observer_vision: Option<bool>,
    /// Overrides `WorldSceneDefaults.movement_restriction`.
    #[ts(optional = nullable)]
    pub movement_restriction: Option<MovementRestriction>,
    /// Overrides `WorldSceneDefaults.movement_model`.
    #[ts(optional = nullable)]
    pub movement_model: Option<MovementModel>,
    /// Overrides `WorldSceneDefaults.partial_cell_leniency`.
    #[ts(optional = nullable)]
    pub partial_cell_leniency: Option<bool>,
    /// Overrides `WorldSceneDefaults.fog_pooling`.
    #[ts(optional = nullable)]
    pub fog_pooling: Option<FogPooling>,
    /// Overrides `WorldSceneDefaults.auto_rotate_tokens`.
    #[ts(optional = nullable)]
    pub auto_rotate_tokens: Option<bool>,
    /// Overrides `WorldSceneDefaults.facing_vision`.
    #[ts(optional = nullable)]
    pub facing_vision: Option<bool>,
    /// Overrides `WorldSceneDefaults.facing_turn_rule`.
    #[ts(optional = nullable)]
    pub facing_turn_rule: Option<FacingTurnRule>,
}

/// `Option`-lifted twin of `Pathfinding`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::system_defaults::PathfindingOverlay;
///
/// let overlay = PathfindingOverlay::default();
/// assert!(overlay.diagonal_rule.is_none()); // falls through to the enclosing layer
/// ```
#[derive(
    Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize, TS, schemars::JsonSchema,
)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase", default)]
pub struct PathfindingOverlay {
    /// Overrides `Pathfinding.diagonal_rule`.
    #[ts(optional = nullable)]
    pub diagonal_rule: Option<DiagonalRule>,
}

/// `Option`-lifted twin of `AnimationSettings`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::system_defaults::AnimationOverlay;
///
/// let overlay = AnimationOverlay { speed_cells_per_sec: Some(4.0), easing: None };
/// assert!(overlay.speed_cells_per_sec.unwrap() > 0.0);
/// ```
#[derive(
    Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize, TS, schemars::JsonSchema,
)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase", default)]
pub struct AnimationOverlay {
    /// Overrides `AnimationSettings.speed_cells_per_sec`; must be finite and `> 0`.
    #[ts(optional = nullable)]
    pub speed_cells_per_sec: Option<f64>,
    /// Overrides `AnimationSettings.easing`.
    #[ts(optional = nullable)]
    pub easing: Option<EasingMode>,
}

/// The engine body of the `system-defaults` singleton (mirrors the client's
/// `SystemDefaultsEngine`). Server-written from the installed system
/// package's manifest declaration (the world-config seed path — no client
/// origin may author it); `active_scene` is world state, not a setting, and
/// has no overlay.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::system_defaults::{AnimationOverlay, SystemDefaultsEngine};
///
/// let engine = SystemDefaultsEngine {
///     animation: Some(AnimationOverlay { speed_cells_per_sec: Some(4.0), easing: None }),
///     ..Default::default()
/// };
/// assert!(engine.animation.is_some());
/// assert!(engine.combat.is_none()); // no combat-rule overlay declared
/// ```
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase", default)]
pub struct SystemDefaultsEngine {
    /// Scene-defaults overlay.
    #[ts(optional = nullable)]
    pub scene: Option<SceneDefaultsOverlay>,
    /// Pathfinding overlay.
    #[ts(optional = nullable)]
    pub pathfinding: Option<PathfindingOverlay>,
    /// Animation overlay.
    #[ts(optional = nullable)]
    pub animation: Option<AnimationOverlay>,
    /// Combat-rule overlay (the same partial shape world and scene carry).
    #[ts(optional = nullable)]
    pub combat: Option<CombatDefaults>,
}

impl SceneDefaultsOverlay {
    /// A present environment intensity is within `0..=1`. Shared by every
    /// engine carrying this overlay (`SystemDefaultsEngine`,
    /// `WorldSettingsEngine`) — one statement of the range rule.
    pub(crate) fn validate(&self) -> Result<(), String> {
        if let Some(e) = &self.environment {
            if !(0.0..=1.0).contains(&e.intensity) {
                return Err("scene.environment.intensity must be within 0..=1".into());
            }
            e.validate()
                .map_err(|m| format!("scene.environment: {m}"))?;
        }
        Ok(())
    }
}

impl AnimationOverlay {
    /// A present speed is finite and `> 0`. Shared by every engine carrying
    /// this overlay — one statement of the range rule.
    pub(crate) fn validate(&self) -> Result<(), String> {
        if let Some(s) = self.speed_cells_per_sec {
            if !s.is_finite() || s <= 0.0 {
                return Err("animation.speedCellsPerSec must be finite and > 0".into());
            }
        }
        Ok(())
    }
}

impl SystemDefaultsEngine {
    /// The shared overlay range checks (`SceneDefaultsOverlay::validate`,
    /// `AnimationOverlay::validate`), and every combat lifecycle formula
    /// present parses.
    pub(crate) fn validate(&self) -> Result<(), String> {
        if let Some(c) = &self.combat {
            c.validate("combat")?;
        }
        if let Some(a) = &self.animation {
            a.validate()?;
        }
        if let Some(s) = &self.scene {
            s.validate()?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
