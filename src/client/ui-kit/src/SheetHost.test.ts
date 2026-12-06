import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup } from "@testing-library/svelte";
import SheetHost from "./SheetHost.svelte";
import SingleRootSheet from "./__fixtures__/SingleRootSheet.svelte";
import { setAppContextForTest } from "./__fixtures__/appContextTest";
import hostSource from "./SheetHost.svelte?raw";

/**
 * Installs the host's stylesheet in the document, with the SCSS line comments removed and the
 * Svelte `:global()` wrapper dropped, so selector matching runs against the real rules.
 * @returns The rules that paint a background, as style rules.
 * @example
 * const rules = installBackgroundRules();
 */
function installBackgroundRules(): CSSStyleRule[] {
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
  it("paints no background gradient on the sheet body or its content", () => {
    expect(installBackgroundRules()).toHaveLength(0);
    expect(hostSource).not.toMatch(/linear-gradient/);
  });

  it("fades the sheet body's bottom edge when the sheet is taller than its window", async () => {
    const { container } = render(SheetHost, {
      props: { docId: "D", systemPrefix: "", close: () => {}, inner: SingleRootSheet },
      context: setAppContextForTest({}),
    });
    const body = container.querySelector(".sheet-body") as HTMLElement;
    Object.defineProperty(body, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(body, "clientHeight", { configurable: true, value: 100 });
    Object.defineProperty(body, "scrollTop", { configurable: true, writable: true, value: 0 });
    body.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(body.getAttribute("data-fade-bottom")).toBe("true"));
  });
});
