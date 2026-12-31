import type { Locator, Page } from "@playwright/test";
import { test, expect, login } from "./fixtures";
import { activateTool, clickScene, sceneCenter, sceneOrigin } from "./stage-gestures";
import { latchAttributeValues } from "./transient-latch";

// A 1x1 PNG used as token art.
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

/** Parses the first token's `"x,y"` out of the stage host's `data-token-positions` signal.
 * @param raw - The attribute value, `"id:x,y"` per token.
 * @returns The first token's scene point.
 * @example
 * ```
 * firstTokenPoint("t1:100,200"); // { x: 100, y: 200 }
 * ```
 */
function firstTokenPoint(raw: string | null): { x: number; y: number } {
  expect(raw, "the stage host must publish token positions").not.toBeNull();
  const [x, y] = raw!.split(":")[1]!.split(",").map(Number);
  return { x: x!, y: y! };
}

/** The shared world setup: a world with one placed token, the select tool active and Chat in front.
 * @param page - The page to drive.
 * @param account - The seeded account credentials.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * declare const account: { username: string; password: string };
 * await setupWorldWithToken(page, account);
 * ```
 */
async function setupWorldWithToken(
  page: Page,
  account: { username: string; password: string },
): Promise<{ host: Locator; center: { x: number; y: number } }> {
  await login(page, account.username, account.password);
  await page.getByLabel("Name", { exact: true }).fill("Dice Drag World");
  await page.getByRole("button", { name: "Create world" }).click();
  const host = page.locator(".stage-host");
  await expect(host).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

  await page.getByTestId("launcher-trigger").click();
  await page.getByTestId("launcher-item-asset-browser:panel").click();
  await page
    .getByTestId("asset-upload-input")
    .setInputFiles({ name: "tok.png", mimeType: "image/png", buffer: PNG_1X1 });
  await expect(page.getByTestId("asset-tile")).toHaveCount(1);
  await page.getByTestId("tool-place").click();
  const pick = page.getByTestId("picker-asset").first();
  await expect(pick).toBeVisible({ timeout: 10_000 });
  await pick.click();
  const center = await sceneCenter(page);
  await clickScene(page, center);
  await expect(host).toHaveAttribute("data-token-count", "1", { timeout: 15_000 });
  await activateTool(page, "select");
  // The panels share one tab group; bring Chat forward so the composer is reachable mid-gesture.
  await page.getByRole("tab", { name: /^Chat/ }).click();
  await expect(page.locator("#chat-composer-input")).toBeVisible();
  return { host, center };
}

/** Rolls from the chat composer (keyboard only, so a pointer held elsewhere stays held) and waits
 * until the dice have settled and are showing.
 * @param page - The page to drive.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await rollFromComposer(page);
 * ```
 */
async function rollFromComposer(page: Page): Promise<void> {
  const states = await latchAttributeValues(page.locator(".dice3d-overlay"), "data-dice3d-state");
  await page.locator("#chat-composer-input").fill("/roll 1d20");
  await page.locator("#chat-composer-input").press("Enter");
  // The tumble alone can play for eight seconds (`MAX_SIM_STEPS`), after the first roll has also
  // loaded the renderer and physics chunks.
  await expect.poll(() => states.seen(), { timeout: 15_000 }).toContain("settled");
  await expect(page.locator(".dice3d-dismiss")).toBeVisible();
}

// A roll that lands in the middle of a token drag must not take the drag: the gesture already in
// progress keeps receiving its moves and its release.
test("a token drag already in progress finishes when a roll lands mid-gesture", async ({
  page,
  account,
}) => {
  const { host, center } = await setupWorldWithToken(page, account);
  const start = firstTokenPoint(await host.getAttribute("data-token-positions"));
  const origin = await sceneOrigin(page, center);
  await page.mouse.down();
  await page.mouse.move(origin.x + center.x + 40, origin.y + center.y, { steps: 4 });

  await rollFromComposer(page);

  await page.mouse.move(origin.x + center.x + 120, origin.y + center.y, { steps: 4 });
  await page.mouse.up();

  await expect
    .poll(async () => firstTokenPoint(await host.getAttribute("data-token-positions")).x, { timeout: 10_000 })
    .toBeGreaterThan(start.x + 60);
});

/** Counts the right-button pointerdowns and contextmenu events the stage canvas receives, from the
 * moment of the call.
 * @param page - The page whose stage canvas to watch.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await watchStageRightInput(page);
 * ```
 */
async function watchStageRightInput(page: Page): Promise<void> {
  await page.getByTestId("stage-canvas").evaluate((canvas) => {
    const seen = { rightDown: 0, contextMenu: 0 };
    (window as unknown as { __stageRight: typeof seen }).__stageRight = seen;
    canvas.addEventListener("pointerdown", (e) => {
      if ((e as PointerEvent).button === 2) seen.rightDown += 1;
    });
    canvas.addEventListener("contextmenu", () => {
      seen.contextMenu += 1;
    });
  });
}

/** Reads the counts `watchStageRightInput` collected.
 * @param page - The page being watched.
 * @returns The right-button pointerdown and contextmenu counts.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * const seen = await readStageRightInput(page);
 * ```
 */
function readStageRightInput(page: Page): Promise<{ rightDown: number; contextMenu: number }> {
  return page.evaluate(() => (window as unknown as { __stageRight: { rightDown: number; contextMenu: number } }).__stageRight);
}

// Only a primary press is taken: a right click on the stage while dice show does exactly what it does
// with no dice (here it opens the token's menu), and the dice stay; a left click still dismisses them.
test("a right click on the stage reaches it as usual while dice show, and a left click dismisses", async ({
  page,
  account,
}) => {
  const { center } = await setupWorldWithToken(page, account);
  const origin = await sceneOrigin(page, center);
  const x = origin.x + center.x;
  const y = origin.y + center.y;
  await watchStageRightInput(page);
  await page.mouse.click(x, y, { button: "right" });
  const baseline = await readStageRightInput(page);
  expect(baseline.rightDown, "the stage must receive a right press with no dice showing").toBe(1);
  expect(baseline.contextMenu, "the stage must receive a contextmenu with no dice showing").toBe(1);
  const menu = page.getByTestId("context-menu");
  await expect(menu, "a right click on the token opens its menu").toBeVisible();
  // The open menu's backdrop covers the stage, so it is closed before the next stage press.
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  await rollFromComposer(page);
  await page.mouse.click(x, y, { button: "right" });
  const withDice = await readStageRightInput(page);
  expect(withDice.rightDown - baseline.rightDown).toBe(1);
  expect(withDice.contextMenu - baseline.contextMenu, "the same contextmenu count as with no dice").toBe(1);
  await expect(menu, "the same menu as with no dice").toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(page.locator(".dice3d-dismiss")).toBeVisible();

  await page.mouse.click(x, y);
  await expect(page.locator(".dice3d-dismiss")).toHaveCount(0);
  await expect(page.locator(".dice3d-overlay")).toHaveAttribute("data-dice3d-state", "idle");
});

test.describe("touch", () => {
  test.use({ hasTouch: true });

  // A touch drag of a token that a roll interrupts keeps its moves and its release.
  test("a touch token drag already in progress finishes when a roll lands mid-gesture", async ({ page, account }) => {
    const { host, center } = await setupWorldWithToken(page, account);
    const start = firstTokenPoint(await host.getAttribute("data-token-positions"));
    const origin = await sceneOrigin(page, center);
    const x = origin.x + center.x;
    const y = origin.y + center.y;
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", dx: number): Promise<unknown> =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: type === "touchEnd" ? [] : [{ x: x + dx, y, id: 1 }],
      });
    await touch("touchStart", 0);
    await touch("touchMove", 20);
    await touch("touchMove", 40);
    await rollFromComposer(page);
    await touch("touchMove", 80);
    await touch("touchMove", 120);
    await touch("touchEnd", 0);
    await expect
      .poll(async () => firstTokenPoint(await host.getAttribute("data-token-positions")).x, { timeout: 10_000 })
      .toBeGreaterThan(start.x + 60);
  });

  // A tap on the bare stage that begins before the roll and lifts after it belongs to the stage: its
  // synthesized click must not dismiss the dice.
  test("a touch tap on the stage spanning a roll does not dismiss the dice", async ({ page, account }) => {
    const { center } = await setupWorldWithToken(page, account);
    const origin = await sceneOrigin(page, center);
    const point = { x: origin.x + center.x + 200, y: origin.y + center.y + 120, id: 1 };
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await rollFromComposer(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    // A dismissal would clear the dice synchronously on the click; the dice's own timer is seconds away.
    await page.waitForTimeout(300);
    await expect(page.locator(".dice3d-dismiss")).toBeVisible();
  });
});
