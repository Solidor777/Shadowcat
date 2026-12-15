import { PANEL_CONTRACT, SETTINGS_SECTION_CONTRACT, type Module } from "@shadowcat/core";
import AudioPanel from "./AudioPanel.svelte";
import AudioSettings from "./AudioSettings.svelte";

/** The Audio panel: channel sliders/mutes, now-playing transport (GM) with each sound's own
 * volume and mute, the recently played list, and the playlists list; plus the settings section
 * that sizes the recently played list. Panel `order` after `tables:panel` — grouped with the
 * other content panels, before the sheet-contributing modules in `App.svelte`'s registration
 * order. */
export const audio: Module = {
  manifest: {
    id: "audio",
    version: "0.1.0",
    dependencies: { "core-ui": "^0.1.0" },
    requires: [PANEL_CONTRACT, SETTINGS_SECTION_CONTRACT],
    provides: [],
  },
  register(ctx) {
    ctx.contributions.contribute({
      id: "audio:panel",
      contract: PANEL_CONTRACT,
      order: 7,
      component: AudioPanel,
      panel: { icon: "audio", labelKey: "audio.tab", group: "content" },
    });
    ctx.contributions.contribute({
      id: "audio:settings",
      contract: SETTINGS_SECTION_CONTRACT,
      component: AudioSettings,
      settingsSection: { labelKey: "audio.settingsTitle" },
    });
  },
};
