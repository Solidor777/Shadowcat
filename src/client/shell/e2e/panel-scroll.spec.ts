import { test, expect, login, openPanel, type WorkerAccount } from "./fixtures";
import type { Page, Locator } from "@playwright/test";

/** A 1x1 PNG, uploaded as an in-memory buffer to give the actor its required art. */
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgAB" +
    "DQottAAAAABJRU5ErkJggg==",
  "base64",
);

/** Laptop-class viewport the panel-scroll proofs run at. */
const LAPTOP_VIEWPORT = { width: 1366, height: 768 };

/** Creates a fresh world as the worker's account and waits for the stage to render.
 * @param page - The page to drive.
 * @param name - The new world's name.
 * @param account - The worker account that logs in.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * declare const account: import("./fixtures").WorkerAccount;
 * await enterFreshWorld(page, "Scroll World", account);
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

/** Whether the element's box lies fully inside the viewport.
 * @param page - The page whose viewport is measured.
 * @param el - The element to test.
 * @returns True when every edge of the element's box is inside the viewport.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * const inside = await insideViewport(page, page.getByRole("heading", { name: "Members" }));
 * ```
 */
async function insideViewport(page: Page, el: Locator): Promise<boolean> {
  const box = await el.boundingBox();
  const vp = page.viewportSize();
  if (!box || !vp) return false;
  return box.y >= 0 && box.x >= 0 && box.y + box.height <= vp.height && box.x + box.width <= vp.width;
}

// A docked panel's content is bounded by its group and scrolls inside it: the Settings panel's
// slot overflows its own box, a wheel over it raises scrollTop, and the Members heading comes
// into view.
test("a docked panel taller than its group scrolls inside the panel", async ({ page, account }) => {
  await enterFreshWorld(page, "Panel Scroll World", account);
  await openPanel(page, "settings:panel");

  const slot = page.locator('[data-panel="settings:panel"]');
  await expect(slot).toBeVisible();
  const metrics = await slot.evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight }));
  expect(metrics.sh).toBeGreaterThan(metrics.ch);

  const box = await slot.boundingBox();
  if (!box) throw new Error("settings slot has no box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const members = page.getByRole("heading", { name: "Members" });
  for (let i = 0; i < 40 && !(await insideViewport(page, members)); i++) {
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(50);
  }
  expect(await slot.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await insideViewport(page, members)).toBe(true);
  // The group's tab strip stays put while the content scrolls.
  expect(await insideViewport(page, page.locator(".dv-tab", { hasText: "Settings" }).first())).toBe(true);
});

// A floating sheet bounds its body to the window and scrolls it.
test("a floating actor sheet scrolls its body inside the window", async ({ page, account }) => {
  await enterFreshWorld(page, "Sheet Scroll World", account);
  await openPanel(page, "asset-browser:panel");
  await page.getByTestId("asset-upload-input").setInputFiles({ name: "tok.png", mimeType: "image/png", buffer: PNG_1X1 });
  await expect(page.getByTestId("asset-tile")).toHaveCount(1);
  await openPanel(page, "asset-browser:panel");
  await openPanel(page, "actors:panel");
  const actorsPanel = page.locator(".actors");
  await actorsPanel.getByPlaceholder("Name", { exact: true }).fill("Mock Scroller");
  await actorsPanel.getByTestId("visual-pick").click();
  const pickDialog = page.getByTestId("asset-pick-dialog");
  await expect(pickDialog).toBeVisible();
  await pickDialog.getByTestId("asset-tile").first().click();
  await pickDialog.getByTestId("pick-confirm").click();
  await expect(pickDialog).toHaveCount(0);
  await actorsPanel.getByRole("button", { name: "Create actor" }).click();
  await actorsPanel.getByRole("button", { name: "Open sheet" }).click();
  const sheet = page.getByRole("dialog", { name: "Sheet", exact: true });
  await expect(sheet).toBeVisible();
  const body = page.locator(".sheet-body").filter({ has: sheet });
  // The sheet's own root is the scroll container inside the bounded body.
  // Grow the content so the body must overflow regardless of the default sheet size.
  await sheet.getByText("All data").click();
  for (let i = 0; i < 12; i++) {
    await sheet.getByLabel("New field key").fill(`mock_field_${i}`);
    await sheet.getByLabel("New field value").fill("1");
    await sheet.getByRole("button", { name: "Add field" }).click();
  }
  const bodyBox = await body.boundingBox();
  if (!bodyBox) throw new Error("sheet body has no box");
  expect(bodyBox.y + bodyBox.height).toBeLessThanOrEqual(LAPTOP_VIEWPORT.height);
  const m = await sheet.evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight }));
  expect(m.sh).toBeGreaterThan(m.ch);
  const box = await sheet.boundingBox();
  if (!box) throw new Error("sheet has no box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => sheet.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
});

// Chat scrolls only its message list: after enough messages to overflow, the composer is still
// inside the viewport and the tab strip has not been pushed off the top.
test("chat keeps its composer in view after the message list overflows", async ({ page, account }) => {
  await enterFreshWorld(page, "Chat Scroll World", account);
  const composer = page.locator("#chat-composer-input");
  await expect(composer).toBeVisible();
  for (let i = 0; i < 14; i++) {
    await composer.fill(`mock message ${i}`);
    await composer.press("Enter");
  }
  expect(await insideViewport(page, composer)).toBe(true);
  expect(await insideViewport(page, page.locator(".dv-tab", { hasText: "Chat" }).first())).toBe(true);
  await expect(page.getByText("mock message 13")).toBeVisible();
});
