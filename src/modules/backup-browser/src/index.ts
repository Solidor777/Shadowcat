import { PANEL_CONTRACT, type Module } from "@shadowcat/core";
import BackupBrowserPanel from "./BackupBrowserPanel.svelte";

/** GM backup browser: the saved copies the server holds of this world, its documents and its
 * settings. Search, open, rename, tag, restore and delete them. Requires the panel-manager's
 * contract; launcher-closed by default. */
export const backupBrowser: Module = {
  manifest: {
    id: "backup-browser",
    version: "0.1.0",
    dependencies: { "core-ui": "^0.1.0" },
    requires: [PANEL_CONTRACT],
    provides: [],
  },
  register(ctx) {
    ctx.contributions.contribute({
      id: "backup-browser:panel",
      contract: PANEL_CONTRACT,
      order: 7,
      component: BackupBrowserPanel,
      panel: { icon: "archive", labelKey: "backupBrowser.tab", group: "content", gmOnly: true },
    });
  },
};
