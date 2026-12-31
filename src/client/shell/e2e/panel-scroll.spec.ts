import { test, expect, login, openPanel, type WorkerAccount } from "./fixtures";
import type { Page, Locator } from "@playwright/test";

/** A 1x1 PNG, uploaded as an in-memory buffer to give the actor its required art. */
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

/** Viewport below the 48rem compact breakpoint. */
const COMPACT_VIEWPORT = { width: 700, height: 900 };

/** Laptop-class viewport the panel-scroll proofs run at. */
const LAPTOP_VIEWPORT = { width: 1366, height: 768 };

/** Android-tablet viewport (landscape): shorter than the default sheet window. */
const TABLET_VIEWPORT = { width: 1024, height: 640 };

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
  await page.getByLabel("Name", { exact: true }).fill(name);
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

/** Opens Settings at the current viewport and proves its settings area is a bounded scroll container:
 * the area overflows its own box, a wheel over it raises scrollTop, the Members heading ends up inside
 * the area's box and the panel slot itself never scrolls.
 * @param page - The page to drive.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * await expectSettingsScrollsToMembers(page);
 * ```
 */
async function expectSettingsScrollsToMembers(page: Page): Promise<void> {
  await openPanel(page, "settings:panel");
  const slot = page.locator('[data-panel="settings:panel"]');
  await expect(slot).toBeVisible();
  const area = slot.getByTestId("settings-content");
  await expect(area).toBeVisible();
  const metrics = await area.evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight }));
  expect(metrics.sh).toBeGreaterThan(metrics.ch);

  const box = await area.boundingBox();
  if (!box) throw new Error("settings area has no box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const members = slot.getByRole("heading", { name: "Members" });
  const withinArea = async (): Promise<boolean> => {
    const m = await members.boundingBox();
    const s = await area.boundingBox();
    return !!m && !!s && m.y >= s.y && m.y + m.height <= s.y + s.height;
  };
  for (let i = 0; i < 200 && !(await withinArea()); i++) {
    const before = await area.evaluate((el) => el.scrollTop);
    await page.mouse.wheel(0, 120);
    await expect.poll(() => area.evaluate((el) => el.scrollTop)).toBeGreaterThan(before);
  }
  expect(await area.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await withinArea()).toBe(true);
  expect(await slot.evaluate((el) => el.scrollTop)).toBe(0);
}

// A docked panel's content is bounded by its group and scrolls inside it, with the group's tab
// strip staying put.
test("a docked panel taller than its group scrolls inside the panel", async ({ page, account }) => {
  await enterFreshWorld(page, "Panel Scroll World", account);
  await expectSettingsScrollsToMembers(page);
  expect(await insideViewport(page, page.locator(".dv-tab", { hasText: "Settings" }).first())).toBe(true);
});

// Below the compact breakpoint the slot lives in the compact switcher's active view, not in
// dockview; it scrolls there too.
test("a panel in the compact layout scrolls inside the active view", async ({ page, account }) => {
  await enterFreshWorld(page, "Compact Scroll World", account);
  await page.setViewportSize(COMPACT_VIEWPORT);
  await expect(page.locator(".layout:has(> .toolrail)")).toHaveClass(/\bcompact\b/);
  await expectSettingsScrollsToMembers(page);
});

/** Creates an actor with art, opens its sheet as a floating window and grows the sheet past its window.
 * @param page - The page to drive, already inside a world.
 * @returns The sheet's scroll container and the sheet body that bounds it.
 * @example
 * ```
 * declare const page: import("@playwright/test").Page;
 * const { sheet } = await openOverflowingSheet(page);
 * ```
 */
async function openOverflowingSheet(page: Page): Promise<{ sheet: Locator; body: Locator }> {
  await openPanel(page, "asset-browser:panel");
  await page.getByTestId("asset-upload-input").setInputFiles({ name: "tok.png", mimeType: "image/png", buffer: PNG_1X1 });
  await expect(page.getByTestId("asset-tile")).toHaveCount(1);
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
  await actorsPanel.getByTestId("actor-open").click();
  const sheet = page.getByRole("dialog", { name: "Sheet", exact: true });
  await expect(sheet).toBeVisible();
  const body = page.locator(".sheet-body").filter({ has: sheet });
  // Grow the content so the sheet must overflow regardless of the default sheet size.
  await sheet.getByText("Data", { exact: true }).click();
  for (let i = 0; i < 12; i++) {
    await sheet.getByLabel("New field key").fill(`mock_field_${i}`);
    await sheet.getByLabel("New field value").fill("1");
    await sheet.getByRole("button", { name: "Add field" }).click();
  }
  return { sheet, body };
}

// A floating sheet bounds its body to the window and scrolls it.
test("a floating actor sheet scrolls its body inside the window", async ({ page, account }) => {
  await enterFreshWorld(page, "Sheet Scroll World", account);
  const { sheet, body } = await openOverflowingSheet(page);
  // The body ends inside the floating window's content box: the window clips what overflows it.
  const bodyBox = await body.boundingBox();
  const contentBox = await page.locator(".sc-dockview-panel-content").filter({ has: sheet }).boundingBox();
  if (!bodyBox || !contentBox) throw new Error("sheet body or window content has no box");
  expect(bodyBox.y + bodyBox.height).toBeLessThanOrEqual(contentBox.y + contentBox.height + 1);
  // The sheet's own root is the scroll container inside the bounded body.
  const m = await sheet.evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight }));
  expect(m.sh).toBeGreaterThan(m.ch);
  const box = await sheet.boundingBox();
  if (!box) throw new Error("sheet has no box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => sheet.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
});

// On a tablet-height viewport the floating sheet window ends above the status bar, and a sheet
// taller than its window carries a bottom fade as its scroll cue.
test("a floating actor sheet fits above the status bar and shows a scroll cue", async ({ page, account }) => {
  await enterFreshWorld(page, "Sheet Cue World", account);
  await page.setViewportSize(TABLET_VIEWPORT);
  const { sheet } = await openOverflowingSheet(page);
  const windowBox = await page.locator(".dv-resize-container").filter({ has: sheet }).boundingBox();
  const statusBox = await page.locator("footer.statusbar").boundingBox();
  if (!windowBox || !statusBox) throw new Error("sheet window or status bar has no box");
  expect(windowBox.y + windowBox.height).toBeLessThanOrEqual(statusBox.y);
  // The sheet's own root is the fading scroller; the old background gradient is gone.
  expect(await sheet.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await expect(sheet).toHaveAttribute("data-fade-bottom", "true");
  expect(await sheet.evaluate((el) => getComputedStyle(el).backgroundImage)).toBe("none");
});

// Chat scrolls only its message list: once the list overflows, the composer is still inside the
// viewport, the tab strip has not been pushed off the top, and the panel slot itself never
// scrolls.
test("chat keeps its composer in view after the message list overflows", async ({ page, account }) => {
  await enterFreshWorld(page, "Chat Scroll World", account);
  const composer = page.locator("#chat-composer-input");
  await expect(composer).toBeVisible();
  const list = page.locator('[data-tour="chat.messages"]');
  // Long messages wrap onto several lines each, so a dozen overflow the list while staying under
  // the server's chat rate limit.
  const filler = "mock words ".repeat(12).trim();
  for (let i = 0; i < 12; i++) {
    await composer.fill(`mock message ${i} ${filler}`);
    await composer.press("Enter");
  }
  await expect(list.getByText("mock message 11")).toBeVisible();
  const metrics = await list.evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight }));
  expect(metrics.sh).toBeGreaterThan(metrics.ch);
  // The list fades its top edge through a mask.
  expect(await list.evaluate((el) => getComputedStyle(el).maskImage)).toContain("linear-gradient");
  expect(await page.locator('[data-panel="chat:panel"]').evaluate((el) => el.scrollTop)).toBe(0);
  expect(await insideViewport(page, composer)).toBe(true);
  expect(await insideViewport(page, page.locator(".dv-tab", { hasText: "Chat" }).first())).toBe(true);
});
