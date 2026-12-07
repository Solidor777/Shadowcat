import { test, expect, login, openPanel } from "./fixtures";
import { pickDropdown } from "./dropdown-support";
import { profileOptions } from "./cover-support";
import type { Page } from "@playwright/test";

// The asset browser in its vertical layout on a short desktop screen: the search, Filters and folder
// rows stay pinned while the body scrolls, the panel slot itself never scrolls, the preview picture is
// capped at a third of the browser's height, and the favourite star stays off an audio tile's name.

test.use({ ...profileOptions("desktop-1366"), viewport: { width: 1366, height: 600 } });

/** A 1x1 PNG, uploaded as an in-memory buffer. */
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgAB" +
    "DQottAAAAABJRU5ErkJggg==",
  "base64",
);

/** The largest area two boxes may share and still count as not covering one another, in square CSS pixels. */
const COVER_LIMIT = 4;

/** A short mono 16-bit PCM WAV: 0.1 s of silence at 8 kHz.
 * @returns The file's bytes.
 * @example
 * ```ts
 * const wav = silentWav();
 * ```
 */
function silentWav(): Buffer {
  const samples = 800;
  const data = samples * 2;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(8000, 24);
  header.writeUInt32LE(16000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data, 40);
  return Buffer.concat([header, Buffer.alloc(data)]);
}

/** Creates a world, opens the asset browser in the vertical layout and uploads one image.
 * @param page - The page to drive.
 * @param account - The worker account that logs in.
 * @param world - The new world's name.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * declare const account: import("./fixtures").WorkerAccount;
 * await openVerticalBrowser(page, account, "Layout World");
 * ```
 */
async function openVerticalBrowser(page: Page, account: { username: string; password: string }, world: string): Promise<void> {
  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill(world);
  await page.getByRole("button", { name: "Create world" }).click();
  await openPanel(page, "asset-browser:panel");
  await expect(page.getByTestId("asset-browser")).toBeVisible();
  await page.getByTestId("filter-toggle").click();
  await pickDropdown(page.getByTestId("filter-layout"), "vertical");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("asset-browser")).toHaveClass(/vertical/);
  await page.getByTestId("asset-upload-input").setInputFiles({ name: "map.png", mimeType: "image/png", buffer: PNG_1X1 });
  await expect(page.getByTestId("asset-tile")).toHaveCount(1);
}

test("the search row stays visible while the preview pane is open and the body is scrolled", async ({ page, account }) => {
  await openVerticalBrowser(page, account, "Pinned Row World");
  await page.getByTestId("asset-tile").click();
  await expect(page.getByTestId("preview-pane")).toBeVisible();
  const body = page.getByTestId("asset-browser-body");
  await body.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const pinned = page.getByTestId("asset-browser-pinned");
  const box = await pinned.boundingBox();
  const viewport = page.viewportSize();
  expect(box, "the pinned region has a box").not.toBeNull();
  expect(viewport).not.toBeNull();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height);
  await expect(page.getByTestId("filter-query")).toBeInViewport();
  // No scroll fade masks the pinned region's top edge.
  expect(await pinned.evaluate((el) => el.closest("[data-fade-top]") === null)).toBe(true);
});

test("the panel slot does not scroll for the asset browser", async ({ page, account }) => {
  await openVerticalBrowser(page, account, "Slot World");
  await page.getByTestId("asset-tile").click();
  await expect(page.getByTestId("preview-pane")).toBeVisible();
  const slot = page.locator('[data-panel="asset-browser:panel"]');
  const metrics = await slot.evaluate((el) => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }));
  expect(metrics.scrollHeight, JSON.stringify(metrics)).toBeLessThanOrEqual(metrics.clientHeight + 1);
});

test("the preview picture is at most a third of the browser's height", async ({ page, account }) => {
  await openVerticalBrowser(page, account, "Picture Cap World");
  await page.getByTestId("asset-tile").click();
  const picture = page.getByTestId("preview-picture");
  await expect(picture).toBeVisible();
  const browser = await page.getByTestId("asset-browser").boundingBox();
  const shown = await picture.boundingBox();
  expect(browser && shown).toBeTruthy();
  expect(shown!.height).toBeLessThanOrEqual(browser!.height / 3 + 1);
});

test("the favourite star does not cover an audio tile's name", async ({ page, account }) => {
  await openVerticalBrowser(page, account, "Audio Star World");
  await page.getByTestId("asset-upload-input").setInputFiles({ name: "wind.wav", mimeType: "audio/wav", buffer: silentWav() });
  const audioTile = page.getByTestId("asset-tile").filter({ has: page.getByTestId("asset-tile-audio") });
  await expect(audioTile).toHaveCount(1, { timeout: 30_000 });
  const cell = audioTile.locator("xpath=..");
  const star = await cell.getByTestId("asset-favorite").boundingBox();
  const name = await audioTile.locator(".audio-name").boundingBox();
  expect(star && name).toBeTruthy();
  const width = Math.min(star!.x + star!.width, name!.x + name!.width) - Math.max(star!.x, name!.x);
  const height = Math.min(star!.y + star!.height, name!.y + name!.height) - Math.max(star!.y, name!.y);
  const shared = width > 0 && height > 0 ? width * height : 0;
  expect(shared).toBeLessThan(COVER_LIMIT);
});
