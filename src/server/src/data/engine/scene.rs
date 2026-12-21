//! This module defines the engine bands of scenes, world settings, lights and vision.
//!
//! The doc_types are `scene`, `world-settings`, `light`, `vision-modes` and `light-gradation`.
//!
//! The client's `SceneEngine`, `WorldSceneDefaults`, `WorldSettingsEngine`, `LightEngine`,
//! `VisionMode` and `GradationBand` are the TypeScript types generated from these structs. A
//! scene's or light's name lives on the envelope `name`, so neither `SceneEngine` nor `LightEngine`
//! carries one.

// Ratchet: every item in this module must carry a doc comment, enforced by
// the two crate-level deny attributes this module declares.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;
use uuid::Uuid;

/// Which movement engine a scene uses — the dispatch axis between the grid
/// A* pathfinder and the continuous/navmesh router (`SceneEcs::pathfind`).
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::MovementModel;
///
/// assert_ne!(MovementModel::GridStepped, MovementModel::Continuous);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(rename_all = "kebab-case")]
pub enum MovementModel {
    /// Cell-to-cell movement on the grid (A* over cells).
    GridStepped,
    /// Free continuous movement routed on the navmesh (polyanya).
    Continuous,
}

/// How far a player-driven token may reach. The per-cell traversal gate is
/// `scene::move_exec::execute_move`/`gate_walk` (the sole traversal decision);
/// `Room::publish` additionally consults this for its Create-placement gate
/// (center cell only).
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::MovementRestriction;
///
/// let restriction = MovementRestriction::Visible;
/// assert_eq!(restriction, MovementRestriction::Visible);
/// assert_ne!(restriction, MovementRestriction::Unrestricted);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(rename_all = "lowercase")]
pub enum MovementRestriction {
    /// Only cells the mover can currently see.
    Visible,
    /// Anywhere already revealed (explored fog), seen now or before.
    Revealed,
    /// No visibility gating (walls/regions still apply).
    Unrestricted,
}

/// Scene lighting mode.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::LightMode;
///
/// assert_ne!(LightMode::GlobalIllumination, LightMode::EnvironmentLight);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
pub enum LightMode {
    /// Everything fully lit; placed lights are cosmetic.
    #[serde(rename = "globalIllumination")]
    GlobalIllumination,
    /// The scene's ambient `EnvironmentLight` + placed lights drive
    /// illumination (and therefore lighting-aware vision).
    #[serde(rename = "environmentLight")]
    EnvironmentLight,
}

/// Diagonal-step cost rule for the grid pathfinder (`pathfinding::find`).
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::DiagonalRule;
///
/// let rule = DiagonalRule::Euclidean;
/// assert_eq!(rule, DiagonalRule::Euclidean);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(rename_all = "lowercase")]
pub enum DiagonalRule {
    /// Diagonals cost the same as orthogonals (D&D 5e-style).
    Chebyshev,
    /// Diagonals alternate 1-2-1-2 cells (PF/3.5-style).
    Alternating,
    /// Diagonals cost sqrt(2).
    Euclidean,
    /// Diagonals cost the same as two orthogonal steps (no diagonal
    /// shortcut; diagonal moves themselves stay legal).
    Manhattan,
    /// Diagonals cost 1.5x an orthogonal step — a flat multiplier standing in
    /// for the alternating approximation. Cost-only: a diagonal step stays
    /// legal, exactly as under `Chebyshev`/`Euclidean`/`Manhattan`.
    Approximate,
    /// Diagonal moves are illegal, in the router and in the move executor:
    /// `SquareGrid::neighbors_with_cost` enumerates only the four orthogonal
    /// directions under this rule, so a diagonal edge is absent from the search
    /// graph rather than merely expensive, and `execute_move` halts a non-GM
    /// walk at any grid step that neighbor set omits (a GM is exempt, like every
    /// gameplay gate). The one variant that changes ADJACENCY, not just cost. Inert on a hex scene: `HexGrid` carries no `rule` field at all
    /// (six uniform axial neighbors; no diagonal/orthogonal split exists).
    Orthogonal,
}

/// Token move-animation easing.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::EasingMode;
///
/// assert_ne!(EasingMode::EaseInOut, EasingMode::Linear);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
pub enum EasingMode {
    /// Accelerate then decelerate.
    #[serde(rename = "easeInOut")]
    EaseInOut,
    /// Constant speed.
    #[serde(rename = "linear")]
    Linear,
}

/// Ambient scene light for `LightMode::EnvironmentLight`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::EnvironmentLight;
///
/// let light = EnvironmentLight { color: "#0a0e1a".to_string(), intensity: 0.2 };
/// assert_eq!(light.intensity, 0.2);
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields)]
pub struct EnvironmentLight {
    /// `#rrggbb` ambient color.
    pub color: String,
    /// Ambient level 0..=1 (0 = darkness, placed lights only).
    pub intensity: f64,
}

impl EnvironmentLight {
    /// Ingress validation beyond serde shape: css-`#rrggbb` `color`. The `intensity`
    /// `0..=1` range is validated by each carrying overlay (`SceneDefaultsOverlay::validate`)
    /// rather than here, matching the existing shared-range-check convention for this field.
    pub(crate) fn validate(&self) -> Result<(), String> {
        crate::data::engine::geometry::validate_hex_color(&self.color)
    }
}

/// A scene's authored dimensions in GRID UNITS (width × height cells).
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::SceneDimensions;
///
/// let dims = SceneDimensions { width: 30.0, height: 20.0 };
/// assert_eq!(dims.width * dims.height, 600.0);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields)]
pub struct SceneDimensions {
    /// Width in grid cells.
    pub width: f64,
    /// Height in grid cells.
    pub height: f64,
}

/// Distance-per-cell scale for a scene grid. `unit` is a display label
/// (e.g. "ft", "m").
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::GridDistance;
///
/// let distance = GridDistance { per_cell: 5.0, unit: "ft".to_string() };
/// assert_eq!(distance.per_cell, 5.0);
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct GridDistance {
    /// Distance one cell represents, in `unit`s.
    pub per_cell: f64,
    /// Display label (e.g. "ft", "m") — never interpreted.
    pub unit: String,
}

/// A scene's grid geometry. There is NO fallback size anywhere downstream:
/// consumers refuse (`None`/empty) on an absent grid rather than synthesizing
/// a default (`scene_grid_sizes` is the sole defaulting source).
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::Grid;
///
/// let grid = Grid { kind: "square".to_string(), size: 50.0, distance: None, opacity: None };
/// assert!(grid.distance.is_none());
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields)]
pub struct Grid {
    /// "square" | "hex". Ingress accepts any string within the engine band's
    /// `MAX_SYSTEM_BYTES` cap; `grid_kind_from` reads `"hex"` as a hex grid and every other
    /// spelling as square.
    pub kind: String,
    /// Cell size in scene units. For hex grids this is the OUTER radius
    /// (center-to-vertex circumradius) — `HexGrid` and the client's `GridSpec.size`
    /// share this convention so cell indices always agree.
    pub size: f64,
    /// Real-world distance scale; absent = unitless.
    #[serde(default)]
    pub distance: Option<GridDistance>,
    /// Grid line opacity, `0.0..=1.0`; absent = the default half-transparent lines. At `0.0` the
    /// client draws no grid lines. Ingress rejects a value outside the range (`SceneEngine::validate`).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub opacity: Option<f32>,
}

/// A point or offset in scene units.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::scene::Vec2;
///
/// let v = Vec2 { x: 20.0, y: 10.0 };
/// assert_eq!(v.x, 20.0);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields)]
pub struct Vec2 {
    /// Horizontal component, scene units.
    pub x: f64,
    /// Vertical component, scene units.
    pub y: f64,
}

/// The smallest `SceneEngine::background_scale`.
pub const MIN_BACKGROUND_SCALE: f32 = 0.1;

/// The largest `SceneEngine::background_scale`.
pub const MAX_BACKGROUND_SCALE: f32 = 10.0;

/// Which `explored_fog` bucket a scene's players accumulate into:
/// `Individual` keys memory per real `user_id`; `Shared`
/// pools every player's exploration into one bucket, keyed by the reserved
/// `Uuid::nil()` sentinel (`scene::explored::explored_fog_key`) — no schema
/// change, since `Uuid::new_v4()` can never produce the nil UUID.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::FogPooling;
///
/// assert_ne!(FogPooling::Individual, FogPooling::Shared);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(rename_all = "snake_case")]
pub enum FogPooling {
    /// Every player accumulates their own explored-fog memory.
    Individual,
    /// Every player reads/writes the SAME explored-fog memory for this scene.
    Shared,
}

/// When a player may rotate their own token (`scene::rotation_gate::rotation_refusal` decides;
/// a GM is never subject to it). `Free` lets a player turn a token at any time; `OwnTurn` lets
/// them turn it only while the token holds the turn in its scene's active combat, or when no
/// combat applies to it.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::FacingTurnRule;
///
/// assert_eq!(FacingTurnRule::default(), FacingTurnRule::Free);
/// ```
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS, schemars::JsonSchema,
)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(rename_all = "snake_case")]
pub enum FacingTurnRule {
    /// A player turns their token at any time.
    #[default]
    Free,
    /// A player turns their token only on its own combat turn.
    OwnTurn,
}

/// Per-scene overrides for vision behaviour; absent fields fall back to world
/// defaults. `null` is a valid wire value (the UI writes null to clear an
/// override); resolvers use `??`, so `null`/absent are semantically
/// identical — a stored explicit null re-serializes as absent, which is
/// semantically lossless.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::SceneVisionOverrides;
///
/// let overrides = SceneVisionOverrides {
///     los_restriction: Some(true),
///     fog: None,
///     observer_vision: None,
///     movement_restriction: None,
///     movement_model: None,
///     fog_pooling: None,
///     auto_rotate_tokens: None,
///     facing_vision: None,
///     facing_turn_rule: None,
/// };
/// assert_eq!(overrides.los_restriction, Some(true));
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SceneVisionOverrides {
    /// Line-of-sight restriction override (walls occlude sight).
    #[serde(default)]
    pub los_restriction: Option<bool>,
    /// Fog-of-war override.
    #[serde(default)]
    pub fog: Option<bool>,
    /// Whether observers (non-owners) contribute vision override.
    #[serde(default)]
    pub observer_vision: Option<bool>,
    /// Movement-gate policy override.
    #[serde(default)]
    pub movement_restriction: Option<MovementRestriction>,
    /// Movement-engine override.
    #[serde(default)]
    pub movement_model: Option<MovementModel>,
    /// Explored-fog pooling override (see `FogPooling`).
    #[serde(default)]
    pub fog_pooling: Option<FogPooling>,
    /// Auto-rotate-tokens override (see `WorldSceneDefaults.auto_rotate_tokens`).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub auto_rotate_tokens: Option<bool>,
    /// Facing-limited-vision switch override (see `WorldSceneDefaults.facing_vision`).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub facing_vision: Option<bool>,
    /// Facing turn-rule override (see `WorldSceneDefaults.facing_turn_rule`).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub facing_turn_rule: Option<FacingTurnRule>,
}

/// Per-scene overrides for lighting; same null-vs-absent equivalence as
/// `SceneVisionOverrides`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::SceneLightingOverrides;
///
/// let overrides = SceneLightingOverrides { enabled: Some(false), mode: None, environment: None };
/// assert_eq!(overrides.enabled, Some(false));
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SceneLightingOverrides {
    /// Lighting on/off override.
    #[serde(default)]
    pub enabled: Option<bool>,
    /// Light-mode override.
    #[serde(default)]
    pub mode: Option<LightMode>,
    /// Ambient-light override.
    #[serde(default)]
    pub environment: Option<EnvironmentLight>,
}

/// Upper bound (levels) `SceneEngine::validate` enforces per scene.
pub const MAX_SCENE_LEVELS: usize = 32;
/// Upper bound (chars) for a `SceneLevel::id`.
pub const MAX_LEVEL_ID_CHARS: usize = 64;

/// One floor of a multi-level scene: a named elevation band with its own
/// background. Levels are data on the scene, never separate scene documents —
/// a token's floor is derived from its own elevation via
/// `scene::elevation::level_of`, never authored per-token.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::SceneLevel;
///
/// let ground = SceneLevel {
///     id: "ground".to_string(), name: "Ground Floor".to_string(),
///     bottom: 0.0, top: 10.0, background: None,
/// };
/// assert_eq!(ground.bottom, 0.0);
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields)]
pub struct SceneLevel {
    /// Stable id, non-empty, `MAX_LEVEL_ID_CHARS`-bounded, unique within the
    /// scene. Named by scene-authoring (scene-tools, `LevelsEditor`) and by
    /// `AppContext.viewedLevel`.
    #[schemars(length(min = 1, max = MAX_LEVEL_ID_CHARS))]
    pub id: String,
    /// Display name.
    pub name: String,
    /// Lower band bound, scene elevation units, inclusive.
    pub bottom: f64,
    /// Upper band bound, scene elevation units, exclusive; must exceed `bottom`.
    pub top: f64,
    /// Background image asset id for this floor; `None` falls back to
    /// `SceneEngine::background`.
    #[serde(default)]
    pub background: Option<String>,
}

/// The largest `SceneEngine::padding`, in grid cells. The padded envelope feeds area-capped
/// scans (the lit mask, the visibility cache), so an unbounded margin would be a cost lever;
/// ingress rejects a larger value rather than clamping it.
pub const MAX_SCENE_PADDING_CELLS: f64 = 100.0;

/// A scene's engine-owned config (mirrors the client's `SceneEngine`).
/// `bounds` = the authored play-area rectangle in grid units, which the
/// continuous router and the per-player vision/lighting path both read;
/// absent ⇒ `DEFAULT_SCENE_BOUNDS_UNITS` (read-side backstop, unchanged).
/// `padding` adds a margin around it.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::{Grid, SceneEngine};
///
/// let scene = SceneEngine {
///     grid: Grid { kind: "square".to_string(), size: 50.0, distance: None, opacity: None },
///     background: None,
///     bounds: None,
///     padding: None,
///     snap_to_grid: None,
///     vision: None,
///     lighting: None,
///     combat: None,
///     levels: Vec::new(),
///     background_audio: Vec::new(),
///     walls_visible: None,
///     background_offset: None,
///     background_scale: None,
/// };
/// assert_eq!(scene.grid.size, 50.0);
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SceneEngine {
    /// The scene's grid geometry.
    pub grid: Grid,
    /// Background image asset id; wire-required but nullable.
    pub background: Option<String>,
    /// The authored play-area rectangle in grid units; absent = the read-side
    /// default. `GridShape::world_extent` converts it to world units for TWO
    /// consumer families, not one: `navmesh::build_navmesh` triangulates that
    /// rectangle directly, and reaches the vision paths through
    /// `vision::bound_for_scene`. So a change here moves what a player is told
    /// they can see, not only where a route may run.
    #[serde(default)]
    pub bounds: Option<SceneDimensions>,
    /// A uniform margin around `bounds`, in grid cells, on all four sides; absent and `0` are the
    /// same (no margin). Tokens may stand in it and routes, sight and light cross it, because
    /// `GridShape::world_extent` adds it to the envelope every consumer of `bounds` reads — so a
    /// positive margin widens what a player is told they can see. Ingress admits finite values in
    /// `0..=MAX_SCENE_PADDING_CELLS`.
    #[serde(default)]
    #[schemars(range(min = 0.0, max = MAX_SCENE_PADDING_CELLS))]
    pub padding: Option<f64>,
    /// Scene-level snap-to-grid toggle, independent of `movementModel`.
    /// Absent ⇒ derived default resolved at read time (false for a
    /// continuous scene, true otherwise) — reading this field alone is NOT
    /// the effective value.
    #[serde(default)]
    pub snap_to_grid: Option<bool>,
    /// Per-scene vision overrides; absent fields fall back to world defaults.
    #[serde(default)]
    pub vision: Option<SceneVisionOverrides>,
    /// Per-scene lighting overrides; absent fields fall back to world defaults.
    #[serde(default)]
    pub lighting: Option<SceneLightingOverrides>,
    /// Combat-rule overrides (movement resource / interpretation / enforcement /
    /// turn control); absent fields fall through the chain
    /// (`combat::resolve_combat_rules`).
    #[serde(default)]
    pub combat: Option<super::combat::CombatDefaults>,
    /// The scene's floors: named elevation bands a token's floor is derived
    /// from via `scene::elevation::level_of`. Empty = one implicit ground
    /// level (a level-less scene). Levels are data on the scene, never
    /// separate scene documents.
    /// At most `MAX_SCENE_LEVELS`, and their bands do not overlap.
    #[serde(default)]
    #[schemars(length(max = MAX_SCENE_LEVELS))]
    pub levels: Vec<SceneLevel>,
    /// The sounds and playlists that play while this scene is the active scene, in list order;
    /// empty = nothing plays for this scene. See `BackgroundAudioItem`.
    #[serde(default)]
    pub background_audio: Vec<BackgroundAudioItem>,
    /// Whether this scene's walls are drawn for players. Absent and `false` are the same (off):
    /// a player's canvas draws no wall line, and a GM's canvas draws them only while the wall
    /// tool is active. `true` draws them for everyone. While it is not `true` the scene's wall
    /// documents carry `permissions.default = none` (GM-only), so a player is sent no wall
    /// document, except a wall whose `door` is set: a door stays readable so a player can open
    /// it. `wall_default_role` states that mapping and `apply_intent` keeps the walls in step
    /// with the flag, and with a wall's door field, in the same transaction as the write.
    /// Vision, lighting, movement and audibility read the wall documents directly and ignore it.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub walls_visible: Option<bool>,
    /// Where the background picture's top-left corner sits, in scene units; absent = `(0, 0)`. The
    /// grid, the bounds and every cell index stay put; only the picture moves under them.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub background_offset: Option<Vec2>,
    /// Uniform scale of the background picture about its offset; absent = `1.0`. Ingress admits
    /// `MIN_BACKGROUND_SCALE..=MAX_BACKGROUND_SCALE`.
    #[serde(default)]
    #[ts(optional = nullable)]
    #[schemars(range(min = MIN_BACKGROUND_SCALE, max = MAX_BACKGROUND_SCALE))]
    pub background_scale: Option<f32>,
}

/// The full set of world-level scene defaults that individual scenes may
/// override (mirrors the client's `WorldSceneDefaults`).
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::WorldSceneDefaults;
///
/// let defaults = WorldSceneDefaults::default();
/// assert!(defaults.los_restriction);
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct WorldSceneDefaults {
    /// Walls occlude sight by default.
    pub los_restriction: bool,
    /// Fog of war on by default.
    pub fog: bool,
    /// Lighting simulation on by default.
    pub lighting_enabled: bool,
    /// Default light mode.
    pub light_mode: LightMode,
    /// Default ambient light.
    pub environment: EnvironmentLight,
    /// Whether non-owner observers contribute vision by default.
    pub observer_vision: bool,
    /// Default movement-gate policy.
    pub movement_restriction: MovementRestriction,
    /// Default movement engine.
    pub movement_model: MovementModel,
    /// Grid gate counts a cell partially inside vision as reachable.
    pub partial_cell_leniency: bool,
    /// Default explored-fog pooling mode (see `FogPooling`).
    pub fog_pooling: FogPooling,
    /// Whether a completed move rotates the mover to face its net movement direction (a token
    /// whose `TokenEngine.lock_rotation` is set is never rotated). Off by default: an existing
    /// world sees no behaviour change until it opts in.
    #[serde(default)]
    pub auto_rotate_tokens: bool,
    /// Whether tokens carrying a `FacingVision` see only their forward arc plus bubble instead of
    /// all round. Off by default: with the switch off every token's `facing_vision` data is
    /// ignored and sight is unchanged.
    #[serde(default)]
    pub facing_vision: bool,
    /// When a player may rotate their own token (see `FacingTurnRule`). `Free` by default: an
    /// existing world sees no behaviour change until it opts in.
    #[serde(default)]
    pub facing_turn_rule: FacingTurnRule,
}

/// One entry of a scene's background audio list. While the scene is the world's active scene the
/// server (`audio::background`) keeps every item playing on the ambience channel: a single sound
/// loops; a playlist follows its own mode (sequential and shuffle move through their tracks and
/// start over, a soundboard plays all its sounds together, each with its own loop setting). The
/// item's `gain` multiplies each track's own gain and holds for every track the item plays.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::scene::BackgroundAudioItem;
///
/// let item = BackgroundAudioItem::Playlist { playlist: uuid::Uuid::new_v4(), gain: 0.6 };
/// assert_eq!(item.gain(), 0.6);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum BackgroundAudioItem {
    /// One audio asset, played on a loop.
    Sound {
        /// The audio asset id.
        asset: Uuid,
        /// Volume multiplier, `0..=1` (presentation range; ingress validates finiteness).
        gain: f64,
    },
    /// A playlist document, played the way its mode says.
    Playlist {
        /// The playlist document id.
        playlist: Uuid,
        /// Volume multiplier on top of each track's own gain, `0..=1` (presentation range;
        /// ingress validates finiteness).
        gain: f64,
    },
}

impl BackgroundAudioItem {
    /// The item's volume multiplier.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::scene::BackgroundAudioItem;
    ///
    /// let item = BackgroundAudioItem::Sound { asset: uuid::Uuid::new_v4(), gain: 0.5 };
    /// assert_eq!(item.gain(), 0.5);
    /// ```
    pub fn gain(&self) -> f64 {
        match self {
            BackgroundAudioItem::Sound { gain, .. }
            | BackgroundAudioItem::Playlist { gain, .. } => *gain,
        }
    }
}

/// World pathfinding settings.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::{DiagonalRule, Pathfinding};
///
/// let pf = Pathfinding::default();
/// assert_eq!(pf.diagonal_rule, DiagonalRule::Chebyshev);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Pathfinding {
    /// Diagonal-step cost rule for the grid pathfinder.
    pub diagonal_rule: DiagonalRule,
}

/// Token move-animation settings.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::AnimationSettings;
///
/// let anim = AnimationSettings::default();
/// assert_eq!(anim.speed_cells_per_sec, 6.0);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AnimationSettings {
    /// Playback speed, grid cells per second.
    pub speed_cells_per_sec: f64,
    /// Easing curve.
    pub easing: EasingMode,
}

impl SceneEngine {
    /// Every combat lifecycle formula present parses, every background audio item's gain is
    /// finite, a present `background` is a valid asset ref, and `levels` is
    /// well-formed (see `validate_levels`).
    pub(crate) fn validate(&self) -> Result<(), String> {
        if let Some(bg) = &self.background {
            crate::data::engine::geometry::validate_asset_ref(bg)
                .map_err(|m| format!("background: {m}"))?;
        }
        if let Some(o) = self.grid.opacity {
            if !(0.0..=1.0).contains(&o) {
                return Err("grid.opacity must be finite and within 0..=1".to_string());
            }
        }
        if let Some(s) = self.background_scale {
            if !(MIN_BACKGROUND_SCALE..=MAX_BACKGROUND_SCALE).contains(&s) {
                return Err(format!(
                    "backgroundScale must be finite and within {MIN_BACKGROUND_SCALE}..={MAX_BACKGROUND_SCALE}"
                ));
            }
        }
        if let Some(o) = self.background_offset {
            if !o.x.is_finite() || !o.y.is_finite() {
                return Err("backgroundOffset must be finite".to_string());
            }
        }
        if let Some(p) = self.padding {
            if !(0.0..=MAX_SCENE_PADDING_CELLS).contains(&p) {
                return Err(format!(
                    "padding must be finite and within 0..={MAX_SCENE_PADDING_CELLS} cells"
                ));
            }
        }
        if let Some(c) = &self.combat {
            c.validate("combat")?;
        }
        if self.background_audio.iter().any(|i| !i.gain().is_finite()) {
            return Err("backgroundAudio gain must be finite".to_string());
        }
        if let Some(env) = self.lighting.as_ref().and_then(|l| l.environment.as_ref()) {
            env.validate()
                .map_err(|m| format!("lighting.environment: {m}"))?;
        }
        self.validate_levels()
    }

    /// `levels`: at most `MAX_SCENE_LEVELS`, every id non-empty/bounded/unique,
    /// every band finite with `bottom < top`, bands non-overlapping (sorted by
    /// `bottom`, adjacent bands compared), and a present `background` a valid asset ref.
    fn validate_levels(&self) -> Result<(), String> {
        if self.levels.len() > MAX_SCENE_LEVELS {
            return Err(format!("levels exceeds {MAX_SCENE_LEVELS}"));
        }
        let mut seen = std::collections::HashSet::new();
        for level in &self.levels {
            if level.id.is_empty() || level.id.chars().count() > MAX_LEVEL_ID_CHARS {
                return Err("level id must be non-empty and bounded".to_string());
            }
            if !seen.insert(level.id.as_str()) {
                return Err(format!("duplicate level id '{}'", level.id));
            }
            if !level.bottom.is_finite() || !level.top.is_finite() || level.bottom >= level.top {
                return Err(format!("level '{}' has an invalid band", level.id));
            }
            if let Some(bg) = &level.background {
                crate::data::engine::geometry::validate_asset_ref(bg)
                    .map_err(|m| format!("level '{}' background: {m}", level.id))?;
            }
        }
        let mut bands: Vec<(f64, f64)> = self.levels.iter().map(|l| (l.bottom, l.top)).collect();
        bands.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
        for w in bands.windows(2) {
            if w[0].1 > w[1].0 {
                return Err("levels overlap".to_string());
            }
        }
        Ok(())
    }
}

/// Wall-occlusion policy for the `"audibility"` derived channel.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::scene::Occlusion;
///
/// assert_ne!(Occlusion::Walls, Occlusion::None);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(rename_all = "camelCase")]
pub enum Occlusion {
    /// Walls in the `SceneEcs::sound_walls_for` set (whose resolved `blocks_sound` is true)
    /// attenuate an emitter to `throughWallGain`.
    Walls,
    /// No occlusion: every emitter's gain is falloff-only, walls ignored.
    None,
}

/// `AudioOverlay.late_sound_wait_secs` when the world sets none, seconds. Equals the client's
/// constant of the same name: a longer wait there would let the server forget an effect a listener
/// still hears.
pub const DEFAULT_LATE_SOUND_WAIT_SECS: f64 = 5.0;

/// World-level audio overlay (mirrors the client's `AudioOverlay`). Every leaf is optional;
/// absent means the engine-literal default listed on each field.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::scene::AudioOverlay;
///
/// let overlay = AudioOverlay::default();
/// assert!(overlay.spatial.is_none());
/// ```
#[derive(
    Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize, TS, schemars::JsonSchema,
)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase", default)]
pub struct AudioOverlay {
    /// Spatial attenuation + occlusion on/off; absent = `true`. `false` ⇒ every emitter
    /// mixes flat at channel gain (`scene::audibility`'s `spatial=false` short-circuit).
    pub spatial: Option<bool>,
    /// Wall-occlusion policy; absent = `Occlusion::Walls`.
    pub occlusion: Option<Occlusion>,
    /// Gain a wall-occluded emitter is reduced to — a wall never silences entirely, so a player
    /// still learns something is behind the door; absent = `0.25`. A sound-blocking region
    /// (`RegionEngine::occludes`) is stricter: an emitter across its edge has gain `0`.
    #[serde(rename = "throughWallGain")]
    pub through_wall_gain: Option<f64>,
    /// Gain, 0..=1, a track added to a music playlist that sets no starting volume of its own starts
    /// at; absent = `1` (100 %). Read when a track is added: later changes leave existing tracks as
    /// they are.
    pub music_start_gain: Option<f64>,
    /// The same for an ambience playlist.
    pub ambience_start_gain: Option<f64>,
    /// The same for an effects playlist.
    pub sfx_start_gain: Option<f64>,
    /// Seconds a sound effect may take to become ready, counted from when it was triggered: a
    /// listener whose browser has it ready within the wait hears all of it from its start, any
    /// other listener does not hear it. Absent = `5`.
    pub late_sound_wait_secs: Option<f64>,
}

impl AudioOverlay {
    /// Ingress validation beyond serde shape: `throughWallGain`, when present, is finite, and
    /// each starting gain, when present, is within 0..=1, and `lateSoundWaitSecs`, when present, is
    /// finite and not negative.
    pub(crate) fn validate(&self) -> Result<(), String> {
        if self
            .late_sound_wait_secs
            .is_some_and(|w| !w.is_finite() || w < 0.0)
        {
            return Err(
                "lateSoundWaitSecs must be a finite number of seconds, 0 or more".to_string(),
            );
        }
        if let Some(g) = self.through_wall_gain {
            if !g.is_finite() {
                return Err("throughWallGain must be finite".to_string());
            }
        }
        for (name, gain) in [
            ("musicStartGain", self.music_start_gain),
            ("ambienceStartGain", self.ambience_start_gain),
            ("sfxStartGain", self.sfx_start_gain),
        ] {
            if gain.is_some_and(|g| !(0.0..=1.0).contains(&g)) {
                return Err(format!("{name} must be within 0 to 1"));
            }
        }
        Ok(())
    }
}

/// Longest `SessionState.message`, in characters.
pub const MAX_SESSION_MESSAGE_CHARS: usize = 280;

/// The live whole-session pause switch, stored on the world-settings document so every member
/// receives it through the ordinary document broadcast, resync and reconnect. Absent means not
/// paused. While `paused`, a non-GM member cannot move tokens or use combat controls
/// (`ws::session_pause` decides); chat, dice, pings, doors, scene edits and sheets keep working.
/// It is live world state like `WorldSettingsEngine.active_scene`, not a layer of the settings
/// chain, and it carries no timestamp: nothing reads one.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::SessionState;
///
/// let s = SessionState::default();
/// assert!(!s.paused);
/// assert!(!s.pause_audio);
/// assert!(s.validate().is_ok());
/// ```
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase", default)]
pub struct SessionState {
    /// `true` while the GM has the session paused.
    pub paused: bool,
    /// Plain text shown to every member while paused, at most `MAX_SESSION_MESSAGE_CHARS`
    /// characters with no control characters. Clients render it as a text node, never HTML.
    #[ts(optional = nullable)]
    #[schemars(length(max = MAX_SESSION_MESSAGE_CHARS))]
    pub message: Option<String>,
    /// `true` pauses the world's playing audio when the session pauses and resumes it when the
    /// session resumes. Absent or `false` leaves audio playing.
    pub pause_audio: bool,
}

impl SessionState {
    /// Ingress validation beyond serde shape: `message` is at most `MAX_SESSION_MESSAGE_CHARS`
    /// characters and holds no control character.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::SessionState;
    ///
    /// let ok = SessionState { message: Some("Back in ten".into()), ..Default::default() };
    /// assert!(ok.validate().is_ok());
    /// let bad = SessionState { message: Some("a\nb".into()), ..Default::default() };
    /// assert!(bad.validate().is_err());
    /// ```
    pub fn validate(&self) -> Result<(), String> {
        if let Some(m) = &self.message {
            if m.chars().count() > MAX_SESSION_MESSAGE_CHARS {
                return Err(format!(
                    "session message exceeds {MAX_SESSION_MESSAGE_CHARS} characters"
                ));
            }
            if m.chars().any(char::is_control) {
                return Err("session message must not contain control characters".to_string());
            }
        }
        Ok(())
    }
}

/// Which token controls a player who owns a token keeps, per world. Each switch gates writes to
/// one group of token override fields (`permission::owner_control_refused`): `vision` the
/// `vision` override, `movement` the `movement` override, `disposition` the `disposition`
/// override, `effects` the `aura`, `sound` and `vfx` overrides. Absent and `true` both mean the
/// owner may write the group; only `false` withholds it. The GM is never limited.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::OwnerTokenControls;
///
/// let controls = OwnerTokenControls::default();
/// assert!(controls.vision_allowed());
/// let off = OwnerTokenControls { vision: Some(false), ..controls };
/// assert!(!off.vision_allowed());
/// ```
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase", default)]
pub struct OwnerTokenControls {
    /// Whether an owner may write the token's `vision` override; `None` is on.
    #[ts(optional = nullable)]
    pub vision: Option<bool>,
    /// Whether an owner may write the token's `movement` override; `None` is on.
    #[ts(optional = nullable)]
    pub movement: Option<bool>,
    /// Whether an owner may write the token's `disposition` override; `None` is on.
    #[ts(optional = nullable)]
    pub disposition: Option<bool>,
    /// Whether an owner may write the token's `aura`, `sound` and `vfx` overrides; `None` is on.
    #[ts(optional = nullable)]
    pub effects: Option<bool>,
}

impl OwnerTokenControls {
    /// Whether an owner may write the `vision` override.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::OwnerTokenControls;
    ///
    /// assert!(OwnerTokenControls::default().vision_allowed());
    /// ```
    pub fn vision_allowed(&self) -> bool {
        self.vision != Some(false)
    }

    /// Whether an owner may write the `movement` override.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::OwnerTokenControls;
    ///
    /// assert!(OwnerTokenControls::default().movement_allowed());
    /// ```
    pub fn movement_allowed(&self) -> bool {
        self.movement != Some(false)
    }

    /// Whether an owner may write the `disposition` override.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::OwnerTokenControls;
    ///
    /// assert!(OwnerTokenControls::default().disposition_allowed());
    /// ```
    pub fn disposition_allowed(&self) -> bool {
        self.disposition != Some(false)
    }

    /// Whether an owner may write the `aura`, `sound` and `vfx` overrides.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::OwnerTokenControls;
    ///
    /// assert!(OwnerTokenControls::default().effects_allowed());
    /// ```
    pub fn effects_allowed(&self) -> bool {
        self.effects != Some(false)
    }
}

/// The engine body of a "world-settings" config document: the world layer of
/// the settings chain, an `Option`-lifted overlay (mirrors the client's
/// `WorldSettingsEngine`). Every leaf is optional; absent and `null` both
/// mean "fall through" to `system-defaults`, then to the engine literals on
/// `WorldSceneDefaults::default`/`Pathfinding::default`/
/// `AnimationSettings::default`. Derived `Default` is the empty overlay —
/// what the world-config seed authors.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::WorldSettingsEngine;
///
/// let overlay = WorldSettingsEngine::default();
/// assert!(overlay.scene.is_none());
/// assert!(overlay.active_scene.is_none());
/// assert!(overlay.audio.is_none());
/// ```
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase", default)]
pub struct WorldSettingsEngine {
    /// World-level scene-defaults overlay (scenes override per field).
    #[ts(optional = nullable)]
    pub scene: Option<super::system_defaults::SceneDefaultsOverlay>,
    /// Pathfinding overlay.
    #[ts(optional = nullable)]
    pub pathfinding: Option<super::system_defaults::PathfindingOverlay>,
    /// Move-animation overlay.
    #[ts(optional = nullable)]
    pub animation: Option<super::system_defaults::AnimationOverlay>,
    /// The scene players render. `None`/absent/dangling ⇒ the oldest scene (`created_at`, then `id`).
    #[ts(optional = nullable)]
    pub active_scene: Option<Uuid>,
    /// Combat-rule overrides (movement resource / interpretation / enforcement /
    /// turn control); absent fields fall through the chain
    /// (`combat::resolve_combat_rules`).
    #[ts(optional = nullable)]
    pub combat: Option<super::combat::CombatDefaults>,
    /// World-level audio overlay (spatial/occlusion/through-wall gain); absent fields fall
    /// back to the engine literals on `AudioOverlay`'s own doc.
    #[ts(optional = nullable)]
    pub audio: Option<AudioOverlay>,
    /// The whole-session pause switch; absent = not paused.
    #[ts(optional = nullable)]
    pub session: Option<SessionState>,
    /// Which token controls a token's owner keeps (`OwnerTokenControls`); absent = all on.
    #[ts(optional = nullable)]
    pub owner_token_controls: Option<OwnerTokenControls>,
}

impl WorldSettingsEngine {
    /// The overlay range checks shared with `SystemDefaultsEngine::validate`
    /// (animation speed, environment intensity), plus every combat lifecycle
    /// formula present parses and the audio overlay's own field checks.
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
        if let Some(a) = &self.audio {
            a.validate()?;
        }
        if let Some(s) = &self.session {
            s.validate()?;
        }
        Ok(())
    }
}

/// The engine-literal innermost fallback of the settings chain — the ONE
/// source every resolver's final `unwrap_or` reads. The client's
/// `DEFAULT_WORLD_SETTINGS` mirrors these values, asserted by a unit test.
impl Default for WorldSceneDefaults {
    fn default() -> Self {
        WorldSceneDefaults {
            los_restriction: true,
            fog: true,
            lighting_enabled: true,
            light_mode: LightMode::EnvironmentLight,
            environment: EnvironmentLight {
                color: "#0a0e1a".to_string(),
                intensity: 0.0,
            },
            observer_vision: false,
            movement_restriction: MovementRestriction::Visible,
            movement_model: MovementModel::GridStepped,
            partial_cell_leniency: true,
            fog_pooling: FogPooling::Individual,
            auto_rotate_tokens: false,
            facing_vision: false,
            facing_turn_rule: FacingTurnRule::Free,
        }
    }
}

/// Engine-literal pathfinding fallback (see `WorldSceneDefaults::default`).
impl Default for Pathfinding {
    fn default() -> Self {
        Pathfinding {
            diagonal_rule: DiagonalRule::Chebyshev,
        }
    }
}

/// Engine-literal animation fallback (see `WorldSceneDefaults::default`).
impl Default for AnimationSettings {
    fn default() -> Self {
        AnimationSettings {
            speed_cells_per_sec: 6.0,
            easing: EasingMode::EaseInOut,
        }
    }
}

/// A placed standalone light source: a position plus its emission payload
/// (mirrors the client's `LightEngine`). The emission shape lives exactly
/// once, in `LightEmission` — a carried emission is the same payload resolved
/// at a token's live position.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::{LightEmission, LightEngine};
///
/// let light = LightEngine {
///     x: 10.0,
///     y: 10.0,
///     elevation: None,
///     emission: LightEmission {
///         color: "#ffffff".to_string(),
///         intensity: 1.0,
///         bright_radius: 5.0,
///         dim_radius: 10.0,
///         falloff: None,
///         enabled: true,
///         active_below_env: None,
///         angle: None,
///         rotation: 0.0,
///         follow_token_rotation: false,
///     },
/// };
/// assert_eq!(light.emission.bright_radius, 5.0);
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct LightEngine {
    /// Position x, scene units.
    pub x: f64,
    /// Position y, scene units.
    pub y: f64,
    /// Elevation above the scene's ground plane (`None`/absent = 0, grounded);
    /// decides which walls' elevation bands occlude this light. A carried
    /// emission takes its token's elevation instead (`TokenEngine::elevation`).
    #[serde(default)]
    pub elevation: Option<f64>,
    /// The light's photometric payload.
    pub emission: LightEmission,
}

/// A light emitter's photometric payload — everything about a light except
/// where it is: shared by standalone `light` documents (`LightEngine.emission`)
/// and token/actor-carried emissions (`ActorEngine.light`,
/// `TokenOverrides.light`). `brightRadius`/`dimRadius` are in grid cells.
/// Every carrier validates it at ingress through `LightEmission::validate`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::LightEmission;
///
/// let emission = LightEmission {
///     color: "#ffcc88".to_string(),
///     intensity: 0.8,
///     bright_radius: 4.0,
///     dim_radius: 8.0,
///     falloff: None,
///     enabled: true,
///     active_below_env: None,
///     angle: None,
///     rotation: 0.0,
///     follow_token_rotation: false,
/// };
/// assert!(emission.enabled);
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct LightEmission {
    /// `#rrggbb` light color.
    pub color: String,
    /// Emission strength 0..=1 at the source.
    pub intensity: f64,
    /// Full-brightness radius, grid cells.
    /// 0 to `MAX_FOOTPRINT_CELLS`.
    #[schemars(range(min = 0.0, max = crate::scene::pathfinding::MAX_FOOTPRINT_CELLS))]
    pub bright_radius: f64,
    /// Dim-light outer radius, grid cells.
    /// 0 to `MAX_FOOTPRINT_CELLS`.
    #[schemars(range(min = 0.0, max = crate::scene::pathfinding::MAX_FOOTPRINT_CELLS))]
    pub dim_radius: f64,
    /// Brightness falloff curve; absent = linear (read-side default).
    #[serde(default)]
    pub falloff: Option<Falloff>,
    /// GM toggle; a disabled emission contributes nothing (the suppress path
    /// for a carried emission, the on/off switch for a standalone light).
    pub enabled: bool,
    /// Darkness-activation threshold: the light contributes only while the scene's
    /// `settings.env_intensity` is at or below this value (`0.0..=1.0`). Absent = always active.
    /// Gates placed and carried lights only; the environment ambient term is never suppressed.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub active_below_env: Option<f64>,
    /// Full arc width of a cone light, degrees (`(0, 360]`). Absent = the full-circle radial
    /// light.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub angle: Option<f64>,
    /// Direction of the cone's bisector, degrees: `0` points along +x and the angle grows toward
    /// +y (clockwise on a y-down canvas, the `TokenEngine::rotation` convention). Any finite
    /// value is legal; readers normalise. Meaningful only when `angle` is set.
    #[serde(default)]
    pub rotation: f64,
    /// When true and the emission is carried by a token, the effective cone direction is the
    /// carrying token's `TokenEngine::rotation` plus `rotation`, resolved at each read. Inert on
    /// a standalone `light` document (no token to follow).
    #[serde(default)]
    pub follow_token_rotation: bool,
}

impl LightEmission {
    /// Ingress validation beyond serde shape, the posture every engine struct
    /// carries: a valid css-`#rrggbb` `color`, `intensity` finite (its `0..=1` range is a
    /// read-side clamp), both radii finite, non-negative and bounded by the shared cell cap
    /// `scene::pathfinding::MAX_FOOTPRINT_CELLS` — the bound the aura and the
    /// footprint already share — so no authored glow can reach a scan bound
    /// the egress clip would otherwise have to fail closed on
    /// (`ws::move_clip::glow_reaches`). `active_below_env`, when present, is finite and in
    /// `0..=1` (refused rather than clamped: a stored out-of-range threshold has no sensible
    /// read-side meaning). `rotation` is finite; `angle`, when present, is finite and in
    /// `(0, 360]` (a zero-width cone lights nothing and is refused as an authoring mistake).
    ///
    /// # Examples
    ///
    /// ```text
    /// emission.validate()  // Err("dimRadius exceeds 64") past the cap
    /// ```
    pub(crate) fn validate(&self) -> Result<(), String> {
        crate::data::engine::geometry::validate_hex_color(&self.color)?;
        if !self.intensity.is_finite() {
            return Err("intensity must be finite".to_string());
        }
        let cap = crate::scene::pathfinding::MAX_FOOTPRINT_CELLS;
        for (name, r) in [
            ("brightRadius", self.bright_radius),
            ("dimRadius", self.dim_radius),
        ] {
            if !r.is_finite() || r < 0.0 {
                return Err(format!("{name} must be finite and non-negative"));
            }
            if r > cap {
                return Err(format!("{name} exceeds {cap}"));
            }
        }
        if let Some(threshold) = self.active_below_env {
            if !threshold.is_finite() || !(0.0..=1.0).contains(&threshold) {
                return Err("activeBelowEnv must be finite and in 0..=1".to_string());
            }
        }
        if !self.rotation.is_finite() {
            return Err("rotation must be finite".to_string());
        }
        if let Some(angle) = self.angle {
            if !angle.is_finite() || angle <= 0.0 || angle > 360.0 {
                return Err("angle must be finite and in (0, 360]".to_string());
            }
        }
        Ok(())
    }
}

impl LightEngine {
    /// Ingress validation beyond serde shape: position and elevation finite,
    /// and the emission through `LightEmission::validate`.
    pub(crate) fn validate(&self) -> Result<(), String> {
        for (name, v) in [("x", self.x), ("y", self.y)] {
            if !v.is_finite() {
                return Err(format!("{name} must be finite"));
            }
        }
        if let Some(e) = self.elevation {
            if !e.is_finite() {
                return Err("elevation must be finite".to_string());
            }
        }
        self.emission.validate()
    }
}

/// A falloff curve wrapper. `curve` defaults to `FalloffCurve::Linear`
/// (read-side) when the whole `falloff` key is absent from `LightEmission`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::{Falloff, FalloffCurve};
///
/// let falloff = Falloff { curve: FalloffCurve::Quadratic };
/// assert_eq!(falloff.curve, FalloffCurve::Quadratic);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields)]
pub struct Falloff {
    /// The taper curve across the dim band.
    pub curve: FalloffCurve,
}

/// Photometric falloff curve identifier across the dim band
/// `(brightRadius, dimRadius]`, mirroring `lighting::Falloff`'s variants.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::FalloffCurve;
///
/// assert_ne!(FalloffCurve::Linear, FalloffCurve::None);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(rename_all = "camelCase")]
pub enum FalloffCurve {
    /// Smooth linear taper from full intensity at the bright edge to 0 at the dim edge.
    Linear,
    /// Smooth quadratic taper (faster than linear).
    Quadratic,
    /// No gradient: a flat dim-band step (`0.5 × intensity`) — bright/dim radii feed the
    /// gradation bands directly.
    None,
}

/// What a vision mode perceives. Terrain senses (normal sight, darkvision)
/// see the SCENE: their reach is `LOS ∩ illumination ≥ floor`, range-limited.
/// Creature senses (tremorsense) perceive TOKENS: grounded tokens within
/// range, ignoring illumination and — when `VisionMode::requires_los` is
/// false — walls. The lit-mask pipeline reads terrain senses only; creature
/// senses feed the `perceived` token list (`SceneEcs::player_perceived_tokens`).
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::Perception;
///
/// assert_eq!(Perception::default(), Perception::Terrain);
/// ```
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS, schemars::JsonSchema,
)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(rename_all = "lowercase")]
pub enum Perception {
    /// The ordinary LOS ∩ illumination-floor mask.
    #[default]
    Terrain,
    /// Perceives grounded tokens within range, not terrain.
    Creatures,
}

/// Serde default for `VisionMode::requires_los` — a mode's reach is
/// wall-bounded unless it declares otherwise.
fn default_requires_los() -> bool {
    true
}

/// A named vision mode that tokens/actors may possess (mirrors the client's
/// `VisionMode`). `illuminationFloor`: the lowest gradation band name a token
/// with this mode can see into (inert for creature senses — creature
/// perception never reads the illumination field). `defaultRange`: effective
/// sight distance in grid cells (0 = unlimited).
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::{Perception, VisionMode};
///
/// let mode = VisionMode {
///     id: "normal".to_string(),
///     name: "Normal".to_string(),
///     illumination_floor: "dim".to_string(),
///     default_range: 0.0,
///     perceives: Perception::Terrain,
///     requires_los: true,
///     render_hint: None,
/// };
/// assert_eq!(mode.perceives, Perception::Terrain);
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct VisionMode {
    /// Stable id `VisionAssignment.mode` references.
    pub id: String,
    /// Display name.
    pub name: String,
    /// Lowest gradation band name this mode can see into.
    pub illumination_floor: String,
    /// Default sight distance in grid cells (0 = unlimited).
    pub default_range: f64,
    /// What the mode perceives; absent = `terrain`, so every mode authored
    /// before this field existed is unchanged.
    #[serde(default)]
    pub perceives: Perception,
    /// Whether sight walls bound the mode's reach; absent = `true`. Consulted
    /// by creature senses (tremorsense declares `false`); terrain senses are
    /// always LOS-gated by the mask pipeline itself.
    #[serde(default = "default_requires_los")]
    pub requires_los: bool,
    /// The visual treatment the client paints over the cells this mode perceives; absent
    /// behaves as `RenderHint::None`. Validated at ingress (`RenderHint::validate`) and
    /// otherwise never interpreted server-side.
    #[serde(default)]
    pub render_hint: Option<RenderHint>,
}

/// Longest `RenderHint::Custom` treatment name, in characters.
pub const MAX_RENDER_TREATMENT_CHARS: usize = 64;

/// The visual treatment a `VisionMode` asks the client to paint over the cells it perceives,
/// composed on top of the ordinary lit/dim/dark banding (it never replaces a band's darkening).
/// The four built-in arms are closed and ingress-validated; `Custom` is the one open arm, so a
/// module-defined sense can bring its own treatment without an engine change. The wire tag is
/// `kind`, so `Custom` names its treatment in `treatment` (a field also called `kind` would
/// collide with the tag).
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::RenderHint;
///
/// let wash = RenderHint::ColorWash { color: "#00aa00".to_string(), opacity: 0.25 };
/// assert!(wash.validate().is_ok());
/// assert_eq!(serde_json::to_value(&RenderHint::Desaturate).unwrap()["kind"], "desaturate");
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RenderHint {
    /// Flat luminance desaturation wash.
    Desaturate,
    /// A uniform colour wash at `opacity`.
    ColorWash {
        /// Wash colour, a css `#rrggbb` string.
        color: String,
        /// Wash opacity in `0.0..=1.0`.
        opacity: f64,
    },
    /// Outline-only rendering: the perceived cell's silhouette, no fill.
    Outline {
        /// Outline colour, a css `#rrggbb` string.
        color: String,
    },
    /// No visual treatment beyond the ordinary lit/dim/dark banding.
    None,
    /// A module-defined treatment. `treatment` names what a client module must have registered
    /// to interpret `params`; an unregistered name renders exactly like `None` (the server
    /// cannot know which modules a world's clients have installed). `params` is opaque to the
    /// engine and only size-checked.
    Custom {
        /// The registered treatment name.
        /// 1 to `MAX_RENDER_TREATMENT_CHARS` characters.
        #[schemars(length(min = 1, max = MAX_RENDER_TREATMENT_CHARS))]
        treatment: String,
        /// Opaque payload the registering module interprets.
        #[ts(type = "unknown")]
        params: serde_json::Value,
    },
}

impl RenderHint {
    /// Ingress check: `ColorWash`/`Outline` colours are `#rrggbb` (`validate_hex_color`),
    /// `ColorWash.opacity` is finite and in `0.0..=1.0`, and a `Custom` treatment name is
    /// non-empty, at most `MAX_RENDER_TREATMENT_CHARS` long, and its `params` serialize within
    /// `MAX_SYSTEM_BYTES` (the ceiling the whole `vision-modes` band shares, so one oversized
    /// payload is refused rather than truncated).
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::RenderHint;
    ///
    /// let bad = RenderHint::ColorWash { color: "#00aa00".to_string(), opacity: 1.5 };
    /// assert!(bad.validate().is_err());
    /// ```
    pub fn validate(&self) -> Result<(), String> {
        use crate::data::engine::geometry::validate_hex_color;
        match self {
            Self::Desaturate | Self::None => Ok(()),
            Self::ColorWash { color, opacity } => {
                validate_hex_color(color)?;
                if !opacity.is_finite() || !(0.0..=1.0).contains(opacity) {
                    return Err("color wash opacity must be within 0..=1".to_string());
                }
                Ok(())
            }
            Self::Outline { color } => validate_hex_color(color),
            Self::Custom { treatment, params } => {
                if treatment.is_empty() || treatment.chars().count() > MAX_RENDER_TREATMENT_CHARS {
                    return Err(format!(
                        "custom treatment name must be 1..={MAX_RENDER_TREATMENT_CHARS} characters"
                    ));
                }
                let bytes = serde_json::to_vec(params).map_err(|e| e.to_string())?.len();
                if bytes > crate::data::validation::MAX_SYSTEM_BYTES {
                    return Err(
                        "custom treatment params exceed the engine band size cap".to_string()
                    );
                }
                Ok(())
            }
        }
    }
}

impl VisionMode {
    /// Ingress check for one mode: its `render_hint`, when present, passes
    /// `RenderHint::validate`.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::VisionModesEngine;
    ///
    /// assert!(VisionModesEngine::seed().modes["darkvision"].validate().is_ok());
    /// ```
    pub fn validate(&self) -> Result<(), String> {
        match &self.render_hint {
            Some(hint) => hint
                .validate()
                .map_err(|m| format!("vision mode `{}`: {m}", self.id)),
            None => Ok(()),
        }
    }
}

/// The engine body of a "vision-modes" config document.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::VisionModesEngine;
///
/// let engine = VisionModesEngine::seed();
/// assert!(engine.modes.contains_key("normal"));
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields)]
pub struct VisionModesEngine {
    /// Vision modes keyed by mode id.
    pub modes: BTreeMap<String, VisionMode>,
}

impl VisionModesEngine {
    /// Default world seed: `normal` (dim floor, unlimited range), `darkvision`
    /// (dark floor, 12 cells, desaturate render hint), and `tremorsense`
    /// (creature sense: grounded tokens within 12 cells, ignoring walls and
    /// illumination; its illumination floor is inert). The engine definition —
    /// the client's `SEED_VISION_MODES` mirrors this.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::{Perception, VisionModesEngine};
    ///
    /// let s = VisionModesEngine::seed();
    /// assert_eq!(s.modes["darkvision"].default_range, 12.0);
    /// assert_eq!(s.modes["tremorsense"].perceives, Perception::Creatures);
    /// ```
    pub fn seed() -> Self {
        let mut modes = BTreeMap::new();
        modes.insert(
            "normal".to_string(),
            VisionMode {
                id: "normal".to_string(),
                name: "Normal".to_string(),
                illumination_floor: "dim".to_string(),
                default_range: 0.0,
                perceives: Perception::Terrain,
                requires_los: true,
                render_hint: None,
            },
        );
        modes.insert(
            "darkvision".to_string(),
            VisionMode {
                id: "darkvision".to_string(),
                name: "Darkvision".to_string(),
                illumination_floor: "dark".to_string(),
                default_range: 12.0,
                perceives: Perception::Terrain,
                requires_los: true,
                render_hint: Some(RenderHint::Desaturate),
            },
        );
        modes.insert(
            "tremorsense".to_string(),
            VisionMode {
                id: "tremorsense".to_string(),
                name: "Tremorsense".to_string(),
                // Inert: a creature sense never reads the illumination field.
                illumination_floor: "dark".to_string(),
                default_range: 12.0,
                perceives: Perception::Creatures,
                requires_los: false,
                render_hint: None,
            },
        );
        Self { modes }
    }

    /// Ingress check: every mode passes `VisionMode::validate`.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::VisionModesEngine;
    ///
    /// assert!(VisionModesEngine::seed().validate().is_ok());
    /// ```
    pub fn validate(&self) -> Result<(), String> {
        self.modes.values().try_for_each(VisionMode::validate)
    }
}

/// A named illumination band (mirrors the client's `GradationBand`).
/// `minIllumination` is the minimum light level `[0,1]` a cell must reach to
/// qualify; bands are sorted brightest-first at resolution time.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::scene::GradationBand;
///
/// let band = GradationBand { name: "bright".to_string(), min_illumination: 0.67 };
/// assert_eq!(band.min_illumination, 0.67);
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct GradationBand {
    /// Band name (`VisionMode.illumination_floor` references it).
    pub name: String,
    /// Minimum light level `[0,1]` a cell must reach to qualify.
    pub min_illumination: f64,
}

/// The engine body of a "light-gradation" config document.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::LightGradationEngine;
///
/// let engine = LightGradationEngine::seed();
/// assert_eq!(engine.bands[0].name, "bright");
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields)]
pub struct LightGradationEngine {
    /// The world's illumination bands (sorted brightest-first at resolution).
    pub bands: Vec<GradationBand>,
}

impl LightGradationEngine {
    /// Default three-band world seed (bright ≥ 0.67, dim ≥ 0.34, dark ≥ 0).
    /// The engine definition — the client's `DEFAULT_GRADATION` mirrors this.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::LightGradationEngine;
    ///
    /// assert_eq!(LightGradationEngine::seed().bands.len(), 3);
    /// ```
    pub fn seed() -> Self {
        Self {
            bands: vec![
                GradationBand {
                    name: "bright".to_string(),
                    min_illumination: 0.67,
                },
                GradationBand {
                    name: "dim".to_string(),
                    min_illumination: 0.34,
                },
                GradationBand {
                    name: "dark".to_string(),
                    min_illumination: 0.0,
                },
            ],
        }
    }
}

#[cfg(test)]
mod tests;
