import { test, expect, mainButton, login, createAccount, DUAL_SESSION_TIMEOUT_MS, newE2EContext, openPanel, agentFor } from "./fixtures";
import { pickDropdown, pickInviteRole } from "./dropdown-support";
import type { Page, Locator } from "@playwright/test";
import { activateTool, clickAt, frameStage } from "./stage-gestures";
import type { ScenePoint as Point } from "./stage-gestures";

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

// Senses e2e: a creature-sense (tremorsense) assignment reveals a grounded token through
// fog on a real player's client, elevation on the target breaks the perception (a flying
// token is not felt through the ground), and an off-ground token renders its elevation
// badge chip. All authoring goes through the real UI (the vision-assignment list editor and
// the token elevation control); observation goes through the stage's read-only debug
// attributes (data-perceived-tokens) and the agent door's token_badges tool, never WebGL pixels.

// A 1×1 PNG used as token art (same fixture the stage/hex suites use).
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

// Scene-space geometry. Snap is toggled OFF in both tests, so a click at a scene coordinate
// authors exactly that position. The default scene (square grid, 100-unit cells, fog on,
// lighting on, environment intensity 0) is pitch dark: a token with only normal vision sees
// nothing, so a perceived target is revealed by the creature sense ALONE.
const LURKER = { x: 210, y: 310 }; // the player-owned token (tremorsense source)
const TARGET = { x: 510, y: 310 }; // 3 cells away — inside the authored 12-cell range

const VIEWPORT = { width: 1600, height: 1000 };
test.use({ viewport: VIEWPORT });

function stageHost(page: Page): Locator {
  return page.locator(".stage-host");
}

/** `data-token-positions` is `id:x,y` pairs, id-sorted and `;`-joined. */
function parsePositions(positions: string): Map<string, Point> {
  const out = new Map<string, Point>();
  for (const entry of positions.split(";").filter((s) => s.length > 0)) {
    const [id, xy] = entry.split(":");
    const [x, y] = xy.split(",").map(Number);
    out.set(id, { x, y });
  }
  return out;
}

/** The id of the token at (approximately) a scene position, or null. Approximate because the
 * canvas origin can be fractional, so a click at an integer scene point lands sub-pixel. */
function tokenIdNear(positions: Map<string, Point>, p: Point): string | null {
  for (const [id, at] of positions) {
    if (Math.hypot(at.x - p.x, at.y - p.y) < 5) return id;
  }
  return null;
}

/** The currently perceived id set on a page's stage (data-perceived-tokens; unset reads as none). */
async function perceivedIds(page: Page): Promise<string[]> {
  const raw = (await stageHost(page).getAttribute("data-perceived-tokens")) ?? "";
  return raw.split(";").filter((s) => s.length > 0);
}

/** The badges the GM's tab draws on a token, asked through the agent door. */
async function tokenBadges(gm: Page, worldName: string, token: string | null): Promise<string[]> {
  const agent = await agentFor(gm, worldName);
  return ((await agent.call("token_badges", { token })).data as unknown as { badges: string[] }).badges;
}

/** Turn grid snapping off so every authored point is exactly the clicked scene coordinate. */
async function disableSnap(page: Page): Promise<void> {
  const snap = page.getByTestId("snap-toggle");
  await expect(snap).toHaveAttribute("aria-pressed", "true");
  await snap.click();
  await expect(snap).toHaveAttribute("aria-pressed", "false");
}

/** Upload the 1×1 PNG through the assets panel (real upload pipeline). */
async function uploadTokenArt(page: Page): Promise<void> {
  await page.getByTestId("launcher-trigger").click();
  await page.getByTestId("launcher-item-asset-browser:panel").click();
  await expect(page.getByTestId("asset-browser")).toBeVisible();
  await page.getByTestId("asset-upload-input").setInputFiles({
    name: "tok.png",
    mimeType: "image/png",
    buffer: PNG_1X1,
  });
  await expect(page.getByTestId("asset-tile")).toHaveCount(1);
  await page.getByTestId("launcher-trigger").click();
  await page.getByTestId("launcher-item-asset-browser:panel").click();
}

/** Choose the uploaded art for the actor create form: the form's visual editor opens the asset
 * pick dialog, and a single-select pick confirms one tile.
 * @param page The GM's page.
 */
async function pickActorArt(page: Page): Promise<void> {
  await page.locator(".actors").getByTestId("visual-pick").click();
  const dialog = page.getByTestId("asset-pick-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("asset-tile").first().click();
  await dialog.getByTestId("pick-confirm").click();
  await expect(dialog).not.toBeVisible();
}

test("a tremorsense assignment reveals a grounded token through fog, and raising its elevation ends the perception", async ({
  page,
  browser,
  account,
}) => {
  test.setTimeout(DUAL_SESSION_TIMEOUT_MS);

  const playerName = `player-${test.info().workerIndex}-${Date.now().toString(36)}`;
  const playerPassword = "pw-player-e2e";
  const worldName = `Senses World ${Date.now().toString(36)}`;

  // --- GM session: the worker's admin account, who is also the world's owner/GM. ---
  const gm = page;
  await login(gm, account.username, account.password);
  await gm.getByLabel("New world name").fill(worldName);
  await gm.getByRole("button", { name: "Create world" }).click();
  await expect(stageHost(gm)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

  // Account + invite through the real settings surfaces (the hex-gate suite's pattern).
  await gm.getByTestId("launcher-trigger").click();
  await gm.getByTestId("launcher-item-settings:panel").click();
  await createAccount(gm, playerName, playerPassword);
  await pickInviteRole(gm, "player");
  await mainButton(gm, "Create invite").click();
  const code = await gm.getByLabel("Code", { exact: true }).inputValue();
  expect(code.length).toBeGreaterThan(0);

  // --- Player session: a second browser context (separate cookie jar). ---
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

    // AppContext's member roster is a session-start snapshot, so the GM re-enters the world
    // for the freshly seated player to appear in the owner select.
    await gm.getByRole("button", { name: /leave world/i }).click();
    await gm.getByRole("button", { name: new RegExp(worldName) }).click();
    await expect(stageHost(gm)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
    await frameStage(gm);

    await disableSnap(gm);
    await uploadTokenArt(gm);

    // --- Author the player's actor through the real actors panel: linked placement (the
    // "independent copy" checkbox unchecked) so the later vision edit reaches the token. ---
    await gm.getByTestId("launcher-trigger").click();
    await gm.getByTestId("launcher-item-actors:panel").click();
    const actors = gm.locator(".actors");
    await actors.getByLabel("Name", { exact: true }).fill("Lurker");
    await actors.getByLabel("New independent copy on each placement").uncheck();
    await pickActorArt(gm);
    await actors.getByRole("button", { name: "Create actor" }).click();
    const row = actors.getByRole("listitem");
    await expect(row).toHaveCount(1);

    // Hand the actor to the player; ownership of a LINKED token resolves through it.
    await row.getByTestId("actor-open").click();
    const lurkerSheet = gm.getByRole("dialog", { name: "Sheet", exact: true });
    await pickDropdown(lurkerSheet.getByLabel(/^Owner(: .*)?$/), { label: playerName });
    await closeActorSheet(lurkerSheet);

    // Place the player's token, then the raw target token 3 cells away.
    await row.getByRole("button", { name: "Select Lurker" }).click();
    await gm.getByTestId("tool-place").click();
    await clickAt(gm, { x: LURKER.x, y: LURKER.y });
    const pick = gm.getByTestId("picker-asset").first();
    await expect(pick).toBeVisible({ timeout: 10_000 });
    await pick.click();
    await clickAt(gm, { x: TARGET.x, y: TARGET.y });
    await expect(stageHost(gm)).toHaveAttribute("data-token-count", "2", { timeout: 15_000 });

    // Both tokens ride the player's document stream (creature senses pierce fog, never the
    // READ gate — the target is delivered, just not VISIBLE in the dark).
    await expect(stageHost(player)).toHaveAttribute("data-token-count", "2", { timeout: 15_000 });

    // Control: with no creature sense assigned, the player perceives nothing through the fog.
    let targetId: string | null = null;
    await expect
      .poll(
        async () => {
          const positions = parsePositions(
            (await stageHost(player).getAttribute("data-token-positions")) ?? "",
          );
          targetId = tokenIdNear(positions, TARGET);
          return targetId;
        },
        { message: "the player's stage must report both committed token positions", timeout: 15_000 },
      )
      .not.toBeNull();
    expect(targetId, "the target token's id resolved from its committed position").not.toBeNull();
    // The empty-set control is meaningful only once the player's vision pipeline has spoken:
    // wait for the FIRST applied vision frame (the attribute exists) before asserting it.
    await expect
      .poll(
        async () => (await stageHost(player).getAttribute("data-perceived-tokens")) !== null,
        { message: "the player's stage must have applied its first vision frame", timeout: 15_000 },
      )
      .toBe(true);
    expect(await perceivedIds(player)).toEqual([]);

    // --- The reveal: add a tremorsense row to the actor through the actor sheet's editor. ---
    await row.getByTestId("actor-open").click();
    const visionSheet = gm.getByRole("dialog", { name: "Sheet", exact: true });
    await visionSheet.getByTestId("vision-add").click();
    const modeSelect = visionSheet.getByTestId("vision-mode-0");
    await expect(modeSelect).toBeVisible();
    await pickDropdown(modeSelect, { label: "Tremorsense" });
    await visionSheet.getByTestId("vision-range-0").fill("12");
    await visionSheet.getByTestId("vision-range-0").press("Tab"); // blur commits the change handler
    await closeActorSheet(visionSheet);

    await expect
      .poll(async () => perceivedIds(player), {
        message: "the tremorsense row must reveal the grounded target through fog",
        timeout: 20_000,
      })
      .toEqual([targetId]);

    // --- The grounding rule: raising the target off the ground ends the perception. ---
    await activateTool(gm, "select");
    await clickAt(gm, { x: TARGET.x, y: TARGET.y });
    await openPanel(gm, "scene-tools:inspector");
    const elevation = gm.getByTestId("token-elevation");
    await expect(elevation).toBeVisible();
    await elevation.fill("10");
    await elevation.press("Tab");

    await expect
      .poll(async () => perceivedIds(player), {
        message: "a flying target must leave the perceived set",
        timeout: 20_000,
      })
      .toEqual([]);

    // The same write renders the target's elevation badge on the GM's stage.
    await expect
      .poll(async () => tokenBadges(gm, worldName, targetId), { message: "the elevated token must carry its badge chip", timeout: 15_000 })
      .toContain("↑10");
  } finally {
    await playerCtx.close();
  }
});

test("a token off the ground renders its elevation badge, and returning to ground removes it", async ({
  page,
  account,
}) => {
  const worldName = `Badge World ${Date.now().toString(36)}`;
  const gm = page;
  await login(gm, account.username, account.password);
  await gm.getByLabel("New world name").fill(worldName);
  await gm.getByRole("button", { name: "Create world" }).click();
  await expect(stageHost(gm)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
  await frameStage(gm);

  await disableSnap(gm);
  await uploadTokenArt(gm);

  // Place a raw token.
  await gm.getByTestId("tool-place").click();
  const pick = gm.getByTestId("picker-asset").first();
  await expect(pick).toBeVisible({ timeout: 10_000 });
  await pick.click();
  await clickAt(gm, { x: TARGET.x, y: TARGET.y });
  await expect(stageHost(gm)).toHaveAttribute("data-token-count", "1", { timeout: 15_000 });

  // Grounded: no badge chip.
  const [token] = parsePositions((await stageHost(gm).getAttribute("data-token-positions")) ?? "").keys();
  const badges = async () => tokenBadges(gm, worldName, token);
  await expect.poll(badges, { timeout: 15_000 }).toEqual([]);

  // Select the token and raise it through the token elevation control.
  await activateTool(gm, "select");
  await clickAt(gm, { x: TARGET.x, y: TARGET.y });
  await openPanel(gm, "scene-tools:inspector");
  const elevation = gm.getByTestId("token-elevation");
  await expect(elevation).toBeVisible();
  await elevation.fill("3");
  await elevation.press("Tab");
  await expect
    .poll(badges, { message: "the elevated token must render its badge", timeout: 15_000 })
    .toContain("↑3");

  // Back to ground (0 normalizes to an absent stored value): the badge disappears.
  await elevation.fill("0");
  await elevation.press("Tab");
  await expect
    .poll(badges, { message: "a grounded token renders no elevation badge", timeout: 15_000 })
    .not.toContain("↑3");
});
