import { render, screen, cleanup, fireEvent } from "@testing-library/svelte";
import { test, expect, afterEach } from "vitest";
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

test("with no panel shown there is no close control", () => {
  mount(null);
  expect(screen.queryByTestId("compact-close")).toBeNull();
});
