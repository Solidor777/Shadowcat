// @vitest-environment node
import { test, expect, it, vi, afterEach } from "vitest";
import { boundsForPicture } from "@shadowcat/core";
import { applyGridKey, gridDraftChanges, startHoldRepeat, GRID_EDIT_KEYS, GRID_KEY_BINDINGS, HOLD_DELAY_MS, HOLD_INTERVAL_MS, type GridDraft, type GridEditKey } from "./gridEdit";

const START: GridDraft = { size: 100, offsetX: 20, offsetY: 30, scale: 1 };

afterEach(() => vi.useRealTimers());

it.each<[GridEditKey, Partial<GridDraft>, Partial<GridDraft>]>([
  ["left", { offsetX: 19 }, { offsetX: 10 }],
  ["right", { offsetX: 21 }, { offsetX: 30 }],
  ["up", { offsetY: 29 }, { offsetY: 20 }],
  ["down", { offsetY: 31 }, { offsetY: 40 }],
  ["sizeUp", { size: 101 }, { size: 105 }],
  ["sizeDown", { size: 99 }, { size: 95 }],
  ["scaleUp", { scale: 1.01 }, { scale: 1.05 }],
  ["scaleDown", { scale: 0.99 }, { scale: 0.95 }],
])("%s changes only its field, by 1 step plain and the large step with Shift", (key, small, big) => {
  expect(applyGridKey(START, key, false)).toEqual({ ...START, ...small });
  expect(applyGridKey(START, key, true)).toEqual({ ...START, ...big });
});

test("a scale step lands on the rounded percentage, with no floating-point residue", () => {
  let draft = START;
  for (let i = 0; i < 7; i++) draft = applyGridKey(draft, "scaleUp", false);
  expect(draft.scale).toBe(1.07);
});

test("the cell size never goes below 1 and the scale stays within 0.1 to 10", () => {
  expect(applyGridKey({ ...START, size: 3 }, "sizeDown", true).size).toBe(1);
  expect(applyGridKey({ ...START, scale: 0.12 }, "scaleDown", true).scale).toBe(0.1);
  expect(applyGridKey({ ...START, scale: 9.98 }, "scaleUp", true).scale).toBe(10);
});

test("GRID_EDIT_KEYS names every key once", () => {
  expect([...GRID_EDIT_KEYS].sort()).toEqual(["down", "left", "right", "scaleDown", "scaleUp", "sizeDown", "sizeUp", "up"]);
});

test("gridDraftChanges lists only the changed fields, with the stored pre-image", () => {
  const stored = { size: 100, backgroundOffset: null, backgroundScale: null };
  expect(gridDraftChanges(stored, { size: 100, offsetX: 0, offsetY: 0, scale: 1 })).toEqual([]);
  expect(gridDraftChanges(stored, { size: 105, offsetX: 5, offsetY: 0, scale: 1 })).toEqual([
    { path: "/engine/grid/size", old: 100, value: 105 },
    { path: "/engine/backgroundOffset", old: null, value: { x: 5, y: 0 } },
  ]);
  const placed = { size: 70, backgroundOffset: { x: 3, y: 4 }, backgroundScale: 1.1 };
  expect(gridDraftChanges(placed, { size: 70, offsetX: 3, offsetY: 4, scale: 1.2 })).toEqual([
    { path: "/engine/backgroundScale", old: 1.1, value: 1.2 },
  ]);
});

test("gridDraftChanges rewrites the bounds to cover the picture as the draft draws it", () => {
  const stored = { size: 100, kind: "square", bounds: { width: 14, height: 11 } };
  const picture = { width: 1400, height: 1050 };
  // 1400 px at size 70 is 20 cells, 1050 px is 15.
  expect(gridDraftChanges(stored, { size: 70, offsetX: 0, offsetY: 0, scale: 1 }, picture)).toEqual([
    { path: "/engine/grid/size", old: 100, value: 70 },
    { path: "/engine/bounds", old: { width: 14, height: 11 }, value: { width: 20, height: 15 } },
  ]);
  // Drawn at 1.5x from offset (10, 0): the far edge is 10 + 2100 and 1575, so 22 by 16 cells.
  expect(gridDraftChanges(stored, { size: 100, offsetX: 10, offsetY: 0, scale: 1.5 }, picture)).toEqual([
    { path: "/engine/backgroundOffset", old: null, value: { x: 10, y: 0 } },
    { path: "/engine/backgroundScale", old: null, value: 1.5 },
    { path: "/engine/bounds", old: { width: 14, height: 11 }, value: { width: 22, height: 16 } },
  ]);
  // Hex grids size through the shared hex formula.
  const hex = gridDraftChanges({ ...stored, kind: "hex" }, { size: 70, offsetX: 0, offsetY: 0, scale: 1 }, picture);
  expect(hex.at(-1)).toEqual({ path: "/engine/bounds", old: { width: 14, height: 11 }, value: boundsForPicture(1400, 1050, { kind: "hex", size: 70 }) });
});

test("gridDraftChanges leaves the bounds alone without a picture, without a change, or when they already cover it", () => {
  const stored = { size: 100, kind: "square", bounds: { width: 14, height: 11 } };
  const picture = { width: 1400, height: 1050 };
  expect(gridDraftChanges(stored, { size: 70, offsetX: 0, offsetY: 0, scale: 1 }, null)).toEqual([{ path: "/engine/grid/size", old: 100, value: 70 }]);
  expect(gridDraftChanges(stored, { size: 100, offsetX: 0, offsetY: 0, scale: 1 }, picture)).toEqual([]);
  expect(gridDraftChanges(stored, { size: 100.4, offsetX: 0, offsetY: 0, scale: 1 }, picture)).toEqual([{ path: "/engine/grid/size", old: 100, value: 100.4 }]);
});

test("startHoldRepeat steps after the hold delay and then at the interval, until stopped", () => {
  vi.useFakeTimers();
  const step = vi.fn();
  const stop = startHoldRepeat(step);
  vi.advanceTimersByTime(HOLD_DELAY_MS - 1);
  expect(step).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(step).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(HOLD_INTERVAL_MS * 3);
  expect(step).toHaveBeenCalledTimes(4);
  stop();
  vi.advanceTimersByTime(HOLD_INTERVAL_MS * 5);
  expect(step).toHaveBeenCalledTimes(4);
});

test("GRID_KEY_BINDINGS has a plain and a Shift binding per step, with distinct ids and combos", () => {
  expect(GRID_KEY_BINDINGS).toHaveLength(16);
  expect(new Set(GRID_KEY_BINDINGS.map((b) => b.id)).size).toBe(16);
  expect(new Set(GRID_KEY_BINDINGS.map((b) => b.combo)).size).toBe(16);
  expect(GRID_KEY_BINDINGS.filter((b) => b.big).every((b) => b.combo.startsWith("Shift+"))).toBe(true);
  expect(GRID_KEY_BINDINGS.find((b) => b.key === "scaleUp" && !b.big)?.combo).toBe("Period");
});
