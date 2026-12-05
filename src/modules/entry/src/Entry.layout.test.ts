// Pins the entry shell's vertical anchoring. The brand block must not move when the view below it
// is replaced by one of a different height (the loading card by the login card), so the shell packs
// from the top at a fixed offset instead of centring the whole stack.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = readFileSync(join(import.meta.dirname, "Entry.svelte"), "utf8");
const shellRule = source.match(/\.entry-shell \{([^}]*)\}/)?.[1] ?? "";

describe("entry shell layout", () => {
  it("packs from the top, so a view's height never moves the brand block", () => {
    expect(shellRule).toMatch(/align-content:\s*start;/);
    expect(shellRule).not.toMatch(/align-content:\s*center/);
  });

  it("offsets the brand block by the centre of a fixed-height stack", () => {
    expect(shellRule).toMatch(/padding:\s*max\(var\(--space-6\), calc\(\(100dvh - 30rem\) \/ 2\)\)/);
  });
});
