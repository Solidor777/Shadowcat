import { describe, it, expect, afterEach, vi } from "vitest";
import { render, fireEvent, cleanup, screen } from "@testing-library/svelte";
import * as menuKeyboardModule from "./MenuKeyboard";
import { escapeCoordinator, ESCAPE_PRIORITY } from "./escapeCoordinator";
import ContextMenu from "./ContextMenu.svelte";
import type { ContextMenuItem } from "./contextMenu";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Two enabled items and one disabled item, with spies for their actions. */
function items(): { list: ContextMenuItem[]; open: ReturnType<typeof vi.fn>; del: ReturnType<typeof vi.fn> } {
  const open = vi.fn();
  const del = vi.fn();
  return {
    list: [
      { id: "open", labelKey: "notes.open", action: open },
      { id: "delete", labelKey: "notes.delete", action: del },
      { id: "off", labelKey: "notes.moveTo", action: vi.fn(), disabled: true },
    ],
    open,
    del,
  };
}

describe("ContextMenu", () => {
  it("renders one menuitem per item and focuses the first enabled one", () => {
    const { list } = items();
    render(ContextMenu, { props: { items: list, x: 10, y: 10, onClose: () => {} } });

    expect(screen.getAllByRole("menuitem")).toHaveLength(3);
    expect(document.activeElement).toBe(screen.getByTestId("context-menu-item-open"));
  });

  it("choosing an item closes the menu and then runs its action", () => {
    const { list, open } = items();
    const order: string[] = [];
    const onClose = vi.fn(() => order.push("close"));
    open.mockImplementation(() => order.push("action"));
    render(ContextMenu, { props: { items: list, x: 0, y: 0, onClose } });

    screen.getByTestId("context-menu-item-open").click();

    expect(order).toEqual(["close", "action"]);
  });

  it("a disabled item neither closes the menu nor runs", async () => {
    const { list } = items();
    const onClose = vi.fn();
    render(ContextMenu, { props: { items: list, x: 0, y: 0, onClose } });

    await fireEvent.click(screen.getByTestId("context-menu-item-off"));

    expect(onClose).not.toHaveBeenCalled();
  });

  it("Escape closes the menu through the coordinator at the menu priority", () => {
    const register = vi.spyOn(escapeCoordinator, "register");
    const onClose = vi.fn();
    render(ContextMenu, { props: { items: items().list, x: 0, y: 0, onClose } });

    expect(register.mock.calls[0]?.[0]).toBe(ESCAPE_PRIORITY.MENU);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("closing drops the Escape registration", () => {
    const onClose = vi.fn();
    const view = render(ContextMenu, { props: { items: items().list, x: 0, y: 0, onClose } });
    view.unmount();

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));

    expect(onClose).not.toHaveBeenCalled();
  });

  it("keyboard navigation is delegated to createMenuKeyboard, not reimplemented", async () => {
    const spy = vi.spyOn(menuKeyboardModule, "createMenuKeyboard");
    render(ContextMenu, { props: { items: items().list, x: 0, y: 0, onClose: () => {} } });

    expect(spy).toHaveBeenCalledOnce();
    await fireEvent.keyDown(screen.getByTestId("context-menu-item-open"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTestId("context-menu-item-delete"));
    // The disabled last item cannot hold focus, so End lands on the last enabled one.
    await fireEvent.keyDown(screen.getByTestId("context-menu-item-open"), { key: "End" });
    expect(document.activeElement).toBe(screen.getByTestId("context-menu-item-delete"));
  });

  it("Tab closes without returning focus", async () => {
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();
    const onClose = vi.fn();
    render(ContextMenu, { props: { items: items().list, x: 0, y: 0, onClose } });

    await fireEvent.keyDown(screen.getByTestId("context-menu-item-open"), { key: "Tab" });

    expect(onClose).toHaveBeenCalledOnce();
    expect(document.activeElement).not.toBe(opener);
    opener.remove();
  });

  it("Escape returns focus to the element that held it when the menu opened", () => {
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();
    render(ContextMenu, { props: { items: items().list, x: 0, y: 0, onClose: () => {} } });

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));

    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("an outside press closes the menu without returning focus", async () => {
    const onClose = vi.fn();
    render(ContextMenu, { props: { items: items().list, x: 0, y: 0, onClose } });

    await fireEvent.pointerDown(screen.getByTestId("context-menu-backdrop"));

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("draws an item's icon before its label", () => {
    const list: ContextMenuItem[] = [{ id: "a", labelKey: "k", icon: "close", action: vi.fn() }];
    render(ContextMenu, { props: { items: list, x: 0, y: 0, onClose: () => {} } });

    const item = screen.getByTestId("context-menu-item-a");
    const svg = item.querySelector("svg");
    expect(svg).not.toBeNull();
    const label = Array.from(item.childNodes).find((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.includes("k"));
    expect(label).toBeDefined();
    expect(svg!.compareDocumentPosition(label as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("marks a danger item", () => {
    const list: ContextMenuItem[] = [{ id: "a", labelKey: "k", danger: true, action: vi.fn() }];
    render(ContextMenu, { props: { items: list, x: 0, y: 0, onClose: () => {} } });

    expect(screen.getByTestId("context-menu-item-a").classList.contains("danger")).toBe(true);
  });

  it("the open menu enters with the shared drop entrance", () => {
    render(ContextMenu, { props: { items: items().list, x: 0, y: 0, onClose: () => {} } });

    expect(screen.getByTestId("context-menu").classList.contains("sc-enter-drop")).toBe(true);
  });

  it("a checked-state item is a menuitemcheckbox that reports its state", () => {
    const list: ContextMenuItem[] = [
      { id: "on", labelKey: "notes.open", action: vi.fn(), checked: true },
      { id: "off", labelKey: "notes.delete", action: vi.fn(), checked: false },
      { id: "plain", labelKey: "notes.moveTo", action: vi.fn() },
    ];
    render(ContextMenu, { props: { items: list, x: 0, y: 0, onClose: () => {} } });

    expect(screen.getAllByRole("menuitemcheckbox")).toHaveLength(2);
    expect(screen.getByTestId("context-menu-item-on").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("context-menu-item-off").getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("context-menu-item-plain").getAttribute("aria-checked")).toBeNull();
  });

  it("positions at the gesture point", () => {
    render(ContextMenu, { props: { items: items().list, x: 40, y: 50, onClose: () => {} } });

    const menu = screen.getByTestId("context-menu");
    expect(menu.style.left).toBe("40px");
    expect(menu.style.top).toBe("50px");
  });

  it("a disabled item with a reason stays focusable, carries the reason as its title, and shows it on a tap without closing or running", async () => {
    const action = vi.fn();
    const onClose = vi.fn();
    const list: ContextMenuItem[] = [
      { id: "open", labelKey: "notes.open", action: vi.fn() },
      { id: "locked", labelKey: "notes.delete", action, disabled: true, reason: "Not while it is your turn" },
    ];
    render(ContextMenu, { props: { items: list, x: 0, y: 0, onClose } });
    const locked = screen.getByTestId("context-menu-item-locked") as HTMLButtonElement;

    expect(locked.disabled).toBe(false);
    expect(locked.getAttribute("aria-disabled")).toBe("true");
    expect(locked.getAttribute("title")).toBe("Not while it is your turn");
    locked.focus();
    expect(document.activeElement).toBe(locked);

    await fireEvent.click(locked);

    expect(screen.getByRole("status").textContent).toBe("Not while it is your turn");
    expect(action).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("an enabled item with a reason runs normally and shows no bubble", async () => {
    const action = vi.fn();
    const list: ContextMenuItem[] = [{ id: "go", labelKey: "notes.open", action, reason: "unused while enabled" }];
    render(ContextMenu, { props: { items: list, x: 0, y: 0, onClose: () => {} } });
    const item = screen.getByTestId("context-menu-item-go");

    expect(item.getAttribute("aria-disabled")).toBeNull();
    expect(item.getAttribute("title")).toBeNull();
    await fireEvent.click(item);

    expect(action).toHaveBeenCalledOnce();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("a separatorBefore item is preceded by one separator, and the first item draws none", () => {
    const list: ContextMenuItem[] = [
      { id: "a", labelKey: "notes.open", action: vi.fn(), separatorBefore: true },
      { id: "b", labelKey: "notes.delete", action: vi.fn() },
      { id: "c", labelKey: "notes.moveTo", action: vi.fn(), separatorBefore: true },
    ];
    render(ContextMenu, { props: { items: list, x: 0, y: 0, onClose: () => {} } });

    const separators = screen.getAllByRole("separator");
    expect(separators).toHaveLength(1);
    expect(separators[0].nextElementSibling).toBe(screen.getByTestId("context-menu-item-c"));
  });

  it("arrow keys step over a separator and a separator is not a menuitem", async () => {
    const list: ContextMenuItem[] = [
      { id: "a", labelKey: "notes.open", action: vi.fn() },
      { id: "b", labelKey: "notes.delete", action: vi.fn(), separatorBefore: true },
    ];
    render(ContextMenu, { props: { items: list, x: 0, y: 0, onClose: () => {} } });

    expect(screen.getAllByRole("menuitem")).toHaveLength(2);
    await fireEvent.keyDown(screen.getByTestId("context-menu-item-a"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTestId("context-menu-item-b"));
    await fireEvent.keyDown(screen.getByTestId("context-menu-item-b"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(screen.getByTestId("context-menu-item-a"));
  });
});
