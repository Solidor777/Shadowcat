import { test, expect, mainButton, login, createAccount, openPanel, DUAL_SESSION_TIMEOUT_MS, newE2EContext } from "./fixtures";
import { pickDropdown } from "./dropdown-support";
import type { Page } from "@playwright/test";

function stageHost(page: Page) {
  return page.locator(".stage-host");
}

/** Logs `page` in and creates+enters a fresh world named `name`.
 * @param page The page to drive.
 * @param name The world's display name.
 * @param account The worker's GM account.
 */
async function enterFreshWorld(
  page: Page,
  name: string,
  account: { username: string; password: string },
): Promise<void> {
  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill(name);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(stageHost(page)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
}

// Dual-session (GM + invited player), the `combat-tracker.spec.ts`/`hex-movement.spec.ts`
// seating flow: the GM creates the world/player account/invite, the player redeems it, and the
// GM re-enters so the freshly seated player is visible for the rest of the scenario.
test("notes: create, edit, share, roll from a shared body, and a shared child note", async ({
  page,
  browser,
  account,
}) => {
  test.setTimeout(DUAL_SESSION_TIMEOUT_MS);

  const playerName = `player-${test.info().workerIndex}-${Date.now().toString(36)}`;
  const playerPassword = "pw-player-e2e";
  const worldName = `Notes World ${Date.now().toString(36)}`;

  const gm = page;
  await enterFreshWorld(gm, worldName, account);

  await openPanel(gm, "settings:panel");
  await createAccount(gm, playerName, playerPassword);
  await pickDropdown(gm.getByLabel("Role", { exact: true }), { label: "player" });
  await mainButton(gm, "Create invite").click();
  const code = await gm.getByLabel("Code", { exact: true }).inputValue();
  expect(code.length).toBeGreaterThan(0);

  const playerCtx = await newE2EContext(browser, { baseURL: test.info().project.use.baseURL });
  const player = await playerCtx.newPage();

  try {
    await login(player, playerName, playerPassword);
    await player.getByLabel("Invite code").fill(code);
    await player.getByRole("button", { name: "Join with an invite code" }).click();
    await expect(stageHost(player)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

    // Re-enter as the GM so the freshly seated player is visible to the rest of the scenario
    // (AppContext's member roster is a session-start snapshot).
    await gm.getByRole("button", { name: /leave world/i }).click();
    await gm.getByRole("button", { name: new RegExp(worldName) }).click();
    await expect(stageHost(gm)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

    // The GM creates a private note and opens its sheet.
    await openPanel(gm, "notes:panel");
    await gm.getByTestId("notes-name").fill("Session 1");
    await gm.getByTestId("notes-create").click();
    const gmSheet = gm.getByRole("dialog", { name: "Sheet", exact: true }).filter({ hasText: "Session 1" });
    await expect(gmSheet).toBeVisible({ timeout: 15_000 });

    // Edit the body: bold markdown plus an inline roll button, then Save.
    await gmSheet.getByTestId("note-edit").click();
    await gmSheet.getByTestId("note-source").fill("**bold** [[roll:1d6|Luck]]");
    await gmSheet.getByTestId("note-save").click();
    const gmBody = gmSheet.getByTestId("note-body");
    await expect(gmBody.locator("strong")).toBeVisible({ timeout: 15_000 });
    await expect(gmBody.getByRole("button", { name: "Luck" })).toBeVisible();

    // The player's notes panel is empty — the note is private by default.
    await openPanel(player, "notes:panel");
    await expect(player.getByTestId("note-row")).toHaveCount(0);

    // The GM shares it (visibility: shared); the player's panel now lists it live.
    await pickDropdown(gmSheet.getByTestId("permissions-default"), { label: "Can view" });
    await expect(player.getByTestId("note-row")).toHaveCount(1, { timeout: 15_000 });

    // Opening it shows the body with NO textarea/Edit control (the player is a reader, not the
    // author, and never granted `core:edit_permissions`/write on the source).
    await player.getByTestId("note-open").click();
    const playerSheet = player
      .getByRole("dialog", { name: "Sheet", exact: true })
      .filter({ hasText: "Session 1" });
    await expect(playerSheet).toBeVisible({ timeout: 15_000 });
    await expect(playerSheet.getByTestId("note-edit")).toHaveCount(0);
    await expect(playerSheet.getByTestId("note-source")).toHaveCount(0);
    await expect(playerSheet.getByTestId("note-body").locator("strong")).toBeVisible();

    // The player clicks the roll button; the chat panel shows a roll card.
    // Chat docks as a tab beside Notes, so it is brought forward to see the card.
    await playerSheet.getByRole("button", { name: "Luck" }).click();
    await openPanel(player, "chat:panel");
    await expect(player.locator(".roll-block")).toHaveCount(1, { timeout: 15_000 });

    // The GM creates a child note from the sheet — private by default, so it doesn't yet reach
    // the player's tree under "Session 1" (no toggle renders: this recipient's view of the
    // parent has no children).
    await gmSheet.getByTestId("note-new-child").click();
    // Scoped by the sheet's own <h2> heading (found by its class, since a panel heading is hidden unless the tabs are icons), not `hasText` on the whole dialog: the PARENT
    // sheet's freshly re-rendered children list now also contains the text "Untitled note"
    // (as a child-row button), so a `hasText` filter would match both open dialogs.
    const gmChildSheet = gm
      .getByRole("dialog", { name: "Sheet", exact: true })
      .filter({ has: gm.locator("h2.panel-title", { hasText: "Untitled note" }) });
    await expect(gmChildSheet).toBeVisible({ timeout: 15_000 });
    await openPanel(player, "notes:panel");
    await expect(player.getByTestId("note-toggle")).toHaveCount(0);

    // Sharing the child surfaces it under its parent (its `parent_id` resolves in the player's
    // view, so it nests rather than promoting to root).
    await pickDropdown(gmChildSheet.getByTestId("permissions-default"), { label: "Can view" });
    await openPanel(player, "notes:panel");
    await expect(player.getByTestId("note-toggle")).toHaveCount(1, { timeout: 15_000 });
    await player.getByTestId("note-toggle").click();
    await expect(player.getByTestId("note-row")).toHaveCount(2);
  } finally {
    await playerCtx.close();
  }
});

test("a long note name stays on one line beside the actions button in a narrow panel", async ({ page, account }) => {
  await enterFreshWorld(page, `Notes Row World ${Date.now().toString(36)}`, account);
  await openPanel(page, "notes:panel");
  const longName = "A very long note name that would wrap over several lines in a narrow panel ".repeat(3).trim();
  await page.getByTestId("notes-name").fill(longName);
  await page.getByTestId("notes-create").click();
  const row = page.getByTestId("note-row").first();
  await expect(row).toBeVisible({ timeout: 15_000 });
  // Narrow the panel's content column so the name cannot fit on one line.
  await page.locator(".notes").first().evaluate((el) => {
    (el as HTMLElement).style.width = "260px";
  });
  const name = row.getByTestId("note-open");
  const actions = row.getByRole("button", { name: "Actions" });
  await expect(actions).toBeVisible();
  const nameBox = await name.evaluate((el) => {
    const style = getComputedStyle(el);
    const fontSize = parseFloat(style.fontSize);
    const lineHeight = parseFloat(style.lineHeight);
    // The button keeps its 44px touch-size floor, so the name's own text box is measured: one line is one line-height tall.
    const text = document.createRange();
    text.selectNodeContents(el);
    return { height: text.getBoundingClientRect().height, lineHeight: Number.isNaN(lineHeight) ? fontSize * 1.2 : lineHeight };
  });
  expect(nameBox.height).toBeLessThanOrEqual(nameBox.lineHeight * 1.6);
  const rowBox = await row.locator(".row").first().boundingBox();
  const actionsBox = await actions.boundingBox();
  expect(rowBox).not.toBeNull();
  expect(actionsBox).not.toBeNull();
  const r = rowBox as NonNullable<typeof rowBox>;
  const ab = actionsBox as NonNullable<typeof actionsBox>;
  expect(ab.x).toBeGreaterThanOrEqual(r.x);
  expect(ab.x + ab.width).toBeLessThanOrEqual(r.x + r.width + 1);
  expect(ab.y).toBeGreaterThanOrEqual(r.y);
  expect(ab.y + ab.height).toBeLessThanOrEqual(r.y + r.height + 1);
});
