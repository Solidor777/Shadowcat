import { mount, unmount } from "svelte";
import { createArrowGroup, i18n, PanelIcon } from "@shadowcat/ui-kit";
import PanelMenu from "../PanelMenu.svelte";
import type { ZoneId } from "@shadowcat/core";
import type { LayoutOp } from "../layout/tree";
import { STAGE_ID, type MenuCommand } from "./policy";

/** A viewport point in CSS pixels. */
export interface ViewportPoint {
  /** Distance from the viewport's left edge. */
  x: number;
  /** Distance from the viewport's top edge. */
  y: number;
}

/** The slice of a dockview panel that `GroupHeaderActions` reads. */
export interface HeaderActionsPanel {
  /** The panel's id. */
  readonly id: string;
}

/** A subscription handle. */
export interface HeaderActionsSubscription {
  /** Ends the subscription. */
  dispose(): void;
}

/** Mounts `PanelMenu` into a small popover and returns a `close()` that unmounts it and restores
 * focus to `anchor`. A pointerdown outside the popover, the menu's own `onClose` (Escape/Tab) and a
 * command pick all close it through this single teardown, so no path can leave another's
 * listener/DOM/state behind. With no `at`, the popover sits under `anchor` and a pointerdown inside
 * `anchor` does not close it, because the anchor's own click handler toggles it closed (closing on
 * the press would let that click reopen it). With `at`, the popover opens at that viewport point and
 * every pointerdown outside the popover closes it, since no toggle handler owns the anchor. Either
 * way the popover is kept inside the viewport.
 * @param anchor The element the popover is positioned under (unless `at` is given) and, on close,
 * refocused (unless a Tab-driven close asked to skip that).
 * @param onCommand Called with the chosen `MenuCommand` once, right before the popover closes itself.
 * @param onClosed Called once at the end of every close, after the anchor refocus, so the caller can
 * reset state that must outlive the focus call.
 * @param at Optional viewport point (`clientX`/`clientY`) to open the popover at instead of under
 * `anchor`.
 * @returns A `close(returnFocus?)` teardown: unmounts the popover and, unless `returnFocus` is
 * explicitly `false`, returns DOM focus to `anchor`.
 * @example
 * ```
 * declare const menuButton: HTMLElement;
 * declare function handleCommand(cmd: MenuCommand): void;
 * const close = mountPanelMenu(menuButton, (cmd) => handleCommand(cmd));
 * close(); // later, or from the menu's own onClose/pointerdown-outside paths
 * ```
 */
export function mountPanelMenu(
  anchor: HTMLElement,
  onCommand: (cmd: MenuCommand) => void,
  onClosed?: () => void,
  at?: ViewportPoint,
): (returnFocus?: boolean) => void {
  const container = document.createElement("div");
  container.className = "sc-panel-menu-popover";
  const rect = anchor.getBoundingClientRect();
  container.style.position = "fixed";
  container.style.top = `${at?.y ?? rect.bottom}px`;
  container.style.left = `${at?.x ?? rect.left}px`;
  document.body.appendChild(container);
  const clamp = (): void => {
    const box = container.getBoundingClientRect();
    container.style.left = `${Math.max(0, Math.min(at?.x ?? rect.left, window.innerWidth - box.width))}px`;
    container.style.top = `${Math.max(0, Math.min(at?.y ?? rect.bottom, window.innerHeight - box.height))}px`;
  };

  let closed = false;
  // `returnFocus` (default true) lets a Tab-driven close (APG Menu Button
  // pattern) skip forcing focus back onto `anchor`, so native Tab traversal
  // can proceed to the next tabbable element instead of being bounced.
  const close = (returnFocus = true): void => {
    if (closed) return;
    closed = true;
    document.removeEventListener("pointerdown", onDocPointerDown, true);
    unmount(app);
    container.remove();
    if (returnFocus) anchor.focus();
    onClosed?.();
  };
  const onDocPointerDown = (event: PointerEvent): void => {
    const target = event.target as Node;
    if (container.contains(target)) return;
    // A press on a toggling anchor is left to the anchor's click handler; closing here would clear
    // the caller's close handle and let that click reopen the menu.
    if (!at && anchor.contains(target)) return;
    close();
  };
  const app = mount(PanelMenu, { target: container, props: { onCommand, onClose: close } });
  // The menu has a minimum width and a header button sits at the viewport's right edge in a right
  // dock, so the popover is moved back inside the viewport once its size is known.
  clamp();
  document.addEventListener("pointerdown", onDocPointerDown, true);
  // First menu item takes focus (WAI-ARIA Menu pattern: opening a menu moves
  // focus onto it). Deferred a tick: `mount()` has already appended the
  // buttons synchronously, but queuing avoids fighting the click event that
  // opened this same menu (still bubbling) for focus.
  queueMicrotask(() => container.querySelector<HTMLButtonElement>("button")?.focus());
  return close;
}

/** What `GroupHeaderActions` needs to offer a zone collapse button: where a group sits, whether its
 * zone is collapsed, and a way to dispatch the resulting op. */
export interface ZoneCollapseControl {
  /** Finds where a group sits.
   * @param groupId The dockview group id.
   * @returns The group's zone and positional index, or `undefined` when it is not a docked zone
   * group. */
  zoneOf(groupId: string):
    | {
        /** The zone the group belongs to. */
        zone: ZoneId;
        /** The group's index within its zone. */
        index: number;
      }
    | undefined;
  /** Reports whether a zone is collapsed.
   * @param zone The zone to read.
   * @returns True while `zone` is collapsed. */
  isCollapsed(zone: ZoneId): boolean;
  /** Dispatches a layout op.
   * @param op The op to apply. */
  emit(op: LayoutOp): void;
  /** Calls `listener` after the zone placement or collapsed state may have changed.
   * @param listener The callback to run.
   * @returns A function that ends the subscription. */
  subscribe(listener: () => void): () => void;
}

/** The slice of a dockview group that `GroupHeaderActions` reads, declared structurally so this module
 * imports nothing from the docking library: dockview's group panel satisfies it. */
export interface HeaderActionsGroup {
  /** The group's id. */
  readonly id: string;
  /** The group's active panel; `undefined` when the group is empty. */
  readonly activePanel: HeaderActionsPanel | undefined;
  /** The group's own API. */
  readonly api: {
    /** Subscribes to changes of the group's active panel.
     * @param listener Called after the active panel changes.
     * @returns A handle whose `dispose` ends the subscription.
     */
    onDidActivePanelChange(listener: () => void): HeaderActionsSubscription;
  };
}

/** The menu and close buttons at the right end of a dockview group header, plus a collapse button on
 * the bottom zone's first group. The menu and close buttons act on the group's active panel and are
 * hidden while the group has no active panel or the stage is active. Satisfies
 * dockview's `IHeaderActionsRenderer` structurally (`element`, `init`, `dispose`) and is passed to
 * its `createRightHeaderActionComponent` option. */
export class GroupHeaderActions {
  /** The container dockview places in the group header's right action slot. */
  readonly element: HTMLElement;
  /** The button that opens the active panel's command menu. */
  #menuBtn: HTMLButtonElement;
  /** The button that closes the active panel. */
  #closeBtn: HTMLButtonElement;
  /** The button that collapses or expands the bottom zone; hidden on every other group. */
  #collapseBtn: HTMLButtonElement;
  /** The mounted icon inside `#collapseBtn`; `null` before the first render and after `dispose`. */
  #collapseIcon: ReturnType<typeof mount> | null = null;
  /** The icon name `#collapseIcon` currently shows. */
  #collapseIconName: string | null = null;
  /** The mounted close icon inside `#closeBtn`; `null` after `dispose`. */
  #closeIcon: ReturnType<typeof mount> | null;
  /** Closes the open command-menu popover; `null` when none is open. */
  #closeMenu: (() => void) | null = null;
  /** Removes the arrow-key group's listeners. */
  #detachArrows: () => void;
  /** Unsubscribes the group's active-panel and the locale listeners. */
  #unsubs: (() => void)[] = [];

  /** Builds the two buttons and subscribes to the group's active-panel changes.
   * @param group The dockview group whose header these buttons sit in.
   * @param onCommand Called with `(panelId, command, invoker)` when a button chooses a command;
   * `invoker` is the button that was used.
   * @param collapse Supplies the group's zone and collapsed state; without it no collapse button
   * is shown.
   * @example
   * ```
   * declare const group: HeaderActionsGroup;
   * new GroupHeaderActions(group, (id, cmd, invoker) => {});
   * ```
   */
  constructor(
    private readonly group: HeaderActionsGroup,
    private readonly onCommand: (id: string, cmd: MenuCommand, invoker: HTMLElement) => void,
    private readonly collapse?: ZoneCollapseControl,
  ) {
    this.element = document.createElement("div");
    this.element.className = "sc-group-actions";
    this.#menuBtn = document.createElement("button");
    this.#menuBtn.type = "button";
    this.#menuBtn.className = "sc-group-menu-btn btn-ghost";
    this.#menuBtn.setAttribute("aria-haspopup", "menu");
    this.#menuBtn.setAttribute("aria-expanded", "false");
    this.#menuBtn.textContent = "⋮";
    this.#closeBtn = document.createElement("button");
    this.#closeBtn.type = "button";
    this.#closeBtn.className = "sc-group-close-btn btn-ghost";
    this.#closeIcon = mount(PanelIcon, { target: this.#closeBtn, props: { icon: "close" } });
    this.#collapseBtn = document.createElement("button");
    this.#collapseBtn.type = "button";
    this.#collapseBtn.className = "sc-group-collapse-btn btn-ghost";
    this.element.append(this.#collapseBtn, this.#menuBtn, this.#closeBtn);
    this.#collapseBtn.addEventListener("click", () => {
      const where = this.collapse?.zoneOf(this.group.id);
      if (!where) return;
      this.collapse?.emit({ op: "collapseZone", zone: where.zone, collapsed: !this.collapse.isCollapsed(where.zone) });
    });
    this.#menuBtn.addEventListener("click", () => this.#toggleMenu());
    this.#closeBtn.addEventListener("click", () => {
      const id = this.group.activePanel?.id;
      if (id !== undefined) this.onCommand(id, "close", this.#closeBtn);
    });
    this.#render();
    // The header buttons are one Tab stop; arrow keys move between the visible ones. Attached after
    // the first render so the hidden collapse button is not picked as the stop.
    this.#detachArrows = createArrowGroup({
      getItems: () => [this.#collapseBtn, this.#menuBtn, this.#closeBtn],
      orientation: "horizontal",
    }).attach(this.element);
    const activeSub = this.group.api.onDidActivePanelChange(() => this.#render());
    this.#unsubs.push(() => activeSub.dispose(), i18n.subscribe(() => this.#render()));
    if (this.collapse) this.#unsubs.push(this.collapse.subscribe(() => this.#render()));
  }

  /** No-op: the group is already held from construction. Present because dockview calls it.
   * @param _params Dockview's header-action init parameters; unused.
   * @example
   * ```
   * declare const actions: GroupHeaderActions;
   * actions.init({});
   * ```
   */
  init(_params: unknown): void {}

  /** Refreshes the button names and shows or hides both buttons for the group's active panel.
   * @example
   * ```
   * // private method; not part of the public API
   * this.#render();
   * ```
   */
  #render(): void {
    this.#menuBtn.setAttribute("aria-label", i18n.t("panels.menu"));
    this.#closeBtn.setAttribute("aria-label", i18n.t("panels.close"));
    const id = this.group.activePanel?.id;
    this.element.hidden = id === undefined || id === STAGE_ID;
    this.#renderCollapse();
  }

  /** Shows the collapse button on the bottom zone's first group only, naming and drawing it for the
   * zone's current state: "Collapse" with a down caret, or "Expand" with an up caret.
   * @example
   * ```
   * // private method; not part of the public API
   * this.#renderCollapse();
   * ```
   */
  #renderCollapse(): void {
    const where = this.collapse?.zoneOf(this.group.id);
    const applies = where?.zone === "bottom" && where.index === 0;
    this.#collapseBtn.hidden = !applies;
    if (!applies || !this.collapse) return;
    const collapsed = this.collapse.isCollapsed("bottom");
    this.#collapseBtn.setAttribute("aria-label", i18n.t(collapsed ? "panels.expand" : "panels.collapse"));
    const icon = collapsed ? "caretUp" : "caretDown";
    if (icon === this.#collapseIconName) return;
    if (this.#collapseIcon) void unmount(this.#collapseIcon);
    this.#collapseIcon = mount(PanelIcon, { target: this.#collapseBtn, props: { icon } });
    this.#collapseIconName = icon;
  }

  /** Opens the command popover under the menu button, or closes it when already open. The
   * `aria-expanded` reset runs after `mountPanelMenu`'s anchor refocus.
   * @example
   * ```
   * // private method; not part of the public API
   * this.#toggleMenu();
   * ```
   */
  #toggleMenu(): void {
    if (this.#closeMenu) {
      this.#closeMenu();
      return;
    }
    const id = this.group.activePanel?.id;
    if (id === undefined) return;
    const close = mountPanelMenu(
      this.#menuBtn,
      (cmd) => {
        close();
        this.onCommand(id, cmd, this.#menuBtn);
      },
      () => {
        this.#menuBtn.setAttribute("aria-expanded", "false");
        this.#closeMenu = null;
      },
    );
    this.#menuBtn.setAttribute("aria-expanded", "true");
    this.#closeMenu = close;
  }

  /** Closes an open popover and drops every subscription.
   * @example
   * ```
   * declare const actions: GroupHeaderActions;
   * actions.dispose();
   * ```
   */
  dispose(): void {
    this.#detachArrows();
    this.#closeMenu?.();
    for (const unsub of this.#unsubs) unsub();
    this.#unsubs = [];
    if (this.#closeIcon) void unmount(this.#closeIcon);
    this.#closeIcon = null;
    if (this.#collapseIcon) void unmount(this.#collapseIcon);
    this.#collapseIcon = null;
  }
}
