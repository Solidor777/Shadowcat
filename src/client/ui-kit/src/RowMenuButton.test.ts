import { describe, it, expect, afterEach, vi } from "vitest";
import { render, fireEvent, cleanup, screen } from "@testing-library/svelte";
import RowMenuButton from "./RowMenuButton.svelte";
import type { ContextMenuItem } from "./contextMenu";

afterEach(cleanup);

describe("RowMenuButton", () => {
  it("opens the menu below the button with the current items", async () => {
    const items: ContextMenuItem[] = [{ id: "a", labelKey: "k", action: vi.fn() }];
    const onOpen = vi.fn();
    render(RowMenuButton, { props: { getItems: () => items, label: "Actions", onOpen } });
    const button = screen.getByRole("button", { name: "Actions" });
    button.getBoundingClientRect = () => ({ left: 10, bottom: 40 }) as DOMRect;
    expect(button.getAttribute("aria-haspopup")).toBe("menu");

    await fireEvent.click(button);

    expect(onOpen).toHaveBeenCalledOnce();
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ x: 10, y: 40, items }));
  });

  it("opens nothing for an empty list", async () => {
    const onOpen = vi.fn();
    render(RowMenuButton, { props: { getItems: () => [], label: "Actions", onOpen } });

    await fireEvent.click(screen.getByRole("button", { name: "Actions" }));

    expect(onOpen).not.toHaveBeenCalled();
  });

  it("has no outlined class by default", () => {
    render(RowMenuButton, { props: { getItems: () => [], label: "Actions", onOpen: vi.fn() } });
    expect(screen.getByRole("button", { name: "Actions" }).classList.contains("outlined")).toBe(false);
  });

  it("adds the outlined class when asked", () => {
    render(RowMenuButton, { props: { getItems: () => [], label: "Actions", onOpen: vi.fn(), outlined: true } });
    expect(screen.getByRole("button", { name: "Actions" }).classList.contains("outlined")).toBe(true);
  });
});
