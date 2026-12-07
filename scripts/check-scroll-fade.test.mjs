import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const { scrollAreasIn, violations } = await import(pathToFileURL(path.join(process.cwd(), "scripts", "check-scroll-fade.mjs")).href);
const { repoFiles, CLIENT_ROOTS } = await import(pathToFileURL(path.join(process.cwd(), "scripts", "lib", "gate-corpus.mjs")).href);

/** Builds a Svelte file with a markup line and a style block. */
const svelte = (markup, css) => `<div>\n</div>\n${markup}\n<style>\n${css}\n</style>\n`;

test("finds an overflow-y auto rule in a svelte style block with its selector, line and axis y", () => {
  const text = svelte('<div class="list"></div>', ".list { overflow-y: auto; }");
  expect(scrollAreasIn("src/modules/a/src/A.svelte", text)).toEqual([
    { path: "src/modules/a/src/A.svelte", line: 5, selector: ".list", axis: "y" },
  ]);
});

test("axis is x for overflow-x, y for overflow-y and both for overflow", () => {
  const axes = (rule) => scrollAreasIn("src/a/src/a.scss", `.a { ${rule} }\n`).map((r) => r.axis);
  expect(axes("overflow-x: auto;")).toEqual(["x"]);
  expect(axes("overflow-y: scroll;")).toEqual(["y"]);
  expect(axes("overflow: auto;")).toEqual(["both"]);
});

test("ignores hidden, visible and clip", () => {
  for (const value of ["hidden", "visible", "clip"]) {
    expect(scrollAreasIn("src/a/src/a.scss", `.a { overflow: ${value}; overflow-y: ${value}; }\n`)).toEqual([]);
  }
});

test("finds overflow scroll", () => {
  expect(scrollAreasIn("src/a/src/a.css", ".a { overflow: scroll; }\n").map((r) => r.selector)).toEqual([".a"]);
});

test("skips a select selector", () => {
  expect(scrollAreasIn("src/a/src/a.scss", ".form select { overflow: auto; }\n")).toEqual([]);
});

test("a scrolling textarea selector is a scroll area", () => {
  expect(scrollAreasIn("src/a/src/a.scss", "textarea { overflow-y: auto; }\n").map((a) => a.selector)).toEqual(["textarea"]);
});

test("a scrolling textarea without the fade is a violation", () => {
  const found = violations([{ path: "src/a/src/a.scss", text: "textarea { overflow-y: auto; }\n" }]);
  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ path: "src/a/src/a.scss", selector: "textarea" });
});

test("a scrolling textarea with the fade passes", () => {
  const text = svelte('<textarea class="note" use:scrollFade></textarea>', ".note { overflow-y: auto; }");
  expect(violations([{ path: "src/a/src/A.svelte", text }])).toEqual([]);
});

test("reads a style attribute", () => {
  const text = '<div style="overflow-y: auto; height: 4rem">x</div>\n';
  const found = scrollAreasIn("src/a/src/A.svelte", text);
  expect(found).toHaveLength(1);
  expect(found[0].line).toBe(1);
  expect(found[0].axis).toBe("y");
});

test("passes when the element with the rule's class has use:scrollFade", () => {
  const text = svelte('<div class="list" use:scrollFade></div>', ".list { overflow-y: auto; }");
  expect(violations([{ path: "src/modules/a/src/A.svelte", text }])).toEqual([]);
});

test("passes when the element has more classes than the rule", () => {
  const text = svelte('<div class="list wide" use:scrollFade></div>', ".list { overflow-y: auto; }");
  expect(violations([{ path: "src/modules/a/src/A.svelte", text }])).toEqual([]);
});

test("passes when the class is applied by a class: directive on an element that has the action", () => {
  const text = svelte('<div class:list={wide} use:scrollFade></div>', ".list { overflow-y: auto; }");
  expect(violations([{ path: "src/modules/a/src/A.svelte", text }])).toEqual([]);
});

test("fails when the element lacks the action, naming path, line and selector", () => {
  const text = svelte('<div class="list"></div>', ".list { overflow-y: auto; }");
  const found = violations([{ path: "src/modules/a/src/A.svelte", text }]);
  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ path: "src/modules/a/src/A.svelte", line: 5, selector: ".list" });
  expect(typeof found[0].reason).toBe("string");
});

test("a scss rule passes when a svelte file in the same package has the element with the action", () => {
  const scss = { path: "src/modules/panels/src/panels.scss", text: ".panel-slot { overflow: auto; }\n" };
  const host = { path: "src/modules/panels/src/PanelHost.svelte", text: '<div class="panel-slot" use:scrollFade></div>\n' };
  expect(violations([scss, host])).toEqual([]);
});

test("fails when only another package has it", () => {
  const scss = { path: "src/modules/panels/src/panels.scss", text: ".panel-slot { overflow: auto; }\n" };
  const other = { path: "src/modules/chat/src/Other.svelte", text: '<div class="panel-slot" use:scrollFade></div>\n' };
  const found = violations([scss, other]);
  expect(found.map((v) => [v.path, v.selector])).toEqual([["src/modules/panels/src/panels.scss", ".panel-slot"]]);
});

test("a selector with no class fails with the reason give the scroll area a class", () => {
  const found = violations([{ path: "src/modules/a/src/a.scss", text: "div { overflow: auto; }\n" }]);
  expect(found).toHaveLength(1);
  expect(found[0].reason).toBe("give the scroll area a class");
});

test("a style attribute fails unless the same tag has the action", () => {
  const bad = violations([{ path: "src/a/src/A.svelte", text: '<div style="overflow: auto"></div>\n' }]);
  expect(bad).toHaveLength(1);
  const ok = violations([{ path: "src/a/src/A.svelte", text: '<div style="overflow: auto" use:scrollFade></div>\n' }]);
  expect(ok).toEqual([]);
});

test("does not scan test files, fixtures, e2e, ux-walk or scrollFade.ts itself", () => {
  const rule = ".bare { overflow-y: auto; }\n";
  const skipped = [
    "src/client/ui-kit/src/Foo.test.ts",
    "src/client/ui-kit/src/__fixtures__/Harness.svelte",
    "src/client/shell/e2e/page.svelte",
    "src/client/shell/e2e-support/ux-walk/walk.scss",
    "src/client/ui-kit/src/scrollFade.ts",
  ];
  expect(violations(skipped.map((p) => ({ path: p, text: rule })))).toEqual([]);
});

test("every scroll area in the repository uses scrollFade", () => {
  const listed = repoFiles({ roots: CLIENT_ROOTS, label: "lint:scroll-fade" }).filter((f) => /\.(svelte|scss|css|ts)$/.test(f));
  expect(listed.length).toBeGreaterThan(0);
  const files = listed.map((f) => ({ path: f, text: readFileSync(f, "utf8") }));
  expect(violations(files)).toEqual([]);
});
