// @vitest-environment node
// Pins the audio panel's slider rules: the native appearance is dropped so the track and thumb take
// the theme tokens in both engine families. jsdom does not compute stylesheet layout, so the
// rendered result is checked in a real browser; this guards the rule text. The component is read
// through a variable-specifier import of `node:fs` because this package's type roots carry no Node
// declarations.
import { describe, expect, it } from "vitest";

const nodeFs = "node:fs";
const fs = await import(/* @vite-ignore */ nodeFs);
const source: string = fs.readFileSync(new URL("./AudioPanel.svelte", import.meta.url), "utf8");

describe("audio panel slider", () => {
  it("drops the native appearance so the track and thumb are themed", () => {
    expect(source).toMatch(/\.audio-panel input\[type="range"\] \{[^}]*appearance: none;/);
  });

  it.each(["::-webkit-slider-runnable-track", "::-moz-range-track"])("paints the %s with the field fill", (pseudo) => {
    expect(source).toMatch(new RegExp(`input\\[type="range"\\]${pseudo.replace(/[-:]/g, (c) => "\\" + c)} \\{[^}]*background: var\\(--surface-overlay\\);`));
  });

  it.each(["::-webkit-slider-thumb", "::-moz-range-thumb"])("paints the %s with the accent", (pseudo) => {
    expect(source).toMatch(new RegExp(`input\\[type="range"\\]${pseudo.replace(/[-:]/g, (c) => "\\" + c)} \\{[^}]*background: var\\(--accent\\);`));
  });
});
