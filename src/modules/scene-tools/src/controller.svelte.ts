// scene-tools active-tool state + the SceneTool implementations. Reaches the engine
// only through the public AppContext seams (the scene bridge for tool activation/snap,
// dispatchIntent for document writes); it never imports core-ui (contract-only
// boundary). The tool factories close over the context.
import {
  rectPoints,
  ellipsePoints,
  circlePoints,
  conePoints,
  squarePoints,
  linePoints,
  DEFAULT_CONE_ANGLE_DEGREES,
  parseColor,
  regionShapeOutline,
  WALL_COLOR,
  type SceneTool,
  type Point,
  type ShapeNodeSpec,
} from "@shadowcat/render";
import { NotConnectedError, RequestTimeoutError, PathfindError, noticeOncePerGesture, buildTokenDoc, buildTokenFromActor, buildSceneEntityDoc, EMPTY_FOOTPRINTS, buildRegionDoc, reanchorRegion, buildRegionFromTemplate, setRegionVisibility, buildLightDoc, DEFAULT_LIGHT_EMISSION, buildUpdate, listAssets, ownerFloorApplies, resolveViewedScene, sceneShowsWalls, isDoorWall, bandContains, type SceneEngine, type ReadableDocuments, type AssetResolver, type WireDocument, type TemplateRegionRefusal, type WireOperation, type PathResult, type MoveReply, type TokenPath, type FootprintLookup, type LightEmission, type LightEngine, type RegionTrigger, type PortalTarget, type PortalOption, type RegionEngine, type RegionAnchor, type RegionShape, type CompoundShapePart, type CombatApi, type CombatEngine, type TokenEngine, type SceneToolMeta, type DoorState, type NotificationLevel, type WallEngine, type AmbientLightMode, type AmbientLightOverride, type RegionOcclusion } from "@shadowcat/core";
import type { SceneInteraction, ActorSelection, TokenSelection, ShareRulerPreference, TFunc, AppContext } from "@shadowcat/ui-kit";
import type { WorldRole } from "@shadowcat/types";
import { RulerSharer } from "./ruler-share";
import { applyGridKey, gridDraftChanges, gridDraftFrom, GRID_SIZE_MIN, type GridDraft, type GridEditKey, type GridPicture, type GridStored } from "./gridEdit";
import { detectGridPeriod } from "./gridDetect";
import { loadGrayscale } from "./gridImage";
import { clampAmbientLevel, isValidTemplateAngle, isValidTemplateWidth } from "./server-bounds";
import { topTokenAt, topLightAt, topWallAt, topRegionAt, topDrawingAt, topTemplateAt, pointSegDistance } from "./hit-test";

/** The viewed level's elevation band, both ends REQUIRED (unlike `@shadowcat/core`'s
 * `ElevationBand`, whose `bottom`/`top` are independently nullable to express an unbounded
 * occlusion band) — a `SceneLevel` always declares both ends. Returned by `ToolRail`'s
 * `resolvedViewedLevel` and read through `ToolContext.viewedLevelBand`. */
export interface ViewedLevelBand {
  /** The level's lower elevation bound, in scene units. */
  bottom: number;
  /** The level's upper elevation bound, in scene units. */
  top: number;
}

/** Every canvas tool, as `ToolController.requestTool` takes its name. */
export const TOOL_IDS = ["select", "place", "draw", "template", "measure", "ping", "wall", "region", "light", "levels", "grid"] as const;
/** A tool id, keying `ToolController.#tools` and gating `ToolRail`'s per-role visibility. */
export type ToolId = (typeof TOOL_IDS)[number];
/** The tools that AUTHOR scene content (create or edit a document other
 * than a token's own position); a player neither sees nor may turn them on (`toolAllowed`).
 *
 * The three ungated tools each go through a path the server
 * already polices for a non-GM — but select/move does NOT go through the same path for every
 * role: `commitMoves` branches on `ctx.role`. A GM writes
 * `/engine/x,y` directly via `dispatchIntent` — an ordinary permission-checked `Update`, with
 * NO movement gate at all, since `Room::publish`'s non-GM position-refusal block
 * does not apply to a GM's own write. A non-GM's move is
 * request-only and never writes `/engine/x,y` directly: per selected token, `Pathfind` then
 * `MoveRequest` → `execute_move`'s per-cell wall/mask/footprint gate — the same mechanism the
 * measure tool's `commitRoute` uses. Measure previews via the per-requester-masked `Pathfind`
 * and commits a route the same request-only way (`MoveRequest`/`execute_move`); ping is the
 * rate-limited per-user relay.
 *
 * `place` in particular MUST stay `gmOnly`, for a reason that is not fully visible from the rail: `Room::publish`'s `Create` gate authorizes a
 * placed token's CENTER cell against the requester's visibility mask (matching
 * `movement_restriction` — no check at all under `Unrestricted`) but NEVER checks walls: a
 * placement is a single point, not a traversal, so there is no `line_traversal`/supercover call
 * to run a wall test against. A `Create` can
 * therefore still place a token behind/through a wall the
 * movement gate would otherwise block. The other server-side check on a player `Create` is
 * `apply_intent`'s `core:create` world-capability grant, which is world-CONFIGURABLE —
 * fail-closed by default, but a world that granted it would have a real wall-bypass placement
 * hole if this tool were ungated. Ungating an authoring tool therefore requires checking what
 * gates its op KIND, not just that some gate exists on the path. */
export const GM_ONLY_TOOLS: ReadonlySet<ToolId> = new Set<ToolId>(["place", "draw", "template", "wall", "region", "light", "levels", "grid"]);

/** Whether a role may see and turn on a tool: a GM may use every tool, any other role only the
 * tools outside `GM_ONLY_TOOLS`.
 * @param id The tool to check.
 * @param role The caller's per-world role.
 * @returns `true` when the role may use the tool.
 * @example
 * ```
 * toolAllowed("wall", "player"); // false
 * ```
 */
export function toolAllowed(id: ToolId, role: WorldRole): boolean {
  return role === "gm" || !GM_ONLY_TOOLS.has(id);
}

/** The draw tool's shape mode; `"rect"` here is an axis-aligned two-corner bbox (`shapePath`),
 * distinct from the template tool's rotated-square `"rect"` (`templatePath`). */
export type DrawMode = "freehand" | "rect" | "ellipse" | "line";
/** The template tool's shape mode; `"rect"` here is a rotated square centered on the anchor
 * (`templatePath`), distinct from the draw tool's axis-aligned `"rect"` (`shapePath`). */
export type TemplateMode = "circle" | "cone" | "rect" | "line";
/** The region tool's shape mode, matching `parse_region_shape`'s point-count dispatch
 * (`regionShapeGeometry`). */
export type RegionShapeMode = "rect" | "circle" | "polygon";
/** A region's gameplay effect, matching the server `RegionBehavior` variants (precedence
 * `Impassable > Arrest > Terrain` at composition time). `"ambient_light"` is not a movement
 * behavior at all — it edits the region's cells' composed illumination
 * (`ToolController.regionAmbientMode`/`regionAmbientLevel`) and never blocks or weights a route. */
export type RegionBehaviorMode = "terrain" | "impassable" | "arrest" | "ambient_light";
/** One staged row of the region tool's per-movement-tag cost table
 * (`ToolController.regionCostByTag`), folded into a `RegionEngine.cost_by_tag` record by
 * `regionCostByTagRecord` at persist time. */
export interface RegionCostByTagRow {
  /** The movement tag this row's cost applies to (e.g. `"flying"`); a blank tag is dropped at
   * persist time rather than authored as an empty-string key. */
  tag: string;
  /** The cost multiplier for a mover carrying `tag`, clamped to `>= 1` at persist time
   * (the same floor `ToolController.regionCost` itself gets). */
  cost: number;
}

/** The AppContext slice the tools need. `documents` is the optimistic view, so a
 * just-auto-created scene / just-placed token is visible to the tools immediately. */
export interface ToolContext {
  /** The render-engine bridge tools draw through: snapping, preview overlays, drag-state
   * signaling and grid distance — never document state. */
  scene: SceneInteraction;
  /** The actor to stamp (the place tool); when set it takes precedence over selectedAsset. */
  actorSelection?: ActorSelection;
  /** Selected token ids (group-select); the select tool reads + moves the whole set. */
  tokenSelection?: TokenSelection;
  /** Sends write ops to the server; fire-and-forget, no per-call reject signal exposed here. */
  dispatchIntent: (ops: WireOperation[]) => void;
  /** The optimistic document view, so a just-created scene/token is visible immediately. */
  documents: ReadableDocuments;
  /** Resolves asset ids to serve URLs (the asset picker's selection). */
  assets: AssetResolver;
  /** The world id every tool-created document is stamped with. */
  world: string;
  /** The caller's per-world role. Movement authority is role-asymmetric: a GM writes a token
   * position directly, a player's move is request-only and server-executed. */
  role: WorldRole;
  /** Broadcast a transient ping at scene coords (the ping tool). */
  sendPing: (x: number, y: number) => void;
  /** Whether this user shares their live ruler (from `AppContext.shareRuler`, default off). The
   * measure tool reads it on every update; absent ⇒ never shared. */
  shareRuler?: ShareRulerPreference;
  /** Broadcast this user's live ruler on a scene (from `AppContext.sendRulerUpdate`); absent ⇒
   * the measure tool never shares, whatever `shareRuler` says. */
  sendRulerUpdate?: (scene: string, points: [number, number][], active: boolean) => void;
  /** Clock in ms for drag-intent coalescing and the shared-ruler send throttle; defaults to
   * Date.now and need not be monotonic (injected in tests). */
  now?: () => number;
  /** Timer scheduler backing the measure tool's deferred route-preview fire; defaults to the
   * real `setTimeout`. Tests that inject a logical `now` (advanced without advancing real
   * time) must inject this too, or a scheduled deferred-fire timer is armed against REAL wall
   * time regardless of `now` and can fire during a later, unrelated test. */
  scheduleTimeout?: (fn: () => void, ms: number) => unknown;
  /** Cancels a handle returned by `scheduleTimeout`; defaults to the real `clearTimeout`. */
  clearScheduledTimeout?: (handle: unknown) => void;
  /** Grid A* pathfind seam (from AppContext). When present and a single token is
   * selected, the measure tool routes through it instead of the plain gridDistance
   * mode. When absent (older host or not connected), the tool falls back gracefully.
   * `token`, when given, names the token the route is for: the server derives the
   * footprint from it and ignores `footprintRadius` entirely. */
  pathfind?: (
    scene: string,
    start: [number, number],
    waypoints: [number, number][],
    footprintRadius: number,
    token?: string,
  ) => Promise<PathResult>;
  /** Request server-authoritative move execution (from AppContext). When present,
   * double-click commit sends a MoveRequest; animation is broadcast-driven via MoveStream
   * for all viewers. When absent, double-click is a no-op (graceful degradation). */
  moveRequest?: (scene: string, moves: TokenPath[], gesture?: object) => Promise<MoveReply>;
  /** Request a door toggle on the named wall (from `AppContext.toggleDoor`) — the select
   * tool's click-to-toggle affordance. The server is the authority (reach + visibility, or
   * GM standing); the controller's own reach pre-check is advisory UX only, sparing an
   * obviously-doomed request. When absent (older host or not connected), clicking a door is a
   * no-op. */
  toggleDoor?: (sceneId: string, wallId: string, to: DoorState) => Promise<void>;
  /** Surface a user-visible toast (from `AppContext.notify`) — a refused or unusable door
   * toggle is feedback the clicking player genuinely needs, never a silent swallow. */
  notify?: (message: string, level?: NotificationLevel) => void;
  /** The current user's id (from `AppContext.selfId`) — the door-toggle advisory reach
   * pre-check resolves "tokens the clicker controls" through it (`ownerFloorApplies`). */
  selfId?: string;
  /** The scene the tools act on. From `ctx.viewedSceneId`; absent ⇒ `resolveViewedScene`. */
  viewedSceneId?: () => string | null;
  /** The server's resolved token footprints (from `ctx.footprints`). The hit-test, the selection
   * ring and the place tool all read their extents from here rather than computing any; absent ⇒
   * an empty lookup, under which a token's own authored `w`/`h` stand. */
  footprints?: () => FootprintLookup;
  /** The combat seam (from `AppContext.combat`). `requestRoute` reads the viewed scene's active
   * combat's movement enforcement to label a Warn overage or a Hard stop on the route preview;
   * absent ⇒ the plain budget label (no overage/stop suffix), matching an older host or no
   * active combat. */
  combat?: CombatApi;
  /** Translate function (from `AppContext.t`), for the Warn-overage/Hard-stop route labels
   * (`tools.overBudget`/`tools.budgetStop`). Required: there is no English default here — a
   * second copy of the catalog strings would fork the catalog, and a host that forgets to wire
   * it would silently render that copy for every locale. */
  t: TFunc;
  /** The viewed scene's viewed-level band (`{bottom, top}` of the `SceneLevel` `ctx.viewedLevel`
   * names, or `null` for a level-less scene/no viewed level). `ToolRail` derives this from
   * `ctx.viewedLevel` + the viewed scene's `levels` array; `makeWallTool`/`makeRegionTool`/
   * `makeDrawTool`/`makeTemplateTool` stamp it onto newly-created geometry's `/engine/elevation`
   * so authoring on a floor bands the new shape to that floor. Absent/`null` ⇒ `elevation: null`
   * (today's behavior, unchanged). */
  viewedLevelBand?: () => ViewedLevelBand | null;
  /** The viewed level's `bottom` (a POINT value, not a band) — stamped onto newly-placed tokens/
   * lights' `/engine/elevation` by `makePlaceTool`/`makeLightTool`. Absent/`null` ⇒
   * `elevation: null` (today's behavior, unchanged). */
  viewedLevelBottom?: () => number | null;
  /** GM roaming-scene override (from `AppContext.setGmViewedScene`). `beginPickPortalTarget`
   * calls this to temporarily switch the viewed scene to a `Teleport` trigger's authored target
   * scene while the GM picks the destination point on stage, then `endPickPortalTarget` restores
   * the original scene through the same seam. Absent ⇒ pick-on-stage cannot switch scenes (the
   * GM picks within whichever scene is already viewed). */
  setGmViewedScene?: (id: string | null) => void;
  /** Whether the whole-session pause freezes this user's token movement right now (`ToolRail`
   * derives it from `sessionFreezes`). A frozen user's move commits (a drag release, a measure
   * route commit) send nothing and raise the paused notice instead; selection, doors, measure
   * previews and pings are unaffected. Absent ⇒ never frozen. */
  movesFrozen?: () => boolean;
}

/** Raises the paused toast for a move commit the session pause froze. Never reaches
 * `moveRequest`, so the host's move-outcome consumer cannot raise it.
 * @param ctx The tool context; uses `notify` and `t`.
 * @example
 * ```
 * declare const ctx: ToolContext;
 * notifyMovesFrozen(ctx);
 * ```
 */
function notifyMovesFrozen(ctx: ToolContext): void {
  ctx.notify?.(ctx.t("intent.rejected.paused"), "warning");
}

/** The `ToolContext` members a host `AppContext` supplies under the SAME name, every one
 * required. `ToolRail` builds its `ToolController` argument `satisfies HostToolContext`, so a
 * `ToolContext` member that also exists on `AppContext` cannot be left unwired without a type
 * error — an omitted optional member otherwise compiles and degrades silently (a route commit
 * that never reaches `moveRequest`, a label that never reaches `t`). A member only a test
 * injects (`now`, the timer seams) is not on `AppContext` and stays optional. */
export type HostToolContext = { [K in keyof ToolContext & keyof AppContext]-?: ToolContext[K] };

/** The i18n key describing why a route request failed, chosen by the rejection's type and never
 * by its text: `NotConnectedError` (no live transport), `RequestTimeoutError` (the server did not
 * answer, which says nothing about whether a route exists), and `PathfindError`'s typed reason
 * (`unreachable` is the server's own "no route", which it also reports for refusals it does not
 * distinguish; `invalid`; `exceeded`). Any other rejection is reported as a generic failure, never
 * as "no route".
 * @param reason The rejection value of the route request.
 * @returns The `tools.*` message key.
 * @example
 * ```
 * const key = routeFailureKey(new Error("boom"));
 * ```
 */
export function routeFailureKey(reason: unknown): string {
  if (reason instanceof NotConnectedError) return "tools.moveDisconnected";
  if (reason instanceof RequestTimeoutError) return "tools.moveTimeout";
  if (reason instanceof PathfindError) {
    if (reason.reason === "unreachable") return "tools.moveNoRoute";
    if (reason.reason === "invalid") return "tools.moveInvalid";
    return "tools.moveTooComplex";
  }
  return "tools.moveRejected";
}

/** Raises the toast for a failed route request, so a move that never reached `moveRequest` is not
 * indistinguishable from a hung connection; the message comes from `routeFailureKey`. Rejections
 * of `moveRequest` are NOT raised here: `WorldSession.moveRequest` publishes them to the one
 * `AppContext.onMoveOutcome` consumer.
 * @param ctx The tool context; uses `notify` and `t`.
 * @param reason The rejection value of the route request.
 * @example
 * ```
 * declare const ctx: ToolContext;
 * notifyRouteFailure(ctx, new Error("no route"));
 * ```
 */
function notifyRouteFailure(ctx: ToolContext, reason: unknown): void {
  ctx.notify?.(ctx.t(routeFailureKey(reason)), "warning");
}

/** Raises the toast for a move continuation that threw synchronously, so the player is told the
 * move did not happen instead of the failure surfacing as an unhandled rejection.
 * @param ctx The tool context; uses `notify` and `t`.
 * @example
 * ```
 * declare const ctx: ToolContext;
 * notifyMoveFailed(ctx);
 * ```
 */
function notifyMoveFailed(ctx: ToolContext): void {
  ctx.notify?.(ctx.t("tools.moveRejected"), "warning");
}

/** Raises the "blocked" toast for a route that resolved but never leaves its start, when the
 * server cut it short (`PathResult.truncated`: the movement budget or a gate) or an arrest cell
 * stopped it. A zero-displacement route that was NOT cut short means the token already stands on
 * the goal, a legitimate no-op that stays silent.
 * @param ctx The tool context; uses `notify` and `t`.
 * @param result The resolved route, of fewer than two points.
 * @example
 * ```
 * declare const ctx: ToolContext;
 * declare const result: import("@shadowcat/core").PathResult;
 * notifyEmptyRoute(ctx, result);
 * ```
 */
function notifyEmptyRoute(ctx: ToolContext, result: PathResult): void {
  if (result.truncated || result.arrested) ctx.notify?.(ctx.t("tools.moveBlocked"), "warning");
}

/** The active (viewed) scene + its grid cell size (default 100 when
 * `grid.size` is absent) and distance scale (default `{ perCell: 5, unit: "ft" }` when
 * `grid.distance` is absent, matching `resolveSceneSettings`'s own default). These are
 * tool-local display/pathfind-arg defaults only; no parity claim is made with the server
 * beyond this: `SceneEcs::scene_grid_sizes` is the server's sole intentional cell-size
 * defaulting source and also falls back to 100, but the movement gates themselves REFUSE
 * rather than default when a scene has no live document (`Room::publish`).
 * @param ctx The tool context; reads `viewedSceneId()` (falling back to `resolveViewedScene`) and
 * `documents`.
 * @returns The resolved scene id + grid size + grid kind + distance scale, or `null` when no
 * scene is viewed and none exists.
 * @example
 * ```
 * declare const ctx: ToolContext;
 * const scene = activeScene(ctx);
 * if (scene) console.log(scene.id, scene.size);
 * ```
 */
function activeScene(ctx: ToolContext): {
  /** The active scene's document id. */
  id: string;
  /** Grid cell size in pixels (defaults to 100 when the scene doc omits `grid.size`; the
   * circumradius on hex). */
  size: number;
  /** The grid kind (`"square"` when absent, else as authored — `"hex"`), matching
   * `SceneEngine.grid.kind`. Read by the door-toggle advisory reach check, which converts
   * cell distances through the kind's world-unit cell span. */
  kind: string;
  /** Distance-per-cell scale numerator (defaults to 5, matching `resolveSceneSettings`). */
  perCell: number;
  /** Distance unit label (defaults to `"ft"`, matching `resolveSceneSettings`). */
  unit: string;
} | null {
  const vsid = ctx.viewedSceneId?.() ?? resolveViewedScene(ctx.documents);
  const scene = vsid ? ctx.documents.get(vsid) : undefined;
  if (!scene) return null;
  const grid = (scene.engine as {
    /** Per-scene grid config; absent ⇒ the defaults below apply. */
    grid?: {
      /** Grid cell size in pixels; falls back to 100 when absent. */
      size?: number;
      /** The grid kind; falls back to `"square"` when absent. */
      kind?: string;
      /** Distance-per-cell scale; falls back to `{ perCell: 5, unit: "ft" }` when absent. */
      distance?: {
        /** Distance-per-cell scale numerator. */
        perCell: number;
        /** Distance unit label (e.g. `"ft"`). */
        unit: string;
      };
    };
  } | undefined)?.grid;
  const size = grid?.size ?? 100;
  const { perCell, unit } = grid?.distance ?? { perCell: 5, unit: "ft" };
  return { id: scene.id, size, kind: grid?.kind ?? "square", perCell, unit };
}

/** Format a whole-cell distance as the measure tool's shared distance label:
 * `${round(cells * perCell)} ${unit}`. Both the routed budget label (`requestRoute`) and the
 * plain-measure fallback (`onPointerMove`'s non-route branch) call this, so a distance is
 * expressed identically regardless of which branch measured it — the divergence this replaces
 * had the fallback printing a bare cell count (`"5"`) while the route branch printed the scaled,
 * unit-suffixed form (`"25 ft"`) for the same underlying distance. The function knows nothing
 * about arrest: only `requestRoute` has that information, so it appends the `⚠` marker itself to
 * this function's return value rather than this function taking a caller-specific flag.
 * @param cells The whole or fractional cell count to label.
 * @param scene The perCell/unit scale to label with.
 * @param scene.perCell Distance-per-cell scale used for the label.
 * @param scene.unit Distance unit label (e.g. `"ft"`) used for the label.
 * @returns The formatted label string, e.g. `"25 ft"`.
 * @example
 * ```
 * formatCellDistance(5, { perCell: 5, unit: "ft" }); // "25 ft"
 * ```
 */
function formatCellDistance(cells: number, scene: {
  /** Distance-per-cell scale used for the label. */
  perCell: number;
  /** Distance unit label (e.g. `"ft"`) used for the label. */
  unit: string;
}): string {
  return `${Math.round(cells * scene.perCell)} ${scene.unit}`;
}

/** The footprint radius a tokenless route preview is measured with. The server honors the wire
 * `footprint_radius` only when the request names no token, and a request that names no token also
 * names no actor to size a mover from — so this sub-cell value is all a hypothetical preview has,
 * and it matches the radius the server itself falls back to for an unsized token. Every route the
 * user actually walks names its token and is measured with the server's own resolved footprint
 * instead. */
const HYPOTHETICAL_PREVIEW_FOOTPRINT_CELLS = 0.4;

/** The server's resolved footprints, or an empty lookup on a host that supplies none.
 * @param ctx The tool context; reads `ctx.footprints`.
 * @returns The current lookup.
 * @example
 * ```
 * declare const ctx: ToolContext;
 * const unit = footprintsOf(ctx).unit("scene-1");
 * ```
 */
function footprintsOf(ctx: ToolContext): FootprintLookup {
  return ctx.footprints?.() ?? EMPTY_FOOTPRINTS;
}

/** Route color for the A* preview polyline (blue-teal, distinct from walls and selection). */
const ROUTE_COLOR = 0x3399ff;
/** Route color for a Warn-enforcement preview whose cost exceeds the mover's remaining
 * movement budget (amber, distinct from the plain route color). The polyline itself is
 * unchanged under Hard enforcement — the server already truncated it — so this color applies
 * to the Warn overage case only. */
const ROUTE_WARN_COLOR = 0xffa500;

/** Maximum milliseconds between two pointer-downs to count as a double-click. */
const DOUBLE_CLICK_MS = 350;
/** Maximum scene-coord distance between two pointer-downs to count as a double-click
 * (generous: post-snap, a double-click lands on the same cell center). */
const COMMIT_RADIUS = 12;
/** Leading-edge debounce window for route-preview pathfind requests: the first move in a
 * burst fires immediately, then a move arriving within the window is suppressed — but NOT
 * "at most one request per window": `schedulePendingRouteFire`/`firePendingRoute` add one
 * deferred TRAILING fire once the window closes, whenever a move was suppressed near its end
 * (so a hover-only stop, with no further `onPointerMove`, doesn't freeze the preview on a stale
 * goal). This does NOT mirror `DRAG_THROTTLE_MS`'s shape — that constant is pure leading-edge
 * with no trailing fire at all (the drag's final position is flushed on release instead).
 * Arming the leading edge only on an actual fire — never re-armed per event — is what keeps
 * this from starving under continuous pointer movement. */
const ROUTE_PREVIEW_DEBOUNCE_MS = 100;

/** Owns the active-tool + selected-asset UI state and routes activation to the engine
 * via the scene bridge. */
export class ToolController {
  /** The currently activated tool: `"select"` at construction for every role, or `null` when back
   * to the plain camera (`toggle`'s re-select-clears rule). */
  active = $state<ToolId | null>("select");
  /** The currently-active CONTRIBUTED tool's id (a `SceneToolMeta.id`, from any module's
   * `SCENE_TOOL_CONTRACT` registration), or `null`. Deliberately a PARALLEL field to `active`
   * rather than widening `ToolId` to `string | null` — every existing `active === "..."` branch
   * elsewhere in this module and in `ToolRail.svelte` stays exhaustively typed against the
   * closed built-in set; a contributed tool is a genuinely different activation path (no
   * built-in mode controls of its own). Mutually exclusive with `active`: `toggle` and
   * `toggleContributed` each clear the other. */
  activeContributedId = $state<string | null>(null);
  /** The grid edit mode's draft cell size, map offset and map scale; `null` while the mode is off
   * (or no scene is viewed). The canvas draws it live; nothing is written until `keepGrid`. */
  gridDraft = $state<GridDraft | null>(null);
  /** Whether the on-screen grid steps take the large step (the touch stand-in for Shift). */
  gridCoarse = $state(false);
  /** The state of the Detect button: `"busy"` while a picture is being read, `"none"` after a run that
   * found no grid, `"idle"` otherwise. */
  gridDetect = $state<"idle" | "busy" | "none">("idle");
  /** Counts Detect runs and mode exits; a run whose number is no longer current drops its result. */
  #detectRun = 0;
  /** The scene the grid edit draft belongs to, or `null` while the mode is off. */
  #gridSceneId: string | null = null;
  /** The scene values the draft started from, kept in stored form for the Update's pre-image. */
  #gridStored: GridStored | null = null;
  /** The background picture's pixel size, read when the mode starts; `null` while the lookup is
   * pending, failed, found no size, or the scene has no background. `keepGrid` leaves the bounds
   * alone then. */
  #gridPicture: GridPicture | null = null;
  /** The token art the place tool stamps; chosen in the asset picker. */
  selectedAsset = $state<string | null>(null);
  /** Draw-tool shape mode + stroke color. */
  drawMode = $state<DrawMode>("freehand");
  /** Draw-tool stroke color (hex string, parsed via `parseColor`). */
  strokeColor = $state("#e0e0e0");
  /** Template-tool shape mode + color. */
  templateMode = $state<TemplateMode>("circle");
  /** Template-tool fill/stroke color (hex string, parsed via `parseColor`). */
  templateColor = $state("#3388ff");
  /** Template-tool authored cone full aperture, degrees; meaningful only for `templateMode ===
   * "cone"`. `null` persists an absent `shape.angle` (the render layer's own default cone). */
  templateAngle = $state<number | null>(null);
  /** Template-tool authored second dimension (a line's thickness, or a rect's second edge
   * alongside `size`), scene units; meaningful only for `templateMode === "line" | "rect"`.
   * `null` persists an absent `shape.width` (zero-width line / forced-square rect). */
  templateWidth = $state<number | null>(null);
  /** Region-tool shape mode + behavior/cost/secrecy config. */
  regionShapeMode = $state<RegionShapeMode>("rect");
  /** Region-tool authored behavior, applied to the next region the tool persists. */
  regionBehavior = $state<RegionBehaviorMode>("terrain");
  /** Region-tool authored terrain cost multiplier; clamped to `>= 1` at persist time. */
  regionCost = $state<number>(2);
  /** Region-tool authored per-movement-tag cost overrides, staged as add/remove rows exactly
   * like `regionTriggers`. Each `cost` is clamped to `>= 1` at persist time by
   * `regionCostByTagRecord`, mirroring `regionCost`'s own clamp; meaningful only for
   * `regionBehavior === "terrain"` (an authored row on any other behavior persists as an
   * inert, unread `cost_by_tag` entry, same posture as `regionCost` itself). */
  regionCostByTag = $state<RegionCostByTagRow[]>([]);
  /** Region-tool authored secrecy flag; `true` sets `gm_only` visibility on the persisted doc
   * via `setRegionVisibility`. */
  regionSecret = $state<boolean>(false);
  /** Region-tool authored ambient-light mode; meaningful only when `regionBehavior ===
   * "ambient_light"` (`regionAmbientOverride`'s own gate — the behavior-conditional-field
   * precedent `regionCost`/`"terrain"` already sets). */
  regionAmbientMode = $state<AmbientLightMode>("darken");
  /** Region-tool authored ambient-light level: an absolute illumination for `"override"`
   * (`[0, 1]`) or a non-negative delta for `"darken"`/`"brighten"` — the exact range
   * `RegionEngine::validate` enforces server-side. */
  regionAmbientLevel = $state<number>(0.5);
  /** Region-tool authored flag: the next region's boundary blocks sight (`RegionOcclusion.sight`). */
  regionOccludesSight = $state<boolean>(false);
  /** Region-tool authored flag: the next region's boundary blocks light (`RegionOcclusion.light`). */
  regionOccludesLight = $state<boolean>(false);
  /** Region-tool authored flag: the next region's boundary blocks sound (`RegionOcclusion.sound`). */
  regionOccludesSound = $state<boolean>(false);
  /** The non-token scene entity currently open for editing (a light, wall, region, drawing or
   * template picked with the select or light tool), or `null`. Cleared on every tool switch
   * (`toggle`) and on a GM's empty-canvas click with the select tool; `ToolRail` renders the
   * matching editor while it is set. One shared selection source for every entity kind, so the
   * editor can never disagree with the canvas about which entity is being edited. */
  editingEntity = $state<{
    /** Which kind of scene entity is being edited. */
    kind: "light" | "wall" | "region" | "drawing" | "template";
    /** The edited document's id. */
    id: string;
  } | null>(null);

  /** Region-tool authored triggers, deep-copied onto the next region the tool persists (an
   * empty list persists a plain movement-only region). Editing a row in the rail must never
   * mutate an already-persisted doc, which is why `makeRegionTool` clones at persist time. */
  regionTriggers = $state<RegionTrigger[]>([]);
  /** The staged parts of an in-progress COMPOUND region (the ToolRail part-list gesture):
   * each entry is one dragged shape plus its `hole` flag, held here — NOT in any document —
   * until `commitRegionParts` folds the whole list into ONE region doc (`RegionGeometry`'s
   * compound wire form). Empty in the default single-shape flow (a plain drag persists
   * immediately and never touches this list). */
  regionParts = $state<CompoundShapePart[]>([]);
  /** Whether the region tool is in the compound part-staging gesture (armed via the rail's
   * `region-part-add` button). While true, a drag with the region tool STAGES a part into
   * `regionParts` instead of persisting a region; while false, a drag persists a legacy
   * singular-shape region immediately (the default flow). Cleared by
   * `commitRegionParts`, by removing the last staged part, and by the tool's `onDeactivate`. */
  regionCompound = $state<boolean>(false);
  /** The scene the staged `regionParts` were dragged in (their coordinates are meaningful
   * only there). A stage in a different scene restarts the list; a commit against a
   * different scene refuses — a part list can never silently land in the wrong scene. */
  #regionPartsScene: string | null = null;
  /** The `regionTriggers` row index currently awaiting a stage click to capture a `Teleport`
   * trigger's target x/y, or `null` when no pick is in progress. `ToolRail` reads this to show
   * the in-progress "click on stage" prompt on the row's pick button. */
  pickingPortalRow = $state<number | null>(null);
  /** Original viewed scene, stashed while a portal-target pick temporarily switches it. */
  #pickOriginalScene: string | null = null;
  /** The `RegionTrigger` OBJECT (not its array index) a pick in progress targets — the stable
   * identity `endPickPortalTarget` resolves back to a CURRENT row by, so removing or
   * reordering `regionTriggers` mid-pick cannot redirect the write onto an unrelated trigger
   * that happens to sit at the same index. `null` exactly when `pickingPortalRow` is `null`. */
  #pickingTrigger: RegionTrigger | null = null;
  /** The `portal_choice` option index the pick in progress targets, or `null` when it targets a
   * `teleport` trigger's own target. Read by `ToolRail`'s editor to show the in-progress prompt
   * on the matching option's pick button. Set and cleared together with `pickingPortalRow`. */
  pickingPortalOption = $state<number | null>(null);
  /** The option OBJECT a `portal_choice` pick targets, the same stable-identity rule as
   * `#pickingTrigger`: `endPickPortalTarget` writes only while the trigger still holds it. */
  #pickingOption: PortalOption | null = null;
  /** One `SceneTool` instance per `ToolId`, built once in the constructor. */
  readonly #tools: Record<ToolId, SceneTool>;

  /** Builds each tool factory once, closing over `ctx` (and `this` for the factories that read
   * shared controller state: `selectedAsset`, draw/template mode, region shape/behavior/cost).
   * @param ctx The tool context every factory closes over.
   * @example
   * ```
   * declare const ctx: ToolContext;
   * const controller = new ToolController(ctx);
   * ```
   */
  constructor(private readonly ctx: ToolContext) {
    this.#tools = {
      select: makeSelectMoveTool(ctx, this),
      place: makePlaceTool(ctx, this),
      draw: makeDrawTool(ctx, this),
      template: makeTemplateTool(ctx, this),
      measure: makeMeasureTool(ctx),
      ping: makePingTool(ctx),
      wall: makeWallTool(ctx, this),
      region: makeRegionTool(ctx, this),
      light: makeLightTool(ctx, this),
      levels: makeLevelsTool(),
      grid: makeGridTool(() => this.#clearGridEdit()),
    };
    // `active` starts at "select", so the engine is handed the same tool.
    ctx.scene.setActiveTool(this.#tools.select);
  }

  /** Toggle a tool: re-selecting the active one clears it (back to camera).
   * Fires `onDeactivate` on the outgoing tool (if any) so tools with live
   * overlays can tear down before the new tool activates (mid-gesture-clear invariant).
   * @param id The tool to activate (or clear, when it is already the active one).
   * @example
   * ```
   * declare const controller: ToolController;
   * controller.toggle("wall");
   * ```
   */
  toggle(id: ToolId): void {
    // Deactivate the outgoing tool before updating `active` so it can still read state.
    if (this.active) this.#tools[this.active].onDeactivate?.();
    this.activeContributedId = null;
    this.editingEntity = null; // an edit selection never survives a tool switch
    this.active = this.active === id ? null : id;
    this.ctx.scene.setActiveTool(this.active ? this.#tools[this.active] : null);
    if (this.active === "grid") this.#beginGridEdit();
  }

  /** Starts the grid edit mode on the viewed scene: the draft begins at the stored cell size,
   * map offset and map scale and draws live. Does nothing when no scene is viewed.
   * @example
   * ```
   * // private method; not part of the public API
   * this.#beginGridEdit();
   * ```
   */
  #beginGridEdit(): void {
    const vsid = this.ctx.viewedSceneId?.() ?? resolveViewedScene(this.ctx.documents);
    const scene = vsid ? this.ctx.documents.get(vsid) : undefined;
    if (!scene) return;
    const engine = scene.engine as SceneEngine;
    this.#gridSceneId = scene.id;
    this.#gridStored = {
      size: engine.grid?.size ?? 100,
      kind: engine.grid?.kind,
      bounds: engine.bounds,
      backgroundOffset: engine.backgroundOffset,
      backgroundScale: engine.backgroundScale,
    };
    this.gridDraft = gridDraftFrom(this.#gridStored);
    this.ctx.scene.previewGrid(this.gridDraft);
    if (engine.background) void this.#loadGridPicture(scene.id, engine.background);
  }

  /** Reads the background picture's pixel size from the asset list into `#gridPicture`. A failed
   * lookup, an asset without a size, or a mode that ended or moved to another scene meanwhile
   * leaves it `null`.
   * @param sceneId The scene the mode started on.
   * @param assetId The scene's background asset id.
   * @example
   * ```
   * // private method; not part of the public API
   * void this.#loadGridPicture("scene-1", "asset-1");
   * ```
   */
  async #loadGridPicture(sceneId: string, assetId: string): Promise<void> {
    const asset = await listAssets(this.ctx.world).then((all) => all.find((a) => a.id === assetId), () => undefined);
    if (this.#gridSceneId !== sceneId || !asset?.width || !asset.height) return;
    this.#gridPicture = { width: asset.width, height: asset.height };
  }

  /** Ends the grid edit mode's draft and its live preview, restoring the stored scene values on
   * the canvas. The grid tool's deactivation runs it, so every way out of the mode ends here.
   * @example
   * ```
   * // private method; not part of the public API
   * this.#clearGridEdit();
   * ```
   */
  #clearGridEdit(): void {
    this.gridDraft = null;
    this.gridCoarse = false;
    this.gridDetect = "idle";
    this.#detectRun++;
    this.#gridSceneId = null;
    this.#gridStored = null;
    this.#gridPicture = null;
    this.ctx.scene.previewGrid(null);
  }

  /** Takes one step in the grid edit mode and redraws the draft. Does nothing outside the mode.
   * @param key Which step to take.
   * @param big `true` for the larger step (Shift held, or the Coarse toggle on).
   * @example
   * ```
   * declare const controller: ToolController;
   * controller.stepGrid("right", false);
   * ```
   */
  stepGrid(key: GridEditKey, big: boolean): void {
    if (!this.gridDraft) return;
    this.gridDraft = applyGridKey(this.gridDraft, key, big);
    this.ctx.scene.previewGrid(this.gridDraft);
  }

  /** Looks for a printed grid on the scene's background picture and, when both axes agree, sets the
   * draft's cell size to it. The draft only changes, so the canvas shows the new grid and the user
   * decides with Keep or Cancel; with no grid found the draft is untouched and `gridDetect` reads
   * `"none"`. The picture is shown at its own pixel size times the draft scale, so the cell size in
   * scene units is the detected spacing times that scale. Does nothing outside the mode.
   * @returns Resolves once the run has finished.
   * @example
   * ```
   * declare const controller: ToolController;
   * await controller.detectGrid();
   * ```
   */
  async detectGrid(): Promise<void> {
    if (!this.gridDraft || this.#gridSceneId === null) return;
    const background = (this.ctx.documents.get(this.#gridSceneId)?.engine as SceneEngine | undefined)?.background;
    const run = ++this.#detectRun;
    this.gridDetect = "busy";
    const picture = background ? await loadGrayscale(this.ctx.assets.url(background)) : null;
    if (run !== this.#detectRun || !this.gridDraft) return;
    const period = picture ? detectGridPeriod(picture) : null;
    if (period === null) {
      this.gridDetect = "none";
      return;
    }
    this.gridDetect = "idle";
    this.gridDraft = { ...this.gridDraft, size: Math.max(GRID_SIZE_MIN, Math.round(period * this.gridDraft.scale * 100) / 100) };
    this.ctx.scene.previewGrid(this.gridDraft);
  }

  /** Keeps the grid edit draft: one Update carrying only the changed fields (none when nothing
   * changed), then leaves the mode. Does nothing outside the mode.
   * @example
   * ```
   * declare const controller: ToolController;
   * controller.keepGrid();
   * ```
   */
  keepGrid(): void {
    if (!this.gridDraft || !this.#gridStored || this.#gridSceneId === null) return;
    const changes = gridDraftChanges(this.#gridStored, this.gridDraft, this.#gridPicture);
    if (changes.length > 0) this.ctx.dispatchIntent([buildUpdate(this.#gridSceneId, changes)]);
    this.toggle("grid");
  }

  /** Cancels the grid edit draft: nothing is written, the stored values are drawn again, and the
   * mode ends. Does nothing outside the mode.
   * @example
   * ```
   * declare const controller: ToolController;
   * controller.cancelGrid();
   * ```
   */
  cancelGrid(): void {
    if (this.active === "grid") this.toggle("grid");
  }

  /** Turn on the tool named `id`, the way `toggle` does, except that a request for the tool that
   * is already active leaves it active. Refuses an id that names no tool and a tool the caller's
   * role may not use.
   * @param id A tool id, as a module outside this one sends it.
   * @returns `true` when the tool is active afterwards; `false` when the request was refused.
   * @example
   * ```
   * declare const controller: ToolController;
   * controller.requestTool("wall");
   * ```
   */
  requestTool(id: string): boolean {
    if (!Object.hasOwn(this.#tools, id)) return false;
    const toolId = id as ToolId;
    if (!toolAllowed(toolId, this.ctx.role)) return false;
    if (this.active === toolId) return true;
    this.toggle(toolId);
    return true;
  }

  /** Deactivates the active tool and returns the canvas to camera pan/zoom. The rail calls it
   * when it unmounts, so a tool's live state (the shared ruler's keepalive timer included) ends
   * with the rail rather than outliving the world session. A no-op when no tool is active.
   * @example
   * ```
   * declare const controller: ToolController;
   * controller.release();
   * ```
   */
  release(): void {
    if (this.active) this.toggle(this.active);
  }

  /** Turns a template into a region: dispatches ONE batch (create the region, delete the
   * template) and opens the new region in the rail's region editor so the GM can add behavior
   * and triggers. A template whose shape has no region equivalent (a zero-width line) is
   * refused and nothing is dispatched. The server re-checks create and delete permission.
   * @param template The `template` document to convert.
   * @returns `null` when the batch was dispatched, else the refusal reason.
   * @example
   * ```
   * declare const controller: ToolController;
   * declare const template: WireDocument;
   * controller.convertTemplateToRegion(template); // null once dispatched
   * ```
   */
  convertTemplateToRegion(template: WireDocument): TemplateRegionRefusal | null {
    const batch = buildRegionFromTemplate(this.ctx.world, template);
    if (!batch.ok) return batch.reason;
    this.ctx.dispatchIntent(batch.ops);
    this.editingEntity = { kind: "region", id: batch.region.id };
    return null;
  }

  /** Begin capturing one stage click as `regionTriggers[row]`'s teleport target x/y. Switches
   * the viewed scene to the trigger's currently-authored target scene (or stays put if none is
   * set yet) and overrides the active tool's pointer handling with a one-shot picker.
   *
   * A pick already in progress is cleanly CANCELLED first (`endPickPortalTarget(null)` —
   * restores the GM's original scene, writes nothing) before this one begins: without this
   * guard, starting a second pick while `pickingPortalRow !== null` would overwrite
   * `#pickOriginalScene` with the FIRST pick's already-roamed-to destination scene rather than
   * the true original, stranding the GM's view on an intermediate scene with no way back
   * through this feature.
   * @param row Index into `regionTriggers` of the `teleport` or `portal_choice` trigger being
   * edited.
   * @param option For a `portal_choice` trigger, the index of the option whose target is picked;
   * omitted for a `teleport` trigger.
   * @example
   * ```
   * declare const controller: ToolController;
   * controller.beginPickPortalTarget(0);
   * controller.beginPickPortalTarget(1, 2);
   * ```
   */
  beginPickPortalTarget(row: number, option?: number): void {
    const trig = this.regionTriggers[row];
    if (!trig) return;
    let target: PortalTarget;
    let picked: PortalOption | null = null;
    if (trig.effect.type === "teleport" && option === undefined) {
      target = trig.effect.target;
    } else if (trig.effect.type === "portal_choice" && option !== undefined) {
      picked = trig.effect.options[option] ?? null;
      if (!picked) return;
      target = picked.target;
    } else {
      return;
    }
    if (this.pickingPortalRow !== null) this.endPickPortalTarget(null);
    this.#pickOriginalScene = this.ctx.viewedSceneId?.() ?? null;
    const targetScene = target.scene;
    if (targetScene && targetScene !== this.#pickOriginalScene) {
      this.ctx.setGmViewedScene?.(targetScene);
    }
    this.pickingPortalRow = row;
    this.pickingPortalOption = picked ? option! : null;
    this.#pickingTrigger = trig;
    this.#pickingOption = picked;
    this.ctx.scene.setActiveTool({
      onPointerDown: (p: Point) => {
        this.endPickPortalTarget(p);
        return true;
      },
      onPointerMove: () => {},
      onPointerUp: () => {},
    });
  }

  /** End a portal-target pick: write the captured point (if any) into the target row, restore
   * the original viewed scene and the tool that was active when the pick began. The target row
   * is resolved by the CAPTURED TRIGGER OBJECT's current index (`#pickingTrigger`), never the
   * row index captured at pick-start — a trigger row removed or reordered while a pick is in
   * progress makes the write a no-op (the scene restore still happens) rather than silently
   * landing on whatever trigger now occupies that index.
   * @param pos The captured stage point, or `null` to cancel without writing.
   * @example
   * ```
   * declare const controller: ToolController;
   * controller.endPickPortalTarget({ x: 10, y: 20 });
   * ```
   */
  endPickPortalTarget(pos: Point | null): void {
    const pickedTrig = this.#pickingTrigger;
    const pickedOption = this.#pickingOption;
    this.pickingPortalRow = null;
    this.pickingPortalOption = null;
    this.#pickingTrigger = null;
    this.#pickingOption = null;
    if (pickedTrig && pos && this.regionTriggers.includes(pickedTrig)) {
      if (pickedTrig.effect.type === "teleport" && !pickedOption) {
        pickedTrig.effect.target.x = pos.x;
        pickedTrig.effect.target.y = pos.y;
      } else if (pickedTrig.effect.type === "portal_choice" && pickedOption && pickedTrig.effect.options.includes(pickedOption)) {
        pickedOption.target.x = pos.x;
        pickedOption.target.y = pos.y;
      }
    }
    if (this.#pickOriginalScene !== null) {
      this.ctx.setGmViewedScene?.(this.#pickOriginalScene);
      this.#pickOriginalScene = null;
    }
    this.ctx.scene.setActiveTool(this.active ? this.#tools[this.active] : null);
  }

  /** Stage one dragged shape as the next part of the in-progress compound region, marking it
   * additive (`hole: false` — the row's own checkbox flips it in the rail). A stage whose
   * scene differs from the list's existing parts RESTARTS the list in the new scene: the
   * staged coordinates are scene-space, so parts from two scenes can never mix in one
   * document. No-op shape validation here — the drag that produced the shape already ran the
   * mode's own extent/point-count guards (`makeRegionTool`).
   * @param shape The dragged shape's wire form (`{kind, points}`).
   * @param sceneId The active scene the drag happened in.
   * @example
   * ```
   * declare const controller: ToolController;
   * controller.stageRegionPart({ kind: "rect", points: [0, 0, 100, 100] }, "s1");
   * ```
   */
  stageRegionPart(shape: RegionShape, sceneId: string): void {
    if (this.#regionPartsScene !== null && this.#regionPartsScene !== sceneId) {
      this.regionParts = [];
    }
    this.#regionPartsScene = sceneId;
    this.regionParts.push({ shape, hole: false });
  }

  /** Remove one staged part row and refresh the staged preview overlay to match. Removing
   * the LAST part leaves the compound gesture entirely via `discardRegionParts` (an empty
   * list is not a flow — the next drag is a plain single-shape region again).
   * @param i Index into `regionParts` to splice out.
   * @example
   * ```
   * declare const controller: ToolController;
   * controller.stageRegionPart({ kind: "rect", points: [0, 0, 100, 100] }, "s1");
   * controller.removeRegionPartAt(0);
   * ```
   */
  removeRegionPartAt(i: number): void {
    this.regionParts.splice(i, 1);
    if (this.regionParts.length === 0) {
      this.discardRegionParts();
    } else {
      this.ctx.scene.previewOverlay(stagedPartPreviews(this));
    }
  }

  /** Flip one staged part between additive and hole, and repaint the staged preview so the
   * overlay shows the part's new fill. A no-op for an index no part occupies.
   * @param i Index into `regionParts`.
   * @param hole `true` to subtract the part from the region, `false` to add it.
   * @example
   * ```
   * declare const controller: ToolController;
   * controller.stageRegionPart({ kind: "rect", points: [0, 0, 100, 100] }, "s1");
   * controller.setRegionPartHole(0, true);
   * ```
   */
  setRegionPartHole(i: number, hole: boolean): void {
    const part = this.regionParts[i];
    if (!part) return;
    part.hole = hole;
    this.ctx.scene.previewOverlay(stagedPartPreviews(this));
  }

  /** Discard the staged part list and leave the compound gesture (the tool's `onDeactivate`
   * path and the remove-the-last-part path both funnel here, so "an empty list is not a
   * compound flow" holds everywhere). Also clears the stage overlay the staged preview
   * painted.
   * @example
   * ```
   * declare const controller: ToolController;
   * controller.discardRegionParts();
   * ```
   */
  discardRegionParts(): void {
    this.regionParts = [];
    this.regionCompound = false;
    this.#regionPartsScene = null;
    this.ctx.scene.clearOverlay();
  }

  /** Persist the staged part list as ONE compound region doc (`RegionGeometry`'s compound
   * wire form — an array of `{shape, hole}` parts) into the active scene, then leave the
   * compound gesture. No-op when nothing is staged or no scene is active; refuses (with a
   * toast) when the active scene changed since the parts were dragged, discarding the list
   * rather than writing scene-A coordinates into scene B. Behavior/cost/secrecy/triggers/
   * elevation read the same controller fields the single-shape flow persists, so a compound
   * region is configured exactly like a plain one.
   * @example
   * ```
   * declare const controller: ToolController;
   * controller.stageRegionPart({ kind: "rect", points: [0, 0, 100, 100] }, "s1");
   * controller.commitRegionParts();
   * ```
   */
  commitRegionParts(): void {
    const scene = activeScene(this.ctx);
    if (!scene || this.regionParts.length === 0) return;
    if (this.#regionPartsScene !== null && this.#regionPartsScene !== scene.id) {
      this.ctx.notify?.(this.ctx.t("tools.regionPartsDiscarded"));
      this.discardRegionParts();
      return;
    }
    const engine: RegionEngine = {
      // Deep copy (`$state.snapshot`, the `regionTriggers` precedent): the rail's list is
      // cleared right after, and a reactive proxy must never reach the persisted doc.
      shape: $state.snapshot(this.regionParts),
      behavior: this.regionBehavior,
      cost: clampRegionCost(this.regionCost),
      cost_by_tag: regionCostByTagRecord(this),
      enabled: true,
      triggers: $state.snapshot(this.regionTriggers),
      elevation: this.ctx.viewedLevelBand?.() ?? null,
      ambient_override: regionAmbientOverride(this),
      occludes: regionOcclusion(this),
      anchor: null,
    };
    const doc = buildRegionDoc(this.ctx.world, scene.id, engine);
    if (this.regionSecret) setRegionVisibility(doc, true);
    this.ctx.dispatchIntent([{ op: "create", doc }]);
    this.discardRegionParts();
  }

  /** Attach the region `regionId` to a carrier token, change its anchor flags, or detach it
   * (`next` null), without moving it on the canvas: `reanchorRegion` re-expresses the stored
   * shape (offsets from the carrier's centre when anchored, absolute scene units when not) and
   * ONE update writes `/engine/anchor` and `/engine/shape` together, each against its raw stored
   * value. Refuses with a toast in two cases: the chosen carrier does not resolve (it is not a
   * token on the region's scene), so there is no centre to offset from; or the region is dormant
   * (its current carrier does not resolve) and `next` is `null`, so there is no absolute shape
   * to keep. A dormant region attached to a resolving carrier is accepted and keeps its stored
   * offsets.
   * @param regionId The region document's id.
   * @param next The new anchor, or `null` to detach.
   * @returns `true` when an update was dispatched.
   * @example
   * ```
   * declare const controller: ToolController;
   * controller.setRegionAnchor("region-1", { token: "token-1", include_carrier: false, follow_rotation: false });
   * ```
   */
  setRegionAnchor(regionId: string, next: RegionAnchor | null): boolean {
    const doc = this.ctx.documents.get(regionId);
    const eng = doc?.engine as RegionEngine | undefined;
    if (!doc || doc.doc_type !== "region" || !eng) return false;
    const writes = reanchorRegion(doc, this.ctx.documents, next);
    if (!writes) {
      this.ctx.notify?.(this.ctx.t("tools.regionAnchorUnresolved"));
      return false;
    }
    this.ctx.dispatchIntent([
      buildUpdate(doc.id, [
        { path: "/engine/anchor", old: eng.anchor ?? null, value: writes.anchor },
        { path: "/engine/shape", old: eng.shape, value: writes.shape },
      ]),
    ]);
    return true;
  }

  /** Toggle a contributed scene tool: re-selecting the active one clears it (back to camera),
   * exactly like `toggle`'s built-in re-select-clears rule. Installs a minimal `SceneTool`
   * whose `onPointerDown` forwards the click's scene point to `meta.onSceneClick` and claims
   * the gesture (returns `true`, the `makePingTool` precedent) — a contributed tool has no
   * drag/preview behavior of its own; `SceneToolMeta` carries only a click handler.
   * @param meta The contributed tool's metadata.
   * @example
   * ```
   * declare const controller: ToolController;
   * declare const meta: SceneToolMeta;
   * controller.toggleContributed(meta);
   * ```
   */
  toggleContributed(meta: SceneToolMeta): void {
    if (this.active) {
      this.#tools[this.active].onDeactivate?.();
      this.active = null;
    }
    this.editingEntity = null;
    if (this.activeContributedId === meta.id) {
      this.activeContributedId = null;
      this.ctx.scene.setActiveTool(null);
      return;
    }
    this.activeContributedId = meta.id;
    this.ctx.scene.setActiveTool({
      onPointerDown(p: Point): boolean {
        meta.onSceneClick(p.x, p.y);
        return true;
      },
      onPointerMove(): void {},
      onPointerUp(): void {},
    });
  }
}

/** Click stamps a token at the snapped cell of the active scene. A selected actor takes
 * precedence (instanced if its `prototype` is set, else linked); otherwise the selected raw
 * asset is stamped. No scene, or neither an actor nor an asset selected → unhandled (camera
 * pans). A placed linked actor deselects itself by default (see the inline comment below) so
 * repeated clicks don't stamp duplicate live-views of the same actor; an instanced actor always
 * stays selected, since placing several is the expected use.
 * @param ctx The tool context; reads actor/asset selection, dispatches the create intent.
 * @param controller Supplies `selectedAsset`, the raw-asset stamp fallback.
 * @returns A `SceneTool` implementing only `onPointerDown` (placement is a single click).
 * @example
 * ```
 * declare const ctx: ToolContext;
 * declare const controller: ToolController;
 * const tool = makePlaceTool(ctx, controller);
 * ```
 */
export function makePlaceTool(ctx: ToolContext, controller: ToolController): SceneTool {
  return {
    onPointerDown(p: Point): boolean {
      const scene = activeScene(ctx);
      if (!scene) return false;
      const c = ctx.scene.snap(p);
      const actorId = ctx.actorSelection?.selectedId ?? null;
      if (actorId) {
        const actor = ctx.documents.get(actorId);
        if (!actor) return false;
        const mode = (actor.engine as {
          /** Whether this actor is a reusable prototype; when true, a placed token instances
           * (embeds a frozen copy) rather than links (shares the live document). */
          prototype?: boolean;
        } | undefined)?.prototype ? "instance" : "link";
        const actorToken = buildTokenFromActor(ctx.world, scene.id, actor, mode, c, footprintsOf(ctx).unit(scene.id));
        // buildTokenFromActor stamps `elevation: null` unconditionally (no override param on
        // that shared @shadowcat/core builder); patch it post-construction, mirroring the
        // authored-asset placement path just below.
        (actorToken.engine as TokenEngine).elevation = ctx.viewedLevelBottom?.() ?? null;
        ctx.dispatchIntent([{ op: "create", doc: actorToken }]);
        // A unique (linked) actor places once by default: clear the selection so repeated
        // clicks don't stamp duplicate live-views. The user can opt to keep it selected
        // (keepAfterPlace). Instanced actors always stay selected for placing many.
        if (mode === "link" && !ctx.actorSelection?.keepAfterPlace) ctx.actorSelection?.select(null);
        return true;
      }
      const asset = controller.selectedAsset;
      if (!asset) return false;
      // The scene's server-resolved unit footprint — a single hex's own bounding box on a hex
      // scene. A raw (actorless) token has no actor for the server to size it from, so this
      // authored extent is the one it keeps.
      const unit = footprintsOf(ctx).unit(scene.id);
      ctx.dispatchIntent([
        {
          op: "create",
          doc: buildTokenDoc(ctx.world, scene.id, { x: c.x, y: c.y, w: unit?.w ?? 0, h: unit?.h ?? 0, rotation: 0, visual: { kind: "image", asset }, actor_id: null, overrides: null, face: null, elevation: ctx.viewedLevelBottom?.() ?? null, lock_rotation: false, identity_hidden: false }),
        },
      ]);
      return true;
    },
    onPointerMove(): void {},
    onPointerUp(): void {},
  };
}

/** A draw gesture has visible extent: a freehand path of ≥2 points, or a two-corner
 * shape whose corners are ≥1 unit apart. A pure click has none — persisting it would
 * write an invisible junk drawing to the scene + event log.
 * @param mode The active draw mode; only `"freehand"` consults `freehand`.
 * @param a The drag start point (raw pointer scene coords; the sole caller, `makeDrawTool`,
 * never snaps).
 * @param b The current/drag-end point (raw pointer scene coords; the sole caller,
 * `makeDrawTool`, never snaps).
 * @param freehand The accumulated freehand path, as a flat `[x0,y0,x1,y1,...]` array.
 * @returns `true` when the gesture has visible extent and should persist.
 * @example
 * ```
 * declare const anchor: Point;
 * declare const b: Point;
 * const shouldPersist = hasExtent("rect", anchor, b, []);
 * ```
 */
function hasExtent(mode: DrawMode, a: Point, b: Point, freehand: number[]): boolean {
  if (mode === "freehand") return freehand.length >= 4;
  return Math.hypot(b.x - a.x, b.y - a.y) >= 1;
}

/** Drag to draw a wall segment (snapped endpoints); release persists a `wall` doc
 * (`blocksSight`+`blocksMove`+`blocksLight`, all three). The server's collision check reads the
 * same `seg`. The tool rail hides this tool from non-GMs (`ToolRail`'s `visibleTools`
 * filter) — that is a UI-only visibility gate, not a permission this factory itself checks or
 * enforces. A click (a gesture with no extent) on an existing wall of the scene's viewed level,
 * plain or door, picks it into `controller.editingEntity` for the rail's wall editor, and a click
 * that hits no wall clears that selection; the tool draws every wall
 * (`revealsWalls`), so this picks walls the scene hides from players without changing the scene's
 * setting or sending anything. A drag, even one that starts on a wall, draws a new wall. No active
 * scene → unhandled.
 * @param ctx The tool context; reads the active scene and its walls, snaps points, dispatches the create.
 * @param controller Receives the picked wall (`editingEntity`).
 * @returns A `SceneTool` implementing the drag-to-draw gesture.
 * @example
 * ```
 * declare const ctx: ToolContext;
 * declare const controller: ToolController;
 * const tool = makeWallTool(ctx, controller);
 * ```
 */
export function makeWallTool(ctx: ToolContext, controller: ToolController): SceneTool {
  let anchor: Point | null = null;
  return {
    revealsWalls: true,
    onPointerDown(p: Point): boolean {
      if (!activeScene(ctx)) return false;
      anchor = ctx.scene.snap(p);
      return true;
    },
    onPointerMove(p: Point): void {
      if (!anchor) return;
      const b = ctx.scene.snap(p);
      ctx.scene.previewOverlay([{ points: [anchor.x, anchor.y, b.x, b.y], closed: false, stroke: { color: WALL_COLOR, width: 4 }, fill: null }]);
    },
    onPointerUp(p: Point): void {
      if (!anchor) return;
      const scene = activeScene(ctx);
      const b = ctx.scene.snap(p);
      if (scene && Math.hypot(b.x - anchor.x, b.y - anchor.y) < 1) {
        // Only the viewed level's walls are drawn (the wall layer scopes by `bandContains` at the
        // level's `bottom`), so only those are pickable; a click that hits none clears the selection.
        const level = ctx.viewedLevelBand?.() ?? null;
        const walls = ctx.documents
          .query("wall")
          .filter((w) => w.parent_id === scene.id && (level === null || bandContains((w.engine as WallEngine | undefined)?.elevation ?? null, level.bottom)));
        const hit = topWallAt(walls, p);
        controller.editingEntity = hit ? { kind: "wall", id: hit } : null;
      } else if (scene) {
        ctx.dispatchIntent([
          {
            op: "create",
            doc: buildSceneEntityDoc(ctx.world, scene.id, "wall", {
              seg: { x1: anchor.x, y1: anchor.y, x2: b.x, y2: b.y },
              blocksSight: true,
              blocksMove: true,
              blocksLight: true,
              elevation: ctx.viewedLevelBand?.() ?? null,
            }),
          },
        ]);
      }
      ctx.scene.clearOverlay();
      anchor = null;
    },
  };
}

/** The emission payload a freshly placed light is stamped with — the shared authoring default
 * (`DEFAULT_LIGHT_EMISSION`), spread-copied per placement (the constant is frozen). */
const NEW_LIGHT_EMISSION: LightEmission = { ...DEFAULT_LIGHT_EMISSION };

/** Overlay ring stroke for a light's reach preview (amber, distinct from walls/selection). */
const LIGHT_RING_COLOR = 0xe0b040;

/** Draw the selected/dragged light's reach rings into the tool overlay: one ring at the bright
 * radius, one at the dim radius, both in the emission's own geometry. Radii are authored in
 * CELLS; the ring is drawn at the scene's indexing scale (`activeScene`'s `size`) — a cosmetic
 * editing aid only (on hex the authoritative reach is the server's world-units conversion). A
 * zero/non-finite radius ring is skipped.
 * @param ctx The tool context (overlay + active scene).
 * @param pos The light's position in scene coords.
 * @param em The emission whose radii to ring.
 * @example
 * ```
 * declare const ctx: ToolContext;
 * declare const em: LightEmission;
 * drawLightRings(ctx, { x: 50, y: 50 }, em);
 * ```
 */
function drawLightRings(ctx: ToolContext, pos: Point, em: LightEmission): void {
  const scene = activeScene(ctx);
  const cell = scene?.size ?? 100;
  const rings: number[][] = [];
  for (const cells of [em.brightRadius, em.dimRadius]) {
    if (Number.isFinite(cells) && cells > 0) rings.push(circlePoints(pos.x, pos.y, cells * cell));
  }
  ctx.scene.previewOverlay(
    rings.map((points) => ({ points, closed: true, stroke: { color: LIGHT_RING_COLOR, width: 2 }, fill: null })),
  );
}

/** Click to place a light at the snapped point (stamped with `NEW_LIGHT_EMISSION`); click an
 * existing light's marker to select it for editing (`ToolController.editingEntity`, which the
 * rail editor reads); drag a selected light to reposition it (an `/engine/x,y` update on
 * release, with the RAW stored position as the OCC pre-image). The reach rings preview via the
 * tool overlay while a light is selected or dragged, and redraw on every store change while a
 * light is selected, so a radius edited in the rail editor moves the rings. The tool rail hides this tool from non-GMs
 * (`ToolRail`'s `visibleTools` filter) — a UI-only visibility gate, not a permission this
 * factory itself checks or enforces. No active scene → unhandled.
 * @param ctx The tool context; reads the active scene, snaps points, dispatches the intents.
 * @param controller Receives the editing selection (`editingEntity`).
 * @returns A `SceneTool` implementing the place/select/drag gesture.
 * @example
 * ```
 * declare const ctx: ToolContext;
 * declare const controller: ToolController;
 * const tool = makeLightTool(ctx, controller);
 * ```
 */
export function makeLightTool(ctx: ToolContext, controller: ToolController): SceneTool {
  /** The light being repositioned (its marker was the pointer-down target), or `null`. */
  let dragId: string | null = null;
  /** The dragged light's RAW stored position at grab time — the OCC pre-image for the update. */
  let dragOrigin: Point = { x: 0, y: 0 };
  /** Whether the pointer moved since the down (a pure click selects without repositioning). */
  let moved = false;
  /** Stops the store subscription that keeps the rings in step with the selected light, or
   * `null` while none runs. */
  let stopFollowing: (() => void) | null = null;

  /** Starts redrawing the selected light's rings on each store change, so an edit made outside
   * the canvas (the rail editor's radius fields) shows in the rings. Idempotent. A drag in
   * progress draws its own rings at the pointer, so the redraw yields to it.
   * @example
   * ```
   * // private helper; called when a light is selected or placed
   * declare function followSelectedLight(): void;
   * followSelectedLight();
   * ```
   */
  const followSelectedLight = (): void => {
    if (stopFollowing) return;
    stopFollowing = ctx.documents.subscribe(() => {
      const editing = controller.editingEntity;
      if (dragId || editing?.kind !== "light") return;
      const cur = readLight(editing.id);
      if (cur) drawLightRings(ctx, cur.pos, cur.em);
    });
  };

  /** The light document's position and emission, read RAW from the store, or `null` when the
   * document is gone or malformed.
   * @param id The light document id.
   * @returns The raw stored position + emission, or `null`.
   * @example
   * ```
   * // private helper; read by the drag gesture + ring overlay
   * declare function readLight(id: string): { pos: Point; em: LightEmission } | null;
   * declare const id: string;
   * readLight(id); // { pos, em } | null
   * ```
   */
  const readLight = (id: string): {
    /** The raw stored position, scene coords. */
    pos: Point;
    /** The raw stored emission payload. */
    em: LightEmission;
  } | null => {
    const eng = ctx.documents.get(id)?.engine as LightEngine | undefined;
    if (!eng || !Number.isFinite(eng.x) || !Number.isFinite(eng.y)) return null;
    return { pos: { x: eng.x, y: eng.y }, em: eng.emission };
  };

  return {
    onPointerDown(p: Point): boolean {
      const scene = activeScene(ctx);
      if (!scene) return false;
      const lights = ctx.documents.query("light").filter((d) => d.parent_id === scene.id);
      const hit = topLightAt(lights, p);
      if (hit) {
        const cur = readLight(hit);
        if (!cur) return false;
        controller.editingEntity = { kind: "light", id: hit };
        dragId = hit;
        dragOrigin = cur.pos;
        moved = false;
        drawLightRings(ctx, cur.pos, cur.em);
        followSelectedLight();
        return true;
      }
      const at = ctx.scene.snap(p);
      const doc = buildLightDoc(ctx.world, scene.id, { x: at.x, y: at.y, elevation: ctx.viewedLevelBottom?.() ?? null, emission: { ...NEW_LIGHT_EMISSION } });
      ctx.dispatchIntent([{ op: "create", doc }]);
      // Placing selects the new light so the rail editor targets it immediately (a second
      // click would place ANOTHER light, not select this one).
      controller.editingEntity = { kind: "light", id: doc.id };
      drawLightRings(ctx, at, NEW_LIGHT_EMISSION);
      followSelectedLight();
      return true;
    },
    onPointerMove(p: Point): void {
      if (!dragId) return;
      moved = true;
      const cur = readLight(dragId);
      if (cur) drawLightRings(ctx, ctx.scene.snap(p), cur.em);
    },
    onPointerUp(p: Point): void {
      if (!dragId) return;
      if (moved) {
        const target = ctx.scene.snap(p);
        // A sub-pixel-jitter "drag" that snaps back to the origin writes nothing.
        if (target.x !== dragOrigin.x || target.y !== dragOrigin.y) {
          ctx.dispatchIntent([
            buildUpdate(dragId, [
              { path: "/engine/x", old: dragOrigin.x, value: target.x },
              { path: "/engine/y", old: dragOrigin.y, value: target.y },
            ]),
          ]);
        }
        const cur = readLight(dragId);
        if (cur) drawLightRings(ctx, target, cur.em);
      }
      dragId = null;
      moved = false;
    },
    onDeactivate(): void {
      stopFollowing?.();
      stopFollowing = null;
      dragId = null;
      moved = false;
      ctx.scene.clearOverlay();
    },
  };
}

/** Region preview stroke color (distinct from walls/measure route). Actual persisted fill/stroke
 * is behavior-tinted by the render layer (`regionShapeSpec`); this is just the drag preview. */
const REGION_PREVIEW_COLOR = 0xd0a030;

/** Author a vector-shaped region: rect/circle drag two opposite corners; polygon is a freehand
 * drag whose traced path becomes the closed boundary (mirrors `makeDrawTool`'s freehand capture).
 * In the default flow, release persists a single-shape `region` doc immediately (the
 * `RegionGeometry` singular wire form) with the controller's configured behavior/cost/secrecy.
 * The COMPOUND flow is the ToolRail part-list gesture: while `controller.regionCompound` is
 * armed, each drag STAGES one part into `controller.regionParts` (no document yet — the
 * region does not exist until `ToolController.commitRegionParts` folds the whole list into
 * ONE compound `region` doc). Create-only for shape/behavior/cost/secrecy/triggers (no edit
 * UI for those — a GM re-authors by delete+recreate, or toggles `enabled` server-side); the
 * ELEVATION band is editable after placement, like walls/lights: the select tool picks a
 * region into `ToolController.editingEntity` and the rail's region editor writes
 * `/engine/elevation`. The tool rail hides this tool from non-GMs (`ToolRail`'s
 * `visibleTools` filter) — a UI-only visibility gate, not a permission this factory itself
 * checks or enforces.
 * @param ctx The tool context; reads the active scene, snaps points, dispatches the create.
 * @param controller Supplies the configured `regionShapeMode`/`regionBehavior`/`regionCost`/
 * `regionSecret`/`regionTriggers` and the compound-flow `regionCompound`/`regionParts`.
 * @returns A `SceneTool` implementing the drag-to-author gesture.
 * @example
 * ```
 * declare const ctx: ToolContext;
 * declare const controller: ToolController;
 * const tool = makeRegionTool(ctx, controller);
 * ```
 */
export function makeRegionTool(ctx: ToolContext, controller: ToolController): SceneTool {
  let anchor: Point | null = null;
  let freehand: number[] = [];

  return {
    onPointerDown(p: Point): boolean {
      if (!activeScene(ctx)) return false;
      anchor = ctx.scene.snap(p);
      freehand = [anchor.x, anchor.y];
      return true;
    },
    onPointerMove(p: Point): void {
      if (!anchor) return;
      const b = ctx.scene.snap(p);
      if (controller.regionShapeMode === "polygon") freehand.push(b.x, b.y);
      const { points, closed } = regionShapePath(controller.regionShapeMode, anchor, b, freehand);
      ctx.scene.previewOverlay([
        // The already-staged parts stay visible behind the in-progress drag, so a compound
        // author sees the accumulated coverage while drawing the next part.
        ...stagedPartPreviews(controller),
        { points, closed, stroke: { color: REGION_PREVIEW_COLOR, width: 2 }, fill: null },
      ]);
    },
    onPointerUp(p: Point): void {
      if (!anchor) return;
      const scene = activeScene(ctx);
      const b = ctx.scene.snap(p);
      const mode = controller.regionShapeMode;
      const hasExtentForRegion =
        mode === "polygon" ? freehand.length >= 6 : Math.hypot(b.x - anchor.x, b.y - anchor.y) >= 1;
      if (scene && hasExtentForRegion) {
        const shapePoints = regionShapeGeometry(mode, anchor, b, freehand);
        if (controller.regionCompound) {
          // The compound gesture: stage the part, persist nothing — the region document is
          // created only by `commitRegionParts`, carrying the whole list.
          controller.stageRegionPart({ kind: mode, points: shapePoints }, scene.id);
          ctx.scene.previewOverlay(stagedPartPreviews(controller));
        } else {
          const engine: RegionEngine = {
            shape: { kind: mode, points: shapePoints },
            behavior: controller.regionBehavior,
            cost: clampRegionCost(controller.regionCost),
            cost_by_tag: regionCostByTagRecord(controller),
            enabled: true,
            // Deep copy: the rail's list stays editable for the NEXT region, and a later
            // row edit must never mutate the doc this persist already handed out.
            // `$state.snapshot`, not `structuredClone`: the reactive proxy a `$state`
            // array wraps its contents in is not cloneable.
            triggers: $state.snapshot(controller.regionTriggers),
            elevation: ctx.viewedLevelBand?.() ?? null,
            ambient_override: regionAmbientOverride(controller),
            occludes: regionOcclusion(controller),
            anchor: null,
          };
          const doc = buildRegionDoc(ctx.world, scene.id, engine);
          if (controller.regionSecret) setRegionVisibility(doc, true);
          ctx.dispatchIntent([{ op: "create", doc }]);
          ctx.scene.clearOverlay();
        }
      } else if (!controller.regionCompound || controller.regionParts.length === 0) {
        ctx.scene.clearOverlay();
      }
      anchor = null;
      freehand = [];
    },
    onDeactivate(): void {
      // Mid-gesture-clear: drop the in-progress drag's state, and discard any staged
      // compound list — an armed-but-uncommitted list must never silently change what the
      // NEXT plain drag does after a tool swap.
      anchor = null;
      freehand = [];
      if (controller.regionCompound || controller.regionParts.length > 0) {
        controller.discardRegionParts();
      }
      ctx.scene.clearOverlay();
    },
  };
}

/** Preview shapes for the parts already staged in a compound gesture: additive parts get a
 * light fill of the region preview color, hole parts render stroke-only (a cut reads as an
 * outline with no fill). Tessellated through the ONE outline rule (`regionShapeOutline`)
 * the render layer draws from.
 * @param controller The tool controller holding the staged part list.
 * @returns One preview shape per staged part whose outline tessellates (a part that fails to outline is skipped), in list order.
 * @example
 * ```
 * // module-private helper; not exported from @shadowcat/module-scene-tools
 * declare const controller: ToolController;
 * const previews = stagedPartPreviews(controller);
 * ```
 */
function stagedPartPreviews(controller: ToolController): Omit<ShapeNodeSpec, "layer">[] {
  const out: Omit<ShapeNodeSpec, "layer">[] = [];
  for (const part of controller.regionParts) {
    const points = regionShapeOutline(part.shape);
    if (!points) continue;
    out.push({
      points,
      closed: true,
      stroke: { color: REGION_PREVIEW_COLOR, width: 2 },
      fill: part.hole ? null : { color: REGION_PREVIEW_COLOR, alpha: 0.2 },
    });
  }
  return out;
}

/** Preview points for the in-progress region drag (closed for all three shape kinds — a region
 * is always an area, unlike walls/lines). For `"circle"` this is a tessellated polygon ring
 * (`circlePoints`), suitable for an overlay stroke — NOT the same shape as
 * `regionShapeGeometry`'s persisted `[cx, cy, r]` triple for the same mode; the two functions
 * are not interchangeable.
 * @param mode The region shape kind being authored.
 * @param a The drag anchor (scene coords, post-snap).
 * @param b The current drag point (scene coords, post-snap).
 * @param freehand The accumulated polygon path (consulted only for `"polygon"`).
 * @returns The preview polyline plus whether it should render closed.
 * @example
 * ```
 * declare const anchor: Point;
 * declare const b: Point;
 * const { points, closed } = regionShapePath("circle", anchor, b, []);
 * ```
 */
function regionShapePath(mode: RegionShapeMode, a: Point, b: Point, freehand: number[]): {
  /** The flat overlay polyline for the in-progress drag preview. */
  points: number[];
  /** Whether the overlay should render as a closed ring (always `true` here — a region is
   * always an area). */
  closed: boolean;
} {
  switch (mode) {
    case "rect":
      return { points: rectPoints(a.x, a.y, b.x, b.y), closed: true };
    case "circle":
      return { points: circlePoints(a.x, a.y, Math.hypot(b.x - a.x, b.y - a.y)), closed: true };
    case "polygon":
      return { points: freehand, closed: true };
  }
}

/** The persisted `engine.shape.points` layout for `mode`: rect=[x0,y0,x1,y1], circle=[cx,cy,r],
 * polygon=[x0,y0,x1,y1,...] — matches `parse_region_shape`'s own dispatch on point count
 * (`"rect"` requires exactly 4 points, `"circle"`
 * exactly 3, `"polygon"` an even count ≥6). For `"circle"` this is the raw `[cx, cy, r]` triple,
 * NOT `regionShapePath`'s tessellated preview ring — the two are deliberately different shapes
 * for the same mode and are not interchangeable.
 * @param mode The region shape kind being authored.
 * @param a The drag anchor (scene coords, post-snap).
 * @param b The current drag point (scene coords, post-snap).
 * @param freehand The accumulated polygon path (consulted only for `"polygon"`).
 * @returns The flat points array to persist as `engine.shape.points`.
 * @example
 * ```
 * declare const anchor: Point;
 * declare const b: Point;
 * const points = regionShapeGeometry("rect", anchor, b, []);
 * ```
 */
function regionShapeGeometry(mode: RegionShapeMode, a: Point, b: Point, freehand: number[]): number[] {
  switch (mode) {
    case "rect":
      return [a.x, a.y, b.x, b.y];
    case "circle":
      return [a.x, a.y, Math.hypot(b.x - a.x, b.y - a.y)];
    case "polygon":
      return freehand;
  }
}

/** The `RegionEngine.ambient_override` body for the region the tool is about to persist:
 * `null` unless `regionBehavior === "ambient_light"` (the `ambient_override.is_some() implies
 * behavior == "ambient_light"` pairing `RegionEngine::validate` enforces server-side — this
 * function is what keeps the client from ever authoring the mismatched combination), otherwise
 * the controller's configured mode/level. Shared by both region-persist call sites
 * (`makeRegionTool.onPointerUp`, `ToolController.commitRegionParts`) so the pairing can never
 * drift between the single-shape and compound authoring flows.
 * @param controller Supplies the configured `regionBehavior`/`regionAmbientMode`/`regionAmbientLevel`.
 * @returns The ambient-light edit to persist, or `null` when the region is not `"ambient_light"`.
 * @example
 * ```
 * declare const controller: ToolController;
 * const override = regionAmbientOverride(controller);
 * ```
 */
function regionAmbientOverride(controller: ToolController): AmbientLightOverride | null {
  if (controller.regionBehavior !== "ambient_light") return null;
  const mode = controller.regionAmbientMode;
  return { mode, level: clampAmbientLevel(mode, controller.regionAmbientLevel) };
}

/** The `RegionEngine.occludes` body for the region the tool is about to persist: `null` when no
 * sense is ticked (`RegionEngine::validate` rejects an all-false block, so "ticks nothing" must
 * persist as absent), otherwise the three flags. Shared by both region-persist call sites
 * (`makeRegionTool.onPointerUp`, `ToolController.commitRegionParts`).
 * @param controller Supplies the configured `regionOccludesSight`/`regionOccludesLight`/`regionOccludesSound`.
 * @returns The occlusion flags to persist, or `null` when none is ticked.
 * @example
 * ```
 * declare const controller: ToolController;
 * const occludes = regionOcclusion(controller);
 * ```
 */
function regionOcclusion(controller: ToolController): RegionOcclusion | null {
  const { regionOccludesSight: sight, regionOccludesLight: light, regionOccludesSound: sound } = controller;
  return sight || light || sound ? { sight, light, sound } : null;
}

/** Clamps an authored region-cost value to the server's own read-side floor
 * (`region_eng.cost.max(1.0)`, and the identical clamp `cost_by_tag`'s values get): `>= 1`,
 * with a non-finite value (`NaN` — what a cleared `<input type="number">` binds as) floored to
 * `1` rather than propagated. The Rust `max` method already floors `NaN` this way (it returns
 * whichever operand is not `NaN`); `Math.max` does not, so an unclamped `NaN` would serialize
 * to JSON `null` and fail the whole region `Create` at ingress — a `BTreeMap<String, f64>`/`f64`
 * type mismatch — with no feedback to the author. Shared by every authored region-cost site:
 * the flat `regionCost` (both region-persist call sites) and `regionCostByTagRecord`.
 * @param value An authored cost value — a number input's live `bind:value`, possibly `NaN`.
 * @returns The clamped cost: always finite and `>= 1`.
 * @example
 * ```
 * clampRegionCost(NaN); // 1
 * ```
 */
function clampRegionCost(value: number): number {
  return Number.isFinite(value) ? Math.max(1, value) : 1;
}

/** The `RegionEngine.cost_by_tag` body for the region the tool is about to persist: the
 * staged `regionCostByTag` rows folded into a plain record, each `cost` clamped by
 * `clampRegionCost` exactly like `regionCost` (the identical clamp/validation site the server
 * itself applies read-side — never a second, independently authored bound). A blank tag is
 * dropped rather than persisted as an empty-string key. Shared by both region-persist call
 * sites (`makeRegionTool.onPointerUp`, `ToolController.commitRegionParts`) so the two
 * authoring flows can never drift on how a row list becomes a record.
 * @param controller Supplies the configured `regionCostByTag` rows.
 * @returns The per-tag cost overrides to persist (empty when no row is staged).
 * @example
 * ```
 * declare const controller: ToolController;
 * const costByTag = regionCostByTagRecord(controller);
 * ```
 */
function regionCostByTagRecord(controller: ToolController): Record<string, number> {
  const out: Record<string, number> = {};
  for (const row of controller.regionCostByTag) {
    const tag = row.tag.trim();
    if (tag === "") continue;
    out[tag] = clampRegionCost(row.cost);
  }
  return out;
}

/** Click to ping a location: broadcasts a transient marker. The server relays it back to
 * all members (incl. us), so the local ring arrives via the ping listener like any other —
 * this is why there is no separate local-render path here.
 * @param ctx The tool context; only `sendPing` is used.
 * @returns A `SceneTool` implementing the click-to-ping gesture.
 * @example
 * ```
 * declare const ctx: ToolContext;
 * const tool = makePingTool(ctx);
 * ```
 */
export function makePingTool(ctx: ToolContext): SceneTool {
  return {
    onPointerDown(p: Point): boolean {
      ctx.sendPing(p.x, p.y);
      return true;
    },
    onPointerMove(): void {},
    onPointerUp(): void {},
  };
}

/** The grid tool: it has no canvas gesture (its controls live in the options panel and its keys in
 * the module's keybindings), so every pointer event falls through to the camera. Leaving the tool
 * ends the edit draft.
 * @param onDeactivate Ends the draft and its live preview.
 * @returns A `SceneTool` whose pointer handlers claim nothing.
 * @example
 * ```
 * const tool = makeGridTool(() => {});
 * ```
 */
export function makeGridTool(onDeactivate: () => void): SceneTool {
  return {
    onPointerDown(): boolean {
      return false;
    },
    onPointerMove(): void {},
    onPointerUp(): void {},
    onDeactivate,
  };
}

/** The levels tool: it has no canvas gesture (its editor lives in the options panel), so every
 * pointer event falls through to the camera.
 * @returns A `SceneTool` whose pointer handlers claim nothing.
 * @example
 * ```
 * const tool = makeLevelsTool();
 * ```
 */
export function makeLevelsTool(): SceneTool {
  return {
    onPointerDown(): boolean {
      return false;
    },
    onPointerMove(): void {},
    onPointerUp(): void {},
  };
}

/** Drag to measure: a client-local segment + whole-cell distance label. Never persists a
 * document. Its preview is an overlay on the dragging client; only while `ctx.shareRuler` is on
 * does the tool also broadcast the previewed route to the other members (`RulerSharer`), ending
 * that broadcast whenever the local preview ends.
 *
 * Route mode (`inRouteMode`) requires:
 *   1. `ctx.tokenSelection` has exactly ONE token id, AND
 *   2. `ctx.pathfind` is defined (i.e. the host provides the seam).
 * An active scene is NOT part of `inRouteMode`'s own predicate — it is a third condition
 * checked separately by each pointer handler, and the three handlers do not treat its
 * absence uniformly: `onPointerDown` falls back to the plain anchor-point measure when no
 * scene is active; `onPointerMove` silently no-ops (no route request, no fallback measure);
 * `onPointerUp` doesn't check for a scene at all, and calls `clearRoute()` while in route mode
 * UNLESS a commit is in flight (`activeCommit`), in which case it returns without touching
 * `clearRoute` — the in-flight commit owns its own teardown via `finish()`, and calling
 * `clearRoute()` here would tear the route down under it. When route mode and an
 * active scene both hold, `onPointerDown` snaps a
 * waypoint onto the list, each `onPointerMove` issues an A* pathfind request
 * (`requestRoute`) from the selected token's center through any accumulated waypoints to
 * the provisional goal, and on resolve `previewOverlay` renders the routed polyline while
 * `drawMeasure` shows the movement budget (cost × perCell + unit). `onPointerUp` / tool
 * deactivation clears all overlays (mid-gesture-clear invariant).
 *
 * With 0 or >1 tokens selected, or no `ctx.pathfind`: falls back to the original
 * anchor→point gridDistance measure so plain measurement is always available.
 * @param ctx The tool context; reads token selection/pathfind/moveRequest, snaps points,
 * dispatches pathfind/moveRequest calls.
 * @returns A `SceneTool` implementing the drag-to-measure gesture (plain or routed).
 * @example
 * ```
 * declare const ctx: ToolContext;
 * const tool = makeMeasureTool(ctx);
 * ```
 */
export function makeMeasureTool(ctx: ToolContext): SceneTool {
  // Plain-measure state.
  let anchor: Point | null = null;

  // Route-mode state.
  // `waypoints` accumulates user-clicked intermediate goals (snapped); the start
  // is always derived live from the selected token's position.
  let waypoints: [number, number][] = [];
  // The path returned by the most-recently-resolved preview pathfind. Reused by
  // commitRoute to avoid a second pathfind round-trip when the route is already known.
  let lastPreviewedPath: [number, number][] | null = null;
  // Track the in-flight pathfind so we can ignore stale responses that arrive
  // after a newer request has been issued (last-write-wins coalescing).
  let pendingSeq = 0;
  // The commit the tool currently OWNS, or null. While set, pointer-down/move/up are suppressed
  // so a trailing pointer-up cannot clear the route mid-commit and a stray down cannot start a
  // second commit. INVARIANT: deactivation drops ownership (the overlay and route state belong
  // to whichever tool is active next) but never cancels the request itself — a commit is a
  // user decision already made, so its pathfind/`moveRequest` chain runs to completion detached.
  let activeCommit: object | null = null;

  // Clock in ms; need not be monotonic (injected in tests; defaults to Date.now).
  const now = ctx.now ?? ((): number => Date.now());
  // Timer scheduler backing the deferred route-preview fire (injected in tests alongside
  // `now`; defaults to the real setTimeout/clearTimeout). Keeping this behind the same
  // injection seam as `now` means a test that fakes the clock also controls the timer,
  // instead of arming a real background timer regardless of the faked `now`.
  const scheduleTimeout = ctx.scheduleTimeout ?? ((fn: () => void, ms: number): unknown => setTimeout(fn, ms));
  const clearScheduledTimeout = ctx.clearScheduledTimeout ?? ((handle: unknown): void => clearTimeout(handle as ReturnType<typeof setTimeout>));
  // Double-click detection state: timestamp and snapped position of the last pointer-down.
  let lastDownAt = -Infinity;
  let lastDownPt: Point = { x: 0, y: 0 };
  // Leading-edge debounce state for route-preview requests (reduces REQUEST volume only;
  // the pendingSeq staleness guard above is untouched and still governs stale RESPONSES).
  let lastRouteRequestAt = -Infinity;
  // Deferred-fire state: a move suppressed by the debounce window still needs to reach the
  // server once the cursor settles (no further onPointerMove ever arrives after a hover-only
  // stop). `pendingRouteGoal` holds the latest suppressed goal; `pendingRouteTimer` fires it
  // once the remaining cooldown elapses, unless a newer request already fired in the meantime.
  let pendingRouteGoal: Point | null = null;
  let pendingRouteTimer: unknown | null = null;
  // Shared-ruler broadcast of the previewed route. Off unless the user opted in
  // (`ctx.shareRuler`) AND the host supplies the send seam; every local-preview teardown ends
  // the broadcast (`clearRoute`, the plain-measure release, `onDeactivate`), and the sharer's own
  // timers end it when sharing is switched off or the viewed scene changes.
  const sharer = new RulerSharer({
    enabled: () => ctx.shareRuler?.enabled === true && ctx.sendRulerUpdate !== undefined,
    viewedScene: () => activeScene(ctx)?.id ?? null,
    send: (scene, points, active) => ctx.sendRulerUpdate?.(scene, points, active),
    now,
    schedule: scheduleTimeout,
    cancel: clearScheduledTimeout,
  });

  /** True when the measure tool's pointer handlers should attempt route mode: exactly one
   * token selected (`ctx.tokenSelection`) AND `ctx.pathfind` provided. Deliberately does NOT
   * check for an active scene — that is the active-scene condition the factory doc names above, enforced
   * per-handler instead (each handler resolves `activeScene(ctx)` itself and reacts
   * differently to its absence; see the factory doc).
   * @returns `true` when both conditions hold.
   * @example
   * ```
   * declare function inRouteMode(): boolean;
   * declare const waypoints: [number, number][];
   * declare const snapped: Point;
   * if (inRouteMode()) waypoints.push([snapped.x, snapped.y]);
   * ```
   */
  function inRouteMode(): boolean {
    return (
      ctx.pathfind !== undefined &&
      ctx.tokenSelection !== undefined &&
      ctx.tokenSelection.ids.size === 1
    );
  }

  /** Center of the single selected token, or `null` when zero or multiple tokens are
   * selected. When exactly one is selected but its document (or `engine.x`/`engine.y`) is
   * missing, this does NOT return `null` — it falls back to `[0, 0]` (scene origin), since
   * this function only gates on SELECTION COUNT, not document/field presence.
   * @returns The token center `[x, y]` in scene coords, or `null` when the selection isn't
   * exactly one token.
   * @example
   * ```
   * declare function tokenCenter(): [number, number] | null;
   * const start = tokenCenter();
   * ```
   */
  function tokenCenter(): [number, number] | null {
    const sel = ctx.tokenSelection;
    if (!sel || sel.ids.size !== 1) return null;
    const [id] = [...sel.ids];
    const eng = ctx.documents.get(id)?.engine as {
      /** Token center x in scene coords; absent ⇒ falls back to 0. */
      x?: number;
      /** Token center y in scene coords; absent ⇒ falls back to 0. */
      y?: number;
    } | undefined;
    return [eng?.x ?? 0, eng?.y ?? 0];
  }

  /** The single selected token's id, or `undefined` when zero or multiple are selected. Passed
   * as `pathfind`'s `token` so the server derives the AUTHORITATIVE footprint from that token
   * rather than honoring the `footprint_radius` argument passed to `ctx.pathfind` on the wire.
   * @returns The selected token id, or `undefined`.
   * @example
   * ```
   * declare function selectedTokenId(): string | undefined;
   * const token = selectedTokenId();
   * ```
   */
  function selectedTokenId(): string | undefined {
    const sel = ctx.tokenSelection;
    if (!sel || sel.ids.size !== 1) return undefined;
    const [id] = [...sel.ids];
    return id;
  }

  /** Issue a pathfind request for the current waypoints + provisional goal `goal`, from
   * `start`. Bumps `pendingSeq` and ignores the response once a newer request has since been
   * issued — last-write-wins coalescing of stale RESPONSES, a separate mechanism from the
   * leading-edge debounce above it (which only throttles REQUEST volume; see the
   * `pendingSeq`/`lastRouteRequestAt` field comments). The final element of `allWaypoints` IS
   * the goal, matching `SceneEcs::pathfind`'s `waypoints[last]`-is-destination contract.
   * @param scene The active scene.
   * @param scene.id The scene document id.
   * @param scene.perCell The distance-per-cell scale used for the budget label.
   * @param scene.unit The distance unit label (e.g. `"ft"`) used for the budget label.
   * @param start The route start, in scene coords (the selected token's center).
   * @param goal The provisional goal, in scene coords (post-snap).
   * @example
   * ```
   * declare function requestRoute(
   *   scene: { id: string; perCell: number; unit: string },
   *   start: [number, number],
   *   goal: Point,
   * ): void;
   * declare const scene: { id: string; perCell: number; unit: string };
   * declare const start: [number, number];
   * declare const goal: Point;
   * requestRoute(scene, start, goal);
   * ```
   */
  function requestRoute(scene: {
    /** The scene document id, passed as `Pathfind`'s scene. */
    id: string;
    /** Distance-per-cell scale used for the budget label. */
    perCell: number;
    /** Distance unit label (e.g. `"ft"`) used for the budget label. */
    unit: string;
  }, start: [number, number], goal: Point): void {
    if (!ctx.pathfind) return;
    const seq = ++pendingSeq;
    const fp = HYPOTHETICAL_PREVIEW_FOOTPRINT_CELLS;
    const allWaypoints: [number, number][] = [...waypoints, [goal.x, goal.y]];
    ctx.pathfind(scene.id, start, allWaypoints, fp, selectedTokenId()).then(
      (result) => {
        if (seq !== pendingSeq) return; // superseded by a newer move
        // Cache the resolved path for reuse by commitRoute (avoids a second pathfind).
        lastPreviewedPath = result.path;
        // Budget label: `formatCellDistance` rounds to whole distance units for display; the
        // server-side cost stays exact (diagonal rules like alternating/euclidean yield
        // fractional cells).
        const budgetLabel = formatCellDistance(result.cost, scene);
        const startPt: Point = { x: start[0], y: start[1] };
        const t = ctx.t;
        // Overage/stop suffix: only meaningful under an active combat's Warn/Hard movement
        // enforcement, and only when the reply carried a budget to compare the cost against
        // (no active combat, no combat.movement.enforcement === "none", or a budget-less reply
        // all leave `suffix` unset).
        const combatDoc = ctx.combat?.activeFor(scene.id);
        const enforcement = combatDoc ? (combatDoc.engine as CombatEngine).movement.enforcement : "none";
        let strokeColor = ROUTE_COLOR;
        let suffix: string | null = null;
        if (result.budgetCells != null && enforcement !== "none") {
          if (enforcement === "warn" && result.cost > result.budgetCells) {
            const overLabel = formatCellDistance(result.cost - result.budgetCells, scene);
            suffix = t("tools.overBudget", { over: overLabel });
            strokeColor = ROUTE_WARN_COLOR;
          } else if (enforcement === "hard" && result.truncated) {
            // Polyline unchanged: the server already cut the route at the budget.
            suffix = t("tools.budgetStop");
          }
        }
        const pts = result.path.flat();
        sharer.update(scene.id, result.path);
        ctx.scene.previewOverlay([{ points: pts, closed: false, stroke: { color: strokeColor, width: 3 }, fill: null }]);
        const withSuffix = suffix ? `${budgetLabel} · ${suffix}` : budgetLabel;
        // An arrested result means the server truncated the route at an arrest region; only this
        // branch knows that, so it appends the ⚠ marker itself — the shared formatter has no
        // arrest concept — signalling the previewed budget covers a shorter, non-final stop.
        const label = result.arrested ? `${withSuffix} ⚠` : withSuffix;
        ctx.scene.drawMeasure(startPt, goal, label);
      },
      () => {
        if (seq !== pendingSeq) return;
        lastPreviewedPath = null;
        // No route available: clear the overlay and show a "no route" label. Nothing is left to
        // share, so observers' copy of the previous route ends too.
        sharer.stop();
        ctx.scene.clearOverlay();
        const startPt: Point = { x: start[0], y: start[1] };
        ctx.scene.drawMeasure(startPt, goal, "—");
      },
    );
  }

  /** Cancel any pending deferred-fire timer and discard its goal. Must run whenever route
   * mode ends or a fresh request already supersedes it — a leaked timer firing after the
   * tool has moved on (teardown, tool swap, route clear) would be its own bug.
   * @example
   * ```
   * declare function clearPendingRouteTimer(): void;
   * clearPendingRouteTimer();
   * ```
   */
  function clearPendingRouteTimer(): void {
    if (pendingRouteTimer !== null) {
      clearScheduledTimeout(pendingRouteTimer);
      pendingRouteTimer = null;
    }
    pendingRouteGoal = null;
  }

  /** Fires once the debounce window elapses for a move that was suppressed. Re-checks
   * `activeCommit` (mirrors onPointerMove's guard: a preview request fired here would
   * otherwise draw over the in-flight commit's route) and re-resolves scene/start fresh
   * rather than trusting values captured at suppression time. This is the deferred TRAILING
   * fire that follows the leading-edge request `requestRoute` itself produces — see the
   * field comments on `lastRouteRequestAt`/`pendingRouteGoal`/`pendingRouteTimer` above for
   * why a hover-only stop (no further `onPointerMove`) needs one.
   * @example
   * ```
   * declare function firePendingRoute(): void;
   * firePendingRoute(); // fires the deferred route-preview request, if one is pending
   * ```
   */
  function firePendingRoute(): void {
    pendingRouteTimer = null;
    const goal = pendingRouteGoal;
    pendingRouteGoal = null;
    if (!goal || activeCommit !== null) return;
    const scene = activeScene(ctx);
    const start = tokenCenter();
    if (!scene || !start) return;
    lastRouteRequestAt = now();
    requestRoute(scene, start, goal);
  }

  /** (Re)schedule the deferred fire for the remaining cooldown time, cancelling any prior
   * pending timer first — only the LATEST suppressed goal must ever fire. Together with
   * `firePendingRoute`, this is what makes `ROUTE_PREVIEW_DEBOUNCE_MS` a leading-edge debounce
   * PLUS one deferred trailing fire per suppressed hover-stop, not a strict "at most one
   * request per window": a move suppressed near the end of a window still reaches the server
   * once the cooldown elapses, so a hover that stops moving doesn't leave the preview frozen
   * on a stale goal.
   * @param goal The suppressed goal to fire once the cooldown elapses.
   * @example
   * ```
   * declare function schedulePendingRouteFire(goal: Point): void;
   * declare const goal: Point;
   * schedulePendingRouteFire(goal);
   * ```
   */
  function schedulePendingRouteFire(goal: Point): void {
    if (pendingRouteTimer !== null) clearScheduledTimeout(pendingRouteTimer);
    pendingRouteGoal = goal;
    const remaining = Math.max(0, ROUTE_PREVIEW_DEBOUNCE_MS - (now() - lastRouteRequestAt));
    pendingRouteTimer = scheduleTimeout(firePendingRoute, remaining);
  }

  /** Clear all route-mode overlays and reset waypoints (mid-gesture-clear invariant).
   * Also invalidates any in-flight pathfind request (`pendingSeq++`) and resets the
   * leading-edge debounce clock (`lastRouteRequestAt = -Infinity`) so the next gesture's
   * first move always fires immediately rather than inheriting a stale cooldown.
   * @example
   * ```
   * declare function clearRoute(): void;
   * clearRoute();
   * ```
   */
  function clearRoute(): void {
    pendingSeq++; // invalidate any in-flight request
    clearPendingRouteTimer();
    sharer.stop();
    ctx.scene.clearOverlay();
    ctx.scene.clearMeasure();
    waypoints = [];
    lastPreviewedPath = null;
    lastRouteRequestAt = -Infinity; // next gesture's first move fires leading-edge
  }

  /** Commit a route from the selected token's center to `goal`: sends a `moveRequest` to the
   * server. Does NOT animate from that call's resolve value — animation is broadcast-driven
   * via `MoveStream`/`onMoveStream` for all scene viewers (see the `sendRequest` inline
   * comment below). The authoritative position instead arrives separately via the normal
   * store Event (token → stop). Sample-driven playback wins regardless of which of the two
   * arrives first, and this doc deliberately asserts no ordering between them: if
   * `animateSamples` registered first, `TokenAnimator.setTarget`'s `samplesAnim` guard
   * makes the Event a no-op; if the Event
   * landed first, the ease tween it started is deleted when `TokenAnimator.animateSamples` registers.
   * Either way the broadcast trajectory owns the token's motion.
   * On reject, clears the route overlay (no move).
   *
   * Reuses the last-previewed `PathResult.path` (`lastPreviewedPath`) when already computed
   * for this route, avoiding a redundant pathfind round-trip; when none is cached, issues one
   * pathfind then sends the moveRequest with its result.
   *
   * Ownership: `activeCommit` is set to a fresh token before any async work starts, which
   * suppresses the tool's pointer handlers until the commit settles (`finish()`, on resolve,
   * reject, an unusable pathfind result, or a rejected pathfind). INVARIANT: the pathfind and
   * `moveRequest` continuations never consult `pendingSeq` — that counter guards PREVIEW
   * responses only — so a tool swap (`onDeactivate`) cannot drop a commit the user already made.
   * Deactivation instead clears `activeCommit`, DETACHING the commit: the request still
   * executes, but `finish()` then leaves the overlay and route state alone because they belong
   * to whichever tool is active next (`ctx.scene.clearOverlay` is shared). A commit started
   * after a re-activation is a different token, so a detached commit's settle never releases
   * its suppression. A second commit for the same token while a detached one is still in flight
   * therefore sends a SECOND `move_request`; the server's per-token moving lock refuses whichever
   * arrives while the token is moving, and that refusal reaches the player through the host's
   * move-outcome consumer, exactly like any other rejected move. Failures before a request
   * exists are raised here through `ToolContext.notify`: a rejected pathfind
   * (`tools.moveNoRoute`) and a route that never leaves the start because the server truncated it
   * (`tools.moveBlocked`); a zero-displacement route that was not truncated is a legitimate no-op
   * (the token already stands on the goal) and stays silent. A rejected `moveRequest` is NOT
   * reported here: `WorldSession.moveRequest` publishes it to the single
   * `AppContext.onMoveOutcome` consumer, so a second notice from the tool would double it.
   * @param goal The commit target, in scene coords (post-snap).
   * @example
   * ```
   * declare function commitRoute(goal: Point): void;
   * declare const goal: Point;
   * commitRoute(goal);
   * ```
   */
  function commitRoute(goal: Point): void {
    if (!ctx.pathfind || !ctx.moveRequest || !ctx.tokenSelection || ctx.tokenSelection.ids.size !== 1) return;
    // Never branches on `movementModel`: the server move-execution path
    // (`execute_move`/`gate_walk`) is engine-agnostic, so committing a route proceeds
    // identically for grid-stepped and continuous scenes.
    if (ctx.movesFrozen?.()) {
      clearRoute();
      notifyMovesFrozen(ctx);
      return;
    }
    const scene = activeScene(ctx);
    const start = tokenCenter();
    if (!scene || !start) return;
    const tokenId = [...ctx.tokenSelection.ids][0];
    const fp = HYPOTHETICAL_PREVIEW_FOOTPRINT_CELLS;
    // Ownership is taken BEFORE any async work so the pointer handlers are already
    // suppressed when the double-click's trailing pointer-up arrives. `pendingSeq++` retires
    // any preview still in flight; the commit itself never reads it.
    const commit: object = {};
    activeCommit = commit;
    pendingSeq++;
    // Teardown shared by every settle path. Only the still-attached commit owns the overlay.
    const finish = (): void => {
      if (activeCommit !== commit) return;
      activeCommit = null;
      clearRoute();
    };

    // The commit's own identity is its gesture: every notice this commit raises, and the host's
    // move-rejection notice for its request, go through `noticeOncePerGesture` under it, so the
    // commit has ONE notice owner exactly as a drag does.
    const notify = (raise: () => void): void => {
      noticeOncePerGesture(commit, raise);
    };

    // Inner function: given a proposed path, send the moveRequest. `moveRequest` is narrowed to
    // non-undefined here; `commitRoute` gates on it above.
    const moveRequest = ctx.moveRequest;
    const sendRequest = (proposedPath: [number, number][]): void => {
      // Animation is broadcast-driven via onMoveStream for all scene viewers; the settle only
      // tears down the route overlay. A rejection is reported by the host's move-outcome consumer.
      try {
        moveRequest(scene.id, [{ tokenId, path: proposedPath }], commit).then(finish, finish);
      } catch {
        // A synchronous throw from the transport seam settles the commit like a rejection.
        notify(() => notifyMoveFailed(ctx));
        finish();
      }
    };

    // Reuse the last previewed path when available (avoids a redundant pathfind round-trip).
    // If none is cached, do one pathfind then send the moveRequest.
    if (lastPreviewedPath && lastPreviewedPath.length >= 2) {
      sendRequest(lastPreviewedPath);
    } else {
      ctx.pathfind(scene.id, start, [...waypoints, [goal.x, goal.y]], fp, selectedTokenId()).then(
        (result) => {
          if (result.path.length < 2) {
            notify(() => notifyEmptyRoute(ctx, result));
            finish();
            return;
          }
          sendRequest(result.path);
        },
        (reason) => {
          notify(() => notifyRouteFailure(ctx, reason));
          finish();
        },
      ).catch(() => {
        // A throw inside the resolve continuation (e.g. a throwing `notify`) is not covered by the
        // rejection handler of the same `then`; it must still release the commit.
        finish();
      });
    }
  }

  return {
    onPointerDown(p: Point): boolean {
      if (inRouteMode()) {
        // A commit is in flight: ignore further input until it settles. Prevents a
        // stray pointer-down from starting a second commit or adding a waypoint to its route.
        if (activeCommit !== null) return true;
        const scene = activeScene(ctx);
        if (scene) {
          const snapped = ctx.scene.snap(p);
          const t = now();
          const isDouble =
            t - lastDownAt < DOUBLE_CLICK_MS &&
            Math.hypot(snapped.x - lastDownPt.x, snapped.y - lastDownPt.y) < COMMIT_RADIUS;
          if (isDouble) {
            // Consume the gesture so the next down starts fresh.
            lastDownAt = -Infinity;
            commitRoute(snapped);
            return true;
          }
          // Record this down as a potential first half of a double-click, then push
          // the waypoint for the existing preview behavior.
          lastDownAt = t;
          lastDownPt = snapped;
          waypoints.push([snapped.x, snapped.y]);
          return true;
        }
      }
      // Fallback: plain anchor-point measure.
      anchor = p;
      return true;
    },
    onPointerMove(p: Point): void {
      if (inRouteMode()) {
        // Suppress preview requests during a commit: a preview response would redraw the overlay
        // over the route the commit owns.
        if (activeCommit !== null) return;
        const scene = activeScene(ctx);
        const start = tokenCenter();
        if (scene && start) {
          const goal = ctx.scene.snap(p);
          // Leading-edge debounce: the first move in a burst fires immediately; moves
          // arriving within the cooldown window are suppressed. Never re-arms on every
          // event — only a request that actually fires advances the clock — so this
          // cannot starve under continuous pointer movement. Whichever move happens to
          // be current once the window elapses always carries the freshest goal, since
          // `goal` is computed fresh from the triggering event, never queued.
          const t = now();
          if (t - lastRouteRequestAt >= ROUTE_PREVIEW_DEBOUNCE_MS) {
            lastRouteRequestAt = t;
            clearPendingRouteTimer(); // this fire supersedes any earlier suppressed goal
            requestRoute(scene, start, goal);
          } else {
            // Suppressed: still update the pending goal and (re)schedule a deferred fire
            // for when the cooldown elapses, so a hover-only stop (no further move event)
            // still eventually sends the latest position instead of freezing the preview.
            schedulePendingRouteFire(goal);
          }
        }
        return;
      }
      // Fallback: plain gridDistance measure, labelled through the SAME `formatCellDistance`
      // the route branch uses, so the two branches express an identical distance identically.
      // `activeScene`'s own `{ perCell: 5, unit: "ft" }` default covers the case where no scene
      // is viewed, matching `resolveSceneSettings`'s default exactly.
      if (!anchor) return;
      const cells = ctx.scene.gridDistance(anchor, p);
      const viewed = activeScene(ctx);
      const scene = viewed ?? { perCell: 5, unit: "ft" };
      if (viewed) sharer.update(viewed.id, [[anchor.x, anchor.y], [p.x, p.y]]);
      ctx.scene.drawMeasure(anchor, p, formatCellDistance(cells, scene));
    },
    onPointerUp(_p: Point): void {
      if (inRouteMode()) {
        // When a commit is in flight, the commit owns its own teardown via finish().
        // Do NOT call clearRoute() here — it would tear the route down under the commit.
        if (activeCommit !== null) return;
        // Release: clear overlays (mid-gesture-clear invariant). The actual move is
        // handled by the select-move tool / the server's `execute_move` gate — not here.
        clearRoute();
        return;
      }
      // Fallback: plain measure cleanup. A release with no plain anchor still ends a shown
      // ruler: route mode can lapse mid-drag (the token selection emptied), leaving route state
      // and a shared ruler that only `clearRoute` tears down.
      if (!anchor) {
        clearRoute();
        return;
      }
      sharer.stop();
      ctx.scene.clearMeasure();
      anchor = null;
    },
    onDeactivate(): void {
      // Tool-swap teardown: detach any in-flight commit (it keeps running; see `commitRoute`)
      // and clear all overlays, retiring in-flight previews through `clearRoute`'s `pendingSeq++`.
      activeCommit = null;
      clearRoute();
      // Also clear any in-progress plain-measure anchor.
      if (anchor) {
        ctx.scene.clearMeasure();
        anchor = null;
      }
    },
  };
}

/** Preview/persist points for a two-corner drag shape (or the freehand path): `"freehand"`
 * returns the accumulated path open (`closed: false`); `"line"` returns the two corners open;
 * `"rect"`/`"ellipse"` return a closed, axis-aligned bbox between the two corners
 * (`rectPoints`/`ellipsePoints`). Contrast `templatePath` below: its `"rect"` is a ROTATED
 * SQUARE centered on the anchor, not this axis-aligned two-corner bbox — same mode name,
 * different geometry per tool. Each tool is internally consistent across its OWN modes (this
 * one never mixes bbox and rotated-square); no design doc names the cross-tool split itself as
 * a decision, so treat it as consistent-by-construction rather than a documented tradeoff — it
 * mirrors the render layer's own `DrawingView.toSpec` vs `TemplateView.toSpec` split, not a bug.
 * @param mode The active draw mode; only `"freehand"` consults `freehand`.
 * @param a The drag start point (raw pointer scene coords; the sole caller, `makeDrawTool`,
 * never snaps).
 * @param b The current/drag-end point (raw pointer scene coords; the sole caller,
 * `makeDrawTool`, never snaps).
 * @param freehand The accumulated freehand path, as a flat `[x0,y0,x1,y1,...]` array.
 * @returns The preview/persist points plus whether the shape should render/persist closed.
 * @example
 * ```
 * declare const anchor: Point;
 * declare const b: Point;
 * const { points, closed } = shapePath("rect", anchor, b, []);
 * ```
 */
function shapePath(mode: DrawMode, a: Point, b: Point, freehand: number[]): {
  /** The preview/persist polyline for `mode`. */
  points: number[];
  /** Whether the shape should render/persist closed. */
  closed: boolean;
} {
  switch (mode) {
    case "freehand":
      return { points: freehand, closed: false };
    case "line":
      return { points: [a.x, a.y, b.x, b.y], closed: false };
    case "rect":
      return { points: rectPoints(a.x, a.y, b.x, b.y), closed: true };
    case "ellipse":
      return { points: ellipsePoints(a.x, a.y, b.x, b.y), closed: true };
  }
}

/** Drag to draw: freehand collects the path; rect/ellipse/line span two corners. Points are
 * used RAW (unsnapped) — unlike `makeWallTool`/`makeRegionTool`/`makeTemplateTool`/`makePlaceTool`,
 * this tool never calls `ctx.scene.snap`, so a drawing can land anywhere, not just grid-aligned.
 * A live preview overlays while dragging; release persists a `drawing` doc (optimistic) only
 * when `hasExtent` confirms the gesture has visible extent — a pure click is skipped so no
 * invisible drawing is written to the scene + event log. No active scene → unhandled (camera
 * pans).
 * @param ctx The tool context; reads the active scene, dispatches the create.
 * @param controller Supplies the configured `drawMode`/`strokeColor`.
 * @returns A `SceneTool` implementing the drag-to-draw gesture.
 * @example
 * ```
 * declare const ctx: ToolContext;
 * declare const controller: ToolController;
 * const tool = makeDrawTool(ctx, controller);
 * ```
 */
export function makeDrawTool(ctx: ToolContext, controller: ToolController): SceneTool {
  let anchor: Point | null = null;
  let freehand: number[] = [];

  return {
    onPointerDown(p: Point): boolean {
      if (!activeScene(ctx)) return false;
      anchor = p;
      freehand = [p.x, p.y];
      return true;
    },
    onPointerMove(p: Point): void {
      if (!anchor) return;
      if (controller.drawMode === "freehand") freehand.push(p.x, p.y);
      const { points, closed } = shapePath(controller.drawMode, anchor, p, freehand);
      ctx.scene.previewOverlay([{ points, closed, stroke: { color: parseColor(controller.strokeColor), width: 2 }, fill: null }]);
    },
    onPointerUp(p: Point): void {
      if (!anchor) return;
      const scene = activeScene(ctx);
      const mode = controller.drawMode;
      // A pure click has no extent — skip it so no invisible drawing is persisted.
      if (scene && hasExtent(mode, anchor, p, freehand)) {
        const points = mode === "freehand" ? freehand : [anchor.x, anchor.y, p.x, p.y];
        ctx.dispatchIntent([
          {
            op: "create",
            doc: buildSceneEntityDoc(ctx.world, scene.id, "drawing", {
              shape: { kind: mode, points },
              stroke: { color: controller.strokeColor, width: 2 },
              fill: null,
              elevation: ctx.viewedLevelBand?.() ?? null,
            }),
          },
        ]);
      }
      ctx.scene.clearOverlay();
      anchor = null;
      freehand = [];
    },
  };
}

/** Template area from an anchor + size + direction (degrees): `"circle"` is a tessellated
 * ring (`circlePoints`), closed; `"cone"` is `conePoints` at `angle ??
 * DEFAULT_CONE_ANGLE_DEGREES`, closed; `"rect"` is a ROTATED RECTANGLE centered on the
 * anchor (`squarePoints`, sides `2*size` by `2*(width ?? size)`) — NOT the axis-aligned
 * two-corner bbox `shapePath`'s `"rect"` produces, despite the same mode-name string. This
 * tool is internally consistent across its own modes (always the rotated rectangle for
 * `"rect"`); the cross-tool split with `shapePath` is consistent-by-construction, not a
 * documented tradeoff — it mirrors the render layer's `TemplateView.toSpec` vs
 * `DrawingView.toSpec` split; `"line"` is `linePoints` at `width ?? 0` — the bare two
 * endpoints when `width` is absent/zero (open), or a thickness rectangle otherwise (closed).
 * @param mode The active template shape mode.
 * @param ax The anchor x (scene coords, post-snap).
 * @param ay The anchor y (scene coords, post-snap).
 * @param size The template's size (radius for circle/cone, half-side for rect, length for line).
 * @param direction The facing angle in degrees (unused by `"circle"`).
 * @param angle The cone's full aperture, degrees; `null` uses the render layer's default.
 * Ignored by every other mode.
 * @param width The line's thickness, or the rect's second dimension, scene units; `null`
 * reproduces the pre-existing zero-width line / forced-square rect. Ignored by `"circle"`/
 * `"cone"`.
 * @returns The preview/persist points plus whether the shape should render/persist closed.
 * @example
 * ```
 * declare const anchor: Point;
 * declare const size: number;
 * declare const direction: number;
 * const { points, closed } = templatePath("cone", anchor.x, anchor.y, size, direction, null, null);
 * ```
 */
function templatePath(
  mode: TemplateMode,
  ax: number,
  ay: number,
  size: number,
  direction: number,
  angle: number | null = null,
  width: number | null = null,
): {
  /** The preview/persist polyline (or ring) for `mode`. */
  points: number[];
  /** Whether the shape should render/persist closed. */
  closed: boolean;
} {
  switch (mode) {
    case "circle":
      return { points: circlePoints(ax, ay, size), closed: true };
    case "cone":
      return { points: conePoints(ax, ay, size, direction, angle ?? DEFAULT_CONE_ANGLE_DEGREES), closed: true };
    case "rect":
      return { points: squarePoints(ax, ay, size, direction, width ?? size), closed: true };
    case "line": {
      const w = width ?? 0;
      return { points: linePoints(ax, ay, size, direction, w), closed: w > 0 };
    }
  }
}

/** Drag from the anchor sets the template's size (distance) + direction (angle). A near-zero
 * drag (`< 1` scene unit) falls back to one grid cell (`cell`) at `direction: 0`, so a click
 * (no visible drag) still places a default-sized template rather than a degenerate zero-size one.
 * @param a The drag anchor (scene coords, post-snap).
 * @param b The current/drag-end point (scene coords, post-snap — see `onPointerMove`/
 * `onPointerUp` below).
 * @param cell The active scene's grid cell size (the near-zero-drag fallback size).
 * @returns The resolved size (scene units) and direction (degrees).
 * @example
 * ```
 * declare const anchor: Point;
 * declare const b: Point;
 * declare const scene: { size: number };
 * const { size, direction } = sizeDir(anchor, b, scene.size);
 * ```
 */
function sizeDir(a: Point, b: Point, cell: number): {
  /** The resolved template size in scene units. */
  size: number;
  /** The resolved facing angle in degrees. */
  direction: number;
} {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = Math.hypot(dx, dy);
  if (d < 1) return { size: cell, direction: 0 };
  return { size: d, direction: (Math.atan2(dy, dx) * 180) / Math.PI };
}

/** Drag to place a template area (circle/cone/rect/line) anchored at the snapped cell; the
 * drag sets size + direction via `sizeDir`, fed the drag-end point post-snap (matching the
 * anchor's own frame) so a plain click lands within `sizeDir`'s `d < 1` fallback and yields the
 * intended one-cell default rather than an arbitrary small size. Live preview; release ALWAYS
 * persists a `template` doc (optimistic) — unlike `makeDrawTool`/`makeWallTool`/
 * `makeRegionTool`, there is no has-extent skip here: `sizeDir`'s near-zero-drag fallback IS this
 * tool's extent guard, substituting the one-cell default for a degenerate size rather than
 * skipping document creation.
 * @param ctx The tool context; reads the active scene, snaps the anchor, dispatches the create.
 * @param controller Supplies the configured `templateMode`/`templateColor`.
 * @returns A `SceneTool` implementing the drag-to-place gesture.
 * @example
 * ```
 * declare const ctx: ToolContext;
 * declare const controller: ToolController;
 * const tool = makeTemplateTool(ctx, controller);
 * ```
 */
export function makeTemplateTool(ctx: ToolContext, controller: ToolController): SceneTool {
  let anchor: Point | null = null;
  let cell = 100;

  return {
    onPointerDown(p: Point): boolean {
      const scene = activeScene(ctx);
      if (!scene) return false;
      anchor = ctx.scene.snap(p);
      cell = scene.size;
      return true;
    },
    onPointerMove(p: Point): void {
      if (!anchor) return;
      const { size, direction } = sizeDir(anchor, ctx.scene.snap(p), cell);
      const { points, closed } = templatePath(
        controller.templateMode,
        anchor.x,
        anchor.y,
        size,
        direction,
        controller.templateAngle,
        controller.templateWidth,
      );
      const color = parseColor(controller.templateColor);
      ctx.scene.previewOverlay([{ points, closed, stroke: { color, width: 2 }, fill: closed ? { color, alpha: 0.25 } : null }]);
    },
    onPointerUp(p: Point): void {
      if (!anchor) return;
      const scene = activeScene(ctx);
      // Send `angle`/`width` ONLY for the kinds whose geometry consumes them, mirroring
      // `templatePath`'s preview, which reads each field only where it applies: `templateAngle`
      // and `templateWidth` persist across a `templateMode` change, so a value authored under one
      // mode must not reach a document of another kind. INVARIANT: the gate below validates
      // exactly the values being sent and therefore needs no knowledge of the mode — a field the
      // active kind ignores is already `null`, which both validity checks accept.
      const angle = controller.templateMode === "cone" ? controller.templateAngle : null;
      const width = controller.templateMode === "line" || controller.templateMode === "rect" ? controller.templateWidth : null;
      // Refuse to dispatch a `Create` the server's `TemplateEngine::validate` would reject
      // outright, rather than round-tripping an optimistic placement into a rollback; the
      // refusal is announced, never a drag that silently vanishes.
      if (scene && !(isValidTemplateAngle(angle) && isValidTemplateWidth(width))) {
        ctx.notify?.(ctx.t("tools.templateOutOfRange"), "warning");
      } else if (scene) {
        const { size, direction } = sizeDir(anchor, ctx.scene.snap(p), cell);
        ctx.dispatchIntent([
          {
            op: "create",
            doc: buildSceneEntityDoc(ctx.world, scene.id, "template", {
              shape: {
                kind: controller.templateMode,
                x: anchor.x,
                y: anchor.y,
                size,
                direction,
                angle,
                width,
              },
              color: controller.templateColor,
              elevation: ctx.viewedLevelBand?.() ?? null,
            }),
          },
        ]);
      }
      ctx.scene.clearOverlay();
      anchor = null;
    },
  };
}

/** Leading-edge throttle for the drag's PREVIEW-OVERLAY redraw only (`previewMoves`): the
 * first move in a drag redraws immediately, then at most one redraw per window. Nothing crosses
 * the wire during the drag — `previewMoves` calls only `ctx.scene.previewOverlay`, never
 * `dispatchIntent`/`pathfind`/`moveRequest` — so there is no optimistic write and no remote view
 * being fed while dragging. The actual move commits exactly once, on release, via `commitMoves`,
 * independent of this window. */
const DRAG_THROTTLE_MS = 50;

/** The reach radius for the click-to-toggle advisory pre-check, in world units: the server's
 * reach constant (1.5 cells — `DOOR_REACH_CELLS`, `Room::toggle_door`'s reach clause) converted
 * through the grid's world-unit cell span: the cell size on square, `size·√3` (the axial
 * neighbor distance — `HexGrid::world_units_per_cell`) on hex. Advisory UX only: the server
 * re-checks reach authoritatively; this mirror exists to spare an obviously-doomed request,
 * never to grant anything.
 * @param scene The active scene's grid geometry (per `activeScene`).
 * @param scene.size The grid cell size in world units.
 * @param scene.kind The grid kind (`"square"` or `"hex"`).
 * @returns The advisory reach radius in scene units.
 * @example
 * ```
 * declare const scene: { size: number; kind: string };
 * const reach = doorReachWorldUnits(scene);
 * ```
 */
function doorReachWorldUnits(scene: {
  /** Grid cell size in world units (the axial circumradius-derived span on hex). */
  size: number;
  /** The grid kind (`"square"` or `"hex"`), per `activeScene`. */
  kind: string;
}): number {
  return 1.5 * (scene.kind === "hex" ? scene.size * Math.sqrt(3) : scene.size);
}

/** The select tool's click-to-toggle affordance: a click landing on a wall whose `engine.door`
 * is `closed`/`open` sends `ClientMsg::ToggleDoor` through `ctx.toggleDoor` with the opposite
 * state. A `locked` door sends nothing (the server refuses a non-GM's flip in either
 * direction, and a GM unlocks through the wall editor's door select instead) but still earns a
 * toast — the player who clicked needs the feedback. A doorless wall (or one whose engine band
 * the clicker cannot read — a `gm_only` wall arrives with it nulled) is inert. For a non-GM an
 * advisory pre-check suppresses the request when none of the clicker's own effectively-owned
 * tokens are within reach (`doorReachWorldUnits`) — the server's gate is the authority; this
 * only spares the round trip. A refusal surfaces as a toast via `ctx.notify`, never silently.
 * @param ctx The tool context (documents, role, selfId, toggleDoor, notify, t).
 * @param scene The active scene (per `activeScene`).
 * @param scene.id The scene's document id.
 * @param scene.size The grid cell size in world units.
 * @param scene.kind The grid kind (`"square"` or `"hex"`).
 * @param wallId The wall the click landed on (`topWallAt`).
 * @example
 * ```
 * // private helper; called from makeSelectMoveTool's pointerdown (no token hit)
 * declare const ctx: ToolContext;
 * toggleDoorAt(ctx, { id: "s1", size: 100, kind: "square" }, "wall-1");
 * ```
 */
function toggleDoorAt(ctx: ToolContext, scene: {
  /** The scene's document id. */
  id: string;
  /** Grid cell size in world units. */
  size: number;
  /** The grid kind (`"square"` or `"hex"`), per `activeScene`. */
  kind: string;
}, wallId: string): void {
  const eng = ctx.documents.get(wallId)?.engine as WallEngine | undefined;
  const door = eng?.door;
  if (door === "locked") {
    ctx.notify?.(ctx.t("tools.doorLocked"));
    return;
  }
  if (!eng || (door !== "closed" && door !== "open")) return;
  if (ctx.role !== "gm") {
    const seg = eng.seg;
    const reach = doorReachWorldUnits(scene);
    const inReach = ctx
      .documents
      .query("token")
      .filter(
        (t) =>
          t.parent_id === scene.id &&
          ctx.selfId !== undefined &&
          ownerFloorApplies(t, ctx.selfId, ctx.documents),
      )
      .some((t) => {
        const te = t.engine as {
          /** Token center x in scene coords; absent ⇒ not a position the check can use. */
          x?: number;
          /** Token center y in scene coords; absent ⇒ not a position the check can use. */
          y?: number;
        } | undefined;
        if (typeof te?.x !== "number" || typeof te.y !== "number") return false;
        return (
          pointSegDistance(
            { x: te.x, y: te.y },
            { x: seg.x1, y: seg.y1 },
            { x: seg.x2, y: seg.y2 },
          ) <= reach
        );
      });
    if (!inReach) {
      ctx.notify?.(ctx.t("tools.doorToggleOutOfReach"));
      return;
    }
  }
  const to: DoorState = door === "closed" ? "open" : "closed";
  void ctx.toggleDoor?.(scene.id, wallId, to).catch(() => {
    // The refusal class is deliberately uniform for a non-GM (the server discloses nothing
    // more specific); the toast is the one piece of feedback the clicker genuinely needs.
    ctx.notify?.(ctx.t("tools.doorToggleNotVisible"));
  });
}

/** Pick a token on pointerdown and drag the whole selection. Clicking an unselected token
 * replaces the selection with just it; Shift toggles it in/out. Dragging moves every selected
 * token by the same delta (each token's own target independently snapped via `ctx.scene.snap`),
 * preserving relative offsets — but nothing crosses the wire during the drag itself:
 * `DRAG_THROTTLE_MS` throttles only the local preview-overlay redraw (leading-edge, no trailing
 * fire, unlike the measure tool's `ROUTE_PREVIEW_DEBOUNCE_MS`). The real move commits exactly
 * once, on release, via `commitMoves`: a GM's commit writes the exact snapped drop point; a
 * non-GM's is request-only (`pathfind`/`moveRequest`), so the landed position is
 * SERVER-DETERMINED and may differ from the drop point (a wall/mask refusal or an arrest
 * truncation can land the token short of, or not at, where it was released). Empty space clears
 * the selection and yields the gesture to the camera. The selection itself is signified on the
 * token node (the render layer's selection highlight fx, driven by `TokenView` off the same
 * `tokenSelection` state), never by a tool overlay. An empty-space click landing on a wall whose
 * `engine.door` stands `closed`/`open` fires the click-to-toggle (`toggleDoorAt` — every role,
 * the tool every role has active by default; the server authorizes positionally). For a GM, an
 * empty-space click additionally picks a light marker, wall segment, or region/drawing/template
 * shape into `controller.editingEntity` (the rail editor's selection source); a token hit
 * clears it.
 * @param ctx The tool context; reads token selection, snaps points, dispatches
 * intents/pathfind/moveRequest depending on role.
 * @param controller Receives the scene-entity editing selection (`editingEntity`).
 * @returns A `SceneTool` implementing the drag-to-move-selection gesture.
 * @example
 * ```
 * declare const ctx: ToolContext;
 * declare const controller: ToolController;
 * const tool = makeSelectMoveTool(ctx, controller);
 * ```
 */
export function makeSelectMoveTool(ctx: ToolContext, controller: ToolController): SceneTool {
  const now = ctx.now ?? ((): number => Date.now());
  const sel = ctx.tokenSelection;
  let draggingId: string | null = null;
  let grabOrigin: Point = { x: 0, y: 0 };
  let origins = new Map<string, Point>(); // selected id -> original center at grab time
  let moved = false;
  let lastSentAt = -Infinity;
  let toggledDoor = false; // the last press worked a door

  /** Center of token `id`, defaulting to `(0, 0)` when the document or its `engine.x`/`engine.y`
   * is missing (never throws) — the same fallback-to-origin convention as the measure tool's
   * `tokenCenter`.
   * @param id The token document id.
   * @returns The token's center in scene coords.
   * @example
   * ```
   * declare function centerOf(id: string): Point;
   * declare const tokenId: string;
   * const c = centerOf(tokenId);
   * ```
   */
  const centerOf = (id: string): Point => {
    const e = ctx.documents.get(id)?.engine as {
      /** Token center x in scene coords; absent ⇒ falls back to 0. */
      x?: number;
      /** Token center y in scene coords; absent ⇒ falls back to 0. */
      y?: number;
    } | undefined;
    return { x: e?.x ?? 0, y: e?.y ?? 0 };
  };


  /** Drag feedback only — never a document write and never a move request. A player's token
   * must not appear to move until the server executes it (no optimistic prediction for a gated
   * move), so this is the sole per-move overlay for both roles: a route line per selected token
   * from its grab origin to the snapped provisional target.
   * @param delta The drag offset from grab origin (scene coords, unsnapped).
   * @example
   * ```
   * declare function previewMoves(delta: Point): void;
   * previewMoves({ x: 10, y: 0 });
   * ```
   */
  const previewMoves = (delta: Point): void => {
    const pts: number[] = [];
    for (const [, o] of origins) {
      const target = ctx.scene.snap({ x: o.x + delta.x, y: o.y + delta.y });
      pts.push(o.x, o.y, target.x, target.y);
    }
    ctx.scene.previewOverlay(
      pts.length > 0 ? [{ points: pts, closed: false, stroke: { color: ROUTE_COLOR, width: 2 }, fill: null }] : [],
    );
  };

  /** Commit the gesture, exactly once, on release. A GM writes the position directly via
   * `dispatchIntent` (a GM places a token wherever they choose — no wall/mask gate applies to a
   * GM's own write). A player's move is request-only: each selected token gets its own
   * `pathfind`, then one `moveRequest` carries every route, so the drag is one change to undo. A
   * token's rendered position advances only when its `MoveStream` arrives (never from this
   * function's own return); the server gates each token on its own, so one may stop while the
   * others complete.
   * @param delta The drag offset from grab origin (scene coords, unsnapped) to commit.
   * @example
   * ```
   * declare function commitMoves(delta: Point): void;
   * commitMoves({ x: 10, y: 0 });
   * ```
   */
  const commitMoves = (delta: Point): void => {
    if (ctx.role === "gm") {
      const ops: WireOperation[] = [];
      for (const [id, o] of origins) {
        const target = ctx.scene.snap({ x: o.x + delta.x, y: o.y + delta.y });
        const eng = ctx.documents.get(id)?.engine as {
          /** The token's current stored x, read RAW (not resolved/defaulted) so the dispatched
           * update's `old` matches the server's field-level optimistic-concurrency check. */
          x?: number;
          /** The token's current stored y, read RAW for the same reason as `x`. */
          y?: number;
        } | undefined;
        ops.push(buildUpdate(id, [
          { path: "/engine/x", old: eng?.x ?? null, value: target.x },
          { path: "/engine/y", old: eng?.y ?? null, value: target.y },
        ]));
      }
      if (ops.length > 0) ctx.dispatchIntent(ops);
      return;
    }
    if (ctx.movesFrozen?.()) {
      ctx.scene.previewOverlay([]);
      notifyMovesFrozen(ctx);
      return;
    }
    const scene = activeScene(ctx);
    if (!scene || !ctx.pathfind || !ctx.moveRequest) return;
    const pathfind = ctx.pathfind;
    const moveRequest = ctx.moveRequest;
    // One identity for the drag. The tool's own notices below and the host's move-rejection notice
    // both go through `noticeOncePerGesture`, so the drag has ONE notice owner: whichever failure
    // comes first speaks for it, however its tokens fail.
    const gesture: object = {};
    const once = (raise: () => void): void => {
      noticeOncePerGesture(gesture, raise);
    };
    const routes = [...origins].map(([id, o]) => {
      const target = ctx.scene.snap({ x: o.x + delta.x, y: o.y + delta.y });
      return pathfind(scene.id, [o.x, o.y], [[target.x, target.y]], HYPOTHETICAL_PREVIEW_FOOTPRINT_CELLS, id).then(
        (result): TokenPath | null => {
          if (result.path.length >= 2) return { tokenId: id, path: result.path };
          if (result.truncated || result.arrested) once(() => notifyEmptyRoute(ctx, result));
          ctx.scene.previewOverlay([]);
          return null;
        },
        (reason) => {
          once(() => notifyRouteFailure(ctx, reason));
          ctx.scene.previewOverlay([]);
          return null;
        },
      );
    });
    Promise.all(routes)
      .then((found) => {
        const moves = found.filter((move) => move !== null);
        if (moves.length === 0) return;
        // A refusal (out-of-mask destination, a springing secret wall, an arrest region, the
        // per-token in-flight lock, a timeout, a dropped socket) is the NORMAL outcome for a
        // player. The preview line is dropped rather than left stale; the player-visible notice
        // comes from the single `AppContext.onMoveOutcome` consumer, never from here.
        void moveRequest(scene.id, moves, gesture).then(
          (reply) => {
            if (reply.refused) ctx.scene.previewOverlay([]);
          },
          () => ctx.scene.previewOverlay([]),
        );
      })
      .catch(() => {
        // A synchronous throw inside the continuation (`moveRequest` itself throwing) reaches no
        // other handler: drop the stale preview and tell the player once, rather than leaving an
        // unhandled rejection.
        ctx.scene.previewOverlay([]);
        once(() => notifyMoveFailed(ctx));
      });
  };

  /** The topmost scene entity other than a token under `p`: a light marker, then a wall
   * segment, then a region, drawing or template shape. A light marker standing on a door wins,
   * so a click on it never also flips the door.
   * @param p The point, in scene coordinates.
   * @returns The entity's kind and id, or `null`.
   * @example
   * ```
   * declare function pickEntity(p: Point): ToolController["editingEntity"];
   * pickEntity({ x: 0, y: 0 });
   * ```
   */
  const pickEntity = (p: Point): ToolController["editingEntity"] => {
    const scene = activeScene(ctx);
    if (!scene) return null;
    const inScene = (docType: string) => ctx.documents.query(docType).filter((d) => d.parent_id === scene.id);
    const light = topLightAt(inScene("light"), p);
    if (light) return { kind: "light", id: light };
    // A wall the scene does not draw is not hit-testable (the render engine's wall layer reads
    // the same `sceneShowsWalls`); a door stays pickable so it can still be toggled.
    const wallsDrawn = sceneShowsWalls(ctx.documents.get(scene.id)?.engine as SceneEngine | undefined);
    const wall = topWallAt(inScene("wall").filter((w) => wallsDrawn || isDoorWall(w.engine as WallEngine | undefined)), p);
    if (wall) return { kind: "wall", id: wall };
    const region = topRegionAt(inScene("region"), p, ctx.documents);
    if (region) return { kind: "region", id: region };
    const drawing = topDrawingAt(inScene("drawing"), p);
    if (drawing) return { kind: "drawing", id: drawing };
    const template = topTemplateAt(inScene("template"), p);
    return template ? { kind: "template", id: template } : null;
  };

  return {
    onContextMenu(p: Point): string[] {
      // A press on a door already works it; holding that press opens nothing more.
      if (toggledDoor) return [];
      const id = topTokenAt(ctx.documents.query("token"), p, ctx.documents, footprintsOf(ctx));
      if (id) return sel?.has(id) ? [...sel.ids] : [id];
      const entity = ctx.role === "gm" ? pickEntity(p) : null;
      return entity ? [entity.id] : [];
    },
    onPointerCancel(): void {
      if (!draggingId) return;
      ctx.scene.setDraggingToken(null);
      draggingId = null;
      moved = false;
      ctx.scene.clearOverlay();
    },
    onPointerDown(p: Point, ev: PointerEvent): boolean {
      toggledDoor = false;
      const id = topTokenAt(ctx.documents.query("token"), p, ctx.documents, footprintsOf(ctx));
      if (!id) {
        // Door click-to-toggle: EVERY role gets it (the wall's own pick), independent of the
        // GM-only editing selection below — the server's `Room::toggle_door` gate is the
        // authority; `toggleDoorAt`'s own pre-check is advisory UX only. A GM's right button is
        // left to the context menu, which acts on the door.
        const scene = activeScene(ctx);
        const picked = pickEntity(p);
        if (picked?.kind === "wall" && scene && !(ev.button === 2 && ctx.role === "gm")) {
          toggledDoor = isDoorWall(ctx.documents.get(picked.id)?.engine as WallEngine | undefined);
          toggleDoorAt(ctx, scene, picked.id);
        }
        // GM-only scene-entity editing: a click that hits no token picks into the shared editing
        // selection the rail editor reads. Every write path is GM-gated (the server rejects a
        // non-GM's document write regardless; this branch only decides which editor opens, and a
        // player gets no editor affordance).
        if (ctx.role === "gm") controller.editingEntity = picked;
        sel?.clear();
        ctx.scene.clearOverlay();
        return false;
      }
      controller.editingEntity = null;
      if (sel) {
        if (ev.shiftKey) sel.toggle(id);
        else if (!sel.has(id)) sel.set([id]);
      }
      draggingId = id;
      grabOrigin = { x: p.x, y: p.y };
      origins = new Map([...(sel?.ids ?? [id])].map((sid) => [sid, centerOf(sid)]));
      if (!origins.has(id)) origins.set(id, centerOf(id));
      moved = false;
      lastSentAt = -Infinity;
      ctx.scene.setDraggingToken(id);
      return true;
    },
    onPointerMove(p: Point): void {
      if (!draggingId) return;
      moved = true;
      const delta = { x: p.x - grabOrigin.x, y: p.y - grabOrigin.y };
      const t = now();
      if (t - lastSentAt >= DRAG_THROTTLE_MS) {
        previewMoves(delta); // leading-edge coalesced preview
        lastSentAt = t;
      }
    },
    onPointerUp(p: Point): void {
      if (!draggingId) return;
      // Commit exactly once, on release (a pure click that never moved commits nothing).
      if (moved) commitMoves({ x: p.x - grabOrigin.x, y: p.y - grabOrigin.y });
      ctx.scene.setDraggingToken(null);
      draggingId = null;
      moved = false;
      ctx.scene.clearOverlay();
    },
  };
}
