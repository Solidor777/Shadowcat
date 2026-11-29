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
});
