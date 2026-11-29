/** The composer width, in CSS pixels, from which the Auto layout puts the pickers, the input and Send
 * in one row; a narrower composer stacks the pickers above the input row. */
export const COMPOSER_HORIZONTAL_MIN_PX = 560;

/** The `localStorage` key holding the per-device composer layout choice (a display preference, not a
 * world policy, like the chat-bubbles toggle). */
export const COMPOSER_LAYOUT_STORAGE_KEY = "shadowcat.chatComposerLayout";

/** The layout choices, in menu order: `"auto"` picks from the composer's width, the others force a shape. */
export const COMPOSER_LAYOUTS = ["auto", "vertical", "horizontal"] as const;

/** One value of the `chat-composer.layout` setting. */
export type ComposerLayout = (typeof COMPOSER_LAYOUTS)[number];

/**
 * Resolves a layout choice and the measured composer width to the shape that is drawn.
 * @param layout The chosen layout.
 * @param width The composer's width in CSS pixels.
 * @returns `"horizontal"` when forced or when `layout` is Auto and `width` reaches `COMPOSER_HORIZONTAL_MIN_PX`; otherwise `"vertical"`.
 * @example
 * ```ts
 * import { resolveComposerLayout } from "./layout.svelte";
 *
 * resolveComposerLayout("auto", 600);
 * ```
 */
export function resolveComposerLayout(layout: ComposerLayout, width: number): "vertical" | "horizontal" {
  if (layout === "auto") return width >= COMPOSER_HORIZONTAL_MIN_PX ? "horizontal" : "vertical";
  return layout;
}

/**
 * The composer layout choice for this device. Reactive (`$state`), so the composer reshapes at once;
 * persisted to `localStorage`. A missing, unreadable or unwritable store leaves the default (Auto)
 * in effect for the session.
 */
export class ComposerLayoutPreference {
  /** Backing store for {@link ComposerLayoutPreference.layout}. */
  #layout = $state<ComposerLayout>("auto");

  /**
   * Reads the persisted value from `storage`.
   * @param storage The store to read and write; defaults to `localStorage` (injectable for tests).
   * @example
   * ```ts
   * import { ComposerLayoutPreference } from "./layout.svelte";
   *
   * const pref = new ComposerLayoutPreference(localStorage);
   * ```
   */
  constructor(private readonly storage: Pick<Storage, "getItem" | "setItem"> | null = typeof localStorage === "undefined" ? null : localStorage) {
    try {
      const stored = this.storage?.getItem(COMPOSER_LAYOUT_STORAGE_KEY);
      this.#layout = COMPOSER_LAYOUTS.find((l) => l === stored) ?? "auto";
    } catch {
      // An unreadable store keeps the default.
    }
  }

  /** The chosen layout.
   * @returns The current choice; `"auto"` by default. */
  get layout(): ComposerLayout {
    return this.#layout;
  }

  /** Choose a layout and persist the choice.
   * @param value The new choice.
   * @example pref.set("vertical");
   */
  set(value: ComposerLayout): void {
    this.#layout = value;
    try {
      this.storage?.setItem(COMPOSER_LAYOUT_STORAGE_KEY, value);
    } catch {
      // An unwritable store keeps the choice for this session only.
    }
  }
}

/** The one layout preference the composer and its settings row share. */
export const composerLayoutPreference = new ComposerLayoutPreference();
