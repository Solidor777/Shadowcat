/** The most emoji clusters a message may hold and still count as emoji-only. */
const MAX_EMOJI_ONLY_CLUSTERS = 3;

/** Splits text into user-perceived characters (grapheme clusters, so a skin-tone or joined emoji sequence is one unit). */
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Matches a cluster that begins with an emoji; the Unicode `Extended_Pictographic` property covers the emoji set without listing code points. */
const STARTS_WITH_PICTOGRAPH = /^\p{Extended_Pictographic}/u;

/**
 * Whether a message body is nothing but one to three emoji: the trimmed text splits into 1 to 3
 * grapheme clusters and every cluster begins with an emoji. Digits, letters, spaces and
 * punctuation between or around emoji make it false.
 * @param text The message text.
 * @returns `true` for an emoji-only body.
 * @example
 * ```ts
 * import { isEmojiOnly } from "@shadowcat/ui-kit";
 *
 * isEmojiOnly("😀"); // true
 * isEmojiOnly("hi 😀"); // false
 * ```
 */
export function isEmojiOnly(text: string): boolean {
  const body = text.trim();
  if (body === "") return false;
  let clusters = 0;
  for (const { segment } of graphemes.segment(body)) {
    clusters += 1;
    if (clusters > MAX_EMOJI_ONLY_CLUSTERS || !STARTS_WITH_PICTOGRAPH.test(segment)) return false;
  }
  return true;
}

/**
 * Whether sanitized chat HTML shows nothing but one to three emoji: the markup is parsed inertly
 * (a DOMParser document runs no script and loads no resource) and its visible text is tested
 * with `isEmojiOnly`. A world with Markdown or HTML on stores a lone emoji as `<p>😀</p>`, so
 * the plain-text check alone would miss it.
 * @param html Sanitized HTML from an html chat segment.
 * @returns `true` when the visible text is an emoji-only body.
 * @example
 * ```ts
 * import { isEmojiOnlyHtml } from "./emojiOnly";
 *
 * isEmojiOnlyHtml("<p>😀</p>"); // true
 * isEmojiOnlyHtml("<p>hi 😀</p>"); // false
 * ```
 */
export function isEmojiOnlyHtml(html: string): boolean {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return isEmojiOnly(doc.body.textContent ?? "");
}
