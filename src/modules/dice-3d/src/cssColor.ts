/** Converts any CSS color the browser understands (hex, `rgb()`, `hsl()`, a named color, or a
 * `var(--token)` reference) to the `#rrggbb` form an `<input type="color">` accepts, by reading the colour
 * the browser computes for it. The overlay resolves the die colours through this same function, so the
 * swatch and the dice agree.
 * @param value A CSS color value, such as a theme token's value.
 * @param fallback The value returned when the browser cannot resolve `value` (not a colour, or no DOM).
 * @returns The colour as lower-case `#rrggbb`, or `fallback`.
 * @example
 * ```ts
 * cssColorToHex("rgb(23, 23, 31)", "#000000"); // "#17171f"
 * ```
 */
export function cssColorToHex(value: string, fallback: string): string {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") return fallback;
  const probe = document.createElement("span");
  probe.style.color = value;
  // A value the browser rejects leaves the style empty; the computed colour would then be the inherited one.
  if (probe.style.color === "") return fallback;
  probe.style.display = "none";
  document.body.appendChild(probe);
  const computed = getComputedStyle(probe).color;
  document.body.removeChild(probe);
  const parts = /^rgba?\(\s*(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)/.exec(computed);
  if (!parts) return fallback;
  return "#" + [parts[1], parts[2], parts[3]].map((c) => Math.round(Number(c)).toString(16).padStart(2, "0")).join("");
}
