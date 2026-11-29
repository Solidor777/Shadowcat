/** How an {@link OverflowBar} shows its items at a given width. */
export interface OverflowLayout {
  /** `full`: every item with its label; `icons`: every item as an icon alone; `overflow`: a prefix as icons plus a More button. */
  mode: "full" | "icons" | "overflow";
  /** How many leading items stay in the bar; equals the item count unless `mode` is `overflow`. */
  visible: number;
}

/**
 * Chooses how a row of items fits a width: labels first, then icons alone, then the largest
 * prefix of icons that still leaves room for a More button.
 * @param available - Width of the bar.
 * @param full - Each item's width with its label.
 * @param icons - Each item's width as an icon alone; same length and order as `full`.
 * @param moreWidth - Width of the More button.
 * @returns The mode and how many leading items stay visible (0 when not even one fits).
 * @example
 * overflowLayout(100, [100, 100, 100], [40, 40, 40], 40); // { mode: "overflow", visible: 1 }
 */
export function overflowLayout(available: number, full: number[], icons: number[], moreWidth: number): OverflowLayout {
  const sum = (widths: number[]): number => widths.reduce((a, b) => a + b, 0);
  if (sum(full) <= available) return { mode: "full", visible: full.length };
  if (sum(icons) <= available) return { mode: "icons", visible: icons.length };
  let used = moreWidth;
  let visible = 0;
  for (const width of icons) {
    if (used + width > available) break;
    used += width;
    visible += 1;
  }
  return { mode: "overflow", visible };
}
