import { LAYOUT_CHOICES, StoredPreference, choiceCodec, type LayoutChoice, type PreferenceStorage } from "@shadowcat/ui-kit";

/** The composer width, in CSS pixels, from which the Auto layout puts the pickers, the input and Send
 * in one row; a narrower composer stacks the pickers above the input row. */
export const COMPOSER_HORIZONTAL_MIN_PX = 560;

/** The composer width, in CSS pixels, up to which the vertical shape is drawn compact: the pickers share
 * one horizontally scrolling row and the emoji button, input and Send share one unwrapped row, so the
 * composer stays two rows tall in a narrow dock and leaves the message list its height. */
export const COMPOSER_COMPACT_MAX_PX = 320;

/** The chat panel height, in CSS pixels, up to which a narrow composer is drawn compact. A taller narrow
 * panel wraps the input onto its own full-width row instead: at the 288px dock width that costs about 54px
 * of extra composer height, which a panel of 284px (the 1024x768 desktop dock) still affords and a panel of
 * 214px (the android-tablet dock) does not, since there the wrapped composer would leave the message list
 * about 2px. 250px sits between the two. */
export const COMPOSER_COMPACT_MAX_HEIGHT_PX = 250;

/** The `localStorage` key holding the per-device composer layout choice (a display preference, not a
 * world policy, like the chat-bubbles toggle). */
export const COMPOSER_LAYOUT_STORAGE_KEY = "shadowcat.chatComposerLayout";

/** The locale key naming each layout choice, in the composer's menu and in its setting row. */
export const COMPOSER_LAYOUT_LABEL_KEYS: Record<LayoutChoice, string> = {
  auto: "chatComposer.layoutAuto",
  vertical: "chatComposer.layoutVertical",
  horizontal: "chatComposer.layoutHorizontal",
};

/**
 * Resolves a layout choice and the measured composer width to the shape that is drawn.
 * @param layout - The chosen layout.
 * @param width - The composer's width in CSS pixels.
 * @returns `"horizontal"` when forced or when `layout` is Auto and `width` reaches `COMPOSER_HORIZONTAL_MIN_PX`; otherwise `"vertical"`.
 * @example
 * ```ts
 * resolveComposerLayout("auto", 600);
 * ```
 */
export function resolveComposerLayout(layout: LayoutChoice, width: number): "vertical" | "horizontal" {
  if (layout === "auto") return width >= COMPOSER_HORIZONTAL_MIN_PX ? "horizontal" : "vertical";
  return layout;
}

/**
 * The composer layout choice for this device. Reactive (`$state`), so the composer reshapes at once;
 * persisted to `localStorage`. A missing, unreadable or unwritable store, or a stored value that is
 * not a choice, leaves the default (Auto) in effect.
 */
export class ComposerLayoutPreference extends StoredPreference<LayoutChoice> {
  /**
   * Reads the persisted choice from `storage`.
   * @param storage - The store to read and write; defaults to `localStorage` (injectable for tests).
   * @example
   * ```ts
   * const pref = new ComposerLayoutPreference(localStorage);
   * ```
   */
  constructor(storage?: PreferenceStorage | null) {
    super(COMPOSER_LAYOUT_STORAGE_KEY, "auto", choiceCodec(LAYOUT_CHOICES), storage);
  }
}

/** The one layout preference the composer and its settings row share. */
export const composerLayoutPreference = new ComposerLayoutPreference();
