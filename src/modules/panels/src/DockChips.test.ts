import { test, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { i18n } from "@shadowcat/ui-kit";
import DockChips from "./DockChips.svelte";

afterEach(() => cleanup());

// The default test `t` (`(k) => k`, no interpolation) can't prove the
// fallback is a real translated string rather than the raw id — use the
// real catalog-backed `i18n.t`, mirroring `PanelHost.test`'s live-region
// tests.
test("DockChips shows a translated fallback for an id missing from meta, not the raw id", () => {
  const context = setAppContextForTest({ t: (k, p) => i18n.t(k, p) });
  render(DockChips, {
    props: { minimized: ["unregistered-id"], meta: new Map(), onRestore: () => {} },
    context,
  });

  const chip = screen.getByTestId("chip-unregistered-id");
  // The fallback legitimately embeds the id inside the translated message
  // (`panels.unknownPanel`) — the bug this guards against is the BARE raw
  // id standing in as the whole label, not the id's mere presence.
  expect(chip.textContent?.trim()).toBe("Unknown panel (unregistered-id)");
});

test("DockChips draws a curated icon name as an svg and any other icon as text", () => {
  render(DockChips, {
    props: {
      minimized: ["a", "b"],
      meta: new Map([
        ["a", { labelKey: "a.tab", icon: "audio" }],
        ["b", { labelKey: "b.tab", icon: "B" }],
      ]) as never,
      onRestore: () => {},
    },
    context: setAppContextForTest(),
  });
  expect(screen.getByTestId("chip-a").querySelector("svg")).not.toBeNull();
  expect(screen.getByTestId("chip-b").querySelector("svg")).toBeNull();
  expect(screen.getByTestId("chip-b").textContent).toContain("B");
});

test("DockChips names a panel by its live title, and follows a rename", async () => {
  let name = "Mock Goblin";
  const listeners = new Set<() => void>();
  const title = {
    get: () => name,
    subscribe: (cb: () => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
  render(DockChips, {
    props: { minimized: ["sheet:a"], meta: new Map([["sheet:a", { labelKey: "sheets.title", icon: "fileText", title }]]) as never, onRestore: () => {} },
    context: setAppContextForTest({ t: (k, p) => i18n.t(k, p) }),
  });
  const chip = screen.getByTestId("chip-sheet:a");
  expect(chip.textContent?.trim()).toBe("Mock Goblin");
  expect(chip.getAttribute("aria-label")).toBe(`${i18n.t("panels.restore")} Mock Goblin`);
  name = "Mock Orc";
  for (const cb of listeners) cb();
  await Promise.resolve();
  expect(chip.textContent?.trim()).toBe("Mock Orc");
});
