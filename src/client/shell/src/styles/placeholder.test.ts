// Pins the placeholder and label-size rules in the global stylesheet and the label token. jsdom does
// not compute stylesheet rules, so this guards the rule text; the rendered contrast and size are
// measured in a browser by the base-controls e2e spec.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(import.meta.dirname, "global.scss"), "utf8");
const primitives = readFileSync(join(import.meta.dirname, "_primitives.scss"), "utf8");

describe("placeholder and label text", () => {
  it("draws every placeholder in the audited muted text colour at full opacity", () => {
    expect(css).toMatch(/^::placeholder \{\s*color: var\(--text-muted\);\s*opacity: 1;\s*\}/m);
  });

  it("keeps the label token at 14px in the stylesheet", () => {
    expect(primitives).toMatch(/--font-size-label: 0\.875rem;/);
  });

  it("sets the legend size once, from the label token", () => {
    expect(css.match(/^legend \{/gm)).toHaveLength(1);
    expect(css).toMatch(/^legend \{[^}]*font-size: var\(--font-size-label\);/m);
    expect(css).not.toContain("max(var(--font-size-label)");
  });
});
