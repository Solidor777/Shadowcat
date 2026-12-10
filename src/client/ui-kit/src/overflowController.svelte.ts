import { tick, untrack } from "svelte";
import { createArrowGroup } from "./arrowGroup";
import { createMenuKeyboard, type MenuKeyboard } from "./MenuKeyboard";
import { overflowLayout, type OverflowLayout } from "./overflowLayout";

/** What {@link createOverflowController} reads from its component; the getters are called from effects and a derived (so reads of component state are tracked) and also from event handlers and the post-choice tick callback, where they read the current value untracked. */
export interface OverflowControllerOptions {
  /** How many items the row holds. */
  count: () => number;
  /** Read by the measuring effect so it reruns when something that changes an item's width changes, such as the items' labels. */
  signature: () => unknown;
  /** The toolbar element; the available width is its content width. */
  root: () => HTMLElement | null;
  /** The hidden measuring row holding every item as it renders when it fits (children in item order). */
  fullRow: () => HTMLElement | null;
  /** The hidden measuring row holding every item in its narrow form followed by the overflow button; absent when an item has only one form, so its widths equal the full ones. */
  narrowRow?: () => HTMLElement | null;
  /** The hidden overflow button whose width is reserved for it. */
  moreProbe: () => HTMLElement | null;
  /** The live overflow button, focused when the menu closes. */
  moreButton: () => HTMLElement | null;
  /** The visible, focusable toolbar controls in order: the arrow-key group, and the focus target when the overflow button leaves. */
  barItems: (root: HTMLElement) => HTMLElement[];
  /** Whether a control stays on the arrow-key path while disabled. */
  focusableWhenDisabled?: (el: HTMLElement) => boolean;
  /** The enabled menu entries in order. */
  menuItems: () => HTMLButtonElement[];
}

/** The shared overflow state of one toolbar. */
export interface OverflowController {
  /** How the row lays out at its current width. */
  readonly layout: OverflowLayout;
  /** Whether the overflow menu is open. */
  moreOpen: boolean;
  /** Keyboard handling for the menu entries. */
  readonly menuKeyboard: MenuKeyboard;
  /** Runs an action chosen from the menu: closes the menu, returns focus, then runs it. */
  choose: (run: () => void) => void;
}

/**
 * Whether two number lists hold the same values.
 * @param a - The first list.
 * @param b - The second list.
 * @returns `true` when both lists have the same length and values.
 * @example
 * ```
 * // private function; guards the width state against needless reassignment
 * sameWidths([1, 2], [1, 2]);
 * ```
 */
function sameWidths(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((w, i) => w === b[i]);
}

/**
 * Creates the state and effects every overflow toolbar shares: the measured widths, the observed
 * row width, the layout rule, the arrow-key group, first-entry focus on open, and focus return when
 * a menu entry is chosen. Must be called while a component initialises, because it registers effects.
 * @param options - Getters into the component's elements and items.
 * @returns The reactive layout, the menu open flag, the menu keyboard and the choose handler.
 * @example
 * ```
 * // inside a component's script, after declaring its bound elements:
 * declare const options: OverflowControllerOptions;
 * const overflow = createOverflowController(options);
 * overflow.layout.mode;
 * ```
 */
export function createOverflowController(options: OverflowControllerOptions): OverflowController {
  let available = $state(Number.POSITIVE_INFINITY);
  let fullWidths = $state<number[]>([]);
  let narrowWidths = $state<number[]>([]);
  let moreWidth = $state(0);
  let gap = $state(0);
  let moreOpen = $state(false);

  // Each width carries one trailing flex gap and the available width one extra gap, so the layout's
  // sums equal the rendered row width (n widths have n - 1 gaps between them).
  const layout = $derived.by((): OverflowLayout => {
    const n = options.count();
    return fullWidths.length === n && narrowWidths.length === n
      ? overflowLayout(
          available + gap,
          fullWidths.map((w) => w + gap),
          narrowWidths.map((w) => w + gap),
          moreWidth + gap,
        )
      : { mode: "full", visible: n };
  });

  const menuKeyboard = createMenuKeyboard(options.menuItems, () => (moreOpen = false));

  // Tracks the toolbar's own width. Registered before the measuring effect, so a width report is the
  // first observation a component's ResizeObserver sees.
  $effect(() => {
    const root = options.root();
    if (!root) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) available = entry.contentRect.width;
    });
    observer.observe(root);
    return () => observer.disconnect();
  });

  // Measures every item (labelled, and narrow when the item has a narrow form) and the overflow
  // button from the hidden rows. It reruns when the items change and, through an observer on the
  // rows, when an item's rendered width changes with no change to its label (a web-font swap, a theme).
  $effect(() => {
    void options.signature();
    const n = options.count();
    const full = options.fullRow();
    const narrow = options.narrowRow?.() ?? null;
    const more = options.moreProbe();
    if (!full || !more) return;
    /**
     * Reads the rows' current widths into state, leaving unchanged state untouched.
     * @example
     * ```
     * // A private closure: the controller's measuring effect runs it once and on every observed row resize.
     * declare const options: OverflowControllerOptions;
     * createOverflowController(options);
     * ```
     */
    const measure = (): void => {
      const nextFull = Array.from(full.children, (c) => (c as HTMLElement).offsetWidth).slice(0, n);
      const nextNarrow = narrow ? Array.from(narrow.children, (c) => (c as HTMLElement).offsetWidth).slice(0, n) : nextFull;
      const nextMore = more.offsetWidth;
      const nextGap = Number.parseFloat(getComputedStyle(full).columnGap) || 0;
      if (!sameWidths(fullWidths, nextFull)) fullWidths = nextFull;
      if (!sameWidths(narrowWidths, nextNarrow)) narrowWidths = nextNarrow;
      if (moreWidth !== nextMore) moreWidth = nextMore;
      if (gap !== nextGap) gap = nextGap;
    };
    untrack(measure);
    const observer = new ResizeObserver(measure);
    observer.observe(full);
    if (narrow) observer.observe(narrow);
    return () => observer.disconnect();
  });

  // The visible controls and the overflow button are one Tab stop; arrow keys move along the toolbar.
  $effect(() => {
    const root = options.root();
    if (!root) return;
    return createArrowGroup({
      getItems: () => options.barItems(root),
      orientation: "horizontal",
      focusableWhenDisabled: options.focusableWhenDisabled,
    }).attach(root);
  });

  // The menu closes once the layout hides nothing behind the overflow button (the items fit again, or
  // the last hidden one was chosen), so it cannot reopen by itself when a later resize hides items again.
  $effect(() => {
    if (layout.mode !== "overflow") moreOpen = false;
  });

  // Moves focus to the first menu entry once per open: a later change to the entry list (a resize
  // while the menu is open) leaves focus where the user put it.
  let focusedOnOpen = false;
  $effect(() => {
    if (!moreOpen) {
      focusedOnOpen = false;
      return;
    }
    if (focusedOnOpen) return;
    const first = options.menuItems()[0];
    if (!first) return;
    first.focus();
    focusedOnOpen = true;
  });

  /**
   * Moves focus to the first toolbar control when focus fell to the page because the overflow button left.
   * @example
   * ```
   * // A private function: the controller's `choose` runs it after a menu entry's action has settled.
   * declare const options: OverflowControllerOptions;
   * createOverflowController(options);
   * ```
   */
  function restoreFocusIfDropped(): void {
    const more = options.moreButton();
    if (more?.isConnected) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const root = options.root();
    if (root) untrack(() => options.barItems(root)[0]?.focus());
  }

  return {
    get layout() {
      return layout;
    },
    get moreOpen() {
      return moreOpen;
    },
    set moreOpen(open: boolean) {
      moreOpen = open;
    },
    menuKeyboard,
    choose(run) {
      moreOpen = false;
      options.moreButton()?.focus();
      run();
      // The action can remove the last hidden entry, which unmounts the overflow button; focus then
      // falls to the page unless the action itself moved it.
      void tick().then(restoreFocusIfDropped);
    },
  };
}
