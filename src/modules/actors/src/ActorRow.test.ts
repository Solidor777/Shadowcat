import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { ActorSelection } from "@shadowcat/ui-kit";
import { buildActorDoc, type WireDocument } from "@shadowcat/core";
import ActorRow from "./ActorRow.svelte";

afterEach(() => vi.useRealTimers());

const actor = (): WireDocument =>
  buildActorDoc("w1", "Goblin", { displayName: "Goblin", visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null }, "act1");

const items = [{ id: "locate", labelKey: "actors.locateOnScene", action: () => {} }];

function mount(over: { canOpen?: () => boolean; actorSelection?: ActorSelection } = {}) {
  const onOpen = vi.fn();
  const onMenu = vi.fn();
  render(ActorRow, {
    props: { actor: actor(), onOpen, getMenuItems: () => items, onMenu, canOpen: over.canOpen },
    context: setAppContextForTest({ role: "gm", world: "w1", actorSelection: over.actorSelection }),
  });
  return { onOpen, onMenu };
}

describe("ActorRow", () => {
  it("opens the sheet when the name is pressed", async () => {
    const { onOpen } = mount();
    await fireEvent.click(screen.getByRole("button", { name: "Goblin" }));
    expect(onOpen).toHaveBeenCalledWith("act1");
  });

  it("opens the same items by right-click and by the actions button", async () => {
    const { onMenu } = mount();
    await fireEvent.contextMenu(screen.getByTestId("actor-row"), { clientX: 5, clientY: 6 });
    await fireEvent.click(screen.getByRole("button", { name: "actors.rowActions" }));
    expect(onMenu).toHaveBeenCalledTimes(2);
    expect(onMenu.mock.calls[0][0].items).toBe(items);
    expect(onMenu.mock.calls[1][0].items).toBe(items);
    expect(onMenu.mock.calls[0][0]).toMatchObject({ x: 5, y: 6 });
  });

  it("opens the menu on a touch long press", async () => {
    vi.useFakeTimers();
    const { onMenu } = mount();
    await fireEvent.pointerDown(screen.getByTestId("actor-row"), { pointerType: "touch", clientX: 3, clientY: 4 });
    vi.advanceTimersByTime(600);
    expect(onMenu).toHaveBeenCalledTimes(1);
  });

  it("opens nothing by right-click or long press while canOpen is false", async () => {
    vi.useFakeTimers();
    const { onMenu } = mount({ canOpen: () => false });
    const row = screen.getByTestId("actor-row");
    await fireEvent.contextMenu(row);
    await fireEvent.pointerDown(row, { pointerType: "touch", clientX: 3, clientY: 4 });
    vi.advanceTimersByTime(600);
    expect(onMenu).not.toHaveBeenCalled();
  });

  it("selects the actor for placement from the portrait button", async () => {
    const actorSelection = new ActorSelection();
    mount({ actorSelection });
    const select = screen.getByRole("button", { name: "actors.selectActor" });
    expect(select.getAttribute("aria-pressed")).toBe("false");
    await fireEvent.click(select);
    expect(actorSelection.selectedId).toBe("act1");
    expect(select.getAttribute("aria-pressed")).toBe("true");
  });
});
