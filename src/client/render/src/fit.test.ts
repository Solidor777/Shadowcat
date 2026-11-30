import { describe, it, expect } from "vitest";
import { fitTransform, FIT_MIN_SCALE, FIT_MAX_SCALE } from "./fit";

describe("fitTransform", () => {
  it("fits a rect exactly inside the viewport minus the margins", () => {
    const t = fitTransform({ x: 0, y: 0, w: 1000, h: 500 }, { w: 1048, h: 548 });
    expect(t.scale).toBe(1);
  });

  it("clamps a huge rect to the minimum scale", () => {
    expect(fitTransform({ x: 0, y: 0, w: 10000, h: 10000 }, { w: 1280, h: 800 }).scale).toBe(FIT_MIN_SCALE);
  });

  it("clamps a tiny rect to the maximum scale", () => {
    expect(fitTransform({ x: 0, y: 0, w: 10, h: 10 }, { w: 1280, h: 800 }).scale).toBe(FIT_MAX_SCALE);
  });

  it("puts the rect's centre at the viewport centre", () => {
    const rect = { x: 300, y: 200, w: 400, h: 200 };
    const t = fitTransform(rect, { w: 1280, h: 800 });
    expect((rect.x + rect.w / 2) * t.scale + t.x).toBeCloseTo(640);
    expect((rect.y + rect.h / 2) * t.scale + t.y).toBeCloseTo(400);
  });
});
