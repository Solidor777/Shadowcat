import { describe, test, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/svelte";
import { tick } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { i18n } from "@shadowcat/ui-kit";
import type { PanelMeta } from "@shadowcat/core";
import DockChips from "./DockChips.svelte";
import dockChipsSource from "./DockChips.svelte?raw";

/** The jsdom width getter, put back after each test. */
const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")!;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", originalOffsetWidth);
});

/** The callbacks of every observer the component created, so a test can report a new width.
 * @example
 * ```
 * const observers = stubObserver(350);
 * ```
 */
type Observers = ((width: number) => void)[];

/**
 * Stubs a ResizeObserver that reports `width` as soon as it observes and again on demand.
 * @param width - The row's initial content width.
 * @returns The report functions, one per observer.
 * @example
 * ```
 * const observers = stubObserver(350);
 * observers[0](200);
 * ```
 */
function stubObserver(width: number): Observers {
  const reports: Observers = [];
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

/** Makes a measured chip 100px wide and the "+N" button 40px.
 * @example
 * ```
 * stubWidths();
 * ```
 */
function stubWidths(): void {
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains("more") ? 40 : this.classList.contains("chip") ? 100 : 0;
    },
  });
}

/**
 * Renders the chips for `n` hidden panels named by their ids.
 * @param n - How many panels are minimized.
 * @param onRestore - Called with the id of a restored panel.
 * @returns The render result.
 * @example
 * ```
 * const view = renderChips(6, () => {});
 * ```
 */
function renderChips(n: number, onRestore: (id: string) => void) {
  const minimized = Array.from({ length: n }, (_, i) => "p" + i);
  const meta = new Map<string, PanelMeta>(minimized.map((id) => [id, { labelKey: id + ".tab", icon: "audio" } as PanelMeta]));
  const context = setAppContextForTest({ t: (k, p) => i18n.t(k, p), plural: (k, c, p) => i18n.plural(k, c, p) });
  return render(DockChips, { props: { minimized, meta, onRestore }, context });
}

describe("DockChips overflow", () => {
  test("chips that do not fit move behind a +N button named with the count, and its menu restores a panel", async () => {
    stubObserver(350);
    stubWidths();
    const onRestore = vi.fn();
    renderChips(6, onRestore);
    await tick();

    // Three 100px chips plus the 40px button fill 340 of the 350px row.
    expect(screen.getByTestId("chip-p0")).toBeTruthy();
    expect(screen.getByTestId("chip-p2")).toBeTruthy();
    expect(screen.queryByTestId("chip-p3")).toBeNull();
    const more = screen.getByTestId("chip-more");
    expect(more.textContent).toBe("+3");
    expect(more.getAttribute("aria-label")).toBe("3 more hidden panels");

    await fireEvent.click(more);
    const entry = screen.getByTestId("chip-p4");
    expect(entry.getAttribute("role")).toBe("menuitem");
    expect(entry.getAttribute("aria-label")).toBe("Restore p4.tab");
    await fireEvent.click(entry);
    expect(onRestore).toHaveBeenCalledExactlyOnceWith("p4");
  });

  test("names a single hidden panel in the singular", async () => {
    stubObserver(250);
    stubWidths();
    renderChips(3, () => {});
    await tick();
    expect(screen.getByTestId("chip-more").getAttribute("aria-label")).toBe("1 more hidden panel");
  });

  test("shows no +N button while every chip fits", async () => {
    stubObserver(300);
    stubWidths();
    renderChips(3, () => {});
    await tick();
    expect(screen.queryByTestId("chip-more")).toBeNull();
    expect(screen.getByTestId("chip-p2")).toBeTruthy();
  });

  test("re-fits when the row resizes", async () => {
    const observers = stubObserver(350);
    stubWidths();
    renderChips(6, () => {});
    await tick();
    expect(screen.getByTestId("chip-more").textContent).toBe("+3");
    observers[0](650);
    await tick();
    expect(screen.queryByTestId("chip-more")).toBeNull();
    expect(screen.getByTestId("chip-p5")).toBeTruthy();
    observers[0](150);
    await tick();
    expect(screen.getByTestId("chip-more").textContent).toBe("+5");
  });

  test("re-fits when chips are added", async () => {
    stubObserver(350);
    stubWidths();
    const meta = new Map<string, PanelMeta>(["a", "b", "c", "d", "e"].map((id) => [id, { labelKey: id + ".tab", icon: "audio" } as PanelMeta]));
    const context = setAppContextForTest({ t: (k, p) => i18n.t(k, p), plural: (k, c, p) => i18n.plural(k, c, p) });
    const view = render(DockChips, { props: { minimized: ["a", "b", "c"], meta, onRestore: () => {} }, context });
    await tick();
    expect(screen.queryByTestId("chip-more")).toBeNull();
    await view.rerender({ minimized: ["a", "b", "c", "d", "e"], meta, onRestore: () => {} });
    await tick();
    expect(screen.getByTestId("chip-more").textContent).toBe("+2");
  });

  test("the +N button is reached by arrow keys along the row, Escape closes its menu and returns focus to it", async () => {
    stubObserver(350);
    stubWidths();
    renderChips(6, () => {});
    await tick();
    const last = screen.getByTestId("chip-p2");
    const more = screen.getByTestId("chip-more");
    last.focus();
    await fireEvent.keyDown(last, { key: "ArrowRight" });
    expect(document.activeElement).toBe(more);

    await fireEvent.click(more);
    await tick();
    const first = screen.getByTestId("chip-p3");
    expect(document.activeElement).toBe(first);
    await fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTestId("chip-p4"));
    await fireEvent.keyDown(window, { key: "Escape" });
    await tick();
    expect(screen.queryByTestId("chip-p3")).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  test("a chip takes its touch height from the global coarse rule and the +N button is 44px wide on a coarse pointer", () => {
    expect(dockChipsSource).not.toMatch(/min-height:\s*44px/);
    expect(dockChipsSource).toMatch(/@media \(pointer: coarse\)\s*\{\s*\.chip\.more\s*\{[^{}]*min-width:\s*var\(--input-height-coarse\)/);
  });

  test("restoring the last hidden panel from the menu moves focus to the first chip", async () => {
    stubObserver(350);
    stubWidths();
    const minimized = ["p0", "p1", "p2", "p3"];
    const meta = new Map<string, PanelMeta>(minimized.map((id) => [id, { labelKey: id + ".tab", icon: "audio" } as PanelMeta]));
    const context = setAppContextForTest({ t: (k, p) => i18n.t(k, p), plural: (k, c, p) => i18n.plural(k, c, p) });
    const view = render(DockChips, {
      props: { minimized, meta, onRestore: (id: string) => void view.rerender({ minimized: minimized.filter((m) => m !== id), meta, onRestore: () => {} }) },
      context,
    });
    await tick();
    expect(screen.getByTestId("chip-more").textContent).toBe("+1");
    await fireEvent.click(screen.getByTestId("chip-more"));
    await fireEvent.click(screen.getByTestId("chip-p3"));
    await tick();
    await tick();
    expect(screen.queryByTestId("chip-more")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("chip-p0"));
  });

  test("a resize while the menu is open leaves focus on the entry the user reached", async () => {
    const observers = stubObserver(350);
    stubWidths();
    renderChips(6, () => {});
    await tick();
    await fireEvent.click(screen.getByTestId("chip-more"));
    await tick();
    expect(document.activeElement).toBe(screen.getByTestId("chip-p3"));
    const second = screen.getByTestId("chip-p4");
    second.focus();
    observers[0](250);
    await tick();
    await tick();
    expect(screen.getByTestId("chip-more").textContent).toBe("+4");
    expect(document.activeElement).toBe(second);
  });

  test("re-fits when a chip's width changes with no change to its label", async () => {
    const observers = stubObserver(350);
    let chipWidth = 100;
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("more") ? 40 : this.classList.contains("chip") ? chipWidth : 0;
      },
    });
    renderChips(6, () => {});
    await tick();
    expect(screen.getByTestId("chip-more").textContent).toBe("+3");
    chipWidth = 200;
    // observers[0] watches the row, observers[1] the hidden measuring row.
    observers[1](0);
    await tick();
    expect(screen.getByTestId("chip-more").textContent).toBe("+5");
  });

  test("counts the flex gap so the visible chips and the +N button fit the row", async () => {
    stubObserver(350);
    stubWidths();
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation((el: Element, pseudo?: string | null) => {
      const style = real(el, pseudo);
      return el.parentElement?.classList.contains("measure") ? ({ columnGap: "8px" } as CSSStyleDeclaration) : style;
    });
    renderChips(6, () => {});
    await tick();
    // Three 100px chips, the 40px button and three 8px gaps need 364px, over the 350px row: two chips fit.
    expect(screen.queryByTestId("chip-p2")).toBeNull();
    expect(screen.getByTestId("chip-p1")).toBeTruthy();
    expect(screen.getByTestId("chip-more").textContent).toBe("+4");
  });

  test("re-fits when a chip is renamed", async () => {
    stubObserver(350);
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("more") ? 40 : this.classList.contains("chip") ? (this.textContent ?? "").trim().length * 10 : 0;
      },
    });
    const ids = ["p0", "p1", "p2", "p3"];
    // A reactive map renames chips in place, so no prop changes and only the labels signal a re-measure.
    const meta = new SvelteMap<string, PanelMeta>(ids.map((id) => [id, { labelKey: id + ".tab", icon: "audio" } as PanelMeta]));
    const context = setAppContextForTest({ t: (k, p) => i18n.t(k, p), plural: (k, c, p) => i18n.plural(k, c, p) });
    render(DockChips, { props: { minimized: ids, meta, onRestore: () => {} }, context });
    await tick();
    expect(screen.queryByTestId("chip-more")).toBeNull();
    for (const id of ids) meta.set(id, { labelKey: id + ".a.much.longer.tab", icon: "audio" } as PanelMeta);
    await tick();
    expect(screen.getByTestId("chip-more")).toBeTruthy();
  });
});
