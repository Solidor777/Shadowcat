import type { RenderHint, VfxAnchor } from "@shadowcat/core";
import type { EmoteKind } from "./emote-view";

/** A point in scene coordinates. */
export interface Point {
  /** Scene x-coordinate. */
  x: number;
  /** Scene y-coordinate. */
  y: number;
}
/** A line segment in scene coordinates (grid lines). */
export interface LineSeg {
  /** First endpoint's scene x-coordinate. */
  x1: number;
  /** First endpoint's scene y-coordinate. */
  y1: number;
  /** Second endpoint's scene x-coordinate. */
  x2: number;
  /** Second endpoint's scene y-coordinate. */
  y2: number;
}

/** Resolution-independent polygon geometry, scene coords, flat
 * [x0,y0,x1,y1,…]. Consumed by the compositor; defined here so the public
 * value-type surface is one module. */
export interface Polygon {
  /** Flat `[x0,y0,x1,y1,…]` coordinate pairs — see the interface doc for the encoding. */
  points: number[];
}

/** Camera transform applied to the world container: translate then uniform scale. */
export interface CameraTransform {
  /** World-container translation, x. */
  x: number;
  /** World-container translation, y. */
  y: number;
  /** Uniform scale factor applied after translation. */
  scale: number;
}

/** Visibility for the mask slot (scene coords). `mode:"all"` = no fog (GM / no occlusion).
 * `mode:"masked"` = three-state fog: **unexplored** (outside both sets) = darkest, **explored**
 * (in `explored`, not `visible`) = dimmed memory, **visible** = clear. Empty `visible` + empty
 * `explored` ⇒ full dark fog (see nothing), NOT "see everything". `explored` is the persistent
 * memory layer (rect polygons rasterized from the server's per-(scene,player) explored cells);
 * `visible ⊆ explored` semantically (a visible cell is also explored). */
export interface VisibilityInput {
  /** `"all"` (no fog) or `"masked"` (three-state fog) — see the interface doc. */
  mode: "all" | "masked";
  /** Polygons rendered as the clear (currently visible) fog state — see the interface doc. */
  visible: Polygon[];
  /** Polygons rendered as the dimmed-memory (explored, not currently visible) fog state — see
   * the interface doc. */
  explored: Polygon[];
  /** Ids of tokens the recipient perceives ONLY through a creature sense (tremorsense & kin),
   * scene-filtered by `RenderEngine.toVisibility` exactly like `visible`/`explored`. Empty for
   * `mode:"all"` and on any missing/garbled `perceived` payload key — fail-closed, an absent
   * list never widens the render. The compositor ignores this field (it paints fog only);
   * `RenderEngine.applyDerived` consumes it, and `TokenView.toSpec`/`PixiBackend.setToken`
   * raise a listed token's node above the fog/lighting overlays. */
  perceived: string[];
}

/** A token's animatable transform (scene coords; `(x,y)` = center). */
export interface TokenTransform {
  /** Center's scene x-coordinate. */
  x: number;
  /** Center's scene y-coordinate. */
  y: number;
  /** Facing, in degrees — the value `PixiBackend.setToken` assigns to
   * `visualContainer.angle`. */
  rotation: number;
}

/** Asset UUIDs already resolved to serve URLs by the AssetResolver — the backend never
 * resolves asset ids itself, mirroring today's `assets.url(...)` call in `TokenView.toSpec`. */
export type ResolvedAnimatedSource =
  | {
      /** Discriminant: an ordered list of independently-loaded frame images. */
      type: "frames";
      /** Serve URLs, in playback order (already asset-id-resolved). */
      urls: string[];
    }
  | {
      /** Discriminant: a single sprite-sheet image sliced into a `rows`×`cols` grid. */
      type: "sheet";
      /** Sprite-sheet image serve URL (already asset-id-resolved). */
      url: string;
      /** Sheet row count; sliced row-major by `PixiBackend.loadAnimatedTextures`. */
      rows: number;
      /** Sheet column count; sliced row-major by `PixiBackend.loadAnimatedTextures`. */
      cols: number;
      /** Frame count to use, capped at `rows*cols`; omitted uses every cell. */
      count?: number;
      /** Per-frame display duration in ms, in playback order; omitted = a uniform default the
       * caller applies (existing token-face callers that never set this field are unaffected). */
      frameMs?: number[];
    };

/** A resolved PixiJS-spritesheet-format VFX source: an atlas image + a sidecar JSON in
 * PixiJS's spritesheet format (`frames`/`animations`/`meta`), already asset-id-resolved to
 * serve URLs. Distinct discriminant key (`kind`, not `type`) from `ResolvedAnimatedSource`'s
 * own `"sheet"` arm (`type: "sheet"`) — the two are unrelated shapes that happen to share the
 * English word "sheet"; a consumer checks `"imageUrl" in source` before falling back to
 * `source.type`. */
export interface ResolvedSheetSource {
  /** Discriminant. */
  kind: "sheet";
  /** Atlas image serve URL. */
  imageUrl: string;
  /** Sidecar spritesheet-JSON serve URL. */
  sheetUrl: string;
  /** The named animation within the sidecar's `animations` map to play. */
  animation: string;
}

/** A resolved, tick-driven VFX render node: an emitter (tracking a token) or a one-shot
 * (fixed at spawn), already URL-resolved. */
export interface VfxNodeSpec {
  /** Always `"vfx"` — included so a node's target layer is self-describing, matching
   * `ShapeNodeSpec.layer`'s convention. */
  layer: "vfx";
  /** Center's scene x-coordinate. */
  x: number;
  /** Center's scene y-coordinate. */
  y: number;
  /** Uniform scale multiplier. */
  scale: number;
  /** Rotation in degrees. */
  rotation: number;
  /** The resolved animation source to play. */
  source: ResolvedAnimatedSource | ResolvedSheetSource;
  /** `true` loops for the node's lifetime; `false` removes itself on completion
   * (`DisplayBackend.setVfx`'s node calls back through `onDone`). */
  loop: boolean;
  /** `true` freezes the node at its sequence's final frame on load (reduced-motion emitters)
   * — the backend jumps `elapsedMs` to the sequence total rather than playing through first. */
  startAtEnd?: boolean;
  /** Draw order among simultaneous vfx nodes at the same point: `"below"` (0), `"token"` (1),
   * `"above"` (2) for an emitter — see `VfxAnchor`'s own doc for the placement rule this
   * mirrors; `"point"` (also 1) for a one-shot, which has no token to anchor relative to. */
  anchor: VfxAnchor | "point";
  /** The emitter's owning token id, present only for `emitter:<token>` nodes — absent for a
   * one-shot. */
  token?: string;
  /** Optional tint applied to the art, packed `0xRRGGBB`. */
  tint?: number;
}

/** An authored art transform, already resolved for the backend: anchor and scale are the raw
 * authored numbers, the tint is packed `0xRRGGBB` (the backend never parses colors). Absent on a
 * `ResolvedArtVisual` means the centered, unscaled, untinted default. */
export interface ResolvedArtTransform {
  /** Horizontal anchor as a fraction of the art's box; `0.5` is centered. */
  anchorX: number;
  /** Vertical anchor as a fraction of the art's box; `0.5` is centered. */
  anchorY: number;
  /** Multiplier on the art's drawn size against the token's box. */
  scale: number;
  /** Multiply tint, packed `0xRRGGBB`; absent for none. */
  tint?: number;
  /** Direction the art faces as drawn, degrees in the `TokenNodeSpec.rotation` convention; the
   * backend turns the art by the token's rotation minus this. Absent means the art faces +x. */
  facing?: number;
}

/** A resolved, already-URL'd art visual: a static image, or a tick-driven animation. This is
 * both a `TokenNodeSpec.visual` arm in its own right and the `art` payload of a resolved
 * `"generated"` visual (whose frame composes around exactly these two drawable kinds). */
export type ResolvedArtVisual =
  | {
      /** Discriminant: a static image visual. */
      kind: "image";
      /** Resolved image serve URL (already asset-id-resolved). */
      url: string;
      /** Authored anchor/scale/tint of the art; absent for the default framing. */
      transform?: ResolvedArtTransform;
    }
  | {
      /** Discriminant: a tick-driven animated visual. */
      kind: "animated";
      /** Resolved frame/sheet source — see `ResolvedAnimatedSource`. */
      source: ResolvedAnimatedSource;
      /** Playback rate, in frames per second — the `fps` `computeAnimatedFrame` scales
       * `elapsedMs` by. */
      fps: number;
      /** `true` wraps at the end of the sequence; `false` holds the final frame — see
       * `computeAnimatedFrame`. */
      loop: boolean;
      /** Authored anchor/scale/tint of the art; absent for the default framing. */
      transform?: ResolvedArtTransform;
    };

/** One built-in per-token art effect, applied to the token's visual by the backend (composed
 * into a single `ColorMatrixFilter` by `PixiBackend.updateTokenFx`, in array order). Every color
 * is already packed `0xRRGGBB` and every strength already clamped to `[0,1]` by `TokenView.toSpec`
 * — the backend never parses colors. Entries compose: a `tint` scales the
 * art's channels toward the given color, a `desaturate` strips color to luminance, a `highlight`
 * brightens the art toward the given color. */
export type TokenFx =
  | {
      /** Discriminant: scale the art's RGB channels toward `color`, by `strength`. */
      kind: "tint";
      /** Tint target color, packed `0xRRGGBB`. */
      color: number;
      /** Blend amount, `[0,1]`: `0` = no effect, `1` = full channel multiply by `color`. */
      strength: number;
    }
  | {
      /** Discriminant: strip the art to luminance (full desaturation; no strength — partial
       * desaturation is a `tint` toward the art's own gray). */
      kind: "desaturate";
    }
  | {
      /** Discriminant: brighten the art toward `color`, by `strength`. Produced for a token's
       * selection signifier and for condition-registry `highlight` fx; a `"target"` source is
       * reserved for this same arm (a targeted token would brighten the same way) but has no
       * producer — no targeting feature exists. */
      kind: "highlight";
      /** Brighten-toward target color, packed `0xRRGGBB`. */
      color: number;
      /** Blend amount, `[0,1]`: `0` = no effect, `1` = the art replaced by `color`. */
      strength: number;
    }
  | {
      /** Discriminant: scale the art's overall opacity by `strength`, composed into the SAME
       * `ColorMatrixFilter` as the other fx entries (the matrix's alpha row) — no separate
       * `container.alpha` mechanism. Produced by `TokenView`'s ghost-other-levels rendering. */
      kind: "alpha";
      /** Opacity multiplier, `[0,1]`: `0` = fully transparent, `1` = no effect. */
      strength: number;
    };

/** A request to draw the built-in default token image on a token's generated frame. */
export interface DefaultTokenArt {
  /** Image identity (`defaultTokenTextureKey`); a different key redraws. */
  key: string;
  /** Fill color, packed `0xRRGGBB`. */
  color: number;
}

/** A generated token composition: `art` cropped to `crop`, over an optional background fill,
 * ringed by an optional decorative border. */
export interface GeneratedTokenVisual {
  /** Discriminant: a generated composition. */
  kind: "generated";
  /** The art being framed — never itself `"generated"` (`resolveTokenVisual` fails closed
   * on nesting before a spec reaches the backend). Absent for a frame-only composition
   * (the generic hidden-identity silhouette): the backend draws the background, ring and
   * border and loads no texture. */
  art?: ResolvedArtVisual;
  /** The shape `art` is cropped to: the inscribed ellipse of the token extent
   * (`"circle"`), or the extent rect (`"square"`). */
  crop: "circle" | "square";
  /** Decorative ring drawn around the cropped art, or absent for none — authored data,
   * distinct from the outer faction border (`borderColor`). */
  border?: {
    /** Ring color, packed `0xRRGGBB` (already `parseColor`-resolved). */
    color: number;
    /** Ring width, in token-fraction px. */
    width: number;
  };
  /** Fill drawn behind the cropped art (in the crop shape), or absent for none. */
  background?: {
    /** Fill color, packed `0xRRGGBB` (already `parseColor`-resolved). */
    color: number;
  };
  /** The built-in default token image, drawn centred over a frame-only composition, or
   * absent for none. The backend draws the SVG the host supplies through
   * `RenderEngineOpts.defaultTokenArtSvg` for the key, when the backend implements
   * `DisplayBackend.setDefaultTokenArt`; a backend without it draws no image. */
  defaultArt?: DefaultTokenArt;
}

/** A resolved token render node: transform + size + resolved visual + faction border +
 * footprint shape + the perceived (creature-sense) flag. */
export interface TokenNodeSpec {
  /** Center's scene x-coordinate — from `resolveTokenBox`. */
  x: number;
  /** Center's scene y-coordinate — from `resolveTokenBox`. */
  y: number;
  /** Bounding-box width, in scene (px) units — `resolveTokenBox`'s read of the server's resolved
   * extent, or the token engine's own `w` where the server has stated none. */
  w: number;
  /** Bounding-box height, in scene (px) units — `resolveTokenBox`'s read of the server's resolved
   * extent, or the token engine's own `h` where the server has stated none. */
  h: number;
  /** Facing, in degrees — see `TokenTransform.rotation`. */
  rotation: number;
  /** The resolved, already-URL'd visual to draw: an art visual (see `ResolvedArtVisual`), or a
   * generated composition framing one. */
  visual: ResolvedArtVisual | GeneratedTokenVisual;
  /** The generated composition drawn in place of `visual` once its picture fails to load (the
   * same silhouette and default image a token with no picture draws), or absent for none. A
   * token whose picture fails stays shown instead of vanishing. */
  fallbackVisual?: GeneratedTokenVisual;
  /** Faction border color (0xRRGGBB), or null for no border. */
  borderColor: number | null;
  /** The viewer's "mine" ring, drawn outside the faction border, or absent for none. */
  ownerRing?: {
    /** Ring color, packed `0xRRGGBB`. */
    color: number;
  };
  /** Upright marker chips along the token's top edge: condition glyphs (emoji) from
   * `resolveConditions`, then an elevation chip (`↑n`/`↓n`) when the token is off the ground
   * plane (`TokenView.toSpec`). */
  badges: string[];
  /** The glyph of the token's overlay condition — the first condition flagged `overlay` in
   * effective order — drawn large and centered over the art, below the badge chips, or absent
   * for none. The condition's badge chip is still present in `badges`. */
  overlayIcon?: string;
  /** Footprint shape: drives the border outline + hit-test. */
  shape: "square" | "circle";
  /** `true` = the token is perceived ONLY through a creature sense (tremorsense & kin), so its
   * node renders THROUGH fog and darkness: `PixiBackend.setToken` parents it to the dedicated
   * above-`mask` container instead of the `tokens` layer (same node re-parented — never a
   * duplicate copy), and back when the token leaves the perceived set. Terrain fog itself is
   * untouched (no fog holes). */
  perceived: boolean;
  /** The token's aura disc, drawn UNDER the art (a `container` child ordered below
   * `visualContainer`), or absent for none. Fully pre-resolved by `TokenView.toSpec`: color is
   * already `parseColor`-packed, radius already converted from grid cells to scene units — the
   * backend never parses colors or computes grid math. */
  aura?: {
    /** Disc fill color, packed `0xRRGGBB`. */
    color: number;
    /** Disc fill opacity, read-side-clamped to `[0,1]` by the resolver. */
    opacity: number;
    /** Disc radius, in scene units. */
    radius: number;
  };
  /** Built-in art effects (see `TokenFx`), composed by the backend onto the token's visual
   * container — the fx rotate with the art; the badge chips stay clean. Fully pre-resolved by
   * `TokenView.toSpec` (condition-registry fx folded in condition array order, the
   * creature-sense marker tint when `perceived`, then the selection highlight); absent or empty
   * for no effects. */
  fx?: TokenFx[];
  /** The token's facing-vision wedge, drawn ON the rotating `visualContainer` (so it turns with
   * the token), or absent for none. Present only for a viewer entitled to see the token's facing
   * (`TokenView`'s `facingWedgeVisible`) on a scene whose resolved `facingVision` switch is on.
   * Fully pre-resolved: lengths already in scene units, angle in degrees. */
  facing?: {
    /** Forward arc width, in degrees, centered on the facing direction (+x at rotation 0). */
    arc: number;
    /** All-round awareness radius, in scene units; `0` draws no ring. */
    near: number;
    /** Wedge length, in scene units. */
    radius: number;
  };
  /** The token's nameplate text, drawn upright ABOVE the token, or absent for none. Present only
   * while the server delivers a nameplate to this viewer AND its mode is revealing now
   * (`TokenView.toSpec`); the text is the server's name or the client's fallback label. */
  nameplate?: string;
  /** The token's attribute bars, stacked BELOW the token in order, or absent for none. Each bar
   * is a fill fraction already clamped to `[0,1]` and a packed color — the backend never sees
   * the raw current/max numbers. Present only for the bars revealing now. */
  bars?: {
    /** The bar's label. */
    label: string;
    /** Filled fraction, `current / max` clamped to `[0,1]` (`0` when `max` is not positive). */
    fraction: number;
    /** Fill color, packed `0xRRGGBB`. */
    color: number;
  }[];
}

/** A drawn shape node: a polyline/polygon (flat scene-coord points) with optional fill
 * and stroke, parented to `layer`. Drawings + templates reconcile to this; all shape
 * tessellation (`circlePoints`/`conePoints`/`squarePoints`/`rectPoints`/`ellipsePoints`)
 * happens before reaching the backend. */
export interface ShapeNodeSpec {
  /** Target core-layer id (e.g. `"drawings"`, `"regions"`) — see the `layers` module's
   * `CORE_LAYERS`. */
  layer: string;
  /** Flat `[x0,y0,x1,y1,…]` scene-coord points, already tessellated before reaching the
   * backend. For a compound (multi-part) shape this is the FIRST additive ring; the rest
   * are `extraParts`. */
  points: number[];
  /** Additional additive rings unioned with `points` in the same fill/stroke (a compound
   * region's second-and-later additive parts). Absent for every single-shape node; the
   * rings overlap-blend under the shared fill alpha, which is the accepted rendering of two
   * overlapping parts of ONE authored region (the parts' union is what the server composes
   * cell-wise — this is a drawing, not the coverage read). */
  extraParts?: number[][];
  /** Hole rings subtracted from the additive union, rendered by the backend through an
   * inverse mask (the fog sheets' own `setMask({ inverse: true })` mechanism, per-region)
   * and excluded from hit-testing — a point inside a hole is NOT inside the shape. Absent
   * for every shape with no hole parts. */
  holes?: number[][];
  /** `true` draws the point list as a closed polygon (fill-eligible); `false` as an open
   * polyline (no fill). */
  closed: boolean;
  /** Outline styling, or `null` for no stroke. */
  stroke: {
    /** Stroke color, `0xRRGGBB`. */
    color: number;
    /** Stroke width, in scene (px) units. */
    width: number;
    /** Dash pattern in scene units (`on` drawn, `off` skipped), or absent for a solid stroke. The
     * pattern runs continuously along the path across vertices, over an open polyline and over a
     * closed ring (closing edge included) alike. */
    dash?: {
      /** Length of each drawn dash, in scene units. */
      on: number;
      /** Length of each gap, in scene units. */
      off: number;
    };
  } | null;
  /** Fill styling, or `null` for no fill (also unused when `closed` is `false`). */
  fill: {
    /** Fill color, `0xRRGGBB`. */
    color: number;
    /** Fill opacity, `[0,1]`. */
    alpha: number;
  } | null;
}

/** A canvas tool. The engine routes pointer events (in scene coords) to the active
 * tool first; `onPointerDown` returning true claims the gesture (else camera pans).
 * `onDeactivate` is called by `ToolController.toggle` whenever this tool is swapped
 * away (including toggling it off); tools that hold overlay state must clear it here
 * to satisfy the mid-gesture-clear invariant. */
export interface SceneTool {
  /** Handle a pointer-down at scene point `p`. Returning `true` claims the gesture (further
   * move/up events for it route to this tool); returning `false` lets the engine fall back to
   * camera pan for this gesture.
   * @param p The pointer-down position, in scene coordinates.
   * @param ev The originating `PointerEvent`.
   * @returns `true` to claim the gesture, `false` to defer to camera pan. */
  onPointerDown(p: Point, ev: PointerEvent): boolean;
  /** Handle a pointer-move while this tool owns the gesture (only called for a gesture whose
   * `onPointerDown` returned `true`).
   * @param p The pointer's current position, in scene coordinates.
   * @param ev The originating `PointerEvent`. */
  onPointerMove(p: Point, ev: PointerEvent): void;
  /** Handle a pointer-up while this tool owns the gesture, ending it.
   * @param p The pointer-up position, in scene coordinates.
   * @param ev The originating `PointerEvent`. */
  onPointerUp(p: Point, ev: PointerEvent): void;
  /** Optional teardown called on tool swap/deactivation. Clear any live overlays here. */
  onDeactivate?(): void;
  /** The documents a context menu at `p` acts on: what the tool picks there, or the whole selection
   * it belongs to. A tool without this keeps the right button and the held touch for itself.
   * @param p The pointer position, in scene coordinates.
   * @returns The documents' ids; empty opens no menu. */
  onContextMenu?(p: Point): string[];
  /** Drops the gesture in flight without committing it, because it opened a context menu. Every
   * tool with `onContextMenu` implements this. */
  onPointerCancel?(): void;
  /** `true` for a tool that authors walls: the engine draws every wall while this tool is the
   * active one, even in a scene whose `wallsVisible` is off (which otherwise draws door walls only). Absent ⇒ the tool does not affect
   * wall visibility. */
  revealsWalls?: boolean;
}

/** A vision-polygon sample paired with a MoveSample by `tMs` (mover-only trajectory vision; a
 * MoveStream's `moverVision` is `null` for observers). Feeds the fog progressively during the
 * mover's own animation playback (`animateSamples`'s `moverVision` argument): the sample with the
 * greatest `tMs <= clock` is applied via `VisibilityInput{mode:"masked"}`, reverting to the last
 * subscription-derived vision at animation end. */
export interface MoveVisionSample {
  /** Server-clock offset, in ms, this sample applies from — see the interface doc's
   * `tMs <= clock` selection rule. */
  tMs: number;
  /** One raycast-visibility polygon per group, each a list of `[x,y]` scene-coord vertices. */
  polygons: [number, number][][];
}

/** A carried-light sample paired with a MoveSample by `tMs`: the mover's enabled emission
 * raycast at that instant (`animateSamples`'s `moverLight` argument). Full for the mover and a
 * plain GM; an observer receives only the samples whose glow reached their vision, `null` when
 * none did. Drives the lighting sweep: the sample chosen by the same `chooseVisionSample` rule
 * the fog sweep uses is rasterized onto the cells within `dim` of `pos` that lie inside its
 * polygons AND the viewer's own line of sight, unioned over the held lighting frame. */
export interface MoveLightSample {
  /** Server-clock offset, in ms, this sample applies from. */
  tMs: number;
  /** The emitter's scene-coordinate `[x, y]` position at this sample. */
  pos: [number, number];
  /** Full-brightness reach from `pos`, scene units. */
  bright: number;
  /** Dim-light outer reach from `pos`, scene units. */
  dim: number;
  /** Packed `0xRRGGBB` light color. */
  color: number;
  /** The emission's intensity in `[0, 1]` — the sample is self-describing, so the server's
   * per-recipient clip composes it into the illumination field without a document read. */
  intensity: number;
  /** The emission's falloff curve across the dim band (`FalloffCurve`'s wire spelling). */
  falloff: "linear" | "quadratic" | "none";
  /** Cone width in degrees; absent for a radial light. */
  angle?: number;
  /** Effective cone direction in degrees at this sample (`0` = +x, growing toward +y); present
   * exactly when `angle` is. */
  rotation?: number;
  /** The light's occluded illumination polygon(s), each a list of `[x,y]` scene-coord
   * vertices — NOT clipped to the viewer's sight; the sweep intersects them itself. */
  polygons: [number, number][][];
}

/** One visible cell's lighting: grid coords + gradation band index + packed tint + hint ref +
 * resolved corner geometry. `hint` is an index into `LightingInput.hints`; -1 = no hint. */
export interface LitCell {
  /** Grid column index (square), or hex axial q. */
  i: number;
  /** Grid row index (square), or hex axial r. */
  j: number;
  /** Gradation band index — see `LightingInput.bands`. */
  band: number;
  /** Packed tint value for this cell. */
  tint: number;
  /** Index into `LightingInput.hints` — see the interface doc for the `-1` sentinel. */
  hint: number;
  /** This cell's scene-coordinate corners — `Grid.cellVertices(i, j)` on the active grid, resolved
   * by the caller so `Lighting`/the backend never re-derive cell geometry from `i`/`j` and a flat
   * cell size: a hex scene's axial indices are not square-indexable as `i*cellSize`/`j*cellSize`,
   * so the geometry is resolved once here. Square: an axis-aligned rect. Hex: a pointy-top
   * hexagon. */
  corners: Point[];
}

/** Parsed lighting for the active scene (engine-internal, pre-resolution). `null` ⇒ no overlay
 * (GM `mode:"all"`, or garbled/missing data — lighting is cosmetic, fog is the secrecy gate).
 * Fail-safe: null means no tint overlay, which is always safe because the server already decided
 * which cells are visible (`toVisibility` is the secrecy gate, not this). */
export interface LightingInput {
  /** Active scene's cell size, in px. */
  cell: number;
  /** Gradation bands, brightest-first. */
  bands: {
    /** Band name (e.g. `"bright"`, `"dim"`, `"dark"`). */
    name: string;
    /** Band floor — the minimum [0,1] illumination value admitting this band; mirrors
     * `scene::lighting::Band.min_illumination`, wire-keyed `min` by `compute_derived`. */
    min: number;
  }[];
  /** `renderHints` lookup table; `LitCell.hint` indexes into this. */
  hints: RenderHint[];
  /** Active scene's visible cells. */
  cells: LitCell[];
}

/** Which lattice point `SceneToolHost.snap` resolves a point to while snapping is enabled:
 * `"center"` snaps to the containing/nearest cell's center; `"vertex"` snaps to the nearest
 * cell corner (`Grid.snapVertex`); `"edge"` snaps to the nearest point on the nearest cell
 * edge (`Grid.snapEdge`). Orthogonal to the snap on/off axis
 * (`SceneToolHost.setSnapEnabled`): the mode selects the snap TARGET, never whether a snap
 * happens. */
export type SnapMode = "center" | "vertex" | "edge";

/** Options for `SceneToolHost.panToPoint` / `panToToken`. The easing curve is the scene's
 * resolved token-move easing and reduced motion follows the performance budget, so neither is a
 * per-call choice. */
export interface PanToOptions {
  /** Tween length in milliseconds; defaults to the camera's own default. */
  durationMs?: number;
  /** `panToToken` only: also show the token's selection highlight for a short fixed time
   * (`TOKEN_FLASH_MS`) so the eye finds it. The selection itself is untouched; reduced motion
   * shows the same steady highlight for the same time. */
  flash?: boolean;
}

/** A draft of the grid and map placement, drawn by `SceneToolHost.previewGrid` before it is kept. */
export interface GridPreview {
  /** Cell size in scene units. */
  size: number;
  /** The map picture's horizontal offset, in scene units. */
  offsetX: number;
  /** The map picture's vertical offset, in scene units. */
  offsetY: number;
  /** The map picture's scale factor (1 is 100%). */
  scale: number;
}

/** The engine surface tools drive (via the AppContext `scene` bridge). The
 * RenderEngine implements this; a detached bridge no-ops. */
export interface SceneToolHost {
  /** Set (or clear) the active tool; the no-tool case falls back to camera pan/zoom.
   * @param tool The tool to activate, or `null` so the camera owns all gestures. */
  setActiveTool(tool: SceneTool | null): void;
  /** Snap a scene point to the active grid per the current snap mode (see
   * `setSnapMode`): the containing/nearest cell's CENTER under `"center"` (square: the
   * containing cell's center; hex: the nearest hex's center), the nearest cell VERTEX
   * under `"vertex"`, the nearest point on a cell EDGE under `"edge"`.
   * @param p A scene-coordinate point.
   * @returns `p` snapped per the active mode, or `p` unchanged when snapping is disabled. */
  snap(p: Point): Point;
  /** Toggle the scene-level snap-to-grid axis: disabled makes `snap` identity
   * (free-form float placement/movement for a snap-off scene); grid RENDERING is unaffected —
   * a snap-off scene may still display its reference grid. Every tool that calls `snap` via
   * the AppContext `scene` bridge inherits this automatically.
   * @param enabled `false` disables snapping (free-form placement/movement); `true` re-enables
   * it. */
  setSnapEnabled(enabled: boolean): void;
  /** Select WHICH lattice point `snap` resolves to (see `SnapMode`) — an axis orthogonal
   * to `setSnapEnabled`'s whether-to-snap toggle, so a snap-off scene stays identity under
   * either mode. Every tool that calls `snap` via the AppContext `scene` bridge inherits the
   * mode automatically; no per-tool opt-in exists.
   * @param mode The snap-target mode to apply. */
  setSnapMode(mode: SnapMode): void;
  /** Animate the camera so scene point `(x,y)` is centered in the viewport (snaps instantly
   * under the reduced-motion budget). A manual pan or zoom cancels it.
   * @param x The scene x-coordinate to center.
   * @param y The scene y-coordinate to center.
   * @param opts Optional tween duration. */
  panToPoint(x: number, y: number, opts?: PanToOptions): void;
  /** Animate the camera to center on token `tokenId`, tracking the token's LIVE (tweened)
   * position each frame so a moving token is followed rather than panned to a stale spot. A
   * token the view does not track is a no-op.
   * @param tokenId The token document id to center on.
   * @param opts Optional tween duration. */
  panToToken(tokenId: string, opts?: PanToOptions): void;
  /** Fit the camera to the part of the map the viewer can see: the whole scene for a viewer with
   * no fog, the revealed area for a fogged viewer. The scale stays within the fit clamp. */
  fitToVisible(): void;
  /** Draw a draft grid on the viewed scene without writing anything: the grid lines at the draft's
   * cell size and the map picture at its offset and scale. Local to this client; `null` ends the
   * preview and returns to the stored scene values.
   * @param draft The draft to draw, or `null` to restore the stored values. */
  previewGrid(draft: GridPreview | null): void;
  /** The badge chips drawn on a token: its condition glyphs, then its elevation.
   * @param id The token document id.
   * @returns The chip texts, or `null` when the view does not show the token. */
  tokenBadges(id: string): string[] | null;
  /** Mark a token as locally dragging so its sprite snaps to the authoritative
   * transform (no tween lag) while a remote move still tweens; null clears it.
   * @param id The token document id to mark as dragging, or `null` to clear it. */
  setDraggingToken(id: string | null): void;
  /** Draw an ephemeral, non-document preview (tool in-progress shape) into the overlay.
   * @param shapes The preview shapes (no `layer` field — always the `overlays` layer). */
  previewOverlay(shapes: Omit<ShapeNodeSpec, "layer">[]): void;
  /** Clear the ephemeral preview overlay. */
  clearOverlay(): void;
  /** Whole-cell distance between two scene points via the active grid (measurement).
   * @param a The first scene point.
   * @param b The second scene point.
   * @returns The whole-cell distance between `a` and `b` on the active grid. */
  gridDistance(a: Point, b: Point): number;
  /** Draw the client-local measurement overlay (a segment + a distance label).
   * @param from The segment's start point (scene coords).
   * @param to The segment's end point (scene coords).
   * @param label The distance label text to center on the segment. */
  drawMeasure(from: Point, to: Point, label: string): void;
  /** Clear the measurement overlay. */
  clearMeasure(): void;
  /** Spawn a transient ping ring at scene `(x,y)` (from a received/own ping).
   * @param x The ping's scene x-coordinate.
   * @param y The ping's scene y-coordinate. */
  addPing(x: number, y: number): void;
  /** Spawn a transient emote overlay above `tokenId`'s current position (from a
   * received/own emote/caption). A token the host cannot resolve renders no overlay — the
   * relay is room-wide, so recipients drop overlays for unknown token ids.
   * @param tokenId The token document id the overlay plays over.
   * @param emote The emote glyph(s) or caption text.
   * @param kind Which draw treatment the caller wants; defaults to `"glyph"`. */
  addEmote(tokenId: string, emote: string, kind?: EmoteKind): void;
  /** Drive a smooth local walk of a token along a route's scene-coord waypoints.
   * @param id The token document id to animate.
   * @param path Scene-coord `[x,y]` waypoints, in walk order. */
  animateAlongPath(id: string, path: [number, number][]): void;
  /** Drive server-broadcast sample-based playback: interpolates position between adjacent
   * MoveSamples by tMs; hides the token across occlusion gaps. `serverNow` is optional, used
   * once at call time as `Math.max(0, serverNow() - startServerMs)` to compute catch-up elapsed
   * time; when absent, elapsed starts at `0` (no catch-up assumed — NOT a `Date.now` fallback).
   * `moverVision` (mover-only; null for observers) drives a progressive fog sweep in step with
   * this same clock — see `MoveVisionSample`.
   * @param id The token document id whose playback this drives.
   * @param samples Position samples, each a `{tMs, pos}` pair; interpolated between adjacent
   * samples by `tMs`.
   * @param durationMs Total playback duration in ms (also the vision sweep's duration, when one
   * starts).
   * @param startServerMs The server clock time (ms) at which this playback begins.
   * @param serverNow Optional server-clock accessor, used once at call time to compute catch-up
   * elapsed time (see above); when absent, elapsed starts at `0`.
   * @param moverVision Mover-only per-sample vision polygons (`null`/absent for observers);
   * presence starts a fog vision-sweep alongside the position tween.
   * @param moverLight Per-sample carried-light polygons (`null`/absent when the mover carries
   * no enabled light or none of it reached this viewer); presence starts a lighting sweep. */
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
  ): void;
}
