import { test, expect, login, agentFor } from "./fixtures";
import type { Page } from "@playwright/test";

// What an open tab offers an agent, through the real agent door: the call runs in the tab, and with
// several tabs open it runs in the one in front, here the one opened last.

/** Whether a tab shows the actors panel. */
function actors(page: Page) {
  return page.locator(".actors");
}

test("an agent opens a panel in the tab in front", async ({ page, account }) => {
  const worldName = `Tab Tools ${Date.now().toString(36)}`;
  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill(worldName);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(page.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
  const agent = await agentFor(page, worldName);
  const open = () => agent.call("panel_set", { panel: "actors:panel", state: "open" });
  const close = () => agent.call("panel_set", { panel: "actors:panel", state: "closed" });
  await expect.poll(async () => (await agent.tools()).includes("panel_set")).toBe(true);
  /** The ids of the open tabs, the one in front first. */
  const tabs = async () =>
    ((await agent.call("tab_list", {})).data as unknown as { /** The tab's id. */ tab_id: string }[]).map((t) => t.tab_id);
  const [first] = await tabs();

  await open();
  await expect(actors(page)).toBeVisible();
  await close();
  await expect(actors(page)).not.toBeVisible();

  const second = await page.context().newPage();
  await second.goto(page.url());
  await expect(second.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

  // The new tab registers some time after it is drawn; the call waits for that.
  await expect.poll(async () => (await tabs()).length).toBe(2);
  expect((await tabs())[1]).toBe(first);
  await open();
  await expect(actors(second)).toBeVisible();
  await expect(actors(page)).not.toBeVisible();
});
