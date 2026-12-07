// @vitest-environment node
import { describe, expect, it } from "vitest";
import { centerOf, describeElement, insideViewport, keyboardOverlap, wheelDeltaToward } from "./geometry";

describe("walk geometry", () => {
  it("puts a field under the estimated keyboard when its bottom passes the keyboard top", () => {
    const vp = { width: 834, height: 1194 };
    const low = keyboardOverlap({ x: 10, y: 1000, width: 200, height: 40 }, vp, 0.3);
    expect(low.covered).toBe(true);
    expect(low.fieldBottom).toBe(1040);
    expect(low.keyboardTop).toBeCloseTo(835.8, 6);
    expect(keyboardOverlap({ x: 10, y: 100, width: 200, height: 40 }, vp, 0.3).covered).toBe(false);
    expect(keyboardOverlap({ x: 10, y: 1000, width: 200, height: 40 }, vp, 0).covered).toBe(false);
  });

  it("wheels toward a point outside the viewport and not at all inside it", () => {
    const vp = { width: 1366, height: 768 };
    expect(wheelDeltaToward({ x: 10, y: 2000 }, vp)).toBe(400);
    expect(wheelDeltaToward({ x: 10, y: 800 }, vp)).toBe(72);
    expect(wheelDeltaToward({ x: 10, y: -50 }, vp)).toBe(-90);
    expect(wheelDeltaToward({ x: 10, y: 300 }, vp)).toBe(0);
    expect(insideViewport({ x: 1366, y: 10 }, vp)).toBe(false);
    expect(centerOf({ x: 10, y: 20, width: 100, height: 40 })).toEqual({ x: 60, y: 40 });
  });

  it("names a covering element by its test id, else by its first class", () => {
    expect(describeElement({ tag: "DIV", testId: "tour-card", className: "card wide" })).toBe('div[data-testid="tour-card"]');
    expect(describeElement({ tag: "div", testId: null, className: "toast error" })).toBe("div.toast");
    expect(describeElement({ tag: "section", testId: null, className: "  " })).toBe("section");
    expect(describeElement({ tag: "div", testId: "", className: null })).toBe("div");
  });
});
