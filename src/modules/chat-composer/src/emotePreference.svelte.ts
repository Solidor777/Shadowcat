/** The `localStorage` key holding the per-device emote-over-token toggle (a display preference, not a
 * world policy, like the chat-bubbles toggle). */
export const EMOTE_OVER_TOKEN_STORAGE_KEY = "shadowcat.chatComposerEmoteOverToken";

/**
 * Whether sending an emoji-only message also pops that emoji up over the sender's token on the
 * map. Reactive (`$state`), so the composer follows a change at once; persisted to
 * `localStorage` as `"0"`/`"1"`. A missing, unreadable or unwritable store leaves the default (on)
 * in effect for the session.
 */
export class EmoteOverTokenPreference {
  /** Backing store for {@link EmoteOverTokenPreference.enabled}. */
  #enabled = $state(true);

  /**
   * Reads the persisted value from `storage`.
   * @param storage The store to read and write; defaults to `localStorage` (injectable for tests).
   * @example
   * ```ts
   * import { EmoteOverTokenPreference } from "./emotePreference.svelte";
   *
   * const pref = new EmoteOverTokenPreference(localStorage);
   * ```
   */
  constructor(private readonly storage: Pick<Storage, "getItem" | "setItem"> | null = typeof localStorage === "undefined" ? null : localStorage) {
    try {
      if (this.storage?.getItem(EMOTE_OVER_TOKEN_STORAGE_KEY) === "0") this.#enabled = false;
    } catch {
      // An unreadable store keeps the default.
    }
  }

  /** Whether an emoji-only message emotes over the sender's token.
   * @returns `true` when emotes are on (the default). */
  get enabled(): boolean {
    return this.#enabled;
  }

  /** Switch the emote on or off and persist the choice.
   * @param value The new state.
   * @example pref.set(false);
   */
  set(value: boolean): void {
    this.#enabled = value;
    try {
      this.storage?.setItem(EMOTE_OVER_TOKEN_STORAGE_KEY, value ? "1" : "0");
    } catch {
      // An unwritable store keeps the choice for this session only.
    }
  }
}

/** The one emote preference the composer and its settings row share. */
export const emoteOverTokenPreference = new EmoteOverTokenPreference();
