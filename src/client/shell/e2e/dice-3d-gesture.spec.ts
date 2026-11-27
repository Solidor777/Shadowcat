import { test, expect, login } from "./fixtures";
import { clickScene, sceneCenter, sceneOrigin, stageCanvas } from "./stage-gestures";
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

// A roll that lands in the middle of a token drag raises the dice dismiss layer over the stage;
// the drag already in progress must keep receiving its moves and its release.
test("a token drag already in progress finishes when a roll raises the dice dismiss layer", async ({
  page,
  account,
}) => {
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
  // The panels share one tab group; bring Chat forward so the composer is reachable mid-drag.
  await page.getByRole("tab", { name: /^Chat/ }).click();
  await expect(page.locator("#chat-composer-input")).toBeVisible();

  const start = firstTokenPoint(await host.getAttribute("data-token-positions"));
  const states = await latchAttributeValues(page.locator(".dice3d-overlay"), "data-dice3d-state");

  const origin = await sceneOrigin(page, center);
  await page.mouse.down();
  await page.mouse.move(origin.x + center.x + 40, origin.y + center.y, { steps: 4 });

  // Roll with the button still held: the composer takes keyboard input without touching the pointer.
  await page.locator("#chat-composer-input").fill("/roll 1d20");
  await page.locator("#chat-composer-input").press("Enter");
  await expect.poll(() => states.seen(), { timeout: 8_000 }).toContain("settled");
  await expect(page.locator(".dice3d-dismiss")).toBeVisible();

  await page.mouse.move(origin.x + center.x + 120, origin.y + center.y, { steps: 4 });
  await page.mouse.up();

  await expect
    .poll(async () => firstTokenPoint(await host.getAttribute("data-token-positions")).x, { timeout: 10_000 })
    .toBeGreaterThan(start.x + 60);
  await expect(stageCanvas(page)).toBeVisible();
});
