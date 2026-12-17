import { render, screen, cleanup, fireEvent } from "@testing-library/svelte";
import { test, expect, afterEach } from "vitest";
import { applyOp, defaultLayout } from "./layout/tree";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import CompactSwitcher from "./CompactSwitcher.svelte";

afterEach(() => cleanup());

/** Renders the switcher with two panels and the given open view; `onClose` receives the closed panel id. */
function mount(activeView: string | null, onClose: (id: string) => void = () => {}) {
  render(CompactSwitcher, {
    props: {
      order: ["chat", "assets"],
      activeView,
      meta: new Map([
        ["chat", { labelKey: "chat.title", icon: "C" }],
        ["assets", { labelKey: "assets.title", icon: "A" }],
      ]) as never,
      slotFor: () => document.createElement("div"),
      release: () => {},
      onSwitch: () => {},
      onClose,
    },
    context: setAppContextForTest(),
  });
}

test("the open view's tab is marked selected and the others are not", () => {
  mount("assets");
  expect(screen.getByTestId("compact-switch-assets").getAttribute("aria-selected")).toBe("true");
  expect(screen.getByTestId("compact-switch-chat").getAttribute("aria-selected")).toBe("false");
});

test("the switcher covers the map only while a panel is open", () => {
  mount("assets");
  expect(document.querySelector(".compact-switcher")!.classList.contains("open")).toBe(true);
  cleanup();
  mount(null);
  expect(document.querySelector(".compact-switcher")!.classList.contains("open")).toBe(false);
});

test("the switcher tabs take the shared selected look, not the ghost button", () => {
  mount("assets");
  expect(screen.getByTestId("compact-switch-assets").classList.contains("btn-ghost")).toBe(false);
});

test("a switcher tab draws a curated icon name as an svg and any other icon as text", () => {
  render(CompactSwitcher, {
    props: {
      order: ["chat", "assets"],
      activeView: null,
      meta: new Map([
        ["chat", { labelKey: "chat.title", icon: "audio" }],
        ["assets", { labelKey: "assets.title", icon: "A" }],
      ]) as never,
      slotFor: () => document.createElement("div"),
      release: () => {},
      onSwitch: () => {},
      onClose: () => {},
    },
    context: setAppContextForTest(),
  });
  expect(screen.getByTestId("compact-switch-chat").querySelector("svg")).not.toBeNull();
  expect(screen.getByTestId("compact-switch-assets").querySelector("svg")).toBeNull();
  expect(screen.getByTestId("compact-switch-assets").textContent).toBe("A");
});

test("the shown panel gets a close control that closes that panel", async () => {
  const closed: string[] = [];
  mount("assets", (id) => closed.push(id));
  const btn = screen.getByTestId("compact-close");
  expect(btn.getAttribute("aria-label")).toBe("panels.close");
  expect(btn.querySelector("svg")).not.toBeNull();
  await fireEvent.click(btn);
  expect(closed).toEqual(["assets"]);
});

test("pressing the close control and applying the close op changes the rendered view", async () => {
  let layout = defaultLayout([
    { id: "chat", placement: { kind: "docked", zone: "right" } },
    { id: "assets", placement: { kind: "docked", zone: "right" } },
  ]);
  layout = applyOp(layout, { op: "compactView", id: "assets" });
  const slots = new Map([
    ["chat", document.createElement("div")],
    ["assets", document.createElement("div")],
  ]);
  const meta = new Map([
    ["chat", { labelKey: "chat.title", icon: "C" }],
    ["assets", { labelKey: "assets.title", icon: "A" }],
  ]) as never;
  const { rerender } = render(CompactSwitcher, {
    props: {
      order: layout.compact.order,
      activeView: layout.compact.activeView,
      meta,
      slotFor: (id: string) => slots.get(id)!,
      release: () => {},
      onSwitch: () => {},
      onClose: () => {},
    },
    context: setAppContextForTest(),
  });
  expect(screen.getByTestId("compact-switch-assets").getAttribute("aria-selected")).toBe("true");

  await rerender({
    onClose: (id: string) => {
      layout = applyOp(layout, { op: "close", id });
    },
  });
  await fireEvent.click(screen.getByTestId("compact-close"));
  await rerender({ order: layout.compact.order, activeView: layout.compact.activeView });

  expect(layout.compact.activeView).toBe("chat");
  expect(screen.getByTestId("compact-switch-chat").getAttribute("aria-selected")).toBe("true");
  expect(screen.getByTestId("compact-switch-assets").getAttribute("aria-selected")).toBe("false");
});

test("with no panel shown there is no close control", () => {
  mount(null);
  expect(screen.queryByTestId("compact-close")).toBeNull();
});

test("a switcher tab is named by the panel's live title, not its generic label", () => {
  render(CompactSwitcher, {
    props: {
      order: ["sheet:a", "sheet:b"],
      activeView: "sheet:a",
      meta: new Map([
        ["sheet:a", { labelKey: "sheets.title", icon: "fileText", title: { get: () => "Mock Goblin", subscribe: () => () => {} } }],
        ["sheet:b", { labelKey: "sheets.title", icon: "fileText", title: { get: () => "Mock Orc", subscribe: () => () => {} } }],
      ]) as never,
      slotFor: () => document.createElement("div"),
      release: () => {},
      onSwitch: () => {},
      onClose: () => {},
    },
    context: setAppContextForTest(),
  });
  expect(screen.getByTestId("compact-switch-sheet:a").getAttribute("aria-label")).toBe("Mock Goblin");
  expect(screen.getByTestId("compact-switch-sheet:b").getAttribute("title")).toBe("Mock Orc");
});
