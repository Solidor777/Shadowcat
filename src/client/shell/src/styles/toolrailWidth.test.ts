// The tool rail column's width is declared once, as `--toolrail-width`, and the layout grid and the
// tour toasts read it. jsdom performs no layout, so the declared formula is evaluated here against
// the token values it names.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const primitives = readFileSync(join(import.meta.dirname, "_primitives.scss"), "utf8");
const layout = readFileSync(join(import.meta.dirname, "../../../../modules/core-ui/src/Layout.svelte"), "utf8");

describe("--toolrail-width", () => {
  it("is declared once and leaves a full touch target inside the rail cell's border", () => {
    expect(primitives.match(/--toolrail-width:/g)).toHaveLength(1);
    const touchTargetPx = 44; // --input-height-coarse
    const space1Px = 4; // --space-1 (0.25rem at the shell's 16px root font-size)
    const widthMatch = primitives.match(
      /--toolrail-width:\s*calc\(var\(--input-height-coarse\)\s*\+\s*var\(--space-1\)\s*\*\s*(\d+)\s*\+\s*(\d+)px\);/,
    );
    expect(widthMatch, "expected --toolrail-width to derive from var(--input-height-coarse)").toBeTruthy();
    const columnWidthPx = touchTargetPx + space1Px * Number(widthMatch![1]) + Number(widthMatch![2]);
    const cellBorder = layout.match(/\.toolrail\s*\{[^}]*border-right:\s*(\d+)px/);
    expect(cellBorder, "expected `.toolrail`'s own border-right width").toBeTruthy();
    expect(columnWidthPx - Number(cellBorder![1])).toBeGreaterThanOrEqual(touchTargetPx);
  });
});
