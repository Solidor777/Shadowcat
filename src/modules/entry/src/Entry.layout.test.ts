// Pins the loading card's reserved height. The shell centres its stack, so the login card replacing
// the loading card moves the brand block by half of any height difference; the card reserves the
// login card's height for a fine pointer and for a coarse pointer (taller touch-target controls).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = readFileSync(join(import.meta.dirname, "Entry.svelte"), "utf8");
const shellRule = source.match(/\.entry-shell \{([^}]*)\}/)?.[1] ?? "";
const loadingRule = source.match(/\.entry\.loading \{([\s\S]*?\n {2}\})/)?.[1] ?? "";

describe("entry shell layout", () => {
  it("centres its stack", () => {
    expect(shellRule).toMatch(/align-content:\s*center;/);
  });

  it("reserves the login card's height while the start step is decided", () => {
    expect(loadingRule).toMatch(/min-height:\s*22\.825rem;/);
  });

  it("reserves the taller touch-target login card on a coarse pointer", () => {
    expect(loadingRule).toMatch(/@media \(pointer: coarse\) \{\s*min-height:\s*23\.64rem;/);
  });
});
