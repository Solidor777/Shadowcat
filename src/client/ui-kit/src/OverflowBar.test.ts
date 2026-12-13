import { describe, it, expect, afterEach, vi } from "vitest";
import { render, fireEvent, cleanup, screen } from "@testing-library/svelte";
import { tick } from "svelte";
import OverflowBar from "./OverflowBar.svelte";
import { ICONS } from "./icons";

/** The jsdom width getter, put back after each test. */
const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")!;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", originalOffsetWidth);
});

/**
 * Stubs a ResizeObserver that reports one fixed width as soon as it observes, and again on demand.
 * @param width - The width reported on observe.
 * @returns The report functions, one per observed target in observe order: the toolbar first, then the measuring rows.
 * @example
 * ```
 * const observers = stubObserver(100);
 * observers[0](300);
 * ```
 */
function stubObserver(width: number): ((width: number) => void)[] {
  const reports: ((width: number) => void)[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      /** The observer callback. */
      cb: ResizeObserverCallback;
      /** Stores the callback. */
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      /** Reports the fixed width at once and registers a later report. */
      observe(target: Element): void {
        const report = (w: number): void => this.cb([{ target, contentRect: { width: w } } as ResizeObserverEntry], this as unknown as ResizeObserver);
        reports.push(report);
        report(width);
      }
      /** No-op. */
      unobserve(): void {}
      /** No-op. */
      disconnect(): void {}
    },
  );
  return reports;
}

/** Makes measured buttons 100px with labels, 40px without, and the More button 40px. */
function stubWidths(): void {
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.closest('[data-measure="full"]') ? 100 : 40;
    },
  });
}

describe("OverflowBar", () => {
  it("keeps one item and a More button, and runs a hidden item from the menu", async () => {
    stubObserver(100);
    stubWidths();
    const actions = [vi.fn(), vi.fn(), vi.fn()];
    const items = actions.map((onclick, i) => ({ id: "i" + i, icon: ICONS.more, label: "Item " + i, onclick }));
    render(OverflowBar, { props: { items, label: "Tools" } });

    await tick();
    const bar = screen.getByRole("toolbar", { name: "Tools" });
    expect(bar.querySelectorAll(".sc-overflow-visible button")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Item 0" })).toBeTruthy();

    await fireEvent.click(screen.getByRole("button", { name: "More" }));
    await fireEvent.click(screen.getByRole("menuitem", { name: "Item 2" }));

    expect(actions[2]).toHaveBeenCalledOnce();
    expect(actions[1]).not.toHaveBeenCalled();
  });

  it("keeps a disabled item with a reason tappable: aria-disabled, no click, a bubble with the reason", async () => {
    stubObserver(1000);
    stubWidths();
    const onclick = vi.fn();
    const items = [{ id: "a", icon: ICONS.more, label: "Item A", onclick, disabled: true, reason: "Needs a GM" }];
    render(OverflowBar, { props: { items, label: "Tools" } });
    await tick();
    const button = screen.getByRole("button", { name: "Item A" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.hasAttribute("disabled")).toBe(false);
    await fireEvent.click(button);
    expect(onclick).not.toHaveBeenCalled();
    expect(document.body.querySelector('[role="status"]')?.textContent).toBe("Needs a GM");
  });

  it("sets an item's attrs on its bar button and on its More menu button", async () => {
    stubObserver(100);
    stubWidths();
    const items = [0, 1, 2].map((i) => ({ id: "i" + i, icon: ICONS.more, label: "Item " + i, onclick: vi.fn(), attrs: { "data-testid": "item-" + i } }));
    render(OverflowBar, { props: { items, label: "Tools" } });
    await tick();
    expect(screen.getByTestId("item-0").getAttribute("aria-label")).toBe("Item 0");
    expect(screen.queryByTestId("item-2")).toBeNull();
    await fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByTestId("item-2").getAttribute("role")).toBe("menuitem");
  });

  it("returns focus to the More button after Escape and after choosing an item", async () => {
    stubObserver(100);
    stubWidths();
    const items = [0, 1, 2].map((i) => ({ id: "i" + i, icon: ICONS.more, label: "Item " + i, onclick: vi.fn() }));
    render(OverflowBar, { props: { items, label: "Tools" } });
    await tick();
    const more = screen.getByRole("button", { name: "More" });

    await fireEvent.click(more);
    await fireEvent.keyDown(window, { key: "Escape" });
    expect(document.activeElement).toBe(more);

    await fireEvent.click(more);
    await fireEvent.click(screen.getByRole("menuitem", { name: "Item 2" }));
    await tick();
    expect(document.activeElement).toBe(more);
  });

  it("counts the flex gap so the visible items and the More button fit", async () => {
    stubObserver(130);
    stubWidths();
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((el: Element, pseudo?: string | null) => {
      const style = real(el, pseudo);
      return (el as HTMLElement).dataset?.measure ? ({ columnGap: "8px" } as CSSStyleDeclaration) : style;
    });
    const items = [0, 1, 2].map((i) => ({ id: "i" + i, icon: ICONS.more, label: "Item " + i, onclick: vi.fn() }));
    render(OverflowBar, { props: { items, label: "Tools" } });
    await tick();

    // Three 40px icons plus two 8px gaps need 136px, over the 130px bar: one item and More fit.
    const bar = screen.getByRole("toolbar", { name: "Tools" });
    expect(bar.querySelectorAll(".sc-overflow-visible button")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "More" })).toBeTruthy();
  });
});

describe("OverflowBar shared overflow behaviour", () => {
  it("closes the More menu once nothing is hidden and does not reopen it when items hide again", async () => {
    const observers = stubObserver(100);
    stubWidths();
    const items = [0, 1, 2].map((i) => ({ id: "i" + i, icon: ICONS.more, label: "Item " + i, onclick: vi.fn() }));
    render(OverflowBar, { props: { items, label: "Tools" } });
    await tick();
    await fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("button", { name: "More" }).getAttribute("aria-expanded")).toBe("true");

    observers[0]!(1000);
    await tick();
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();

    observers[0]!(100);
    await tick();
    expect(screen.getByRole("button", { name: "More" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("moves focus to the first menu entry once per open and leaves it where the user put it after a resize", async () => {
    const observers = stubObserver(100);
    stubWidths();
    const items = [0, 1, 2, 3].map((i) => ({ id: "i" + i, icon: ICONS.more, label: "Item " + i, onclick: vi.fn() }));
    render(OverflowBar, { props: { items, label: "Tools" } });
    await tick();
    await fireEvent.click(screen.getByRole("button", { name: "More" }));
    await tick();
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Item 1" }));
    const reached = screen.getByRole("menuitem", { name: "Item 2" });
    reached.focus();
    observers[0]!(70);
    await tick();
    await tick();
    expect(screen.getByRole("menuitem", { name: "Item 2" })).toBe(reached);
    expect(document.activeElement).toBe(reached);
  });

  it("moves focus to the first toolbar control when choosing the last hidden item removes the More button", async () => {
    stubObserver(100);
    stubWidths();
    const items = [0, 1, 2].map((i) => ({ id: "i" + i, icon: ICONS.more, label: "Item " + i }));
    const view = render(OverflowBar, {
      props: {
        items: items.map((item) => ({ ...item, onclick: () => void view.rerender({ items: items.slice(0, 2).map((x) => ({ ...x, onclick: vi.fn() })), label: "Tools" }) })),
        label: "Tools",
      },
    });
    await tick();
    await fireEvent.click(screen.getByRole("button", { name: "More" }));
    await fireEvent.click(screen.getByRole("menuitem", { name: "Item 2" }));
    await tick();
    await tick();
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Item 0" }));
  });

  it("re-measures when a measuring row changes width with no change to the labels", async () => {
    const observers = stubObserver(250);
    let fullWidth = 100;
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
      configurable: true,
      get(this: HTMLElement) {
        return this.closest('[data-measure="full"]') ? fullWidth : 40;
      },
    });
    const items = [0, 1, 2].map((i) => ({ id: "i" + i, icon: ICONS.more, label: "Item " + i, onclick: vi.fn() }));
    render(OverflowBar, { props: { items, label: "Tools" } });
    await tick();
    // Three 100px labelled items need 300px, over the 250px bar: icon-only, so each button carries an aria-label.
    expect(screen.getByRole("button", { name: "Item 0" }).hasAttribute("aria-label")).toBe(true);
    fullWidth = 60;
    // observers[0] watches the toolbar, observers[1] the labelled measuring row.
    observers[1]!(0);
    await tick();
    expect(screen.getByRole("button", { name: "Item 0" }).hasAttribute("aria-label")).toBe(false);
  });
});

describe("OverflowBar arrow keys", () => {
  it("is one Tab stop and ArrowRight moves focus to the next item", async () => {
    stubObserver(1000);
    stubWidths();
    const items = [0, 1, 2].map((i) => ({ id: "k" + i, icon: ICONS.more, label: "Item " + i, onclick: vi.fn() }));
    render(OverflowBar, { props: { items, label: "Tools" } });
    await tick();
    const buttons = [...screen.getByRole("toolbar", { name: "Tools" }).querySelectorAll<HTMLElement>(".sc-overflow-visible button")];
    expect(buttons.filter((b) => b.getAttribute("tabindex") === "0")).toHaveLength(1);
    buttons[0]!.focus();
    await fireEvent.keyDown(buttons[0]!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(buttons[1]);
    expect(buttons.filter((b) => b.getAttribute("tabindex") === "0")).toEqual([buttons[1]]);
  });

  it("lets a keyboard user arrow onto a disabled item with a reason and read it on activation, while a natively disabled item is skipped", async () => {
    stubObserver(1000);
    stubWidths();
    const items = [
      { id: "a", icon: ICONS.more, label: "Item A", onclick: vi.fn() },
      { id: "b", icon: ICONS.more, label: "Item B", onclick: vi.fn(), disabled: true, reason: "Needs a GM" },
      { id: "c", icon: ICONS.more, label: "Item C", onclick: vi.fn(), disabled: true },
      { id: "d", icon: ICONS.more, label: "Item D", onclick: vi.fn() },
    ];
    render(OverflowBar, { props: { items, label: "Tools" } });
    await tick();
    const a = screen.getByRole("button", { name: "Item A" });
    const b = screen.getByRole("button", { name: "Item B" });
    a.focus();
    await fireEvent.keyDown(a, { key: "ArrowRight" });
    expect(document.activeElement).toBe(b);
    // A native button turns Enter and Space into a click; jsdom does not, so the click stands in for both keys.
    await fireEvent.click(b);
    expect(document.body.querySelector('[role="status"]')?.textContent).toBe("Needs a GM");
    await fireEvent.keyDown(b, { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Item D" }));
  });
});
