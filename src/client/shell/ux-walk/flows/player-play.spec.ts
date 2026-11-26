import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import {
  SEED_ACCOUNTS,
  SEED_NAMES,
  SEED_TOKEN_CELLS,
  seedWorld,
} from "../../e2e-support/ux-walk/seed-world";
import { GRID_PX } from "../../e2e-support/ux-walk/synthetic-art";
import {
  cellPoint,
  dragCells,
  isPressed,
  watchHost,
  watchPixels,
} from "../../e2e-support/ux-walk/stage-cells";
import {
  enterWorldSteps,
  openPanelSteps,
} from "../../e2e-support/ux-walk/steps";
import { test } from "../../e2e-support/ux-walk/walk-fixture";

// A player takes a turn at the table while the GM runs it: the player selects and drags their
// token, rolls from the character sheet and from the chat line, the GM starts a combat with the
// scene's tokens and advances to the player's turn, the player ends it, and the GM presents a
// note that opens on the player's screen. Both roles are signed in from the start. The world is
// seeded with the keep active and the tour offers off.

/** The cell the player's token is dragged to, two cells above its start. */
const DRAG_TARGET_CELL = {
  col: SEED_TOKEN_CELLS.heroA.col,
  row: SEED_TOKEN_CELLS.heroA.row - 2,
} as const;

/** The roll command the player types into the chat line. */
const ROLL_COMMAND = "/roll 1d20+2";

/** The formula the Mock Longsword's attack button rolls. */
const ATTACK_FORMULA = "1d20+5";

/** How long the GM's check for the player's "end my turn" control waits, in milliseconds. */
const PLAYER_TURN_PROBE_MS = 2_000;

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
  return page
    .getByRole("dialog", { name: "Sheet", exact: true })
    .filter({ has: content });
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

  // The player picks the select tool, then selects and drags their own token.
  const selectTool = page.getByTestId("tool-select");
  await player.step(
    "choose-select-tool",
    (io) => io.tap(selectTool),
    isPressed(selectTool),
  );
  // The selection ring is drawn on the canvas; the token quick-edit lives in a panel that is closed here.
  const selection = watchPixels(page);
  await player.step(
    "select-own-token",
    async (io) => {
      await selection.arm();
      const cell = SEED_TOKEN_CELLS.heroA;
      await io.tapAt(
        await cellPoint(player, GRID_PX, cell),
        `cell (${cell.col},${cell.row})`,
      );
    },
    selection.changed,
    { dependsOn: ["choose-select-tool"] },
  );
  const positions = watchHost(page, ["data-token-positions"]);
  const pixels = watchPixels(page);
  // A drag the stage refuses records no-feedback and throws; the walk goes on so the later steps are
  // still exercised, and the refusal text is kept as a note.
  const toasts = page.getByText("No route to that point.");
  try {
    await player.step(
      "drag-own-token",
      async (io) => {
        await positions.arm();
        await pixels.arm();
        await dragCells(
          player,
          io,
          GRID_PX,
          SEED_TOKEN_CELLS.heroA,
          DRAG_TARGET_CELL,
        );
      },
      async () => {
        await positions.changed();
        await pixels.changed();
      },
      { dependsOn: ["select-own-token"] },
    );
  } catch (error) {
    if (!(await toasts.isVisible())) throw error;
    player.note(
      'drag-own-token: the stage answered "No route to that point." and the token did not move',
    );
  }

  // The player opens the character sheet and rolls the longsword's attack.
  const actorsPanel = page.locator('[data-tour="actors.panel"]');
  await openPanelSteps(
    player,
    "actors:panel",
    "open-actor-browser",
    actorsPanel,
  );
  const row = page.locator('[data-tour="actors.list"] li').filter({
    has: page.getByRole("button", { name: SEED_NAMES.heroA, exact: true }),
  });
  const actorSheet = sheetWith(
    page,
    page.getByRole("heading", { name: SEED_NAMES.heroA }),
  );
  await player.step(
    "open-own-sheet",
    (io) => io.tap(row.getByRole("button", { name: "Open sheet" })),
    actorSheet,
  );
  const chatPanel = page.locator('[data-tour="chat.panel"]');
  await openPanelSteps(player, "chat:panel", "open-chat", chatPanel);
  const messages = chatPanel.locator('[data-tour="chat.messages"]');
  const itemSheet = sheetWith(
    page,
    page.getByRole("heading", { name: "Mock Longsword" }),
  );
  await player.step(
    "roll-from-sheet",
    async (io) => {
      await io.tap(actorSheet.getByRole("button", { name: "Mock Longsword" }));
      await expect(itemSheet).toBeVisible();
      await io.tap(
        itemSheet.getByRole("button", { name: `attack: ${ATTACK_FORMULA}` }),
      );
    },
    messages.getByLabel("Formula").filter({ hasText: ATTACK_FORMULA }),
    { dependsOn: ["open-own-sheet"] },
  );
  await player.step(
    "close-sheet",
    async (io) => {
      if (await itemSheet.isVisible())
        await io.tap(itemSheet.getByRole("button", { name: "Close" }));
      await io.tap(actorSheet.getByRole("button", { name: "Close" }));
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
  );
  await player.step(
    "send-roll",
    (io) => io.press("Enter"),
    messages
      .getByLabel("Formula")
      .filter({ hasText: ROLL_COMMAND.replace("/roll ", "") }),
    { dependsOn: ["type-roll"] },
  );

  // The GM starts a combat with the scene's tokens and rolls initiative.
  const tracker = gmPage.locator(".combat-tracker");
  await openPanelSteps(
    gm,
    "combat-tracker:panel",
    "open-combat-tracker",
    tracker,
  );
  const addSelected = gmPage.getByTestId("combat-tracker:add-selected");
  await gm.step(
    "create-combat",
    (io) => io.tap(gmPage.getByTestId("combat-tracker:create")),
    addSelected,
  );
  const gmSelectTool = gmPage.getByTestId("tool-select");
  await gm.step(
    "choose-select-tool",
    (io) => io.tap(gmSelectTool),
    isPressed(gmSelectTool),
  );
  const rows = gmPage.locator('[data-testid^="combat-tracker:row-"]');
  let rowsBefore = 0;
  for (const token of TOKEN_STEPS) {
    await gm.step(
      token.select,
      async (io) => {
        await io.tapAt(
          await cellPoint(gm, GRID_PX, token.cell),
          `cell (${token.cell.col},${token.cell.row})`,
        );
      },
      async () => {
        await expect(addSelected).toBeEnabled();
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
    gmPage.getByText("Round 1", { exact: true }),
    {
      dependsOn: ["roll-initiative"],
    },
  );

  // The player opens the tracker once the combat runs, so the player's screen can show the turn.
  const combatBegan = gm.lastOutcome === "ok";
  const playerTracker = page.locator(".combat-tracker");
  const endMyTurn = page.getByTestId("combat-tracker:end-my-turn");
  const playerCurrent = playerTracker.locator('[aria-current="true"]');
  if (combatBegan) {
    gm.note(
      "advance-to-hero-a: the combatant rows read 'Unnamed'; the turn owner is told from the player's end-my-turn control",
    );
    await openPanelSteps(
      player,
      "combat-tracker:panel",
      "open-combat-tracker",
      playerTracker,
    );
  }

  // The tracker rows carry no character name, so the GM cannot tell whose turn it is from the GM's
  // own screen. The GM advances once past every combatant, stopping early when the player's screen
  // offers "end my turn", which only the current combatant's owner can be offered.
  const clock = async (): Promise<string> =>
    `${await tracker.locator('[aria-current="true"]').getAttribute("data-testid")}|${await tracker.innerText()}`;
  const playersTurn = async (): Promise<boolean> =>
    endMyTurn.waitFor({ state: "visible", timeout: PLAYER_TURN_PROBE_MS }).then(
      () => true,
      () => false,
    );
  let clockAtStart = "";
  await gm.step(
    "advance-to-hero-a",
    async (io) => {
      clockAtStart = await clock();
      const advances = (await rows.count()) + 1;
      for (let sent = 0; sent < advances && !(await playersTurn()); sent += 1) {
        const before = await clock();
        await io.tap(gmPage.getByTestId("combat-tracker:advance"));
        await expect
          .poll(clock, { message: "the turn did not advance" })
          .not.toBe(before);
      }
    },
    async () => {
      expect(await clock()).not.toBe(clockAtStart);
    },
    { dependsOn: ["begin-combat"] },
  );
  // A step cannot depend on another role's step, so the GM's outcome gates the player's steps here.
  const turnAdvanced = gm.lastOutcome === "ok";
  const turnOffered = turnAdvanced && (await playersTurn());
  if (turnAdvanced && !turnOffered) {
    player.note(
      "see-my-turn, end-my-turn: no such control; across a full cycle of the combatants the player's tracker never offered end-my-turn (the control needs the combat's turn setting to let owners end their turn)",
    );
  } else if (!turnAdvanced) {
    player.note(
      "see-my-turn, end-my-turn: not run; the GM's advance-to-hero-a did not complete",
    );
  }

  if (turnOffered) {
    await player.step(
      "see-my-turn",
      async () => {},
      async () => {
        await expect(playerCurrent).toHaveCount(1);
        await expect(endMyTurn).toBeVisible();
      },
    );
    await player.step(
      "end-my-turn",
      (io) => io.tap(endMyTurn),
      async () => {
        await expect(endMyTurn).toBeHidden();
      },
      { dependsOn: ["see-my-turn"] },
    );
  }

  // The GM opens the briefing and presents it; it opens on the player's screen.
  const notesPanel = gmPage.getByTestId("notes-panel");
  await openPanelSteps(gm, "notes:panel", "open-notes", notesPanel);
  const playerNote = sheetWith(page, page.getByTestId("note-title"));
  await gm.step(
    "open-briefing",
    (io) =>
      io.tap(
        notesPanel
          .getByTestId("note-open")
          .filter({ hasText: SEED_NAMES.note }),
      ),
    gmPage.getByTestId("note-present"),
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
  if (!presented)
    player.note(
      "read-presented-note, close-presented-note: not run; the GM's present-briefing did not complete",
    );
  if (presented) {
    await player.step(
      "read-presented-note",
      async () => {},
      async () => {
        await expect(playerNote.getByTestId("note-title")).toHaveValue(
          SEED_NAMES.note,
        );
        await expect(playerNote.getByTestId("note-body")).toBeVisible();
      },
    );
    await player.step(
      "close-presented-note",
      (io) => io.tap(playerNote.getByRole("button", { name: "Close" })),
      async () => {
        await expect(playerNote).toBeHidden();
      },
      { dependsOn: ["read-presented-note"] },
    );
  }
});
