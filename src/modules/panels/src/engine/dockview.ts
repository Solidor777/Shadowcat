// The `dockview` module is the ONLY importer of `dockview-core` in this codebase. Every
// dockview type/event crosses out of it already translated into our
// own vocabulary (`LayoutOp`, `DropSite`) — the `policy` module and everything above
// the `EngineAdapter` seam stays engine-free.
import { createDockview, LayoutPriority } from "dockview-core";
import type {
  CreateComponentOptions,
  DockviewApi,
  DockviewActivePanelChangeEvent,
  DockviewPopoutGroupOptions,
  DockviewWillDropEvent,
  IDockviewGroupPanel,
  IContentRenderer,
  IDockviewPanel,
  ITabRenderer,
  TabPartInitParameters,
} from "dockview-core";
import { mount, unmount } from "svelte";
import { consoleLogger, randomUuid, type Logger, type PanelMeta, type ZoneId } from "@shadowcat/core";
import {
  i18n,
  theme,
  escapeCoordinator,
  performanceController,
  PanelIcon,
  createContextMenuTrigger,
  panelName,
  type ContextMenuItem,
} from "@shadowcat/ui-kit";
import type { EngineAdapter } from "./adapter";
import { clampZoneSize } from "../layout/tree";
import type { ExpandedLayout, LayoutOp, PopoutWindowLayout, Rect, ScreenRect } from "../layout/tree";
import { classifyDrop, opForMenuCommand, MENU_FLOAT_RECT, STAGE_ID, type DropSite, type MenuCommand } from "./policy";
import { GroupHeaderActions, mountPanelMenu, type ViewportPoint } from "./headerActions";
import { TabStripFit, tabSizers, type TabSizer } from "./tabStrip";
// Minimal wiring: imports dockview's base stylesheet + our token overrides —
// only paid for when a real docking engine is actually instantiated, never
// by `FakeEngine`-only hosts.
import "../panels.scss";

/** The engine state kept in an object the caller can hold on to, so it is observable
 * without a read accessor on `DockviewEngine`. */
export interface DockviewState {
  /** The live dockview API; `null` before `init` runs or after `destroy`. */
  api: DockviewApi | null;
  /** Popout group id -> the panel ids it hosts, recorded when a pop-out succeeds so
   * `onDidRemovePopoutGroup` (window closed by the user) can translate a group id back into
   * `popIn` ops without depending on the group's live panel membership at fire time
   * (dockview's teardown may have already moved them). */
  readonly poppedOutGroupPanels: Map<string, string[]>;
  /** Popped-out panel id -> the group id it lived in BEFORE pop-out (its ORIGIN group).
   * dockview keeps that group alive-but-hidden (`setVisible(false)`) and its window-close
   * path (`disposePopoutWindow`) hands the panel back to that exact group object; the
   * `popOut` op meanwhile detaches the group from the persisted tree, so `apply()` seeds
   * these ids into `seenGroupIds` to keep the orphan-group loop from destroying the group
   * dockview still depends on. */
  readonly poppedOutOriginGroups: Map<string, string>;
}

/** Builds the state of an engine that has not been initialized.
 * @returns A state with no dockview API and no popped-out panels.
 * @example
 * ```ts
 * const state = createDockviewState();
 * ```
 */
export function createDockviewState(): DockviewState {
  return { api: null, poppedOutGroupPanels: new Map(), poppedOutOriginGroups: new Map() };
}

/** The dockview group id reserved for the stage. Never collides with a
 * zone-group id, which is always derived from a panel id via `groupIdFor`
 * and namespaced under a different prefix. */
const STAGE_GROUP_ID = "sc-stage-group";

/** dockview-core's own minimum height for a docked group (its group-panel default, in px).
 * `#syncDrawerCollapse` restores it after lowering the minimum for a collapsed zone; re-verify it
 * on any dockview-core version bump. */
const DOCKVIEW_GROUP_MIN_HEIGHT = 100;

/** The stored layout priority of a dockview group, read structurally: dockview-core has no public
 * setter for it; re-verify on a dockview-core version bump. */
interface GroupLayoutPriority {
  /** What `Splitview` reads to choose which view absorbs a size change first. */
  _priority: LayoutPriority;
}

/** A dockview group's DOM element. `element` exists on the concrete group class but not on its
 * public interface, so it is read structurally; re-verify on a dockview-core version bump.
 * @param group The dockview group.
 * @returns The group's element, or `undefined` when the group does not carry one.
 * @example
 * ```
 * declare const group: import("dockview-core").IDockviewGroupPanel;
 * groupElement(group)?.classList.add("example");
 * ```
 */
function groupElement(group: object): HTMLElement | undefined {
  return (
    group as {
      /** The group's DOM element (concrete class only). */
      readonly element?: HTMLElement;
    }
  ).element;
}

/** The three dock zones this engine reconciles, in the fixed order `apply()`
 * walks them — an iteration order, not a priority; every zone is always
 * present (see `ExpandedLayout`'s own doc comment). */
const ZONE_IDS: readonly ZoneId[] = ["right", "bottom", "left"];

/** The edge direction `addGroup` splits off the stage group in, for the
 * FIRST group created in each zone. Every later group in the same zone
 * stacks below the previous one instead (see `apply`). */
const ZONE_EDGE_DIRECTION: Record<ZoneId, "left" | "right" | "below"> = {
  right: "right",
  left: "left",
  bottom: "below",
};

/** Keyboard move/resize steps for a focused floating dialog (see
 * `#handleFloatingKeydown`): the base arrow-key step, and the larger
 * Shift-modified step. */
const FLOATING_KEY_STEP = 8;
/** The Shift-modified larger keyboard move/resize step. */
const FLOATING_KEY_STEP_LARGE = 32;
/** Floor a keyboard resize can shrink a floating window to — a zero/negative
 * size would fail the layout codec's `isRect` non-negativity guard on the next
 * persist (resetting the whole layout on the following load), and a tiny
 * window is unreachable UI besides. */
const FLOATING_MIN_SIZE = 100;

/** Clamps a saved pop-out screen rect to the CURRENT screen's available
 * bounds: the machine that saved the rect may have had a larger or
 * differently-arranged display set, and a window reopened fully off-screen is
 * lost UI. Size first (never exceeding the available area, never below 1px —
 * the codec's `isScreenRect` requires strictly positive), then position pinned
 * inside `[availOrigin, availOrigin + availSize - size]` per axis. A
 * degenerate zero-area `screen` read (headless test DOMs report all-zero
 * screens) means the bounds are unknown — the rect passes through unchanged
 * rather than clamping to a useless 1px box.
 * @param rect The saved screen rect to clamp (`window.open` feature semantics).
 * @returns The clamped rect — `rect` values that already fit (or cannot be
 * checked) pass through unchanged.
 * @example
 * ```
 * // private function; not part of the public API — used by
 * // DockviewEngine.#popOutPanel when reusing a saved popout rect
 * declare const rect: import("../layout/tree").ScreenRect;
 * clampScreenRectToAvailable(rect);
 * ```
 */
function clampScreenRectToAvailable(rect: ScreenRect): ScreenRect {
  // `availLeft`/`availTop` are de-facto-standard but absent from the DOM lib's
  // `Screen` — read them through a widened view.
  const screen = window.screen as Screen & {
    /** Left edge of the available screen area (absent from the DOM lib's `Screen`). */
    availLeft?: number;
    /** Top edge of the available screen area (absent from the DOM lib's `Screen`). */
    availTop?: number;
  };
  const availLeft = screen.availLeft ?? 0;
  const availTop = screen.availTop ?? 0;
  const availWidth = screen.availWidth ?? screen.width ?? 0;
  const availHeight = screen.availHeight ?? screen.height ?? 0;
  // A degenerate (zero-area) read means the bounds are UNKNOWN (headless test
  // DOMs report all-zero screens) — pass the saved rect through rather than
  // clamp a real window down to a useless 1px box.
  if (availWidth <= 0 || availHeight <= 0) return rect;
  const width = Math.min(Math.max(rect.width, 1), availWidth);
  const height = Math.min(Math.max(rect.height, 1), availHeight);
  const left = Math.min(Math.max(rect.left, availLeft), availLeft + (availWidth - width));
  const top = Math.min(Math.max(rect.top, availTop), availTop + (availHeight - height));
  return { left, top, width, height };
}

/** Clamps a floating panel's HOST-RELATIVE rect (see `Rect`'s own doc comment) against the
 * panel host's CURRENT container size, but ONLY when the rect has no overlap with the
 * container at all — a rect persisted from a wider viewport, or a container that shrank since
 * (a window resize, a mobile rotation), can otherwise strand a floating panel somewhere the
 * user can never reach or drag back. A rect with ANY overlap is returned unchanged: `Rect`'s own
 * contract permits a panel dragged legitimately PARTWAY off-screen, and a continuous re-clamp on
 * every reconcile must never undo that deliberate placement.
 * INVARIANT: an unmeasurable (zero-area) container is `#hostSize`'s OWN
 * degenerate-bounds guard, decided there and there alone (that resolver returns `null`, and its
 * one caller skips this function entirely) — `containerW`/`containerH` here are always positive.
 * This function carries no degenerate-bounds check of its own, so the decision has exactly one
 * owner; do not reintroduce one here.
 * @param rect The floating panel's host-relative rect, as read from the layout tree.
 * @param containerW The panel host's current content width, in CSS px; always positive (see
 * `#hostSize`).
 * @param containerH The panel host's current content height, in CSS px; always positive.
 * @returns `rect` unchanged when it already overlaps the container, otherwise a same-sized rect
 * pinned to the container's top-left-most reachable slot.
 * @example
 * ```
 * // private function; not part of the public API — used by apply()'s floating loop
 * declare const rect: import("../layout/tree").Rect;
 * clampFloatingRectToContainer(rect, 1200, 800);
 * ```
 */
function clampFloatingRectToContainer(rect: Rect, containerW: number, containerH: number): Rect {
  const entirelyOffscreen =
    rect.x + rect.w <= 0 || rect.x >= containerW || rect.y + rect.h <= 0 || rect.y >= containerH;
  if (!entirelyOffscreen) return rect;
  const w = Math.min(Math.max(rect.w, 1), containerW);
  const h = Math.min(Math.max(rect.h, 1), containerH);
  return { x: 0, y: 0, w, h };
}

/** A live group of a zone with the share of the zone's extent the layout tree gives it. */
interface StackedGroup {
  /** The live dockview group. */
  group: IDockviewGroupPanel;
  /** The group's fraction of the zone, from the layout tree. */
  fraction: number;
}

/** The dockview root element's current measurable content box — `#hostSize`'s
 * return shape. */
interface FloatingContainerSize {
  /** Current content width, in CSS px. */
  w: number;
  /** Current content height, in CSS px. */
  h: number;
}

/** Content renderer that adopts an externally-owned element (a panel slot,
 * or the shared stage element) into dockview's panel content container.
 * `resolve` is called once, lazily, at `init()` — matching every other
 * engine's adoption timing (never before the renderer is asked to render).
 * `dispose` detaches rather than destroys: ownership of the adopted element
 * returns to its original owner (PanelHost's staging container, or — for
 * the stage — the adapter's own cached reference), per the `EngineAdapter`
 * contract. */
class AdoptingContentRenderer implements IContentRenderer {
  /** This renderer's own wrapper element, adopted into dockview's panel content container. */
  readonly element: HTMLElement;
  /** The externally-owned element adopted into `element` by `init`; `null` before `init`
   * runs or after `dispose`. */
  #adopted: HTMLElement | null = null;

  /** Stashes `resolve` for `init()` to call (never invoked here — see the class
   * doc comment) and builds this renderer's own wrapper `element`, tagged with
   * `className` so this module's own stylesheet can style the stage's content
   * container distinctly from an ordinary panel's.
   * @param resolve Lazily resolves the element to adopt — a panel slot, or the
   * shared stage element. Called exactly once, from `init()`.
   * @param className CSS class applied to this renderer's own wrapper element
   * (`sc-dockview-panel-content` or `sc-dockview-stage-content`).
   * @example
   * ```
   * // private class; not part of the public API — constructed only by
   * // DockviewEngine's own `createComponent` factory
   * declare const stageEl: HTMLElement;
   * new AdoptingContentRenderer(() => stageEl, "sc-dockview-stage-content");
   * ```
   */
  constructor(
    private readonly resolve: () => HTMLElement,
    className: string,
  ) {
    this.element = document.createElement("div");
    this.element.className = className;
    this.element.style.height = "100%";
  }

  /** Dockview's first (and only meaningful) render call for this content: pulls
   * the element `resolve()` returns and adopts it via `appendChild`. Guarded by
   * `#adopted` so a defensive repeat call is a no-op — dockview does not itself
   * call `init()` twice for the same renderer.
   * @example
   * ```
   * // private method; not part of the public API — invoked only by
   * // dockview-core's own render lifecycle (IContentRenderer.init)
   * declare const renderer: AdoptingContentRenderer;
   * renderer.init();
   * ```
   */
  init(): void {
    if (this.#adopted) return;
    this.#adopted = this.resolve();
    this.element.appendChild(this.#adopted);
  }

  /** Puts the adopted element back into this wrapper when another host has moved it out since
   * `init` (the compact view shows a panel in its own area). Dockview renders a panel once, so
   * nothing else brings it back.
   * @example
   * ```
   * // private method; not part of the public API — invoked only by DockviewEngine.apply
   * declare const renderer: AdoptingContentRenderer;
   * renderer.reclaim();
   * ```
   */
  reclaim(): void {
    if (this.#adopted && this.#adopted.parentElement !== this.element) this.element.appendChild(this.#adopted);
  }

  /** No-op: the adopted element's own CSS (`height: 100%` on `element`, set at
   * construction) sizes it, not dockview's grid layout pass.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const renderer: AdoptingContentRenderer;
   * renderer.layout();
   * ```
   */
  layout(): void {}

  /** No-op: this renderer forwards no per-update params of its own — the
   * adopted element's content is owned and re-rendered by whatever mounted it,
   * never by dockview's `IPanel.update` callback.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const renderer: AdoptingContentRenderer;
   * renderer.update();
   * ```
   */
  update(): void {}

  /** No serializable state of its own to contribute to dockview's layout JSON.
   * @returns An empty object.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const renderer: AdoptingContentRenderer;
   * renderer.toJSON();
   * ```
   */
  toJSON(): object {
    return {};
  }

  /** No-op: DOM focus for the adopted element is directed by its own owner
   * (PanelHost's staging container, or the stage), never by dockview's
   * tab-activation focus callback.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const renderer: AdoptingContentRenderer;
   * renderer.focus();
   * ```
   */
  focus(): void {}

  /** Detaches (never destroys) the adopted element, returning it to its
   * original owner — see the class doc comment's ownership contract.
   * @example
   * ```
   * // private method; not part of the public API — invoked only by
   * // dockview-core when this content renderer is torn down
   * declare const renderer: AdoptingContentRenderer;
   * renderer.dispose();
   * ```
   */
  dispose(): void {
    if (this.#adopted && this.#adopted.parentElement === this.element) {
      this.element.removeChild(this.#adopted);
    }
    this.#adopted = null;
  }
}

/** Mirrors the effective reduced-motion setting onto `doc`'s root element as the
 * `data-reduced-motion` attribute, now and on every performance change. Implicit coupling: the
 * global stylesheet gates its motion rules on this attribute, and the shell entry's
 * `mirrorReducedMotion` does the same for the main document.
 * @param doc The pop-out window's document.
 * @returns A function that stops mirroring.
 * @example
 * ```ts
 * const popoutDocument = document.implementation.createHTMLDocument("popout");
 * const stop = mirrorReducedMotion(popoutDocument);
 * stop();
 * ```
 */
function mirrorReducedMotion(doc: Document): () => void {
  const apply = (): void => {
    doc.documentElement.toggleAttribute("data-reduced-motion", performanceController.current.reducedMotion);
  };
  apply();
  return performanceController.subscribe(apply);
}

/** Derives a dockview group id from the zone-group's CONTENT (its first tab
 * id) rather than its positional index — a group's dockview identity then
 * survives a sibling's insert/removal in the same zone, which would
 * otherwise shift every later index (mirrors `applyOp`'s `dock` case, which
 * resolves a target group's identity before `detach` runs for the same
 * reason). A reordered or emptied-then-refilled group gets a fresh id and
 * is recreated — accepted as a minor churn cost; a finer content-independent
 * diff is future work.
 * @param zone The dock zone the group belongs to.
 * @param index The group's positional index within `zone`, used only as a
 * fallback suffix when `tabs` is empty.
 * @param tabs The group's current tab ids, in order; `tabs[0]` is the id this
 * function keys on.
 * @returns A stable dockview group id for this content, or an index-suffixed
 * fallback id when the group has no tabs yet.
 * @example
 * ```
 * // private function; not part of the public API
 * groupIdFor("right", 0, ["chat"]); // "sc-group:chat"
 * ```
 */
function groupIdFor(zone: ZoneId, index: number, tabs: readonly string[]): string {
  return `sc-group:${tabs[0] ?? `${zone}:${index}:empty`}`;
}

/** The group object `DockviewApi.onDidAddGroup` delivers: dockview's own group class, which is not
 * exported by name, so its `element` is reached through the event signature. */
type AddedGroup = Parameters<Parameters<DockviewApi["onDidAddGroup"]>[0]>[0];

/** The single placeholder item `createContextMenuTrigger` needs to open a tab menu: the trigger only
 * checks that the list is non-empty, and `PanelMenu` draws the real entries. */
const TAB_MENU_PLACEHOLDER: ContextMenuItem[] = [{ id: "panel", labelKey: "panels.menu", action: () => {} }];

/** Renders a tab's visible chrome — icon, `i18n.t(labelKey)` label and badge — as the CONTENT of dockview's own tab wrapper
 * (`Tab#_element`, `role="tab"`), which already implements APG
 * roving tabindex (arrow keys move that wrapper's focus without activating;
 * Enter/Space activates) and is not reimplemented here. `getMeta` is read
 * lazily (not snapshotted at construction) so a later `apply()` call's meta
 * map is always current; an `i18n.subscribe` re-renders the label on locale
 * change. The tab holds no button: right-click, long press, Shift+F10 and the ContextMenu key on the
 * tab wrapper open the panel menu for this tab's panel. */
class PanelTabRenderer implements ITabRenderer, TabSizer {
  /** This tab's chrome wrapper, rendered as the content of dockview's own tab element. */
  readonly element: HTMLElement;
  /** The tab's icon element. */
  #iconEl: HTMLElement;
  /** The mounted `PanelIcon` inside `#iconEl`, with the icon string it was mounted for; `null` before
   * the first render. Re-mounted only when the icon string changes. */
  #iconMount: {
    /** The handle `unmount` takes. */
    view: ReturnType<typeof mount>;
    /** The icon string the view was mounted for. */
    icon: string;
  } | null = null;
  /** The tab's label element; text kept current with `i18n.subscribe` and `getMeta()`. */
  #labelEl: HTMLElement;
  /** The tab's badge count element; visibility/text driven by `#unsubBadge`'s callback. */
  #badgeEl: HTMLElement;
  /** Removes the menu-gesture listeners from dockview's tab wrapper; `null` until attached. */
  #detachGestures: (() => void) | null = null;
  /** Set by `dispose` so a gesture attach still queued does nothing. */
  #disposed = false;
  /** Unsubscribes this renderer's `i18n.subscribe` locale-change listener. */
  #unsubLocale: () => void;
  // `PanelMeta.badge`'s own subscribe, bound once at construction: unlike
  // icon/label (read live through `getMeta()` on every render, since the
  // meta MAP can be rebuilt), the badge object itself is stable for a
  // panel's whole lifetime (registered once at module install), and its
  // count changes independently of any `apply()` cycle — see `PanelBadge`'s
  // doc comment.
  /** Unsubscribes this tab's `PanelMeta.badge` count listener; `null` when the panel's meta
   * carries no badge. */
  #unsubBadge: (() => void) | null = null;
  /** Unsubscribes this tab's `PanelMeta.title` listener; `null` when the panel's meta supplies no title. */
  #unsubTitle: (() => void) | null = null;
  /** Closes the currently-open command-menu popover; `null` when no popover is open. */
  #closeMenu: (() => void) | null = null;

  /** Builds this tab's chrome (icon/label/badge elements) and wires
   * its live subscriptions (`i18n.subscribe` for locale changes, the panel's
   * own `PanelMeta.badge` for count changes) — see the class doc comment for
   * why label/icon stay live through `getMeta()` while the badge subscription
   * is bound once here.
   * @param id This tab's panel id — used as the label fallback when `getMeta()`
   * resolves to nothing, and passed back through `onCommand`.
   * @param getMeta Resolves this tab's current `PanelMeta` (icon/label/badge),
   * read live on every render rather than snapshotted at construction.
   * @param onCommand Called with `(id, cmd, invoker)` when this tab's context menu
   * chooses a command — `invoker` is always this tab's own wrapper element.
   * @example
   * ```
   * // private class; not part of the public API — constructed only by
   * // DockviewEngine's own `createTabComponent` factory
   * declare const meta: PanelMeta | undefined;
   * new PanelTabRenderer("chat", () => meta, (id, cmd, invoker) => {});
   * ```
   */
  constructor(
    private readonly id: string,
    private readonly getMeta: () => PanelMeta | undefined,
    private readonly onCommand: (id: string, cmd: MenuCommand, invoker: HTMLElement) => void,
  ) {
    this.element = document.createElement("div");
    this.element.className = "sc-tab";
    this.#iconEl = document.createElement("span");
    this.#iconEl.className = "sc-tab-icon";
    this.#iconEl.setAttribute("aria-hidden", "true");
    this.#labelEl = document.createElement("span");
    this.#labelEl.className = "sc-tab-label";
    this.#badgeEl = document.createElement("span");
    this.#badgeEl.className = "sc-tab-badge";
    this.element.append(this.#iconEl, this.#labelEl, this.#badgeEl);
    tabSizers.set(this.element, this);
    this.#renderLabels();
    this.#renderBadge();
    this.#unsubLocale = i18n.subscribe(() => this.#renderLabels());
    this.#unsubBadge = this.getMeta()?.badge?.subscribe(() => this.#renderBadge()) ?? null;
    this.#unsubTitle = this.getMeta()?.title?.subscribe(() => this.#renderLabels()) ?? null;
    // Dockview appends `element` to its tab wrapper right after this constructor returns, so the
    // wrapper is read one microtask later.
    queueMicrotask(() => this.#attachGestures());
  }

  /** Wires right-click, touch long press, Shift+F10 and the ContextMenu key on dockview's tab wrapper
   * (this element's parent) to the panel menu. The trigger is suppressed while dockview marks the
   * wrapper as being dragged, so a drag never also opens a menu.
   * @example
   * ```
   * // private method; not part of the public API
   * this.#attachGestures();
   * ```
   */
  #attachGestures(): void {
    const wrapper = this.element.parentElement;
    if (this.#disposed || !wrapper) return;
    const trigger = createContextMenuTrigger({
      getItems: () => TAB_MENU_PLACEHOLDER,
      onOpen: (request) => this.#openMenu(wrapper, { x: request.x, y: request.y }),
      canOpen: () => !wrapper.classList.contains("dv-tab--dragging"),
    });
    const onKeydown = (event: KeyboardEvent): void => {
      if (event.target !== wrapper) return;
      if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return;
      event.preventDefault();
      this.#openMenu(wrapper);
    };
    wrapper.addEventListener("contextmenu", trigger.oncontextmenu);
    wrapper.addEventListener("pointerdown", trigger.onpointerdown);
    wrapper.addEventListener("pointerup", trigger.onpointerup);
    wrapper.addEventListener("pointercancel", trigger.onpointercancel);
    wrapper.addEventListener("pointermove", trigger.onpointermove);
    wrapper.addEventListener("keydown", onKeydown);
    this.#detachGestures = () => {
      wrapper.removeEventListener("contextmenu", trigger.oncontextmenu);
      wrapper.removeEventListener("pointerdown", trigger.onpointerdown);
      wrapper.removeEventListener("pointerup", trigger.onpointerup);
      wrapper.removeEventListener("pointercancel", trigger.onpointercancel);
      wrapper.removeEventListener("pointermove", trigger.onpointermove);
      wrapper.removeEventListener("keydown", onKeydown);
    };
  }

  /** No-op: no per-panel state to read from dockview's own init parameters —
   * label/icon come entirely from `getMeta()`, never `params.title`.
   * @param _params Dockview's tab-part init parameters; unused.
   * @example
   * ```
   * // private method; not part of the public API — invoked only by
   * // dockview-core's own render lifecycle (ITabRenderer.init)
   * declare const renderer: PanelTabRenderer;
   * declare const params: TabPartInitParameters;
   * renderer.init(params);
   * ```
   */
  init(_params: TabPartInitParameters): void {}

  /** Re-renders the icon/label from a fresh `getMeta()` read. Called at construction and again on every
   * `i18n.subscribe` locale-change notification, so a live locale switch
   * relabels every open tab without a remount.
   * @example
   * ```
   * // private method; not part of the public API
   * this.#renderLabels();
   * ```
   */
  #renderLabels(): void {
    const meta = this.getMeta();
    const icon = meta?.icon ?? "";
    if (this.#iconMount?.icon !== icon) {
      if (this.#iconMount) void unmount(this.#iconMount.view);
      this.#iconEl.textContent = "";
      this.#iconMount = { view: mount(PanelIcon, { target: this.#iconEl, props: { icon } }), icon };
    }
    // Written only on a change: the title notifies on every document-store event, and a rewrite
    // replaces the label's text node, which re-triggers the tab strip's fit measurement.
    const text = meta ? panelName(meta, (key) => i18n.t(key)) : this.id;
    if (this.#labelEl.textContent !== text) this.#labelEl.textContent = text;
  }

  /** The tab wrapper's width without the label, whichever mode the group is in: when the label shows
   * the wrapper includes the label's rendered width and the flex gap before it.
   * @returns Width in CSS pixels.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const renderer: PanelTabRenderer;
   * renderer.iconWidth();
   * ```
   */
  iconWidth(): number {
    const wrapper = this.element.parentElement ?? this.element;
    const labelShown = this.element.closest("[data-sc-tabs-icons]") === null;
    return wrapper.offsetWidth - (labelShown ? this.#labelEl.offsetWidth + this.#gap() : 0);
  }

  /** The tab wrapper's width with the label at its natural, untruncated width.
   * @returns Width in CSS pixels.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const renderer: PanelTabRenderer;
   * renderer.fullWidth();
   * ```
   */
  fullWidth(): number {
    return this.iconWidth() + this.#labelEl.scrollWidth + this.#gap();
  }

  /** The flex gap between the tab's icon, label and badge.
   * @returns Gap in CSS pixels.
   * @example
   * ```
   * // private method; not part of the public API
   * this.#gap();
   * ```
   */
  #gap(): number {
    return Number.parseFloat(getComputedStyle(this.element).columnGap) || 0;
  }

  /** Re-renders the badge count from `PanelMeta.badge`, hiding the badge
   * element entirely at a count of `0` rather than rendering a visible "0".
   * Called at construction and again on every `#unsubBadge` notification.
   * @example
   * ```
   * // private method; not part of the public API
   * this.#renderBadge();
   * ```
   */
  #renderBadge(): void {
    const count = this.getMeta()?.badge?.get() ?? 0;
    if (count > 0) {
      this.#badgeEl.textContent = String(count);
      this.#badgeEl.hidden = false;
    } else {
      this.#badgeEl.textContent = "";
      this.#badgeEl.hidden = true;
    }
  }

  /** Opens this panel's command popover, replacing one already open. The popover sits at `at` when
   * given (pointer gestures) and under `wrapper` otherwise (keyboard); a command pick reports
   * `wrapper` as the invoker, which `DockviewEngine.#handleMenuCommand` records as the focus-return
   * target of a float.
   * @param wrapper Dockview's tab wrapper: the popover anchor and the focus-return element.
   * @param at Optional viewport point to open the popover at.
   * @example
   * ```
   * // private method; not part of the public API
   * declare const wrapper: HTMLElement;
   * this.#openMenu(wrapper, { x: 10, y: 20 });
   * ```
   */
  #openMenu(wrapper: HTMLElement, at?: ViewportPoint): void {
    this.#closeMenu?.();
    const close = mountPanelMenu(
      wrapper,
      (cmd) => {
        close();
        this.onCommand(this.id, cmd, wrapper);
      },
      () => {
        this.#closeMenu = null;
      },
      at,
    );
    this.#closeMenu = close;
  }

  /** Tears down every live subscription this tab holds: an open menu popover
   * (if any), the locale, badge and title subscriptions.
   * @example
   * ```
   * // private method; not part of the public API — invoked only by
   * // dockview-core when this tab renderer is torn down
   * declare const renderer: PanelTabRenderer;
   * renderer.dispose();
   * ```
   */
  dispose(): void {
    this.#disposed = true;
    this.#detachGestures?.();
    this.#closeMenu?.();
    this.#unsubLocale();
    this.#unsubBadge?.();
    this.#unsubTitle?.();
    if (this.#iconMount) void unmount(this.#iconMount.view);
    this.#iconMount = null;
  }
}

/** The narrow structural slice of dockview's `DockviewFloatingGroupPanel` this
 * engine reaches for an already-floating window's geometry: the overlay's
 * element (live box reads) and `position` (the tree→widget reconcile write in
 * `apply()`). Declared structurally because the class is not re-exported from
 * dockview-core's entry point — an upgrade that renames either member fails at
 * THIS declaration rather than passing an untyped value through. A property of
 * the vendored dockview-core source (`FloatingGroupService`,
 * `DockviewFloatingGroupPanel`, `Overlay.setBounds`): re-verify against that
 * source on any dockview-core version bump. */
interface FloatingWindowEntry {
  /** The window's anchor group (`DockviewFloatingGroupPanel.group`). */
  readonly group: IDockviewGroupPanel;
  /** The window's overlay chrome (`DockviewFloatingGroupPanel.overlay`) — its
   * element's rendered box IS the floating window's outer frame: the
   * group's tab row and content, with no separate drag strip above them. */
  readonly overlay: {
    /** The overlay's root element (`Overlay`'s own element). */
    readonly element: HTMLElement;
  };
  /** The window's nested gridview (`DockviewFloatingGroupPanel.gridview`): it lays its groups out at the
   * size it is told, and dockview tells it only from a resize observer, after the first paint. */
  readonly gridview: {
    /** The gridview's root element, which fills the overlay's content area. */
    readonly element: HTMLElement;
    /** Lays the nested groups out at a size.
     * @param width Content width (px).
     * @param height Content height (px). */
    layout(width: number, height: number): void;
  };
  /** Repositions/resizes the overlay (`Overlay.setBounds` underneath, which
   * also clamps the box to its minimum-in-viewport allowance).
   * @param bounds The partial box to write; omitted members stay unchanged.
   * @param bounds.left New left edge (px, relative to the dockview root).
   * @param bounds.top New top edge (px, relative to the dockview root).
   * @param bounds.width New width (px).
   * @param bounds.height New height (px).
   */
  position(bounds: {
    /** New left edge (px, relative to the dockview root). */
    left?: number;
    /** New top edge (px, relative to the dockview root). */
    top?: number;
    /** New width (px). */
    width?: number;
    /** New height (px). */
    height?: number;
  }): void;
}

/** The narrow structural slice of `DockviewComponent` (reachable from
 * `DockviewApi`'s private `component` field) this engine reads floating-window
 * state through: `floatingGroups` (`FloatingGroupService.floatingGroups`) and
 * the root `element` a floating box is measured against. Same vendored-source
 * re-verify note as `FloatingWindowEntry`. */
interface DockviewComponentAccess {
  /** Every currently-open floating window (`FloatingGroupService.floatingGroups`). */
  readonly floatingGroups: readonly FloatingWindowEntry[];
  /** The dockview root element (`DockviewComponent.element`) — the coordinate
   * origin `boundingBox`-style reads are relative to. */
  readonly element: HTMLElement;
}

/** Gesture contract: classify → veto or redispatch; dockview never self-mutates
 * from a drop. Every will-drop wire (`#handleWillDrop`, fed by both the
 * component-level `api.onWillDrop` and the per-group `group.model.onWillDrop`
 * — see `#groupWillDropSubs`) either vetoes (`preventDefault()`, no further
 * action) or, for an ALLOWED classification, ALSO `preventDefault()`s and
 * instead emits the classified `LayoutOp` to `#opListeners`. dockview's own
 * internal move machinery (`_onMove` → `DockviewComponent.moveGroupOrPanel`,
 * reached from the `onMove` subscription in `DockviewComponent.createGroup`)
 * is consequently never reached for a
 * completed same-instance drag: the tree is canonical, and the controller's
 * `apply()` — driven by the op this class just emitted — is the one
 * sanctioned mutation path back into dockview. `onDidDrop` fires in
 * `DockviewGroupPanelModel.handleDropEvent`'s `else` branch,
 * taken when the drop's data is either ABSENT entirely (a drag whose payload
 * carries no `PanelTransfer` at all — e.g. an external/OS drag) or present
 * with a `viewId` that doesn't match `this.accessor.id` — not only the
 * viewId-mismatch case. It has no wiring here regardless of which of those
 * two shapes a drop takes, because `#handleWillDrop` (and its
 * `#handleGroupWillDrop` delegate) `preventDefault()`s on EVERY path it can
 * take — including when `#toDropSite` resolves no subject at all (`!id`)
 * — which trips `handleDropEvent`'s own
 * `if (willDropEvent.defaultPrevented) return;`
 * before the model ever reaches the
 * data/viewId branch quoted above. So `onDidDrop` is unreachable here not
 * because a mismatched `viewId` can't occur, but because this class's
 * veto-or-redispatch contract never lets `handleDropEvent` get that far.
 * (Separately, every `PanelTransfer` is stamped with its constructing
 * accessor's own id and consumed identically wherever dockview reads one, so
 * a PANEL drag actually originating in THIS codebase's one `DockviewApi`
 * per `PanelHost` could never present a mismatched `viewId` in the first
 * place, even if this class's own veto did not already foreclose the
 * question.) */
export class DockviewEngine implements EngineAdapter {
  /** Holds the live dockview API and the popped-out bookkeeping. */
  #state: DockviewState;
  /** The container element `init` was given — the app's own page-layout element dockview
   * mounts into, `null` before `init` runs or after `destroy`. `#hostSize` reads
   * ITS box rather than `component.element`'s (see that method's own doc for why). */
  #host: HTMLElement | null = null;
  /** Subscribers registered via `onOp`. */
  #opListeners = new Set<(op: LayoutOp) => void>();
  /** Every dockview subscription this engine owns, disposed in bulk by `destroy`. */
  #disposables: {
    /** Tears down this one subscription. */
    dispose(): void;
  }[] = [];
  /** Diagnostic sink for vetoed gestures and recoverable failures. */
  #logger: Logger;
  /** The layout last passed to `apply`; `null` before the first `apply` call. */
  #expanded: ExpandedLayout | null = null;
  /** The zone each live dockview zone group was created in, keyed by group id. A group id
   * derives from its first tab, so a rebuilt arrangement can name an existing group for another
   * zone; the mismatch is how `apply()` knows to recreate it. */
  #groupZone = new Map<string, ZoneId>();

  /** The tree zone size `#syncZoneSizes` last pushed onto each zone's live group, so a size is
   * pushed only when the tree changed it (a reset, a restored arrangement) and never fights a
   * sash drag that the tree is merely following. */
  #lastTreeZoneSize = new Map<ZoneId, number>();
  /** The group fractions of each zone the screen already follows, in stack order: what the last
   * `apply()` reconciled, updated by each fraction a group resize reports. */
  #lastTreeShares = new Map<ZoneId, number[]>();

  /** dockview group id -> our (zone, index) for that group, as of the last `apply()`. Used
   * to translate a drop event's target group back into our vocabulary; rebuilt fresh on
   * every `apply()` call. */
  #zoneOfGroup = new Map<
    string,
    {
      /** The zone this dockview group corresponds to. */
      zone: ZoneId;
      /** This group's positional index within `zone`, as of the last `apply()`. */
      index: number;
    }
  >();
  /** True for the synchronous duration of `apply()` — panel/group removals dockview fires
   * WHILE we are diffing are OUR OWN reconciliation, not a user gesture, so
   * `onDidRemovePanel`/`onDidActivePanelChange` must not re-emit them as ops (that would
   * fight the reducer that just drove this very `apply()` call). */
  #applying = false;
  /** Reentrancy guard: `#restoreStage` itself adds a panel; without this, the model's own
   * remove/add bookkeeping could recurse back in. */
  #restoringStage = false;
  /** One live `onDidDimensionsChange` subscription per managed (non-stage) group, keyed by
   * dockview group id. Added the moment `apply()` creates a group, disposed the moment
   * `apply()` removes it (and on `destroy()`) — a group's whole lifetime is bracketed by
   * exactly one subscription. */
  #groupResizeSubs = new Map<
    string,
    {
      /** Tears down this group's dimension-change subscription. */
      dispose(): void;
    }
  >();
  /** One live `group.model.onWillDrop` subscription per managed (non-stage) group — same
   * add/dispose lifecycle as `#groupResizeSubs` above. Required because
   * `DockviewApi.onWillDrop` (subscribed once in `init()`, below) NEVER fires for a drop
   * targeting an existing group: the component only forwards a group model's `onWillDrop`
   * through `_advancedDnDService?.dispatchWillDrop(event)` (in
   * `DockviewComponent.createGroup`'s `onWillDrop` wiring), and this codebase ships no
   * `advancedDnDService` module (`AllModules` lists none), so that optional chain is a
   * permanent no-op — `#handleWillDrop` is otherwise unreachable for any group-target drop
   * (header, tab, or content). `IDockviewGroupPanelModel.onWillDrop` is a public event on
   * the SAME `group.model` this class already reaches via `api.getGroup(groupId)`, fires
   * with the identical `DockviewWillDropEvent` shape as the component-level event (where
   * `handleDropEvent` constructs the event), and gates `_onMove`/`_onDidDrop` on
   * `defaultPrevented` exactly like the root path (`DockviewGroupPanelModel.handleDropEvent`)
   * — so binding `#handleWillDrop` to it directly closes the group-onto-group veto bypass
   * AND lets an ALLOWED group-target drop be intercepted-and-redispatched the same way as a
   * root/edge drop, no new method needed. */
  #groupWillDropSubs = new Map<
    string,
    {
      /** Tears down this group's `onWillDrop` subscription. */
      dispose(): void;
    }
  >();
  /** Last EMITTED px dimension per zone, to skip dockview's frequent sub-pixel dimension
   * churn (every layout pass fires this event, not just a user's splitter drag) — avoids
   * feedback-loop op spam. */
  #lastZonePx = new Map<ZoneId, number>();
  /** Zones the last `apply()` rendered collapsed. A collapsed zone's live size is not its `size`,
   * so `#handleGroupDimensionsChange` and `#syncZoneSizes` leave it alone. */
  #collapsedZones = new Set<ZoneId>();
  /** Callbacks the drawer collapse button subscribes through; run at the end of every `apply()`. */
  #collapseListeners = new Set<() => void>();
  /** Last EMITTED px dimension per group, keyed by dockview group id; same purpose as
   * `#lastZonePx`. */
  #lastGroupPx = new Map<string, number>();
  /** Meta snapshot from the last `apply()` call — read by `PanelTabRenderer`'s `getMeta`
   * closure (icon/labelKey are effectively static per panel once registered, so a live
   * reference here is sufficient; no per-render diffing). */
  #meta: ReadonlyMap<string, PanelMeta> = new Map();
  /** Invoking element (the menu button) for each floating panel created via a "float" menu
   * command, so `#teardownFloatingA11y` can return focus to it on close. Absent for any
   * future non-menu float path — that path simply degrades to no focus-return, never a
   * crash. */
  #floatInvokers = new Map<string, HTMLElement>();
  /** One disposer per floating panel's dialog element (its keyboard move/resize listener and
   * live label), run the moment that panel leaves the model (mirrors `#groupResizeSubs`'s per-group
   * add/dispose lifecycle). */
  #floatingA11ySubs = new Map<string, () => void>();
  /** Per dockview group id, the fitter that switches the group's tabs between labels and icons. */
  #tabFits = new Map<string, TabStripFit>();
  /** Ids currently mid-transition from docked into floating WITHIN THE SAME `apply()` call
   * (the floating loop's remove+re-add-under-same-id branch, mirroring the zone loop's
   * cross-group-move pattern). `api.removePanel` fires `onDidRemovePanel` synchronously — by
   * the time that listener runs, dockview has already detached the outgoing tab's DOM
   * (confirmed: a `document.contains` check inside the listener already reads false), so
   * `#teardownFloatingA11y` never gets to invoke `invoker.focus()` here regardless of this
   * guard. What it WOULD otherwise do, wrongly, is `#floatInvokers.delete(id)` — discarding
   * the very entry `apply()`'s floating loop is about to hand to the panel's OWN new
   * floating dialog a few lines later. Gating the delete on this set keeps the invoker
   * entry intact across the transient churn, available to a LATER, real close of the
   * floating panel. */
  #floatTransitionIds = new Set<string>();
  /** Last rect (px, relative to the dockview root) `apply()` last placed a floating panel
   * at OR this class last emitted via `resizeFloating` — whichever happened most recently.
   * Read by `#handleFloatingLayoutChange` to detect a real user-driven drift and to
   * suppress re-emitting a rect the tree already knows about. Deleted alongside
   * `#floatingA11ySubs`/`#floatInvokers` in `#teardownFloatingA11y` (mirrors their per-id
   * add/dispose lifecycle) and cleared wholesale in `destroy()`. */
  #lastFloatingRect = new Map<string, Rect>();
  /** Subscribers registered via `onNotice`. */
  #noticeListeners = new Set<(key: string) => void>();
  /** `DockviewState.poppedOutGroupPanels` of `#state`. */
  #poppedOutGroupPanels: DockviewState["poppedOutGroupPanels"];
  /** Ids with a pop-out request currently in flight (driver called, promise not yet
   * settled). dockview's `addPopoutGroup` is wrapped in `mutation()`, whose `finally` fires
   * the instant the function RETURNS its pending promise — not when it settles — so it
   * serializes only the synchronous portion, leaving the async `window.open` → re-parent
   * gap unguarded. Without this set, a second "Pop out" click on the SAME id inside that
   * gap opens a second window and re-keys `#poppedOutGroupPanels` to the first
   * (now-orphaned) group id, corrupting the tree on the eventual window close. Refuse a
   * duplicate until the first request settles. */
  #pendingPopouts = new Set<string>();
  /** One live subscription bundle per open popout group — `onWillDrop` (closing the group-onto-
   * group veto bypass for a popout, the same way `#groupWillDropSubs` closes it for zone-tree
   * groups, AND feeding the drag-into-popout classification: `#handleWillDrop` translates a drop
   * targeting this group into a `popOutInto` op via `#handlePopoutWillDrop`, so dockview's
   * nested-gridview drop handling never self-mutates from the gesture) plus
   * `onDidAddPanel`/`onDidRemovePanel` (keeping `#poppedOutGroupPanels`'s per-group panel list in
   * sync with the imperative `moveTo` re-parents that actually place a panel into the window:
   * `restorePopouts`'s joins and `#handlePopoutWillDrop`'s own widget moves — these group-model
   * events still fire under dockview's `movingLock`, which suppresses only the component-level
   * events). Added the moment a pop-out succeeds (`#popOutPanel`'s success continuation), disposed
   * the moment `#handleRemovePopoutGroup` fires for that group id — same add/dispose lifecycle
   * shape as `#groupWillDropSubs`/`#groupResizeSubs`, applied here to the separate popout-group
   * lifecycle (which `apply()`'s zone loop never touches). */
  #popoutGroupSubs = new Map<
    string,
    {
      /** Tears down this one subscription. */
      dispose(): void;
    }[]
  >();
  /** `DockviewState.poppedOutOriginGroups` of `#state`. */
  #poppedOutOriginGroups: DockviewState["poppedOutOriginGroups"];
  /** Popout group id -> the unregister returned by the ui-kit theme
   * controller's `registerDocument` for that popout window's `Document`,
   * recorded at pop-out success (`#requestPopOut`'s `onDidOpen` capture) so
   * the popped-out window follows every later theme swap. Invoked and removed
   * in `#handleRemovePopoutGroup` (window closed, however caused) and in bulk
   * by `destroy()` — the same add/dispose lifecycle bracket as
   * `#popoutGroupSubs`. */
  #popoutDocumentUnsubs = new Map<string, () => void>();
  /** Popout group id -> the tree's window key for that popout, recorded at
   * pop-out success so `restorePopouts` (which revives a window BY key) can
   * translate between the two. Deleted in `#handleRemovePopoutGroup` and
   * cleared by `destroy()`, same lifecycle bracket as `#poppedOutGroupPanels`. */
  #popoutWindowKeys = new Map<string, string>();
  /** Gesture-time popout invoker. Defaults to dockview's native popout (verified same-heap,
   * content re-parented, stylesheets cloned, via `PopoutWindow.open`). Injectable so unit
   * tests exercise the async-result → op translation without a real `window.open` (jsdom
   * has none). Receives the `onDidOpen` option the engine uses to capture the popout
   * window's `Document` for theme registration (see `#popoutDocumentUnsubs`). */
  #popoutDriver: (panel: IDockviewPanel, options?: DockviewPopoutGroupOptions) => Promise<boolean>;

  /** `DockviewState.api` of `#state`.
   * @returns The live `DockviewApi`, or `null` outside `init()`..`destroy()`.
   * @example
   * ```ts
   * const api = this.#api; // inside DockviewEngine only
   * ```
   */
  get #api(): DockviewApi | null {
    return this.#state.api;
  }

  /** Stores the dockview API in `#state`.
   * @param api The new API, or `null` once disposed.
   * @example
   * ```ts
   * this.#api = null; // inside DockviewEngine only
   * ```
   */
  set #api(api: DockviewApi | null) {
    this.#state.api = api;
  }

  /** Builds an engine instance with no dockview API yet (that is created by
   * `init()`, which a `PanelHost` calls once at mount). `popoutDriver` is a
   * seam for unit tests, not a production configuration point. `PanelHost`
   * itself never constructs a `DockviewEngine` — it receives `engine` as an
   * optional prop, defaulting to `new FakeEngine()` when absent
   * (`PanelHost`'s `engine` prop); the real production construction is the
   * panels module's `panels.register()`, with ONE argument
   * (`props: { engine: new DockviewEngine(consoleLogger()) }`).
   * @param logger Diagnostic sink for vetoed gestures and recoverable
   * failures (defaults to `consoleLogger()`).
   * @param popoutDriver Replaces dockview's native `addPopoutGroup` call for
   * pop-out requests; defaults to the real driver. Injectable so a test can
   * exercise the async-result → op translation without a real `window.open`
   * (jsdom has none). The `options` argument carries the engine's `onDidOpen`
   * callback (the popout-Document capture for theme registration) — a driver
   * that actually opens a window must forward it to `addPopoutGroup`.
   * @param state Where the engine keeps its API and popped-out bookkeeping; a
   * test passes one in to observe them.
   * @example
   * ```ts
   * import { DockviewEngine } from "@shadowcat/module-panels";
   *
   * const engine = new DockviewEngine();
   * ```
   */
  constructor(
    logger?: Logger,
    popoutDriver?: (panel: IDockviewPanel, options?: DockviewPopoutGroupOptions) => Promise<boolean>,
    state: DockviewState = createDockviewState(),
  ) {
    this.#state = state;
    this.#poppedOutGroupPanels = state.poppedOutGroupPanels;
    this.#poppedOutOriginGroups = state.poppedOutOriginGroups;
    this.#logger = logger ?? consoleLogger();
    // `/popout.html` is the same-origin loader document dockview's popout
    // window navigates to; passed explicitly to document the dependency
    // rather than relying on dockview's own default drifting.
    // `assertSameOriginPopoutUrl` rejects
    // `about:blank`/cross-origin, so this URL is load-bearing.
    this.#popoutDriver = popoutDriver ?? ((panel, options) => this.#api!.addPopoutGroup(panel, { ...options, popoutUrl: "/popout.html" }));
  }

  /** `EngineAdapter.init`: creates the underlying `DockviewApi` against `host`,
   * registers the content/tab component factories (`createComponent`,
   * `createTabComponent` — branching on `options.name`/`options.id` per the
   * inline comments below), mounts the stage (`#mountStage`), and
   * subscribes every component-level event this class translates into ops or
   * DOM/focus teardown (`onWillDrop`, `onDidRemovePanel`,
   * `onDidActivePanelChange`, `onDidRemovePopoutGroup`, `onDidLayoutChange`).
   * Called exactly once, at `PanelHost` mount.
   * @param host The dockview root element; classed `sc-dockview-root` and
   * handed to `createDockview` unmodified otherwise.
   * @param slotFor Resolves a panel id to its persistent, already-mounted slot
   * element — adopted, never re-created, by this engine's content renderers.
   * @param stageEl The shared canvas/stage element, adopted into its own
   * dedicated headerless group.
   * @example
   * ```ts
   * import { DockviewEngine } from "@shadowcat/module-panels";
   *
   * const engine = new DockviewEngine();
   * declare const host: HTMLElement;
   * declare const stageEl: HTMLElement;
   * declare const slots: Map<string, HTMLElement>;
   * engine.init(host, (id) => slots.get(id)!, stageEl);
   * ```
   */
  init(host: HTMLElement, slotFor: (id: string) => HTMLElement, stageEl: HTMLElement): void {
    this.#host = host;
    host.classList.add("sc-dockview-root");

    const api = createDockview(host, {
      // dockview falls back to `themeAbyss` when no theme option is given,
      // and its `dockview-theme-abyss` class re-declares every --dv-*
      // variable with dark literals on the shell element — that would beat
      // the `.sc-dockview-root` token mapping (var() references) for the
      // whole subtree under any non-dark active theme. A named, style-free
      // theme class keeps the cascade with the token bridge.
      theme: { name: "shadowcat", className: "sc-dockview-theme" },
      // Dockview's `tabbar` handle: the tab row's empty space moves a floating window, so no
      // separate drag strip sits above the tabs.
      floatingGroupDragHandle: "tabbar",
      createComponent: (options: CreateComponentOptions) =>
        options.name === "sc-stage"
          ? new AdoptingContentRenderer(() => stageEl, "sc-dockview-stage-content")
          : new AdoptingContentRenderer(() => slotFor(options.id), "sc-dockview-panel-content"),
      // `DockviewPanelModel.createTabComponent` only
      // calls `options.createTabComponent` at all when `componentName ??
      // defaultTabComponent` is truthy — no per-panel `tabComponent` is ever
      // set on `addPanel`, so this MUST be a truthy string or `createTabComponent`
      // below is never reached and every tab silently falls back to
      // dockview's own `DefaultTab`. The value itself is arbitrary; `options.id`
      // (not `options.name`, which is always this same string) is what the
      // factory below branches on.
      defaultTabComponent: "sc-tab",
      // The stage's own group is headerless (`hideHeader: true`, set by
      // `#mountStage`), so this is never actually invoked for the stage id —
      // the `undefined` fallback (dockview's `DefaultTab`) is defense-in-depth
      // only, matching `apply`/`focus`'s belt-and-suspenders STAGE_ID guards
      // elsewhere in this class.
      // The menu and close buttons live in the group header, acting on the group's active panel.
      createRightHeaderActionComponent: (group) =>
        new GroupHeaderActions(group, (id, cmd, invoker) => this.#handleMenuCommand(id, cmd, invoker), {
          zoneOf: (groupId) => this.#zoneOfGroup.get(groupId),
          isCollapsed: (zone) => this.#collapsedZones.has(zone),
          emit: (op) => {
            for (const cb of this.#opListeners) cb(op);
          },
          subscribe: (listener) => {
            this.#collapseListeners.add(listener);
            return () => this.#collapseListeners.delete(listener);
          },
        }),
      createTabComponent: (options: CreateComponentOptions) =>
        options.id === STAGE_ID
          ? undefined
          : new PanelTabRenderer(
              options.id,
              () => this.#meta.get(options.id),
              (id, cmd, invoker) => this.#handleMenuCommand(id, cmd, invoker),
            ),
    });
    this.#api = api;

    this.#mountStage(api);

    this.#disposables.push(
      api.onWillDrop((event) => this.#handleWillDrop(event)),
      api.onDidAddGroup((group) => this.#fitGroupTabs(group)),
      api.onDidRemoveGroup((group) => {
        this.#tabFits.get(group.id)?.dispose();
        this.#tabFits.delete(group.id);
      }),
      api.onDidRemovePanel((panel) => this.#handleDidRemovePanel(panel)),
      api.onDidActivePanelChange((event) => this.#handleActivePanelChange(event)),
      api.onDidRemovePopoutGroup((event) => this.#handleRemovePopoutGroup(event)),
      api.onDidLayoutChange(() => {
        this.#handleFloatingLayoutChange();
        this.#markDrawerSash(api);
        this.#markStageSashes(api);
      }),
      api.onDidPopoutGroupSizeChange((event) => this.#handlePopoutGeometryChange(event.group)),
      api.onDidPopoutGroupPositionChange((event) => this.#handlePopoutGeometryChange(event.group)),
    );
  }

  /** Translates a `PanelMenu` command into the `LayoutOp` `opForMenuCommand`
   * (dockview-free) maps it to, and emits it through the SAME
   * `#opListeners` channel a drag gesture uses — the controller cannot tell
   * the two apart, and per the parity requirement, it doesn't need to: both
   * paths produce identical `LayoutOp` shapes for the equivalent move.
   * `float` additionally records `invoker` (the tab's own menu button,
   * handed in by `PanelTabRenderer`) as this panel's focus-return target
   * (see `#floatInvokers`). Refuses `STAGE_ID` in TWO independent layers:
   * the early return below (mirrors `focus()`'s STAGE_ID defense-in-depth
   * guard) and `opForMenuCommand`'s own veto (mirrors `classifyDrop`'s stage
   * veto) — belt-and-suspenders alongside `createTabComponent`'s `STAGE_ID`
   * branch (`init()`) and `#mountStage`'s headerless stage group, which never
   * gives the stage a `PanelTabRenderer`/menu button to invoke this with in
   * the first place; neither guard here is the sole line of defense.
   * @param id The panel id the command targets.
   * @param cmd The chosen `MenuCommand`.
   * @param invoker The tab's own menu button — recorded as the focus-return
   * target for a `"float"` command (see `#floatInvokers`).
   * @example
   * ```
   * // private method; not part of the public API — invoked only by
   * // PanelTabRenderer's own menu-command callback
   * declare const menuButton: HTMLElement;
   * this.#handleMenuCommand("chat", "float", menuButton);
   * ```
   */
  #handleMenuCommand(id: string, cmd: MenuCommand, invoker: HTMLElement): void {
    if (id === STAGE_ID) return;
    if (cmd === "popOut") {
      // Pop-out is imperative + gesture-timed: `window.open` (inside
      // addPopoutGroup, synchronous before its first await) must run in THIS
      // click's tick or the browser blocks it. The tree op is emitted only
      // after the async open resolves — unlike every other menu command, which
      // reduces declaratively through `apply()`. Same gesture-timing reason
      // `#floatInvokers` is captured synchronously below. Intercepted BEFORE
      // `opForMenuCommand`: a `LayoutOp.popOut` carries the window key minted
      // by the successful open, so the declarative mapping has nothing to
      // produce here (see `opForMenuCommand`'s own doc).
      this.#requestPopOut(id);
      return;
    }
    const result = opForMenuCommand(cmd, id);
    if ("veto" in result) {
      this.#logger.warn(`panels: vetoed menu command (${result.reason})`, { id, cmd });
      return;
    }
    if (cmd === "float") this.#floatInvokers.set(id, invoker);
    for (const cb of this.#opListeners) cb(result);
  }

  /** Gesture-time pop-out from the panel menu: mints a FRESH window key per
   * gesture, reuses the panel's saved pop-out rect when a dormant arrangement
   * record carries one (`#savedPopoutRect`, clamped to the current screen),
   * and defers to `#popOutPanel`'s shared core. Gesture timing is the reason
   * this stays imperative (never reconciled through `apply()`): `window.open`
   * (inside addPopoutGroup, synchronous before its first await) must run in
   * THIS click's tick or the browser blocks it.
   * @param id The panel id to pop out.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from
   * // #handleMenuCommand's "popOut" branch
   * this.#requestPopOut("chat");
   * ```
   */
  #requestPopOut(id: string): void {
    const rect = this.#savedPopoutRect(id);
    // The tree's window identity, minted here (a fresh key per pop-out
    // gesture) and carried by the `popOut` op on success — the tree never
    // interprets it; ops address the window by it. A menu gesture always
    // mints fresh: a dormant record the panel belonged to stays intact for
    // the remaining panels until a restore gesture revives it.
    const key = randomUuid();
    void this.#popOutPanel(id, key, rect);
  }

  /** The saved screen rect a DORMANT arrangement record carries for `id`, if
   * any — the panel's last known pop-out geometry, reused by a gesture-time
   * pop-out so a panel returns to where its window last was. Read off the
   * last-applied tree (`#expanded`), which retains dormant records.
   * @param id The panel id to look up a saved rect for.
   * @returns The saved `ScreenRect`, or `null` when no dormant record names
   * `id` with a rect.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from
   * // #requestPopOut
   * this.#savedPopoutRect("chat");
   * ```
   */
  #savedPopoutRect(id: string): ScreenRect | null {
    const entry = this.#expanded?.popouts.find((w) => w.dormant === true && w.panels.includes(id));
    return entry?.rect ?? null;
  }

  /** Whether the last-applied tree (`#expanded`) still lists `id` in ANY live
   * location — a zone group's tabs, floating, minimized, or a non-dormant
   * popout window's panel list. A dormant entry does not count: it is an
   * arrangement record, not a location (see `PopoutWindowLayout.dormant`).
   * Read by `#popOutPanel`'s success continuation, where a `close` op that
   * landed while the driver was in flight has already detached the id from
   * every location — emitting the `popOut` op there would resurrect it as a
   * popped-out ghost with no live widget.
   * @param id The panel id to look up.
   * @returns Whether the tree lists `id` anywhere live.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from
   * // #popOutPanel's success continuation
   * this.#treeListsPanel("chat");
   * ```
   */
  #treeListsPanel(id: string): boolean {
    const expanded = this.#expanded;
    if (!expanded) return false;
    if (expanded.minimized.includes(id)) return true;
    if (expanded.floating.some((f) => f.id === id)) return true;
    if (expanded.popouts.some((w) => w.dormant !== true && w.panels.includes(id))) return true;
    for (const zone of ZONE_IDS) {
      if (expanded.zones[zone].groups.some((g) => g.tabs.includes(id))) return true;
    }
    return false;
  }

  /** The shared pop-out core behind every producer — the menu's
   * `#requestPopOut` and `restorePopouts`'s per-window reopen both funnel
   * here; never duplicate this machinery. Drives dockview's
   * `addPopoutGroup`-backed driver synchronously (preserving the user
   * gesture), then translates the async result into a tree op. Success ⇒
   * `popOut` (records the id + its live popout group for close-translation +
   * geometry-capture keying). Block/throw ⇒ falls back to `float` + a
   * `panels.popoutBlocked` notice.
   * @param id The panel id to pop out.
   * @param key The tree's window identity for this pop-out — freshly minted
   * for a menu gesture, or a dormant record's own key when a restore gesture
   * revives it (the reducer's `popOut` case redefines the record's panel list
   * on a repeat key).
   * @param rect The window's requested screen rect (clamped to the current
   * screen's available bounds before reaching the driver), or null to let the
   * driver place the window itself.
   * @returns Whether the window actually opened (the driver's settled
   * result); `false` on every refused/failed path.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from
   * // #requestPopOut and restorePopouts
   * await this.#popOutPanel("chat", randomUuid(), null);
   * ```
   */
  #popOutPanel(id: string, key: string, rect: ScreenRect | null): Promise<boolean> {
    const api = this.#api;
    if (!api) return Promise.resolve(false);
    // Second STAGE_ID layer alongside `#handleMenuCommand`'s early return (the
    // stage has no menu button at all — its group is headerless — so neither
    // should ever fire for it).
    if (id === STAGE_ID) return Promise.resolve(false);
    const panel = api.getPanel(id);
    if (!panel) return Promise.resolve(false);
    // In-flight guard: dockview's `mutation()` bracket around `addPopoutGroup`
    // does not span the async window.open → re-parent gap (see `#pendingPopouts`),
    // so a duplicate request in that gap is refused here, mirroring the
    // logged-warning-on-reentry style of the menu-command veto path.
    if (this.#pendingPopouts.has(id)) {
      this.#logger.warn("panels: pop-out already in flight; ignoring duplicate request", { id });
      return Promise.resolve(false);
    }
    this.#pendingPopouts.add(id);
    // Origin group captured BEFORE the driver re-parents the panel: after a
    // successful pop-out `panel.group.id` is the POPOUT group's own id, so the
    // origin must be read now (see `#poppedOutOriginGroups`).
    const originGroupId = panel.group.id;
    // A saved rect is clamped to the CURRENT screen's available bounds before
    // reaching the driver (screens change between sessions; a window reopened
    // fully off-screen is lost UI — see `clampScreenRectToAvailable`).
    const position = rect ? clampScreenRectToAvailable(rect) : null;
    // The popout window's `Document` is captured via `onDidOpen`, which
    // dockview's `PopoutWindow.open` fires synchronously once `window.open`
    // succeeds — before `addPopoutGroup`'s promise settles — so it is
    // populated by the time the success branch below runs. Inline theme
    // application beats the stylesheets dockview clones into the popup on its
    // later `load` event, so registering at `onDidOpen` time is not racy.
    let popoutDocument: Document | undefined;
    return this.#popoutDriver(panel, {
      ...(position ? { position } : {}),
      onDidOpen: (event) => {
        popoutDocument = event.window.document;
      },
    })
      .then((ok) => {
        this.#pendingPopouts.delete(id);
        if (ok) {
          // Late-resolution guard: a `close` op that landed mid-flight (during
          // the driver's async window.open → re-parent gap) has already
          // detached the panel from the tree, and the apply() reconciling that
          // close has removed its widget via the orphan loop. Recording the
          // pop-out now would mark the id popped-out in the tree with no live
          // widget behind it (a ghost) — skip the bookkeeping AND the op,
          // leaving the tree's closed state alone.
          const panel = api.getPanel(id);
          if (!panel || !this.#treeListsPanel(id)) {
            this.#logger.warn("panels: pop-out resolved after the panel left the layout; skipping it", { id });
            return ok;
          }
          this.#poppedOutOriginGroups.set(id, originGroupId);
          const gid = panel.group.id;
          this.#poppedOutGroupPanels.set(gid, [id]);
          this.#popoutWindowKeys.set(gid, key);
          // Register once per open, keyed by the popout group id; the paired
          // unregister runs in `#handleRemovePopoutGroup` and `destroy()`.
          if (popoutDocument) {
            const unregisterTheme = theme.registerDocument(popoutDocument);
            const stopMirror = mirrorReducedMotion(popoutDocument);
            const detachEscape = escapeCoordinator.attach(popoutDocument);
            this.#popoutDocumentUnsubs.set(gid, () => {
              detachEscape();
              unregisterTheme();
              stopMirror();
            });
          }
          // The freshly-created popout group is never touched by apply()'s
          // zone loop (see `#popoutGroupSubs`'s doc comment) — wire its own
          // veto bypass closure and panel-list sync here, at the only point
          // this engine ever creates a popout group.
          const popoutGroup = api.getGroup(gid);
          if (popoutGroup) {
            this.#popoutGroupSubs.set(gid, [
              popoutGroup.model.onWillDrop((event) => this.#handleWillDrop(event)),
              popoutGroup.model.onDidAddPanel((addEvent) => {
                const ids = this.#poppedOutGroupPanels.get(gid) ?? [];
                if (!ids.includes(addEvent.panel.id)) {
                  this.#poppedOutGroupPanels.set(gid, [...ids, addEvent.panel.id]);
                }
              }),
              popoutGroup.model.onDidRemovePanel((removeEvent) => {
                const ids = this.#poppedOutGroupPanels.get(gid) ?? [];
                this.#poppedOutGroupPanels.set(
                  gid,
                  ids.filter((pid) => pid !== removeEvent.panel.id),
                );
              }),
            ]);
          }
          for (const cb of this.#opListeners) cb({ op: "popOut", id, key, rect: position });
        } else {
          for (const cb of this.#opListeners) cb({ op: "float", id, rect: MENU_FLOAT_RECT });
          this.#emitNotice("panels.popoutBlocked");
        }
        return ok;
      })
      .catch((err) => {
        this.#pendingPopouts.delete(id);
        this.#logger.warn("panels: pop-out failed; falling back to floating", { id, err });
        for (const cb of this.#opListeners) cb({ op: "float", id, rect: MENU_FLOAT_RECT });
        this.#emitNotice("panels.popoutBlocked");
        return false;
      });
  }

  /** `EngineAdapter.restorePopouts`: re-opens each saved pop-out window — one
   * click on the restore notification is the single user gesture every
   * `window.open` in here rides on. Per window: the first restorable panel
   * pops out through the shared `#popOutPanel` core at the window's saved
   * (clamped) rect, REVIVING the retained record under its original key; once
   * that window's group exists, each remaining panel moves into it via
   * `panel.api.moveTo` (dockview's own `movingLock` brackets the move, so the
   * component-level add/remove events this engine translates stay silent — no
   * spurious `close` ops) and a `popOutInto` op records the join. Partial
   * records are tolerated: panels with no live panel (unregistered since the
   * save, closed) or already living in a popout (re-popped-out via the menu
   * meanwhile) are skipped, and a window with no restorable panel is skipped
   * whole.
   * @param windows The saved arrangement records to restore — dormant
   * `PopoutWindowLayout` entries read from the controller's persisted source.
   * @example
   * ```ts
   * import { DockviewEngine } from "@shadowcat/module-panels";
   *
   * const engine = new DockviewEngine();
   * engine.restorePopouts([{ key: "w1", panels: ["chat"], rect: null }]);
   * ```
   */
  restorePopouts(windows: readonly PopoutWindowLayout[]): void {
    const api = this.#api;
    if (!api) return;
    for (const w of windows) {
      const restorable = w.panels.filter((id) => {
        if (id === STAGE_ID) return false;
        const panel = api.getPanel(id);
        return panel !== undefined && panel.group.api.location.type !== "popout";
      });
      const [first, ...rest] = restorable;
      if (!first) continue;
      void this.#popOutPanel(first, w.key, w.rect).then((ok) => {
        if (!ok) return;
        // The popout group the first panel now lives in — whatever group the
        // (possibly injected) driver moved it to.
        const popoutGroup = api.getPanel(first)?.group;
        if (!popoutGroup) return;
        for (const id of rest) {
          const panel = api.getPanel(id);
          if (!panel || panel.group.api.location.type === "popout") continue;
          const wasFloating = panel.group.api.location.type === "floating";
          panel.api.moveTo({ group: popoutGroup });
          // `#handleDidRemovePanel` never sees the move (movingLock suppresses
          // the component-level event), so the floating teardown it would have
          // run — keyboard listener, `#lastFloatingRect` snapshot — runs here
          // instead.
          if (wasFloating) this.#teardownFloatingA11y(id);
          for (const cb of this.#opListeners) cb({ op: "popOutInto", id, key: w.key });
        }
      });
    }
  }

  /** Mounts the stage into its own dedicated group — headerless (no tab
   * strip, so no close/drag affordance exists at all: `hideHeader: true`
   * sets `header.hidden = true`, and `header` IS the group's `TabsContainer`
   * instance, whose `hidden` setter sets the whole tabs-and-actions
   * element's `display: none`) and locked to `'no-drop-target'` (the
   * model's own drop handler returns before a drop event is even
   * constructed against a group locked this way). Also used by
   * `#restoreStage` to remount after an unexpected removal.
   * @param api The live `DockviewApi` to mount the stage group/panel into.
   * @returns The stage's dedicated dockview group (created, or the existing
   * one re-locked, on a repeat call).
   * @example
   * ```
   * // private method; not part of the public API — invoked only from
   * // init() and #restoreStage()
   * declare const api: DockviewApi;
   * this.#mountStage(api);
   * ```
   */
  #mountStage(api: DockviewApi): IDockviewGroupPanel {
    let stageGroup = api.getGroup(STAGE_GROUP_ID);
    if (!stageGroup) {
      stageGroup = api.addGroup({
        id: STAGE_GROUP_ID,
        // Arbitrary: this is the very first group added to an empty grid,
        // so it fills the whole container regardless of `direction`.
        direction: "right",
        hideHeader: true,
        locked: "no-drop-target",
      });
    } else {
      stageGroup.locked = "no-drop-target";
    }
    // The stage gives and takes width and height first, so docking, closing or resizing
    // never squeezes a docked zone while the map has room. `Splitview` reads a view's
    // priority on every relayout; the patched `dockview-core` also honours it when a view
    // is added or removed and when the host resizes.
    (stageGroup as unknown as GroupLayoutPriority)._priority = LayoutPriority.High;
    if (!api.getPanel(STAGE_ID)) {
      api.addPanel({
        id: STAGE_ID,
        component: "sc-stage",
        position: { referenceGroup: stageGroup.id, direction: "within" },
      });
    }
    return stageGroup;
  }

  /** Fail-safe invariant guard. If the stage panel ever leaves the
   * model (a bug elsewhere, a dockview behaviour change, or a wrapper-API
   * gap), remount it immediately and log — the stage must never simply
   * vanish.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from
   * // #handleDidRemovePanel when the stage panel itself was removed
   * this.#restoreStage();
   * ```
   */
  #restoreStage(): void {
    if (this.#restoringStage) return;
    const api = this.#api;
    if (!api) return;
    this.#restoringStage = true;
    try {
      this.#logger.error("panels: stage panel left the dockview model; restoring it");
      this.#mountStage(api);
    } finally {
      this.#restoringStage = false;
    }
  }

  /** `DockviewApi.onDidAddGroup` handler: starts a `TabStripFit` for the group's tab strip so its tabs
   * collapse to icons when their labels no longer fit. A group with no tab strip (none is built
   * for it) is left alone.
   * @param group The group dockview just created.
   * @example
   * ```
   * // private method; not part of the public API — invoked only by
   * // dockview-core's own onDidAddGroup event
   * declare const group: AddedGroup;
   * this.#fitGroupTabs(group);
   * ```
   */
  #fitGroupTabs(group: AddedGroup): void {
    const strip = group.element.querySelector<HTMLElement>(".dv-tabs-container");
    const groupEl = strip?.closest<HTMLElement>(".dv-groupview");
    if (!strip || !groupEl) return;
    this.#tabFits.set(group.id, new TabStripFit(groupEl, strip));
  }

  /** `DockviewApi.onDidRemovePanel` handler: runs floating-a11y teardown and
   * the `#restoreStage` stage-restore guard for EVERY panel removal regardless of cause,
   * then — unless the removal is our own `apply()` reconciliation, or the
   * transient docked→floating transition `#floatTransitionIds` brackets —
   * redispatches it as a `close` `LayoutOp`. See the inline comments below for
   * each branch's reasoning.
   * @param panel The panel dockview just removed.
   * @example
   * ```
   * // private method; not part of the public API — invoked only by
   * // dockview-core's own onDidRemovePanel event
   * declare const panel: IDockviewPanel;
   * this.#handleDidRemovePanel(panel);
   * ```
   */
  #handleDidRemovePanel(panel: IDockviewPanel): void {
    // Always runs, even for an `#applying`-driven removal (e.g. a floating
    // panel docked or closed via the reducer) — this is a DOM/focus
    // teardown, not a user-gesture translation, so it does not share the
    // `#applying` guard below. EXCEPT for the docked→floating transient
    // remove+re-add this panel's own `apply()` call is mid-way through (see
    // `#floatTransitionIds`): that removal is not a real close, and running
    // teardown here would discard the invoker entry `apply()`'s floating
    // loop is about to reuse for this SAME id's new floating dialog.
    if (!this.#floatTransitionIds.has(panel.id)) {
      this.#teardownFloatingA11y(panel.id);
    }
    if (panel.id === STAGE_ID) {
      this.#restoreStage();
      return;
    }
    // A removal driven by our own `apply()` diff is not a user gesture —
    // the reducer that produced the tree this `apply()` reconciles from
    // already knows about it; re-emitting here would just replay a stale op.
    if (this.#applying) return;
    for (const cb of this.#opListeners) cb({ op: "close", id: panel.id });
  }

  /** Floating groups are non-modal dialogs (dockview's own `Overlay`
   * sets `role="dialog"`/`aria-modal="false"` — see `Overlay`'s constructor); this adds
   * the label + focus management dockview doesn't supply itself:
   * `aria-label` = the panel's own label plus the keyboard-interaction hint
   * (`panels.floatingDialog`, consumed by `#handleFloatingKeydown`), DOM focus moves
   * into the dialog the moment it appears. Escape is the host's: the panel host closes a
   * floating panel from anywhere inside this dialog. Called once per floating-panel CREATION (`apply()`'s
   * floating loop) — `panel.group.element` is a descendant of the dialog's
   * `Overlay#_element`, so `.closest()` finds it without reaching into any
   * dockview-internal field.
   * @param id The panel id that just became a floating group.
   * @param meta The panel's `PanelMeta`, for the dialog's `aria-label` — a
   * missing meta leaves the label unset rather than throwing.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from
   * // apply()'s floating loop, once per newly-created floating panel
   * declare const meta: PanelMeta | undefined;
   * this.#wireFloatingA11y("chat", meta);
   * ```
   */
  #wireFloatingA11y(id: string, meta: PanelMeta | undefined): void {
    const panel = this.#api?.getPanel(id);
    if (!panel) return;
    const dialogEl = panel.group.element.closest<HTMLElement>('[role="dialog"]');
    if (!dialogEl) return;
    dialogEl.tabIndex = -1;
    const writeLabel = (): void => {
      if (meta) dialogEl.setAttribute("aria-label", i18n.t("panels.floatingDialog", { panel: panelName(meta, (key) => i18n.t(key)) }));
    };
    writeLabel();
    const unsubscribeTitle = meta?.title?.subscribe(writeLabel);
    const onKeydown = (event: KeyboardEvent): void => {
      this.#handleFloatingKeydown(id, dialogEl, event);
    };
    dialogEl.addEventListener("keydown", onKeydown);
    this.#floatingA11ySubs.set(id, () => {
      dialogEl.removeEventListener("keydown", onKeydown);
      unsubscribeTitle?.();
    });
    dialogEl.focus({ preventScroll: true });
  }

  /** Keyboard move/resize for a focused floating dialog: plain arrows MOVE the
   * window (`FLOATING_KEY_STEP` px; `FLOATING_KEY_STEP_LARGE` with Shift),
   * Ctrl+arrows RESIZE it from the bottom/right edges (same steps, floored at
   * `FLOATING_MIN_SIZE`). Every accepted keystroke emits ONE
   * `LayoutOp.resizeFloating` through the same `#opListeners` channel a drag
   * gesture uses (keydown auto-repeat included — one op per event), based off
   * `#lastFloatingRect` (the tree's rect as last applied/emitted); the op's
   * round trip through the controller and back into `apply()` is what actually
   * moves the widget (the `apply()` floating loop's reconcile branch), so the
   * engine never mutates the widget directly here. Only acts when the event
   * TARGET is the dialog wrapper itself — a keydown bubbled up from an input
   * or any other content inside the dialog belongs to that control, not to
   * window movement.
   * @param id The floating panel's id.
   * @param dialogEl The dialog wrapper `#wireFloatingA11y` bound the keydown
   * listener to.
   * @param event The keydown event to interpret.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from
   * // #wireFloatingA11y's keydown listener
   * declare const dialogEl: HTMLElement;
   * declare const event: KeyboardEvent;
   * this.#handleFloatingKeydown("chat", dialogEl, event);
   * ```
   */
  #handleFloatingKeydown(id: string, dialogEl: HTMLElement, event: KeyboardEvent): void {
    if (event.target !== dialogEl) return;
    const current = this.#lastFloatingRect.get(id);
    if (!current) return;
    const step = event.shiftKey ? FLOATING_KEY_STEP_LARGE : FLOATING_KEY_STEP;
    const rect: Rect = { ...current };
    if (event.ctrlKey) {
      switch (event.key) {
        case "ArrowRight":
          rect.w = Math.max(FLOATING_MIN_SIZE, current.w + step);
          break;
        case "ArrowLeft":
          rect.w = Math.max(FLOATING_MIN_SIZE, current.w - step);
          break;
        case "ArrowDown":
          rect.h = Math.max(FLOATING_MIN_SIZE, current.h + step);
          break;
        case "ArrowUp":
          rect.h = Math.max(FLOATING_MIN_SIZE, current.h - step);
          break;
        default:
          return;
      }
    } else {
      switch (event.key) {
        case "ArrowRight":
          rect.x += step;
          break;
        case "ArrowLeft":
          rect.x -= step;
          break;
        case "ArrowDown":
          rect.y += step;
          break;
        case "ArrowUp":
          rect.y -= step;
          break;
        default:
          return;
      }
    }
    // The wrapper is focusable chrome, not a scroll container — keep the
    // arrow press from scrolling whatever lies beneath.
    event.preventDefault();
    event.stopPropagation();
    for (const cb of this.#opListeners) cb(event.ctrlKey ? { op: "resizeFloating", id, rect } : { op: "resizeFloating", id, rect, moveOnly: true });
  }

  /** Reverses `#wireFloatingA11y` for `id` — disposes its listeners and
   * returns DOM focus to whatever menu button opened it (`#floatInvokers`),
   * when that element is still attached. A no-op (safe, idempotent) for any
   * id that was never floating. Called from `#handleDidRemovePanel`, which
   * fires for every panel removal regardless of cause (menu close, Escape,
   * or a dock transition moving the panel out of its floating window).
   * @param id The panel id to tear down floating a11y state for.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from
   * // #handleDidRemovePanel
   * this.#teardownFloatingA11y("chat");
   * ```
   */
  #teardownFloatingA11y(id: string): void {
    this.#floatingA11ySubs.get(id)?.();
    this.#floatingA11ySubs.delete(id);
    const invoker = this.#floatInvokers.get(id);
    this.#floatInvokers.delete(id);
    this.#lastFloatingRect.delete(id);
    if (invoker && document.contains(invoker)) invoker.focus({ preventScroll: true });
  }

  /** `DockviewApi.onDidActivePanelChange` handler: redispatches a USER-driven
   * tab activation (`event.origin === "user"` — an `'api'` origin is this
   * class's own `setActive()` call from `apply()`/`focus()`) as an `activeTab`
   * `LayoutOp`, resolving the panel's zone/group from `#zoneOfGroup`. No-ops
   * for the stage panel, an unresolvable group, or during `#applying` (our own
   * reconciliation, not a user gesture).
   * @param event The active-panel-change event; `event.panel` is `undefined`
   * when the active group becomes empty.
   * @example
   * ```
   * // private method; not part of the public API — invoked only by
   * // dockview-core's own onDidActivePanelChange event
   * declare const event: DockviewActivePanelChangeEvent;
   * this.#handleActivePanelChange(event);
   * ```
   */
  #handleActivePanelChange(event: DockviewActivePanelChangeEvent): void {
    if (this.#applying) return;
    if (event.origin !== "user") return; // 'api' origin = our own `setActive()` calls (apply/focus)
    const panel = event.panel;
    if (!panel || panel.id === STAGE_ID) return;
    const zoneInfo = this.#zoneOfGroup.get(panel.group.id);
    if (!zoneInfo) return;
    for (const cb of this.#opListeners) {
      cb({ op: "activeTab", zone: zoneInfo.zone, group: zoneInfo.index, id: panel.id });
    }
  }

  /** A popout window closed — by the user (OS window close, funneled through
   * dockview's single removal path), or by our own reconcile (`apply()` moving
   * a panel out of its popout because the tree no longer marks it popped-out).
   * The map cleanup runs unconditionally; the `popIn` redispatch is suppressed
   * during `#applying` — that removal is our own reconciliation of a tree the
   * reducer already updated (identical reasoning to `#handleDidRemovePanel`/
   * `#handleActivePanelChange`), so re-emitting would replay a stale op.
   * @param event The popout-group-removed event.
   * @param event.id The dockview id of the popout group that was removed.
   * @param event.group The removed group itself, whose `model.panels` is the
   * fallback panel-id source when `#poppedOutGroupPanels` has no entry for
   * `event.id`.
   * @example
   * ```
   * // private method; not part of the public API — invoked only by
   * // dockview-core's own onDidRemovePopoutGroup event
   * declare const event: { id: string; group: IDockviewGroupPanel };
   * this.#handleRemovePopoutGroup(event);
   * ```
   */
  #handleRemovePopoutGroup(event: {
    /** The dockview id of the popout group that was removed. */
    id: string;
    /** The removed group itself; see this method's own doc for its fallback role. */
    group: IDockviewGroupPanel;
  }): void {
    const ids = this.#poppedOutGroupPanels.get(event.id) ?? event.group.model.panels.map((p) => p.id);
    this.#poppedOutGroupPanels.delete(event.id);
    // The gid→window-key mapping (`#popoutWindowKeys`, geometry capture's
    // translation table) unwinds unconditionally alongside.
    this.#popoutWindowKeys.delete(event.id);
    // This group's own subscription bundle (`onWillDrop`/`onDidAddPanel`/
    // `onDidRemovePanel`, wired at pop-out success in `#popOutPanel`) is
    // scoped to exactly this popout group's lifetime — dispose it unconditionally,
    // the same way `#poppedOutGroupPanels` above is cleared unconditionally.
    for (const d of this.#popoutGroupSubs.get(event.id) ?? []) d.dispose();
    this.#popoutGroupSubs.delete(event.id);
    // The theme registration for this popout window's `Document` unwinds
    // unconditionally alongside the tracking maps above — the window is gone
    // regardless of which path removed the group.
    this.#popoutDocumentUnsubs.get(event.id)?.();
    this.#popoutDocumentUnsubs.delete(event.id);
    // Origin-group tracking clears unconditionally (like `#poppedOutGroupPanels`
    // above), for both a user window-close and our own `apply()`-driven pop-in:
    // once the panel leaves the popped-out state its origin group is a normal
    // tree-owned group again.
    for (const id of ids) this.#poppedOutOriginGroups.delete(id);
    if (this.#applying) return;
    for (const id of ids) {
      // STAGE_ID veto, belt-and-suspenders alongside every other STAGE_ID guard
      // in this class: the stage never enters `popouts`, so this only
      // ever matters for the `event.group.model.panels` fallback above — skip
      // it rather than emit a `popIn` for an id that was never a valid subject.
      if (id === STAGE_ID) continue;
      for (const cb of this.#opListeners) cb({ op: "popIn", id });
    }
  }

  /** Pop-out geometry capture: a popup window the user moved or resized
   * (`onDidPopoutGroupPositionChange`/`onDidPopoutGroupSizeChange`, fired off
   * the popup's own move-end/resize-end listeners) is persisted as an
   * `updatePopoutGeometry` op addressed by the tree's window key
   * (`#popoutWindowKeys`). Geometry is read from the popout entry's OWN live
   * `Window` (`DockviewApi.getPopouts()` matched on the group — the same four
   * fields `PopoutWindow.dimensions()` reads), NEVER the event payload: the
   * vendored `dockview-core@7.0.2` `onDidWindowMoveEnd` listener inside
   * `DockviewComponent`'s pop-out wiring fires its position event with
   * `screenY` populated from `window.screenX` — a confirmed upstream defect,
   * so the payload is unusable — re-verify against the vendored source on any
   * dockview-core version bump. Both events fire with the window's full
   * current geometry implied, so one handler serves both. The subscriptions
   * are component-level (one pair in `#disposables` for the component's whole
   * lifetime): a CLOSED popout needs no per-window unsubscribe — its entry is
   * gone from `getPopouts()`, so a late event is a silent no-op. No
   * `#applying` guard: `apply()` never touches a popout window (pop-out is
   * gesture-time imperative, never reconciled), so these events can never be
   * self-caused.
   * @param group The popout group whose window moved or resized.
   * @example
   * ```
   * // private method; not part of the public API — invoked only by
   * // dockview-core's own onDidPopoutGroupSizeChange/
   * // onDidPopoutGroupPositionChange events
   * declare const group: IDockviewGroupPanel;
   * this.#handlePopoutGeometryChange(group);
   * ```
   */
  #handlePopoutGeometryChange(group: IDockviewGroupPanel): void {
    const key = this.#popoutWindowKeys.get(group.id);
    if (!key) return;
    // `PopoutGroup.window` is declared non-nullable but is
    // `PopoutWindow.getWindow()` underneath, which reads null once the popup
    // has closed — the guard covers a close racing the event.
    const win = this.#api?.getPopouts().find((p) => p.id === group.id)?.window;
    if (!win) return;
    const rect: ScreenRect = { left: win.screenX, top: win.screenY, width: win.innerWidth, height: win.innerHeight };
    // A mid-close read can report a degenerate box; the codec's `isScreenRect`
    // requires strictly positive dimensions, so never persist one.
    if (rect.width <= 0 || rect.height <= 0) return;
    for (const cb of this.#opListeners) cb({ op: "updatePopoutGeometry", key, rect });
  }

  /** Intercept-and-redispatch: the ONLY place a dockview drag event is
   * translated into `DropSite` and fed to `classifyDrop` (pure/engine-free).
   * `event.preventDefault()` is now called UNCONDITIONALLY once a layout and
   * a classifiable site exist — for a veto, that is the whole story (dockview
   * performs no DOM move; see the class doc comment); for an ALLOWED
   * classification, `preventDefault()` ALSO runs (dockview must never
   * self-mutate from this gesture), and the classified `LayoutOp` is emitted
   * to `#opListeners` instead. The controller applies that op to the tree and
   * re-enters through `apply()`, which is the one sanctioned mutation path
   * back into dockview (cross-group moves: see `apply()`'s
   * remove+re-add-under-groupId branch). Fails CLOSED on anything this
   * translation layer cannot classify: a null layout (pre-first-`apply()`) or
   * a payload `#toDropSite`/`#handleGroupWillDrop` cannot resolve into a
   * `DropSite` are vetoed outright rather than let through unpoliced. A
   * whole-GROUP transfer (`PanelTransfer.panelId` null, from a drag of a
   * tab row's empty space, a shift-drag when the group floats; see
   * `GroupDragSource`) is translated into one `dock` op per tab of the
   * dragged group (`#handleGroupWillDrop`), classified
   * against the group's FIRST tab as a representative subject — the same
   * `classifyDrop` rules apply, so a whole-group drop targeting the
   * container's TOP edge still vetoes (no `"top"` `ZoneId` variant exists)
   * exactly as a single-tab edge drop would.
   *
   * Two independent wires feed this SAME method: `init()`'s `api.onWillDrop`
   * (fires only for root/edge drops — `DockviewComponent`'s constructor's
   * `rootDropTarget.onWillShowOverlay`/`onDrop` wiring is the only path that
   * calls `this._onWillDrop.fire(...)` directly) and, per managed group,
   * `group.model.onWillDrop` (subscribed in `apply()` — see
   * `#groupWillDropSubs`'s doc comment for why the component-level event
   * alone does NOT cover group-target drops). Together they cover every
   * drop this engine can receive: container-edge drops via the component
   * path, group-onto-group drops via the per-group path — and since BOTH
   * now `preventDefault()` every allowed drop too, dockview's own `_onMove`/
   * internal move machinery is never reached from either wire.
   *
   * One target class never reaches the `DropSite` translation at all: a group
   * that is an open pop-out window's group (identified via `#popoutWindowKeys`,
   * subscribed through `#popoutGroupSubs`). The tree has no zone/group to
   * classify such a target against — the window lives outside the zone
   * bookkeeping — so `#handlePopoutWillDrop` classifies it directly as a
   * pop-out placement and emits a `popOutInto` op, regardless of which
   * sub-position (tab strip, header, content) the drop resolved to inside
   * the window.
   * @param event The will-drop event, from either of the two wires described
   * above.
   * @example
   * ```
   * // private method; not part of the public API — invoked by both
   * // dockview-core's component-level onWillDrop and, per group, the
   * // group model's own onWillDrop
   * declare const event: DockviewWillDropEvent;
   * this.#handleWillDrop(event);
   * ```
   */
  #handleWillDrop(event: DockviewWillDropEvent): void {
    const layout = this.#expanded;
    if (!layout) {
      event.preventDefault();
      return;
    }
    const data = event.getData();
    if (data && data.panelId === null) {
      this.#handleGroupWillDrop(event, data.groupId, layout);
      return;
    }
    // A drop targeting an open pop-out window's own group never reaches
    // `#toDropSite` (that group is outside the zone bookkeeping and would be
    // misread as an edge-zone dock) — classify it as a pop-out placement.
    const popoutKey = event.group ? this.#popoutWindowKeys.get(event.group.id) : undefined;
    if (popoutKey !== undefined) {
      this.#handlePopoutWillDrop(event, popoutKey, data?.panelId ? [data.panelId] : []);
      return;
    }
    const site = this.#toDropSite(event, data?.panelId);
    if (!site) {
      // Any other unclassifiable payload shape — vetoed rather than silently
      // let through (see doc comment above).
      event.preventDefault();
      this.#logger.warn("panels: vetoed drop (unclassifiable payload)");
      return;
    }
    const result = classifyDrop(site, layout);
    event.preventDefault();
    if ("veto" in result) {
      this.#logger.warn(`panels: vetoed drop (${result.reason})`, site);
      return;
    }
    // Allowed: redispatch as our own op rather than letting dockview
    // complete the move internally (see class doc comment).
    for (const cb of this.#opListeners) cb(result);
  }

  /** Translates a whole-group transfer (`PanelTransfer.panelId === null`,
   * `groupId` = the SOURCE group's own dockview id, per `GroupDragSource`/
   * `TabGroupManager`) into one `dock` `LayoutOp` per tab of the dragged group,
   * preserving their relative order, with a SINGLE `preventDefault()` for the
   * whole transfer. Classifies against the group's FIRST tab as a
   * representative subject — every tab in the dragged group moves to the
   * SAME target, so one `classifyDrop` call settles the target zone/group/
   * position for all of them (`#expandGroupDockOp` fans that single result
   * out per-tab). Fails closed (veto, single `preventDefault()`) when the
   * source group can't be resolved (empty tab list — e.g. a stale/foreign
   * group id) or the representative classification itself vetoes, exactly
   * like the single-tab path in `#handleWillDrop`.
   * @param event The will-drop event carrying the whole-group transfer.
   * @param sourceGroupId The dragged group's own dockview id.
   * @param layout The tree `classifyDrop` classifies the representative tab
   * against.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from
   * // #handleWillDrop when a drop's transfer data has a null panelId
   * declare const event: DockviewWillDropEvent;
   * declare const layout: ExpandedLayout;
   * this.#handleGroupWillDrop(event, "sc-group:chat", layout);
   * ```
   */
  #handleGroupWillDrop(event: DockviewWillDropEvent, sourceGroupId: string, layout: ExpandedLayout): void {
    const tabs = this.#api
      ?.getGroup(sourceGroupId)
      ?.model.panels.map((p) => p.id)
      .filter((id) => id !== STAGE_ID);
    if (!tabs || tabs.length === 0) {
      event.preventDefault();
      this.#logger.warn("panels: vetoed drop (unclassifiable payload, e.g. an unresolvable whole-group transfer)");
      return;
    }
    // Same pop-out placement classification as the single-tab path in
    // `#handleWillDrop`: every tab of the dragged group joins the window.
    const popoutKey = event.group ? this.#popoutWindowKeys.get(event.group.id) : undefined;
    if (popoutKey !== undefined) {
      this.#handlePopoutWillDrop(event, popoutKey, tabs);
      return;
    }
    const site = this.#toDropSite(event, tabs[0]);
    if (!site) {
      event.preventDefault();
      this.#logger.warn("panels: vetoed drop (unclassifiable payload, e.g. an unresolvable whole-group transfer)");
      return;
    }
    const result = classifyDrop(site, layout);
    event.preventDefault();
    if ("veto" in result) {
      this.#logger.warn(`panels: vetoed drop (${result.reason})`, site);
      return;
    }
    if (result.op !== "dock") {
      // `classifyDrop` only ever returns a "dock" op for the "edge"/"group"
      // `DropSite` kinds `#toDropSite` produces (the only kinds a drag event
      // can construct) — defensive only, never reached in practice.
      for (const cb of this.#opListeners) cb(result);
      return;
    }
    for (const op of this.#expandGroupDockOp(result, tabs, event, layout)) {
      for (const cb of this.#opListeners) cb(op);
    }
  }

  /** Pop-out placement: a drop whose TARGET group is an open pop-out window's
   * own group (identified by `#popoutWindowKeys` upstream, in
   * `#handleWillDrop`/`#handleGroupWillDrop`). Placement semantics are
   * deliberately flat: any drop on the window's group — tab strip, header
   * space, or content, at any sub-position — joins the dragged panel(s) to
   * that window as tabs (the standard docking UX for "drag into a window");
   * the tree's `PopoutWindowLayout.panels` is a flat list with no notion of
   * sub-window splits, so no sub-zone distinction is made. Each subject is
   * re-parented imperatively via `panel.api.moveTo` (mirroring
   * `restorePopouts`'s joins — dockview's `movingLock` brackets the move, so
   * the component-level add/remove events this engine translates stay silent
   * and no spurious `close` op fires; the group-model events DO still fire,
   * which is what `#popoutGroupSubs`'s panel-list sync listens to), and one
   * `popOutInto` op per subject is emitted through the same `#opListeners`
   * channel every other gesture uses. `apply()` never originates this move:
   * a popped-out id is seeded into its seen-sets precisely so the reconcile
   * leaves the popout untouched, so the widget move must happen here, at
   * gesture time. A subject already living in the target window skips the
   * move (a same-window tab reorder is not a tree-modeled gesture) but still
   * emits its op — the reducer's `popOutInto` case is a same-reference no-op
   * for an already-listed id, so the emission self-heals a widget/tree
   * disagreement and costs nothing otherwise. Fails closed (preventDefault +
   * logged veto, no op) when no subject resolves to a live panel.
   * @param event The will-drop event; `event.preventDefault()` runs
   * unconditionally (dockview must never self-mutate from this gesture — see
   * the class doc comment's veto-or-redispatch contract).
   * @param key The tree's window key for the target pop-out window (the
   * `popOutInto` op's `key`).
   * @param ids The drop's subject panel ids — one for a single-tab drag, the
   * dragged group's tab list for a whole-group transfer.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from
   * // #handleWillDrop and #handleGroupWillDrop
   * declare const event: DockviewWillDropEvent;
   * this.#handlePopoutWillDrop(event, "w1", ["chat"]);
   * ```
   */
  #handlePopoutWillDrop(event: DockviewWillDropEvent, key: string, ids: readonly string[]): void {
    event.preventDefault();
    const api = this.#api;
    const targetGroup = event.group;
    if (!api || !targetGroup) {
      this.#logger.warn("panels: vetoed drop (unclassifiable payload, e.g. a pop-out placement with no target group)");
      return;
    }
    const subjects = ids
      .filter((id) => id !== STAGE_ID)
      .map((id) => api.getPanel(id))
      .filter((panel) => panel !== undefined);
    if (subjects.length === 0) {
      this.#logger.warn("panels: vetoed drop (unclassifiable payload, e.g. an unresolvable pop-out placement subject)");
      return;
    }
    for (const panel of subjects) {
      if (panel.group.id !== targetGroup.id) {
        const wasFloating = panel.group.api.location.type === "floating";
        panel.api.moveTo({ group: targetGroup });
        // `#handleDidRemovePanel` never sees the move (movingLock suppresses
        // the component-level event), so the floating teardown it would have
        // run — keyboard listener, `#lastFloatingRect` snapshot — runs here
        // instead (mirrors `restorePopouts`).
        if (wasFloating) this.#teardownFloatingA11y(panel.id);
      }
      for (const cb of this.#opListeners) cb({ op: "popOutInto", id: panel.id, key });
    }
  }

  /** Fans a single representative `dock` op out into one op per tab of the
   * dragged group, preserving relative order. `group: "new"` (an edge drop)
   * creates a fresh group for the FIRST tab only — every op after that
   * targets that SAME new group by numeric index (`group: "new"` a second
   * time would instead create ANOTHER new group), computed as the target
   * zone's CURRENT group count in `layout` (the tree as it stood before any
   * of these ops apply). This assumes the dragged group is not already a
   * member of the target zone (the overwhelmingly common real gesture — a
   * drag of the tab row's empty space to a DIFFERENT zone's edge); a
   * same-zone whole-group reorder is a residual approximation, matching
   * `DockviewEngine`'s
   * documented fidelity limits (see `#toDropSite`'s target-group-outside-our-
   * zone-bookkeeping approximation). An existing-group target (`group` a
   * number already) instead reuses that same numeric index for every tab,
   * inserting each at a consecutive `tabIndex` starting from the
   * representative op's own resolved position (or the target group's current
   * tab count, when the drop was a "content" drop with no explicit index).
   * @param op The single representative `dock` op `classifyDrop` returned for
   * the dragged group's first tab.
   * @param tabs The dragged group's tab ids, in their original relative order.
   * @param event The will-drop event, for its `event.group` fallback tab count
   * on an existing-group "content" drop.
   * @param layout The tree the target zone's current group count is read from
   * (only consulted for a `group: "new"` op).
   * @returns One `dock` `LayoutOp` per entry in `tabs`.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from
   * // #handleGroupWillDrop
   * declare const op: Extract<LayoutOp, { op: "dock" }>;
   * declare const tabs: readonly string[];
   * declare const event: DockviewWillDropEvent;
   * declare const layout: ExpandedLayout;
   * this.#expandGroupDockOp(op, tabs, event, layout);
   * ```
   */
  #expandGroupDockOp(
    op: Extract<
      LayoutOp,
      {
        /** Selects the `dock` variant of `LayoutOp` for this type-level filter. */
        op: "dock";
      }
    >,
    tabs: readonly string[],
    event: DockviewWillDropEvent,
    layout: ExpandedLayout,
  ): LayoutOp[] {
    if (op.group === "new") {
      const newGroupIndex = layout.zones[op.zone].groups.length;
      return tabs.map((id, i) =>
        i === 0
          ? { op: "dock", id, zone: op.zone, group: "new" }
          : { op: "dock", id, zone: op.zone, group: newGroupIndex, tabIndex: i },
      );
    }
    const targetGroup = op.group;
    const baseIndex = op.tabIndex ?? event.group?.model.panels.length ?? 0;
    return tabs.map((id, i) => ({ op: "dock", id, zone: op.zone, group: targetGroup, tabIndex: baseIndex + i }));
  }

  /** Translator for `onWillDrop`'s `DropSite`, given an explicit subject
   * `id` (the dragged panel's own id for a single-tab drag, or a whole
   * dragged group's representative first tab for `#handleGroupWillDrop`).
   * `onDidDrop` is unwired (see the class doc comment), so `kind` is always
   * the real value dockview supplies on the will-drop event — no
   * approximation branch is needed here anymore.
   * @param event The will-drop event to translate.
   * @param id The drop's subject panel id, or `null`/`undefined` for a payload
   * this translation cannot classify.
   * @returns The translated `DropSite`, or `null` when `id` is absent.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from
   * // #handleWillDrop and #handleGroupWillDrop
   * declare const event: DockviewWillDropEvent;
   * this.#toDropSite(event, "chat");
   * ```
   */
  #toDropSite(event: DockviewWillDropEvent, id: string | null | undefined): DropSite | null {
    if (!id) return null;
    const targetGroupId = event.group?.id;
    const stageGroup = targetGroupId === STAGE_GROUP_ID;
    const kind = event.kind;

    if (kind === "edge" || !event.group) {
      return { kind: "edge", id, position: event.position, stageGroup };
    }

    const zoneInfo = targetGroupId ? this.#zoneOfGroup.get(targetGroupId) : undefined;
    if (!zoneInfo) {
      // A target group outside our own zone bookkeeping — approximated as a
      // fresh edge-zone dock (see class-level doc comment on translation
      // fidelity limits). An open pop-out window's group is NOT reached here:
      // `#handleWillDrop`/`#handleGroupWillDrop` intercept it upstream via
      // `#popoutWindowKeys` and classify it as a pop-out placement instead.
      return { kind: "edge", id, position: event.position, stageGroup };
    }

    const tabIndex =
      kind === "tab" && event.panel
        ? event.group?.model.panels.findIndex((p) => p.id === event.panel?.id)
        : undefined;

    return {
      kind: "group",
      id,
      position: event.position,
      stageGroup,
      zone: zoneInfo.zone,
      group: zoneInfo.index,
      ...(tabIndex !== undefined && tabIndex >= 0 ? { tabIndex } : {}),
    };
  }

  /** `EngineAdapter.apply`: reconciles dockview's live widget tree to match
   * `expanded` — walks every zone's groups/tabs (creating/moving dockview
   * groups and panels as needed, subscribing each new group's resize/drop
   * events), then every floating entry (creating or repositioning as needed,
   * wiring floating a11y for a newly-created one), then removes any dockview
   * panel/group the tree no longer names. Popped-out ids and their origin
   * groups are seeded into the "seen" sets first so this pass leaves a live
   * popout untouched (see the inline comments below for why). A no-op before
   * `init()` has run (`this.#api` still `null`).
   * @param expanded The docked-zone + floating layout to reconcile onto.
   * @param meta Per-panel icon/label/badge metadata, read by
   * `PanelTabRenderer`'s tabs and `#wireFloatingA11y`'s dialog label.
   * @example
   * ```ts
   * import { DockviewEngine, type ExpandedLayout } from "@shadowcat/module-panels";
   * import type { PanelMeta } from "@shadowcat/core";
   *
   * const engine = new DockviewEngine();
   * declare const expanded: ExpandedLayout;
   * declare const meta: ReadonlyMap<string, PanelMeta>;
   * engine.apply(expanded, meta);
   * ```
   */
  apply(expanded: ExpandedLayout, meta: ReadonlyMap<string, PanelMeta>): void {
    const api = this.#api;
    if (!api) return;
    this.#expanded = expanded;
    this.#meta = meta;
    this.#applying = true;
    try {
      // Panels of a live (non-dormant) popout window stay in dockview's model
      // (a same-heap popout group), so
      // seed them here — otherwise the orphan-removal loop below tears the live
      // popout panel out of its window. The zone/floating placement loops never
      // list a popped-out id, so `apply()` leaves the popout untouched (hands-
      // off). A menu dock/float on a popped-out panel drops the id from
      // its window's `panels` first, so it is NOT seeded and the placement
      // loops move it
      // back (removePanel of the popout's last panel disposes the window — the
      // resulting onDidRemovePopoutGroup is `#applying`-suppressed).
      const poppedOutIds = expanded.popouts.filter((w) => w.dormant !== true).flatMap((w) => w.panels);
      const seenPanelIds = new Set<string>([STAGE_ID, ...poppedOutIds]);
      const seenGroupIds = new Set<string>([STAGE_GROUP_ID]);
      // A popped-out panel's ORIGIN group stays alive-but-hidden in dockview's
      // model, but the `popOut` op has already stripped it from the persisted
      // tree — so the zone walk below never re-lists it. Seed it (mirroring
      // `seenPanelIds`'s popout-panel seed) so the orphan-group loop does not
      // destroy the group dockview's own window-close path hands the panel back
      // to. Untracked ids (e.g. a pop-out that never went through this engine)
      // simply contribute nothing.
      for (const id of poppedOutIds) {
        const originGroupId = this.#poppedOutOriginGroups.get(id);
        if (originGroupId) seenGroupIds.add(originGroupId);
      }
      this.#zoneOfGroup.clear();

      for (const zone of ZONE_IDS) {
        const zoneNode = expanded.zones[zone];
        let previousGroupIdInZone: string | null = null;
        /** The zone's live groups in stack order with the tree fraction each takes, and whether this pass created any. */
        const stacked: StackedGroup[] = [];
        let createdInZone = false;

        zoneNode.groups.forEach((groupNode, index) => {
          // Stage-relocation guard: a tree group whose tabs are entirely the
          // stage id (after filtering) has no real content to dock. Creating
          // it anyway would removePanel the LIVE stage panel out of its own
          // locked group to "move" it here; `#restoreStage` remounts it
          // synchronously, so the loop's own `addPanel("stage")` below would
          // then throw on a duplicate id and abort the whole `apply()`. Skip
          // the group entirely rather than let the tree relocate the stage.
          if (groupNode.tabs.every((t) => t === STAGE_ID)) return;

          const groupId = groupIdFor(zone, index, groupNode.tabs);
          seenGroupIds.add(groupId);
          this.#zoneOfGroup.set(groupId, { zone, index });

          let group = api.getGroup(groupId);
          // A group id is derived from its first tab, so a rebuilt arrangement (Reset layout, a
          // zone change) can reuse the id of a group that lives in another zone. Dockview cannot
          // move a group between zones, so the stale group is removed (its panels re-adopt
          // their slots in the loop below) and a fresh one is created in the right zone.
          if (group && this.#groupZone.get(groupId) !== undefined && this.#groupZone.get(groupId) !== zone) {
            this.#disposeZoneGroup(api, group);
            group = undefined;
          }
          if (!group) {
            // dockview holds a placeholder size until its own resize observer first fires, and
            // a group's initial px size is clamped into that placeholder. Laying it out to the
            // host's real size before a group is created lets a zone's first group open at its
            // px size. Only a creation does this: laying out on every reconcile resets a
            // dragged sash.
            const hostSize = this.#hostSize();
            if (hostSize) api.layout(hostSize.w, hostSize.h);
            const zonePx = hostSize
              ? clampZoneSize(zone, zoneNode.size, { width: hostSize.w, height: hostSize.h })
              : zoneNode.size;
            // A group created ahead of groups that already live in the zone (a late registration
            // ordered first) goes directly above the first such group, so the zone stays one
            // vertical stack; splitting off the stage instead would set it beside them.
            const laterLiveGroupId = zoneNode.groups
              .slice(index + 1)
              .map((later) => groupIdFor(zone, index, later.tabs))
              .find((id) => api.getGroup(id) !== undefined && this.#groupZone.get(id) === zone);
            group = previousGroupIdInZone
              ? api.addGroup({ id: groupId, referenceGroup: previousGroupIdInZone, direction: "below" })
              : laterLiveGroupId
                ? api.addGroup({ id: groupId, referenceGroup: laterLiveGroupId, direction: "above" })
                : api.addGroup({
                  id: groupId,
                  referenceGroup: STAGE_GROUP_ID,
                  direction: ZONE_EDGE_DIRECTION[zone],
                  // The zone's px size seeds the first group's extent along the split axis;
                  // without it dockview splits the stage and the dock evenly. Both fields
                  // carry it because `DockviewComponent._doAddGroup` picks one by the
                  // location's depth parity, which does not follow the edge, and reads only
                  // the split-axis one. Later groups stack inside this extent, so they carry
                  // no size. Re-verify against the vendored source on a dockview-core bump.
                  initialWidth: zonePx,
                  initialHeight: zonePx,
                });
            createdInZone = true;
            this.#groupZone.set(groupId, zone);
            this.#groupResizeSubs.set(
              groupId,
              group.api.onDidDimensionsChange(() => this.#handleGroupDimensionsChange(groupId)),
            );
            this.#groupWillDropSubs.set(
              groupId,
              group.model.onWillDrop((event) => this.#handleWillDrop(event)),
            );
          }
          previousGroupIdInZone = groupId;
          stacked.push({ group, fraction: groupNode.size });

          groupNode.tabs.forEach((tabId, tabIndex) => {
            // Same stage-relocation guard as above, per-tab: never let the tree
            // relocate the real stage panel into a zone group.
            if (tabId === STAGE_ID) return;
            seenPanelIds.add(tabId);
            // A panel whose pop-out gesture is IN FLIGHT (`#pendingPopouts`)
            // has already left its docked group in dockview's model while the
            // tree this `apply()` reconciles still lists it here — the
            // `popOut` op lands only after the driver's async open resolves
            // (e.g. the zone-shrinking `resizeZone` op the move triggers
            // reconciles the pre-popOut tree). Relocating the widget back
            // would yank the panel out of its new popout window — and throw
            // on the hidden origin group, which dockview's `addPanel` cannot
            // address as a `referenceGroup`. Skip it; the imminent op's own
            // `apply()` reconciles.
            if (this.#pendingPopouts.has(tabId)) return;
            const existing = api.getPanel(tabId);
            if (!existing) {
              api.addPanel({
                id: tabId,
                component: "sc-panel",
                position: { referenceGroup: groupId, direction: "within", index: tabIndex },
              });
            } else if (existing.group.id !== groupId) {
              // Cross-group move: remove + re-add under the same id. The
              // content renderer's `dispose` only detaches the adopted slot
              // (never destroys it), and the new renderer re-adopts the
              // SAME slot node — the mounted Svelte component instance
              // survives; only the dockview wrapper widget churns.
              api.removePanel(existing);
              api.addPanel({
                id: tabId,
                component: "sc-panel",
                position: { referenceGroup: groupId, direction: "within", index: tabIndex },
              });
            }
          });

          const activePanel = api.getPanel(groupNode.active);
          if (activePanel && group.model.activePanel?.id !== groupNode.active) {
            activePanel.api.setActive();
          }
        });
        if (createdInZone) this.#applyGroupFractions(zone, zoneNode.size, stacked);
      }

      // Read ONCE per reconcile (same host container for every floating panel this pass
      // touches) — the CURRENT viewport `clampFloatingRectToContainer` re-clamps every
      // persisted rect against below.
      const containerSize = this.#hostSize();
      for (const f of expanded.floating) {
        seenPanelIds.add(f.id);
        // Same in-flight pop-out gap as the zone loop above: the tree still
        // lists the panel floating while dockview has already moved it into
        // the popout window — reconciling would drag it back out.
        if (this.#pendingPopouts.has(f.id)) continue;
        // Re-clamped fresh on every reconcile (a resize, a rotation, a differently-sized
        // container than when this rect was saved) rather than persisted back into the
        // tree — a rect that already overlaps the container (including one legitimately
        // dragged partway off-screen) passes through unchanged.
        const rect = containerSize
          ? clampFloatingRectToContainer(f.rect, containerSize.w, containerSize.h)
          : f.rect;
        const existing = api.getPanel(f.id);
        // A panel already present but NOT in a floating group is transitioning
        // INTO floating (e.g. the menu's "Float" command on a docked tab) —
        // mirrors the zone loop's cross-group-move branch just above: remove
        // + re-add under the same id rather than leaving it stranded in its
        // old (now tree-orphaned) group. `location.type` is dockview's own
        // public discriminant for a group's placement (`'grid' | 'floating' |
        // 'popout' | 'edge'`), read off the panel's CURRENT group.
        if (!existing || existing.group.api.location.type !== "floating") {
          if (existing) {
            // Bracket the transient removal so `#handleDidRemovePanel` skips
            // `#teardownFloatingA11y` for it — see `#floatTransitionIds`'s
            // doc comment.
            this.#floatTransitionIds.add(f.id);
            try {
              api.removePanel(existing);
            } finally {
              this.#floatTransitionIds.delete(f.id);
            }
          }
          // dockview's root holds a placeholder size until its resize observer first
          // fires, and `Overlay` clamps a new window's box to that root at construction, which
          // would pin a saved rect to the origin. Sizing the root to the measured host first
          // makes the saved rect land where it was saved.
          if (containerSize) api.layout(containerSize.w, containerSize.h);
          api.addPanel({
            id: f.id,
            component: "sc-panel",
            floating: { x: rect.x, y: rect.y, width: rect.w, height: rect.h },
          });
          this.#wireFloatingA11y(f.id, meta.get(f.id));
          this.#layoutFloatingContent(f.id);
        } else {
          // Already floating: reconcile a tree-side rect change onto the live
          // widget (see `#reconcileFloating`). The same sub-pixel tolerance
          // `#handleFloatingLayoutChange` applies in the opposite direction
          // keeps an unchanged widget untouched.
          const entry = this.#floatingEntryFor(existing.group);
          const live = entry ? this.#floatingOverlayRect(entry) : null;
          if (
            entry &&
            live &&
            (Math.abs(live.x - rect.x) >= 1 ||
              Math.abs(live.y - rect.y) >= 1 ||
              Math.abs(live.w - rect.w) >= 1 ||
              Math.abs(live.h - rect.h) >= 1)
          ) {
            this.#reconcileFloating(entry, rect);
          }
        }
        // Snapshot the CLAMPED rect (what is actually rendered) as the baseline
        // `#handleFloatingLayoutChange` diffs against, whether this iteration
        // created/relocated the panel or left an already-floating one untouched — see that
        // method's doc comment for why this snapshot (not `#applying`) is what suppresses
        // self-caused churn from a `resizeFloating` op's own round trip back through `apply()`.
        // Using the unclamped `f.rect` here would desync the baseline from the live widget
        // whenever a clamp actually fired, manufacturing a spurious re-emit on the next
        // layout-change event.
        this.#lastFloatingRect.set(f.id, rect);
      }

      // Panels/groups no longer named by the tree are removed. Minimized
      // ids are never dockview panels at all — PanelHost relocates their
      // slot to its own staging container directly, independent of this
      // adapter (see the `EngineAdapter` doc comment).
      for (const panel of [...api.panels]) {
        if (!seenPanelIds.has(panel.id)) api.removePanel(panel);
      }
      for (const group of [...api.groups]) {
        if (group.id !== STAGE_GROUP_ID && !seenGroupIds.has(group.id) && group.model.panels.length === 0) {
          api.removeGroup(group);
          this.#groupResizeSubs.get(group.id)?.dispose();
          this.#groupResizeSubs.delete(group.id);
          this.#groupWillDropSubs.get(group.id)?.dispose();
          this.#groupWillDropSubs.delete(group.id);
          this.#lastGroupPx.delete(group.id);
          this.#groupZone.delete(group.id);
        }
      }
      for (const { view } of api.panels) {
        if (view.content instanceof AdoptingContentRenderer) view.content.reclaim();
      }
      this.#syncZoneSizes(api, expanded);
      this.#syncDrawerCollapse(api, expanded);
      this.#syncGroupShares(api, expanded);
      this.#markDrawerSash(api);
      this.#markStageSashes(api);
    } finally {
      this.#applying = false;
    }
    for (const listener of [...this.#collapseListeners]) listener();
  }

  /** Sizes a zone's stacked groups to the tree's fractions. Dockview splits a group added below another
   * evenly with it, and `resizeGroup` flows only from the live layout to the tree, so a fraction the tree
   * already holds (the short-screen main-group share, a saved layout) reaches the screen only through this
   * call. The stack's extent is the host height for a side zone and the zone's px size for the bottom
   * zone; the last group takes the remainder. Runs only when the pass created a group, so a dragged
   * sash is never reset.
   * @param zone The zone whose groups are sized.
   * @param zonePx The zone's tree px size.
   * @param stacked The zone's live groups in stack order with each one's tree fraction.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from apply()'s zone loop
   * declare const zoneGroups: Array<{ group: import("dockview-core").IDockviewGroupPanel; fraction: number }>;
   * this.#applyGroupFractions("right", 410, zoneGroups);
   * ```
   */
  #applyGroupFractions(zone: ZoneId, zonePx: number, stacked: StackedGroup[]): void {
    const host = this.#hostSize();
    if (!host || stacked.length < 2) return;
    const extent = zone === "bottom" ? clampZoneSize(zone, zonePx, { width: host.w, height: host.h }) : host.h;
    for (const { group, fraction } of stacked.slice(0, -1)) {
      group.api.setSize({ height: Math.round(extent * fraction) });
    }
  }

  /** Sizes a zone's stacked groups again when code changes the tree's fractions for the same number
   * of groups (a tool's share, a loaded layout). A fraction this engine reported is never pushed
   * back: stacked groups report one at a time, so a fraction from the middle of a divider drag or a
   * window resize is inexact, and pushing it would move the divider. A collapsed zone keeps its new
   * fractions until it expands. A pass that changes the number of groups is sized where the group is created.
   * @param api The dockview API.
   * @param expanded The tree this `apply()` reconciled.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from apply()
   * declare const api: import("dockview-core").DockviewApi;
   * declare const expanded: import("../layout/tree").ExpandedLayout;
   * this.#syncGroupShares(api, expanded);
   * ```
   */
  #syncGroupShares(api: DockviewApi, expanded: ExpandedLayout): void {
    for (const zone of ZONE_IDS) {
      const zoneNode = expanded.zones[zone];
      if (zoneNode.collapsed === true) continue;
      const shares = zoneNode.groups.map((group) => group.size);
      const previous = this.#lastTreeShares.get(zone);
      this.#lastTreeShares.set(zone, shares);
      if (previous?.length !== shares.length || previous.every((share, i) => share === shares[i])) continue;
      const stacked = [...this.#zoneOfGroup]
        .filter(([, info]) => info.zone === zone)
        .sort(([, a], [, b]) => a.index - b.index)
        .flatMap(([id]) => api.getGroup(id) ?? []);
      const extent = stacked.reduce((sum, group) => sum + group.api.height, 0);
      if (stacked.every((group, i) => Math.abs(group.api.height - extent * shares[i]) < 1)) continue;
      stacked.slice(0, -1).forEach((group, i) => group.api.setSize({ height: Math.round(extent * shares[i]) }));
    }
  }

  /** Renders the bottom zone collapsed to its tab strip or expanded to its tree `size`. A collapsed
   * zone's groups are sized to the tab-strip height, with a matching minimum and maximum height
   * that override dockview's own group minimum and keep a drag from reopening them; expanding restores that minimum, lifts the maximum and
   * sizes the zone to the tree's `size` (clamped to the host), which collapsing left untouched.
   * Re-applying a collapsed zone on every reconcile covers groups created while it is collapsed.
   * @param api The dockview API.
   * @param expanded The tree this `apply()` reconciled.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from apply()
   * declare const api: import("dockview-core").DockviewApi;
   * declare const expanded: import("../layout/tree").ExpandedLayout;
   * this.#syncDrawerCollapse(api, expanded);
   * ```
   */
  #syncDrawerCollapse(api: DockviewApi, expanded: ExpandedLayout): void {
    const zone: ZoneId = "bottom";
    const zoneNode = expanded.zones[zone];
    const groups = [...this.#zoneOfGroup]
      .filter(([, info]) => info.zone === zone)
      .flatMap(([id]) => api.getGroup(id) ?? []);
    const collapsed = zoneNode.collapsed === true;
    const wasCollapsed = this.#collapsedZones.has(zone);
    if (collapsed) {
      this.#collapsedZones.add(zone);
      for (const group of groups) {
        const strip = groupElement(group)?.querySelector<HTMLElement>(".dv-tabs-and-actions-container")?.offsetHeight ?? 0;
        group.api.setConstraints({ minimumHeight: strip, maximumHeight: strip });
        group.api.setSize({ height: strip });
      }
      return;
    }
    this.#collapsedZones.delete(zone);
    if (!wasCollapsed) return;
    for (const group of groups) {
      group.api.setConstraints({ minimumHeight: DOCKVIEW_GROUP_MIN_HEIGHT, maximumHeight: Infinity });
    }
    const host = this.#hostSize();
    const first = groups[0];
    if (!host || !first) return;
    const live = groups.reduce((sum, group) => sum + group.api.height, 0);
    const target = clampZoneSize(zone, zoneNode.size, { width: host.w, height: host.h });
    first.api.setSize({ height: first.api.height + target - live });
  }

  /** Tags the sash between the stage and the bottom zone's first group with `sc-drawer-sash` (and
   * clears the tag elsewhere) so the stylesheet can draw its grip and widen its hit area. Dockview
   * recreates sash elements when views are added or removed, so this runs after every `apply()`
   * and layout change. Sash `i` of a split sits between views `i` and `i + 1`; no tag is placed
   * when the two groups are not adjacent views of one split.
   * @param api The dockview API.
   * @example
   * ```
   * // private method; not part of the public API — invoked from apply() and the layout-change
   * // subscription
   * declare const api: import("dockview-core").DockviewApi;
   * this.#markDrawerSash(api);
   * ```
   */
  #markDrawerSash(api: DockviewApi): void {
    this.#host?.querySelectorAll(".sc-drawer-sash").forEach((el) => el.classList.remove("sc-drawer-sash"));
    const firstId = [...this.#zoneOfGroup].find(([, info]) => info.zone === "bottom" && info.index === 0)?.[0];
    const stageGroup = api.getGroup(STAGE_GROUP_ID);
    const bottomGroup = firstId ? api.getGroup(firstId) : undefined;
    const stageView = stageGroup ? groupElement(stageGroup)?.closest(".dv-view") : undefined;
    const bottomView = bottomGroup ? groupElement(bottomGroup)?.closest(".dv-view") : undefined;
    const views = stageView?.parentElement;
    if (!stageView || !bottomView || !views) return;
    const at = [...views.children].indexOf(stageView);
    if (views.children[at + 1] !== bottomView) return;
    const sashes = views.parentElement?.querySelectorAll(":scope > .dv-sash-container > .dv-sash");
    sashes?.[at]?.classList.add("sc-drawer-sash");
  }

  /** Tags every side-by-side sash that borders the stage with `data-sc-stage-side`: `"end"` when the
   * stage lies after the sash (the dock group, and its tab strip, lie before it) and `"start"` when
   * the stage lies before it. The stage group draws no tab strip, so the stylesheet widens a touch
   * hit area only toward that side; a widened area on the dock side would sit over the first tab and
   * the header buttons. The stage view and each ancestor view of it that sits in a horizontal split
   * contribute their two neighbouring sashes, up to the first ancestor split that stacks the stage's
   * subtree with another view (the bottom drawer): a sash outside that split spans the drawer's rows
   * too, so a widened area there would cover the drawer's first tab or header buttons, and it keeps
   * dockview's own area. Dockview recreates sash elements when views are added
   * or removed, so this runs after every `apply()` and layout change, like `#markDrawerSash`.
   * @param api The dockview API.
   * @example
   * ```
   * // private method; not part of the public API — invoked from apply() and the layout-change
   * // subscription
   * declare const api: import("dockview-core").DockviewApi;
   * this.#markStageSashes(api);
   * ```
   */
  #markStageSashes(api: DockviewApi): void {
    this.#host?.querySelectorAll("[data-sc-stage-side]").forEach((el) => el.removeAttribute("data-sc-stage-side"));
    const stageGroup = api.getGroup(STAGE_GROUP_ID);
    let view = stageGroup ? groupElement(stageGroup)?.closest(".dv-view") : null;
    while (view) {
      const split = view.parentElement?.parentElement;
      if (!split) return;
      if (split.classList.contains("dv-vertical") && (view.parentElement?.children.length ?? 0) > 1) return;
      if (split.classList.contains("dv-horizontal")) {
        const at = [...(view.parentElement?.children ?? [])].indexOf(view);
        const sashes = split.querySelectorAll(":scope > .dv-sash-container > .dv-sash");
        sashes[at - 1]?.setAttribute("data-sc-stage-side", "end");
        sashes[at]?.setAttribute("data-sc-stage-side", "start");
      }
      view = split.closest(".dv-view");
    }
  }

  /** Translates a managed group's live
   * `onDidDimensionsChange` into `resizeZone`/`resizeGroup` ops. Guarded by
   * `#applying` — dockview's own layout pass fires this event while `apply()`
   * itself is adding/removing groups, and that churn is our own reconciliation,
   * not a user drag (same reasoning as `#handleDidRemovePanel`).
   *
   * Every managed zone stacks its groups vertically (`apply()` always joins
   * a same-zone sibling with `direction: "below"`), so the STACKING axis is
   * always a group's HEIGHT regardless of zone id — `resizeGroup.size` is
   * therefore always `group.height / Σ(zone's groups' heights)`. The zone's
   * own FACING dimension differs by zone id: right/left zones are columns of
   * fixed WIDTH (the axis perpendicular to the stack), while the bottom
   * zone's facing dimension is its stacked groups' total HEIGHT (the axis
   * the stack grows along). Both read the group/zone dimensions live off
   * the engine — `#zoneOfGroup` only tracks which zone/index each group
   * belongs to, not stale size snapshots.
   * @param groupId The dockview group id whose dimensions just changed.
   * @example
   * ```
   * // private method; not part of the public API — invoked only by the
   * // per-group onDidDimensionsChange subscription apply() creates
   * this.#handleGroupDimensionsChange("sc-group:chat");
   * ```
   */
  #handleGroupDimensionsChange(groupId: string): void {
    if (this.#applying) return;
    const api = this.#api;
    if (!api) return;
    const zoneInfo = this.#zoneOfGroup.get(groupId);
    if (!zoneInfo) return; // subscription outlived this group's zone membership; removal disposes it, but a same-tick race is defended here too
    if (this.#collapsedZones.has(zoneInfo.zone)) return;
    const group = api.getGroup(groupId);
    if (!group) return;

    let sumHeights = 0;
    for (const [gid, info] of this.#zoneOfGroup) {
      if (info.zone !== zoneInfo.zone) continue;
      const sibling = api.getGroup(gid);
      if (sibling) sumHeights += sibling.api.height;
    }
    if (sumHeights <= 0) return; // no real dimensions yet (e.g. pre-layout) — nothing sane to emit

    const zonePx = zoneInfo.zone === "bottom" ? sumHeights : group.api.width;
    const lastZonePx = this.#lastZonePx.get(zoneInfo.zone);
    if (lastZonePx === undefined || Math.abs(lastZonePx - zonePx) >= 1) {
      this.#lastZonePx.set(zoneInfo.zone, zonePx);
      for (const cb of this.#opListeners) cb({ op: "resizeZone", zone: zoneInfo.zone, size: zonePx });
    }

    const lastGroupPx = this.#lastGroupPx.get(groupId);
    if (lastGroupPx === undefined || Math.abs(lastGroupPx - group.api.height) >= 1) {
      this.#lastGroupPx.set(groupId, group.api.height);
      const fraction = Math.min(1, Math.max(Number.EPSILON, group.api.height / sumHeights));
      const shares = this.#lastTreeShares.get(zoneInfo.zone);
      if (shares) shares[zoneInfo.index] = fraction;
      for (const cb of this.#opListeners) {
        cb({ op: "resizeGroup", zone: zoneInfo.zone, group: zoneInfo.index, size: fraction });
      }
    }
  }

  /** The live `DockviewComponent` behind `#api` (its `component` field is not
   * on the public `DockviewApi` typings), or `null` pre-`init`/post-`destroy`.
   * The one sanctioned site for this cast — same vendored-source coupling as
   * `DockviewComponentAccess`; re-verify on any dockview-core version bump.
   * @returns The component access slice, or `null`.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from
   * // #floatingEntryFor and #floatingOverlayRect
   * this.#componentAccess();
   * ```
   */
  #componentAccess(): DockviewComponentAccess | null {
    const api = this.#api as unknown as {
      /** The component instance; absent while the api is disposed. */
      component?: DockviewComponentAccess;
    } | null;
    return api?.component ?? null;
  }

  /** Lays out a just-created floating window's content at its real box before the first paint.
   * dockview sizes the window's nested gridview from a resize observer, which fires after paint, so
   * the content would otherwise paint once at the gridview's 100px placeholder width and then jump to
   * the window's width (a layout shift). The measured box is the one the observer reports, so its
   * later callback is a no-op.
   * @param id The id of the panel whose floating window was just created.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from apply()'s floating loop
   * this.#layoutFloatingContent("chat");
   * ```
   */
  #layoutFloatingContent(id: string): void {
    const group = this.#api?.getPanel(id)?.group;
    const entry = group ? this.#floatingEntryFor(group) : null;
    if (!entry) return;
    const box = entry.gridview.element.getBoundingClientRect();
    entry.gridview.layout(Math.round(box.width), Math.round(box.height));
  }

  /** Finds the live floating-window entry (`DockviewComponent.floatingGroups`)
   * hosting `group`, by membership — `FloatingGroupService.findByGroup`'s own
   * rule: the anchor group itself, or any group whose element sits inside the
   * window's nested gridview (a floating window can host several groups).
   * `null` when the group is not floating (or no api/component exists yet).
   * @param group The dockview group to locate a floating window for.
   * @returns The hosting `FloatingWindowEntry`, or `null`.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from
   * // apply()'s floating loop and #handleFloatingLayoutChange
   * declare const group: IDockviewGroupPanel;
   * this.#floatingEntryFor(group);
   * ```
   */
  #floatingEntryFor(group: IDockviewGroupPanel): FloatingWindowEntry | null {
    const component = this.#componentAccess();
    if (!component) return null;
    // `element` exists on the concrete group class but not on its public
    // interface — read it structurally (same vendored-source coupling as
    // `FloatingWindowEntry`; re-verify on a dockview-core version bump).
    const groupEl = (
      group as {
        /** The group's DOM element (concrete class only). */
        readonly element?: HTMLElement;
      }
    ).element;
    return (
      component.floatingGroups.find(
        (e) => e.group === group || (groupEl !== undefined && e.overlay.element.contains(groupEl)),
      ) ?? null
    );
  }

  /** Reads a floating window's live OUTER box (overlay frame: tab row
   * plus content), relative to the panel host — the same coordinate
   * space `addPanel`'s `floating` option places a new floating window in, so
   * creation, this read, and `#reconcileFloating`'s write all speak one rect
   * language. (The group-level `boundingBox` is deliberately NOT used: it
   * measures the group's content element BELOW the tab row, so a rect
   * round-tripped through it would drift by the tab row's height on every
   * gesture→persist→recreate cycle; `Overlay.headerHeight` is 0 with the `tabbar` drag handle.) Reads `#host` (the caller-supplied
   * container) rather than `component.element` (dockview's OWN internally-created root) for
   * its origin, for the SAME reason `#hostSize` does — see that method's own doc:
   * dockview's root is assigned a placeholder size/position at construction and only corrected
   * once its internal `ResizeObserver` first fires, so a read taken against it before that can
   * be wrong even though `#host` is already laid out correctly.
   * @param entry The floating window to measure.
   * @returns The window's live `Rect`, or `null` when there is no host.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from
   * // apply()'s floating loop and #handleFloatingLayoutChange
   * declare const entry: FloatingWindowEntry;
   * this.#floatingOverlayRect(entry);
   * ```
   */
  #floatingOverlayRect(entry: FloatingWindowEntry): Rect | null {
    if (!this.#host) return null;
    const root = this.#host.getBoundingClientRect();
    const box = entry.overlay.element.getBoundingClientRect();
    return {
      x: Math.round(box.left - root.left),
      y: Math.round(box.top - root.top),
      w: Math.round(box.width),
      h: Math.round(box.height),
    };
  }

  /** Removes a zone group the tree now places in another zone, so `apply()` recreates it there.
   * Its panels leave with it; the zone loop re-adds them to the new group, and each panel's
   * content slot is re-adopted rather than rebuilt.
   * @param api The dockview API.
   * @param group The stale group.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from apply()
   * declare const api: import("dockview-core").DockviewApi;
   * declare const group: import("dockview-core").IDockviewGroupPanel;
   * this.#disposeZoneGroup(api, group);
   * ```
   */
  #disposeZoneGroup(api: DockviewApi, group: IDockviewGroupPanel): void {
    api.removeGroup(group);
    this.#groupResizeSubs.get(group.id)?.dispose();
    this.#groupResizeSubs.delete(group.id);
    this.#groupWillDropSubs.get(group.id)?.dispose();
    this.#groupWillDropSubs.delete(group.id);
    this.#lastGroupPx.delete(group.id);
    this.#groupZone.delete(group.id);
  }

  /** Pushes a tree-side zone size change onto the zone's live first group. A group is sized only
   * when created, and a group's id is reused when the tree is rebuilt, so a size the tree changed
   * since the last pass (Reset layout, a restored arrangement) would otherwise never reach a
   * group that already exists. A size equal to the last pushed one is skipped, and so is one
   * the live group already has: a sash drag changes the live size first and the tree follows, so
   * the user's dragged size is never clamped or pushed back. Only a size arriving from a default
   * or persisted tree is clamped to the host.
   * @param api The dockview API.
   * @param expanded The tree this `apply()` reconciled.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from apply()
   * declare const api: import("dockview-core").DockviewApi;
   * declare const expanded: import("../layout/tree").ExpandedLayout;
   * this.#syncZoneSizes(api, expanded);
   * ```
   */
  #syncZoneSizes(api: DockviewApi, expanded: ExpandedLayout): void {
    const host = this.#hostSize();
    for (const zone of ZONE_IDS) {
      const zoneNode = expanded.zones[zone];
      const firstId = [...this.#zoneOfGroup].find(([, info]) => info.zone === zone && info.index === 0)?.[0];
      const previous = this.#lastTreeZoneSize.get(zone);
      this.#lastTreeZoneSize.set(zone, zoneNode.size);
      if (zoneNode.collapsed === true) continue;
      if (previous === undefined || previous === zoneNode.size || !firstId || !host) continue;
      const group = api.getGroup(firstId);
      if (!group) continue;
      const live =
        zone === "bottom"
          ? [...this.#zoneOfGroup]
              .filter(([, info]) => info.zone === zone)
              .reduce((sum, [id]) => sum + (api.getGroup(id)?.api.height ?? 0), 0)
          : group.api.width;
      // A live size equal to the tree's is the user's own drag (the tree followed it) or an
      // already-applied size: never clamp or push it, or a drag past the clamp would snap back.
      if (Math.abs(live - zoneNode.size) < 1) continue;
      const target = clampZoneSize(zone, zoneNode.size, { width: host.w, height: host.h });
      if (zone === "bottom") {
        if (Math.abs(live - target) >= 1) group.api.setSize({ height: group.api.height + target - live });
      } else if (Math.abs(live - target) >= 1) {
        group.api.setSize({ width: target });
      }
    }
  }

  /** The panel host's current content box, in the same coordinate space `#floatingOverlayRect`/
   * `addPanel`'s `floating` option use — the CURRENT viewport `apply()`'s floating loop
   * re-clamps every persisted floating rect against. Reads `#host` (the container element
   * `init` was given, sized by the app's own page CSS from first paint) rather than
   * `component.element` (dockview's OWN internally-created root): dockview assigns that root
   * element a fixed placeholder size on construction and only corrects it once its internal
   * `ResizeObserver` first fires — asynchronously, on a later frame. `apply()`'s floating loop
   * can run against that placeholder for many reconciles in a row right after a fresh page
   * load/reload (observed as a container read of exactly 100x100, dockview-core's own
   * placeholder, persisting across dozens of calls before the observer corrects it) — reading
   * `#host` instead sidesteps that race entirely, since the host is a real page-layout element
   * with no placeholder-then-correct lifecycle of its own.
   * INVARIANT: the SOLE degenerate-bounds guard for the clamp this feeds: `null` covers both
   * "no host" (pre-`init`/post-`destroy`) and an unmeasurable (zero-area) read, mirroring
   * `clampScreenRectToAvailable`'s own degenerate-bounds fallback — `clampFloatingRectToContainer`
   * itself carries no such check, so this is the one place that decides "unmeasurable".
   * It also sizes dockview before a zone's first group is created and clamps the zone's px size
   * (`clampZoneSize`), so a `null` read leaves that group at dockview's even split.
   * Callers: `apply()`'s group creation, its floating re-clamp loop and `#syncZoneSizes`. Group
   * creation and the creation of a floating window both also call `api.layout` with this size, so
   * dockview's root is measured before it places the new group or window.
   * @returns The current width/height (always positive), or `null` when there is no host or
   * its measured size is zero-area.
   * @example
   * ```
   * // private method; not part of the public API — invoked from apply() (group creation, floating loop) and #syncZoneSizes
   * this.#hostSize();
   * ```
   */
  #hostSize(): FloatingContainerSize | null {
    if (!this.#host) return null;
    const root = this.#host.getBoundingClientRect();
    if (root.width <= 0 || root.height <= 0) return null;
    return { w: root.width, h: root.height };
  }

  /** Pushes the tree's rect onto an already-floating window's widget — the
   * tree→widget half of floating-rect sync, for rect changes that did not
   * originate from a widget gesture (a keyboard move/resize op's round trip,
   * an arrangement restore, a layout reset). The write target is the overlay's
   * OUTER box via `DockviewFloatingGroupPanel.position` — NOT
   * `group.api.setSize`, whose size request is CONTENT-sized:
   * `FloatingGroupService.add`'s `onDidChange` wiring inflates it by
   * `Overlay.headerHeight` (0 with the `tabbar` drag handle) before applying it to the overlay, so
   * the two routes agree only while that header is 0. A programmatic write fires
   * the overlay's `onDidChange` but never `onDidChangeEnd`, so no
   * `onDidLayoutChange` follows and nothing echoes back through
   * `#handleFloatingLayoutChange`; `apply()`'s caller-side `#lastFloatingRect`
   * snapshot covers the rest. Vendored-source coupling: re-verify
   * `Overlay.setBounds`/`DockviewFloatingGroupPanel.position` on any
   * dockview-core version bump.
   * @param entry The floating window to reconcile.
   * @param rect The tree's rect to write onto the widget.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from
   * // apply()'s floating loop
   * declare const entry: FloatingWindowEntry;
   * this.#reconcileFloating(entry, { x: 10, y: 10, w: 200, h: 150 });
   * ```
   */
  #reconcileFloating(entry: FloatingWindowEntry, rect: Rect): void {
    entry.position({ left: rect.x, top: rect.y, width: rect.w, height: rect.h });
  }

  /** Translates a live re-drag or re-resize of an ALREADY-floating panel
   * into a `resizeFloating` op, mirroring `#handleGroupDimensionsChange`'s role
   * for docked zones. Bound to `DockviewApi.onDidLayoutChange` rather than a
   * per-panel `onDidDimensionsChange` subscription, for two reasons found by
   * tracing the vendored source (`Overlay`, `FloatingGroupService.add`):
   * a floating group's `onDidDimensionsChange` only ever carries width/height
   * (`PanelApiImpl`'s `_onDidDimensionChange`), so a pure re-POSITION drag with
   * no size change never fires it at all; `onDidLayoutChange` is what
   * `Overlay#onDidChangeEnd` (fired once per completed drag OR resize gesture,
   * not per pointermove) actually feeds, via `FloatingGroupService.add`'s
   * `overlay.onDidChangeEnd(() => host.fireLayoutChange())`.
   *
   * Deliberately NOT gated by `#applying`, unlike every other handler in this
   * class: `DockviewApi.onDidLayoutChange` is dockview's own `AsapEvent`,
   * which defers every listener to the NEXT microtask via
   * `queueMicrotask` — by the time this fires, `apply()`'s synchronous
   * `finally { this.#applying = false }` has already run, so `#applying` would
   * always read `false` here regardless of cause and provide no real
   * protection (a false sense of one is worse than none). Self-caused churn is
   * instead suppressed by diffing against `#lastFloatingRect`, which `apply()`'s
   * floating loop snapshots to the TREE's own rect on every reconcile: a
   * `resizeFloating` op's round trip back through the reducer and into a later
   * `apply()` call re-snapshots the identical rect, so this handler's diff
   * against that same value reads as unchanged and emits nothing, with no
   * dependency on `apply()`'s synchronous window at all.
   * @example
   * ```
   * // private method; not part of the public API — invoked only by
   * // dockview-core's own onDidLayoutChange event
   * this.#handleFloatingLayoutChange();
   * ```
   */
  #handleFloatingLayoutChange(): void {
    const api = this.#api;
    const expanded = this.#expanded;
    if (!api || !expanded) return;
    for (const f of expanded.floating) {
      const panel = api.getPanel(f.id);
      if (!panel || panel.group.api.location.type !== "floating") continue;
      // Read the window's OUTER overlay box (see `#floatingOverlayRect`), so a
      // persisted rect round-trips byte-identically through create → gesture →
      // persist → recreate instead of drifting by any header height each
      // cycle.
      const entry = this.#floatingEntryFor(panel.group);
      const rect = entry ? this.#floatingOverlayRect(entry) : null;
      if (!rect) continue;
      const last = this.#lastFloatingRect.get(f.id);
      if (
        last &&
        Math.abs(last.x - rect.x) < 1 &&
        Math.abs(last.y - rect.y) < 1 &&
        Math.abs(last.w - rect.w) < 1 &&
        Math.abs(last.h - rect.h) < 1
      ) {
        continue;
      }
      this.#lastFloatingRect.set(f.id, rect);
      // A gesture that kept the size the window was already shown at is a pure move.
      const moveOnly = last !== undefined && Math.abs(last.w - rect.w) < 1 && Math.abs(last.h - rect.h) < 1;
      for (const cb of this.#opListeners) cb(moveOnly ? { op: "resizeFloating", id: f.id, rect, moveOnly } : { op: "resizeFloating", id: f.id, rect });
    }
  }

  /** `EngineAdapter.onOp`: subscribes to every `LayoutOp` this engine emits.
   * Sources, all funneled through this same `#opListeners` channel: a
   * drag gesture (`#handleWillDrop`/`#handleGroupWillDrop`); a
   * drag into an open pop-out window (`#handlePopoutWillDrop`, a
   * `popOutInto` op); a menu command
   * (`#handleMenuCommand`, including `#requestPopOut`'s async continuation);
   * a resize (`#handleGroupDimensionsChange`/`#handleFloatingLayoutChange`);
   * a popout window closing (`#handleRemovePopoutGroup`); a panel removal
   * (`#handleDidRemovePanel`, a `close` op); a floating dialog's own
   * keydown handlers (wired in `#wireFloatingA11y` —
   * `#handleFloatingKeydown`'s move/resize `resizeFloating` ops); a restore
   * gesture (`restorePopouts`'s `popOut`/`popOutInto` ops, via the same
   * `#popOutPanel` core the menu uses); a popout window's move/resize
   * (`#handlePopoutGeometryChange`, an `updatePopoutGeometry` op);
   * and a user-driven tab activation (`#handleActivePanelChange`, an
   * `activeTab` op).
   * @param cb Called once per emitted op.
   * @returns An unsubscribe function.
   * @example
   * ```ts
   * import { DockviewEngine, type LayoutOp } from "@shadowcat/module-panels";
   *
   * const engine = new DockviewEngine();
   * const unsubscribe = engine.onOp((op: LayoutOp) => console.log(op));
   * unsubscribe();
   * ```
   */
  onOp(cb: (op: LayoutOp) => void): () => void {
    this.#opListeners.add(cb);
    return () => this.#opListeners.delete(cb);
  }

  /** `EngineAdapter.onNotice`: subscribes to this engine's user-facing notice
   * keys — today, only `"panels.popoutBlocked"`, emitted from `#requestPopOut`
   * when a pop-out request is blocked or fails.
   * @param cb Called once per emitted notice key.
   * @returns An unsubscribe function.
   * @example
   * ```ts
   * import { DockviewEngine } from "@shadowcat/module-panels";
   *
   * const engine = new DockviewEngine();
   * const unsubscribe = engine.onNotice((key: string) => console.log(key));
   * unsubscribe();
   * ```
   */
  onNotice(cb: (key: string) => void): () => void {
    this.#noticeListeners.add(cb);
    return () => this.#noticeListeners.delete(cb);
  }

  /** Notifies every `onNotice` subscriber with `key`.
   * @param key The notice's stable i18n key.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from
   * // #requestPopOut's blocked/failed branches
   * this.#emitNotice("panels.popoutBlocked");
   * ```
   */
  #emitNotice(key: string): void {
    for (const cb of this.#noticeListeners) cb(key);
  }

  /** `EngineAdapter.focus`: brings `id`'s dockview group/window to the
   * foreground via `setActive()`. No-ops for the stage id (defense-in-depth
   * — the stage is never a normal focus subject) or an id with no live panel.
   * @param id The panel id to focus.
   * @example
   * ```ts
   * import { DockviewEngine } from "@shadowcat/module-panels";
   *
   * const engine = new DockviewEngine();
   * engine.focus("chat");
   * ```
   */
  focus(id: string): void {
    if (id === STAGE_ID) return; // defense-in-depth: never a normal focus subject
    this.#api?.getPanel(id)?.api.setActive();
  }

  /** `EngineAdapter.destroy`: disposes every subscription this engine created
   * (component-level, per-group resize/drop, per-popout-group `#popoutGroupSubs`
   * bundle, per-floating-panel listeners), unregisters every popout window's theme
   * registration (`#popoutDocumentUnsubs`), clears every internal tracking map, and
   * disposes the underlying
   * `DockviewApi` itself. Slot elements are NOT destroyed — ownership returns
   * to `PanelHost`'s staging container, per the `EngineAdapter` contract.
   * @example
   * ```ts
   * import { DockviewEngine } from "@shadowcat/module-panels";
   *
   * const engine = new DockviewEngine();
   * engine.destroy();
   * ```
   */
  destroy(): void {
    for (const fit of this.#tabFits.values()) fit.dispose();
    this.#tabFits.clear();
    for (const d of this.#disposables) d.dispose();
    this.#disposables = [];
    for (const d of this.#groupResizeSubs.values()) d.dispose();
    this.#groupResizeSubs.clear();
    for (const d of this.#groupWillDropSubs.values()) d.dispose();
    this.#groupWillDropSubs.clear();
    for (const subs of this.#popoutGroupSubs.values()) {
      for (const d of subs) d.dispose();
    }
    this.#popoutGroupSubs.clear();
    for (const unregister of this.#popoutDocumentUnsubs.values()) unregister();
    this.#popoutDocumentUnsubs.clear();
    for (const dispose of this.#floatingA11ySubs.values()) dispose();
    this.#floatingA11ySubs.clear();
    this.#floatInvokers.clear();
    this.#lastZonePx.clear();
    this.#collapsedZones.clear();
    this.#collapseListeners.clear();
    this.#lastGroupPx.clear();
    this.#lastFloatingRect.clear();
    this.#poppedOutGroupPanels.clear();
    this.#popoutWindowKeys.clear();
    this.#pendingPopouts.clear();
    this.#poppedOutOriginGroups.clear();
    this.#noticeListeners.clear();
    this.#api?.dispose();
    this.#api = null;
    this.#host = null;
    this.#expanded = null;
    this.#zoneOfGroup.clear();
    this.#opListeners.clear();
  }
}

// TODO: `#toDropSite`'s target-group-outside-our-zone-bookkeeping fallback is
// a best-effort approximation (falls back to an edge-zone dock). The
// intercept-and-redispatch translation mechanism itself (preventDefault +
// emit + reconcile through `apply()`) is exercised directly by unit tests, not
// approximated — the residual manual-QA item narrows to drop-position
// classification fidelity for real pointer geometry (edge vs center vs
// tab-strip index resolution against an actual drag gesture, which jsdom
// cannot simulate) before shipping.
// TODO: `#expandGroupDockOp`'s "new group" index computation assumes the
// dragged group is not already a member of the target zone — a same-zone
// whole-group reorder is a residual approximation (see that method's doc
// comment), same class of limitation as the target-group-outside-our-zone
// fallback above.
