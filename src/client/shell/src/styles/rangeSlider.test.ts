// The slider theme is one global rule: a component-scoped range rule that redraws the track or
// thumb would fork it, and the native grey slider ignores the theme. jsdom applies no stylesheet,
// so the rules are read from the sources.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoFiles } from "../../../../../scripts/lib/gate-corpus.mjs";

/** The repository root, five levels above this file's directory. */
const REPO_ROOT = join(import.meta.dirname, "../../../../..");

/** The global stylesheet text. */
const GLOBAL = readFileSync(join(import.meta.dirname, "global.scss"), "utf8");

/**
 * Reads the declaration block that follows a selector in the global stylesheet.
 * @param selector - The exact selector text that opens the rule.
 * @returns The text between the rule's braces, or an empty string when the rule is absent.
 * @example
 * ```ts
 * ruleBody('input[type="range"]');
 * ```
 */
function ruleBody(selector: string): string {
  const start = GLOBAL.indexOf(`\n${selector} {`);
  if (start < 0) return "";
  const open = GLOBAL.indexOf("{", start);
  return GLOBAL.slice(open + 1, GLOBAL.indexOf("}", open));
}

describe("shared range slider theme", () => {
  it("drops the native appearance and draws the input on a transparent ground", () => {
    const body = ruleBody('input[type="range"]');
    expect(body).toMatch(/appearance:\s*none/);
    expect(body).toMatch(/background:\s*transparent/);
  });

  it("themes the track and thumb for both engine families from tokens", () => {
    for (const part of ["::-webkit-slider-runnable-track", "::-moz-range-track"]) {
      const body = ruleBody(`input[type="range"]${part}`);
      expect(body, part).toMatch(/background:\s*var\(--surface-overlay\)/);
      expect(body, part).toMatch(/var\(--border-field\)/);
    }
    for (const part of ["::-webkit-slider-thumb", "::-moz-range-thumb"]) {
      expect(ruleBody(`input[type="range"]${part}`), part).toMatch(/background:\s*var\(--accent\)/);
    }
  });

  it("gives the fine-pointer box at least the thumb's height, so the thumb sits inside it", () => {
    expect(ruleBody('input[type="range"]')).toMatch(/min-height:\s*1\.25rem/);
    expect(ruleBody('input[type="range"]::-webkit-slider-thumb')).toMatch(/height:\s*1\.25rem/);
    expect(ruleBody('input[type="range"]::-moz-range-thumb')).toMatch(/height:\s*1\.25rem/);
  });

  it("keeps the keyboard focus ring and the coarse-pointer hit height inside the coarse media block", () => {
    expect(GLOBAL).toMatch(/input:focus-visible[^{]*\{[^}]*outline:\s*2px solid var\(--accent\)/);
    const coarseBlocks = GLOBAL.split("\n@media (pointer: coarse) {").slice(1).map((rest) => rest.slice(0, rest.indexOf("\n}\n")));
    expect(coarseBlocks.length).toBeGreaterThan(0);
    expect(coarseBlocks.some((block) => /input\[type="range"\]\s*\{\s*min-height:\s*var\(--input-height-coarse\)/.test(block))).toBe(true);
  });

  it("keeps the forced-colors block that returns the native slider", () => {
    expect(GLOBAL).toMatch(/@media \(forced-colors: active\)\s*\{\s*input\[type="range"\]\s*\{\s*appearance:\s*auto/);
  });

  // Reads every stylesheet in the repository, so its time follows the disk's load.
  it("is not redrawn by any component stylesheet", { timeout: 30_000 }, () => {
    const offenders: string[] = [];
    const files = repoFiles({ cwd: REPO_ROOT, roots: ["src/modules", "src/client"], exts: [".svelte"], log: () => {} });
    expect(files.length).toBeGreaterThan(100);
    for (const file of files) {
      const style = readFileSync(join(REPO_ROOT, file), "utf8").match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? "";
      if (/slider-(thumb|runnable-track)|range-(thumb|track)/.test(style)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });
});
