import { PANEL_CONTRACT, SETTINGS_SECTION_CONTRACT, type Module } from "@shadowcat/core";
import GameSettingsPanel from "./GameSettingsPanel.svelte";

export { PAGE_KEYS } from "./worldSettingsTransfer";

/** GM game configuration: scene vision/lighting defaults + per-scene overrides,
 * light gradation, vision modes, pathfinding + movement + animation settings.
 * Requires the panel-manager's contract; contributes a GM-only configuration
 * panel after the user settings panel (order 7), launcher-closed by default. */
export const gameSettings: Module = {
  manifest: {
    id: "game-settings",
    version: "0.1.0",
    dependencies: { "core-ui": "^0.1.0" },
    requires: [PANEL_CONTRACT, SETTINGS_SECTION_CONTRACT],
    provides: [],
  },
  register(ctx) {
    ctx.contributions.contribute({
      id: "game-settings:panel",
      contract: PANEL_CONTRACT,
      order: 7,
      component: GameSettingsPanel,
      panel: { icon: "gameSettings", labelKey: "gameSettings.tab", group: "settings", gmOnly: true },
    });
  },
};
