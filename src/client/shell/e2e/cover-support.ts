import { expect } from "./fixtures";
import type { Page } from "@playwright/test";
import { walkProfile, type WalkProfileId, type WalkViewport } from "../e2e-support/ux-walk/profiles";

/** The device profiles a floating card is measured on: a wide desktop, a portrait tablet whose panels
 * dock along the bottom, and a landscape tablet with a coarse pointer. */
export const COVER_PROFILES: readonly WalkProfileId[] = ["desktop-1920", "ipad-portrait", "android-tablet"];

/** The device profiles a card's corner placement is measured on: the two desktop widths and the three tablet shapes. */
export const PLACEMENT_PROFILES: readonly WalkProfileId[] = ["desktop-1920", "desktop-1366", "ipad-portrait", "ipad-landscape", "android-tablet"];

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
 * import { test } from "@playwright/test";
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

/** Starts a world backup whose answer is held, so its progress notice stays on screen, and runs `body`. The
 * backup is released when `body` ends.
 * @param page - A GM's page, inside a world with the settings panel open on the Backups category.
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
  await page.route("**/api/worlds/*/backups", async (route) => {
    if (route.request().method() === "POST") await held;
    await route.continue();
  });
  try {
    await page.locator('[data-section="world"]').getByRole("button", { name: "Back up", exact: true }).click({ timeout: 10_000 });
    await expect(page.locator(".sc-notify")).toBeVisible({ timeout: 10_000 });
    await body();
  } finally {
    release();
  }
}

/** A box in CSS pixels. */
export interface TourBox {
  /** The left edge. */
  left: number;
  /** The top edge. */
  top: number;
  /** The width. */
  width: number;
  /** The height. */
  height: number;
}

/** One tour step's measured geometry: the target's box, the card's box and how much of the target the card covers. */
export interface TourStepCover {
  /** The step card's box in CSS pixels. */
  card: TourBox;
  /** The visible part of the target's box in CSS pixels (the spotlight's box less its padding, clipped by the viewport and by clipping ancestors), or `null` for a step with no target on screen. */
  target: TourBox | null;
  /** The area in square CSS pixels where the card meets the target; 0 when they do not meet or there is no target. */
  area: number;
}

/** Measures the running tour's current step: the card against its own target. The target's box is the
 * spotlight's box less the overlay's 4 px padding; the overlap is the intersected area, not the share of the viewport.
 * @param page - The page showing a running tour.
 * @returns The step's card box, target box and intersected area.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * expect((await tourStepCover(page)).area).toBe(0);
 * ```
 */
export async function tourStepCover(page: Page): Promise<TourStepCover> {
  // The card and the spotlight glide to each step; measure once the card has held still for two samples.
  let last = "";
  for (let i = 0; i < 40; i += 1) {
    const now = await page.getByTestId("tour-card").evaluate((el) => JSON.stringify(el.getBoundingClientRect()));
    if (now === last) break;
    last = now;
    await page.waitForTimeout(100);
  }
  return page.evaluate(() => {
    const SPOTLIGHT_PAD = 4;
    const box = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    };
    const card = box(document.querySelector("[data-testid='tour-card']")!);
    const spot = document.querySelector("[data-testid='tour-spotlight']");
    if (spot === null) return { card, target: null, area: 0 };
    const s = box(spot);
    const full = { left: s.left + SPOTLIGHT_PAD, top: s.top + SPOTLIGHT_PAD, width: s.width - SPOTLIGHT_PAD * 2, height: s.height - SPOTLIGHT_PAD * 2 };
    // The part of the target a user can see: the box clipped by the viewport and by every ancestor that clips its overflow
    // (a scrolling panel's root box can be thousands of pixels tall).
    let left = Math.max(full.left, 0);
    let top = Math.max(full.top, 0);
    let right = Math.min(full.left + full.width, window.innerWidth);
    let bottom = Math.min(full.top + full.height, window.innerHeight);
    const anchor = [...document.querySelectorAll("[data-tour]")].find((el) => {
      const b = box(el);
      return Math.abs(b.left - full.left) < 1 && Math.abs(b.top - full.top) < 1 && Math.abs(b.width - full.width) < 1 && Math.abs(b.height - full.height) < 1;
    });
    for (let el = anchor?.parentElement ?? null; el !== null; el = el.parentElement) {
      const style = getComputedStyle(el);
      if (style.overflowX === "visible" && style.overflowY === "visible") continue;
      const b = el.getBoundingClientRect();
      left = Math.max(left, b.left);
      top = Math.max(top, b.top);
      right = Math.min(right, b.right);
      bottom = Math.min(bottom, b.bottom);
    }
    const target = { left, top, width: Math.max(right - left, 0), height: Math.max(bottom - top, 0) };
    const w = Math.min(card.left + card.width, right) - Math.max(card.left, left);
    const h = Math.min(card.top + card.height, bottom) - Math.max(card.top, top);
    return { card, target, area: w > 0 && h > 0 ? w * h : 0 };
  });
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
