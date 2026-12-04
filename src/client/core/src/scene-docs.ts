// Client-owned scene-entity doc builders + pure resolvers over the three-band document shape
// (envelope(+name) + engine? + system). The per-doc-type ENGINE bodies are ts-rs-generated from
// the server's `data/engine` structs (`@shadowcat/types`) and server-validated at ingress
// (`validate_engine`), never a client-owned interpretation of an opaque `system` blob. Only
// genuinely game-system-owned shapes (`item`) and client-only resolution helpers are defined here.
export type { WireDocument } from "./wire";
import { randomUuid } from "./uuid";
import type { WireDocument, WireOperation } from "./wire";
import type { FieldEdit } from "./update-op";
import { DEFAULT_CONE_ANGLE_DEGREES, isDrawableConeAngle, conePoints, linePoints, squarePoints } from "./geometry";
import type { ReadableDocuments } from "./store";
import type { FootprintExtent } from "./footprints";
import type {
  WorldRole,
  MovementRestriction,
  MovementModel,
  FogPooling,
  FacingTurnRule,
  FacingVision,
  LightMode,
  DiagonalRule,
  EasingMode,
  EnvironmentLight,
  GridDistance,
  SceneDimensions,
  SceneVisionOverrides,
  SceneLightingOverrides,
  Grid,
  SceneEngine,
  WorldSceneDefaults,
  WorldSettingsEngine,
  SessionState,
  SceneAmbience,
  Occlusion,
  AudioOverlay,
  Pathfinding,
  AnimationSettings,
  TokenEngine,
  TokenOverrides,
  TokenVisual,
  RenderVisual,
  AnimatedSource,
  GeneratedCrop,
  GeneratedBorder,
  GeneratedBackground,
  VisualTransform,
  TransformAnchor,
  VisionAssignment,
  AuraEmission,
  SoundEmission,
  VfxEmission,
  VfxAnchor,
  ActorEngine,
  LightEngine,
  LightEmission,
  Falloff,
  FalloffCurve,
  RegionShape,
  RegionGeometry,
  CompoundShapePart,
  RegionAnchor,
  RegionEngine,
  RegionTrigger,
  TriggerEvent,
  TriggerEffect,
  PortalTarget,
  PortalOption,
  NoticeAudience,
  AmbientLightMode,
  AmbientLightOverride,
  RegionOcclusion,
  Faction,
  FactionStance,
  FactionRegistryEngine,
  Condition,
  ConditionFx,
  ConditionRegistryEngine,
  GradationBand,
  LightGradationEngine,
  VisionMode,
  RenderHint,
  Perception,
  VisionModesEngine,
  DrawingEngine,
  DrawingShape,
  TemplateEngine,
  TemplateShape,
  Stroke,
  Fill,
  WallEngine,
  Seg,
  DoorState,
  WallDirection,
  WallSightTier,
  WallProximity,
  WallSense,
  CombatDefaults,
  CombatEngine,
  CombatantEngine,
  CombatantGroupEngine,
  CombatantKind,
  CombatantResource,
  MovementRules,
  Interpretation,
  Enforcement,
  TurnControl,
  ResourceRegistryEngine,
  Resource,
  ResourceBinding,
  Recovery,
  Formula,
  EffectEngine,
  EffectOrigin,
  ExpiryNotice,
  Duration,
  DurationUnit,
  ExpiryPoint,
  EffectLifecycle,
  EffectLifecycleDefaults,
  EffectSnapshot,
  CapturedCombatant,
  TurnRecord,
  CombatHistoryEngine,
  SystemDefaultsEngine,
  SceneDefaultsOverlay,
  PathfindingOverlay,
  AnimationOverlay,
} from "@shadowcat/types";

// --- Re-exported generated engine types (ts-rs output, `@shadowcat/types`) ---
// These mirror the Rust types in `crate::data::engine` byte-for-byte; NEVER hand-edit the
// generated source. Nested/shared shapes keep their generated name; per-doc-type body shapes are
// re-exported under an `*Engine` name, with no `*System` alias — an alias would let a
// `*System`-named read/write keep compiling against the wrong band undetected.
export type {
  MovementRestriction,
  MovementModel,
  FogPooling,
  FacingTurnRule,
  FacingVision,
  LightMode,
  DiagonalRule,
  EasingMode,
  EnvironmentLight,
  GridDistance,
  SceneDimensions,
  SceneVisionOverrides,
  SceneLightingOverrides,
  Grid,
  SceneEngine,
  WorldSceneDefaults,
  WorldSettingsEngine,
  SessionState,
  SceneAmbience,
  Occlusion,
  AudioOverlay,
  Pathfinding,
  AnimationSettings,
  TokenEngine,
  TokenOverrides,
  TokenVisual,
  RenderVisual,
  AnimatedSource,
  GeneratedCrop,
  GeneratedBorder,
  GeneratedBackground,
  VisualTransform,
  TransformAnchor,
  VisionAssignment,
  AuraEmission,
  SoundEmission,
  VfxEmission,
  VfxAnchor,
  ActorEngine,
  LightEngine,
  LightEmission,
  Falloff,
  FalloffCurve,
  RegionShape,
  RegionGeometry,
  CompoundShapePart,
  RegionAnchor,
  RegionEngine,
  RegionTrigger,
  TriggerEvent,
  TriggerEffect,
  PortalTarget,
  PortalOption,
  NoticeAudience,
  AmbientLightMode,
  AmbientLightOverride,
  RegionOcclusion,
  Faction,
  FactionStance,
  FactionRegistryEngine,
  Condition,
  ConditionFx,
  ConditionRegistryEngine,
  GradationBand,
  LightGradationEngine,
  VisionMode,
  RenderHint,
  Perception,
  VisionModesEngine,
  DrawingEngine,
  DrawingShape,
  TemplateEngine,
  TemplateShape,
  Stroke,
  Fill,
  WallEngine,
  Seg,
  DoorState,
  WallDirection,
  WallSightTier,
  WallProximity,
  WallSense,
  CombatDefaults,
  CombatEngine,
  CombatantEngine,
  CombatantGroupEngine,
  CombatantKind,
  CombatantResource,
  MovementRules,
  Interpretation,
  Enforcement,
  TurnControl,
  ResourceRegistryEngine,
  Resource,
  ResourceBinding,
  Recovery,
  Formula,
  EffectEngine,
  EffectOrigin,
  ExpiryNotice,
  Duration,
  DurationUnit,
  ExpiryPoint,
  EffectLifecycle,
  EffectLifecycleDefaults,
  EffectSnapshot,
  CapturedCombatant,
  TurnRecord,
  CombatHistoryEngine,
  SystemDefaultsEngine,
  SceneDefaultsOverlay,
  PathfindingOverlay,
  AnimationOverlay,
};

/** A face's own visual. Deliberately never itself `{kind:"faces"}` — no nesting — so an
 * animated face falls out of the same `RenderVisual` boundary with no separate mechanism.
 * Client-only alias (ts-rs does not export this — it is structurally `RenderVisual`). */
export type FaceVisual = RenderVisual;

/** Client-only convenience literal narrowing `RegionShape.kind`/`RegionEngine.behavior`
 * callers may cast to; the generated fields are plain `string` (asserted by the server's
 * unit battery, not enforced by a Rust enum). */
export type RegionShapeKind = "rect" | "circle" | "polygon";
/** Server-enforced movement meaning composed from
 * `RegionBehavior`/`RegionEffect`: `"impassable"` blocks the router and the move gate
 * (`RegionField::is_impassable`); `"arrest"` truncates a route at that
 * cell (`RegionField::is_arrest`) without blocking it; `"terrain"` only
 * weights pathfinding cost and never blocks or truncates a route; `"ambient_light"` never
 * blocks or weights movement at all — it edits the region's cells' composed illumination via
 * `RegionEngine.ambient_override`, read by the lighting field rather than the movement gate. */
export type RegionBehavior = "terrain" | "impassable" | "arrest" | "ambient_light";

/** Recursively `Object.freeze`s `obj` and every nested plain object reachable from it, so a
 * shared default constant (e.g. `DEFAULT_SCENE_BOUNDS`) cannot be mutated in place by a
 * consumer holding a reference to it. Internal helper — not exported from the package.
 * @param obj The value to freeze in place.
 * @returns `obj`, now recursively frozen (same reference, not a copy).
 * @example
 * ```
 * const frozen = deepFreeze({ nested: { a: 1 } });
 * Object.isFrozen(frozen.nested); // true
 * ```
 */
function deepFreeze<T>(obj: T): T {
  Object.freeze(obj);
  for (const v of Object.values(obj as object)) {
    if (v !== null && typeof v === "object" && !Object.isFrozen(v)) deepFreeze(v);
  }
  return obj;
}

/** Fail-safe finite default scene size (grid units) when a scene has no authored `bounds`, so
 * navmesh construction never faces an unbounded plane. MUST match the server's
 * `scene::DEFAULT_SCENE_BOUNDS_UNITS`. Deliberately a fixed constant — NOT a content AABB (content-derived
 * bounds were rejected: edge-drag re-mesh churn, ill-defined for open scenes). */
export const DEFAULT_SCENE_BOUNDS: SceneDimensions = deepFreeze({ width: 100, height: 100 });

/** The largest scene margin, in grid cells, the server accepts on `SceneEngine.padding`. MUST match
 * the server's `data::engine::MAX_SCENE_PADDING_CELLS`; the settings input uses it as its `max`. */
export const MAX_SCENE_PADDING_CELLS = 100;

/** The engine-literal innermost fallbacks of the settings chain, in the RESOLVED (non-overlay)
 * shape — a MIRROR of the server's definitions (the `WorldSceneDefaults`/`Pathfinding`/
 * `AnimationSettings` `Default` impls), cross-checked field-by-field by a server-side unit
 * test. Used when neither the world-settings overlay nor system-defaults supplies a leaf.
 * Deep-frozen so shared refs in resolveSceneSettings output are immutable in dev. */
export const DEFAULT_WORLD_SETTINGS: {
  /** Resolved scene-defaults engine literals. */
  scene: WorldSceneDefaults;
  /** Resolved pathfinding engine literals. */
  pathfinding: Pathfinding;
  /** Resolved animation engine literals. */
  animation: AnimationSettings;
} = deepFreeze({
  scene: {
    losRestriction: true,
    fog: true,
    lightingEnabled: true,
    lightMode: "environmentLight",
    environment: { color: "#0a0e1a", intensity: 0.0 },
    observerVision: false,
    movementRestriction: "visible",
    movementModel: "grid-stepped",
    partialCellLeniency: true,
    fogPooling: "individual",
    autoRotateTokens: false,
    facingVision: false,
    facingTurnRule: "free",
  },
  pathfinding: { diagonalRule: "chebyshev" },
  animation: { speedCellsPerSec: 6, easing: "easeInOut" },
});

// --- Resolved settings ---

/** The fully resolved per-scene settings after merging built-ins → world defaults → scene overrides. */
export interface ResolvedSceneSettings {
  /** Whether line-of-sight gates visibility on this scene; scene `vision` override, else the
   * world default. */
  losRestriction: boolean;
  /** Whether fog-of-war hides unexplored areas on this scene; scene `vision` override, else the
   * world default. */
  fog: boolean;
  /** Whether a player also sees through their observed tokens' own vision (observer mode);
   * scene `vision` override, else the world default. */
  observerVision: boolean;
  /** How movement is gated by visibility on this scene; scene `vision` override, else the world
   * default. */
  movementRestriction: MovementRestriction;
  /** The movement/routing engine this scene uses (grid vs continuous); scene `vision` override,
   * else the world default. */
  movementModel: MovementModel;
  /** Which `explored_fog` bucket this scene's players accumulate into; scene `vision` override,
   * else the world default. */
  fogPooling: FogPooling;
  /** Whether a completed move rotates the mover to face its movement direction (a token with
   * `lockRotation` never rotates); scene `vision` override, else the world default. */
  autoRotateTokens: boolean;
  /** Whether tokens carrying a `FacingVision` see only their forward arc plus bubble; scene
   * `vision` override, else the world default. */
  facingVision: boolean;
  /** When a player may rotate their own token under facing-limited vision; scene `vision`
   * override, else the world default. */
  facingTurnRule: FacingTurnRule;
  /** Effective snap-to-grid axis: an explicit scene value overrides in either
   * direction (including `false`); absent falls back to a derived default keyed off the
   * RESOLVED `movementModel` (false for continuous, true otherwise). */
  snapToGrid: boolean;
  /** Whether dynamic lighting is active on this scene; scene `lighting` override, else the world
   * default. */
  lightingEnabled: boolean;
  /** Which lighting mode this scene uses; scene `lighting` override, else the world default. */
  lightMode: LightMode;
  /** The ambient/environment light this scene uses; scene `lighting` override, else the world
   * default. */
  environment: EnvironmentLight;
  /** Whether the grid pathfinder tolerates partial-cell overlap; world-settings only — no
   * per-scene override exists. */
  partialCellLeniency: boolean;
  /** The grid pathfinder's diagonal-movement rule; world-settings only — no per-scene override
   * exists. */
  diagonalRule: DiagonalRule;
  /** Token movement animation timing; world-settings only — no per-scene override exists. */
  animation: {
    /** Animated movement speed, grid cells per second. */
    speedCellsPerSec: number;
    /** The easing curve applied to the animation. */
    easing: EasingMode;
  };
  /** The scene's grid-to-real-world distance mapping; scene `grid.distance`, else a built-in
   * `{ perCell: 5, unit: "ft" }` default (5e scale). */
  gridDistance: GridDistance;
  /** The scene's playable-area dimensions in grid units; scene `bounds`, else
   * `DEFAULT_SCENE_BOUNDS`. */
  bounds: SceneDimensions;
  /** The margin around `bounds`, in grid cells; scene `padding`, else `0`. A present but
   * non-finite or negative value resolves to `0` (no margin), the server's
   * `sanitize_padding_cells` rule. */
  padding: number;
}

/** Visible-to-all defaults; the server normalizes permissions per the creator's role.
 * Internal helper — not exported from the package.
 * @returns A fresh `WireDocument["permissions"]` object (observer-default, no per-user or
 * per-property overrides, unconditional GM access via `gm_role: null`).
 * @example
 * ```
 * const perms = defaultPermissions();
 * perms.default; // "observer"
 * ```
 */
function defaultPermissions(): WireDocument["permissions"] {
  return {
    default: "observer",
    users: {},
    property_overrides: {},
    capabilities: { by_role: {}, by_user: {} },
    // `null` preserves the GM's unconditional access — matches the server-side
    // default for every document type that predates this field.
    gm_role: null,
  };
}

/** Capabilities `grantAuthor` grants an author beyond the `owner` `DocRole` floor
 * (`core:read`, `core:write_fields`): the floor alone cannot delete a document or edit its
 * `permissions` block (`baseCapForPath` gates both behind capabilities the floor does not
 * carry), so a document's creator would otherwise be unable to delete or reshare their own
 * creation. */
export const AUTHOR_CAPS: readonly string[] = ["core:delete", "core:edit_permissions"];

/**
 * Grants `owner` the document-role AND the `AUTHOR_CAPS` capabilities on `doc`, mutating and
 * returning it. `doc.owner` is deliberately left untouched — that field is the ownership
 * OVERRIDE the effective-owner rule reads (see `capabilities.ts`'s `baseCapForPath`), gated
 * behind `core:edit_permissions` itself; a document's creator becomes its `DocRole` owner via
 * `permissions.users`, not via `owner`.
 * @param doc The document to grant on (mutated in place).
 * @param owner The user id to grant.
 * @returns `doc`, for chaining into a builder's return.
 * @example
 * ```ts
 * import { grantAuthor, envelope } from "@shadowcat/core";
 *
 * const doc = grantAuthor(envelope("world-1", "note", null, {}), "user-1");
 * doc.permissions.users["user-1"]; // "owner"
 * ```
 */
export function grantAuthor(doc: WireDocument, owner: string): WireDocument {
  doc.permissions.users[owner] = "owner";
  const existing = doc.permissions.capabilities.by_role.owner ?? [];
  doc.permissions.capabilities.by_role.owner = [...new Set([...existing, ...AUTHOR_CAPS])];
  return doc;
}

/** Package-internal document envelope builder (shared by scene-docs and chat-docs).
 * `engine` is the typed, server-validated engine body — `undefined` for a non-engine-defined
 * `doc_type` (the key is then omitted on the wire, matching the server's
 * `Option<serde_json::Value>` default-`None`); `system` is always present (`{}` for a
 * doc_type whose real data lives entirely in `engine`). `name` is the universal envelope
 * display name, independent of the engine/system split.
 * @param worldId The owning world's id (`scope.world_id`).
 * @param docType The document's `doc_type` (e.g. `"scene"`, `"token"`, `"region"`).
 * @param parentId The parent document id, or `null` for a top-level document.
 * @param system The opaque `system` body; always present on the wire (`{}` when a
 * doc_type's real data lives entirely in `engine`).
 * @param id An explicit id, or `undefined` to generate one via `randomUuid()`.
 * @param engine The typed, server-validated engine body, or `undefined` for a
 * non-engine-defined doc_type (omitted from the wire object entirely).
 * @param name The envelope display name, or `null` (default) when the doc_type has none.
 * @returns A fully-formed `WireDocument` with fresh `created_at`/`updated_at` timestamps,
 * visible-to-all-observers default permissions, no owner, and no embedded documents.
 * @example
 * ```ts
 * import { envelope } from "@shadowcat/core";
 *
 * const doc = envelope("world-1", "region", "scene-1", {}, undefined, {
 *   shape: { kind: "rect", points: [0, 0, 1, 1] },
 *   behavior: "terrain",
 *   cost: 1,
 *   enabled: true,
 * });
 * doc.doc_type; // "region"
 * ```
 */
export function envelope(
  worldId: string,
  docType: string,
  parentId: string | null,
  system: unknown,
  id?: string,
  engine?: unknown,
  name: string | null = null,
): WireDocument {
  const now = Date.now();
  return {
    id: id ?? randomUuid(),
    scope: { kind: "world", world_id: worldId },
    doc_type: docType,
    schema_version: 1,
    name,
    engine,
    source: null,
    owner: null,
    permissions: defaultPermissions(),
    embedded: {},
    parent_id: parentId,
    system,
    created_at: now,
    updated_at: now,
  };
}

/** 32-bit FNV-1a mix, seeded, over `str`. Building block for `deterministicId`.
 * Internal helper — not exported from the package.
 * @param str The input string to mix.
 * @param seed The 32-bit seed to mix in (a different seed over the same `str` yields an
 * independent-looking 32-bit output — used to derive 128 bits of id material from four seeds).
 * @returns The mixed 32-bit hash, unsigned (`>>> 0`).
 * @example
 * ```
 * const h = fnv1a32("world-1:faction-registry", 0x811c9dc5);
 * typeof h; // "number"
 * ```
 */
function fnv1a32(str: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Deterministic UUID-v5-SHAPED id derived from `namespace` + `name`: same inputs always
 * produce the same id, so independent callers (e.g. two GMs seeding a world-scoped singleton
 * doc at once) converge on one id without a lookup. Built from four independently-seeded
 * FNV-1a 32-bit mixes (128 bits total) rather than true SHA-1 UUIDv5, because Web Crypto's
 * `subtle.digest` is async and every doc builder consuming this id — `envelope` included — is
 * synchronous; the version(5)/variant nibbles are set purely for id-shape parity with
 * `randomUuid()`, not RFC 4122 conformance. Collision risk is not a security boundary:
 * the server's singleton create-gate rejects a duplicate Create by `doc_type`, not by id, so a
 * (practically impossible) id collision would only ever surface as an ordinary id-uniqueness
 * conflict. Reference id scheme for singleton config-doc seeders (`faction-registry`,
 * `condition-registry`, `world-settings`, …).
 * @param namespace The id-space discriminator (e.g. a world id).
 * @param name The item name within that namespace (e.g. `"faction-registry"`).
 * @returns A UUID-v5-shaped (36-char, hyphenated) deterministic string id.
 * @example
 * ```ts
 * import { deterministicId } from "@shadowcat/core";
 *
 * const idA = deterministicId("world-1", "faction-registry");
 * const idB = deterministicId("world-1", "faction-registry");
 * idA === idB; // true — same inputs always produce the same id
 * ```
 */
export function deterministicId(namespace: string, name: string): string {
  const input = `${namespace}:${name}`;
  const hex = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35]
    .map((seed) => fnv1a32(input, seed).toString(16).padStart(8, "0"))
    .join("");
  const versioned = hex.slice(0, 12) + "5" + hex.slice(13);
  const variantNibble = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const stamped = versioned.slice(0, 16) + variantNibble + versioned.slice(17);
  return `${stamped.slice(0, 8)}-${stamped.slice(8, 12)}-${stamped.slice(12, 16)}-${stamped.slice(16, 20)}-${stamped.slice(20, 32)}`;
}

/** Whether a scene draws its wall layer unaided: its `wallsVisible` is `true`. An absent engine or
 * flag is off. The one definition the render engine's wall layer and the select tool's wall
 * pick both read: while it is `false`, a plain wall is drawn only for the wall tool and is not
 * hit-testable by the select tool, but a door wall (`isDoorWall`) stays drawn and hit-testable
 * so it can still be opened and closed.
 * @param engine The scene's engine body, or `undefined` when the scene is missing.
 * @returns `true` when the scene shows its walls.
 * @example
 * ```ts
 * import { sceneShowsWalls } from "@shadowcat/core";
 *
 * sceneShowsWalls({ wallsVisible: true }); // true
 * sceneShowsWalls(undefined); // false
 * ```
 */
export function sceneShowsWalls(engine: Pick<SceneEngine, "wallsVisible"> | undefined): boolean {
  return engine?.wallsVisible === true;
}

/** Whether a wall's engine body carries a door: `door` is set, whatever its `DoorState`. The one
 * client definition of a door wall, which the server's wall-visibility rule mirrors (it keeps
 * door walls readable by players on a scene that hides its walls); it names no state, so a state
 * added to `DoorState` is a door with no edit here.
 * @param engine The wall's engine body, or `undefined` when the wall is missing.
 * @returns `true` when the wall is a door.
 * @example
 * ```ts
 * import { isDoorWall } from "@shadowcat/core";
 *
 * isDoorWall({ door: "closed" }); // true
 * isDoorWall({ door: null }); // false
 * ```
 */
export function isDoorWall(engine: Partial<Pick<WallEngine, "door">> | undefined): boolean {
  return engine?.door != null;
}

/** A top-level scene document with a default square/100 grid and no background.
 * Optional `vision`/`lighting` overrides, `grid.distance`, `snapToGrid`, `wallsVisible`, `backgroundOffset` and `backgroundScale` are included
 * only when provided; absent keys fall back to world-settings defaults at resolution time.
 * `doc_type: "scene"` is engine-defined — the body lands in `engine`, `system` stays `{}`.
 * @param worldId The owning world's id.
 * @param engine A partial `SceneEngine`; any omitted field falls back to the default square
 * grid (`{ kind: "square", size: 100, distance: null }`) or `null`.
 * @param id An explicit id, or `undefined` to generate one.
 * @returns A `WireDocument` with `doc_type: "scene"`.
 * @example
 * ```ts
 * import { buildSceneDoc } from "@shadowcat/core";
 *
 * const scene = buildSceneDoc("world-1", { grid: { kind: "square", size: 50, distance: null } });
 * scene.doc_type; // "scene"
 * ```
 */
export function buildSceneDoc(worldId: string, engine: Partial<SceneEngine> = {}, id?: string): WireDocument {
  const full: SceneEngine = {
    grid: engine.grid ?? { kind: "square", size: 100, distance: null },
    background: engine.background ?? null,
    bounds: engine.bounds ?? null,
    padding: engine.padding ?? null,
    snapToGrid: engine.snapToGrid ?? null,
    vision: engine.vision ?? null,
    lighting: engine.lighting ?? null,
    combat: engine.combat ?? null,
    levels: engine.levels ?? [],
    ambience: engine.ambience ?? null,
    ...(engine.wallsVisible === undefined ? {} : { wallsVisible: engine.wallsVisible }),
    ...(engine.backgroundOffset === undefined ? {} : { backgroundOffset: engine.backgroundOffset }),
    ...(engine.backgroundScale === undefined ? {} : { backgroundScale: engine.backgroundScale }),
  };
  return envelope(worldId, "scene", null, {}, id, full, null);
}

/** A top-level (world-scoped, parentless) world-settings config document.
 * The engine body is an `Option`-lifted OVERLAY: the empty default authors no
 * leaf, and every absent leaf falls through the resolution chain
 * (system-defaults, then the engine literals `DEFAULT_WORLD_SETTINGS`
 * mirrors). Single-field edits patch leaves in place via set_pointer.
 * @param worldId The owning world's id.
 * @param engine The `WorldSettingsEngine` overlay; defaults to the empty
 * overlay when omitted.
 * @param id An explicit id, or `undefined` to generate one.
 * @returns A `WireDocument` with `doc_type: "world-settings"`.
 * @example
 * ```ts
 * import { buildWorldSettingsDoc } from "@shadowcat/core";
 *
 * const settings = buildWorldSettingsDoc("world-1");
 * settings.doc_type; // "world-settings"
 * ```
 */
export function buildWorldSettingsDoc(
  worldId: string,
  engine: WorldSettingsEngine = {},
  id?: string,
): WireDocument {
  return envelope(worldId, "world-settings", null, {}, id, engine, null);
}

/** Fail-closed bounds resolve: a present-but-malformed bounds (non-finite or ≤ 0 on either
 * axis) falls back to the finite default rather than yielding a degenerate navmesh rectangle.
 * Internal helper — not exported from the package.
 * @param b A candidate `SceneDimensions`, possibly absent or malformed.
 * @returns `b` unchanged when both axes are finite and `> 0`; otherwise `DEFAULT_SCENE_BOUNDS`.
 * @example
 * ```
 * resolveBounds({ width: 0, height: 100 }); // DEFAULT_SCENE_BOUNDS (width is not > 0)
 * ```
 */
function resolveBounds(b: SceneDimensions | null | undefined): SceneDimensions {
  const w = b?.width, h = b?.height;
  if (typeof w === "number" && Number.isFinite(w) && w > 0 &&
      typeof h === "number" && Number.isFinite(h) && h > 0) {
    return { width: w, height: h };
  }
  return DEFAULT_SCENE_BOUNDS;
}

/** The grid facts {@link boundsForPicture} reads. */
export interface PictureGrid {
  /** The grid kind: `"hex"` or anything else (square). */
  kind: string;
  /** The cell size in pixels (> 0). */
  size: number;
}

/** Scene bounds, in grid cells, that cover a background picture of the given pixel size. The
 * picture is drawn from the scene origin (0, 0) at scale 1, so the bounds must reach its right and
 * bottom edges.
 * Square grid: `ceil(px / size)` per axis, so the picture never extends past the bounds and the
 * bounds stay whole cells. Hex grid (pointy): `Grid.authoredOutline` runs from `(-sqrt(3) / 2 * size,
 * -size)` to the far cell's centre plus those half extents, so its bottom edge sits at
 * `1.5 * size * rows - 0.5 * size` and its right edge at `sqrt(3) * size * (cols + (rows - 1) / 2 - 0.5)`
 * (every row after the first shifts right by half a cell); both counts are at least 1. A render
 * test pins this reach to `Grid.authoredOutline` itself.
 * @param widthPx The picture's pixel width (finite, > 0).
 * @param heightPx The picture's pixel height (finite, > 0).
 * @param grid The scene's grid; `size` is the cell size in pixels (> 0).
 * @returns The bounds in whole grid cells.
 * @example
 * ```ts
 * boundsForPicture(1400, 1050, { kind: "square", size: 100 }); // { width: 14, height: 11 }
 * ```
 */
export function boundsForPicture(widthPx: number, heightPx: number, grid: PictureGrid): SceneDimensions {
  const s = grid.size;
  if (grid.kind === "hex") {
    const colPitch = Math.sqrt(3) * s;
    const rows = Math.max(1, Math.ceil((heightPx + 0.5 * s) / (1.5 * s)));
    const cols = Math.max(1, Math.ceil(widthPx / colPitch + 0.5 - (rows - 1) / 2));
    return { width: cols, height: rows };
  }
  return { width: Math.ceil(widthPx / s), height: Math.ceil(heightPx / s) };
}

/** Where a background picture is drawn: its offset from the scene origin and its scale. */
export interface PicturePlacement {
  /** The picture's left edge, in scene pixels. */
  offsetX: number;
  /** The picture's top edge, in scene pixels. */
  offsetY: number;
  /** The picture's scale; `1` draws its pixels one to one. */
  scale: number;
}

/** Scene bounds, in grid cells, that cover a background picture as it is drawn: its pixel size times
 * its scale, from the scene origin to its far edge including its offset. The one definition of the
 * drawn picture's reach; the settings panel's grid edit and the grid tool's Keep both size bounds
 * with it.
 * @param widthPx The picture's pixel width (finite, > 0).
 * @param heightPx The picture's pixel height (finite, > 0).
 * @param placement Where the picture is drawn.
 * @param grid The grid the bounds are counted in.
 * @returns The bounds in whole grid cells, or `null` when the picture's far edge is not right of and
 * below the origin (nothing of it to cover).
 * @example
 * ```ts
 * drawnPictureBounds(1400, 1050, { offsetX: 0, offsetY: 0, scale: 2 }, { kind: "square", size: 100 }); // { width: 28, height: 21 }
 * ```
 */
export function drawnPictureBounds(widthPx: number, heightPx: number, placement: PicturePlacement, grid: PictureGrid): SceneDimensions | null {
  const reachX = placement.offsetX + widthPx * placement.scale;
  const reachY = placement.offsetY + heightPx * placement.scale;
  if (!(reachX > 0 && reachY > 0)) return null;
  return boundsForPicture(reachX, reachY, grid);
}

/** The edit that makes a scene's `engine.bounds` cover a background picture on the scene's grid, with
 * the stored bounds as the OCC pre-image. Every write that picks a picture or changes the grid under
 * one builds this edit, so the map and the picture stay the same size.
 * @param engine The scene's current engine body (its `grid` is used unless `grid` is given).
 * @param widthPx The picture's pixel width (finite, > 0).
 * @param heightPx The picture's pixel height (finite, > 0).
 * @param grid The grid to size against; defaults to `engine.grid`. Pass the NEW grid when the same
 * update changes the cell size or kind.
 * @returns A `FieldEdit` for `/engine/bounds`, ready for `buildUpdate`.
 * @example
 * ```ts
 * import { boundsEditForPicture, type SceneEngine } from "@shadowcat/core";
 *
 * declare const engine: SceneEngine;
 * const edit = boundsEditForPicture(engine, 1400, 1050, { kind: "square", size: 70 });
 * edit.path; // "/engine/bounds"
 * ```
 */
export function boundsEditForPicture(engine: SceneEngine, widthPx: number, heightPx: number, grid: PictureGrid = engine.grid): FieldEdit {
  return { path: "/engine/bounds", old: engine.bounds ?? null, value: boundsForPicture(widthPx, heightPx, grid) };
}

/** Fail-closed padding resolve, the client twin of the server's `sanitize_padding_cells`: a margin
 * that is absent, non-finite or negative is `0` (no margin), never a larger envelope.
 * Internal helper — not exported from the package.
 * @param p A candidate margin in grid cells, possibly absent or malformed.
 * @returns `p` when it is a finite number `>= 0`; otherwise `0`.
 * @example
 * ```
 * resolvePadding(-3); // 0
 * resolvePadding(2.5); // 2.5
 * ```
 */
function resolvePadding(p: number | null | undefined): number {
  return typeof p === "number" && Number.isFinite(p) && p >= 0 ? p : 0;
}

/** Engine-defined doc_type of the singleton the active system's declared defaults live in
 * (`data::engine::SYSTEM_DEFAULTS_DOC_TYPE`). */
export const SYSTEM_DEFAULTS_DOC_TYPE = "system-defaults";

/** The world-settings + system-defaults singletons resolved from `store`, ready for per-field
 * coalescing. `world` is `undefined` unless ALL THREE of `scene`/`pathfinding`/`animation` are
 * structurally present (the same fail-closed guard `resolveSceneSettings` always applied) — a
 * present-but-structurally-incomplete world doc (e.g. a `set_pointer` that stripped a top-level
 * key) must fall through exactly like an absent one, never partially resolve against undefined
 * nested fields. `system` has no such guard: every `SystemDefaultsEngine` field is independently
 * optional by construction, so a partial declaration is not a structural defect.
 * Internal helper — not exported from the package.
 * @param store The document store to query both singletons from.
 * @returns The resolved `system`/`world` layers, each `undefined` if absent or (for `world`)
 * structurally incomplete.
 * @example
 * ```
 * declare const store: ReadableDocuments;
 * const { system, world } = layers(store);
 * ```
 */
function layers(store: ReadableDocuments): {
  /** The `system-defaults` singleton's engine body, or `undefined` if absent. */
  system: SystemDefaultsEngine | undefined;
  /** The `world-settings` singleton's engine body, or `undefined` if absent. Both layers are
   * `Option`-lifted overlays: a partial body contributes exactly its authored leaves. */
  world: WorldSettingsEngine | undefined;
} {
  const world = store.query("world-settings")[0]?.engine as WorldSettingsEngine | undefined;
  const system = store.query(SYSTEM_DEFAULTS_DOC_TYPE)[0]?.engine as SystemDefaultsEngine | undefined;
  return { system, world };
}

/** Resolve the effective settings for a scene by merging four layers, per field:
 *   built-in defaults → system-defaults singleton → world-settings doc → scene-level overrides.
 * INVARIANT: fail-closed — an absent or structurally incomplete world-settings doc falls through
 * to the system layer, and an absent/partial system-defaults doc falls through to the built-in
 * default; never throws. Default gridDistance: 5 ft/cell (standard D&D 5e scale).
 * @param scene The scene document to resolve settings for (may be `undefined`).
 * @param store The document store to query the world-settings and system-defaults singletons from.
 * @returns The fully resolved `ResolvedSceneSettings` for `scene`.
 * @example
 * ```ts
 * import { resolveSceneSettings, type ReadableDocuments } from "@shadowcat/core";
 *
 * declare const scene: Parameters<typeof resolveSceneSettings>[0];
 * declare const store: ReadableDocuments;
 * const settings = resolveSceneSettings(scene, store);
 * settings.gridDistance; // { perCell: 5, unit: "ft" } when unset
 * ```
 */
export function resolveSceneSettings(scene: WireDocument | undefined, store: ReadableDocuments): ResolvedSceneSettings {
  const { system, world } = layers(store);
  const eng = scene?.engine as SceneEngine | undefined;
  // `vision`/`lighting` are required-but-nullable keys on the generated `SceneEngine`
  // (absent and explicit `null` are wire-equivalent) — read through optional chaining
  // rather than defaulting to `{}`, which does not structurally satisfy the type.
  const v = eng?.vision;
  const l = eng?.lighting;
  const movementModel = v?.movementModel ?? world?.scene?.movementModel ?? system?.scene?.movementModel ?? DEFAULT_WORLD_SETTINGS.scene.movementModel;
  return {
    losRestriction: v?.losRestriction ?? world?.scene?.losRestriction ?? system?.scene?.losRestriction ?? DEFAULT_WORLD_SETTINGS.scene.losRestriction,
    fog: v?.fog ?? world?.scene?.fog ?? system?.scene?.fog ?? DEFAULT_WORLD_SETTINGS.scene.fog,
    observerVision: v?.observerVision ?? world?.scene?.observerVision ?? system?.scene?.observerVision ?? DEFAULT_WORLD_SETTINGS.scene.observerVision,
    movementRestriction: v?.movementRestriction ?? world?.scene?.movementRestriction ?? system?.scene?.movementRestriction ?? DEFAULT_WORLD_SETTINGS.scene.movementRestriction,
    movementModel,
    fogPooling: v?.fogPooling ?? world?.scene?.fogPooling ?? system?.scene?.fogPooling ?? DEFAULT_WORLD_SETTINGS.scene.fogPooling,
    autoRotateTokens: v?.autoRotateTokens ?? world?.scene?.autoRotateTokens ?? system?.scene?.autoRotateTokens ?? DEFAULT_WORLD_SETTINGS.scene.autoRotateTokens,
    facingVision: v?.facingVision ?? world?.scene?.facingVision ?? system?.scene?.facingVision ?? DEFAULT_WORLD_SETTINGS.scene.facingVision,
    facingTurnRule: v?.facingTurnRule ?? world?.scene?.facingTurnRule ?? system?.scene?.facingTurnRule ?? DEFAULT_WORLD_SETTINGS.scene.facingTurnRule,
    // Derived default keyed off the RESOLVED movementModel — `??` only falls
    // through on null/undefined, never on `false`, so an explicit stored boolean (including
    // false) always overrides the derived default in either direction.
    snapToGrid: eng?.snapToGrid ?? (movementModel === "continuous" ? false : true),
    lightingEnabled: l?.enabled ?? world?.scene?.lightingEnabled ?? system?.scene?.lightingEnabled ?? DEFAULT_WORLD_SETTINGS.scene.lightingEnabled,
    lightMode: l?.mode ?? world?.scene?.lightMode ?? system?.scene?.lightMode ?? DEFAULT_WORLD_SETTINGS.scene.lightMode,
    environment: l?.environment ?? world?.scene?.environment ?? system?.scene?.environment ?? DEFAULT_WORLD_SETTINGS.scene.environment,
    partialCellLeniency: world?.scene?.partialCellLeniency ?? system?.scene?.partialCellLeniency ?? DEFAULT_WORLD_SETTINGS.scene.partialCellLeniency,
    diagonalRule: world?.pathfinding?.diagonalRule ?? system?.pathfinding?.diagonalRule ?? DEFAULT_WORLD_SETTINGS.pathfinding.diagonalRule,
    animation: {
      speedCellsPerSec: world?.animation?.speedCellsPerSec ?? system?.animation?.speedCellsPerSec ?? DEFAULT_WORLD_SETTINGS.animation.speedCellsPerSec,
      easing: world?.animation?.easing ?? system?.animation?.easing ?? DEFAULT_WORLD_SETTINGS.animation.easing,
    },
    gridDistance: eng?.grid?.distance ?? { perCell: 5, unit: "ft" },
    bounds: resolveBounds(eng?.bounds),
    padding: resolvePadding(eng?.padding),
  };
}

/** The one definition of scene order: creation order, `created_at` ascending with `id` as the
 * tie-break (the store's own iteration order is `id` order over random ids, so it carries no
 * meaning). Every scene list and `resolveViewedScene`'s fallback read it, so the scene a client
 * renders by default is the first one a list shows.
 * @param a The first scene document.
 * @param b The second scene document.
 * @returns A negative number when `a` sorts first, positive when `b` does, `0` for the same scene.
 * @example
 * ```ts
 * import { compareScenesByCreation, type WireDocument } from "@shadowcat/core";
 *
 * declare const scenes: WireDocument[];
 * const oldestFirst = [...scenes].sort(compareScenesByCreation);
 * ```
 */
export function compareScenesByCreation(a: WireDocument, b: WireDocument): number {
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/** Every scene document in creation order (`compareScenesByCreation`).
 * @param store The document store to query scenes from.
 * @returns A fresh array of scene documents, oldest first.
 * @example
 * ```ts
 * import { queryScenesInCreationOrder, type ReadableDocuments } from "@shadowcat/core";
 *
 * declare const store: ReadableDocuments;
 * const firstScene = queryScenesInCreationOrder(store)[0];
 * ```
 */
export function queryScenesInCreationOrder(store: ReadableDocuments): WireDocument[] {
  return [...store.query("scene")].sort(compareScenesByCreation);
}

/** The single client-side answer to "which scene does THIS client render/subscribe to".
 * Resolution order: a resolvable `gmViewedScene` (GM local roam) → a resolvable
 * `world-settings.activeScene` (players follow) → the oldest scene (`compareScenesByCreation`,
 * the first scene a scene list shows). `null` ONLY when no scene exists. Fail-closed by
 * construction: an id that no longer names a scene is ignored
 * (never renders nothing while scenes exist, never leaks a nonexistent scene's channel).
 * Players never pass `gmViewedScene`, so they always follow `activeScene`.
 * @param store The document store to query scenes and world-settings from.
 * @param opts Resolution options.
 * @param opts.gmViewedScene The GM's local-roam scene id override, or `undefined`/`null`
 * for a player (who always follows `activeScene`).
 * @returns The scene id this client should render/subscribe to, or `null` if no scene exists.
 * @example
 * ```ts
 * import { resolveViewedScene, type ReadableDocuments } from "@shadowcat/core";
 *
 * declare const store: ReadableDocuments;
 * const sceneId = resolveViewedScene(store, { gmViewedScene: null });
 * ```
 */
export function resolveViewedScene(
  store: ReadableDocuments,
  opts: { /** The GM's local-roam scene id override, or `undefined`/`null` for a player. */ gmViewedScene?: string | null } = {},
): string | null {
  const scenes = queryScenesInCreationOrder(store);
  if (scenes.length === 0) return null;
  const exists = (id: string | null | undefined): id is string => !!id && scenes.some((s) => s.id === id);
  if (exists(opts.gmViewedScene)) return opts.gmViewedScene;
  const ws = store.query("world-settings")[0]?.engine as WorldSettingsEngine | undefined;
  if (exists(ws?.activeScene)) return ws!.activeScene;
  return scenes[0].id;
}

/** The world's whole-session pause as every client reads it: the `world-settings` singleton's
 * `session` block with absent fields defaulted. Absent block means not paused. The server
 * (`ws::session_pause`) is the authority on what a pause refuses; this is the display and
 * control-gating mirror.
 * @param store The document store to query the world-settings singleton from.
 * @returns `paused`, the GM's `message` (`null` when none), and whether audio pauses with it.
 * @example
 * ```ts
 * import { resolveSessionPause, type ReadableDocuments } from "@shadowcat/core";
 *
 * declare const store: ReadableDocuments;
 * const { paused, message } = resolveSessionPause(store);
 * ```
 */
export function resolveSessionPause(store: ReadableDocuments): {
  /** `true` while the GM has the session paused. */
  paused: boolean;
  /** The GM's plain-text note shown with the pause, or `null`. */
  message: string | null;
  /** Whether the pause also pauses the world's audio. */
  pauseAudio: boolean;
} {
  const s = (store.query("world-settings")[0]?.engine as WorldSettingsEngine | undefined)?.session;
  return { paused: s?.paused ?? false, message: s?.message ?? null, pauseAudio: s?.pauseAudio ?? false };
}

/** Whether the session pause currently freezes token movement and combat controls for `role`:
 * paused and not a GM. Every client control that mirrors the server's pause refusal reads this
 * one decision (`Room::session_refuses` makes the same call: paused and not a GM).
 * @param store The document store to query the world-settings singleton from.
 * @param role The caller's world role.
 * @returns `true` when the controls should be disabled.
 * @example
 * ```ts
 * import { sessionFreezes, type ReadableDocuments } from "@shadowcat/core";
 *
 * declare const store: ReadableDocuments;
 * const frozen = sessionFreezes(store, "player");
 * ```
 */
export function sessionFreezes(store: ReadableDocuments, role: WorldRole): boolean {
  return role !== "gm" && resolveSessionPause(store).paused;
}

/** The `doc_type` identifying a stored actor document. */
export const ACTOR_DOC_TYPE = "actor";

/** A top-level (world-scoped, parentless) actor document. `name` is the actor's real,
 * privacy-gateable identity (envelope field); `engine` carries every other engine-owned
 * field (`displayName`, visual, size, shape, faction, conditions, prototype, vision,
 * aura/sound/vfx emissions) per `ActorEngine`.
 * @param worldId The owning world's id.
 * @param name The actor's real name (envelope field; use `setNameHidden` to privacy-gate it).
 * @param engine The full `ActorEngine` body.
 * @param id An explicit id, or `undefined` to generate one.
 * @returns A `WireDocument` with `doc_type: "actor"`.
 * @example
 * ```ts
 * import { buildActorDoc, type ActorEngine } from "@shadowcat/core";
 *
 * const engine: ActorEngine = {
 *   displayName: "Goblin", visual: { kind: "image", asset: "goblin.png" },
 *   size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [],
 *   prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null,
 * };
 * const actor = buildActorDoc("world-1", "Goblin", engine);
 * actor.doc_type; // "actor"
 * ```
 */
export function buildActorDoc(worldId: string, name: string | null, engine: ActorEngine, id?: string): WireDocument {
  return envelope(worldId, ACTOR_DOC_TYPE, null, {}, id, engine, name);
}

/** Client-only `item` doc_type: NOT engine-defined (`data::engine::is_engine_doc_type`
 * excludes "item") — the server stays fully structural for an item's body, same as every
 * other doc_type's `system` blob: `validate_system_size` caps it (`MAX_SYSTEM_BYTES`) and
 * `validate_system_schema_tree` enforces any module-registered structural schema for `"item"`
 * (both run unconditionally on every doc_type). `validate_engine_tree` also runs on an item,
 * but only to REJECT one carrying an `engine` body (`normalize_engine_opt`'s
 * `(false, Some(_))` arm: "not engine-defined; `engine` must be absent") — an item never
 * receives the semantic/typed validation the 23 engine-defined doc types' `engine` bodies
 * get, because it has no typed struct and no `engine` body to deserialize.
 * An item lives standalone (top-level, parentless) or embedded in an actor's inventory.
 * Display name lives in the envelope; every other field is opaque, edited via the tree
 * editor. */
export const ITEM_DOC_TYPE = "item";

/** An item's opaque body — the game-system-owned `system` band, editable via the tree editor.
 * Any key may legitimately appear; the client's tree editor writes whatever the user enters.
 * The server enforces an overall size cap unconditionally
 * (`data::validation::validate_system_size`).
 * A game-system module may ADDITIONALLY register a
 * structural JSON Schema for `doc_type: "item"`; when one is registered,
 * `data::validation::validate_system_schema_tree`
 * validates the shape of the subtree it names — but a
 * subtree it names and this document omits is not a violation (the schema governs shape only when
 * the field is present; it never compels a field to exist). With no schema registered for
 * `"item"`, nothing validates any individual field's shape or semantics — only the size cap
 * applies. */
export interface ItemSystem {
  /** An arbitrary field written by the tree editor; a module-registered schema may validate its
   * shape if present, but never requires it — see the interface doc above. */
  [key: string]: unknown;
}

/** A client-only `item` document (top-level, parentless, or later embedded in an actor's
 * inventory). NOT engine-defined — the server stays fully structural for `system`.
 * @param worldId The owning world's id.
 * @param name The item's display name (envelope field).
 * @param system The opaque item body, edited via the tree editor; defaults to `{}`.
 * @param id An explicit id, or `undefined` to generate one.
 * @returns A `WireDocument` with `doc_type: "item"` (no `engine` body).
 * @example
 * ```ts
 * import { buildItemDoc } from "@shadowcat/core";
 *
 * const item = buildItemDoc("world-1", "Longsword", { damage: "1d8" });
 * item.doc_type; // "item"
 * ```
 */
export function buildItemDoc(worldId: string, name: string | null, system: ItemSystem = {}, id?: string): WireDocument {
  return envelope(worldId, ITEM_DOC_TYPE, null, system, id, undefined, name);
}

/** Build a token from an actor. `link` references the shared actor; `instance` embeds an
 * independent copy with `source` provenance (the deferred merge engine consumes it). Size/
 * shape resolve from the actor; `w`/`h` seed the box the token draws at until the server states
 * its own resolved extent. `doc_type: "token"` is engine-defined — the transform/visual/link body
 * lands in `engine`.
 * @param worldId The owning world's id.
 * @param sceneId The scene document this token is parented to.
 * @param actor The source actor document to link or instance.
 * @param mode `"link"` shares the actor (`engine.actor_id`); `"instance"` embeds a deep-cloned,
 * independent copy with `source` provenance.
 * @param pos The token's initial scene-unit position.
 * @param pos.x The initial x coordinate, scene units.
 * @param pos.y The initial y coordinate, scene units.
 * @param unit The scene's server-resolved UNIT footprint (`FootprintLookup.unit`) — the extent of
 * a 1x1 token in this scene's grid. `null` (no `"footprints"` frame yet) seeds a zero box, which
 * the token draws at only until its own resolved extent arrives.
 * @param id An explicit id, or `undefined` to generate one.
 * @returns A `WireDocument` with `doc_type: "token"`, parented to `sceneId`.
 * @example
 * ```ts
 * import { buildTokenFromActor, type WireDocument } from "@shadowcat/core";
 *
 * declare const actor: WireDocument;
 * const token = buildTokenFromActor("world-1", "scene-1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 });
 * token.doc_type; // "token"
 * ```
 */
export function buildTokenFromActor(
  worldId: string,
  sceneId: string,
  actor: WireDocument,
  mode: "link" | "instance",
  pos: { /** Initial x coordinate, scene units. */ x: number; /** Initial y coordinate, scene units. */ y: number },
  unit: FootprintExtent | null,
  id?: string,
): WireDocument {
  // `w`/`h` are the extent the token draws at until the server's own resolved extent for it
  // arrives, and the standing extent afterwards for a token no actor sizes (a dangling link).
  // They are stamped from the scene's server-resolved UNIT footprint rather than derived from
  // the actor's size and the grid: deriving here would be a second footprint formula, which is
  // the defect this seam exists to remove.
  const base: TokenEngine = {
    x: pos.x, y: pos.y, w: unit?.w ?? 0, h: unit?.h ?? 0, rotation: 0,
    visual: null, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false,
  };
  if (mode === "link") {
    return envelope(worldId, "token", sceneId, {}, id, { ...base, actor_id: actor.id }, null);
  }
  // Deep-clone so the embedded copy is independent by value at construction (not just after
  // the wire round-trip) — no aliasing of the source actor's name/engine/system/permissions.
  const copy: WireDocument = { ...structuredClone(actor), id: randomUuid(), source: { id: actor.id, pack: null, version: 1 } };
  const doc = envelope(worldId, "token", sceneId, {}, id, base, null);
  doc.embedded = { actor: [copy] };
  return doc;
}

/** Set/clear the name-privacy override on an actor doc's permissions: hiding declares
 * `/name` (the envelope field) as the `owner_or_gm` tier (the server redacts it to `null`
 * from non-owner players on egress, and retroactively retracts an already-delivered value
 * when the override is added); clearing removes the declaration. Mutates in place +
 * returns `doc`.
 * @param doc The document to mutate (typically an `actor` or `token`).
 * @param hidden `true` to hide the name from non-owner/non-GM recipients; `false` to reveal it.
 * @returns `doc`, mutated in place.
 * @example
 * ```ts
 * import { setNameHidden, buildActorDoc, type ActorEngine } from "@shadowcat/core";
 *
 * const engine: ActorEngine = {
 *   displayName: "Goblin", visual: { kind: "image", asset: "goblin.png" },
 *   size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [],
 *   prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null,
 * };
 * const actor = buildActorDoc("world-1", "Goblin", engine);
 * setNameHidden(actor, true);
 * actor.permissions.property_overrides["/name"]; // "owner_or_gm"
 * ```
 */
export function setNameHidden(doc: WireDocument, hidden: boolean): WireDocument {
  const overrides = { ...doc.permissions.property_overrides };
  if (hidden) overrides["/name"] = "owner_or_gm";
  else delete overrides["/name"];
  doc.permissions = { ...doc.permissions, property_overrides: overrides };
  return doc;
}

/** A token document parented to `sceneId`, carrying the given transform + visual.
 * @param worldId The owning world's id.
 * @param sceneId The scene document this token is parented to.
 * @param engine The full `TokenEngine` body (transform, visual, link, overrides, face).
 * @param id An explicit id, or `undefined` to generate one.
 * @returns A `WireDocument` with `doc_type: "token"`, parented to `sceneId`.
 * @example
 * ```ts
 * import { buildTokenDoc, type TokenEngine } from "@shadowcat/core";
 *
 * const engine: TokenEngine = {
 *   x: 50, y: 50, w: 100, h: 100, rotation: 0,
 *   visual: null, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false,
 * };
 * const token = buildTokenDoc("world-1", "scene-1", engine);
 * token.doc_type; // "token"
 * ```
 */
export function buildTokenDoc(worldId: string, sceneId: string, engine: TokenEngine, id?: string): WireDocument {
  return envelope(worldId, "token", sceneId, {}, id, engine, null);
}

/** A top-level (world-scoped, parentless) faction-registry document.
 * `doc_type: "faction-registry"` is engine-defined.
 * @param worldId The owning world's id.
 * @param factions The id-keyed faction map.
 * @param id An explicit id, or `undefined` to generate one; use `deterministicId` for a
 * singleton seed so racing GMs converge on one id.
 * @returns A `WireDocument` with `doc_type: "faction-registry"`.
 * @example
 * ```ts
 * import { buildFactionRegistryDoc } from "@shadowcat/core";
 *
 * const doc = buildFactionRegistryDoc("world-1", {
 *   goblins: { name: "Goblins", color: "#00ff00", stance: "hostile", movement: [] },
 * });
 * doc.doc_type; // "faction-registry"
 * ```
 */
export function buildFactionRegistryDoc(worldId: string, factions: Record<string, Faction>, id?: string): WireDocument {
  return envelope(worldId, "faction-registry", null, {}, id, { factions } satisfies FactionRegistryEngine, null);
}

/** A top-level (world-scoped, parentless) condition-registry document.
 * `doc_type: "condition-registry"` is engine-defined.
 * @param worldId The owning world's id.
 * @param conditions The id-keyed condition map.
 * @param id An explicit id, or `undefined` to generate one; use `deterministicId` for a
 * singleton seed so racing GMs converge on one id.
 * @returns A `WireDocument` with `doc_type: "condition-registry"`.
 * @example
 * ```ts
 * import { buildConditionRegistryDoc } from "@shadowcat/core";
 *
 * const doc = buildConditionRegistryDoc("world-1", {
 *   prone: { name: "Prone", icon: "🔻", overlay: false },
 * });
 * doc.doc_type; // "condition-registry"
 * ```
 */
export function buildConditionRegistryDoc(worldId: string, conditions: Record<string, Condition>, id?: string): WireDocument {
  return envelope(worldId, "condition-registry", null, {}, id, { conditions } satisfies ConditionRegistryEngine, null);
}

/** A generic scene-entity document (wall/drawing/template/…) parented to `sceneId`; every
 * doc_type this builder is used for (`wall`, `drawing`, `template` — see the call sites in
 * `makeWallTool`, `makeDrawTool`, and `makeTemplateTool`) is engine-defined, so the caller's shape
 * lands in `engine` — `system` stays `{}`. `region` documents use the dedicated
 * `buildRegionDoc` instead (it calls `envelope` directly), not this generic builder.
 * @param worldId The owning world's id.
 * @param sceneId The scene document this entity is parented to.
 * @param docType The engine-defined doc_type (e.g. `"wall"`, `"drawing"`, `"template"`).
 * @param engine The doc_type's engine body (typed by the caller per `docType`).
 * @param id An explicit id, or `undefined` to generate one.
 * @returns A `WireDocument` with the given `doc_type`, parented to `sceneId`.
 * @example
 * ```ts
 * import { buildSceneEntityDoc, type WallEngine } from "@shadowcat/core";
 *
 * const engine: WallEngine = {
 *   seg: { x1: 0, y1: 0, x2: 10, y2: 0 },
 *   blocksSight: true, blocksLight: true, blocksMove: true, blocksSound: null, elevation: null,
 *   door: null,
 *   direction: null, sightTier: null, proximity: null,
 * };
 * const wall = buildSceneEntityDoc("world-1", "scene-1", "wall", engine);
 * wall.doc_type; // "wall"
 * ```
 */
export function buildSceneEntityDoc(worldId: string, sceneId: string, docType: string, engine: unknown, id?: string): WireDocument {
  return envelope(worldId, docType, sceneId, {}, id, engine, null);
}

// --- Light-gradation registry ---

/** Built-in three-band gradation (bright → dim → dark) — a MIRROR of the server's
 * `LightGradationEngine::seed` definition (the world singleton is server-seeded from it).
 * Stored unsorted; `resolveGradation` returns a sorted copy.
 * Deep-frozen so shared refs returned by resolveGradation cannot be mutated by consumers. */
export const DEFAULT_GRADATION: LightGradationEngine = deepFreeze({
  bands: [
    { name: "bright", minIllumination: 0.67 },
    { name: "dim", minIllumination: 0.34 },
    { name: "dark", minIllumination: 0.0 },
  ],
});

/** A top-level (world-scoped, parentless) light-gradation config document.
 * Default param is a fresh deep clone — the returned doc's `.engine` must not alias
 * DEFAULT_GRADATION (value-independence-at-construction invariant).
 * @param worldId The owning world's id.
 * @param engine The full `LightGradationEngine`; defaults to a deep clone of
 * `DEFAULT_GRADATION` when omitted.
 * @param id An explicit id, or `undefined` to generate one.
 * @returns A `WireDocument` with `doc_type: "light-gradation"`.
 * @example
 * ```ts
 * import { buildLightGradationDoc } from "@shadowcat/core";
 *
 * const doc = buildLightGradationDoc("world-1");
 * doc.doc_type; // "light-gradation"
 * ```
 */
export function buildLightGradationDoc(worldId: string, engine: LightGradationEngine = structuredClone(DEFAULT_GRADATION), id?: string): WireDocument {
  return envelope(worldId, "light-gradation", null, {}, id, engine, null);
}

/** Returns bands sorted brightest-first (descending `minIllumination`) so a consumer
 * can walk the array and pick the first band whose floor a cell's illumination meets.
 * Fail-closed: absent or malformed doc falls back to DEFAULT_GRADATION; never throws.
 * @param store The document store to query the light-gradation singleton from.
 * @returns The effective gradation bands, sorted brightest-first.
 * @example
 * ```ts
 * import { resolveGradation, type ReadableDocuments } from "@shadowcat/core";
 *
 * declare const store: ReadableDocuments;
 * const bands = resolveGradation(store);
 * bands[0].name; // "bright" (or the highest-minIllumination band on record)
 * ```
 */
export function resolveGradation(store: ReadableDocuments): GradationBand[] {
  const eng = store.query("light-gradation")[0]?.engine as LightGradationEngine | undefined;
  const bands = eng?.bands ?? DEFAULT_GRADATION.bands;
  return [...bands].sort((a, b) => b.minIllumination - a.minIllumination);
}

// --- Vision-modes registry ---

/** Built-in three-mode seed: normal sight, darkvision, and tremorsense (a creature sense:
 * grounded tokens within 12 cells, ignoring walls and illumination; its illuminationFloor is
 * inert) — a MIRROR of the server's `VisionModesEngine::seed` definition (the world singleton is
 * server-seeded from it).
 * Deep-frozen so shared refs returned by resolveVisionModes cannot be mutated by consumers. */
export const SEED_VISION_MODES: Record<string, VisionMode> = deepFreeze({
  normal: { id: "normal", name: "Normal", illuminationFloor: "dim", defaultRange: 0, perceives: "terrain", requiresLos: true, renderHint: null },
  darkvision: { id: "darkvision", name: "Darkvision", illuminationFloor: "dark", defaultRange: 12, perceives: "terrain", requiresLos: true, renderHint: { kind: "desaturate" } },
  tremorsense: { id: "tremorsense", name: "Tremorsense", illuminationFloor: "dark", defaultRange: 12, perceives: "creatures", requiresLos: false, renderHint: null },
});

/** A top-level (world-scoped, parentless) vision-modes config document.
 * Default param is a fresh deep clone — the returned doc's `.engine.modes` must not alias
 * SEED_VISION_MODES (value-independence-at-construction invariant).
 * @param worldId The owning world's id.
 * @param engine The full `VisionModesEngine`; defaults to a deep clone of the `modes` map
 * built from `SEED_VISION_MODES` when omitted.
 * @param id An explicit id, or `undefined` to generate one.
 * @returns A `WireDocument` with `doc_type: "vision-modes"`.
 * @example
 * ```ts
 * import { buildVisionModesDoc } from "@shadowcat/core";
 *
 * const doc = buildVisionModesDoc("world-1");
 * doc.doc_type; // "vision-modes"
 * ```
 */
export function buildVisionModesDoc(worldId: string, engine: VisionModesEngine = { modes: structuredClone(SEED_VISION_MODES) }, id?: string): WireDocument {
  return envelope(worldId, "vision-modes", null, {}, id, engine, null);
}

/** Returns the effective vision-mode map.
 * Fail-closed: absent or malformed doc falls back to SEED_VISION_MODES; never throws.
 * @param store The document store to query the vision-modes singleton from.
 * @returns The effective id-keyed `VisionMode` map.
 * @example
 * ```ts
 * import { resolveVisionModes, type ReadableDocuments } from "@shadowcat/core";
 *
 * declare const store: ReadableDocuments;
 * const modes = resolveVisionModes(store);
 * modes.darkvision?.defaultRange; // 12 when unconfigured
 * ```
 */
export function resolveVisionModes(store: ReadableDocuments): Record<string, VisionMode> {
  const eng = store.query("vision-modes")[0]?.engine as VisionModesEngine | undefined;
  return eng?.modes ?? SEED_VISION_MODES;
}

// --- Light source doc type ---

/** A light-source document parented to `sceneId`. The caller supplies the full `engine`
 * body (no default constant — no aliasing concern). `doc_type: "light"` is engine-defined.
 * @param worldId The owning world's id.
 * @param sceneId The scene document this light is parented to.
 * @param engine The full `LightEngine` body: the position plus the nested `emission`
 * (`LightEmission` — the same payload an actor/token-carried light uses).
 * @param id An explicit id, or `undefined` to generate one.
 * @returns A `WireDocument` with `doc_type: "light"`, parented to `sceneId`.
 * @example
 * ```ts
 * import { buildLightDoc, type LightEngine } from "@shadowcat/core";
 *
 * const engine: LightEngine = {
 *   x: 0, y: 0, elevation: null,
 *   emission: {
 *     color: "#ffcc66", intensity: 1, brightRadius: 4, dimRadius: 8, falloff: null, enabled: true,
 *     rotation: 0, followTokenRotation: false,
 *   },
 * };
 * const light = buildLightDoc("world-1", "scene-1", engine);
 * light.doc_type; // "light"
 * ```
 */
export function buildLightDoc(worldId: string, sceneId: string, engine: LightEngine, id?: string): WireDocument {
  return envelope(worldId, "light", sceneId, {}, id, engine, null);
}

/** The authoring default for a newly-enabled light emission (a standalone light placed by the
 * light tool, an actor's carried light toggled on, a token's custom override): a warm torch —
 * full intensity, bright 2 / dim 6 cells, no explicit falloff (the read-side default is
 * linear), enabled. ONE shared default so every authoring surface stamps the same starting
 * payload. Treat as immutable; spread-copy before mutating. */
export const DEFAULT_LIGHT_EMISSION: LightEmission = Object.freeze({
  color: "#ffd9a0",
  intensity: 1,
  brightRadius: 2,
  dimRadius: 6,
  falloff: null,
  enabled: true,
  rotation: 0,
  followTokenRotation: false,
});

// --- Region doc type ---

/** A region document parented to `sceneId`. Visible to all by default; use
 * `setRegionVisibility` to make it a secret trap. `doc_type: "region"` is engine-defined.
 * @param worldId The owning world's id.
 * @param sceneId The scene document this region is parented to.
 * @param engine The full `RegionEngine` body (shape, behavior, cost, cost_by_tag, enabled).
 * @param id An explicit id, or `undefined` to generate one.
 * @returns A `WireDocument` with `doc_type: "region"`, parented to `sceneId`.
 * @example
 * ```ts
 * import { buildRegionDoc, type RegionEngine } from "@shadowcat/core";
 *
 * const engine: RegionEngine = {
 *   shape: { kind: "rect", points: [0, 0, 5, 5] },
 *   behavior: "impassable", cost: 1, cost_by_tag: {}, enabled: true,
 *   triggers: [{ on: "enter", effect: { type: "chat_notice", text: "You step inside.", audience: "public" } }],
 *   elevation: null,
 *   ambient_override: null,
 *   occludes: null,
 *   anchor: null,
 * };
 * const region = buildRegionDoc("world-1", "scene-1", engine);
 * region.doc_type; // "region"
 * ```
 */
export function buildRegionDoc(worldId: string, sceneId: string, engine: RegionEngine, id?: string): WireDocument {
  return envelope(worldId, "region", sceneId, {}, id, engine, null);
}

/** A region carrier token's committed (or animated) pose: the token's centre in scene units and
 * its rotation in degrees, clockwise on the y-down canvas. */
export interface RegionCarrierPose {
  /** The carrier's centre x, scene units. */
  x: number;
  /** The carrier's centre y, scene units. */
  y: number;
  /** The carrier's rotation, degrees (`TokenEngine.rotation`). */
  rotation: number;
}

/** Maps one wire shape through `place` (a point -> point function) for the anchor translation.
 * `keepRect` keeps a `rect` a `rect` (translation only); otherwise a `rect` becomes a
 * four-vertex `polygon`, because a rotated rectangle is not axis-aligned. A `circle` keeps its
 * radius and moves its centre. A shape whose `points` count does not match its `kind` (or an
 * unknown `kind`) is returned unchanged so the downstream outline rule still rejects it.
 * @param shape The wire shape to map.
 * @param place Maps a point to its new position.
 * @param keepRect Whether a `rect` stays a `rect`.
 * @returns The mapped shape.
 * @example
 * ```
 * // module-private; reached through `anchoredRegionGeometry`/`offsetRegionGeometry`
 * mapRegionShape({ kind: "circle", points: [0, 0, 5] }, (x, y) => [x + 10, y], true);
 * ```
 */
function mapRegionShape(shape: RegionShape, place: (x: number, y: number) => [number, number], keepRect: boolean): RegionShape {
  const pts = shape?.points;
  if (!Array.isArray(pts)) return shape;
  const placed = (flat: number[]): number[] => {
    const out: number[] = [];
    for (let i = 0; i < flat.length; i += 2) out.push(...place(flat[i], flat[i + 1]));
    return out;
  };
  switch (shape.kind) {
    case "rect":
      if (pts.length !== 4) return shape;
      if (keepRect) return { ...shape, points: placed(pts) };
      return { ...shape, kind: "polygon", points: placed([pts[0], pts[1], pts[2], pts[1], pts[2], pts[3], pts[0], pts[3]]) };
    case "circle":
      if (pts.length !== 3) return shape;
      return { ...shape, points: [...place(pts[0], pts[1]), pts[2]] };
    case "polygon":
      if (pts.length < 6 || pts.length % 2 !== 0) return shape;
      return { ...shape, points: placed(pts) };
    default:
      return shape;
  }
}

/** Applies `mapRegionShape` to every part of a region geometry, keeping the bare-shape or
 * compound-list form and each part's hole flag.
 * @param geometry The region geometry (bare shape or compound part list).
 * @param place Maps a point to its new position.
 * @param keepRect Whether a `rect` stays a `rect`.
 * @returns The mapped geometry in the same form.
 * @example
 * ```
 * // module-private; reached through `anchoredRegionGeometry`/`offsetRegionGeometry`
 * mapRegionGeometry({ kind: "circle", points: [0, 0, 5] }, (x, y) => [x, y], true);
 * ```
 */
function mapRegionGeometry(geometry: RegionGeometry, place: (x: number, y: number) => [number, number], keepRect: boolean): RegionGeometry {
  if (Array.isArray(geometry)) {
    return geometry.map((part) => (part ? { ...part, shape: mapRegionShape(part.shape, place, keepRect) } : part));
  }
  return mapRegionShape(geometry, place, keepRect);
}

/** Rotates `(x, y)` about the origin by `degrees`, clockwise on a y-down canvas (the standard
 * rotation matrix applied with `+y` pointing down the screen). The same convention as the
 * server's `rotate_point`.
 * @param x The point's x.
 * @param y The point's y.
 * @param degrees The clockwise rotation.
 * @returns The rotated point.
 * @example
 * ```
 * // module-private
 * rotateClockwise(10, 0, 90); // [~0, 10]: the +x axis turns toward +y (down)
 * ```
 */
function rotateClockwise(x: number, y: number, degrees: number): [number, number] {
  const rad = (degrees * Math.PI) / 180;
  const sin = Math.sin(rad);
  const cos = Math.cos(rad);
  return [x * cos - y * sin, x * sin + y * cos];
}

/** Carrier-centre offsets -> absolute scene coordinates for an anchored region: the optional
 * rotation about the carrier's centre, then the translation to its position. The client twin of
 * the server's `anchored_parts` (`scene::regions`): same rotation direction, same
 * rect -> polygon conversion under `followRotation`, same circle handling. A non-finite pose
 * yields non-finite coordinates, which the outline rule rejects (the region draws nothing).
 * @param geometry The region's stored geometry (offsets from the carrier's centre).
 * @param pose The carrier's pose.
 * @param followRotation Whether the shape turns with the carrier (`RegionAnchor.follow_rotation`).
 * @returns The geometry in absolute scene coordinates.
 * @example
 * ```ts
 * import { anchoredRegionGeometry } from "@shadowcat/core";
 *
 * const offsets = { kind: "circle", points: [0, 0, 100] };
 * anchoredRegionGeometry(offsets, { x: 300, y: 200, rotation: 0 }, false); // circle at (300, 200)
 * ```
 */
export function anchoredRegionGeometry(geometry: RegionGeometry, pose: RegionCarrierPose, followRotation: boolean): RegionGeometry {
  const place = (x: number, y: number): [number, number] => {
    const [rx, ry] = followRotation ? rotateClockwise(x, y, pose.rotation) : [x, y];
    return [rx + pose.x, ry + pose.y];
  };
  return mapRegionGeometry(geometry, place, !followRotation);
}

/** The inverse of `anchoredRegionGeometry`: absolute scene coordinates -> offsets from the
 * carrier's centre (translate by the negated position, then rotate by the negated rotation under
 * `followRotation`). Used when a region is attached to or detached from a carrier so its place on
 * the canvas does not change.
 * @param geometry The region geometry in absolute scene coordinates.
 * @param pose The carrier's pose.
 * @param followRotation Whether the offsets are expressed in the carrier's rotated frame.
 * @returns The geometry as carrier-centre offsets.
 * @example
 * ```ts
 * import { offsetRegionGeometry } from "@shadowcat/core";
 *
 * const absolute = { kind: "circle", points: [300, 200, 100] };
 * offsetRegionGeometry(absolute, { x: 300, y: 200, rotation: 0 }, false); // circle at (0, 0)
 * ```
 */
export function offsetRegionGeometry(geometry: RegionGeometry, pose: RegionCarrierPose, followRotation: boolean): RegionGeometry {
  const place = (x: number, y: number): [number, number] => {
    const dx = x - pose.x;
    const dy = y - pose.y;
    return followRotation ? rotateClockwise(dx, dy, -pose.rotation) : [dx, dy];
  };
  return mapRegionGeometry(geometry, place, !followRotation);
}

/** A carrier token document's pose, or `null` when the document is not a usable carrier for
 * `region`: it must be a `token` document parented to the SAME scene as the region (the
 * server's dormant rule — a deleted carrier, a non-token id and a carrier on another scene all
 * read as `null`) and carry a numeric position.
 * @param region The anchored region document.
 * @param carrier The document the region's anchor names, or `undefined` when unknown.
 * @returns The carrier's committed pose, or `null` when the region is dormant.
 * @example
 * ```ts
 * import { carrierPoseFor, type WireDocument } from "@shadowcat/core";
 *
 * declare const region: WireDocument;
 * declare const carrier: WireDocument | undefined;
 * carrierPoseFor(region, carrier); // { x, y, rotation } or null
 * ```
 */
export function carrierPoseFor(region: WireDocument, carrier: WireDocument | undefined): RegionCarrierPose | null {
  if (!carrier || carrier.doc_type !== "token" || carrier.parent_id !== region.parent_id) return null;
  const t = carrier.engine as Partial<TokenEngine> | undefined;
  if (typeof t?.x !== "number" || typeof t.y !== "number") return null;
  return { x: t.x, y: t.y, rotation: typeof t.rotation === "number" ? t.rotation : 0 };
}

/** The absolute-coordinate geometry of a region document, or `null` when it has none to draw. A
 * static region returns its stored shape unchanged. An anchored region (`RegionEngine.anchor`)
 * resolves its carrier in `store` (`carrierPoseFor`): a carrier that does not resolve makes the
 * region DORMANT (`null`, drawing and hit-testing nothing, the server's rule); otherwise the
 * stored offsets are translated by the carrier's pose through `anchoredRegionGeometry`. The one
 * resolution the render view and the hit-test both read.
 * @param region The region document.
 * @param store The document store to resolve the carrier in.
 * @param poseOf Optional live pose of a token id (the animated transform); when it returns a
 * pose it replaces the carrier document's committed one, so the region rides the token's tween.
 * @returns The geometry in absolute scene coordinates, or `null` for a dormant or shapeless region.
 * @example
 * ```ts
 * import { resolveRegionGeometry, type ReadableDocuments, type WireDocument } from "@shadowcat/core";
 *
 * declare const region: WireDocument;
 * declare const store: ReadableDocuments;
 * resolveRegionGeometry(region, store); // absolute geometry, or null when dormant
 * ```
 */
export function resolveRegionGeometry(
  region: WireDocument,
  store: ReadableDocuments,
  poseOf?: (tokenId: string) => RegionCarrierPose | undefined,
): RegionGeometry | null {
  const eng = region.engine as RegionEngine | undefined;
  if (!eng?.shape) return null;
  const anchor = eng.anchor;
  if (!anchor) return eng.shape;
  const committed = carrierPoseFor(region, store.get(anchor.token));
  if (!committed) return null;
  const live = poseOf?.(anchor.token);
  return anchoredRegionGeometry(eng.shape, live ?? committed, anchor.follow_rotation);
}

/** The two engine-band values `reanchorRegion` produces: written together so a region's anchor
 * and the coordinate frame of its shape never disagree. */
export interface RegionAnchorWrites {
  /** The value for `/engine/anchor` (`null` detaches). */
  anchor: RegionAnchor | null;
  /** The value for `/engine/shape`, in the frame `anchor` implies. */
  shape: RegionGeometry;
}

/** The engine-band writes that attach a region to `next` (or detach it with `null`) without
 * moving it on the canvas: the new `/engine/anchor` value and the `/engine/shape` re-expressed
 * for it. The current absolute shape is resolved through the current anchor (when any), then
 * converted to offsets of the new carrier (when any). Returns `null` when the conversion cannot
 * be done: the new carrier does not resolve (no centre to offset from), or the region is dormant
 * and is being detached (no absolute shape to keep). A dormant region attached to a resolving
 * carrier keeps its stored offsets.
 * @param region The region document being edited.
 * @param store The document store to resolve both carriers in.
 * @param next The new anchor, or `null` to detach.
 * @returns The new `anchor` and `shape` values, or `null` when a carrier does not resolve.
 * @example
 * ```ts
 * import { reanchorRegion, type ReadableDocuments, type WireDocument } from "@shadowcat/core";
 *
 * declare const region: WireDocument;
 * declare const store: ReadableDocuments;
 * const writes = reanchorRegion(region, store, { token: "t1", include_carrier: false, follow_rotation: false });
 * writes?.anchor; // the value to write at /engine/anchor
 * ```
 */
export function reanchorRegion(
  region: WireDocument,
  store: ReadableDocuments,
  next: RegionAnchor | null,
): RegionAnchorWrites | null {
  const eng = region.engine as RegionEngine | undefined;
  if (!eng?.shape) return null;
  const absolute = resolveRegionGeometry(region, store);
  if (!next) return absolute ? { anchor: null, shape: absolute } : null;
  const pose = carrierPoseFor(region, store.get(next.token));
  if (!pose) return null;
  // A dormant region (its carrier no longer resolves) has no absolute place to preserve: the
  // stored offsets are kept, so pointing it at a new carrier re-attaches the same aura shape.
  if (!absolute) return { anchor: next, shape: eng.shape };
  return { anchor: next, shape: offsetRegionGeometry(absolute, pose, next.follow_rotation) };
}

/** Set/clear the secrecy override on a region doc's permissions. Hiding sets BOTH:
 * (1) `permissions.default = "none"` — denies whole-document `READ` to any non-owner/non-GM
 *     recipient, so the server's `filter_command` drops the region's `Create` op ENTIRELY for
 *     them (never delivered, not even nulled) — this is what actually keeps a hidden region's
 *     existence, id, and shape out of a player's `documents` store;
 * (2) `property_overrides["/engine"] = "gm_only"` — defense-in-depth: nulls the `/engine` body
 *     (the region's shape/behavior/cost lives in `engine`, not `/system`) if a future
 *     capability grant ever widens `default`/`users` without revisiting secrecy.
 * Un-hiding restores `default = "observer"` (the original `envelope()` default) and clears the
 * override. Mutates in place + returns `doc`.
 * @param doc The region document to mutate.
 * @param hidden `true` to hide the region from non-owner/non-GM recipients; `false` to reveal it.
 * @returns `doc`, mutated in place.
 * @example
 * ```ts
 * import { setRegionVisibility, buildRegionDoc, type RegionEngine } from "@shadowcat/core";
 *
 * const engine: RegionEngine = {
 *   shape: { kind: "rect", points: [0, 0, 5, 5] },
 *   behavior: "impassable", cost: 1, cost_by_tag: {}, enabled: true, triggers: [],
 *   elevation: null,
 *   ambient_override: null,
 *   occludes: null,
 *   anchor: null,
 * };
 * const region = buildRegionDoc("world-1", "scene-1", engine);
 * setRegionVisibility(region, true);
 * region.permissions.default; // "none"
 * ```
 */
export function setRegionVisibility(doc: WireDocument, hidden: boolean): WireDocument {
  const overrides = { ...doc.permissions.property_overrides };
  if (hidden) overrides["/engine"] = "gm_only";
  else delete overrides["/engine"];
  doc.permissions = {
    ...doc.permissions,
    default: hidden ? "none" : "observer",
    property_overrides: overrides,
  };
  return doc;
}

// --- Template to region conversion ---

/** Why a template cannot become a region: `"zero_width_line"` is a `"line"` with an absent or
 * non-positive `width` (a zero-width polygon covers no cell centre, so the region would never
 * contain anything); `"unknown_shape"` is a `kind` no region geometry matches, or a `"cone"`
 * whose `angle` is not drawable (`isDrawableConeAngle`), which the render layer does not draw. */
export type TemplateRegionRefusal = "zero_width_line" | "unknown_shape";

/** Result of {@link templateToRegionShape}: the region geometry covering exactly what the
 * template draws, or the reason there is none. */
export type TemplateRegionShapeResult = TemplateRegionShape | TemplateRegionRefused;

/** A successful {@link templateToRegionShape}. */
export interface TemplateRegionShape {
  /** Discriminant: the conversion succeeded. */
  ok: true;
  /** The region geometry covering the template's area. */
  shape: RegionShape;
}

/** A template conversion that has no region equivalent. */
export interface TemplateRegionRefused {
  /** Discriminant: the conversion was refused. */
  ok: false;
  /** Why the template cannot become a region. */
  reason: TemplateRegionRefusal;
}

/** Result of {@link buildRegionFromTemplate}: the new region document plus the one-batch
 * operation list (create the region, delete the template), or the refusal reason. */
export type TemplateRegionBatchResult = TemplateRegionBatch | TemplateRegionRefused;

/** A successful {@link buildRegionFromTemplate}. */
export interface TemplateRegionBatch {
  /** Discriminant: the conversion succeeded. */
  ok: true;
  /** The region document the batch creates. */
  region: WireDocument;
  /** The batch: create the region, then delete the template (full pre-image). */
  ops: WireOperation[];
}

/**
 * Converts a template's shape to the region geometry covering the same area. A circle becomes
 * an exact region `circle` (`[x, y, size]`, no polygon approximation). A cone, rect or thick line
 * becomes a region `polygon` of the SAME points the render layer draws (`conePoints`,
 * `squarePoints`, `linePoints` from the shared tessellation module), so the region covers exactly
 * the cells the template showed. A line whose `width` is absent or not positive is refused:
 * its polygon is a bare segment that covers no cell centre.
 * @param shape The template's `engine.shape`.
 * @returns The region shape, or a refusal reason.
 * @example
 * ```ts
 * import { templateToRegionShape } from "@shadowcat/core";
 *
 * const result = templateToRegionShape({ kind: "circle", x: 100, y: 200, size: 50, direction: 0, angle: null, width: null });
 * result.ok && result.shape.kind; // "circle"
 * ```
 */
export function templateToRegionShape(shape: TemplateShape): TemplateRegionShapeResult {
  const { kind, x, y, size, direction, angle, width } = shape;
  switch (kind) {
    case "circle":
      return { ok: true, shape: { kind: "circle", points: [x, y, size] } };
    case "cone":
      if (!isDrawableConeAngle(angle)) return { ok: false, reason: "unknown_shape" };
      return { ok: true, shape: { kind: "polygon", points: conePoints(x, y, size, direction, angle ?? DEFAULT_CONE_ANGLE_DEGREES) } };
    case "rect":
      return { ok: true, shape: { kind: "polygon", points: squarePoints(x, y, size, direction, width ?? size) } };
    case "line":
      if (!(width != null && width > 0)) return { ok: false, reason: "zero_width_line" };
      return { ok: true, shape: { kind: "polygon", points: linePoints(x, y, size, direction, width) } };
    default:
      return { ok: false, reason: "unknown_shape" };
  }
}

/**
 * Builds the batch that turns a template into a region: create a region parented to the
 * template's scene with the template's area and elevation band, and delete the template. The
 * region is a plain terrain region (cost 1, no triggers) with the world-default visibility; the
 * GM then adds behavior and triggers in the region editor. The template's color is not carried.
 * The delete op carries the full template as its pre-image.
 * @param worldId The owning world's id.
 * @param template The `template` document to convert.
 * @param id An explicit region id, or `undefined` to generate one.
 * @returns The region and the `[create, delete]` ops, or a refusal reason.
 * @example
 * ```ts
 * import { buildRegionFromTemplate, buildSceneEntityDoc } from "@shadowcat/core";
 *
 * const template = buildSceneEntityDoc("world-1", "scene-1", "template", {
 *   shape: { kind: "circle", x: 100, y: 100, size: 50, direction: 0, angle: null, width: null },
 *   color: "#3388ff", elevation: null,
 * });
 * const batch = buildRegionFromTemplate("world-1", template);
 * batch.ok && batch.ops.length; // 2
 * ```
 */
export function buildRegionFromTemplate(worldId: string, template: WireDocument, id?: string): TemplateRegionBatchResult {
  const engine = template.engine as TemplateEngine;
  const converted = templateToRegionShape(engine.shape);
  if (!converted.ok) return converted;
  const regionEngine: RegionEngine = {
    shape: converted.shape,
    behavior: "terrain",
    cost: 1,
    cost_by_tag: {},
    enabled: true,
    triggers: [],
    elevation: engine.elevation ?? null,
    ambient_override: null,
    occludes: null,
    anchor: null,
  };
  const region = buildRegionDoc(worldId, template.parent_id as string, regionEngine, id);
  return {
    ok: true,
    region,
    ops: [
      { op: "create", doc: region },
      { op: "delete", doc: template },
    ],
  };
}

// --- Combat documents ---

/** Engine-defined doc_type of a combat (`data::engine::COMBAT_DOC_TYPE`). */
export const COMBAT_DOC_TYPE = "combat";
/** Engine-defined doc_type of a combatant, always a child of a combat. */
export const COMBATANT_DOC_TYPE = "combatant";
/** Engine-defined doc_type of a combatant group, always a child of a combat. */
export const COMBATANT_GROUP_DOC_TYPE = "combatant-group";
/** Engine-defined doc_type of the singleton turn-resource registry. */
export const RESOURCE_REGISTRY_DOC_TYPE = "resource-registry";
/** Engine-defined doc_type of an effect. */
export const EFFECT_DOC_TYPE = "effect";
/** Engine-defined doc_type of a combat's turn-history log, always a child of a combat. */
export const COMBAT_HISTORY_DOC_TYPE = "combat-history";

/** The shape of `ENGINE_COMBAT_DEFAULTS`: every `CombatDefaults` field fully resolved (never
 * `undefined`), and non-nullable everywhere `CombatDefaults` itself is nullable only to express
 * "unset — inherit" at an OVERRIDE layer — the engine-fallback layer never inherits from
 * anywhere, so only `movementResource` (a genuine "no resource" value, not an absence) keeps its
 * `| null`. */
export interface ResolvedCombatDefaults {
  /** `null` = no movement resource tracked. */
  movementResource: string | null;
  /** Budget → cells conversion. */
  interpretation: Interpretation;
  /** Gate policy. */
  enforcement: Enforcement;
  /** Who may end a turn. */
  turnControl: TurnControl;
  /** Whether an effect's lifecycle flags actually expire it. */
  effectCleanup: boolean;
  /** Default lifecycle formulas new effects inherit when authored ones are absent. */
  effectLifecycle: EffectLifecycleDefaults;
  /** Whether ending/rewinding restores documents from a captured snapshot. */
  rewindRestore: boolean;
  /** Whether redo-ing past the cursor restores documents from history. */
  forwardRestore: boolean;
  /** Who reads the chat note posted when effects expire. */
  expiryNotice: ExpiryNotice;
}

/** The engine-fallback `CombatDefaults` — `resolve_combat_rules(None, None, None)`'s resolved
 * chain, in the client's camelCase spelling: no movement resource, `per_cell` interpretation,
 * `none` enforcement, `owner_may_end` turn control, effect cleanup on, no lifecycle overrides,
 * rewind/forward restore at their engine defaults. Pinned cross-language by the JSON fixture
 * `__fixtures__/engine-combat-defaults.json`, which a Rust test
 * (`data::engine::combat::tests::engine_combat_defaults_matches_the_shared_fixture`) asserts
 * byte-equals the same resolved chain serialized server-side; `scene-docs.test.ts` asserts this
 * constant deep-equals the fixture. Either side drifting fails one of the two tests. */
export const ENGINE_COMBAT_DEFAULTS: ResolvedCombatDefaults = {
  movementResource: null,
  interpretation: "per_cell",
  enforcement: "none",
  turnControl: "owner_may_end",
  effectCleanup: true,
  effectLifecycle: { onCombatEnd: null, onTurnEnd: null, onAdvance: null },
  rewindRestore: true,
  forwardRestore: false,
  expiryNotice: "visible",
};

/** A fresh combat's engine body at `ENGINE_COMBAT_DEFAULTS`, bound to `sceneId`: `active: false`,
 * `round: 0`, `turn: null`, `order: []` — the placeholder clock state `combat::transition::start`
 * overwrites on the combat's first `combat_start`.
 * @param sceneId The scene this combat is bound to.
 * @returns A `CombatEngine` ready for `buildCombatDoc`.
 * @example
 * ```ts
 * import { newCombatEngine, buildCombatDoc } from "@shadowcat/core";
 *
 * buildCombatDoc("world-1", newCombatEngine("scene-1")).doc_type; // "combat"
 * ```
 */
export function newCombatEngine(sceneId: string): CombatEngine {
  const d = ENGINE_COMBAT_DEFAULTS;
  return {
    scene_id: sceneId,
    active: false,
    round: 0,
    turn: null,
    order: [],
    turn_control: d.turnControl,
    movement: {
      resource: d.movementResource,
      interpretation: d.interpretation,
      enforcement: d.enforcement,
    },
    effect_cleanup: d.effectCleanup,
    rewind_restore: d.rewindRestore,
    forward_restore: d.forwardRestore,
    effect_lifecycle: d.effectLifecycle,
  };
}

/** A top-level (world-scoped, parentless) combat document bound to `engine.scene_id`.
 * @param worldId The owning world's id.
 * @param engine The full `CombatEngine` body.
 * @param id An explicit id, or `undefined` to generate one.
 * @returns A `WireDocument` with `doc_type: "combat"`.
 * @example
 * ```ts
 * import { buildCombatDoc, type CombatEngine } from "@shadowcat/core";
 *
 * const engine: CombatEngine = {
 *   scene_id: "scene-1", active: false, round: 0, turn: null, turn_control: "owner_may_end",
 *   order: [], movement: { resource: null, interpretation: "per_cell", enforcement: "none" },
 *   effect_cleanup: true, rewind_restore: true, forward_restore: false,
 *   effect_lifecycle: { onCombatEnd: null, onTurnEnd: null, onAdvance: null },
 * };
 * buildCombatDoc("world-1", engine).doc_type; // "combat"
 * ```
 */
export function buildCombatDoc(worldId: string, engine: CombatEngine, id?: string): WireDocument {
  return envelope(worldId, COMBAT_DOC_TYPE, null, {}, id, engine, null);
}

/** Options for `buildCombatantDoc`. */
export interface CombatantDocOptions {
  /** Explicit id, or `undefined` to generate one. */
  id?: string;
  /** The owning user (the token's/actor's owner), stamped on `owner` and — while visible — as an
   * `owner`-role `users` entry so the owner may write their own resources. */
  owner?: string | null;
  /** Hidden = unreadable to every non-GM: `permissions.default: "none"` and no `users` entry. */
  hidden?: boolean;
  /** Opaque system body (event parameters, per-combat system state). */
  system?: unknown;
  /** Envelope display name (events use it as their row label). */
  name?: string | null;
}

/** A combatant document parented to `combatId`. Visibility is the document's own read
 * permission, never an engine field: a hidden combatant is dropped whole at egress.
 * @param worldId The owning world's id.
 * @param combatId The parent combat document's id.
 * @param engine The full `CombatantEngine` body.
 * @param opts Owner / hidden / system / name / id.
 * @returns A `WireDocument` with `doc_type: "combatant"` and `parent_id: combatId`.
 * @example
 * ```ts
 * import { buildCombatantDoc, type CombatantEngine } from "@shadowcat/core";
 *
 * const engine: CombatantEngine = {
 *   kind: { type: "event", lifespan: 3, message: "The floor shakes" },
 *   initiative: 20, tiebreak: 0, defeated: false, group: null, resources: {},
 * };
 * buildCombatantDoc("world-1", "combat-1", engine, { hidden: true }).permissions.default; // "none"
 * ```
 */
export function buildCombatantDoc(worldId: string, combatId: string, engine: CombatantEngine, opts: CombatantDocOptions = {}): WireDocument {
  const doc = envelope(worldId, COMBATANT_DOC_TYPE, combatId, opts.system ?? {}, opts.id, engine, opts.name ?? null);
  doc.owner = opts.owner ?? null;
  if (opts.hidden) {
    doc.permissions.default = "none";
  } else if (opts.owner) {
    doc.permissions.users = { [opts.owner]: "owner" };
  }
  // Stored resource numbers default to owner-or-GM disclosure — the same
  // entry ingress stamps server-side when a Create carries none, mirrored
  // here so the optimistic view matches what egress will show. A caller
  // widening deliberately overwrites this entry after building.
  doc.permissions.property_overrides["/engine/resources"] = "owner_or_gm";
  return doc;
}

/** A `combatant-group` document parented to `combatId`: a named set of combatants (members name
 * it through `CombatantEngine.group`) that share one initiative slot. Readable by everyone who
 * can read the combat; a member's own hidden state stays on the member.
 * @param worldId The owning world's id.
 * @param combatId The parent combat document's id.
 * @param name The group's display name.
 * @param color Optional css `#rrggbb` accent, or `undefined` for none.
 * @param id An explicit id, or `undefined` to generate one.
 * @returns A `WireDocument` with `doc_type: "combatant-group"` and `parent_id: combatId`.
 * @example
 * ```ts
 * import { buildCombatantGroupDoc } from "@shadowcat/core";
 *
 * const doc = buildCombatantGroupDoc("world-1", "combat-1", "Rat swarm", "#3fb950");
 * doc.doc_type; // "combatant-group"
 * ```
 */
export function buildCombatantGroupDoc(worldId: string, combatId: string, name: string, color?: string, id?: string): WireDocument {
  const engine: CombatantGroupEngine = { name, color: color ?? null };
  return envelope(worldId, COMBATANT_GROUP_DOC_TYPE, combatId, {}, id, engine, null);
}

/** A top-level (world-scoped, parentless) resource-registry document.
 * @param worldId The owning world's id.
 * @param resources The id-keyed resource map.
 * @param id An explicit id, or `undefined` to generate one; use `deterministicId` for a
 * singleton seed so racing GMs converge on one id.
 * @returns A `WireDocument` with `doc_type: "resource-registry"`.
 * @example
 * ```ts
 * import { buildResourceRegistryDoc } from "@shadowcat/core";
 *
 * const doc = buildResourceRegistryDoc("world-1", {
 *   actions: { name: "Actions", order: 1, binding: { kind: "tracked", max: 1,
 *     recover: { turn_start: 1, turn_end: 0, round_start: 0, round_end: 0 } } },
 * });
 * doc.doc_type; // "resource-registry"
 * ```
 */
export function buildResourceRegistryDoc(worldId: string, resources: Record<string, Resource>, id?: string): WireDocument {
  return envelope(worldId, RESOURCE_REGISTRY_DOC_TYPE, null, {}, id, { resources } satisfies ResourceRegistryEngine, null);
}

/** An effect document: engine band (activation, transfer, clock-bound duration) plus the
 * system's opaque body (modifiers). Parentless; embed it under an actor or item via the
 * `embedded.effect` collection when it should apply to a host.
 * @param worldId The owning world's id.
 * @param engine The full `EffectEngine` body.
 * @param system The system body.
 * @param id An explicit id, or `undefined` to generate one.
 * @param name Envelope display name.
 * @returns A `WireDocument` with `doc_type: "effect"`.
 * @example
 * ```ts
 * import { buildEffectDoc } from "@shadowcat/core";
 *
 * buildEffectDoc("world-1", { active: true, transfer: false, duration: null }, {}).doc_type; // "effect"
 * ```
 */
export function buildEffectDoc(worldId: string, engine: EffectEngine, system: unknown, id?: string, name: string | null = null): WireDocument {
  return envelope(worldId, EFFECT_DOC_TYPE, null, system, id, engine, name);
}

/** A `combat-history` document parented to `combatId`, holding the empty turn-snapshot log.
 * GM-only (`permissions.default: "none"`): the log is server-side bookkeeping for restore, never
 * a player-readable view.
 * @param worldId The owning world's id.
 * @param combatId The parent combat document's id.
 * @param id An explicit id, or `undefined` to generate one.
 * @returns A `WireDocument` with `doc_type: "combat-history"` and `parent_id: combatId`.
 * @example
 * ```ts
 * import { buildCombatHistoryDoc } from "@shadowcat/core";
 *
 * const doc = buildCombatHistoryDoc("world-1", "combat-1");
 * doc.doc_type; // "combat-history"
 * doc.permissions.default; // "none"
 * ```
 */
export function buildCombatHistoryDoc(worldId: string, combatId: string, id?: string): WireDocument {
  const doc = envelope(worldId, COMBAT_HISTORY_DOC_TYPE, combatId, {}, id, { records: [], cursor: 0, dropped: 0 } satisfies CombatHistoryEngine, null);
  doc.permissions = { ...doc.permissions, default: "none" };
  return doc;
}

// --- System-defaults document ---

/**
 * Build a `system-defaults` document, for test fixtures and previews. The
 * LIVE singleton is server-written from the installed system package's
 * manifest declaration (the world-config seed path); no client origin may
 * author it.
 * @param worldId Owning world.
 * @param engine The overlay body (every leaf optional).
 * @param id Explicit id — pass `deterministicId(worldId, SYSTEM_DEFAULTS_DOC_TYPE)` for the
 * singleton.
 * @returns A `WireDocument` with `doc_type: "system-defaults"`.
 * @example
 * ```ts
 * import { buildSystemDefaultsDoc } from "@shadowcat/core";
 *
 * buildSystemDefaultsDoc("world-1", { scene: { fog: false } }).doc_type; // "system-defaults"
 * ```
 */
export function buildSystemDefaultsDoc(worldId: string, engine: SystemDefaultsEngine, id?: string): WireDocument {
  return envelope(worldId, SYSTEM_DEFAULTS_DOC_TYPE, null, {}, id, engine, null);
}

// --- Per-setting provenance ---

/** Which of the four resolution layers supplied a `resolveSettingProvenance` value. */
export type SettingSource = "engine" | "system" | "world" | "scene";

/** A single-setting path `resolveSettingProvenance` accepts: `"scene.<key>"` for a
 * `WorldSceneDefaults` key, `"pathfinding.diagonalRule"`, `"animation.<key>"` for
 * `speedCellsPerSec`/`easing`, or `"combat.<key>"` for a `CombatDefaults` key. */
export type SettingPath =
  | `scene.${keyof WorldSceneDefaults}`
  | "pathfinding.diagonalRule"
  | `animation.${"speedCellsPerSec" | "easing"}`
  | `combat.${"movementResource" | "interpretation" | "enforcement" | "turnControl" | "effectCleanup" | "rewindRestore" | "forwardRestore" | "expiryNotice"}`
  | `combat.effectLifecycle.${"onCombatEnd" | "onTurnEnd" | "onAdvance"}`;

/** The value/source `resolveSettingProvenance` would report with the scene and world layers
 * excluded entirely (system overlay, else the built-in engine default). The reset control's
 * DISPLAY value: reset itself writes a leaf-clear (`null`), never this literal — resolution
 * then falls through to exactly this value. */
interface SystemOrEngine<T> {
  /** The resolved value. */
  value: T;
  /** The layer that supplied it. */
  source: "system" | "engine";
}

/** Picks the first non-nullish value across scene → world → system → engine, tagging which
 * layer supplied it. Provenance is STRUCTURAL: every layer is an `Option`-lifted overlay, so a
 * present world leaf IS a world override — no equality test against the layer beneath it.
 * Internal helper — not exported from the package.
 * @param sceneVal The scene-level override, or `null`/`undefined` if unset.
 * @param worldVal The world-settings overlay leaf, or `null`/`undefined` if unset/absent.
 * @param systemVal The system-defaults overlay leaf, or `null`/`undefined` if unset/absent.
 * @param engineVal The built-in engine default (always present; the final fallback).
 * @returns The resolved value, the layer that supplied it, and the system-or-engine baseline.
 * @example
 * ```
 * resolvePick(undefined, undefined, "manhattan", "chebyshev"); // { value: "manhattan", source: "system", systemOrEngine: { value: "manhattan", source: "system" } }
 * ```
 */
function resolvePick<T>(
  sceneVal: T | null | undefined,
  worldVal: T | null | undefined,
  systemVal: T | null | undefined,
  engineVal: T,
): {
  /** The resolved value. */
  value: T;
  /** The layer that supplied it. */
  source: SettingSource;
  /** The system-or-engine baseline (see `SystemOrEngine`). */
  systemOrEngine: SystemOrEngine<T>;
} {
  const systemOrEngine: SystemOrEngine<T> =
    systemVal !== null && systemVal !== undefined
      ? { value: systemVal, source: "system" }
      : { value: engineVal, source: "engine" };
  if (sceneVal !== null && sceneVal !== undefined) return { value: sceneVal, source: "scene", systemOrEngine };
  if (worldVal !== null && worldVal !== undefined) return { value: worldVal, source: "world", systemOrEngine };
  return { value: systemOrEngine.value, source: systemOrEngine.source, systemOrEngine };
}

/** Resolve one setting's effective value AND which resolution layer supplied it — the same
 * four-layer precedence `resolveSceneSettings` folds in bulk (engine < system < world < scene),
 * exposed per-field for a settings UI that shows provenance next to each control.
 * @param store The document store to query the world-settings and system-defaults singletons from.
 * @param scene The scene document to read a scene-level override from, or `undefined` for a
 * world/system-scoped setting with no scene context.
 * @param path The setting to resolve; see {@link SettingPath}.
 * @returns The resolved value, the layer (`"engine" | "system" | "world" | "scene"`) that
 * supplied it, and the `systemOrEngine` reset-to-system baseline (the value/layer this same
 * setting resolves to with the scene and world layers excluded).
 * @example
 * ```ts
 * import { resolveSettingProvenance, type ReadableDocuments } from "@shadowcat/core";
 *
 * declare const store: ReadableDocuments;
 * const { value, source } = resolveSettingProvenance(store, undefined, "pathfinding.diagonalRule");
 * ```
 */
export function resolveSettingProvenance(
  store: ReadableDocuments,
  scene: WireDocument | undefined,
  path: SettingPath,
): {
  /** The resolved value. */
  value: unknown;
  /** The layer that supplied it. */
  source: SettingSource;
  /** The system-or-engine baseline (see `SystemOrEngine`) — the reset-to-system write target. */
  systemOrEngine: SystemOrEngine<unknown>;
} {
  const { system, world } = layers(store);
  const eng = scene?.engine as SceneEngine | undefined;
  const v = eng?.vision;
  const l = eng?.lighting;
  const combat = eng?.combat;

  switch (path) {
    case "scene.losRestriction":
      return resolvePick(v?.losRestriction, world?.scene?.losRestriction, system?.scene?.losRestriction, DEFAULT_WORLD_SETTINGS.scene.losRestriction);
    case "scene.fog":
      return resolvePick(v?.fog, world?.scene?.fog, system?.scene?.fog, DEFAULT_WORLD_SETTINGS.scene.fog);
    case "scene.lightingEnabled":
      return resolvePick(l?.enabled, world?.scene?.lightingEnabled, system?.scene?.lightingEnabled, DEFAULT_WORLD_SETTINGS.scene.lightingEnabled);
    case "scene.lightMode":
      return resolvePick(l?.mode, world?.scene?.lightMode, system?.scene?.lightMode, DEFAULT_WORLD_SETTINGS.scene.lightMode);
    case "scene.environment":
      return resolvePick(l?.environment, world?.scene?.environment, system?.scene?.environment, DEFAULT_WORLD_SETTINGS.scene.environment);
    case "scene.observerVision":
      return resolvePick(v?.observerVision, world?.scene?.observerVision, system?.scene?.observerVision, DEFAULT_WORLD_SETTINGS.scene.observerVision);
    case "scene.movementRestriction":
      return resolvePick(v?.movementRestriction, world?.scene?.movementRestriction, system?.scene?.movementRestriction, DEFAULT_WORLD_SETTINGS.scene.movementRestriction);
    case "scene.movementModel":
      return resolvePick(v?.movementModel, world?.scene?.movementModel, system?.scene?.movementModel, DEFAULT_WORLD_SETTINGS.scene.movementModel);
    case "scene.fogPooling":
      return resolvePick(v?.fogPooling, world?.scene?.fogPooling, system?.scene?.fogPooling, DEFAULT_WORLD_SETTINGS.scene.fogPooling);
    case "scene.autoRotateTokens":
      return resolvePick(v?.autoRotateTokens, world?.scene?.autoRotateTokens, system?.scene?.autoRotateTokens, DEFAULT_WORLD_SETTINGS.scene.autoRotateTokens);
    case "scene.facingVision":
      return resolvePick(v?.facingVision, world?.scene?.facingVision, system?.scene?.facingVision, DEFAULT_WORLD_SETTINGS.scene.facingVision);
    case "scene.facingTurnRule":
      return resolvePick(v?.facingTurnRule, world?.scene?.facingTurnRule, system?.scene?.facingTurnRule, DEFAULT_WORLD_SETTINGS.scene.facingTurnRule);
    case "scene.partialCellLeniency":
      return resolvePick(undefined, world?.scene?.partialCellLeniency, system?.scene?.partialCellLeniency, DEFAULT_WORLD_SETTINGS.scene.partialCellLeniency);
    case "pathfinding.diagonalRule":
      return resolvePick(undefined, world?.pathfinding?.diagonalRule, system?.pathfinding?.diagonalRule, DEFAULT_WORLD_SETTINGS.pathfinding.diagonalRule);
    case "animation.speedCellsPerSec":
      return resolvePick(undefined, world?.animation?.speedCellsPerSec, system?.animation?.speedCellsPerSec, DEFAULT_WORLD_SETTINGS.animation.speedCellsPerSec);
    case "animation.easing":
      return resolvePick(undefined, world?.animation?.easing, system?.animation?.easing, DEFAULT_WORLD_SETTINGS.animation.easing);
    case "combat.movementResource": {
      // `movementResource` is doubly-optional on the wire (`CombatDefaults.movement_resource`:
      // `Option<Option<String>>` server-side) — a present key with value `null` is an EXPLICIT
      // CLEAR that terminates the walk at that layer, distinct from an absent key (which falls
      // through). `resolvePick`'s plain nullish-coalesce cannot express this: it would let a
      // scene's explicit clear fall through to a lower layer's supplied value, diverging from
      // `resolve_combat_rules`'s `pick` closure, which stops at the first layer whose OUTER
      // option is `Some(_)` (including `Some(None)`).
      const layerOrder: [SettingSource, CombatDefaults | null | undefined][] = [
        ["scene", combat],
        ["world", world?.combat],
        ["system", system?.combat],
      ];
      const systemOrEngine: SystemOrEngine<unknown> =
        system?.combat && "movementResource" in system.combat
          ? { value: system.combat.movementResource ?? null, source: "system" }
          : { value: ENGINE_COMBAT_DEFAULTS.movementResource, source: "engine" };
      for (const [source, layer] of layerOrder) {
        if (layer && "movementResource" in layer) return { value: layer.movementResource ?? null, source, systemOrEngine };
      }
      return { value: systemOrEngine.value, source: systemOrEngine.source, systemOrEngine };
    }
    case "combat.interpretation":
      return resolvePick(combat?.interpretation, world?.combat?.interpretation, system?.combat?.interpretation, ENGINE_COMBAT_DEFAULTS.interpretation);
    case "combat.enforcement":
      return resolvePick(combat?.enforcement, world?.combat?.enforcement, system?.combat?.enforcement, ENGINE_COMBAT_DEFAULTS.enforcement);
    case "combat.turnControl":
      return resolvePick(combat?.turnControl, world?.combat?.turnControl, system?.combat?.turnControl, ENGINE_COMBAT_DEFAULTS.turnControl);
    case "combat.effectCleanup":
      return resolvePick(combat?.effectCleanup, world?.combat?.effectCleanup, system?.combat?.effectCleanup, ENGINE_COMBAT_DEFAULTS.effectCleanup);
    case "combat.rewindRestore":
      return resolvePick(combat?.rewindRestore, world?.combat?.rewindRestore, system?.combat?.rewindRestore, ENGINE_COMBAT_DEFAULTS.rewindRestore);
    case "combat.forwardRestore":
      return resolvePick(combat?.forwardRestore, world?.combat?.forwardRestore, system?.combat?.forwardRestore, ENGINE_COMBAT_DEFAULTS.forwardRestore);
    case "combat.expiryNotice":
      return resolvePick(combat?.expiryNotice, world?.combat?.expiryNotice, system?.combat?.expiryNotice, ENGINE_COMBAT_DEFAULTS.expiryNotice);
    case "combat.effectLifecycle.onCombatEnd":
      return resolvePick(combat?.effectLifecycle?.onCombatEnd, world?.combat?.effectLifecycle?.onCombatEnd, system?.combat?.effectLifecycle?.onCombatEnd, ENGINE_COMBAT_DEFAULTS.effectLifecycle.onCombatEnd);
    case "combat.effectLifecycle.onTurnEnd":
      return resolvePick(combat?.effectLifecycle?.onTurnEnd, world?.combat?.effectLifecycle?.onTurnEnd, system?.combat?.effectLifecycle?.onTurnEnd, ENGINE_COMBAT_DEFAULTS.effectLifecycle.onTurnEnd);
    case "combat.effectLifecycle.onAdvance":
      return resolvePick(combat?.effectLifecycle?.onAdvance, world?.combat?.effectLifecycle?.onAdvance, system?.combat?.effectLifecycle?.onAdvance, ENGINE_COMBAT_DEFAULTS.effectLifecycle.onAdvance);
    default:
      return path satisfies never;
  }
}
