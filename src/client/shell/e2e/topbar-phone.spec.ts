import { test, expect, login } from "./fixtures";

// The GM's topbar on a 360 px phone: the pause controls share the row with the launcher, the title,
// the presence roster and the settings entry, and the settings entry must stay on screen with no
// horizontal page overflow. A button that does not fit as an icon moves into the More flyout, so
// the settings entry is either in the bar or in the flyout.

const PHONE = { width: 360, height: 740 };
test.use({ viewport: PHONE });

test("the GM's topbar fits a 360 px phone and keeps the settings entry on screen", async ({ page, account }) => {
  await login(page, account.username, account.password);
  await page.getByLabel("Name", { exact: true }).fill(`Phone Topbar World ${Date.now().toString(36)}`);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(page.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

  const pause = page.getByTestId("topbar-pause-toggle");
  await expect(pause).toBeVisible();
  const pauseBox = await pause.boundingBox();
  const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  test.info().annotations.push({ type: "measured", description: JSON.stringify({ pauseBox, scrollWidth }) });

  expect(pauseBox!.x + pauseBox!.width).toBeLessThanOrEqual(PHONE.width);
  expect(scrollWidth).toBeLessThanOrEqual(PHONE.width);

  // The settings entry stays reachable: in the bar, or behind the More button.
  const settings = page.getByTestId("topbar-settings");
  if ((await settings.count()) === 0) await page.getByRole("button", { name: "More" }).click();
  await expect(settings).toBeVisible();
  await settings.click();
});

test("a long world name gives way to the topbar's buttons on an iPad width", async ({ page, account }) => {
  await page.setViewportSize({ width: 834, height: 1194 });
  await login(page, account.username, account.password);
  await page.getByLabel("Name", { exact: true }).fill(`A World Whose Name Is Longer Than The Topbar Of A Tablet ${Date.now().toString(36)}`);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(page.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

  await expect(page.getByTestId("topbar-title")).toContainText("A World Whose Name");
  for (const id of ["topbar-pause-toggle", "topbar-invite", "topbar-undo", "topbar-redo", "topbar-settings"]) {
    await expect(page.getByTestId(id)).toBeVisible();
  }
});

test("the single Pause button does not wrap and the product name keeps one line on an iPad width", async ({ page, account }) => {
  await page.setViewportSize({ width: 834, height: 1194 });
  await login(page, account.username, account.password);
  await page.getByLabel("Name", { exact: true }).fill(`Tablet Topbar World ${Date.now().toString(36)}`);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(page.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

  const pause = page.getByTestId("topbar-pause-toggle");
  await expect(pause).toBeVisible();
  const lineHeights = await Promise.all(
    [pause, page.locator(".title .app")].map((el) => el.evaluate((node) => ({ height: node.getBoundingClientRect().height, line: parseFloat(getComputedStyle(node).lineHeight) }))),
  );
  for (const { height, line } of lineHeights) expect(height).toBeLessThan(line * 2 + 12);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(834);
});
