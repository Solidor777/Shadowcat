import { EMPTY_FOOTPRINTS, EMPTY_BARS, PRESETS, fpsCapToTickerValue, resolveViewedScene, resolveSceneSettings, resolveTokenBox, sceneShowsWalls } from "@shadowcat/core";
import type { ReadableDocuments, WireDocument, SceneEngine, AssetResolver, FootprintLookup, BarsLookup, PerformanceSettings, ResolvedVfxSource, VfxOneShotRequest } from "@shadowcat/core";
import type { DisplayBackend } from "./backend";
import { wrapDirtyTracking } from "./dirty-backend";
import type { GridPreview, CameraTransform, VisibilityInput, LightingInput, LitCell, SceneTool, SceneToolHost, SnapMode, PanToOptions, Point, ShapeNodeSpec, Polygon, MoveVisionSample, MoveLightSample } from "./types";
import type { EasingMode, TokenTweenConfig } from "./easing";
import { computeFogBlendFactor, chooseVisionSample } from "./fog-blend";
import { blendLightCells, lightSampleCells, lightSampleCellKeys } from "./light-sweep";
import { holdLightingCells, parseRenderHint, unionLightingInputs, type VisionTreatments } from "./lighting";
import { Camera, type PanTarget } from "./camera";
import type { FitRect } from "./fit";
import { Compositor } from "./compositor";
import { isTokenRevealed } from "./reveal";
import { Grid, DEFAULT_GRID_OPACITY, type GridSpec } from "./grid";
import { LayerRegistry } from "./layers";
import { Lighting, type LightingFrame, type LitDrawCell } from "./lighting";
import { SceneReconciler } from "./reconciler";
import { TokenView, type TokenOwnerRingHost } from "./token-view";
import { DrawingView } from "./drawing-view";
import { TemplateView } from "./template-view";
import { WallView } from "./wall-view";
import { RegionView } from "./region-view";
import { LightView } from "./light-view";
import { PingView } from "./ping-view";
import { EmoteView, type EmoteKind } from "./emote-view";
import { RemoteRulerView } from "./remote-ruler-view";
import { VfxView } from "./vfx-view";

/** Stroke color of the authored-rectangle outline, `0xRRGGBB` (amber), fixed rather than themed so
 * it stays distinct from the grid lines under every theme. */
const BOUNDS_OUTLINE_COLOR = 0xd9a441;
/** How long `panToToken` with `flash` keeps the selection highlight on the token, in milliseconds.
 * Long enough for the eye to land after the camera tween, short enough to read as a cue. */
const TOKEN_FLASH_MS = 1500;

/** Rasterize a flat `[i,j,…]` explored-cell list into one shape polygon per cell, via the active
 * `grid`'s own corner geometry — square on a square grid, hexagon on a hex grid. The fog shader
 * unions overlapping polygons by overdraw, so per-cell shapes (vs merged runs) are correct.
 * Delegates to `Grid.cellVertices` rather than assuming a square (`x=i*size, y=j*size`) shape —
 * indexing a hex-axial cell that way paints the wrong scene position (skewed square positions
 * over correctly-drawn hexes).
 * @param cells Flat `[i0,j0,i1,j1,…]` cell-index pairs; a trailing unpaired value is dropped.
 * @param grid The active grid, whose kind decides whether each cell is a square or a hexagon.
 * @returns One polygon per `(i,j)` pair (4 points on square, 6 on hex), in input order.
 * @example
 * ```
 * // module-private helper; not exported from @shadowcat/render
 * cellsToRects([0, 0, 1, 0], new Grid({ kind: "square", size: 5 }));
 * // 2 rects: [0,0]-[5,5] and [5,0]-[10,5]
 * ```
 */
function cellsToRects(cells: number[], grid: Grid): Polygon[] {
  const rects: Polygon[] = [];
  for (let k = 0; k + 1 < cells.length; k += 2) {
    const corners = grid.cellVertices(cells[k], cells[k + 1]);
    rects.push({ points: corners.flatMap((p) => [p.x, p.y]) });
  }
  return rects;
}

/** Splits a flat `[x0,y0,x1,y1,…]` list into points; a trailing unpaired value is dropped.
 * @param flat The flat coordinate list.
 * @returns One point per pair.
 * @example
 * ```
 * // module-private helper; not exported from @shadowcat/render
 * pointPairs([0, 1, 2, 3]); // [{ x: 0, y: 1 }, { x: 2, y: 3 }]
 * ```
 */
function pointPairs(flat: number[]): Point[] {
  const out: Point[] = [];
  for (let k = 0; k + 1 < flat.length; k += 2) out.push({ x: flat[k], y: flat[k + 1] });
  return out;
}

/** The axis-aligned bounding box of a point set.
 * @param points The points.
 * @returns The box, or `null` for an empty set.
 * @example
 * ```
 * // module-private helper; not exported from @shadowcat/render
 * boundingBox([{ x: 0, y: 0 }, { x: 4, y: 2 }]); // { x: 0, y: 0, w: 4, h: 2 }
 * ```
 */
function boundingBox(points: Point[]): FitRect | null {
  if (points.length === 0) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of points) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Handle to a scene subscription (structurally matches @shadowcat/core's). */
export interface SceneSubscription {
  /** Cancel this subscription; no further frames are delivered. */
  unsubscribe(): void;
}

/** Injected scene-subscribe function (no transport dependency in this package). `opts.asUser`
 * (GM-only see-as-player) views the channel as that user; the server gates + resolves it. */
export type SubscribeScene = (
  channel: string,
  onUpdate: (frame: {
    /** The channel-specific decoded frame data. */
    payload: unknown;
    /** The server document-seq this frame is valid as of; monotonic per channel. */
    computedAtSeq: number;
  }) => void,
  opts?: {
    /** GM-only see-as-player: view the channel as this user id. */
    asUser?: string;
    /** The level to scope explored-fog accumulation/emission to (`"vision"` channel only;
     * ignored by every other channel). */
    level?: string;
  },
) => SceneSubscription;

/** Constructor options for {@link RenderEngine}. */
export interface RenderEngineOpts {
  /** Document source to render. The host passes the optimistic view so predicted
   * (unconfirmed) creates/moves render immediately; the authoritative store is the
   * rollback base. */
  store: ReadableDocuments;
  /** Resolves asset ids to serve URLs for token visuals — see `ResolvedAnimatedSource`'s
   * interface doc for the never-resolved-in-the-backend invariant. */
  assets: AssetResolver;
  /** The injected display backend (PixiJS in production, a mock in tests) — the engine is
   * Pixi-free itself. */
  backend: DisplayBackend;
  /** The initial grid kind/size/diagonal-rule; swap the active grid via {@link
   * RenderEngine.setGrid}. */
  grid: GridSpec;
  /** Grid line color (0xRRGGBB) sampled from CSS tokens by the host; default slate. */
  gridColor?: number;
  /** Injected SceneDerived subscribe (from WorldSession via AppContext). */
  subscribeScene?: SubscribeScene;
  /** Whether the first camera fit of a viewed scene waits for a `vision` frame (default `true`).
   * A fogged viewer waits so it never fits to the pre-frame unfogged default; a host whose viewer
   * is never fogged (the GM) passes `false` so the fit cannot wait on a frame that does not come. */
  fitWaitsForVision?: boolean;
  /** Called when a derived frame is applied (host observability hook); carries the applied
   * visibility so the host can surface the fog mode. */
  onDerivedApplied?: (input: VisibilityInput) => void;
  /** Called on every `drawMeasure` (host observability hook), carrying the drawn label
   * verbatim — the ONLY way a route-preview label (a combat movement-budget overage/stop
   * suffix, or a plain distance) reaches anything outside the canvas, since the label itself
   * renders only as `DisplayBackend`-drawn canvas content with no other DOM presence. */
  onMeasureDrawn?: (label: string) => void;
  /** Called after every camera transform push (host observability hook) with the scene point at
   * the viewport center — how a host surfaces where the camera looks, which otherwise exists
   * only as a WebGL transform. */
  onCameraApplied?: (center: Point) => void;
  /** Called after every camera transform push with the transform just applied
   * (`screen = scene * scale + offset`) — how a host mirrors the camera into DOM that must stay
   * anchored to scene points (a stage overlay), since the transform otherwise exists only on the
   * backend's world container. */
  onTransformApplied?: (transform: CameraTransform) => void;
  /** Called after every applied fog mask (a derived frame, the GM fog preview, and each vision
   * sweep step) — the signal a host re-asks {@link RenderEngine.isTokenRevealed} on, since the
   * mask exists only as backend state. */
  onVisibilityApplied?: () => void;
  /** Called on every painted lighting frame (host observability hook) with the frame the
   * backend was handed and whether a carried-light sweep is in flight — so a host can surface
   * "the lighting overlay changed mid-walk" without reading WebGL pixels. */
  onLightingApplied?: (frame: LightingFrame, sweeping: boolean) => void;
  /** Resolves a `custom` render hint's treatment name to the registered `VisionTreatmentMeta`
   * (Stage → the `VISION_TREATMENT_CONTRACT` contributions). Absent ⇒ every `custom` hint
   * resolves to no treatment. */
  visionTreatments?: VisionTreatments;
  /** Which scene to render/scene-filter by. From the host (Stage → `ctx.viewedSceneId`).
   * Absent ⇒ `resolveViewedScene` over `store`. */
  viewedSceneId?: () => string | null;
  /** Which level (of the viewed scene) to additionally scope by. From the host (Stage →
   * `ctx.viewedLevel`). Absent ⇒ every level, preserving pre-levels behavior. Also threaded
   * into the `"vision"` subscription's `level` option — see {@link RenderEngine.reapplyViewedLevel}. */
  viewedLevel?: () => string | null;
  /** The server's resolved token footprints (Stage → `ctx.footprints`). The engine computes no
   * footprint geometry: `TokenView` reads the extent from here. Absent ⇒ `EMPTY_FOOTPRINTS`, under
   * which every token draws at its document's own authored `w`/`h`. */
  footprints?: () => FootprintLookup;
  /** The currently-selected token ids (Stage → `ctx.tokenSelection.ids`): a selected token's
   * spec gains the selection highlight fx. Absent ⇒ an empty selection (no highlights). A
   * selection change carries no store commit, so the host must call
   * {@link RenderEngine.reapplyTokenSelection} to re-project. */
  selectedTokens?: () => ReadonlySet<string>;
  /** The GM-only ghost-other-levels toggle (Stage → a local `$state<boolean>`, gated on
   * `ctx.role === "gm"` at the control itself — this option only forwards it). Absent/`() =>
   * false` ⇒ today's behavior: `TokenView.reconcile` scopes strictly to `viewedLevel`, an
   * other-level token is absent entirely. `true` additionally renders every other-level token
   * on the viewed scene, ghosted (`TokenView`'s `GHOST_FX`). */
  ghostOtherLevels?: () => boolean;
  /** Whether this viewer may see a token's facing-vision wedge (Stage → owner-or-GM). Absent ⇒
   * no wedge is ever drawn, so another creature's facing is never revealed. */
  facingWedgeVisible?: (doc: WireDocument) => boolean;
  /** The server's resolved token nameplates and bars (Stage → `ctx.bars`). The engine computes
   * no visibility and evaluates no formula: `TokenView` reads what the server delivered. Absent
   * ⇒ nothing delivered, so no nameplate or bar draws. A new frame carries no store commit, so
   * the host must call {@link RenderEngine.reapplyBars} to re-project. */
  bars?: () => BarsLookup;
  /** The ids of the viewed scene's tokens this viewer owns (Stage → `ownedTokenIds`). A fogged
   * viewer with nothing revealed yet fits to these tokens. Absent ⇒ none. */
  ownedTokenIds?: () => readonly string[];
  /** The initial colour of the default token image, packed `0xRRGGBB` (Stage → the theme's muted
   * text colour); `setThemeColors` replaces it on a theme swap. Absent ⇒ the silhouette's own ring colour. */
  mutedColor?: number;
  /** The SVG text of the default token image (Stage → the ui-kit's `ICONS.defaultToken`): a
   * `viewBox="0 0 256 256"` document filled with `currentColor`. Absent ⇒ tokens with no picture
   * and hidden-identity tokens draw the grey disc without an image. */
  defaultTokenArtSvg?: string;
  /** Where the viewer's "mine" ring comes from (Stage → ownership and the viewer's user colour).
   * Absent ⇒ no token draws the ring. */
  ownerRing?: TokenOwnerRingHost;
  /** The localized label drawn for a delivered nameplate that names nothing (Stage → the
   * `token.nameplateFallback` message). Absent ⇒ an empty label. */
  nameplateFallbackLabel?: () => string;
  /** Resolves an asset id to its playable VFX source (the host's tag/derived-sheet lookup
   * through `@shadowcat/core`'s `resolveVfxSource`) — the render package stays resolver-free
   * for VFX exactly as it already is for token art. Absent ⇒ every VFX node fails closed (no
   * playback at all). */
  vfxAssets?: (id: string) => ResolvedVfxSource | null;
  /** Called whenever the live VFX node count changes (host observability hook) — the ONLY way
   * an e2e/dev-tools surface can confirm a VFX node is live without inspecting WebGL pixels. */
  onVfxChanged?: (count: number) => void;
  /** Live per-device render budget (Stage → `() => ctx.performance.current`). Absent ⇒
   * `PRESETS.quality` with `idleSkip: false` (legacy/test callers keep today's unconditional
   * per-tick render). A getter, like `viewedSceneId` — read fresh every tick, never cached. */
  performance?: () => PerformanceSettings;
  /** Host observability hook: called with the ticker's live fps/frameMs sample, at most 4×/s
   * (like `onMeasureDrawn`). Absent ⇒ stats are still computed internally but never pushed out. */
  onStats?: (s: {
    /** Ticker-rate frames per second, EMA-smoothed over ~30 ticks. */
    fps: number;
    /** Milliseconds the last actual `backend.render()` call took. */
    frameMs: number;
  }) => void;
}

/** Theme-driven colors applied to the stage canvas at runtime by
 * {@link RenderEngine.setThemeColors}. Either field may be omitted to leave
 * that channel untouched. */
export interface ThemeColors {
  /** The renderer clear color, packed `0xRRGGBB`. */
  background?: number;
  /** The grid line color, packed `0xRRGGBB`. */
  gridColor?: number;
  /** The colour of the default token image, packed `0xRRGGBB` (the theme's muted text colour). */
  mutedColor?: number;
}

/** How long a scene's content stays hidden waiting for its background and token pictures before
 * it is shown regardless, in milliseconds; whatever has not loaded yet appears as it arrives. */
export const STAGE_REVEAL_TIMEOUT_MS = 8000;

/** How a scene's reveal ended: every first-frame picture loaded, at least one failed to load, or
 * the wait ran out first. */
export type RevealOutcome = "loaded" | "failed" | "timeout";

/** Orchestrates the render model over a DisplayBackend: layers, camera, grid, and
 * the store-driven reconciler. Framework- and Pixi-free (the backend is injected). */
export class RenderEngine implements SceneToolHost {
  /** The dirty-tracking-wrapped backend every reconciler/view/compositor/lighting object is
   * constructed against — see `wrapDirtyTracking`. `opts.backend` itself is never read again
   * after the constructor. */
  private readonly backend: DisplayBackend;
  /** Screen↔scene transform driving pan/zoom; pushed to the backend by {@link applyCamera}. */
  readonly camera = new Camera();
  /** Owns the mask/fog compositing target the backend renders; driven by
   * `renderVisibility`/`applyVisionSweep`. */
  readonly compositor: Compositor;
  /** Resolves the `CORE_LAYERS` z-order the backend's containers are created in (`start`). */
  private readonly layers = new LayerRegistry();
  /** Cosmetic band/tint overlay driven by `onSceneFrame`'s `toLighting` parse; independent of
   * the fog secrecy gate (`compositor`). */
  private readonly lighting: Lighting;
  /** Reassignable: the active scene's grid drives snapping + lines. */
  private grid: Grid;
  /** The scene's stored grid spec, as last passed to the constructor or `setGrid`; the active
   * `grid` is this stored spec with the preview's cell size laid over it while a preview is open. */
  private gridSpec: GridSpec;
  /** The open grid-edit draft, or `null`; see `previewGrid`. */
  private gridPreview: GridPreview | null = null;
  /** The active grid's line opacity, `0..1`; 0 draws no grid lines. */
  private gridOpacity: number;
  /** Scene-level snap-to-grid toggle; default enabled. Disabled makes `snap`
   * identity — grid RENDERING is unaffected, only the snap call chain every tool inherits
   * via `ctx.scene.snap`. */
  private snapEnabled = true;
  /** Which lattice point `snap` resolves to while `snapEnabled` — `"center"` (default) via
   * `Grid.snap`, `"vertex"` via `Grid.snapVertex`, `"edge"` via `Grid.snapEdge`. An orthogonal axis to `snapEnabled`:
   * the mode selects the snap TARGET, never whether a snap happens. Pushed by the host
   * through {@link setSnapMode}; every `ctx.scene.snap` caller inherits it. */
  private snapMode: SnapMode = "center";
  /** The easing curve the world's token-move animation resolved to ({@link setAnimation});
   * camera pans reuse it so a world's chosen move easing governs both. */
  private animationEasing: EasingMode = "easeInOut";
  /** Diffs the store's `scene`/background doc into backend nodes; one of the six views
   * {@link start}/{@link reapplyViewedScene} re-run per store commit or scene switch. */
  private readonly reconciler: SceneReconciler;
  /** Doc→sprite reconciler + tween driver for `token` docs; also backs the drag/animation
   * `SceneToolHost` methods (`setDraggingToken`, `animateAlongPath`, `animateSamples`). */
  private readonly tokens: TokenView;
  /** Doc→shape reconciler for `drawing` docs. */
  private readonly drawings: DrawingView;
  /** Doc→shape reconciler for `template` docs. */
  private readonly templates: TemplateView;
  /** Doc→shape reconciler for `wall` docs. */
  private readonly walls: WallView;
  /** Doc→shape reconciler for `region` docs. */
  private readonly regions: RegionView;
  /** Doc→shape reconciler for `light` docs (GM authoring markers). */
  private readonly lights: LightView;
  /** Transient ping-ring state, ticked each frame; drives `DisplayBackend.drawPings`. */
  private readonly pings = new PingView();
  /** Whether ping rings were drawn last frame, so the ticker stops redrawing once idle. */
  private pingsActive = false;
  /** Transient emote-glyph state, ticked each frame; drives `DisplayBackend.drawEmotes`. */
  private readonly emotes = new EmoteView();
  /** Doc→VFX reconciler + one-shot player; tracks emitters via `tokens.transformOf`/`specOf`. */
  private readonly vfxView: VfxView;
  /** Last count reported to `onVfxChanged`, so the host is notified only on an actual change
   * (mirrors `pingsActive`/`emotesActive`'s change-gated redraw pattern). */
  private lastVfxCount = 0;
  /** Whether emote glyphs were drawn last frame, so the ticker stops redrawing once idle. */
  private emotesActive = false;
  /** Remote shared-ruler state, ticked each frame; drives `DisplayBackend.drawRulers`. */
  private readonly remoteRulers = new RemoteRulerView();
  /** Whether remote rulers were drawn last frame, so the ticker stops redrawing once idle. */
  private rulersActive = false;
  /** Resolved grid line color (0xRRGGBB) — `opts.gridColor`, or the default slate.
   * Reassignable at runtime via {@link RenderEngine.setThemeColors} (a theme swap). */
  private gridColor: number;
  /** The authored play-area size whose outline is shown, or `null` for none; set by
   * {@link setAuthoredBounds}. */
  private authoredBounds: {
    /** Authored width, in grid cells. */
    width: number;
    /** Authored height, in grid cells. */
    height: number;
  } | null = null;
  /** Current CSS-pixel viewport size, set by {@link setViewport}; feeds the visible-scene-rect
   * computation in {@link redrawGrid}. */
  private viewport = { width: 0, height: 0 };
  /** The store-subscription teardown installed by {@link start}; `null` before `start` runs or
   * after {@link destroy}. */
  private unsubscribe: (() => void) | null = null;
  /** The active `vision`-channel subscription handle, re-established by `subscribeVision` on
   * every `viewAsUser` change; `null` when unsubscribed. */
  private sceneSub: SceneSubscription | null = null;
  /** Active canvas tool (null = camera owns all gestures). */
  private activeTool: SceneTool | null = null;
  /** Gesture ownership for the in-flight pointer drag: a tool claimed the down, or
   * the camera is panning. Both false between gestures. */
  private toolGesture = false;
  /** Whether the camera currently owns the in-flight pointer gesture (mutually exclusive with
   * `toolGesture`). */
  private panning = false;
  /** The previous pointer position for the in-flight camera pan, in screen coordinates. */
  private lastPan: Point = { x: 0, y: 0 };
  /** The pointer that owns the in-flight gesture; events from other pointers
   * (multi-touch / pen+mouse) are ignored until it ends. Single-pointer by design. */
  private activePointerId: number | null = null;
  /** Deferred visibility frame held behind the appliedSeq watermark. Caches the RAW payload (not a
   * pre-filtered VisibilityInput): `toVisibility` is re-run at flush time against the THEN-current
   * viewed scene, so a scene switch between defer and flush cannot paint a stale scene's fog holes
   * onto the newly-viewed one (fog secrecy gate — fail closed). */
  private pendingDerived: {
    /** The deferred frame's raw, unparsed payload. */
    payload: unknown;
    /** The deferred frame's `computedAtSeq`. */
    seq: number;
  } | null = null;
  /** Highest computed_at_seq applied to the mask; guards against regressing to an
   * older derived frame (latest-wins). */
  private lastAppliedSeq = -1;
  /** Whether `lastInput` is the vision of the viewed scene: a `vision` frame has been received
   * (applied or still watermark-deferred), or a scene switch re-filtered a cached unfogged payload.
   * A fogged viewer's fit waits for it so it never fits to the pre-frame `mode:"all"` default or to
   * the previous scene's fog. {@link reapplyViewedScene} resets it. */
  private visionSeen = false;
  /** The scene id the camera was last auto-fitted to, so each viewed scene fits once. */
  private fittedScene: string | null = null;
  /** The background asset id of the viewed scene when {@link fittedScene} was fitted; a change refits. */
  private fittedBackground: string | null = null;
  /** The last derived visibility, re-rendered when the GM fog preview toggles. */
  private lastInput: VisibilityInput = { mode: "all", visible: [], explored: [], perceived: [] };
  /** Ids of tokens the latest applied `vision` frame reports as perceived ONLY through a
   * creature sense (tremorsense & kin), taken from the scene-filtered `VisibilityInput.perceived`.
   * Read by `TokenView.toSpec` through the constructor-injected lookup. Written only by
   * {@link applyDerived} and {@link reapplyViewedScene} — a vision sweep
   * (`applyVisionSweep`/`tickVisionSweep`) replaces the FOG input only and never touches this
   * set, so a perceived token stays raised above the fog for the whole sweep. */
  private perceived: ReadonlySet<string> = new Set();
  /** GM-only client preview: when true a no-fog (`mode:"all"`) frame renders as full fog, so the
   * GM can preview a vision-less player's view. Only ever ADDS fog to the GM's own view, client-only
   * with no server path — it can never reveal more than the frame already carries. */
  private fogPreview = false;
  /** GM see-as-player target: the user whose vision the `vision` subscription requests, or
   * null for the GM's own view. The server gates + resolves it (a non-GM is rejected). */
  private viewAsUser: string | null = null;
  /** Active mover vision-sweep overrides, keyed by token id: while a mover's own
   * MoveStream plays, the `moverVision` sample with the greatest `tMs <= elapsed` feeds the fog,
   * bypassing `lastInput`. Keyed (mirrors `TokenAnimator.samplesAnim`) so a second concurrent sweep
   * for a DIFFERENT token cannot clobber an in-flight one; when non-empty, ALL active sweeps'
   * chosen samples are unioned into the rendered visible set. Empty when no sweep is in flight
   * (observers never populate this — `animateSamples` only starts a sweep when `moverVision` is
   * non-empty, and only the mover's own MoveStream carries a non-null `moverVision`, because the
   * server's per-recipient egress clip omits it for observers). */
  private readonly visionSweeps = new Map<
    string,
    {
      /** The sweep's ordered vision samples. */
      samples: MoveVisionSample[];
      /** Milliseconds elapsed since the sweep started. */
      elapsed: number;
      /** The sweep's total duration, in ms (mirrors the MoveStream's `durationMs`). */
      durationMs: number;
    }
  >();
  /** Active carried-light sweeps, keyed by token id — the lighting twin of `visionSweeps`.
   * While non-empty, `Lighting` paints the committed frame unioned with every sweep's chosen
   * sample (`applyLightSweep`). A committed lighting frame arriving meanwhile APPLIES at once
   * except for each sweep's `endKeys` — the cells its torch's LAST sample lights — which stay
   * at their pre-sweep values (`lightingBeforeLightSweep`, `holdLightingCells`) until the
   * sweep ends: the post-commit rebroadcast already carries the light at its FINAL position,
   * and painting those cells mid-walk would show the corridor's far end lit before the torch
   * gets there, while an unrelated change the same frame carries must not wait for the walk.
   * Any recipient may populate this — the mover, a GM, or an observer whose vision the glow
   * reached (`MoveStream.mover_light`). */
  private readonly lightSweeps = new Map<
    string,
    {
      /** The sweep's ordered light samples. */
      samples: MoveLightSample[];
      /** Milliseconds elapsed since the sweep started. */
      elapsed: number;
      /** The sweep's total duration, in ms: the MoveStream's `durationMs`, extended to the last
       * admitted light sample's `tMs` — an observer's clipped duration can end before a still-
       * admitted glow does. */
      durationMs: number;
      /** The `"i,j"` keys of the cells the sweep's LAST sample lights (`lightSampleCellKeys`)
       * — held at their pre-sweep committed values while the sweep plays. */
      endKeys: ReadonlySet<string>;
    }
  >();
  /** The last parsed lighting input for the viewed scene (`toLighting`), always applied
   * through `applyCommittedLighting` (which holds a light sweep's end cells, never the whole
   * frame). `null` = no overlay (GM `mode:"all"`, or no frame yet); a light sweep has no
   * darkness model to lift then and paints nothing. */
  private lastLightingInput: LightingInput | null = null;
  /** The committed lighting in force when the first active light sweep began — the source of
   * the held `endKeys` cells while any light sweep plays (`holdLightingCells`). Cleared when
   * the last light sweep ends. */
  private lightingBeforeLightSweep: LightingInput | null = null;
  /** The committed lighting in force when the viewer's own vision sweep began (`animateSamples`
   * with `moverVision`), unioned with every newer committed frame for as long as a vision
   * sweep plays (`applyCommittedLighting`): the post-move frame lights the cells seen from the
   * STOP, this one the cells seen from the START, and the sweeping line of sight runs between
   * them. Cleared when the last vision sweep ends. */
  private lightingBeforeSweep: LightingInput | null = null;
  /** Resolved viewed scene, deferring to `resolveViewedScene` when the host supplies no
   * `RenderEngineOpts.viewedSceneId`. The single definition every view + reconciler + fog filter reads.
   * @returns The viewed scene's document id, or `null` when no scene document exists yet.
   * @example
   * ```
   * // private field; not part of the public API
   * const sceneId = this.viewedScene();
   * ```
   */
  private readonly viewedScene = (): string | null =>
    this.opts.viewedSceneId?.() ?? resolveViewedScene(this.opts.store);
  /** Resolved viewed level, falling back to `null` (every level) so pre-levels tests/hosts are
   * unaffected. The single definition every level-scoped view reads.
   * @returns The viewed level id, or `null` for every level.
   * @example
   * ```
   * // private field; not part of the public API
   * const levelId = this.viewedLevel();
   * ```
   */
  private readonly viewedLevel = (): string | null => this.opts.viewedLevel?.() ?? null;
  /** Whether the wall layer draws every wall: the viewed scene's `wallsVisible` is `true`, or the
   * active tool reveals walls (`SceneTool.revealsWalls`, set only by the GM-only wall tool). An
   * absent scene or flag is off, and the layer then draws door walls only. Reads the scene document, so a flag edit reaches the layer through the
   * store subscription's `walls.reconcile()`.
   * @returns `true` when the wall layer draws every wall.
   * @example
   * ```ts
   * const drawn = this.wallsShown();
   * ```
   */
  private readonly wallsShown = (): boolean => {
    const id = this.viewedScene();
    const scene = id === null ? undefined : this.opts.store.get(id);
    return sceneShowsWalls(scene?.engine as SceneEngine | undefined) || this.activeTool?.revealsWalls === true;
  };
  /** Resolves the live per-device performance budget. Absent `opts.performance` ⇒
   * `PRESETS.quality` with `idleSkip: false` (legacy/test callers keep today's unconditional
   * per-tick render).
   * @returns The current effective `PerformanceSettings`.
   * @example
   * ```
   * // private field; not part of the public API
   * const settings = this.perf();
   * ```
   */
  private readonly perf = (): PerformanceSettings =>
    this.opts.performance?.() ?? { ...PRESETS.quality, idleSkip: false };
  /** Set by the dirty-tracking backend wrapper on every draw call; consumed and cleared by the
   * idle-skip ticker branch. Starts `true` so the very first tick always renders. */
  private dirty = true;
  /** The viewed scene id the current reveal wait belongs to; `undefined` before the first arm. */
  private revealScene: string | null | undefined = undefined;
  /** Bumped on every arm and on destroy; a settle or timeout carrying an older value is stale. */
  private revealGen = 0;
  /** The pending `STAGE_REVEAL_TIMEOUT_MS` timer of the current reveal wait, if any. */
  private revealTimer: ReturnType<typeof setTimeout> | null = null;
  /** Listeners registered through `onReveal`. */
  private readonly revealListeners = new Set<(outcome: RevealOutcome) => void>();
  /** Listeners registered through `onHold`. */
  private readonly holdListeners = new Set<() => void>();
  /** EMA-smoothed ticker rate, `null` until the first sample (its own doc names the smoothing
   * window: ~30 ticks). */
  private statsFpsEma: number | null = null;
  /** Milliseconds the last actual `backend.render()` call took; `0` until the first render. */
  private statsFrameMs = 0;
  /** Milliseconds accumulated since the last `onStats` push — throttles the hook to at most
   * 4×/s regardless of ticker rate. */
  private statsElapsedSinceEmit = 0;
  /** The budget snapshot last applied to the backend — diffed ONCE per tick so every
   * live-applied budget key (frame cap, render scale, lighting mode, tokenFx, and any future
   * key) reacts through this ONE comparison site rather than each growing its own
   * change-detection field. Seeded by `start` (which pushes the initial budget itself, before
   * the first frame); `null` only before then. */
  private lastPerf: PerformanceSettings | null = null;
  /** The last vision payload received, re-projected onto a new viewed scene by
   * `reapplyViewedScene` (a scene switch has no new server frame — `activeScene`/roam are
   * client-local). Undefined until the first frame. */
  private lastRawPayload: unknown = undefined;

  /** Builds the camera, grid, doc-type views (tokens/drawings/templates/walls/regions),
   * compositor, and lighting model from `opts` — every one of these is constructed here,
   * eagerly, so calling a `SceneToolHost` method (`snap`, `setGrid`, `dispatchPointerDown`,
   * …) before {@link start} never fails from a missing field. `opts.backend` is wrapped in
   * `wrapDirtyTracking` (the idle-skip dirty flag's one seam) and handed to every constructed
   * sub-object as `this.backend`. It also registers a content-changed listener on the backend
   * (`setContentChangedListener`) that marks the engine dirty, so a texture or frame attach that
   * resolves after its draw call still repaints an idle-skipping frame loop. No layer containers are
   * created and no reconcile pass runs yet; call `start()` once to make output visible.
   * @param opts Backend, document source, and grid to render; see {@link RenderEngineOpts}.
   * @example
   * ```ts
   * import { RenderEngine, type RenderEngineOpts } from "@shadowcat/render";
   *
   * declare const opts: RenderEngineOpts;
   * const engine = new RenderEngine(opts);
   * ```
   */
  constructor(private readonly opts: RenderEngineOpts) {
    this.backend = wrapDirtyTracking(opts.backend, () => { this.dirty = true; });
    // A texture attach that resolves after its draw call is not a synchronous backend call, so
    // `wrapDirtyTracking` never sees it; the backend reports it through this listener instead.
    opts.backend.setContentChangedListener?.(() => { this.dirty = true; });
    this.gridSpec = opts.grid;
    this.grid = new Grid(opts.grid);
    this.gridOpacity = opts.grid.opacity ?? DEFAULT_GRID_OPACITY;
    this.gridColor = opts.gridColor ?? 0x3a3a4a;
    this.reconciler = new SceneReconciler(opts.store, opts.assets, this.backend, this.viewedScene, this.viewedLevel);
    this.tokens = new TokenView(opts.store, opts.assets, this.backend, this.viewedScene, this.viewedLevel, () => opts.footprints?.() ?? EMPTY_FOOTPRINTS, () => this.perceived, opts.selectedTokens, () => opts.ghostOtherLevels?.() ?? false, () => this.perf().tokenFx, () => this.perf().reducedMotion, opts.facingWedgeVisible, {
      lookup: () => opts.bars?.() ?? EMPTY_BARS,
      enabled: () => this.perf().nameplatesAndBars,
      fallbackLabel: () => opts.nameplateFallbackLabel?.() ?? "",
    }, opts.ownerRing);
    this.tokens.setWorldUnitsPerCell(this.grid.worldUnitsPerCell());
    if (opts.defaultTokenArtSvg !== undefined) this.backend.setDefaultTokenArt?.(opts.defaultTokenArtSvg);
    if (opts.mutedColor !== undefined) this.tokens.setDefaultArtColor(opts.mutedColor);
    this.vfxView = new VfxView(
      opts.store,
      this.backend,
      this.viewedScene,
      this.viewedLevel,
      (id) => opts.vfxAssets?.(id) ?? null,
      (id) => this.tokens.transformOf(id),
      (id) => this.tokens.specOf(id),
      // The SAME per-tick read-fresh budget seam `TokenView` already uses — one perf source,
      // never a second getter pair for the same value.
      () => this.perf().vfx,
      () => this.perf().reducedMotion,
    );
    this.drawings = new DrawingView(opts.store, this.backend, this.viewedScene, this.viewedLevel);
    this.templates = new TemplateView(opts.store, this.backend, this.viewedScene, this.viewedLevel);
    this.walls = new WallView(opts.store, this.backend, this.viewedScene, this.viewedLevel, this.wallsShown);
    this.regions = new RegionView(opts.store, this.backend, this.viewedScene, this.viewedLevel, (id) => this.tokens.transformOf(id));
    this.lights = new LightView(opts.store, this.backend, this.viewedScene, this.viewedLevel);
    this.compositor = new Compositor(this.backend, () => this.opts.onVisibilityApplied?.());
    this.lighting = new Lighting(this.backend, (frame) => opts.onLightingApplied?.(frame, this.lightSweeps.size > 0), opts.visionTreatments);
  }

  /** Wires the engine to its backend and store. In order: creates the backend's layer
   * containers in the {@link CORE_LAYERS} z-order (currently the only layers `start()` ever
   * requests — the private `layers` registry has no public passthrough on `RenderEngine` for
   * a module to splice in a fractional-order layer of its own yet); pushes the initial camera
   * transform and draws the grid; runs one reconcile pass over every doc-type view so the
   * current scene renders synchronously, without waiting for a store event; subscribes to
   * further store changes (each one re-reconciles every view, then flushes any deferred
   * derived-vision frame); starts the backend's per-frame ticker (token tween, lighting fade,
   * vision-sweep advance, ping rings, the performance-budget push and the idle-skip render
   * decision — see the ticker body); renders one initial frame immediately (consuming the
   * dirty state the reconciles raised); and opens the `vision` subscription. Call exactly once
   * per engine instance. Every field a `SceneToolHost` method reads is already constructed
   * before `start()` runs (see the constructor) — no `RenderEngine` method of its own depends on
   * `start()` having run — but no scene document has been reconciled into a render node yet, so
   * a method that would otherwise touch one (e.g. `animateAlongPath` on a token not yet
   * reconciled) has nothing to act on until the first reconcile pass above completes.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.start();
   * ```
   */
  start(): void {
    this.backend.ensureLayers(this.layers.orderedIds());
    this.applyCamera();
    this.reconciler.reconcile();
    this.tokens.reconcile();
    this.vfxView.reconcile();
    this.drawings.reconcile();
    this.templates.reconcile();
    this.walls.reconcile();
    this.regions.reconcile();
    this.lights.reconcile();
    this.armReveal();
    this.unsubscribe = this.opts.store.subscribe(() => {
      this.reconciler.reconcile();
      this.tokens.reconcile();
      this.vfxView.reconcile();
      this.drawings.reconcile();
      this.templates.reconcile();
      this.walls.reconcile();
      this.regions.reconcile();
      this.lights.reconcile();
      this.armReveal();
      this.flushPendingDerived();
    });
    this.backend.startTicker((dt) => {
      this.fitOnFirstFrame();
      // Camera tween first, so a tracked token's pan reads the position the token animator
      // advanced on the PREVIOUS tick and then both land in this frame's render together.
      if (this.camera.tick(dt, this.viewport)) this.applyCamera();
      this.tokens.tick(dt);
      // After the token tween so an anchored region reads this frame's carrier transform.
      this.regions.tick();
      this.vfxView.tick(dt);
      const vfxCount = this.vfxView.count();
      if (vfxCount !== this.lastVfxCount) {
        this.lastVfxCount = vfxCount;
        this.opts.onVfxChanged?.(vfxCount);
      }
      this.lighting.tick(dt);
      this.tickVisionSweep(dt);
      this.tickLightSweep(dt);
      const rings = this.pings.tick(dt);
      // Redraw only while rings live (plus one final clear when they expire).
      if (rings.length > 0 || this.pingsActive) {
        this.backend.drawPings(rings);
        this.pingsActive = rings.length > 0;
      }
      const glyphs = this.emotes.tick(dt);
      // Redraw only while glyphs live (plus one final clear when they expire).
      if (glyphs.length > 0 || this.emotesActive) {
        this.backend.drawEmotes(glyphs);
        this.emotesActive = glyphs.length > 0;
      }
      const rulers = this.remoteRulers.tick(dt);
      // Redraw only while remote rulers live (plus one final clear when they empty).
      if (rulers.length > 0 || this.rulersActive) {
        this.backend.drawRulers(rulers);
        this.rulersActive = rulers.length > 0;
      }
      const perf = this.perf();
      const lastPerf = this.lastPerf;
      // Snapshot, never the getter's own reference: a host whose getter returns one cached,
      // later-mutated object would otherwise alias `lastPerf` and every change would compare
      // equal to itself.
      this.lastPerf = { ...perf };
      const frameCapValue = fpsCapToTickerValue(perf.fpsCap);
      if (lastPerf === null || frameCapValue !== fpsCapToTickerValue(lastPerf.fpsCap)) {
        this.backend.setFrameCap(frameCapValue);
      }
      if (lastPerf === null || perf.renderScale !== lastPerf.renderScale) {
        // `PixiBackend.setRenderScale` reallocates the canvas backing store (blanking it), and
        // the wrapper deliberately does not dirty-track the call — mark dirty here or an idle
        // engine would never repaint the cleared canvas.
        this.dirty = true;
        this.backend.setRenderScale(perf.renderScale);
      }
      if (lastPerf === null || perf.textureBudgetBytes !== lastPerf.textureBudgetBytes) {
        this.backend.setTextureBudget(perf.textureBudgetBytes);
      }
      // Live budget flips: the overlay and the token projection must react on THIS tick, not on
      // the next committed frame / document commit (which may never come).
      if (lastPerf !== null && perf.lighting !== lastPerf.lighting) this.applyCommittedLighting();
      if (lastPerf !== null && (perf.tokenFx !== lastPerf.tokenFx || perf.nameplatesAndBars !== lastPerf.nameplatesAndBars)) this.tokens.reconcile();
      // Same live-flip shape for the VFX budget: a `vfx` knob toggle re-runs the view's
      // reconcile on this tick (it reads the flag fresh and tears every node down when off).
      if (lastPerf !== null && perf.vfx !== lastPerf.vfx) this.vfxView.reconcile();
      // A reduced-motion flip likewise re-derives every emitter's loop/freeze state on this
      // tick (the backend's source-key short-circuit lets the loop flag through — see
      // `PixiBackend.setVfx`).
      if (lastPerf !== null && perf.reducedMotion !== lastPerf.reducedMotion) this.vfxView.reconcile();
      if (dt > 0) {
        const sample = 1000 / dt;
        const alpha = 2 / 31; // EMA over ~30 ticks
        this.statsFpsEma = this.statsFpsEma === null ? sample : alpha * sample + (1 - alpha) * this.statsFpsEma;
      }
      const animationsInFlight = this.tokens.hasAnimatedVisual() || this.vfxView.count() > 0;
      if (!perf.idleSkip || this.dirty || animationsInFlight) {
        // `globalThis.performance` is the ambient Web Performance API (a monotonic clock), not a
        // settings object — the explicit `globalThis.` prefix keeps it unshadowable.
        const t0 = globalThis.performance?.now?.() ?? Date.now();
        this.backend.render();
        this.dirty = false;
        this.statsFrameMs = (globalThis.performance?.now?.() ?? Date.now()) - t0;
      }
      this.statsElapsedSinceEmit += dt;
      if (this.statsElapsedSinceEmit >= 250) {
        this.statsElapsedSinceEmit = 0;
        this.opts.onStats?.({ fps: Math.round(this.statsFpsEma ?? 0), frameMs: this.statsFrameMs });
      }
    });
    // A `lighting: "off"` budget never forwards a committed frame (`applyCommittedLighting`'s
    // first branch) — apply it once here so the overlay starts cleared rather than waiting for
    // the first committed lighting event to reach that branch. The `setLighting` this pushes
    // marks the dirty flag, which the initial render below consumes.
    if (this.perf().lighting === "off") this.applyCommittedLighting();
    // Apply the initial budget BEFORE the first frame: pushing the cap and scale here (rather
    // than on the first tick) means the initial render below already draws at the right
    // resolution, and seeding `lastPerf` means the ticker's per-tick diff fires only on a
    // genuine CHANGE — a redundant re-push of an unchanged render scale would needlessly
    // reallocate (and blank) the backing store after the canvas was already painted.
    const initialPerf = this.perf();
    this.backend.setFrameCap(fpsCapToTickerValue(initialPerf.fpsCap));
    this.backend.setRenderScale(initialPerf.renderScale);
    this.backend.setTextureBudget(initialPerf.textureBudgetBytes);
    this.lastPerf = { ...initialPerf }; // snapshot, not the getter's reference — see the ticker
    // One unconditional initial frame: the reconciles above pushed every initial draw (each one
    // marked the dirty flag through `wrapDirtyTracking`). Rendering now — rather than waiting
    // for the first ticker callback — paints the scene immediately and consumes that initial
    // dirty state, so the ticker's idle-skip accounting starts clean.
    const t0 = globalThis.performance?.now?.() ?? Date.now();
    this.backend.render();
    this.dirty = false;
    this.statsFrameMs = (globalThis.performance?.now?.() ?? Date.now()) - t0;
    this.subscribeVision();
  }

  /** (Re)establish the `vision` subscription for the current `viewAsUser` (per-recipient visibility
   * polygons, or `mode:"all"` for the GM's own view).
   * @example
   * ```
   * // private method; not part of the public API
   * this.subscribeVision();
   * ```
   */
  private subscribeVision(): void {
    if (!this.opts.subscribeScene) return;
    this.sceneSub?.unsubscribe();
    const level = this.viewedLevel();
    const subOpts = {
      ...(this.viewAsUser ? { asUser: this.viewAsUser } : {}),
      ...(level !== null ? { level } : {}),
    };
    this.sceneSub = this.opts.subscribeScene(
      "vision",
      (f) => this.onSceneFrame(f),
      Object.keys(subOpts).length > 0 ? subOpts : undefined,
    );
  }

  /** Re-establishes the `"vision"` subscription with the current {@link RenderEngineOpts.viewedLevel}
   * and redraws the background picture for that level (`viewedBackground`). Unlike a scene switch
   * (`reapplyViewedScene`), a level change alters what the SERVER
   * computes for explored-fog accumulation/emission, so the wire subscription itself must
   * re-issue, not merely re-filter a cached payload. Resets the mask watermark first, mirroring
   * {@link setViewAsUser}: a level switch is a fresh stream whose first frame must apply even at
   * an unchanged world seq — without the reset, `onSceneFrame` can drop that first frame as a
   * stale duplicate (`computedAtSeq <= lastAppliedSeq`), leaving the previous level's vision/fog
   * rendered until an unrelated mutation eventually bumps the seq. Call this whenever the host's
   * viewed level changes (Stage's reactive effect on `ctx.viewedLevel`).
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.reapplyViewedLevel();
   * ```
   */
  reapplyViewedLevel(): void {
    this.lastAppliedSeq = -1;
    this.pendingDerived = null;
    this.subscribeVision();
    this.reconciler.reconcile();
  }

  /** GM see-as-player: re-subscribe the vision channel viewing as `userId` (null = the GM's
   * own view). Resets the mask watermark so the new view's first frame applies even at the same
   * world seq — a view switch is a fresh stream, not a regression of the same one.
   * @param userId The user whose vision to view as, or `null` to revert to the GM's own view.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.setViewAsUser("00000000-0000-0000-0000-000000000001"); // see-as
   * engine.setViewAsUser(null); // revert to the GM's own view
   * ```
   */
  setViewAsUser(userId: string | null): void {
    if (userId === this.viewAsUser) return;
    this.viewAsUser = userId;
    this.lastAppliedSeq = -1;
    this.pendingDerived = null;
    this.subscribeVision();
  }

  /** Handles one `vision` channel frame: drops it if superseded (monotonic `computedAtSeq`,
   * latest wins), applies lighting eagerly (cosmetic, unwatermarked), and either applies the
   * fog immediately or defers it behind `store.appliedSeq` — see the inline comments for the
   * per-branch reasoning; this is the fog-secrecy watermark gate `flushPendingDerived` later
   * resolves.
   * @param frame The subscription frame.
   * @param frame.payload The opaque `vision` payload — parsed by `toVisibility`/`toLighting`.
   * @param frame.computedAtSeq The server document-seq this frame is valid as of; monotonic
   * per channel.
   * @example
   * ```
   * // private method; not part of the public API — invoked only as the `subscribeScene`
   * // callback for the "vision" channel
   * declare const payload: unknown;
   * this.onSceneFrame({ payload, computedAtSeq: 7 });
   * ```
   */
  private onSceneFrame(frame: {
    /** The opaque `vision` payload — parsed by `toVisibility`/`toLighting`. */
    payload: unknown;
    /** The server document-seq this frame is valid as of; monotonic per channel. */
    computedAtSeq: number;
  }): void {
    // Per-channel frames are monotonic in computed_at_seq and latest wins. Drop any
    // frame already superseded by an applied or a pending one — never regress the
    // mask to an older derived state (defends against out-of-order frame delivery).
    if (frame.computedAtSeq <= this.lastAppliedSeq) return;
    if (this.pendingDerived && frame.computedAtSeq <= this.pendingDerived.seq) return;
    this.lastRawPayload = frame.payload;
    this.visionSeen = true;
    // Lighting is cosmetic — applied eagerly here (monotonic order already honored by the
    // guards above), NOT held behind the appliedSeq watermark that fog uses for document
    // consistency. Exactly one retarget per non-dropped frame (a light sweep's end cells are
    // held, never the frame — see `lightSweeps`).
    this.retargetLighting(this.toLighting(frame.payload));
    if (this.opts.store.appliedSeq >= frame.computedAtSeq) {
      // Immediate: filter against the CURRENT viewed scene now (toVisibility reads viewedScene()).
      this.applyDerived(this.toVisibility(frame.payload), frame.computedAtSeq);
    } else {
      // Watermark defer: cache the RAW payload, never a pre-filtered VisibilityInput. A scene
      // switch (reapplyViewedScene) can change the viewed scene before this flushes, so re-run
      // toVisibility at flush time against the then-current scene (fog secrecy gate).
      this.pendingDerived = { payload: frame.payload, seq: frame.computedAtSeq };
    }
  }

  /** Applies a `pendingDerived` frame once `store.appliedSeq` catches up to its seq, re-filtering
   * the RAW payload against the CURRENT viewed scene at flush time (never the scene viewed when it
   * was deferred — see `pendingDerived`'s field doc). Also guards against re-applying a pending
   * entry a later immediate-apply frame already superseded (see `lastAppliedSeq`'s field doc) — a
   * pending entry is always cleared once the watermark condition is met, whether or not it ends up
   * applied. Called from the `store.subscribe` listener installed in `start()`, once per store
   * commit. No-op when no frame is pending or the watermark hasn't caught up yet.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from the store.subscribe
   * // listener installed in start()
   * this.flushPendingDerived();
   * ```
   */
  private flushPendingDerived(): void {
    const p = this.pendingDerived;
    if (p && this.opts.store.appliedSeq >= p.seq) {
      // Always clear the pending slot here — flushed or discarded, it must never linger past this
      // watermark check (a lingering entry is exactly the monotonicity hole this guard closes).
      this.pendingDerived = null;
      // Monotonicity guard: a newer frame may have taken the IMMEDIATE-apply branch in onSceneFrame
      // (its own computedAtSeq not ahead of appliedSeq at arrival) while this entry sat deferred,
      // advancing lastAppliedSeq PAST p.seq without touching pendingDerived. Applying this now would
      // regress the mask to a stale-but-superseded frame. Only a pending entry still newer than the
      // highest already-applied seq is live; anything else is discarded, never applied.
      if (p.seq > this.lastAppliedSeq) {
        // Re-filter the raw payload against the CURRENT viewed scene at flush time (not the scene
        // viewed when the frame was deferred): toVisibility reads this.viewedScene() internally, so a
        // deferred scene-A frame flushing after a switch to scene B yields scene B's fog, not A's.
        this.applyDerived(this.toVisibility(p.payload), p.seq);
      }
    }
  }

  /** Records a resolved `vision`-frame application and renders it. The sole write site for
   * `lastAppliedSeq`/`lastInput` reached from frame handling — both `onSceneFrame`'s immediate
   * branch and `flushPendingDerived`'s deferred branch funnel through here, so those two paths
   * can never disagree about which applied frame is current. Two other write sites exist
   * outside frame handling, neither a frame application: {@link setViewAsUser} resets
   * `lastAppliedSeq` to `-1` (a view-switch watermark reset) without touching `lastInput`, and
   * {@link reapplyViewedScene} writes `lastInput` directly (a scene-switch re-filter of the
   * already-cached raw payload) without touching `lastAppliedSeq`. Also re-projects the
   * creature-sense `perceived` id set into the token views: a derived frame carries no document
   * change, so without the reconcile here a perceived add/remove would wait for an unrelated
   * store commit to reach `PixiBackend.setToken`.
   * @param input The resolved `VisibilityInput` (already scene-filtered by `toVisibility`).
   * @param seq The frame's `computedAtSeq`, recorded as the new watermark.
   * @example
   * ```
   * // private method; not part of the public API
   * this.applyDerived({ mode: "masked", visible: [], explored: [], perceived: [] }, 7);
   * ```
   */
  private applyDerived(input: VisibilityInput, seq: number): void {
    this.lastAppliedSeq = seq;
    this.lastInput = input;
    this.visionSeen = true;
    this.perceived = new Set(input.perceived);
    this.tokens.reconcile();
    this.renderVisibility();
  }

  /** Apply the last derived visibility through the GM fog-preview override. Skips the actual
   * `compositor.setVisibility` call while a vision-sweep is in flight (`visionSweeps` non-empty):
   * a move commit's own server-recomputed vision broadcast (or any other scene update) would
   * otherwise clobber the sweep's progressive polygon until the next tick reasserts it — a visible
   * flicker. `lastInput` is still updated (and the host still notified) so the sweep's completion
   * (`tickVisionSweep`) reverts to the CURRENT derived vision, not a stale one.
   * @example
   * ```
   * // private method; not part of the public API
   * this.renderVisibility();
   * ```
   */
  private renderVisibility(): void {
    const eff: VisibilityInput =
      this.fogPreview && this.lastInput.mode === "all"
        ? { mode: "masked", visible: [], explored: [], perceived: [] }
        : this.lastInput;
    if (this.visionSweeps.size === 0) {
      this.compositor.setVisibility(eff);
      // The darkness overlay covers exactly the line of sight the fog clears: an in-sight cell
      // no lit-mask entry lights renders at the darkest band, never clear.
      this.lighting.setDarkness(eff.visible);
    }
    this.opts.onDerivedApplied?.(eff);
  }

  /** Whether the fog currently applied reveals a token at `at` — the same mask the canvas paints,
   * including a vision sweep's progressive polygon and the GM fog preview. DOM drawn near a token
   * (a chat bubble) gates on this so it never shows a position the canvas hides. A masked frame
   * with no visible polygons reveals nothing (see `isTokenRevealed`); before the first visibility
   * frame the compositor holds `mode: "all"` (no fog applied yet), so every token reads as
   * revealed until a frame arrives.
   * @param tokenId The token's document id.
   * @param at The token's scene-coordinate position.
   * @returns `true` when a viewer currently sees that position.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.isTokenRevealed("t1", { x: 150, y: 150 });
   * ```
   */
  isTokenRevealed(tokenId: string, at: Point): boolean {
    return isTokenRevealed(this.compositor.current(), tokenId, at);
  }

  /** GM-only: toggle the client-side fog preview. `on` renders a no-fog frame as full fog so the
   * GM can preview the player view. Client-only, with no server path; only adds fog to
   * the GM's own view, so it cannot leak.
   * @param on `true` to force a `mode:"all"` frame to render as full fog; `false` to render it as
   * received (no fog).
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.setFogPreview(true);
   * ```
   */
  setFogPreview(on: boolean): void {
    this.fogPreview = on;
    this.renderVisibility();
  }

  /** Re-project the render onto the CURRENT viewed scene after a client-local scene switch
   * (`activeScene` flip or GM roam — neither carries a new server frame). Re-runs background + all
   * doc views (their `parent_id` filter changed) and re-filters the last vision payload to the new
   * scene. Fog secrecy across the switch: a cached frame is re-filtered to the new scene, so only
   * that scene's polygons punch holes (a polygon tagged for another scene is dropped) — never the
   * prior scene's. With no cached frame yet (`lastRawPayload === undefined`) visibility is left
   * untouched; the initial `lastInput` default (`{mode:"all"}` = NO fog, the pre-vision bootstrap
   * reveal) stands until the first frame arrives. A frame deferred in `pendingDerived` caches the
   * raw payload and is likewise re-filtered against the then-current scene at flush time.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.reapplyViewedScene();
   * ```
   */
  reapplyViewedScene(): void {
    // Re-filter the cached raw payload FIRST: `TokenView.toSpec` reads the `perceived` set
    // through the injected lookup, so it must reflect the newly-viewed scene before the token
    // reconcile below runs.
    // A light sweep belongs to a token of the scene being left; it ends here so the newly
    // viewed scene's committed lighting applies at once rather than after the walk.
    if (this.lightSweeps.size > 0) {
      this.lightSweeps.clear();
      this.lighting.setSweep(null);
    }
    this.lightingBeforeLightSweep = null;
    this.lightingBeforeSweep = null;
    // Remote rulers belong to the scene being left; the next update for the newly viewed scene
    // redraws its own.
    this.remoteRulers.clearAll();
    if (this.lastRawPayload !== undefined) {
      this.retargetLighting(this.toLighting(this.lastRawPayload));
      this.lastInput = this.toVisibility(this.lastRawPayload);
      this.perceived = new Set(this.lastInput.perceived);
    }
    // A fogged viewer's fit waits for the new scene's own frame (the server recomputes vision when
    // the active scene changes). An unfogged payload (`mode:"all"`) is already complete for any
    // scene, and a GM roaming to another scene receives no new frame, so that fit must not wait.
    this.visionSeen = this.lastRawPayload !== undefined && this.lastInput.mode === "all";
    this.reconciler.reconcile();
    this.tokens.reconcile();
    this.vfxView.reconcile();
    this.drawings.reconcile();
    this.templates.reconcile();
    this.walls.reconcile();
    this.regions.reconcile();
    this.lights.reconcile();
    this.armReveal();
    if (this.lastRawPayload !== undefined) {
      this.renderVisibility();
    }
  }

  /** Re-project every token after a new `"footprints"` frame. A footprints frame carries no
   * document change, so the store commit that would otherwise drive a reconcile has already been
   * and gone (the server recomputes derived channels on a debounce AFTER the event that changed
   * them). Without this the canvas would keep drawing the previous extents until the next
   * unrelated store commit. Tokens only — no other view reads a footprint.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.reapplyFootprints();
   * ```
   */
  reapplyFootprints(): void {
    this.tokens.reconcile();
  }

  /** Re-project every token after a token-selection change. Selection is client-local UI state
   * (no document write), so the store subscription that drives reconciles never fires for it —
   * without this, the selection highlight fx would lag behind the click until the next unrelated
   * store commit. Tokens only — no other view reads the selection.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.reapplyTokenSelection();
   * ```
   */
  reapplyTokenSelection(): void {
    this.tokens.reconcile();
  }

  /** Re-project every token after a new `"bars"` frame. A bars frame carries no document change,
   * so no store commit drives a reconcile for it (the server recomputes derived channels after
   * the event that changed them). Tokens only — no other view reads a bar.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.reapplyBars();
   * ```
   */
  reapplyBars(): void {
    this.tokens.reconcile();
  }

  /** Clear the hovered token when the pointer leaves the canvas, so a `"hover"`-mode nameplate or
   * bar hides again. {@link dispatchPointerMove} sets the hovered token.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.clearHoveredToken();
   * ```
   */
  clearHoveredToken(): void {
    this.tokens.setHovered(null);
  }

  /** Parse a `vision` payload into a VisibilityInput. Fail CLOSED: fog is the only client-side
   * secrecy gate (the document layer still delivers non-`gm_only` token/wall positions to
   * players), so ONLY an explicit `{mode:"all"}` clears it and ONLY an explicit `{mode:"masked"}`
   * reveals the supplied polygons. Any other payload — missing, garbled, or unknown-mode
   * (protocol skew) — yields full fog (`{mode:"masked", visible:[]}`), revealing nothing.
   * `{mode:"masked", polygons:[{scene,points:[x,y,…]},…]}` → fog outside those polygons; empty ⇒
   * full fog. Each polygon is filtered to the active scene so a polygon for a token in another
   * scene cannot punch a hole into this scene's fog (scene coordinates are scene-local and reused
   * across scenes). The `perceived` key (`[{scene, tokens:[id,…]}]`, creature-sense-only token
   * ids) gets the same active-scene filter and the same fail-closed default: missing or garbled
   * ⇒ an empty list, never a widened render.
   * @param payload The raw `vision` channel payload — untyped: this layer trusts nothing about
   * its shape and validates every field structurally below.
   * @returns A `VisibilityInput` scene-filtered against {@link viewedScene}; full fog
   * (`{mode:"masked", visible:[], explored:[], perceived:[]}`) on any missing, garbled, or
   * unknown-mode input.
   * @example
   * ```
   * // private method; not part of the public API
   * const input = this.toVisibility({ mode: "all" }); // {mode:"all", visible:[], explored:[], perceived:[]}
   * ```
   */
  private toVisibility(payload: unknown): VisibilityInput {
    const p = payload as
      | {
          /** `"all"` or `"masked"` — see the method doc for the fail-closed default. */
          mode?: string;
          /** Per-token visible-polygon groups (only meaningful when `mode:"masked"`). */
          polygons?: {
            /** The scene id this polygon group belongs to — filtered against the active scene. */
            scene?: string;
            /** The level id this polygon group's source occupies (`""` = ground/a level-less
             * scene) — filtered against {@link viewedLevel} so a source on another floor of
             * the same scene cannot punch a fog hole on this one. */
            level?: string;
            /** Flat `[x0,y0,x1,y1,…]` polygon points. */
            points?: number[];
          }[];
          /** Per-token explored-cell groups (the persistent memory layer). */
          explored?: {
            /** The scene id this cell group belongs to — filtered against the active scene. */
            scene?: string;
            /** World-unit length of one cell's edge — see `cellsToRects`. */
            cell?: number;
            /** Flat `[i0,j0,i1,j1,…]` cell-index pairs — see `cellsToRects`. */
            cells?: number[];
          }[];
          /** Per-scene creature-sense (tremorsense & kin) token-id groups — see the method doc. */
          perceived?: {
            /** The scene id this id group belongs to — filtered against the active scene. */
            scene?: string;
            /** Token ids perceived only through a creature sense in that scene. */
            tokens?: unknown[];
          }[];
        }
      | null
      | undefined;
    if (p?.mode === "all") return { mode: "all", visible: [], explored: [], perceived: [] };
    // Garbled/missing/unknown mode → full fog. Only a well-formed `masked` payload reveals.
    if (p?.mode !== "masked") return { mode: "masked", visible: [], explored: [], perceived: [] };
    const activeScene = this.viewedScene();
    const activeLevel = this.viewedLevel() ?? "";
    const polygons = Array.isArray(p.polygons) ? p.polygons : [];
    const visible = polygons
      .filter(
        (g): g is {
          /** The scene id this polygon group belongs to. */
          scene?: string;
          /** The level id this polygon group's source occupies. */
          level?: string;
          /** Flat `[x0,y0,x1,y1,…]` polygon points (validated `>= 6`, i.e. ≥3 vertices). */
          points: number[];
        } =>
          !!g &&
          g.scene === activeScene &&
          (g.level ?? "") === activeLevel &&
          Array.isArray(g.points) &&
          g.points.length >= 6,
      )
      .map((g) => ({ points: g.points }));
    // `explored` is the dimmed memory layer: scene-tagged cell sets rasterized to rect polygons,
    // filtered to the active scene (cross-scene guard, like `visible`). Missing/garbled → no
    // explored (fail-safe: more fog, never less).
    const exploredGroups = Array.isArray(p.explored) ? p.explored : [];
    const explored = exploredGroups
      .filter(
        (g): g is {
          /** The scene id this cell group belongs to. */
          scene?: string;
          /** World-unit length of one cell's edge. */
          cell: number;
          /** Flat `[i0,j0,i1,j1,…]` cell-index pairs. */
          cells: number[];
        } =>
          !!g &&
          g.scene === activeScene &&
          typeof g.cell === "number" &&
          g.cell > 0 &&
          Array.isArray(g.cells),
      )
      .flatMap((g) => cellsToRects(g.cells, this.grid));
    // `perceived` ids get the same active-scene filter as `visible`/`explored`; missing/garbled
    // groups → no perceived ids (fail-safe: fewer reveals, never more). Non-string ids are
    // dropped individually rather than failing the whole group — either way the result only
    // ever under-collects.
    const perceivedGroups = Array.isArray(p.perceived) ? p.perceived : [];
    const perceived = perceivedGroups
      .filter(
        (g): g is {
          /** The scene id this id group belongs to. */
          scene?: string;
          /** Token ids perceived only through a creature sense in that scene. */
          tokens: unknown[];
        } => !!g && g.scene === activeScene && Array.isArray(g.tokens),
      )
      .flatMap((g) => g.tokens.filter((t): t is string => typeof t === "string"));
    return { mode: "masked", visible, explored, perceived };
  }

  /** Parse the `vision` payload's lighting dimension into a LightingInput for the ACTIVE scene, or
   * null. Lighting is COSMETIC — fog (toVisibility) is the secrecy gate — so any non-masked,
   * missing, or malformed input yields null (no overlay), never an over/under-reveal. Mirrors
   * toVisibility's active-scene filter so a lit set for a token in another scene cannot tint
   * this scene.
   * @param payload The raw `vision` channel payload — the same untyped value `toVisibility` reads.
   * @returns The active scene's `LightingInput`, or `null` when the payload is non-`masked`,
   * missing a `lit` array, or has no group tagged for the active scene.
   * @example
   * ```
   * // private method; not part of the public API — see toLightingForTest for the exposed seam
   * const lighting = this.toLighting({ mode: "all" }); // null (not "masked")
   * ```
   */
  private toLighting(payload: unknown): LightingInput | null {
    const p = payload as {
      /** `"masked"` required — anything else yields no overlay (see the method doc). */
      mode?: string;
      /** Gradation bands, brightest-first. */
      bands?: {
        /** Band name (e.g. `"bright"`, `"dim"`, `"dark"`). */
        name?: string;
        /** Band floor — the minimum [0,1] illumination value admitting this band; mirrors
         * `scene::lighting::Band.min_illumination`, wire-keyed `min` by `compute_derived`. */
        min?: number;
      }[];
      /** `renderHints` lookup table of tagged `RenderHint` objects; indexed by a cell's packed
       * `hint` field. Each entry is narrowed by `parseRenderHint`. */
      renderHints?: unknown[];
      /** Per-token lit-cell groups. */
      lit?: {
        /** The scene id this cell group belongs to. */
        scene?: string;
        /** The level id this cell group's source occupies (`""` = ground/a level-less scene) —
         * filtered against {@link viewedLevel}, mirroring `toVisibility`'s `polygons` filter. */
        level?: string;
        /** World-unit length of one cell's edge. */
        cell?: number;
        /** Flat `[i,j,band,tint,hint,…]` 5-int cell tuples — see `LitCell`. */
        cells?: number[];
      }[];
    } | null | undefined;
    if (p?.mode !== "masked" || !Array.isArray(p.lit)) return null;
    const activeScene = this.viewedScene();
    const activeLevel = this.viewedLevel() ?? "";
    const group = p.lit.find(
      (g): g is {
        /** The scene id this cell group belongs to. */
        scene?: string;
        /** The level id this cell group's source occupies. */
        level?: string;
        /** World-unit length of one cell's edge. */
        cell: number;
        /** Flat `[i,j,band,tint,hint,…]` 5-int cell tuples. */
        cells: number[];
      } =>
        !!g &&
        g.scene === activeScene &&
        (g.level ?? "") === activeLevel &&
        typeof g.cell === "number" &&
        g.cell > 0 &&
        Array.isArray(g.cells),
    );
    if (!group) return null;
    const cells: LitCell[] = [];
    for (let k = 0; k + 4 < group.cells.length; k += 5) {
      const i = group.cells[k], j = group.cells[k + 1];
      cells.push({
        i, j, band: group.cells[k + 2],
        tint: group.cells[k + 3], hint: group.cells[k + 4],
        // Resolved via the active grid, not `x=i*cell, y=j*cell`: on a hex scene the wire
        // indices are axial, and a square rect there paints the wrong scene position.
        corners: this.grid.cellVertices(i, j),
      });
    }
    const bands = Array.isArray(p.bands)
      ? p.bands
          .filter(
            (b): b is {
              /** Band name. */
              name: string;
              /** Band floor. */
              min: number;
            } => !!b && typeof b.name === "string" && typeof b.min === "number",
          )
          .map((b) => ({ name: b.name, min: b.min }))
      : [];
    const hints = Array.isArray(p.renderHints) ? p.renderHints.map(parseRenderHint) : [];
    return { cell: group.cell, bands, hints, cells };
  }

  /** Records the viewed scene's parsed lighting and applies it through
   * `applyCommittedLighting`.
   * @param input The parsed lighting for the viewed scene, or `null` to clear the overlay.
   * @example
   * ```
   * // private method; not part of the public API
   * this.retargetLighting(null);
   * ```
   */
  private retargetLighting(input: LightingInput | null): void {
    this.lastLightingInput = input;
    this.applyCommittedLighting();
  }

  /** Apply the committed lighting the viewer should see now: the union of the lighting held
   * when the viewer's own vision sweep began and the newest frame while a vision sweep plays
   * (`lightingBeforeSweep`), the newest frame alone otherwise — and, while a carried-light
   * sweep plays, with every active sweep's `endKeys` cells held at their pre-sweep values
   * (`lightingBeforeLightSweep`, `holdLightingCells` — see `lightSweeps` for why a torch's
   * end cells must not paint mid-walk while everything else in the frame must). THE one path
   * that retargets `Lighting` from a committed frame.
   * @example
   * ```
   * // private method; not part of the public API
   * this.applyCommittedLighting();
   * ```
   */
  private applyCommittedLighting(): void {
    if (this.perf().lighting === "off") {
      this.lighting.setTarget(null);
      return;
    }
    const li = this.lastLightingInput;
    const before = this.visionSweeps.size > 0 ? this.lightingBeforeSweep : null;
    let next = before && li ? unionLightingInputs(before, li) : li;
    const heldFrom = this.lightSweeps.size > 0 ? this.lightingBeforeLightSweep : null;
    if (next && heldFrom) next = holdLightingCells(heldFrom, next, this.lightSweepEndKeys());
    this.lighting.setTarget(next);
  }

  /** The union of every active light sweep's `endKeys` — the cells `applyCommittedLighting`
   * holds while the sweeps play.
   * @returns The held cell keys (empty when no light sweep plays).
   * @example
   * ```
   * // private method; not part of the public API
   * this.lightSweepEndKeys();
   * ```
   */
  private lightSweepEndKeys(): Set<string> {
    const out = new Set<string>();
    for (const sweep of this.lightSweeps.values()) for (const k of sweep.endKeys) out.add(k);
    return out;
  }

  /** Test seam: exposes toLighting for unit tests (cosmetic parse has no secrecy implication).
   * @param p A raw `vision` channel payload, exactly as `toLighting` receives it.
   * @returns The active scene's `LightingInput`, or `null` — see `toLighting`.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.toLightingForTest({ mode: "all" }); // null
   * ```
   */
  toLightingForTest(p: unknown): LightingInput | null { return this.toLighting(p); }

  /** The badge chips the token view last projected for `id` (delegates to
   * `TokenView.badgesForTest`), or `null` when the token is untracked. Read-only observability
   * seam for the host stage's debug surface and tests.
   * @param id The token document id to read badges for.
   * @returns The current badge chip texts, or `null` when the token is untracked.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.badgesForTest("token-1");
   * ```
   */
  badgesForTest(id: string): string[] | null { return this.tokens.badgesForTest(id); }

  /** Module-facing shader-filter seam. Forwards to the backend; no engine consumer
   * currently calls it.
   * @param layerId The target core-layer id (e.g. `"tokens"`); the backend defines what an
   * unknown id does (`DisplayBackend.addLayerFilter`).
   * @param filter An opaque, backend-specific filter object (e.g. a PixiJS `Filter`).
   * @returns A dispose function that removes exactly this filter.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * declare const filter: unknown;
   * const dispose = engine.registerLayerFilter("tokens", filter);
   * dispose();
   * ```
   */
  registerLayerFilter(layerId: string, filter: unknown): () => void {
    return this.backend.addLayerFilter(layerId, filter);
  }

  // --- SceneToolHost: the canvas interaction seam. The host (Stage)
  // feeds DOM pointer events as screen points; the engine converts to scene coords
  // and routes to the active tool first, falling back to camera pan. ---

  /** `SceneToolHost.setActiveTool`: set (or clear) the active canvas tool. A swap cancels any
   * in-flight gesture ownership and releases the dragging latch (so an interrupted drag cannot
   * strand a token in snap-no-tween mode), and unconditionally clears the ephemeral preview
   * overlay + measurement overlay: after a mid-gesture swap the OLD tool's own `onPointerUp`
   * (where it would otherwise clear its own preview) never fires, so this call is the backstop
   * that discards it regardless. Distinct from `SceneTool.onDeactivate` — that hook, when the
   * tool declares one, is invoked by the host's `ToolController.toggle`, not by this method.
   * @param tool The tool to activate, or `null` so the camera owns all gestures (pan/zoom only).
   * @example
   * ```ts
   * import type { RenderEngine, SceneTool } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * declare const tool: SceneTool;
   * engine.setActiveTool(tool);
   * engine.setActiveTool(null); // camera-only
   * ```
   */
  setActiveTool(tool: SceneTool | null): void {
    this.activeTool = tool;
    // A tool swap cancels any in-flight gesture ownership and releases the dragging
    // latch, so an interrupted drag cannot strand a token in snap-no-tween mode.
    this.toolGesture = false;
    this.panning = false;
    this.activePointerId = null;
    this.tokens.setDragging(null);
    // The wall layer's plain walls follow the active tool (`SceneTool.revealsWalls`), which is not
    // a document change, so no store commit re-drives it.
    this.walls.reconcile();
    // Discard any in-progress tool ephemeral (preview shape + measure segment): the old
    // tool's pointerup won't fire after a mid-gesture swap, so it can't self-clean.
    this.clearOverlay();
    this.clearMeasure();
  }

  /** `SceneToolHost.snap`: snap a scene point to the active grid per the current snap mode —
   * `"center"` (the default): the containing cell's center for square grids, the nearest hex's
   * center via axial-round-then-convert for hex (`Grid.snap`; `Grid.axialToPixel` returns a hex
   * center, the same method `Grid.hexLines` calls to get the origin it draws the six corners
   * around — so center mode resolves a center, never a vertex, on either grid kind);
   * `"vertex"`: the nearest cell corner (`Grid.snapVertex`); `"edge"`: the nearest point on the
   * nearest cell edge (`Grid.snapEdge`). The identity function when {@link
   * setSnapEnabled} has disabled snapping for the current scene, regardless of mode.
   * @param p A scene-coordinate point.
   * @returns `p` snapped per the active mode, or `p` unchanged when snapping is disabled.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.snap({ x: 12, y: 34 });
   * ```
   */
  snap(p: Point): Point {
    if (!this.snapEnabled) return p;
    switch (this.snapMode) {
      case "vertex": return this.grid.snapVertex(p);
      case "edge": return this.grid.snapEdge(p);
      case "center": return this.grid.snap(p);
      // Exhaustiveness guard: a new `SnapMode` member fails to compile here rather than
      // silently snapping to centers.
      default: {
        const _exhaustive: never = this.snapMode;
        return _exhaustive;
      }
    }
  }

  /** `SceneToolHost.setSnapEnabled`: toggle the scene-level snap-to-grid axis.
   * Disabled makes {@link snap} the identity function; grid RENDERING is unaffected (a snap-off
   * scene may still display its reference grid) — only the snap call chain every tool inherits
   * via `ctx.scene.snap` changes.
   * @param enabled `false` disables snapping (free-form placement/movement); `true` re-enables it.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.setSnapEnabled(false);
   * ```
   */
  setSnapEnabled(enabled: boolean): void {
    this.snapEnabled = enabled;
  }

  /** `SceneToolHost.setSnapMode`: select which lattice point {@link snap} resolves to while
   * snapping is enabled — `"center"` (the default) routes through `Grid.snap` (cell centers),
   * `"vertex"` through `Grid.snapVertex` (cell corners), `"edge"` through `Grid.snapEdge` (the
   * nearest point on a cell edge). Orthogonal to {@link setSnapEnabled}:
   * a snap-off scene stays identity under either mode. This is the single routing point —
   * every tool that calls `ctx.scene.snap` inherits the mode with no per-tool change.
   * @param mode The snap-target mode to apply.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.setSnapMode("vertex");
   * ```
   */
  setSnapMode(mode: SnapMode): void {
    this.snapMode = mode;
  }

  /** `SceneToolHost.setDraggingToken`: mark a token as locally dragging (forwards to
   * `TokenView.setDragging`) so its sprite snaps to the authoritative transform with no tween
   * lag while a remote move on a different token still tweens normally.
   * @param id The token document id to mark as dragging, or `null` to clear it.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.setDraggingToken("00000000-0000-0000-0000-000000000001");
   * engine.setDraggingToken(null);
   * ```
   */
  setDraggingToken(id: string | null): void {
    this.tokens.setDragging(id);
  }

  /** `SceneToolHost.previewOverlay`: draw an ephemeral, non-document tool-in-progress preview
   * into the backend's overlay layer. Forwards verbatim to `DisplayBackend.drawOverlay`.
   * @param shapes The preview shapes (no `layer` field — always the `overlays` layer).
   * @example
   * ```ts
   * import type { RenderEngine, ShapeNodeSpec } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * declare const shapes: Omit<ShapeNodeSpec, "layer">[];
   * engine.previewOverlay(shapes);
   * ```
   */
  previewOverlay(shapes: Omit<ShapeNodeSpec, "layer">[]): void {
    this.backend.drawOverlay(shapes);
  }

  /** `SceneToolHost.clearOverlay`: clear the ephemeral preview overlay. Forwards verbatim to
   * `DisplayBackend.clearOverlay`.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.clearOverlay();
   * ```
   */
  clearOverlay(): void {
    this.backend.clearOverlay();
  }

  /** `SceneToolHost.gridDistance`: whole-cell distance between two scene points via the active
   * grid ({@link Grid.distance} — hex axial distance, or square with the configured
   * `diagonalRule`). See that method's doc for the per-rule server-parity scope: the match is
   * exact only for an unweighted route, since a terrain region's `terrain_multiplier > 1.0`
   * raises the server's real A* cost above what this reports.
   * @param a The first scene point.
   * @param b The second scene point.
   * @returns The whole-cell distance between `a` and `b` on the active grid.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.gridDistance({ x: 0, y: 0 }, { x: 10, y: 10 });
   * ```
   */
  gridDistance(a: Point, b: Point): number {
    return this.grid.distance(a, b);
  }

  /** `SceneToolHost.drawMeasure`: draw the client-local measurement overlay (a segment `from`→`to`
   * plus a centered distance label). Forwards verbatim to `DisplayBackend.drawMeasure`.
   * @param from The segment's start point (scene coords).
   * @param to The segment's end point (scene coords).
   * @param label The distance label text to center on the segment.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.drawMeasure({ x: 0, y: 0 }, { x: 10, y: 0 }, "2");
   * ```
   */
  drawMeasure(from: Point, to: Point, label: string): void {
    this.backend.drawMeasure(from, to, label);
    this.opts.onMeasureDrawn?.(label);
  }

  /** `SceneToolHost.clearMeasure`: clear the measurement overlay. Forwards verbatim to
   * `DisplayBackend.clearMeasure`.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.clearMeasure();
   * ```
   */
  clearMeasure(): void {
    this.backend.clearMeasure();
  }

  /** `SceneToolHost.addPing`: spawn a transient ping ring at scene `(x,y)` (a received or
   * locally-originated ping). Forwards to `PingView.add`; ring lifetime/fade is driven by the
   * ticker installed in `start()`.
   * @param x The ping's scene x-coordinate.
   * @param y The ping's scene y-coordinate.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.addPing(10, 20);
   * ```
   */
  addPing(x: number, y: number): void {
    this.pings.add(x, y);
  }

  /** Apply theme-driven colors at runtime: routes `background` to the backend's
   * clear color and stores `gridColor`, forcing an immediate grid redraw so the
   * new line color shows without waiting for a camera/viewport change (the grid
   * only re-draws on those triggers — see `redrawGrid`). Either field may
   * be omitted to leave that channel untouched; the engine is never recreated.
   * @param colors The colors to apply; either field may be omitted to leave that
   * channel untouched.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.setThemeColors({ background: 0x1e1e2e, gridColor: 0x3a3a4a });
   * ```
   */
  setThemeColors(colors: ThemeColors): void {
    if (colors.background !== undefined) this.backend.setClearColor(colors.background);
    if (colors.mutedColor !== undefined) this.tokens.setDefaultArtColor(colors.mutedColor);
    if (colors.gridColor !== undefined) {
      this.gridColor = colors.gridColor;
      this.redrawGrid();
    }
  }

  /** `SceneToolHost.addEmote`: spawn a transient emote overlay above `tokenId`'s current
   * resolved position (a received or locally-originated emote/caption). The anchor is read AT
   * SPAWN from `TokenView.specOf` — the overlay marks WHERE it was fired and never tracks a
   * moving token — and an unknown/unrenderable token id is DROPPED: the relay is room-wide, so
   * a recipient who cannot resolve the token renders no overlay. The rise is the active grid's
   * per-cell world distance (`Grid.worldUnitsPerCell`), the view's ONE cell-size source.
   * Forwards to `EmoteView.add`; overlay rise/fade is driven by the ticker installed in
   * `start()`. `kind` is the PRODUCING call site's own declaration of which draw treatment it
   * wants (`EmoteKind`'s own doc) — this method makes no guess from `emote`'s length.
   * @param tokenId The token document id the overlay plays over.
   * @param emote The emote glyph(s) or caption text.
   * @param kind Which draw treatment the caller wants; defaults to `"glyph"`, which draws the
   * player-emote glyph.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   *
   * engine.addEmote("token-1", "😀");
   * engine.addEmote("token-1", "You feel a chill.", "caption");
   * ```
   */
  addEmote(tokenId: string, emote: string, kind: EmoteKind = "glyph"): void {
    const spec = this.tokens.specOf(tokenId);
    if (!spec) return;
    // Top-center of the token's bounding box (spec x/y is the CENTER — see TokenNodeSpec).
    this.emotes.add(spec.x, spec.y - spec.h / 2, emote, this.grid.worldUnitsPerCell(), kind);
  }

  /** Show or replace the remote shared ruler of one connection (`origin`) of `user`. Replaces
   * only that connection's previous ruler, so one user measuring on two connections shows two
   * rulers; an empty `points` clears it. The ruler expires on its own unless refreshed
   * (`RULER_STALE_MS`). `points` arrive unclipped from the sender.
   * @param user The measuring user's id.
   * @param origin The sending connection's token (`RulerNotice.origin`).
   * @param points The ruler's vertices in scene coordinates.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.setRemoteRuler("user-a", "conn-1", [[0, 0], [70, 70]]);
   * ```
   */
  setRemoteRuler(user: string, origin: string, points: [number, number][]): void {
    this.remoteRulers.set(user, origin, points);
  }

  /** Remove the remote shared ruler of one connection (`origin`) of `user`, leaving every other
   * connection's untouched.
   * @param user The measuring user's id.
   * @param origin The sending connection's token (`RulerNotice.origin`).
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.clearRemoteRuler("user-a", "conn-1");
   * ```
   */
  clearRemoteRuler(user: string, origin: string): void {
    this.remoteRulers.clear(user, origin);
  }

  /** Forward a `ServerMsg::Vfx`-sourced one-shot request to `VfxView.play` — the exact
   * `addPing`/`addEmote` delegation shape, one level removed (the view itself owns eviction
   * and duration bookkeeping).
   * @param req The one-shot request, including the server-broadcast `id`.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.playVfx({ scene: "s1", asset: "a1", x: 0, y: 0, id: "one-shot-1" });
   * ```
   */
  playVfx(req: VfxOneShotRequest): void {
    this.vfxView.play(req);
  }

  /** Swap the active grid (from the active scene's `engine.grid`) and redraw lines.
   * Coupling: notifies the token animator so tween durations are recalculated against the new
   * grid's per-step world distance (`Grid.worldUnitsPerCell`) — not `spec.size` directly, which
   * is the indexing scale and diverges from the per-step distance by `sqrt(3)` on hex.
   * @param spec The new grid's kind/size/diagonal-rule/opacity.
   * @example
   * ```ts
   * import type { RenderEngine, GridSpec } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * const gridSpec: GridSpec = { kind: "square", size: 70 };
   * engine.setGrid(gridSpec);
   * ```
   */
  setGrid(spec: GridSpec): void {
    this.gridSpec = spec;
    this.applyGrid();
  }

  /** Rebuilds the active grid from the stored spec, with the open preview's cell size laid over it,
   * and redraws the lines and the bounds outline.
   * @example
   * ```
   * // private method; not part of the public API
   * this.applyGrid();
   * ```
   */
  private applyGrid(): void {
    const spec = this.gridPreview ? { ...this.gridSpec, size: this.gridPreview.size } : this.gridSpec;
    this.grid = new Grid(spec);
    this.gridOpacity = spec.opacity ?? DEFAULT_GRID_OPACITY;
    this.tokens.setWorldUnitsPerCell(this.grid.worldUnitsPerCell());
    this.redrawGrid();
    this.redrawBoundsOutline();
  }

  /** `SceneToolHost.previewGrid`: draw a draft cell size, map offset and map scale on the viewed
   * scene without writing a document. The draft cell size lies over the stored grid spec, so a
   * `setGrid` that lands while the preview is open keeps the draft; `null` restores the stored
   * values.
   * @param draft The draft to draw, or `null` to end the preview.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.previewGrid({ size: 70, offsetX: 4, offsetY: 0, scale: 1 });
   * engine.previewGrid(null);
   * ```
   */
  previewGrid(draft: GridPreview | null): void {
    this.gridPreview = draft;
    this.reconciler.setPlacementPreview(draft ? { x: draft.offsetX, y: draft.offsetY, scale: draft.scale } : null);
    this.applyGrid();
    this.reconciler.reconcile();
  }

  /** Show or hide the outline of the scene's authored play-area rectangle (the rectangle inside
   * the margin). The host passes the size only for a viewer who should see it (the GM, on a scene
   * with a margin); `null` removes it. The outline follows the active grid, so a later
   * {@link setGrid} redraws it in the new grid's geometry.
   * @param cells The authored width and height in grid cells, or `null` to hide the outline.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.setAuthoredBounds({ width: 30, height: 20 });
   * ```
   */
  setAuthoredBounds(cells: {
    /** Authored width, in grid cells. */
    width: number;
    /** Authored height, in grid cells. */
    height: number;
  } | null): void {
    this.authoredBounds = cells;
    this.redrawBoundsOutline();
  }

  /** Draws (or clears) the authored-rectangle outline from {@link authoredBounds} and the active
   * grid.
   * @example
   * ```
   * // private method; not part of the public API
   * this.redrawBoundsOutline();
   * ```
   */
  private redrawBoundsOutline(): void {
    const b = this.authoredBounds;
    this.backend.drawBoundsOutline(
      b ? this.grid.authoredOutline(b.width, b.height) : [],
      BOUNDS_OUTLINE_COLOR,
    );
  }

  /** Push animation config (speed + easing) to the token animator. Separate from setGrid
   * so world-settings animation changes can be applied without rebuilding the grid.
   * @param cfg Animation config.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.setAnimation({ speedCellsPerSec: 6, easing: "linear" });
   * ```
   */
  setAnimation(cfg: TokenTweenConfig): void {
    this.animationEasing = cfg.easing;
    this.tokens.setAnimationConfig(cfg);
  }

  /** `SceneToolHost.panToPoint`: tween the camera so scene point `(x,y)` is centered. The curve
   * is the world's resolved token-move easing (the same `easing` {@link setAnimation} receives),
   * so camera and token motion feel consistent; the performance budget's `reducedMotion` snaps
   * the camera to the point instead. Forwards to `Camera.panTo`, then applies the camera so a
   * snap shows without waiting for the next tick.
   * @param x The scene x-coordinate to center.
   * @param y The scene y-coordinate to center.
   * @param opts Optional tween duration.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.panToPoint(500, 300, { durationMs: 300 });
   * ```
   */
  panToPoint(x: number, y: number, opts?: PanToOptions): void {
    this.startPan({ x, y }, opts);
  }

  /** `SceneToolHost.panToToken`: tween the camera to center on token `tokenId`, re-reading the
   * token's live tweened transform (`TokenView.transformOf`, the accessor the VFX emitters
   * anchor to) every frame so a moving token is tracked. An untracked token is a no-op.
   * @param tokenId The token document id to center on.
   * @param opts Optional tween duration; `flash` also shows the token's selection highlight for
   * `TOKEN_FLASH_MS` without changing the selection.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.panToToken("00000000-0000-0000-0000-000000000001");
   * ```
   */
  panToToken(tokenId: string, opts?: PanToOptions): void {
    this.startPan(() => this.tokens.transformOf(tokenId), opts);
    if (opts?.flash && this.tokens.transformOf(tokenId) !== undefined) this.tokens.flashHighlight(tokenId, TOKEN_FLASH_MS);
  }

  /** `SceneToolHost.fitToVisible`: snap the camera so the visible map fills the viewport. The
   * rect is the scene bounds (padding included) when the applied visibility is unfogged, else the
   * bounding box of the revealed polygons, else the viewer's own tokens, else the scene bounds. The
   * scale stays within `FIT_MIN_SCALE`..`FIT_MAX_SCALE`. A no-op with no viewed scene document.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.fitToVisible();
   * ```
   */
  fitToVisible(): void {
    const rect = this.fitRect();
    if (!rect) return;
    this.camera.fit(rect, this.viewport);
    this.applyCamera();
  }

  /** Fits the camera once per viewed scene and per change of its background picture, on the first ticker frame that has a viewport, the
   * scene document and (when a vision channel is wired and {@link RenderEngineOpts.fitWaitsForVision}
   * is not `false`) a received vision frame.
   * @example
   * ```
   * // private method; not part of the public API
   * this.fitOnFirstFrame();
   * ```
   */
  private fitOnFirstFrame(): void {
    const scene = this.viewedScene();
    if (scene === null) return;
    const doc = this.opts.store.get(scene);
    const background = (doc?.engine as SceneEngine | undefined)?.background ?? null;
    // A changed background picture reframes the view, like a scene switch does.
    if (scene === this.fittedScene && background === this.fittedBackground) return;
    if (this.viewport.width <= 0 || this.viewport.height <= 0) return;
    if (this.opts.subscribeScene && this.opts.fitWaitsForVision !== false && !this.visionSeen) return;
    if (!doc) return;
    this.fittedScene = scene;
    this.fittedBackground = background;
    this.fitToVisible();
  }

  /** The scene rectangle {@link fitToVisible} shows; see there for the precedence.
   * @returns The rectangle, or `null` with no viewed scene document.
   * @example
   * ```
   * // private method; not part of the public API
   * this.fitRect();
   * ```
   */
  private fitRect(): FitRect | null {
    const sceneId = this.viewedScene();
    const scene = sceneId === null ? undefined : this.opts.store.get(sceneId);
    if (!scene) return null;
    // A frame the document watermark still defers (pendingDerived) already carries what the fit
    // needs; waiting for the watermark would leave a viewer who joins a quiet world unfitted.
    const input = this.pendingDerived ? this.toVisibility(this.pendingDerived.payload) : this.lastInput;
    if (input.mode === "masked") {
      return boundingBox(input.visible.flatMap((p) => pointPairs(p.points))) ?? this.ownTokensRect() ?? this.sceneRect(scene);
    }
    return this.sceneRect(scene);
  }

  /** The bounding box of the viewer's own tokens (`RenderEngineOpts.ownedTokenIds`).
   * @returns The box, or `null` when the viewer has no resolvable token.
   * @example
   * ```
   * // private method; not part of the public API
   * this.ownTokensRect();
   * ```
   */
  private ownTokensRect(): FitRect | null {
    const corners: Point[] = [];
    for (const id of this.opts.ownedTokenIds?.() ?? []) {
      const doc = this.opts.store.get(id);
      if (!doc) continue;
      const box = resolveTokenBox(doc, this.opts.store, (this.opts.footprints ?? (() => EMPTY_FOOTPRINTS))());
      corners.push({ x: box.x - box.w / 2, y: box.y - box.h / 2 }, { x: box.x + box.w / 2, y: box.y + box.h / 2 });
    }
    return boundingBox(corners);
  }

  /** The scene's playable rectangle plus its margin, in scene units (see `Grid.paddedExtent`).
   * @param scene The viewed scene document.
   * @returns The rectangle.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const sceneDoc: WireDocument;
   * this.sceneRect(sceneDoc);
   * ```
   */
  private sceneRect(scene: WireDocument): FitRect {
    const { bounds, padding } = resolveSceneSettings(scene, this.opts.store);
    return this.grid.paddedExtent(bounds.width, bounds.height, padding);
  }

  /** Starts a camera pan with the engine's resolved easing and reduced-motion budget, then
   * applies the camera (a snap changes the transform immediately).
   * @param target A scene point, or a live provider of one.
   * @param opts Optional tween duration.
   * @example
   * ```
   * // private method; not part of the public API
   * this.startPan({ x: 500, y: 300 });
   * ```
   */
  private startPan(target: PanTarget, opts?: PanToOptions): void {
    this.camera.panTo(target, this.viewport, {
      durationMs: opts?.durationMs,
      easing: this.animationEasing,
      reducedMotion: this.perf().reducedMotion,
    });
    this.applyCamera();
  }

  /** Has no production caller today (`WorldSession` drives route playback exclusively through
   * `SceneInteraction.animateSamples`, per `commitRoute`'s own "Animation is
   * broadcast-driven via onMoveStream ... no local animation from the moveRequest resolve value"
   * comment); this `SceneToolHost` seam is exercised only by tests. The mechanism below is the
   * contract it honors if called.
   *
   * Drive a smooth local walk of token `id` along scene-coord waypoints. Forwards to TokenView
   * which anchors the walk at the live current position and ignores authoritative setTarget calls
   * for each waypoint as the commit burst arrives.
   * @param id The token document id to animate.
   * @param path Scene-coord `[x,y]` waypoints, in walk order.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.animateAlongPath("00000000-0000-0000-0000-000000000001", [[0, 0], [70, 0]]);
   * ```
   */
  animateAlongPath(id: string, path: [number, number][]): void {
    this.tokens.animateAlongPath(id, path);
  }

  /** Drive server-broadcast sample-based playback (SceneToolHost seam). Forwards the position
   * samples to TokenView; `serverNow` used once at call time for catch-up alignment. When
   * `moverVision` is present (non-empty — only the mover's own MoveStream carries it, because the
   * server's per-recipient egress clip omits it for observers), also starts a fog vision-sweep
   * keyed to the SAME clock: the override is applied immediately and advanced each tick by
   * `tickVisionSweep`.
   * @param id The token document id whose playback this drives.
   * @param samples Position samples, each a `{tMs, pos}` pair; interpolated between adjacent
   * samples by `tMs`.
   * @param durationMs Total playback duration in ms (also the vision sweep's duration, when one
   * starts).
   * @param startServerMs The server clock time (ms) at which this playback begins.
   * @param serverNow Optional server-clock accessor, used once at call time as
   * `Math.max(0, serverNow() - startServerMs)` to compute catch-up elapsed time for both the
   * token tween and any accompanying vision sweep; when absent, elapsed starts at `0` (no
   * catch-up assumed).
   * @param moverVision Mover-only per-sample vision polygons (`null`/absent for observers, because
   * the server's per-recipient egress clip omits it for them); presence starts a fog vision-sweep
   * alongside the position tween.
   * @param moverLight Per-sample carried-light polygons — present for any recipient the server
   * admitted at least one sample to; presence starts a lighting sweep (`lightSweeps`) whose
   * duration extends to the last admitted sample's `tMs` and whose last sample's cells are
   * held at their current committed values until it ends. A GLOW-ONLY frame (`samples` empty,
   * `moverLight` present: the light reached this viewer, the token never did) starts the light
   * sweep alone — no token tween, since there is no position to play.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.animateSamples(
   *   "00000000-0000-0000-0000-000000000001",
   *   [{ tMs: 0, pos: [0, 0] }, { tMs: 500, pos: [70, 0] }],
   *   500,
   *   Date.now(),
   * );
   * ```
   */
  animateSamples(
    id: string,
    samples: {
      /** Server-clock offset, in ms, this sample applies from. */
      tMs: number;
      /** Scene-coord `[x,y]` position at this sample. */
      pos: [number, number];
    }[],
    durationMs: number,
    startServerMs: number,
    serverNow?: () => number,
    moverVision?: MoveVisionSample[] | null,
    moverLight?: MoveLightSample[] | null,
  ): void {
    if (samples.length > 0) this.tokens.animateSamples(id, samples, durationMs, startServerMs, serverNow);
    const initialElapsed = serverNow ? Math.max(0, serverNow() - startServerMs) : 0;
    if (moverVision && moverVision.length > 0) {
      // The first sweep captures the lighting in force — the cells lit from the START — so the
      // post-move frame (lit from the STOP) unions with it for the sweep's duration.
      if (this.visionSweeps.size === 0) this.lightingBeforeSweep = this.lastLightingInput;
      this.visionSweeps.set(id, { samples: moverVision, elapsed: initialElapsed, durationMs });
      this.applyVisionSweep();
    }
    if (moverLight && moverLight.length > 0) {
      // The first light sweep captures the lighting in force — the source of the held end
      // cells for as long as any light sweep plays.
      if (this.lightSweeps.size === 0) this.lightingBeforeLightSweep = this.lastLightingInput;
      const last = moverLight[moverLight.length - 1];
      this.lightSweeps.set(id, {
        samples: moverLight,
        elapsed: initialElapsed,
        durationMs: Math.max(durationMs, last.tMs),
        endKeys: lightSampleCellKeys(last, this.grid),
      });
      this.applyLightSweep();
    }
  }

  /** Advance every in-flight carried-light sweep by `dtMs` (backend ticker, beside
   * `tickVisionSweep`). Each sweep completes on its own `durationMs`; once ALL have completed
   * the overlay clears and the committed lighting (`lastLightingInput`, which by then carries
   * the light at its final position) applies in full through `applyCommittedLighting` — the
   * held end cells included.
   * @param dtMs Milliseconds elapsed since the previous tick.
   * @example
   * ```
   * // private method; not part of the public API — invoked from the startTicker callback
   * this.tickLightSweep(16);
   * ```
   */
  private tickLightSweep(dtMs: number): void {
    if (this.lightSweeps.size === 0) return;
    for (const [id, sweep] of this.lightSweeps) {
      sweep.elapsed += dtMs;
      if (sweep.elapsed >= sweep.durationMs) this.lightSweeps.delete(id);
    }
    if (this.lightSweeps.size === 0) {
      this.lighting.setSweep(null);
      this.lightingBeforeLightSweep = null;
      this.applyCommittedLighting();
      return;
    }
    this.applyLightSweep();
  }

  /** The viewer's current line-of-sight polygons the light sweep intersects with: the union of
   * every in-flight vision sweep's chosen sample while one plays (the fog being shown), else the
   * last derived frame's `visible` set.
   * @returns The polygons currently clear of fog.
   * @example
   * ```
   * // private method; not part of the public API
   * this.currentLosPolygons();
   * ```
   */
  private currentLosPolygons(): Polygon[] {
    if (this.visionSweeps.size === 0) return this.lastInput.visible;
    const out: Polygon[] = [];
    for (const sweep of this.visionSweeps.values()) out.push(...this.samplePolygons(this.chosenSample(sweep)));
    return out;
  }

  /** Drive the lighting overlay from the active light sweep(s): with exactly one sweep and a
   * next sample to fade toward, cross-fades the two samples' cell sets (`blendLightCells` at the
   * `computeFogBlendFactor` factor — the same blend clock the fog sweep uses); otherwise unions
   * every sweep's chosen sample (a hard snap). Cells come from `lightSampleCells` against the
   * viewer's current line of sight and the active grid; with no darkness model
   * (`lastLightingInput === null`) the sweep paints nothing.
   * @example
   * ```
   * // private method; not part of the public API
   * this.applyLightSweep();
   * ```
   */
  private applyLightSweep(): void {
    if (this.lightSweeps.size === 0) return;
    if (this.perf().lighting === "off") {
      this.lighting.setSweep(null);
      return;
    }
    if (this.perf().lighting === "static") {
      // No per-frame interpolation: jump straight to the sweep's committed end state. The
      // post-move committed frame (`lastLightingInput`) already carries the light at its final
      // position (see `tickLightSweep`'s own doc for why), so clearing every in-flight sweep and
      // re-applying the committed frame IS "the sweep's final frame, immediately."
      this.lightSweeps.clear();
      this.lightingBeforeLightSweep = null;
      this.lighting.setSweep(null);
      this.applyCommittedLighting();
      return;
    }
    const li = this.lastLightingInput;
    if (!li) {
      this.lighting.setSweep(null);
      return;
    }
    const los = this.currentLosPolygons();
    const bandCount = li.bands.length;
    const cellsOf = (s: MoveLightSample): LitDrawCell[] => lightSampleCells(s, this.grid, los, bandCount);
    if (this.lightSweeps.size === 1) {
      const [sweep] = this.lightSweeps.values();
      const cur = chooseVisionSample(sweep.samples, sweep.elapsed);
      let next: MoveLightSample | null = null;
      for (const s of sweep.samples) {
        if (s.tMs > cur.tMs && (next === null || s.tMs < next.tMs)) next = s;
      }
      if (next) {
        const factor = this.perf().reducedMotion ? 1 : computeFogBlendFactor(sweep.elapsed, cur.tMs, next.tMs);
        this.lighting.setSweep(blendLightCells(cellsOf(cur), cellsOf(next), factor));
        return;
      }
    }
    const cells: LitDrawCell[] = [];
    for (const sweep of this.lightSweeps.values()) cells.push(...cellsOf(chooseVisionSample(sweep.samples, sweep.elapsed)));
    this.lighting.setSweep(cells);
  }

  /** Advance every in-flight vision-sweep by `dtMs` (called from the backend ticker alongside
   * token/lighting tick). A sweep completes (elapsed reaches its durationMs) independently of the
   * others — each token's own MoveStream duration governs its own sweep. Once ALL sweeps have
   * completed, the override clears and the last derived (subscription) vision re-applies via the
   * existing `lastInput`/`renderVisibility` path — never leaves the fog pinned to a stale sample.
   * @param dtMs Milliseconds elapsed since the previous tick.
   * @example
   * ```
   * // private method; not part of the public API — invoked from the startTicker callback
   * this.tickVisionSweep(16);
   * ```
   */
  private tickVisionSweep(dtMs: number): void {
    if (this.visionSweeps.size === 0) return;
    let anyCompleted = false;
    for (const [id, sweep] of this.visionSweeps) {
      sweep.elapsed += dtMs;
      if (sweep.elapsed >= sweep.durationMs) {
        this.visionSweeps.delete(id);
        anyCompleted = true;
      }
    }
    if (this.visionSweeps.size === 0) {
      if (anyCompleted) {
        this.lightingBeforeSweep = null;
        this.applyCommittedLighting(); // the newest committed lighting alone, from the STOP
        this.renderVisibility(); // revert to the last derived vision (+ fog-preview override)
      }
      return;
    }
    this.applyVisionSweep();
  }

  /** The sample with the greatest `tMs <= sweep.elapsed` (falls back to the first sample when
   * elapsed precedes it). Delegates to `chooseVisionSample`, which is also
   * asserted against the server's `chosen_vision_sample` on the shared parity fixture.
   * @param sweep The in-flight sweep state.
   * @param sweep.samples The sweep's ordered vision samples.
   * @param sweep.elapsed Milliseconds elapsed since the sweep started.
   * @returns The sample that should be showing at `sweep.elapsed`.
   * @example
   * ```
   * // private method; not part of the public API
   * this.chosenSample({ samples: [], elapsed: 0 });
   * ```
   */
  private chosenSample(sweep: {
    /** The sweep's ordered vision samples. */
    samples: MoveVisionSample[];
    /** Milliseconds elapsed since the sweep started. */
    elapsed: number;
  }): MoveVisionSample {
    return chooseVisionSample(sweep.samples, sweep.elapsed);
  }

  /** Converts one `MoveVisionSample`'s raw polygon point-groups into `Polygon`s, dropping any
   * group with fewer than 3 points (degenerate, cannot enclose an area).
   * @param s The sample whose `polygons` to convert.
   * @returns One `Polygon` per non-degenerate point-group, flattened to `[x0,y0,x1,y1,…]`.
   * @example
   * ```
   * // private method; not part of the public API
   * this.samplePolygons({ tMs: 0, polygons: [] });
   * ```
   */
  private samplePolygons(s: MoveVisionSample): Polygon[] {
    return s.polygons.filter((pts) => pts.length >= 3).map((pts) => ({ points: pts.flat() }));
  }

  /** For a SINGLE in-flight sweep, the `(from, to, factor)` cross-fade triple between the
   * chosen sample and the next one (smallest `tMs` strictly greater than the chosen sample's) —
   * or `null` when there is no next sample (elapsed at/after the last sample: nothing to fade
   * toward, caller snaps instead). `explored` and `perceived` are carried from the last derived
   * frame in both endpoints — only `visible` cross-fades, and the creature-sense id set is not
   * part of the sweep at all.
   * @param sweep The in-flight sweep state.
   * @param sweep.samples The sweep's ordered vision samples.
   * @param sweep.elapsed Milliseconds elapsed since the sweep started.
   * @returns The cross-fade `{from, to, factor}` triple, or `null` when there's no next sample.
   * @example
   * ```
   * // private method; not part of the public API
   * this.sweepBlendInputs({ samples: [], elapsed: 0 });
   * ```
   */
  private sweepBlendInputs(
    sweep: {
      /** The sweep's ordered vision samples. */
      samples: MoveVisionSample[];
      /** Milliseconds elapsed since the sweep started. */
      elapsed: number;
    },
  ): {
    /** The chosen (current) sample's fog input. */
    from: VisibilityInput;
    /** The next sample's fog input to fade toward. */
    to: VisibilityInput;
    /** The cross-fade blend factor, `[0,1]` — see `computeFogBlendFactor`. */
    factor: number;
  } | null {
    const cur = this.chosenSample(sweep);
    let next: MoveVisionSample | null = null;
    for (const s of sweep.samples) {
      if (s.tMs > cur.tMs && (next === null || s.tMs < next.tMs)) next = s;
    }
    if (!next) return null;
    return {
      from: { mode: "masked", visible: this.samplePolygons(cur), explored: this.lastInput.explored, perceived: this.lastInput.perceived },
      to: { mode: "masked", visible: this.samplePolygons(next), explored: this.lastInput.explored, perceived: this.lastInput.perceived },
      factor: this.perf().reducedMotion ? 1 : computeFogBlendFactor(sweep.elapsed, cur.tMs, next.tMs),
    };
  }

  /** Drive the fog from the active vision-sweep(s) (bypasses `lastInput`/`renderVisibility` — the
   * sweep is a transient animation override, not a new derived frame). With exactly one active
   * sweep AND a next sample to fade toward, cross-fades between the current and next sample via
   * `Compositor.setVisibilityBlend`. Otherwise (no next sample yet to fade toward, or multiple
   * concurrent sweeps whose sample timelines aren't comparable to a single blend factor) falls
   * back to the union of every active sweep's chosen sample (a hard snap, no cross-fade).
   * @example
   * ```
   * // private method; not part of the public API
   * this.applyVisionSweep();
   * ```
   */
  private applyVisionSweep(): void {
    if (this.visionSweeps.size === 0) return;
    if (this.visionSweeps.size === 1) {
      const [sweep] = this.visionSweeps.values();
      const blend = this.sweepBlendInputs(sweep);
      if (blend) {
        this.compositor.setVisibilityBlend(blend.from, blend.to, blend.factor);
        // Both endpoints darken: a cell the cross-fade is clearing must never flash lit before
        // the darkness reaches it.
        this.lighting.setDarkness([...blend.from.visible, ...blend.to.visible]);
        return;
      }
    }
    const visible: Polygon[] = [];
    for (const sweep of this.visionSweeps.values()) {
      visible.push(...this.samplePolygons(this.chosenSample(sweep)));
    }
    this.compositor.setVisibility({ mode: "masked", visible, explored: this.lastInput.explored, perceived: this.lastInput.perceived });
    this.lighting.setDarkness(visible);
  }

  /** Routes a DOM pointerdown (screen coords) to the active tool first, falling back to camera
   * pan. Ignored while a gesture already owns the canvas (`toolGesture`/`panning`). Claims
   * `ev.pointerId` as the gesture owner — a second pointer's events are ignored by
   * {@link dispatchPointerMove}/{@link dispatchPointerUp} until this one ends (single-pointer by
   * design: no multi-touch/pen+mouse concurrency).
   * @param screen The pointer position in screen (DOM) coordinates.
   * @param ev The originating `PointerEvent` (forwarded to the tool; its `pointerId` becomes the
   * gesture owner).
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * declare const ev: PointerEvent;
   * engine.dispatchPointerDown({ x: 100, y: 200 }, ev);
   * ```
   */
  dispatchPointerDown(screen: Point, ev: PointerEvent): void {
    if (this.toolGesture || this.panning) return; // a gesture already owns the canvas
    this.activePointerId = ev.pointerId;
    if (this.activeTool && this.activeTool.onPointerDown(this.camera.screenToScene(screen), ev)) {
      this.toolGesture = true; // the tool claimed this gesture
      return;
    }
    this.panning = true; // no tool / not handled → camera pans
    this.lastPan = screen;
  }

  /** Routes a DOM pointermove to whichever gesture owns the in-flight drag (the active tool, or
   * the camera pan) — a no-op for any pointer that isn't the one {@link dispatchPointerDown}
   * claimed.
   * @param screen The pointer position in screen (DOM) coordinates.
   * @param ev The originating `PointerEvent`.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * declare const ev: PointerEvent;
   * engine.dispatchPointerMove({ x: 105, y: 200 }, ev);
   * ```
   */
  dispatchPointerMove(screen: Point, ev: PointerEvent): void {
    // Hover is tracked for every pointer, gesture or not: a mouse hovers with no button down.
    this.tokens.setHovered(this.tokens.tokenAt(this.camera.screenToScene(screen)));
    if (ev.pointerId !== this.activePointerId) return; // a non-owning pointer
    if (this.toolGesture && this.activeTool) {
      this.activeTool.onPointerMove(this.camera.screenToScene(screen), ev);
      return;
    }
    if (this.panning) {
      this.camera.panBy(screen.x - this.lastPan.x, screen.y - this.lastPan.y);
      this.lastPan = screen;
      this.applyCamera();
    }
  }

  /** Routes a DOM pointerup to the owning tool (if any), then releases gesture ownership
   * (`toolGesture`/`panning`/`activePointerId` all reset) regardless of which gesture was active
   * — a no-op for any pointer that isn't the one {@link dispatchPointerDown} claimed.
   * @param screen The pointer position in screen (DOM) coordinates.
   * @param ev The originating `PointerEvent`.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * declare const ev: PointerEvent;
   * engine.dispatchPointerUp({ x: 105, y: 200 }, ev);
   * ```
   */
  dispatchPointerUp(screen: Point, ev: PointerEvent): void {
    if (ev.pointerId !== this.activePointerId) return; // a non-owning pointer
    if (this.toolGesture && this.activeTool) {
      this.activeTool.onPointerUp(this.camera.screenToScene(screen), ev);
    }
    this.toolGesture = false;
    this.panning = false;
    this.activePointerId = null;
  }

  /** Resizes the backend's renderer/viewport to CSS pixels and redraws the grid for the new
   * bounds.
   * @param width The new viewport width, in CSS pixels.
   * @param height The new viewport height, in CSS pixels.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.setViewport(1280, 720);
   * ```
   */
  setViewport(width: number, height: number): void {
    this.viewport = { width, height };
    this.backend.resize(width, height);
    this.redrawGrid();
  }

  /** Force a re-reconcile. Needed for out-of-band `AssetChanged` notices, which
   * mutate the `AssetResolver` (cache-bust / placeholder) without a document
   * mutation, so the `store.subscribe` reconcile never fires for them.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.reconcileNow();
   * ```
   */
  reconcileNow(): void {
    this.reconciler.reconcile();
    this.tokens.reconcile(); // re-resolve token images too (AssetChanged path)
  }

  /** Re-run `vfxView.reconcile()` after an asset-metadata warm settles. A warm completing
   * carries no store commit (it is an out-of-band HTTP fetch), so the reconcile that would
   * resolve an emitter's `VfxEmission` has already run against a COLD `vfxAssets` cache and
   * failed the node closed — the same client-local re-projection shape `reapplyFootprints`
   * exists for (a footprints frame likewise carries no store commit).
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.reapplyVfx();
   * ```
   */
  reapplyVfx(): void {
    this.vfxView.reconcile();
  }

  /** Push the camera transform to the backend and redraw the grid for the new view.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.applyCamera();
   * ```
   */
  applyCamera(): void {
    const transform = this.camera.transform();
    this.backend.setCameraTransform(transform);
    this.opts.onTransformApplied?.(transform);
    this.opts.onCameraApplied?.(
      this.camera.screenToScene({ x: this.viewport.width / 2, y: this.viewport.height / 2 }),
    );
    this.redrawGrid();
  }

  /** Recomputes the visible scene rect from the current camera + viewport, then redraws the
   * grid layer for it. Called after any camera or viewport change ({@link applyCamera},
   * {@link setViewport}, {@link setGrid}) — never on its own by a caller outside `RenderEngine`.
   * @example
   * ```
   * // private method; not part of the public API
   * this.redrawGrid();
   * ```
   */
  private redrawGrid(): void {
    const tl = this.camera.screenToScene({ x: 0, y: 0 });
    const br = this.camera.screenToScene({ x: this.viewport.width, y: this.viewport.height });
    const rect = { x: tl.x, y: tl.y, w: br.x - tl.x, h: br.y - tl.y };
    // Opacity 0 hides the grid: no segments are stroked at all.
    const lines = this.gridOpacity === 0 ? [] : this.grid.lines(rect);
    this.backend.drawGrid(lines, this.gridColor, this.gridOpacity);
  }

  /** Registers a listener for the moment a scene's content is shown after a load. On each scene
   * load (`start`, a viewed-scene switch, a scene arriving in the store) the engine hides the
   * content while the background and the token pictures of the first frame load, then shows it
   * and reports how the wait ended. A scene with nothing to load reports `"loaded"` at once.
   * @param cb Called with `"loaded"` when every picture loaded, `"failed"` when any failed
   * (failed parts draw their fallback), or `"timeout"` after `STAGE_REVEAL_TIMEOUT_MS`.
   * @returns A function that removes the listener.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * const off = engine.onReveal((outcome) => { void outcome; });
   * off();
   * ```
   */
  onReveal(cb: (outcome: RevealOutcome) => void): () => void {
    this.revealListeners.add(cb);
    return () => { this.revealListeners.delete(cb); };
  }

  /** Registers a listener for the moment the engine starts holding a scene's content hidden
   * while it loads (the counterpart of {@link onReveal}).
   * @param cb Called with no arguments each time a hold begins.
   * @returns A function that removes the listener.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * const off = engine.onHold(() => {});
   * off();
   * ```
   */
  onHold(cb: () => void): () => void {
    this.holdListeners.add(cb);
    return () => { this.holdListeners.delete(cb); };
  }

  /** Starts a reveal wait when the viewed scene differs from the one the last wait belonged to:
   * snapshots the image loads the latest reconcile started, hides the scene content until they
   * settle or `STAGE_REVEAL_TIMEOUT_MS` passes, then shows it. A viewed scene of `null`, or a
   * backend with nothing in flight (or no `settleLoads`), reveals at once.
   * @example
   * ```ts
   * // private method; not part of the public API
   * this.armReveal();
   * ```
   */
  private armReveal(): void {
    const scene = this.viewedScene();
    if (scene === this.revealScene) return;
    this.revealScene = scene;
    this.cancelReveal();
    const gen = this.revealGen;
    const pending = scene === null ? null : (this.backend.settleLoads?.() ?? null);
    if (pending === null) {
      this.backend.setSceneVisible?.(true);
      this.emitReveal("loaded");
      return;
    }
    this.backend.setSceneVisible?.(false);
    for (const cb of [...this.holdListeners]) cb();
    this.revealTimer = setTimeout(() => this.finishReveal(gen, "timeout"), STAGE_REVEAL_TIMEOUT_MS);
    void pending.then((loaded) => this.finishReveal(gen, loaded ? "loaded" : "failed"));
  }

  /** Ends the reveal wait `gen` belongs to: shows the content and reports `outcome`. A stale
   * `gen` (a newer wait began, or the engine was destroyed) does nothing.
   * @param gen The wait generation the caller was armed with.
   * @param outcome How the wait ended.
   * @example
   * ```ts
   * // private method; not part of the public API
   * this.finishReveal(this.revealGen, "loaded");
   * ```
   */
  private finishReveal(gen: number, outcome: RevealOutcome): void {
    if (gen !== this.revealGen) return;
    this.cancelReveal();
    this.backend.setSceneVisible?.(true);
    this.emitReveal(outcome);
  }

  /** Reports `outcome` to every `onReveal` listener.
   * @param outcome How the wait ended.
   * @example
   * ```ts
   * // private method; not part of the public API
   * this.emitReveal("loaded");
   * ```
   */
  private emitReveal(outcome: RevealOutcome): void {
    for (const cb of [...this.revealListeners]) cb(outcome);
  }

  /** Drops the pending reveal timer and invalidates any settle still in flight.
   * @example
   * ```ts
   * // private method; not part of the public API
   * this.cancelReveal();
   * ```
   */
  private cancelReveal(): void {
    this.revealGen++;
    if (this.revealTimer !== null) clearTimeout(this.revealTimer);
    this.revealTimer = null;
  }

  /** Tears down this engine instance: unsubscribes from the document store and the `vision`
   * channel, then calls `DisplayBackend.destroy()` — which releases all GPU resources and
   * detaches the canvas. Does not individually tear down each doc-type
   * view (tokens/drawings/templates/walls/regions/pings); their render nodes are reclaimed as
   * part of the backend's own teardown, not by a per-view `destroy()` call here. Call once, when
   * the host unmounts the canvas; the instance is not reusable afterward.
   * @example
   * ```ts
   * import type { RenderEngine } from "@shadowcat/render";
   *
   * declare const engine: RenderEngine;
   * engine.destroy();
   * ```
   */
  destroy(): void {
    this.cancelReveal();
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.sceneSub?.unsubscribe();
    this.sceneSub = null;
    this.backend.destroy();
  }
}
