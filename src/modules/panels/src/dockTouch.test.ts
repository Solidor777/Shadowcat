// @vitest-environment node
// Pins the dock tab focus ring, the tab-strip height on a coarse pointer and the drawer sash reach
// in the panels stylesheet. jsdom does not compute stylesheet layout, so the rendered result is
// checked in a real browser; this guards the rule text. The stylesheet is read through a
// variable-specifier import of `node:fs` because this package's type roots carry no Node
// declarations, and vite's `?raw` loader returns an empty string for a processed stylesheet.
import { describe, expect, it } from "vitest";

const nodeFs = "node:fs";
const fs = await import(/* @vite-ignore */ nodeFs);
const css: string = fs.readFileSync(new URL("./panels.scss", import.meta.url), "utf8");

/**
 * Returns the body of the first rule whose selector line starts with `selector`.
 * @param selector - The text a rule's selector line starts with.
 * @returns The text between the rule's braces, or an empty string when no rule matches.
 * @example
 * ruleBody(".panel-slot {"); // => "height: 100%; ..."
 */
function ruleBody(selector: string): string {
  const start = css.indexOf(selector);
  if (start < 0) return "";
  return css.slice(start, css.indexOf("\n}", start));
}

describe("dock tab keyboard focus", () => {
  it("rings the tab wrapper with the accent, inset so the strip does not clip it", () => {
    const body = ruleBody(".sc-dockview-root .dv-tab:focus-visible {");
    expect(body).toContain("outline: 2px solid var(--accent);");
    expect(body).toContain("outline-offset: -2px;");
  });
});

describe("dock header height on a coarse pointer", () => {
  it("raises the tab strip to the touch target so the tab and button hit areas are not clipped", () => {
    expect(css).toMatch(/@media \(pointer: coarse\) \{\s*--dv-tabs-and-actions-container-height: var\(--input-height-coarse\);/);
  });
});

describe("stacked-group sash", () => {
  it("reaches up into the group above and never down over the tab strip of the group below", () => {
    const body = ruleBody(".sc-dockview-root .dv-split-view-container.dv-vertical > .dv-sash-container > .dv-sash:not(.dv-disabled) {");
    expect(body).toMatch(/@media \(pointer: coarse\) \{\s*bottom: 0;/);
  });
});

describe("drawer sash", () => {
  it("reaches up into the stage and never down over the tab strip, with a mouse or a finger", () => {
    const body = ruleBody(".sc-dockview-root .dv-split-view-container.dv-vertical > .dv-sash-container > .dv-sash.sc-drawer-sash {");
    expect(body).toContain("bottom: 0;");
    expect(body).not.toMatch(/bottom: -\d+px/);
  });
});
