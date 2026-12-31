import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { longPressLabel } from "./longPressLabel";

let node: HTMLButtonElement;

/**
 * Dispatches a pointer event of the given type from a pointer kind.
 * @param type - The pointer event name.
 * @param pointerType - The pointer kind.
 * @param x - The client x.
 * @param y - The client y.
 * @example fire("pointerdown", "touch", 0, 0);
 */
function fire(type: string, pointerType: string, x = 0, y = 0): void {
  const e = new Event(type, { bubbles: true }) as Event & { pointerType: string; clientX: number; clientY: number };
  e.pointerType = pointerType;
  e.clientX = x;
  e.clientY = y;
  node.dispatchEvent(e);
}

const bubble = (): string | undefined => document.body.querySelector("[data-long-press-label]")?.textContent ?? undefined;

beforeEach(() => {
  vi.useFakeTimers();
  node = document.createElement("button");
  document.body.appendChild(node);
});

afterEach(() => {
  node.remove();
  vi.useRealTimers();
});

describe("longPressLabel", () => {
  it("shows the label after a held touch and hides it 1500 ms after release", () => {
    longPressLabel(node, { label: "Pan" });
    fire("pointerdown", "touch");
    vi.advanceTimersByTime(499);
    expect(bubble()).toBeUndefined();
    vi.advanceTimersByTime(1);
    expect(bubble()).toBe("Pan");
    fire("pointerup", "touch");
    vi.advanceTimersByTime(1499);
    expect(bubble()).toBe("Pan");
    vi.advanceTimersByTime(1);
    expect(bubble()).toBeUndefined();
  });

  it("never arms for a mouse", () => {
    longPressLabel(node, { label: "Pan" });
    fire("pointerdown", "mouse");
    vi.advanceTimersByTime(2000);
    expect(bubble()).toBeUndefined();
  });

  it("cancels when the finger moves past the slop", () => {
    longPressLabel(node, { label: "Pan" });
    fire("pointerdown", "touch");
    fire("pointermove", "touch", 20, 0);
    vi.advanceTimersByTime(1000);
    expect(bubble()).toBeUndefined();
  });

  it("swallows the click that ends a hold and lets the next tap through", () => {
    const pressed = vi.fn();
    node.addEventListener("click", pressed);
    longPressLabel(node, { label: "Reads the label only" });
    fire("pointerdown", "touch");
    vi.advanceTimersByTime(500);
    fire("pointerup", "touch");
    node.click();
    expect(pressed).not.toHaveBeenCalled();
    fire("pointerdown", "touch");
    fire("pointerup", "touch");
    node.click();
    expect(pressed).toHaveBeenCalledTimes(1);
  });

  it("shows the updated label", () => {
    const action = longPressLabel(node, { label: "Pan" });
    action.update({ label: "Zoom" });
    fire("pointerdown", "touch");
    vi.advanceTimersByTime(500);
    expect(bubble()).toBe("Zoom");
  });
});
