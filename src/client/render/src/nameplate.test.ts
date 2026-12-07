import { describe, test, expect } from "vitest";
import { nameplateClearance } from "./index";
import { nameplateMetrics } from "./nameplate";

describe("nameplate size", () => {
  test("nameplateClearance is the nameplate pill's height plus its gap", () => {
    expect(nameplateClearance(40, 40)).toBeCloseTo(17.6);
    expect(nameplateClearance(100, 100)).toBeCloseTo(26.96);
  });
  test("nameplateMetrics keeps the current font size formula", () => {
    expect(nameplateMetrics(40, 40).fontSize).toBe(12);
    expect(nameplateMetrics(100, 100).fontSize).toBeCloseTo(19.2);
  });
});
