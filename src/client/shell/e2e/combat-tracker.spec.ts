import { test, expect, mainButton, login, createAccount, DUAL_SESSION_TIMEOUT_MS, newE2EContext, openPanel } from "./fixtures";
import { pickDropdown } from "./dropdown-support";
import type { Page } from "@playwright/test";
import { activateTool, clickScene } from "./stage-gestures";
import { latchTextSeen } from "./transient-latch";
import type { ScenePoint } from "./stage-gestures";

// A 1×1 PNG used as token art (same fixture `hex-movement.spec.ts`/`assets.spec.ts` use).
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgAB" +
    "DQottAAAAABJRU5ErkJggg==",
  "base64",
);

const VIEWPORT = { width: 1600, height: 1000 };
test.use({ viewport: VIEWPORT });

function stageHost(page: Page) {
  return page.locator(".stage-host");
}

async function openTracker(page: Page): Promise<void> {
  await page.getByTestId("launcher-trigger").click();
  await page.getByTestId("launcher-item-combat-tracker:panel").click();
}

async function closeTracker(page: Page): Promise<void> {
  await page.getByTestId("launcher-trigger").click();
  await page.getByTestId("launcher-item-combat-tracker:panel").click();
}

/** Activates the place tool, picks the first asset once, then places one raw token per
 * point. The tool stays active and the picked asset persists across placements (a second
 * `tool-place` click would toggle the tool OFF), so both are done exactly once.
 * @param page The GM's page.
 * @param points Canvas-local points to place a token at, in order.
 */
async function placeTokens(page: Page, points: readonly ScenePoint[]): Promise<void> {
  await page.getByTestId("tool-place").click();
  const pick = page.getByTestId("picker-asset").first();
  await expect(pick).toBeVisible({ timeout: 10_000 });
  await pick.click();
  for (const p of points) await clickScene(page, p);
}

// Two browser contexts (GM + invited player), the `hex-movement.spec.ts` seating flow: the GM
// creates the world/player account/invite, the player redeems it, and the GM re-enters so the
// freshly seated player is assignable as a token owner (AppContext's member roster is a
// session-start snapshot). Everything the tracker does afterward — turn advance, hide/reveal,
// rewind, end — is asserted on BOTH browsers, since the server is the sole authority for what
// each side ever sees.
test("the combat tracker runs a full turn cycle across a GM and player session", async ({
  page,
  browser,
  account,
}) => {
  test.setTimeout(DUAL_SESSION_TIMEOUT_MS);

  const playerName = `player-${test.info().workerIndex}-${Date.now().toString(36)}`;
  const playerPassword = "pw-player-e2e";
  const worldName = `Combat Tracker World ${Date.now().toString(36)}`;

  const gm = page;
  await login(gm, account.username, account.password);
  await gm.getByLabel("New world name").fill(worldName);
  await gm.getByRole("button", { name: "Create world" }).click();
  await expect(stageHost(gm)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

  await gm.getByTestId("launcher-trigger").click();
  await gm.getByTestId("launcher-item-settings:panel").click();
  await createAccount(gm, playerName, playerPassword);
  await pickDropdown(gm.getByLabel(/^Role(: .*)?$/), { label: "player" });
  await mainButton(gm, "Create invite").click();
  const code = await gm.getByLabel("Code", { exact: true }).inputValue();
  expect(code.length).toBeGreaterThan(0);

  const playerCtx = await newE2EContext(browser, {
    baseURL: test.info().project.use.baseURL,
    viewport: VIEWPORT,
  });
  const player = await playerCtx.newPage();

  try {
    await login(player, playerName, playerPassword);
    await player.getByLabel("Invite code").fill(code);
    await player.getByRole("button", { name: "Join with an invite code" }).click();
    await expect(stageHost(player)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

    // Re-enter as the GM so the freshly seated player is assignable as a token owner. "Leave
    // world" lives inside the settings panel's content, so that panel stays open until this
    // click; the persisted layout re-docks it on re-entry, and it closes only then.
    await gm.getByRole("button", { name: /leave world/i }).click();
    await gm.getByRole("button", { name: new RegExp(worldName) }).click();
    await expect(stageHost(gm)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
    await gm.getByTestId("launcher-trigger").click();
    await gm.getByTestId("launcher-item-settings:panel").click();

    // Token art, then two tokens: one for the player, one an unassigned NPC.
    await gm.getByTestId("launcher-trigger").click();
    await gm.getByTestId("launcher-item-asset-browser:panel").click();
    await gm.getByTestId("asset-upload-input").setInputFiles({ name: "tok.png", mimeType: "image/png", buffer: PNG_1X1 });
    await expect(gm.getByTestId("asset-tile")).toHaveCount(1);

    await placeTokens(gm, [{ x: 200, y: 300 }, { x: 400, y: 300 }]);
    await expect(stageHost(gm)).toHaveAttribute("data-token-count", "2", { timeout: 15_000 });
    await gm.getByTestId("launcher-trigger").click();
    await gm.getByTestId("launcher-item-asset-browser:panel").click();

    // Assign the first token's owner to the player via the inspector.
    await gm.getByTestId("launcher-trigger").click();
    await gm.getByTestId("launcher-item-scene-tools:inspector").click();
    await activateTool(gm, "select");
    await clickScene(gm, { x: 200, y: 300 });
    await pickDropdown(gm.getByLabel("Token owner"), { label: playerName });
    await expect(gm.getByText(`Effective owner: ${playerName}`)).toBeVisible({ timeout: 15_000 });

    // Extend the selection to the NPC token for the tracker's "add selected": Shift+click adds
    // to the select tool's selection (a plain click replaces it; a pointer-down on empty
    // ground clears it — there is no marquee).
    await gm.keyboard.down("Shift");
    await clickScene(gm, { x: 400, y: 300 });
    await gm.keyboard.up("Shift");
    await gm.getByTestId("launcher-trigger").click();
    await gm.getByTestId("launcher-item-actors:panel").click();

    // Open the tracker; create the combat and add both selected tokens plus an event.
    await openTracker(gm);
    await gm.getByTestId("combat-tracker:create").click();
    await expect(gm.getByTestId("combat-tracker:add-selected")).toBeEnabled({ timeout: 15_000 });
    await gm.getByTestId("combat-tracker:add-selected").click();

    await gm.getByRole("button", { name: "Add event" }).click();
    await gm.getByLabel("Event name", { exact: true }).fill("Trap trigger");
    await gm.getByLabel("Turns remaining", { exact: true }).fill("1");
    await gm.getByLabel("Message", { exact: true }).fill("The floor gives way!");
    await gm.getByTestId("combat-tracker:add-event").click();

    await openTracker(player);

    // Roll all with 1d20 — both actor rows gain an initiative value, and the two rolls
    // (the event never rolls) each post a roll card to chat — combat intents reach chat, not
    // just the tracker's own state.
    await gm.getByTestId("combat-tracker:roll-all").click();
    await expect(gm.getByLabel("Initiative", { exact: true }).first()).not.toHaveValue("", { timeout: 15_000 });
    // Chat and Combat are tabs of one group: bring Chat forward to read the roll cards, then
    // Combat back for the tracker controls.
    await openPanel(gm, "chat:panel");
    await openPanel(player, "chat:panel");
    await expect(gm.locator(".roll-block")).toHaveCount(2, { timeout: 15_000 });
    await expect(player.locator(".roll-block")).toHaveCount(2, { timeout: 15_000 });
    await openPanel(gm, "combat-tracker:panel");
    await openPanel(player, "combat-tracker:panel");

    // No tracker row is wider than the tracker's panel at laptop and tablet widths: every control
    // wraps inside the row instead of overflowing it.
    for (const width of [1366, 1024]) {
      await gm.setViewportSize({ width, height: VIEWPORT.height });
      const overflow = await gm.locator(".combat-tracker .row").evaluateAll((rows) =>
        rows.filter((row) => row.scrollWidth > (row.closest(".combat-tracker") as HTMLElement).clientWidth).length,
      );
      expect(overflow, `rows wider than the panel at ${width}px`).toBe(0);
    }
    await gm.setViewportSize(VIEWPORT);
    // The "your turn" notice is a toast that auto-dismisses after 5 s and fires the moment the clock
    // lands on the player's own row — which may be the very first turn — so its latch is installed
    // BEFORE Start and read once the advance loop below has landed there. A polled visibility
    // assertion could straddle the toast's lifetime.
    const yourTurnNotice = await latchTextSeen(player, "It's your turn!");

    // Start the combat — round 1, the first row is aria-current on BOTH browsers.
    await gm.getByTestId("combat-tracker:start").click();
    await expect(gm.getByTestId("combat-tracker:round")).toHaveText("Combat round 1", { timeout: 15_000 });
    await expect(gm.locator('[aria-current="true"]')).toHaveCount(1, { timeout: 15_000 });
    await expect(player.locator('[aria-current="true"]')).toHaveCount(1, { timeout: 15_000 });

    // Whichever row is current, advance the clock until it lands on the player's own row so the
    // "your turn" notice and End-my-turn assertions below are deterministic regardless of turn
    // order (initiative is random). "End my turn" renders on the player's header only during
    // their own turn (owner-may-end turn control), so it is the player-side signal; each GM-side
    // Advance is followed by waiting for the player's tracker to show the same current row, so
    // the check never runs against a stale view and skips past the player's turn.
    const gmCurrentRow = gm.locator('[aria-current="true"]');
    for (let i = 0; i < 4; i++) {
      if ((await player.getByTestId("combat-tracker:end-my-turn").count()) > 0) break;
      const before = await gmCurrentRow.getAttribute("data-testid");
      await gm.getByTestId("combat-tracker:advance").click();
      await expect(gmCurrentRow).not.toHaveAttribute("data-testid", before!, { timeout: 15_000 });
      const after = await gmCurrentRow.getAttribute("data-testid");
      await expect(player.locator('[aria-current="true"]')).toHaveAttribute("data-testid", after!, { timeout: 15_000 });
    }

    await expect.poll(() => yourTurnNotice.seen(), { timeout: 60_000 }).toBe(true);
    await player.getByTestId("combat-tracker:end-my-turn").click();
    await test.step("the own-turn notice is gone once the turn passes to another combatant", async () => {
      // Under the notice's 5 s self-close, so only the turn ending can have removed it.
      await expect(player.getByText("It's your turn!")).toHaveCount(0, { timeout: 3_000 });
    });
    await expect(gm.locator('[aria-current="true"]')).toHaveCount(1, { timeout: 15_000 });

    // Advance through the event's own turn: its lifespan (1) exhausts and the row disappears —
    // asserted on both browsers.
    for (let i = 0; i < 4; i++) {
      const eventGone = (await gm.getByText("Trap trigger").count()) === 0;
      if (eventGone) break;
      await gm.getByTestId("combat-tracker:advance").click();
    }
    await expect(gm.getByText("Trap trigger")).toHaveCount(0, { timeout: 15_000 });
    await expect(player.getByText("Trap trigger")).toHaveCount(0, { timeout: 15_000 });

    // The event's own turn posted its authored message to chat (a public "combat" channel
    // notice, `resolve_event`'s own message doc) — visible to both browsers.
    await openPanel(gm, "chat:panel");
    await openPanel(player, "chat:panel");
    await expect(gm.getByText("The floor gives way!")).toBeVisible({ timeout: 15_000 });
    await expect(player.getByText("The floor gives way!")).toBeVisible({ timeout: 15_000 });
    await openPanel(gm, "combat-tracker:panel");
    await openPanel(player, "combat-tracker:panel");

    // Hide the NPC (unassigned) row — it vanishes from the player's tracker live; reveal returns.
    // The NPC row is the one the PLAYER cannot act on: their own row carries the editable
    // initiative input, the NPC's shows initiative as text.
    const npcRowTestId = await player
      .locator('[data-testid^="combat-tracker:row-"]')
      .filter({ hasNot: player.getByLabel("Initiative", { exact: true }) })
      .getAttribute("data-testid");
    expect(npcRowTestId).toBeTruthy();
    const npcHideButton = gm.getByTestId(npcRowTestId!.replace("combat-tracker:row-", "combat-tracker:hide-"));
    await npcHideButton.click();
    await expect(player.getByTestId(npcRowTestId!)).toHaveCount(0, { timeout: 15_000 });
    await npcHideButton.click();
    await expect(player.getByTestId(npcRowTestId!)).toHaveCount(1, { timeout: 15_000 });

    // Rewind — the previous row is current again on both browsers.
    // The round readout changes in the same command as the current row, and rewinding from a round's
    // first turn also steps the round back, so the round is read only once the current row has moved.
    const currentBeforeRewind = await gm.locator('[aria-current="true"]').getAttribute("data-testid");
    await gm.getByTestId("combat-tracker:rewind").click();
    await expect(gm.locator('[aria-current="true"]')).not.toHaveAttribute("data-testid", currentBeforeRewind!, { timeout: 15_000 });
    await expect(gm.locator('[aria-current="true"]')).toHaveCount(1, { timeout: 15_000 });
    await expect(player.locator('[aria-current="true"]')).toHaveCount(1, { timeout: 15_000 });

    // Next round skips to the first turn of the following round on both browsers; Previous round
    // returns to the first turn of the round before.
    const roundText = (await gm.getByTestId("combat-tracker:round").textContent()) ?? "";
    const round = Number(roundText.replace(/\D+/g, ""));
    await gm.getByTestId("combat-tracker:advance-round").click();
    await expect(gm.getByTestId("combat-tracker:round")).toHaveText(`Combat round ${round + 1}`, { timeout: 15_000 });
    await expect(player.getByTestId("combat-tracker:round")).toHaveText(`Combat round ${round + 1}`, { timeout: 15_000 });
    await gm.getByTestId("combat-tracker:rewind-round").click();
    await expect(gm.getByTestId("combat-tracker:round")).toHaveText(`Combat round ${round}`, { timeout: 15_000 });
    await expect(player.getByTestId("combat-tracker:round")).toHaveText(`Combat round ${round}`, { timeout: 15_000 });

    // The row menu: the GM's "…" button opens the four entries; Clear initiative empties that row's
    // initiative (its dice button returns); Remove asks first, and cancelling keeps the row. The row
    // is one that does not hold the turn: the turn-holder's Remove is disabled, and which row holds
    // the turn follows the random initiative.
    const menuRowTestId = await gm
      .locator('[data-testid^="combat-tracker:row-"]:not([aria-current="true"])')
      .first()
      .getAttribute("data-testid");
    expect(menuRowTestId).toBeTruthy();
    const menuRow = gm.getByTestId(menuRowTestId!);
    await menuRow.getByRole("button", { name: "Combatant actions" }).click();
    await expect(gm.getByTestId("context-menu").getByRole("menuitem")).toHaveCount(4);
    await gm.getByTestId("context-menu-item-clear").click();
    await expect(menuRow.getByTestId(menuRowTestId!.replace("combat-tracker:row-", "combat-tracker:roll-"))).toBeVisible({ timeout: 15_000 });
    await menuRow.getByRole("button", { name: "Combatant actions" }).click();
    await gm.getByTestId("context-menu-item-remove").click();
    await gm.getByTestId("confirm-dialog-cancel").click();
    await expect(gm.getByTestId(menuRowTestId!)).toHaveCount(1);

    // End combat asks for confirmation, then the tracker shows the empty state and the combat is
    // gone for the player.
    await gm.getByTestId("combat-tracker:end").click();
    await gm.getByTestId("confirm-dialog-confirm").click();
    await expect(gm.getByText("No combat running on this scene.")).toBeVisible({ timeout: 15_000 });
    await expect(player.getByText("No combat is running.")).toBeVisible({ timeout: 15_000 });

    // Compact viewport smoke, reusing the player context: the panel reflows into its compact
    // layout (this end-to-end assertion is a class check only). The ≥44px coarse-pointer touch
    // floor on every compact-branch button/input is pinned at the unit level, against each
    // component's own styles: `CombatTrackerPanel.touch.test.ts`'s "every button/input carries
    // the 44px coarse-target rule" case, covering CombatTrackerPanel/CombatHeader/CombatantRow.
    await player.setViewportSize({ width: 390, height: 844 });
    await expect(player.locator(".combat-tracker")).toHaveClass(/\bcompact\b/, { timeout: 15_000 });

    await closeTracker(player);
  } finally {
    await playerCtx.close();
  }
});

// A dock of the default desktop size (1280x800) is shorter than the rows: scrolling them to the end
// moves only the rows region, so the header and the bottom bar stay inside the dock's visible area
// and the window and the dock itself does not scroll.
test("the combat tracker keeps its header and bottom bar in view while the rows scroll", async ({
  page,
  account,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill(`Tracker Layout World ${Date.now().toString(36)}`);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(stageHost(page)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

  await openTracker(page);
  await page.getByTestId("combat-tracker:create").click();
  await expect(page.getByRole("button", { name: "Add event" })).toBeVisible({ timeout: 15_000 });
  for (const n of [1, 2, 3, 4]) {
    await page.getByRole("button", { name: "Add event" }).click();
    await page.getByLabel("Event name", { exact: true }).fill(`Trap ${n}`);
    await page.getByLabel("Turns remaining", { exact: true }).fill("1");
    await page.getByLabel("Message", { exact: true }).fill("The floor gives way!");
    await page.getByTestId("combat-tracker:add-event").click();
    await expect(page.getByText(`Trap ${n}`)).toBeVisible({ timeout: 15_000 });
  }

  const tracker = page.locator(".combat-tracker");
  await expect
    .poll(
      () =>
        tracker.evaluate((el) => {
          const body = el.querySelector(".body") as HTMLElement;
          const rowsScroll = body.scrollHeight > body.clientHeight;
          body.scrollTop = body.scrollHeight;
          const box = (node: Element) => node.getBoundingClientRect();
          const clip = box(el.closest(".panel-slot") as Element);
          const header = box(el.querySelector("header") as Element);
          const bar = box(el.querySelector(".bar") as Element);
          return {
            rowsScroll,
            headerInside: header.top >= clip.top - 1,
            barInside: bar.bottom <= clip.bottom + 1 && bar.bottom <= window.innerHeight,
            dockScrolled: (el.closest(".panel-slot") as HTMLElement | null)?.scrollTop ?? 0,
          };
        }),
      { message: "header and bottom bar stay in view while the rows scroll", timeout: 10_000 },
    )
    .toEqual({ rowsScroll: true, headerInside: true, barInside: true, dockScrolled: 0 });
});

// A viewport too short for even the menu header and one row makes the whole tracker one scrolling
// column: the root is the scroll region, and scrolling it brings the Start button into reach.
test("the combat tracker scrolls as one column in a viewport too short for it, and the Start button stays clickable", async ({
  page,
  account,
}) => {
  await page.setViewportSize({ width: 1280, height: 360 });
  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill(`Tracker Column World ${Date.now().toString(36)}`);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(stageHost(page)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

  await openTracker(page);
  await page.getByTestId("combat-tracker:create").click();
  await expect(page.getByRole("button", { name: "Add event" })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Add event" }).click();
  await page.getByLabel("Event name", { exact: true }).fill("Trap 1");
  await page.getByLabel("Turns remaining", { exact: true }).fill("1");
  await page.getByLabel("Message", { exact: true }).fill("The floor gives way!");
  await page.getByTestId("combat-tracker:add-event").click();
  await expect(page.getByText("Trap 1")).toBeVisible({ timeout: 15_000 });

  const tracker = page.locator(".combat-tracker");
  await expect(tracker).toHaveClass(/column/, { timeout: 10_000 });
  await expect
    .poll(() => tracker.evaluate((el) => el.scrollHeight > el.clientHeight), { message: "the tracker root is the scroll region" })
    .toBe(true);

  const start = page.getByTestId("combat-tracker:start");
  await start.scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      tracker.evaluate((el) => {
        const bar = el.querySelector(".bar") as Element;
        const clip = el.getBoundingClientRect();
        return { barInside: bar.getBoundingClientRect().bottom <= clip.bottom + 1, scrolled: el.scrollTop > 0 };
      }),
    )
    .toEqual({ barInside: true, scrolled: true });
  // A combat of one event has nobody to start, so the server answers the click with a notice; the notice shows the click reached the server.
  await start.click();
  await expect(page.getByText("nothing to do").first()).toBeVisible({ timeout: 15_000 });
});
