import { expect } from "@playwright/test";
import { SEED_ACCOUNTS, SEED_NAMES, seedWorld } from "../../e2e-support/ux-walk/seed-world";
import { cellPoint, dragCells, isPressed, watchHost } from "../../e2e-support/ux-walk/stage-cells";
import { enterWorldSteps, openPanelSteps, stageHost } from "../../e2e-support/ux-walk/steps";
import { test } from "../../e2e-support/ux-walk/walk-fixture";

// The GM runs a session at the table: activate the keep, select and drag a hero's token, view the
// stage as that hero's player, ping the stage, then chat and roll. The world is seeded without an
// active scene and the tour offers are off.

/** The seeded grid cell size, in pixels. */
const GRID_PX = 70;

/** The cell Mock Hero A's token starts on. */
const HERO_CELL = { col: 3, row: 7 } as const;

/** The cell the drag ends on, three cells right of the hero. */
const DRAG_TARGET_CELL = { col: 6, row: 7 } as const;

/** The cell the ping lands on. */
const PING_CELL = { col: 10, row: 7 } as const;

/** How long the see-as option's text may take to read, in milliseconds. */
const OPTION_READ_TIMEOUT_MS = 1_000;

/** The text of the chat message. */
const CHAT_MESSAGE = "Synthetic session message.";

/** The roll command the walk sends. */
const ROLL_COMMAND = "/roll 1d20+3";

test.use({ walkServerKind: "seeded" });

test("gm-session-table", async ({ openWalk, walkServer }) => {
  const seeded = await seedWorld(walkServer.url, { activateScene: false });
  const session = await openWalk("gm");
  const page = session.page;
  const host = stageHost(page);
  await enterWorldSteps(session, SEED_ACCOUNTS.gm, SEED_NAMES.world);

  const sceneBrowser = page.locator('[data-tour="scene-browser.panel"]');
  await openPanelSteps(session, "scene-browser:panel", "open-scene-browser", sceneBrowser);
  const keepRow = page.locator('[data-tour="scene-browser.list"] > li').first();
  await session.step(
    "activate-keep",
    (io) => io.tap(keepRow.getByRole("button", { name: "Activate", exact: true })),
    async () => {
      await expect(keepRow.getByText("Active", { exact: true })).toBeVisible();
      await expect(host).toHaveAttribute("data-background", /.+/);
    },
  );

  // No tool is active until one is chosen, so the select tool is chosen first.
  const selectTool = page.getByTestId("tool-select");
  await session.step("choose-select-tool", (io) => io.tap(selectTool), isPressed(selectTool), { dependsOn: ["activate-keep"] });
  const speakAs = page.getByTestId("speak-as-token");
  const heroPoint = () => cellPoint(session, GRID_PX, HERO_CELL);
  await session.step(
    "select-hero-a",
    async (io) => {
      await io.tapAt(await heroPoint(), `cell (${HERO_CELL.col},${HERO_CELL.row})`);
    },
    speakAs,
    { dependsOn: ["choose-select-tool"] },
  );

  const positions = watchHost(page, ["data-token-positions"]);
  await session.step(
    "drag-hero-a",
    async (io) => {
      await positions.arm();
      await dragCells(session, io, GRID_PX, HERO_CELL, DRAG_TARGET_CELL);
    },
    positions.changed,
    { dependsOn: ["select-hero-a"] },
  );
  session.note(
    "move-with-keys: no such control; no arrow-key handler moves a token, so the step is left out",
  );

  const gmView = page.getByTestId("gm-view-select");
  // The picker lists the owners of the viewed scene's tokens; its option text names the member.
  const heroPlayerOption = gmView.locator(`option[value="as:${seeded.playerA.id}"]`);
  await session.step(
    "view-as-hero-a",
    async (io) => {
      // An absent option leaves the label empty, which the choose input records as a blocked step.
      const label = await heroPlayerOption.textContent({ timeout: OPTION_READ_TIMEOUT_MS }).catch(() => "");
      await io.choose(gmView, (label ?? "").trim());
    },
    async () => {
      await expect(host).toHaveAttribute("data-gm-view", /^as:/);
    },
    { dependsOn: ["activate-keep"] },
  );
  await session.step(
    "clear-vision-view",
    (io) => io.choose(gmView, "See all"),
    async () => {
      await expect(host).toHaveAttribute("data-gm-view", "all");
    },
    { dependsOn: ["view-as-hero-a"] },
  );

  const pingTool = page.getByTestId("tool-ping");
  await session.step("choose-ping", (io) => io.tap(pingTool), isPressed(pingTool));
  const pings = watchHost(page, ["data-last-ping"]);
  await session.step(
    "ping-stage",
    async (io) => {
      await pings.arm();
      await io.tapAt(await cellPoint(session, GRID_PX, PING_CELL), `cell (${PING_CELL.col},${PING_CELL.row})`);
    },
    pings.changed,
    { dependsOn: ["choose-ping", "activate-keep"] },
  );

  const chatPanel = page.locator('[data-tour="chat.panel"]');
  await openPanelSteps(session, "chat:panel", "open-chat", chatPanel);
  const messages = chatPanel.locator('[data-tour="chat.messages"]');
  const composer = page.locator("#chat-composer-input");
  await session.step(
    "type-chat-message",
    (io) => io.typeInto(composer, CHAT_MESSAGE),
    async () => {
      await expect(composer).toHaveValue(CHAT_MESSAGE);
    },
  );
  await session.step("send-message", (io) => io.press("Enter"), messages.getByText(CHAT_MESSAGE), {
    dependsOn: ["type-chat-message"],
  });
  await session.step(
    "type-roll",
    (io) => io.typeInto(composer, ROLL_COMMAND, { replace: true }),
    async () => {
      await expect(composer).toHaveValue(ROLL_COMMAND);
    },
  );
  // A roll message renders as a roll block; the roll-details button belongs to rolls embedded in
  // other messages, so it is absent from this card.
  await session.step(
    "send-roll",
    (io) => io.press("Enter"),
    messages.getByLabel("Formula").filter({ hasText: ROLL_COMMAND.replace("/roll ", "") }),
    { dependsOn: ["type-roll"] },
  );
  session.note("open-roll-details: no such control; the roll card has no details button, it shows the dice and the GM's recalculation buttons inline");
});
