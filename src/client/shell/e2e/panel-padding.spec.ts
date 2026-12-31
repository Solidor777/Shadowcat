import { test, expect, login } from "./fixtures";

test("every panel slot but the stage is padded by the panel host", async ({ page, account }) => {
  await login(page, account.username, account.password);
  await page.getByLabel("Name", { exact: true }).fill("Padding World");
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(page.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", {
    timeout: 30_000,
  });
  await page.getByTestId("topbar-settings").click();

  const settings = page.locator('.panel-slot[data-panel="settings:panel"]');
  await expect(settings).toBeVisible();
  // The token resolved to pixels through a probe element, so the expected padding follows the token's value.
  const tokenPadding = await settings.evaluate((el) => {
    const probe = document.createElement("div");
    probe.style.paddingTop = "var(--panel-padding)";
    el.appendChild(probe);
    const px = getComputedStyle(probe).paddingTop;
    probe.remove();
    return px;
  });
  expect(tokenPadding).not.toBe("0px");
  expect(await settings.evaluate((el) => getComputedStyle(el).paddingTop)).toBe(tokenPadding);

  // The stage lives in its own well, not a panel slot, so the host never pads it.
  await expect(page.locator('.panel-slot[data-panel="stage"]')).toHaveCount(0);

  // A panel's root sets no outer padding of its own, so content is not inset twice.
  const root = settings.locator(":scope > *").first();
  expect(await root.evaluate((el) => getComputedStyle(el).paddingTop)).toBe("0px");
});
