import { test, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/svelte";
import { DocumentStore, buildWorldSettingsDoc } from "@shadowcat/core";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import ToolRail from "./ToolRail.svelte";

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
