import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { SEED_ACCOUNTS, SEED_NAMES, seedWorld } from "../../e2e-support/ux-walk/seed-world";
import { enterWorldSteps, openPanelSteps, stageHost } from "../../e2e-support/ux-walk/steps";
import { test } from "../../e2e-support/ux-walk/walk-fixture";
import type { WalkSession } from "../../e2e-support/ux-walk/session";
import { describeElement } from "../../e2e-support/ux-walk/geometry";
import type { ElementParts, ViewportPoint } from "../../e2e-support/ux-walk/geometry";
import { GestureUnavailableError, UnreachableControlError } from "../../e2e-support/ux-walk/input";
import type { WalkInput } from "../../e2e-support/ux-walk/input";

// The GM prepares a scene: create it, set its background and grid, draw walls, a region and a
// light, then place an actor and token art and select the actor's token. The world is seeded and
// the tour offers are off.

/** The grid cell size, in pixels, the walk types into the scene settings. */
const GRID_TARGET_PX = 70;

/** The grid cell size a scene has until it is set, in pixels; used when the settings field cannot be read. */
const DEFAULT_GRID_PX = 100;

/** The bright radius, in cells, the walk gives the light. */
const LIGHT_BRIGHT_CELLS = 4;

/** The region behavior the walk picks. */
const REGION_BEHAVIOR = "impassable";

/** How long the stage canvas box may take to stop changing, in milliseconds. */
const BOX_SETTLE_TIMEOUT_MS = 5_000;

/** The pause between two reads of the stage canvas box, in milliseconds. */
const BOX_SETTLE_POLL_MS = 100;

/** A grid cell, by column and row. */
interface Cell {
  /** The column. */
  col: number;
  /** The row. */
  row: number;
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
 * declare const session: import("../../e2e-support/ux-walk/session").WalkSession;
 * const box = await settledCanvasBox(session);
 * ```
 */
async function settledCanvasBox(session: WalkSession): Promise<{ x: number; y: number; width: number; height: number }> {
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
 * Converts a grid cell to the viewport point at its centre, from the stage canvas's settled box. At
 * the default camera one scene unit is one canvas pixel. A cell the panels cover or that lies past
 * the viewport is not reachable, so the step is recorded blocked rather than aimed elsewhere.
 * @param session The walk session.
 * @param gridPx The grid cell size in effect, in pixels.
 * @param cell The grid cell.
 * @returns The viewport point at the cell's centre.
 * @throws UnreachableControlError When the stage canvas has no box, or the cell's centre is not on the canvas.
 * @example
 * ```ts
 * declare const session: import("../../e2e-support/ux-walk/session").WalkSession;
 * const point = await cellPoint(session, 100, { col: 2, row: 2 });
 * ```
 */
async function cellPoint(session: WalkSession, gridPx: number, cell: Cell): Promise<ViewportPoint> {
  const box = await settledCanvasBox(session);
  const label = `cell (${cell.col},${cell.row})`;
  const point = { x: box.x + (cell.col + 0.5) * gridPx, y: box.y + (cell.row + 0.5) * gridPx };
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
 * declare const session: import("../../e2e-support/ux-walk/session").WalkSession;
 * declare const io: import("../../e2e-support/ux-walk/input").WalkInput;
 * await dragCells(session, io, 100, { col: 2, row: 2 }, { col: 8, row: 2 });
 * ```
 */
async function dragCells(session: WalkSession, io: WalkInput, gridPx: number, from: Cell, to: Cell): Promise<void> {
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
function isPressed(button: Locator): () => Promise<void> {
  return async () => {
    await expect(button).toHaveAttribute("aria-pressed", "true");
  };
}

/** A watcher of a signal that must change after an input. */
interface ChangeWatch {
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
function watchHost(page: Page, attributes: readonly string[]): ChangeWatch {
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
 * Watches the stage canvas's pixels, for a change the stage host reports in no attribute. A hover
 * preview or an unrelated repaint also passes it, so it is a weak signal.
 * @param page The page.
 * @returns The watcher.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * const pixels = watchPixels(page);
 * await pixels.arm();
 * ```
 */
function watchPixels(page: Page): ChangeWatch {
  const canvas = page.getByTestId("stage-canvas");
  let armed: Buffer | null = null;
  return {
    arm: async () => {
      armed = await canvas.screenshot();
    },
    changed: async () => {
      await expect
        .poll(async () => armed !== null && !(await canvas.screenshot()).equals(armed), { message: "the stage canvas did not repaint" })
        .toBe(true);
    },
  };
}

test.use({ walkServerKind: "seeded" });

test("gm-scene-prep", async ({ openWalk, walkServer }) => {
  await seedWorld(walkServer.url);
  const session = await openWalk("gm");
  const page = session.page;
  await enterWorldSteps(session, SEED_ACCOUNTS.gm, SEED_NAMES.world);

  const sceneBrowser = page.locator('[data-tour="scene-browser.panel"]');
  await openPanelSteps(session, "scene-browser:panel", "open-scene-browser", sceneBrowser);
  const sceneRows = page.locator('[data-tour="scene-browser.list"] > li');
  const sceneCount = await sceneRows.count();
  const newRow = sceneRows.last();
  await session.step(
    "create-scene",
    (io) => io.tap(sceneBrowser.getByRole("button", { name: "New scene" })),
    async () => {
      await expect(sceneRows).toHaveCount(sceneCount + 1);
    },
  );
  session.note("name-scene: no such control; the scene browser and the scene settings have no name field, a scene shows as \"Scene N\"");
  await session.step("view-scene", (io) => io.tap(newRow.getByRole("button", { name: "View" })), newRow.getByText("Viewing"), {
    dependsOn: ["create-scene"],
  });

  const gridSize = page.getByLabel("Grid cell size (pixels)");
  await session.step("open-scene-config", (io) => io.tap(newRow.getByRole("button", { name: "Configure" })), gridSize, {
    dependsOn: ["create-scene"],
  });

  const picker = newRow.getByRole("button", { name: "Set background image" });
  await session.step("pick-background", (io) => io.tap(picker), sceneBrowser.getByRole("button", { name: SEED_NAMES.cryptMapFile }), {
    dependsOn: ["create-scene"],
  });
  await session.step(
    "choose-crypt-map",
    (io) => io.tap(sceneBrowser.getByRole("button", { name: SEED_NAMES.cryptMapFile })),
    picker.locator("img"),
    { dependsOn: ["pick-background"] },
  );
  session.note("save-scene-config: no such control; each scene setting is written when its field changes");

  // The stage host reports no grid attribute, so the grid redraw is the only signal.
  const gridWatch = watchPixels(page);
  await session.step(
    "set-grid-size",
    async (io) => {
      await gridWatch.arm();
      await io.typeInto(gridSize, String(GRID_TARGET_PX), { replace: true });
      await io.press("Enter");
    },
    gridWatch.changed,
    { dependsOn: ["open-scene-config"] },
  );
  // Cells are converted with the grid size in effect, which is the typed size only when the step completed.
  const gridPx = (await gridSize.count()) > 0 ? Number(await gridSize.inputValue()) : DEFAULT_GRID_PX;
  if (gridPx !== GRID_TARGET_PX) {
    session.note(`set-grid-size did not complete; later cells are converted at the grid size in effect, ${gridPx} px`);
  }

  const wallTool = page.getByTestId("tool-wall");
  await session.step("choose-wall-tool", (io) => io.tap(wallTool), isPressed(wallTool));
  const walls = watchHost(page, ["data-wall-count"]);
  await session.step(
    "draw-wall-1",
    async (io) => {
      await walls.arm();
      await dragCells(session, io, gridPx, { col: 2, row: 2 }, { col: 8, row: 2 });
    },
    walls.changed,
    { dependsOn: ["choose-wall-tool", "view-scene"] },
  );
  await session.step(
    "draw-wall-2",
    async (io) => {
      await walls.arm();
      await dragCells(session, io, gridPx, { col: 8, row: 2 }, { col: 8, row: 9 });
    },
    walls.changed,
    { dependsOn: ["choose-wall-tool", "view-scene"] },
  );

  const regionTool = page.getByTestId("tool-region");
  await session.step("choose-region-tool", (io) => io.tap(regionTool), isPressed(regionTool));
  const behavior = page.getByTestId("region-behavior");
  await session.step(
    "configure-region",
    (io) => io.choose(behavior, REGION_BEHAVIOR),
    async () => {
      await expect(behavior).toHaveValue(REGION_BEHAVIOR);
    },
    { dependsOn: ["choose-region-tool"] },
  );
  const regions = watchHost(page, ["data-region-shapes"]);
  await session.step(
    "draw-region",
    async (io) => {
      await regions.arm();
      await dragCells(session, io, gridPx, { col: 10, row: 3 }, { col: 13, row: 6 });
    },
    regions.changed,
    { dependsOn: ["choose-region-tool", "view-scene"] },
  );

  const lightTool = page.getByTestId("tool-light");
  await session.step("choose-light-tool", (io) => io.tap(lightTool), isPressed(lightTool));
  // The lit-area attributes of the stage host stay unchanged for a GM-view light, so the rail's
  // editor for the new light is the feedback of the placement.
  await session.step(
    "place-light",
    async (io) => {
      await io.tapAt(await cellPoint(session, gridPx, { col: 5, row: 5 }), "cell (5,5)");
    },
    page.getByTestId("light-editor"),
    { dependsOn: ["choose-light-tool", "view-scene"] },
  );
  const bright = page.getByTestId("light-editor").getByTestId("emission-bright");
  // The radius change shows only in the light's drawn rings, so the canvas repaint is the signal.
  const radiusPixels = watchPixels(page);
  await session.step(
    "set-light-radius",
    async (io) => {
      await radiusPixels.arm();
      await io.typeInto(bright, String(LIGHT_BRIGHT_CELLS), { replace: true });
      await io.press("Enter");
    },
    radiusPixels.changed,
    { dependsOn: ["place-light"] },
  );
  session.note("set-light-radius: the stage host reports no light-radius attribute, so the only feedback is a canvas repaint, a weak signal");

  const actorPanel = page.locator('[data-tour="actors.panel"]');
  // The panel-opening steps record nothing when the panel is already open.
  const actorDeps = (await actorPanel.isVisible()) ? [] : ["open-actor-browser"];
  await openPanelSteps(session, "actors:panel", "open-actor-browser", actorPanel);
  session.note(
    "drag-actor-to-stage: no drag gesture exists; the actor is placed by tapping its row in the actor browser (select-actor) " +
      "and then tapping the stage with the place tool (place-actor)",
  );
  const foeRow = actorPanel.getByRole("button", { name: SEED_NAMES.foe, exact: true });
  await session.step(
    "select-actor",
    (io) => io.tap(foeRow),
    async () => {
      await expect(foeRow).toHaveClass(/selected/);
    },
    { dependsOn: actorDeps },
  );
  const placeTool = page.getByTestId("tool-place");
  await session.step("choose-place-tool", (io) => io.tap(placeTool), isPressed(placeTool), { dependsOn: ["view-scene"] });
  const tokens = watchHost(page, ["data-token-count"]);
  await session.step(
    "place-actor",
    async (io) => {
      await tokens.arm();
      await io.tapAt(await cellPoint(session, gridPx, { col: 12, row: 8 }), "cell (12,8)");
    },
    tokens.changed,
    { dependsOn: ["select-actor", "choose-place-tool", "view-scene"] },
  );

  const assetPanel = page.getByTestId("asset-browser");
  await openPanelSteps(session, "asset-browser:panel", "open-asset-browser", assetPanel);
  session.note("drag-asset-to-stage: no such control; asset tiles drag only onto folders, so the place tool stands in below");
  const tokenArt = page.getByTestId("picker-asset").and(page.getByTitle(SEED_NAMES.tokenArtFile));
  await session.step("pick-token-art", (io) => io.tap(tokenArt), isPressed(tokenArt), { dependsOn: ["choose-place-tool"] });
  const artTokens = watchHost(page, ["data-token-count"]);
  await session.step(
    "place-token-art",
    async (io) => {
      await artTokens.arm();
      await io.tapAt(await cellPoint(session, gridPx, { col: 6, row: 8 }), "cell (6,8)");
    },
    artTokens.changed,
    { dependsOn: ["pick-token-art", "view-scene"] },
  );

  const selectTool = page.getByTestId("tool-select");
  await session.step("choose-select-tool", (io) => io.tap(selectTool), isPressed(selectTool), { dependsOn: ["place-actor"] });
  session.note("select-placed-token: the stage host reports no selection attribute, so the only feedback is a canvas repaint, a weak signal");
  const selection = watchPixels(page);
  await session.step(
    "select-placed-token",
    async (io) => {
      await selection.arm();
      await io.tapAt(await cellPoint(session, gridPx, { col: 12, row: 8 }), "cell (12,8)");
    },
    selection.changed,
    { dependsOn: ["place-actor", "choose-select-tool"] },
  );
});
