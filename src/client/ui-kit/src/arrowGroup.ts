/** Options for {@link createArrowGroup}. */
export interface ArrowGroupOptions {
  /** Returns the group's current items in DOM order; read fresh on every key press. */
  getItems: () => HTMLElement[];
  /** Which arrow keys move focus: left/right, up/down, or all four. */
  orientation: "horizontal" | "vertical" | "both";
  /** Whether moving past either end wraps to the other; defaults to `true`. */
  wrap?: boolean;
  /** Called with the new item index after a key press moves focus. */
  onMove?: (index: number) => void;
  /** Whether an `aria-disabled="true"` item stays reachable by arrow keys; defaults to never. A natively
   * disabled or hidden item is always skipped. WAI-ARIA Authoring Practices (Toolbar pattern) let
   * disabled items stay focusable so keyboard users can discover them; use this only for items that
   * explain themselves on activation (the `disabledReason` action). */
  focusableWhenDisabled?: (el: HTMLElement) => boolean;
}

/** One roving group: a single Tab stop with arrow-key movement inside it. */
export interface ArrowGroup {
  /** Starts managing `container`: sets the tab stops and listens for keys and focus inside it.
   * @param container - The element that holds (or is an ancestor of) the items.
   * @returns A disposer that removes the listeners.
   */
  attach(container: HTMLElement): () => void;
  /** Makes the item at `index` the group's only Tab stop without moving focus.
   * @param index - Index into the current items; out-of-range values are ignored.
   */
  setActive(index: number): void;
}

/**
 * Whether an item is skipped by arrow navigation.
 * @param el - The item.
 * @param focusableWhenDisabled - Optional predicate naming `aria-disabled` items that stay reachable.
 * @returns `true` for a disabled form control, a `hidden` item, or an `aria-disabled="true"` item the predicate does not keep reachable.
 * @example
 * isDisabledItem(document.createElement("button")); // false
 */
function isDisabledItem(el: HTMLElement, focusableWhenDisabled?: (el: HTMLElement) => boolean): boolean {
  if (el.hidden || (el as HTMLButtonElement).disabled === true) return true;
  return el.getAttribute("aria-disabled") === "true" && focusableWhenDisabled?.(el) !== true;
}

/**
 * Build a roving-tabindex group (WAI-ARIA APG "roving tabindex"): exactly one item has
 * `tabindex="0"`, the rest `-1`, and arrow keys along `orientation` move focus and the tab stop.
 * Home and End jump to the first and last enabled item. Menus keep `createMenuKeyboard`.
 * Keys pressed with Alt, Ctrl or Meta are left alone (they belong to browser and host shortcuts).
 * `attach` also watches the container for added or removed items and for items becoming
 * enabled or disabled, so the group keeps exactly one Tab stop while its content changes.
 * @param opts - The item source, orientation, wrap flag and move callback.
 * @returns The group's `attach` and `setActive` handle.
 * @example
 * const group = createArrowGroup({ getItems: () => [...bar.querySelectorAll("button")] as HTMLElement[], orientation: "horizontal" });
 * const detach = group.attach(bar);
 */
export function createArrowGroup(opts: ArrowGroupOptions): ArrowGroup {
  const wrap = opts.wrap ?? true;
  /**
   * Whether arrow navigation skips `el`, honouring `focusableWhenDisabled`.
   * @param el - The item.
   * @returns `true` when the item is skipped.
   * @example
   * skipped(document.createElement("button")); // false
   */
  const skipped = (el: HTMLElement): boolean => isDisabledItem(el, opts.focusableWhenDisabled);

  /**
   * Gives `active` the only `tabindex="0"`.
   * @param items - The current items.
   * @param active - The item that becomes the Tab stop.
   * @example
   * applyStops([a, b], b);
   */
  function applyStops(items: HTMLElement[], active: HTMLElement | undefined): void {
    for (const item of items) item.setAttribute("tabindex", item === active ? "0" : "-1");
  }

  /**
   * Picks the first enabled item, or the first item when all are disabled.
   * @param items - The current items.
   * @returns The default Tab stop, if any item exists.
   * @example
   * defaultStop([a, b]);
   */
  function defaultStop(items: HTMLElement[]): HTMLElement | undefined {
    return items.find((el) => !skipped(el)) ?? items[0];
  }

  /**
   * Finds the enabled item reached by stepping from `from` in `step` direction.
   * @param items - The current items.
   * @param from - The index to step away from.
   * @param step - `1` for forward, `-1` for backward.
   * @returns The target index, or `-1` when there is none.
   * @example
   * stepFrom([a, b, c], 0, 1);
   */
  function stepFrom(items: HTMLElement[], from: number, step: 1 | -1): number {
    const n = items.length;
    let i = from;
    for (let count = 0; count < n; count += 1) {
      i += step;
      if (i < 0 || i >= n) {
        if (!wrap) return -1;
        i = (i + n) % n;
      }
      if (!skipped(items[i]!)) return i;
    }
    return -1;
  }

  /**
   * Moves focus and the tab stop to `index`.
   * @param items - The current items.
   * @param index - The target index.
   * @example
   * moveTo([a, b], 1);
   */
  function moveTo(items: HTMLElement[], index: number): void {
    const target = items[index];
    if (target === undefined) return;
    applyStops(items, target);
    target.focus();
    opts.onMove?.(index);
  }

  /**
   * Handles one key press inside the group.
   * @param event - The native keydown event.
   * @example
   * onKeydown(new KeyboardEvent("keydown", { key: "End" }));
   */
  function onKeydown(event: KeyboardEvent): void {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const items = opts.getItems();
    const from = items.findIndex((el) => el === event.target || el.contains(event.target as Node));
    if (from < 0) return;
    const horizontal = opts.orientation !== "vertical";
    const vertical = opts.orientation !== "horizontal";
    // A native select uses Home and End to pick its first and last option.
    if ((event.key === "Home" || event.key === "End") && event.target instanceof HTMLSelectElement) return;
    let target = -1;
    switch (event.key) {
      case "ArrowRight":
        if (!horizontal) return;
        target = stepFrom(items, from, 1);
        break;
      case "ArrowLeft":
        if (!horizontal) return;
        target = stepFrom(items, from, -1);
        break;
      case "ArrowDown":
        if (!vertical) return;
        target = stepFrom(items, from, 1);
        break;
      case "ArrowUp":
        if (!vertical) return;
        target = stepFrom(items, from, -1);
        break;
      case "Home":
        target = items.findIndex((el) => !skipped(el));
        break;
      case "End":
        for (let i = items.length - 1; i >= 0 && target < 0; i -= 1) if (!skipped(items[i]!)) target = i;
        break;
      default:
        return;
    }
    event.preventDefault();
    if (target >= 0) moveTo(items, target);
  }

  /**
   * Keeps the Tab stop on whichever item received focus (a click or a programmatic focus).
   * @param event - The native focusin event.
   * @example
   * onFocusin(new FocusEvent("focusin"));
   */
  function onFocusin(event: FocusEvent): void {
    const items = opts.getItems();
    const hit = items.find((el) => el === event.target || el.contains(event.target as Node));
    if (hit !== undefined) applyStops(items, hit);
  }

  /**
   * Re-applies the Tab stop after the items changed, keeping the current stop when it is still an
   * enabled item and otherwise falling back to the default stop.
   * @example
   * reapplyStops();
   */
  function reapplyStops(): void {
    const items = opts.getItems();
    const current = items.find((el) => el.getAttribute("tabindex") === "0" && !skipped(el));
    applyStops(items, current ?? defaultStop(items));
  }

  return {
    attach(container: HTMLElement): () => void {
      applyStops(opts.getItems(), defaultStop(opts.getItems()));
      container.addEventListener("keydown", onKeydown);
      container.addEventListener("focusin", onFocusin);
      // Only childList and the disabled and hidden attributes are observed; applyStops writes `tabindex`,
      // which must not re-trigger this observer.
      const observer = new MutationObserver(reapplyStops);
      observer.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled", "aria-disabled", "hidden"] });
      return () => {
        observer.disconnect();
        container.removeEventListener("keydown", onKeydown);
        container.removeEventListener("focusin", onFocusin);
      };
    },
    setActive(index: number): void {
      const items = opts.getItems();
      if (items[index] !== undefined) applyStops(items, items[index]);
    },
  };
}
