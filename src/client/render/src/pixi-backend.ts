import { AccessibilitySystem, Application, BlurFilter, ColorMatrixFilter, Container, Graphics, RenderTexture, Sprite, AnimatedSprite, Spritesheet, Texture, Rectangle, Text, Assets, extensions, loadEnvironmentExtensions, type Filter } from "pixi.js";
import type { DisplayBackend, BackgroundSpec } from "./backend";
import { MAX_DARK_ALPHA, type LightingFrame } from "./lighting";
import type { LineSeg, CameraTransform, VisibilityInput, TokenNodeSpec, DefaultTokenArt, TokenFx, ShapeNodeSpec, Point, ResolvedAnimatedSource, ResolvedArtVisual, VfxNodeSpec } from "./types";
import { computeAnimatedFrame, computeVfxFrame } from "./token-animation";
import { vfxAnchorZIndex } from "./vfx-view";
import { fogBlendRtStale, visibilityInputKey } from "./fog-blend";
import { PING_OUTLINE_ALPHA, PING_OUTLINE_COLOR, PING_OUTLINE_WIDTH, PING_RING_WIDTH, type PingRing } from "./ping-view";
import type { EmoteGlyph } from "./emote-view";
import type { RemoteRulerPath } from "./remote-ruler-view";
import { TextureCacheManager } from "./texture-cache";
import { dashPath } from "./dash";
import { NAMEPLATE_GAP, nameplateMetrics } from "./nameplate";

/** Translucent black behind the bar tracks and the nameplate pill; one value so both read alike. */
const PLATE_BACKDROP = { color: 0x000000, alpha: 0.6 };

/** Stroke width, in px, of the faction border. */
const BORDER_WIDTH = 3;

/** Stroke width, in px, of the "mine" ring drawn outside the faction border. */
const OWNER_RING_WIDTH = 3;

/** Fraction of the token's smaller extent the default token image spans. */
const DEFAULT_ART_FRACTION = 0.6;

/** Side length of the default token image's own coordinate box (its SVG `viewBox`). */
const DEFAULT_ART_VIEWBOX = 256;

/** Initial renderer options for `createPixiBackend`. */
export interface PixiBackendOptions {
  /** The initial background clear color, packed `0xRRGGBB`. */
  background: number;
  /** Whether the renderer multisamples. Defaults to `true`.
   *
   * Cost is per PIXEL rather than per object, and a GPU absorbs it where a software rasterizer
   * does not, so a host without one pays it in CPU. Set it `false` where nothing judges visual
   * output. It is a REDUCTION, not a remedy: a measured software-rasterizing host still spends
   * whole cores per canvas with this off, because the frame is re-rasterized on every ticker
   * tick whether or not the scene changed. Do not treat disabling it as making canvases cheap. */
  antialias?: boolean;
}

/** Per-token render state. `container` is the outer, non-rotating node (position = token
 * center; badges are its direct children, so they stay upright); `visualContainer` rotates with
 * the token and holds the art + border. `sourceKey` guards visual (re)creation against a
 * tweening token's ~60x/s re-push with an unchanged visual. `anim` is present only while `visual`
 * is an AnimatedSprite. */
interface TokenNode {
  /** Outer, non-rotating node — its position is the token center; `badges` are its direct
   * children so they stay upright regardless of `visualContainer`'s rotation. */
  container: Container;
  /** Inner node that rotates with the token (`.angle = tokenSpec.rotation`); holds `visual` +
   * `border`. */
  visualContainer: Container;
  /** The art sprite — a plain `Sprite` for an image visual, an `AnimatedSprite` while the
   * drawable payload is animated (an `"animated"` visual, or a `"generated"` visual whose `art`
   * is animated). */
  visual: Sprite | AnimatedSprite;
  /** Faction-border outline, redrawn by `updateTokenBorder`; cleared (no stroke) when
   * `tokenSpec.borderColor` is `null`. */
  border: Graphics;
  /** Marker chips, one `Text` per `tokenSpec.badges` entry, in order (condition glyphs, then
   * the elevation chip when the token is off the ground plane). */
  badges: Text[];
  /** `tokenSpec.badges.join("")`, memoized by `updateTokenBadges` to skip a full badge-set rebuild
   * when the badge list is unchanged. */
  badgeKey: string;
  /** The large centered overlay-condition glyph, drawn by `updateTokenOverlay` as a `container`
   * child ordered directly above `visualContainer` (the badge chips stay on top), or `null` while
   * the last-applied spec had no `overlayIcon`. */
  overlay: Text | null;
  /** `tokenSpec.overlayIcon` plus the token size of the last-applied spec (`updateTokenOverlay`'s
   * memo): an unchanged key short-circuits the rebuild. */
  overlayKey: string;
  /** The aura disc, drawn by `updateTokenAura` as a `container` child ordered BELOW
   * `visualContainer` (the art draws over it; badges stay on top), or `null` while the last-applied
   * spec had no aura. */
  aura: Graphics | null;
  /** Identity key of the last-applied `tokenSpec.aura` (`updateTokenAura`'s memo, same discipline
   * as `badgeKey`/`sourceKey`): an unchanged key short-circuits the redraw. */
  auraKey: string;
  /** The facing-vision wedge, drawn by `updateTokenFacing` as a child of the rotating
   * `visualContainer` (it turns with the token), or `null` while the last-applied spec had none. */
  facing: Graphics | null;
  /** Identity key of the last-applied `tokenSpec.facing` (`updateTokenFacing`'s memo): an
   * unchanged key short-circuits the redraw. */
  facingKey: string;
  /** The composed art-effects filter, assigned to `visualContainer.filters` by `updateTokenFx`
   * (the fx rotate with the art; the badge chips on `container` stay clean), or `null` while the
   * last-applied spec had no fx. */
  fx: ColorMatrixFilter | null;
  /** Identity key of the last-applied `tokenSpec.fx` (`updateTokenFx`'s memo, same discipline as
   * `auraKey`): an unchanged key short-circuits the filter rebuild. */
  fxKey: string;
  /** The nameplate text and attribute bars, drawn by `updateTokenPlate` as an upright child of
   * the non-rotating `container` ordered above the art (nameplate over the token's top edge, bars
   * stacked under its bottom edge), or `null` while the last-applied spec had neither. */
  plate: Container | null;
  /** The last-applied `tokenSpec.nameplate`/`bars` plus the token size (`updateTokenPlate`'s
   * memo), or `null` while the last-applied spec had neither: inputs equal to it short-circuit
   * the rebuild. */
  plateInputs: Pick<TokenNodeSpec, "nameplate" | "bars" | "w" | "h"> | null;
  /** `visualSourceKey(tokenSpec.visual)` of the last-applied visual, or `null` before the first
   * `setToken` call — an unchanged key short-circuits `updateTokenVisual`'s reload. */
  sourceKey: string | null;
  /** `true` once the picture of the last-applied visual failed to load: `updateTokenGeneratedFrame`
   * then draws `TokenNodeSpec.fallbackVisual` in place of the visual. Reset on a changed `sourceKey`. */
  artFailed: boolean;
  /** The `TokenNodeSpec` of the last `setToken` call, which a load that settles later redraws the frame from. */
  lastSpec: TokenNodeSpec | null;
  /** Tick-driven animation state, or `null` while `visual` is a plain (non-animated) `Sprite`. */
  anim: {
    /** Playback rate, in frames per second. */
    fps: number;
    /** `true` wraps at the end of the sequence; `false` holds the final frame. */
    loop: boolean;
    /** Total frame count in the resolved source; `1` while the async load is still pending. */
    frameCount: number;
    /** Accumulated elapsed time, in ms, since this visual was assigned — advanced by
     * `tickTokenAnimations`. */
    elapsedMs: number;
  } | null;
  /** Texture-cache urls currently acquired on this node's behalf (see `TextureCacheManager`) —
   * one url for an image visual, one for an animated sheet (its frame slices share the sheet's
   * single GPU allocation), or one per frame for an animated `"frames"` source. Diffed against
   * the next resolved set on every visual swap so only the urls actually still in use stay
   * referenced; released wholesale on `removeToken`. */
  textureUrls: string[];
  /** The generated-visual frame Graphics, present only while the last-applied visual was
   * `kind:"generated"` (created by `ensureGeneratedFrame`, torn down by
   * `updateTokenGeneratedFrame` on a swap away): the `background` fill under the art, the `mask`
   * cropping it (assigned to `node.visual.mask`; a mask object must be in the display list but is
   * not itself rendered), and the decorative `ring` above the art — distinct from `border`, the
   * faction ring `updateTokenBorder` draws. */
  generated: {
    /** Background fill, the visualContainer's bottom-most child while present. */
    background: Graphics;
    /** Crop-shape mask applied to `node.visual` — geometry only, never rendered. */
    mask: Graphics;
    /** Decorative ring stroke around the crop shape, above the art. */
    ring: Graphics;
    /** The default token image above the ring, with the identity it was built for (the art key
     * and colour), or `null` when the composition carries none. */
    glyph: {
      /** The drawn icon. */
      graphics: Graphics;
      /** `<art key>:<color>`; a different value rebuilds `graphics`. */
      key: string;
    } | null;
  } | null;
}

/** One frame entry in a spritesheet sidecar's `frames` map (see `SpritesheetDurationData`). */
interface SpritesheetFrameEntry {
  /** Per-frame display time in ms when the authoring tool wrote one. */
  duration?: unknown;
}

/** The subset of the PixiJS spritesheet-JSON sidecar shape `setVfx` reads for per-frame
 * durations — the TexturePacker convention (`frames[key].duration`, in ms). Anything beyond
 * this shape is PixiJS's own to parse (`Spritesheet.parse`), never re-validated here. */
interface SpritesheetDurationData {
  /** Animation name → ordered frame keys within the atlas. */
  animations?: Record<string, unknown>;
  /** Frame key → its sidecar entry. */
  frames?: Record<string, SpritesheetFrameEntry>;
}

/** One VFX render node: a positioned container holding an `AnimatedSprite`. */
interface VfxRenderNode {
  /** Positioned/rotated/scaled container, parented into the `vfx` layer, `zIndex` set from
   * `vfxAnchorZIndex`. */
  container: Container;
  /** The art sprite. */
  visual: AnimatedSprite;
  /** Frame-advance state for the current source: per-frame timings driving `computeVfxFrame`
   * (empty = the uniform 100ms/frame default), the loop flag, accumulated playback time, and
   * the loaded frame count (`null` while a load is in flight — `tickVfx` skips the node). */
  anim: {
    /** Per-frame durations in ms, in playback order; a short tail defaults to 100ms/frame. */
    frameMs: number[];
    /** `true` wraps at the end of the sequence; `false` holds the final frame and fires
     * `onDone` once. */
    loop: boolean;
    /** Accumulated elapsed time since this source was loaded, in ms. */
    elapsedMs: number;
    /** Loaded frame count; `null` while the async load is pending. */
    frameCount: number | null;
  };
  /** Identifies the currently-loaded source, so a same-source re-push (a tween-position-only
   * `setVfx` call) skips reloading — mirrors `TokenNode.sourceKey`. */
  sourceKey: string | null;
  /** Whether `tickVfx` has already called `onDone` for the current `sourceKey`'s completed
   * non-looping sequence — guards against calling it again on every subsequent tick past
   * completion (a node is normally removed on its first `onDone`, but the backend itself
   * does not remove it — see `tickVfx`'s doc — so this flag is the only thing preventing a
   * repeat call for a node the caller chooses not to remove immediately). Reset to `false`
   * whenever `setVfx` loads a new `sourceKey`. */
  completedFired: boolean;
  /** Texture-cache urls currently acquired on this node's behalf — the SAME bookkeeping
   * `TokenNode.textureUrls`/background art use (see `TextureCacheManager`), so a VFX one-shot's
   * texture counts against the GPU texture budget and is unloaded once no live node references
   * it. One url for a sheet source (the atlas image shared by every frame slice), one per frame
   * for a `"frames"` source. Reconciled by `applyNodeTextures` on every load completion; released
   * wholesale by `removeVfx`. */
  textureUrls: string[];
}

/** Approximate GPU-resident byte size of a decoded texture, RGBA8: `width * height * 4`. Floors
 * each dimension at 1 so a degenerate 0-size texture (e.g. `Texture.EMPTY` in a test double)
 * still contributes a nonzero, budget-comparable estimate rather than silently vanishing from
 * the cache's own bookkeeping. A non-finite dimension (e.g. `NaN`) also floors to 1 rather than
 * propagating through `Math.max` — `Math.max(1, NaN)` is `NaN`, which would poison
 * `TextureCacheManager.totalBytes()`'s running sum for every entry summed alongside it, not just
 * this one.
 * @param texture The loaded texture to estimate.
 * @returns The approximate byte size.
 * @example
 * ```
 * // module-private helper; not exported from @shadowcat/render
 * declare const t: Texture;
 * estimateTextureBytes(t);
 * ```
 */
function estimateTextureBytes(texture: Texture): number {
  const w = Number.isFinite(texture.width) ? Math.max(1, texture.width) : 1;
  const h = Number.isFinite(texture.height) ? Math.max(1, texture.height) : 1;
  return w * h * 4;
}

/** One loaded texture paired with the url it came from — the shape `loadAnimatedTextures` and
 * `applyNodeTextures` pass between them to feed the texture-cache without re-deriving a url
 * from an already-loaded `Texture` (which carries none). */
interface LoadedTextureEntry {
  /** The serve url the texture was loaded from. */
  url: string;
  /** The loaded texture. */
  texture: Texture;
}

/** How often `tickTokenAnimations` runs a texture-cache sweep, ms — throttled well below the
 * per-frame tick rate so a real session (running this call ~60x/s) doesn't re-walk the cache
 * every frame for a budget that rarely needs re-evaluating. */
const TEXTURE_SWEEP_INTERVAL_MS = 5_000;
/** How long an unreferenced texture source may sit idle before the sweep evicts it regardless
 * of budget (a scene visited once, then not revisited, eventually frees its art even while
 * plenty of budget remains). */
const TEXTURE_TTL_MS = 5 * 60_000;

/** Font size (world units) for a `"glyph"`-kind emote overlay (a player's 1-4-emoji emote):
 * large and DELIBERATELY single-line — never wrapped, per `EmoteKind`'s own doc. Unchanged
 * from this overlay's original size. */
const GLYPH_FONT_SIZE = 48;

/** Font size (world units) for a `"caption"`-kind emote overlay (server-authored prose, e.g. a
 * region trigger's `ScrollingText`) — much smaller than `GLYPH_FONT_SIZE`: a caption is
 * expected to wrap to several lines, and a 48-unit line height would make even a short
 * sentence many token-heights tall. `20` is chosen together with `EMOTE_WRAP_WIDTH` and
 * `MAX_OVERLAY_DISPLAY_CHARS` (`@shadowcat/render`'s `emote-view` module) to keep a
 * display-truncated caption on the order of one token tall — see that constant's own doc for
 * the exact arithmetic. */
const CAPTION_FONT_SIZE = 20;

/** Wrap width for a `"caption"`-kind emote overlay's `Text` node, in the SAME scene (world)
 * units its `x`/`y` anchor is already drawn in — `emoteLayer` sits under the camera-scaled
 * `world` container (`setCameraTransform` scales the whole subtree), so this is a world-unit
 * width, not a screen-pixel one, and stays proportionate under zoom. `70` world units/cell is
 * this codebase's own canonical example cell size (see every `new Grid({ kind: "square", size:
 * 70 })` doc example); 4 cells wide is a legible caption width independent of font size — see
 * `MAX_OVERLAY_DISPLAY_CHARS`'s doc for how this combines with `CAPTION_FONT_SIZE` to bound the
 * caption block's height. Never applied to a `"glyph"`-kind overlay, which is never wrapped. */
const EMOTE_WRAP_WIDTH = 4 * 70;

/** Identity key for a `TokenNodeSpec.visual` — equal specs must produce an equal key so a
 * tweening token's re-push (same visual, new transform) skips texture (re)loading.
 * @param v A token's resolved visual tokenSpec (image URL, or an animated source + fps/loop).
 * @returns A string key equal for equal specs; the kind prefix (`"image:"`/`"animated:"`/
 * `"generated:"`) never collides across kinds.
 * @example
 * ```
 * // module-private helper; not exported from @shadowcat/render
 * visualSourceKey({ kind: "image", url: "https://example.test/token.png" });
 * ```
 */
function visualSourceKey(v: TokenNodeSpec["visual"]): string {
  if (v.kind === "image") return `image:${v.url}`;
  if (v.kind === "animated") return `animated:${JSON.stringify(v.source)}:${v.fps}:${v.loop}`;
  // A generated visual's identity is its frame (crop/border/background) plus its art's own key
  // (one recursion level — `art` is never itself `"generated"`).
  return `generated:${v.art ? visualSourceKey(v.art) : "frame-only"}:${JSON.stringify({ crop: v.crop, border: v.border ?? null, background: v.background ?? null })}`;
}

/** Whether two plate inputs would draw the same nameplate and bars: `updateTokenPlate`'s memo
 * comparison, field by field so an unchanged re-push allocates nothing.
 * @param a The inputs the node currently shows, or `null` for no plate.
 * @param b The inputs about to be applied, or `null` for no plate.
 * @returns `true` when both are `null`, or when text, size and every bar (fraction, color, label)
 * match in order.
 * @example
 * ```
 * // module-private helper; not exported from @shadowcat/render
 * samePlateInputs(null, null); // true
 * ```
 */
function samePlateInputs(a: TokenNode["plateInputs"], b: TokenNode["plateInputs"]): boolean {
  if (a === null || b === null) return a === b;
  if (a.nameplate !== b.nameplate || a.w !== b.w || a.h !== b.h) return false;
  if (a.bars === undefined || b.bars === undefined) return a.bars === b.bars;
  const nextBars = b.bars;
  return a.bars.length === nextBars.length && a.bars.every((bar, i) => bar.fraction === nextBars[i].fraction && bar.color === nextBars[i].color && bar.label === nextBars[i].label);
}

/** The 5x4 identity color matrix (row-major: `[r,g,b,a,offset]` per row) — the composition
 * start for `composeTokenFxMatrix`. */
const IDENTITY_COLOR_MATRIX = [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0];

/** Compose a `TokenFx` list into ONE 5x4 color matrix (row-major, `ColorMatrixFilter.matrix`'s
 * layout): each entry's matrix is applied in array order (the first entry transforms the art
 * first). `tint` scales each channel toward the entry color by `strength` (a `strength`-blend of
 * the identity diagonal and the color's normalized channels); `desaturate` collapses every RGB
 * output channel to the mean of the inputs — the same equal-thirds matrix
 * `ColorMatrixFilter.desaturate` loads; `highlight` blends the art toward the entry color
 * (`out = (1-strength)*in + strength*color`, a scale plus offset). Exported for tests — the
 * composition is pure, while the `ColorMatrixFilter` it feeds is not (its constructor compiles
 * shader programs, which needs a GL context).
 * @param fx The resolved fx entries (colors packed `0xRRGGBB`, strengths in `[0,1]`).
 * @returns The composed 20-element matrix; the identity for an empty list.
 * @example
 * ```ts
 * import { composeTokenFxMatrix } from "@shadowcat/render";
 *
 * composeTokenFxMatrix([{ kind: "desaturate" }]); // equal-thirds luminance rows
 * ```
 */
export function composeTokenFxMatrix(fx: TokenFx[]): number[] {
  // Per-entry 5x4 matrix, in the `ColorMatrixFilter.matrix` row-major layout.
  const entryMatrix = (f: TokenFx): number[] => {
    if (f.kind === "desaturate") {
      const t = 1 / 3;
      return [t, t, t, 0, 0, t, t, t, 0, 0, t, t, t, 0, 0, 0, 0, 0, 1, 0];
    }
    if (f.kind === "alpha") {
      // Identity R/G/B rows; the alpha row (index 3) scales the alpha channel by `strength`.
      return [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, f.strength, 0];
    }
    const r = ((f.color >> 16) & 0xff) / 255;
    const g = ((f.color >> 8) & 0xff) / 255;
    const b = (f.color & 0xff) / 255;
    const s = f.strength;
    if (f.kind === "tint") {
      return [1 - s + s * r, 0, 0, 0, 0, 0, 1 - s + s * g, 0, 0, 0, 0, 0, 1 - s + s * b, 0, 0, 0, 0, 0, 1, 0];
    }
    return [1 - s, 0, 0, 0, s * r, 0, 1 - s, 0, 0, s * g, 0, 0, 1 - s, 0, s * b, 0, 0, 0, 1, 0];
  };
  // Row-major 4x5 multiply: `out` = `a` applied AFTER `b` (b's output feeds a's input).
  const multiply = (a: number[], b: number[]): number[] => {
    const out = new Array<number>(20).fill(0);
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 5; col++) {
        let sum = col === 4 ? a[row * 5 + 4] : 0;
        for (let k = 0; k < 4; k++) sum += a[row * 5 + k] * b[k * 5 + col];
        out[row * 5 + col] = sum;
      }
    }
    return out;
  };
  let matrix = [...IDENTITY_COLOR_MATRIX];
  for (const f of fx) matrix = multiply(entryMatrix(f), matrix);
  return matrix;
}

/** The real DisplayBackend over pixi.js v8. The only GL-touching module (kept out
 * of unit tests; covered by Playwright). Layer containers parent under one `world`
 * container so a single camera transform pans/zooms the whole scene. */
export class PixiBackend implements DisplayBackend {
  /** Container every layer/the camera transform is parented under (`setCameraTransform` moves
   * this, not the stage). */
  private readonly world = new Container();
  /** The SVG text of the default token image, supplied by `setDefaultTokenArt`; `null` until then,
   * and no default image is drawn while it is. */
  private defaultTokenArtSvg: string | null = null;
  /** Core layer id → its Container, populated by `ensureLayers`. */
  private readonly layers = new Map<string, Container>();
  /** The `grid`-layer line strokes, redrawn wholesale by `drawGrid`. */
  private readonly grid = new Graphics();
  /** The scene-bounds outline strokes, a second child of the `grid` layer so `drawGrid`'s clear
   * never touches it; redrawn wholesale by `drawBoundsOutline`. */
  private readonly boundsOutline = new Graphics();
  /** Three-state fog: two stacked black sheets in the `mask` layer. `fogDark` (near-opaque)
   * shows only on UNEXPLORED area — inverse-masked by `exploredHoles` (explored ∪ visible).
   * `fogDim` (semi-transparent) shows on unexplored + explored — inverse-masked by `visibleHoles`.
   * Net: unexplored = both sheets (darkest), explored = dim only, visible = clear. */
  private readonly fogDark = new Graphics();
  /** Semi-transparent "explored memory" sheet — see `fogDark`'s doc for the two-sheet fog
   * model. */
  private readonly fogDim = new Graphics();
  /** Inverse-mask shapes (not rendered directly): explored∪visible cut from `fogDark`, visible
   * cut from `fogDim`. */
  private readonly exploredHoles = new Graphics();
  /** Visible-only inverse-mask shape cut from `fogDim` — see `exploredHoles`'s doc. */
  private readonly visibleHoles = new Graphics();
  /** Cross-fade sprites: stage-level (screen-space, untransformed) overlays showing two
   * rasterized fog snapshots at complementary alpha while a vision sweep is mid-interval.
   * Hidden (and `fogDark`/`fogDim` shown) outside a blend. */
  private readonly fogBlendFrom = new Sprite();
  /** The incoming (newer) cross-fade sprite — see `fogBlendFrom`'s doc. */
  private readonly fogBlendTo = new Sprite();
  /** `fogBlendFrom`'s captured texture, reused across calls until `fogBlendRtStale` finds it
   * mismatched (`null` before the first cross-fade, or right after a stale-size discard). */
  private fogBlendFromRT: RenderTexture | null = null;
  /** `fogBlendTo`'s captured texture — see `fogBlendFromRT`'s doc. */
  private fogBlendToRT: RenderTexture | null = null;
  /** `visibilityInputKey` of the `VisibilityInput` last rasterized into `fogBlendFromRT` — a
   * sweep tick reuses the existing texture instead of recapturing when the incoming `from` keys
   * identically (see `setVisibilityBlend`'s doc). `null` when nothing has been captured yet. */
  private fogBlendFromKey: string | null = null;
  /** `visibilityInputKey` of the `VisibilityInput` last rasterized into `fogBlendToRT` — see
   * `fogBlendFromKey`'s doc. */
  private fogBlendToKey: string | null = null;
  /** `{x, y, scale}` of `this.world`'s transform at the time of the last cross-fade capture — a
   * captured texture is baked at the CURRENT camera transform (`captureFog` copies it onto the
   * scratch container), so a pan/zoom mid-sweep invalidates both captures regardless of whether
   * their content key is unchanged. `null` when nothing has been captured yet. */
  private fogBlendCameraKey: string | null = null;
  /** The `overlays`-layer tool-preview Graphics, redrawn by `drawOverlay`/`clearOverlay`. */
  private readonly toolOverlay = new Graphics();
  /** The measurement segment stroke, redrawn by `drawMeasure`/`clearMeasure`. */
  private readonly measureGraphics = new Graphics();
  /** The measurement distance label, positioned at the segment midpoint by `drawMeasure`;
   * hidden (not destroyed) by `clearMeasure`. */
  private readonly measureText = new Text({ text: "", style: { fill: 0xffffff, fontSize: 14, fontFamily: "sans-serif" } });
  /** The ping-ring overlay, redrawn wholesale by `drawPings`. */
  private readonly pingGraphics = new Graphics();
  /** The remote shared-ruler overlay, redrawn wholesale by `drawRulers`. */
  private readonly rulerGraphics = new Graphics();
  /** The darkness sheet: `LightingFrame.darkness` filled at `MAX_DARK_ALPHA`, inverse-masked
   * by `litHoles` so every lit cell shows through. Parented under the `lighting` container
   * beneath `lightingGraphics`. */
  private readonly darknessGraphics = new Graphics();
  /** Inverse-mask shape cut from `darknessGraphics`: the union of every lit cell's polygon. */
  private readonly litHoles = new Graphics();
  /** The emote-glyph overlay's parent; its `Text` children are rebuilt wholesale by
   * `drawEmotes` (the glyph set changes every frame while an emote lives). */
  private readonly emoteLayer = new Container();
  /** Per-cell darkening + tint quads for the lighting layer. Parented under the
   * `lighting` container, which carries a BlurFilter to soften band/edge boundaries. */
  private readonly lightingGraphics = new Graphics();
  /** Shape document id → its Graphics, populated by `setShape`. */
  private readonly shapes = new Map<string, Graphics>();
  /** Shape document id → the inverse-mask Graphics subtracting that shape's hole rings
   * (`ShapeNodeSpec.holes`), populated by `setShape` only for shapes that carry holes and
   * destroyed on `removeShape`/when the holes go away. Mirrors the fog sheets' own
   * `setMask({ inverse: true })` mechanism, per shape — Pixi's per-subpath tessellation
   * honors no winding rule, so a hole must be masked, not counter-wound. */
  private readonly shapeMasks = new Map<string, Graphics>();
  /** Token document id → its render node, populated by `createTokenNode`. */
  private readonly tokens = new Map<string, TokenNode>();
  /** VFX node id → its render node, populated by `setVfx`. */
  private readonly vfxNodes = new Map<string, VfxRenderNode>();
  /** Ids whose source load failed since the last `tickVfx` — drained into `onDone` on the
   * next tick so a caller's bookkeeping hears the failure through the completion channel. */
  private readonly failedVfxLoads: string[] = [];
  /** Dedicated container stacked directly ABOVE the `mask` layer (and therefore the `lighting`
   * layer) but below `overlays`: a token whose spec's `perceived` flag is set is re-parented here
   * by `setToken` so it renders THROUGH fog and darkness, without touching the fog sheets
   * themselves (no fog holes — terrain stays covered). Not registered in `this.layers`: it is a
   * display container, not a named core layer — so a module filter registered on the `tokens`
   * layer (`addLayerFilter`) does NOT apply to a token for the duration it is perceived. */
  private readonly perceivedTokens = new Container();
  /** The current background sprite, or `null` before the first `setBackground` call/after a
   * clear. */
  private background: Sprite | null = null;
  /** `backgroundUrl` of the currently-displayed sprite — used to skip a redundant reload when
   * `setBackground` is called with an unchanged `url`. */
  private backgroundUrl: string | null = null;
  /** Monotonic counter disambiguating concurrent background loads. */
  private loadSeq = 0;
  /** CSS-pixel viewport size from the last `resize` call — re-applied by `setRenderScale` after
   * changing `resolution`, since `renderer.resize` takes CSS dimensions, not device pixels. */
  private viewportWidth = 0;
  /** See `viewportWidth`'s doc. */
  private viewportHeight = 0;
  /** The texture-cache url currently acquired for `background`, or `null` before the first
   * successful background load / after a clear — mirrors `TokenNode.textureUrls` for the one
   * background sprite this backend carries. */
  private backgroundTextureUrl: string | null = null;
  /** The placement last requested for the background sprite: top-left corner in scene units and
   * uniform scale. Re-applied to the sprite when its texture finishes loading. */
  private backgroundPlacement = { x: 0, y: 0, scale: 1 };
  /** Tracks approximate byte size, last-use, and live-reference count per texture source (see
   * `TextureCacheManager`); `tickTokenAnimations` sweeps it periodically against
   * `textureBudgetBytes`. */
  private readonly textureCache = new TextureCacheManager();
  /** The current GPU texture-cache byte budget, set via `setTextureBudget` — `Infinity` (never
   * evicts on budget, only on TTL) until a caller sets one, so a backend constructed without a
   * `RenderEngine` wiring one in (e.g. a bare test double) never surprises a caller with
   * eviction it didn't ask for. */
  private textureBudgetBytes = Infinity;
  /** Accumulated ms since the last texture-cache sweep — throttles the sweep to
   * `TEXTURE_SWEEP_INTERVAL_MS` even though `tickTokenAnimations` itself runs every frame. */
  private textureSweepAccumMs = 0;

  /** The callback `setContentChangedListener` registered; `null` until one is set. Invoked by
   * `notifyContentChanged` after every asynchronous sprite or frame attach. */
  private contentChangedListener: (() => void) | null = null;

  /** Wire this backend to a running Pixi `Application`: parents the `world` container (which
   * every layer/camera transform lives under) onto the stage, and adds the cross-fade sprites
   * (`fogBlendFrom`/`fogBlendTo`) directly to the stage — not `world` — so they render in screen
   * space, unaffected by the camera transform `setCameraTransform` applies to `world`. Both
   * cross-fade sprites start hidden; `setVisibilityBlend` reveals them.
   * @param app A Pixi `Application` already initialized via `app.init(...)` — see
   * {@link createPixiBackend}, the normal construction path.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * // Derived from PixiBackend's own constructor rather than naming pixi.js's
   * // `Application` type directly, so this example stays correct even if the
   * // constructor's parameter type is ever narrowed/widened independently of
   * // pixi.js's own export surface.
   * declare const app: ConstructorParameters<typeof PixiBackend>[0];
   * const backend = new PixiBackend(app);
   * ```
   */
  constructor(private readonly app: Application) {
    this.app.stage.addChild(this.world);
    this.perceivedTokens.label = "perceived";
    // Parented immediately so a perceived token pushed before `ensureLayers` still has a home;
    // `ensureLayers` re-appends it directly after the `mask` layer to fix its z-slot.
    this.world.addChild(this.perceivedTokens);
    // Screen-space, added directly to the stage (not `world`) so the captured, already
    // camera-transformed fog snapshots display 1:1 without a second transform on top.
    this.fogBlendFrom.visible = false;
    this.fogBlendTo.visible = false;
    this.app.stage.addChild(this.fogBlendFrom, this.fogBlendTo);
  }

  /** `DisplayBackend.setContentChangedListener`: stores the callback that
   * `notifyContentChanged` invokes after each asynchronous texture attach, so a host that skips
   * frames while nothing is dirty (`RenderEngine`'s idle skip) redraws once the art arrives.
   * @param listener Called with no arguments after the attached content is in the scene graph.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * let dirty = false;
   * backend.setContentChangedListener(() => { dirty = true; });
   * ```
   */
  setContentChangedListener(listener: () => void): void {
    this.contentChangedListener = listener;
  }

  /** Report that an asynchronous attach changed what the next frame shows; a no-op until
   * `setContentChangedListener` has registered a listener.
   * @example
   * ```
   * // private method; not part of the public API
   * ```
   */
  private notifyContentChanged(): void {
    this.contentChangedListener?.();
  }

  /** Every image load in this backend goes through this one seam — the SOLE loader, and the
   * SOLE place a loaded texture is told to `TextureCacheManager`. Registration happens here,
   * at load completion, REGARDLESS of what the caller does with the result: a caller that keeps
   * the texture still `acquire`s it afterward (through `applyNodeTextures`) exactly as before,
   * but a caller that discards it (lost a supersession race, or never wanted it in the first
   * place) needs no bespoke per-site bookkeeping — the texture is already evictable the moment
   * this resolves. This is what makes the eviction-accounting duty a property of the LOADER, not
   * of every current and future CALLER's failure path (see `TextureCacheManager.register`'s doc
   * for why a load already tracked is left untouched). `beginLoad`/`endLoad` bracket the await so
   * `sweep` can never unload a texture a still-outstanding load of the same url is about to
   * display, closing the window between this registration and a winning caller's later
   * `acquire`. The asset serve URLs (`/api/assets/<uuid>[?variant=…]`) carry no file extension,
   * so Pixi's default parser DISCOVERY — which tests a URL's extension — finds no parser for them
   * and never even fetches (the "could not be loaded as we don't know how to parse it" warning,
   * and the load resolves `null`); the explicit `parser: "loadTextures"` override bypasses that
   * extension gate (the served bytes' own content decides the decode, exactly as it does for an
   * `.webp`-suffixed URL).
   * @param url The serve URL to load as a texture.
   * @returns The loaded `Texture` (or `null` when the load produced nothing).
   * @example
   * ```
   * // private method; not part of the public API
   * declare const backend: PixiBackend;
   * await (backend as unknown as { loadAssetTexture(u: string): Promise<unknown> }).loadAssetTexture("/api/assets/00000000-0000-0000-0000-000000000001?variant=sheet");
   * ```
   */
  private async loadAssetTexture(url: string): Promise<Texture | null> {
    this.textureCache.beginLoad(url);
    let loaded = false;
    try {
      // A load that produced nothing resolves `null` (the caller draws the token's fallback visual or leaves the node without art) rather than
      // rejecting — the same contract the extension gate produced for every load.
      const texture = await Assets.load<Texture>({ src: url, parser: "loadTextures" }).catch(() => null);
      if (texture !== null) this.textureCache.register(url, estimateTextureBytes(texture), Date.now());
      loaded = texture !== null;
      return texture;
    } finally {
      this.textureCache.endLoad(url, loaded);
    }
  }

  /** `DisplayBackend.settleLoads`: waits on `TextureCacheManager.settleInFlight`, the set of loads
   * every `loadAssetTexture` call brackets with `beginLoad`/`endLoad`.
   * @returns `null` when nothing is loading, else a promise of "every load produced a texture".
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * const pending = backend.settleLoads();
   * void pending;
   * ```
   */
  settleLoads(): Promise<boolean> | null {
    return this.textureCache.settleInFlight();
  }

  /** `DisplayBackend.setSceneVisible`: toggles the `world` container, which parents every layer
   * and token; the stage-level fog cross-fade sprites and the clear colour are unaffected.
   * @param visible `false` hides the scene content; `true` shows it.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.setSceneVisible(false);
   * ```
   */
  setSceneVisible(visible: boolean): void {
    this.world.visible = visible;
  }

  /** `DisplayBackend.ensureLayers`: create any layer Containers named in `orderedIds` that don't
   * exist yet (parenting their fixed children — e.g. `grid`'s Graphics, `mask`'s fog sheets,
   * `lighting`'s BlurFilter — exactly once, on first creation), then re-parent EVERY container in
   * `orderedIds` order via `addChild` (which moves an already-parented child to the top) so the
   * final z-order matches `orderedIds` regardless of creation order or how many times this is
   * called — for a repeat call with the SAME id set (same-order re-append, a no-op in effect) or a
   * GROWING one (new ids appended on top). **A SHRINKING set does not remove the omitted layer —
   * it sinks to the bottom of the z-stack instead:** the reorder loop only re-parents ids present
   * in THIS call's `orderedIds`, so a Container created by an earlier call but omitted from a
   * later one is never removed from `this.layers`/`world`'s children; it simply isn't touched by
   * this call's re-append, and everything that IS re-appended moves above it. `MockBackend`'s
   * `ensureLayers` diverges here: it does `this.layers = [...orderedIds]`, a full replace, so an
   * omitted layer id is gone entirely from the recorded state, as if never created. No current
   * caller ever shrinks the set (the sole call site, `RenderEngine.start()`, passes a fixed
   * `this.layers.orderedIds()` once per engine instance) — a live gap, not a live bug.
   * @param orderedIds The z-order (bottom to top) of core layer ids to ensure exist.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.ensureLayers(["background", "grid", "tokens", "mask", "overlays"]);
   * ```
   */
  ensureLayers(orderedIds: string[]): void {
    for (const id of orderedIds) {
      if (this.layers.has(id)) continue;
      const c = new Container();
      c.label = id;
      this.layers.set(id, c);
      this.world.addChild(c);
      if (id === "grid") c.addChild(this.grid, this.boundsOutline);
      if (id === "vfx") {
        // VFX nodes carry a per-node zIndex (`vfxAnchorZIndex`'s 0/1/2), so this layer —
        // alone among the core layers — must actually sort its children.
        c.sortableChildren = true;
      }
      if (id === "lighting") {
        c.addChild(this.darknessGraphics);
        c.addChild(this.litHoles);
        c.addChild(this.lightingGraphics);
        // BlurFilter softens cell-boundary stepping artifacts between gradation bands.
        // TODO: replace with radial gradient fills when PixiJS gradient API stabilises.
        // NOTE: filter is attached directly (not via addLayerFilter); future filter swaps on
        // the "lighting" layer must account for this pre-existing BlurFilter in c.filters.
        c.filters = [new BlurFilter({ strength: 8 })];
      }
      if (id === "mask") {
        // Dim sheet under the dark sheet; the hole shapes are masks, not drawn directly.
        c.addChild(this.fogDim);
        c.addChild(this.fogDark);
        c.addChild(this.exploredHoles);
        c.addChild(this.visibleHoles);
      }
      if (id === "overlays") {
        c.addChild(this.toolOverlay);
        c.addChild(this.measureGraphics);
        this.measureText.anchor.set(0.5);
        this.measureText.visible = false;
        c.addChild(this.measureText);
        c.addChild(this.rulerGraphics);
        c.addChild(this.pingGraphics);
        c.addChild(this.emoteLayer);
      }
    }
    // Re-parent in z-order (addChild appends; order array is authoritative). `perceivedTokens`
    // rides directly on top of the `mask` layer so a perceived token renders through fog and
    // lighting while still sitting under `overlays`.
    for (const id of orderedIds) {
      const c = this.layers.get(id);
      if (c) this.world.addChild(c); // moving to top in order yields final stack
      if (id === "mask") this.world.addChild(this.perceivedTokens);
    }
  }

  /** `DisplayBackend.setBackground`: set or clear the background-layer sprite. `null` invalidates
   * any in-flight load (bumping `loadSeq`) and destroys the current sprite. A non-null tokenSpec whose
   * `url` already matches the current background is a steady-state no-op (skips a redundant
   * reload). Otherwise loads the texture asynchronously (`Assets.load`) and swaps the sprite in
   * once the load resolves, guarded by a monotonic `loadSeq` token — not a URL comparison — so a
   * rapid set-X → set-Y → set-X sequence can't let the now-superseded first X load win the race
   * and flash a stale sprite after Y's more recent commit. When the latest load resolves no
   * texture, the previous background is cleared rather than left showing.
   * @param spec The background image `url` to load and display, or `null` to clear it.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.setBackground({ url: "https://example.test/map.png" });
   * backend.setBackground(null); // clear
   * ```
   */
  setBackground(spec: BackgroundSpec | null): void {
    if (spec === null) {
      this.loadSeq++; // invalidate any in-flight load
      this.background?.destroy();
      this.background = null;
      this.backgroundUrl = null;
      if (this.backgroundTextureUrl !== null) {
        this.textureCache.release(this.backgroundTextureUrl, Date.now());
        this.backgroundTextureUrl = null;
      }
      return;
    }
    this.backgroundPlacement = { x: spec.x ?? 0, y: spec.y ?? 0, scale: spec.scale ?? 1 };
    this.placeBackground();
    if (spec.url === this.backgroundUrl) return; // steady-state no-op
    this.backgroundUrl = spec.url;
    // Guard on a monotonic load token, not URL equality: two in-flight loads of
    // the SAME url (set X → set Y → set X) would both pass a URL check and the
    // earlier one would flash a stale sprite. The token admits only the latest.
    const token = ++this.loadSeq;
    void this.loadAssetTexture(spec.url).then((texture) => {
      if (texture === null) {
        // The load failed or the asset is gone: the previous scene's art must not keep showing
        // under this scene, so clear it (only when this is still the latest request).
        if (token === this.loadSeq && this.background !== null) {
          this.background.destroy();
          this.background = null;
          this.backgroundUrl = null;
          if (this.backgroundTextureUrl !== null) {
            this.textureCache.release(this.backgroundTextureUrl, Date.now());
            this.backgroundTextureUrl = null;
          }
          this.notifyContentChanged();
        }
        return;
      }
      if (token !== this.loadSeq) {
        // Lost the stale-guard race (superseded by a newer set/clear/destroy): `loadAssetTexture`
        // already registered this url with `TextureCacheManager` at refCount 0 on load
        // completion, so it is already evictable — nothing further to do here.
        return;
      }
      this.background?.destroy();
      const sprite = new Sprite(texture);
      this.background = sprite;
      this.placeBackground();
      this.layers.get("background")?.addChild(sprite);
      const now = Date.now();
      if (this.backgroundTextureUrl !== null && this.backgroundTextureUrl !== spec.url) {
        this.textureCache.release(this.backgroundTextureUrl, now);
      }
      this.textureCache.acquire(spec.url, estimateTextureBytes(texture), now);
      this.backgroundTextureUrl = spec.url;
      this.notifyContentChanged();
    });
  }

  /** Moves and scales the background sprite to `backgroundPlacement`. The grid, the bounds and every
   * cell index are untouched: only the picture moves under them.
   * @example
   * ```ts
   * // private method; not part of the public API
   * this.placeBackground();
   * ```
   */
  private placeBackground(): void {
    if (this.background === null) return;
    const p = this.backgroundPlacement;
    this.background.position.set(p.x, p.y);
    this.background.scale.set(p.scale);
  }

  /** `DisplayBackend.setClearColor`: updates the Pixi renderer's background clear
   * color; the renderer applies it on the next frame, with no redraw orchestration
   * needed here.
   * @param color The new clear color, packed `0xRRGGBB`.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.setClearColor(0x1e1e2e);
   * ```
   */
  setClearColor(color: number): void {
    this.app.renderer.background.color = color;
  }

  /** `DisplayBackend.setDefaultTokenArt`: stores the SVG text drawn for a token's `defaultArt`.
   * It applies to frames built or recoloured afterwards; the engine supplies it before any token
   * is pushed.
   * @param svg The SVG text, with a `viewBox="0 0 256 256"` and a `currentColor` fill.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.setDefaultTokenArt('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" fill="currentColor"></svg>');
   * ```
   */
  setDefaultTokenArt(svg: string): void {
    this.defaultTokenArtSvg = svg;
  }

  /** `DisplayBackend.drawGrid`: replace the grid-layer line set. Clears the grid Graphics first
   * (so a shrinking line set doesn't leave stale strokes), then strokes each segment at 1px width
   * and `alpha` opacity. An empty `lines` array leaves the grid blank (e.g. a 0×0 viewport) rather
   * than erroring.
   * @param lines The grid line segments to stroke, in scene coordinates.
   * @param color The stroke color, packed `0xRRGGBB`.
   * @param alpha The stroke opacity, `0..1`.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.drawGrid([{ x1: 0, y1: 0, x2: 100, y2: 0 }], 0x3a3a4a, 0.5);
   * ```
   */
  drawGrid(lines: LineSeg[], color: number, alpha: number): void {
    this.grid.clear();
    if (lines.length === 0) return; // nothing to stroke (e.g. a 0×0 viewport)
    for (const l of lines) this.grid.moveTo(l.x1, l.y1).lineTo(l.x2, l.y2);
    this.grid.stroke({ width: 1, color, alpha });
  }

  /** `DisplayBackend.drawBoundsOutline`: replace the scene-bounds outline. Clears its Graphics
   * first, then strokes each segment at 2px width, 90% alpha. An empty `lines` array leaves it
   * blank.
   * @param lines The outline segments to stroke, in scene coordinates.
   * @param color The stroke color, packed `0xRRGGBB`.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.drawBoundsOutline([{ x1: 0, y1: 0, x2: 100, y2: 0 }], 0xd9a441);
   * ```
   */
  drawBoundsOutline(lines: LineSeg[], color: number): void {
    this.boundsOutline.clear();
    if (lines.length === 0) return;
    for (const l of lines) this.boundsOutline.moveTo(l.x1, l.y1).lineTo(l.x2, l.y2);
    this.boundsOutline.stroke({ width: 2, color, alpha: 0.9 });
  }

  /** `DisplayBackend.setCameraTransform`: apply the camera transform to the `world` container —
   * translate then uniform scale, matching every layer parented under `world` (everything except
   * the stage-level fog cross-fade sprites, which are deliberately screen-space — see the
   * constructor doc).
   * @param t The camera transform: translation `(x,y)` plus uniform `scale`.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.setCameraTransform({ x: 0, y: 0, scale: 1 });
   * ```
   */
  setCameraTransform(t: CameraTransform): void {
    this.world.position.set(t.x, t.y);
    this.world.scale.set(t.scale);
  }

  /** `DisplayBackend.setVisibility`: apply the fog mask, ending any in-flight cross-fade
   * (`setVisibilityBlend`) — restores the normal `fogDark`/`fogDim` sheets, and eagerly destroys
   * the last cross-fade capture textures (`fogBlendFromRT`/`fogBlendToRT`) rather than leaving
   * them GPU-resident until the next blend call or backend teardown. `mode:"all"` clears both
   * sheets' masks (no fog); `mode:"masked"` repaints them via `paintFogSheets` — the same helper
   * `captureFog` uses for a cross-fade capture, so a plain apply and a captured snapshot of the
   * same input are pixel-identical.
   * @param input The visibility mask to apply (empty `visible`/`explored` under `mode:"masked"` ⇒
   * full fog).
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.setVisibility({ mode: "all", visible: [], explored: [], perceived: [] });
   * ```
   */
  setVisibility(input: VisibilityInput): void {
    this.fogBlendFrom.visible = false;
    this.fogBlendTo.visible = false;
    this.fogBlendFromRT?.destroy(true);
    this.fogBlendToRT?.destroy(true);
    this.fogBlendFromRT = null;
    this.fogBlendToRT = null;
    this.fogBlendFromKey = null;
    this.fogBlendToKey = null;
    this.fogDark.visible = true;
    this.fogDim.visible = true;
    this.fogDark.clear();
    this.fogDim.clear();
    this.exploredHoles.clear();
    this.visibleHoles.clear();
    if (input.mode === "all") {
      this.fogDark.mask = null; // no fog (GM / no occlusion)
      this.fogDim.mask = null;
      return;
    }
    paintFogSheets(this.fogDark, this.fogDim, this.exploredHoles, this.visibleHoles, input);
  }

  /** Cross-fade the mask between two consecutive vision samples: rasterize each sample's fog
   * into a screen-sized `RenderTexture` (a scratch capture of the SAME sheet+hole technique
   * `setVisibility` draws live, positioned/scaled to the current camera transform so the two
   * snapshots line up with what's on screen), then show both as complementary-alpha sprites — an
   * actual GPU alpha blend between two rasterized states, not a polygon-vertex morph. A sweep
   * ticks ~60/s but holds the SAME `(from, to)` pair for many consecutive ticks (only `factor`
   * moves between two sample boundaries): each endpoint is recaptured — the full
   * `paintFogSheets` draw plus a `RenderTexture` GPU render pass — only when its own
   * `visibilityInputKey` changes from the last capture into that slot, or the camera transform
   * has moved since (a captured texture is baked at the transform in force at capture time).
   * Otherwise the existing texture is reused unchanged and only the two sprites' `alpha` is
   * updated (cheap, no redraw). `fogBlendFromRT`/`fogBlendToRT` themselves stay allocated across
   * calls regardless (`captureFog` renders fresh content into the same texture when it does run)
   * — destroyed and recreated only when `fogBlendRtStale` finds the renderer's current
   * size/resolution no longer matches (first call, a window resize, or a DPR change).
   * @param from The outgoing sample's visibility mask.
   * @param to The incoming sample's visibility mask.
   * @param factor Blend position in `[0,1]`, clamped: 0 shows `from` fully opaque, 1 shows `to`
   * fully opaque.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.setVisibilityBlend(
   *   { mode: "masked", visible: [], explored: [], perceived: [] },
   *   { mode: "masked", visible: [], explored: [], perceived: [] },
   *   0.5,
   * );
   * ```
   */
  setVisibilityBlend(from: VisibilityInput, to: VisibilityInput, factor: number): void {
    const width = Math.max(1, this.app.screen.width);
    const height = Math.max(1, this.app.screen.height);
    const resolution = this.app.renderer.resolution;
    const current = this.fogBlendFromRT ? { width: this.fogBlendFromRT.width, height: this.fogBlendFromRT.height, resolution: this.fogBlendFromRT.source.resolution } : null;
    const cameraKey = `${this.world.position.x},${this.world.position.y},${this.world.scale.x}`;
    if (fogBlendRtStale(current, width, height, resolution)) {
      this.fogBlendFromRT?.destroy(true);
      this.fogBlendToRT?.destroy(true);
      this.fogBlendFromRT = null;
      this.fogBlendToRT = null;
      this.fogBlendFromKey = null;
      this.fogBlendToKey = null;
    }
    if (cameraKey !== this.fogBlendCameraKey) {
      // The camera moved since the last capture: both textures are baked at the OLD transform
      // and must be redrawn even if their content key is unchanged.
      this.fogBlendFromKey = null;
      this.fogBlendToKey = null;
      this.fogBlendCameraKey = cameraKey;
    }
    const fromKey = visibilityInputKey(from);
    if (this.fogBlendFromRT === null || fromKey !== this.fogBlendFromKey) {
      this.fogBlendFromRT = this.captureFog(from, width, height, resolution, this.fogBlendFromRT);
      this.fogBlendFromKey = fromKey;
    }
    const toKey = visibilityInputKey(to);
    if (this.fogBlendToRT === null || toKey !== this.fogBlendToKey) {
      this.fogBlendToRT = this.captureFog(to, width, height, resolution, this.fogBlendToRT);
      this.fogBlendToKey = toKey;
    }
    this.fogBlendFrom.texture = this.fogBlendFromRT;
    this.fogBlendTo.texture = this.fogBlendToRT;
    const f = Math.min(1, Math.max(0, factor));
    this.fogBlendFrom.alpha = 1 - f;
    this.fogBlendTo.alpha = f;
    this.fogBlendFrom.visible = true;
    this.fogBlendTo.visible = true;
    this.fogDark.visible = false;
    this.fogDim.visible = false;
  }

  /** Rasterize one visibility sample's fog (the same sheet+hole technique as `setVisibility`)
   * into a screen-sized RenderTexture, applying the world container's CURRENT camera transform
   * to the scratch capture container so the snapshot lines up with what is on screen right now.
   * Reuses `existing` (rendering into it clears+overwrites its prior content) when given, so a
   * caller can hold a `RenderTexture` across ticks; creates a fresh one when `existing` is
   * `null` (first call, or `setVisibilityBlend` just discarded a stale-sized pair).
   * @param input The visibility sample to rasterize (same shape `setVisibility` accepts).
   * @param width Capture width in CSS pixels (the current `app.screen.width`, clamped to `>=1`).
   * @param height Capture height in CSS pixels (the current `app.screen.height`, clamped to
   * `>=1`).
   * @param resolution Device-pixel-ratio resolution to render at (matches
   * `app.renderer.resolution` so the capture doesn't blur on HiDPI displays).
   * @param existing A `RenderTexture` to render into (cleared and overwritten in place), or `null`
   * to allocate a fresh one.
   * @returns The rasterized `RenderTexture` — `existing` if given, otherwise a newly allocated one.
   * @example
   * ```
   * // private method; not part of the public API
   * this.captureFog({ mode: "all", visible: [], explored: [], perceived: [] }, 800, 600, 1, null);
   * ```
   */
  private captureFog(input: VisibilityInput, width: number, height: number, resolution: number, existing: RenderTexture | null): RenderTexture {
    const dark = new Graphics();
    const dim = new Graphics();
    const exploredHoles = new Graphics();
    const visibleHoles = new Graphics();
    paintFogSheets(dark, dim, exploredHoles, visibleHoles, input);
    const capture = new Container();
    capture.addChild(dim, dark, exploredHoles, visibleHoles);
    capture.position.copyFrom(this.world.position);
    capture.scale.copyFrom(this.world.scale);
    // Match the renderer's device-pixel-ratio resolution (Application runs `autoDensity: true`
    // at `devicePixelRatio`) or the capture rasterizes at 1x and visibly blurs on HiDPI displays.
    const texture = existing ?? RenderTexture.create({ width, height, resolution });
    this.app.renderer.render({ container: capture, target: texture });
    capture.destroy({ children: true });
    return texture;
  }

  /** `DisplayBackend.setToken`: upsert a token render node — create one (`createTokenNode`) if
   * `id` is new, then update its transform, visual (image, animated, or generated), border, and
   * badges in
   * place. `visualContainer.angle` rotates the art + border only; `container`'s own position is
   * the token center and its badge children never rotate (see `TokenNode`'s field doc). The
   * `perceived` flag picks the container's parent: the above-`mask` `perceivedTokens` container
   * when set (the token renders through fog/darkness), the `tokens` layer otherwise — the SAME
   * node is re-parented, never duplicated, and a flip in either direction takes effect on this
   * call.
   * @param id The token document id.
   * @param tokenSpec The resolved token render tokenSpec (transform, size, visual, border, badges, shape, perceived).
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.setToken("00000000-0000-0000-0000-000000000001", {
   *   x: 0, y: 0, w: 70, h: 70, rotation: 0,
   *   visual: { kind: "image", url: "https://example.test/token.png" },
   *   borderColor: null, badges: [], shape: "square", perceived: false,
   * });
   * ```
   */
  setToken(id: string, tokenSpec: TokenNodeSpec): void {
    let node = this.tokens.get(id);
    if (!node) node = this.createTokenNode(id);
    const parent = tokenSpec.perceived ? this.perceivedTokens : this.layers.get("tokens");
    if (parent && node.container.parent !== parent) parent.addChild(node.container);
    node.lastSpec = tokenSpec;
    node.container.position.set(tokenSpec.x, tokenSpec.y);
    node.visualContainer.angle = tokenSpec.rotation; // degrees; rotates art + border, not badges
    this.updateTokenVisual(id, node, tokenSpec);
    this.updateTokenGeneratedFrame(node, tokenSpec);
    this.updateTokenBorder(node, tokenSpec);
    this.updateTokenBadges(node, tokenSpec);
    this.updateTokenOverlay(node, tokenSpec);
    this.updateTokenAura(node, tokenSpec);
    this.updateTokenFacing(node, tokenSpec);
    this.updateTokenFx(node, tokenSpec);
    this.updateTokenPlate(node, tokenSpec);
  }

  /** Construct a new `TokenNode`: an outer non-rotating `container` (positioned at the token
   * center in `setToken`) holding an inner `visualContainer` (which rotates), which in turn holds
   * a placeholder `Sprite` visual (anchored at its center, `(0.5,0.5)`) plus an empty `border`
   * Graphics. Parents `container` into the `tokens` layer and registers the node in `this.tokens`
   * keyed by `id`.
   * @param id The token document id to register the node under.
   * @returns The newly created, registered `TokenNode`.
   * @example
   * ```
   * // private method; not part of the public API
   * this.createTokenNode("00000000-0000-0000-0000-000000000001");
   * ```
   */
  private createTokenNode(id: string): TokenNode {
    const container = new Container();
    const visualContainer = new Container();
    const visual = new Sprite();
    visual.anchor.set(0.5); // (x,y) is the token center
    const border = new Graphics();
    visualContainer.addChild(visual, border);
    container.addChild(visualContainer);
    this.layers.get("tokens")?.addChild(container);
    const node: TokenNode = { container, visualContainer, visual, border, badges: [], badgeKey: "", overlay: null, overlayKey: "", sourceKey: null, artFailed: false, lastSpec: null, anim: null, generated: null, aura: null, auraKey: "", facing: null, facingKey: "", fx: null, fxKey: "", plate: null, plateInputs: null, textureUrls: [] };
    this.tokens.set(id, node);
    return node;
  }

  /** Resolve `tokenSpec.visual` onto `node.visual`, sized to `tokenSpec.w`×`tokenSpec.h` on both entry and exit
   * (so a size-only re-push still applies even when the visual itself is unchanged — see the
   * `sourceKey` short-circuit below). Guarded by `visualSourceKey(tokenSpec.visual)`: an unchanged key
   * is a tweening token's transform-only re-push and returns immediately without touching
   * `node.visual`/reloading anything. On a changed key: swaps `node.visual` to a plain `Sprite`
   * (image) or an `AnimatedSprite` (animated) via `replaceVisualChild` only when the CURRENT node
   * doesn't already have that kind of sprite (an image→image or animated→animated key change
   * reuses the existing sprite object, avoiding a needless destroy/recreate), sets `node.anim`
   * (`null` for image; a placeholder `{frameCount:1}` for animated, pending the async
   * texture/frame load), then kicks off the async load (`Assets.load` for an image,
   * `loadAnimatedTextures` for animated). Each load's completion callback re-checks object
   * identity — `this.tokens.get(id) === node`, `node.visual === sprite`, AND `node.sourceKey ===
   * key` — before writing the resolved texture/frames, so a stale in-flight load from a visual
   * that has since been replaced (or a token that has since been removed) can never write into an
   * already-destroyed or already-superseded Pixi object.
   * @param id The token document id (used to re-check `this.tokens.get(id) === node` in the async
   * completion callback).
   * @param node The token's render node, mutated in place.
   * @param tokenSpec The resolved token tokenSpec; only `.visual`, `.fallbackVisual`, `.w` and `.h` are
   * read here, and `node.artFailed` is written when the picture fails to load.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const node: TokenNode;
   * declare const tokenSpec: TokenNodeSpec;
   * this.updateTokenVisual("00000000-0000-0000-0000-000000000001", node, tokenSpec);
   * ```
   */
  private updateTokenVisual(id: string, node: TokenNode, tokenSpec: TokenNodeSpec): void {
    const key = visualSourceKey(tokenSpec.visual);
    // A generated visual's drawable payload is its `art`; the frame around it is
    // `updateTokenGeneratedFrame`'s concern, drawn unconditionally per setToken.
    const art = tokenSpec.visual.kind === "generated" ? tokenSpec.visual.art : tokenSpec.visual;
    if (art === undefined) {
      // Frame-only composition: no texture to load. The sprite is emptied so a prior image or
      // animation does not show through the frame, and its cache references are released.
      if (node.sourceKey === key) return;
      node.sourceKey = key;
      if (node.visual instanceof AnimatedSprite) this.replaceVisualChild(node, new Sprite());
      node.anim = null;
      node.visual.texture = Texture.EMPTY;
      this.applyNodeTextures(node, []);
      return;
    }
    this.frameTokenArt(node, art, tokenSpec);
    if (node.sourceKey === key) return; // unchanged visual: a tweening token's transform-only re-push
    node.sourceKey = key;
    node.artFailed = false;
    if (art.kind === "image") {
      if (node.visual instanceof AnimatedSprite) this.replaceVisualChild(node, new Sprite());
      node.anim = null;
      const sprite = node.visual;
      const url = art.url;
      void this.loadAssetTexture(url).then((texture) => {
        if (texture === null) {
          if (this.tokens.get(id) === node && node.sourceKey === key) this.drawFailedArtFallback(node);
          return;
        }
        if (this.tokens.get(id) === node && node.visual === sprite && node.sourceKey === key) {
          sprite.texture = texture;
          this.applyNodeTextures(node, [{ url, texture }]);
          this.notifyContentChanged();
          return;
        }
        // Lost the stale-guard race (the node was swapped/removed, or a newer load for this
        // same visual slot already won): `loadAssetTexture` already registered this url with
        // `TextureCacheManager` at refCount 0 on load completion, so it is already evictable —
        // nothing further to do here.
      });
    } else {
      if (!(node.visual instanceof AnimatedSprite)) this.replaceVisualChild(node, new AnimatedSprite([Texture.EMPTY]));
      const sprite = node.visual as AnimatedSprite;
      sprite.autoUpdate = false; // driven by tickTokenAnimations, not Pixi's shared ticker
      node.anim = { fps: art.fps, loop: art.loop, frameCount: 1, elapsedMs: 0 };
      const source = art.source;
      void this.loadAnimatedTextures(source).then(({ textures, cacheEntries }) => {
        if (textures.length === 0) {
          if (this.tokens.get(id) === node && node.sourceKey === key) this.drawFailedArtFallback(node);
          return;
        }
        if (this.tokens.get(id) === node && node.visual === sprite && node.sourceKey === key) {
          sprite.textures = textures;
          sprite.gotoAndStop(0);
          node.anim = { fps: art.fps, loop: art.loop, frameCount: textures.length, elapsedMs: 0 };
          this.applyNodeTextures(node, cacheEntries);
          this.notifyContentChanged();
          return;
        }
        // Lost the stale-guard race (the node was swapped/removed, or a newer load for this
        // same visual slot already won): every entry's url was already registered with
        // `TextureCacheManager` at refCount 0 by `loadAssetTexture`/`loadAnimatedTextures` on
        // load completion, so each is already evictable — nothing further to do here.
      });
    }
    // The branch above may have swapped `node.visual` for a fresh sprite, which starts at the
    // default framing.
    this.frameTokenArt(node, art, tokenSpec);
  }

  /** Marks `node`'s picture as failed and redraws its generated frame from the last pushed spec, so
   * the token shows `TokenNodeSpec.fallbackVisual` (the silhouette and default image) instead of
   * nothing. A spec without a fallback leaves the token as it was.
   * @param node The token render node whose picture failed to load.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const node: TokenNode;
   * this.drawFailedArtFallback(node);
   * ```
   */
  private drawFailedArtFallback(node: TokenNode): void {
    const spec = node.lastSpec;
    if (spec?.fallbackVisual === undefined) return;
    node.artFailed = true;
    this.updateTokenGeneratedFrame(node, spec);
    this.notifyContentChanged();
  }

  /** Apply a token's art framing to `node.visual`: the sprite is sized to the token extent times
   * the authored `transform.scale`, anchored at `(transform.anchorX, transform.anchorY)`, and
   * multiply-tinted by `transform.tint`. An art without a transform gets the default centered
   * anchor, unit scale and white (identity) tint. Uses Pixi's native `anchor`/`width`/`height`/
   * `tint` sprite properties, and turned by `-transform.facing` degrees so the art points along the
   * token's rotation (`visualContainer` already applies the rotation itself); the static tint composes independently of the dynamic `TokenFx`
   * filter chain, which applies on top.
   * @param node The token render node whose `visual` sprite to frame.
   * @param art The resolved art (`tokenSpec.visual`, or a generated visual's `art`).
   * @param tokenSpec The resolved token spec; only `.w`/`.h` are read here.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const node: TokenNode;
   * declare const tokenSpec: TokenNodeSpec;
   * this.frameTokenArt(node, { kind: "image", url: "https://example.test/token.png" }, tokenSpec);
   * ```
   */
  private frameTokenArt(node: TokenNode, art: ResolvedArtVisual, tokenSpec: TokenNodeSpec): void {
    const transform = art.transform;
    node.visual.anchor.set(transform?.anchorX ?? 0.5, transform?.anchorY ?? 0.5);
    node.visual.width = tokenSpec.w * (transform?.scale ?? 1);
    node.visual.height = tokenSpec.h * (transform?.scale ?? 1);
    node.visual.tint = transform?.tint ?? 0xffffff;
    // `visualContainer.angle` carries the token's rotation, so the art sprite's own angle is the
    // negated facing: net art angle = rotation - facing. Art-only, so the border and generated
    // frame keep the token's rotation.
    node.visual.angle = -(transform?.facing ?? 0);
  }

  /** Create a node's generated-visual frame (`TokenNode.generated`) on first use: the
   * `background` Graphics inserted UNDER the art sprite, the `mask` right above it (a mask object
   * must sit in the display list but is never itself rendered — it only defines the crop), and
   * the decorative `ring` above that, keeping the faction `border` Graphics topmost. A no-op
   * return of the existing frame on repeat calls.
   * @param node The token render node whose frame to ensure.
   * @returns The node's (newly created or existing) generated-visual frame.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const node: TokenNode;
   * this.ensureGeneratedFrame(node);
   * ```
   */
  private ensureGeneratedFrame(node: TokenNode): NonNullable<TokenNode["generated"]> {
    if (node.generated) return node.generated;
    const background = new Graphics();
    const mask = new Graphics();
    const ring = new Graphics();
    const vc = node.visualContainer;
    vc.addChildAt(background, 0);
    vc.addChildAt(mask, vc.getChildIndex(node.visual) + 1);
    vc.addChildAt(ring, vc.getChildIndex(mask) + 1);
    node.generated = { background, mask, ring, glyph: null };
    return node.generated;
  }

  /** Draw (or tear down) a node's generated-visual frame on every `setToken` — unconditional,
   * like `updateTokenBorder`, so a size-only re-push (unchanged `sourceKey`) still re-derives the
   * frame geometry from the current extent. For `visual.kind === "generated"`: the `background`
   * fills the crop shape with `background.color` (cleared when no background is authored), the
   * `mask` carries the crop shape (`circle` = the inscribed ellipse of the token extent,
   * `square` = the extent rect) and is assigned to `node.visual.mask`, and the `ring` strokes the
   * crop shape with `border.width` — a fraction of the token's SMALLER extent, scaled to px here
   * so the ring keeps its authored proportion at any token size (cleared when no border is
   * authored). For any other visual kind: an existing frame drops `node.visual.mask` and is
   * destroyed. The frame lives inside `visualContainer`, so it rotates with the art exactly as
   * the plain sprite does.
   * @param node The token render node whose frame to redraw.
   * @param tokenSpec The resolved token tokenSpec; only `.visual`, `.fallbackVisual`, `.w` and `.h` are
   * read here, and `.fallbackVisual` only while `node.artFailed` is set.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const node: TokenNode;
   * declare const tokenSpec: TokenNodeSpec;
   * this.updateTokenGeneratedFrame(node, tokenSpec);
   * ```
   */
  private updateTokenGeneratedFrame(node: TokenNode, tokenSpec: TokenNodeSpec): void {
    const visual = node.artFailed && tokenSpec.fallbackVisual ? tokenSpec.fallbackVisual : tokenSpec.visual;
    if (visual.kind !== "generated") {
      if (node.generated) {
        node.visual.mask = null;
        node.generated.background.destroy();
        node.generated.mask.destroy();
        node.generated.ring.destroy();
        node.generated.glyph?.graphics.destroy();
        node.generated = null;
      }
      return;
    }
    const frame = this.ensureGeneratedFrame(node);
    const hw = tokenSpec.w / 2;
    const hh = tokenSpec.h / 2;
    const shape = (g: Graphics): Graphics => (visual.crop === "circle" ? g.ellipse(0, 0, hw, hh) : g.rect(-hw, -hh, tokenSpec.w, tokenSpec.h));
    frame.background.clear();
    if (visual.background) shape(frame.background).fill(visual.background.color);
    frame.mask.clear();
    shape(frame.mask).fill(0xffffff);
    node.visual.mask = frame.mask;
    frame.ring.clear();
    if (visual.border) shape(frame.ring).stroke({ width: visual.border.width * Math.min(tokenSpec.w, tokenSpec.h), color: visual.border.color });
    this.updateDefaultArt(node, frame, visual.defaultArt, tokenSpec);
  }

  /** Draw (or remove) the default token image centred on the frame: the supplied default-art SVG filled
   * with `art.color`, sized to `DEFAULT_ART_FRACTION` of the token's smaller extent. The icon is
   * parsed once per (key, color); a later push only rescales and re-centres it. It sits above the
   * decorative ring and below the faction border.
   * @param node The token render node that owns `frame`.
   * @param frame The node's generated-visual frame.
   * @param art The default-art request of the current visual, or `undefined` for none.
   * @param tokenSpec The resolved token spec; only `.w`/`.h` are read here.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const node: TokenNode;
   * this.updateDefaultArt(node, node.generated!, { key: "sc-default-token", color: 0x808080 }, { w: 100, h: 100 } as TokenNodeSpec);
   * ```
   */
  private updateDefaultArt(node: TokenNode, frame: NonNullable<TokenNode["generated"]>, art: DefaultTokenArt | undefined, tokenSpec: TokenNodeSpec): void {
    if (!art || this.defaultTokenArtSvg === null) {
      frame.glyph?.graphics.destroy();
      frame.glyph = null;
      return;
    }
    const key = `${art.key}:${art.color}`;
    if (frame.glyph?.key !== key) {
      frame.glyph?.graphics.destroy();
      const hex = `#${art.color.toString(16).padStart(6, "0")}`;
      const graphics = new Graphics().svg(this.defaultTokenArtSvg.replace("currentColor", hex));
      node.visualContainer.addChildAt(graphics, node.visualContainer.getChildIndex(frame.ring) + 1);
      frame.glyph = { graphics, key };
    }
    const scale = (DEFAULT_ART_FRACTION * Math.min(tokenSpec.w, tokenSpec.h)) / DEFAULT_ART_VIEWBOX;
    frame.glyph.graphics.scale.set(scale);
    frame.glyph.graphics.position.set((-DEFAULT_ART_VIEWBOX / 2) * scale);
  }

  /** Swap `node.visual` for `next`: re-anchors `next` to `(0.5,0.5)`, removes and destroys the old
   * `node.visual` from `visualContainer`, inserts `next` at the SAME child index (preserving
   * `visual`/`border` sibling order), and updates `node.visual` to point at it.
   * @param node The token render node whose visual to replace.
   * @param next The new visual object (a fresh `Sprite` or `AnimatedSprite`) to install.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const node: TokenNode;
   * this.replaceVisualChild(node, new Sprite());
   * ```
   */
  private replaceVisualChild(node: TokenNode, next: Sprite | AnimatedSprite): void {
    next.anchor.set(0.5);
    const i = node.visualContainer.getChildIndex(node.visual);
    node.visualContainer.removeChild(node.visual);
    node.visual.destroy();
    node.visualContainer.addChildAt(next, i);
    node.visual = next;
  }

  /** Resolve an animated visual's source into an ordered `Texture` array: `"frames"` loads each
   * URL independently via `Assets.load`; `"sheet"` loads one sprite-sheet image and slices it into
   * `rows`×`cols` equal cells (row-major), capped at `source.count` when given (never exceeding
   * `rows*cols`). Fails closed to an empty array — never throws — on a `"frames"` source with no
   * URLs, or a `"sheet"` source with a non-positive/non-integer `rows`/`cols`; the caller
   * (`updateTokenVisual`) treats an empty result as "load produced nothing" and leaves `node.anim`
   * at its placeholder state.
   * @param source The resolved animated source (already asset-id-resolved to serve URLs).
   * @returns The ordered animation-frame textures plus the texture-cache tracking entries for
   * whichever url(s) actually backed them (`[]`/`[]` on a degenerate/empty source) — a
   * `"frames"` source tracks one entry per loaded frame url; a `"sheet"` source tracks ONE
   * entry keyed by the sheet's own url, since every frame slice shares that one GPU allocation
   * and double-counting it per slice would wildly overstate the cache's real footprint.
   * @example
   * ```
   * // private method; not part of the public API
   * await this.loadAnimatedTextures({ type: "frames", urls: [] }); // { textures: [], cacheEntries: [] }
   * ```
   */
  private async loadAnimatedTextures(
    source: ResolvedAnimatedSource,
  ): Promise<{
    /** The ordered animation-frame textures. */
    textures: Texture[];
    /** The texture-cache tracking entries for whichever url(s) actually backed them. */
    cacheEntries: LoadedTextureEntry[];
  }> {
    if (source.type === "frames") {
      if (source.urls.length === 0) return { textures: [], cacheEntries: [] };
      const loaded = await Promise.all(
        source.urls.map(async (url) => ({ url, texture: await this.loadAssetTexture(url) })),
      );
      const cacheEntries = loaded.filter(
        (e): e is LoadedTextureEntry => e.texture !== null,
      );
      return { textures: cacheEntries.map((e) => e.texture), cacheEntries };
    }
    if (!Number.isInteger(source.rows) || source.rows <= 0 || !Number.isInteger(source.cols) || source.cols <= 0) {
      return { textures: [], cacheEntries: [] };
    }
    const sheet = await this.loadAssetTexture(source.url);
    if (sheet === null) return { textures: [], cacheEntries: [] };
    const frameW = sheet.width / source.cols;
    const frameH = sheet.height / source.rows;
    const total = source.count !== undefined ? Math.min(source.count, source.rows * source.cols) : source.rows * source.cols;
    const frames: Texture[] = [];
    for (let i = 0; i < total; i++) {
      const col = i % source.cols;
      const row = Math.floor(i / source.cols);
      frames.push(new Texture({ source: sheet.source, frame: new Rectangle(col * frameW, row * frameH, frameW, frameH) }));
    }
    return { textures: frames, cacheEntries: [{ url: source.url, texture: sheet }] };
  }

  /** Reconciles a node's currently-acquired texture-cache urls against `entries`: releases
   * any of `node.textureUrls` absent from `entries` (a visual swap to a different source),
   * acquires every entry (a new reference, or a refreshed size/last-use for one the node already
   * holds), and records the resulting set on `node.textureUrls`. Shared by the image and
   * animated branches of `updateTokenVisual` AND by `setVfx`'s two source branches, so tokens,
   * background art, and VFX nodes all feed the SAME cache instance.
   * @param node The render node (a `TokenNode` or `VfxRenderNode`) whose texture references to
   * reconcile — only its `textureUrls` field is read/written.
   * @param node.textureUrls The node's currently-acquired texture-cache urls, read and then
   * replaced with the reconciled set.
   * @param entries The urls (and their loaded textures) the node's visual now displays.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const node: TokenNode;
   * declare const texture: Texture;
   * this.applyNodeTextures(node, [{ url: "/api/assets/1", texture }]);
   * ```
   */
  private applyNodeTextures(node: {
    /** The node's currently-acquired texture-cache urls, read and then replaced with the
     * reconciled set (see `TokenNode.textureUrls`/`VfxRenderNode.textureUrls`, whichever kind of
     * node this call is reconciling). */
    textureUrls: string[];
  }, entries: LoadedTextureEntry[]): void {
    const now = Date.now();
    // A url this node already holds a reference for (e.g. a reload triggered by `fps`/`loop`
    // alone, or an image A→B→A cycle landing back on A) must be TOUCHED, not re-acquired —
    // acquiring it again would increment the ref count with no matching release (this node's
    // one visual slot can only ever hold one live reference to a given url at a time), leaving
    // that url permanently over-referenced and never evictable.
    const already = new Set(node.textureUrls);
    const nextUrls = entries.map((e) => e.url);
    const keep = new Set(nextUrls);
    for (const prior of node.textureUrls) {
      if (!keep.has(prior)) this.textureCache.release(prior, now);
    }
    for (const e of entries) {
      if (already.has(e.url)) this.textureCache.touch(e.url, now);
      else this.textureCache.acquire(e.url, estimateTextureBytes(e.texture), now);
    }
    node.textureUrls = nextUrls;
  }

  /** Redraw `node.border`: clears it first, then strokes an ellipse (`shape:"circle"`) or rect
   * (otherwise) sized to `tokenSpec.w`×`tokenSpec.h`, centered on the visual's own origin. `borderColor:
   * null` leaves the border cleared (no stroke) — the caller's way of expressing "no faction
   * border".
   * @param node The token render node whose border to redraw.
   * @param tokenSpec The resolved token tokenSpec; only `.w`/`.h`/`.shape`/`.borderColor` are read here.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const node: TokenNode;
   * declare const tokenSpec: TokenNodeSpec;
   * this.updateTokenBorder(node, tokenSpec);
   * ```
   */
  private updateTokenBorder(node: TokenNode, tokenSpec: TokenNodeSpec): void {
    const hw = tokenSpec.w / 2;
    const hh = tokenSpec.h / 2;
    node.border.clear();
    if (tokenSpec.borderColor !== null) {
      if (tokenSpec.shape === "circle") node.border.ellipse(0, 0, hw, hh).stroke({ width: BORDER_WIDTH, color: tokenSpec.borderColor });
      else node.border.rect(-hw, -hh, tokenSpec.w, tokenSpec.h).stroke({ width: BORDER_WIDTH, color: tokenSpec.borderColor });
    }
    // The "mine" ring is centred one stroke width outside the footprint edge, so it begins where
    // the faction border (centred on the edge) ends and never overlaps it.
    if (tokenSpec.ownerRing) {
      const o = OWNER_RING_WIDTH;
      const stroke = { width: o, color: tokenSpec.ownerRing.color };
      if (tokenSpec.shape === "circle") node.border.ellipse(0, 0, hw + o, hh + o).stroke(stroke);
      else node.border.rect(-hw - o, -hh - o, tokenSpec.w + 2 * o, tokenSpec.h + 2 * o).stroke(stroke);
    }
  }

  /** Redraw `node`'s marker badges: chips laid out left-to-right along the
   * token's top edge, sized to `max(12, min(w,h)*0.28)`px and positioned relative to the
   * non-rotating outer `container`'s own origin (so they stay upright regardless of
   * `visualContainer`'s rotation — see `TokenNode`'s field doc). Guarded by a joined `badgeKey`:
   * an unchanged badge list only re-places the existing `Text` nodes (`place`); a changed one
   * destroys every existing badge and rebuilds the set from scratch.
   * @param node The token render node whose badges to redraw.
   * @param tokenSpec The resolved token tokenSpec; only `.w`/`.h`/`.badges` are read here.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const node: TokenNode;
   * declare const tokenSpec: TokenNodeSpec;
   * this.updateTokenBadges(node, tokenSpec);
   * ```
   */
  private updateTokenBadges(node: TokenNode, tokenSpec: TokenNodeSpec): void {
    // Upright glyph chips along the token's top edge, relative to the (non-rotating) outer
    // container's own origin — badges are its direct children, so they stay upright automatically
    // when visualContainer (the sibling holding the rotating art+border) rotates.
    const size = Math.max(12, Math.min(tokenSpec.w, tokenSpec.h) * 0.28);
    const place = (txt: Text, i: number): void => {
      txt.position.set(-tokenSpec.w / 2 + size / 2 + i * (size + 2), -tokenSpec.h / 2 + size / 2);
    };
    const badgeKey = tokenSpec.badges.join("");
    if (node.badgeKey === badgeKey) {
      node.badges.forEach(place);
      return;
    }
    for (const b of node.badges) b.destroy();
    node.badgeKey = badgeKey;
    node.badges = tokenSpec.badges.map((glyph, i) => {
      const txt = new Text({ text: glyph, style: { fontSize: size, fontFamily: "sans-serif" } });
      txt.anchor.set(0.5);
      place(txt, i);
      node.container.addChild(txt);
      return txt;
    });
  }

  /** Redraw (or remove) `node`'s overlay-condition glyph: one `Text` centered on the token's
   * origin, sized to 60% of the smaller token side. A direct child of the non-rotating outer
   * `container`, inserted directly above `visualContainer`: it draws over the art and under every
   * badge chip, so the condition list stays legible. Guarded by `overlayKey` (glyph + size); an
   * absent `overlayIcon` destroys the `Text` and drops the reference.
   * @param node The token render node whose overlay glyph to redraw.
   * @param tokenSpec The resolved token tokenSpec; only `.overlayIcon`/`.w`/`.h` are read here.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const node: TokenNode;
   * declare const tokenSpec: TokenNodeSpec;
   * this.updateTokenOverlay(node, tokenSpec);
   * ```
   */
  private updateTokenOverlay(node: TokenNode, tokenSpec: TokenNodeSpec): void {
    const glyph = tokenSpec.overlayIcon;
    const size = Math.min(tokenSpec.w, tokenSpec.h) * 0.6;
    const key = glyph ? `${glyph}:${size}` : "";
    if (node.overlayKey === key) return;
    node.overlayKey = key;
    node.overlay?.destroy();
    node.overlay = null;
    if (!glyph) return;
    const txt = new Text({ text: glyph, style: { fontSize: size, fontFamily: "sans-serif" } });
    txt.anchor.set(0.5);
    node.container.addChildAt(txt, node.container.getChildIndex(node.visualContainer) + 1);
    node.overlay = txt;
  }

  /** Redraw (or remove) `node`'s aura disc: a filled ellipse of `tokenSpec.aura.radius` scene
   * units centered on the token's origin, filled with `aura.color` at `aura.opacity`. The disc
   * Graphics is a direct child of the non-rotating outer `container` inserted at index 0 — BELOW
   * `visualContainer`, so the art draws over the aura and the badge chips (appended later, on top)
   * stay clean; radial by definition, so rotation would be invisible anyway. Guarded by an
   * `auraKey` memo (same discipline as `badgeKey`/`sourceKey`): an unchanged key returns
   * immediately; an absent aura destroys the Graphics and drops the reference.
   * @param node The token render node whose aura to redraw.
   * @param tokenSpec The resolved token tokenSpec; only `.aura` is read here (color pre-packed,
   * radius pre-converted to scene units by `TokenView.toSpec`).
   * @example
   * ```
   * // private method; not part of the public API
   * declare const node: TokenNode;
   * declare const tokenSpec: TokenNodeSpec;
   * this.updateTokenAura(node, tokenSpec);
   * ```
   */
  private updateTokenAura(node: TokenNode, tokenSpec: TokenNodeSpec): void {
    const aura = tokenSpec.aura;
    const key = aura ? `${aura.color}:${aura.opacity}:${aura.radius}` : "";
    if (node.auraKey === key) return;
    node.auraKey = key;
    if (!aura) {
      node.aura?.destroy();
      node.aura = null;
      return;
    }
    if (!node.aura) {
      node.aura = new Graphics();
      node.container.addChildAt(node.aura, 0); // below visualContainer: art draws over the aura
    }
    node.aura.clear().ellipse(0, 0, aura.radius, aura.radius).fill({ color: aura.color, alpha: aura.opacity });
  }

  /** Redraw (or remove) `node`'s nameplate and attribute bars. The nameplate is white text on a
   * dark pill (`nameplateMetrics`) centered over the token's top edge; the bars stack under its bottom edge, each a dark track with a fill of
   * `fraction` of the token's width in the bar's color and its label centered on it. Everything
   * is a child of one `Container` on the non-rotating `container`, so it stays upright, and is
   * sized from `tokenSpec.w`/`h` only (no grid math). Memoized by `plateInputs`; an absent
   * nameplate and bars destroy the container.
   * @param node The token render node whose plate to redraw.
   * @param tokenSpec The resolved token spec; `.nameplate`, `.bars`, `.w` and `.h` are read here.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const node: TokenNode;
   * declare const tokenSpec: TokenNodeSpec;
   * this.updateTokenPlate(node, tokenSpec);
   * ```
   */
  private updateTokenPlate(node: TokenNode, tokenSpec: TokenNodeSpec): void {
    const { nameplate, bars, w, h } = tokenSpec;
    const next = nameplate === undefined && bars === undefined ? null : { nameplate, bars, w, h };
    if (samePlateInputs(node.plateInputs, next)) return;
    node.plateInputs = next;
    node.plate?.destroy({ children: true });
    node.plate = null;
    if (next === null) return;
    const plate = new Container();
    const { barHeight, fontSize, padX, padY, pillHeight } = nameplateMetrics(w, h);
    if (nameplate !== undefined) {
      const text = new Text({ text: nameplate, style: { fontSize, fontFamily: "sans-serif", fill: 0xffffff } });
      text.anchor.set(0.5, 1);
      text.position.set(0, -h / 2 - NAMEPLATE_GAP - padY);
      const pillWidth = text.width + 2 * padX;
      const pill = new Graphics();
      pill.roundRect(-pillWidth / 2, -h / 2 - NAMEPLATE_GAP - pillHeight, pillWidth, pillHeight, pillHeight / 2).fill(PLATE_BACKDROP);
      plate.addChild(pill, text);
    }
    (bars ?? []).forEach((bar, i) => {
      const y = h / 2 + 2 + i * (barHeight + 2);
      const track = new Graphics();
      track.rect(-w / 2, y, w, barHeight).fill(PLATE_BACKDROP);
      if (bar.fraction > 0) track.rect(-w / 2, y, w * bar.fraction, barHeight).fill({ color: bar.color });
      const label = new Text({ text: bar.label, style: { fontSize: barHeight, fontFamily: "sans-serif", fill: 0xffffff, stroke: { color: 0x000000, width: 2 } } });
      label.anchor.set(0.5);
      label.position.set(0, y + barHeight / 2);
      plate.addChild(track, label);
    });
    node.container.addChild(plate);
    node.plate = plate;
  }

  /** Redraw (or remove) `node`'s facing wedge: a translucent pie slice of `facing.arc` degrees
   * and `facing.radius` scene units centered on +x in the rotating `visualContainer`'s local
   * frame (so the container's `angle` turns it to the token's facing; rotation 0 = +x, clockwise
   * on the y-down canvas), plus an outline ring of `facing.near` units when positive. A child of
   * `visualContainer` ordered above the art. Memoized by `facingKey`; an absent spec destroys the
   * Graphics.
   * @param node The token render node whose wedge to redraw.
   * @param tokenSpec The resolved token spec; only `.facing` is read here.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const node: TokenNode;
   * declare const tokenSpec: TokenNodeSpec;
   * this.updateTokenFacing(node, tokenSpec);
   * ```
   */
  private updateTokenFacing(node: TokenNode, tokenSpec: TokenNodeSpec): void {
    const facing = tokenSpec.facing;
    const key = facing ? `${facing.arc}:${facing.near}:${facing.radius}` : "";
    if (node.facingKey === key) return;
    node.facingKey = key;
    if (!facing) {
      node.facing?.destroy();
      node.facing = null;
      return;
    }
    if (!node.facing) {
      node.facing = new Graphics();
      node.visualContainer.addChild(node.facing);
    }
    const half = (facing.arc * Math.PI) / 360;
    node.facing.clear().moveTo(0, 0).arc(0, 0, facing.radius, -half, half).closePath().fill({ color: 0xffd400, alpha: 0.25 });
    if (facing.near > 0) node.facing.circle(0, 0, facing.near).stroke({ color: 0xffd400, alpha: 0.5, width: 2 });
  }

  /** Rebuild (or remove) `node`'s art-effects filter: `tokenSpec.fx` composed into ONE
   * `ColorMatrixFilter` (`composeTokenFxMatrix` — tint/desaturate/highlight fold into a single
   * 5x4 matrix) assigned to `visualContainer.filters`, so the fx rotate with the art and the
   * badge chips (siblings on the outer `container`) stay clean. Guarded by an `fxKey` memo (same
   * discipline as `auraKey`): an unchanged key returns immediately without rebuilding the filter;
   * an empty/absent fx list destroys the filter, clears the slot, and drops the reference.
   * @param node The token render node whose fx to apply.
   * @param tokenSpec The resolved token tokenSpec; only `.fx` is read here (colors pre-packed,
   * strengths pre-clamped by `TokenView.toSpec`).
   * @example
   * ```
   * // private method; not part of the public API
   * declare const node: TokenNode;
   * declare const tokenSpec: TokenNodeSpec;
   * this.updateTokenFx(node, tokenSpec);
   * ```
   */
  private updateTokenFx(node: TokenNode, tokenSpec: TokenNodeSpec): void {
    const fx = tokenSpec.fx ?? [];
    const key = JSON.stringify(fx);
    if (node.fxKey === key) return;
    node.fxKey = key;
    if (fx.length === 0) {
      node.fx?.destroy();
      node.fx = null;
      node.visualContainer.filters = [];
      return;
    }
    if (!node.fx) node.fx = new ColorMatrixFilter();
    node.fx.matrix = composeTokenFxMatrix(fx) as ColorMatrixFilter["matrix"];
    node.visualContainer.filters = [node.fx];
  }

  /** `DisplayBackend.removeToken`: destroy a token's render node (container + all children,
   * including `visualContainer`/`visual`/`border`/badges/aura, plus the `visualContainer`-attached
   * fx filter) and drop it from `this.tokens`. A no-op for an unknown `id`.
   * @param id The token document id to remove.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.removeToken("00000000-0000-0000-0000-000000000001");
   * ```
   */
  removeToken(id: string): void {
    const node = this.tokens.get(id);
    if (!node) return;
    // The fx filter is not a display-list child (it lives on `visualContainer.filters`), so the
    // container destroy below would not release it — destroy it explicitly first.
    node.fx?.destroy();
    node.container.destroy({ children: true });
    this.tokens.delete(id);
    const now = Date.now();
    for (const url of node.textureUrls) this.textureCache.release(url, now);
  }

  /** `DisplayBackend.tickTokenAnimations`: advance every token's `AnimatedSprite` by `dtMs`. Skips
   * any token with no `node.anim` (an image-visual token, or an animated one whose texture load
   * hasn't resolved yet) or whose `node.visual` isn't currently an `AnimatedSprite`. Frame index is
   * computed by `computeAnimatedFrame` (pure, tick-driven — `autoUpdate` is `false`, so Pixi's own
   * shared ticker never advances these sprites); `gotoAndStop` is called only when the computed
   * frame differs from `currentFrame`, avoiding a redundant per-frame write. `MockBackend`'s
   * implementation of this same method is an intentional no-op — frame-advance state lives only in
   * these real `AnimatedSprite` objects, which the mock never creates.
   * @param dtMs Milliseconds elapsed since the previous tick.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.tickTokenAnimations(16);
   * ```
   */
  tickTokenAnimations(dtMs: number): void {
    for (const node of this.tokens.values()) {
      if (!node.anim || !(node.visual instanceof AnimatedSprite)) continue;
      node.anim.elapsedMs += dtMs;
      const frame = computeAnimatedFrame(node.anim.elapsedMs, node.anim.fps, node.anim.frameCount, node.anim.loop);
      if (node.visual.currentFrame !== frame) node.visual.gotoAndStop(frame);
    }
    this.textureSweepAccumMs += dtMs;
    if (this.textureSweepAccumMs < TEXTURE_SWEEP_INTERVAL_MS) return;
    this.textureSweepAccumMs = 0;
    this.textureCache.sweep(Date.now(), this.textureBudgetBytes, TEXTURE_TTL_MS, (url) => {
      void Assets.unload(url).catch(() => {
        // A texture already unloaded/never registered with Assets (e.g. a test double's stub
        // url) is not a real failure — the cache's own bookkeeping has already forgotten it
        // either way, mirroring `loadAssetTexture`'s own fail-quiet contract.
      });
    });
  }

  /** `DisplayBackend.setTextureBudget`: sets the GPU texture-cache byte budget the next sweep
   * (driven off `tickTokenAnimations`) evicts against. Takes effect on the NEXT sweep, not
   * immediately — this mirrors every other budget knob in this backend (`setFrameCap`/
   * `setRenderScale` apply their own effect synchronously because they touch the renderer
   * directly, but a texture sweep is a periodic pass by design, see `TEXTURE_SWEEP_INTERVAL_MS`).
   * @param bytes The new byte budget.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.setTextureBudget(256 * 1024 * 1024);
   * ```
   */
  setTextureBudget(bytes: number): void {
    this.textureBudgetBytes = bytes;
  }

  /** `DisplayBackend.setVfx`: upsert a VFX render node. Creates the container/sprite on first
   * use (parented into the `vfx` layer, `zIndex` from `vfxAnchorZIndex(spec.anchor)` —
   * `ensureLayers` already made that layer `sortableChildren`), then applies
   * position/rotation/scale UNCONDITIONALLY every call (cheap, like `updateTokenBorder`'s
   * per-call redraw) before the `sourceKey` short-circuit on the source itself: an unchanged
   * source is a transform-only re-push (an emitter tracking a moving token) and skips
   * reloading.
   * @param id The VFX node id.
   * @param spec The resolved node to draw.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.setVfx("oneshot:1", {
   *   layer: "vfx", x: 0, y: 0, scale: 1, rotation: 0,
   *   source: { type: "sheet", url: "https://example.test/fx.webp", rows: 2, cols: 2, count: 3 },
   *   loop: false, anchor: "point",
   * });
   * ```
   */
  setVfx(id: string, spec: VfxNodeSpec): void {
    let node = this.vfxNodes.get(id);
    if (!node) {
      const container = new Container();
      container.zIndex = vfxAnchorZIndex(spec.anchor);
      const visual = new AnimatedSprite([Texture.EMPTY]);
      visual.anchor.set(0.5);
      visual.autoUpdate = false;
      container.addChild(visual);
      this.layers.get("vfx")?.addChild(container);
      node = { container, visual, anim: { frameMs: [], loop: spec.loop, elapsedMs: 0, frameCount: null }, sourceKey: null, completedFired: false, textureUrls: [] };
      this.vfxNodes.set(id, node);
    }
    // (Re)parent + re-order unconditionally: a node pushed before `ensureLayers` ran finds its
    // home on the next pass, and an anchor change on a re-push re-sorts the container.
    const layer = this.layers.get("vfx");
    if (layer && node.container.parent !== layer) layer.addChild(node.container);
    node.container.zIndex = vfxAnchorZIndex(spec.anchor);
    node.container.position.set(spec.x, spec.y);
    node.container.angle = spec.rotation;
    node.container.scale.set(spec.scale);
    // Tint REASSIGNS unconditionally (white when the node spec carries none) — a re-push
    // without a tint must clear the previous one, never leave it sticky.
    node.visual.tint = spec.tint ?? 0xffffff;
    // The loop flag rides even a same-source re-push: a reduced-motion toggle-off re-pushes
    // the emitter with `loop` restored (and a re-freeze with it cleared), and the source-key
    // short-circuit must not swallow that (an already-frozen node would otherwise never
    // resume).
    node.anim.loop = spec.loop;
    const key = "imageUrl" in spec.source
      ? `sheet:${spec.source.imageUrl}:${spec.source.sheetUrl}:${spec.source.animation}`
      : `grid:${spec.source.type === "sheet" ? spec.source.url : spec.source.urls.join(",")}`;
    if (node.sourceKey === key) return;
    node.sourceKey = key;
    node.anim = { frameMs: [], loop: spec.loop, elapsedMs: 0, frameCount: null };
    node.completedFired = false;
    const sprite = node.visual;
    /** A load that produced nothing (fetch/HTTP/decode failure, an empty animation) must not
     * strand a zombie node (`frameCount` null forever, never completing, the caller's
     * bookkeeping leaking): destroy the node and surface completion through the next
     * `tickVfx`, so the caller drains it through the same channel a natural completion uses.
     * @example
     * ```
     * // private method-local closure; not part of the public API
     * ```
     */
    const fail = (): void => {
      if (this.vfxNodes.get(id) !== node || node.sourceKey !== key) return;
      this.removeVfx(id);
      this.failedVfxLoads.push(id);
    };
    if ("imageUrl" in spec.source) {
      const { imageUrl, sheetUrl, animation } = spec.source;
      void Promise.all([
        this.loadAssetTexture(imageUrl),
        fetch(sheetUrl).then((r) => {
          if (!r.ok) throw new Error(`vfx sidecar fetch failed: ${r.status}`);
          return r.json();
        }),
      ])
        .then(([texture, json]) => {
          // Lost the stale-guard race (the node was swapped/removed, or a newer load for this
          // same source key already won): `loadAssetTexture` already registered `imageUrl` with
          // `TextureCacheManager` at refCount 0 on load completion, so it is already evictable —
          // nothing further to do here.
          if (this.vfxNodes.get(id) !== node || node.sourceKey !== key) return undefined;
          if (texture === null) {
            fail();
            return undefined;
          }
          const sheet = new Spritesheet(texture, json);
          return sheet.parse().then(() => {
            // Same stale-guard reasoning as above, past the async `sheet.parse()` await.
            if (this.vfxNodes.get(id) !== node || node.sourceKey !== key) return;
            const textures = sheet.animations[animation] ?? [];
            if (textures.length === 0) {
              fail();
              return;
            }
            sprite.textures = textures;
            sprite.gotoAndStop(spec.startAtEnd ? textures.length - 1 : 0);
            // One cache entry for the whole atlas (every frame slice shares its single GPU
            // allocation) — the same convention `loadAnimatedTextures`'s `"sheet"` branch uses.
            this.applyNodeTextures(node, [{ url: imageUrl, texture }]);
            // Per-frame durations, when the sidecar declares them (the TexturePacker
            // `frames[key].duration` convention, in ms); absent entries fall back to
            // `computeVfxFrame`'s uniform 100ms default.
            const data = json as SpritesheetDurationData | undefined;
            const frameKeys: unknown = data?.animations?.[animation];
            const frameMs = Array.isArray(frameKeys)
              ? frameKeys.map((k) => {
                  const d = data?.frames?.[k as string]?.duration;
                  return typeof d === "number" && Number.isFinite(d) && d > 0 ? d : 100;
                })
              : [];
            const total = Array.from({ length: textures.length }, (_, i) => frameMs[i] ?? 100).reduce((a, b) => a + b, 0);
            node.anim = { frameMs, loop: spec.loop, elapsedMs: spec.startAtEnd ? total : 0, frameCount: textures.length };
            // A startAtEnd node is born already frozen at its final frame — it never plays
            // through and never reports completion (it is an emitter, not a one-shot).
            node.completedFired = spec.startAtEnd === true;
            this.notifyContentChanged();
          });
        })
        .catch(fail);
    } else {
      const source = spec.source;
      // A VFX one-shot/emitter's texture is registered with `TextureCacheManager` by
      // `loadAnimatedTextures`'s own `loadAssetTexture` calls the moment each load resolves
      // (loader-owned registration, not a per-site duty) — a node that KEEPS the result then
      // `acquire`s it via `applyNodeTextures` below, exactly as token/background art does, so it
      // counts against the GPU texture budget for as long as this node references it;
      // `removeVfx`/`tickVfx`'s completion path releases it (never merely destroys the display
      // node, which would leave the PixiJS `Assets` cache holding the texture GPU-resident for
      // the tab's life). A node that loses the stale-guard race below simply returns: the loader
      // already made every entry's url evictable, so no per-site acquire/release is needed here.
      void this.loadAnimatedTextures(source).then(({ textures, cacheEntries }) => {
        if (this.vfxNodes.get(id) !== node || node.sourceKey !== key) return;
        if (textures.length === 0) {
          fail();
          return;
        }
        sprite.textures = textures;
        sprite.gotoAndStop(spec.startAtEnd ? textures.length - 1 : 0);
        this.applyNodeTextures(node, cacheEntries);
        const frameMs = source.type === "sheet" ? (source.frameMs ?? []) : [];
        const total = Array.from({ length: textures.length }, (_, i) => frameMs[i] ?? 100).reduce((a, b) => a + b, 0);
        node.anim = {
          frameMs,
          loop: spec.loop,
          elapsedMs: spec.startAtEnd ? total : 0,
          frameCount: textures.length,
        };
        node.completedFired = spec.startAtEnd === true;
        this.notifyContentChanged();
      }).catch(fail);
    }
  }

  /** `DisplayBackend.removeVfx`: destroy a VFX render node, release its texture-cache
   * references (see `VfxRenderNode.textureUrls`'s doc — a node's texture stays GPU-resident
   * until this call releases it, mirroring `removeToken`), and drop it from `this.vfxNodes`. A
   * no-op for an unknown `id`.
   * @param id The VFX node id to remove.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.removeVfx("oneshot:1");
   * ```
   */
  removeVfx(id: string): void {
    const node = this.vfxNodes.get(id);
    if (!node) return;
    node.container.destroy({ children: true });
    this.vfxNodes.delete(id);
    const now = Date.now();
    for (const url of node.textureUrls) this.textureCache.release(url, now);
  }

  /** `DisplayBackend.tickVfx`: advance every VFX node's `AnimatedSprite` by `dtMs` via
   * `computeVfxFrame`. A `loop:false` node whose elapsed time reaches its sequence's total
   * duration calls `onDone(id)` exactly once (guarded by `completedFired`) and does NOT remove
   * itself here (`VfxView.tick`'s own external `durationMs` bookkeeping, or the caller
   * reacting to `onDone`, decides removal — this method only advances frames and reports
   * completion).
   * @param dtMs Milliseconds elapsed since the previous tick.
   * @param onDone Called once per node whose non-looping sequence completed this tick.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.tickVfx(16, (id) => {});
   * ```
   */
  tickVfx(dtMs: number, onDone: (id: string) => void): void {
    // Load failures recorded since the last tick surface through the same completion channel
    // a natural completion uses, so the caller's bookkeeping drains identically.
    for (const id of this.failedVfxLoads.splice(0)) onDone(id);
    for (const [id, node] of this.vfxNodes) {
      const anim = node.anim;
      if (anim.frameCount === null || anim.frameCount <= 0) continue;
      anim.elapsedMs += dtMs;
      const frameCount = anim.frameCount;
      const frame = computeVfxFrame(anim.elapsedMs, anim.frameMs, frameCount, anim.loop);
      if (node.visual.currentFrame !== frame) node.visual.gotoAndStop(frame);
      if (!anim.loop && !node.completedFired) {
        const total = Array.from({ length: frameCount }, (_, i) => anim.frameMs[i] ?? 100).reduce((a, b) => a + b, 0);
        if (anim.elapsedMs >= total) {
          node.completedFired = true;
          onDone(id);
        }
      }
    }
  }

  /** `DisplayBackend.setShape`: upsert a drawn shape node — creates a `Graphics` for a new `id`,
   * (re)parents it into `tokenSpec.layer` if it isn't already there (an id→layer change moves the node
   * rather than leaking the old parent), clears it, then paints `tokenSpec` via `paintShape`.
   * @param id The shape document id.
   * @param tokenSpec The resolved shape tokenSpec (target layer, points, fill/stroke).
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.setShape("00000000-0000-0000-0000-000000000001", {
   *   layer: "drawings", points: [0, 0, 10, 0, 10, 10, 0, 10], closed: true,
   *   stroke: { color: 0xffffff, width: 2 }, fill: null,
   * });
   * ```
   */
  setShape(id: string, tokenSpec: ShapeNodeSpec): void {
    let g = this.shapes.get(id);
    if (!g) {
      g = new Graphics();
      this.shapes.set(id, g);
    }
    // (Re)parent into the target layer. id→layer is stable for doc-backed shapes,
    // but addChild moves the node so a future layer-varying reconciler can't leak it.
    const layer = this.layers.get(tokenSpec.layer);
    if (layer && g.parent !== layer) layer.addChild(g);
    g.clear();
    paintShape(g, tokenSpec);
    // Hole rings subtract through a per-shape inverse mask (the fog sheets' mechanism):
    // rebuilt with the shape so an edited hole list tracks the document, and dropped
    // entirely when the shape carries no holes. The mask is PARENTED into the shape's own
    // layer (the fog `litHoles`/`exploredHoles` precedent) so it shares the layer's camera
    // transform chain with the masked shape — a parentless mask keeps an identity world
    // transform and the holes would misalign under pan/zoom. It is never drawn itself:
    // `StencilMask.init` sets `includeInBuild = false` on the mask object (restored by
    // `reset` when the mask detaches). No transform copy is needed — unlike the fog
    // cross-fade capture (which renders a DETACHED container and must replicate `world`'s
    // transform manually), the mask sits in the same subtree as the shape it masks.
    const holes = tokenSpec.holes ?? [];
    let mask = this.shapeMasks.get(id);
    if (holes.length > 0) {
      if (!mask) {
        mask = new Graphics();
        this.shapeMasks.set(id, mask);
      }
      if (layer && mask.parent !== layer) layer.addChild(mask);
      mask.clear();
      for (const ring of holes) {
        if (ring.length >= 6) mask.poly(ring).fill({ color: 0xffffff });
      }
      g.setMask({ mask, inverse: true });
    } else {
      g.mask = null;
      if (mask) {
        mask.destroy();
        this.shapeMasks.delete(id);
      }
    }
  }

  /** `DisplayBackend.removeShape`: destroy a drawn shape node and drop it from `this.shapes`. A
   * no-op for an unknown `id`.
   * @param id The shape document id to remove.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.removeShape("00000000-0000-0000-0000-000000000001");
   * ```
   */
  removeShape(id: string): void {
    const g = this.shapes.get(id);
    if (g) {
      g.destroy();
      this.shapes.delete(id);
    }
    const mask = this.shapeMasks.get(id);
    if (mask) {
      mask.destroy();
      this.shapeMasks.delete(id);
    }
  }

  /** `DisplayBackend.drawOverlay`: replace the ephemeral tool-preview overlay. Clears the shared
   * `toolOverlay` Graphics, then paints every shape in order onto it (`paintShape` appends without
   * clearing, so multiple shapes share one Graphics object).
   * @param shapes The preview shapes to draw, in paint order.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.drawOverlay([{ points: [0, 0, 10, 0, 10, 10, 0, 10], closed: true, stroke: null, fill: null }]);
   * ```
   */
  drawOverlay(shapes: Omit<ShapeNodeSpec, "layer">[]): void {
    this.toolOverlay.clear();
    for (const s of shapes) paintShape(this.toolOverlay, s);
  }

  /** `DisplayBackend.clearOverlay`: clear the ephemeral tool-preview overlay.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.clearOverlay();
   * ```
   */
  clearOverlay(): void {
    this.toolOverlay.clear();
  }

  /** `DisplayBackend.drawMeasure`: draw the measurement overlay — a stroked segment `from`→`to`
   * (2px, `0xffd400`) plus a centered `Text` label shown at the segment's midpoint.
   * @param from The segment's start point (scene coords).
   * @param to The segment's end point (scene coords).
   * @param label The distance label text to center on the segment.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.drawMeasure({ x: 0, y: 0 }, { x: 10, y: 0 }, "2");
   * ```
   */
  drawMeasure(from: Point, to: Point, label: string): void {
    this.measureGraphics.clear();
    this.measureGraphics.moveTo(from.x, from.y).lineTo(to.x, to.y).stroke({ width: 2, color: 0xffd400 });
    this.measureText.text = label;
    this.measureText.position.set((from.x + to.x) / 2, (from.y + to.y) / 2);
    this.measureText.visible = true;
  }

  /** `DisplayBackend.clearMeasure`: clear the measurement segment and hide its label.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.clearMeasure();
   * ```
   */
  clearMeasure(): void {
    this.measureGraphics.clear();
    this.measureText.visible = false;
  }

  /** `DisplayBackend.drawPings`: redraw the ping-ring overlay — clears it, then strokes one circle
   * per ring: a dark outline (`PING_OUTLINE_WIDTH`) with the gold ring (`PING_RING_WIDTH`) on top, both fading with the ring's own `alpha`.
   * @param rings The current ping rings to draw (center, radius, alpha), in draw order.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.drawPings([{ x: 0, y: 0, radius: 20, alpha: 0.8 }]);
   * ```
   */
  drawPings(rings: PingRing[]): void {
    this.pingGraphics.clear();
    for (const r of rings) {
      this.pingGraphics.circle(r.x, r.y, r.radius).stroke({ width: PING_OUTLINE_WIDTH, color: PING_OUTLINE_COLOR, alpha: PING_OUTLINE_ALPHA * r.alpha });
      this.pingGraphics.circle(r.x, r.y, r.radius).stroke({ width: PING_RING_WIDTH, color: 0xffd400, alpha: r.alpha });
    }
  }

  /** `DisplayBackend.drawEmotes`: redraw the emote overlay — destroys the previous frame's
   * `Text` children, then adds one node per overlay, styled by its own `kind` (`EmoteKind`'s
   * own doc): `"glyph"` (a player's 1-4-emoji emote) draws at `GLYPH_FONT_SIZE`, single-line,
   * never wrapped;
   * `"caption"` (server-authored prose, e.g. a region trigger's `ScrollingText`) draws smaller,
   * at `CAPTION_FONT_SIZE`, word-wrapped to `EMOTE_WRAP_WIDTH` and centered — bounded to a
   * roughly-one-token-tall block because the text it receives is ALREADY display-truncated by
   * `EmoteView.add` (`MAX_OVERLAY_DISPLAY_CHARS`). Anchored bottom-center (`(0.5, 1)`): `g.y`
   * is the token's TOP edge (`RenderEngine.addEmote`'s own doc), so the block's bottom sits
   * there and it grows UPWARD as its height varies with wrapped line count — a center anchor
   * would instead render half of any multi-line caption down over the token.
   * @param glyphs The current emote overlays to draw (anchor, text, kind, alpha), in draw order.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.drawEmotes([{ x: 0, y: 0, emote: "😀", kind: "glyph", alpha: 0.8 }]);
   * ```
   */
  drawEmotes(glyphs: EmoteGlyph[]): void {
    for (const child of this.emoteLayer.removeChildren()) child.destroy();
    for (const g of glyphs) {
      const t = new Text({
        text: g.emote,
        style:
          g.kind === "caption"
            ? {
                fontSize: CAPTION_FONT_SIZE,
                fontFamily: "sans-serif",
                wordWrap: true,
                wordWrapWidth: EMOTE_WRAP_WIDTH,
                // Wraps inside a word too: word-boundary-only wrapping leaves an unbroken run
                // (a pasted token, a space-free language) on one line whose width grows past
                // `EMOTE_WRAP_WIDTH` unbounded by it.
                breakWords: true,
                align: "center",
              }
            : { fontSize: GLYPH_FONT_SIZE, fontFamily: "sans-serif" },
      });
      // Bottom-center: g.y is the token's top edge, so the block grows upward from it.
      t.anchor.set(0.5, 1);
      t.position.set(g.x, g.y);
      t.alpha = g.alpha;
      this.emoteLayer.addChild(t);
    }
  }
  /** `DisplayBackend.drawRulers`: redraw the remote shared-ruler overlay — clears it, then per
   * ruler strokes the polyline (3px, the ruler's own `color`) and marks its last vertex with a
   * filled dot; a single-vertex ruler draws as the dot alone.
   * @param rulers The live remote rulers to draw (sender, vertices, color), in draw order.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.drawRulers([{ user: "u1", origin: "conn-1", points: [[0, 0], [10, 0]], color: 0x4fc3f7 }]);
   * ```
   */
  drawRulers(rulers: RemoteRulerPath[]): void {
    this.rulerGraphics.clear();
    for (const r of rulers) {
      const [first, ...rest] = r.points;
      if (!first) continue;
      if (rest.length > 0) {
        this.rulerGraphics.moveTo(first[0], first[1]);
        for (const p of rest) this.rulerGraphics.lineTo(p[0], p[1]);
        this.rulerGraphics.stroke({ width: 3, color: r.color, alpha: 0.9 });
      }
      const last = r.points[r.points.length - 1];
      this.rulerGraphics.circle(last[0], last[1], 5).fill({ color: r.color, alpha: 0.9 });
    }
  }
  /** `DisplayBackend.setLighting`: repaint the lighting overlay. First the darkness sheet:
   * every `frame.darkness` polygon (the viewer's line of sight) filled black at
   * `MAX_DARK_ALPHA` — the darkest gradation band — inverse-masked by the union of the lit
   * cells' polygons (`litHoles`, the same sheet-and-holes technique `paintFogSheets` uses), so
   * an in-sight cell no entry lights is as dark as the darkest band and a lit cell shows only
   * its own fills. With NO lit cell (a fully dark room) the sheet paints whole with its mask
   * cleared — never through an inverse mask over an empty `Graphics`, whose rendering this
   * code makes no assumption about. Then, clearing `lightingGraphics`, for each cell up to three stacked fills
   * over that cell's polygon (`c.corners`, already resolved via the active grid — a square rect
   * on a square grid, a hexagon on a hex grid; this method paints whatever shape it is handed
   * and performs no grid-kind math of its own): a black darkening fill (`c.alpha`, skipped when
   * `0`), a tinted fill (`c.tint` at `c.tintAlpha`, skipped when `0`), and — when
   * `c.desaturate` — a flat neutral-gray wash (`0x808080` at `0.18` alpha) approximating
   * desaturation for a darkvision-only cell. A cell's `colorWash` adds one more tinted fill and
   * its `outline` a stroke-only polygon over the same corners. Empty `darkness` and `cells` clear the overlay
   * entirely (no lighting effect); a cell with fewer than 3 corners is skipped (degenerate
   * geometry, nothing to fill), as is a darkness polygon with fewer than 3 vertices.
   * @param frame The resolved per-cell lighting to paint.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.setLighting({ cell: 70, cells: [], darkness: [] });
   * ```
   */
  setLighting(frame: LightingFrame): void {
    this.darknessGraphics.clear();
    this.litHoles.clear();
    this.lightingGraphics.clear();
    for (const region of frame.darkness) {
      if (region.points.length >= 6) this.darknessGraphics.poly(region.points).fill({ color: 0x000000, alpha: MAX_DARK_ALPHA });
    }
    let anyHole = false;
    for (const c of frame.cells) {
      if (c.corners.length < 3) continue;
      this.litHoles.poly(c.corners.flatMap((p) => [p.x, p.y])).fill({ color: 0xffffff });
      anyHole = true;
    }
    if (anyHole) this.darknessGraphics.setMask({ mask: this.litHoles, inverse: true });
    else this.darknessGraphics.mask = null; // nothing lit: the whole sheet shows, unmasked
    // empty cells = no per-cell overlay
    for (const c of frame.cells) {
      if (c.corners.length < 3) continue; // degenerate geometry — nothing to fill
      const poly = c.corners.flatMap((p) => [p.x, p.y]);
      if (c.alpha > 0) this.lightingGraphics.poly(poly).fill({ color: 0x000000, alpha: c.alpha });
      if (c.tintAlpha > 0) this.lightingGraphics.poly(poly).fill({ color: c.tint, alpha: c.tintAlpha });
      // Desaturate approximation for darkvision-only cells: a low-alpha mid-grey fill blends the
      // pixels beneath it toward grey. Chroma is scaled down by the remaining alpha rather than
      // removed, so a saturated color reads as a paler version of itself, not as grey; the trade
      // buys a fill that needs no filter, mask, or extra render target.
      // TODO: replace with a masked ColorMatrixFilter over the scene layers for true desaturation.
      if (c.desaturate) this.lightingGraphics.poly(poly).fill({ color: 0x808080, alpha: 0.18 });
      // A treatment composes on top of the band darkening: a wash is one more tinted fill, an
      // outline a stroke-only polygon. Only cells whose hint names them draw anything extra.
      if (c.colorWash) this.lightingGraphics.poly(poly).fill({ color: c.colorWash.color, alpha: c.colorWash.opacity });
      if (c.outline) this.lightingGraphics.poly(poly).stroke({ color: c.outline.color, width: 2 });
    }
  }

  /** `DisplayBackend.startTicker`: register the per-frame render ticker — forwards Pixi's own
   * `app.ticker` per-tick callback, translating its `deltaMS` into `cb`'s `dtMs` argument. Pixi
   * drives this ticker automatically (no manual pump needed), unlike `MockBackend`'s `startTicker`,
   * which only records `cb` for a test to invoke explicitly via `runTicker`. **Repeat calls
   * ACCUMULATE, never replace:** `app.ticker.add(...)` always inserts a fresh listener (no dedup
   * against an already-registered callback, even the identical `cb` reference — verified against
   * the vendored `Ticker._addListener` source) and this method never captures a handle to remove
   * one, so a second `startTicker` call on the same backend means BOTH callbacks fire every frame
   * for the backend's remaining lifetime. `MockBackend.startTicker` diverges here too: a second
   * call silently OVERWRITES `this.tick`, so only the latest ever fires via `runTicker`. No
   * current caller invokes this twice on one backend instance (`RenderEngine.start()` — the sole
   * caller — itself has no double-start guard, but every production caller,
   * `Stage`'s `$effect`, constructs a fresh `RenderEngine`/backend pair on each run and
   * tears the old one down first) — a contract caveat, not a live bug.
   * @param cb Called once per render frame with the elapsed milliseconds since the previous frame.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.startTicker((dtMs) => {});
   * ```
   */
  startTicker(cb: (dtMs: number) => void): void {
    this.app.ticker.add((ticker) => cb(ticker.deltaMS));
  }

  /** `DisplayBackend.addLayerFilter`: attach an opaque filter to a layer's Container. A no-op
   * (returns a no-op dispose) for an unknown `layerId` — unlike `MockBackend`'s implementation,
   * which records the registration unconditionally regardless of whether `layerId` names a real
   * layer. **Dispose is VALUE-based, not identity-of-registration-based:** the returned dispose
   * removes every entry `=== filter` from the layer's filter list, not just this specific
   * registration — registering the SAME filter object twice on one layer and calling EITHER
   * dispose strips BOTH entries. `MockBackend.addLayerFilter`'s dispose is stricter here: it
   * removes only its own `{layerId, filter}` entry (by object identity, via `indexOf`), so a
   * duplicate-registration test scenario would pass against the mock and fail against this
   * backend. No current caller registers the same filter twice on one layer (`registerLayerFilter`
   * is the sole forwarder) — a live gap, not a live bug.
   * @param layerId The target core-layer id (e.g. `"tokens"`).
   * @param filter A Pixi `Filter` (typed `unknown` at this seam — see `DisplayBackend`).
   * @returns A dispose function that removes every filter list entry `=== filter` — see the
   * value-based-removal note above.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * declare const filter: unknown; // e.g. a PixiJS `Filter`
   * const dispose = backend.addLayerFilter("tokens", filter);
   * dispose();
   * ```
   */
  addLayerFilter(layerId: string, filter: unknown): () => void {
    const c = this.layers.get(layerId);
    if (!c) return () => {};
    c.filters = [...(c.filters ?? []), filter as Filter];
    return () => {
      c.filters = (c.filters ?? []).filter((f) => f !== filter);
    };
  }

  /** `DisplayBackend.resize`: resize the Pixi renderer/viewport to CSS pixels; HiDPI scaling is
   * handled internally by the renderer's own `resolution`/`autoDensity` settings (set once at
   * `createPixiBackend` init time).
   * @param width The new viewport width, in CSS pixels.
   * @param height The new viewport height, in CSS pixels.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.resize(1280, 720);
   * ```
   */
  resize(width: number, height: number): void {
    this.viewportWidth = width;
    this.viewportHeight = height;
    this.app.renderer.resize(width, height);
  }

  /** `DisplayBackend.setFrameCap`: sets Pixi's `Ticker.maxFPS` (`0` = uncapped, its own
   * convention — confirmed against the vendored `Ticker` setter).
   * @param fps The frame-rate cap, or `0` for uncapped.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.setFrameCap(30);
   * ```
   */
  setFrameCap(fps: number): void {
    this.app.ticker.maxFPS = fps;
  }

  /** `DisplayBackend.setRenderScale`: sets the renderer's `resolution` to `devicePixelRatio *
   * scale`, then re-applies the last known CSS-pixel viewport size — `renderer.resize` takes
   * CSS dimensions and internally multiplies by `resolution`, so the resolution change alone
   * would leave the backing texture at the OLD device-pixel size until the next external resize.
   * @param scale The render-scale fraction (already clamped by the caller).
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.setRenderScale(0.75);
   * ```
   */
  setRenderScale(scale: number): void {
    this.app.renderer.resolution = (globalThis.devicePixelRatio || 1) * scale;
    this.app.renderer.resize(this.viewportWidth, this.viewportHeight);
  }

  /** `DisplayBackend.render`: draws exactly one frame now — the same call `Application.render()`
   * makes (`this.renderer.render({ container: this.stage })` — confirmed against the vendored
   * `Application.render` source), inlined so the headless test double, which has a `renderer`
   * but no `render` method of its own, exercises the identical path. `TickerPlugin`'s own
   * (now-removed, see `createPixiBackend`) auto-render listener used to make this call every
   * tick.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.render();
   * ```
   */
  render(): void {
    this.app.renderer.render({ container: this.app.stage });
  }

  /** `DisplayBackend.destroy`: release all GPU resources and detach the canvas. Bumps `loadSeq`
   * first so any in-flight background load resolving after destroy is a no-op; explicitly
   * destroys the cross-fade `RenderTexture`s (`fogBlendFromRT`/`fogBlendToRT`) before the cascade
   * below, since — unlike `Assets.load` results, which are shared/cached — they are owned solely
   * by this backend and would otherwise leak (NOT nulled afterward, so a second `destroy()` call
   * would re-invoke `.destroy(true)` on them too — moot per the next point); then calls
   * `app.destroy({removeView:true}, {children:true, texture:true})`, which recursively destroys
   * every remaining child and its textures and removes the `<canvas>` element from the DOM.
   * **SINGLE-USE — a second call THROWS, does not no-op:** Pixi's `Application.destroy` nulls
   * `this.stage`/`this.renderer` after destroying them (verified against the vendored
   * `Application.destroy` source, which also documents this outright: "After calling destroy, the
   * application instance should no longer be used… further operations will throw errors."), so a
   * second `destroy()` call on this backend hits `this.stage.destroy(...)` on `null` and throws
   * a `TypeError`. `MockBackend.destroy()` diverges here: it is trivially idempotent (`this.destroyed
   * = true` again, no error) and does NOT clear `this.tick`/`this.tokens`/other recorded state, so
   * a stale `runTicker()` call after a mock `destroy()` still fires — the opposite of the real
   * backend's crash-on-reuse contract. No current call site destroys twice
   * (`RenderEngine.destroy()`'s own doc already states "call once… not reusable afterward", but
   * that contract has no code-level guard at this layer) — a live gap, not a live bug.
   * @example
   * ```ts
   * import { PixiBackend } from "@shadowcat/render";
   *
   * declare const backend: PixiBackend;
   * backend.destroy();
   * ```
   */
  destroy(): void {
    this.loadSeq++; // invalidate any in-flight background load post-destroy
    // Destroy the blend RenderTextures explicitly first: they are NOT shared/cached (unlike
    // Assets.load results), so the stage-destroy cascade below must not be their only owner.
    this.fogBlendFromRT?.destroy(true);
    this.fogBlendToRT?.destroy(true);
    // Release GPU resources + remove the canvas; children/textures included.
    this.app.destroy({ removeView: true }, { children: true, texture: true });
  }
}

/** Append one shape (a polyline/polygon subpath + its fill/stroke) onto a Graphics.
 * Does not clear, so multiple shapes can share one Graphics (the overlay).
 * @param g The Graphics to paint onto (not cleared by this call).
 * @param tokenSpec The shape to paint: a polyline/polygon (flat scene-coord points) with optional
 * `closed`/`fill`/`stroke`.
 * @example
 * ```
 * // module-private helper; not exported from @shadowcat/render
 * import { Graphics } from "pixi.js";
 * const g = new Graphics();
 * paintShape(g, { points: [0, 0, 10, 0, 10, 10, 0, 10], closed: true, stroke: null, fill: null });
 * ```
 */
function paintShape(g: Graphics, tokenSpec: Omit<ShapeNodeSpec, "layer">): void {
  paintRing(g, tokenSpec.points, tokenSpec.closed);
  // Compound additive rings are always closed fills (a region is always an area).
  for (const ring of tokenSpec.extraParts ?? []) paintRing(g, ring, true);
  if (tokenSpec.fill) g.fill({ color: tokenSpec.fill.color, alpha: tokenSpec.fill.alpha });
  const stroke = tokenSpec.stroke;
  const dash = stroke?.dash;
  if (stroke && dash) {
    // Pixi has no dash style: stroke each dash polyline as its own subpath of a fresh path.
    g.beginPath();
    const rings = [tokenSpec.points, ...(tokenSpec.extraParts ?? [])];
    rings.forEach((ring, i) => {
      for (const d of dashPath(ring, i > 0 || tokenSpec.closed, dash.on, dash.off)) paintRing(g, d, false);
    });
    g.stroke({ width: stroke.width, color: stroke.color });
  } else if (stroke) g.stroke({ width: stroke.width, color: stroke.color });
}

/** Trace one ring onto `g` without filling or stroking — one shape primitive per ring, so a
 * compound shape's additive rings share the caller's single fill/stroke.
 * @param g The graphics context to trace into.
 * @param p The ring's flat point list (`[x0, y0, x1, y1, ...]`); fewer than two points traces nothing.
 * @param closed Whether the ring is closed back to its first point.
 * @example
 * ```
 * // module-private helper; not exported from @shadowcat/render
 * import { Graphics } from "pixi.js";
 * const g = new Graphics();
 * paintRing(g, [0, 0, 10, 0, 10, 10], false);
 * ```
 */
function paintRing(g: Graphics, p: number[], closed: boolean): void {
  if (p.length < 4) return; // need at least two points
  g.moveTo(p[0], p[1]);
  for (let i = 2; i < p.length; i += 2) g.lineTo(p[i], p[i + 1]);
  if (closed) g.closePath();
}

/** Paint the three-state fog (unexplored darkest / explored dimmed / visible clear) onto the
 * given sheet + hole Graphics: two opaque sheets over a large world region, cut by inverse
 * masks built from the input's `explored`/`visible` polygons. Shared by the live `mask` layer
 * (`setVisibility`) and the cross-fade capture (`captureFog`) so both draw IDENTICAL fog for
 * the same input — the cross-fade blends between two genuinely equivalent renders, not a
 * lookalike approximation. `mode:"all"` paints nothing (caller handles the no-fog case).
 * @param dark The near-opaque "unexplored" sheet to paint + mask.
 * @param dim The semi-transparent "explored memory" sheet to paint + mask.
 * @param exploredHoles Inverse-mask shape accumulator cut from `dark` (explored ∪ visible).
 * @param visibleHoles Inverse-mask shape accumulator cut from `dim` (visible only).
 * @param input The visibility sample to paint; `mode:"all"` is a no-op (caller handles no-fog).
 * @example
 * ```
 * // module-private helper; not exported from @shadowcat/render
 * import { Graphics } from "pixi.js";
 * const dark = new Graphics(), dim = new Graphics(), eh = new Graphics(), vh = new Graphics();
 * paintFogSheets(dark, dim, eh, vh, { mode: "all", visible: [], explored: [], perceived: [] });
 * ```
 */
function paintFogSheets(dark: Graphics, dim: Graphics, exploredHoles: Graphics, visibleHoles: Graphics, input: VisibilityInput): void {
  if (input.mode !== "masked") return;
  const R = 1_000_000; // world units; the viewport shows only a portion, so this covers it
  dark.rect(-R, -R, 2 * R, 2 * R).fill({ color: 0x000000, alpha: 0.92 });
  dim.rect(-R, -R, 2 * R, 2 * R).fill({ color: 0x000000, alpha: 0.5 });
  for (const poly of input.explored) {
    if (poly.points.length >= 6) exploredHoles.poly(poly.points).fill({ color: 0xffffff });
  }
  for (const poly of input.visible) {
    if (poly.points.length >= 6) {
      // Visible is clear in BOTH sheets, so it is cut from explored-holes too (visible ⊆ explored).
      exploredHoles.poly(poly.points).fill({ color: 0xffffff });
      visibleHoles.poly(poly.points).fill({ color: 0xffffff });
    }
  }
  dark.setMask({ mask: exploredHoles, inverse: true });
  dim.setMask({ mask: visibleHoles, inverse: true });
}

/** Construct a PixiBackend over a canvas (async: v8 Application.init is async).
 * @param canvas The `<canvas>` element Pixi renders into.
 * @param opts Initial renderer options.
 * @returns A `PixiBackend` wrapping a fully-initialized Pixi `Application` (WebGL preferred,
 * HiDPI-aware via `devicePixelRatio` resolution + `autoDensity`, multisampled unless
 * `opts.antialias` says otherwise).
 * @example
 * ```ts
 * import { createPixiBackend } from "@shadowcat/render";
 *
 * declare const canvas: HTMLCanvasElement;
 * const backend = await createPixiBackend(canvas, { background: 0x1e1e2e });
 * ```
 */
export async function createPixiBackend(
  canvas: HTMLCanvasElement,
  opts: PixiBackendOptions,
): Promise<PixiBackend> {
  const app = new Application();
  // The canvas exposes no accessible tree (the app's own DOM carries every accessible control), yet
  // the accessibility system inserts a hidden English-only "select to enable accessibility" button
  // on touch devices. A renderer builds its systems from the extension registry during `init`, after
  // `init` has imported the browser environment extensions, and that import registers the system. The
  // environment is therefore loaded first (the import runs once, so `init`'s own load adds nothing),
  // and only then is the system unregistered, which keeps it, its button and its Tab-key activation out.
  await loadEnvironmentExtensions(false);
  extensions.remove(AccessibilitySystem);
  await app.init({
    canvas,
    antialias: opts.antialias ?? true,
    resolution: globalThis.devicePixelRatio || 1,
    autoDensity: true,
    background: opts.background,
    preference: "webgl",
    // The engine draws only when something changed and then idles. WebKit recomposites an idle
    // canvas from the live drawing buffer, which a presented frame leaves cleared unless it is
    // preserved, so without this the map and walls vanish from a WebKit capture of the canvas.
    preserveDrawingBuffer: true,
  });
  // RenderEngine's idle-skip ticker calls PixiBackend.render() itself; without removing
  // TickerPlugin's own auto-render listener (installed by `Application.init` via
  // `ticker.add(this.render, this, UPDATE_PRIORITY.LOW)` — confirmed against the vendored
  // `TickerPlugin.init` source), Pixi would additionally redraw every tick regardless of
  // idleSkip. `Ticker.remove(fn, context)` matches by the exact `(fn, context)` pair the add
  // call used (confirmed against the vendored `Ticker.remove`/`Listener.match` source).
  app.ticker.remove(app.render, app);
  return new PixiBackend(app);
}
