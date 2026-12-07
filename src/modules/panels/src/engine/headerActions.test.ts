import { afterEach, expect, test, vi } from "vitest";
import { GroupHeaderActions, mountPanelMenu, type HeaderActionsGroup, type ZoneCollapseControl } from "./headerActions";
import type { LayoutOp } from "../layout/tree";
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
    id: "group-a",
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
    close: actions.element.querySelector<HTMLButtonElement>(".sc-group-close-btn")!,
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

/** A zone-collapse stand-in whose group lives at `where`.
 * @param where The zone and index the group reports, or `undefined` for an unknown group.
 * @param collapsed Whether the group's zone starts collapsed.
 */
function fakeCollapse(
  where: { zone: "right" | "bottom" | "left"; index: number } | undefined,
  collapsed = false,
): {
  /** The stand-in handed to `GroupHeaderActions`. */
  control: ZoneCollapseControl;
  /** Ops the buttons emitted. */
  ops: LayoutOp[];
  /** Sets the zone's collapsed state and notifies subscribers. */
  setCollapsed: (value: boolean) => void;
} {
  const ops: LayoutOp[] = [];
  const listeners = new Set<() => void>();
  let state = collapsed;
  return {
    ops,
    control: {
      zoneOf: () => where,
      isCollapsed: () => state,
      emit: (op) => ops.push(op),
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    setCollapsed: (value) => {
      state = value;
      for (const listener of [...listeners]) listener();
    },
  };
}

/** Mounts the actions with a collapse control and returns the collapse button.
 * @param zone The zone and index the group reports.
 * @param collapsed Whether the zone starts collapsed.
 */
function mountCollapsible(
  zone: { zone: "right" | "bottom" | "left"; index: number },
  collapsed = false,
): ReturnType<typeof fakeCollapse> & {
  /** The collapse button. */
  button: HTMLButtonElement;
} {
  const fake = fakeCollapse(zone, collapsed);
  actions = new GroupHeaderActions(fakeGroup("chat").group, () => {}, fake.control);
  document.body.appendChild(actions.element);
  return { ...fake, button: actions.element.querySelector<HTMLButtonElement>(".sc-group-collapse-btn")! };
}

test("the bottom zone's first group shows Collapse and emits collapseZone", () => {
  const { button, ops } = mountCollapsible({ zone: "bottom", index: 0 });
  expect(button.hidden).toBe(false);
  expect(button.getAttribute("aria-label")).toBe("Collapse");
  button.click();
  expect(ops).toEqual([{ op: "collapseZone", zone: "bottom", collapsed: true }]);
});

test("a collapsed bottom zone shows Expand and emits an expand op, following later state changes", () => {
  const { button, ops, setCollapsed } = mountCollapsible({ zone: "bottom", index: 0 }, true);
  expect(button.getAttribute("aria-label")).toBe("Expand");
  button.click();
  expect(ops).toEqual([{ op: "collapseZone", zone: "bottom", collapsed: false }]);
  setCollapsed(false);
  expect(button.getAttribute("aria-label")).toBe("Collapse");
});

test("a right-zone group and a later bottom group show no collapse button", () => {
  expect(mountCollapsible({ zone: "right", index: 0 }).button.hidden).toBe(true);
  actions?.dispose();
  document.body.innerHTML = "";
  expect(mountCollapsible({ zone: "bottom", index: 1 }).button.hidden).toBe(true);
});

/** Makes every element report a rect: the popover a fixed menu size, any other element `anchorRect`.
 * @param anchorRect The rect the anchor reports.
 */
function stubRects(anchorRect: DOMRect): void {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("sc-panel-menu-popover") ? new DOMRect(0, 0, 144, 120) : anchorRect;
  });
}

test("a menu opened from a button at the right edge is moved inside the viewport", () => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
  const anchor = document.createElement("button");
  document.body.appendChild(anchor);
  stubRects(new DOMRect(1230, 0, 24, 30));
  const close = mountPanelMenu(anchor, () => {});
  const popover = document.querySelector<HTMLElement>(".sc-panel-menu-popover")!;
  expect(popover.style.left).toBe("1136px");
  expect(popover.style.top).toBe("30px");
  close();
  vi.restoreAllMocks();
});

test("a menu opened at a point near the bottom-right corner is moved inside the viewport", () => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
  const anchor = document.createElement("div");
  document.body.appendChild(anchor);
  stubRects(new DOMRect(1200, 10, 80, 30));
  const close = mountPanelMenu(anchor, () => {}, undefined, { x: 1270, y: 790 });
  const popover = document.querySelector<HTMLElement>(".sc-panel-menu-popover")!;
  expect(popover.style.left).toBe("1136px");
  expect(popover.style.top).toBe("680px");
  close();
  vi.restoreAllMocks();
});

test("the menu and close buttons are one Tab stop and ArrowRight moves between them", () => {
  const { group } = fakeGroup("chat");
  const { menu, close } = mountActions(group, () => {});
  expect([menu, close].filter((el) => el.getAttribute("tabindex") === "0")).toHaveLength(1);
  menu.focus();
  menu.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
  expect(document.activeElement).toBe(close);
});
