import { test, expect, login, openPanel, createAccount, newE2EContext, DUAL_SESSION_TIMEOUT_MS, type WorkerAccount } from "./fixtures";
import { pickDropdown } from "./dropdown-support";
import type { Page } from "@playwright/test";
import { walkProfile } from "../e2e-support/ux-walk/profiles";

/** Laptop-class viewport the default-layout proof runs at. */
const LAPTOP_VIEWPORT = { width: 1366, height: 768 };

/** The Android-tablet device profile the walk suite uses (a 1024x640 landscape viewport with a coarse
 * pointer): the launcher menu is capped at the viewport height minus the top bar, and the test asserts
 * the menu then scrolls and keeps its last item inside the viewport. */
const TABLET = walkProfile("android-tablet", {});

/** Smallest content height every opened panel keeps, in CSS px. */
const MIN_PANEL_CONTENT_HEIGHT = 300;

/** The launcher panels the default-layout proofs open. */
const PANEL_IDS = ["settings:panel", "asset-browser:panel", "actors:panel"];

/** Asserts the opened panels are tabs of one dockview group rather than a column per panel: exactly
 * one `.dv-groupview` holds more than one tab, and it holds at least `count` of them (the stage's
 * own group holds a single tab).
 * @param page - The page to drive.
 * @param count - The least number of tabs the shared group must hold.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await expectOneGroup(page, 3);
 * ```
 */
async function expectOneGroup(page: Page, count: number): Promise<void> {
  const tabCounts = await page.evaluate(() =>
    [...document.querySelectorAll(".dv-groupview")].map((v) => v.querySelectorAll(".dv-tab").length),
  );
  const shared = tabCounts.filter((n) => n > 1);
  expect(shared).toHaveLength(1);
  expect(shared[0]).toBeGreaterThanOrEqual(count);
}

/** Drags the sash between the stage and the side column to the left.
 * @param page - The page to drive.
 * @param distance - How far to drag, in CSS px.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await dragSash(page, 150);
 * ```
 */
async function dragSash(page: Page, distance: number): Promise<void> {
  const sash = page.locator(".dv-sash").first();
  const before = await sash.boundingBox();
  if (!before) throw new Error("the split has no sash");
  // Grabbed a quarter of the way down: the middle of the full-height sash is where the horizontal
  // sash between the stacked option and chat groups crosses it.
  const grabY = before.y + before.height / 4;
  await page.mouse.move(before.x + before.width / 2, grabY);
  await page.mouse.down();
  await page.mouse.move(before.x - distance, grabY, { steps: 10 });
  await page.mouse.up();
}

/** Reads the stage's current width.
 * @param page - The page to drive.
 * @returns The stage width in CSS px.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * const width = await stageWidth(page);
 * ```
 */
async function stageWidth(page: Page): Promise<number> {
  const box = await page.locator(".stage-host").boundingBox();
  if (!box) throw new Error("stage has no box");
  return box.width;
}

/** Creates a fresh world as the worker's account and waits for the stage to render.
 * @param page - The page to drive.
 * @param name - The new world's name.
 * @param account - The worker account that logs in.
 * @param viewport - The viewport the page is resized to before login; defaults to the laptop viewport.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * declare const account: import("./fixtures").WorkerAccount;
 * await enterFreshWorld(page, "Layout World", account);
 * ```
 */
async function enterFreshWorld(
  page: Page,
  name: string,
  account: WorkerAccount,
  viewport: { width: number; height: number } = LAPTOP_VIEWPORT,
): Promise<void> {
  await page.setViewportSize(viewport);
  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill(name);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(page.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", {
    timeout: 30_000,
  });
}

// Opening panels from the launcher adds tabs to the one side group, so each panel keeps a tall
// content area instead of sharing the column with a sliver per panel, and the map stays large.
test("three launcher panels each keep at least 300px of content height at 1366x768", async ({
  page,
  account,
}) => {
  await enterFreshWorld(page, "Default Layout World", account);

  for (const id of PANEL_IDS) {
    await openPanel(page, id);
    const slot = page.locator(`[data-panel="${id}"]`);
    await expect(slot).toBeVisible();
    const box = await slot.boundingBox();
    if (!box) throw new Error(`panel ${id} has no content box`);
    expect(box.height).toBeGreaterThanOrEqual(MIN_PANEL_CONTENT_HEIGHT);
  }

  await expectOneGroup(page, PANEL_IDS.length);
  const stage = await page.locator(".stage-host").boundingBox();
  if (!stage) throw new Error("stage has no box");
  expect(stage.width / LAPTOP_VIEWPORT.width).toBeGreaterThan(0.6);
});

// The right dock gives the Chat/Combat group two thirds of its height, so the combat list has room,
// and the Options group above it still holds the tallest fixed-size tool options (the place tool's)
// without scrolling.
test("the Chat group takes two thirds of the right dock and Options still fits the place tool at 1366x768", async ({
  page,
  account,
}) => {
  await enterFreshWorld(page, "Split World", account);
  await page.getByTestId("tool-place").click();
  const options = page.locator('[data-panel="scene-tools:options"]');
  await expect(options).toBeVisible();
  const heights = await page.evaluate(() => {
    const groupOf = (tab: string): HTMLElement | undefined =>
      [...document.querySelectorAll<HTMLElement>(".dv-groupview")].find((g) => [...g.querySelectorAll(".dv-tab")].some((t) => t.textContent?.trim() === tab));
    const slot = document.querySelector<HTMLElement>('[data-panel="scene-tools:options"]');
    return {
      options: groupOf("Options")?.getBoundingClientRect().height ?? 0,
      chat: groupOf("Chat")?.getBoundingClientRect().height ?? 0,
      slotOverflow: slot ? slot.scrollHeight - slot.clientHeight : -1,
    };
  });
  expect(heights.chat / (heights.chat + heights.options)).toBeCloseTo(2 / 3, 1);
  expect(heights.slotOverflow).toBeLessThanOrEqual(0);
});

// Panels share one tab group, so choosing a panel that sits behind the visible tab must show it
// rather than close it; choosing the visible one still closes it.
test("the launcher brings a background tab forward and still minimizes the visible one", async ({
  page,
  account,
}) => {
  await enterFreshWorld(page, "Launcher Tabs World", account);
  const chat = page.locator('[data-panel="chat:panel"]');
  const settings = page.locator('[data-panel="settings:panel"]');
  await expect(chat).toBeVisible();

  await page.getByTestId("launcher-trigger").click();
  await page.getByTestId("launcher-item-settings:panel").click();
  await expect(settings).toBeVisible();
  await expect(chat).not.toBeVisible();

  await page.getByTestId("launcher-trigger").click();
  await page.getByTestId("launcher-item-chat:panel").click();
  await expect(chat).toBeVisible();
  await expect(settings).not.toBeVisible();

  await page.getByTestId("launcher-trigger").click();
  await page.getByTestId("launcher-item-chat:panel").click();
  await expect(chat).not.toBeVisible();
});

// The drag changes the live size, the layout tree follows it and reconciles; the new position
// must survive that reconcile instead of snapping back to the default.
test("a sash drag survives the reconcile it triggers", async ({ page, account }) => {
  await enterFreshWorld(page, "Sash World", account);
  const sash = page.locator(".dv-sash").first();
  const before = await sash.boundingBox();
  if (!before) throw new Error("the split has no sash");
  await dragSash(page, 150);
  await expect
    .poll(async () => (await sash.boundingBox())?.x ?? before.x)
    .toBeLessThan(before.x - 100);
});

// Reset layout rebuilds the default arrangement even though the dragged group keeps its id: the
// stage returns to the default width and every opened panel is a tab of one group again.
test("Reset layout restores the default split and one group of tabs", async ({ page, account }) => {
  await enterFreshWorld(page, "Reset World", account);
  const defaultWidth = await stageWidth(page);
  await dragSash(page, 150);
  await expect.poll(async () => (await stageWidth(page)) < defaultWidth - 100).toBe(true);
  for (const id of PANEL_IDS) await openPanel(page, id);

  await page.getByTestId("launcher-trigger").click();
  await page.getByTestId("launcher-reset-layout").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Reset layout" }).click();

  await expect.poll(async () => Math.abs((await stageWidth(page)) - defaultWidth) < 8).toBe(true);
  await expect(page.locator(`[data-panel="chat:panel"]`)).toBeVisible();
  await openPanel(page, PANEL_IDS[0]);
  await expectOneGroup(page, 2);
});

// On a tablet the launcher menu caps its height and scrolls, so its last item stays reachable.
test.describe("on the Android tablet profile", () => {
  test.use({
    viewport: TABLET.viewport,
    deviceScaleFactor: TABLET.deviceScaleFactor,
    isMobile: TABLET.isMobile,
    hasTouch: TABLET.hasTouch,
    userAgent: TABLET.userAgent,
  });

  test("the launcher menu scrolls so Reset layout is reachable", async ({ page, account }) => {
    await enterFreshWorld(page, "Launcher Scroll World", account, TABLET.viewport);
    await page.getByTestId("launcher-trigger").click();
    const menu = page.getByTestId("launcher-menu");
    const reset = page.getByTestId("launcher-reset-layout");
    // The cap only matters when the items overrun it: the menu must hold more than it shows.
    const scroller = menu.locator(".sc-launcher-scroll");
    const overflows = await scroller.evaluate((el) => el.scrollHeight > el.clientHeight);
    expect(overflows).toBe(true);
    await reset.scrollIntoViewIfNeeded();
    await expect(reset).toBeInViewport();
    const box = await menu.boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  });
});
/** Asserts the first-load right dock: the Options tab sits in a group above chat's, and the Inspector
 * panel, which starts closed, is not shown.
 * @param page - The page to check, with its stage rendered.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await expectOptionsAboveChat(page);
 * ```
 */
async function expectOptionsAboveChat(page: Page): Promise<void> {
  const options = page.getByRole("tab", { name: "Options", exact: true });
  const chat = page.getByRole("tab", { name: "Chat", exact: true });
  await expect(options).toBeVisible();
  await expect(chat).toBeVisible();
  const optionsBox = await options.boundingBox();
  const chatBox = await chat.boundingBox();
  if (!optionsBox || !chatBox) throw new Error("the Options or chat tab has no box");
  expect(optionsBox.y + optionsBox.height).toBeLessThanOrEqual(chatBox.y + 1);
  await expect(page.getByRole("tab", { name: "Inspector", exact: true })).toHaveCount(0);
}

// Tool options dock above chat in their own group, and the inspector is listed but closed until the
// launcher opens it into a group below chat.
test("a GM's first layout has the Options tab above chat and no Inspector tab", async ({ page, account }) => {
  await enterFreshWorld(page, "Options Layout World", account);
  await expectOptionsAboveChat(page);

  await openPanel(page, "scene-tools:inspector");
  const inspector = page.getByRole("tab", { name: "Inspector", exact: true });
  await expect(inspector).toBeVisible();
  const chatBox = await page.getByRole("tab", { name: "Chat", exact: true }).boundingBox();
  const inspectorBox = await inspector.boundingBox();
  if (!chatBox || !inspectorBox) throw new Error("the chat or Inspector tab has no box");
  expect(inspectorBox.y).toBeGreaterThan(chatBox.y);
});

// The tool Options panel starts closed for a player (its registration lists the non-GM roles in
// `startClosed`); the launcher still opens it.
test("a player's first layout shows chat with no Options or Inspector tab, and the launcher opens Options", async ({
  page,
  browser,
  account,
}) => {
  test.setTimeout(DUAL_SESSION_TIMEOUT_MS);
  const playerName = `player-${test.info().workerIndex}-${Date.now().toString(36)}`;
  const playerPassword = "pw-player-e2e";
  await enterFreshWorld(page, "Options Layout Player World", account);
  await openPanel(page, "settings:panel");
  await createAccount(page, playerName, playerPassword);
  await pickDropdown(page.getByLabel(/^Role(: .*)?$/), { label: "player" });
  await page.getByRole("button", { name: "Create invite" }).first().click();
  const code = await page.getByLabel("Code", { exact: true }).inputValue();
  expect(code.length).toBeGreaterThan(0);

  const playerCtx = await newE2EContext(browser, {
    baseURL: test.info().project.use.baseURL,
    viewport: LAPTOP_VIEWPORT,
  });
  try {
    const player = await playerCtx.newPage();
    await login(player, playerName, playerPassword);
    await player.getByLabel("Invite code").fill(code);
    await player.getByRole("button", { name: "Join with an invite code" }).click();
    await expect(player.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
    const chat = player.getByRole("tab", { name: "Chat", exact: true });
    await expect(chat).toBeVisible();
    await expect(player.getByRole("tab", { name: "Options", exact: true })).toHaveCount(0);
    await expect(player.getByRole("tab", { name: "Inspector", exact: true })).toHaveCount(0);

    await openPanel(player, "scene-tools:options");
    await expect(player.getByRole("tab", { name: "Options", exact: true })).toBeVisible();
  } finally {
    await playerCtx.close();
  }
});
