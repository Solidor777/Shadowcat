import { describe, it, expect, afterEach, vi } from "vitest";
import { render, fireEvent, cleanup, screen } from "@testing-library/svelte";
import { createRawSnippet } from "svelte";
import Popover from "./Popover.svelte";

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

  it("calls onClose when focus tabs out", async () => {
    const onClose = vi.fn();
    open(onClose);
    await fireEvent.focusOut(screen.getByText("Inside"), { relatedTarget: document.body });
    expect(onClose).toHaveBeenCalledOnce();
  });
});
