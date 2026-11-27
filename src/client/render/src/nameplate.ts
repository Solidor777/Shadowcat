/** The size of a token's nameplate pill, in scene units. Defined once here: the renderer draws
 * the pill from it and chat bubbles use `nameplateClearance` to sit above it. */
export interface NameplateMetrics {
  /** Height of one attribute bar under the token; also the base the font size scales from. */
  barHeight: number;
  /** Font size of the nameplate text. */
  fontSize: number;
  /** Horizontal padding between the text and the pill's edge. */
  padX: number;
  /** Vertical padding between the text and the pill's edge. */
  padY: number;
  /** Total height of the pill: the font size plus the vertical padding on both sides. */
  pillHeight: number;
}

/** Scene-unit gap between a token's top edge and the bottom of its nameplate pill.
 * @example
 * ```ts
 * const pillBottom = -100 / 2 - NAMEPLATE_GAP; // for a token 100 units tall, centred on 0
 * ```
 */
export const NAMEPLATE_GAP = 2;

/** Computes the nameplate pill's size for a token of the given footprint.
 * @param w The token's width in scene units.
 * @param h The token's height in scene units.
 * @returns The bar height, font size, padding and pill height, in scene units.
 * @example
 * ```ts
 * const { pillHeight } = nameplateMetrics(100, 100);
 * ```
 */
export function nameplateMetrics(w: number, h: number): NameplateMetrics {
  const barHeight = Math.max(6, Math.min(w, h) * 0.12);
  const fontSize = Math.max(12, barHeight * 1.6);
  const padY = fontSize * 0.15;
  const padX = fontSize * 0.4;
  return { barHeight, fontSize, padX, padY, pillHeight: fontSize + 2 * padY };
}

/** How far above a token's top edge a bubble must sit to clear the nameplate pill.
 * @param w The token's width in scene units.
 * @param h The token's height in scene units.
 * @returns The pill's height plus its gap to the token, in scene units.
 * @example
 * ```ts
 * import { nameplateClearance } from "@shadowcat/render";
 *
 * const lift = nameplateClearance(100, 100); // 26.96
 * ```
 */
export function nameplateClearance(w: number, h: number): number {
  return nameplateMetrics(w, h).pillHeight + NAMEPLATE_GAP;
}
