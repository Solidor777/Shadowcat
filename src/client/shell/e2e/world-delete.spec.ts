import { expect, test, login, openPanel } from "./fixtures";

test("world delete: type-the-name confirm removes the world server-side", async ({
  page,
  account,
}) => {
  // Unique name: the dev server persists across local runs (reuseExistingServer).
  const worldName = `Delete Me ${Date.now().toString(36)}`;
  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill(worldName);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(page.getByTestId("stage-canvas")).toBeVisible();

  // Back to the world list via the settings panel's Leave world — a bare
  // goto("/") re-enters the persisted last world instead of showing the roster.
  await openPanel(page, "settings:panel");
  await page.getByRole("button", { name: "Leave world", exact: true }).click();
  const row = page.locator("li", { hasText: worldName });
  await row.getByRole("button", { name: "Actions", exact: true }).click({ timeout: 10_000 });
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click({ timeout: 10_000 });
  await row
    .getByLabel("Type the world name to confirm deletion")
    .fill(worldName);
  await row.getByRole("button", { name: "Delete forever" }).click();
  await expect(
    page.getByRole("button", { name: new RegExp(worldName) }),
  ).toHaveCount(0);

  // Server-side, not just local state: the row stays gone after a reload.
  await page.reload();
  await expect(
    page.getByRole("button", { name: new RegExp(worldName) }),
  ).toHaveCount(0);
});

test("world select: a long unbroken world name stays inside the card at a phone width", async ({
  page,
  account,
}) => {
  // 40 characters with no break opportunity, made unique so a persisted dev server does not collide.
  const worldName = `W${Date.now().toString(36)}`.padEnd(40, "x");
  await page.setViewportSize({ width: 375, height: 800 });
  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill(worldName);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(page.getByTestId("stage-canvas")).toBeVisible();
  await openPanel(page, "settings:panel");
  await page.getByRole("button", { name: "Leave world", exact: true }).click();

  const row = page.locator("li", { hasText: worldName });
  const card = page.locator("main.entry");
  await expect(row).toBeVisible();
  const cardBox = await card.boundingBox();
  const enterBox = await row.getByRole("button", { name: new RegExp(worldName) }).boundingBox();
  const menuBox = await row.getByRole("button", { name: "Actions", exact: true }).boundingBox();
  if (!cardBox || !enterBox || !menuBox) throw new Error("row geometry missing");
  expect(enterBox.x).toBeGreaterThanOrEqual(cardBox.x);
  expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width);
  // No standing Delete button: a miss-tap beside the world entry cannot reach it.
  await expect(row.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);

  // Arming Delete from the row menu shows the confirm row: its input and button stay inside the card.
  await row.getByRole("button", { name: "Actions", exact: true }).click({ timeout: 10_000 });
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click({ timeout: 10_000 });
  const confirmInput = row.getByLabel("Type the world name to confirm deletion");
  await confirmInput.fill(worldName);
  const inputBox = await confirmInput.boundingBox();
  const confirmBox = await row.getByRole("button", { name: "Delete forever" }).boundingBox();
  if (!inputBox || !confirmBox) throw new Error("confirm row geometry missing");
  expect(inputBox.x).toBeGreaterThanOrEqual(cardBox.x);
  expect(inputBox.x + inputBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width);
  expect(confirmBox.x).toBeGreaterThanOrEqual(cardBox.x);
  expect(confirmBox.x + confirmBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width);
  // The button never overlaps the input when they share a line.
  if (Math.abs(confirmBox.y - inputBox.y) < inputBox.height) {
    expect(confirmBox.x).toBeGreaterThanOrEqual(inputBox.x + inputBox.width);
  }
});
