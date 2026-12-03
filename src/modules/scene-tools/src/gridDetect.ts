// Grid size detection for a map picture: finds the spacing of a printed grid from the picture's
// edge strength. Pure functions on a grayscale picture, with no DOM, so the controller and the tests
// share one definition.
//
// Algorithm: the mean absolute neighbour difference of each column (and each row) is a signal that
// spikes at every printed grid line; its autocorrelation peaks at the line spacing. The smallest
// strong peak is the cell size (a larger one is a multiple of it). Both axes must agree. Method
// measured against pictures with and without printed grids; on pictures with none, it must decline
// instead of guessing.

/** A grayscale picture: one luma value (0 to 255) per pixel, row by row. */
export interface GrayImage {
  /** Picture width in pixels. */
  width: number;
  /** Picture height in pixels. */
  height: number;
  /** `width * height` luma values, row-major. */
  data: ArrayLike<number>;
}

/** How far the two axes' spacings may differ, as a fraction of the larger, and still count as one grid. */
export const GRID_AXIS_AGREEMENT = 0.03;
/** The smallest spacing in pixels that is searched; closer edges are line thickness, not a grid. */
const MIN_PERIOD_PX = 8;
/** Half-width in samples of the box average that merges the edges of one printed line. */
const SMOOTH_RADIUS = 3;
/** The weakest autocorrelation a peak may have to count as strong. Noise stays well under it. */
const MIN_PEAK_STRENGTH = 0.3;

/** The mean absolute difference between neighbouring pixels along one axis, per position.
 * @param img The picture.
 * @param alongX `true` for one value per column (the difference between horizontal neighbours),
 * `false` for one value per row (between vertical neighbours).
 * @returns The edge strength signal; one shorter than the axis.
 * @example
 * ```
 * edgeSignal({ width: 3, height: 1, data: [0, 10, 10] }, true); // [10, 0]
 * ```
 */
function edgeSignal(img: GrayImage, alongX: boolean): number[] {
  const { width, height, data } = img;
  const n = (alongX ? width : height) - 1;
  const out = new Array<number>(Math.max(0, n)).fill(0);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (alongX && x < width - 1) out[x] += Math.abs(data[y * width + x + 1] - data[y * width + x]);
      if (!alongX && y < height - 1) out[y] += Math.abs(data[(y + 1) * width + x] - data[y * width + x]);
    }
  }
  const count = alongX ? height : width;
  return out.map((v) => v / count);
}

/** The spacing of the smallest strong autocorrelation peak of a signal.
 * @param signal The edge strength signal of one axis.
 * @returns The spacing in samples, refined below one sample, or `null` when no peak is strong.
 * @example
 * ```
 * const signal = Array.from({ length: 200 }, (_, i) => (i % 20 === 0 ? 5 : 0));
 * firstStrongPeak(signal); // about 20
 * ```
 */
function firstStrongPeak(signal: number[]): number | null {
  const n = signal.length;
  // A printed line is a few pixels thick, so it raises two or more nearby edge samples. The box
  // average merges them into one bump; otherwise the autocorrelation grows side peaks a pixel or two
  // short of the true spacing, and the smallest strong peak would land on one of them.
  const smooth = signal.map((_, i) => {
    let sum = 0;
    for (let k = Math.max(0, i - SMOOTH_RADIUS); k <= Math.min(n - 1, i + SMOOTH_RADIUS); k++) sum += signal[k];
    return sum / (2 * SMOOTH_RADIUS + 1);
  });
  const mean = smooth.reduce((a, b) => a + b, 0) / (n || 1);
  const s = smooth.map((v) => v - mean);
  const variance = s.reduce((a, v) => a + v * v, 0) / (n || 1);
  if (variance < 1e-9) return null;
  const maxLag = Math.floor(n / 2);
  if (maxLag <= MIN_PERIOD_PX + 1) return null;
  // Unbiased autocorrelation: each lag is averaged over its own overlap, so long lags are not
  // pulled toward zero just because fewer samples overlap.
  const ac = new Array<number>(maxLag + 2).fill(0);
  for (let lag = 1; lag <= maxLag + 1; lag++) {
    let sum = 0;
    for (let i = 0; i + lag < n; i++) sum += s[i] * s[i + lag];
    ac[lag] = sum / (n - lag) / variance;
  }
  for (let lag = MIN_PERIOD_PX; lag <= maxLag; lag++) {
    if (ac[lag] < MIN_PEAK_STRENGTH || ac[lag] <= ac[lag - 1] || ac[lag] < ac[lag + 1]) continue;
    // Parabola through the peak and its neighbours places it between samples.
    const denom = ac[lag - 1] - 2 * ac[lag] + ac[lag + 1];
    const shift = denom === 0 ? 0 : (0.5 * (ac[lag - 1] - ac[lag + 1])) / denom;
    return lag + shift;
  }
  return null;
}

/** Finds the cell size of a printed grid in a map picture, in picture pixels.
 * @param img The picture, as grayscale.
 * @returns The cell size, or `null` when either axis shows no grid or the two disagree by more
 * than `GRID_AXIS_AGREEMENT`.
 * @example
 * ```
 * const flat = { width: 100, height: 100, data: new Uint8Array(10000) };
 * detectGridPeriod(flat); // null
 * ```
 */
export function detectGridPeriod(img: GrayImage): number | null {
  const px = firstStrongPeak(edgeSignal(img, true));
  const py = firstStrongPeak(edgeSignal(img, false));
  if (px === null || py === null) return null;
  if (Math.abs(px - py) / Math.max(px, py) > GRID_AXIS_AGREEMENT) return null;
  return (px + py) / 2;
}
