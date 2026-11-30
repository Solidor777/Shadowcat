import { expect } from "@playwright/test";
import type { Locator } from "@playwright/test";
import { SEED_ACCOUNTS, SEED_NAMES, SEED_TOKEN_CELLS, seedWorld } from "../../e2e-support/ux-walk/seed-world";
import { GRID_PX } from "../../e2e-support/ux-walk/synthetic-art";
import { UnreachableControlError } from "../../e2e-support/ux-walk/input";
import { isPressed, reachableStagePoint, settledCanvasBox } from "../../e2e-support/ux-walk/stage-cells";
import { enterWorldSteps, openPanelSteps, stageHost, tapRowAction } from "../../e2e-support/ux-walk/steps";
import { test } from "../../e2e-support/ux-walk/walk-fixture";

// A player looks for their own character: opens the actors panel, searches by name, opens the
// character sheet and scrolls it, closes it, then finds the character's token on the stage and
// selects it. The world is seeded with the player seated and owning Mock Hero A.

/** The search text that finds the player's own character. */
const ACTOR_SEARCH = "Hero";

/** The fraction of the sheet body's visible height one swipe or wheel step covers. */
const SCROLL_STEP_FRACTION = 0.8;

/** The most scroll inputs the sheet step sends before it gives up reaching the end. */
const MAX_SCROLL_INPUTS = 20;

/** The heights of one scroll container. */
interface Heights {
  /** The visible height. */
  clientHeight: number;
  /** The full content height. */
  scrollHeight: number;
  /** How far it is scrolled. */
  scrollTop: number;
}

/**
 * Reads the heights of a scroll container.
 * @param container The container.
 * @returns Its visible height, content height and scroll offset.
 * @example
 * ```ts
 * declare const container: import("@playwright/test").Locator;
 * const heights = await heightsOf(container);
 * ```
 */
async function heightsOf(container: Locator): Promise<Heights> {
  return container.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
    scrollTop: element.scrollTop,
  }));
}

/**
 * Formats heights for a note.
 * @param name The container's name.
 * @param heights Its heights.
 * @returns The note text.
 * @example
 * ```ts
 * const text = describeHeights(".sheet-body", { clientHeight: 300, scrollHeight: 900, scrollTop: 0 });
 * ```
 */
function describeHeights(name: string, heights: Heights): string {
  return `${name} clientHeight ${heights.clientHeight}, scrollHeight ${heights.scrollHeight}`;
}

/** The distance, in scene units, within which the camera counts as standing on a token. */
const CAMERA_TOLERANCE = 1;

/**
 * Reads the camera centre the stage host reports.
 * @param host The stage host.
 * @returns The centre in scene units.
 * @example
 * ```ts
 * declare const host: import("@playwright/test").Locator;
 * const centre = await cameraCentre(host);
 * ```
 */
async function cameraCentre(host: Locator): Promise<{ x: number; y: number }> {
  const [x, y] = ((await host.getAttribute("data-camera-center")) ?? "NaN,NaN").split(",").map(Number);
  return { x, y };
}

test.use({ walkServerKind: "seeded" });

test("player-character", async ({ openWalk, walkServer }) => {
  await seedWorld(walkServer.url);
  const session = await openWalk("player-a");
  const page = session.page;
  await enterWorldSteps(session, SEED_ACCOUNTS.playerA, SEED_NAMES.world);

  const actorsPanel = page.locator('[data-tour="actors.panel"]');
  // The helper records the open step only when the panel was closed.
  const panelDeps = (await actorsPanel.isVisible()) ? [] : ["open-actor-browser"];
  await openPanelSteps(session, "actors:panel", "open-actor-browser", actorsPanel);

  const search = page.getByLabel("Search actors");
  await session.step(
    "search-own-actor",
    (io) => io.typeInto(search, ACTOR_SEARCH),
    async () => {
      await expect(search).toHaveValue(ACTOR_SEARCH);
      await expect(page.getByRole("button", { name: SEED_NAMES.heroA, exact: true })).toBeVisible();
    },
    { dependsOn: panelDeps },
  );

  const row = page.locator('[data-tour="actors.list"] li').filter({ has: page.getByRole("button", { name: SEED_NAMES.heroA, exact: true }) });
  const sheet = page.getByRole("dialog", { name: "Sheet", exact: true });
  await session.step(
    "open-own-sheet",
    (io) => io.tap(row.getByTestId("actor-open")),
    async () => {
      await expect(sheet.filter({ has: page.locator("h2.panel-title", { hasText: SEED_NAMES.heroA }) })).toBeVisible();
    },
    { dependsOn: ["search-own-actor"] },
  );
  // The sheet's own root is the scroll container, bounded by the sheet host's body inside the window.
  await session.step(
    "scroll-sheet",
    async (io) => {
      const body = await heightsOf(sheet);
      const measured = describeHeights(".sheet", body);
      session.note(`scroll-sheet measured: ${measured}`);
      if (body.scrollHeight <= body.clientHeight) {
        throw new UnreachableControlError("offscreen", null, `the sheet does not scroll: ${measured}`);
      }
      const stepPx = Math.max(1, Math.floor(body.clientHeight * SCROLL_STEP_FRACTION));
      for (let sent = 0; sent < MAX_SCROLL_INPUTS; sent += 1) {
        await io.scrollWithin(sheet, stepPx);
        const now = await heightsOf(sheet);
        if (now.scrollTop + now.clientHeight >= now.scrollHeight - 1) break;
      }
    },
    async () => {
      await expect
        .poll(async () => {
          const now = await heightsOf(sheet);
          return now.scrollTop > 0 && now.scrollTop + now.clientHeight >= now.scrollHeight - 1;
        }, { message: "the sheet did not scroll to its end" })
        .toBe(true);
    },
    { dependsOn: ["open-own-sheet"] },
  );
  await session.step(
    "close-sheet",
    (io) => io.tap(sheet.locator("xpath=ancestor::*[contains(@class,'dv-groupview')][1]").locator(".sc-group-actions").getByRole("button", { name: "Close" })),
    async () => {
      await expect(sheet).toBeHidden();
    },
    { dependsOn: ["open-own-sheet"] },
  );

  const host = stageHost(page);
  const tokenX = (SEED_TOKEN_CELLS.heroA.col + 0.5) * GRID_PX;
  const tokenY = (SEED_TOKEN_CELLS.heroA.row + 0.5) * GRID_PX;
  const onToken = async (): Promise<boolean> => {
    const centre = await cameraCentre(host);
    return Math.hypot(centre.x - tokenX, centre.y - tokenY) <= CAMERA_TOLERANCE;
  };
  let alreadyOnToken = false;
  await session.step(
    "find-own-token",
    async (io) => {
      alreadyOnToken = await onToken();
      if (alreadyOnToken) session.note("find-own-token: the camera already stood on the token; the tap cannot be shown to move it");
      await tapRowAction(io, row, "Actions", "Locate on scene");
    },
    async () => {
      if (alreadyOnToken) return;
      await expect.poll(onToken, { message: "the camera did not reach the token" }).toBe(true);
    },
    { dependsOn: ["search-own-actor"] },
  );
  // The select tool is the active tool when the stage opens, and a tap on a token selects it only under that tool; tapping the tool again would turn it off, so the step only checks it.
  const selectTool = page.getByTestId("tool-select");
  await session.step("choose-select-tool", async () => {}, isPressed(selectTool));
  // The token's quick-edit section lives in the inspector panel, which starts closed.
  await openPanelSteps(session, "scene-tools:inspector", "open-inspector", page.getByTestId("inspector-panel"));
  // The locate action centres the camera on the token, so the token stands at the canvas centre.
  await session.step(
    "select-own-token",
    async (io) => {
      const box = await settledCanvasBox(session);
      const label = "the canvas centre, where the located token stands";
      const point = await reachableStagePoint(session, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, label);
      await io.tapAt(point, label);
    },
    page.getByTestId("token-quick-edit"),
    { dependsOn: ["find-own-token", "choose-select-tool"] },
  );
});
