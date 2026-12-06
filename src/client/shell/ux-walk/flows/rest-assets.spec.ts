import { expect } from "@playwright/test";
import { SEED_ACCOUNTS, SEED_NAMES, seedWorld } from "../../e2e-support/ux-walk/seed-world";
import { enterWorldSteps, openPanelSteps } from "../../e2e-support/ux-walk/steps";
import { syntheticTokenPng } from "../../e2e-support/ux-walk/synthetic-art";
import { test } from "../../e2e-support/ux-walk/walk-fixture";

// The GM manages assets: opens the asset browser, uploads an image, creates a folder, drags the
// image into it, opens the folder, tags the image, searches, then deletes it. The world is seeded.

/** The file name the uploaded image carries. */
const UPLOAD_NAME = "synthetic-upload.png";

/** The name the new folder is created with. */
const FOLDER_NAME = "Synthetic Assets";

/** The tag added to the uploaded image, which is also the search text. */
const TAG = "synthetic";

test.use({ walkServerKind: "seeded" });

test("rest-assets", async ({ openWalk, walkServer }) => {
  await seedWorld(walkServer.url);
  const session = await openWalk("gm");
  const page = session.page;
  await enterWorldSteps(session, SEED_ACCOUNTS.gm, SEED_NAMES.world);

  const browser = page.getByTestId("asset-browser");
  const deps = (await browser.isVisible()) ? [] : ["open-asset-browser"];
  await openPanelSteps(session, "asset-browser:panel", "open-asset-browser", browser);

  const tile = browser.getByTestId("asset-tile").and(page.getByTitle(UPLOAD_NAME, { exact: true }));
  await session.step(
    "upload-image",
    (io) => io.upload(browser.getByTestId("asset-upload-input"), [{ name: UPLOAD_NAME, mimeType: "image/png", buffer: syntheticTokenPng() }]),
    async () => {
      await expect(tile).toBeVisible();
    },
    { dependsOn: deps },
  );

  // The docked panel is narrow, so Auto draws the folder drop-down; the folder tree the drag needs is the
  // Horizontal layout's.
  await session.step(
    "choose-horizontal-layout",
    async (io) => {
      await io.tap(browser.getByTestId("filter-toggle"));
      // The filters popover renders under the document body, outside the browser's own subtree.
      await io.choose(page.getByTestId("filter-layout"), "Horizontal");
    },
    browser.getByTestId("asset-browser-tree"),
    { dependsOn: deps },
  );
  const folderName = page.getByTestId("prompt-dialog-input");
  const folderNode = browser
    .locator('[data-testid^="folder-node-"]:not([data-testid="folder-node-all"])')
    .filter({ hasText: FOLDER_NAME });
  await session.step(
    "create-folder",
    async (io) => {
      await io.tap(browser.getByTestId("asset-new-folder"));
      await io.typeInto(folderName, FOLDER_NAME);
      await io.press("Enter");
    },
    folderNode,
    { dependsOn: [...deps, "choose-horizontal-layout"] },
  );

  await session.step(
    "move-asset-to-folder",
    (io) => io.drag(tile, folderNode),
    async () => {
      // The all-assets listing shows the tile whether or not it moved, so the move has no sign here;
      // the next step shows the folder's own listing.
      session.note("move-asset-to-folder: the all-assets listing looks the same after the drop; only the folder's own listing shows whether it moved");
      await expect(tile).toBeVisible();
    },
    { dependsOn: ["upload-image", "create-folder"] },
  );
  await session.step(
    "open-folder",
    (io) => io.tap(folderNode),
    async () => {
      await expect(folderNode).toHaveClass(/selected/);
      await expect(tile).toBeVisible();
      await expect(browser.getByTestId("asset-tile")).toHaveCount(1);
    },
    { dependsOn: ["move-asset-to-folder"] },
  );

  // The preview pane, which holds the tag and delete controls, shows only for a selected tile, so
  // the tile is opened before the tag is added. The tile is in the listing whether or not the move
  // and the folder step ran, so this step needs only the upload.
  const query = browser.getByTestId("filter-query");
  const preview = browser.getByTestId("preview-pane");
  await session.step(
    "open-asset-preview",
    async (io) => {
      // The listing renders only the tiles in its scroll window and lists the newest last, so a narrow
      // panel leaves the new tile below the window; the user searches for it by name.
      if ((await tile.count()) === 0) await io.typeInto(query, UPLOAD_NAME);
      await io.tap(tile);
    },
    async () => {
      await expect(preview).toBeVisible();
      await expect(preview.getByRole("heading", { name: UPLOAD_NAME })).toBeVisible();
    },
    { dependsOn: ["upload-image"] },
  );
  const tagInput = browser.getByTestId("preview-tag-input");
  await session.step(
    "add-tag",
    async (io) => {
      await io.typeInto(tagInput, TAG);
      await io.press("Enter");
    },
    browser.getByTestId(`preview-tag-remove-${TAG}`),
    { dependsOn: ["open-asset-preview"] },
  );
  // The listing reloads with the search text as its `q` parameter; the successful responses that
  // carry it are collected from before the step types, so the feedback sees only the search's own request.
  const searchResponses: string[] = [];
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (response.ok() && url.pathname.endsWith("/assets") && url.searchParams.get("q") === TAG) searchResponses.push(response.url());
  });
  await session.step(
    "search-assets",
    (io) => io.typeInto(query, TAG, { replace: true }),
    async () => {
      session.note("search-assets: the one tile in view matches, so the listing looks the same before and after the search; only the request carrying the search text shows it ran");
      await expect.poll(() => searchResponses.length).toBeGreaterThan(0);
      await expect(tile).toBeVisible();
    },
    { dependsOn: ["add-tag"] },
  );
  session.note("close-preview: no such control; the preview pane has no close button and a plain tap on the tile keeps it selected, so the step is left out");
  await session.step(
    "delete-asset",
    (io) => io.tap(browser.getByTestId("preview-delete")),
    browser.getByTestId("preview-delete-confirm"),
    { dependsOn: ["open-asset-preview"] },
  );
  await session.step(
    "confirm-delete",
    (io) => io.tap(browser.getByTestId("preview-delete-confirm")),
    async () => {
      await expect(tile).toHaveCount(0);
    },
    { dependsOn: ["delete-asset"] },
  );
});
