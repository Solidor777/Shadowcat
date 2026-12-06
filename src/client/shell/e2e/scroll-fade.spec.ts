import { test, expect, login, type WorkerAccount } from "./fixtures";
import type { Locator, Page } from "@playwright/test";
import { profileOptions } from "./cover-support";

/** Creates a fresh world as the worker's account and waits for the stage to render.
 * @param page - The page to drive.
 * @param name - The new world's name.
 * @param account - The worker account that logs in.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * declare const account: import("./fixtures").WorkerAccount;
 * await enterFreshWorld(page, "Fade World", account);
 * ```
 */
async function enterFreshWorld(page: Page, name: string, account: WorkerAccount): Promise<void> {
  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill(name);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(page.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
}

/** Counts the fade edge attributes a scroll area carries.
 * @param area - The scroll area to read.
 * @returns The number of `data-fade-*` attributes on it.
 * @example
 * ```
 * declare const area: import("@playwright/test").Locator;
 * const marked = await fadeEdgeCount(area);
 * ```
 */
async function fadeEdgeCount(area: Locator): Promise<number> {
  return area.evaluate((el) => el.getAttributeNames().filter((n) => n.startsWith("data-fade-")).length);
}

test.describe("the Panels menu on a landscape tablet", () => {
  test.use(profileOptions("ipad-landscape"));

  test("the Panels menu fades its bottom edge while more items are below and its top edge once scrolled", async ({ page, account }) => {
    await enterFreshWorld(page, "Menu Fade World", account);
    await page.getByTestId("launcher-trigger").click();
    const menu = page.getByTestId("launcher-menu").locator(".sc-launcher-scroll");
    await expect(menu).toHaveAttribute("data-fade-bottom", "true");
    await expect(menu).not.toHaveAttribute("data-fade-top", "true");
    await menu.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect(menu).toHaveAttribute("data-fade-top", "true");
    await expect(menu).not.toHaveAttribute("data-fade-bottom", "true");
  });
});

test.describe("the combat tracker on an Android tablet", () => {
  test.use(profileOptions("android-tablet"));

  test("the combat tracker body fades its bottom edge when Add selected tokens is below the fold", async ({ page, account }) => {
    await enterFreshWorld(page, "Combat Fade World", account);
    await page.getByTestId("launcher-trigger").click();
    await page.getByTestId("launcher-item-combat-tracker:panel").click();
    await page.getByTestId("combat-tracker:create").click();
    const addSelected = page.getByTestId("combat-tracker:add-selected");
    await expect(addSelected).toBeAttached();
    const body = page.locator(".body").filter({ has: addSelected });
    await expect(body).toHaveAttribute("data-fade-bottom", "true");
  });
});

test.describe("a panel on a wide desktop", () => {
  test.use(profileOptions("desktop-1920"));

  test("a panel that fits shows no fade", async ({ page, account }) => {
    await enterFreshWorld(page, "Fit World", account);
    const slot = page.locator('[data-panel="chat:panel"]');
    await expect(slot).toBeVisible();
    expect(await fadeEdgeCount(slot)).toBe(0);
  });
});
