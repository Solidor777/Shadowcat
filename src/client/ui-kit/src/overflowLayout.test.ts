// @vitest-environment node
import { describe, it, expect } from "vitest";
import { overflowLayout } from "./overflowLayout";

describe("overflowLayout", () => {
  it("shows labels when everything fits", () => {
    expect(overflowLayout(300, [100, 100], [40, 40], 40)).toEqual({ mode: "full", visible: 2 });
  });

  it("drops labels when only the icons fit", () => {
    expect(overflowLayout(150, [100, 100], [40, 40], 40)).toEqual({ mode: "icons", visible: 2 });
  });

  it("keeps the largest prefix beside the More button", () => {
    expect(overflowLayout(100, [100, 100, 100], [40, 40, 40], 40)).toEqual({ mode: "overflow", visible: 1 });
  });

  it("shows only the More button when not even one icon fits beside it", () => {
    expect(overflowLayout(30, [100], [40], 40)).toEqual({ mode: "overflow", visible: 0 });
  });
});
