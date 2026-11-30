/** The `localStorage` key holding the per-device tool-name choice (a display preference, not a world
 * policy, like the chat-bubbles toggle). */
export const TOOL_LABELS_STORAGE_KEY = "shadowcat.toolLabels";

/** The tool-name choices, in menu order: `"names"` prints each tool's short name under its icon on a touch
 * screen; `"hold"` shows the name only while a finger rests on the icon. */
export const TOOL_LABELS = ["names", "hold"] as const;

/** One value of the `scene-tools.toolLabels` setting. */
export type ToolLabels = (typeof TOOL_LABELS)[number];

/**
 * How this device names the tool rail's icons on a touch screen. Reactive (`$state`), so the rail
 * redraws at once; persisted to `localStorage`. A missing, unreadable or unwritable store leaves the
 * default (`"names"`) in effect for the session.
 */
export class ToolLabelsPreference {
  /** Backing store for {@link ToolLabelsPreference.labels}. */
  #labels = $state<ToolLabels>("names");

  /**
   * Reads the persisted value from `storage`.
   * @param storage The store to read and write; defaults to `localStorage` (injectable for tests).
   * @example
   * ```ts
   * import { ToolLabelsPreference } from "./toolLabels.svelte";
   *
   * const pref = new ToolLabelsPreference(localStorage);
   * ```
   */
  constructor(private readonly storage: Pick<Storage, "getItem" | "setItem"> | null = typeof localStorage === "undefined" ? null : localStorage) {
    try {
      const stored = this.storage?.getItem(TOOL_LABELS_STORAGE_KEY);
      this.#labels = TOOL_LABELS.find((l) => l === stored) ?? "names";
    } catch {
      // An unreadable store keeps the default.
    }
  }

  /** The chosen way to name the icons.
   * @returns The current choice; `"names"` by default. */
  get labels(): ToolLabels {
    return this.#labels;
  }

  /** Choose how icons are named and persist the choice.
   * @param value The new choice.
   * @example pref.set("hold");
   */
  set(value: ToolLabels): void {
    this.#labels = value;
    try {
      this.storage?.setItem(TOOL_LABELS_STORAGE_KEY, value);
    } catch {
      // An unwritable store keeps the choice for this session only.
    }
  }
}

/** The one tool-name preference the rail and its settings row share. */
export const toolLabelsPreference = new ToolLabelsPreference();
