import { test, expect, login, openPanel, type WorkerAccount } from "./fixtures";

// A world is exported from the settings, deleted, imported again from the file, and opened. The
// delete comes first because an imported world keeps its id and the server refuses a file whose
// world is still there. Import needs an open world to host the settings screen, so a second world
// is created for it.

/** Opens the settings panel and its Server page.
 * @param page The page to drive.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await openServerSettings(page);
 * ```
 */
async function openServerSettings(page: import("@playwright/test").Page): Promise<void> {
  await page.getByTestId("topbar-settings").click();
  await page
    .getByTestId("settings-section-list")
    .getByRole("button", { name: "Server", exact: true })
    .click();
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
  await openPanel(page, "actors:panel");
  await page.locator(".actors").getByLabel("Name", { exact: true }).fill(actorName);
  await page.locator(".actors").getByRole("button", { name: "Create actor" }).click();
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
  await page.goto("/");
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

  // The imported world is back on the list and still holds the actor.
  await page.goto("/");
  await page.getByRole("button", { name: new RegExp(worldName) }).click();
  await openPanel(page, "actors:panel");
  await expect(page.getByRole("button", { name: `Select ${actorName}` })).toBeVisible({ timeout: 30_000 });
});
