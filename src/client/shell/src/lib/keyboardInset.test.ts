import { describe, it, expect, vi, afterEach } from "vitest";
import { installKeyboardInset } from "./keyboardInset";
import indexHtml from "../../index.html?raw";

describe("the served page viewport meta", () => {
  it("asks the browser to resize the layout for the on-screen keyboard", () => {
    expect(indexHtml).toMatch(/<meta name="viewport"[^>]*interactive-widget=resizes-content/);
  });
});

/** The visual viewport stand-in jsdom lacks, so a test can fire its `resize`. */
const viewport = new EventTarget();

/** Replaces the prototype `scrollIntoView` (absent in jsdom) with a spy. */
const scroll = vi.fn();

/**
 * Installs the stand-in viewport and the scroll spy, then the helper under test.
 * @returns The stop function.
 * @example
 * ```ts
 * const stop = setup();
 * ```
 */
function setup(): () => void {
  Object.defineProperty(window, "visualViewport", { value: viewport, configurable: true });
  Element.prototype.scrollIntoView = scroll;
  return installKeyboardInset(window);
}

afterEach(() => {
  scroll.mockClear();
  document.body.replaceChildren();
});

describe("installKeyboardInset", () => {
  it("scrolls the focused text field into view when the visible viewport shrinks", () => {
    const stop = setup();
    const input = document.body.appendChild(document.createElement("input"));
    input.focus();
    viewport.dispatchEvent(new Event("resize"));
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.contexts[0]).toBe(input);
    expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
    stop();
  });

  it("scrolls a focused textarea", () => {
    const stop = setup();
    const area = document.body.appendChild(document.createElement("textarea"));
    area.focus();
    viewport.dispatchEvent(new Event("resize"));
    expect(scroll.mock.contexts[0]).toBe(area);
    stop();
  });

  it("leaves a focused button and a focused checkbox alone", () => {
    const stop = setup();
    const button = document.body.appendChild(document.createElement("button"));
    button.focus();
    viewport.dispatchEvent(new Event("resize"));
    const box = document.body.appendChild(document.createElement("input"));
    box.type = "checkbox";
    box.focus();
    viewport.dispatchEvent(new Event("resize"));
    expect(scroll).not.toHaveBeenCalled();
    stop();
  });

  it("stops reacting once the returned function runs", () => {
    const stop = setup();
    document.body.appendChild(document.createElement("input")).focus();
    stop();
    viewport.dispatchEvent(new Event("resize"));
    expect(scroll).not.toHaveBeenCalled();
  });
});
