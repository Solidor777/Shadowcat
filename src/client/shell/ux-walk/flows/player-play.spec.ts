import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { SEED_ACCOUNTS, SEED_NAMES, SEED_TOKEN_CELLS, seedWorld } from "../../e2e-support/ux-walk/seed-world";
import { GRID_PX } from "../../e2e-support/ux-walk/synthetic-art";
import { cellPoint, dragCells, isPressed, watchHost, watchPixels } from "../../e2e-support/ux-walk/stage-cells";
import { enterWorldSteps, openPanelSteps } from "../../e2e-support/ux-walk/steps";
import { test } from "../../e2e-support/ux-walk/walk-fixture";

// A player takes a turn at the table while the GM runs it: the player selects and drags their
// token, rolls from the character sheet and from the chat line, the GM starts a combat with the
// scene's tokens and advances to the player's turn, the player ends it, and the GM presents a
// note that opens on the player's screen. Both roles are signed in from the start. The world is
// seeded with the keep active and the tour offers off.

/** The cell the player's token is dragged to, two cells above its start. */
const DRAG_TARGET_CELL = { col: SEED_TOKEN_CELLS.heroA.col, row: SEED_TOKEN_CELLS.heroA.row - 2 } as const;

/** The roll command the player types into the chat line. */
const ROLL_COMMAND = "/roll 1d20+2";

/** The formula the Mock Longsword's attack button rolls. */
const ATTACK_FORMULA = "1d20+5";

/** How long the player's tracker may take to offer "end my turn" after the GM's advances, in milliseconds. */
const PLAYER_TURN_PROBE_MS = 3_000;

/** The scene's tokens: the step names and the cell each token stands on. */
const TOKEN_STEPS = [
  { select: "select-hero-a", add: "add-hero-a", cell: SEED_TOKEN_CELLS.heroA },
  { select: "select-hero-b", add: "add-hero-b", cell: SEED_TOKEN_CELLS.heroB },
  { select: "select-foe", add: "add-foe", cell: SEED_TOKEN_CELLS.foe },
] as const;

/**
 * Finds a sheet window by the heading or title field it shows. Sheets share one dialog name, so
 * the content tells them apart.
 * @param page The page.
 * @param content What the sheet must contain.
 * @returns The sheet's dialog.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * const sheet = sheetWith(page, page.getByTestId("note-title"));
 * ```
 */
function sheetWith(page: Page, content: Locator): Locator {
  return page.getByRole("dialog", { name: "Sheet", exact: true }).filter({ has: content });
}

test.use({ walkServerKind: "seeded" });

test("player-play", async ({ openWalk, walkServer }) => {
  await seedWorld(walkServer.url);
  const gm = await openWalk("gm");
  const player = await openWalk("player-a");
  const gmPage = gm.page;
  const page = player.page;
  await enterWorldSteps(gm, SEED_ACCOUNTS.gm, SEED_NAMES.world);
  await enterWorldSteps(player, SEED_ACCOUNTS.playerA, SEED_NAMES.world);

  // The select tool is already active, and tapping it again would turn it off, so the step only checks it; the player then selects and drags their own token.
  const selectTool = page.getByTestId("tool-select");
  await player.step("choose-select-tool", async () => {}, isPressed(selectTool));
  // The selection ring is drawn on the canvas; the token quick-edit lives in a panel that is closed here.
  const selection = watchPixels(page);
  await player.step(
    "select-own-token",
    async (io) => {
      const cell = SEED_TOKEN_CELLS.heroA;
      const point = await cellPoint(player, GRID_PX, cell);
      await selection.arm();
      await io.tapAt(point, `cell (${cell.col},${cell.row})`);
    },
    selection.changed,
    { dependsOn: ["choose-select-tool"] },
  );
  const positions = watchHost(page, ["data-token-positions"]);
  // A drag the stage refuses records no-feedback and throws; the walk goes on so the later steps are
  // still exercised, and the refusal text is kept as a note.
  const refusal = page.getByText("No route there.", { exact: false }).first();
  // The cell the player's token stands on once the drag step is over: the drag target when the drag step ran, the start cell otherwise.
  let heroACell: { col: number; row: number } = SEED_TOKEN_CELLS.heroA;
  try {
    await player.step(
      "drag-own-token",
      async (io) => {
        await positions.arm();
        await dragCells(player, io, GRID_PX, SEED_TOKEN_CELLS.heroA, DRAG_TARGET_CELL);
      },
      positions.changed,
      { dependsOn: ["select-own-token"] },
    );
    // A profile that cannot drag skips the step without throwing, so only an `ok` outcome proves the token moved.
    if (player.lastOutcome === "ok") heroACell = DRAG_TARGET_CELL;
  } catch (error) {
    if (!(await refusal.isVisible())) throw error;
    player.note('drag-own-token: the stage answered "No route there." and the token did not move');
  }

  // The player opens the character sheet and rolls the longsword's attack.
  const actorsPanel = page.locator('[data-tour="actors.panel"]');
  // The helper records the open step only when the panel was closed.
  const actorsDeps = (await actorsPanel.isVisible()) ? [] : ["open-actor-browser"];
  await openPanelSteps(player, "actors:panel", "open-actor-browser", actorsPanel);
  const row = page
    .locator('[data-tour="actors.list"] li')
    .filter({ has: page.getByRole("button", { name: SEED_NAMES.heroA, exact: true }) });
  const actorSheet = sheetWith(page, page.locator("h2.panel-title", { hasText: SEED_NAMES.heroA }));
  await player.step("open-own-sheet", (io) => io.tap(row.getByTestId("actor-open")), actorSheet, {
    dependsOn: actorsDeps,
  });
  const chatPanel = page.locator('[data-tour="chat.panel"]');
  const chatDeps = (await chatPanel.isVisible()) ? [] : ["open-chat"];
  await openPanelSteps(player, "chat:panel", "open-chat", chatPanel);
  const messages = chatPanel.locator('[data-tour="chat.messages"]');
  const itemSheet = sheetWith(page, page.locator("h2.panel-title", { hasText: "Mock Longsword" }));
  const attackCard = messages.getByLabel("Formula").filter({ hasText: ATTACK_FORMULA });
  await player.step(
    "roll-from-sheet",
    async (io) => {
      await io.tap(actorSheet.getByRole("button", { name: "Mock Longsword" }));
      await io.tap(itemSheet.getByRole("button", { name: `attack: ${ATTACK_FORMULA}` }));
    },
    async () => {
      await expect(itemSheet).toBeVisible();
      await expect(attackCard).toBeVisible();
    },
    { dependsOn: ["open-own-sheet", ...chatDeps] },
  );
  await player.step(
    "close-sheet",
    async (io) => {
      if (await itemSheet.isVisible()) await io.tap(itemSheet.locator("xpath=ancestor::*[contains(@class,'dv-groupview')][1]").locator(".sc-group-actions").getByRole("button", { name: "Close" }));
      await io.tap(actorSheet.locator("xpath=ancestor::*[contains(@class,'dv-groupview')][1]").locator(".sc-group-actions").getByRole("button", { name: "Close" }));
    },
    async () => {
      await expect(itemSheet).toBeHidden();
      await expect(actorSheet).toBeHidden();
    },
    { dependsOn: ["open-own-sheet"] },
  );

  // The player rolls from the chat line.
  const composer = page.locator("#chat-composer-input");
  await player.step(
    "type-roll",
    (io) => io.typeInto(composer, ROLL_COMMAND, { replace: true }),
    async () => {
      await expect(composer).toHaveValue(ROLL_COMMAND);
    },
    { dependsOn: chatDeps },
  );
  await player.step(
    "send-roll",
    (io) => io.press("Enter"),
    messages.getByLabel("Formula").filter({ hasText: ROLL_COMMAND.replace("/roll ", "") }),
    { dependsOn: ["type-roll"] },
  );

  // The GM starts a combat with the scene's tokens and rolls initiative.
  const tracker = gmPage.locator(".combat-tracker");
  const trackerDeps = (await tracker.isVisible()) ? [] : ["open-combat-tracker"];
  await openPanelSteps(gm, "combat-tracker:panel", "open-combat-tracker", tracker);
  const addSelected = gmPage.getByTestId("combat-tracker:add-selected");
  await gm.step("create-combat", (io) => io.tap(gmPage.getByTestId("combat-tracker:create")), addSelected, { dependsOn: trackerDeps });
  const gmSelectTool = gmPage.getByTestId("tool-select");
  await gm.step("choose-select-tool", async () => {}, isPressed(gmSelectTool));
  const rows = gmPage.locator('[data-testid^="combat-tracker:row-"]');
  let rowsBefore = 0;
  // The player's roll puts 3D dice on the GM's stage, and a left press on the stage while dice show only dismisses them. The GM clears them first, as a user would, so the selection presses below reach the stage.
  const diceLayer = gmPage.locator(".dice3d-dismiss");
  if ((await diceLayer.count()) > 0) {
    await gm.step(
      "dismiss-dice",
      async (io) => {
        await io.tapAt(await cellPoint(gm, GRID_PX, TOKEN_STEPS[0].cell), "stage, to dismiss the dice");
      },
      async () => {
        await expect(diceLayer).toHaveCount(0);
      },
      { dependsOn: ["choose-select-tool"] },
    );
  }
  for (const token of TOKEN_STEPS) {
    // The add button's label counts the selected tokens, and Add selected clears the count, so "(1)" proves this tap selected one.
    await gm.step(
      token.select,
      async (io) => {
        const cell = token.select === "select-hero-a" ? heroACell : token.cell;
        const point = await cellPoint(gm, GRID_PX, cell);
        await io.tapAt(point, `cell (${cell.col},${cell.row})`);
      },
      async () => {
        await expect(addSelected).toContainText("(1)");
      },
      { dependsOn: ["create-combat", "choose-select-tool"] },
    );
    await gm.step(
      token.add,
      async (io) => {
        rowsBefore = await rows.count();
        await io.tap(addSelected);
      },
      async () => {
        await expect(rows).toHaveCount(rowsBefore + 1);
      },
      { dependsOn: [token.select] },
    );
  }
  gm.note(
    "start-combat-with-scene-tokens: recorded as create-combat, then one select and one add step per token, then roll-initiative and begin-combat",
  );
  const initiative = gmPage.getByLabel("Initiative", { exact: true }).first();
  await gm.step(
    "roll-initiative",
    (io) => io.tap(gmPage.getByTestId("combat-tracker:roll-all")),
    async () => {
      await expect(initiative).not.toHaveValue("");
    },
    { dependsOn: ["add-hero-a"] },
  );
  await gm.step(
    "begin-combat",
    (io) => io.tap(gmPage.getByRole("button", { name: "Start", exact: true })),
    gmPage.getByTestId("combat-tracker:round").filter({ hasText: "Combat Round 1" }),
    {
      dependsOn: ["roll-initiative"],
    },
  );

  // The player opens the tracker once the combat runs, so the player's screen can show the turn.
  const combatBegan = gm.lastOutcome === "ok";
  const playerTracker = page.locator(".combat-tracker");
  const endMyTurn = page.getByTestId("combat-tracker:end-my-turn");
  if (combatBegan) await openPanelSteps(player, "combat-tracker:panel", "open-combat-tracker", playerTracker);

  // The GM advances until the current row names Mock Hero A, for at most one pass over the rows plus one.
  const current = tracker.locator('[aria-current="true"]');
  const heroIsCurrent = current.filter({ hasText: SEED_NAMES.heroA });
  const clock = async (): Promise<string> => `${await current.getAttribute("data-testid")}|${await tracker.innerText()}`;
  try {
    await gm.step(
      "advance-to-hero-a",
      async (io) => {
        const advances = (await rows.count()) + 1;
        for (let sent = 0; sent < advances && !(await heroIsCurrent.isVisible()); sent += 1) {
          const before = await clock();
          await io.tap(gmPage.getByTestId("combat-tracker:advance"));
          await expect.poll(clock, { message: "the turn did not advance" }).not.toBe(before);
        }
      },
      async () => {
        await expect(heroIsCurrent).toBeVisible();
      },
      { dependsOn: ["begin-combat"] },
    );
  } catch (error) {
    if (!combatBegan) throw error;
    const observed =
      (await current.count()) === 0
        ? "no row marked current"
        : `the current row reads "${(await current.first().innerText()).replace(/\s+/g, " ").trim()}"`;
    gm.note(`advance-to-hero-a: recorded ${gm.lastOutcome}; Mock Hero A was not found as the current row; ${observed}`);
  }

  // A step cannot depend on another role's step, so what the player's screen shows gates the player's steps here.
  const turnOffered =
    combatBegan &&
    (await endMyTurn.waitFor({ state: "visible", timeout: PLAYER_TURN_PROBE_MS }).then(
      () => true,
      () => false,
    ));
  // The offer can only be judged when the GM's step confirmed Mock Hero A is current.
  const turnConfirmed = combatBegan && gm.lastOutcome === "ok";
  if (turnConfirmed && !turnOffered) {
    player.note(
      "see-my-turn, end-my-turn: the player's tracker did not offer end-my-turn after the GM's advances; the control checks the combatant's owner field, which is stamped from the token's effective owner when the combatant is added, and the seed sets the actor's owner; cause not yet diagnosed",
    );
  } else if (!combatBegan) {
    player.note("see-my-turn, end-my-turn: not run; the GM's begin-combat did not complete");
  } else if (!turnConfirmed) {
    player.note(
      "see-my-turn, end-my-turn: the turn was not confirmed to be Mock Hero A's, so whether end-my-turn is offered could not be judged",
    );
  }
  if (turnOffered) {
    await player.step(
      "see-my-turn",
      async () => {},
      async () => {
        await expect(playerTracker.locator('[aria-current="true"]')).toHaveCount(1);
        await expect(endMyTurn).toBeVisible();
      },
    );
    // With one combatant in the combat the turn comes back to the player, so the button stays; the
    // tracker's header text (round and whose turn) changing is what proves the turn ended.
    const trackerHeader = playerTracker.locator("header").first();
    let headerBefore = "";
    await player.step(
      "end-my-turn",
      async (io) => {
        headerBefore = await trackerHeader.innerText();
        await io.tap(endMyTurn);
      },
      async () => {
        await expect.poll(() => trackerHeader.innerText()).not.toBe(headerBefore);
      },
      { dependsOn: ["see-my-turn"] },
    );
  }

  // The GM opens the briefing and presents it; it opens on the player's screen.
  const notesPanel = gmPage.getByTestId("notes-panel");
  const notesDeps = (await notesPanel.isVisible()) ? [] : ["open-notes"];
  await openPanelSteps(gm, "notes:panel", "open-notes", notesPanel);
  const playerNote = sheetWith(page, page.getByTestId("note-title"));
  await gm.step(
    "open-briefing",
    (io) => io.tap(notesPanel.getByTestId("note-open").filter({ hasText: SEED_NAMES.note })),
    gmPage.getByTestId("note-present"),
    { dependsOn: notesDeps },
  );
  await gm.step(
    "present-briefing",
    (io) => io.tap(gmPage.getByTestId("note-present")),
    async () => {
      await expect(playerNote).toBeVisible();
    },
    { dependsOn: ["open-briefing"] },
  );
  const presented = gm.lastOutcome === "ok";
  if (!presented) player.note("read-presented-note, close-presented-note: not run; the GM's present-briefing did not complete");
  if (presented) {
    await player.step(
      "read-presented-note",
      async () => {},
      async () => {
        await expect(playerNote.getByTestId("note-title")).toHaveValue(SEED_NAMES.note);
        await expect(playerNote.getByTestId("note-body")).toBeVisible();
      },
    );
    await player.step(
      "close-presented-note",
      (io) => io.tap(playerNote.locator("xpath=ancestor::*[contains(@class,'dv-groupview')][1]").locator(".sc-group-actions").getByRole("button", { name: "Close" })),
      async () => {
        await expect(playerNote).toBeHidden();
      },
      { dependsOn: ["read-presented-note"] },
    );
  }
});
