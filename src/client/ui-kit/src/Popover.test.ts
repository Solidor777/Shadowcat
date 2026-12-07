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

  it("places the settled box where the placement says while the enter animation offsets the measured rect", async () => {
    // The enter animation translates the box by (0, -6) at progress 0; getBoundingClientRect includes it.
    const animY = -6;
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const box = (left: number, top: number, width: number, height: number): DOMRect =>
        ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
      if (this.classList.contains("sc-popover")) {
        return box(parseFloat(this.style.left) || 0, (parseFloat(this.style.top) || 0) + animY, 50, 20);
      }
      return box(300, 320, 80, 20);
    });
    const realComputedStyle = window.getComputedStyle.bind(window);
    const styleSpy = vi.spyOn(window, "getComputedStyle").mockImplementation((node: Element, pseudo?: string | null) => {
      const style = realComputedStyle(node, pseudo);
      if (!node.classList.contains("sc-popover")) return style;
      return new Proxy(style, {
        get: (target, prop) => (prop === "transform" ? `matrix(1, 0, 0, 1, 0, ${animY})` : Reflect.get(target, prop)),
      });
    });
    try {
      const anchor = document.createElement("button");
      document.body.appendChild(anchor);
      const children = createRawSnippet(() => ({ render: () => "<button>Inside</button>" }));
      render(Popover, { props: { anchor, open: true, onClose: vi.fn(), label: "Panel", placement: "above", children } });
      await Promise.resolve();
      const dialog = screen.getByRole("dialog", { name: "Panel" });
      // above: anchor top 320 - height 20 - gap 4.
      expect(dialog.style.top).toBe("296px");
      expect(dialog.style.left).toBe("300px");
    } finally {
      rectSpy.mockRestore();
      styleSpy.mockRestore();
    }
  });

  it("keeps the bordered, shadowed frame unmasked and fades an inner scroller", async () => {
    open(vi.fn());
    const frame = screen.getByRole("dialog", { name: "Panel" });
    for (const el of [frame, ...frame.querySelectorAll<HTMLElement>("*")]) {
      Object.defineProperty(el, "scrollHeight", { configurable: true, value: 1000 });
      Object.defineProperty(el, "clientHeight", { configurable: true, value: 100 });
      Object.defineProperty(el, "scrollTop", { configurable: true, writable: true, value: 0 });
      el.dispatchEvent(new Event("scroll"));
    }
    const scroller = await vi.waitFor(() => {
      const found = frame.querySelector<HTMLElement>("[data-fade-bottom]");
      expect(found).not.toBeNull();
      return found!;
    });
    expect(scroller).not.toBe(frame);
    expect(scroller.contains(screen.getByText("Inside"))).toBe(true);
    expect(scroller.style.getPropertyValue("mask-image")).toContain("linear-gradient");
    expect(frame.hasAttribute("data-fade-bottom")).toBe(false);
    expect(frame.style.getPropertyValue("mask-image")).toBe("");
  });

  it("lives under the document body, outside the anchor's own ancestors", () => {
    const area = document.body.appendChild(document.createElement("div"));
    const anchor = area.appendChild(document.createElement("button"));
    const children = createRawSnippet(() => ({ render: () => "<button>Inside</button>" }));
    render(Popover, { props: { anchor, open: true, onClose: vi.fn(), label: "Panel", children }, target: area });
    expect(screen.getByRole("dialog", { name: "Panel" }).parentElement).toBe(document.body);
    area.remove();
  });

  it("removes its box when the popover is destroyed while open", () => {
    const { unmount } = render(Popover, {
      props: { anchor: document.body.appendChild(document.createElement("button")), open: true, onClose: vi.fn(), label: "Panel", children: createRawSnippet(() => ({ render: () => "<button>Inside</button>" })) },
    });
    unmount();
    expect(screen.queryByRole("dialog", { name: "Panel" })).toBeNull();
  });

  it("treats a press and focus inside a popover opened from within it as inside", async () => {
    const onCloseOuter = vi.fn();
    const outerAnchor = document.body.appendChild(document.createElement("button"));
    render(Popover, {
      props: { anchor: outerAnchor, open: true, onClose: onCloseOuter, label: "Outer", children: createRawSnippet(() => ({ render: () => "<button>Open inner</button>" })) },
    });
    const innerAnchor = screen.getByText("Open inner");
    render(Popover, {
      props: { anchor: innerAnchor, open: true, onClose: vi.fn(), label: "Inner", children: createRawSnippet(() => ({ render: () => "<button>Choice</button>" })) },
    });
    await fireEvent.pointerDown(screen.getByText("Choice"));
    await fireEvent.focusOut(screen.getByText("Open inner"), { relatedTarget: screen.getByText("Choice") });
    expect(onCloseOuter).not.toHaveBeenCalled();
    await fireEvent.pointerDown(document.body);
    expect(onCloseOuter).toHaveBeenCalledOnce();
  });

  it("calls onClose when focus tabs out", async () => {
    const onClose = vi.fn();
    open(onClose);
    await fireEvent.focusOut(screen.getByText("Inside"), { relatedTarget: document.body });
    expect(onClose).toHaveBeenCalledOnce();
  });
});
