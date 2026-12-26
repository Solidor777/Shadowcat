import { test, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/svelte";
import { tick } from "svelte";
import { SvelteMap, SvelteSet } from "svelte/reactivity";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { PanelsBridge, confirmDialog, promptDialog } from "@shadowcat/ui-kit";
import { silentLogger, type PanelMeta } from "@shadowcat/core";
import type { PanelsApi, PanelsChipsView } from "@shadowcat/ui-kit";
import LauncherMenu from "./LauncherMenu.svelte";
import launcherSource from "./LauncherMenu.svelte?raw";

vi.mock("@shadowcat/ui-kit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/ui-kit")>();
  return { ...actual, confirmDialog: vi.fn(), promptDialog: vi.fn() };
});

afterEach(() => cleanup());

/** A bound bridge whose fake impl records toggle calls and exposes a fixed
 * metaMap — no `module-panels` import (seam boundary). */
function bridgeWith(
  meta: [string, PanelMeta][],
  saved: string[] = [],
  limit = Infinity,
): { bridge: PanelsBridge; toggles: string[]; resets: number[]; openIds: SvelteSet<string>; layoutCalls: string[]; names: SvelteSet<string> } {
  const layoutCalls: string[] = [];
  const names = new SvelteSet<string>(saved);
  const toggles: string[] = [];
  const resets: number[] = [];
  const bridge = new PanelsBridge(silentLogger);
  // `SvelteSet`, not a plain `Set`: `isOpen`'s doc comment says a caller reading it inside a
  // template establishes a reactive dependency the same way `metaMap` does (see
  // `reactiveBridgeWith`'s own comment on why a plain collection does not trigger a re-render
  // on an in-place mutation).
  const openIds = new SvelteSet<string>();
  const impl: PanelsApi & PanelsChipsView = {
    open: () => {},
    close: () => {},
    focus: () => {},
    toggle: (id) => {
      toggles.push(id);
      if (openIds.has(id)) openIds.delete(id);
      else openIds.add(id);
    },
    isOpen: (id) => openIds.has(id),
    restore: () => {},
    place: () => {}, position: () => ({ state: "closed" as const }),
    resetLayout: () => resets.push(resets.length),
    onResized: () => () => {},
    layouts: {
      list: () => [...names].sort(),
      save: (name) => {
        layoutCalls.push(`save:${name}`);
        if (names.size < limit) names.add(name);
      },
      load: (name) => layoutCalls.push(`load:${name}`),
      remove: (name) => {
        layoutCalls.push(`remove:${name}`);
        names.delete(name);
      },
      subscribe: () => () => {},
    },
    revealAnchor: () => false,
    minimized: [],
    metaMap: new Map(meta),
  };
  bridge.bind(impl);
  return { bridge, toggles, resets, openIds, layoutCalls, names };
}

const META: [string, PanelMeta][] = [
  ["chat:panel", { icon: "💬", labelKey: "chat.tab" }],
  ["assets:panel", { icon: "🖼️", labelKey: "assets.tab" }],
];

test("the launcher is closed until its trigger is activated", () => {
  const { bridge } = bridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  expect(screen.getByTestId("launcher-trigger").getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByTestId("launcher-menu")).toBeNull();
});

test("the trigger draws an svg icon beside its label and keeps its accessible name", () => {
  const { bridge } = bridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  const trigger = screen.getByTestId("launcher-trigger");
  expect(trigger.querySelector(".sc-launcher-glyph svg")).not.toBeNull();
  expect(trigger.textContent).not.toContain("☰");
  expect(trigger.getAttribute("aria-label")).toBe("topbar.launcher");
});

test("the open launcher enters with the shared drop entrance", async () => {
  const { bridge } = bridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  expect(screen.getByTestId("launcher-menu").classList.contains("sc-enter-drop")).toBe(true);
});

test("the launcher's items are ghost buttons", async () => {
  const { bridge } = bridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  expect(screen.getByTestId("launcher-item-chat:panel").classList.contains("btn-ghost")).toBe(true);
  expect(screen.getByTestId("launcher-reset-layout").classList.contains("btn-ghost")).toBe(true);
});

test("opening lists every gmOnly-filtered panel from metaMap as a menuitem", async () => {
  const { bridge } = bridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  const menu = screen.getByTestId("launcher-menu");
  expect(menu.getAttribute("role")).toBe("menu");
  expect(screen.getByTestId("launcher-item-chat:panel").getAttribute("role")).toBe(
    "menuitemcheckbox",
  );
  expect(screen.getByTestId("launcher-item-assets:panel")).toBeTruthy();
  expect(screen.getByTestId("launcher-trigger").getAttribute("aria-expanded")).toBe("true");
});

test("activating an item toggles that panel through the bridge and closes the menu", async () => {
  const { bridge, toggles } = bridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  await fireEvent.click(screen.getByTestId("launcher-item-assets:panel"));
  expect(toggles).toEqual(["assets:panel"]);
  expect(screen.queryByTestId("launcher-menu")).toBeNull();
});

test("Escape on a menu item closes the menu (keyboard path)", async () => {
  const { bridge } = bridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  await fireEvent.keyDown(screen.getByTestId("launcher-item-chat:panel"), { key: "Escape" });
  expect(screen.queryByTestId("launcher-menu")).toBeNull();
});

test("Escape on a menu item returns focus to the trigger", async () => {
  const { bridge } = bridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  await fireEvent.keyDown(screen.getByTestId("launcher-item-chat:panel"), { key: "Escape" });
  await Promise.resolve();
  expect(document.activeElement).toBe(screen.getByTestId("launcher-trigger"));
});

test("Escape on the trigger closes an open menu through the coordinator, and a second Escape is not consumed", async () => {
  const { bridge } = bridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  const trigger = screen.getByTestId("launcher-trigger");
  await fireEvent.click(trigger);
  expect(await fireEvent.keyDown(trigger, { key: "Escape" })).toBe(false);
  expect(screen.queryByTestId("launcher-menu")).toBeNull();
  // The menu's registration is gone, so nothing consumes the next Escape.
  expect(await fireEvent.keyDown(trigger, { key: "Escape" })).toBe(true);
});

test("unmounting an open menu drops its Escape registration", async () => {
  const { bridge } = bridgeWith(META);
  const { unmount } = render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  unmount();
  expect(await fireEvent.keyDown(document.body, { key: "Escape" })).toBe(true);
});

test("Tab on a menu item closes the menu but does NOT force focus back to the trigger (APG Menu Button pattern)", async () => {
  const { bridge } = bridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  const trigger = screen.getByTestId("launcher-trigger");
  await fireEvent.click(trigger);
  const item = screen.getByTestId("launcher-item-chat:panel");
  const event = await fireEvent.keyDown(item, { key: "Tab" });
  // Native Tab traversal is not intercepted: preventDefault must not be called.
  expect(event).toBe(true);
  await Promise.resolve();
  expect(screen.queryByTestId("launcher-menu")).toBeNull();
  // jsdom does not natively advance focus for an unprevented Tab keydown, so
  // this only asserts the menu did not force focus back onto the trigger.
  expect(document.activeElement).not.toBe(trigger);
});

test("Enter on the trigger while the menu is open closes it (true toggle)", async () => {
  const { bridge } = bridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  const trigger = screen.getByTestId("launcher-trigger");
  await fireEvent.click(trigger);
  expect(screen.queryByTestId("launcher-menu")).not.toBeNull();
  await fireEvent.keyDown(trigger, { key: "Enter" });
  expect(screen.queryByTestId("launcher-menu")).toBeNull();
});

/** A bound bridge over a live `SvelteMap`, so mutating the returned map in place after render is
 * observed by `LauncherMenu`'s `panels = $derived(...)` — a plain `Map` (as `bridgeWith` above
 * builds) does NOT trigger that re-derive on an in-place `.delete()`, only on `PanelsBridge`
 * rebinding to a different `metaMap` reference entirely. Empirically confirmed while writing the
 * two tests below: swapping this back to a plain `Map` makes both fail (the menu never reacts to
 * the mutation), so the `SvelteMap` is load-bearing, not incidental.
 * @param meta The initial `[id, PanelMeta]` entries.
 * @returns The bound bridge plus the live `SvelteMap` backing its `metaMap`.
 * @example
 * ```
 * // private test helper; not part of the public API
 * const { bridge, live } = reactiveBridgeWith(META);
 * ```
 */
function reactiveBridgeWith(meta: [string, PanelMeta][]): { bridge: PanelsBridge; live: SvelteMap<string, PanelMeta> } {
  const live = new SvelteMap(meta);
  const bridge = new PanelsBridge(silentLogger);
  const impl: PanelsApi & PanelsChipsView = {
    open: () => {},
    close: () => {},
    focus: () => {},
    toggle: () => {},
    isOpen: () => false,
    restore: () => {},
    place: () => {}, position: () => ({ state: "closed" as const }),
    resetLayout: () => {},
    onResized: () => () => {},
    layouts: { list: () => [], save: () => {}, load: () => {}, remove: () => {}, subscribe: () => () => {} },
    revealAnchor: () => false,
    minimized: [],
    metaMap: live,
  };
  bridge.bind(impl);
  return { bridge, live };
}

test("a live module unload removing the FOCUSED item's panel closes the menu and recovers focus to the trigger", async () => {
  const { bridge, live } = reactiveBridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  const trigger = screen.getByTestId("launcher-trigger");
  await fireEvent.click(trigger);
  const chatItem = screen.getByTestId("launcher-item-chat:panel");
  chatItem.focus();
  expect(document.activeElement).toBe(chatItem);

  // Simulates a live module uninstall dropping the focused item's panel out of metaMap.
  live.delete("chat:panel");
  await tick();

  expect(screen.queryByTestId("launcher-menu")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(document.activeElement).not.toBe(document.body);
});

test("removing a DIFFERENT (non-focused) item's panel leaves the menu open and focus untouched", async () => {
  const { bridge, live } = reactiveBridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  const chatItem = screen.getByTestId("launcher-item-chat:panel");
  chatItem.focus();
  expect(document.activeElement).toBe(chatItem);

  // A different item's panel disappears; focus never moves to <body>, so the narrow
  // "focused item disappeared" condition must not fire.
  live.delete("assets:panel");
  await tick();

  expect(screen.queryByTestId("launcher-menu")).not.toBeNull();
  expect(document.activeElement).toBe(chatItem);
});

test("an open panel's item shows a check mark and a hide title; a closed one a blank mark and an open title", async () => {
  const { bridge, openIds } = bridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  const item = screen.getByTestId("launcher-item-chat:panel");
  const mark = (): string => item.querySelector(".sc-launcher-check")?.textContent?.trim() ?? "missing";
  expect(mark()).toBe("");
  expect(item.getAttribute("title")).toBe("topbar.launcher.openPanel");

  openIds.add("chat:panel");
  await tick();
  expect(mark()).toBe("✓");
  expect(item.getAttribute("title")).toBe("topbar.launcher.hidePanel");
});

test("each panel item shows its action as visible text: Hide while open, Open while closed", async () => {
  const { bridge, openIds } = bridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  const item = screen.getByTestId("launcher-item-chat:panel");
  const action = (): string => item.querySelector(".sc-launcher-action")?.textContent?.trim() ?? "missing";
  expect(action()).toBe("topbar.launcher.open");

  openIds.add("chat:panel");
  await tick();
  expect(action()).toBe("topbar.launcher.hide");
});

test("a launcher item's aria-checked reflects the bridge's live open state", async () => {
  const { bridge, openIds } = bridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  const item = screen.getByTestId("launcher-item-chat:panel");
  expect(item.getAttribute("aria-checked")).toBe("false");

  // Mutating the bridge's open-state directly (no click) proves the attribute reads
  // `ctx.panels.isOpen` reactively, not a locally-tracked click count.
  openIds.add("chat:panel");
  await tick();
  expect(item.getAttribute("aria-checked")).toBe("true");

  openIds.delete("chat:panel");
  await tick();
  expect(item.getAttribute("aria-checked")).toBe("false");
});

test("the trigger's aria-controls references the open menu's id", async () => {
  const { bridge } = bridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  const trigger = screen.getByTestId("launcher-trigger");
  expect(trigger.getAttribute("aria-controls")).toBeNull();
  await fireEvent.click(trigger);
  const menu = screen.getByTestId("launcher-menu");
  expect(trigger.getAttribute("aria-controls")).toBe(menu.id);
  expect(menu.id).toBeTruthy();
});

test("the menu ends with a Reset layout item after the panel items", async () => {
  const { bridge } = bridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  const reset = screen.getByTestId("launcher-reset-layout");
  expect(reset.getAttribute("role")).toBe("menuitem");
  expect(reset.textContent).toContain("panels.resetLayout");
  const items = [...screen.getByTestId("launcher-menu").querySelectorAll("button")];
  expect(items[items.length - 1]).toBe(reset);
});

test("Reset layout asks for confirmation first, and a declined dialog resets nothing", async () => {
  vi.mocked(confirmDialog).mockReset();
  vi.mocked(confirmDialog).mockResolvedValueOnce(false);
  const { bridge, resets } = bridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  await fireEvent.click(screen.getByTestId("launcher-reset-layout"));
  await vi.waitFor(() => expect(confirmDialog).toHaveBeenCalledTimes(1));
  expect(confirmDialog).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      titleKey: "panels.resetLayoutTitle",
      messageKey: "panels.resetLayoutConfirm",
      confirmLabelKey: "panels.resetLayout",
      cancelLabelKey: "panels.resetLayoutCancel",
      danger: true,
    }),
  );
  await tick();
  expect(resets).toEqual([]);
  expect(screen.queryByTestId("launcher-menu")).toBeNull();
});

test("a confirmed Reset layout restores the default arrangement through the bridge", async () => {
  vi.mocked(confirmDialog).mockReset();
  vi.mocked(confirmDialog).mockResolvedValue(true);
  const { bridge, resets } = bridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  await fireEvent.click(screen.getByTestId("launcher-reset-layout"));
  await vi.waitFor(() => expect(resets).toHaveLength(1));
});

test("ArrowDown walks from the last panel item through Save layout and the saved layouts to Reset layout", async () => {
  const { bridge } = bridgeWith(META, ["Mock layout"]);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  for (const [from, to] of [
    ["launcher-item-assets:panel", "launcher-save-layout"],
    ["launcher-save-layout", "launcher-layout-Mock layout"],
    ["launcher-layout-Mock layout", "launcher-reset-layout"],
  ]) {
    const item = screen.getByTestId(from);
    item.focus();
    await fireEvent.keyDown(item, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTestId(to));
  }
});

test("a launcher item draws a curated icon name as an svg and any other icon as text", async () => {
  const { bridge } = bridgeWith([
    ["a:panel", { icon: "audio", labelKey: "a.tab" }],
    ["b:panel", { icon: "B", labelKey: "b.tab" }],
  ]);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  expect(screen.getByTestId("launcher-item-a:panel").querySelector(".sc-launcher-icon svg")).not.toBeNull();
  const text = screen.getByTestId("launcher-item-b:panel").querySelector(".sc-launcher-icon")!;
  expect(text.querySelector("svg")).toBeNull();
  expect(text.textContent).toBe("B");
});

test("the Layouts group lists the saved names and choosing one loads it", async () => {
  const { bridge, layoutCalls } = bridgeWith(META, ["Mock layout", "Mock other"]);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  expect(screen.getByTestId("launcher-layout-Mock layout")).toBeTruthy();
  expect(screen.getByTestId("launcher-layout-Mock other")).toBeTruthy();

  await fireEvent.click(screen.getByTestId("launcher-layout-Mock layout"));

  expect(layoutCalls).toEqual(["load:Mock layout"]);
  expect(screen.queryByTestId("launcher-menu")).toBeNull();
});

test("Save layout asks for a name and saves the layout under it", async () => {
  vi.mocked(promptDialog).mockResolvedValueOnce("Mock layout");
  const { bridge, layoutCalls } = bridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));

  await fireEvent.click(screen.getByTestId("launcher-save-layout"));
  await vi.waitFor(() => expect(layoutCalls).toEqual(["save:Mock layout"]));
});

test("a cancelled name prompt saves nothing", async () => {
  vi.mocked(promptDialog).mockResolvedValueOnce(null);
  const { bridge, layoutCalls } = bridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  await fireEvent.click(screen.getByTestId("launcher-save-layout"));
  await vi.waitFor(() => expect(promptDialog).toHaveBeenCalled());
  expect(layoutCalls).toEqual([]);
});

test("a save the panel manager refuses shows a warning notice", async () => {
  vi.mocked(promptDialog).mockResolvedValueOnce("Mock extra");
  const notify = vi.fn(() => ({ dismiss() {} }));
  const { bridge } = bridgeWith(META, ["Mock layout"], 1);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge, notify }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  await fireEvent.click(screen.getByTestId("launcher-save-layout"));
  await vi.waitFor(() => expect(notify).toHaveBeenCalledWith("panels.layoutLimit", "warning"));
});

test("a saved layout's menu deletes it after a confirmation", async () => {
  vi.mocked(confirmDialog).mockResolvedValueOnce(true);
  const { bridge, layoutCalls } = bridgeWith(META, ["Mock layout"]);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  await fireEvent.click(screen.getByTestId("launcher-layout-menu-Mock layout").querySelector("button")!);
  await fireEvent.click(await screen.findByTestId("context-menu-item-delete"));
  await vi.waitFor(() => expect(layoutCalls).toEqual(["remove:Mock layout"]));
});

test("the launcher lists the panels under Play, Content and Settings headings, then ungrouped panels, then Layouts", async () => {
  const { bridge } = bridgeWith([
    ["mod:panel", { icon: "m", labelKey: "mod.tab" }],
    ["settings:panel", { icon: "settings", labelKey: "settings.userTab", group: "settings" }],
    ["actors:panel", { icon: "actors", labelKey: "actors.tab", group: "content" }],
    ["chat:panel", { icon: "chat", labelKey: "chat.tab", group: "play" }],
    ["notes:panel", { icon: "notes", labelKey: "notes.tab", group: "content" }],
  ]);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  const menu = screen.getByTestId("launcher-menu");
  const headings = [...menu.querySelectorAll(".sc-launcher-heading")].map((h) => h.textContent);
  expect(headings).toEqual(["topbar.group.play", "topbar.group.content", "topbar.group.settings", "panels.layouts"]);
  const order = [...menu.querySelectorAll("[data-testid^='launcher-item-'], .sc-launcher-heading")].map(
    (e) => e.getAttribute("data-testid") ?? e.textContent,
  );
  expect(order).toEqual([
    "topbar.group.play",
    "launcher-item-chat:panel",
    "topbar.group.content",
    "launcher-item-actors:panel",
    "launcher-item-notes:panel",
    "topbar.group.settings",
    "launcher-item-settings:panel",
    "launcher-item-mod:panel",
    "panels.layouts",
  ]);
});

test("a group with no panel draws no heading", async () => {
  const { bridge } = bridgeWith([["chat:panel", { icon: "chat", labelKey: "chat.tab", group: "play" }]]);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  const headings = [...screen.getByTestId("launcher-menu").querySelectorAll(".sc-launcher-heading")].map((h) => h.textContent);
  expect(headings).toEqual(["topbar.group.play", "panels.layouts"]);
});

test("an open sheet is listed under its live title and follows a rename", async () => {
  let name = "Mock Sword";
  const listeners = new Set<() => void>();
  const title = {
    get: () => name,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  const { bridge } = bridgeWith([
    ["chat:panel", { icon: "chat", labelKey: "chat.tab", group: "play" }],
    ["sheet:doc-1", { icon: "sheet", labelKey: "sheets.title", title }],
    ["sheet:doc-2", { icon: "sheet", labelKey: "sheets.title" }],
  ]);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  expect(screen.getByTestId("launcher-item-sheet:doc-1").textContent).toContain("Mock Sword");
  expect(screen.getByTestId("launcher-item-sheet:doc-2").textContent).toContain("sheets.title");
  expect(screen.getByTestId("launcher-item-chat:panel").textContent).toContain("chat.tab");
  name = "Mock Blade";
  for (const fn of listeners) fn();
  await tick();
  expect(screen.getByTestId("launcher-item-sheet:doc-1").textContent).toContain("Mock Blade");
});

// jsdom applies no component styles, so the sizing rules are read from the source.
test("the menu sizes to its widest row and every row fills it without wrapping", () => {
  const rule = (selector: string): string =>
    launcherSource.match(new RegExp(`\\${selector}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
  const menu = rule(".sc-launcher-menu");
  expect(menu).toMatch(/width:\s*max-content\s*;/);
  expect(menu).toMatch(/min-width:\s*12rem\s*;/);
  expect(menu).toMatch(/max-width:\s*calc\(100vw/);
  const item = rule(".sc-launcher-item");
  expect(item).toMatch(/width:\s*100%\s*;/);
  expect(item).toMatch(/box-sizing:\s*border-box\s*;/);
  expect(item).toMatch(/white-space:\s*nowrap\s*;/);
});
