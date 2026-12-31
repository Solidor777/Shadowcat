import { test, expect, login, agentFor } from "./fixtures";
import type { Page } from "@playwright/test";

// What an open tab offers an agent, through the real agent door: the call runs in the tab, and with
// several tabs open it runs in the one in front, here the one opened last.

/** Whether a tab shows the actors panel. */
function actors(page: Page) {
  return page.locator(".actors");
}

test("an agent gets a picture of the map as it is drawn", async ({ page, account }) => {
  const worldName = `Tab Picture ${Date.now().toString(36)}`;
  await login(page, account.username, account.password);
  await page.getByLabel("Name", { exact: true }).fill(worldName);
  await page.getByRole("button", { name: "Create world" }).click();
  const stage = page.locator(".stage-host");
  await expect(stage).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
  const agent = await agentFor(page, worldName);
  await expect.poll(async () => (await agent.tools()).includes("element_picture")).toBe(true);

  const picture = await agent.picture("element_picture", { selector: ".stage-host canvas", match: 0 });
  const drawn = await page.evaluate(async (address) => {
    const image = await createImageBitmap(await (await fetch(address)).blob());
    const canvas = new OffscreenCanvas(image.width, image.height);
    const at = canvas.getContext("2d")!;
    at.drawImage(image, 0, 0);
    const pixels = new Uint32Array(at.getImageData(0, 0, image.width, image.height).data.buffer);
    return { width: image.width, colors: new Set(pixels).size };
  }, picture);
  const box = (await stage.boundingBox())!;
  expect(Math.abs(drawn.width - box.width)).toBeLessThanOrEqual(1);
  // The grid on the background: a canvas read after its frame was shown is one flat color.
  expect(drawn.colors).toBeGreaterThan(1);
});

test("an agent opens a panel in the tab in front", async ({ page, account }) => {
  const worldName = `Tab Tools ${Date.now().toString(36)}`;
  await login(page, account.username, account.password);
  await page.getByLabel("Name", { exact: true }).fill(worldName);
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
