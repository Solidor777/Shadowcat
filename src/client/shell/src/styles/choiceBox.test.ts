// Pins the checkbox and radio rules in the global stylesheet: they draw their own box from the
// field-edge token, with an accent fill and a glyph when checked. jsdom does not compute
// stylesheet layout, so the rendered result is checked in a real browser; this guards the rule
// text against a return to the native control.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(import.meta.dirname, "global.scss"), "utf8");
const start = css.indexOf('input:where([type="checkbox"], [type="radio"]) {');
const block = css.slice(start, css.indexOf("// Forced-colors mode drops author backgrounds", start));

describe("checkbox and radio box", () => {
  it("draws its own 1.25rem box with the field edge colour", () => {
    expect(start).toBeGreaterThan(-1);
    expect(block).toContain("appearance: none;");
    expect(block).toContain("width: 1.25rem;");
    expect(block).toContain("height: 1.25rem;");
    expect(block).toContain("border: 1px solid var(--border-field);");
  });

  it("fills with the accent and shows a glyph when checked", () => {
    expect(block).toMatch(/&:checked \{\s*background: var\(--accent\);/);
    expect(block).toContain("transform: scale(1);");
    expect(block).toContain("background: var(--on-accent);");
  });

  it("does not hand the choice boxes back to the native accent colour", () => {
    expect(css).not.toMatch(/input:where\(\[type="checkbox"\][^{]*\[type="range"\]\)/);
  });

  it("is declared once, with one radio override", () => {
    expect(css.split('input:where([type="checkbox"], [type="radio"]) {').length).toBe(3);
    expect(css).toContain('input[type="radio"] {');
  });
});
