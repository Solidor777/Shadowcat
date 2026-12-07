/** Transient location-ping animation. Each ping expands an outline ring from
 * `PING_START_RADIUS` to `PING_RADIUS` and fades from opaque to transparent over `PING_MS`, then drops. Pure +
 * headless-testable; the engine ticker drives `tick` and feeds the result to the backend. */
/** Total ping lifetime, in ms — a ping is dropped once its age reaches this. */
const PING_MS = 2000;
/** Outline radius, in scene (px) units, at full expansion (`age === PING_MS`). */
const PING_RADIUS = 60;
/** Outline radius, in scene (px) units, at spawn (`age === 0`). A ring of 24 is 48 across, about half a
 * default 100-unit grid cell, so the first frame is a ring a viewer notices rather than a dot that
 * grows from nothing. */
export const PING_START_RADIUS = 24;
/** Width, in scene (px) units, of the ping ring stroke. */
export const PING_RING_WIDTH = 4;
/** Width, in scene (px) units, of the dark outline stroked under the ping ring so the ring stays
 * legible on light maps; wider than the ring, so one unit shows on each side. */
export const PING_OUTLINE_WIDTH = 6;
/** Outline opacity at spawn, scaled by the ring's own fade. */
export const PING_OUTLINE_ALPHA = 0.6;
/** Outline color, packed `0xRRGGBB`: black, the one colour that contrasts with every map. */
export const PING_OUTLINE_COLOR = 0x000000;

/** One ping's current draw state: scene-coord center, current outline radius, and alpha. */
export interface PingRing {
  /** Ping center's scene x-coordinate. */
  x: number;
  /** Ping center's scene y-coordinate. */
  y: number;
  /** Current outline radius, in scene (px) units — `PING_START_RADIUS` at spawn, `PING_RADIUS` at expiry. */
  radius: number;
  /** Current opacity, `[0,1]` — `1` at spawn, `0` at expiry. */
  alpha: number;
}

/**
 * Tracks in-flight ping rings and advances them each frame. Holds no reference to a
 * backend or store — `RenderEngine.start()` drives `tick` from its ticker callback and
 * feeds the returned specs to `DisplayBackend.drawPings` (`SceneToolHost.addPing` forwards
 * to `add`).
 * @example
 * ```ts
 * import { PingView } from "@shadowcat/render";
 *
 * const pings = new PingView();
 * pings.add(10, 20);
 * pings.tick(16); // one live ring, radius/alpha just past their initial values
 * ```
 */
export class PingView {
  /** Every in-flight (unexpired) ping, oldest first. */
  private pings: {
    /** Ping center's scene x-coordinate. */
    x: number;
    /** Ping center's scene y-coordinate. */
    y: number;
    /** Accumulated elapsed time, in ms, since this ping was added. */
    age: number;
  }[] = [];

  /**
   * Spawns a ping at scene `(x,y)`, age 0.
   * @param x The ping's scene x-coordinate.
   * @param y The ping's scene y-coordinate.
   * @example
   * ```ts
   * import { PingView } from "@shadowcat/render";
   *
   * const pings = new PingView();
   * pings.add(10, 20);
   * ```
   */
  add(x: number, y: number): void {
    this.pings.push({ x, y, age: 0 });
  }

  /**
   * Advances every tracked ping's age by `dtMs`, drops any that have reached `PING_MS`
   * (2000ms) of age, and returns the live ring specs — radius grows linearly
   * `PING_START_RADIUS` → `PING_RADIUS` and alpha fades linearly `1` → `0` over that same span. Returns `[]`
   * once every ping has expired. The caller (`RenderEngine.start()`'s ticker callback)
   * redraws every frame while the result is non-empty, plus exactly one more frame right
   * after it goes from non-empty to empty, to send a final clearing draw — it does not
   * redraw on every subsequent idle frame.
   * @param dtMs Milliseconds elapsed since the previous `tick` call.
   * @returns The currently-live rings, oldest first.
   * @example
   * ```ts
   * import { PingView } from "@shadowcat/render";
   *
   * const pings = new PingView();
   * pings.add(0, 0);
   * pings.tick(2000); // [] — the ping has fully faded and is dropped
   * ```
   */
  tick(dtMs: number): PingRing[] {
    for (const p of this.pings) p.age += dtMs;
    this.pings = this.pings.filter((p) => p.age < PING_MS);
    return this.pings.map((p) => {
      const t = p.age / PING_MS; // 0 → 1
      return { x: p.x, y: p.y, radius: PING_START_RADIUS + (PING_RADIUS - PING_START_RADIUS) * t, alpha: 1 - t };
    });
  }
}
