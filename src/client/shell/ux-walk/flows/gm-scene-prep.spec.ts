import { expect } from "@playwright/test";
import type { WalkInput } from "../../e2e-support/ux-walk/input";
import { SEED_ACCOUNTS, SEED_NAMES, seedWorld } from "../../e2e-support/ux-walk/seed-world";
import { cellPoint, dragCells, isPressed, viewCentreCell, watchHost, watchPixels } from "../../e2e-support/ux-walk/stage-cells";
import { enterWorldSteps, openPanelSteps, showPanelSteps, tapRowAction } from "../../e2e-support/ux-walk/steps";
import { test } from "../../e2e-support/ux-walk/walk-fixture";

// The GM prepares a scene: create it, set its background and grid, draw walls, a region and a
// light, then place an actor and token art and select the actor's token. The world is seeded and
// the tour offers are off.

/** The grid cell size, in pixels, the walk types into the scene settings. */
const GRID_TARGET_PX = 70;

/** The grid cell size a scene has until it is set, in pixels; used when the settings field cannot be read. */
const DEFAULT_GRID_PX = 100;

/** The column of the cell, in the cell numbers the flow's steps use, that sits at the camera's centre. */
const CELL_ORIGIN_COL = 8;

/** The row of the cell, in the cell numbers the flow's steps use, that sits at the camera's centre. */
const CELL_ORIGIN_ROW = 6;

/** The bright radius, in cells, the walk gives the light. */
const LIGHT_BRIGHT_CELLS = 4;

/** The region behavior the walk picks. */
const REGION_BEHAVIOR = "impassable";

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
  // Each row's actions sit in its "Scene actions" menu.
  const rowAction = (io: WalkInput, name: string): Promise<void> => tapRowAction(io, newRow, "Scene actions", name);
  await session.step("view-scene", (io) => rowAction(io, "View"), newRow.getByText("Viewing"), {
    dependsOn: ["create-scene"],
  });

  const gridSize = page.getByLabel("Cell size (px)", { exact: true });
  await session.step("open-scene-config", (io) => rowAction(io, "Configure"), gridSize, {
    dependsOn: ["create-scene"],
  });

  // Configure opens the game settings panel as a tab that covers the scene browser, so the scene
  // row's picker is reached by bringing the scene browser forward again.
  const sceneDeps = await showPanelSteps(session, "scene-browser:panel", "show-scene-browser", sceneBrowser);
  const thumb = newRow.locator(".thumb img");
  await session.step("pick-background", (io) => rowAction(io, "Background…"), sceneBrowser.getByRole("button", { name: SEED_NAMES.cryptMapFile }), {
    dependsOn: ["create-scene", ...sceneDeps],
  });
  await session.step(
    "choose-crypt-map",
    (io) => io.tap(sceneBrowser.getByRole("button", { name: SEED_NAMES.cryptMapFile })),
    thumb,
    { dependsOn: ["pick-background"] },
  );
  session.note("save-scene-config: no such control; each scene setting is written when its field changes");

  // The grid field lives in the game settings panel, which the scene browser now covers.
  const gameSettings = page.getByRole("region", { name: "game-settings:panel", exact: true });
  const gameDeps = await showPanelSteps(session, "game-settings:panel", "show-game-settings", gameSettings);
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
    { dependsOn: ["open-scene-config", ...gameDeps] },
  );
  // Cells are converted with the grid size in effect, which is the typed size only when the step completed.
  const gridPx = (await gridSize.count()) > 0 ? Number(await gridSize.inputValue()) : DEFAULT_GRID_PX;
  if (gridPx !== GRID_TARGET_PX) {
    session.note(`set-grid-size did not complete; later cells are converted at the grid size in effect, ${gridPx} px`);
  }

  // The scene's map is larger than the view, so the cells below are laid out around the cell the camera is centred on, where a user would draw.
  const centre = await viewCentreCell(session, gridPx);
  const at = (col: number, row: number): { col: number; row: number } => ({ col: centre.col + col - CELL_ORIGIN_COL, row: centre.row + row - CELL_ORIGIN_ROW });

  const wallTool = page.getByTestId("tool-wall");
  await session.step("choose-wall-tool", (io) => io.tap(wallTool), isPressed(wallTool));
  const walls = watchHost(page, ["data-wall-count"]);
  await session.step(
    "draw-wall-1",
    async (io) => {
      await walls.arm();
      await dragCells(session, io, gridPx, at(2, 2), at(8, 2));
    },
    walls.changed,
    { dependsOn: ["choose-wall-tool", "view-scene"] },
  );
  await session.step(
    "draw-wall-2",
    async (io) => {
      await walls.arm();
      await dragCells(session, io, gridPx, at(8, 2), at(8, 9));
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
      await expect(behavior).toHaveText(REGION_BEHAVIOR);
    },
    { dependsOn: ["choose-region-tool"] },
  );
  const regions = watchHost(page, ["data-region-shapes"]);
  await session.step(
    "draw-region",
    async (io) => {
      await regions.arm();
      await dragCells(session, io, gridPx, at(10, 3), at(13, 6));
    },
    regions.changed,
    { dependsOn: ["choose-region-tool", "view-scene"] },
  );

  const inspectorPanel = page.locator('[data-panel="scene-tools:inspector"]');
  const inspectorDeps = (await inspectorPanel.isVisible()) ? [] : ["open-inspector"];
  await openPanelSteps(session, "scene-tools:inspector", "open-inspector", inspectorPanel);
  const lightTool = page.getByTestId("tool-light");
  await session.step("choose-light-tool", (io) => io.tap(lightTool), isPressed(lightTool));
  // The lit-area attributes of the stage host stay unchanged for a GM-view light, so the rail's
  // editor for the new light is the feedback of the placement.
  await session.step(
    "place-light",
    async (io) => {
      await io.tapAt(await cellPoint(session, gridPx, at(5, 5)), "cell (5,5)");
    },
    page.getByTestId("light-editor"),
    { dependsOn: ["choose-light-tool", "view-scene", ...inspectorDeps] },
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
  // The row's portrait button selects the actor; its name button opens the sheet.
  const foeRow = actorPanel.getByTestId("actor-row").filter({ hasText: SEED_NAMES.foe }).getByTestId("actor-select");
  await session.step(
    "select-actor",
    (io) => io.tap(foeRow),
    async () => {
      await expect(foeRow).toHaveAttribute("aria-pressed", "true");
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
      await io.tapAt(await cellPoint(session, gridPx, at(12, 8)), "cell (12,8)");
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
      await io.tapAt(await cellPoint(session, gridPx, at(6, 8)), "cell (6,8)");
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
      await io.tapAt(await cellPoint(session, gridPx, at(12, 8)), "cell (12,8)");
    },
    selection.changed,
    { dependsOn: ["place-actor", "choose-select-tool"] },
  );
});
