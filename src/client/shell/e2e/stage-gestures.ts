import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

/** A point: stage-canvas-local pixels (the canvas's own top-left is the origin) for the pixel
 * gestures, scene units for the `...At` gestures and `canvasPoint`. */
export interface ScenePoint {
  /** Distance right of the canvas's left edge. */
  x: number;
  /** Distance below the canvas's top edge. */
  y: number;
}

/** Makes a tool-rail tool the active one. A rail button toggles, so a click on the tool that is
 * already active would clear it; the click happens only when the button is not pressed.
 * @param page - The page whose tool rail to use.
 * @param id - The tool id, as in the button's `tool-<id>` test id.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await activateTool(page, "select");
 * ```
 */
export async function activateTool(page: Page, id: string): Promise<void> {
  const button = page.getByTestId(`tool-${id}`);
  if ((await button.getAttribute("aria-pressed")) !== "true") await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
}

/** The stage canvas element.
 * @param page - The page whose stage to address.
 * @returns The canvas locator.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await stageCanvas(page).click({ position: { x: 10, y: 10 } });
 * ```
 */
export function stageCanvas(page: Page): Locator {
  return page.getByTestId("stage-canvas");
}

/** Clicks a scene coordinate on the stage canvas.
 *
 * Addresses the canvas as an ELEMENT rather than converting to page coordinates, so the gesture
 * inherits the actionability wait: the canvas must be visible, hold a bounding box unchanged
 * across consecutive frames, and be the element that receives the event. Opening or closing a
 * docked panel resizes the canvas, and a coordinate computed from a box read before that resize
 * settles lands somewhere else — on a host slow enough to finish the relayout first the gesture
 * happens to land correctly, so the defect is invisible exactly where a software-rendered suite
 * runs and surfaces the moment rendering gets faster.
 * @param page - The page whose stage is clicked.
 * @param at - The point in canvas-local coordinates.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await clickScene(page, { x: 210, y: 310 });
 * ```
 */
export async function clickScene(page: Page, at: ScenePoint): Promise<void> {
  await stageCanvas(page).click({ position: { x: at.x, y: at.y } });
}

/** Double-clicks a scene coordinate on the stage canvas. Element-relative for the same reason as
 * `clickScene` — see its doc.
 * @param page - The page whose stage is double-clicked.
 * @param at - The point in canvas-local coordinates.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await dblclickScene(page, { x: 610, y: 310 });
 * ```
 */
export async function dblclickScene(page: Page, at: ScenePoint): Promise<void> {
  await stageCanvas(page).dblclick({ position: { x: at.x, y: at.y } });
}

/** Hovers `anchor` as an ELEMENT-relative gesture, then returns the canvas's settled page-space
 * origin.
 *
 * Playwright's pointer primitives (`Mouse.move`, `Mouse.down`, `Mouse.up`) take page coordinates
 * and carry no actionability wait, so a drag or a press-and-poll cannot be expressed
 * element-relatively end to end and must convert. The hover is what makes the conversion sound:
 * it waits for the canvas to be visible, stable across consecutive frames, and hit-testable, so
 * the box read after it describes a settled layout. It also leaves the pointer exactly where the
 * gesture starts, which is where a press wants it.
 *
 * INVARIANT: the origin is only reachable through this function, so no caller can convert
 * canvas-local coordinates from a box read before the layout settled — which is the defect the
 * hover exists to prevent, and which no assertion downstream can detect (the gesture lands on
 * whatever the stale offset points at, silently doing nothing).
 * @param page - The page whose stage to measure.
 * @param anchor - Where the pointer should rest, in canvas-local coordinates.
 * @returns The canvas's top-left in page coordinates.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * const origin = await sceneOrigin(page, { x: 100, y: 100 });
 * await page.mouse.down();
 * ```
 */
export async function sceneOrigin(page: Page, anchor: ScenePoint): Promise<ScenePoint> {
  const canvas = stageCanvas(page);
  await canvas.hover({ position: { x: anchor.x, y: anchor.y } });
  const box = await canvas.boundingBox();
  expect(box, "the stage canvas must be laid out before a pointer gesture").not.toBeNull();
  return { x: box!.x, y: box!.y };
}

/** The canvas's own center in canvas-local coordinates, measured after the layout settles.
 * @param page - The page whose stage to measure.
 * @returns The center point, in canvas-local coordinates.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await clickScene(page, await sceneCenter(page));
 * ```
 */
export async function sceneCenter(page: Page): Promise<ScenePoint> {
  const canvas = stageCanvas(page);
  // Hovering with no position targets the element's own centre, which is the point being
  // measured — and it is an ACTION, so it carries the same actionability wait `sceneOrigin`
  // relies on. A visibility assertion alone would not: it admits a box still resizing, and a
  // half-width canvas yields a centre that is not the centre, which is the defect this module
  // exists to close rather than a weaker version of it.
  await canvas.hover();
  const box = await canvas.boundingBox();
  expect(box, "the stage canvas must be laid out before it can be measured").not.toBeNull();
  return { x: box!.width / 2, y: box!.height / 2 };
}

/** Converts a scene point to canvas-local pixels through the camera the stage host reports
 * (`data-camera-center`, the scene point at the canvas centre, and `data-camera-scale`). The
 * camera fits the map on load, so scene units and canvas pixels no longer coincide; a spec that
 * aims at a scene coordinate converts it here.
 * @param page - The page whose stage to read.
 * @param at - The scene point, in scene units.
 * @returns The same point in canvas-local pixels.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await clickScene(page, await sceneToCanvas(page, { x: 5100, y: 5100 }));
 * ```
 */
export async function sceneToCanvas(page: Page, at: ScenePoint): Promise<ScenePoint> {
  const half = await sceneCenter(page);
  const host = page.locator(".stage-host");
  const [cx, cy] = ((await host.getAttribute("data-camera-center")) ?? "0,0").split(",").map(Number);
  const scale = Number(await host.getAttribute("data-camera-scale"));
  return { x: half.x + (at.x - cx) * scale, y: half.y + (at.y - cy) * scale };
}

/** Where a framed page maps scene points: canvas-local pixel = `origin` + scene point * `scale`. */
interface StageFrame {
  /** The canvas-local pixel the scene origin sits at. */
  origin: ScenePoint;
  /** Canvas pixels per scene unit. */
  scale: number;
}

/** The frame each page was last framed to. */
const frames = new WeakMap<Page, StageFrame>();

/** The zoom ceiling `frameStage` aims under: it zooms to the largest wheel-reachable scale that
 * does not exceed this, so a spec's authored geometry never lands outside a canvas it fit in at
 * one canvas pixel per scene unit. */
const FRAME_TARGET_SCALE = 1;
/** Scale change of one wheel notch on the stage (`Stage`'s wheel handler). */
const WHEEL_STEP = 1.1;

/** Puts the scene origin at a known canvas pixel and the scale near one canvas pixel per scene
 * unit, using the stage's own wheel zoom and drag pan, so a spec can address scene coordinates
 * after the camera has fitted the map on load. It waits for that fit first (the scale leaves its
 * initial 1), zooms by whole wheel notches to the largest scale not above 1, then drags the map
 * until the origin sits at `origin`. The frame is remembered for `canvasPoint` and the `...At`
 * gestures; call it again after anything that rebuilds the stage or moves the camera. No tool may
 * be claiming canvas drags when it runs.
 * @param page - The page whose stage to frame.
 * @param origin - The canvas-local pixel the scene origin should land on; the canvas corner by default.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await frameStage(page);
 * await clickAt(page, { x: 210, y: 310 });
 * ```
 */
export async function frameStage(page: Page, origin: ScenePoint = { x: 0, y: 0 }): Promise<void> {
  const host = page.locator(".stage-host");
  const scaleOf = async (): Promise<number> => Number(await host.getAttribute("data-camera-scale"));
  await expect.poll(scaleOf, { message: "the camera fits the map on load" }).not.toBe(1);
  const half = await sceneCenter(page);
  const fitted = await scaleOf();
  const notches = Math.floor(Math.log(FRAME_TARGET_SCALE / fitted) / Math.log(WHEEL_STEP) + 1e-9);
  for (let i = 0; i < Math.abs(notches); i++) await page.mouse.wheel(0, notches > 0 ? -100 : 100);
  const zoomed = fitted * WHEEL_STEP ** notches;
  await expect.poll(scaleOf, { message: "the wheel zoom settles" }).toBeCloseTo(zoomed, 3);
  const scale = await scaleOf();
  const offsetOf = async (): Promise<ScenePoint> => {
    const [cx, cy] = ((await host.getAttribute("data-camera-center")) ?? "0,0").split(",").map(Number);
    return { x: half.x - cx * scale, y: half.y - cy * scale };
  };
  for (let guard = 0; guard < 12; guard++) {
    const at = await offsetOf();
    const dx = origin.x - at.x;
    const dy = origin.y - at.y;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) break;
    // One drag covers at most 1.6 half-canvases, so both pointer ends stay inside the element.
    const stepX = Math.sign(dx) * Math.min(Math.abs(dx), half.x * 1.6);
    const stepY = Math.sign(dy) * Math.min(Math.abs(dy), half.y * 1.6);
    const from = { x: half.x - stepX / 2, y: half.y - stepY / 2 };
    await dragScene(page, from, { x: from.x + stepX, y: from.y + stepY });
    await expect
      .poll(async () => Math.abs((await offsetOf()).x - at.x) + Math.abs((await offsetOf()).y - at.y), {
        message: "the pan drag moves the camera",
      })
      .toBeGreaterThan(0);
  }
  frames.set(page, { origin: await offsetOf(), scale });
}

/** Converts a scene point to canvas-local pixels through the frame `frameStage` recorded. The
 * frame stays valid across panel docks and canvas resizes, which keep the camera offset; it throws
 * when the camera scale no longer matches, which means the stage was rebuilt or zoomed since.
 * @param page - The page to convert for; it must have been framed.
 * @param at - The scene point, in scene units.
 * @returns The same point in canvas-local pixels.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await frameStage(page);
 * await clickScene(page, await canvasPoint(page, { x: 210, y: 310 }));
 * ```
 */
export async function canvasPoint(page: Page, at: ScenePoint): Promise<ScenePoint> {
  const frame = frames.get(page);
  if (!frame) throw new Error("frameStage must run on this page before a scene-unit gesture");
  const scale = Number(await page.locator(".stage-host").getAttribute("data-camera-scale"));
  if (Math.abs(scale - frame.scale) > 1e-6) {
    throw new Error(`the camera scale changed from ${frame.scale} to ${scale} since frameStage`);
  }
  return { x: frame.origin.x + at.x * frame.scale, y: frame.origin.y + at.y * frame.scale };
}

/** `clickScene` at a scene point (scene units) of a framed page.
 * @param page - The framed page.
 * @param at - The scene point.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await clickAt(page, { x: 210, y: 310 });
 * ```
 */
export async function clickAt(page: Page, at: ScenePoint): Promise<void> {
  await clickScene(page, await canvasPoint(page, at));
}

/** `dblclickScene` at a scene point (scene units) of a framed page.
 * @param page - The framed page.
 * @param at - The scene point.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await dblclickAt(page, { x: 610, y: 310 });
 * ```
 */
export async function dblclickAt(page: Page, at: ScenePoint): Promise<void> {
  await dblclickScene(page, await canvasPoint(page, at));
}

/** `dragScenePath` between scene points (scene units) of a framed page.
 * @param page - The framed page.
 * @param from - The press point.
 * @param waypoints - The move targets in order; must be non-empty.
 * @param steps - Intermediate pointermove events per waypoint; one by default.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await dragPathAt(page, { x: 10, y: 10 }, [{ x: 50, y: 10 }, { x: 90, y: 40 }], 3);
 * ```
 */
export async function dragPathAt(
  page: Page,
  from: ScenePoint,
  waypoints: readonly ScenePoint[],
  steps = 1,
): Promise<void> {
  const to: ScenePoint[] = [];
  for (const w of waypoints) to.push(await canvasPoint(page, w));
  await dragScenePath(page, await canvasPoint(page, from), to, steps);
}

/** `dragScene` between scene points (scene units) of a framed page.
 * @param page - The framed page.
 * @param from - The press point.
 * @param to - The release point.
 * @param steps - Intermediate pointermove events; one by default.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await dragAt(page, { x: 210, y: 310 }, { x: 410, y: 310 });
 * ```
 */
export async function dragAt(page: Page, from: ScenePoint, to: ScenePoint, steps = 1): Promise<void> {
  await dragPathAt(page, from, [to], steps);
}

/** Presses at `from`, moves through `waypoints` in order, and releases at the last one.
 *
 * A single waypoint is one pointermove for the whole displacement, which is what a segment-per-drag
 * tool (walls) authors; several produce a path, which is what a freehand tool samples.
 * @param page - The page whose stage is dragged.
 * @param from - The press point, in canvas-local coordinates.
 * @param waypoints - The move targets in order, in canvas-local coordinates; must be non-empty.
 * @param steps - Intermediate pointermove events synthesized per waypoint; one by default.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await dragScenePath(page, { x: 10, y: 10 }, [{ x: 50, y: 10 }, { x: 90, y: 40 }], 3);
 * ```
 */
export async function dragScenePath(
  page: Page,
  from: ScenePoint,
  waypoints: readonly ScenePoint[],
  steps = 1,
): Promise<void> {
  expect(waypoints.length, "a drag needs at least one destination").toBeGreaterThan(0);
  const o = await sceneOrigin(page, from);
  await page.mouse.down();
  for (const w of waypoints) await page.mouse.move(o.x + w.x, o.y + w.y, { steps });
  await page.mouse.up();
}

/** Presses at `from`, moves once to `to`, and releases — the single-displacement case of
 * `dragScenePath`.
 * @param page - The page whose stage is dragged.
 * @param from - The press point, in canvas-local coordinates.
 * @param to - The release point, in canvas-local coordinates.
 * @param steps - Intermediate pointermove events synthesized; one by default.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await dragScene(page, { x: 210, y: 310 }, { x: 410, y: 310 });
 * ```
 */
export async function dragScene(
  page: Page,
  from: ScenePoint,
  to: ScenePoint,
  steps = 1,
): Promise<void> {
  await dragScenePath(page, from, [to], steps);
}
