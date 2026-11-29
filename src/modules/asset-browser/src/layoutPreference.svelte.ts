/** The `localStorage` key holding this device's asset browser layout choice. A layout suits the
 * screen it is chosen on, so the choice is per device rather than per account. */
export const ASSET_LAYOUT_STORAGE_KEY = "shadowcat.assetBrowserLayout";

/** Narrowest browser width, in pixels, at which `"auto"` picks the horizontal layout: below it the
 * side column would leave the listing too little room. */
export const ASSET_HORIZONTAL_MIN_PX = 600;

/** Smallest width-to-height ratio at which `"auto"` picks the horizontal layout: a tall panel
 * keeps the controls above the listing. */
export const ASSET_HORIZONTAL_MIN_RATIO = 1.25;

/** The layout choices: `"auto"` picks from the panel's shape, the others force one arrangement. */
export type LayoutChoice = "auto" | "vertical" | "horizontal";

/** A drawn arrangement: controls, folders and listing stacked, or a side column beside the listing. */
export type ResolvedLayout = "vertical" | "horizontal";

/** The stored values a `LayoutChoice` can take, for validating what storage returns. */
const CHOICES: readonly string[] = ["auto", "vertical", "horizontal"];

/**
 * Resolves a layout choice against the browser's measured box.
 * @param choice - The chosen layout.
 * @param width - The browser's width in pixels.
 * @param height - The browser's height in pixels.
 * @returns The arrangement to draw; `"auto"` is horizontal when `width` is at least
 * `ASSET_HORIZONTAL_MIN_PX` and at least `ASSET_HORIZONTAL_MIN_RATIO` times `height`.
 * @example
 * ```ts
 * import { resolveLayout } from "./layoutPreference.svelte";
 *
 * resolveLayout("auto", 1200, 700); // "horizontal"
 * ```
 */
export function resolveLayout(choice: LayoutChoice, width: number, height: number): ResolvedLayout {
  if (choice !== "auto") return choice;
  return width >= ASSET_HORIZONTAL_MIN_PX && width >= ASSET_HORIZONTAL_MIN_RATIO * height ? "horizontal" : "vertical";
}

/**
 * This device's asset browser layout choice. Reactive (`$state`) so every open browser and the
 * settings row follow a change at once; persisted to `localStorage`. A missing, unreadable or
 * unwritable store, or a stored value that is not a choice, leaves `"auto"` in effect.
 */
export class AssetLayoutPreference {
  /** Backing store for {@link AssetLayoutPreference.value}. */
  #value = $state<LayoutChoice>("auto");

  /**
   * Reads the persisted choice from `storage`.
   * @param storage - The store to read and write; defaults to `localStorage` (injectable for tests).
   * @example
   * ```ts
   * import { AssetLayoutPreference } from "./layoutPreference.svelte";
   *
   * const pref = new AssetLayoutPreference(localStorage);
   * ```
   */
  constructor(private readonly storage: Pick<Storage, "getItem" | "setItem"> | null = typeof localStorage === "undefined" ? null : localStorage) {
    try {
      const stored = this.storage?.getItem(ASSET_LAYOUT_STORAGE_KEY);
      if (stored && CHOICES.includes(stored)) this.#value = stored as LayoutChoice;
    } catch {
      // An unreadable store keeps the default.
    }
  }

  /** The chosen layout.
   * @returns The current choice; `"auto"` by default. */
  get value(): LayoutChoice {
    return this.#value;
  }

  /**
   * Switches the layout and persists the choice.
   * @param choice - The new choice.
   * @example
   * ```ts
   * import { AssetLayoutPreference } from "./layoutPreference.svelte";
   *
   * new AssetLayoutPreference().set("vertical");
   * ```
   */
  set(choice: LayoutChoice): void {
    this.#value = choice;
    try {
      this.storage?.setItem(ASSET_LAYOUT_STORAGE_KEY, choice);
    } catch {
      // An unwritable store keeps the choice for this session only.
    }
  }
}

/** The one preference the panel, the pick overlay and the settings row share. */
export const assetLayoutPreference = new AssetLayoutPreference();
