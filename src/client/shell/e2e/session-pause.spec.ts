import { test, expect, mainButton, login, createAccount, DUAL_SESSION_TIMEOUT_MS, newE2EContext, openPanel } from "./fixtures";
import type { Page, Locator } from "@playwright/test";
import { activateTool, clickScene, dragScene } from "./stage-gestures";
import { latchTextSeen } from "./transient-latch";
import { pickDropdown } from "./dropdown-support";

/**
 * Close the floating actor sheet `sheet` through its group's Close action.
 * @param sheet The sheet dialog locator.
 * @example
 * ```ts
 * declare const sheet: import("@playwright/test").Locator;
 * await closeActorSheet(sheet);
 * ```
 */
async function closeActorSheet(sheet: Locator): Promise<void> {
  await sheet.locator("xpath=ancestor::*[contains(@class,'dv-groupview')][1]").locator(".sc-group-actions").getByRole("button", { name: "Close" }).click();
}

// Whole-session pause, two sessions: the GM pauses with a message; the player sees the banner,
// the player's token drag is refused with the paused notice and the token stays put, chat still
// works, and after the GM resumes the same drag moves the token. The notice is a toast, so its
// latch is installed before the drag and read afterwards. Token positions are observed through
// the stage's read-only `data-token-positions` attribute, never WebGL pixels.

// A 1×1 PNG used as token art (same fixture the stage/senses suites use).
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgAB" +
    "DQottAAAAABJRU5ErkJggg==",
  "base64",
);

// Snap is off so the press lands exactly on the token and the move is not rounded away.
// Both points are canvas-local and inside the canvas, which the docked panels narrow below the
// viewport width.
const TOKEN_AT = { x: 300, y: 460 };
const TOKEN_TO = { x: 500, y: 460 };
const PAUSE_MESSAGE = "Back in five minutes";

const VIEWPORT = { width: 1600, height: 1000 };
test.use({ viewport: VIEWPORT });

function stageHost(page: Page): Locator {
  return page.locator(".stage-host");
}

/** Toggle a launcher panel open or closed. */
async function togglePanel(page: Page, id: string): Promise<void> {
  await page.getByTestId("launcher-trigger").click();
  await page.getByTestId(`launcher-item-${id}`).click();
}

test("a paused session freezes a player's token and combat controls, keeps chat, and resumes", async ({
  page,
  browser,
  account,
}) => {
  test.setTimeout(DUAL_SESSION_TIMEOUT_MS);

  const playerName = `player-${test.info().workerIndex}-${Date.now().toString(36)}`;
  const playerPassword = "pw-player-e2e";
  const worldName = `Pause World ${Date.now().toString(36)}`;

  const gm = page;
  await login(gm, account.username, account.password);
  await gm.getByLabel("New world name").fill(worldName);
  await gm.getByRole("button", { name: "Create world" }).click();
  await expect(stageHost(gm)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

  await togglePanel(gm, "settings:panel");
  await createAccount(gm, playerName, playerPassword);
  await pickDropdown(gm.getByLabel("Role", { exact: true }), { label: "player" });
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

    // The member roster is a session-start snapshot: re-enter so the player appears as an owner.
    await gm.getByRole("button", { name: /leave world/i }).click();
    await gm.getByRole("button", { name: new RegExp(worldName) }).click();
    await expect(stageHost(gm)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

    const snap = gm.getByTestId("snap-toggle");
    await expect(snap).toHaveAttribute("aria-pressed", "true");
    await snap.click();
    await expect(snap).toHaveAttribute("aria-pressed", "false");

    // Unrestricted movement removes the visibility mask: the player's token carries no sense, so
    // under the default restriction no drag could ever move it and the resume step would prove nothing.
    await togglePanel(gm, "game-settings:panel");
    await pickDropdown(gm.getByRole("group").filter({ hasText: "Movement Restriction" }).getByLabel("Restriction", { exact: true }), "unrestricted");
    await togglePanel(gm, "game-settings:panel");

    await togglePanel(gm, "asset-browser:panel");
    await gm.getByTestId("asset-upload-input").setInputFiles({ name: "tok.png", mimeType: "image/png", buffer: PNG_1X1 });
    await expect(gm.getByTestId("asset-tile")).toHaveCount(1);
    await togglePanel(gm, "asset-browser:panel");

    // A linked actor the player owns, placed on the scene.
    await togglePanel(gm, "actors:panel");
    const actors = gm.locator(".actors");
    await actors.getByLabel("Name", { exact: true }).fill("Mover");
    await actors.getByLabel("New independent copy on each placement").uncheck();
    await actors.getByTestId("visual-pick").click();
    const dialog = gm.getByTestId("asset-pick-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("asset-tile").first().click();
    await dialog.getByTestId("pick-confirm").click();
    await expect(dialog).not.toBeVisible();
    await actors.getByRole("button", { name: "Create actor" }).click();
    const row = actors.getByRole("listitem");
    await expect(row).toHaveCount(1);
    await row.getByTestId("actor-open").click();
    const moverSheet = gm.getByRole("dialog", { name: "Sheet", exact: true });
    await pickDropdown(moverSheet.getByLabel("Owner", { exact: true }), { label: playerName });
    await closeActorSheet(moverSheet);
    await row.getByRole("button", { name: "Select Mover" }).click();
    await gm.getByTestId("tool-place").click();
    await clickScene(gm, TOKEN_AT);
    await expect(stageHost(player)).toHaveAttribute("data-token-count", "1", { timeout: 15_000 });
    await activateTool(gm, "select");

    // The GM pauses with a message through the topbar toggle and its prompt.
    await gm.getByTestId("topbar-pause-toggle").click();
    await gm.getByTestId("prompt-dialog-input").fill(PAUSE_MESSAGE);
    await gm.getByTestId("prompt-dialog-confirm").click();
    await expect(gm.getByTestId("topbar-pause-toggle")).toHaveAttribute("aria-pressed", "true");

    // Every member sees the banner with the message; only the GM has the controls.
    await expect(player.getByTestId("session-pause-banner")).toContainText(PAUSE_MESSAGE, { timeout: 15_000 });
    await expect(gm.getByTestId("session-pause-banner")).toContainText(PAUSE_MESSAGE);
    await expect(player.getByTestId("topbar-pause-toggle")).toHaveCount(0);

    // The player's drag is refused: the paused notice shows and the token stays where it was.
    await activateTool(player, "select");
    await expect(player.getByTestId("tool-select")).toHaveAttribute("data-moves-frozen", "true");
    const before = await stageHost(player).getAttribute("data-token-positions");
    expect(before).toBeTruthy();
    const pausedNotice = await latchTextSeen(player, "The game is paused.");
    await clickScene(player, TOKEN_AT);
    await dragScene(player, TOKEN_AT, TOKEN_TO, 4);
    await expect.poll(() => pausedNotice.seen(), { timeout: 15_000 }).toBe(true);
    await player.waitForTimeout(500);
    await expect(stageHost(player)).toHaveAttribute("data-token-positions", before!);

    // Chat is not part of the pause.
    const text = `still talking ${Date.now().toString(36)}`;
    await player.locator("#chat-composer-input").fill(text);
    await player.locator("#chat-composer-input").press("Enter");
    // The GM's Actors panel is in front of Chat in the same group; bring Chat forward.
    await openPanel(gm, "chat:panel");
    await expect(gm.getByText(text)).toBeVisible({ timeout: 15_000 });

    // The GM resumes; the banner clears and the same drag now moves the token.
    await gm.getByTestId("topbar-pause-toggle").click();
    await expect(gm.getByTestId("session-pause-banner")).toHaveCount(0);
    await expect(player.getByTestId("session-pause-banner")).toHaveCount(0, { timeout: 15_000 });
    await expect(player.getByTestId("tool-select")).not.toHaveAttribute("data-moves-frozen", "true");
    await clickScene(player, TOKEN_AT);
    await dragScene(player, TOKEN_AT, TOKEN_TO, 4);
    await expect(stageHost(player)).not.toHaveAttribute("data-token-positions", before!, { timeout: 15_000 });
  } finally {
    await playerCtx.close();
  }
});

/**
 * Whether two boxes share any area.
 * @param a The first box.
 * @param b The second box.
 * @returns `true` when the boxes overlap.
 * @example
 * ```ts
 * boxesOverlap({ x: 0, y: 0, width: 10, height: 10 }, { x: 20, y: 0, width: 10, height: 10 });
 * ```
 */
function boxesOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/**
 * Fail when a level button overlaps the pause banner, its title, its note or the GM control row on
 * `page`, when a button is smaller than a touch target, or when the element at a button's centre is
 * not that button.
 * @param page The page showing a paused scene with two levels.
 * @param label Names the viewport in the failure message.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * await expectLevelButtonsClear(page, "1280x800");
 * ```
 */
async function expectLevelButtonsClear(page: Page, label: string): Promise<void> {
  const others: { name: string; box: { x: number; y: number; width: number; height: number } }[] = [];
  for (const [name, id] of [["banner", "session-pause-banner"], ["title", "session-pause-title"], ["note", "session-pause-note"]]) {
    const box = await page.getByTestId(id).boundingBox();
    expect(box, `${name} at ${label}`).not.toBeNull();
    others.push({ name, box: box! });
  }
  const controlRow = page.locator(".stage-controls");
  if ((await controlRow.count()) > 0) others.push({ name: "GM control row", box: (await controlRow.boundingBox())! });
  const buttons = page.getByTestId("level-switcher").getByRole("button");
  expect(await buttons.count(), `level buttons at ${label}`).toBe(2);
  for (const [i, button] of (await buttons.all()).entries()) {
    const box = await button.boundingBox();
    expect(box, `level button ${i} at ${label}`).not.toBeNull();
    expect(box!.height, `level button ${i} height at ${label}`).toBeGreaterThanOrEqual(44);
    for (const other of others) {
      expect(boxesOverlap(box!, other.box), `level button ${i} and ${other.name} at ${label}`).toBe(false);
    }
    const tapped = await button.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
    });
    expect(tapped, `level button ${i} receives a tap at its centre at ${label}`).toBe(true);
  }
}

test("at 768 by 1024 the banner shows the whole note inside the viewport, over a tint that lets the GM work", async ({
  page,
  browser,
  account,
}) => {
  test.setTimeout(DUAL_SESSION_TIMEOUT_MS);
  const tablet = { width: 768, height: 1024 };
  const longNote = "Back in five minutes, please refill your drinks and check your character sheets before we resume";
  const playerName = `player-${test.info().workerIndex}-${Date.now().toString(36)}`;
  const playerPassword = "pw-player-e2e";
  const worldName = `Pause Banner World ${Date.now().toString(36)}`;

  const gm = page;
  await login(gm, account.username, account.password);
  await gm.getByLabel("New world name").fill(worldName);
  await gm.getByRole("button", { name: "Create world" }).click();
  await expect(stageHost(gm)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
  await togglePanel(gm, "settings:panel");
  await createAccount(gm, playerName, playerPassword);
  await pickDropdown(gm.getByLabel("Role", { exact: true }), { label: "player" });
  await mainButton(gm, "Create invite").click();
  const code = await gm.getByLabel("Code", { exact: true }).inputValue();
  expect(code.length).toBeGreaterThan(0);

  const playerCtx = await newE2EContext(browser, { baseURL: test.info().project.use.baseURL, viewport: tablet });
  const player = await playerCtx.newPage();
  try {
    await login(player, playerName, playerPassword);
    await player.getByLabel("Invite code").fill(code);
    await player.getByRole("button", { name: "Join with an invite code" }).click();
    await expect(stageHost(player)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

    // Two floors on the scene, so the level buttons share the top of the stage with the banner.
    await togglePanel(gm, "scene-browser:panel");
    await gm.getByRole("button", { name: "Scene actions" }).first().click();
    await gm.getByTestId("context-menu-item-levels").click();
    const editor = gm.getByTestId("levels-editor");
    await expect(editor).toBeVisible();
    await editor.getByTestId("level-add").click();
    await editor.getByTestId("level-add").click();
    await expect(editor.getByTestId("level-row")).toHaveCount(2);
    await editor.getByTestId("level-row").nth(0).getByTestId("level-name").fill("Ground");
    await editor.getByTestId("level-row").nth(1).getByTestId("level-name").fill("Upper");
    await editor.getByTestId("level-row").nth(1).getByTestId("level-bottom").fill("10");
    await editor.getByTestId("level-row").nth(1).getByTestId("level-top").fill("20");
    await togglePanel(gm, "scene-browser:panel");
    await expect(gm.getByTestId("level-switcher").getByRole("button")).toHaveCount(2);

    await gm.getByTestId("topbar-pause-toggle").click();
    await gm.getByTestId("prompt-dialog-input").fill(longNote);
    await gm.getByTestId("prompt-dialog-confirm").click();

    const note = player.getByTestId("session-pause-note");
    await expect(note).toHaveText(longNote, { timeout: 15_000 });
    const box = await note.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(tablet.width);
    // The note is not clipped: its text fits its own box.
    expect(await note.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    // The banner sits over the stage, below the top bar, not inside it.
    expect(await player.getByTestId("session-pause-banner").evaluate((el) => !el.closest("header"))).toBe(true);

    // The GM sees the same whole note, and the GM control row sits below the banner instead of over
    // it, at a desktop and at a tablet size.
    for (const size of [{ width: 1280, height: 800 }, tablet]) {
      await player.setViewportSize(size);
      await expect(player.getByTestId("session-pause-note")).toHaveText(longNote);
      await expectLevelButtonsClear(player, `${size.width}x${size.height} (player)`);
      await gm.setViewportSize(size);
      const gmNote = gm.getByTestId("session-pause-note");
      await expect(gmNote).toHaveText(longNote);
      expect(await gmNote.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      const banner = await gm.getByTestId("session-pause-banner").boundingBox();
      const controls = await gm.locator(".stage-controls").boundingBox();
      expect(banner).not.toBeNull();
      expect(controls).not.toBeNull();
      await expectLevelButtonsClear(gm, `${size.width}x${size.height} (GM)`);
      expect(controls!.y, `controls start below the banner at ${size.width}x${size.height}`).toBeGreaterThanOrEqual(banner!.y + banner!.height);
    }

    // The tint never captures pointer input.
    const tint = gm.getByTestId("session-pause-tint");
    await expect(tint).toHaveCount(1);
    expect(await tint.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
  } finally {
    await playerCtx.close();
  }
});
