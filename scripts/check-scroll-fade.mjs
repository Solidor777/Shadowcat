// Fails when a scroll area does not fade the edge that has more content beyond it.
//
// Every scrolling region in client code attaches the shared `scrollFade` action (`@shadowcat/ui-kit`,
// `scrollFade.ts`), which masks the scroller's edges and sets `data-fade-*` attributes. A region
// that scrolls without it hides that more content exists, so the gate reads every rule that sets
// `overflow`, `overflow-x` or `overflow-y` to `auto` or `scroll` and requires the element the rule styles
// to carry `use:scrollFade`.
//
// Detector (text based, no CSS parser): a declaration is matched by regular expression and its rule
// is the nearest enclosing `{` block, so a nested SCSS rule is read at its own level. The element is
// found by the classes of the rule's final compound selector: some tag in the same `.svelte` file (for
// a `<style>` block) or in a `.svelte` file of the same package (for a `.scss` / `.css` file) must
// carry every one of those classes and `use:scrollFade`. A `class:name` directive and a string inside a
// `class={...}` expression count as carrying the class.
//
// BOUND (what no text pass can decide): a class a component receives through a prop and applies to a
// scroller it does not own, and an element given its classes by script. Those either carry the action
// where the class is applied or fail the gate.
//
// Not covered: test, fixture, `e2e`, `e2e-support` and `ux-walk` files, `scrollFade.ts` itself, and rules whose
// final selector is the bare element `select` (a native control scrolls itself). A scrolling `textarea`
// carries the action like any other scroll area.

import { readFileSync } from "node:fs";
import process from "node:process";
import { isDirectEntry } from "./lib/is-main.mjs";
import { CLIENT_ROOTS, norm, repoFiles } from "./lib/gate-corpus.mjs";

/** The reason printed for a rule whose final selector names no class. */
const NO_CLASS_REASON = "give the scroll area a class";

/** Path fragments of files the gate leaves out; see the header. */
const EXCLUDED = [".test.", ".spec.", "/e2e/", "/e2e-support/", "/ux-walk/", "/__fixtures__/", "/scrollFade.ts"];

/** A declaration that makes its element scroll; group 1 is the axis suffix, group 2 the value. */
const SCROLL_DECL = /(?<![\w-])overflow(-x|-y)?\s*:\s*(auto|scroll)\b/g;

/** Blanks block comments and, when `lineComments` is set, `//` line comments, keeping line numbers.
 * @param css Stylesheet text.
 * @param lineComments Whether `//` starts a comment (SCSS and Svelte style blocks).
 * @returns The text with comment characters replaced by spaces.
 * @example
 * stripComments("a /* b *\/ c", false); // "a         c"
 */
function stripComments(css, lineComments) {
  const noBlock = css.replace(/\/\*[\s\S]*?\*\//g, blank);
  return lineComments ? noBlock.replace(/(^|[^:])\/\/[^\n]*/g, (m, lead) => lead + blank(m.slice(lead.length))) : noBlock;
}

/** Replaces every non-newline character of `s` with a space, keeping line numbers intact.
 * @param s Text to blank.
 * @returns Text of the same length and line structure holding only spaces and newlines.
 * @example
 * blank("a\nb"); // " \n "
 */
function blank(s) {
  return s.replace(/[^\n]/g, " ");
}

/** The 1-based line of `index` in `text`.
 * @param text Source text.
 * @param index Character offset into `text`.
 * @returns The line number.
 * @example
 * lineAt("a\nb", 2); // 2
 */
function lineAt(text, index) {
  let line = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/** Whether `path` is a file the gate reads.
 * @param path A repo-relative path.
 * @returns True for a `.svelte`, `.scss` or `.css` file outside the excluded set.
 * @example
 * isCovered("src/client/ui-kit/src/Popover.svelte"); // true
 */
export function isCovered(path) {
  const p = norm(path);
  return /\.(svelte|scss|css)$/.test(p) && !p.startsWith("src/types/generated") && !EXCLUDED.some((x) => p.includes(x));
}

/** Scroll areas declared in stylesheet text.
 * @param css Stylesheet text with comments already blanked.
 * @param lineBase Line number of the first line of `css` in its file.
 * @returns One entry per rule: `{ line, selector, axis }`, where `selector` is one selector of the rule.
 * @example
 * cssAreas(".a { overflow: auto; }", 1); // [{ line: 1, selector: ".a", axis: "both" }]
 */
function cssAreas(css, lineBase) {
  const rules = new Map();
  for (const m of css.matchAll(SCROLL_DECL)) {
    let depth = 0;
    let open = -1;
    for (let i = m.index - 1; i >= 0; i--) {
      if (css[i] === "}") depth++;
      else if (css[i] === "{") {
        if (depth === 0) {
          open = i;
          break;
        }
        depth--;
      }
    }
    if (open < 0) continue;
    let start = open;
    while (start > 0 && !"{};".includes(css[start - 1])) start--;
    const selectorText = css.slice(start, open).trim();
    if (selectorText === "" || selectorText.startsWith("@")) continue;
    const axis = m[1] === "-x" ? "x" : m[1] === "-y" ? "y" : "both";
    const rule = rules.get(open) ?? { line: lineBase + lineAt(css, m.index) - 1, selectorText, axes: new Set() };
    rule.axes.add(axis);
    rules.set(open, rule);
  }
  const out = [];
  for (const r of rules.values()) {
    const axis = r.axes.has("both") || (r.axes.has("x") && r.axes.has("y")) ? "both" : [...r.axes][0];
    for (const selector of r.selectorText.split(",").map((s) => s.trim()).filter(Boolean)) {
      out.push({ line: r.line, selector, axis });
    }
  }
  return out;
}

/** The final compound selector of `selector`: the part after the last combinator.
 * @param selector One selector, such as `.a > .b:hover`.
 * @returns The compound with `:global(...)` unwrapped and pseudo-classes removed.
 * @example
 * finalCompound(".a > .b:hover"); // ".b"
 */
function finalCompound(selector) {
  const plain = selector.replace(/:global\(([^)]*)\)/g, "$1").replace(/:[\w-]+\([^)]*\)/g, "").replace(/::?[\w-]+/g, "");
  return plain.trim().split(/\s*[>+~]\s*|\s+/).filter(Boolean).pop() ?? "";
}

/** Every opening tag of a Svelte template, read with quote and brace awareness.
 * @param template Svelte text with script, style and comments blanked.
 * @returns One `{ text, start }` per tag.
 * @example
 * tagsIn('<div class="a">'); // [{ text: '<div class="a">', start: 0 }]
 */
function tagsIn(template) {
  const tags = [];
  for (let i = 0; i < template.length; i++) {
    if (template[i] !== "<" || !/[A-Za-z]/.test(template[i + 1] ?? "")) continue;
    let depth = 0;
    let quote = null;
    let j = i + 1;
    for (; j < template.length; j++) {
      const c = template[j];
      if (quote) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'" || (c === "`" && depth > 0)) quote = c;
      else if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth <= 0) break;
    }
    tags.push({ text: template.slice(i, j + 1), start: i });
    i = j;
  }
  return tags;
}

/** The class names a tag carries: its `class` attribute text, strings inside a `class={...}` expression
 * and `class:name` directives.
 * @param tag Opening tag text.
 * @returns The set of class names.
 * @example
 * tagClasses('<div class="a b" class:c={x}>'); // Set { "a", "b", "c" }
 */
function tagClasses(tag) {
  const names = new Set();
  for (const m of tag.matchAll(/\bclass:([\w-]+)/g)) names.add(m[1]);
  for (const m of tag.matchAll(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)'|\{((?:[^{}]|\{[^{}]*\})*)\})/g)) {
    const value = m[1] ?? m[2];
    if (value !== undefined) {
      for (const w of value.replace(/\{[^}]*\}/g, (e) => [...e.matchAll(/["'`]([^"'`]*)["'`]/g)].map((s) => s[1]).join(" ")).split(/\s+/)) if (w) names.add(w);
    } else {
      for (const s of m[3].matchAll(/["'`]([^"'`]*)["'`]/g)) for (const w of s[1].split(/\s+/)) if (w) names.add(w);
    }
  }
  return names;
}

/** Splits a Svelte file into its style blocks and its template.
 * @param text File contents.
 * @returns `{ styles, template }`: each style as `{ css, line }` (comments blanked) and the template with script, style and comments blanked.
 * @example
 * splitSvelte("<style>.a{}</style>").styles.length; // 1
 */
function splitSvelte(text) {
  const styles = [];
  let template = text.replace(/<!--[\s\S]*?-->/g, blank);
  template = template.replace(/<(script|style)\b[^>]*>([\s\S]*?)<\/\1>/g, (m, kind, body, offset) => {
    if (kind === "style") {
      const bodyStart = offset + m.indexOf(">") + 1;
      styles.push({ css: stripComments(body, true), line: lineAt(text, bodyStart) });
    }
    return blank(m);
  });
  return { styles, template };
}

/** Scroll areas with the extra fields the violation check needs.
 * @param path A repo-relative path.
 * @param text File contents.
 * @returns `{ path, line, selector, axis, tag? }`; `tag` is the opening tag of a `style` attribute area.
 * @example
 * detailedAreas("src/a/src/a.scss", ".a { overflow: auto; }").length; // 1
 */
function detailedAreas(path, text) {
  if (!isCovered(path)) return [];
  const p = norm(path);
  const out = [];
  if (p.endsWith(".svelte")) {
    const { styles, template } = splitSvelte(text);
    for (const s of styles) for (const a of cssAreas(s.css, s.line)) out.push({ path: p, ...a });
    for (const tag of tagsIn(template)) {
      const attr = /\bstyle\s*=\s*"([^"]*)"/.exec(tag.text);
      if (attr && [...attr[1].matchAll(SCROLL_DECL)].length > 0) {
        const m = [...attr[1].matchAll(SCROLL_DECL)][0];
        out.push({ path: p, line: lineAt(template, tag.start + attr.index), selector: "[style]", axis: m[1] === "-x" ? "x" : m[1] === "-y" ? "y" : "both", tag: tag.text });
      }
    }
  } else {
    for (const a of cssAreas(stripComments(text, p.endsWith(".scss")), 1)) out.push({ path: p, ...a });
  }
  return out.filter((a) => finalCompound(a.selector) !== "select");
}

/** The scroll areas in one file.
 * @param path A repo-relative path; test, fixture and e2e files yield none.
 * @param text File contents of a `.svelte`, `.scss` or `.css` file.
 * @returns `{ path, line, selector, axis }` per rule, where `axis` is `"x"`, `"y"` or `"both"`.
 * @example
 * scrollAreasIn("src/a/src/a.scss", ".a { overflow-y: auto; }"); // [{ path, line: 1, selector: ".a", axis: "y" }]
 */
export function scrollAreasIn(path, text) {
  return detailedAreas(path, text).map(({ path: p, line, selector, axis }) => ({ path: p, line, selector, axis }));
}

/** The package directory of `path`: everything before the package's `/src/` folder.
 * @param path A repo-relative path.
 * @returns The package directory, or the file's own directory when none has a `src` folder.
 * @example
 * packageOf("src/modules/panels/src/panels.scss"); // "src/modules/panels"
 */
function packageOf(path) {
  const at = path.indexOf("/src/");
  return at >= 0 ? path.slice(0, at) : path.slice(0, path.lastIndexOf("/"));
}

/** Checks every scroll area of `files` for the scroll-fade action.
 * @param files `{ path, text }` per file; the whole corpus, so a stylesheet finds its markup.
 * @returns `{ path, line, selector, reason }` per scroll area whose element lacks `use:scrollFade`.
 * @example
 * violations([{ path: "src/a/src/a.scss", text: "div { overflow: auto; }" }]); // one violation
 */
export function violations(files) {
  const tagsByFile = new Map();
  for (const f of files) {
    const p = norm(f.path);
    if (p.endsWith(".svelte") && isCovered(p)) tagsByFile.set(p, tagsIn(splitSvelte(f.text).template).map((t) => ({ text: t.text, classes: tagClasses(t.text) })));
  }
  const out = [];
  for (const f of files) {
    const p = norm(f.path);
    for (const area of detailedAreas(p, f.text)) {
      const fail = (reason) => out.push({ path: p, line: area.line, selector: area.selector, reason });
      if (area.tag !== undefined) {
        if (!/\buse:scrollFade\b/.test(area.tag)) fail("add use:scrollFade to the element");
        continue;
      }
      const classes = [...finalCompound(area.selector).matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
      if (classes.length === 0) {
        fail(NO_CLASS_REASON);
        continue;
      }
      const hosts = p.endsWith(".svelte") ? [p] : [...tagsByFile.keys()].filter((k) => packageOf(k) === packageOf(p));
      const found = hosts.some((h) => tagsByFile.get(h).some((t) => /\buse:scrollFade\b/.test(t.text) && classes.every((c) => t.classes.has(c))));
      if (!found) fail("add use:scrollFade to the element with this class");
    }
  }
  return out;
}

/** Runs the gate over the files `listFiles` reports.
 * @param io Injected effects: `listFiles`, `readFile`, `log`, `error`.
 * @returns 0 when clean, 1 on a violation, 2 when the tree cannot be listed.
 * @example
 * runGate({ listFiles: () => [], readFile: () => "", log() {}, error() {} }); // throws: the gate is inert
 */
export function runGate({ listFiles, readFile, log, error }) {
  let listed;
  try {
    listed = listFiles();
  } catch (e) {
    error("lint:scroll-fade: " + e.message);
    return 2;
  }
  const paths = listed.filter(isCovered);
  if (paths.length === 0) throw new Error("lint:scroll-fade scanned 0 files; the gate is inert");
  const found = violations(paths.map((path) => ({ path, text: readFile(path) })));
  for (const v of found) error(v.path + ":" + v.line + " " + v.selector + " " + v.reason);
  log("lint:scroll-fade: " + paths.length + " files scanned, " + found.length + " error(s)");
  return found.length === 0 ? 0 : 1;
}

if (isDirectEntry(import.meta.url)) {
  const listFiles = () => repoFiles({ roots: CLIENT_ROOTS, exts: [".svelte", ".scss", ".css"], label: "lint:scroll-fade" });
  process.exit(runGate({ listFiles, readFile: (p) => readFileSync(p, "utf8"), log: console.log, error: console.error }));
}
