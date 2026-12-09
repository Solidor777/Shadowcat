// Pins the colour input rules in the global stylesheet: a swatch takes the same field fill and edge
// tokens as the other inputs, on a fine and on a coarse pointer. jsdom does not compute stylesheet
// layout, so the rendered result is checked in a real browser; this guards the rule text.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(import.meta.dirname, "global.scss"), "utf8");
const start = css.indexOf('input:where([type="color"]) {');
const block = css.slice(start, css.indexOf("}", start));
const coarseStart = css.indexOf('  input[type="color"] {');
const coarseBlock = css.slice(coarseStart, css.indexOf("}", coarseStart));

describe("colour input swatch", () => {
  it("takes the field fill, edge and radius tokens at zero specificity", () => {
    expect(start).toBeGreaterThan(-1);
    expect(block).toContain("background: var(--surface-overlay);");
    expect(block).toContain("border: 1px solid var(--border-field);");
    expect(block).toContain("border-radius: var(--radius-1);");
  });

  it("keeps the field fill when a coarse pointer grows the box to the touch target", () => {
    expect(coarseStart).toBeGreaterThan(-1);
    expect(coarseBlock).toContain("min-height: var(--input-height-coarse);");
    expect(coarseBlock).not.toContain("background");
  });
});
