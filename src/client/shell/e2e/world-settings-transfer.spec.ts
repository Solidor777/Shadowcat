import { test, expect, login, openPanel, openSettingsCategory, type WorkerAccount } from "./fixtures";
import { profileOptions } from "./cover-support";
import type { Page } from "@playwright/test";

// A world settings file written from the World settings window restores a setting that a reset
// cleared: Export downloads it, Reset section clears the page, Import reads the file back.

test.use(profileOptions("desktop-1920"));

/**
 * Signs in as the worker account, creates a world and waits for the stage to render.
 * @param page - The page to drive.
 * @param name - The new world's name.
 * @param account - The worker account that logs in; an admin, so the creator is the world's GM.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * declare const account: import("./fixtures").WorkerAccount;
 * await enterFreshWorld(page, "Transfer World", account);
 * ```
 */
async function enterFreshWorld(page: Page, name: string, account: WorkerAccount): Promise<void> {
  await login(page, account.username, account.password);
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(page.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
}

test("a world settings file restores a chat setting after a reset", async ({ page, account }) => {
  await enterFreshWorld(page, "World Transfer " + Date.now().toString(36), account);
  await openPanel(page, "game-settings:panel");
  await openSettingsCategory(page, "game-settings:panel", "chat");
  // The Settings panel renders the same layout, so its test ids resolve twice on the page.
  const worldSettings = page.locator('[data-panel="game-settings:panel"]');

  // The first chat toggle is "Links".
  const links = page.getByLabel("Links", { exact: true });
  await links.check();
  await expect(links).toBeChecked();

  const download = page.waitForEvent("download");
  await worldSettings.getByTestId("settings-export").click();
  const exported = await download;
  expect(exported.suggestedFilename()).toBe("shadowcat-world-settings.json");
  const exportedPath = await exported.path();

  await worldSettings.getByTestId("settings-reset-section").click();
  await page.getByTestId("confirm-dialog-confirm").click();
  await expect(links).not.toBeChecked();

  await worldSettings.getByTestId("settings-import-input").setInputFiles(exportedPath);
  await page.getByTestId("confirm-dialog-confirm").click();
  await expect(page.getByTestId("settings-transfer-summary")).toBeVisible();
  await page.getByTestId("settings-summary-close").click();
  await expect(links).toBeChecked();
});
