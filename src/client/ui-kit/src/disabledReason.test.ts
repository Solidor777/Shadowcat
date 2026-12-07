import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { disabledReason, DISABLED_REASON_MS } from "./disabledReason";

let node: HTMLButtonElement;

beforeEach(() => {
  vi.useFakeTimers();
  node = document.createElement("button");
  document.body.appendChild(node);
});

afterEach(() => {
  node.remove();
  vi.useRealTimers();
  document.body.querySelectorAll("[role=status]").forEach((el) => el.remove());
});

describe("disabledReason", () => {
  it("marks the node aria-disabled without the disabled property", () => {
    disabledReason(node, { disabled: true, reason: "Needs a GM" });
    expect(node.getAttribute("aria-disabled")).toBe("true");
    expect(node.hasAttribute("disabled")).toBe(false);
  });

  it("swallows the click, shows the reason, and hides it after the delay", () => {
    disabledReason(node, { disabled: true, reason: "Needs a GM" });
    const listener = vi.fn();
    node.addEventListener("click", listener);
    node.click();
    expect(listener).not.toHaveBeenCalled();
    expect(document.body.querySelector("[role=status]")?.textContent).toBe("Needs a GM");
    vi.advanceTimersByTime(DISABLED_REASON_MS);
    expect(document.body.querySelector("[role=status]")).toBeNull();
  });

  it("update to enabled removes aria-disabled and lets clicks through", () => {
    const action = disabledReason(node, { disabled: true, reason: "Needs a GM" });
    action.update({ disabled: false, reason: "Needs a GM" });
    const listener = vi.fn();
    node.addEventListener("click", listener);
    node.click();
    expect(node.hasAttribute("aria-disabled")).toBe(false);
    expect(listener).toHaveBeenCalledOnce();
    expect(document.body.querySelector("[role=status]")).toBeNull();
  });

  it("destroy removes the bubble and the click guard", () => {
    const action = disabledReason(node, { disabled: true, reason: "Needs a GM" });
    node.click();
    action.destroy();
    expect(document.body.querySelector("[role=status]")).toBeNull();
    const listener = vi.fn();
    node.addEventListener("click", listener);
    node.click();
    expect(listener).toHaveBeenCalledOnce();
  });

  /** Stubs layout: the node sits at `anchor`, and every other element measures as `bubble`. */
  function stubLayout(anchor: Partial<DOMRect>, bubble: Partial<DOMRect>): void {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}), ...(this === node ? anchor : bubble) } as DOMRect;
    });
  }

  it("moves the bubble above the control when below would run off the viewport bottom", () => {
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(800);
    stubLayout({ top: 760, bottom: 790, left: 100, right: 140, width: 40, height: 30 }, { top: 796, bottom: 846, left: 60, right: 180, width: 120, height: 50 });
    disabledReason(node, { disabled: true, reason: "Needs a GM" });
    node.click();
    const bubble = document.body.querySelector("[role=status]") as HTMLElement;
    expect(bubble.style.transform).toBe("translate(-50%, -100%)");
    expect(bubble.style.top).toBe("754px");
  });

  it("keeps the bubble below the control when it fits", () => {
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(800);
    stubLayout({ top: 100, bottom: 130, left: 100, right: 140, width: 40, height: 30 }, { top: 136, bottom: 186, left: 60, right: 180, width: 120, height: 50 });
    disabledReason(node, { disabled: true, reason: "Needs a GM" });
    node.click();
    expect((document.body.querySelector("[role=status]") as HTMLElement).style.transform).toBe("translateX(-50%)");
  });

  it("shifts the bubble left so its right edge stays inside the viewport", () => {
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(1000);
    stubLayout({ top: 100, bottom: 130, left: 940, right: 980, width: 40, height: 30 }, { top: 136, bottom: 186, left: 900, right: 1060, width: 160, height: 50 });
    disabledReason(node, { disabled: true, reason: "Needs a GM" });
    node.click();
    // The anchor centre is 960; the bubble overflows by 60px plus the 4px edge gap.
    expect((document.body.querySelector("[role=status]") as HTMLElement).style.left).toBe("896px");
  });
});
