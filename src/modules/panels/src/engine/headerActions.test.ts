import { afterEach, expect, test, vi } from "vitest";
import { GroupHeaderActions, type HeaderActionsGroup } from "./headerActions";
import { STAGE_ID } from "./policy";

/** A group stand-in exposing only the members `GroupHeaderActions` reads: the active panel and the
 * active-panel-change event. */
function fakeGroup(initial: string | undefined): {
  /** The stand-in handed to `GroupHeaderActions`. */
  group: HeaderActionsGroup;
  /** Makes `id` the active panel and fires the change event. */
  activate: (id: string | undefined) => void;
  /** Listeners still subscribed to the change event. */
  listeners: Set<() => void>;
} {
  const listeners = new Set<() => void>();
  const state: {
    /** The active panel stand-in. */
    activePanel: { id: string } | undefined;
  } = { activePanel: initial === undefined ? undefined : { id: initial } };
  const group = {
    get activePanel() {
      return state.activePanel;
    },
    api: {
      onDidActivePanelChange: (listener: () => void) => {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
    },
  };
  return {
    group,
    listeners,
    activate: (id) => {
      state.activePanel = id === undefined ? undefined : { id };
      for (const listener of [...listeners]) listener();
    },
  };
}

let actions: GroupHeaderActions | null = null;

afterEach(() => {
  actions?.dispose();
  actions = null;
  document.body.innerHTML = "";
});

/** Mounts the actions for a group and returns the two buttons.
 * @param group The group stand-in.
 * @param onCommand The command callback under test.
 */
function mountActions(
  group: HeaderActionsGroup,
  onCommand: (id: string, cmd: string, invoker: HTMLElement) => void,
): {
  /** The menu button. */
  menu: HTMLButtonElement;
  /** The close button. */
  close: HTMLButtonElement;
} {
  actions = new GroupHeaderActions(group, onCommand);
  document.body.appendChild(actions.element);
  return {
    menu: actions.element.querySelector<HTMLButtonElement>("button[aria-haspopup='menu']")!,
    close: actions.element.querySelector<HTMLButtonElement>("button:not([aria-haspopup])")!,
  };
}

test("renders a menu button and a close button with their names", () => {
  const { group } = fakeGroup("chat");
  const { menu, close } = mountActions(group, () => {});
  expect(menu.getAttribute("aria-label")).toBe("Panel options");
  expect(menu.getAttribute("aria-haspopup")).toBe("menu");
  expect(close.getAttribute("aria-label")).toBe("Close");
  expect(actions!.element.hidden).toBe(false);
});

test("the close button reports a close command for the active panel", () => {
  const { group } = fakeGroup("chat");
  const onCommand = vi.fn();
  const { close } = mountActions(group, onCommand);
  close.click();
  expect(onCommand).toHaveBeenCalledWith("chat", "close", close);
});

test("after an active-panel change the buttons act on the new panel", async () => {
  const { group, activate } = fakeGroup("chat");
  const onCommand = vi.fn();
  const { menu, close } = mountActions(group, onCommand);
  activate("notes");
  close.click();
  expect(onCommand).toHaveBeenCalledWith("notes", "close", close);

  menu.click();
  await Promise.resolve();
  document.querySelector<HTMLButtonElement>('[data-testid="panel-menu-float"]')!.click();
  expect(onCommand).toHaveBeenCalledWith("notes", "float", menu);
});

test("both buttons are hidden while the stage or no panel is active", () => {
  const { group, activate } = fakeGroup(STAGE_ID);
  mountActions(group, () => {});
  expect(actions!.element.hidden).toBe(true);
  activate("chat");
  expect(actions!.element.hidden).toBe(false);
  activate(undefined);
  expect(actions!.element.hidden).toBe(true);
});

test("the menu button toggles aria-expanded with the popover", async () => {
  const { group } = fakeGroup("chat");
  const { menu } = mountActions(group, () => {});
  menu.click();
  await Promise.resolve();
  expect(menu.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelector('.sc-panel-menu-popover [role="menu"]')).toBeTruthy();
  menu.click();
  expect(menu.getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelector(".sc-panel-menu-popover")).toBeNull();
});

test("dispose unsubscribes from the group and closes an open popover", async () => {
  const { group, listeners } = fakeGroup("chat");
  const { menu } = mountActions(group, () => {});
  menu.click();
  await Promise.resolve();
  expect(listeners.size).toBe(1);
  actions!.dispose();
  expect(listeners.size).toBe(0);
  expect(document.querySelector(".sc-panel-menu-popover")).toBeNull();
});
