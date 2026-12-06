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
  const stop = installKeyboardInset(window);
  stops.push(stop);
  return stop;
}

/** The stop functions of every helper a test installed, run after each test so a failed assertion leaves no listener behind. */
const stops: Array<() => void> = [];

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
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

/**
 * Builds a form holding a text field and a submit button, each with its own `scrollIntoView` spy
 * that records its call into `order` and a stubbed box.
 * @param fieldTop The field's top edge in CSS pixels.
 * @param buttonBottom The button's bottom edge in CSS pixels.
 * @param buttonType The button's `type` attribute, or null to leave it unset.
 * @returns The field, the button and the call order the spies write to.
 * @example
 * ```ts
 * const { field, button, order } = formWithSubmit(100, 220, "submit");
 * ```
 */
function formWithSubmit(
  fieldTop: number,
  buttonBottom: number,
  buttonType: string | null,
): { field: HTMLInputElement; button: HTMLButtonElement; order: string[]; fieldScroll: ReturnType<typeof vi.fn>; buttonScroll: ReturnType<typeof vi.fn> } {
  const order: string[] = [];
  const form = document.body.appendChild(document.createElement("form"));
  const field = form.appendChild(document.createElement("input"));
  const button = form.appendChild(document.createElement("button"));
  if (buttonType !== null) button.setAttribute("type", buttonType);
  const fieldScroll = vi.fn(() => order.push("field"));
  const buttonScroll = vi.fn(() => order.push("button"));
  field.scrollIntoView = fieldScroll;
  button.scrollIntoView = buttonScroll;
  field.getBoundingClientRect = () => ({ top: fieldTop, bottom: fieldTop + 30 }) as DOMRect;
  button.getBoundingClientRect = () => ({ top: buttonBottom - 40, bottom: buttonBottom }) as DOMRect;
  return { field, button, order, fieldScroll, buttonScroll };
}

describe("submit button reveal", () => {
  it("scrolls the submit button into view after the focused field when both fit above the keyboard", () => {
    const stop = setup();
    Object.defineProperty(viewport, "height", { value: 300, configurable: true });
    const { field, order, buttonScroll } = formWithSubmit(100, 220, "submit");
    field.focus();
    viewport.dispatchEvent(new Event("resize"));
    expect(order).toEqual(["field", "button"]);
    expect(buttonScroll).toHaveBeenCalledWith({ block: "nearest" });
    stop();
  });

  it("scrolls only the field when the span to the button is taller than the visible height", () => {
    const stop = setup();
    Object.defineProperty(viewport, "height", { value: 300, configurable: true });
    const { field, order, buttonScroll, fieldScroll } = formWithSubmit(100, 420, "submit");
    field.focus();
    viewport.dispatchEvent(new Event("resize"));
    expect(fieldScroll).toHaveBeenCalledWith({ block: "nearest" });
    expect(buttonScroll).not.toHaveBeenCalled();
    expect(order).toEqual(["field"]);
    stop();
  });

  it("changes nothing for a field outside a form", () => {
    const stop = setup();
    Object.defineProperty(viewport, "height", { value: 300, configurable: true });
    const input = document.body.appendChild(document.createElement("input"));
    const fieldScroll = vi.fn();
    input.scrollIntoView = fieldScroll;
    const lone = document.body.appendChild(document.createElement("button"));
    lone.setAttribute("type", "submit");
    const loneScroll = vi.fn();
    lone.scrollIntoView = loneScroll;
    input.focus();
    viewport.dispatchEvent(new Event("resize"));
    expect(fieldScroll).toHaveBeenCalledOnce();
    expect(loneScroll).not.toHaveBeenCalled();
    stop();
  });

  it("finds a button with no type as the submit button", () => {
    const stop = setup();
    Object.defineProperty(viewport, "height", { value: 300, configurable: true });
    const { field, order } = formWithSubmit(100, 220, null);
    field.focus();
    viewport.dispatchEvent(new Event("resize"));
    expect(order).toEqual(["field", "button"]);
    stop();
  });
});
