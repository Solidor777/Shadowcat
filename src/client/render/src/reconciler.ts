import { resolveViewedScene } from "@shadowcat/core";
import type { ReadableDocuments, AssetResolver, WireDocument, SceneEngine } from "@shadowcat/core";
import type { DisplayBackend } from "./backend";
import { viewedBackground } from "./scene-scope";


/** A background picture's placement: its offset from the scene origin and its scale. */
interface BackgroundPlacement {
  /** Horizontal offset in scene units. */
  x: number;
  /** Vertical offset in scene units. */
  y: number;
  /** Multiplier on the picture's natural size. */
  scale: number;
}

/**
 * Reconciles the viewed scene's background image only. Every other scene-entity
 * doc_type (token/wall/drawing/template/region) has its own dedicated view class
 * (`TokenView`, `WallView`, …); this class does not dispatch to them — it exists solely
 * to set or clear `DisplayBackend`'s background layer from the viewed `scene` doc.
 */
export class SceneReconciler {
  /**
   * Constructs a reconciler bound to `store`/`assets`/`backend`; call `reconcile()` once
   * to populate it.
   * @param store The document store to read the viewed `scene` doc from.
   * @param assets Resolves the scene's `background` asset id to a serve URL.
   * @param backend The display backend to push the background to.
   * @param viewedSceneId Resolves the currently-viewed scene id; `reconcile()` reads that
   * scene's background. Falls back to the store's first `scene` doc (insertion order) when
   * it resolves to `null` (legacy single-scene case). Defaults to always-`null`
   * (legacy/test callers that never pass one).
   * @param viewedLevel Resolves the currently-viewed level id; that level's picture, when it has
   * one, replaces the scene's. Defaults to always-`null` (the scene's picture).
   * @example
   * ```ts
   * import { SceneReconciler, MockBackend } from "@shadowcat/render";
   * import { AssetResolver, type ReadableDocuments } from "@shadowcat/core";
   *
   * declare const store: ReadableDocuments;
   * const reconciler = new SceneReconciler(store, new AssetResolver(), new MockBackend());
   * ```
   */
  constructor(
    private readonly store: ReadableDocuments,
    private readonly assets: AssetResolver,
    private readonly backend: DisplayBackend,
    private readonly viewedSceneId: () => string | null = () => null,
    private readonly viewedLevel: () => string | null = () => null,
  ) {}

  /** The placement the background draws at instead of the scene's own, or `null` for the scene's. */
  private placementPreview: BackgroundPlacement | null = null;

  /** The scene id whose background was last pushed; `undefined` before the first `reconcile()`. */
  private lastSceneId: string | null | undefined = undefined;

  /**
   * Draws the background at a draft placement instead of the scene's stored one, until `null`
   * restores it. Takes effect on the next `reconcile()`; the scene document is not written.
   * @param placement The draft offset and scale, or `null` to use the scene's stored placement.
   * @example
   * ```ts
   * import { SceneReconciler, MockBackend } from "@shadowcat/render";
   * import { AssetResolver, type ReadableDocuments } from "@shadowcat/core";
   *
   * declare const store: ReadableDocuments;
   * const reconciler = new SceneReconciler(store, new AssetResolver(), new MockBackend());
   * reconciler.setPlacementPreview({ x: 10, y: 0, scale: 1 });
   * reconciler.reconcile();
   * ```
   */
  setPlacementPreview(placement: BackgroundPlacement | null): void {
    this.placementPreview = placement;
  }

  /**
   * Resolves the viewed picture (`viewedBackground`: the viewed level's, else the scene's
   * `engine.background`) and pushes it to the backend: a non-empty string resolves through
   * `assets.url` and calls `backend.setBackground` with it; an absent value calls
   * `backend.setBackground(null)` to clear the background layer. The scene's `backgroundOffset`
   * and `backgroundScale` ride along as the picture's placement (omitted from the background
   * request when absent); they apply to a level's picture as well as the scene's. When the viewed
   * scene id differs from the previous call's, the old
   * background is cleared first: a slow texture load for the new scene would otherwise leave the
   * previous scene's art showing under the new scene's tokens. A same-scene change (an asset
   * replacement) skips the clear, so the old art stays until the replacement loads.
   * @example
   * ```ts
   * import { SceneReconciler, MockBackend } from "@shadowcat/render";
   * import { AssetResolver, type ReadableDocuments } from "@shadowcat/core";
   *
   * declare const store: ReadableDocuments;
   * const reconciler = new SceneReconciler(store, new AssetResolver(), new MockBackend());
   * reconciler.reconcile();
   * ```
   */
  reconcile(): void {
    // The viewed scene's background. A `null` viewed id (no host resolver supplied) defers to
    // `resolveViewedScene`, the one definition of the rendered scene.
    const vsid = this.viewedSceneId() ?? resolveViewedScene(this.store);
    if (this.lastSceneId !== undefined && vsid !== this.lastSceneId) this.backend.setBackground(null);
    this.lastSceneId = vsid;
    const scene = (vsid ? this.store.get(vsid) : undefined) as WireDocument | undefined;
    const bg = vsid ? viewedBackground(this.store, vsid, this.viewedLevel()) : null;
    if (bg !== null) {
      const eng = scene?.engine as SceneEngine;
      const stored = {
        ...(eng.backgroundOffset ? { x: eng.backgroundOffset.x, y: eng.backgroundOffset.y } : {}),
        ...(typeof eng.backgroundScale === "number" ? { scale: eng.backgroundScale } : {}),
      };
      this.backend.setBackground({ url: this.assets.url(bg), ...(this.placementPreview ?? stored) });
    } else {
      this.backend.setBackground(null);
    }
  }
}
