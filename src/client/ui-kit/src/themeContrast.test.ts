// @vitest-environment node
// Exercises plain state and pure functions: no component render and no DOM API use, so
// the package-default jsdom environment would be constructed per file and never touched.
// Executable WCAG 2.x contrast audit over every built-in theme: each pairing
// in `CONTRAST_PAIRINGS` (the single source the theme editor's warnings also
// read) must meet its minimum ratio against the theme DATA, so a palette
// regression fails a unit test, not a review.
import { describe, expect, it } from "vitest";
import { BUILTIN_THEMES, CONTRAST_PAIRINGS, wcagContrast } from "./theme";

// A ghost button's hover fill is `--surface-base` inside a container painted with
// `--surface-overlay` (a menu or toast); the two must be told apart in every built-in theme.
describe("ghost hover fill on an overlay surface", () => {
  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: --surface-base differs visibly from --surface-overlay`, () => {
      expect(
        wcagContrast(theme.tokens["surface-base"], theme.tokens["surface-overlay"]),
      ).toBeGreaterThanOrEqual(1.1);
    });
  }
});

describe("built-in theme contrast audit", () => {
  for (const theme of BUILTIN_THEMES) {
    describe(theme.id, () => {
      for (const pairing of CONTRAST_PAIRINGS) {
        it(`${pairing.fg} on ${pairing.bg} meets ${pairing.min}:1`, () => {
          expect(
            wcagContrast(theme.tokens[pairing.fg], theme.tokens[pairing.bg]),
          ).toBeGreaterThanOrEqual(pairing.min);
        });
      }
    });
  }
});
