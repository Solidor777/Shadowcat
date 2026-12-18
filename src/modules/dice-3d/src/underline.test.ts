import { describe, it, expect } from "vitest";
import { turnedLabel, needsUnderline } from "./underline";

describe("turnedLabel", () => {
  it.each([
    ["6", "9"],
    ["9", "6"],
    ["68", "89"],
    ["69", "69"],
    ["100", "001"],
    ["12", "21"],
  ])("reads %s upside down as %s", (label, turned) => {
    expect(turnedLabel(label)).toBe(turned);
  });

  it("has no reading for a label with a character that is not a digit", () => {
    expect(turnedLabel("a6")).toBeNull();
    expect(turnedLabel("")).toBeNull();
  });
});

describe("needsUnderline", () => {
  const d20 = { Numeric: { min: 1, max: 20 } };
  const d6 = { Numeric: { min: 1, max: 6 } };
  const d100 = { Numeric: { min: 1, max: 100 } };

  it("underlines 6 and 9 on a die that has both", () => {
    expect(needsUnderline("6", d20, [])).toBe(true);
    expect(needsUnderline("9", d20, [])).toBe(true);
  });

  it("does not underline a 6 on a d6, which has no 9", () => {
    expect(needsUnderline("6", d6, [])).toBe(false);
  });

  it.each(["66", "68", "86", "89", "98", "99", "6", "9"])("underlines %s on a d100", (label) => {
    expect(needsUnderline(label, d100, [])).toBe(true);
  });

  it.each(["69", "96", "88", "11", "10", "60", "90", "100", "5", "50"])("does not underline %s on a d100", (label) => {
    expect(needsUnderline(label, d100, [])).toBe(false);
  });

  it("marks a custom label only when its turned reading is another label of the die", () => {
    expect(needsUnderline("6", { Faces: 6 } as never, ["6", "9", "x"])).toBe(true);
    expect(needsUnderline("6", { Faces: 6 } as never, ["6", "7", "x"])).toBe(false);
    expect(needsUnderline("x", { Faces: 6 } as never, ["6", "9", "x"])).toBe(false);
  });
});
