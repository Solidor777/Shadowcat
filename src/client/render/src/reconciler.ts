import { resolveViewedScene } from "@shadowcat/core";
import type { ReadableDocuments, AssetResolver, WireDocument, SceneEngine } from "@shadowcat/core";
import type { DisplayBackend } from "./backend";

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
  ) {}

  /** The scene id whose background was last pushed; `undefined` before the first `reconcile()`. */
  private lastSceneId: string | null | undefined = undefined;

  /**
   * Resolves the viewed scene's `engine.background` field and pushes it to the backend: a
   * non-empty string resolves through `assets.url` and calls `backend.setBackground` with
   * it; an absent, empty, or non-string value calls `backend.setBackground(null)` to clear
   * the background layer. The scene's `backgroundOffset` and `backgroundScale` ride along as the
   * picture's placement (omitted from the background request when absent). When the viewed scene id differs from the previous call's, the old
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
    const bg = (scene?.engine as SceneEngine | undefined)?.background;
    if (typeof bg === "string" && bg.length > 0) {
      const eng = scene?.engine as SceneEngine;
      this.backend.setBackground({
        url: this.assets.url(bg),
        ...(eng.backgroundOffset ? { x: eng.backgroundOffset.x, y: eng.backgroundOffset.y } : {}),
        ...(typeof eng.backgroundScale === "number" ? { scale: eng.backgroundScale } : {}),
      });
    } else {
      this.backend.setBackground(null);
    }
  }
}
