import { test, expect, login, openSettingsCategory, type WorkerAccount } from "./fixtures";
import { pickDropdown } from "./dropdown-support";
import { PLACEMENT_PROFILES, profileOptions } from "./cover-support";
import type { Locator, Page } from "@playwright/test";

// The Settings window: a pinned section search over a separately scrolling section list beside a pinned
// settings search over separately scrolling settings, a slot that does not scroll, a section button in a
// narrow window, and Export, Import and Reset that round-trip the theme.

/** The profiles the layout is measured on: the widest desktop and the landscape tablet. */
const LAYOUT_PROFILES = PLACEMENT_PROFILES.filter((id) => id === "desktop-1920" || id === "ipad-landscape");

/** The `--surface-base` value under the default dark theme. */
const DARK_SURFACE = "#1f1f2c";

/** The `--surface-base` value under the light theme. */
const LIGHT_SURFACE = "#e4e6f0";

/** The window width in CSS pixels below which the layout shows the section button. */
const NARROW_BELOW = 640;

/**
 * Signs in as the worker account, creates a world with the given name and waits for the stage to render.
 * @param page - The page to drive.
 * @param name - The new world's name.
 * @param account - The worker account that logs in.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * declare const account: import("./fixtures").WorkerAccount;
 * await enterFreshWorld(page, "Settings World", account);
 * ```
 */
async function enterFreshWorld(page: Page, name: string, account: WorkerAccount): Promise<void> {
  await login(page, account.username, account.password);
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(page.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
}

/** The Settings panel's slot. The World settings panel renders the same layout, so layout test ids resolve twice on the page.
 * @param page - The page to drive.
 * @returns The locator for the Settings panel slot.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * const search = settingsPanel(page).getByTestId("settings-search");
 * ```
 */
function settingsPanel(page: Page): Locator {
  return page.locator('[data-panel="settings:panel"]');
}

/**
 * Opens the Settings window from the top bar and waits for its layout.
 * @param page - The page to drive, inside a world.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * await openSettings(page);
 * ```
 */
async function openSettings(page: Page): Promise<void> {
  await page.getByTestId("topbar-settings").click({ timeout: 10_000 });
  await expect(settingsPanel(page).getByTestId("settings-layout")).toBeVisible();
}

/** Drags the dock's sash left until the Settings panel is wide enough for the section list beside the settings.
 * @param page - The page to drive, with the Settings panel open in the right dock.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * await widenSettings(page);
 * ```
 */
async function widenSettings(page: Page): Promise<void> {
  const sash = page.locator(".dv-split-view-container.dv-horizontal > .dv-sash-container > .dv-sash").last();
  const box = await sash.boundingBox();
  if (!box) throw new Error("the dock has no sash");
  const y = box.y + box.height / 4;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x - 160, y, { steps: 10 });
  await page.mouse.up();
  await expect(settingsPanel(page).getByTestId("settings-section-list")).toBeVisible();
}

/**
 * Reads the active theme's base surface colour, which theme application writes inline on the root element.
 * @param page - The page to read.
 * @returns The inline `--surface-base` value.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * const colour = await surfaceBase(page);
 * ```
 */
function surfaceBase(page: Page): Promise<string> {
  return page.evaluate(() => document.documentElement.style.getPropertyValue("--surface-base"));
}

for (const profile of LAYOUT_PROFILES) {
  test.describe("on the " + profile + " profile", () => {
    test.use(profileOptions(profile));

    test("the settings search stays at the top while the settings scroll", async ({ page, account }) => {
      await enterFreshWorld(page, "Settings Pinned " + profile + " " + Date.now().toString(36), account);
      await openSettings(page);
      const content = settingsPanel(page).getByTestId("settings-content");
      const search = settingsPanel(page).getByTestId("settings-search");
      const overflow = await content.evaluate((el) => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }));
      expect(overflow.scrollHeight, "the All page is taller than its scroller").toBeGreaterThan(overflow.clientHeight);
      const before = (await search.boundingBox())!;
      await content.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      const after = (await search.boundingBox())!;
      expect(after.y).toBeCloseTo(before.y, 0);
    });

    // The right dock holds at most half the window, so only a window wide enough lets it reach the
    // wide layout (section list beside the settings); a narrower dock shows the section button.
    if (profile === "desktop-1920") {
      test("the section list scrolls on its own", async ({ page, account }) => {
        await enterFreshWorld(page, "Settings List " + profile + " " + Date.now().toString(36), account);
        const viewport = page.viewportSize()!;
        await page.setViewportSize({ width: viewport.width, height: 480 });
        await openSettings(page);
        await widenSettings(page);
        const list = settingsPanel(page).getByTestId("settings-section-list");
        const content = settingsPanel(page).getByTestId("settings-content");
        const sectionSearch = settingsPanel(page).getByTestId("settings-section-search");
        const overflow = await list.evaluate((el) => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }));
        expect(overflow.scrollHeight, "the section list is taller than its scroller").toBeGreaterThan(overflow.clientHeight);
        const searchBefore = (await sectionSearch.boundingBox())!;
        await list.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
        expect(await content.evaluate((el) => el.scrollTop)).toBe(0);
        expect((await sectionSearch.boundingBox())!.y).toBeCloseTo(searchBefore.y, 0);
        await list.evaluate((el) => {
          el.scrollTop = 0;
        });
        await content.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
        expect(await list.evaluate((el) => el.scrollTop)).toBe(0);
      });
    }

    test("the Settings panel's own slot does not scroll", async ({ page, account }) => {
      await enterFreshWorld(page, "Settings Slot " + profile + " " + Date.now().toString(36), account);
      await openSettings(page);
      const slot = settingsPanel(page);
      const metrics = await slot.evaluate((el) => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }));
      expect(metrics.scrollHeight, JSON.stringify(metrics)).toBeLessThanOrEqual(metrics.clientHeight + 1);
    });

    // The right dock holds at most half the window, so only a window wide enough lets it reach the
    // wide layout (section list beside the settings); a narrower dock shows the section button.
    if (profile === "desktop-1920") {
      test("an exported file imports back after a reset of its section", async ({ page, account }) => {
        await enterFreshWorld(page, "Settings Round Trip " + profile + " " + Date.now().toString(36), account);
        await openSettings(page);
        await widenSettings(page);
        await settingsPanel(page).locator("[data-category='appearance']").click();
        await expect.poll(() => surfaceBase(page)).toBe(DARK_SURFACE);
        await pickDropdown(settingsPanel(page).getByLabel("Theme"), { label: "Slate (light)" });
        await expect.poll(() => surfaceBase(page)).toBe(LIGHT_SURFACE);

        const download = page.waitForEvent("download");
        await settingsPanel(page).getByTestId("settings-export").click();
        const exported = await download;
        expect(exported.suggestedFilename()).toBe("shadowcat-user-settings.json");
        const exportedPath = await exported.path();

        await settingsPanel(page).getByTestId("settings-reset-section").click();
        await page.getByTestId("confirm-dialog-confirm").click();
        await expect.poll(() => surfaceBase(page)).toBe(DARK_SURFACE);

        await settingsPanel(page).getByTestId("settings-import-input").setInputFiles(exportedPath);
        await page.getByTestId("confirm-dialog-confirm").click();
        await expect(page.getByTestId("settings-transfer-summary")).toBeVisible();
        await expect.poll(() => surfaceBase(page)).toBe(LIGHT_SURFACE);

        // Done reloads the page after a user import; the imported theme has persisted by then.
        await page.getByTestId("settings-summary-close").click();
        await expect(page.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
        await expect.poll(() => surfaceBase(page)).toBe(LIGHT_SURFACE);

        // The theme is saved on the worker's shared account, so the default is put back for the specs that follow.
        await openSettingsCategory(page, "settings:panel", "appearance");
        const persisted = page.waitForResponse((r) => {
          if (!/\/api\/me\/ui-state$/.test(r.url()) || r.request().method() !== "PUT" || !r.ok()) return false;
          const body = r.request().postDataJSON() as { global?: { theme?: { active?: string } } } | null;
          return body?.global?.theme?.active === "slate-dark";
        });
        await pickDropdown(settingsPanel(page).getByLabel("Theme"), { label: "Slate (dark)" });
        await expect.poll(() => surfaceBase(page)).toBe(DARK_SURFACE);
        await persisted;
      });
    }

    test("an import file for another scope is refused", async ({ page, account }) => {
      await enterFreshWorld(page, "Settings Scope " + profile + " " + Date.now().toString(36), account);
      await openSettings(page);
      const worldFile = { format: "shadowcat-settings", formatVersion: 1, scope: "world", core: {}, modules: {} };
      await settingsPanel(page).getByTestId("settings-import-input").setInputFiles({
        name: "shadowcat-world-settings.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(worldFile)),
      });
      await expect(page.locator(".sc-notify").filter({ hasText: "This file cannot be imported here" })).toBeVisible();
      await expect(page.getByTestId("settings-transfer-summary")).toHaveCount(0);
      await expect(page.getByTestId("confirm-dialog")).toHaveCount(0);
    });

    test("a narrow Settings panel shows the section button", async ({ page, account }) => {
      await enterFreshWorld(page, "Settings Narrow " + profile + " " + Date.now().toString(36), account);
      await openSettings(page);
      const slot = settingsPanel(page);
      await slot.evaluate((el, width) => {
        el.style.width = width + "px";
        el.style.maxWidth = width + "px";
      }, NARROW_BELOW - 40);
      await expect(settingsPanel(page).getByTestId("settings-section-button")).toBeVisible();
      await expect(settingsPanel(page).getByTestId("settings-section-list")).toHaveCount(0);
      await settingsPanel(page).getByTestId("settings-section-button").click();
      await expect(page.getByTestId("settings-section-popover")).toBeVisible();
    });
  });
}
