import type { PanelMeta } from "@shadowcat/core";
import { panelName } from "./panelName";

/**
 * Builds a reader of panel display names that re-evaluates in a Svelte template or `$derived` when a
 * panel's `PanelMeta.title` changes. Call it while a component initialises: it registers an effect that
 * subscribes to every current panel's title and bumps a version the returned reader depends on.
 * @param getMeta - Reads the current panel metadata map, keyed by panel id.
 * @param t - Translates an i18n key.
 * @returns A reader from a panel id to its display name, or `undefined` when the id has no metadata.
 * @example
 * import type { PanelMeta } from "@shadowcat/core";
 * import { createPanelNames } from "./panelNames.svelte";
 * declare const meta: ReadonlyMap<string, PanelMeta>;
 * const nameOf = createPanelNames(() => meta, (key) => key);
 * nameOf("chat:panel");
 */
export function createPanelNames(getMeta: () => ReadonlyMap<string, PanelMeta>, t: (key: string) => string): (id: string) => string | undefined {
  let version = $state(0);
  $effect(() => {
    const unsubscribes = [...getMeta().values()].map((meta) =>
      meta.title?.subscribe(() => {
        version += 1;
      }),
    );
    return () => {
      for (const unsubscribe of unsubscribes) unsubscribe?.();
    };
  });
  return (id) => {
    void version;
    const meta = getMeta().get(id);
    return meta ? panelName(meta, t) : undefined;
  };
}
