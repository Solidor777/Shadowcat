import { test, expect } from "vitest";
import { Grid } from "./grid";
import { parseLightingPayload } from "./lighting-payload";

const square = new Grid({ kind: "square", size: 100 });

test("tagged renderHints entries are narrowed and a bare string entry reads as no treatment", () => {
  const input = parseLightingPayload({
    mode: "masked", bands: [], lit: [{ scene: "s1", cell: 100, cells: [] }],
    renderHints: [{ kind: "colorWash", color: "#00aa00", opacity: 0.25 }, "desaturate", { kind: "custom", treatment: "t", params: { x: 1 } }],
  }, "s1", null, square);
  expect(input!.hints).toEqual([
    { kind: "colorWash", color: "#00aa00", opacity: 0.25 },
    { kind: "none" },
    { kind: "custom", treatment: "t", params: { x: 1 } },
  ]);
});

test("lit cells parse for the active scene and a non-masked or garbled payload fails safe", () => {
  const li = parseLightingPayload({
    mode: "masked", bands: [{ name: "bright", min: 0.67 }, { name: "dim", min: 0.34 }, { name: "dark", min: 0 }],
    renderHints: [{ kind: "desaturate" }],
    lit: [
      { scene: "s1", cell: 100, cells: [0, 0, 2, 0, 0] },      // active: dark band, hint "desaturate"
      { scene: "other", cell: 100, cells: [9, 9, 0, 0, -1] },  // other scene: dropped
    ],
  }, "s1", null, square);
  expect(li).not.toBeNull();
  expect(li!.cell).toBe(100);
  expect(li!.cells).toEqual([
    { i: 0, j: 0, band: 2, tint: 0, hint: 0, corners: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] },
  ]);
  expect(li!.hints).toEqual([{ kind: "desaturate" }]);
  expect(li!.bands).toEqual([{ name: "bright", min: 0.67 }, { name: "dim", min: 0.34 }, { name: "dark", min: 0 }]);
  expect(parseLightingPayload({ mode: "all" }, "s1", null, square)).toBeNull();
  expect(parseLightingPayload({ mode: "masked", lit: "garbage" }, "s1", null, square)).toBeNull();
  expect(parseLightingPayload(null, "s1", null, square)).toBeNull();
});

test("lit groups are filtered to the viewed level on the same scene", () => {
  const li = parseLightingPayload({
    mode: "masked",
    bands: [],
    renderHints: [],
    lit: [
      { scene: "s1", level: "l1", cell: 100, cells: [0, 0, 0, 0, -1] },
      { scene: "s1", level: "l2", cell: 100, cells: [5, 5, 0, 0, -1] },
    ],
  }, "s1", "l1", square);
  expect(li).not.toBeNull();
  // The "l2" group's cell (5,5) never reaches the lighting overlay; only "l1"'s (0,0) does.
  expect(li!.cells).toEqual([
    { i: 0, j: 0, band: 0, tint: 0, hint: -1, corners: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] },
  ]);
});
