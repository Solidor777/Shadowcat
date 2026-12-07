import { resolveTokenActor, resolveConditions, resolveTokenBox, tokenBoxContains, resolveTokenVisual, resolveTokenFacingVision, resolveSceneSettings, resolveTokenBarAttribute, barRevealed, EMPTY_FOOTPRINTS, EMPTY_BARS, levelOf } from "@shadowcat/core";
import type { ReadableDocuments, AssetResolver, WireDocument, FactionRegistryEngine, TokenEngine, AnimatedSource, RenderVisual, VisualTransform, FootprintLookup, BarsLookup, ConditionFx, SceneEngine } from "@shadowcat/core";
import type { DisplayBackend } from "./backend";
import type { Point, TokenNodeSpec, TokenFx, ResolvedAnimatedSource, ResolvedArtVisual, ResolvedArtTransform, TokenTransform } from "./types";
import { parseColor } from "./geometry";
import { TokenAnimator, type MoveSample } from "./token-animator";
import type { EasingMode, TokenTweenConfig } from "./easing";
import { sceneScopedDocs } from "./scene-scope";
import { defaultTokenTextureKey } from "./default-token-art";

/** The default creature-sense lookup for `TokenView` constructors that take none: no token is
 * ever perceived-only, so every spec's `perceived` flag resolves `false`. A shared frozen-at-
 * birth empty set — never mutated, so one instance serves every defaulting view. */
const NO_PERCEIVED: ReadonlySet<string> = new Set();

/** The empty selection a `TokenView` constructed without a `selectedTokens` source reads —
 * module-level so the default getter shares one frozen instance. */
const EMPTY_TOKEN_SELECTION: ReadonlySet<string> = new Set();

/** How far the facing wedge reaches from the token's center, in grid cells — a display length
 * only; the server's sight range, not this, decides what the token sees. */
const WEDGE_LENGTH_CELLS = 3;

/** Blend strength a condition registry's `tint`/`highlight` fx applies at: the registry authors
 * a color, not a strength (`ConditionFx` carries no strength field), and full strength would
 * replace the art outright, so condition fx land at an even half. */
const CONDITION_FX_STRENGTH = 0.5;

/** The selection signifier's brighten-toward color — the accent the overlay ring drew with,
 * preserved — applied at a deliberately partial strength so the art stays readable under it. */
const SELECTION_HIGHLIGHT_COLOR = 0xffd400;
/** See `SELECTION_HIGHLIGHT_COLOR`. */
const SELECTION_HIGHLIGHT_STRENGTH = 0.4;

/** The marker tint of a token revealed only through a creature sense: a cool cyan, distinct from
 * the selection highlight's gold, so a player reads the token as sensed rather than seen. */
const PERCEIVED_FX_COLOR = 0x4fc3ff;
/** See `PERCEIVED_FX_COLOR`; partial so the art stays readable under the tint. */
const PERCEIVED_FX_STRENGTH = 0.35;

/** The GM's ghost-other-levels rendering: desaturated + faded, so a token on another floor
 * reads as context rather than as an actionable piece on the currently-viewed one. */
const GHOST_FX: TokenFx[] = [{ kind: "desaturate" }, { kind: "alpha", strength: 0.3 }];

/** The built-in silhouette a token draws when it carries no visual at all: a neutral grey disc
 * with a darker ring, frame-only (no art, so no asset is fetched). A token whose identity the
 * server withholds from this recipient (secret-identity mode strips `visual` and the actor link)
 * arrives with no visual; drawing nothing would make its absence from the canvas, beside a
 * still-delivered position, an identity tell of its own. The art is a client constant, so it
 * discloses nothing server-side. The default image (`defaultArt`) is added at projection time,
 * because its colour follows the theme. A token with no picture of its own draws this same
 * silhouette: a different look would tell players which tokens hide their identity. */
const GENERIC_HIDDEN_TOKEN_VISUAL = {
  kind: "generated",
  crop: "circle",
  background: { color: 0x6b6b6b },
  border: { color: 0x2b2b2b, width: 0.06 },
} as const satisfies TokenNodeSpec["visual"];

/** The ring colour of the "mine" ring when the viewer has no user colour set: the selection
 * accent, so an owned token is still marked. */
const FALLBACK_OWNER_RING_COLOR = SELECTION_HIGHLIGHT_COLOR;

/** Where a `TokenView` reads the viewer's "mine" ring from. Everything here is host state; the
 * view only draws it. */
export interface TokenOwnerRingHost {
  /** Whether this viewer owns `doc` and is not the GM (the GM owns everything, so the ring
   * would mark every token). */
  owns: (doc: WireDocument) => boolean;
  /** The viewer's user colour packed `0xRRGGBB`, or `null` when none is set. */
  color: () => number | null;
}

/** The host a `TokenView` constructed without one reads: no token is ever the viewer's own. */
const NO_OWNER_RING_HOST: TokenOwnerRingHost = { owns: () => false, color: () => null };

/** Parse a condition-fx css color to packed `0xRRGGBB`, failing closed to `null` on anything
 * that isn't exactly `#rrggbb` — ingress (`Condition::validate`) enforces that shape, and a
 * hand-crafted/stale doc must resolve to "no effect", never to a default that grants one
 * (`parseColor` alone would silently read a malformed string as black).
 * @param css The authored css color string.
 * @returns The packed color, or `null` when `css` is not a `#rrggbb` string.
 * @example
 * ```
 * // module-private helper; not exported from @shadowcat/render
 * parseFxColor("#ff8800"); // 0xff8800
 * ```
 */
function parseFxColor(css: string): number | null {
  return /^#[0-9a-fA-F]{6}$/.test(css) ? parseColor(css) : null;
}

/** Fold one condition's registry-authored `ConditionFx` into `TokenFx` entries (tint, then
 * desaturate, then highlight — a fixed per-condition order so the composed matrix is
 * deterministic), skipping malformed colors fail-closed. Applied at `CONDITION_FX_STRENGTH`.
 * @param cf The condition's authored fx payload.
 * @returns The folded entries, in application order.
 * @example
 * ```
 * // module-private helper; not exported from @shadowcat/render
 * conditionFxEntries({ desaturate: true });
 * ```
 */
function conditionFxEntries(cf: ConditionFx): TokenFx[] {
  const out: TokenFx[] = [];
  const tint = cf.tint ? parseFxColor(cf.tint) : null;
  if (tint !== null) out.push({ kind: "tint", color: tint, strength: CONDITION_FX_STRENGTH });
  if (cf.desaturate) out.push({ kind: "desaturate" });
  const highlight = cf.highlight ? parseFxColor(cf.highlight) : null;
  if (highlight !== null) out.push({ kind: "highlight", color: highlight, strength: CONDITION_FX_STRENGTH });
  return out;
}

/** Where a `TokenView` reads token nameplates and bars from. Everything here is host state: the
 * server's resolved `"bars"` channel, the per-device budget flag, and the localized fallback
 * label. The view decides nothing about who may see a value. */
export interface TokenBarsHost {
  /** The server's current resolved nameplates and bars, read fresh per `toSpec`. */
  lookup: () => BarsLookup;
  /** Live `PerformanceSettings.nameplatesAndBars`; `false` drops every nameplate and bar. */
  enabled: () => boolean;
  /** The label drawn for a delivered nameplate that names nothing (a secret identity). */
  fallbackLabel: () => string;
}

/** The host a `TokenView` constructed without one reads: nothing delivered, nothing drawn. */
const NO_BARS_HOST: TokenBarsHost = { lookup: () => EMPTY_BARS, enabled: () => true, fallbackLabel: () => "" };

/** A bar's fill fraction: `current / max` clamped to `[0,1]`; a non-positive `max` has nothing
 * to fill against and reads as empty.
 * @param current The server-evaluated filled amount.
 * @param max The server-evaluated full amount.
 * @returns The fill fraction in `[0,1]`.
 * @example
 * ```
 * // module-private helper; not exported from @shadowcat/render
 * barFraction(5, 10); // 0.5
 * ```
 */
function barFraction(current: number, max: number): number {
  return max > 0 ? Math.min(1, Math.max(0, current / max)) : 0;
}

/** Renders `doc_type:"token"` docs as backend token nodes, tweening transforms via a
 * TokenAnimator. The visual (size + image) applies immediately; the transform tweens. */
export class TokenView {
  /** Drives every tracked token's tween/sample-playback transform. Constructed in the
   * constructor body (not a field initializer) so it can take the `reducedMotion` getter as a
   * constructor parameter — see the constructor. */
  private readonly animator: TokenAnimator;
  /** Last resolved `TokenNodeSpec` per token id, from `toSpec` — the visual/size/border/badges
   * `push` applies immediately, distinct from the tweened transform `animator` owns. */
  private readonly specs = new Map<string, TokenNodeSpec>();
  /** Tracks tokens that were hidden on the previous push call, to detect visible↔hidden
   * transitions and call removeToken only once per gap entry (not every tick). */
  private readonly wasHidden = new Set<string>();
  /** Token ids currently showing the selection highlight because of `flashHighlight`, not
   * because they are selected. Each id leaves the set when its timer fires. */
  private readonly flashed = new Set<string>();
  /** A locally-dragged token id snaps to its target each reconcile (no tween lag);
   * remote tokens still tween. Set by the move tool via the engine. */
  private dragging: string | null = null;
  /** The token id under the pointer, or `null` — reveals `"hover"`-mode nameplates and bars.
   * Set only through `setHovered`. */
  private hovered: string | null = null;
  /** Colour the default token image is drawn in, packed `0xRRGGBB` — the theme's muted text
   * colour once the host supplies it (`setDefaultArtColor`). Starts at the silhouette's own
   * ring colour so the image reads on the grey disc before a theme arrives. */
  private defaultArtColor: number = GENERIC_HIDDEN_TOKEN_VISUAL.border.color;

  // Animation config fields; kept in sync with the animator via pushAnimConfig().
  /** Active grid's per-step world distance (`Grid.worldUnitsPerCell`) — see `setWorldUnitsPerCell`. */
  private worldUnitsPerCell = 100;
  /** Tween speed, in grid cells per second — see `setAnimationConfig`. */
  private animSpeed = 6;
  /** Easing curve applied to polyline tweens — see `setAnimationConfig`. */
  private animEasing: EasingMode = "easeInOut";

  /** Constructs a view bound to `store`/`assets`/`backend`; call `reconcile()` once to populate it.
   * @param store The document store to read `token` docs (and their linked actor/faction/
   * condition-registry docs) from.
   * @param assets Resolves asset ids embedded in a token's visual to serve URLs.
   * @param backend The display backend to push resolved token nodes to.
   * @param viewedSceneId Resolves the currently-viewed scene id; `reconcile()` scopes its query to
   * this scene (falls back to unscoped — every token in the store — when it resolves to `null`).
   * Defaults to always-`null` (legacy/test callers that never pass one).
   * @param viewedLevel Resolves the currently-viewed level id; `reconcile()` additionally scopes
   * its query to this level via `levelOf` over each token's own point `elevation` (see
   * `sceneScopedDocs`). Defaults to always-`null` (every level — the degenerate pre-levels case).
   * @param footprints Resolves the server's current footprint lookup, read fresh per `toSpec` so a
   * newly-arrived frame is picked up on the next reconcile. Defaults to `EMPTY_FOOTPRINTS`, under
   * which every token draws at its document's own authored `w`/`h`.
   * @param perceived Resolves the engine's current creature-sense id set (`VisibilityInput.perceived`),
   * read fresh per `toSpec` so a perceived add/remove is picked up on the next reconcile. Defaults
   * to an always-empty set (`NO_PERCEIVED`), under which no token is raised above the fog.
   * @param selectedTokens Resolves the currently-selected token ids (client-local UI state), read
   * fresh per `toSpec`; a selected token's spec gains the selection highlight fx. Defaults to an
   * empty selection (legacy/test callers that never pass one). Selection changes carry no store
   * commit, so the host re-drives a reconcile on change (`RenderEngine.reapplyTokenSelection`).
   * @param ghostOtherLevels Resolves the GM-only ghost-other-levels toggle (host-gated: `ToolRail`/
   * `Stage` decide WHO may flip it, this view only renders the effect), read fresh per `reconcile`.
   * `false` (default) preserves today's behavior — `reconcile` scopes strictly to `viewedLevel`,
   * a token on another level is absent entirely. `true` additionally includes every OTHER-level
   * token on the viewed scene (`reconcile` queries `sceneScopedDocs` without the level filter),
   * applying `GHOST_FX` (desaturate + faded alpha) to any whose own resolved level (via `levelOf`
   * over the scene's declared `levels` and the token's point `elevation`) differs from
   * `viewedLevel()`.
   * @param tokenFx Resolves the live `PerformanceSettings.tokenFx` flag; `false` drops every
   * condition-driven fx entry in `toSpec`, keeping only the selection highlight. Defaults to
   * always-`true`.
   * @param reducedMotion Resolves the live `PerformanceSettings.reducedMotion` flag, forwarded
   * to the internal `TokenAnimator`. Defaults to always-`false`.
   * @param facingWedgeVisible Decides, per token doc, whether THIS viewer may see the token's
   * facing wedge (the host passes owner-or-GM). Defaults to always-`false`, so a view built
   * without one never draws a wedge and never reveals another creature's facing.
   * @param barsHost Where nameplates and bars are read from (see `TokenBarsHost`). Defaults to a
   * host that delivers nothing, under which no token draws a nameplate or bar.
   * @param ownerRing Where the viewer's "mine" ring is read from (see `TokenOwnerRingHost`).
   * Defaults to a host that owns nothing, under which no token draws the ring.
   * @example
   * ```ts
   * import { TokenView, MockBackend } from "@shadowcat/render";
   * import { AssetResolver, type ReadableDocuments } from "@shadowcat/core";
   *
   * declare const store: ReadableDocuments;
   * const view = new TokenView(store, new AssetResolver(), new MockBackend());
   * ```
   */
  constructor(
    private readonly store: ReadableDocuments,
    private readonly assets: AssetResolver,
    private readonly backend: DisplayBackend,
    private readonly viewedSceneId: () => string | null = () => null,
    private readonly viewedLevel: () => string | null = () => null,
    private readonly footprints: () => FootprintLookup = () => EMPTY_FOOTPRINTS,
    private readonly perceived: () => ReadonlySet<string> = () => NO_PERCEIVED,
    private readonly selectedTokens: () => ReadonlySet<string> = () => EMPTY_TOKEN_SELECTION,
    private readonly ghostOtherLevels: () => boolean = () => false,
    private readonly tokenFx: () => boolean = () => true,
    reducedMotion: () => boolean = () => false,
    private readonly facingWedgeVisible: (doc: WireDocument) => boolean = () => false,
    private readonly barsHost: TokenBarsHost = NO_BARS_HOST,
    private readonly ownerRing: TokenOwnerRingHost = NO_OWNER_RING_HOST,
  ) {
    this.animator = new TokenAnimator(reducedMotion);
  }

  /** Mark `id` as the locally-dragged token (its sprite snaps to the authoritative transform each
   * reconcile, no tween lag) or clear the latch with `null`.
   * @param id The token id being dragged, or `null` to clear.
   * @example
   * ```ts
   * import { TokenView, MockBackend } from "@shadowcat/render";
   * import { AssetResolver, type ReadableDocuments } from "@shadowcat/core";
   *
   * declare const store: ReadableDocuments;
   * const view = new TokenView(store, new AssetResolver(), new MockBackend());
   * view.setDragging("token-1");
   * view.setDragging(null);
   * ```
   */
  setDragging(id: string | null): void {
    this.dragging = id;
  }

  /** Set the colour the default token image draws in and re-project every tracked token, so a
   * theme swap recolours the image without a store commit.
   * @param color The colour, packed `0xRRGGBB`.
   * @example
   * ```ts
   * import { TokenView, MockBackend } from "@shadowcat/render";
   * import { AssetResolver, type ReadableDocuments } from "@shadowcat/core";
   *
   * declare const store: ReadableDocuments;
   * const view = new TokenView(store, new AssetResolver(), new MockBackend());
   * view.setDefaultArtColor(0x9a9a9a);
   * ```
   */
  setDefaultArtColor(color: number): void {
    if (color === this.defaultArtColor) return;
    this.defaultArtColor = color;
    this.reproject([...this.specs.keys()]);
  }

  /** Set the token under the pointer and re-project the token the pointer left and the one it
   * entered, so a `"hover"`-mode nameplate or bar appears and disappears with the pointer. No
   * store commit carries a hover change, so this is the whole update path.
   * @param id The hovered token id, or `null` when no token is under the pointer.
   * @example
   * ```ts
   * import { TokenView, MockBackend } from "@shadowcat/render";
   * import { AssetResolver, type ReadableDocuments } from "@shadowcat/core";
   *
   * declare const store: ReadableDocuments;
   * const view = new TokenView(store, new AssetResolver(), new MockBackend());
   * view.setHovered("token-1");
   * view.setHovered(null);
   * ```
   */
  setHovered(id: string | null): void {
    if (id === this.hovered) return;
    const left = this.hovered;
    this.hovered = id;
    this.reproject([left, id]);
  }

  /** The id of the topmost tracked token whose drawn footprint contains `p`, or `null`. "Topmost"
   * is the last match in spec insertion order, the order the backend appends token nodes in. The
   * containment test is `tokenBoxContains`, the predicate the select tool picks with.
   * @param p The scene-coordinate point to test.
   * @returns The topmost token id under `p`, or `null`.
   * @example
   * ```ts
   * import { TokenView, MockBackend } from "@shadowcat/render";
   * import { AssetResolver, type ReadableDocuments } from "@shadowcat/core";
   *
   * declare const store: ReadableDocuments;
   * const view = new TokenView(store, new AssetResolver(), new MockBackend());
   * view.tokenAt({ x: 10, y: 10 }); // null until reconcile() projects a token there
   * ```
   */
  tokenAt(p: Point): string | null {
    let hit: string | null = null;
    for (const [id, spec] of this.specs) {
      if (tokenBoxContains(spec, p)) hit = id;
    }
    return hit;
  }

  /** Re-project the named tracked tokens from the store and push them, the update path for state
   * that changes without a store commit (the hovered token).
   * @param ids The token ids to re-project; `null` entries and untracked ids are skipped.
   * @example
   * ```
   * // private method; not part of the public API
   * this.reproject(["token-1", null]);
   * ```
   */
  private reproject(ids: ReadonlyArray<string | null>): void {
    for (const id of ids) {
      if (id === null || !this.specs.has(id)) continue;
      const doc = this.store.get(id);
      const spec = doc ? this.toSpec(doc) : null;
      if (!spec) continue;
      this.specs.set(id, spec);
      this.push(id);
    }
  }

  /** The badge chips the last `toSpec` projection produced for `id` (condition glyphs, then the
   * elevation chip), or `null` when no spec is tracked for it. Read-only observability seam for
   * the stage's debug surface and tests — the live spec contents, not a recompute.
   * @param id The token document id to read badges for.
   * @returns The current badge chip texts, or `null` when the token is untracked.
   * @example
   * ```ts
   * import { TokenView, MockBackend } from "@shadowcat/render";
   * import { AssetResolver, type ReadableDocuments } from "@shadowcat/core";
   *
   * declare const store: ReadableDocuments;
   * const view = new TokenView(store, new AssetResolver(), new MockBackend());
   * view.badgesForTest("token-1"); // null until reconcile() projects the token
   * ```
   */
  badgesForTest(id: string): string[] | null {
    const badges = this.specs.get(id)?.badges;
    return badges ? [...badges] : null;
  }

  /** The last resolved `TokenNodeSpec` for `id`, or `undefined` when the token is absent
   * from the viewed scene or `toSpec` failed closed on it. Overlay features anchored to a
   * token (e.g. `RenderEngine.addEmote`) read this so an id the viewer cannot render gets
   * no overlay either.
   * @param id The token document id.
   * @returns The resolved spec, or `undefined` for an unknown/unrenderable token.
   * @example
   * ```ts
   * import { TokenView, MockBackend } from "@shadowcat/render";
   * import { AssetResolver, type ReadableDocuments } from "@shadowcat/core";
   *
   * declare const store: ReadableDocuments;
   * const view = new TokenView(store, new AssetResolver(), new MockBackend());
   * view.specOf("token-1");
   * ```
   */
  specOf(id: string): TokenNodeSpec | undefined {
    return this.specs.get(id);
  }

  /** The token's CURRENT rendered (tweened) transform, or `undefined` when untracked — the
   * live position mid-tween, unlike `specOf`'s doc-projected target. `VfxView`'s emitter
   * reconcile reads this every tick so an effect anchored to a moving token tracks the SAME
   * interpolation the token's own sprite renders, never a second one.
   * @param id The token document id.
   * @returns The current `{x,y,rotation}`, or `undefined` when `id` is untracked.
   * @example
   * ```ts
   * import { TokenView, MockBackend } from "@shadowcat/render";
   * import { AssetResolver, type ReadableDocuments } from "@shadowcat/core";
   *
   * declare const store: ReadableDocuments;
   * const view = new TokenView(store, new AssetResolver(), new MockBackend());
   * view.transformOf("token-1"); // undefined until reconcile() projects the token
   * ```
   */
  transformOf(id: string): TokenTransform | undefined {
    return this.animator.get(id);
  }

  /** Show the selection highlight on token `id` for `durationMs` without touching the selection
   * set: the id joins `flashed`, the view re-projects, and a timer removes it and re-projects
   * again. Calling it again for the same id restarts nothing; the first timer ends the flash.
   * @param id The token document id.
   * @param durationMs How long the highlight stays, in milliseconds.
   * @example
   * ```ts
   * import { TokenView, MockBackend } from "@shadowcat/render";
   * import { AssetResolver, type ReadableDocuments } from "@shadowcat/core";
   *
   * declare const store: ReadableDocuments;
   * const view = new TokenView(store, new AssetResolver(), new MockBackend());
   * view.flashHighlight("token-1", 1500);
   * ```
   */
  flashHighlight(id: string, durationMs: number): void {
    if (this.flashed.has(id)) return;
    this.flashed.add(id);
    this.reconcile();
    setTimeout(() => {
      this.flashed.delete(id);
      this.reconcile();
    }, durationMs);
  }

  /** Whether any currently-tracked token's resolved visual is tick-driven (an `"animated"` art
   * kind, top-level or nested inside a `"generated"` frame). Read by `RenderEngine`'s ticker
   * alongside the dirty flag: `tickTokenAnimations` advances an animated sprite's own frame
   * index every tick unconditionally (it is excluded from `wrapDirtyTracking`'s dirty set — see
   * that module's doc — because it fires whether or not anything is actually animated), so this
   * is the real "is a redraw needed for animation" signal idle-skip consults.
   * @returns Whether at least one tracked token has an animated visual.
   * @example
   * ```ts
   * import { TokenView, MockBackend } from "@shadowcat/render";
   * import { AssetResolver, type ReadableDocuments } from "@shadowcat/core";
   *
   * declare const store: ReadableDocuments;
   * const view = new TokenView(store, new AssetResolver(), new MockBackend());
   * view.hasAnimatedVisual(); // false
   * ```
   */
  hasAnimatedVisual(): boolean {
    for (const spec of this.specs.values()) {
      if (spec.visual.kind === "animated") return true;
      if (spec.visual.kind === "generated" && spec.visual.art?.kind === "animated") return true;
    }
    return false;
  }

  /** Update the per-step world distance used to compute tween durations — the world distance
   * between adjacent cell centres (`Grid.worldUnitsPerCell`), NOT the grid's indexing scale
   * (`GridSpec.size`), which diverges from it by `sqrt(3)` on hex. Affects only FUTURE tweens
   * (`TokenAnimator.setConfig` does not retarget an animation already in progress).
   * @param units The active grid's world distance between adjacent cell centres.
   * @example
   * ```ts
   * import { TokenView, MockBackend } from "@shadowcat/render";
   * import { AssetResolver, type ReadableDocuments } from "@shadowcat/core";
   *
   * declare const store: ReadableDocuments;
   * const view = new TokenView(store, new AssetResolver(), new MockBackend());
   * view.setWorldUnitsPerCell(100);
   * ```
   */
  setWorldUnitsPerCell(units: number): void {
    this.worldUnitsPerCell = units;
    this.pushAnimConfig();
  }

  /** Update the speed + easing used to compute tween durations. Affects only FUTURE tweens, same
   * as `setWorldUnitsPerCell`.
   * @param cfg The new tween speed/easing.
   * @example
   * ```ts
   * import { TokenView, MockBackend } from "@shadowcat/render";
   * import { AssetResolver, type ReadableDocuments } from "@shadowcat/core";
   *
   * declare const store: ReadableDocuments;
   * const view = new TokenView(store, new AssetResolver(), new MockBackend());
   * view.setAnimationConfig({ speedCellsPerSec: 6, easing: "easeInOut" });
   * ```
   */
  setAnimationConfig(cfg: TokenTweenConfig): void {
    this.animSpeed = cfg.speedCellsPerSec;
    this.animEasing = cfg.easing;
    this.pushAnimConfig();
  }

  /** Merge the stored speed/easing/worldUnitsPerCell into a single AnimationConfig and forward it
   * to the animator. Coupling: both setWorldUnitsPerCell and setAnimationConfig must call this so
   * the animator's config is always the product of the latest values of all three fields.
   * @example
   * ```
   * // private method; not part of the public API
   * this.pushAnimConfig();
   * ```
   */
  private pushAnimConfig(): void {
    this.animator.setConfig({ speedCellsPerSec: this.animSpeed, easing: this.animEasing, worldUnitsPerCell: this.worldUnitsPerCell });
  }

  /** Has no production caller today (`WorldSession` drives route playback exclusively through
   * `SceneInteraction.animateSamples`, per `commitRoute`'s own "Animation is
   * broadcast-driven via onMoveStream ... no local animation from the moveRequest resolve value"
   * comment); exercised only by tests and this passthrough's own caller (`RenderEngine`'s
   * `SceneToolHost` seam). The mechanism below is the contract it honors if called.
   *
   * Drive a smooth local walk along a route's scene-coord waypoints (forwards to
   * `TokenAnimator.animateAlongPath`, which targets — not permanently holds — `rotation`; see its
   * own doc for the exact easing behavior). A later authoritative commit catches up via
   * reconcile()'s setTarget, which the animator recognizes as expected progress.
   * @param id The token id to animate.
   * @param path The route's scene-coord waypoints, in order.
   * @example
   * ```ts
   * import { TokenView, MockBackend } from "@shadowcat/render";
   * import { AssetResolver, type ReadableDocuments } from "@shadowcat/core";
   *
   * declare const store: ReadableDocuments;
   * const view = new TokenView(store, new AssetResolver(), new MockBackend());
   * view.animateAlongPath("token-1", [[0, 0], [100, 0]]);
   * ```
   */
  animateAlongPath(id: string, path: [number, number][]): void {
    const rotation = this.specs.get(id)?.rotation ?? 0;
    this.animator.animateAlongPath(id, path, rotation);
    this.push(id);
  }

  /** Drive server-broadcast sample-based playback. Interpolates position between adjacent samples
   * by tMs; hides the token across occlusion gaps (server-clipped visibility spans). Catch-up: if
   * `serverNow()` is ahead of `startServerMs`, playback begins from the matching elapsed offset.
   * @param id The token id to animate.
   * @param samples The (already server-clipped) position samples to play back.
   * @param durationMs Total playback duration in ms.
   * @param startServerMs The server clock time (ms) at which this playback begins.
   * @param serverNow Optional injected server clock, used once at call time as
   * `Math.max(0, serverNow() - startServerMs)` to compute the initial catch-up offset; when
   * absent, elapsed starts at `0` (no catch-up assumed — NOT a `Date.now` fallback).
   * @example
   * ```ts
   * import { TokenView, MockBackend } from "@shadowcat/render";
   * import { AssetResolver, type ReadableDocuments } from "@shadowcat/core";
   *
   * declare const store: ReadableDocuments;
   * const view = new TokenView(store, new AssetResolver(), new MockBackend());
   * view.animateSamples("token-1", [{ tMs: 0, pos: [0, 0] }, { tMs: 500, pos: [1, 1] }], 500, Date.now());
   * ```
   */
  animateSamples(
    id: string,
    samples: MoveSample[],
    durationMs: number,
    startServerMs: number,
    serverNow?: () => number,
  ): void {
    this.animator.animateSamples(id, samples, durationMs, startServerMs, serverNow);
    this.push(id);
  }

  /** Diff the store's `token` docs (scoped to `viewedSceneId`) against the ids currently tracked in
   * `specs`: every current doc gets a fresh spec + an immediate `push` (so a new/dragged token
   * snaps to its authoritative transform this call, not next tick), and every tracked id no longer
   * present is fully torn down (`animator.remove` + `wasHidden` cleared + `backend.removeToken`). A
   * doc whose `toSpec` resolves to `null` (e.g. an unresolvable visual) is treated as absent — it
   * is never added to `seen`, so it is torn down on this same pass if it was tracked.
   * @example
   * ```ts
   * import { TokenView, MockBackend } from "@shadowcat/render";
   * import { AssetResolver, type ReadableDocuments } from "@shadowcat/core";
   *
   * declare const store: ReadableDocuments;
   * const view = new TokenView(store, new AssetResolver(), new MockBackend());
   * view.reconcile();
   * ```
   */
  reconcile(): void {
    const seen = new Set<string>();
    // Ghosting on: scope to the whole scene (no level filter) so other-level tokens still
    // render, ghosted; `toSpec` applies `GHOST_FX` per-token via `resolvedLevelOf`. Ghosting
    // off: today's behavior, strictly scoped to the viewed level.
    const docs = this.ghostOtherLevels()
      ? sceneScopedDocs(this.store, "token", this.viewedSceneId)
      : sceneScopedDocs(this.store, "token", this.viewedSceneId, this.viewedLevel);
    for (const doc of docs) {
      const spec = this.toSpec(doc);
      if (!spec) continue;
      seen.add(doc.id);
      this.specs.set(doc.id, spec);
      // Dragging the local token: drop its tween state so setTarget re-snaps it to
      // the authoritative position immediately (a brand-new id always snaps).
      if (doc.id === this.dragging) this.animator.remove(doc.id);
      this.animator.setTarget(doc.id, { x: spec.x, y: spec.y, rotation: spec.rotation });
      this.push(doc.id); // immediate: new/dragged tokens snapped, visual current
    }
    for (const id of [...this.specs.keys()]) {
      if (seen.has(id)) continue;
      this.specs.delete(id);
      this.animator.remove(id);
      this.wasHidden.delete(id);
      this.backend.removeToken(id);
    }
  }

  /** Advance both independent per-frame facilities: `animator.tick` (transform tweens — polyline
   * walks and sample playback) pushes each changed id's latest transform to the backend, and
   * `backend.tickTokenAnimations` (frame-index playback for a token's animated payload — a
   * `kind:"animated"` visual, or a generated visual's animated `art`; see `computeAnimatedFrame`)
   * advances independently of any transform
   * tween, so an animated-sprite token still cycles frames while stationary.
   * @param dtMs Elapsed render-frame time in ms since the last tick.
   * @example
   * ```ts
   * import { TokenView, MockBackend } from "@shadowcat/render";
   * import { AssetResolver, type ReadableDocuments } from "@shadowcat/core";
   *
   * declare const store: ReadableDocuments;
   * const view = new TokenView(store, new AssetResolver(), new MockBackend());
   * view.tick(16);
   * ```
   */
  tick(dtMs: number): void {
    for (const id of this.animator.tick(dtMs)) this.push(id);
    this.backend.tickTokenAnimations(dtMs);
  }

  /** Push a token to the backend with its latest visual + current (tweened) transform.
   * INVARIANT: removeToken is called exactly once per visible→hidden transition (gap entry),
   * not every tick. setToken is called on every visible tick. wasHidden tracks the prior-call
   * state to detect transitions without querying backend state.
   * Coupling: reconcile respects isHidden through this path; wasHidden is cleared on token
   * removal so a re-created token starts from a clean visible state.
   * @param id The token id to push.
   * @example
   * ```
   * // private method; not part of the public API
   * this.push("token-1");
   * ```
   */
  private push(id: string): void {
    const spec = this.specs.get(id);
    const t = this.animator.get(id);
    if (!spec) return;
    const hidden = this.animator.isHidden(id);
    if (hidden) {
      if (!this.wasHidden.has(id)) {
        // Transition: visible → hidden. Remove from backend once at gap entry.
        this.backend.removeToken(id);
        this.wasHidden.add(id);
      }
      return;
    }
    // Visible: clear wasHidden (handles gap-exit transition implicitly) and update backend.
    this.wasHidden.delete(id);
    if (t) this.backend.setToken(id, { ...spec, x: t.x, y: t.y, rotation: t.rotation });
  }

  /** Resolve `doc`'s own level id on its parent scene: prefers the server-resolved
   * `FootprintLookup.level(tokenId)` (the `"footprints"` channel's authoritative resolution)
   * when the lookup has an
   * entry for this token, falling back to a local re-derivation (mirrors `sceneScopedDocs`'s
   * point-elevation branch exactly — the same `levelOf` call over the same `SceneEngine.levels`
   * read) only when it does not. Both agree today (same `levelOf` predicate over the same
   * inputs), but the server value is authoritative should the two ever diverge — e.g. a future
   * redaction of a token's own `elevation`, which would leave the local derivation reading a
   * value the recipient should not see while the server-resolved level stays correct. Used only
   * by `toSpec`'s ghost-other-levels fx decision; `reconcile`'s own level scoping goes through
   * `sceneScopedDocs` directly, never this helper — two callers reading the SAME shared
   * predicate, not a fork.
   * @param doc The token document to resolve a level for.
   * @returns The resolved level id, or `null`.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const doc: WireDocument;
   * this.resolvedLevelOf(doc);
   * ```
   */
  private resolvedLevelOf(doc: WireDocument): string | null {
    const serverLevel = this.footprints().level(doc.id);
    if (serverLevel !== null) return serverLevel;
    const sceneDoc = this.store.query("scene").find((s) => s.id === doc.parent_id);
    const levels = (sceneDoc?.engine as SceneEngine | undefined)?.levels ?? [];
    if (levels.length === 0) return null;
    const elevation = (doc.engine as TokenEngine | undefined)?.elevation ?? 0;
    return levelOf(levels, elevation)?.id ?? null;
  }

  /** Resolve the facing wedge for `doc`: present only when the host says this viewer may see
   * the token's facing (`facingWedgeVisible`), the token's scene has the resolved `facingVision`
   * switch on, and the token's effective `FacingVision` (`resolveTokenFacingVision`, the one
   * precedence decision) is set and narrower than a full circle. Lengths convert from cells
   * through `worldUnitsPerCell`, the view's one cell-size source.
   * @param doc The `token` document.
   * @returns The wedge spec, or `undefined` for none.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const doc: WireDocument;
   * this.facingWedge(doc);
   * ```
   */
  private facingWedge(doc: WireDocument): TokenNodeSpec["facing"] {
    if (!this.facingWedgeVisible(doc)) return undefined;
    const sceneDoc = this.store.query("scene").find((s) => s.id === doc.parent_id);
    if (!resolveSceneSettings(sceneDoc, this.store).facingVision) return undefined;
    const fv = resolveTokenFacingVision(doc, this.store);
    if (!fv || fv.arc >= 360) return undefined;
    return { arc: fv.arc, near: fv.near * this.worldUnitsPerCell, radius: WEDGE_LENGTH_CELLS * this.worldUnitsPerCell };
  }

  /** Resolve an actor/token-declared `AnimatedSource` (raw asset ids) into a `ResolvedAnimatedSource`
   * (already-URL'd) via `this.assets`, mirroring the `visual.kind === "image"` branch's
   * `assets.url(...)` call in `toSpec` — the backend never resolves asset ids itself.
   * @param source The animated-visual source (a frame-URL list, or a sprite sheet), pre-resolution.
   * @returns The same shape with every asset id replaced by its resolved serve URL.
   * @example
   * ```
   * // private method; not part of the public API
   * this.resolveSource({ type: "frames", frames: ["00000000-0000-0000-0000-000000000001"] });
   * ```
   */
  private resolveSource(source: AnimatedSource): ResolvedAnimatedSource {
    return source.type === "frames"
      ? { type: "frames", urls: source.frames.map((id) => this.assets.url(id)) }
      // `count` is required-nullable on the generated `AnimatedSource` (`number | null`);
      // `ResolvedAnimatedSource.count` is optional (`number | undefined`) — coalesce null to
      // undefined rather than assuming presence implies non-null.
      : { type: "sheet", url: this.assets.url(source.asset), rows: source.rows, cols: source.cols, count: source.count ?? undefined };
  }

  /** Resolve an image/animated `RenderVisual` arm (raw asset ids) into its `ResolvedArtVisual`
   * (already-URL'd) — the shared tail of `toSpec`'s top-level and generated-`art` resolution, so
   * both paths apply the SAME `assets.url(...)` resolution and never diverge.
   * @param art The resolved image/animated visual arm, pre-URL-resolution.
   * @returns The same visual with every asset id replaced by its resolved serve URL.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const art: Extract<RenderVisual, { kind: "image" | "animated" }>;
   * this.resolveArtVisual(art);
   * ```
   */
  private resolveArtVisual(art: Extract<RenderVisual, { /** Narrows `RenderVisual` to its drawable (non-`"generated"`) union members. */ kind: "image" | "animated" }>): ResolvedArtVisual {
    // The key is omitted (not set to `undefined`) for an untransformed visual, so its spec has
    // no `transform` key and equals a spec built from an art visual that carries none.
    const transform = art.transform ? { transform: this.resolveTransform(art.transform) } : {};
    return art.kind === "image"
      ? { kind: "image", url: this.assets.url(art.asset), ...transform }
      : { kind: "animated", source: this.resolveSource(art.source), fps: art.fps, loop: art.loop, ...transform };
  }

  /** Resolve an authored `VisualTransform` into the backend's `ResolvedArtTransform`: the tint is
   * packed to `0xRRGGBB` via `parseColor` like every other color this module resolves, so the
   * backend never parses colors.
   * @param transform The authored anchor/scale/tint, already validated by `resolveTokenVisual`.
   * @returns The same framing with the tint packed (absent when the author set none).
   * @example
   * ```
   * // private method; not part of the public API
   * this.resolveTransform({ anchor: { x: 0.5, y: 0.5 }, scale: 1, tint: "#ff8800" });
   * ```
   */
  private resolveTransform(transform: VisualTransform): ResolvedArtTransform {
    return {
      anchorX: transform.anchor.x,
      anchorY: transform.anchor.y,
      scale: transform.scale,
      ...(transform.tint ? { tint: parseColor(transform.tint) } : {}),
      ...(transform.facing != null ? { facing: transform.facing } : {}),
    };
  }

  /** Project a `token` doc into a renderable `TokenNodeSpec`: resolves the effective actor
   * (`resolveTokenActor`), the visual (`resolveTokenVisual` — image, animated, or generated,
   * URL-resolved via `resolveArtVisual`/`resolveSource`), the faction border color (via the world
   * `faction-registry` doc; `null` when the effective actor has no faction or the faction has no
   * registered color), condition badges + authored fx (`resolveConditions` — registry fx folded
   * in condition array order, css colors parsed here so the backend stays parse-free) followed by
   * an elevation chip when the token sits off the ground plane, the selection highlight (from
   * `selectedTokens`), the footprint box/shape (`resolveTokenBox`, reading the server's resolved
   * extent rather than computing one), and the creature-sense flag (`perceived` set membership —
   * read fresh per call so a derived-frame reconcile re-projects it immediately). Fails closed to `null`
   * when the doc has no `engine` body or `resolveTokenVisual` cannot resolve a visual; `reconcile`
   * treats a `null` result as "this token is absent" and tears down any tracked state for its id.
   * @param doc The `token` document to project.
   * @returns The resolved spec, or `null` when the doc cannot be rendered.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const doc: WireDocument;
   * this.toSpec(doc);
   * ```
   */
  private toSpec(doc: WireDocument): TokenNodeSpec | null {
    const s = doc.engine as TokenEngine | undefined;
    if (!s) return null;
    const eff = resolveTokenActor(doc, this.store);
    const visual = resolveTokenVisual(doc, this.store, eff);
    // A token with no visual at all (none authored, or withheld from this recipient) draws the
    // generic silhouette; a MALFORMED visual still fails closed to no node.
    const noVisualAtAll = !(eff?.visual ?? s.visual);
    if (!visual && !noVisualAtAll) return null;
    const silhouette = { ...GENERIC_HIDDEN_TOKEN_VISUAL, defaultArt: { key: defaultTokenTextureKey, color: this.defaultArtColor } };
    let resolvedVisual: TokenNodeSpec["visual"];
    if (!visual) {
      resolvedVisual = silhouette;
    } else if (visual.kind === "generated") {
      // `resolveTokenVisual` already fails closed on a nested `generated`; the re-check here
      // narrows `art` for the type system (a garbled doc casting past the guard can still
      // carry one, and the backend must never resolve asset ids for a shape it cannot draw).
      if (visual.art.kind === "generated") return null;
      resolvedVisual = {
        kind: "generated",
        art: this.resolveArtVisual(visual.art),
        crop: visual.crop,
        border: visual.border ? { color: parseColor(visual.border.color), width: visual.border.width } : undefined,
        background: visual.background ? { color: parseColor(visual.background.color) } : undefined,
      };
    } else {
      resolvedVisual = this.resolveArtVisual(visual);
    }
    // Faction border color resolves through the world faction registry; null = no border.
    let borderColor: number | null = null;
    if (eff?.faction) {
      const reg = this.store.query("faction-registry")[0]?.engine as FactionRegistryEngine | undefined;
      const hex = reg?.factions?.[eff.faction]?.color;
      if (hex) borderColor = parseColor(hex);
    }
    // Condition badges + fx: resolve the actor's condition ids to registry entries once, then
    // read the badge glyphs and the authored fx off the SAME resolution, in the SAME effective
    // condition array order the face map reads (`resolveConditions` iterates it).
    const conditions = resolveConditions(doc, this.store);
    const badges = conditions.map((c) => c.icon);
    // `PerformanceSettings.tokenFx` off ⇒ every condition-driven fx entry is dropped (the
    // per-token ColorMatrix filters scale with the token count); the selection highlight
    // appended below is exempt (bounded by the selection size, the one signifier).
    const fx: TokenFx[] = this.tokenFx()
      ? conditions.flatMap((c) => (c.fx ? conditionFxEntries(c.fx) : []))
      : [];
    // A creature-sense-revealed token carries the reserved marker tint. It sits outside the
    // `tokenFx` gate like the selection highlight: it is the only cue that a token drawn through
    // fog is sensed, so the performance budget must not shed it.
    const perceived = this.perceived().has(doc.id);
    if (perceived) fx.push({ kind: "tint", color: PERCEIVED_FX_COLOR, strength: PERCEIVED_FX_STRENGTH });
    // The selection signifier appends after every non-selection fx, so the highlight reads on top
    // of condition and sense tints (a selected poisoned token reads as selected first).
    if (this.selectedTokens().has(doc.id) || this.flashed.has(doc.id)) fx.push({ kind: "highlight", color: SELECTION_HIGHLIGHT_COLOR, strength: SELECTION_HIGHLIGHT_STRENGTH });
    // Ghost-other-levels: only meaningful when a level is actually being viewed AND this
    // token resolves to a DIFFERENT one — a level-less scene (`resolvedLevelOf` returns
    // `null`) or a same-level token never gets the ghost treatment.
    const viewedLevel = this.viewedLevel();
    if (this.ghostOtherLevels() && viewedLevel !== null) {
      const tokenLevel = this.resolvedLevelOf(doc);
      if (tokenLevel !== null && tokenLevel !== viewedLevel) fx.push(...GHOST_FX);
    }
    // Elevation chip: any non-ground elevation shows as an upright badge (`↑n`/`↓n`), mirroring
    // `elevation_or_ground`'s read — absent and non-finite both mean grounded (no chip). The
    // displayed number is rounded to two decimals (an authored float prints clean); a value that
    // ROUNDS to 0 keeps its chip, since the stored elevation is still off-ground.
    const elev = s.elevation;
    if (elev != null && Number.isFinite(elev) && elev !== 0) {
      const shown = Math.round(Math.abs(elev) * 100) / 100;
      badges.push(elev > 0 ? `↑${shown}` : `↓${shown}`);
    }
    const box = resolveTokenBox(doc, this.store, this.footprints(), eff);
    // Aura emission (the EffectiveActor projection; null for a raw token): a radial disc under
    // the art. Cells → scene units go through the view's ONE cell-size source
    // (`setWorldUnitsPerCell`, fed from `Grid.worldUnitsPerCell`) — never a second grid formula.
    // Opacity is read-side-clamped to [0,1] here (ingress validates finiteness only).
    const aura =
      eff?.aura && eff.aura.enabled && eff.aura.radius > 0
        ? { color: parseColor(eff.aura.color), opacity: Math.min(1, Math.max(0, eff.aura.opacity)), radius: eff.aura.radius * this.worldUnitsPerCell }
        : undefined;
    const spec: TokenNodeSpec = {
      x: box.x, y: box.y, w: box.w, h: box.h, rotation: s.rotation ?? 0,
      visual: resolvedVisual,
      ...(visual ? { fallbackVisual: silhouette } : {}),
      borderColor,
      badges,
      shape: box.shape,
      perceived,
    };
    // The first overlay condition in effective order also draws large; its badge stays.
    const overlayCondition = conditions.find((c) => c.overlay);
    if (overlayCondition) spec.overlayIcon = overlayCondition.icon;
    if (aura) spec.aura = aura;
    if (s.show_owner_ring !== false && this.ownerRing.owns(doc)) {
      spec.ownerRing = { color: this.ownerRing.color() ?? FALLBACK_OWNER_RING_COLOR };
    }
    if (fx.length > 0) spec.fx = fx;
    const facing = this.facingWedge(doc);
    if (facing) spec.facing = facing;
    this.applyBars(doc, spec);
    return spec;
  }

  /** Fold the delivered nameplate and bars for `doc` into `spec`. Only values the server delivered
   * to this viewer exist here (`resolveTokenBarAttribute` is a read-through; no formula is
   * evaluated and no visibility is decided). Each draws when its delivered mode reveals it:
   * `"hover"` while the token is hovered or selected, every other mode continuously. A delivered
   * nameplate that names nothing draws the host's fallback label. `nameplatesAndBars` off drops
   * both.
   * @param doc The `token` document being projected.
   * @param spec The node description under construction; `nameplate` and `bars` are set when
   * they draw.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const doc: WireDocument;
   * declare const node: TokenNodeSpec;
   * this.applyBars(doc, node);
   * ```
   */
  private applyBars(doc: WireDocument, spec: TokenNodeSpec): void {
    if (!this.barsHost.enabled()) return;
    const entry = resolveTokenBarAttribute(doc, this.barsHost.lookup());
    if (!entry) return;
    const emphasized = this.hovered === doc.id || this.selectedTokens().has(doc.id);
    if (entry.nameplateMode !== null && barRevealed(entry.nameplateMode, emphasized)) {
      spec.nameplate = entry.nameplate ?? this.barsHost.fallbackLabel();
    }
    const bars = entry.bars
      .filter((b) => barRevealed(b.mode, emphasized))
      .map((b) => ({ label: b.label, fraction: barFraction(b.current, b.max), color: parseColor(b.color) }));
    if (bars.length > 0) spec.bars = bars;
  }
}
