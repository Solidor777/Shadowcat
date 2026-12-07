/** A point in viewport CSS pixels. */
export interface ViewportPoint {
  /** The horizontal offset from the viewport's left edge. */
  x: number;
  /** The vertical offset from the viewport's top edge. */
  y: number;
}

/** A width and height in CSS pixels. */
export interface Size {
  /** The width. */
  width: number;
  /** The height. */
  height: number;
}

/** A rectangle in viewport CSS pixels. */
export interface Box {
  /** The left edge. */
  x: number;
  /** The top edge. */
  y: number;
  /** The width. */
  width: number;
  /** The height. */
  height: number;
}

/** The estimate of whether an on-screen keyboard would hide a text field. */
export interface KeyboardEstimate {
  /** Whether the field's bottom edge lies below the keyboard's top edge. */
  covered: boolean;
  /** The y of the field's bottom edge. */
  fieldBottom: number;
  /** The y of the estimated keyboard's top edge. */
  keyboardTop: number;
}

/** The parts of an element a covering-element description is built from. */
export interface ElementParts {
  /** The tag name, in any case. */
  tag: string;
  /** The `data-testid` attribute, or `null` when absent. */
  testId: string | null;
  /** The `class` attribute, or `null` when absent. */
  className: string | null;
}

/** The longest single wheel step, in CSS pixels. */
const MAX_WHEEL_STEP = 400;

/** How far past the nearest edge a wheel step aims, in CSS pixels. */
const WHEEL_OVERSHOOT = 40;

/**
 * Finds the centre of a box.
 * @param box The box.
 * @returns The centre point.
 * @example
 * ```ts
 * centerOf({ x: 10, y: 20, width: 100, height: 40 }); // { x: 60, y: 40 }
 * ```
 */
export function centerOf(box: Box): ViewportPoint {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/**
 * Tests whether a point lies inside a box (left and top edges included, right and bottom excluded).
 * @param point The point.
 * @param box The box.
 * @returns True when the point is inside.
 * @example
 * ```ts
 * insideBox({ x: 5, y: 5 }, { x: 0, y: 0, width: 10, height: 10 }); // true
 * ```
 */
export function insideBox(point: ViewportPoint, box: Box): boolean {
  return point.x >= box.x && point.x < box.x + box.width && point.y >= box.y && point.y < box.y + box.height;
}

/**
 * Tests whether a point lies inside a viewport whose origin is (0, 0).
 * @param point The point.
 * @param viewport The viewport size.
 * @returns True when the point is inside.
 * @example
 * ```ts
 * insideViewport({ x: 1366, y: 10 }, { width: 1366, height: 768 }); // false
 * ```
 */
export function insideViewport(point: ViewportPoint, viewport: Size): boolean {
  return insideBox(point, { x: 0, y: 0, width: viewport.width, height: viewport.height });
}

/**
 * Picks the vertical wheel delta that moves a point toward a viewport.
 * @param point The point to bring into view.
 * @param viewport The viewport size; its origin is (0, 0).
 * @returns Positive when the point is below the viewport, negative when above, 0 when inside; the
 * magnitude is the distance to the nearest edge plus a small overshoot, capped at one wheel step.
 * @example
 * ```ts
 * wheelDeltaToward({ x: 10, y: 800 }, { width: 1366, height: 768 }); // 72
 * ```
 */
export function wheelDeltaToward(point: ViewportPoint, viewport: Size): number {
  if (point.y >= viewport.height) return Math.min(MAX_WHEEL_STEP, point.y - viewport.height + WHEEL_OVERSHOOT);
  if (point.y < 0) return -Math.min(MAX_WHEEL_STEP, -point.y + WHEEL_OVERSHOOT);
  return 0;
}

/**
 * Estimates whether an on-screen keyboard that fills the bottom share of the viewport hides a field.
 * @param field The field's box.
 * @param viewport The viewport size.
 * @param fraction The share of the viewport height the keyboard covers; 0 means no keyboard.
 * @returns The estimate.
 * @example
 * ```ts
 * keyboardOverlap({ x: 0, y: 1000, width: 200, height: 40 }, { width: 834, height: 1194 }, 0.3).covered; // true
 * ```
 */
export function keyboardOverlap(
  field: Box,
  viewport: Size,
  fraction: number,
): KeyboardEstimate {
  const keyboardTop = viewport.height * (1 - fraction);
  const fieldBottom = field.y + field.height;
  return { covered: fraction > 0 && fieldBottom > keyboardTop, fieldBottom, keyboardTop };
}

/**
 * Describes an element the way a covered-control record names the covering element: the tag plus its
 * `data-testid` in double quotes when it has one, else the tag plus its first class.
 * @param parts The element's tag, test id and class attribute.
 * @returns The description, such as `div[data-testid="toast"]` or `div.toast`.
 * @example
 * ```ts
 * describeElement({ tag: "div", testId: null, className: "toast error" }); // "div.toast"
 * ```
 */
export function describeElement(parts: ElementParts): string {
  const tag = parts.tag.toLowerCase();
  if (parts.testId !== null && parts.testId !== "") return `${tag}[data-testid="${parts.testId}"]`;
  const first = (parts.className ?? "").trim().split(/\s+/)[0];
  return first === "" ? tag : `${tag}.${first}`;
}
