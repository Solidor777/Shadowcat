import type { PanelMeta } from "@shadowcat/core";

/**
 * The name a panel is shown under: its live `PanelMeta.title` when it supplies one, else its translated
 * `labelKey`. Every place the host shows a panel's name goes through this, so a document sheet reads as
 * its document everywhere (tab, switcher, chip, window label, announcement).
 * @param meta - The panel's metadata.
 * @param t - Translates an i18n key.
 * @returns The display name.
 * @example
 * import type { PanelMeta } from "@shadowcat/core";
 * import { panelName } from "./panelName";
 * declare const meta: PanelMeta;
 * panelName(meta, (key) => key);
 */
export function panelName(meta: PanelMeta, t: (key: string) => string): string {
  return meta.title?.get() ?? t(meta.labelKey);
}
