import { test, expect, mainButton, login, openPanel, type WorkerAccount } from "./fixtures";
import type { Page } from "@playwright/test";

/** The computed styles the shared button layer decides, read off the `#probe` element. */
interface ProbeStyle {
  /** Computed `background-color`. */
  background: string;
  /** Computed `color`. */
  color: string;
  /** Computed `border-top-color`. */
  border: string;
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

/** Appends `html` to the body, reads the named computed properties from its first element and removes it.
 * `height` is read from `getBoundingClientRect().height` as a string.
 * @param page - The page to probe.
 * @param html - Markup whose first element is measured.
 * @param pseudo - Optional pseudo-element selector (for example `::file-selector-button`) whose style is read instead of the element's.
 * @returns The computed properties by name.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * const style = await probeElement(page, '<input type="text">');
 * ```
 */
async function probeElement(page: Page, html: string, pseudo?: string): Promise<Record<string, string>> {
  return page.evaluate(([markup, pseudoSelector]) => {
    const host = document.createElement("div");
    host.innerHTML = markup;
    document.body.appendChild(host);
    const el = host.firstElementChild!;
    const c = getComputedStyle(el, pseudoSelector ?? null);
    const out: Record<string, string> = {
      backgroundColor: c.backgroundColor,
      backgroundImage: c.backgroundImage,
      borderTopColor: c.borderTopColor,
      borderTopWidth: c.borderTopWidth,
      fontSize: c.fontSize,
      fontWeight: c.fontWeight,
      appearance: c.appearance,
      accentColor: c.accentColor,
      paddingTop: c.paddingTop,
      marginTop: c.marginTop,
      color: c.color,
      opacity: c.opacity,
      cursor: c.cursor,
      fontFamily: c.fontFamily,
      lineHeight: c.lineHeight,
      height: String(el.getBoundingClientRect().height),
    };
    host.remove();
    return out;
  }, [html, pseudo ?? null] as const);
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

/** Resolves the selected-button fill, an accent tint over the raised surface, to the computed color.
 * @param page - The page whose root carries the theme tokens.
 * @returns The computed `background-color` of a throwaway element painted with the tint.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * const fill = await selectedFill(page);
 * ```
 */
async function selectedFill(page: Page): Promise<string> {
  return page.evaluate(() => {
    const div = document.createElement("div");
    div.style.background = "color-mix(in srgb, var(--accent) 22%, var(--surface-raised))";
    document.body.appendChild(div);
    const value = getComputedStyle(div).backgroundColor;
    div.remove();
    return value;
  });
}

test("a pressed or selected button shows the accent border and an accent tint fill", async ({ page }) => {
  await page.goto("/");
  const selected: Record<string, string>[] = [{ "aria-pressed": "true" }, { role: "tab", "aria-selected": "true" }];
  for (const attrs of selected) {
    const s = await probeButton(page, attrs);
    expect(s.border).toBe(await tokenColor(page, "accent"));
    expect(s.background).toBe(await selectedFill(page));
    expect(s.background).not.toBe(await tokenColor(page, "surface-raised"));
  }
  expect((await probeButton(page, { "aria-pressed": "false" })).background).toBe(
    await tokenColor(page, "surface-raised"),
  );
});

test("a selected disabled button keeps the accent border and tint under muted text", async ({ page }) => {
  await page.goto("/");
  const selected: Record<string, string>[] = [
    { "aria-pressed": "true", disabled: "" },
    { role: "tab", "aria-selected": "true", disabled: "" },
  ];
  for (const attrs of selected) {
    const s = await probeButton(page, attrs);
    expect(s.border).toBe(await tokenColor(page, "accent"));
    expect(s.background).toBe(await selectedFill(page));
    expect(s.color).toBe(await tokenColor(page, "text-muted"));
  }
  const off = await probeButton(page, { "aria-pressed": "false", disabled: "" });
  expect(off.background).toBe(await tokenColor(page, "surface-base"));
  expect(off.border).toBe(await tokenColor(page, "border"));
});

test("a pressed selected button shows the press fill and keeps its accent border under a mouse", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await probeButton(page, { "aria-pressed": "true" });
  await page.hover("#probe");
  await page.mouse.down();
  const pressed = await readProbe(page);
  expect(pressed.background).toBe(await tokenColor(page, "surface-overlay"));
  expect(pressed.border).toBe(await tokenColor(page, "accent"));
  await page.mouse.up();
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
  const hovered = await readProbe(page);
  expect(hovered.background).toBe(await selectedFill(page));
  expect(hovered.border).toBe(await tokenColor(page, "accent"));
});

test("a hovered quiet button takes a stronger border as well as the overlay fill", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await probeButton(page, {});
  const rest = await readProbe(page);
  await page.hover("#probe");
  const hovered = await readProbe(page);
  expect(hovered.background).toBe(await tokenColor(page, "surface-overlay"));
  expect(hovered.border).toBe(await tokenColor(page, "text-primary"));
  expect(hovered.border).not.toBe(rest.border);
});

test("a disabled button reads in muted text on the base surface at full opacity", async ({ page }) => {
  await page.goto("/");
  const s = await probeButton(page, { disabled: "" });
  expect(s.color).toBe(await tokenColor(page, "text-muted"));
  expect(s.background).toBe(await tokenColor(page, "surface-base"));
  expect(s.border).toBe(await tokenColor(page, "border"));
  const primary = await probeButton(page, { class: "btn-primary", disabled: "" });
  expect(primary.background).toBe(await tokenColor(page, "surface-base"));
  expect(primary.color).toBe(await tokenColor(page, "text-muted"));
  const ghost = await probeButton(page, { class: "btn-ghost", disabled: "" });
  expect(ghost.background).toBe("rgba(0, 0, 0, 0)");
});

test("a bare anchor takes the accent-hover link color and no tap highlight", async ({ page }) => {
  await page.goto("/");
  const a = await probeElement(page, '<a href="#x">Download original</a>');
  expect(a.color).toBe(await tokenColor(page, "accent-hover"));
  expect(
    await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("-webkit-tap-highlight-color")),
  ).toMatch(/transparent|rgba\(0, 0, 0, 0\)/);
});

test("a file input uses the body font and its button matches a default button", async ({ page }) => {
  await page.goto("/");
  const input = await probeElement(page, '<input type="file">');
  const body = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
  expect(input.fontFamily).toBe(body);
  const fb = await probeElement(page, '<input type="file">', "::file-selector-button");
  expect(fb.borderTopColor).toBe(await tokenColor(page, "text-muted"));
});

test("a checkbox or radio is a 16 to 24px box on the same line as its label text", async ({ page }) => {
  await page.goto("/");
  for (const type of ["checkbox", "radio"]) {
    const geo = await page.evaluate((kind) => {
      const label = document.createElement("label");
      label.innerHTML = '<input type="' + kind + '"> Label text';
      document.body.appendChild(label);
      const box = label.querySelector("input")!.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(label.lastChild!);
      const text = range.getBoundingClientRect();
      const lineHeight = parseFloat(getComputedStyle(label).lineHeight);
      label.remove();
      return { width: box.width, height: box.height, textTop: text.top, boxTop: box.top, lineHeight };
    }, type);
    expect(geo.width).toBeGreaterThanOrEqual(16);
    expect(geo.width).toBeLessThanOrEqual(24);
    expect(geo.height).toBeGreaterThanOrEqual(16);
    expect(geo.height).toBeLessThanOrEqual(24);
    expect(Math.abs(geo.textTop - geo.boxTop)).toBeLessThan(geo.lineHeight / 2);
  }
});

test("a class-level fill on a button survives hover", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.addStyleTag({ content: ".probe-fill { background: var(--warning); }" });
  await probeButton(page, { class: "probe-fill" });
  await page.hover("#probe");
  expect((await readProbe(page)).background).toBe(await tokenColor(page, "warning"));
});

test("a ghost button has no fill or border, and takes the overlay on hover", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const s = await probeButton(page, { class: "btn-ghost", "aria-pressed": "true" });
  expect(s.background).toBe("rgba(0, 0, 0, 0)");
  expect(s.border).toBe("rgba(0, 0, 0, 0)");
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

test("selects and text fields share the field look and a select draws its own chevron", async ({ page }) => {
  await page.goto("/");
  const sel = await probeElement(page, "<select><option>a</option></select>");
  const inp = await probeElement(page, '<input type="text">');
  expect(sel.backgroundColor).toBe(await tokenColor(page, "surface-overlay"));
  expect(sel.backgroundColor).toBe(inp.backgroundColor);
  expect(sel.borderTopColor).toBe(inp.borderTopColor);
  expect(sel.fontSize).toBe(inp.fontSize);
  expect(sel.appearance).toBe("none");
  expect(sel.backgroundImage).toContain("linear-gradient");
});

test("checkboxes, radios and sliders take the accent color and no field padding", async ({ page }) => {
  await page.goto("/");
  for (const type of ["checkbox", "radio", "range"]) {
    const s = await probeElement(page, '<input type="' + type + '">');
    expect(s.accentColor).toBe(await tokenColor(page, "accent"));
    expect(s.paddingTop).toBe("0px");
  }
});

test("a disabled select, text field and textarea look disabled like a disabled button", async ({ page }) => {
  await page.goto("/");
  for (const html of [
    "<select disabled><option>a</option></select>",
    '<input type="text" disabled>',
    "<textarea disabled></textarea>",
  ]) {
    const s = await probeElement(page, html);
    expect(s.opacity).toBe("0.5");
    expect(s.cursor).toBe("default");
  }
  expect((await probeElement(page, "<textarea></textarea>")).opacity).toBe("1");
});

test("a textarea shares the field look", async ({ page }) => {
  await page.goto("/");
  const ta = await probeElement(page, "<textarea></textarea>");
  const inp = await probeElement(page, '<input type="text">');
  expect(ta.backgroundColor).toBe(await tokenColor(page, "surface-overlay"));
  expect(ta.borderTopColor).toBe(inp.borderTopColor);
  expect(ta.fontSize).toBe(inp.fontSize);
});

test("a multiple or sized select keeps its native look", async ({ page }) => {
  await page.goto("/");
  expect((await probeElement(page, "<select multiple><option>a</option></select>")).backgroundImage).toBe("none");
  expect((await probeElement(page, '<select size="3"><option>a</option></select>')).backgroundImage).toBe("none");
});

test("a file button takes the raised button look", async ({ page }) => {
  await page.goto("/");
  const fb = await probeElement(page, '<input type="file">', "::file-selector-button");
  expect(fb.backgroundColor).toBe(await tokenColor(page, "surface-raised"));
  expect(fb.borderTopColor).toBe(await tokenColor(page, "text-muted"));
});

test("bare headings take the heading weight and tight leading, and h1 the figure size", async ({ page }) => {
  await page.goto("/");
  const tight = await page.evaluate(() => {
    const div = document.createElement("div");
    div.style.lineHeight = "var(--line-height-tight)";
    div.style.fontSize = "16px";
    document.body.appendChild(div);
    const v = parseFloat(getComputedStyle(div).lineHeight);
    div.remove();
    return v;
  });
  for (const tag of ["h1", "h2", "h3", "h4"]) {
    const h = await probeElement(page, "<" + tag + ">T</" + tag + ">");
    expect(h.fontWeight).toBe("700");
    expect(parseFloat(h.lineHeight) / parseFloat(h.fontSize)).toBeCloseTo(tight / 16, 2);
  }
  expect((await probeElement(page, "<h1>T</h1>")).fontSize).toBe("24px");
});

test("a scoped component rule still beats the global field and fieldset rules", async ({ page }) => {
  await page.goto("/");
  await page.addStyleTag({
    content: ".scoped-field { padding: 13px; } .scoped-set { border: 3px solid red; }",
  });
  expect((await probeElement(page, '<input type="text" class="scoped-field">')).paddingTop).toBe("13px");
  expect((await probeElement(page, '<select class="scoped-field"><option>a</option></select>')).paddingTop).toBe("13px");
  expect((await probeElement(page, '<fieldset class="scoped-set"></fieldset>')).borderTopWidth).toBe("3px");
});

test("a fieldset draws no border and its legend reads as a section label", async ({ page }) => {
  await page.goto("/");
  const fs = await probeElement(page, "<fieldset><legend>L</legend></fieldset>");
  expect(fs.borderTopWidth).toBe("0px");
  const lg = await probeElement(page, "<legend>L</legend>");
  expect(lg.fontSize).toBe("13px");
  expect(lg.color).toBe(await tokenColor(page, "text-muted"));
});

test("panel and section titles take the title sizes with no margin", async ({ page }) => {
  await page.goto("/");
  const pt = await probeElement(page, '<h2 class="panel-title">T</h2>');
  expect(pt.fontSize).toBe("18px");
  expect(pt.marginTop).toBe("0px");
  expect(pt.fontWeight).toBe("700");
  const st = await probeElement(page, '<h4 class="section-title">S</h4>');
  expect(st.fontSize).toBe("15px");
});

test("a ghost button on an overlay surface hovers to a fill that differs from the surface", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.evaluate(() => {
    const box = document.createElement("div");
    box.id = "overlay-box";
    box.style.background = "var(--surface-overlay)";
    box.style.setProperty("--ghost-hover-fill", "var(--surface-base)");
    const b = document.createElement("button");
    b.id = "probe";
    b.className = "btn-ghost";
    b.textContent = "Probe";
    box.appendChild(b);
    document.body.appendChild(box);
  });
  await page.hover("#probe");
  const hovered = (await readProbe(page)).background;
  expect(hovered).toBe(await tokenColor(page, "surface-base"));
  expect(hovered).not.toBe(await tokenColor(page, "surface-overlay"));
});

test("a ghost button outside an overlay container still hovers to the overlay fill", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await probeButton(page, { class: "btn-ghost" });
  await page.hover("#probe");
  expect((await readProbe(page)).background).toBe(await tokenColor(page, "surface-overlay"));
});

test("the indeterminate progress bar slides with motion allowed and stops under in-app Reduce motion", async ({ page, account }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await enterFreshWorld(page, "Progress Motion World", account);
  // Hold the backup response so the indeterminate toast stays on screen while it is probed.
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/admin/backup", async (route) => {
    await held;
    await route.continue();
  });
  try {
    await page.getByTestId("topbar-settings").click();
    await mainButton(page, "Back up now").click();
    const bar = page.locator(".sc-notify-progress-indeterminate");
    await expect(bar).toBeVisible();
    // The toast host sits top-left: right of the tool rail and under the top bar.
    const railBox = await page.locator(".toolrail").boundingBox();
    const topbarBox = await page.locator("header").first().boundingBox();
    const hostBox = await page.locator(".sc-notify-host").boundingBox();
    expect(hostBox?.x ?? 0).toBeGreaterThanOrEqual((railBox?.x ?? 0) + (railBox?.width ?? 0));
    expect(hostBox?.y ?? 0).toBeGreaterThanOrEqual((topbarBox?.y ?? 0) + (topbarBox?.height ?? 0));
    const animationName = (): Promise<string> => bar.evaluate((el) => getComputedStyle(el, "::after").animationName);
    expect(await animationName()).toContain("sc-notify-slide");
    await page.getByLabel("Reduce motion").check();
    await expect(page.locator("html")).toHaveAttribute("data-reduced-motion", "");
    expect(await animationName()).toBe("none");
  } finally {
    release();
  }
});

test.describe("on a portrait tablet", () => {
  test.use({ viewport: { width: 834, height: 1194 } });

  test("a visible notice covers no control of a docked panel, on any of its tabs", async ({ page, account }) => {
    await enterFreshWorld(page, "Notice Cover World", account);
    // Hold the backup response so the progress notice stays on screen while it is measured.
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/admin/backup", async (route) => {
      await held;
      await route.continue();
    });
    try {
      await page.getByTestId("topbar-settings").click();
      await mainButton(page, "Back up now").click();
      await expect(page.locator(".sc-notify")).toBeVisible();
      const covered = (): Promise<string[]> =>
        page.evaluate(() => {
          const notices = [...document.querySelectorAll(".sc-notify")].map((n) => n.getBoundingClientRect());
          const hits: string[] = [];
          const controls = document.querySelectorAll(".dv-groupview button, .dv-groupview input, .dv-groupview select, .dv-groupview textarea, .dv-groupview summary, .dv-groupview a[href], .dv-groupview [role='tab'], .dv-groupview [role='combobox']");
          for (const el of controls) {
            const box = el.getBoundingClientRect();
            if (box.width === 0 || box.height === 0 || getComputedStyle(el).visibility === "hidden") continue;
            // A control scrolled out of its group's box is clipped away, so nothing of it is under the notice.
            const group = el.closest(".dv-groupview")!.getBoundingClientRect();
            if (box.bottom <= group.top || box.top >= group.bottom) continue;
            for (const n of notices) {
              if (Math.min(box.right, n.right) - Math.max(box.left, n.left) > 0.5 && Math.min(box.bottom, n.bottom) - Math.max(box.top, n.top) > 0.5) {
                hits.push((el.getAttribute("aria-label") ?? el.textContent ?? el.tagName).trim().slice(0, 40));
              }
            }
          }
          return hits;
        });
      // The settings panel's own tab, then the chat tab that docks beside it.
      expect(await covered()).toEqual([]);
      await page.getByRole("tab", { name: "Chat", exact: true }).first().click();
      await expect(page.locator("#chat-composer-input")).toBeVisible();
      expect(await covered()).toEqual([]);
    } finally {
      release();
    }
  });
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

  test("a 24px icon button has a 44px hit area while drawn at 24px", async ({ page }) => {
    await page.goto("/");
    const result = await page.evaluate(() => {
      const b = document.createElement("button");
      b.textContent = "x";
      b.style.cssText = "position:fixed;left:100px;top:100px;width:24px;height:24px;padding:0;min-height:0";
      document.body.appendChild(b);
      const r = b.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2 + 20, r.top + r.height / 2)?.closest("button") === b;
      b.remove();
      return { width: r.width, height: r.height, hit };
    });
    expect(result.width).toBe(24);
    expect(result.height).toBe(24);
    expect(result.hit).toBe(true);
  });

  test("a range input has a 44px hit area around its thin track", async ({ page }) => {
    await page.goto("/");
    const hit = await page.evaluate(() => {
      const input = document.createElement("input");
      input.type = "range";
      input.style.cssText = "position:fixed;left:100px;top:100px;width:200px";
      document.body.appendChild(input);
      const r = input.getBoundingClientRect();
      const found = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2 - 18) === input;
      input.remove();
      return found;
    });
    expect(hit).toBe(true);
  });

  test("a label wrapping a checkbox is at least 44px tall", async ({ page }) => {
    await page.goto("/");
    const height = await page.evaluate(() => {
      const label = document.createElement("label");
      label.innerHTML = '<input type="checkbox"> Label text';
      document.body.appendChild(label);
      const h = label.getBoundingClientRect().height;
      label.remove();
      return h;
    });
    expect(height).toBeGreaterThanOrEqual(44);
  });

  test("selects and text fields are at least 44px tall", async ({ page }) => {
    await page.goto("/");
    for (const html of ["<select><option>a</option></select>", '<input type="text">']) {
      const box = await probeElement(page, html);
      expect(parseFloat(box.height)).toBeGreaterThanOrEqual(44);
    }
  });

  test("a file button is at least 44px tall", async ({ page }) => {
    await page.goto("/");
    const fb = await probeElement(page, '<input type="file">', "::file-selector-button");
    expect(parseFloat(fb.height)).toBeGreaterThanOrEqual(44);
  });

  test("the actors, conditions and factions panels keep their fields at least 44px tall", async ({ page, account }) => {
    await enterFreshWorld(page, `Touch Panels ${Date.now().toString(36)}`, account);
    const targets: [string, string[]][] = [
      ["actors:panel", [".actors .actor-search", ".actors form input", ".actors form .field:has-text(\"Visual\") .sc-select"]],
      ["conditions:panel", [".conditions input"]],
      ["factions:panel", [".factions input"]],
    ];
    for (const [panelId, selectors] of targets) {
      await page.getByTestId("launcher-trigger").click();
      await page.getByTestId(`launcher-item-${panelId}`).click();
      for (const selector of selectors) {
        const box = await page.locator(selector).first().boundingBox();
        expect(box, selector).not.toBeNull();
        expect(box!.height, selector).toBeGreaterThanOrEqual(44);
      }
    }
    await page.getByTestId("launcher-trigger").click();
    await page.getByTestId("launcher-item-actors:panel").click();
    const facing = page.locator(".actors form .facing-vision");
    await facing.getByTestId("facing-enabled").check();
    const arc = await facing.getByTestId("facing-arc").boundingBox();
    expect(arc!.height, "facing arc").toBeGreaterThanOrEqual(44);
  });

  test("the status bar's buttons are 44px tall and sit fully inside the status bar row", async ({ page, account }) => {
    await enterFreshWorld(page, `Touch Status Bar ${Date.now().toString(36)}`, account);
    const button = await page.getByTestId("audio-unlock").boundingBox();
    const row = await page.locator("footer.statusbar").boundingBox();
    expect(button).not.toBeNull();
    expect(row).not.toBeNull();
    expect(button!.height).toBeGreaterThanOrEqual(44);
    expect(button!.y).toBeGreaterThanOrEqual(row!.y - 0.5);
    expect(button!.y + button!.height).toBeLessThanOrEqual(row!.y + row!.height + 0.5);
  });

  test.describe("on a phone-width viewport (compact layout)", () => {
    test.use({ viewport: { width: 360, height: 740 } });

    test("the status bar's buttons are 44px tall and sit fully inside the status bar row", async ({ page, account }) => {
      await enterFreshWorld(page, `Touch Compact Status Bar ${Date.now().toString(36)}`, account);
      expect(await page.locator(".layout.compact").count()).toBe(1);
      const button = await page.getByTestId("audio-unlock").boundingBox();
      const row = await page.locator("footer.statusbar").boundingBox();
      expect(button).not.toBeNull();
      expect(row).not.toBeNull();
      expect(button!.height).toBeGreaterThanOrEqual(44);
      expect(button!.y).toBeGreaterThanOrEqual(row!.y - 0.5);
      expect(button!.y + button!.height).toBeLessThanOrEqual(row!.y + row!.height + 0.5);
    });
  });
});

test("skip links reach the map, the panels and chat", async ({ page, account }) => {
  await enterFreshWorld(page, `Skip Links ${Date.now().toString(36)}`, account);
  await openPanel(page, "chat:panel");
  await expect(page.locator("#sc-chat")).toBeVisible();
  // A reload resets the sequential-focus starting point to the top of the document; the panel
  // layout persists per world, so chat is still open.
  await page.reload();
  await expect(page.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
  await expect(page.locator("#sc-chat")).toBeVisible();
  const labels = ["Skip to map", "Skip to panels", "Skip to chat"];
  for (const label of labels) {
    await page.keyboard.press("Tab");
    const link = page.getByRole("link", { name: label });
    await expect(link).toBeFocused();
    const target = (await link.getAttribute("href"))!.slice(1);
    expect(await page.evaluate((id) => document.getElementById(id) !== null, target)).toBe(true);
  }
});

test("Tab moves group to group", async ({ page, account }) => {
  await enterFreshWorld(page, `Tab Groups ${Date.now().toString(36)}`, account);
  await openPanel(page, "chat:panel");
  await expect(page.locator("#sc-chat")).toBeVisible();
  // A reload resets the sequential-focus starting point to the top of the document.
  await page.reload();
  await expect(page.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
  await expect(page.locator("#sc-chat")).toBeVisible();
  const limit = 60;
  const visited: string[] = [];
  let stops = 0;
  for (; stops < limit; stops += 1) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(() => {
      const el = document.activeElement;
      if (el === null || el === document.body) return null;
      return `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}[${el.getAttribute("data-testid") ?? el.getAttribute("aria-label") ?? el.className}]`;
    });
    if (stop === null) break;
    visited.push(stop);
  }
  expect(stops, "Tab never left the page within the limit").toBeLessThan(limit);
  // The three skip links count as stops; each control group is one stop.
  expect(stops, visited.join(" > ")).toBeLessThanOrEqual(16);
});
