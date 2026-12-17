import type { RollOutcome } from "@shadowcat/core";

/** What the result banner shows for one roll that has come to rest. */
export interface BannerData {
  /** The roll's id; the banner leaves with the roll's dice. */
  rollId: string;
  /** The number the chat card shows large: the successes of a success-counting roll, else the total. */
  total: number;
  /** The roll's target, or `null` when it had none or none can be worked out for this reader. */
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
  /** The parsed roll spec, present only for a reader the server shows it to (the GM). */
  spec?: unknown;
}

/** Height of the banner's border plus padding, in CSS pixels; the banner's own style uses the same numbers. */
const FRAME_PX = 20;
/** Height of the large total row, in CSS pixels. */
const TOTAL_ROW_PX = 44;
/** Height of the ribbon row (caption and verdict), in CSS pixels. */
const RIBBON_ROW_PX = 26;
/** Height of a small row (target, roller), in CSS pixels. */
const SMALL_ROW_PX = 16;
/** Space between rows, in CSS pixels. */
export const ROW_GAP_PX = 3;
/** Space between the banner and whatever sits above it, in CSS pixels. */
export const BANNER_MARGIN_PX = 8;

/** The part of a serialised roll spec that holds a total roll's difficulty. */
interface TotalModeSpec {
  /** The roll's scoring mode; `Total` is present for a roll that counts its total. */
  mode?: {
    /** The total-counting mode's settings. */
    Total?: {
      /** The target the total is compared with; `null` for a roll without one. */
      difficulty?: number | null;
    };
  };
}

/** Reads the `difficulty` out of a roll spec the server sent a GM (`mode.Total.difficulty`).
 * @param spec The opaque spec the roll embed carries, or `undefined`.
 * @returns The difficulty, or `null` when the roll spec is absent or has none.
 * @example
 * ```ts
 * // private helper; not part of the public API — called by `targetOf`
 * specDifficulty({ mode: { Total: { difficulty: 15, tiers: [] } } }); // 15
 * ```
 */
function specDifficulty(spec: unknown): number | null {
  return (spec as TotalModeSpec | null | undefined)?.mode?.Total?.difficulty ?? null;
}

/** Works out a roll's target from what the reader was sent. A success-counting roll's margin is
 * `successes - required`, so the required count follows from the outcome alone. A total roll's margin
 * depends on which end wins, which only the roll spec says, so its target is known only to a reader
 * who was sent the roll spec.
 * @param outcome The roll's outcome.
 * @param spec The roll spec, when the reader was sent it.
 * @returns The target, or `null` when the roll had none or it cannot be worked out.
 * @example
 * ```ts
 * // private helper; not part of the public API — called by `bannerFor`
 * declare const outcome: import("@shadowcat/core").RollOutcome;
 * targetOf(outcome, undefined);
 * ```
 */
function targetOf(outcome: RollOutcome, spec: unknown): number | null {
  if (outcome.margin == null) return null;
  if (outcome.successes != null) return outcome.successes - outcome.margin;
  return specDifficulty(spec);
}

/** Builds the banner for a roll that has come to rest.
 * @param source The roll's id, outcome and whatever caption, formula and spec the reader was sent.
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
    target: targetOf(outcome, source.spec),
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
  if (data.target !== null) rows.push(SMALL_ROW_PX);
  if (data.roller !== null) rows.push(SMALL_ROW_PX);
  return BANNER_MARGIN_PX + FRAME_PX + rows.reduce((sum, row) => sum + row, 0) + ROW_GAP_PX * (rows.length - 1);
}
