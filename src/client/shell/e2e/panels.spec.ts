import { test, expect, login, type WorkerAccount } from "./fixtures";

async function enterFreshWorld(
  page: import("@playwright/test").Page,
  name: string,
  account: WorkerAccount,
): Promise<void> {
  await login(page, account.username, account.password);
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(page.locator(".stage-host")).toHaveAttribute(
    "data-render-ready",
    "true",
    {
      timeout: 30_000,
    },
  );
}

// Non-chat panels start launcher-closed (absent from the layout), not minimized
// chips. Assets opens from the topbar launcher, docks right on first toggle, and
// survives a full reload (the persisted-source path).
test("a panel opened from the launcher docks and survives a full page reload", async ({
  page,
  account,
}) => {
  await enterFreshWorld(page, "Launcher Persistence World", account);

  const uploadInput = page.getByTestId("asset-upload-input");
  // Launcher-closed: assets content is not mounted-visible, and there is no chip.
  await expect(uploadInput).not.toBeVisible();
  await expect(page.getByTestId("chip-asset-browser:panel")).toHaveCount(0);

  // Open it from the topbar launcher menu.
  await page.getByTestId("launcher-trigger").click();
  // The layout persist is a leading-edge debounced fire-and-forget PUT
  // (`schedulePersist`); register the wait before the
  // click that triggers it, then await the response before reloading, or the
  // navigation can abort the in-flight PUT before it lands.
  // The payload clause pins the wait to the PUT that carries the dock op —
  // an earlier mount-time/registration-sync persist could otherwise satisfy a
  // method+URL-only predicate and let the reload race the real write. A mere
  // includes() check cannot discriminate: EVERY persist body lists
  // "asset-browser:panel" once in compact.order (launcher-closed panels stay in the
  // compact switcher order). Docking adds the id to the expanded zone groups
  // too, so >=2 occurrences marks the dock-carrying body.
  const persistResponse = page.waitForResponse((r) => {
    if (
      !/\/api\/me\/ui-state$/.test(r.url()) ||
      r.request().method() !== "PUT" ||
      !r.ok()
    ) {
      return false;
    }
    const body = JSON.stringify(r.request().postDataJSON());
    return body.split('"asset-browser:panel"').length - 1 >= 2;
  });
  await page.getByTestId("launcher-item-asset-browser:panel").click();
  await expect(uploadInput).toBeVisible();
  await persistResponse;

  // Full reload re-runs module registration/activation from scratch.
  await page.reload();
  await expect(page.locator(".stage-host")).toHaveAttribute(
    "data-render-ready",
    "true",
    {
      timeout: 30_000,
    },
  );

  // The docked assets panel survives instead of reverting to launcher-closed.
  await expect(page.getByTestId("asset-upload-input")).toBeVisible();
});

// Toggling the same launcher item again minimizes the (now docked) panel — the
// dock-chip metaphor: it hides the body and drops a statusbar restore chip.
test("re-toggling a launcher item minimizes the open panel to a dock chip", async ({
  page,
  account,
}) => {
  await enterFreshWorld(page, "Launcher Toggle World", account);

  await page.getByTestId("launcher-trigger").click();
  await page.getByTestId("launcher-item-asset-browser:panel").click();
  await expect(page.getByTestId("asset-upload-input")).toBeVisible();

  await page.getByTestId("launcher-trigger").click();
  await page.getByTestId("launcher-item-asset-browser:panel").click();
  await expect(page.getByTestId("asset-upload-input")).not.toBeVisible();
  await expect(page.getByTestId("chip-asset-browser:panel")).toHaveCount(1);
});

// Single breakpoint axis (48rem): a narrow viewport puts the layout into compact
// (grid switch + bottom tool strip); a wide viewport does not. Directly pins the
// ui-kit sizeClass axis.
test("the layout grid keys compact/expanded off the single 48rem axis", async ({
  page,
  account,
}) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await enterFreshWorld(page, "Compact Axis World", account);

  await expect(page.locator(".layout:has(> .toolrail)")).not.toHaveClass(/\bcompact\b/);

  await page.setViewportSize({ width: 500, height: 900 });
  await expect(page.locator(".layout:has(> .toolrail)")).toHaveClass(/\bcompact\b/);

  // The launcher remains reachable on compact (icon-only trigger).
  await expect(page.getByTestId("launcher-trigger")).toBeVisible();

  // The tool rail's compact path is untestable under jsdom, so this block is its
  // only automated coverage. Requires a GM session (enterFreshWorld creates the
  // world as GM, so the rail renders). The rail must carry the compact class and
  // its tool buttons must remain reachable in the horizontal strip.
  await expect(page.locator(".tool-rail")).toHaveClass(/\bcompact\b/);
  const firstTool = page.locator('.tool-rail [data-testid^="tool-"]').first();
  await firstTool.scrollIntoViewIfNeeded();
  await expect(firstTool).toBeVisible();
});

// A panel's heading repeats its tab name, so it shows only while the group's tabs are collapsed to
// icons. The right dock is narrowed and widened by dragging its sash, so the tab strip is measured as
// the browser lays it out: a strip is as wide as its tabs, and the tabs must still return to full
// labels once the dock has room again.
test("panel titles show only when the tabs are icons, and the labels return when the dock is widened", async ({
  page,
  account,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await enterFreshWorld(page, "Tab Icons World", account);

  await page.getByTestId("launcher-trigger").click();
  await page.getByTestId("launcher-item-notes:panel").click();
  const title = page.locator('[data-panel="notes:panel"] .panel-title');
  const iconGroups = page.locator('[data-sc-tabs-icons="true"]');
  await expect(title).toBeHidden();
  await expect(iconGroups).toHaveCount(0);

  // The sash between the stage and the right dock is the last horizontal one.
  const sash = page.locator(".dv-split-view-container.dv-horizontal > .dv-sash-container > .dv-sash").last();
  /** Drags the dock sash sideways by `dx` pixels with the mouse.
   * @param dx Signed distance; positive narrows the right dock.
   */
  const dragSash = async (dx: number): Promise<void> => {
    const box = (await sash.boundingBox())!;
    const x = box.x + box.width / 2;
    // The options panel's vertical sash crosses the dock sash at its midpoint, so the grab point sits a quarter of the way down.
    const y = box.y + box.height / 4;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 12 });
    await page.mouse.up();
  };

  await dragSash(600);
  await expect(iconGroups.first()).toBeVisible();
  await expect(title).toBeVisible();

  await dragSash(-600);
  await expect(iconGroups).toHaveCount(0);
  await expect(title).toBeHidden();
  const label = page.locator(".dv-tab .sc-tab-label").first();
  expect((await label.boundingBox())!.width).toBeGreaterThan(10);
});
