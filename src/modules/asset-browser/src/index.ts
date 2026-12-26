import { PANEL_CONTRACT, SETTINGS_SECTION_CONTRACT, type Module } from "@shadowcat/core";
import { registerSetting } from "@shadowcat/module-settings";
import AssetBrowserPanel from "./AssetBrowserPanel.svelte";
import AssetPickOverlay from "./AssetPickOverlay.svelte";
import type { LayoutChoice } from "@shadowcat/ui-kit";
import { assetLayoutPreference } from "./layoutPreference.svelte";

export {
  folderChildren,
  folderPathNames,
  isDescendantOrSelf,
  buildFolderDoc,
} from "./folderOps";
export { UploadQueue } from "./uploadQueueModel.svelte";
export { setViewMode, toggleFavorite } from "./favorites";

/** GM asset browser (folder tree / filter bar / thumbnail grid / preview
 * pane, uploads, bulk operations, and the pick-mode overlay). Requires the
 * panel-manager's contract and the settings-section contract (its layout choice shows in the
 * settings dialog as well as in the browser's Filters popover); contributes the browser panel at order 6
 * in the content group, GM-only. */
export const assetBrowser: Module = {
  manifest: {
    id: "asset-browser",
    version: "0.1.0",
    dependencies: { "core-ui": "^0.1.0" },
    requires: [PANEL_CONTRACT, SETTINGS_SECTION_CONTRACT],
    provides: [],
  },
  register(ctx) {
    ctx.contributions.contribute({
      id: "asset-browser:panel",
      contract: PANEL_CONTRACT,
      order: 6,
      component: AssetBrowserPanel,
      panel: { icon: "assetBrowser", labelKey: "assetBrowser.tab", group: "content", gmOnly: true },
    });
    registerSetting(ctx, {
      id: "asset-browser:layout",
      labelKey: "assetBrowser.layoutSetting",
      category: "appearance",
      field: {
        kind: "select",
        get: () => assetLayoutPreference.value,
        set: (value) => assetLayoutPreference.set(value as LayoutChoice),
        default: "auto",
        options: [
          { value: "auto", labelKey: "assetBrowser.layoutAuto" },
          { value: "vertical", labelKey: "assetBrowser.layoutVertical" },
          { value: "horizontal", labelKey: "assetBrowser.layoutHorizontal" },
        ],
      },
    });
    // Pick-mode modal: usable by ANY member (VisualKindEditor and the place
    // tool call pickAsset), so this contribution is deliberately not GM-gated
    // even though the managing panel above is.
    ctx.contributions.contribute({
      id: "asset-browser:pick-overlay",
      contract: "shadowcat.surface:overlay",
      order: 0,
      component: AssetPickOverlay,
    });
  },
};
