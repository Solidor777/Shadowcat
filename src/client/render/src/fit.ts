/** A rectangle in scene units: top-left corner plus size. */
export interface FitRect {
  /** Left edge, scene units. */
  x: number;
  /** Top edge, scene units. */
  y: number;
  /** Width, scene units. */
  w: number;
  /** Height, scene units. */
  h: number;
}

/** A screen viewport size, in pixels. */
export interface FitViewport {
  /** Viewport width, pixels. */
  w: number;
  /** Viewport height, pixels. */
  h: number;
}

/** A camera transform, `screen = scene * scale + offset`. */
export interface FitResult {
  /** Uniform zoom scale. */
  scale: number;
  /** Screen-space x offset, pixels. */
  x: number;
  /** Screen-space y offset, pixels. */
  y: number;
}

/** The smallest zoom scale a fit may produce, so a huge scene never fits to a speck. */
export const FIT_MIN_SCALE = 0.25;
/** The largest zoom scale a fit may produce, so a tiny revealed area never fits to a blur. */
export const FIT_MAX_SCALE = 2.0;
/** Screen pixels kept free on each side of the fitted rectangle. */
export const FIT_MARGIN_PX = 24;

/**
 * The camera transform (`screen = scene * scale + offset`) that shows `rect` inside `viewport`
 * with `FIT_MARGIN_PX` free on each side, centred. The scale is the largest that fits, clamped to
 * `[FIT_MIN_SCALE, FIT_MAX_SCALE]`; a clamped scale keeps `rect` centred and lets it overflow or
 * float in the viewport.
 * @param rect The scene-coordinate rectangle to show (top-left corner plus size).
 * @param viewport The screen viewport size, in pixels.
 * @returns The scale and the screen-space offset `x`/`y`.
 * @example
 * ```ts
 * import { fitTransform } from "@shadowcat/render";
 *
 * fitTransform({ x: 0, y: 0, w: 1000, h: 500 }, { w: 1048, h: 548 }); // { scale: 1, x: 24, y: 24 }
 * ```
 */
export function fitTransform(rect: FitRect, viewport: FitViewport): FitResult {
  const availW = Math.max(viewport.w - 2 * FIT_MARGIN_PX, 1);
  const availH = Math.max(viewport.h - 2 * FIT_MARGIN_PX, 1);
  // A zero-size side divides to Infinity, which the clamp turns into FIT_MAX_SCALE.
  const raw = Math.min(availW / rect.w, availH / rect.h);
  const scale = Math.min(FIT_MAX_SCALE, Math.max(FIT_MIN_SCALE, raw));
  return {
    scale,
    x: viewport.w / 2 - (rect.x + rect.w / 2) * scale,
    y: viewport.h / 2 - (rect.y + rect.h / 2) * scale,
  };
}
