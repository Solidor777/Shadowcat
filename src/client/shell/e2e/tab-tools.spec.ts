import { test, expect, login, agentFor } from "./fixtures";
import type { Page } from "@playwright/test";

// What an open tab offers an agent, through the real agent door: the call runs in the tab, and with
// several tabs open it runs in the one the GM had in front last.

/** Whether a tab shows the actors panel. */
function actors(page: Page) {
  return page.locator(".actors");
}

test("an agent opens a panel in the tab the GM looked at last", async ({ page, account }) => {
  const worldName = `Tab Tools ${Date.now().toString(36)}`;
  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill(worldName);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(page.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
  const agent = await agentFor(page, worldName);
  const open = () => agent.call("panel_set", { panel: "actors:panel", state: "open" });
  const close = () => agent.call("panel_set", { panel: "actors:panel", state: "closed" });
  await expect.poll(async () => (await agent.tools()).includes("panel_set")).toBe(true);

  await open();
  await expect(actors(page)).toBeVisible();
  await close();
  await expect(actors(page)).not.toBeVisible();

  const second = await page.context().newPage();
  await second.goto(page.url());
  await expect(second.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

  // The first tab again: it registered before the second, so only its focus can carry the call.
  await page.bringToFront();
  // A headless browser says every page has focus and fires nothing on bringToFront, so the event a
  // desktop browser fires there is sent here.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect
    .poll(async () => {
      await open();
      return actors(page).isVisible();
    })
    .toBe(true);
  await expect(actors(second)).not.toBeVisible();
});
