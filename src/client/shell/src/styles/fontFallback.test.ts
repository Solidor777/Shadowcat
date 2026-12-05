// Pins the metric-adjusted fallback faces. The bundled fonts load with font-display: swap, so first
// paint uses a fallback and the swap re-flows text when the metrics differ. Each fallback face
// resizes a local Arial to the bundled font's average advance (size-adjust) and its line box
// (ascent-override / descent-override / line-gap-override), so the swap moves nothing.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BUILTIN_THEMES } from "@shadowcat/ui-kit";

const css = readFileSync(join(import.meta.dirname, "global.scss"), "utf8");
const faces = [...css.matchAll(/@font-face \{([^}]*)\}/g)].map((m) => m[1]);

/** Reads one descriptor's value out of a face body. */
function descriptor(body: string, name: string): string | undefined {
  return body.match(new RegExp(name + ":\\s*([^;]+);"))?.[1].trim();
}

describe("metric-adjusted fallback faces", () => {
  for (const family of ["Open Sans Fallback", "Lato Fallback"]) {
    for (const weight of ["400", "700"]) {
      it(`${family} ${weight} resizes the local Arial`, () => {
        const face = faces.find(
          (f) => descriptor(f, "font-family") === `"${family}"` && descriptor(f, "font-weight")?.startsWith(weight),
        );
        expect(face).toBeDefined();
        expect(descriptor(face!, "src")).toMatch(/local\("Arial/);
        for (const name of ["size-adjust", "ascent-override", "descent-override", "line-gap-override"]) {
          expect(descriptor(face!, name)).toMatch(/^[0-9.]+%$/);
        }
      });
    }
  }

  for (const theme of BUILTIN_THEMES) {
    it(`${theme.id}: each bundled family is followed by its fallback face`, () => {
      expect(theme.tokens["font-sans"]).toMatch(/^"Open Sans", "Open Sans Fallback", /);
      expect(theme.tokens["font-display"]).toMatch(/^"Lato", "Lato Fallback", "Open Sans", "Open Sans Fallback", /);
    });
  }
});
