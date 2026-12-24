import { describe, it, expect, afterEach } from "vitest";
import type { WorldRole } from "@shadowcat/types";
import { ContributionRegistry, PANEL_CONTRACT, STAGE_OVERLAY_CONTRACT, silentLogger } from "@shadowcat/core";
import { coreUi } from "@shadowcat/module-core-ui";
import { panels } from "@shadowcat/module-panels";
import { topBar } from "@shadowcat/module-topbar";
import { statusBar } from "@shadowcat/module-statusbar";
import { stage } from "@shadowcat/module-stage";
import { settings } from "@shadowcat/module-settings";
import { assetBrowser } from "@shadowcat/module-asset-browser";
import { actors } from "@shadowcat/module-actors";
import { factions } from "@shadowcat/module-factions";
import { conditions } from "@shadowcat/module-conditions";
import { combatTracker } from "@shadowcat/module-combat-tracker";
import { gameSettings } from "@shadowcat/module-game-settings";
import { sceneTools } from "@shadowcat/module-scene-tools";
import { sceneBrowser } from "@shadowcat/module-scene-browser";
import { chat } from "@shadowcat/module-chat";
import { notes } from "@shadowcat/module-notes";
import { tables } from "@shadowcat/module-tables";
import { PanelsController } from "@shadowcat/module-panels";
import { sheetFallback } from "@shadowcat/module-sheet-fallback";
import { sheetActor } from "@shadowcat/module-sheet-actor";
import { sheetItem } from "@shadowcat/module-sheet-item";
import { sheetNote } from "@shadowcat/module-sheet-note";
import { sheetTable } from "@shadowcat/module-sheet-table";
import { dice3d } from "@shadowcat/module-dice-3d";
import { chatBubbles } from "@shadowcat/module-chat-bubbles";
import { audio } from "@shadowcat/module-audio";
import { sheetPlaylist } from "@shadowcat/module-sheet-playlist";
import { vfx } from "@shadowcat/module-vfx";
import { SHEET_FALLBACK_CONTRACT, sheetContract } from "@shadowcat/core";
import { ICONS } from "@shadowcat/ui-kit";
import { ducking } from "@shadowcat/module-ducking";
import { SETTINGS_SECTION_CONTRACT } from "@shadowcat/core";

/** Builds the registration context the default modules receive: the registry, a hook bus that never fires, and a keybindings registry that accepts every binding.
 * @param contributions The registry the modules contribute into.
 * @returns The context, cast to the module context type.
 * @example
 * ```ts
 * // private test helper; not part of the public API
 * const ctx = fakeCtx(new ContributionRegistry());
 * ```
 */
function fakeCtx(contributions: ContributionRegistry): never {
  const keybindings = { register: () => () => {}, bindingsFor: () => [] };
  return { contributions, hooks: { on: () => () => {} }, keybindings } as never;
}

// Every panel-contributing module in `App`'s default set, registered in the
// exact order enterWorld() passes to WorldSession. INVARIANT: exactly one
// contribution may hold the lowest `order` — a tie at the minimum order is
// resolved by registration sequence, so an unintended second order-0 (or lower)
// contributor silently becomes the default docked panel instead of chat.
describe("default module set — default docked panel", () => {
  it("chat:panel (order 0) is the first shadowcat.panel contribution across the full default module set", () => {
    const contributions = new ContributionRegistry();
    const ctx = fakeCtx(contributions);
    for (const m of [panels, coreUi, topBar, statusBar, stage, settings, gameSettings, assetBrowser, actors, factions, conditions, combatTracker, chat, sceneTools, notes, tables, audio, vfx]) {
      m.register(ctx);
    }
    const list = contributions.contributionsFor(PANEL_CONTRACT);
    expect(list[0]?.id).toBe("chat:panel");
  });

  // Panels that declare gmOnly are absent from a player's registry.
  const GM_ONLY = ["game-settings:panel", "asset-browser:panel", "settings:modules"];

  it.each([
    ["gm", ["scene-tools:options", "chat:panel"]],
    ["player", ["chat:panel"]],
  ] as const)(
    "the default layout for a %s docks %j; every other panel starts closed in the launcher",
    (role, docked) => {
      const contributions = new ContributionRegistry();
      const ctx = fakeCtx(contributions);
      for (const m of [panels, coreUi, topBar, statusBar, stage, settings, gameSettings, assetBrowser, actors, factions, conditions, combatTracker, chat, sceneTools, notes, tables, audio, vfx]) {
        m.register(ctx);
      }
      const layout = controllerFor(contributions, role).layout;

      // The tool options dock above chat:panel for the GM only (a role-list startClosed); the
      // inspector declares startClosed and every other panel has no placement, so
      // placeNewRegistrations records them in compact.order without placing them in expanded —
      // they start closed (reachable via the launcher), not minimized chips.
      const tabs = Object.values(layout.expanded.zones).flatMap((z) => z.groups.flatMap((g) => g.tabs));
      expect(tabs).toEqual(docked);
      expect(layout.expanded.minimized).toEqual([]);
      expect([...layout.compact.order].sort()).toEqual(
        ["chat:panel", "scene-tools:options", "scene-tools:inspector", "asset-browser:panel", "actors:panel", "factions:panel", "conditions:panel", "combat-tracker:panel", "game-settings:panel", "settings:panel", "settings:modules", "notes:panel", "tables:panel", "audio:panel", "vfx:panel", "topbar:history"]
          .filter((id) => role === "gm" || !GM_ONLY.includes(id))
          .sort(),
      );
    },
  );
});

describe("default module set — launcher Content group order", () => {
  it("lists Actors, Factions, Conditions, Notes, Tables, Assets, Audio, FX in that order", () => {
    const contributions = new ContributionRegistry();
    const ctx = fakeCtx(contributions);
    for (const m of [panels, coreUi, topBar, statusBar, stage, settings, gameSettings, assetBrowser, actors, factions, conditions, combatTracker, chat, sceneTools, notes, tables, audio, vfx]) {
      m.register(ctx);
    }
    const content = contributions
      .contributionsFor(PANEL_CONTRACT)
      .filter((c) => c.panel?.group === "content")
      .map((c) => c.id);
    expect(content).toEqual(["actors:panel", "factions:panel", "conditions:panel", "notes:panel", "tables:panel", "asset-browser:panel", "audio:panel", "vfx:panel"]);
  });
});

/** Every panel-contributing module of the default set, in the order `enterWorld` registers them. */
const DEFAULT_MODULES = [panels, coreUi, topBar, statusBar, stage, settings, gameSettings, assetBrowser, actors, factions, conditions, combatTracker, chat, sceneTools, notes, tables, audio, vfx];

/** Builds a panels controller over `contributions` with no saved layout.
 * @param contributions The registry the controller reads panels from.
 * @param role The world role the controller resolves registrations for; defaults to `"gm"`.
 * @returns The controller.
 * @example
 * ```ts
 * // private test helper; not part of the public API
 * const controller = controllerFor(new ContributionRegistry());
 * ```
 */
function controllerFor(contributions: ContributionRegistry, role: WorldRole = "gm"): PanelsController {
  return new PanelsController({
    contributions,
    role,
    getPanelLayout: () => null,
    setPanelLayout: () => {}, getNamedLayouts: () => ({}), setNamedLayouts: () => {},
    bridge: { bind: () => {}, notifyClosed: () => {} },
    logger: silentLogger,
  });
}

describe("default module set — compact first view through the controller", () => {
  it("opens on chat when every module registers before the controller is built", () => {
    const contributions = new ContributionRegistry();
    const ctx = fakeCtx(contributions);
    for (const m of DEFAULT_MODULES) m.register(ctx);
    const controller = controllerFor(contributions);
    controller.syncRegistrations(contributions.contributionsFor(PANEL_CONTRACT));
    expect(controller.layout.compact.activeView).toBe("chat:panel");
  });

  it("opens on chat when settings registers in an earlier batch than chat", () => {
    const contributions = new ContributionRegistry();
    const ctx = fakeCtx(contributions);
    const chatAt = DEFAULT_MODULES.indexOf(chat);
    for (const m of DEFAULT_MODULES.slice(0, chatAt)) m.register(ctx);
    const controller = controllerFor(contributions);
    controller.syncRegistrations(contributions.contributionsFor(PANEL_CONTRACT));
    for (const m of DEFAULT_MODULES.slice(chatAt)) m.register(ctx);
    controller.syncRegistrations(contributions.contributionsFor(PANEL_CONTRACT));
    expect(controller.layout.compact.activeView).toBe("chat:panel");
  });
});

describe("default module set — panel icons", () => {
  it("every built-in panel names a distinct curated icon", () => {
    const contributions = new ContributionRegistry();
    const ctx = fakeCtx(contributions);
    for (const m of [panels, coreUi, topBar, statusBar, stage, settings, gameSettings, assetBrowser, actors, factions, conditions, combatTracker, chat, sceneTools, sceneBrowser, notes, tables, audio, vfx]) {
      m.register(ctx);
    }
    const icons = contributions.contributionsFor(PANEL_CONTRACT).map((c) => c.panel?.icon ?? "");
    expect(icons).toHaveLength(17);
    for (const icon of icons) expect(Object.keys(ICONS), icon).toContain(icon);
    expect(new Set(icons).size).toBe(icons.length);
  });
});

describe("sheet modules contribute sheets, not panels", () => {
  it("the six sheet modules register sheet contracts and no shadowcat.panel", () => {
    const contributions = new ContributionRegistry();
    const ctx = { contributions, hooks: { on: () => () => {} } } as never;
    for (const m of [sheetFallback, sheetActor, sheetItem, sheetNote, sheetTable, sheetPlaylist]) m.register(ctx);
    expect(contributions.contributionsFor(PANEL_CONTRACT)).toHaveLength(0);
    expect(contributions.entriesFor(SHEET_FALLBACK_CONTRACT)).toHaveLength(1);
    expect(contributions.entriesFor(sheetContract("actor"))).toHaveLength(1);
    expect(contributions.entriesFor(sheetContract("item"))).toHaveLength(1);
    expect(contributions.entriesFor(sheetContract("note"))).toHaveLength(1);
    expect(contributions.entriesFor(sheetContract("table"))).toHaveLength(1);
    expect(contributions.entriesFor(sheetContract("playlist"))).toHaveLength(1);
  });
});

describe("ducking contributes a settings section, not a panel", () => {
  afterEach(() => localStorage.clear());

  it("registers exactly one shadowcat.settings-section entry and no shadowcat.panel entry", () => {
    const contributions = new ContributionRegistry();
    const keybindings = { register: () => () => {}, bindingsFor: () => [] };
    const ctx = { contributions, hooks: { on: () => () => {} }, keybindings } as never;
    ducking.register(ctx);
    expect(contributions.contributionsFor(PANEL_CONTRACT)).toHaveLength(0);
    expect(contributions.contributionsFor(SETTINGS_SECTION_CONTRACT)).toHaveLength(1);
    ducking.unregister?.();
  });
});

describe("chatBubbles contributes a stage overlay and a setting, not a panel", () => {
  afterEach(() => localStorage.clear());

  it("registers one shadowcat.stage-overlay and one shadowcat.settings-section contribution and no shadowcat.panel", () => {
    const contributions = new ContributionRegistry();
    const ctx = { contributions, hooks: { on: () => () => {} } } as never;
    chatBubbles.register(ctx);
    expect(contributions.contributionsFor(PANEL_CONTRACT)).toHaveLength(0);
    expect(contributions.contributionsFor(STAGE_OVERLAY_CONTRACT)).toHaveLength(1);
    expect(contributions.contributionsFor(SETTINGS_SECTION_CONTRACT)).toHaveLength(1);
  });
});

describe("dice3d contributes a stage overlay, not a panel", () => {
  it("registers exactly one shadowcat.stage-overlay contribution and no shadowcat.panel", () => {
    const contributions = new ContributionRegistry();
    const ctx = { contributions, hooks: { on: () => () => {} } } as never;
    dice3d.register(ctx);
    expect(contributions.contributionsFor(PANEL_CONTRACT)).toHaveLength(0);
    expect(contributions.contributionsFor(STAGE_OVERLAY_CONTRACT)).toHaveLength(1);
  });
});
