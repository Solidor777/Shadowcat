import { describe, it, expect } from "vitest";
import { edgeArrows } from "./edgeArrows";

const view = { w: 800, h: 600 };
const identity = { x: 0, y: 0, scale: 1 };
const box = (x: number, y: number, id = "t") => ({ id, x, y, w: 50, h: 50 });

describe("edgeArrows", () => {
  it("gives no arrow for a box on screen", () => {
    expect(edgeArrows([box(400, 300)], identity, view)).toEqual([]);
  });

  it("points right at a box off the right edge, 22px inside it", () => {
    expect(edgeArrows([box(1000, 300)], identity, view)).toEqual([{ id: "t", angle: 0, x: 778, y: 300 }]);
  });

  it("points down at a box below the viewport", () => {
    const [arrow] = edgeArrows([box(400, 1000)], identity, view);
    expect(arrow.angle).toBeCloseTo(Math.PI / 2);
    expect(arrow.x).toBeCloseTo(400);
    expect(arrow.y).toBeCloseTo(578);
  });

  it("gives no arrow for a box that straddles an edge", () => {
    expect(edgeArrows([box(790, 300)], identity, view)).toEqual([]);
  });

  it("follows the camera offset: panning right puts the box off the left edge", () => {
    const [arrow] = edgeArrows([box(400, 300)], { x: -600, y: 0, scale: 1 }, view);
    expect(arrow.angle).toBeCloseTo(Math.PI);
    expect(arrow.x).toBeCloseTo(22);
  });

  it("never yields NaN at a zero-size viewport", () => {
    const arrows = edgeArrows([box(-100, 0, "a"), box(0, -100, "b"), box(-100, -100, "c")], identity, { w: 0, h: 0 });
    expect(arrows).toHaveLength(3);
    for (const arrow of arrows) {
      expect(Number.isNaN(arrow.x) || Number.isNaN(arrow.y) || Number.isNaN(arrow.angle)).toBe(false);
    }
  });
});
