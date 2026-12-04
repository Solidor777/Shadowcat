import { test, expect, login, newE2EContext } from "./fixtures";
import { devices } from "@playwright/test";

/** Narrowest width, in CSS pixels, at which a pasted 32-character code is still checkable. */
const MIN_CODE_FIELD_PX = 200;

/** Viewports of the desktop and tablet profiles the invite field must stay wide on. */
const VIEWPORTS: Record<string, { width: number; height: number }> = {
  "desktop-1920": { width: 1920, height: 1080 },
  "desktop-1366": { width: 1366, height: 768 },
  "ipad-portrait": devices["iPad Pro 11"].viewport,
  "android-tablet": devices["Galaxy Tab S9 landscape"].viewport,
};

for (const [name, viewport] of Object.entries(VIEWPORTS)) {
  test(`the invite code field is wide enough to read a pasted code at ${name}`, async ({ browser, account }) => {
    const context = await newE2EContext(browser, { viewport });
    const page = await context.newPage();
    await login(page, account.username, account.password);
    const field = page.getByLabel("Invite code");
    await expect(field).toBeVisible();
    const box = await field.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(MIN_CODE_FIELD_PX);
    await context.close();
  });
}
