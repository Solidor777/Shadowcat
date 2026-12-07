import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { describeElement } from "./geometry";
import type { ElementParts, ViewportPoint } from "./geometry";
import { sceneToCanvas } from "../../e2e/stage-gestures";
import { GestureUnavailableError, UnreachableControlError } from "./input";
import type { WalkInput } from "./input";
import type { WalkSession } from "./session";
import { stageHost } from "./steps";

// Stage helpers the flow scripts share: cell-to-point conversion from the stage canvas's settled
// box, grid drags, and observers of the stage host's attributes and canvas pixels.

/** How long the stage canvas box may take to stop changing, in milliseconds. */
const BOX_SETTLE_TIMEOUT_MS = 5_000;

/** The pause between two reads of the stage canvas box, in milliseconds. */
const BOX_SETTLE_POLL_MS = 100;

/** A grid cell, by column and row. */
export interface Cell {
  /** The column. */
  col: number;
  /** The row. */
  row: number;
}

/** The stage canvas's box in viewport pixels. */
export interface CanvasBox {
  /** The left edge. */
  x: number;
  /** The top edge. */
  y: number;
  /** The width. */
  width: number;
  /** The height. */
  height: number;
}

/**
 * Reads the stage canvas's box once it is settled: two consecutive reads are equal. A docked panel
 * resizes the canvas, so a box read before the layout settles maps cells to the wrong points. On a
 * pointer profile the pointer first rests on the canvas centre, as a user's would.
 * @param session The walk session.
 * @returns The settled box.
 * @throws UnreachableControlError When the canvas has no box.
 * @throws When the box is still changing after the settle timeout.
 * @example
 * ```ts
 * declare const session: import("./session").WalkSession;
 * const box = await settledCanvasBox(session);
 * ```
 */
export async function settledCanvasBox(session: WalkSession): Promise<CanvasBox> {
  const canvas = session.page.getByTestId("stage-canvas");
  const deadline = Date.now() + BOX_SETTLE_TIMEOUT_MS;
  let previous: string | null = null;
  for (;;) {
    const box = await canvas.boundingBox();
    if (box === null) throw new UnreachableControlError("no-box", null, "the stage canvas has no box");
    if (session.profile.input === "pointer") await session.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const key = `${box.x},${box.y},${box.width},${box.height}`;
    if (key === previous) return box;
    if (Date.now() > deadline) throw new Error("the stage canvas box did not settle");
    previous = key;
    await session.page.waitForTimeout(BOX_SETTLE_POLL_MS);
  }
}

/**
 * Converts a grid cell to the viewport point at its centre: the cell's centre in scene units goes
 * through the camera the stage host reports (`sceneToCanvas`), then onto the stage canvas's settled
 * box. The camera fits the map on load, so scene units and canvas pixels differ. A cell the panels
 * cover or that lies past the viewport is not reachable, so the step is recorded blocked rather
 * than aimed elsewhere.
 * @param session The walk session.
 * @param gridPx The grid cell size in effect, in pixels.
 * @param cell The grid cell.
 * @returns The viewport point at the cell's centre.
 * @throws UnreachableControlError When the stage canvas has no box, or the cell's centre is not on the canvas.
 * @example
 * ```ts
 * declare const session: import("./session").WalkSession;
 * const point = await cellPoint(session, 100, { col: 2, row: 2 });
 * ```
 */
export async function cellPoint(session: WalkSession, gridPx: number, cell: Cell): Promise<ViewportPoint> {
  const box = await settledCanvasBox(session);
  const local = await sceneToCanvas(session.page, { x: (cell.col + 0.5) * gridPx, y: (cell.row + 0.5) * gridPx });
  const point = { x: box.x + local.x, y: box.y + local.y };
  return reachableStagePoint(session, point, `cell (${cell.col},${cell.row})`);
}

/**
 * Reads the grid cell the stage camera is centred on. The camera fits the whole map on load, so a
 * flow that draws where a user looks anchors its cells here rather than at the map's origin, which
 * lies outside the visible area on a large map.
 * @param session The walk session.
 * @param gridPx The grid cell size in effect, in pixels.
 * @returns The cell at the camera's centre.
 * @example
 * ```ts
 * declare const session: import("./session").WalkSession;
 * const centre = await viewCentreCell(session, 70);
 * ```
 */
export async function viewCentreCell(session: WalkSession, gridPx: number): Promise<Cell> {
  const [x, y] = ((await stageHost(session.page).getAttribute("data-camera-center")) ?? "0,0").split(",").map(Number);
  return { col: Math.floor(x / gridPx), row: Math.floor(y / gridPx) };
}

/**
 * Proves a viewport point is on the stage canvas: the topmost element there is the canvas. A point
 * outside the viewport, or covered by a panel, toast or window, is not reachable, so the step is
 * recorded blocked rather than aimed elsewhere.
 * @param session The walk session.
 * @param point The viewport point.
 * @param label What the point stands for, used in the failure message.
 * @returns The same point, once proved reachable.
 * @throws UnreachableControlError When the point is outside the viewport or something covers the canvas there.
 * @example
 * ```ts
 * declare const session: import("./session").WalkSession;
 * const point = await reachableStagePoint(session, { x: 400, y: 300 }, "the canvas centre");
 * ```
 */
export async function reachableStagePoint(session: WalkSession, point: ViewportPoint, label: string): Promise<ViewportPoint> {
  const hit = await session.page.evaluate(({ x, y }): ElementParts | null => {
    const element = document.elementFromPoint(x, y);
    return element === null
      ? null
      : { tag: element.tagName, testId: element.getAttribute("data-testid"), className: element.getAttribute("class") };
  }, point);
  if (hit === null) throw new UnreachableControlError("offscreen", null, `${label} is outside the visible area`);
  if (hit.testId !== "stage-canvas") {
    const coveredBy = describeElement(hit);
    throw new UnreachableControlError("covered", coveredBy, `${label} is covered by ${coveredBy}`);
  }
  return point;
}

/**
 * Drags between two grid cells. A touch profile without touch gestures records the drag as
 * unavailable before any cell is read.
 * @param session The walk session.
 * @param io The step's input.
 * @param gridPx The grid cell size in effect, in pixels.
 * @param from The start cell.
 * @param to The end cell.
 * @throws GestureUnavailableError When the profile cannot perform a touch drag.
 * @example
 * ```ts
 * declare const session: import("./session").WalkSession;
 * declare const io: import("./input").WalkInput;
 * await dragCells(session, io, 100, { col: 2, row: 2 }, { col: 8, row: 2 });
 * ```
 */
export async function dragCells(session: WalkSession, io: WalkInput, gridPx: number, from: Cell, to: Cell): Promise<void> {
  if (session.profile.input === "touch" && !session.profile.touchGestures) throw new GestureUnavailableError("touch-drag");
  const start = await cellPoint(session, gridPx, from);
  const end = await cellPoint(session, gridPx, to);
  await io.drag(start, end);
}

/**
 * Builds the feedback of a tool button: it resolves once the tool is the pressed one.
 * @param button The tool button.
 * @returns The feedback function.
 * @example
 * ```ts
 * declare const button: import("@playwright/test").Locator;
 * const feedback = isPressed(button);
 * ```
 */
export function isPressed(button: Locator): () => Promise<void> {
  return async () => {
    await expect(button).toHaveAttribute("aria-pressed", "true");
  };
}

/** A watcher of a signal that must change after an input. */
export interface ChangeWatch {
  /** Stores the signal's current value; call it before the input. */
  arm: () => Promise<void>;
  /** Resolves once the signal differs from the armed value. */
  changed: () => Promise<void>;
}

/**
 * Watches stage-host attributes: the stage reports its wall, region and token counts
 * there. Call `arm` before the input and pass `changed` as a step's feedback.
 * @param page The page.
 * @param attributes The host attribute names to watch together.
 * @returns The watcher.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * const walls = watchHost(page, ["data-wall-count"]);
 * await walls.arm();
 * ```
 */
export function watchHost(page: Page, attributes: readonly string[]): ChangeWatch {
  const host = stageHost(page);
  const read = async (): Promise<string> => (await Promise.all(attributes.map((name) => host.getAttribute(name)))).join("|");
  let armed = "";
  return {
    arm: async () => {
      armed = await read();
    },
    changed: async () => {
      await expect.poll(read, { message: `${attributes.join(", ")} did not change` }).not.toBe(armed);
    },
  };
}

/**
 * Watches the stage canvas's drawn pixels, for a change the stage host reports in no attribute. A
 * hover preview or an unrelated repaint also passes it, so it is a weak signal. The pixels come
 * from the canvas's drawing buffer (`toDataURL`), not a page screenshot: Playwright WebKit on
 * Windows stops capturing a WebGL canvas after the canvas is resized, while the buffer stays correct.
 * @param page The page.
 * @returns The watcher.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * const pixels = watchPixels(page);
 * await pixels.arm();
 * ```
 */
export function watchPixels(page: Page): ChangeWatch {
  const canvas = page.getByTestId("stage-canvas");
  const read = (): Promise<string> => canvas.evaluate((element) => (element as HTMLCanvasElement).toDataURL());
  let armed: string | null = null;
  return {
    arm: async () => {
      armed = await read();
    },
    changed: async () => {
      await expect.poll(async () => armed !== null && (await read()) !== armed, { message: "the stage canvas did not repaint" }).toBe(true);
    },
  };
}
