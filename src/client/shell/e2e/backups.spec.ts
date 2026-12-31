import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, login, mainButton, newE2EContext, openPanel, openSettingsCategory, closeSheet } from "./fixtures";
import { startServer } from "../e2e-support/server-process";

// A server restore puts the documents of every world back, so this test starts a server of its own:
// on the suite's shared server it would undo what other specs are doing.

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

/** The admin every test server seeds. */
const ADMIN = { username: "ops", password: "pw-boot-admin-1" };

/** A 1x1 transparent PNG, the smallest asset the upload route takes as actor art. */
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

test("an admin backs up the server, renames an actor, restores, and sees the old name", async ({ browser }, testInfo) => {
  const dataDir = path.join(testInfo.outputDir, "data");
  mkdirSync(dataDir, { recursive: true });
  const server = await startServer({ repoRoot: REPO_ROOT, dataDir });
  const context = await newE2EContext(browser, { baseURL: server.url });
  try {
    const page = await context.newPage();
    const backupName = "Before rename";

    await login(page, ADMIN.username, ADMIN.password);
    await page.getByLabel("Name", { exact: true }).fill("Server Backup World");
    await page.getByRole("button", { name: "Create world" }).click();
    await openPanel(page, "asset-browser:panel");
    await page.getByTestId("asset-upload-input").setInputFiles({ name: "hero.png", mimeType: "image/png", buffer: PNG_1X1 });
    await expect(page.getByTestId("asset-tile")).toHaveCount(1);
    await openPanel(page, "actors:panel");
    const actors = page.locator(".actors");
    await actors.getByLabel("Name", { exact: true }).fill("Ayla");
    await actors.getByTestId("visual-pick").click();
    const pick = page.getByTestId("asset-pick-dialog");
    await pick.getByTestId("asset-tile").first().click();
    await pick.getByTestId("pick-confirm").click();
    await actors.getByRole("button", { name: "Create actor" }).click();
    await expect(actors.getByRole("button", { name: "Select Ayla" })).toBeVisible();

    await openPanel(page, "settings:panel");
    await openSettingsCategory(page, "settings:panel", "backups");
    const section = page.locator('[data-section="server"]');
    await section.getByRole("textbox", { name: "Name" }).fill(backupName);
    await mainButton(section, "Back up").click();
    const restore = section.getByRole("button", { name: `Restore ${backupName}` });
    await expect(restore).toBeVisible();

    await openPanel(page, "actors:panel");
    await actors.getByTestId("actor-open").click();
    const sheet = page.getByRole("dialog", { name: "Sheet", exact: true });
    await sheet.getByLabel("Name", { exact: true }).fill("Borin");
    await sheet.getByLabel("Name", { exact: true }).press("Tab");
    await expect(actors.getByRole("button", { name: "Select Borin" })).toBeVisible();
    await closeSheet(sheet);

    await openPanel(page, "settings:panel");
    await restore.click();
    await page.getByTestId("confirm-dialog-confirm").click();
    await expect(section.getByRole("status")).toContainText("1 world restored");

    await openPanel(page, "actors:panel");
    await expect(actors.getByRole("button", { name: "Select Ayla" })).toBeVisible();
  } finally {
    await context.close();
    await server.stop();
  }
});
