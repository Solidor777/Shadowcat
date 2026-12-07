// Framework-neutral, DOM-free placement model for floating cards (tour step cards, the tour offer and
// hint, notices, and cards a module adds). A card is anchored to one of nine screen spots or to one of
// eight spots around a named element; `placeCard` turns an anchor, the card's size and the viewport
// into the card's top-left corner. The model is shared so every floating card follows one rule.

import { z } from "zod";

/** One of the nine spots of a 3x3 grid laid over the screen: `"<row>-<column>"` with row
 * `top | middle | bottom` and column `left | middle | right`, plus the single centre spot. */
export type ScreenSpot =
  | "top-left"
  | "top-middle"
  | "top-right"
  | "middle-left"
  | "centre"
  | "middle-right"
  | "bottom-left"
  | "bottom-middle"
  | "bottom-right";

/** One of the eight spots around an element: the screen grid laid around the element with the
 * centre cell (the element itself) removed. `"middle-left"` puts the card just left of the element,
 * centred on it; `"top-left"` puts it above and left of the element's corner. */
export type ElementSpot = Exclude<ScreenSpot, "centre">;

/** A length an author writes: a number of CSS pixels, `"<n>px"`, or `"<n>em"` where one em is the
 * page's root font size (so it follows the user's text-size setting). */
export type CardLength = number | `${number}px` | `${number}em`;

/** The x and y offsets of a placement. An omitted axis takes its default: `DEFAULT_EDGE_OFFSET` on an
 * axis where the spot sits at an edge, `0` on an axis where the spot is centred. */
export interface CardOffset {
  /** Horizontal offset. On a left or right spot it is the gap between the card's edge and the screen's
   * or element's edge; on a middle (centred) column it shifts the card right (negative: left) from
   * the centred position. */
  x?: CardLength;
  /** Vertical offset. On a top or bottom spot it is the gap between the card's edge and the screen's
   * or element's edge; on a middle (centred) row it shifts the card down (negative: up) from the
   * centred position. */
  y?: CardLength;
}

/** A named element a card is anchored to, and the spot around it. */
export interface ElementAnchor {
  /** The element's `data-tour` anchor id (see `TOUR_ANCHOR_ATTR`). */
  id: string;
  /** Where around the element the card sits. */
  spot: ElementSpot;
  /** When `true` the card sits inside the element's box at `spot` (a corner or an edge of the box)
   * instead of around it; the stack grows toward the element's centre. Absent or `false`: the card
   * sits outside the element. */
  inside?: boolean;
}

/** Where a floating card goes. Without `element` the card sits at `screen`. With `element` it sits at
 * that spot around the element, flips to the opposite side when the first side has no room, and uses
 * `screen` when the element is not on screen. An element anchor with `inside` puts the card within the
 * element's box instead of beside it. Either way the card stays fully on screen. With
 * `compact`, the phone layout (viewport under 48rem) uses that second placement instead. */
export interface CardPlacement {
  /** The screen spot: the anchor itself, or the fallback when `element` is not on screen. */
  screen: ScreenSpot;
  /** The element anchor; absent for a card anchored to the screen. */
  element?: ElementAnchor;
  /** Optional offsets; see `CardOffset`. */
  offset?: CardOffset;
  /** A second placement used in the phone (compact) layout in place of this one; it has no
   * `compact` of its own. Absent: the card uses this placement on every layout. */
  compact?: Omit<CardPlacement, "compact">;
}

/** A rectangle in viewport pixels. */
export interface Box {
  /** Distance from the viewport's left edge. */
  left: number;
  /** Distance from the viewport's top edge. */
  top: number;
  /** Width. */
  width: number;
  /** Height. */
  height: number;
}

/** A width and height in pixels. */
export type Size = Pick<Box, "width" | "height">;

/** The default offset, in em, on an axis where the spot sits at an edge. */
export const DEFAULT_EDGE_OFFSET: CardLength = "0.75em";

/** Every screen spot, for validation and for authors listing the choices. */
export const SCREEN_SPOTS: readonly ScreenSpot[] = [
  "top-left",
  "top-middle",
  "top-right",
  "middle-left",
  "centre",
  "middle-right",
  "bottom-left",
  "bottom-middle",
  "bottom-right",
];

/** Every element spot. */
export const ELEMENT_SPOTS: readonly ElementSpot[] = SCREEN_SPOTS.filter((s): s is ElementSpot => s !== "centre");

/** Zod schema for `ScreenSpot`. */
export const ScreenSpotSchema: z.ZodType<ScreenSpot> = z.enum(SCREEN_SPOTS as [ScreenSpot, ...ScreenSpot[]]);

/** Zod schema for `ElementSpot`. */
export const ElementSpotSchema: z.ZodType<ElementSpot> = z.enum(ELEMENT_SPOTS as [ElementSpot, ...ElementSpot[]]);

/** Zod schema for `CardLength`: a finite number, or a decimal followed by `px` or `em`. */
export const CardLengthSchema: z.ZodType<CardLength> = z.union([
  z.number().finite(),
  z.string().regex(/^-?(\d+\.?\d*|\.\d+)(px|em)$/),
]) as z.ZodType<CardLength>;

/** Zod schema for `CardOffset`; strict, so an unknown key is rejected. */
export const CardOffsetSchema: z.ZodType<CardOffset> = z
  .object({ x: CardLengthSchema.optional(), y: CardLengthSchema.optional() })
  .strict();

/** The placement a card uses on the current layout: its `compact` placement on the phone layout when
 * it gives one, otherwise its own.
 * @param placement The card's placement.
 * @param compact Whether the layout is compact (the phone layout).
 * @returns The placement to resolve, without a `compact` member.
 * @example
 * ```ts
 * import { placementForLayout } from "@shadowcat/core";
 *
 * const placement = { screen: "top-left" as const, compact: { screen: "bottom-middle" as const } };
 * placementForLayout(placement, true); // { screen: "bottom-middle" }
 * placementForLayout(placement, false); // { screen: "top-left" }
 * ```
 */
export function placementForLayout(placement: CardPlacement, compact: boolean): Omit<CardPlacement, "compact"> {
  if (compact && placement.compact !== undefined) return placement.compact;
  const { compact: _compact, ...own } = placement;
  return own;
}

/** An element anchor with its box measured. */
export interface ResolvedElement {
  /** Where around the element the card sits. */
  spot: ElementSpot;
  /** Whether the card sits inside the element's box; see `ElementAnchor.inside`. */
  inside?: boolean;
  /** The element's box in viewport pixels; `null` when the element is not mounted. */
  box: Box | null;
}

/** A placement with its element already looked up: the geometry `placeCard` needs. */
export interface ResolvedPlacement {
  /** The screen spot: the anchor, or the fallback when the element is not on screen. */
  screen: ScreenSpot;
  /** The element's spot and measured box; `box` is `null` when the element is not mounted. */
  element?: ResolvedElement;
  /** Optional offsets. */
  offset?: CardOffset;
  /** Pixels added to the vertical offset by cards ahead of this one in the same stack; see
   * `CardStacks`. Defaults to `0`. */
  stackOffset?: number;
}

/** Converts a length to pixels.
 * @param length The length an author wrote.
 * @param emPx The page's root font size in pixels.
 * @returns The length in pixels.
 * @example
 * ```ts
 * import { lengthToPx } from "@shadowcat/core";
 *
 * lengthToPx("1em", 16); // 16
 * lengthToPx("12px", 16); // 12
 * lengthToPx(8, 16); // 8
 * ```
 */
export function lengthToPx(length: CardLength, emPx: number): number {
  if (typeof length === "number") return length;
  return length.endsWith("em") ? parseFloat(length) * emPx : parseFloat(length);
}

/** A spot's position in the 3x3 grid. */
interface GridCell {
  /** `-1` top, `0` middle, `1` bottom. */
  row: -1 | 0 | 1;
  /** `-1` left, `0` middle, `1` right. */
  col: -1 | 0 | 1;
}

/** The row and column of a spot.
 * @param spot A screen or element spot.
 * @returns The row (`-1` top, `0` middle, `1` bottom) and column (`-1` left, `0` middle, `1` right).
 * @example
 * ```ts
 * // private helper of `placeCard`
 * ```
 */
function cell(spot: ScreenSpot): GridCell {
  if (spot === "centre") return { row: 0, col: 0 };
  const [r, c] = spot.split("-");
  return {
    row: r === "top" ? -1 : r === "bottom" ? 1 : 0,
    col: c === "left" ? -1 : c === "right" ? 1 : 0,
  };
}

/** Clamps `value` into `[min, max]`, favouring `min` when the range is empty.
 * @param value The value to clamp.
 * @param min The lower bound.
 * @param max The upper bound.
 * @returns The clamped value.
 * @example
 * ```ts
 * // private helper of `placeCard`
 * ```
 */
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

/** Whether a box has area inside the viewport.
 * @param box The element's box, or `null`.
 * @param viewport The viewport size.
 * @returns `true` when the box has positive area and overlaps the viewport.
 * @example
 * ```ts
 * // private helper of `placeCard`
 * ```
 */
function onScreen(box: Box | null, viewport: Size): box is Box {
  return (
    box !== null &&
    box.width > 0 &&
    box.height > 0 &&
    box.left < viewport.width &&
    box.left + box.width > 0 &&
    box.top < viewport.height &&
    box.top + box.height > 0
  );
}

/** Places one axis of a card around an element: the side the spot names, or the opposite side when
 * the named side leaves the card off screen.
 * @param side `-1` before the element (left or above), `1` after it, `0` centred on it.
 * @param start The element's start edge on this axis.
 * @param extent The element's length on this axis.
 * @param card The card's length on this axis.
 * @param offset The gap (or, when centred, the shift) in pixels.
 * @param limit The viewport's length on this axis.
 * @returns The card's start coordinate on this axis.
 * @example
 * ```ts
 * // private helper of `placeCard`
 * ```
 */
function aroundAxis(side: -1 | 0 | 1, start: number, extent: number, card: number, offset: number, limit: number): number {
  if (side === 0) return start + extent / 2 - card / 2 + offset;
  const before = start - offset - card;
  const after = start + extent + offset;
  const first = side < 0 ? before : after;
  const other = side < 0 ? after : before;
  return first >= 0 && first + card <= limit ? first : other;
}

/** Places one axis of a card inside an element: an edge spot measures the offset from the element's
 * matching edge into the element, a centred spot centres on the element and shifts by the offset.
 * @param side `-1` the start edge (left or top), `1` the end edge, `0` centred.
 * @param start The element's start edge on this axis.
 * @param extent The element's length on this axis.
 * @param card The card's length on this axis.
 * @param offset The gap from the edge (or, when centred, the shift) in pixels.
 * @returns The card's start coordinate on this axis.
 * @example
 * ```ts
 * // private helper of `placeCard`
 * ```
 */
function insideAxis(side: -1 | 0 | 1, start: number, extent: number, card: number, offset: number): number {
  if (side === 0) return start + extent / 2 - card / 2 + offset;
  return side < 0 ? start + offset : start + extent - offset - card;
}

/** Places a card from its anchor, its size and the viewport.
 *
 * A screen anchor insets the card by the offset from the named edge (a gap between the card's edge
 * and the screen's edge) and shifts it by the offset on a centred axis. An element anchor puts the
 * card outside the element by the offset (a gap between the card's edge and the element's edge) and
 * shifts it by the offset on a centred axis. When the first side of an element leaves the card off
 * screen on an axis, that axis uses the opposite side. With no element, or an element that is not
 * on screen, the screen anchor applies. An element anchor with `inside` puts the card within the element's
 * box: an edge spot leaves the offset between the card's edge and the element's matching edge, and the
 * stack offset pushes the card toward the element's centre. The result is kept fully on screen.
 * @param placement The anchor, with the element's box already measured.
 * @param card The card's measured size.
 * @param viewport The viewport size.
 * @param emPx The page's root font size in pixels, the value of one em.
 * @returns The card's top-left corner in viewport pixels.
 * @example
 * ```ts
 * import { placeCard } from "@shadowcat/core";
 *
 * // 1em (16px) between the card's bottom and the screen's bottom.
 * const corner = placeCard(
 *   { screen: "bottom-middle", offset: { y: "1em" } },
 *   { width: 200, height: 80 },
 *   { width: 1000, height: 800 },
 *   16,
 * );
 * // corner is { left: 400, top: 704 }
 *
 * // Inside the element's bottom-right corner, 0.75em (12px) from its right and bottom edges.
 * const inner = placeCard(
 *   { screen: "bottom-right", element: { spot: "bottom-right", inside: true, box: { left: 100, top: 50, width: 800, height: 600 } } },
 *   { width: 200, height: 80 },
 *   { width: 1000, height: 800 },
 *   16,
 * );
 * // inner is { left: 688, top: 558 }
 * ```
 */
export function placeCard(placement: ResolvedPlacement, card: Size, viewport: Size, emPx: number): Pick<Box, "left" | "top"> {
  const edge = lengthToPx(DEFAULT_EDGE_OFFSET, emPx);
  const stack = placement.stackOffset ?? 0;
  const element = placement.element !== undefined && onScreen(placement.element.box, viewport) ? placement.element : null;
  const { row, col } = cell(element !== null ? element.spot : placement.screen);
  const offX = placement.offset?.x !== undefined ? lengthToPx(placement.offset.x, emPx) : col === 0 ? 0 : edge;
  const offY = (placement.offset?.y !== undefined ? lengthToPx(placement.offset.y, emPx) : row === 0 ? 0 : edge) + stack;
  let left: number;
  let top: number;
  if (element !== null) {
    const box = element.box as Box;
    if (element.inside === true) {
      left = insideAxis(col, box.left, box.width, card.width, offX);
      top = insideAxis(row, box.top, box.height, card.height, offY);
    } else {
      left = aroundAxis(col, box.left, box.width, card.width, offX, viewport.width);
      top = aroundAxis(row, box.top, box.height, card.height, offY, viewport.height);
    }
  } else {
    left = col < 0 ? offX : col > 0 ? viewport.width - card.width - offX : (viewport.width - card.width) / 2 + offX;
    top = row < 0 ? offY : row > 0 ? viewport.height - card.height - offY : (viewport.height - card.height) / 2 + offY;
  }
  return {
    left: clamp(left, 0, viewport.width - card.width),
    top: clamp(top, 0, viewport.height - card.height),
  };
}
