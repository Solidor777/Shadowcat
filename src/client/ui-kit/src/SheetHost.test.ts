import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/svelte";
import SheetHost from "./SheetHost.svelte";
import MultiRootSheet from "./__fixtures__/MultiRootSheet.svelte";
import SingleRootSheet from "./__fixtures__/SingleRootSheet.svelte";
import { setAppContextForTest } from "./__fixtures__/appContextTest";
import hostSource from "./SheetHost.svelte?raw";

/**
 * Installs the host's stylesheet in the document, with the SCSS line comments removed and the
 * Svelte `:global()` wrapper dropped, so selector matching runs against the real rules.
 * @returns The rules that paint a background image, as style rules.
 * @example
 * const rules = installCueRules();
 */
function installCueRules(): CSSStyleRule[] {
  const css = /<style[^>]*>([\s\S]*)<\/style>/.exec(hostSource)![1]!
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n")
    .replace(/:global\(([^)]*)\)/g, "$1");
  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);
  const sheet = style.sheet!;
  return [...sheet.cssRules].filter((r): r is CSSStyleRule => r instanceof CSSStyleRule && r.cssText.includes("background"));
}

afterEach(() => {
  cleanup();
  document.head.querySelectorAll("style").forEach((s) => s.remove());
});

describe("SheetHost scroll cue", () => {
  it("applies to a sheet with one root element", () => {
    const rules = installCueRules();
    const { container } = render(SheetHost, {
      props: { docId: "D", systemPrefix: "", close: () => {}, inner: SingleRootSheet },
      context: setAppContextForTest({}),
    });
    const root = container.querySelector(".sheet-body")!.firstElementChild!;
    expect(rules.some((r) => root.matches(r.selectorText))).toBe(true);
  });

  it("leaves every top-level element of a multi-root sheet unstyled", () => {
    const rules = installCueRules();
    const { container } = render(SheetHost, {
      props: { docId: "D", systemPrefix: "", close: () => {}, inner: MultiRootSheet },
      context: setAppContextForTest({}),
    });
    const children = [...container.querySelector(".sheet-body")!.children];
    expect(children.length).toBeGreaterThan(1);
    for (const child of children) expect(rules.some((r) => child.matches(r.selectorText))).toBe(false);
  });

  it("sets background longhands only, so a root's own background-color survives", () => {
    const rules = installCueRules();
    expect(rules).toHaveLength(1);
    expect(rules[0]!.cssText).not.toMatch(/background:/);
    expect(rules[0]!.cssText).not.toMatch(/background-color/);
  });
});
