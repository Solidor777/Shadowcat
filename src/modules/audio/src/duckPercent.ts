/** The live duck gain as a whole percentage: how far ducking has pulled the duckable channels
 * (music and ambience) down. `DuckController.gain` is 1 while no one speaks and lower while
 * ducking is active, so the result is 100 at rest. Channel slider settings are not included.
 * @param gain The live duck gain, from 0 to 1.
 * @returns The gain as a rounded percentage.
 * @example
 * ```
 * duckPercent(0.35); // 35
 * ```
 */
export function duckPercent(gain: number): number {
  return Math.round(gain * 100);
}
