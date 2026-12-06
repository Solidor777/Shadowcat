import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { render, cleanup, screen } from "@testing-library/svelte";
import TextBox from "./TextBox.svelte";
import source from "./TextBox.svelte?raw";

/** A ResizeObserver stand-in; jsdom has none and the fade action constructs one. */
class StubResizeObserver {
  /** Starts watching an element; the stub never reports.
   * @example
   * ```
   * new StubResizeObserver().observe();
   * ```
   */
  observe(): void {}
  /** Stops watching everything.
   * @example
   * ```
   * new StubResizeObserver().disconnect();
   * ```
   */
  disconnect(): void {}
}

const realObserver = globalThis.ResizeObserver;

beforeEach(() => {
  globalThis.ResizeObserver = StubResizeObserver as unknown as typeof ResizeObserver;
});

afterEach(() => {
  cleanup();
  globalThis.ResizeObserver = realObserver;
});

/** Returns the declaration block of the rule in the authored TextBox.svelte style (jsdom applies no component stylesheet) whose selector is exactly `selector`.
 * @param selector The rule's selector.
 * @returns The text between the rule's braces.
 * @example
 * ```
 * // internal; used by the border tests below
 * rule(".sc-textbox");
 * ```
 */
function rule(selector: string): string {
  const css = source.slice(source.indexOf("<style")).replace(/^\s*\/\/.*$/gm, "");
  const escaped = selector.replace(/[.*+?^${}()|[\]\\:]/g, "\\$&");
  const match = new RegExp("(?:^|[}>])\\s*" + escaped + "\\s*\\{([^}]*)\\}").exec(css);
  if (!match) throw new Error("no rule for " + selector);
  return match[1];
}

/** Makes a node report overflowing scroll geometry, as a long text would in a real layout.
 * @param node The textarea to describe.
 * @example
 * ```
 * overflow(document.createElement("textarea"));
 * ```
 */
function overflow(node: HTMLElement): void {
  for (const [key, value] of Object.entries({ scrollTop: 0, scrollLeft: 0, clientHeight: 40, scrollHeight: 300, clientWidth: 100, scrollWidth: 100 })) {
    Object.defineProperty(node, key, { value, configurable: true, writable: true });
  }
}

describe("TextBox", () => {
  it("draws the border on a frame and puts the fade mask on the textarea inside it", () => {
    render(TextBox, { props: { "aria-label": "Notes" } });
    const area = screen.getByLabelText("Notes") as HTMLTextAreaElement;
    const frame = area.parentElement as HTMLElement;
    expect(frame.classList.contains("sc-textbox")).toBe(true);
    expect(rule(".sc-textbox")).toMatch(/border:\s*1px solid/);
    expect(rule(".sc-textbox textarea")).toMatch(/border:\s*none/);
    expect(rule(".sc-textbox textarea")).toMatch(/background:\s*transparent/);
    overflow(area);
    area.dispatchEvent(new Event("input"));
    expect(area.style.getPropertyValue("mask-image")).toContain("linear-gradient");
    expect(frame.style.getPropertyValue("mask-image")).toBe("");
    expect(frame.hasAttribute("data-fade-bottom")).toBe(false);
    expect(area.getAttribute("data-fade-bottom")).toBe("true");
  });

  it("passes attributes to the textarea and the class to the frame", () => {
    render(TextBox, { props: { "aria-label": "Notes", "data-testid": "box", class: "wide", placeholder: "Type", disabled: true, value: "hello" } });
    const area = screen.getByTestId("box") as HTMLTextAreaElement;
    expect(area.placeholder).toBe("Type");
    expect(area.disabled).toBe(true);
    expect(area.value).toBe("hello");
    expect((area.parentElement as HTMLElement).classList.contains("wide")).toBe(true);
  });

  it("keeps the focus ring on the frame so it stays solid", () => {
    expect(rule(".sc-textbox:has(textarea:focus-visible)")).toMatch(/outline:\s*2px solid var\(--accent\)/);
    expect(rule(".sc-textbox textarea:focus-visible")).toMatch(/outline:\s*none/);
  });
});
