import { test, expect, login, openPanel } from "./fixtures";
import { pickDropdown } from "./dropdown-support";

// A 1×1 PNG, uploaded as an in-memory buffer.
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

test("upload an image, see the thumbnail, replace it, then delete it", async ({
  page,
  account,
}) => {
  await login(page, account.username, account.password);

  await expect(page.getByText("Your worlds")).toBeVisible();
  await page.getByLabel("New world name").fill("Asset World");
  await page.getByRole("button", { name: "Create world" }).click();

  // In-world: the browser panel starts launcher-closed; open it from the
  // topbar launcher.
  await page.getByTestId("launcher-trigger").click();
  await page.getByTestId("launcher-item-asset-browser:panel").click();
  await expect(page.getByTestId("asset-browser")).toBeVisible();

  // Upload.
  await page
    .getByTestId("asset-upload-input")
    .setInputFiles({ name: "map.png", mimeType: "image/png", buffer: PNG_1X1 });
  const tile = page.getByTestId("asset-tile");
  await expect(tile).toHaveCount(1);

  // Replace via the preview pane (the tile persists; same UUID, new bytes).
  await tile.click();
  await page.getByTestId("preview-replace").setInputFiles({
    name: "map2.png",
    mimeType: "image/png",
    buffer: PNG_1X1,
  });
  await expect(page.getByTestId("asset-tile")).toHaveCount(1);

  // Delete via the preview pane, with its confirm step.
  await page.getByTestId("asset-tile").click();
  await page.getByTestId("preview-delete").click();
  await page.getByTestId("preview-delete-confirm").click();
  await expect(page.getByTestId("asset-tile")).toHaveCount(0);
});

test("the upload result row sits above the grid, beside the upload control", async ({ page, account }) => {
  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill("Upload Row World");
  await page.getByRole("button", { name: "Create world" }).click();
  await openPanel(page, "asset-browser:panel");
  await page
    .getByTestId("asset-upload-input")
    .setInputFiles({ name: "row.png", mimeType: "image/png", buffer: PNG_1X1 });
  const entry = page.getByTestId("upload-entry");
  await expect(entry).toHaveAttribute("data-status", "done");
  const tile = await page.getByTestId("asset-tile").boundingBox();
  const row = await entry.boundingBox();
  const control = await page.getByTestId("asset-upload-input").locator("xpath=ancestor::label").boundingBox();
  expect(row && tile && control).toBeTruthy();
  expect(row!.y).toBeLessThan(tile!.y);
  expect(row!.y - (control!.y + control!.height)).toBeLessThan(120);
});

test("a damaged or unknown file is refused, and the upload row says why", async ({ page, account }) => {
  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill("Refused World");
  await page.getByRole("button", { name: "Create world" }).click();
  await openPanel(page, "asset-browser:panel");
  await page.getByTestId("asset-upload-input").setInputFiles([
    { name: "cut.png", mimeType: "image/png", buffer: PNG_1X1.subarray(0, 40) },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("plain text") },
  ]);
  const entries = page.getByTestId("upload-entry");
  await expect(entries.filter({ hasText: "cut.png" })).toContainText("This image file is damaged");
  await expect(entries.filter({ hasText: "notes.txt" })).toContainText("This file type is not supported");
  // Both names stay readable beside their reasons in the narrow panel.
  await expect(page.getByText("cut.png", { exact: true })).toBeVisible();
  await expect(page.getByText("notes.txt", { exact: true })).toBeVisible();
  await expect(page.getByTestId("asset-tile")).toHaveCount(0);
});

test("a multi-chunk upload lands, takes a tag, and is found by the tag filter", async ({
  page,
  account,
}) => {
  await login(page, account.username, account.password);
  await expect(page.getByText("Your worlds")).toBeVisible();
  await page.getByLabel("New world name").fill("Chunk World");
  await page.getByRole("button", { name: "Create world" }).click();

  await page.getByTestId("launcher-trigger").click();
  await page.getByTestId("launcher-item-asset-browser:panel").click();
  await expect(page.getByTestId("asset-browser")).toBeVisible();

  // >1 chunk: 9 MiB against the fixed 8 MiB chunk size.
  const big = Buffer.alloc(9 * 1024 * 1024, " ");
  big.write("[", 0);
  big.write("]", big.length - 1);
  await page
    .getByTestId("asset-upload-input")
    .setInputFiles({ name: "big.json", mimeType: "application/json", buffer: big });
  // The queue shows progress, then the listing refreshes with the new tile.
  await expect(page.getByTestId("upload-queue")).toBeVisible();
  await expect(page.getByTestId("asset-tile")).toHaveCount(1, { timeout: 60_000 });

  // Tag it in the preview pane.
  await page.getByTestId("asset-tile").click();
  await page.getByTestId("preview-tag-input").fill("bulkmap");
  await page.getByTestId("preview-tag-input").press("Enter");
  await expect(page.getByTestId("preview-tag-remove-bulkmap")).toBeVisible();

  // Find it by the tag filter (a chip inside the Filters popover).
  await page.getByTestId("filter-toggle").click();
  await page.getByTestId("filter-tag-input").fill("bulkmap");
  await page.getByTestId("filter-tag-input").press("Enter");
  await expect(page.getByTestId("asset-tile")).toHaveCount(1);
  // A non-matching tag empties the grid — the filter is real, not a no-op.
  await page.getByTestId("filter-tag-remove-bulkmap").click();
  await page.getByTestId("filter-tag-input").fill("nomatch");
  await page.getByTestId("filter-tag-input").press("Enter");
  await expect(page.getByTestId("asset-browser-empty")).toBeVisible();
});

test("a folder moves under another via the accessible move control", async ({
  page,
  account,
}) => {
  await login(page, account.username, account.password);
  await expect(page.getByText("Your worlds")).toBeVisible();
  await page.getByLabel("New world name").fill("Folder World");
  await page.getByRole("button", { name: "Create world" }).click();

  await page.getByTestId("launcher-trigger").click();
  await page.getByTestId("launcher-item-asset-browser:panel").click();
  await expect(page.getByTestId("asset-browser")).toBeVisible();

  // The docked panel is narrow, so Auto draws the folder drop-down; the Move controls live on the
  // tree, which the Horizontal layout (chosen in the Filters popover) draws.
  await page.getByTestId("filter-toggle").click();
  await pickDropdown(page.getByTestId("filter-layout"), "horizontal");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("asset-browser-tree")).toBeVisible();

  // Two root folders, each named in the New folder prompt.
  for (const name of ["alpha", "beta"]) {
    await page.getByTestId("asset-new-folder").click();
    await page.getByTestId("prompt-dialog-input").fill(name);
    await page.getByTestId("prompt-dialog-input").press("Enter");
    await expect(page.getByTestId("asset-browser-tree").locator(".row", { hasText: name })).toHaveCount(1);
  }
  const betaRow = page.locator(".row", { hasText: "beta" });
  await expect(betaRow).toHaveCount(1);
  await expect(betaRow).toHaveAttribute("style", /padding-left: 0rem/);

  // Move beta under alpha via the Move-to picker (the Move document op,
  // end to end: intent -> server validity -> broadcast -> store -> tree).
  await betaRow.getByTitle("Move folder").click();
  await page.locator(".move-picker button", { hasText: "alpha" }).click();
  await expect(page.locator(".row", { hasText: "beta" })).toHaveAttribute(
    "style",
    /padding-left: 0.75rem/,
  );

  // Right-click opens the context menu; its Move item opens the same picker as the Move button.
  await page.locator(".row", { hasText: "beta" }).click({ button: "right" });
  await page.getByTestId("context-menu-item-move").click();
  await page.getByTestId("folder-move-target-root").click();
  await expect(page.locator(".row", { hasText: "beta" })).toHaveAttribute(
    "style",
    /padding-left: 0rem/,
  );
});

/** The tile count the listing is seeded with: more than a docked listing shows at once, and under the server's per-minute upload budget. */
const SEEDED_ASSETS = 30;

/** The viewport height of the listing test: short enough that the compact controls row, which leaves the listing most of the docked panel, still has more items than its window mounts. */
const SHORT_VIEWPORT_HEIGHT = 480;

test("a docked listing scrolls inside its own box and mounts only the items in view, in grid and list views", async ({
  page,
  account,
}) => {
  await page.setViewportSize({ width: 1280, height: SHORT_VIEWPORT_HEIGHT });
  await login(page, account.username, account.password);
  await expect(page.getByText("Your worlds")).toBeVisible();
  const listingWorld = `Scroll Listing World ${Date.now().toString(36)}`;
  await page.getByLabel("New world name").fill(listingWorld);
  await page.getByRole("button", { name: "Create world" }).click();
  await openPanel(page, "asset-browser:panel");
  await expect(page.getByTestId("asset-browser")).toBeVisible();

  // Seed through the upload route, one request per asset.
  const seeded = await page.evaluate(
    async ([worldName, count, png]) => {
      const worlds = (await (await fetch("/api/worlds")).json()) as { id: string; name: string }[];
      const world = worlds.find((w) => w.name === worldName);
      if (!world) throw new Error("world not listed");
      const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
      let ok = 0;
      for (let i = 0; i < count; i++) {
        const form = new FormData();
        form.append("file", new File([bytes], `seed-${i}.png`, { type: "image/png" }));
        const res = await fetch(`/api/worlds/${world.id}/assets`, { method: "POST", body: form });
        if (res.ok) ok++;
      }
      return ok;
    },
    [listingWorld, SEEDED_ASSETS, PNG_1X1.toString("base64")] as const,
  );
  expect(seeded).toBe(SEEDED_ASSETS);
  // The browser reloads on an upload broadcast, but the seeding bypassed its own queue: reopen to list.
  await page.reload();
  await expect(page.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
  await openPanel(page, "asset-browser:panel");
  // One seeding serves both views: the upload route is rate limited per minute. The view is stored
  // on the account the whole worker shares, so the loop ends on the default grid.
  for (const mode of ["list", "grid"] as const) {
    const itemId = mode === "grid" ? "asset-tile" : "asset-row";
    // The shortest listing the layout keeps: two tile rows (2 x 96px tiles + gaps) or two 44px list rows.
    const floorPx = mode === "grid" ? 192 : 88;
    await page.getByTestId("filter-toggle").click();
    await page.getByTestId(`view-mode-${mode}`).click();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId(itemId).first()).toBeVisible();

    // The default docked panel is narrower than the stacked-layout container breakpoint (44rem).
    const browserWidth = await page.getByTestId("asset-browser").evaluate((el) => el.clientWidth);
    const remPx = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
    expect(browserWidth).toBeLessThan(44 * remPx);

    const grid = page.getByTestId(`asset-browser-${mode}`);
    const preview = page.getByTestId("asset-browser-preview");
    const measure = () =>
      grid.evaluate((el, id) => ({
        clientHeight: el.clientHeight,
        scrollHeight: el.scrollHeight,
        mounted: el.querySelectorAll(`[data-testid="${id}"]`).length,
      }), itemId);
    // The window re-measures on the listing's resize observer, so the mounted count settles after layout.
    await expect.poll(async () => (await measure()).mounted).toBeLessThan(SEEDED_ASSETS);
    const m = await measure();
    test.info().annotations.push({ type: "listing", description: JSON.stringify({ ...m, browserWidth }) });
    // The listing is a scroll box: its content is taller than it, and only the window is mounted.
    expect(m.clientHeight, JSON.stringify(m)).toBeLessThan(m.scrollHeight);
    expect(m.mounted, JSON.stringify(m)).toBeLessThan(SEEDED_ASSETS);
    expect(m.clientHeight).toBeGreaterThanOrEqual(floorPx);
    // The preview never overlaps the listing.
    const gridBox = await grid.boundingBox();
    const previewBox = await preview.boundingBox();
    if (!gridBox || !previewBox) throw new Error("listing or preview has no box");
    const separated =
      gridBox.y + gridBox.height <= previewBox.y + 1 ||
      previewBox.y + previewBox.height <= gridBox.y + 1 ||
      gridBox.x + gridBox.width <= previewBox.x + 1 ||
      previewBox.x + previewBox.width <= gridBox.x + 1;
    expect(separated).toBe(true);
  }
});

test("sorting by Date modified lists the newest asset first and the direction button reverses it", async ({ page, account }) => {
  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill("Sort Direction World");
  await page.getByRole("button", { name: "Create world" }).click();
  await openPanel(page, "asset-browser:panel");
  const upload = page.getByTestId("asset-upload-input");
  await upload.setInputFiles({ name: "older.png", mimeType: "image/png", buffer: PNG_1X1 });
  await expect(page.getByTestId("asset-tile")).toHaveCount(1);
  // The stored modified time has one-second resolution, so the second upload waits a full second.
  await page.waitForTimeout(1100);
  await upload.setInputFiles({ name: "newer.png", mimeType: "image/png", buffer: PNG_1X1 });
  await expect(page.getByTestId("asset-tile")).toHaveCount(2);
  const tiles = page.getByTestId("asset-tile");
  await expect(tiles.first()).toHaveAttribute("title", "newer.png");
  await page.getByTestId("filter-toggle").click();
  await page.getByTestId("filter-sort-dir").click();
  await page.keyboard.press("Escape");
  await expect(tiles.first()).toHaveAttribute("title", "older.png");
});
