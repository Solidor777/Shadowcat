/** The storage surface a `StoredPreference` persists through: the `getItem`/`setItem` subset of
 * the DOM `Storage`, so a caller passes `localStorage` and a test passes a plain object. */
export type PreferenceStorage = Pick<Storage, "getItem" | "setItem">;

/** How a `StoredPreference` turns its value into a stored string and back. */
export interface PreferenceCodec<T> {
  /** Reads a stored string; `undefined` for a string that is not a value, which keeps the fallback. */
  parse: (raw: string) => T | undefined;
  /** Writes a value as the string to store. */
  format: (value: T) => string;
}

/**
 * A codec for a fixed set of string choices; any other stored string is rejected.
 * @param choices The accepted values.
 * @returns The codec storing a choice as itself.
 * @example
 * ```ts
 * import { choiceCodec } from "@shadowcat/ui-kit";
 *
 * choiceCodec(["a", "b"] as const).parse("b"); // "b"
 * ```
 */
export function choiceCodec<T extends string>(choices: readonly T[]): PreferenceCodec<T> {
  return { parse: (raw) => choices.find((choice) => choice === raw), format: (value) => value };
}

/** A codec for an on/off value stored as `"1"` and `"0"`; any other stored string is rejected. */
export const flagCodec: PreferenceCodec<boolean> = {
  parse: (raw) => (raw === "1" ? true : raw === "0" ? false : undefined),
  format: (value) => (value ? "1" : "0"),
};

/** The layout choices, in menu order: `"auto"` picks the shape from the measured box, the others
 * force one arrangement. Shared by every per-device layout preference. */
export const LAYOUT_CHOICES = ["auto", "vertical", "horizontal"] as const;

/** One value of a per-device layout preference. */
export type LayoutChoice = (typeof LAYOUT_CHOICES)[number];

/**
 * One per-device display preference persisted to `localStorage`. Reactive (`$state`), so what reads
 * `value` follows a change at once. A missing, unreadable or unwritable store, or a stored string the
 * codec rejects, leaves the fallback (or the choice made this session) in effect.
 */
export class StoredPreference<T> {
  /** Backing store for {@link StoredPreference.value}; assigned in the constructor. */
  #value = $state<T>() as T;

  /**
   * Reads the persisted value from `storage`.
   * @param key The storage key.
   * @param fallback The value when nothing valid is stored.
   * @param codec How the value is stored.
   * @param storage The store to read and write; defaults to `localStorage` (injectable for tests).
   * @example
   * ```ts
   * import { StoredPreference, flagCodec } from "@shadowcat/ui-kit";
   *
   * const pref = new StoredPreference("example.flag", true, flagCodec, localStorage);
   * ```
   */
  constructor(
    private readonly key: string,
    fallback: T,
    private readonly codec: PreferenceCodec<T>,
    private readonly storage: PreferenceStorage | null = typeof localStorage === "undefined" ? null : localStorage,
  ) {
    this.#value = fallback;
    try {
      const stored = this.storage?.getItem(this.key);
      if (typeof stored === "string") this.#value = this.codec.parse(stored) ?? fallback;
    } catch {
      // An unreadable store keeps the fallback.
    }
  }

  /** The current value.
   * @returns The stored value, or the fallback when none is stored. */
  get value(): T {
    return this.#value;
  }

  /** Changes the value and persists it.
   * @param value The new value.
   * @example pref.set(false);
   */
  set(value: T): void {
    this.#value = value;
    try {
      this.storage?.setItem(this.key, this.codec.format(value));
    } catch {
      // An unwritable store keeps the choice for this session only.
    }
  }
}
