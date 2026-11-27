import { test, expect, login, type WorkerAccount } from "./fixtures";
import type { Page } from "@playwright/test";

/** The computed styles the shared button layer decides, read off the `#probe` element. */
interface ProbeStyle {
  /** Computed `background-color`. */
  background: string;
  /** Computed `color`. */
  color: string;
  /** Computed `border-top-color`. */
  border: string;
  /** Computed `box-shadow`. */
  boxShadow: string;
  /** Computed `transition-duration`. */
  transitionDuration: string;
  /** Computed `outline-style`. */
  outlineStyle: string;
  /** Computed `outline-color`. */
  outlineColor: string;
}

/** Resolves a theme token to the computed color the browser paints for it.
 * @param page - The page whose root carries the theme tokens.
 * @param token - The token name without the leading dashes.
 * @returns The computed `color` of a throwaway element styled with the token.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * const accent = await tokenColor(page, "accent");
 * ```
 */
async function tokenColor(page: Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const div = document.createElement("div");
    div.style.color = "var(--" + name + ")";
    document.body.appendChild(div);
    const value = getComputedStyle(div).color;
    div.remove();
    return value;
  }, token);
}

/** Reads the computed styles of the current `#probe` element.
 * @param page - The page holding the probe.
 * @returns The probe's decided styles.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * const style = await readProbe(page);
 * ```
 */
async function readProbe(page: Page): Promise<ProbeStyle> {
  return page.evaluate(() => {
    const s = getComputedStyle(document.getElementById("probe")!);
    return {
      background: s.backgroundColor,
      color: s.color,
      border: s.borderTopColor,
      boxShadow: s.boxShadow,
      transitionDuration: s.transitionDuration,
      outlineStyle: s.outlineStyle,
      outlineColor: s.outlineColor,
    };
  });
}

/** Replaces the `#probe` button with a fresh one carrying `attrs` and reads its styles.
 * @param page - The page to probe.
 * @param attrs - Attributes set on the new button.
 * @returns The new probe's decided styles.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * const style = await probeButton(page, { class: "btn-primary" });
 * ```
 */
async function probeButton(page: Page, attrs: Record<string, string>): Promise<ProbeStyle> {
  await page.evaluate((a) => {
    document.getElementById("probe")?.remove();
    const b = document.createElement("button");
    b.id = "probe";
    b.textContent = "Probe";
    for (const [k, v] of Object.entries(a)) b.setAttribute(k, v);
    document.body.appendChild(b);
  }, attrs);
  return readProbe(page);
}

/** Appends a `div` with `className` and reads its computed `animation-name`.
 * @param page - The page to probe.
 * @param className - The class given to the new element.
 * @returns The computed animation name, or `"none"`.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * const name = await probeAnimation(page, "sc-enter");
 * ```
 */
async function probeAnimation(page: Page, className: string): Promise<string> {
  return page.evaluate((c) => {
    const div = document.createElement("div");
    div.className = c;
    document.body.appendChild(div);
    const name = getComputedStyle(div).animationName;
    div.remove();
    return name;
  }, className);
}

/** Logs in as the worker account, creates a world with the given name and waits for the stage to
 * report that it has rendered.
 * @param page - The page to drive.
 * @param name - The new world's name.
 * @param account - The worker's account.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * declare const account: import("./fixtures").WorkerAccount;
 * await enterFreshWorld(page, "Motion World", account);
 * ```
 */
async function enterFreshWorld(page: Page, name: string, account: WorkerAccount): Promise<void> {
  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill(name);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(page.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
}

test("a bare button is quiet and each variant class carries its own fill", async ({ page }) => {
  await page.goto("/");
  const bare = await probeButton(page, {});
  expect(bare.background).toBe(await tokenColor(page, "surface-raised"));
  expect(bare.color).toBe(await tokenColor(page, "text-primary"));
  expect(bare.border).toBe(await tokenColor(page, "text-muted"));
  const primary = await probeButton(page, { class: "btn-primary" });
  expect(primary.background).toBe(await tokenColor(page, "accent"));
  expect(primary.color).toBe(await tokenColor(page, "on-accent"));
  const danger = await probeButton(page, { class: "btn-danger" });
  expect(danger.background).toBe(await tokenColor(page, "surface-raised"));
  expect(danger.color).toBe(await tokenColor(page, "danger"));
  expect(danger.border).toBe(await tokenColor(page, "danger"));
  const filled = await probeButton(page, { class: "btn-danger-filled" });
  expect(filled.background).toBe(await tokenColor(page, "danger"));
  expect(filled.color).toBe(await tokenColor(page, "on-danger"));
});

test("a pressed or selected button shows the accent border and an inset accent bar", async ({ page }) => {
  await page.goto("/");
  const selected: Record<string, string>[] = [{ "aria-pressed": "true" }, { role: "tab", "aria-selected": "true" }];
  for (const attrs of selected) {
    const s = await probeButton(page, attrs);
    expect(s.border).toBe(await tokenColor(page, "accent"));
    expect(s.boxShadow).toContain("inset");
  }
  expect((await probeButton(page, { "aria-pressed": "false" })).boxShadow).toBe("none");
});

test("a filled danger button keeps its fill and its text on hover and press", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await probeButton(page, { class: "btn-danger-filled" });
  const fill = await tokenColor(page, "danger");
  const text = await tokenColor(page, "on-danger");
  await page.hover("#probe");
  expect((await readProbe(page)).background).toBe(fill);
  expect((await readProbe(page)).color).toBe(text);
  await page.mouse.down();
  expect((await readProbe(page)).background).toBe(fill);
  expect((await readProbe(page)).color).toBe(text);
  await page.mouse.up();
});

test("a pressed variant button shows its pressed fill under a mouse", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await probeButton(page, { class: "btn-primary" });
  await page.hover("#probe");
  await page.mouse.down();
  expect((await readProbe(page)).background).toBe(await tokenColor(page, "accent-active"));
  await page.mouse.up();
  await probeButton(page, { class: "btn-danger" });
  await page.hover("#probe");
  await page.mouse.down();
  expect((await readProbe(page)).background).toBe(await tokenColor(page, "surface-overlay"));
  await page.mouse.up();
});

test("a selected button keeps its resting fill under the pointer", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await probeButton(page, { "aria-pressed": "true" });
  await page.hover("#probe");
  expect((await readProbe(page)).background).toBe(await tokenColor(page, "surface-raised"));
});

test("a class-level fill on a button survives hover", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.addStyleTag({ content: ".probe-fill { background: var(--warning); }" });
  await probeButton(page, { class: "probe-fill" });
  await page.hover("#probe");
  expect((await readProbe(page)).background).toBe(await tokenColor(page, "warning"));
});

test("a ghost button has no fill, border or selected bar, and takes the overlay on hover", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const s = await probeButton(page, { class: "btn-ghost", "aria-pressed": "true" });
  expect(s.background).toBe("rgba(0, 0, 0, 0)");
  expect(s.border).toBe("rgba(0, 0, 0, 0)");
  expect(s.boxShadow).toBe("none");
  await page.hover("#probe");
  expect((await readProbe(page)).background).toBe(await tokenColor(page, "surface-overlay"));
});

test("a keyboard-focused quiet button shows the accent focus ring", async ({ page }) => {
  await page.goto("/");
  await probeButton(page, {});
  // Real Tab presses so :focus-visible applies; at most 20 presses.
  for (let i = 0; i < 20; i += 1) {
    if (await page.evaluate(() => document.activeElement?.id === "probe")) break;
    await page.keyboard.press("Tab");
  }
  expect(await page.evaluate(() => document.activeElement?.id)).toBe("probe");
  const s = await readProbe(page);
  expect(s.outlineStyle).toBe("solid");
  expect(s.outlineColor).toBe(await tokenColor(page, "accent"));
});

test("with motion allowed, buttons transition and entrances animate", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  await expect(page.locator("html")).not.toHaveAttribute("data-reduced-motion");
  expect((await probeButton(page, {})).transitionDuration).toContain("0.15s");
  expect(await probeAnimation(page, "sc-enter-drop")).toBe("sc-enter-drop");
  expect(await probeAnimation(page, "sc-enter")).toBe("sc-enter-fade");
});

test("the OS reduced-motion signal sets data-reduced-motion and stops every transition and entrance", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-reduced-motion", "");
  expect((await probeButton(page, {})).transitionDuration).toBe("0s");
  expect(await probeAnimation(page, "sc-enter-drop")).toBe("none");
});

test("turning on Reduce motion in Settings stops motion at once", async ({ page, account }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await enterFreshWorld(page, "Motion World", account);
  expect((await probeButton(page, {})).transitionDuration).toContain("0.15s");
  await page.getByTestId("topbar-settings").click();
  await page.getByLabel("Reduce motion").check();
  await expect(page.locator("html")).toHaveAttribute("data-reduced-motion", "");
  expect((await probeButton(page, {})).transitionDuration).toBe("0s");
});

test.describe("on a coarse pointer", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("a bare button is at least the coarse input height tall", async ({ page }) => {
    await page.goto("/");
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
    const height = await page.evaluate(() => {
      const b = document.createElement("button");
      b.textContent = "Probe";
      document.body.appendChild(b);
      const h = b.getBoundingClientRect().height;
      b.remove();
      return h;
    });
    expect(height).toBeGreaterThanOrEqual(44);
  });
});
