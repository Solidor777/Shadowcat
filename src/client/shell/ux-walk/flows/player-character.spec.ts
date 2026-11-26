import { expect } from "@playwright/test";
import type { Locator } from "@playwright/test";
import { SEED_ACCOUNTS, SEED_NAMES, seedWorld } from "../../e2e-support/ux-walk/seed-world";
import { isPressed, settledCanvasBox } from "../../e2e-support/ux-walk/stage-cells";
import { enterWorldSteps, openPanelSteps } from "../../e2e-support/ux-walk/steps";
import { test } from "../../e2e-support/ux-walk/walk-fixture";

// A player looks for their own character: opens the actors panel, searches by name, opens the
// character sheet and scrolls it, closes it, then finds the character's token on the stage and
// selects it. The world is seeded with the player seated and owning Mock Hero A.

/** The search text that finds the player's own character. */
const ACTOR_SEARCH = "Hero";

/** How far the sheet is wheeled or swiped in one step, in pixels; far enough to reach any sheet's end. */
const SHEET_SCROLL_PX = 5_000;

/**
 * Reports whether a scroll container is at the end of its content, within one pixel.
 * @param container The scroll container.
 * @returns True when nothing is left to scroll down to.
 * @example
 * ```ts
 * declare const container: import("@playwright/test").Locator;
 * const done = await atEnd(container);
 * ```
 */
async function atEnd(container: Locator): Promise<boolean> {
  return container.evaluate((element) => element.scrollTop + element.clientHeight >= element.scrollHeight - 1);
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

  const row = page.locator("li").filter({ has: page.getByRole("button", { name: SEED_NAMES.heroA, exact: true }) });
  const sheet = page.getByRole("dialog", { name: "Sheet", exact: true });
  await session.step(
    "open-own-sheet",
    (io) => io.tap(row.getByRole("button", { name: "Open sheet" })),
    async () => {
      await expect(sheet.getByRole("heading", { name: SEED_NAMES.heroA })).toBeVisible();
    },
    { dependsOn: ["search-own-actor"] },
  );
  await session.step(
    "scroll-sheet",
    (io) => io.scrollWithin(sheet, SHEET_SCROLL_PX),
    async () => {
      await expect.poll(() => atEnd(sheet), { message: "the sheet did not scroll to its end" }).toBe(true);
    },
    { dependsOn: ["open-own-sheet"] },
  );
  await session.step(
    "close-sheet",
    (io) => io.tap(sheet.getByRole("button", { name: "Close" })),
    async () => {
      await expect(sheet).toBeHidden();
    },
    { dependsOn: ["open-own-sheet"] },
  );

  await session.step(
    "find-own-token",
    (io) => io.tap(row.getByRole("button", { name: "Locate on scene" })),
    async () => {
      await expect(row.getByRole("button", { name: "Locate on scene" })).toBeEnabled();
    },
    { dependsOn: ["search-own-actor"] },
  );
  // No tool is active when the stage opens; a tap on a token selects it only under the select tool.
  const selectTool = page.getByTestId("tool-select");
  await session.step("choose-select-tool", (io) => io.tap(selectTool), isPressed(selectTool));
  // The locate action centres the camera on the token, so the token stands at the canvas centre.
  await session.step(
    "select-own-token",
    async (io) => {
      const box = await settledCanvasBox(session);
      await io.tapAt({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, "the canvas centre, where the located token stands");
    },
    page.getByTestId("token-quick-edit"),
    { dependsOn: ["find-own-token", "choose-select-tool"] },
  );
});
