import { describe, it, expect } from "vitest";
import { contrastRatio, highlightColorFor, readableNumberColor, relativeLuminance } from "./dieColors";

describe("dieColors", () => {
  it("relativeLuminance runs from black to white", () => {
    expect(relativeLuminance("#000000")).toBe(0);
    expect(relativeLuminance("#ffffff")).toBeCloseTo(1, 5);
    expect(relativeLuminance("#fff")).toBeCloseTo(1, 5);
  });

  it("contrastRatio of black on white is 21", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 3);
  });

  it.each(["#202830", "#2d6ee8", "#8a1c1c", "#000000"])("dark or saturated body %s gets light numbers", (body) => {
    expect(readableNumberColor(body)).toBe("#ffffff");
  });

  it.each(["#e8e8e8", "#ffffff", "#7df9ff", "#ffd23f", "#9be39b"])("light body %s gets dark numbers", (body) => {
    expect(readableNumberColor(body)).toBe("#000000");
  });

  it("the number colour reaches a contrast of 4.5 on bodies across the range", () => {
    for (let v = 0; v <= 255; v += 5) {
      for (const [r, g, b] of [[v, v, v], [v, 0, 0], [0, v, 0], [0, 0, v], [v, v, 0], [0, v, v], [v, 0, v], [v, 128, 255 - v]]) {
        const body = "#" + [r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("");
        expect(contrastRatio(body, readableNumberColor(body)), body).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("the highlight is the one farther from the body, and its number is readable", () => {
    expect(highlightColorFor("#2d6ee8")).toBe("#ffd23f");
    expect(highlightColorFor("#ffd23f")).toBe("#7df9ff");
    expect(highlightColorFor("#7df9ff")).toBe("#ffd23f");
    for (const body of ["#e8e8e8", "#202830", "#2d6ee8", "#ffd23f", "#7df9ff", "#ff0000"]) {
      const lit = highlightColorFor(body);
      expect(contrastRatio(lit, readableNumberColor(lit))).toBeGreaterThanOrEqual(7);
    }
  });
});
