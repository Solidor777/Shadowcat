import { expect, mainButton } from "./fixtures";
import type { Page } from "@playwright/test";
import { walkProfile, type WalkProfileId, type WalkViewport } from "../e2e-support/ux-walk/profiles";

/** The device profiles a floating card is measured on: a wide desktop, a portrait tablet whose panels
 * dock along the bottom, and a landscape tablet with a coarse pointer. */
export const COVER_PROFILES: readonly WalkProfileId[] = ["desktop-1920", "ipad-portrait", "android-tablet"];

/** The CSS selectors of the cards the cover checks measure: notices, the tour offer, the tour hint and the invite prompt. */
export const CARDS: string[] = [".sc-notify", "[data-testid='tour-offer']", "[data-testid='tour-hint']", "[data-testid='invite-prompt']"];

/** The context options of a device profile that a browser test emulates. */
export interface ProfileOptions {
  /** The profile's viewport in CSS pixels. */
  viewport: WalkViewport;
  /** Whether the profile emulates a touch screen. */
  hasTouch: boolean;
  /** Whether the profile emulates a mobile browser. */
  isMobile: boolean;
}

/** The Playwright context options of a profile, ready for `test.use`.
 * @param id - The profile to emulate.
 * @returns The viewport and touch options of the profile.
 * @example
 * ```ts
 * test.use(profileOptions("ipad-portrait"));
 * ```
 */
export function profileOptions(id: WalkProfileId): ProfileOptions {
  const profile = walkProfile(id, {});
  return { viewport: profile.viewport, hasTouch: profile.hasTouch, isMobile: profile.isMobile };
}

/** Gives the viewed scene two floors through the scene browser's levels editor, so the stage shows
 * its floor buttons in its top-left corner.
 * @param page - The GM's page, inside a world.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * await addTwoFloors(page);
 * ```
 */
export async function addTwoFloors(page: Page): Promise<void> {
  await page.getByTestId("launcher-trigger").click({ timeout: 10_000 });
  await page.getByTestId("launcher-item-scene-browser:panel").click({ timeout: 10_000 });
  await page.getByRole("button", { name: "Scene actions" }).first().click({ timeout: 10_000 });
  await page.getByTestId("context-menu-item-levels").click({ timeout: 10_000 });
  const editor = page.getByTestId("levels-editor");
  await expect(editor).toBeVisible({ timeout: 10_000 });
  await editor.getByTestId("level-add").click({ timeout: 10_000 });
  await editor.getByTestId("level-add").click({ timeout: 10_000 });
  await expect(editor.getByTestId("level-row")).toHaveCount(2, { timeout: 10_000 });
  await page.getByTestId("launcher-trigger").click({ timeout: 10_000 });
  await page.getByTestId("launcher-item-scene-browser:panel").click({ timeout: 10_000 });
  await expect(page.getByTestId("level-switcher")).toBeVisible({ timeout: 10_000 });
}

/** Starts a backup the server holds, so its progress notice stays on screen, and runs `body`. The
 * backup is released when `body` ends.
 * @param page - The admin's page, inside a world with the settings panel open.
 * @param body - Runs while the progress notice is visible.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * await withHeldNotice(page, async () => {});
 * ```
 */
export async function withHeldNotice(page: Page, body: () => Promise<void>): Promise<void> {
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/admin/backup", async (route) => {
    await held;
    await route.continue();
  });
  try {
    await mainButton(page, "Back up now").click({ timeout: 10_000 });
    await expect(page.locator(".sc-notify")).toBeVisible({ timeout: 10_000 });
    await body();
  } finally {
    release();
  }
}

/** Lists every visible interactive control of the page that a floating card lies over. A control
 * counts when its box meets a card's box and the control is what shows at the middle of the
 * meeting (a control scrolled out of its container shows nothing there). The cards' own controls
 * are skipped.
 * @param page - The page to measure.
 * @param cards - The CSS selectors of the floating cards (`CARDS`).
 * @returns One entry per covered control, naming the card and the control.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * expect(await coveredControls(page, [".sc-notify"])).toEqual([]);
 * ```
 */
export async function coveredControls(page: Page, cards: string[]): Promise<string[]> {
  return page.evaluate((cardSelectors) => {
    const cardList = cardSelectors.flatMap((selector) => [...document.querySelectorAll(selector)].map((el) => ({ selector, el })));
    const controls = document.querySelectorAll(
      "button, input, select, textarea, summary, a[href], [role='button'], [role='tab'], [role='combobox'], [tabindex]:not([tabindex='-1'])",
    );
    const hits: string[] = [];
    for (const card of cardList) {
      const cardBox = card.el.getBoundingClientRect();
      for (const control of controls) {
        if (card.el.contains(control) || cardSelectors.some((s) => control.closest(s) !== null) || control.closest(".sc-notify-host") !== null) continue;
        const box = control.getBoundingClientRect();
        if (box.width === 0 || box.height === 0 || getComputedStyle(control).visibility === "hidden") continue;
        const left = Math.max(box.left, cardBox.left);
        const right = Math.min(box.right, cardBox.right);
        const top = Math.max(box.top, cardBox.top);
        const bottom = Math.min(box.bottom, cardBox.bottom);
        if (right - left <= 0.5 || bottom - top <= 0.5) continue;
        const shown = document.elementsFromPoint((left + right) / 2, (top + bottom) / 2).some((hit) => hit === control || control.contains(hit));
        if (!shown) continue;
        const name = control.getAttribute("aria-label") ?? control.getAttribute("data-testid") ?? control.textContent ?? control.tagName;
        hits.push(card.selector + " over " + name.trim().slice(0, 40));
      }
    }
    return hits;
  }, cards);
}
