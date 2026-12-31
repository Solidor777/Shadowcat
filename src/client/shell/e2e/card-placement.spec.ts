import { test, expect, login, openPanel, openSettingsCategory } from "./fixtures";
import type { Locator, Page } from "@playwright/test";
import { PLACEMENT_PROFILES, CARDS, profileOptions, withHeldNotice, coveredControls } from "./cover-support";

// Where floating cards stand: notices, the tour offer and the tour hint sit in the stage canvas's
// bottom-right corner, 0.75em (12 px) from each edge, and cover no control, no open menu, no part of the
// empty-stage sentence and no presented note's title bar.

/** The gap between a card and the stage canvas's edge, in CSS pixels (0.75em at the 16 px root size). */
const CORNER_GAP = 12;

/** How far a card's edge may be from the exact corner position, in CSS pixels. */
const CORNER_TOLERANCE = 2;

/** The largest area two boxes may share and still count as not covering one another, in square CSS pixels. */
const COVER_LIMIT = 4;

/** A box in CSS pixels, as Playwright reports it. */
interface PageBox {
  /** The left edge. */
  x: number;
  /** The top edge. */
  y: number;
  /** The width. */
  width: number;
  /** The height. */
  height: number;
}

/** Reads a locator's box, failing the test when the element has none.
 * @param target - The element to measure.
 * @returns The element's box in CSS pixels.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * const box = await boxOf(page.locator(".sc-notify"));
 * ```
 */
async function boxOf(target: Locator): Promise<PageBox> {
  const box = await target.boundingBox({ timeout: 10_000 });
  expect(box, "the element is on screen").not.toBeNull();
  return box as PageBox;
}

/** The area two boxes share.
 * @param a - The first box.
 * @param b - The second box.
 * @returns The shared area in square CSS pixels; `0` when the boxes do not meet.
 * @example
 * ```ts
 * sharedArea({ x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 5, width: 10, height: 10 }); // 25
 * ```
 */
function sharedArea(a: PageBox, b: PageBox): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

/** Asserts that a card's right and bottom edges stand `CORNER_GAP` inside the stage canvas's.
 * @param card - The card's box.
 * @param stage - The stage canvas's box.
 * @example
 * ```ts
 * expectInCorner({ x: 688, y: 558, width: 200, height: 80 }, { x: 100, y: 50, width: 800, height: 600 });
 * ```
 */
function expectInCorner(card: PageBox, stage: PageBox): void {
  expect(Math.abs(card.x + card.width - (stage.x + stage.width - CORNER_GAP))).toBeLessThanOrEqual(CORNER_TOLERANCE);
  expect(Math.abs(card.y + card.height - (stage.y + stage.height - CORNER_GAP))).toBeLessThanOrEqual(CORNER_TOLERANCE);
}

/** Asserts that a card shares no area with the empty-stage sentence.
 * @param page - The page showing the empty stage.
 * @param card - The card's box.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * await expectClearOfEmptyStage(page, { x: 688, y: 558, width: 200, height: 80 });
 * ```
 */
async function expectClearOfEmptyStage(page: Page, card: PageBox): Promise<void> {
  const sentence = await boxOf(page.locator(".stage-empty p").first());
  expect(sharedArea(card, sentence), "the card covers the empty-stage sentence").toBeLessThan(COVER_LIMIT);
}

/** Signs in as the worker account, creates a world with the given name and waits for the stage to render.
 * @param page - The page to drive.
 * @param name - The new world's name.
 * @param account - The worker's account.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * declare const account: import("./fixtures").WorkerAccount;
 * await enterFreshWorld(page, "Placement World", account);
 * ```
 */
async function enterFreshWorld(page: Page, name: string, account: { username: string; password: string }): Promise<void> {
  await login(page, account.username, account.password);
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(page.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
}

for (const profile of PLACEMENT_PROFILES) {
  test.describe(`on the ${profile} profile`, () => {
    test.use(profileOptions(profile));

    test("a held notice stands in the stage's bottom-right corner", async ({ page, account }) => {
      await enterFreshWorld(page, `Notice Corner ${profile} ${Date.now().toString(36)}`, account);
      await page.getByTestId("topbar-settings").click({ timeout: 10_000 });
      await openSettingsCategory(page, "settings:panel", "backups");
      await withHeldNotice(page, async () => {
        const stage = await boxOf(page.locator('[data-tour="stage.canvas"]'));
        await expect(async () => expectInCorner(await boxOf(page.locator(".sc-notify").first()), stage)).toPass({ timeout: 5_000 });
      });
    });

    test("a held notice covers no control, the open Panels menu or the empty-stage sentence", async ({ page, account }) => {
      await enterFreshWorld(page, `Notice Cover ${profile} ${Date.now().toString(36)}`, account);
      await page.getByTestId("topbar-settings").click({ timeout: 10_000 });
      await openSettingsCategory(page, "settings:panel", "backups");
      await withHeldNotice(page, async () => {
        await expectClearOfEmptyStage(page, await boxOf(page.locator(".sc-notify").first()));
        await page.getByTestId("launcher-trigger").click({ timeout: 10_000 });
        await expect(page.getByTestId("launcher-item-notes:panel")).toBeVisible({ timeout: 10_000 });
        expect(await coveredControls(page, CARDS)).toEqual([]);
        await page.keyboard.press("Escape");
      });
    });

    test("a held notice does not cover a presented note's title bar", async ({ page, account }) => {
      await enterFreshWorld(page, `Notice Sheet ${profile} ${Date.now().toString(36)}`, account);
      await page.getByTestId("topbar-settings").click({ timeout: 10_000 });
      await openSettingsCategory(page, "settings:panel", "backups");
      await withHeldNotice(page, async () => {
        await openPanel(page, "notes:panel");
        await page.getByTestId("notes-name").fill("Handout");
        await page.getByTestId("notes-create").click();
        const sheet = page.getByRole("dialog", { name: "Sheet", exact: true }).filter({ hasText: "Handout" });
        await expect(sheet).toBeVisible({ timeout: 15_000 });
        // The title bar is the sheet's panel group header; the sheet dialog sits in the panel body below it.
        const titleBar = await boxOf(page.locator(".dv-tabs-and-actions-container").filter({ has: page.getByRole("tab", { name: "Handout" }) }));
        const notice = await boxOf(page.locator(".sc-notify").first());
        expect(sharedArea(notice, titleBar), "the notice covers the sheet's title bar").toBeLessThan(COVER_LIMIT);
      });
    });

    test("the tour offer card stands in the same corner and covers no part of the empty-stage sentence", async ({ page, account }) => {
      // The loopback server runs with first-use tour offers off; the public config body is answered
      // with them on so the signed-in account's first world makes its offer.
      await page.route("**/api/config", async (route) => {
        const response = await route.fetch();
        const body = (await response.json()) as Record<string, unknown>;
        await route.fulfill({ response, json: { ...body, onboarding_enabled: true } });
      });
      await enterFreshWorld(page, `Offer Corner ${profile} ${Date.now().toString(36)}`, account);
      const offer = page.getByTestId("tour-offer");
      await expect(offer).toBeVisible({ timeout: 15_000 });
      const stage = await boxOf(page.locator('[data-tour="stage.canvas"]'));
      await expect(async () => expectInCorner(await boxOf(offer), stage)).toPass({ timeout: 5_000 });
      await expectClearOfEmptyStage(page, await boxOf(offer));
    });
  });
}
