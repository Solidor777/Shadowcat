import { test, expect, openPanel, login } from "./fixtures";
import { pickDropdown } from "./dropdown-support";
import type { Page, Locator } from "@playwright/test";
import { activateTool, clickScene, dragScene, stageCanvas } from "./stage-gestures";

// Token delete e2e: with one token selected, the inspector's token section ends with a
// "Delete token" button for a GM `ctx.canDelete` allows. The button opens a confirm dialog; confirming
// sends a full pre-image delete op, the stage's token count drops to zero and the token section goes
// away with the selection. A right click on the token on the scene offers the same
// delete, and one undo brings the token back. A further test deletes the token a region follows and finds the region in the
// region tool's dormant list, where it can be removed. Observation goes through the stage host's
// `data-token-count` and the dormant list's own test ids, never WebGL pixels.

// A 1×1 PNG used as token art (same fixture the stage/senses suites use).
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

/** Where the token is placed and re-selected. */
const TOKEN_AT = { x: 210, y: 310 };
/** The following region's drag corners; it stays clear of the token so a click on the token
 * selects the token, not the region. */
const REGION_FROM = { x: 500, y: 100 };
const REGION_TO = { x: 800, y: 600 };
/** A point inside the region where no token stands. */
const REGION_INSIDE = { x: 650, y: 350 };

test.use({ viewport: { width: 1600, height: 1000 } });

/**
 * The stage host element of `page`.
 * @param page The page showing the stage.
 * @returns The stage host locator.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * stageHost(page);
 * ```
 */
function stageHost(page: Page): Locator {
  return page.locator(".stage-host");
}

/**
 * Toggle a launcher panel open or closed.
 * @param page The GM page.
 * @param id The launcher item id, such as `actors:panel`.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * await togglePanel(page, "actors:panel");
 * ```
 */
async function togglePanel(page: Page, id: string): Promise<void> {
  await page.getByTestId("launcher-trigger").click();
  await page.getByTestId(`launcher-item-${id}`).click();
}

/**
 * Create a world as the GM, switch grid snapping off, upload the token art, create a linked actor
 * named `Fallen` and place one token of it at `TOKEN_AT`. The actors panel is left open.
 * @param page The GM page.
 * @param account The test account's credentials.
 * @param account.username The login name.
 * @param account.password The login password.
 * @returns The actors panel locator.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * const actors = await placeToken(page, { username: "gm", password: "pw" });
 * ```
 */
async function placeToken(page: Page, account: { username: string; password: string }): Promise<Locator> {
  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill(`Delete World ${Date.now().toString(36)}`);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(stageHost(page)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

  const snap = page.getByTestId("snap-toggle");
  await snap.click();
  await expect(snap).toHaveAttribute("aria-pressed", "false");

  await togglePanel(page, "asset-browser:panel");
  await page.getByTestId("asset-upload-input").setInputFiles({ name: "tok.png", mimeType: "image/png", buffer: PNG_1X1 });
  await expect(page.getByTestId("asset-tile")).toHaveCount(1);
  await togglePanel(page, "asset-browser:panel");

  await togglePanel(page, "actors:panel");
  const actors = page.locator(".actors");
  await actors.getByLabel("Name", { exact: true }).fill("Fallen");
  await actors.getByLabel("New independent copy on each placement").uncheck();
  await actors.getByTestId("visual-pick").click();
  const dialog = page.getByTestId("asset-pick-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("asset-tile").first().click();
  await dialog.getByTestId("pick-confirm").click();
  await expect(dialog).not.toBeVisible();
  await actors.getByRole("button", { name: "Create actor" }).click();

  await actors.getByRole("button", { name: "Select Fallen" }).click();
  await page.getByTestId("tool-place").click();
  await clickScene(page, TOKEN_AT);
  await expect(stageHost(page)).toHaveAttribute("data-token-count", "1", { timeout: 15_000 });
  return actors;
}

test("a GM deletes the selected token from the inspector after confirming", async ({ page, account }) => {
  await placeToken(page, account);

  await activateTool(page, "select");
  await clickScene(page, TOKEN_AT);
  await openPanel(page, "scene-tools:inspector");
  const section = page.getByTestId("token-inspector-section");
  await expect(section).toBeVisible();

  // Cancelling keeps the token.
  await section.getByTestId("token-delete").click();
  await page.getByTestId("confirm-dialog-cancel").click();
  await expect(stageHost(page)).toHaveAttribute("data-token-count", "1");

  await section.getByTestId("token-delete").click();
  await page.getByTestId("confirm-dialog-confirm").click();

  await expect(stageHost(page)).toHaveAttribute("data-token-count", "0", { timeout: 15_000 });
  await expect(page.getByTestId("token-inspector-section")).toHaveCount(0);
});

test("a right click on a token on the scene deletes it, and one undo brings it back", async ({ page, account }) => {
  await placeToken(page, account);
  await activateTool(page, "select");

  await stageCanvas(page).click({ button: "right", position: TOKEN_AT });
  await page.getByTestId("context-menu-item-delete").click();
  await page.getByTestId("confirm-dialog-confirm").click();
  await expect(stageHost(page)).toHaveAttribute("data-token-count", "0", { timeout: 15_000 });

  await page.getByTestId("topbar-undo").click();
  await expect(stageHost(page)).toHaveAttribute("data-token-count", "1", { timeout: 15_000 });
});

test("deleting the token a region follows lists the region as dormant, and the list deletes it", async ({ page, account }) => {
  await placeToken(page, account);

  // A region drawn with the region tool, then attached to the token with the follow picker.
  await page.getByTestId("tool-region").click();
  await dragScene(page, REGION_FROM, REGION_TO, 4);
  await openPanel(page, "scene-tools:inspector");
  await activateTool(page, "select");
  await clickScene(page, REGION_INSIDE);
  await expect(page.getByTestId("region-editor")).toBeVisible();
  await pickDropdown(page.getByTestId("region-follow-token"), { label: "Fallen" });
  await expect(page.getByTestId("region-follow-rotation")).toBeVisible();

  // With its carrier present the region is not dormant.
  await page.getByTestId("tool-region").click();
  await expect(page.getByTestId("region-dormant-list")).toHaveCount(0);

  // Delete the carrier from the inspector's token section.
  await activateTool(page, "select");
  await clickScene(page, TOKEN_AT);
  await page.getByTestId("token-inspector-section").getByTestId("token-delete").click();
  await page.getByTestId("confirm-dialog-confirm").click();
  await expect(stageHost(page)).toHaveAttribute("data-token-count", "0", { timeout: 15_000 });

  // The region now has no carrier; the region tool lists it.
  await page.getByTestId("tool-region").click();
  const list = page.getByTestId("region-dormant-list");
  await expect(list).toBeVisible({ timeout: 15_000 });
  await expect(list.getByTestId("region-dormant-row")).toHaveCount(1);

  // Follow is disabled with no token selected; Delete removes the region.
  await expect(list.getByTestId("region-dormant-reanchor")).toBeDisabled();
  await list.getByTestId("region-dormant-delete").click();
  await page.getByTestId("confirm-dialog-confirm").click();
  await expect(page.getByTestId("region-dormant-list")).toHaveCount(0);
});
