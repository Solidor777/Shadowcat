// Pins the small-text colour inside a primary button. The global `small` rule paints --text-muted,
// which on the --accent fill measures 1.64:1 in slate-dark; inside .btn-primary the text takes
// --on-accent, the token audited at 4.5:1 against --accent in every built-in theme.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BUILTIN_THEMES, wcagContrast } from "@shadowcat/ui-kit";

const css = readFileSync(join(import.meta.dirname, "global.scss"), "utf8");

describe("small text inside a primary button", () => {
  it("takes the on-accent colour instead of the muted text colour", () => {
    expect(css).toMatch(/\.btn-primary small \{\s*color: var\(--on-accent\);\s*\}/);
  });

  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: --on-accent on --accent is at least 4.5:1, where --text-muted is not`, () => {
      const onAccent = wcagContrast(theme.tokens["on-accent"], theme.tokens.accent);
      expect(onAccent).toBeGreaterThanOrEqual(4.5);
      expect(onAccent).toBeGreaterThan(wcagContrast(theme.tokens["text-muted"], theme.tokens.accent));
    });
  }
});
