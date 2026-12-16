import { test, expect, login, openPanel, openSettingsCategory, type WorkerAccount } from "./fixtures";

// A world is exported from the settings, deleted, imported again from the file, and opened. The
// delete comes first because an imported world keeps its id and the server refuses a file whose
// world is still there. Import needs an open world to host the settings screen, so a second world
// is created for it. The same file is then imported a second time, which the server refuses because
// the world is back. The file field must be empty after an import: only then does a browser fire a
// change event when the same file is chosen again.

// A 1×1 PNG used as the actor's art (same fixture the stage suite uses).
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

/** Opens the settings panel and its Server page, in the wide or the narrow layout.
 * @param page The page to drive.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await openServerSettings(page);
 * ```
 */
async function openServerSettings(page: import("@playwright/test").Page): Promise<void> {
  await openPanel(page, "settings:panel");
  await openSettingsCategory(page, "settings:panel", "server");
}

/** Goes to the world list. A bare page load re-enters the last world, so the worlds route is set
 * directly.
 * @param page The page to drive, inside a world.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await showWorldList(page);
 * ```
 */
async function showWorldList(page: import("@playwright/test").Page): Promise<void> {
  await page.evaluate(() => {
    location.hash = "#/worlds";
  });
  await expect(page.locator("li .row .enter").first()).toBeVisible({ timeout: 30_000 });
}

/** Creates a world from the world list, which opens it.
 * @param page The page to drive, on the world list.
 * @param name The new world's name.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await createWorld(page, "Transfer World");
 * ```
 */
async function createWorld(page: import("@playwright/test").Page, name: string): Promise<void> {
  await page.getByLabel("New world name").fill(name);
  await page.getByRole("button", { name: "Create world" }).click();
}

test("a world exported from the settings, deleted and imported again opens with its actor", async ({
  page,
  account,
}: {
  page: import("@playwright/test").Page;
  account: WorkerAccount;
}, testInfo) => {
  const suffix = Date.now().toString(36);
  const worldName = `Transfer World ${suffix}`;
  const actorName = `Transferred Hero ${suffix}`;

  await login(page, account.username, account.password);
  await createWorld(page, worldName);
  await openPanel(page, "asset-browser:panel");
  await page.getByTestId("asset-upload-input").setInputFiles({ name: "hero.png", mimeType: "image/png", buffer: PNG_1X1 });
  await expect(page.getByTestId("asset-tile")).toHaveCount(1);
  await openPanel(page, "actors:panel");
  const actors = page.locator(".actors");
  await actors.getByLabel("Name", { exact: true }).fill(actorName);
  await actors.getByTestId("visual-pick").click();
  const dialog = page.getByTestId("asset-pick-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("asset-tile").first().click();
  await dialog.getByTestId("pick-confirm").click();
  await expect(dialog).not.toBeVisible();
  await actors.getByRole("button", { name: "Create actor" }).click();
  await expect(page.getByRole("button", { name: `Select ${actorName}` })).toBeVisible();

  await openServerSettings(page);
  await expect(page.getByText(/holds everything in this world, including hidden notes/)).toBeVisible();
  const downloading = page.waitForEvent("download");
  await page.getByTestId("world-export").click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/^world-[0-9a-f-]+\.tar$/);
  const bundle = testInfo.outputPath("world.tar");
  await download.saveAs(bundle);

  // Delete the exported world from the world list.
  await showWorldList(page);
  const row = page.getByRole("listitem").filter({ hasText: worldName });
  await row.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await row.getByPlaceholder(worldName).fill(worldName);
  await row.getByRole("button", { name: "Delete forever" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: worldName })).toHaveCount(0);

  // Import the file from another world's settings.
  await createWorld(page, `Import Host ${suffix}`);
  await openServerSettings(page);
  await page.getByTestId("world-import-input").setInputFiles(bundle);
  await expect(page.getByText("World imported.").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("world-import-input")).toHaveValue("");

  // The same file again: the world is back, so the server refuses it and the screen says so.
  await page.getByTestId("world-import-input").setInputFiles(bundle);
  await expect(page.getByText(/Could not import/).first()).toBeVisible({ timeout: 30_000 });

  // The imported world is back on the list and still holds the actor.
  await showWorldList(page);
  await page.getByRole("button", { name: new RegExp(worldName) }).click();
  await openPanel(page, "actors:panel");
  await expect(page.getByRole("button", { name: `Select ${actorName}` })).toBeVisible({ timeout: 30_000 });
});
