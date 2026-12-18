import type { WireDieKind } from "@shadowcat/core";

/** The text a label reads as when the die is turned half a turn: the digits in reverse order, each
 * turned (6 becomes 9, 9 becomes 6; the other digits read the same either way up). A label with any
 * other character has no such reading.
 * @param label The label as drawn.
 * @returns The label upside down, or `null` when it holds a character other than a digit.
 * @example
 * ```ts
 * turnedLabel("68"); // "89"
 * ```
 */
export function turnedLabel(label: string): string | null {
  if (!/^[0-9]+$/.test(label)) return null;
  return [...label]
    .reverse()
    .map((c) => (c === "6" ? "9" : c === "9" ? "6" : c))
    .join("");
}

/** Whether a die can show `label`'s upside-down reading as a different label of its own. Such a
 * label is underlined, so 6 and 9 (and 66 and 99, 68 and 89, 86 and 98) are told apart on a die that
 * has both, and no label that cannot be mistaken (a 6 on a d6, or 69, which reads the same turned) is marked.
 * @param label The label to draw.
 * @param kind The die's face space: every label the die can show.
 * @param labels The labels of a `Faces` die, in face order (unused for a numeric die).
 * @returns `true` when the label gets an underline.
 * @example
 * ```ts
 * needsUnderline("6", { Numeric: { min: 1, max: 20 } }, []); // true
 * needsUnderline("6", { Numeric: { min: 1, max: 6 } }, []); // false
 * ```
 */
export function needsUnderline(label: string, kind: WireDieKind, labels: readonly string[]): boolean {
  const turned = turnedLabel(label);
  if (turned === null || turned === label) return false;
  if ("Numeric" in kind) {
    const n = Number(turned);
    return String(n) === turned && n >= kind.Numeric.min && n <= kind.Numeric.max;
  }
  return labels.includes(turned);
}
