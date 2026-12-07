// @vitest-environment jsdom
import { test, expect, afterEach } from "vitest";
import { createArrowGroup } from "./arrowGroup";

let host: HTMLElement | undefined;

/**
 * Mounts three buttons and attaches a horizontal group to them.
 * @param disabledMiddle - Whether the middle button carries `aria-disabled="true"`.
 * @returns The buttons.
 * @example
 * const [a, b, c] = mount(false);
 */
function mount(disabledMiddle: boolean): HTMLButtonElement[] {
  host = document.createElement("div");
  host.innerHTML = "<button>a</button><button>b</button><button>c</button>";
  document.body.appendChild(host);
  const buttons = [...host.querySelectorAll("button")];
  if (disabledMiddle) buttons[1]!.setAttribute("aria-disabled", "true");
  createArrowGroup({ getItems: () => buttons, orientation: "horizontal" }).attach(host);
  return buttons;
}

/**
 * Dispatches a keydown on an element.
 * @param el - The target.
 * @param key - The key name.
 * @example
 * press(button, "End");
 */
function press(el: HTMLElement, key: string): void {
  el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

afterEach(() => {
  host?.remove();
  host = undefined;
});

test("attach leaves only the first item as a tab stop", () => {
  const b = mount(false);
  expect(b.map((x) => x.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
});

test("ArrowRight moves focus and the tab stop to the next item", () => {
  const b = mount(false);
  b[0]!.focus();
  press(b[0]!, "ArrowRight");
  expect(document.activeElement).toBe(b[1]);
  expect(b.map((x) => x.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
});

test("End goes to the last item and ArrowRight there wraps to the first", () => {
  const b = mount(false);
  b[0]!.focus();
  press(b[0]!, "End");
  expect(document.activeElement).toBe(b[2]);
  press(b[2]!, "ArrowRight");
  expect(document.activeElement).toBe(b[0]);
});

test("Home and End on a native select are left to the select", () => {
  host = document.createElement("div");
  host.innerHTML = "<button>a</button><select><option>x</option><option>y</option></select><button>c</button>";
  document.body.appendChild(host);
  const items = [...host.querySelectorAll<HTMLElement>("button, select")];
  createArrowGroup({ getItems: () => items, orientation: "horizontal" }).attach(host);
  const select = items[1]!;
  select.focus();
  for (const key of ["Home", "End"]) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    select.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(select);
  }
});

test("a disabled middle item is skipped", () => {
  const b = mount(true);
  b[0]!.focus();
  press(b[0]!, "ArrowRight");
  expect(document.activeElement).toBe(b[2]);
});

test("a key pressed with Alt, Ctrl or Meta is left alone", () => {
  const b = mount(false);
  b[0]!.focus();
  for (const mod of ["altKey", "ctrlKey", "metaKey"] as const) {
    b[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true, [mod]: true }));
    expect(document.activeElement).toBe(b[0]);
  }
});

test("items added after attach become non-stops, and a removed stop falls back to the first item", async () => {
  host = document.createElement("div");
  host.innerHTML = "<button>a</button><button>b</button>";
  document.body.appendChild(host);
  const items = (): HTMLElement[] => [...host!.querySelectorAll("button")];
  createArrowGroup({ getItems: items, orientation: "horizontal" }).attach(host);
  const extra = document.createElement("button");
  host.appendChild(extra);
  await Promise.resolve();
  expect(items().map((x) => x.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
  host.querySelector("button")!.remove();
  await Promise.resolve();
  expect(items().map((x) => x.getAttribute("tabindex"))).toEqual(["0", "-1"]);
});

test("a hidden item is skipped and never holds the tab stop", async () => {
  const b = mount(false);
  b[0]!.hidden = true;
  await Promise.resolve();
  expect(b.map((x) => x.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
  b[1]!.focus();
  press(b[1]!, "ArrowRight");
  press(b[2]!, "ArrowRight");
  expect(document.activeElement).toBe(b[1]);
});

test("an aria-disabled item the predicate keeps reachable takes arrow focus, a natively disabled one never does", () => {
  host = document.createElement("div");
  host.innerHTML = "<button>a</button><button aria-disabled='true' data-keep>b</button><button disabled>c</button><button>d</button>";
  document.body.appendChild(host);
  const buttons = [...host.querySelectorAll("button")];
  createArrowGroup({ getItems: () => buttons, orientation: "horizontal", focusableWhenDisabled: (el) => el.hasAttribute("data-keep") }).attach(host);
  buttons[0]!.focus();
  press(buttons[0]!, "ArrowRight");
  expect(document.activeElement).toBe(buttons[1]);
  press(buttons[1]!, "ArrowRight");
  expect(document.activeElement).toBe(buttons[3]);
});
