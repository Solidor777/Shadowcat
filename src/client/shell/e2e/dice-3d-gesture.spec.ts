import type { Locator, Page } from "@playwright/test";
import { test, expect, login } from "./fixtures";
import { clickScene, sceneCenter, sceneOrigin } from "./stage-gestures";
import { latchAttributeValues } from "./transient-latch";

// A 1x1 PNG used as token art.
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgAB" +
    "DQottAAAAABJRU5ErkJggg==",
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
 * await setupWorldWithToken(page, account);
 * ```
 */
async function setupWorldWithToken(
  page: Page,
  account: { username: string; password: string },
): Promise<{ host: Locator; center: { x: number; y: number } }> {
  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill("Dice Drag World");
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
  await page.getByTestId("tool-select").click();
  // The panels share one tab group; bring Chat forward so the composer is reachable mid-gesture.
  await page.getByRole("tab", { name: /^Chat/ }).click();
  await expect(page.locator("#chat-composer-input")).toBeVisible();
  return { host, center };
}

/** Rolls from the chat composer (keyboard only, so a pointer held elsewhere stays held) and waits
 * until the dice have settled and the dismiss layer is up.
 * @param page - The page to drive.
 * @example
 * ```
 * await rollFromComposer(page);
 * ```
 */
async function rollFromComposer(page: Page): Promise<void> {
  const states = await latchAttributeValues(page.locator(".dice3d-overlay"), "data-dice3d-state");
  await page.locator("#chat-composer-input").fill("/roll 1d20");
  await page.locator("#chat-composer-input").press("Enter");
  await expect.poll(() => states.seen(), { timeout: 8_000 }).toContain("settled");
  await expect(page.locator(".dice3d-dismiss")).toBeVisible();
}

// A roll that lands in the middle of a token drag raises the dice dismiss layer over the stage;
// the drag already in progress must keep receiving its moves and its release.
test("a token drag already in progress finishes when a roll raises the dice dismiss layer", async ({
  page,
  account,
}) => {
  const { host, center } = await setupWorldWithToken(page, account);
  const start = firstTokenPoint(await host.getAttribute("data-token-positions"));
  const origin = await sceneOrigin(page, center);
  await page.mouse.down();
  await page.mouse.move(origin.x + center.x + 40, origin.y + center.y, { steps: 4 });

  await rollFromComposer(page);
  // The layer is transparent to the held gesture and takes input again once it ends.
  await expect(page.locator(".dice3d-dismiss")).toHaveCSS("pointer-events", "none");

  await page.mouse.move(origin.x + center.x + 120, origin.y + center.y, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator(".dice3d-dismiss")).toHaveCSS("pointer-events", "auto");

  await expect
    .poll(async () => firstTokenPoint(await host.getAttribute("data-token-positions")).x, { timeout: 10_000 })
    .toBeGreaterThan(start.x + 60);
});

// A press on an HTML control that sits on the stage, held while the roll raises the layer and
// released afterwards, still clicks the control (the browser fires a click only when press and
// release land on the same element).
test("a mouse press on a stage control held across a roll still clicks the control", async ({
  page,
  account,
}) => {
  await setupWorldWithToken(page, account);
  const toggle = page.getByTestId("ghost-other-levels");
  await expect(toggle).not.toBeChecked();
  const box = (await toggle.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await rollFromComposer(page);
  await page.mouse.up();
  await expect(toggle).toBeChecked();
});

test.describe("touch", () => {
  test.use({ hasTouch: true });

  // A touch drag of a token that a roll interrupts keeps its moves and its release.
  test("a touch token drag already in progress finishes when a roll raises the layer", async ({ page, account }) => {
    const { host, center } = await setupWorldWithToken(page, account);
    const start = firstTokenPoint(await host.getAttribute("data-token-positions"));
    const origin = await sceneOrigin(page, center);
    const x = origin.x + center.x;
    const y = origin.y + center.y;
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: string, dx: number): Promise<unknown> =>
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

  // A tap on the bare stage that begins before the roll and lifts after it: its synthesized click
  // lands on the dismiss layer, which must not take it as a dismissal.
  test("a touch tap on the stage spanning a roll does not dismiss the dice", async ({ page, account }) => {
    const { center } = await setupWorldWithToken(page, account);
    const origin = await sceneOrigin(page, center);
    const point = { x: origin.x + center.x + 200, y: origin.y + center.y + 120, id: 1 };
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await rollFromComposer(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    // Dismissal removes the layer synchronously on the click; the dice's own timer is seconds away.
    await page.waitForTimeout(300);
    await expect(page.locator(".dice3d-dismiss")).toBeVisible();
  });

  // The same control tapped with a finger that goes down before the roll and lifts after it: the
  // tap's synthesized click must reach the control, not the dismiss layer.
  test("a touch tap on a stage control spanning a roll still clicks the control", async ({ page, account }) => {
    await setupWorldWithToken(page, account);
    const toggle = page.getByTestId("ghost-other-levels");
    await expect(toggle).not.toBeChecked();
    const box = (await toggle.boundingBox())!;
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 };
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await rollFromComposer(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(toggle).toBeChecked();
  });
});
