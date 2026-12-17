/** Parses a `#rgb` or `#rrggbb` colour into its three channels, each 0 to 1.
 * @param hex The colour.
 * @returns The red, green and blue channels.
 * @example
 * ```ts
 * parseHex("#ff8000"); // [1, 0.5019607843137255, 0]
 * ```
 */
function parseHex(hex: string): [number, number, number] {
  const digits = hex.replace("#", "");
  const full = digits.length === 3 ? digits.replace(/./g, (c) => c + c) : digits;
  const value = parseInt(full, 16);
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}

/** The relative luminance of a colour, 0 (black) to 1 (white).
 * Source: WCAG 2.1, "relative luminance" (sRGB channels linearised, then weighted 0.2126 / 0.7152 / 0.0722).
 * @param hex The colour, `#rgb` or `#rrggbb`.
 * @returns The luminance.
 * @example
 * ```ts
 * relativeLuminance("#ffffff"); // 1
 * ```
 */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The contrast ratio of two colours, 1 (equal) to 21 (black on white). Source: WCAG 2.1, "contrast ratio".
 * @param a One colour.
 * @param b The other colour.
 * @returns The ratio.
 * @example
 * ```ts
 * contrastRatio("#000000", "#ffffff"); // 21
 * ```
 */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The dark number colour used on light dice; pure black, so the weakest contrast, on a mid-grey body, is still above 4.5. */
const DARK_NUMBER = "#000000";
/** The light number colour used on dark dice. */
const LIGHT_NUMBER = "#ffffff";

/** The number colour that reads best on a die body: whichever of near-black and white has the higher
 * contrast ratio against it, so light numbers sit on dark dice and dark numbers on light dice.
 * @param bodyColor The die's body colour, `#rgb` or `#rrggbb`.
 * @returns `#000000` or `#ffffff`.
 * @example
 * ```ts
 * readableNumberColor("#202830"); // "#ffffff"
 * ```
 */
export function readableNumberColor(bodyColor: string): string {
  return contrastRatio(bodyColor, DARK_NUMBER) >= contrastRatio(bodyColor, LIGHT_NUMBER) ? DARK_NUMBER : LIGHT_NUMBER;
}

/** The colours a lit face is filled with; the one farthest from the die's own colour is used. */
const HIGHLIGHT_CHOICES = ["#ffd23f", "#7df9ff"] as const;

/** The fill colour of the face that holds a die's result: of the warm and the cool highlight, the one
 * farther from the body colour in RGB distance, so the lit face stands out from its neighbours on a
 * yellow die as much as on a blue or white one.
 * @param bodyColor The die's body colour, `#rgb` or `#rrggbb`.
 * @returns The highlight colour as `#rrggbb`.
 * @example
 * ```ts
 * highlightColorFor("#2d6ee8"); // "#ffd23f"
 * ```
 */
export function highlightColorFor(bodyColor: string): string {
  const body = parseHex(bodyColor);
  const distance = (choice: string): number => {
    const c = parseHex(choice);
    return Math.hypot(c[0] - body[0], c[1] - body[1], c[2] - body[2]);
  };
  return HIGHLIGHT_CHOICES.reduce((best, choice) => (distance(choice) > distance(best) ? choice : best));
}
