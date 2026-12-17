import { getAssetMeta } from "@shadowcat/core";

/** A reader of asset names and durations, filled by one metadata request per asset. */
export interface AssetMetaReader {
  /** Asks for the metadata of each asset not asked for yet; a failed request is retried by the next call.
   * @param ids - The asset ids to load.
   * @example
   * ```ts
   * declare const meta: AssetMetaReader;
   * meta.request(["00000000-0000-0000-0000-000000000001"]);
   * ```
   */
  request(ids: Iterable<string>): void;
  /** The asset's original file name, `undefined` until it loads or when the asset is gone.
   * @param id - The asset id.
   * @returns The file name.
   * @example
   * ```ts
   * declare const meta: AssetMetaReader;
   * meta.fileName("00000000-0000-0000-0000-000000000001");
   * ```
   */
  fileName(id: string): string | undefined;
  /** The asset's duration in seconds, `undefined` until it loads or when it has none.
   * @param id - The asset id.
   * @returns The duration in seconds.
   * @example
   * ```ts
   * declare const meta: AssetMetaReader;
   * meta.durationSecs("00000000-0000-0000-0000-000000000001");
   * ```
   */
  durationSecs(id: string): number | undefined;
}

/**
 * Builds a reactive reader of asset file names and durations. Call it while a component initialises:
 * it registers an effect whose cleanup drops answers that arrive after the component is gone.
 * @returns The reader; its getters re-evaluate in a template or `$derived` when a request lands.
 * @example
 * ```ts
 * const reader = createAssetMeta();
 * reader.request(["00000000-0000-0000-0000-000000000001"]);
 * ```
 */
export function createAssetMeta(): AssetMetaReader {
  let fileNames = $state(new Map<string, string>());
  let durations = $state(new Map<string, number>());
  const requested = new Set<string>();
  let mounted = true;
  $effect(() => () => {
    mounted = false;
  });
  return {
    request(ids) {
      for (const id of ids) {
        if (requested.has(id)) continue;
        requested.add(id);
        void getAssetMeta(id)
          .then((asset) => {
            if (!mounted) return;
            if (asset.original_name) fileNames = new Map(fileNames).set(id, asset.original_name);
            if (asset.duration_ms != null) durations = new Map(durations).set(id, Number(asset.duration_ms) / 1000);
          })
          .catch(() => {
            requested.delete(id);
          });
      }
    },
    fileName: (id) => fileNames.get(id),
    durationSecs: (id) => durations.get(id),
  };
}
