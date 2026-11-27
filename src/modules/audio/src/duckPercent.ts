/** The music's current level as a whole percentage of full volume.
 * `DuckController.gain` is the live gain: 1 while no one speaks, lower while ducking pulls
 * the music down, so the result is 100 at rest.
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
