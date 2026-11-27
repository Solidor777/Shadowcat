import { test, expect, login, openPanel, type WorkerAccount } from "./fixtures";
import type { Page } from "@playwright/test";

/** Laptop-class viewport the default-layout proof runs at. */
const LAPTOP_VIEWPORT = { width: 1366, height: 768 };

/** Smallest content height every opened panel keeps, in CSS px. */
const MIN_PANEL_CONTENT_HEIGHT = 300;

/** Creates a fresh world as the worker's account and waits for the stage to render.
 * @param page - The page to drive.
 * @param name - The new world's name.
 * @param account - The worker account that logs in.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * declare const account: import("./fixtures").WorkerAccount;
 * await enterFreshWorld(page, "Layout World", account);
 * ```
 */
async function enterFreshWorld(page: Page, name: string, account: WorkerAccount): Promise<void> {
  await page.setViewportSize(LAPTOP_VIEWPORT);
  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill(name);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(page.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", {
    timeout: 30_000,
  });
}

// Opening panels from the launcher adds tabs to the one side group, so each panel keeps a tall
// content area instead of sharing the column with a sliver per panel, and the map stays large.
test("three launcher panels each keep at least 300px of content height at 1366x768", async ({
  page,
  account,
}) => {
  await enterFreshWorld(page, "Default Layout World", account);

  for (const id of ["settings:panel", "asset-browser:panel", "actors:panel"]) {
    await openPanel(page, id);
    const slot = page.locator(`[data-panel="${id}"]`);
    await expect(slot).toBeVisible();
    const box = await slot.boundingBox();
    if (!box) throw new Error(`panel ${id} has no content box`);
    expect(box.height).toBeGreaterThanOrEqual(MIN_PANEL_CONTENT_HEIGHT);
  }

  // The panels are tabs of one group: the side column holds one tab strip.
  await expect(page.locator(".dv-tabs-container")).toHaveCount(2);
  const stage = await page.locator(".stage-host").boundingBox();
  if (!stage) throw new Error("stage has no box");
  expect(stage.width / LAPTOP_VIEWPORT.width).toBeGreaterThan(0.6);
});

// A reconcile after the first layout must not reset the user's split: dragging the sash between
// the stage and the side column moves it and the new position holds.
test("dragging the stage and side column sash resizes the split", async ({ page, account }) => {
  await enterFreshWorld(page, "Sash World", account);
  const sash = page.locator(".dv-sash").first();
  const before = await sash.boundingBox();
  if (!before) throw new Error("the split has no sash");
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.down();
  await page.mouse.move(before.x - 150, before.y + before.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect
    .poll(async () => (await sash.boundingBox())?.x ?? before.x)
    .toBeLessThan(before.x - 100);
});
