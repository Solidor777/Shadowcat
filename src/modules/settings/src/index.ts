import { PANEL_CONTRACT, SETTINGS_SECTION_CONTRACT, TOUR_CONTRACT, type Module } from "@shadowcat/core";
import { settingsTour } from "./tour";
import Settings from "./Settings.svelte";
import ModulesPanel from "./ModulesPanel.svelte";
import KeybindingsSection from "./KeybindingsSection.svelte";
import BackupManager from "./BackupManager.svelte";
import WorldTransfer from "./WorldTransfer.svelte";
import PortForwardSection from "./PortForwardSection.svelte";

export { registerSetting, type SettingField, type SettingSelectOption, type RegisterSettingOptions } from "./registerSetting";
export { default as SettingRow } from "./SettingRow.svelte";

/** Settings panel (a category layout: general, appearance, performance, account, shortcuts,
 * invites, server). Requires the
 * panel-manager's contract; contributes Settings at order 6, ahead of
 * game-settings' 7 and its own GM-only Modules panel (order 8), so chat's order 0 stays the sole
 * default docked panel, launcher-closed by default. Also PROVIDES `shadowcat.settings-section` — the
 * extension seam the settings layout places into a category (any module may
 * `requires: [SETTINGS_SECTION_CONTRACT]` and contribute a labeled section). Contributes the
 * keybindings section and the server-admin-only backup manager, world transfer and port-forwarding section through that same seam. */
export const settings: Module = {
  manifest: {
    id: "settings",
    version: "0.1.0",
    dependencies: { "core-ui": "^0.1.0" },
    requires: [PANEL_CONTRACT],
    provides: [{ contract: SETTINGS_SECTION_CONTRACT, cardinality: "multi" }],
  },
  register(ctx) {
    ctx.contributions.contribute({
      id: "settings:panel",
      contract: PANEL_CONTRACT,
      order: 6,
      component: Settings,
      props: { keybindings: ctx.keybindings },
      panel: { icon: "settings", labelKey: "settings.userTab", group: "settings" },
    });
    ctx.contributions.contribute({
      id: "settings:modules",
      contract: PANEL_CONTRACT,
      order: 8,
      component: ModulesPanel,
      panel: { icon: "modules", labelKey: "settings.modulesTab", gmOnly: true, group: "settings" },
    });
    ctx.contributions.contribute({ id: "settings:tour", contract: TOUR_CONTRACT, component: null, tour: settingsTour });
    ctx.contributions.contribute({
      id: "settings:keybindings",
      contract: SETTINGS_SECTION_CONTRACT,
      component: KeybindingsSection,
      props: { keybindings: ctx.keybindings },
      settingsSection: { labelKey: "settings.keybindings.title", category: "keys" },
    });
    ctx.contributions.contribute({
      id: "settings:backups",
      contract: SETTINGS_SECTION_CONTRACT,
      component: BackupManager,
      settingsSection: { labelKey: "settings.backups.title", serverAdminOnly: true, category: "server" },
    });
    ctx.contributions.contribute({
      id: "settings:world-transfer",
      contract: SETTINGS_SECTION_CONTRACT,
      component: WorldTransfer,
      settingsSection: { labelKey: "settings.worldTransfer.title", serverAdminOnly: true, category: "server" },
    });
    ctx.contributions.contribute({
      id: "settings:port-forward",
      contract: SETTINGS_SECTION_CONTRACT,
      component: PortForwardSection,
      settingsSection: { labelKey: "settings.portForward.title", serverAdminOnly: true, category: "server" },
    });
  },
};
