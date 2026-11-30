import { describe, it, expect } from "vitest";
import { EMOJI_SET, emoteByteLength, isEmojiOnly } from "./emoji";

describe("isEmojiOnly", () => {
  it("accepts one to three emoji clusters", () => {
    expect(isEmojiOnly("😀")).toBe(true);
    expect(isEmojiOnly("😀😀")).toBe(true);
    expect(isEmojiOnly("😀😀😀")).toBe(true);
    expect(isEmojiOnly("  😀  ")).toBe(true);
  });

  it("counts a skin-tone or joined sequence as one cluster", () => {
    expect(isEmojiOnly("👍🏽")).toBe(true);
    expect(isEmojiOnly("👍🏽👍🏽👍🏽")).toBe(true);
    expect(isEmojiOnly("👍🏽👍🏽👍🏽👍🏽")).toBe(false);
  });

  it("rejects text, empty input and four or more clusters", () => {
    expect(isEmojiOnly("hi 😀")).toBe(false);
    expect(isEmojiOnly("😀 😀")).toBe(false);
    expect(isEmojiOnly("1")).toBe(false);
    expect(isEmojiOnly("")).toBe(false);
    expect(isEmojiOnly("   ")).toBe(false);
    expect(isEmojiOnly("😀😀😀😀")).toBe(false);
  });
});

describe("emoteByteLength", () => {
  it("measures UTF-8 bytes", () => {
    expect(emoteByteLength("😀")).toBe(4);
    expect(emoteByteLength("ab")).toBe(2);
  });
});

describe("EMOJI_SET", () => {
  it("starts with the ten glyphs the tool rail offered", () => {
    expect(EMOJI_SET.slice(0, 10)).toEqual(["😀", "😂", "😮", "😢", "😡", "👍", "❤️", "🎉", "🔥", "⚔️"]);
  });

  it("holds about 120 distinct single-emoji entries, each within the emote byte bound", () => {
    expect(EMOJI_SET.length).toBeGreaterThanOrEqual(110);
    expect(EMOJI_SET.length).toBeLessThanOrEqual(140);
    expect(new Set(EMOJI_SET).size).toBe(EMOJI_SET.length);
    for (const emoji of EMOJI_SET) {
      expect(isEmojiOnly(emoji), emoji).toBe(true);
      expect([...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(emoji)].length, emoji).toBe(1);
      expect(emoteByteLength(emoji), emoji).toBeLessThanOrEqual(16);
    }
  });
});
