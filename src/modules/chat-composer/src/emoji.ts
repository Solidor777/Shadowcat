import { isEmojiOnly } from "@shadowcat/ui-kit";

export { isEmojiOnly };

/** The most bytes (UTF-8) the server relays as one emote; a longer emote is dropped silently, so a
 * sender checks it first. 16 bytes covers one to four emoji clusters. */
export const EMOTE_MAX_BYTES = 16;

/**
 * Byte length of `s` in UTF-8: the unit the server's emote bound is stated in.
 * @param s The emote text to measure.
 * @returns The UTF-8 byte length of `s`.
 * @example
 * ```ts
 * import { emoteByteLength } from "./emoji";
 *
 * emoteByteLength("😀"); // 4
 * ```
 */
export function emoteByteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

/**
 * The emoji the picker offers, in display order: the ten glyphs the tool rail's emote palette
 * used to offer, then common smileys, hands, hearts and game objects. Each entry is one Unicode
 * emoji sequence (drawn by the platform font, so no image set and no image licence), and fits the
 * emote byte bound.
 */
export const EMOJI_SET: readonly string[] = [
  "😀", "😂", "😮", "😢", "😡", "👍", "❤️", "🎉", "🔥", "⚔️",
  "😃", "😄", "😁", "😆", "😅", "🤣", "🙂", "🙃", "😉", "😊", "😇", "🥰", "😍", "🤩", "😘", "😋", "😛", "😜", "🤪", "😎", "🤓", "🥳", "😏", "😒", "😞", "😔", "😟", "😕", "😣", "😫", "😭", "😤", "😠", "🤬", "🤯", "😳", "🥵", "🥶", "😱", "😰", "😥", "😓", "🤗", "🤔", "🤭", "🤫", "🙄", "😬", "😴", "🤮", "🤠", "😈", "💀", "👻", "👽", "🤖", "💩",
  "👋", "✋", "👌", "✌️", "🤘", "🤙", "👈", "👉", "👆", "👇", "👎", "✊", "👊", "👏", "🙌", "🤝", "🙏", "💪",
  "🧡", "💛", "💚", "💙", "💜", "🖤", "💔", "💕", "💖", "💗",
  "🎲", "🏆", "🎯", "🗡️", "🛡️", "🏹", "🪄", "🔮", "📜", "🗝️", "💰", "💎", "👑", "🍺", "🏰", "🐉", "🐺", "⭐", "✨", "⚡", "💧", "🌙", "☀️", "❌", "✅", "❓", "❗", "👀", "🧙",
];
