import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { SEED_ACCOUNTS, SEED_NAMES, seedWorld } from "../../e2e-support/ux-walk/seed-world";
import { enterWorldSteps, openPanelSteps } from "../../e2e-support/ux-walk/steps";
import { test } from "../../e2e-support/ux-walk/walk-fixture";
import type { WalkSession } from "../../e2e-support/ux-walk/session";
import { describeElement } from "../../e2e-support/ux-walk/geometry";
import type { ElementParts, ViewportPoint } from "../../e2e-support/ux-walk/geometry";
import { UnreachableControlError } from "../../e2e-support/ux-walk/input";

// The GM prepares a scene: create it, set its background and grid, draw walls, a region and a
// light, then place token art and select the token. The world is seeded and the tour offers are off.

/** The grid cell size, in pixels, the walk sets on the new scene. */
const GRID_PX = 70;

/** The bright radius, in cells, the walk gives the light. */
const LIGHT_BRIGHT_CELLS = 4;

/** The region behavior the walk picks. */
const REGION_BEHAVIOR = "impassable";

/** A grid cell, by column and row. */
interface Cell {
  /** The column. */
  col: number;
  /** The row. */
  row: number;
}

/**
 * Converts a grid cell to the viewport point at its centre. The stage canvas's box is read when the
 * step runs, after the panels have settled, because a docked panel resizes the canvas. At the
 * default camera one scene unit is one canvas pixel. A cell the panels cover or that lies past the
 * viewport is not reachable, so the step is recorded blocked rather than aimed elsewhere.
 * @param page The page.
 * @param cell The grid cell.
 * @returns The viewport point at the cell's centre.
 * @throws UnreachableControlError When the stage canvas has no box, or the cell's centre is not on the canvas.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * const point = await cellPoint(page, { col: 2, row: 2 });
 * ```
 */
async function cellPoint(page: Page, cell: Cell): Promise<ViewportPoint> {
  const box = await page.getByTestId("stage-canvas").boundingBox();
  const label = `cell (${cell.col},${cell.row})`;
  if (box === null) throw new UnreachableControlError("no-box", null, "the stage canvas has no box");
  const point = { x: box.x + (cell.col + 0.5) * GRID_PX, y: box.y + (cell.row + 0.5) * GRID_PX };
  const hit = await page.evaluate(({ x, y }): ElementParts | null => {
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
 * Taps a viewport point with the profile's pointer: a click on a pointer profile, a touch tap on a
 * touch profile. The point is not a control, so no hit test runs before it.
 * @param session The walk session.
 * @param point The viewport point.
 * @example
 * ```ts
 * declare const session: import("../../e2e-support/ux-walk/session").WalkSession;
 * await tapPoint(session, { x: 400, y: 300 });
 * ```
 */
async function tapPoint(session: WalkSession, point: ViewportPoint): Promise<void> {
  if (session.profile.input === "touch") await session.page.touchscreen.tap(point.x, point.y);
  else await session.page.mouse.click(point.x, point.y);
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

/** A stage-repaint watcher: the stage canvas is the only place a drawn wall, region, light or token shows. */
interface StageWatch {
  /** Stores the canvas pixels the next `repainted` call compares against. */
  arm: () => Promise<void>;
  /** Resolves once the canvas pixels differ from the armed ones. */
  repainted: () => Promise<void>;
}

/**
 * Builds a watcher of the stage canvas's pixels.
 * @param page The page.
 * @returns The watcher: call `arm` before the input and pass `repainted` as a step's feedback.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * const stage = watchStage(page);
 * await stage.arm();
 * ```
 */
function watchStage(page: Page): StageWatch {
  const canvas = page.getByTestId("stage-canvas");
  let armed: Buffer | null = null;
  return {
    arm: async () => {
      armed = await canvas.screenshot();
    },
    repainted: async () => {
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

  const stage = watchStage(page);
  const sceneBrowser = page.locator('[data-tour="scene-browser.panel"]');
  await openPanelSteps(session, "scene-browser:panel", "open-scene-browser", sceneBrowser);
  const sceneRows = sceneBrowser.locator("li");
  const newRow = sceneRows.last();
  await session.step(
    "create-scene",
    (io) => io.tap(sceneBrowser.getByRole("button", { name: "New scene" })),
    async () => {
      await expect(sceneRows).toHaveCount(2);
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

  await session.step(
    "pick-background",
    (io) => io.tap(newRow.getByRole("button", { name: "Set background image" })),
    sceneBrowser.getByRole("button", { name: SEED_NAMES.cryptMapFile }),
    { dependsOn: ["create-scene"] },
  );
  await session.step(
    "choose-crypt-map",
    (io) => io.tap(sceneBrowser.getByRole("button", { name: SEED_NAMES.cryptMapFile })),
    newRow.locator(".thumb img"),
    { dependsOn: ["pick-background"] },
  );
  session.note("save-scene-config: no such control; each scene setting is written when its field changes");

  await session.step(
    "set-grid-size",
    async (io) => {
      await io.typeInto(gridSize, String(GRID_PX), { replace: true });
      await io.press("Enter");
    },
    async () => {
      await expect(gridSize).toHaveValue(String(GRID_PX));
    },
    { dependsOn: ["open-scene-config"] },
  );

  const wallTool = page.getByTestId("tool-wall");
  await session.step("choose-wall-tool", (io) => io.tap(wallTool), isPressed(wallTool));
  await session.step(
    "draw-wall-1",
    async (io) => {
      await stage.arm();
      await io.drag(await cellPoint(page, { col: 2, row: 2 }), await cellPoint(page, { col: 8, row: 2 }));
    },
    stage.repainted,
    { dependsOn: ["choose-wall-tool", "view-scene"] },
  );
  await session.step(
    "draw-wall-2",
    async (io) => {
      await stage.arm();
      await io.drag(await cellPoint(page, { col: 8, row: 2 }), await cellPoint(page, { col: 8, row: 9 }));
    },
    stage.repainted,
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
  await session.step(
    "draw-region",
    async (io) => {
      await stage.arm();
      await io.drag(await cellPoint(page, { col: 10, row: 3 }), await cellPoint(page, { col: 13, row: 6 }));
    },
    stage.repainted,
    { dependsOn: ["choose-region-tool", "view-scene"] },
  );

  const lightTool = page.getByTestId("tool-light");
  await session.step("choose-light-tool", (io) => io.tap(lightTool), isPressed(lightTool));
  await session.step(
    "place-light",
    async () => {
      await stage.arm();
      await tapPoint(session, await cellPoint(page, { col: 5, row: 5 }));
    },
    stage.repainted,
    { dependsOn: ["choose-light-tool", "view-scene"] },
  );
  const bright = page.getByTestId("light-editor").getByTestId("emission-bright");
  await session.step(
    "set-light-radius",
    async (io) => {
      await io.typeInto(bright, String(LIGHT_BRIGHT_CELLS), { replace: true });
      await io.press("Enter");
    },
    async () => {
      await expect(bright).toHaveValue(String(LIGHT_BRIGHT_CELLS));
    },
    { dependsOn: ["place-light"] },
  );

  const actorPanel = page.locator('[data-tour="actors.panel"]');
  await openPanelSteps(session, "actors:panel", "open-actor-browser", actorPanel);
  session.note("drag-actor-to-stage: no such control; actor rows in the actor browser cannot be dragged, and the place tool places token art only");

  const assetPanel = page.getByTestId("asset-browser");
  await openPanelSteps(session, "asset-browser:panel", "open-asset-browser", assetPanel);
  session.note("drag-asset-to-stage: no such control; asset tiles drag only onto folders, so the place tool stands in below");

  const placeTool = page.getByTestId("tool-place");
  await session.step("choose-place-tool", (io) => io.tap(placeTool), isPressed(placeTool), { dependsOn: ["view-scene"] });
  const tokenArt = page.getByTestId("picker-asset").and(page.getByTitle(SEED_NAMES.tokenArtFile));
  await session.step("pick-token-art", (io) => io.tap(tokenArt), isPressed(tokenArt), { dependsOn: ["choose-place-tool"] });
  await session.step(
    "place-token-art",
    async () => {
      await stage.arm();
      await tapPoint(session, await cellPoint(page, { col: 6, row: 8 }));
    },
    stage.repainted,
    { dependsOn: ["pick-token-art", "view-scene"] },
  );

  const selectTool = page.getByTestId("tool-select");
  await session.step("choose-select-tool", (io) => io.tap(selectTool), isPressed(selectTool), { dependsOn: ["place-token-art"] });
  await session.step(
    "select-placed-token",
    async () => {
      await stage.arm();
      await tapPoint(session, await cellPoint(page, { col: 6, row: 8 }));
    },
    stage.repainted,
    { dependsOn: ["choose-select-tool"] },
  );
});
