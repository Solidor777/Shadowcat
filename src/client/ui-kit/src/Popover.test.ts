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

  it("places the box against the viewport inside a containing block that is offset from it", async () => {
    // Simulates a transformed ancestor at (100, 50): a fixed box's applied left/top land that far from the viewport origin.
    const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const box = (left: number, top: number, width: number, height: number): DOMRect =>
        ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
      if (this.classList.contains("sc-popover")) {
        return box((parseFloat(this.style.left) || 0) + 100, (parseFloat(this.style.top) || 0) + 50, 50, 20);
      }
      return box(300, 320, 80, 20);
    });
    try {
      open(vi.fn());
      await Promise.resolve();
      const dialog = screen.getByRole("dialog", { name: "Panel" });
      expect(dialog.style.left).toBe("200px");
      expect(dialog.style.top).toBe("294px");
    } finally {
      spy.mockRestore();
    }
  });

  it("calls onClose when focus tabs out", async () => {
    const onClose = vi.fn();
    open(onClose);
    await fireEvent.focusOut(screen.getByText("Inside"), { relatedTarget: document.body });
    expect(onClose).toHaveBeenCalledOnce();
  });
});
