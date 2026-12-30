import { AssetResolver, type AssetChangedNotice, type AssetVariant } from "@shadowcat/core";
import { createSubscriber } from "svelte/reactivity";

/** An `AssetResolver` whose URLs a reactive context follows, so a picture on screen turns into the
 * placeholder when its asset is deleted and back when an undo returns it. */
export class LiveAssetResolver extends AssetResolver {
  /** Tells the reactive contexts that read a URL to read it again.
   * @example
   * ```
   * this.#update();
   * ```
   */
  #update: () => void = () => {};
  /** Registers the reading context for `#update`. */
  #subscribe = createSubscriber((update) => {
    this.#update = update;
  });

  /** `AssetResolver.url`, followed by the reactive context that calls it.
   * @param uuid The asset's stable uuid.
   * @param variant A derivative size class; absent = the canonical file.
   * @returns The URL, or the placeholder if deleted.
   * @example
   * ```
   * declare const resolver: LiveAssetResolver;
   * const src = $derived(resolver.url("00000000-0000-0000-0000-000000000001"));
   * ```
   */
  override url(uuid: string, variant?: AssetVariant): string {
    this.#subscribe();
    return super.url(uuid, variant);
  }

  /** `AssetResolver.onAssetChanged`, then re-runs every context that read a URL.
   * @param msg The broadcast notice.
   * @example
   * ```
   * declare const resolver: LiveAssetResolver;
   * resolver.onAssetChanged({ uuid: "00000000-0000-0000-0000-000000000001", op: "deleted", version: 1 });
   * ```
   */
  override onAssetChanged(msg: AssetChangedNotice): void {
    super.onAssetChanged(msg);
    this.#update();
  }
}
