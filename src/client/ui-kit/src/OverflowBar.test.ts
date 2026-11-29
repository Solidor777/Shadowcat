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

/** Stubs a ResizeObserver that reports one fixed width as soon as it observes. */
function stubObserver(width: number): void {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      /** The observer callback. */
      cb: ResizeObserverCallback;
      /** Stores the callback. */
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      /** Reports the fixed width at once. */
      observe(target: Element): void {
        this.cb([{ target, contentRect: { width } } as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      /** No-op. */
      unobserve(): void {}
      /** No-op. */
      disconnect(): void {}
    },
  );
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
});
