import { describe, it, expect, afterEach, vi } from "vitest";
import { render, fireEvent, cleanup, screen } from "@testing-library/svelte";
import { createRawSnippet } from "svelte";
import Popover from "./Popover.svelte";
import { escapeCoordinator, ESCAPE_PRIORITY } from "./escapeCoordinator";

afterEach(cleanup);

/** Renders an open popover over a fresh anchor button, with one button inside. */
function open(onClose: () => void): HTMLElement {
  const anchor = document.createElement("button");
  document.body.appendChild(anchor);
  const children = createRawSnippet(() => ({ render: () => "<button>Inside</button>" }));
  render(Popover, { props: { anchor, open: true, onClose, label: "Panel", children } });
  return anchor;
}

describe("Popover", () => {
  it("renders a labelled dialog while open", () => {
    open(vi.fn());
    expect(screen.getByRole("dialog", { name: "Panel" })).toBeTruthy();
  });

  it("calls onClose on Escape", async () => {
    const onClose = vi.fn();
    open(onClose);
    await fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("closes before the floating panel or modal that holds it on Escape", async () => {
    const panelClose = vi.fn();
    const modalClose = vi.fn();
    const disposePanel = escapeCoordinator.register(ESCAPE_PRIORITY.FLOATING_PANEL, panelClose);
    const disposeModal = escapeCoordinator.register(ESCAPE_PRIORITY.MODAL, modalClose);
    const onClose = vi.fn();
    open(onClose);
    await fireEvent.keyDown(window, { key: "Escape" });
    disposePanel();
    disposeModal();
    expect(onClose).toHaveBeenCalledOnce();
    expect(panelClose).not.toHaveBeenCalled();
    expect(modalClose).not.toHaveBeenCalled();
  });

  it("calls onClose on a pointerdown outside", async () => {
    const onClose = vi.fn();
    open(onClose);
    await fireEvent.pointerDown(document.body);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("ignores a pointerdown inside", async () => {
    const onClose = vi.fn();
    open(onClose);
    await fireEvent.pointerDown(screen.getByText("Inside"));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("ignores focus moving to the anchor", async () => {
    const onClose = vi.fn();
    const anchor = open(onClose);
    await fireEvent.focusOut(screen.getByText("Inside"), { relatedTarget: anchor });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("compensates for an ancestor that becomes the fixed-position containing block", async () => {
    // The popover's own box reports the ancestor's origin (50, 30) on top of its left/top.
    const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.getAttribute("role") === "dialog") {
        const el = this as HTMLElement;
        const left = (parseFloat(el.style.left) || 0) + 50;
        const top = (parseFloat(el.style.top) || 0) + 30;
        return { left, top, right: left + 100, bottom: top + 40, width: 100, height: 40, x: left, y: top, toJSON: () => ({}) };
      }
      return { left: 200, top: 100, right: 260, bottom: 120, width: 60, height: 20, x: 200, y: 100, toJSON: () => ({}) };
    });
    open(vi.fn());
    await Promise.resolve();
    const dialog = screen.getByRole("dialog", { name: "Panel" });
    // Wanted viewport position (200, 124) minus the ancestor origin (50, 30).
    expect(dialog.style.left).toBe("150px");
    expect(dialog.style.top).toBe("94px");
    spy.mockRestore();
  });

  it("calls onClose when focus tabs out", async () => {
    const onClose = vi.fn();
    open(onClose);
    await fireEvent.focusOut(screen.getByText("Inside"), { relatedTarget: document.body });
    expect(onClose).toHaveBeenCalledOnce();
  });
});
