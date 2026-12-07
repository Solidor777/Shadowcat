import { expect } from "@playwright/test";
import { SEED_ACCOUNTS, SEED_NAMES, SEED_TOKEN_CELLS, seedWorld } from "../../e2e-support/ux-walk/seed-world";
import { GRID_PX } from "../../e2e-support/ux-walk/synthetic-art";
import { cellPoint, isPressed } from "../../e2e-support/ux-walk/stage-cells";
import { enterWorldSteps, openPanelSteps } from "../../e2e-support/ux-walk/steps";
import { test } from "../../e2e-support/ux-walk/walk-fixture";

// The GM runs the clock and the sound of a session: create a combat on the active scene, add the
// scene's tokens, roll initiative, run two turns, end the combat behind its confirmation, then play
// and stop a playlist, change a channel's volume, and pause and resume the session. The world is
// seeded with the keep active and the tour offers are off.

/** The scene's tokens: the step names and the cell each token stands on. */
const TOKEN_STEPS = [
  { select: "select-hero-a", add: "add-hero-a", cell: SEED_TOKEN_CELLS.heroA },
  { select: "select-hero-b", add: "add-hero-b", cell: SEED_TOKEN_CELLS.heroB },
  { select: "select-foe", add: "add-foe", cell: SEED_TOKEN_CELLS.foe },
] as const;

/** The search text that finds the seeded playlist. */
const PLAYLIST_SEARCH = "Mock";

test.use({ walkServerKind: "seeded" });

test("gm-session-combat-audio", async ({ openWalk, walkServer }) => {
  await seedWorld(walkServer.url);
  const session = await openWalk("gm");
  const page = session.page;
  await enterWorldSteps(session, SEED_ACCOUNTS.gm, SEED_NAMES.world);

  const tracker = page.locator(".combat-tracker");
  // The helper records the open step only when the panel was closed.
  const trackerDeps = (await tracker.isVisible()) ? [] : ["open-combat-tracker"];
  await openPanelSteps(session, "combat-tracker:panel", "open-combat-tracker", tracker);
  const addSelected = page.getByTestId("combat-tracker:add-selected");
  const create = page.getByTestId("combat-tracker:create");
  await session.step("create-combat", (io) => io.tap(create), addSelected, { dependsOn: trackerDeps });

  // Adding a token needs it selected, and the select tool must be active. A plain tap
  // replaces the selection, so each token is selected and added in turn.
  const selectTool = page.getByTestId("tool-select");
  // The select tool is the active tool from the start; tapping it again would turn it off, so the step only checks it.
  await session.step("choose-select-tool", async () => {}, isPressed(selectTool));
  const rows = page.locator('[data-testid^="combat-tracker:row-"]');
  let rowsBefore = 0;
  for (const token of TOKEN_STEPS) {
    await session.step(
      token.select,
      async (io) => {
        await io.tapAt(await cellPoint(session, GRID_PX, token.cell), `cell (${token.cell.col},${token.cell.row})`);
      },
      async () => {
        await expect(addSelected).toBeEnabled();
      },
      { dependsOn: ["create-combat", "choose-select-tool"] },
    );
    await session.step(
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
  session.note("add-combatants: one select and one add step per token; a tap on the token selects it, then Add selected adds it");

  const initiative = page.getByLabel("Initiative", { exact: true }).first();
  await session.step(
    "roll-initiative",
    (io) => io.tap(page.getByTestId("combat-tracker:roll-all")),
    async () => {
      await expect(initiative).not.toHaveValue("");
    },
    { dependsOn: ["add-hero-a"] },
  );
  await session.step("begin-combat", (io) => io.tap(page.getByRole("button", { name: "Start", exact: true })), page.getByTestId("combat-tracker:round").filter({ hasText: "Combat Round 1" }), {
    dependsOn: ["roll-initiative"],
  });

  const current = tracker.locator('[aria-current="true"]');
  const advance = page.getByTestId("combat-tracker:advance");
  // The clock moved when the tracker's text or the current row changes; a combat holding a single
  // combatant keeps its row and advances only the round readout.
  const clock = async (): Promise<string> => `${await current.getAttribute("data-testid")}|${await tracker.innerText()}`;
  let clockBefore = "";
  for (const name of ["next-turn", "next-turn-again"]) {
    await session.step(
      name,
      async (io) => {
        clockBefore = await clock();
        await io.tap(advance);
      },
      async () => {
        await expect.poll(clock, { message: "the turn did not advance" }).not.toBe(clockBefore);
      },
      { dependsOn: ["begin-combat"] },
    );
  }

  const end = page.getByTestId("combat-tracker:end");
  const endDialog = page.getByRole("alertdialog", { name: "End combat?", exact: true });
  await session.step("end-combat", (io) => io.tap(end), endDialog, {
    dependsOn: ["begin-combat"],
  });
  // End combat asks in a dialog; the dialog's confirm button ends the combat.
  await session.step(
    "confirm-end-combat",
    (io) => io.tap(endDialog.getByRole("button", { name: "End combat", exact: true })),
    page.getByText("No combat running on this scene."),
    { dependsOn: ["end-combat"] },
  );

  const audioPanel = page.getByTestId("audio-panel");
  const audioDeps = (await audioPanel.isVisible()) ? [] : ["open-audio"];
  await openPanelSteps(session, "audio:panel", "open-audio", audioPanel);
  const unlock = page.getByTestId("audio-unlock");
  await session.step("unlock-audio", (io) => io.tap(unlock), page.getByTestId("audio-mute-toggle"));

  // The playlist list is search-first, so the playlist is searched for before it can be played.
  const search = page.getByTestId("playlists-search");
  const playlistRow = page.getByTestId("playlist-row").filter({ hasText: SEED_NAMES.playlist });
  await session.step("search-playlists", (io) => io.typeInto(search, PLAYLIST_SEARCH), playlistRow, { dependsOn: audioDeps });
  await session.step("play-playlist", (io) => io.tap(playlistRow.getByTestId("playlist-play")), async () => {
    await expect(audioPanel).toHaveAttribute("data-audio-playing", "1");
  }, { dependsOn: ["search-playlists"] });

  const volume = page.getByTestId("channel-gain-ambience");
  let volumeBefore = "";
  await session.step(
    "change-volume",
    async (io) => {
      volumeBefore = await volume.inputValue();
      await io.tap(volume);
    },
    async () => {
      await expect(volume).not.toHaveValue(volumeBefore);
    },
    { dependsOn: audioDeps },
  );
  await session.step("stop-playlist", (io) => io.tap(page.getByTestId("playing-stop")), async () => {
    await expect(audioPanel).toHaveAttribute("data-audio-playing", "0");
  }, { dependsOn: ["play-playlist"] });

  // Pausing asks for an optional message first; the prompt is confirmed with no message.
  const pauseToggle = page.getByTestId("topbar-pause-toggle");
  const prompt = page.getByTestId("prompt-dialog");
  await session.step("pause-session", (io) => io.tap(pauseToggle), prompt);
  await session.step("confirm-pause", (io) => io.tap(page.getByTestId("prompt-dialog-confirm")), page.getByTestId("session-pause-banner"), {
    dependsOn: ["pause-session"],
  });
  await session.step(
    "resume-session",
    (io) => io.tap(pauseToggle),
    async () => {
      await expect(page.getByTestId("session-pause-banner")).toBeHidden();
    },
    { dependsOn: ["confirm-pause"] },
  );
});
