// @vitest-environment node
import { test, expect } from "vitest";
import { detectGridPeriod, GRID_AXIS_AGREEMENT } from "./gridDetect";
import { drawnGrid as drawn, noisePicture as noise } from "./__fixtures__/gridPictures";

/** Whether a found period is within the agreement tolerance of the true one.
 * @param found The detected period.
 * @param truth The drawn period.
 * @returns `true` when close enough.
 */
function near(found: number | null, truth: number): boolean {
  return found !== null && Math.abs(found - truth) / truth <= GRID_AXIS_AGREEMENT;
}

test("a drawn square grid gives its cell size", () => {
  expect(near(detectGridPeriod(drawn(640, 480, { px: 64, py: 64 })), 64)).toBe(true);
});

test("a grid whose cell size is not a whole number of pixels gives that size", () => {
  expect(near(detectGridPeriod(drawn(700, 500, { px: 37.5, py: 37.5 })), 37.5)).toBe(true);
});

test("a small cell and a wide picture still give the cell size", () => {
  expect(near(detectGridPeriod(drawn(1200, 400, { px: 20, py: 20 })), 20)).toBe(true);
});

test("a noise picture gives no answer", () => {
  expect(detectGridPeriod(noise(600, 400))).toBeNull();
});

test("a grid on one axis only gives no answer", () => {
  expect(detectGridPeriod(drawn(640, 480, { px: 64, py: null }))).toBeNull();
  expect(detectGridPeriod(drawn(640, 480, { px: null, py: 64 }))).toBeNull();
});

test("two axes that disagree give no answer", () => {
  expect(detectGridPeriod(drawn(640, 480, { px: 40, py: 64 }))).toBeNull();
});

test("a plain flat picture gives no answer", () => {
  expect(detectGridPeriod({ width: 300, height: 300, data: new Uint8Array(300 * 300).fill(120) })).toBeNull();
});
