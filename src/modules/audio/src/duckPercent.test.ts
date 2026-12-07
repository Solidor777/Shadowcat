import { describe, it, expect } from "vitest";
import { duckPercent } from "./duckPercent";

describe("duckPercent", () => {
  it("duckPercent turns a 0 to 1 gain into a whole percentage", () => {
    expect(duckPercent(1)).toBe(100);
    expect(duckPercent(0.35)).toBe(35);
    expect(duckPercent(0.333)).toBe(33);
    expect(duckPercent(0)).toBe(0);
  });
});
