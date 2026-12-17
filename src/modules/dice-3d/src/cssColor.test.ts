import { describe, it, expect } from "vitest";
import { cssColorToHex } from "./cssColor";

describe("cssColorToHex", () => {
  it.each([
    ["#abc", "#aabbcc"],
    ["#245ac0", "#245ac0"],
    ["rgb(23, 23, 31)", "#17171f"],
    ["hsl(0, 100%, 50%)", "#ff0000"],
    ["hsl(120, 100%, 25%)", "#008000"],
    ["red", "#ff0000"],
  ])("turns %s into %s", (value, hex) => {
    expect(cssColorToHex(value, "#000000")).toBe(hex);
  });

  it("returns the fallback for a value that is not a colour", () => {
    expect(cssColorToHex("not-a-colour", "#123456")).toBe("#123456");
  });
});
