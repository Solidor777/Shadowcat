import type { RollOutcome } from "@shadowcat/core";

/** What the result banner shows for one roll that has come to rest. */
export interface BannerData {
  /** The roll's id; the banner leaves with the roll's dice. */
  rollId: string;
  /** The number the chat card shows large: the successes of a success-counting roll, else the total. */
  total: number;
  /** The roll's target, or `null` when it had none. */
  target: number | null;
  /** Whether the roll passed (`success`) or missed (`failure`) its target; `null` for a roll without one. */
  verdict: "success" | "failure" | null;
  /** The roll's caption, else its formula; `null` for a roll that carries neither (a module roll). */
  caption: string | null;
  /** Who rolled; `null` when the roll names no sender. */
  roller: string | null;
}

/** What `bannerFor` reads about one roll. */
export interface BannerSource {
  /** The roll's id. */
  rollId: string;
  /** The roll's outcome; the only part a banner needs to exist. */
  outcome: RollOutcome;
  /** The author's caption, if any. */
  flavor?: string | null;
  /** The formula as the author wrote it, if the reader may see it. */
  formula?: string | null;
}

/** Height of the banner's border plus padding, in CSS pixels; the banner's own style uses the same numbers. */
const FRAME_PX = 20;
/** Height of the large total row, in CSS pixels. */
const TOTAL_ROW_PX = 44;
/** Height of the ribbon row (caption and verdict), in CSS pixels. */
const RIBBON_ROW_PX = 26;
/** Height of the roller row, in CSS pixels. */
const ROLLER_ROW_PX = 16;
/** How far the target emblem rises above the frame's top edge, in CSS pixels. */
export const EMBLEM_OVERHANG_PX = 26;
/** Extra padding inside the frame's top that keeps the total clear of the emblem's lower half, in CSS pixels. */
const EMBLEM_INSET_PX = 18;
/** Space between rows, in CSS pixels. */
export const ROW_GAP_PX = 3;
/** Space between the banner and whatever sits above it, in CSS pixels. */
export const BANNER_MARGIN_PX = 8;

/** Builds the banner for a roll that has come to rest.
 * @param source The roll's id, outcome and whatever caption and formula the reader was sent.
 * @param roller The display name of whoever rolled, or `null`.
 * @returns The banner data.
 * @example
 * ```ts
 * import { bannerFor } from "@shadowcat/module-dice-3d";
 * declare const outcome: import("@shadowcat/core").RollOutcome;
 *
 * bannerFor({ rollId: "r1", outcome, formula: "1d20" }, "Ada");
 * ```
 */
export function bannerFor(source: BannerSource, roller: string | null): BannerData {
  const { outcome } = source;
  return {
    rollId: source.rollId,
    total: outcome.successes ?? outcome.total,
    target: outcome.target ?? null,
    verdict: outcome.pass == null ? null : outcome.pass ? "success" : "failure",
    caption: source.flavor || source.formula || null,
    roller,
  };
}

/** The banner's height, so the dice can be kept out from under it before it shows.
 * @param data The banner data.
 * @returns The height in CSS pixels, margin above it included.
 * @example
 * ```ts
 * import { bannerHeightPx } from "@shadowcat/module-dice-3d";
 * declare const data: import("@shadowcat/module-dice-3d").BannerData;
 *
 * bannerHeightPx(data);
 * ```
 */
export function bannerHeightPx(data: BannerData): number {
  const rows = [TOTAL_ROW_PX, ...(data.caption !== null || data.verdict !== null ? [RIBBON_ROW_PX] : [])];
  if (data.roller !== null) rows.push(ROLLER_ROW_PX);
  const emblem = data.target !== null ? EMBLEM_OVERHANG_PX + EMBLEM_INSET_PX : 0;
  return BANNER_MARGIN_PX + FRAME_PX + emblem + rows.reduce((sum, row) => sum + row, 0) + ROW_GAP_PX * (rows.length - 1);
}
