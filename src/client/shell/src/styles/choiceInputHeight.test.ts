// A scoped component rule that gives a bare `input` selector a height or a width resizes a checkbox or
// radio: the global choice-box rule draws a 1.25rem square, and a rule scoped to the component
// out-ranks it, so the drawn box grows (a height alone makes a tall pill, a height and a width a
// large square). Every such rule must leave choice inputs out (`input:where(:not([type="checkbox"],
// [type="radio"]))`); the wrapping label supplies the touch target. jsdom applies no component
// styles, so the rules are read from the sources.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoFiles } from "../../../../../scripts/lib/gate-corpus.mjs";

/** One rule block under scan: its selector text and the declarations written directly or in a nested at-rule. */
interface RuleBlock {
  /** The selector list of the rule, comments removed. */
  selector: string;
  /** The `property: value` declarations the rule carries, nested media blocks included. */
  declarations: string[];
}

/** The repository root, five levels above this file's directory. */
const REPO_ROOT = join(import.meta.dirname, "../../../../..");

/**
 * Splits the style text of a source file into rule blocks, folding declarations of nested at-rules into the rule they sit in.
 * @param source - The file text; a `.svelte` file contributes its `<style>` block.
 * @param isScss - Whether the file is plain SCSS rather than a component.
 * @returns The rule blocks in source order.
 * @example
 * ```ts
 * parseRules("<style>input { height: 2rem; }</style>", false);
 * ```
 */
function parseRules(source: string, isScss: boolean): RuleBlock[] {
  const style = isScss ? source : (source.match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? "");
  const text = style.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  const rules: RuleBlock[] = [];
  const open: (RuleBlock | null)[] = [];
  let buffer = "";
  /**
   * Files the buffered declaration under the nearest enclosing rule block.
   * @example
   * ```ts
   * // private helper of parseRules
   * flush();
   * ```
   */
  const flush = (): void => {
    const declaration = buffer.trim();
    buffer = "";
    if (declaration === "") return;
    for (let i = open.length - 1; i >= 0; i--) {
      const block = open[i];
      if (block !== null) {
        block.declarations.push(declaration);
        return;
      }
    }
  };
  for (const ch of text) {
    if (ch === "{") {
      const selector = buffer.trim();
      buffer = "";
      if (selector.startsWith("@")) open.push(null);
      else {
        const block: RuleBlock = { selector, declarations: [] };
        rules.push(block);
        open.push(block);
      }
    } else if (ch === "}") {
      flush();
      open.pop();
    } else if (ch === ";") flush();
    else buffer += ch;
  }
  return rules;
}

/**
 * Whether a selector list names a bare `input` (no type exclusion or type match) in any of its selectors.
 * @param selector - The selector list.
 * @returns True when some selector ends in an unrestricted `input`.
 * @example
 * ```ts
 * namesBareInput(".row input, button");
 * ```
 */
function namesBareInput(selector: string): boolean {
  return selector.split(",").some((part) => {
    const compound = part.trim().split(/[\s>+~]+/).pop() ?? "";
    return /^input(?![\w-])/.test(compound) && !/\[type|:not\(|:where\(/.test(compound);
  });
}

describe("scoped input size rules", () => {
  // Reads every stylesheet in the repository, so its time follows the disk's load.
  it("leave checkboxes and radios out of every rule that sets a height or a width on a bare input", { timeout: 30_000 }, () => {
    const offenders: string[] = [];
    const files = repoFiles({ cwd: REPO_ROOT, roots: ["src/modules", "src/client"], exts: [".svelte", ".scss"], log: () => {} });
    expect(files.length).toBeGreaterThan(100);
    for (const file of files) {
      for (const rule of parseRules(readFileSync(join(REPO_ROOT, file), "utf8"), file.endsWith(".scss"))) {
        if (!namesBareInput(rule.selector)) continue;
        const sizes = rule.declarations.filter((d) => /^(min-)?(height|width)\s*:\s*(?=\S)(?!0\b|auto|\d+%|inherit)/.test(d));
        if (sizes.length > 0) offenders.push(`${file} :: ${rule.selector.replace(/\s+/g, " ")}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
