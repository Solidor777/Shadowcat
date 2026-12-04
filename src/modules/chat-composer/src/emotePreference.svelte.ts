import { StoredPreference, flagCodec, type PreferenceStorage } from "@shadowcat/ui-kit";

/** The `localStorage` key holding the per-device emote-over-token toggle (a display preference, not a
 * world policy, like the chat-bubbles toggle). */
export const EMOTE_OVER_TOKEN_STORAGE_KEY = "shadowcat.chatComposerEmoteOverToken";

/**
 * Whether sending an emoji-only message also pops that emoji up over the sender's token on the
 * map. Reactive (`$state`), so the composer follows a change at once; persisted to
 * `localStorage` as `"0"`/`"1"`. A missing, unreadable or unwritable store leaves the default (on)
 * in effect for the session.
 */
export class EmoteOverTokenPreference extends StoredPreference<boolean> {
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
  constructor(storage?: PreferenceStorage | null) {
    super(EMOTE_OVER_TOKEN_STORAGE_KEY, true, flagCodec, storage);
  }

  /** Whether an emoji-only message emotes over the sender's token.
   * @returns `true` when emotes are on (the default). */
  get enabled(): boolean {
    return this.value;
  }
}

/** The one emote preference the composer and its settings row share. */
export const emoteOverTokenPreference = new EmoteOverTokenPreference();
