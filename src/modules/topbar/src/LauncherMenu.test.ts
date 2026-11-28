import { test, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/svelte";
import { tick } from "svelte";
import { SvelteMap, SvelteSet } from "svelte/reactivity";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { PanelsBridge, confirmDialog } from "@shadowcat/ui-kit";
import { silentLogger, type PanelMeta } from "@shadowcat/core";
import type { PanelsApi, PanelsChipsView } from "@shadowcat/ui-kit";
import LauncherMenu from "./LauncherMenu.svelte";

vi.mock("@shadowcat/ui-kit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/ui-kit")>();
  return { ...actual, confirmDialog: vi.fn() };
});

afterEach(() => cleanup());

/** A bound bridge whose fake impl records toggle calls and exposes a fixed
 * metaMap — no `module-panels` import (seam boundary). */
function bridgeWith(
  meta: [string, PanelMeta][],
): { bridge: PanelsBridge; toggles: string[]; resets: number[]; openIds: SvelteSet<string> } {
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
    resetLayout: () => resets.push(resets.length),
    revealAnchor: () => false,
    minimized: [],
    metaMap: new Map(meta),
  };
  bridge.bind(impl);
  return { bridge, toggles, resets, openIds };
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
    resetLayout: () => {},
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

test("ArrowDown from the last panel item reaches Reset layout", async () => {
  const { bridge } = bridgeWith(META);
  render(LauncherMenu, { context: setAppContextForTest({ panels: bridge }) });
  await fireEvent.click(screen.getByTestId("launcher-trigger"));
  const last = screen.getByTestId("launcher-item-assets:panel");
  last.focus();
  await fireEvent.keyDown(last, { key: "ArrowDown" });
  expect(document.activeElement).toBe(screen.getByTestId("launcher-reset-layout"));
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
