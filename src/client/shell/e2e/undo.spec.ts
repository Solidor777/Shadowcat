import {
  test,
  expect,
  mainButton,
  login,
  createAccount,
  openPanel,
  newE2EContext,
  DUAL_SESSION_TIMEOUT_MS,
} from "./fixtures";
import type { Browser, Locator, Page } from "@playwright/test";
import { activateTool, clickAt, dragAt, frameStage, type ScenePoint } from "./stage-gestures";
import { pickDropdown, pickInviteRole } from "./dropdown-support";

// Undo and redo through the top bar, the shortcuts and the history list, against a real server:
// what each puts back, what stays, and what the person is told. Token positions are observed
// through the stage's `data-token-positions` attribute, never WebGL pixels.

// A 1×1 PNG used as token art.
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

// The key that stands for Ctrl in the shortcuts of the machine running the browser.
const MOD = process.platform === "darwin" ? "Meta" : "Control";

// Scene points; `frameStage` puts each session's camera at about one pixel per unit.
const TOKEN_AT = { x: 300, y: 460 };
/** A cell's centre, where a player's snapped move comes to rest. */
const TOKEN_TO = { x: 350, y: 650 };
const GM_TO = { x: 150, y: 650 };
/** A short vertical wall within the reach of a token at `TOKEN_AT`. */
const DOOR = { x: 390, top: 420, bottom: 500 };
const SECOND_TOKEN_AT = { x: 520, y: 460 };

const VIEWPORT = { width: 1600, height: 1000 };
test.use({ viewport: VIEWPORT });

/**
 * The stage host element of a page.
 * @param page The page.
 * @returns The locator.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * stageHost(page);
 * ```
 */
function stageHost(page: Page): Locator {
  return page.locator(".stage-host");
}

/**
 * Toggle a launcher panel open or closed.
 * @param page The page.
 * @param id The panel's contribution id.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * await togglePanel(page, "actors:panel");
 * ```
 */
async function togglePanel(page: Page, id: string): Promise<void> {
  await page.getByTestId("launcher-trigger").click();
  await page.getByTestId(`launcher-item-${id}`).click();
}

/**
 * The floating sheet of a page.
 * @param page The page.
 * @returns The locator.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * sheetOf(page);
 * ```
 */
function sheetOf(page: Page): Locator {
  return page.getByRole("dialog", { name: "Sheet", exact: true });
}

/**
 * Close the floating sheet through its group's Close action.
 * @param sheet The sheet dialog.
 * @example
 * ```ts
 * declare const sheet: import("@playwright/test").Locator;
 * await closeSheet(sheet);
 * ```
 */
async function closeSheet(sheet: Locator): Promise<void> {
  await sheet.locator("xpath=ancestor::*[contains(@class,'dv-groupview')][1]").locator(".sc-group-actions").getByRole("button", { name: "Close" }).click();
}

/**
 * Log in as the GM, create a world, seat a second person in it and upload token art.
 * @param gm The first GM's page.
 * @param browser Makes the second context.
 * @param account The first GM's account.
 * @param role The second person's world role.
 * @returns The second person's page, their name and the context's closer.
 * @example
 * ```ts
 * declare const gm: import("@playwright/test").Page;
 * declare const browser: import("@playwright/test").Browser;
 * await setupWorld(gm, browser, { username: "u", password: "p" }, "player");
 * ```
 */
async function setupWorld(
  gm: Page,
  browser: Browser,
  account: { username: string; password: string },
  role: "player" | "gm",
): Promise<{ other: Page; otherName: string; close: () => Promise<void> }> {
  const otherName = `undo-${test.info().workerIndex}-${Date.now().toString(36)}`;
  const password = "pw-undo-e2e";
  const worldName = `Undo World ${Date.now().toString(36)}`;

  await login(gm, account.username, account.password);
  await gm.getByLabel("New world name").fill(worldName);
  await gm.getByRole("button", { name: "Create world" }).click();
  await expect(stageHost(gm)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

  await togglePanel(gm, "settings:panel");
  await createAccount(gm, otherName, password);
  await pickInviteRole(gm, role);
  await mainButton(gm, "Create invite").click();
  const code = await gm.getByLabel("Code", { exact: true }).inputValue();

  const context = await newE2EContext(browser, { baseURL: test.info().project.use.baseURL, viewport: VIEWPORT });
  const other = await context.newPage();
  await login(other, otherName, password);
  await other.getByLabel("Invite code").fill(code);
  await other.getByRole("button", { name: "Join with an invite code" }).click();
  await expect(stageHost(other)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

  // The member roster is a session-start snapshot: re-enter so the second person is in it. This
  // also starts the first GM's history empty.
  await gm.getByRole("button", { name: /leave world/i }).click();
  await gm.getByRole("button", { name: new RegExp(worldName) }).click();
  await expect(stageHost(gm)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

  await togglePanel(gm, "asset-browser:panel");
  await gm.getByTestId("asset-upload-input").setInputFiles({ name: "tok.png", mimeType: "image/png", buffer: PNG_1X1 });
  await expect(gm.getByTestId("asset-tile")).toHaveCount(1);
  await togglePanel(gm, "asset-browser:panel");
  return { other, otherName, close: () => context.close() };
}

/**
 * Create a linked actor and place one token of it at each point.
 * @param gm The GM's page.
 * @param name The actor's name.
 * @param owner The display name of the actor's owner, or `null` to leave it.
 * @param points Where to place tokens.
 * @example
 * ```ts
 * declare const gm: import("@playwright/test").Page;
 * await placeActor(gm, "Goblin", null, [{ x: 1, y: 1 }]);
 * ```
 */
async function placeActor(gm: Page, name: string, owner: string | null, points: ScenePoint[]): Promise<void> {
  await togglePanel(gm, "actors:panel");
  const actors = gm.locator(".actors");
  await actors.getByLabel("Name", { exact: true }).fill(name);
  await actors.getByLabel("New independent copy on each placement").uncheck();
  await actors.getByTestId("visual-pick").click();
  const dialog = gm.getByTestId("asset-pick-dialog");
  await dialog.getByTestId("asset-tile").first().click();
  await dialog.getByTestId("pick-confirm").click();
  await actors.getByRole("button", { name: "Create actor" }).click();
  const row = actors.getByRole("listitem");
  await expect(row).toHaveCount(1);
  if (owner !== null) {
    await row.getByTestId("actor-open").click();
    await pickDropdown(sheetOf(gm).getByLabel(/^Owner(: .*)?$/), { label: owner });
    await closeSheet(sheetOf(gm));
  }
  for (const [i, point] of points.entries()) {
    // Placing a linked actor clears the selection, so each token selects it again.
    await row.getByRole("button", { name: `Select ${name}` }).click();
    await activateTool(gm, "place");
    await clickAt(gm, point);
    await expect(stageHost(gm)).toHaveAttribute("data-token-count", String(i + 1), { timeout: 15_000 });
  }
  await activateTool(gm, "select");
  await togglePanel(gm, "actors:panel");
}

/**
 * The stage's token positions, once it has any.
 * @param page The page.
 * @returns The attribute's text.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * await positions(page);
 * ```
 */
async function positions(page: Page): Promise<string> {
  const value = await stageHost(page).getAttribute("data-token-positions");
  expect(value).toBeTruthy();
  return value!;
}

test("a player takes back a move and an opened door, but not a token the GM has moved since", async ({
  page: gm,
  browser,
  account,
}) => {
  test.setTimeout(DUAL_SESSION_TIMEOUT_MS);
  const { other: player, otherName, close } = await setupWorld(gm, browser, account, "player");
  try {
    await frameStage(gm);
    await frameStage(player);
    const snap = gm.getByTestId("snap-toggle");
    await snap.click();
    await expect(snap).toHaveAttribute("aria-pressed", "false");
    await togglePanel(gm, "game-settings:panel");
    await pickDropdown(gm.getByRole("group").filter({ hasText: "Movement Restriction" }).getByLabel(/^Restriction(: .*)?$/), "unrestricted");
    await togglePanel(gm, "game-settings:panel");
    await placeActor(gm, "Mover", otherName, [TOKEN_AT]);
    await expect(stageHost(player)).toHaveAttribute("data-token-count", "1", { timeout: 15_000 });

    const undo = player.getByTestId("topbar-undo");
    await expect(undo).toBeDisabled();
    await activateTool(player, "select");
    const start = await positions(player);
    await clickAt(player, TOKEN_AT);
    await dragAt(player, TOKEN_AT, TOKEN_TO, 4);
    await expect(stageHost(player)).not.toHaveAttribute("data-token-positions", start, { timeout: 15_000 });
    await expect(undo).toBeEnabled({ timeout: 15_000 });
    const moved = await positions(player);

    // In a text field the shortcut is the field's own: the text changes and the token does not.
    const composer = player.locator("#chat-composer-input");
    await composer.pressSequentially("abc");
    await composer.press(`${MOD}+z`);
    await expect(composer).not.toHaveValue("abc");
    await player.waitForTimeout(500);
    await expect(stageHost(player)).toHaveAttribute("data-token-positions", moved);
    await expect(undo).toBeEnabled();

    await undo.click();
    await expect(stageHost(player)).toHaveAttribute("data-token-positions", start, { timeout: 15_000 });
    await player.keyboard.press(`${MOD}+y`);
    await expect(stageHost(player)).toHaveAttribute("data-token-positions", moved, { timeout: 15_000 });
    await player.keyboard.press(`${MOD}+z`);
    await expect(stageHost(player)).toHaveAttribute("data-token-positions", start, { timeout: 15_000 });

    // A light by the token, so the player can see the door: an unseen door is not theirs to open.
    await activateTool(gm, "light");
    await clickAt(gm, { x: TOKEN_AT.x, y: DOOR.top - 40 });
    await activateTool(gm, "wall");
    await dragAt(gm, { x: DOOR.x, y: DOOR.top }, { x: DOOR.x, y: DOOR.bottom });
    await expect(stageHost(gm)).toHaveAttribute("data-wall-count", "1", { timeout: 15_000 });
    await openPanel(gm, "scene-tools:inspector");
    const middle = { x: DOOR.x, y: (DOOR.top + DOOR.bottom) / 2 };
    await clickAt(gm, middle);
    await pickDropdown(gm.getByTestId("wall-door"), { label: "Closed" });
    await expect(stageHost(player)).toHaveAttribute("data-wall-count", "1", { timeout: 15_000 });
    await clickAt(player, middle);
    await expect(gm.getByTestId("wall-door")).toContainText("Open", { timeout: 15_000 });
    await undo.click();
    await expect(gm.getByTestId("wall-door")).toContainText("Closed", { timeout: 15_000 });

    // A move the GM has overridden leaves the player's list: the token stays where the GM put it.
    await clickAt(player, TOKEN_AT);
    await dragAt(player, TOKEN_AT, TOKEN_TO, 4);
    await expect(undo).toBeEnabled({ timeout: 15_000 });
    await expect(stageHost(gm)).toHaveAttribute("data-token-positions", moved, { timeout: 15_000 });
    await activateTool(gm, "select");
    await clickAt(gm, TOKEN_TO);
    await dragAt(gm, TOKEN_TO, GM_TO, 4);
    await expect(stageHost(player)).not.toHaveAttribute("data-token-positions", moved, { timeout: 15_000 });
    const gmPlaced = await positions(player);
    await expect(undo).toBeDisabled();
    await player.keyboard.press(`${MOD}+z`);
    await player.waitForTimeout(500);
    await expect(stageHost(player)).toHaveAttribute("data-token-positions", gmPlaced);
  } finally {
    await close();
  }
});

test("a GM restores a deletion from the history, saves a typed field once, and hears of another GM's change", async ({
  page: gm,
  browser,
  account,
}) => {
  test.setTimeout(DUAL_SESSION_TIMEOUT_MS);
  const { other, close } = await setupWorld(gm, browser, account, "gm");
  try {
    await frameStage(gm);
    await placeActor(gm, "Goblin", null, [TOKEN_AT, SECOND_TOKEN_AT]);
    await openPanel(gm, "notes:panel");
    await gm.getByTestId("notes-name").fill("Crypt");
    await gm.getByTestId("notes-create").click();
    await closeSheet(sheetOf(gm));

    // Reloading empties the history, so the deletion is the only thing on it.
    await gm.reload();
    await expect(stageHost(gm)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
    await openPanel(gm, "notes:panel");
    await gm.getByTestId("note-row").click({ button: "right" });
    await gm.getByTestId("context-menu-item-delete").click();
    await gm.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(gm.getByTestId("note-row")).toHaveCount(0);
    await openPanel(gm, "topbar:history");
    const rows = gm.getByTestId("history-row");
    await expect(rows).toHaveText([/^Deleted Crypt/, "Start"]);
    await rows.filter({ hasText: "Start" }).click();
    await openPanel(gm, "notes:panel");
    await expect(gm.getByTestId("note-row")).toHaveText(/Crypt/, { timeout: 15_000 });

    // A name typed letter by letter is one change, saved when the field is left.
    await openPanel(gm, "scene-browser:panel");
    await gm.getByRole("button", { name: "Scene actions" }).first().click();
    await gm.getByTestId("context-menu-item-levels").click();
    const editor = gm.getByTestId("levels-editor");
    await editor.getByTestId("level-add").click();
    const levelName = editor.getByTestId("level-name");
    await openPanel(gm, "topbar:history");
    await expect(rows).toHaveCount(2);
    const oldName = await levelName.inputValue();
    await openPanel(gm, "scene-browser:panel");
    await levelName.clear();
    await levelName.pressSequentially("Vault");
    await levelName.press("Tab");
    await openPanel(gm, "topbar:history");
    await expect(rows).toHaveCount(3);
    await gm.getByTestId("topbar-undo").click();
    await openPanel(gm, "scene-browser:panel");
    await expect(levelName).toHaveValue(oldName, { timeout: 15_000 });

    // Another GM renames the actor between this GM's rename and its undo.
    await openPanel(gm, "actors:panel");
    await gm.locator(".actors").getByTestId("actor-open").click();
    const gmName = sheetOf(gm).getByLabel("Name", { exact: true });
    await gmName.fill("Hob");
    await gmName.press("Tab");
    await openPanel(other, "actors:panel");
    await expect(other.locator(".actors").getByRole("listitem")).toContainText("Hob", { timeout: 15_000 });
    await other.locator(".actors").getByTestId("actor-open").click();
    const otherName = sheetOf(other).getByLabel("Name", { exact: true });
    await otherName.fill("Orc");
    await otherName.press("Tab");
    await expect(gmName).toHaveValue("Orc", { timeout: 15_000 });
    await gm.getByTestId("topbar-undo").click();
    await expect(gm.getByText(/was changed by someone else since and is back as it was/)).toBeVisible({ timeout: 15_000 });
    await expect(gmName).toHaveValue("Goblin");
    await closeSheet(sheetOf(gm));

    // A radius typed for one token is saved to that token, also when another is clicked first.
    await frameStage(gm);
    await activateTool(gm, "select");
    await openPanel(gm, "scene-tools:inspector");
    const emissions = gm.locator(".token-emissions");
    const radius = emissions.getByLabel("Aura radius");
    for (const point of [SECOND_TOKEN_AT, TOKEN_AT]) {
      await clickAt(gm, point);
      await emissions.getByLabel("Aura", { exact: true }).check();
      await expect(radius).toBeVisible();
    }
    const own = await radius.inputValue();
    await radius.fill("7");
    await clickAt(gm, SECOND_TOKEN_AT);
    await expect(radius).toHaveValue(own);
    await clickAt(gm, TOKEN_AT);
    await expect(radius).toHaveValue("7");
    // And the server holds the same.
    await gm.reload();
    await expect(stageHost(gm)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
    await frameStage(gm);
    await openPanel(gm, "scene-tools:inspector");
    await activateTool(gm, "select");
    await clickAt(gm, TOKEN_AT);
    await expect(radius).toHaveValue("7");
    await clickAt(gm, SECOND_TOKEN_AT);
    await expect(radius).toHaveValue(own);
  } finally {
    await close();
  }
});
