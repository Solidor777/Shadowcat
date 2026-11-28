import { test, expect, login, openPanel } from "./fixtures";

// A 1×1 PNG, uploaded as an in-memory buffer.
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgAB" +
    "DQottAAAAABJRU5ErkJggg==",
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
  const big = Buffer.alloc(9 * 1024 * 1024, 7);
  await page
    .getByTestId("asset-upload-input")
    .setInputFiles({ name: "big.bin", mimeType: "application/octet-stream", buffer: big });
  // The queue shows progress, then the listing refreshes with the new tile.
  await expect(page.getByTestId("upload-queue")).toBeVisible();
  await expect(page.getByTestId("asset-tile")).toHaveCount(1, { timeout: 60_000 });

  // Tag it in the preview pane.
  await page.getByTestId("asset-tile").click();
  await page.getByTestId("preview-tag-input").fill("bulkmap");
  await page.getByTestId("preview-tag-input").press("Enter");
  await expect(page.getByTestId("preview-tag-remove-bulkmap")).toBeVisible();

  // Find it by the tag filter (a chip in the filter bar).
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

  // Two root folders.
  // The tables panel is open by default and carries its own folder-create input with the same
  // test id, so the inputs are scoped to the asset browser's tree.
  const createName = page.getByTestId("asset-browser-tree").getByTestId("folder-create-name");
  await createName.fill("alpha");
  await createName.press("Enter");
  await createName.fill("beta");
  await createName.press("Enter");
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

test("a docked listing scrolls inside its own box and mounts only the items in view, in grid and list views", async ({
  page,
  account,
}) => {
  await login(page, account.username, account.password);
  await expect(page.getByText("Your worlds")).toBeVisible();
  await page.getByLabel("New world name").fill("Scroll Listing World");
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
    ["Scroll Listing World", SEEDED_ASSETS, PNG_1X1.toString("base64")] as const,
  );
  expect(seeded).toBe(SEEDED_ASSETS);
  // The browser reloads on an upload broadcast, but the seeding bypassed its own queue: reopen to list.
  await page.reload();
  await expect(page.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
  await openPanel(page, "asset-browser:panel");
  // One seeding serves both views: the upload route is rate limited per minute.
  for (const mode of ["grid", "list"] as const) {
    const itemId = mode === "grid" ? "asset-tile" : "asset-row";
    // The shortest listing the layout keeps: two tile rows (2 x 96px tiles + gaps) or two 44px list rows.
    const floorPx = mode === "grid" ? 192 : 88;
    await page.getByTestId(`view-mode-${mode}`).click();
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
