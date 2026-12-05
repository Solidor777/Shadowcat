import type { GrayImage } from "../gridDetect";

/** The spacing of the printed lines of a synthetic picture, per axis. */
export interface GridLines {
  /** Spacing of the printed vertical lines, or `null` for none. */
  px: number | null;
  /** Spacing of the printed horizontal lines, or `null` for none. */
  py: number | null;
}

/** Builds a synthetic grayscale picture: a soft horizontal shade with optional printed grid lines,
 * two pixels thick. Nothing here is a real map.
 * @param width Picture width in pixels.
 * @param height Picture height in pixels.
 * @param opts The line spacings.
 * @returns The picture.
 * @example
 * ```
 * const picture = drawnGrid(640, 480, { px: 64, py: 64 });
 * ```
 */
export function drawnGrid(width: number, height: number, opts: GridLines): GrayImage {
  const data = new Uint8Array(width * height);
  /** Whether pixel `n` along an axis lies on a printed line.
   * @param n The pixel index along the axis.
   * @param spacing The line spacing, or `null` for no lines.
   * @returns `true` when the pixel is on a line.
   * @example
   * ```
   * declare function onLine(n: number, spacing: number | null): boolean;
   * onLine(0, 64); // true
   * ```
   */
  const onLine = (n: number, spacing: number | null): boolean => {
    if (spacing === null) return false;
    const start = Math.round(Math.round(n / spacing) * spacing);
    return n >= start && n < start + 2;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const base = 190 + Math.round((x / width) * 30);
      data[y * width + x] = onLine(x, opts.px) || onLine(y, opts.py) ? 40 : base;
    }
  }
  return { width, height, data };
}

/** A deterministic noise picture (a small linear congruential generator, so runs repeat).
 * @param width Picture width in pixels.
 * @param height Picture height in pixels.
 * @returns The picture.
 * @example
 * ```
 * const picture = noisePicture(600, 400);
 * ```
 */
export function noisePicture(width: number, height: number): GrayImage {
  const data = new Uint8Array(width * height);
  let s = 12345;
  for (let i = 0; i < data.length; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    data[i] = s >>> 24;
  }
  return { width, height, data };
}
