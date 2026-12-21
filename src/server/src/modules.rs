//! This module discovers the installed community modules, gates each on engine compatibility with
//! a semver range, records each world's enablement of them, and caches the discovery scan.

// Ratchet: every item in this module must carry a doc comment, enforced by
// the two deny attributes below.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::path::Path;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::data::document::CapabilityRequirement;

/// Minimal fields the server reads from a community module manifest.
/// `deny_unknown_fields` is NOT used: the manifest is community-authored and
/// carries client-only fields (name, dependencies,
/// provides, requires) the server never interprets — unknown keys are
/// forward-compatible no-ops, mirroring the client Zod schema's tolerance.
#[derive(Debug, Clone, Deserialize)]
struct ModuleManifestMirror {
    // Deserialization presence-validates id/version (a manifest missing either
    // fails parse and is skipped); the fields themselves are never read past
    // that point, since `InstalledModule::id` is the folder name, not this one.
    /// Author-declared id. Checked against the folder name at load and reported on mismatch; the
    /// folder name remains the key everywhere downstream.
    id: String,
    /// Author-declared semver. Recorded in the load-time diagnostic; engine compatibility is
    /// decided by `engines.shadowcat`, never by this.
    version: String,
    /// Declarative path-prefix → capability rules, unioned into the world's
    /// broadcast `capability_requirements` (advisory to the client only).
    #[serde(default)]
    requirements: Vec<CapabilityRequirement>,
    /// Engine-compat declaration; absent = the module can never be enabled.
    #[serde(default)]
    engines: ModuleEngines,
    /// Built entry file name relative to the install folder; default `index.js`.
    #[serde(default = "default_entry")]
    entry: String,
    /// A system package's declared world-setting defaults, validated against
    /// `SystemDefaultsEngine` after parse (invalid ⇒ warn + treated as
    /// absent; the module itself still loads — fail-open discovery).
    #[serde(default, rename = "systemDefaults")]
    system_defaults: Option<serde_json::Value>,
    /// Declared server-side validators, compiled once by `sandbox::registry::ValidatorRegistry`.
    #[serde(default)]
    validators: Vec<ValidatorDecl>,
    /// Declared module-placed effects, each parsed and validated individually at scan so one
    /// invalid declaration drops itself and never the module (fail-open discovery, the
    /// `systemDefaults` posture).
    #[serde(default)]
    placements: Vec<serde_json::Value>,
}

/// The `engines` object of a community module manifest.
#[derive(Debug, Clone, Default, Deserialize)]
struct ModuleEngines {
    /// Semver range the running server version must satisfy (exact / `^` / `~` / `*`).
    shadowcat: Option<String>,
}

/// Serde default for `ModuleManifestMirror::entry`.
///
/// # Examples
///
/// ```text
/// default_entry() == "index.js"
/// ```
fn default_entry() -> String {
    "index.js".into()
}

/// One declared validator: which `doc_type` it judges and where its compiled `.wasm` lives,
/// relative to the module's own install folder.
///
/// # Examples
///
/// ```
/// use shadowcat::modules::ValidatorDecl;
///
/// let decl: ValidatorDecl = serde_json::from_value(
///     serde_json::json!({ "docType": "actor", "wasm": "validators/actor.wasm" }),
/// )
/// .unwrap();
/// assert_eq!(decl.doc_type, "actor");
/// ```
#[derive(Debug, Clone, Deserialize)]
pub struct ValidatorDecl {
    /// The `doc_type` this validator's `system` band judges.
    #[serde(rename = "docType")]
    pub doc_type: String,
    /// Path to the compiled `.wasm`, relative to the module's own folder; a path escaping
    /// that folder (via `..` or an absolute path) is refused at compile time by
    /// `sandbox::registry::compile_one`'s traversal check, the same guard
    /// `http::module_routes::serve_module_file` uses.
    pub wasm: std::path::PathBuf,
}

/// Who may place a declared effect (`PlacementDecl::who`). A GM may always place, whatever this
/// says.
///
/// # Examples
///
/// ```
/// use shadowcat::modules::PlacementWho;
///
/// let who: PlacementWho = serde_json::from_str("\"caster_owner\"").unwrap();
/// assert_eq!(who, PlacementWho::CasterOwner);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlacementWho {
    /// Only a GM.
    Gm,
    /// Any player seated in the world.
    Player,
    /// A player whose request names a caster token, on the placement's scene, that the sender
    /// effectively owns (`SceneEcs::token_scene_and_effective_owner`).
    CasterOwner,
}

/// The region kinds a placement may carry; the same three `scene::regions::parse_one_shape`
/// recognizes.
const PLACEMENT_SHAPE_KINDS: [&str; 3] = ["circle", "rect", "polygon"];

/// Serde default for `PlacementDecl::behavior`.
///
/// # Examples
///
/// ```text
/// default_placement_behavior() == "terrain"
/// ```
fn default_placement_behavior() -> String {
    "terrain".into()
}

/// Serde default for `PlacementDecl::cost`.
///
/// # Examples
///
/// ```text
/// default_placement_cost() == 1.0
/// ```
fn default_placement_cost() -> f64 {
    1.0
}

/// One module-declared placeable effect. The effect set (`behavior`, `cost`, `triggers`,
/// `elevation`) lives here, in server-held manifest data; a placement request supplies only the
/// area, so a client can never choose what a placement does. `Room::place_effect` turns a
/// declaration plus a validated area into a region document.
///
/// # Examples
///
/// ```
/// use shadowcat::modules::{PlacementDecl, PlacementWho};
///
/// let decl: PlacementDecl = serde_json::from_value(serde_json::json!({
///     "id": "fireball",
///     "who": "player",
///     "shapes": ["circle"],
///     "maxExtent": 12.0,
///     "triggers": [{ "on": "enter", "effect": { "type": "condition_add", "condition": "burning" } }]
/// }))
/// .unwrap();
/// assert_eq!(decl.who, PlacementWho::Player);
/// assert!(decl.validate().is_ok());
/// ```
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlacementDecl {
    /// The declaration id a request names, unique within its module.
    pub id: String,
    /// Display name for the placed region's document.
    #[serde(default)]
    pub label: Option<String>,
    /// Who may place it.
    pub who: PlacementWho,
    /// The `RegionShape` kinds a request's area may use.
    pub shapes: Vec<String>,
    /// The largest bounding-box side of a request's area, in scene units.
    pub max_extent: f64,
    /// The region's `RegionEngine::behavior`.
    #[serde(default = "default_placement_behavior")]
    pub behavior: String,
    /// The region's `RegionEngine::cost`.
    #[serde(default = "default_placement_cost")]
    pub cost: f64,
    /// The region's `RegionEngine::triggers`, the effects the placement carries.
    #[serde(default)]
    pub triggers: Vec<crate::data::engine::RegionTrigger>,
    /// The region's `RegionEngine::elevation`.
    #[serde(default)]
    pub elevation: Option<crate::data::engine::ElevationBand>,
    /// How long a placed area lasts, in seconds, counted from the server's commit time. The
    /// server removes the region once it has passed (`Room::expire_due_placements`); absent means
    /// the area persists until a GM deletes it. At most `MAX_PLACEMENT_DURATION_SECS`.
    #[serde(default)]
    pub duration_secs: Option<u64>,
    /// The farthest the area's centre may be from the caster token, in grid cells (measured with
    /// `euclidean_span_cells`, the shared scene-point span the move executor prices
    /// continuous spans with). Absent means no range limit. When set, a non-GM request must name
    /// a caster token it effectively owns on the scene, whatever `who` says.
    #[serde(default)]
    pub max_range_cells: Option<f64>,
}

/// The longest `PlacementDecl::duration_secs` a declaration may carry (30 days). Bounds the
/// millisecond expiry stamp well inside `i64`.
pub const MAX_PLACEMENT_DURATION_SECS: u64 = 30 * 24 * 60 * 60;

impl PlacementDecl {
    /// The wall-clock millisecond at which an area placed at `placed_at_ms` expires, or `None`
    /// when the declaration sets no `duration_secs`.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::modules::PlacementDecl;
    ///
    /// let decl: PlacementDecl = serde_json::from_value(serde_json::json!({
    ///     "id": "zone", "who": "gm", "shapes": ["rect"], "maxExtent": 5.0, "durationSecs": 6
    /// }))
    /// .unwrap();
    /// assert_eq!(decl.expires_at(1_000), Some(7_000));
    /// ```
    pub fn expires_at(&self, placed_at_ms: i64) -> Option<i64> {
        self.duration_secs
            .map(|secs| placed_at_ms.saturating_add((secs as i64).saturating_mul(1000)))
    }

    /// Whether `shape`'s centre lies within `max_range_cells` of `caster`, measured as the
    /// Euclidean span between the two scene points in cells (`euclidean_span_cells`, at
    /// `world_units_per_cell`). Always `true` when the declaration sets no range; `false` when the
    /// shape is malformed (no centre).
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::RegionShape;
    /// use shadowcat::modules::PlacementDecl;
    ///
    /// let decl: PlacementDecl = serde_json::from_value(serde_json::json!({
    ///     "id": "zone", "who": "gm", "shapes": ["circle"], "maxExtent": 5.0, "maxRangeCells": 3.0
    /// }))
    /// .unwrap();
    /// let near = RegionShape { kind: "circle".into(), points: vec![250.0, 0.0, 1.0] };
    /// let far = RegionShape { kind: "circle".into(), points: vec![350.0, 0.0, 1.0] };
    /// assert!(decl.within_range((0.0, 0.0), &near, 100.0));
    /// assert!(!decl.within_range((0.0, 0.0), &far, 100.0));
    /// ```
    pub fn within_range(
        &self,
        caster: (f64, f64),
        shape: &crate::data::engine::RegionShape,
        world_units_per_cell: f64,
    ) -> bool {
        let Some(max) = self.max_range_cells else {
            return true;
        };
        shape_center(shape).is_some_and(|centre| {
            crate::scene::grid_shape::euclidean_span_cells(caster, centre, world_units_per_cell)
                <= max
        })
    }

    /// The region body this declaration produces for `shape`: the declaration's effect set
    /// around the requested area. The caller validates the result with `RegionEngine::validate`.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::RegionShape;
    /// use shadowcat::modules::PlacementDecl;
    ///
    /// let decl: PlacementDecl = serde_json::from_value(serde_json::json!({
    ///     "id": "zone", "who": "gm", "shapes": ["rect"], "maxExtent": 5.0
    /// }))
    /// .unwrap();
    /// let shape = RegionShape { kind: "rect".into(), points: vec![0.0, 0.0, 1.0, 1.0] };
    /// let region = decl.region_engine(shape);
    /// assert!(region.enabled && region.triggers.is_empty());
    /// ```
    pub fn region_engine(
        &self,
        shape: crate::data::engine::RegionShape,
    ) -> crate::data::engine::RegionEngine {
        crate::data::engine::RegionEngine {
            shape: crate::data::engine::RegionGeometry::Single(shape),
            behavior: self.behavior.clone(),
            cost: self.cost,
            cost_by_tag: std::collections::BTreeMap::new(),
            enabled: true,
            triggers: self.triggers.clone(),
            elevation: self.elevation,
            ambient_override: None,
            occludes: None,
            anchor: None,
        }
    }

    /// Whether this declaration is well formed: a bounded non-empty id, at least one known shape
    /// kind, a finite positive `max_extent`, and an effect set that passes
    /// `RegionEngine::validate` around a probe shape. Run at module scan; a failing declaration
    /// is dropped.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::modules::PlacementDecl;
    ///
    /// let bad: PlacementDecl = serde_json::from_value(serde_json::json!({
    ///     "id": "zone", "who": "gm", "shapes": ["blob"], "maxExtent": 5.0
    /// }))
    /// .unwrap();
    /// assert!(bad.validate().is_err());
    /// ```
    pub fn validate(&self) -> Result<(), String> {
        if self.id.is_empty() || self.id.chars().count() > crate::data::engine::MAX_TRIGGER_ID_CHARS
        {
            return Err("placement id must be 1..=MAX_TRIGGER_ID_CHARS chars".into());
        }
        if self.shapes.is_empty()
            || self
                .shapes
                .iter()
                .any(|k| !PLACEMENT_SHAPE_KINDS.contains(&k.as_str()))
        {
            return Err(
                "placement shapes must be a non-empty list of circle, rect or polygon".into(),
            );
        }
        if !self.max_extent.is_finite() || self.max_extent <= 0.0 {
            return Err("placement maxExtent must be a finite positive number".into());
        }
        if self
            .duration_secs
            .is_some_and(|s| s == 0 || s > MAX_PLACEMENT_DURATION_SECS)
        {
            return Err(
                "placement durationSecs must be 1..=MAX_PLACEMENT_DURATION_SECS seconds".into(),
            );
        }
        if self
            .max_range_cells
            .is_some_and(|r| !r.is_finite() || r <= 0.0)
        {
            return Err("placement maxRangeCells must be a finite positive number".into());
        }
        let probe = crate::data::engine::RegionShape {
            kind: "circle".into(),
            points: vec![0.0, 0.0, 1.0],
        };
        self.region_engine(probe).validate()
    }

    /// Whether `shape` is an area this declaration admits: an allowed kind whose bounding-box
    /// side is within `max_extent`. Structural validity (point counts, finite coordinates) is
    /// `RegionEngine::validate`'s job, run on the built region.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::RegionShape;
    /// use shadowcat::modules::PlacementDecl;
    ///
    /// let decl: PlacementDecl = serde_json::from_value(serde_json::json!({
    ///     "id": "zone", "who": "gm", "shapes": ["circle"], "maxExtent": 4.0
    /// }))
    /// .unwrap();
    /// let small = RegionShape { kind: "circle".into(), points: vec![0.0, 0.0, 2.0] };
    /// let large = RegionShape { kind: "circle".into(), points: vec![0.0, 0.0, 2.5] };
    /// assert!(decl.admits(&small));
    /// assert!(!decl.admits(&large));
    /// ```
    pub fn admits(&self, shape: &crate::data::engine::RegionShape) -> bool {
        self.shapes.contains(&shape.kind)
            && shape_extent(shape).is_some_and(|e| e <= self.max_extent)
    }
}

/// The largest bounding-box side of `shape` in scene units, or `None` when its point list does not
/// match its kind. A circle's side is its diameter.
///
/// # Examples
///
/// ```text
/// shape_extent(circle [0, 0, 2]) == Some(4.0)
/// shape_extent(rect [0, 0, 3, 1]) == Some(3.0)
/// ```
fn shape_extent(shape: &crate::data::engine::RegionShape) -> Option<f64> {
    let p = &shape.points;
    match shape.kind.as_str() {
        "circle" if p.len() == 3 => Some(p[2].abs() * 2.0),
        "rect" if p.len() == 4 => Some((p[2] - p[0]).abs().max((p[3] - p[1]).abs())),
        "polygon" if p.len() >= 6 && p.len().is_multiple_of(2) => {
            let mut lo = (f64::INFINITY, f64::INFINITY);
            let mut hi = (f64::NEG_INFINITY, f64::NEG_INFINITY);
            for c in p.chunks(2) {
                lo = (lo.0.min(c[0]), lo.1.min(c[1]));
                hi = (hi.0.max(c[0]), hi.1.max(c[1]));
            }
            Some((hi.0 - lo.0).max(hi.1 - lo.1))
        }
        _ => None,
    }
}

/// The centre of `shape`'s bounding box (a circle's own centre), or `None` when its point list
/// does not match its kind.
///
/// # Examples
///
/// ```text
/// shape_center(circle [4, 6, 2]) == Some((4.0, 6.0))
/// shape_center(rect [0, 0, 4, 2]) == Some((2.0, 1.0))
/// ```
fn shape_center(shape: &crate::data::engine::RegionShape) -> Option<(f64, f64)> {
    let p = &shape.points;
    match shape.kind.as_str() {
        "circle" if p.len() == 3 => Some((p[0], p[1])),
        "rect" if p.len() == 4 => Some(((p[0] + p[2]) / 2.0, (p[1] + p[3]) / 2.0)),
        "polygon" if p.len() >= 6 && p.len().is_multiple_of(2) => {
            let mut lo = (f64::INFINITY, f64::INFINITY);
            let mut hi = (f64::NEG_INFINITY, f64::NEG_INFINITY);
            for c in p.chunks(2) {
                lo = (lo.0.min(c[0]), lo.1.min(c[1]));
                hi = (hi.0.max(c[0]), hi.1.max(c[1]));
            }
            Some(((lo.0 + hi.0) / 2.0, (lo.1 + hi.1) / 2.0))
        }
        _ => None,
    }
}

/// A world's enablement record for one installed module: whether it is enabled at all, and
/// (only meaningful when enabled AND the module declares validators) whether the GM has
/// additionally opted this world into running its sandboxed validators.
///
/// # Examples
///
/// ```
/// use shadowcat::modules::WorldModuleEntry;
///
/// let e = WorldModuleEntry {
///     id: "example-module".into(),
///     validators_enabled: false,
/// };
/// assert!(!e.validators_enabled);
/// ```
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct WorldModuleEntry {
    /// The installed module's folder id (the same key `InstalledModule::id` uses).
    pub id: String,
    /// Whether this world has opted into running this module's declared validators. `false`
    /// for every entry a legacy bare-string-array setting parses into (back-compat: an
    /// existing world's stored enabled set never silently starts running validators).
    pub validators_enabled: bool,
}

impl WorldModuleEntry {
    /// Parses a `world-modules` settings value tolerant of the legacy shape: the new
    /// `Vec<WorldModuleEntry>` array-of-objects first, falling back to a bare
    /// `Vec<String>` (every entry reads as `validators_enabled: false`) when the new shape
    /// fails to parse. Shared by `SqliteRepository::world_enabled_modules` (the live getter)
    /// and `SqliteRepository::import_world` (reading a bundle's own settings row) so the two
    /// call sites can never diverge on what "legacy" means.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::modules::WorldModuleEntry;
    ///
    /// // The current shape parses as-is.
    /// let current = WorldModuleEntry::parse_legacy_tolerant(
    ///     r#"[{"id":"example-module","validators_enabled":true}]"#,
    /// )
    /// .unwrap();
    /// assert!(current[0].validators_enabled);
    ///
    /// // A legacy bare-string array reads as every id with validators disabled.
    /// let legacy = WorldModuleEntry::parse_legacy_tolerant(r#"["example-module"]"#).unwrap();
    /// assert_eq!(
    ///     legacy,
    ///     vec![WorldModuleEntry {
    ///         id: "example-module".into(),
    ///         validators_enabled: false,
    ///     }]
    /// );
    /// ```
    pub fn parse_legacy_tolerant(json: &str) -> Result<Vec<Self>, serde_json::Error> {
        if let Ok(entries) = serde_json::from_str::<Vec<Self>>(json) {
            return Ok(entries);
        }
        let legacy: Vec<String> = serde_json::from_str(json)?;
        Ok(legacy
            .into_iter()
            .map(|id| WorldModuleEntry {
                id,
                validators_enabled: false,
            })
            .collect())
    }
}

/// The game-system contract id (mirrors the client's `SYSTEM_CONTRACT`): a
/// manifest whose `provides` names it declares the module to be a game
/// system. `set_world_enabled_modules` admits at most one enabled provider
/// per world, so the server's system-defaults derivation and the client's
/// singleton winner cannot diverge on which system is active.
pub const SYSTEM_CONTRACT: &str = "shadowcat.system";

/// One validly-discovered installed module: typed fields the server needs
/// (id, requirements, engine-compat range) plus the manifest as parsed JSON — served
/// at `GET /api/modules` so the client's own Zod schema sees
/// every field a community author declared (dependencies, hooks, provides,
/// requires, ...), not just the subset this mirror extracts.
///
/// # Examples
///
/// ```
/// use shadowcat::modules::InstalledModule;
///
/// let m = InstalledModule {
///     id: "example-mod".into(),
///     requirements: vec![],
///     engines_shadowcat: Some("*".into()),
///     manifest_json: serde_json::json!({}),
///     entry_url: "/modules/example-mod/index.js".into(),
///     system_defaults: None,
///     provides_system: false,
///     validators: vec![],
///     placements: vec![],
/// };
/// assert_eq!(m.id, "example-mod");
/// assert!(!m.provides_system);
/// ```
#[derive(Debug, Clone)]
pub struct InstalledModule {
    /// The install folder name — the routing id (`/modules/<id>/...`), distinct
    /// from (and cross-checked against, client-side, exactly as `loadModules`
    /// already cross-checks discovery-id vs the module's own declared id).
    pub id: String,
    /// The manifest's declarative capability rules (advisory; unioned into the
    /// world's broadcast `capability_requirements` where the module is enabled).
    pub requirements: Vec<CapabilityRequirement>,
    /// Declared `engines.shadowcat` range; `None` fails the enable gate closed.
    pub engines_shadowcat: Option<String>,
    /// The manifest as parsed JSON, served at `GET /api/modules`.
    pub manifest_json: serde_json::Value,
    /// Served entry URL: `/modules/<folder-id>/<entry>`.
    pub entry_url: String,
    /// The manifest's `systemDefaults` declaration, present iff it
    /// deserialized into `SystemDefaultsEngine` AND passed its `validate`
    /// (otherwise warned and treated as absent at scan).
    pub system_defaults: Option<crate::data::engine::SystemDefaultsEngine>,
    /// Whether the manifest's `provides` names `SYSTEM_CONTRACT` — i.e. this
    /// module declares itself a game system.
    pub provides_system: bool,
    /// This module's declared validators. Compiled separately by
    /// `sandbox::registry::ValidatorRegistry`; a compile failure is recorded there
    /// (`ValidatorRegistry::load_error_for`), never here — discovery always succeeds for a
    /// structurally valid manifest regardless of whether its validators compile.
    pub validators: Vec<ValidatorDecl>,
    /// This module's valid declared placeable effects (`PlacementDecl`); an invalid declaration
    /// is warned and dropped at scan, never failing the module.
    pub placements: Vec<PlacementDecl>,
}

/// Scan each module folder under `modules_dir`, parsing and validating its manifest. An invalid
/// manifest (missing/malformed `id`/`version`, or malformed JSON) is logged
/// (warn) and skipped — one broken module must not prevent startup or hide the
/// others. This fail-open-on-discovery behavior is a deliberate design choice,
/// separate from the server's structural authority over a
/// community-authored manifest body. A missing `modules_dir`
/// (nothing installed yet) yields an empty list, not an error. Deterministic
/// id-sorted order.
///
/// # Examples
///
/// ```
/// use shadowcat::modules::scan_installed_modules;
///
/// let none = scan_installed_modules(std::path::Path::new("no-such-modules-dir"));
/// assert!(none.is_empty());
/// ```
pub fn scan_installed_modules(modules_dir: &Path) -> Vec<InstalledModule> {
    let mut out = Vec::new();
    let entries = match std::fs::read_dir(modules_dir) {
        Ok(e) => e,
        Err(_) => return out, // absent modules dir = no modules installed
    };
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let manifest_path = dir.join("module.json");
        if !manifest_path.is_file() {
            continue; // no module.json: not a module folder
        }
        let contents = match std::fs::read_to_string(&manifest_path) {
            Ok(c) => c,
            Err(e) => {
                tracing::warn!(path = %manifest_path.display(), error = %e, "module.json exists but could not be read; skipping");
                continue;
            }
        };
        let raw: serde_json::Value = match serde_json::from_str(&contents) {
            Ok(v) => v,
            Err(e) => {
                tracing::warn!(dir = %dir.display(), error = %e, "module.json is not valid JSON; skipping");
                continue;
            }
        };
        let mirror: ModuleManifestMirror = match serde_json::from_value(raw.clone()) {
            Ok(m) => m,
            Err(e) => {
                tracing::warn!(dir = %dir.display(), error = %e, "module.json failed validation; skipping");
                continue;
            }
        };
        let folder_id = match dir.file_name().and_then(|n| n.to_str()) {
            Some(n) => n.to_string(),
            None => continue,
        };
        // The folder name is the module's identity everywhere downstream, so a manifest declaring
        // a different id is not merely cosmetic: every reference an author writes against their
        // own declared id resolves to nothing. Reported rather than rejected, because the declared
        // id has never been authoritative and refusing to load would break modules that work.
        if mirror.id != folder_id {
            tracing::warn!(
                dir = %dir.display(),
                declared = %mirror.id,
                folder = %folder_id,
                "module.json declares an id that is not the folder name; the folder name is used"
            );
        }
        // The declared version is not authoritative for anything the server decides — engine
        // compatibility is gated by `engines.shadowcat`, not by this — but it is the only record
        // of what an operator actually has installed, and a version mismatch against what they
        // believe they deployed is otherwise invisible at runtime.
        tracing::debug!(id = %folder_id, version = %mirror.version, "module loaded");
        let entry_url = format!("/modules/{folder_id}/{}", mirror.entry);
        // Validate a declared `systemDefaults` against the engine struct;
        // failure drops the declaration, never the module (fail-open
        // discovery, same posture as a malformed sibling manifest).
        let system_defaults = mirror.system_defaults.and_then(|raw_sd| {
            match serde_json::from_value::<crate::data::engine::SystemDefaultsEngine>(raw_sd) {
                Ok(sd) => match sd.validate() {
                    Ok(()) => Some(sd),
                    Err(e) => {
                        tracing::warn!(dir = %dir.display(), error = %e, "module.json systemDefaults failed validation; ignored");
                        None
                    }
                },
                Err(e) => {
                    tracing::warn!(dir = %dir.display(), error = %e, "module.json systemDefaults is not a valid SystemDefaultsEngine; ignored");
                    None
                }
            }
        });
        let provides_system = raw
            .get("provides")
            .and_then(|p| p.as_array())
            .is_some_and(|arr| {
                arr.iter()
                    .any(|e| e.get("contract").and_then(|c| c.as_str()) == Some(SYSTEM_CONTRACT))
            });
        let placements = valid_placements(&dir, mirror.placements);
        out.push(InstalledModule {
            id: folder_id,
            requirements: mirror.requirements,
            engines_shadowcat: mirror.engines.shadowcat,
            manifest_json: raw,
            entry_url,
            system_defaults,
            provides_system,
            validators: mirror.validators,
            placements,
        });
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

/// Parses each raw `placements` entry into a `PlacementDecl`, keeping those that deserialize,
/// pass `PlacementDecl::validate` and carry an id not already kept; every other entry is warned
/// about (naming `dir`) and dropped.
///
/// # Examples
///
/// ```text
/// valid_placements(dir, [good, bad, good-with-same-id]) == [good]
/// ```
fn valid_placements(dir: &Path, raw: Vec<serde_json::Value>) -> Vec<PlacementDecl> {
    let mut out: Vec<PlacementDecl> = Vec::new();
    for value in raw {
        let decl = match serde_json::from_value::<PlacementDecl>(value) {
            Ok(d) => d,
            Err(e) => {
                tracing::warn!(dir = %dir.display(), error = %e, "module.json placement is not a valid PlacementDecl; ignored");
                continue;
            }
        };
        if let Err(e) = decl.validate() {
            tracing::warn!(dir = %dir.display(), id = %decl.id, error = %e, "module.json placement failed validation; ignored");
            continue;
        }
        if out.iter().any(|d| d.id == decl.id) {
            tracing::warn!(dir = %dir.display(), id = %decl.id, "module.json declares a placement id twice; the later one is ignored");
            continue;
        }
        out.push(decl);
    }
    out
}

/// Minimal semver range matcher mirroring the client's `satisfies`
/// (exact / `^` / `~` / `*`) — both sides must
/// agree on `engines.shadowcat` compatibility (enable-time here, load-time
/// there), so the tiny algorithm is duplicated intentionally rather than
/// shared across the Rust/TS boundary. Fails closed (false) on a malformed
/// version or range rather than panicking.
///
/// # Examples
///
/// ```
/// use shadowcat::modules::semver_satisfies;
///
/// assert!(semver_satisfies("0.1.4", "^0.1.0")); // 0.x line: minor is breaking
/// assert!(!semver_satisfies("0.2.0", "^0.1.0"));
/// assert!(semver_satisfies("1.9.0", "~1.9.0"));
/// assert!(!semver_satisfies("not-semver", "*")); // "*" still needs a valid version
/// ```
pub fn semver_satisfies(version: &str, range: &str) -> bool {
    fn parse(v: &str) -> Option<(u64, u64, u64)> {
        let mut parts = v.trim().split('.');
        let major = parts.next()?.parse().ok()?;
        let minor = parts.next()?.parse().ok()?;
        let patch = parts.next()?.parse().ok()?;
        if parts.next().is_some() {
            return None;
        }
        Some((major, minor, patch))
    }
    let r = range.trim();
    let Some(v) = parse(version) else {
        return false;
    };
    if r == "*" {
        return true;
    }
    if let Some(rest) = r.strip_prefix('^') {
        let Some(b) = parse(rest) else { return false };
        // Caret's upper bound is set by the LEFTMOST non-zero component
        // (npm-semver semantics): major>0 -> next major is breaking;
        // major==0 with minor>0 -> next minor is breaking (0.x.y line);
        // major==0 and minor==0 -> next patch is breaking (0.0.y line).
        if b.0 > 0 {
            return v.0 == b.0 && v >= b;
        }
        if b.1 > 0 {
            return v.0 == b.0 && v.1 == b.1 && v >= b;
        }
        return v.0 == b.0 && v.1 == b.1 && v.2 == b.2;
    }
    if let Some(rest) = r.strip_prefix('~') {
        let Some(b) = parse(rest) else { return false };
        return v.0 == b.0 && v.1 == b.1 && v >= b;
    }
    let Some(b) = parse(r) else { return false };
    v == b
}

/// Engine-compat gate: the running server's `CARGO_PKG_VERSION` must satisfy
/// the module's declared `engines.shadowcat` range. A module with NO declared
/// range fails closed (never enables) — the field is optional on the shared
/// client `ModuleManifest` TS type (first-party modules never set it) but is
/// effectively mandatory for anything going through this pipeline.
///
/// # Examples
///
/// ```
/// use shadowcat::modules::{engine_compat_ok, InstalledModule};
///
/// let m = InstalledModule {
///     id: "example-mod".into(),
///     requirements: vec![],
///     engines_shadowcat: None, // no declared range
///     manifest_json: serde_json::json!({}),
///     entry_url: "/modules/example-mod/index.js".into(),
///     system_defaults: None,
///     provides_system: false,
///     validators: vec![],
///     placements: vec![],
/// };
/// assert!(!engine_compat_ok(&m)); // fails closed without engines.shadowcat
/// assert!(engine_compat_ok(&InstalledModule { engines_shadowcat: Some("*".into()), ..m }));
/// ```
pub fn engine_compat_ok(m: &InstalledModule) -> bool {
    match &m.engines_shadowcat {
        Some(range) => semver_satisfies(env!("CARGO_PKG_VERSION"), range),
        None => false,
    }
}

/// Caches `scan_installed_modules`'s result, invalidated by comparing the
/// modules directory's own mtime (bumped by the OS on any entry add/remove —
/// operators install/uninstall modules by dropping/removing folders directly
/// on disk; there is no server-side install route to hook a cache
/// invalidation into) AND each cached module's manifest-file mtime (catches
/// an in-place manifest edit to an already-installed module, which does NOT
/// change the parent directory's own mtime). One instance shared across every
/// WS connection on the server (see `crate::ws::WsState::module_scan_cache`).
///
/// # Examples
///
/// ```
/// use shadowcat::modules::ModuleScanCache;
///
/// let cache = ModuleScanCache::default();
/// let modules = cache.get_or_scan(std::path::Path::new("no-such-modules-dir"));
/// assert!(modules.is_empty());
/// ```
#[derive(Default)]
pub struct ModuleScanCache {
    /// The current cached scan, if any. Stored behind an `Arc` so
    /// `get_or_scan` can clone the current entry out under the lock and run
    /// its freshness check and any rescan entirely outside it.
    entry: std::sync::Mutex<Option<Arc<CachedScan>>>,
}

/// One cached scan result plus the mtimes it was valid against.
struct CachedScan {
    /// `modules_dir`'s own mtime at scan time.
    dir_mtime: std::time::SystemTime,
    /// Each cached module's id -> its manifest file's mtime at scan time.
    manifest_mtimes: std::collections::BTreeMap<String, std::time::SystemTime>,
    /// The scan result itself.
    modules: Vec<InstalledModule>,
}

impl ModuleScanCache {
    /// An empty cache (one per server).
    ///
    /// # Examples
    ///
    /// ```
    /// let cache = shadowcat::modules::ModuleScanCache::new();
    /// ```
    pub fn new() -> Self {
        Self::default()
    }

    /// Returns the cached scan if `modules_dir` and every cached module's
    /// manifest-file mtime are unchanged since the cache was populated;
    /// otherwise rescans (`scan_installed_modules`) and replaces the cache.
    /// Blocking filesystem I/O — call only from within `spawn_blocking`.
    ///
    /// # Examples
    ///
    /// ```
    /// let cache = shadowcat::modules::ModuleScanCache::new();
    /// let modules = cache.get_or_scan(std::path::Path::new("no-such-modules-dir"));
    /// assert!(modules.is_empty());
    /// ```
    pub fn get_or_scan(&self, modules_dir: &Path) -> Vec<InstalledModule> {
        let dir_mtime = std::fs::metadata(modules_dir)
            .and_then(|m| m.modified())
            .ok();

        // Snapshot the current entry; the lock is held only for this clone,
        // never across the freshness check's stat() loop or a rescan — both
        // run below with no lock held, so one caller's rescan never blocks
        // another caller's cache-hit validation.
        let current = self
            .entry
            .lock()
            .expect("module scan cache mutex poisoned")
            .clone();
        if let (Some(cached), Some(dir_mtime)) = (current.as_ref(), dir_mtime) {
            if cached.dir_mtime == dir_mtime
                && cached
                    .manifest_mtimes
                    .iter()
                    .all(|(id, mtime)| Self::manifest_mtime(modules_dir, id) == Some(*mtime))
            {
                return cached.modules.clone();
            }
        }
        let modules = scan_installed_modules(modules_dir);
        let manifest_mtimes = modules
            .iter()
            .filter_map(|m| Self::manifest_mtime(modules_dir, &m.id).map(|mt| (m.id.clone(), mt)))
            .collect();
        // A missing/unreadable modules_dir yields no dir_mtime; fall back to
        // UNIX_EPOCH so the cache is still populated (empty modules list) but
        // never spuriously "matches" a later, real directory at the same path
        // (a real mtime is never UNIX_EPOCH in practice).
        let dir_mtime = dir_mtime.unwrap_or(std::time::SystemTime::UNIX_EPOCH);
        let fresh = Arc::new(CachedScan {
            dir_mtime,
            manifest_mtimes,
            modules: modules.clone(),
        });
        // Lock taken again only to swap in the fresh entry. Two concurrent
        // misses may each independently rescan and each write their own
        // fresh entry here — last writer wins, matching `LinkPreviewCache`'s
        // miss-path semantics: both scans observed the same or a
        // monotonically later on-disk state, so either result is valid.
        *self.entry.lock().expect("module scan cache mutex poisoned") = Some(fresh);
        modules
    }

    /// The mtime of module `id`'s manifest file under `modules_dir`, or `None` if it can't be
    /// stat'd.
    fn manifest_mtime(modules_dir: &Path, id: &str) -> Option<std::time::SystemTime> {
        std::fs::metadata(modules_dir.join(id).join("module.json"))
            .and_then(|m| m.modified())
            .ok()
    }
}

#[cfg(test)]
mod tests;
