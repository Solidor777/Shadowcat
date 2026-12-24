/** Default touch hold time before a context menu opens. Deliberately longer than the drag
 * controller's touch arm time, so a touch that begins as a drag-arm never also reads as a
 * context-menu hold. */
export const DEFAULT_CONTEXT_MENU_LONG_PRESS_MS = 500;

/** Pointer travel, in CSS pixels, past which a held touch counts as a scroll or drag rather than
 * a hold. */
export const CONTEXT_MENU_SLOP_PX = 10;

/** One entry of a context menu. */
export interface ContextMenuItem {
  /** Stable id, unique within one menu. */
  id: string;
  /** i18n key of the visible label, resolved by `ContextMenu` at render. */
  labelKey: string;
  /** Runs when the item is chosen; the menu closes first. */
  action: () => void;
  /** Renders the item inert when `true`. */
  disabled?: boolean;
  /** A name in the ui-kit `ICONS` set, drawn before the label. */
  icon?: string;
  /** The translated line explaining why the item is `disabled`. When set on a disabled item, the item
   * stays focusable with `aria-disabled`, carries the line as its `title` (hover), and shows it in a
   * bubble on a tap or Enter; choosing it neither closes the menu nor runs the action. Ignored while
   * the item is enabled. */
  reason?: string;
  /** Draws the item in the danger text colour, for a destructive action. */
  danger?: boolean;
  /** Makes the item a toggle: `true` draws a check mark before the label, `false` leaves its
   * space empty. Absent for an ordinary action item. */
  checked?: boolean;
  /** Draws a divider line above the item, grouping it with the items after it. The divider is a
   * `role="separator"` element, not a menu item, so arrow-key navigation skips it; the first item of a
   * menu never draws one. */
  separatorBefore?: boolean;
}

/** Where and with what a context menu opens. */
export interface ContextMenuRequest {
  /** Viewport x of the opening gesture (`clientX`). */
  x: number;
  /** Viewport y of the opening gesture (`clientY`). */
  y: number;
  /** The items, read when the gesture fired. */
  items: ContextMenuItem[];
}

/** Options for {@link createContextMenuTrigger}. */
export interface ContextMenuTriggerOptions {
  /** Reads the items at gesture time. An empty list opens no menu and leaves the native menu alone. */
  getItems: () => ContextMenuItem[];
  /** Receives the request to open; the caller renders `ContextMenu` from it. */
  onOpen: (request: ContextMenuRequest) => void;
  /** Touch hold time before the menu opens. Defaults to {@link DEFAULT_CONTEXT_MENU_LONG_PRESS_MS}. */
  longPressMs?: number;
  /** Consulted when a gesture fires; `false` suppresses the menu. A row that also carries a drag
   * handle passes `() => drag.dragging === null` so an in-progress drag never also opens a menu. */
  canOpen?: () => boolean;
}

/** The event handlers a caller spreads onto its trigger element. */
export interface ContextMenuTrigger {
  /** Right-click: opens immediately at the pointer and cancels the native menu. */
  oncontextmenu: (e: MouseEvent) => void;
  /** Touch: arms the hold timer. Other pointer types never arm it. */
  onpointerdown: (e: PointerEvent) => void;
  /** Touch: disarms the hold timer when the finger lifts early. */
  onpointerup: (e: PointerEvent) => void;
  /** Touch: disarms the hold timer when the system cancels the pointer. */
  onpointercancel: (e: PointerEvent) => void;
  /** Touch: disarms the hold timer once the pointer travels past {@link CONTEXT_MENU_SLOP_PX}. */
  onpointermove: (e: PointerEvent) => void;
}

/**
 * Builds the gesture handlers that open a context menu: right-click opens at once, and a touch
 * held still for `longPressMs` opens at the touch point. The handlers only report a
 * {@link ContextMenuRequest}; rendering and keyboard behavior belong to `ContextMenu`.
 * @param opts - The item source, the open callback and the optional hold time and guard.
 * @returns Handlers to spread onto the trigger element.
 * @example
 * const trigger = createContextMenuTrigger({
 *   getItems: () => [{ id: "open", labelKey: "notes.tab", action: () => {} }],
 *   onOpen: (request) => void request,
 * });
 * trigger.oncontextmenu(new MouseEvent("contextmenu", { clientX: 4, clientY: 8 }));
 */
export function createContextMenuTrigger(opts: ContextMenuTriggerOptions): ContextMenuTrigger {
  const longPressMs = opts.longPressMs ?? DEFAULT_CONTEXT_MENU_LONG_PRESS_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let startX = 0;
  let startY = 0;

  /**
   * Opens the menu at a point unless the guard or an empty item list forbids it.
   * @param x - Viewport x.
   * @param y - Viewport y.
   * @returns `true` when a menu was requested.
   * @example
   * open(4, 8);
   */
  function open(x: number, y: number): boolean {
    if (opts.canOpen && !opts.canOpen()) return false;
    const items = opts.getItems();
    if (items.length === 0) return false;
    opts.onOpen({ x, y, items });
    return true;
  }

  /**
   * Clears the armed hold timer, if any.
   * @example
   * disarm();
   */
  function disarm(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  return {
    oncontextmenu(e) {
      if (open(e.clientX, e.clientY)) e.preventDefault();
    },
    onpointerdown(e) {
      disarm();
      if (e.pointerType !== "touch") return;
      startX = e.clientX;
      startY = e.clientY;
      timer = setTimeout(() => {
        timer = null;
        open(startX, startY);
      }, longPressMs);
    },
    onpointerup: disarm,
    onpointercancel: disarm,
    onpointermove(e) {
      if (timer === null) return;
      if (Math.hypot(e.clientX - startX, e.clientY - startY) > CONTEXT_MENU_SLOP_PX) disarm();
    },
  };
}

/**
 * Whether a gesture started in a text field, whose native menu holds cut, copy and paste.
 * @param e - The gesture event.
 * @returns `true` for a text field or text area.
 * @example
 * inTextField(new MouseEvent("contextmenu"));
 */
function inTextField(e: Event): boolean {
  return e.target instanceof Element && e.target.closest("input, textarea") !== null;
}

/**
 * One context-menu trigger per row of a list, made on first use and kept, so a row's long-press
 * timer survives a re-render. A gesture the row answers stops there, so an enclosing row opens no
 * second menu; a gesture in a text field, or on a row with no items, is left alone.
 * @param getItems - Reads one row's items at gesture time.
 * @param onOpen - Receives the request to open.
 * @returns The handlers for a row, by the row's key.
 * @example
 * const rows = createRowMenuTriggers((key) => [{ id: key, labelKey: "common.delete", action: () => {} }], (request) => void request);
 * rows("a").oncontextmenu(new MouseEvent("contextmenu"));
 */
export function createRowMenuTriggers(
  getItems: (key: string) => ContextMenuItem[],
  onOpen: (request: ContextMenuRequest) => void,
): (key: string) => ContextMenuTrigger {
  const rows = new Map<string, ContextMenuTrigger>();
  return (key) => {
    let row = rows.get(key);
    if (!row) {
      const trigger = createContextMenuTrigger({ getItems: () => getItems(key), onOpen });
      /**
       * Whether this row answers a gesture; when it does, the gesture goes no further.
       * @param e - The gesture event.
       * @returns `true` when the row has a menu for it.
       * @example
       * claims(new MouseEvent("contextmenu"));
       */
      const claims = (e: Event): boolean => {
        if (inTextField(e) || getItems(key).length === 0) return false;
        e.stopPropagation();
        return true;
      };
      row = {
        ...trigger,
        oncontextmenu: (e) => { if (claims(e)) trigger.oncontextmenu(e); },
        onpointerdown: (e) => { if (claims(e)) trigger.onpointerdown(e); },
      };
      rows.set(key, row);
    }
    return row;
  };
}
