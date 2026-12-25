import { test, expect, login, createAccount, mainButton, newE2EContext, openPanel, closeSheet, DUAL_SESSION_TIMEOUT_MS } from "./fixtures";

/** A 1x1 transparent PNG, the smallest asset the upload route takes as actor art. */
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

test("a GM finds a saved actor in the backup browser and restores it; a player has no such panel", async ({
  page,
  browser,
  account,
}) => {
  test.setTimeout(DUAL_SESSION_TIMEOUT_MS);
  const suffix = Date.now().toString(36);
  const worldName = `Backup Browser World ${suffix}`;
  const playerName = `player-backups-${suffix}`;
  const backupName = `Before rename ${suffix}`;

  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill(worldName);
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

  // The actor is backed up through the server's route, as a program would.
  const worlds = (await (await page.request.get("/api/worlds")).json()) as { id: string; name: string }[];
  const world = worlds.find((w) => w.name === worldName)!.id;
  const documents = (await (await page.request.get(`/api/worlds/${world}/documents?type=actor`)).json()) as { id: string }[];
  const made = await page.request.post(`/api/worlds/${world}/backups`, {
    data: { scope: { kind: "documents", ids: [documents[0].id] }, name: backupName },
  });
  expect(made.ok()).toBe(true);

  await actors.getByTestId("actor-open").click();
  const sheet = page.getByRole("dialog", { name: "Sheet", exact: true });
  await sheet.getByLabel("Name", { exact: true }).fill("Borin");
  await sheet.getByLabel("Name", { exact: true }).press("Tab");
  await expect(actors.getByRole("button", { name: "Select Borin" })).toBeVisible();
  await closeSheet(sheet);

  await openPanel(page, "backup-browser:panel");
  const backups = page.locator('[data-panel="backup-browser:panel"]');
  await backups.getByRole("searchbox", { name: "Search" }).fill(suffix);
  // A backup of one document is a single row: opening it shows the document.
  await backups.getByRole("button", { name: new RegExp(`^${backupName}`) }).click();
  await expect(backups.getByRole("region", { name: "Saved document" }).getByRole("heading", { name: "Ayla" })).toBeVisible();
  await backups.getByRole("button", { name: "Back" }).click();

  await backups.getByRole("button", { name: `Actions for ${backupName}` }).click();
  await page.getByTestId("context-menu-item-restore").click();
  await page.getByTestId("confirm-dialog-confirm").click();
  await openPanel(page, "actors:panel");
  await expect(actors.getByRole("button", { name: "Select Ayla" })).toBeVisible();

  await openPanel(page, "settings:panel");
  await createAccount(page, playerName, "pw-player-e2e");
  await mainButton(page, "Create invite").click();
  const code = await page.getByLabel("Code", { exact: true }).inputValue();
  const playerContext = await newE2EContext(browser, { baseURL: test.info().project.use.baseURL });
  try {
    const player = await playerContext.newPage();
    await login(player, playerName, "pw-player-e2e");
    await player.getByLabel("Invite code").fill(code);
    await player.getByRole("button", { name: "Join with an invite code" }).click();
    await player.getByTestId("launcher-trigger").click();
    await expect(player.getByTestId("launcher-item-actors:panel")).toBeVisible();
    await expect(player.getByTestId("launcher-item-backup-browser:panel")).toHaveCount(0);
  } finally {
    await playerContext.close();
  }
});

test("an actor's menu backs it up and opens the browser on its one version", async ({ page, account }) => {
  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill(`Backup Menu World ${Date.now().toString(36)}`);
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

  const row = actors.getByTestId("actor-row");
  await row.click({ button: "right" });
  await page.getByTestId("context-menu-item-back-up").click();
  await expect(page.getByRole("button", { name: "Open", exact: true })).toBeVisible();
  await row.click({ button: "right" });
  await page.getByTestId("context-menu-item-restore").click();

  const backups = page.locator('[data-panel="backup-browser:panel"]');
  // A row that is part of a larger backup says "In": another test sharing the server may back up
  // every world meanwhile.
  await expect(backups.getByRole("listitem").filter({ hasNotText: /\bIn / })).toHaveCount(1);
  await expect(backups.getByRole("button", { name: "Show all backups, not only Ayla" })).toBeVisible();
});

test("a GM picks an actor and a note for one backup and finds both in it", async ({ page, account }) => {
  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill(`Backup Pick World ${Date.now().toString(36)}`);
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
  await openPanel(page, "notes:panel");
  await page.getByTestId("notes-name").fill("Rumours");
  await page.getByTestId("notes-create").click();
  await expect(page.getByTestId("note-open")).toHaveCount(1);

  await openPanel(page, "backup-browser:panel");
  const backups = page.locator('[data-panel="backup-browser:panel"]');
  await backups.getByRole("button", { name: "New", exact: true }).click();
  await backups.getByRole("checkbox", { name: "Select Ayla" }).check();
  await backups.getByRole("checkbox", { name: "Select Rumours" }).check();
  await backups.getByRole("textbox", { name: "Name" }).fill("Picked two");
  await backups.getByRole("button", { name: "Back up (2)" }).click();
  await backups.getByRole("button", { name: /^Picked two/ }).click();
  await expect(backups.getByRole("checkbox", { name: "Select Ayla" })).toBeVisible();
  await expect(backups.getByRole("checkbox", { name: "Select Rumours" })).toBeVisible();
});
