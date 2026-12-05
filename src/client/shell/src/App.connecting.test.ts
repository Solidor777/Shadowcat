// Pins the message paragraph's margin. A default paragraph margin pushes the page down while the
// boot or connect message shows and back up when the entry screen replaces it, which is a layout
// shift at first paint.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = readFileSync(join(import.meta.dirname, "App.svelte"), "utf8");

describe("App message paragraph", () => {
  it("has no margin", () => {
    const rule = source.match(/\.connecting \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/margin:\s*0\s*;/);
  });
});
