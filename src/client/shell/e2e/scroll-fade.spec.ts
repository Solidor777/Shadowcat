import { test, expect, login, type WorkerAccount } from "./fixtures";
import type { Locator, Page } from "@playwright/test";
import { profileOptions } from "./cover-support";
import { activateTool, clickScene, sceneCenter } from "./stage-gestures";

// A 1x1 PNG used as token art.
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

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
  await page.getByLabel("Name", { exact: true }).fill(name);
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

  test("the combat tracker body fades its bottom edge when the open event form reaches below the fold", async ({ page, account }) => {
    await enterFreshWorld(page, "Combat Fade World", account);
    await page.getByTestId("launcher-trigger").click();
    await page.getByTestId("launcher-item-combat-tracker:panel").click();
    await page.getByTestId("combat-tracker:create").click();
    await page.getByRole("button", { name: "Add event" }).click();
    const addEvent = page.getByTestId("combat-tracker:add-event");
    await expect(addEvent).toBeAttached();
    const body = page.locator(".body").filter({ has: addEvent });
    await expect(body).toHaveAttribute("data-fade-bottom", "true");
    await body.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    const viewport = page.viewportSize();
    const box = await addEvent.boundingBox();
    const bodyBox = await body.boundingBox();
    if (!viewport || !box || !bodyBox) throw new Error("the viewport, button or body has no box");
    expect(box.y + box.height, "the button's bottom edge is inside the viewport").toBeLessThanOrEqual(viewport.height);
    expect(box.y + box.height, "the button's bottom edge is inside the scrolling body").toBeLessThanOrEqual(bodyBox.y + bodyBox.height + 1);
    expect(bodyBox.x + bodyBox.width, "the body's right edge is inside the viewport").toBeLessThanOrEqual(viewport.width);
    const tracker = page.locator(".combat-tracker");
    expect(await tracker.evaluate((el) => el.scrollWidth - el.clientWidth), "nothing in the tracker is cut at its right edge").toBeLessThanOrEqual(0);
    const bar = await tracker.locator(".bar").boundingBox();
    const slotBox = await page.locator(".panel-slot").filter({ has: tracker }).boundingBox();
    if (!bar || !slotBox) throw new Error("the bottom bar or panel slot has no box");
    expect(bar.y + bar.height, "the bottom bar is inside the panel slot, not pushed below it").toBeLessThanOrEqual(slotBox.y + slotBox.height);
  });

  test("a started combat's tracker and bottom bar have no horizontal overflow in the tablet dock", async ({ page, account }) => {
    await enterFreshWorld(page, "Started Combat World", account);
    await page.getByTestId("launcher-trigger").click();
    await page.getByTestId("launcher-item-combat-tracker:panel").click();
    await page.getByTestId("combat-tracker:create").click();
    await page.getByRole("button", { name: "Add event" }).click();
    await page.getByLabel("Event name", { exact: true }).fill("Mock Trap Trigger");
    await page.getByTestId("combat-tracker:add-event").click();
    await page.getByTestId("combat-tracker:start").click();
    const end = page.getByTestId("combat-tracker:end");
    await expect(end).toBeVisible();
    const tracker = page.locator(".combat-tracker");
    const bar = tracker.getByTestId("combat-tracker:bottom-bar");
    expect(await tracker.evaluate((el) => el.scrollWidth - el.clientWidth), "nothing in the started tracker is cut at its right edge").toBeLessThanOrEqual(0);
    expect(await bar.evaluate((el) => el.scrollWidth - el.clientWidth), "the started bottom bar does not overflow its own width").toBeLessThanOrEqual(0);
    const dock = await page.locator(".panel-slot").filter({ has: tracker }).boundingBox();
    const barBox = await bar.boundingBox();
    if (!dock || !barBox) throw new Error("the panel slot or the bottom bar has no box");
    expect(barBox.x + barBox.width, "the bottom bar's right edge is inside the panel slot").toBeLessThanOrEqual(dock.x + dock.width + 1);
  });
});

test.describe("a started combat of tall rows on an Android tablet", () => {
  test.use(profileOptions("android-tablet"));

  test("the default dock keeps the tracker out of the column layout, with its header and bottom bar inside the tracker box", async ({ page, account }) => {
    await enterFreshWorld(page, "Tall Rows World", account);
    await page.getByTestId("launcher-trigger").click();
    await page.getByTestId("launcher-item-asset-browser:panel").click();
    await page.getByTestId("asset-upload-input").setInputFiles({ name: "tok.png", mimeType: "image/png", buffer: PNG_1X1 });
    await expect(page.getByTestId("asset-tile")).toHaveCount(1);
    await page.getByTestId("tool-place").click();
    const pick = page.getByTestId("picker-asset").first();
    await expect(pick).toBeVisible({ timeout: 10_000 });
    await pick.click();
    const center = await sceneCenter(page);
    const points = [center, { x: center.x + 80, y: center.y }];
    for (const point of points) await clickScene(page, point);
    await expect(page.locator(".stage-host")).toHaveAttribute("data-token-count", "2", { timeout: 15_000 });
    await activateTool(page, "select");
    await clickScene(page, points[0]);
    await page.keyboard.down("Shift");
    await clickScene(page, points[1]);
    await page.keyboard.up("Shift");
    await page.getByTestId("launcher-trigger").click();
    await page.getByTestId("launcher-item-combat-tracker:panel").click();
    await page.getByTestId("combat-tracker:create").click();
    await expect(page.getByTestId("combat-tracker:add-selected")).toBeEnabled({ timeout: 15_000 });
    await page.getByTestId("combat-tracker:add-selected").click();
    await page.getByTestId("combat-tracker:start").click();
    const tracker = page.locator(".combat-tracker");
    await expect(page.getByTestId("combat-tracker:end")).toBeVisible({ timeout: 15_000 });
    await expect(tracker.locator(".row")).toHaveCount(2);
    await expect(tracker).not.toHaveClass(/column/);
    const boxes = await tracker.evaluate((el) => {
      const box = (node: Element) => node.getBoundingClientRect();
      const root = box(el);
      const header = box(el.querySelector("header") as Element);
      const bar = box(el.querySelector(".bar") as Element);
      return { rowHeight: box(el.querySelector(".row") as Element).height, root, header, bar };
    });
    expect(boxes.header.top, "the header starts inside the tracker box").toBeGreaterThanOrEqual(boxes.root.top - 1);
    expect(boxes.header.bottom, "the header ends inside the tracker box").toBeLessThanOrEqual(boxes.root.bottom + 1);
    expect(boxes.bar.top, "the bottom bar starts inside the tracker box").toBeGreaterThanOrEqual(boxes.root.top - 1);
    expect(boxes.bar.bottom, "the bottom bar ends inside the tracker box").toBeLessThanOrEqual(boxes.root.bottom + 1);
    expect(boxes.rowHeight, 'the rows are the tall touch rows').toBeGreaterThanOrEqual(140);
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

test.describe("a scrolling text box on a wide desktop", () => {
  test.use(profileOptions("desktop-1920"));

  test("the chat composer keeps its border solid while its overflowing text fades", async ({ page, account }) => {
    await enterFreshWorld(page, "Text Box World", account);
    const area = page.locator("#chat-composer-input");
    await expect(area).toBeVisible();
    await area.fill(Array.from({ length: 30 }, (_, i) => "mock line " + i).join("\n"));
    // fill leaves the caret at the end, so the box is scrolled to the bottom and the top edge has more text.
    await expect(area).toHaveAttribute("data-fade-top", "true");
    expect(await area.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    expect(await area.evaluate((el) => getComputedStyle(el).maskImage), "the text fades").toContain("linear-gradient");
    const frame = area.locator("xpath=..");
    const frameStyle = await frame.evaluate((el) => {
      const style = getComputedStyle(el);
      return { mask: style.maskImage, border: style.borderTopWidth, color: style.borderTopColor, fill: style.backgroundColor };
    });
    expect(frameStyle.mask, "the frame is not masked").toBe("none");
    expect(frameStyle.border, "the frame draws the border").toBe("1px");
    expect(frameStyle.color, "the border is opaque").not.toMatch(/rgba\(.*, 0\)|transparent/);
    expect(await fadeEdgeCount(frame), "the frame carries no fade edge").toBe(0);
    expect(await area.evaluate((el) => getComputedStyle(el).borderTopWidth), "the textarea draws no border of its own").toBe("0px");
    await area.focus();
    expect(await frame.evaluate((el) => getComputedStyle(el).outlineStyle), "the focus ring is on the frame").toBe("solid");
  });
});
