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

  const tile = browser.locator(`[data-testid="asset-tile"][title="${UPLOAD_NAME}"]`);
  await session.step(
    "upload-image",
    (io) => io.upload(browser.getByTestId("asset-upload-input"), [{ name: UPLOAD_NAME, mimeType: "image/png", buffer: syntheticTokenPng() }]),
    async () => {
      await expect(tile).toBeVisible();
    },
    { dependsOn: deps },
  );

  // A narrow panel folds the folder tree into a drawer that a toggle opens.
  const treeToggle = browser.getByTestId("tree-toggle");
  const folderName = browser.getByTestId("folder-create-name");
  const treeDeps = [...deps];
  if (!(await folderName.isVisible()) && (await treeToggle.isVisible())) {
    await session.step(
      "open-folder-tree",
      (io) => io.tap(treeToggle),
      folderName,
      { dependsOn: deps },
    );
    treeDeps.push("open-folder-tree");
  }
  const folderNode = browser
    .locator('[data-testid^="folder-node-"]:not([data-testid="folder-node-all"])')
    .filter({ hasText: FOLDER_NAME });
  await session.step(
    "create-folder",
    async (io) => {
      await io.typeInto(folderName, FOLDER_NAME);
      await io.press("Enter");
    },
    folderNode,
    { dependsOn: treeDeps },
  );

  // The all-assets listing shows the asset whether or not it moved, so the move itself has no sign
  // on screen; the next step shows the folder's contents.
  session.note("move-asset-to-folder: the all-assets listing looks the same after the drop; only the folder's own listing shows whether it moved");
  await session.step(
    "move-asset-to-folder",
    (io) => io.drag(tile, folderNode),
    async () => {
      await expect(tile).toBeVisible();
      await expect(browser.locator(".error")).toHaveCount(0);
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
  const preview = browser.getByTestId("preview-pane");
  await session.step(
    "open-asset-preview",
    (io) => io.tap(tile),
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
  const query = browser.getByTestId("filter-query");
  await session.step(
    "search-assets",
    (io) => io.typeInto(query, TAG),
    async () => {
      await expect(query).toHaveValue(TAG);
      await expect(tile).toBeVisible();
      await expect(browser.getByTestId("asset-tile").and(page.locator(`:not([title*="${TAG}" i])`))).toHaveCount(0);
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
