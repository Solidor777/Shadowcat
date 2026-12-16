import { test, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/svelte";
import { DocumentStore } from "@shadowcat/core";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import ToolRail from "./ToolRail.svelte";
import { buildWorldSettingsDoc } from "@shadowcat/core/test";

// `sizeClass()` reads `matchMedia` once at module load, so the compact stub must exist first.
vi.hoisted(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
});

afterEach(cleanup);

test("the compact strip keeps the paused note as visible text", () => {
  const docs = new DocumentStore();
  docs.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create", doc: buildWorldSettingsDoc("w1", { session: { paused: true, pauseAudio: false } }) }],
  });
  render(ToolRail, { context: setAppContextForTest({ role: "player", documents: docs }) });
  expect(screen.getByTestId("moves-paused-note").textContent).toBe("tools.paused");
});

test("the compact strip is one Tab stop and ArrowRight moves focus to the next tool", async () => {
  render(ToolRail, { context: setAppContextForTest({ role: "gm" }) });
  const buttons = [...screen.getByRole("toolbar").querySelectorAll<HTMLElement>(":scope > button")];
  expect(buttons.filter((b) => b.getAttribute("tabindex") === "0")).toHaveLength(1);
  buttons[0]!.focus();
  await fireEvent.keyDown(buttons[0]!, { key: "ArrowRight" });
  expect(document.activeElement).toBe(buttons[1]);
});
