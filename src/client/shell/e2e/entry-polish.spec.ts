import { test, expect, login } from "./fixtures";
import type { Page } from "@playwright/test";
import { profileOptions } from "./cover-support";

/** The height in CSS pixels an on-screen keyboard takes from the page in the keyboard check. */
const KEYBOARD_HEIGHT = 300;

/**
 * Reads a CSS colour as sRGB channels by painting it on a one-pixel canvas, so any colour syntax
 * the browser computes (rgb, color-mix, oklch) comes back the same way.
 * @param page The page whose browser resolves the colour.
 * @param selector The element whose computed property is read.
 * @param property The computed property, such as `color`, `background-color` or `border-top-color`.
 * @returns The red, green and blue channels, 0 to 255.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * const [r, g, b] = await channels(page, ".chevron", "color");
 * ```
 */
async function channels(page: Page, selector: string, property: string): Promise<[number, number, number]> {
  return page.evaluate(
    ([sel, prop]) => {
      const el = document.querySelector(sel)!;
      const css = getComputedStyle(el).getPropertyValue(prop);
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      return [r, g, b] as [number, number, number];
    },
    [selector, property],
  );
}

/**
 * The WCAG 2.x contrast ratio between two sRGB colours.
 * @param a The first colour's channels, 0 to 255.
 * @param b The second colour's channels, 0 to 255.
 * @returns The ratio, 1 to 21.
 * @example
 * ```ts
 * contrast([0, 0, 0], [255, 255, 255]); // 21
 * ```
 */
function contrast(a: [number, number, number], b: [number, number, number]): number {
  const luminance = (c: [number, number, number]): number => {
    const [r, g, bl] = c.map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("the login password input is as wide as the username input", async ({ page }) => {
  await page.goto("/");
  const username = page.getByLabel("Username");
  await expect(username).toBeVisible({ timeout: 30_000 });
  const userBox = await username.boundingBox();
  const passBox = await page.getByLabel("Password", { exact: true }).boundingBox();
  expect(Math.abs(userBox!.width - passBox!.width)).toBeLessThanOrEqual(1);
});

for (const profile of ["ipad-landscape", "android-tablet"] as const) {
  test.describe(`on the ${profile} profile`, () => {
    test.use(profileOptions(profile));

    test("the sign-in button stays visible above the on-screen keyboard", async ({ page }) => {
      await page.goto("/");
      await expect(page.getByLabel("Username")).toBeVisible({ timeout: 30_000 });
      const size = page.viewportSize()!;
      await page.setViewportSize({ width: size.width, height: size.height - KEYBOARD_HEIGHT });
      await page.getByLabel("Password", { exact: true }).focus();
      await expect(page.getByRole("button", { name: "Sign in" })).toBeInViewport({ timeout: 10_000 });
    });
  });
}

test.describe("with a world listed", () => {
  test.beforeEach(async ({ page, account }) => {
    await login(page, account.username, account.password);
    await page.getByLabel("Name", { exact: true }).fill(`Entry Polish ${Date.now().toString(36)}`);
    await page.getByRole("button", { name: "Create world" }).click();
    await expect(page.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
    // A reload re-enters the last world; the worlds route lists the worlds.
    await page.evaluate(() => {
      location.hash = "#/worlds";
    });
    await expect(page.locator("li .row .enter").first()).toBeVisible({ timeout: 30_000 });
  });

  test("the world button's chevron contrast against its fill is at least 4.5:1", async ({ page }) => {
    const chevron = await channels(page, "li .row .enter .chevron", "color");
    const fill = await channels(page, "li .row .enter", "background-color");
    expect(contrast(chevron, fill)).toBeGreaterThanOrEqual(4.5);
  });

  test("each world row's menu button has an outline at least 3:1 against the world card's fill", async ({ page }) => {
    const trigger = page.getByRole("button", { name: "Actions" }).first();
    await expect(trigger).toBeVisible({ timeout: 10_000 });
    expect(await trigger.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe("1px");
    const outline = await channels(page, "li .row [aria-label='Actions']", "border-top-color");
    const cardFill = await channels(page, "main.entry", "background-color");
    expect(contrast(outline, cardFill)).toBeGreaterThanOrEqual(3);
  });
});
