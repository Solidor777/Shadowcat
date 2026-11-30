/** Parses an elevation input's raw string: empty means "absent" (ground for a light, an
 * unbounded end for a wall band); a finite number is the value; anything else is ignored
 * (never dispatch a NaN).
 * @param raw The input's raw string value.
 * @returns The parsed elevation, `null` for absent, or `undefined` for "ignore this edit".
 * @example
 * ```
 * parseElevation("");    // null  (absent)
 * parseElevation("2.5"); // 2.5
 * parseElevation("abc"); // undefined — no write
 * ```
 */
export function parseElevation(raw: string): number | null | undefined {
  if (raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}
