// @vitest-environment node
// Pins the side-by-side sash rules in the panels stylesheet: a centred grip, an accent hover
// state and a 44px touch hit area. jsdom does not compute stylesheet layout, so the rendered
// result is checked in a real browser; this guards the rule text. The stylesheet is read through
// a variable-specifier import of `node:fs` because this package's type roots carry no Node
// declarations, and vite's `?raw` loader returns an empty string for a processed stylesheet.
import { describe, expect, it } from "vitest";

const nodeFs = "node:fs";
const fs = await import(/* @vite-ignore */ nodeFs);
const css: string = fs.readFileSync(new URL("./panels.scss", import.meta.url), "utf8");
const selector = ".sc-dockview-root .dv-split-view-container.dv-horizontal > .dv-sash-container > .dv-sash:not(.dv-disabled) {";
const start = css.indexOf(selector);
const block = css.slice(start, css.indexOf("// Resize hit targets", start));

describe("dock sash between side-by-side zones", () => {
  it("draws a centred grip so the split reads as draggable", () => {
    expect(start).toBeGreaterThan(-1);
    expect(block).toContain("width: 4px;");
    expect(block).toContain("height: 40px;");
    expect(block).toContain("pointer-events: none;");
  });

  it("highlights the grip with the accent on hover", () => {
    expect(block).toMatch(/&:hover::after \{\s*background: var\(--accent\);/);
  });

  it("widens the pointer area to 44px on a coarse pointer, all of it toward the stage", () => {
    expect(block).toMatch(/&\[data-sc-stage-side="end"\]::before \{\s*@media \(pointer: coarse\) \{\s*left: 0;\s*right: -40px;/);
    expect(block).toMatch(/&\[data-sc-stage-side="start"\]::before \{\s*@media \(pointer: coarse\) \{\s*left: -40px;\s*right: 0;/);
  });

  it("never reaches over the dock side of the line", () => {
    expect(block).not.toMatch(/left: -20px|right: -20px/);
  });
});
