import type { CameraTransform } from "@shadowcat/render";

/** How far inside the viewport edge an arrow sits, in pixels. */
const ARROW_INSET_PX = 22;

/** A token's centre and size, in scene units. */
export interface EdgeArrowBox {
  /** The token's document id. */
  id: string;
  /** Centre x, scene units. */
  x: number;
  /** Centre y, scene units. */
  y: number;
  /** Width, scene units. */
  w: number;
  /** Height, scene units. */
  h: number;
}

/** A viewport size, in pixels. */
export interface EdgeArrowViewport {
  /** Width, pixels. */
  w: number;
  /** Height, pixels. */
  h: number;
}

/** One edge arrow: where it sits and which way it points. */
export interface EdgeArrow {
  /** The id of the token the arrow points to. */
  id: string;
  /** The direction from the viewport centre to the token, in radians (0 = right, clockwise, y down). */
  angle: number;
  /** Arrow x, in viewport pixels. */
  x: number;
  /** Arrow y, in viewport pixels. */
  y: number;
}

/**
 * The arrows that point to boxes lying wholly outside the viewport. A box's screen rectangle comes
 * from the camera mapping `screen = scene * scale + offset`. Each arrow sits where the line from
 * the viewport centre to the box's centre meets the viewport rectangle shrunk by 22px on every
 * side. A box that is at least partly on screen gets no arrow.
 * @param boxes Each token's centre and size, in scene units.
 * @param transform The camera transform.
 * @param viewport The viewport size, in pixels.
 * @returns One arrow per box that is wholly off screen, in input order.
 * @example
 * ```ts
 * import { edgeArrows } from "./edgeArrows";
 *
 * edgeArrows([{ id: "t1", x: 1000, y: 300, w: 50, h: 50 }], { x: 0, y: 0, scale: 1 }, { w: 800, h: 600 });
 * // [{ id: "t1", angle: 0, x: 778, y: 300 }]
 * ```
 */
export function edgeArrows(boxes: readonly EdgeArrowBox[], transform: CameraTransform, viewport: EdgeArrowViewport): EdgeArrow[] {
  const cx = viewport.w / 2;
  const cy = viewport.h / 2;
  const reachX = Math.max(0, cx - ARROW_INSET_PX);
  const reachY = Math.max(0, cy - ARROW_INSET_PX);
  const out: EdgeArrow[] = [];
  for (const box of boxes) {
    const sx = box.x * transform.scale + transform.x;
    const sy = box.y * transform.scale + transform.y;
    const halfW = (box.w * transform.scale) / 2;
    const halfH = (box.h * transform.scale) / 2;
    const outside = sx + halfW < 0 || sx - halfW > viewport.w || sy + halfH < 0 || sy - halfH > viewport.h;
    if (!outside) continue;
    const dx = sx - cx;
    const dy = sy - cy;
    // Scale the direction until it touches the nearer of the two inset edges. A zero component
    // never limits the scale, and at a zero-size viewport both reaches are 0, which puts the arrow
    // at the centre (0 / 0 would be NaN).
    const t = Math.min(dx === 0 ? Infinity : reachX / Math.abs(dx), dy === 0 ? Infinity : reachY / Math.abs(dy));
    out.push({ id: box.id, angle: Math.atan2(dy, dx), x: cx + dx * t, y: cy + dy * t });
  }
  return out;
}
