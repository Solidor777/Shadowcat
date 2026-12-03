import { test, expect, login, openPanel } from "./fixtures";
import { activateTool, clickScene, sceneCenter } from "./stage-gestures";

// A 1x1 PNG used as token art.
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgAB" +
    "DQottAAAAABJRU5ErkJggg==",
  "base64",
);

// Picking an emoji from the chat box's flyout with an empty box sends a message of just that
// emoji, drawn larger in the chat, and raises the same emoji over the sender's token on the stage
// (the stage records the last relayed emote on its host, which does not fade away with the glyph).
test("an emoji picked with an empty chat box sends a large emoji message and emotes over the token", async ({
  page,
  account,
}) => {
  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill("Emoji World");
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

  // Select the token so the message emotes over it.
  await activateTool(page, "select");
  await clickScene(page, center);
  await openPanel(page, "chat:panel");

  await page.getByTestId("emoji-trigger").click();
  await page.getByRole("dialog", { name: "Emoji" }).getByRole("button", { name: "😀", exact: true }).click();

  const message = page.locator(".seg-text.emoji-only");
  await expect(message).toHaveCount(1, { timeout: 15_000 });
  await expect(message).toHaveText("😀");
  await expect(host).toHaveAttribute("data-last-emote", /:😀$/, { timeout: 15_000 });
});
