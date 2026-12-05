// Pins the placeholder and legend rules in the global stylesheet. jsdom does not compute
// stylesheet rules, so this guards the rule text; the rendered contrast is checked in a browser.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(import.meta.dirname, "global.scss"), "utf8");

describe("placeholder and legend text", () => {
  it("draws every placeholder in the audited muted text colour at full opacity", () => {
    expect(css).toMatch(/^::placeholder \{\s*color: var\(--text-muted\);\s*opacity: 1;\s*\}/m);
  });

  it("lifts a legend to at least 14px", () => {
    expect(css).toMatch(/^legend \{\s*font-size: max\(var\(--font-size-label\), 0\.875rem\);\s*\}/m);
  });
});
