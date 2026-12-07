import { test, expect, mainButton, login, createAccount, openPanel, newE2EContext, DUAL_SESSION_TIMEOUT_MS } from "./fixtures";
import { pickDropdown } from "./dropdown-support";
import type { Browser, Page } from "@playwright/test";
import { COVER_PROFILES, CARDS, profileOptions, addTwoFloors, withHeldNotice, coveredControls, tourStepCover } from "./cover-support";

// First-use onboarding, against the `onboarding` project's server: it has NO seeded admin and the
// tour offers are on (every other e2e server runs with them off). The tests run in order on one
// server: the first creates the admin through the setup screen and reads the Welcome screen that
// follows, and the rest sign in as that admin to mint the fresh accounts they exercise, because a
// tour's done-state is stored per account and a reused account would start with it already set.

const ADMIN_NAME = "onboarding-admin";
const ADMIN_PASSWORD = "pw-onboarding-admin";
const MEMBER_PASSWORD = "pw-onboarding-member";

const VIEWPORT = { width: 1600, height: 1000 };
test.use({ viewport: VIEWPORT });

test.describe.configure({ mode: "serial" });

function stageHost(page: Page) {
  return page.locator(".stage-host");
}

/** Waits for the page to be inside a world's stage, entering the named world from the world list
 * when the page is showing that list instead (a reload lands on either).
 * @param page The page to drive.
 * @param worldName The world to enter when the list shows.
 */
async function reachStage(page: Page, worldName: string): Promise<void> {
  const listed = page.getByRole("button", { name: new RegExp(worldName) });
  await stageHost(page).or(listed).first().waitFor({ timeout: 30_000 });
  if (!(await stageHost(page).isVisible())) await listed.click();
  await expect(stageHost(page)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
}

/** Creates a world named `worldName` from the signed-in world list and enters it.
 * @param page The page to drive.
 * @param worldName The new world's name.
 */
async function createAndEnterWorld(page: Page, worldName: string): Promise<void> {
  await page.getByLabel("New world name").fill(worldName);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(stageHost(page)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
}

/** Has the admin create a plain account, in a context of its own that is closed afterwards.
 * @param browser The browser to mint the admin's context from.
 * @param baseURL The onboarding server's origin.
 * @param label A short label woven into the account name.
 * @param admin Whether the account is an administrator.
 * @returns The new account's username.
 */
async function mintAccount(browser: Browser, baseURL: string | undefined, label: string, admin = false): Promise<string> {
  const username = `${label}-${Date.now().toString(36)}`;
  const ctx = await newE2EContext(browser, { baseURL, viewport: VIEWPORT });
  try {
    const page = await ctx.newPage();
    await login(page, ADMIN_NAME, ADMIN_PASSWORD);
    await createAndEnterWorld(page, `Mint World ${username}`);
    await openPanel(page, "settings:panel");
    await createAccount(page, username, MEMBER_PASSWORD, { admin });
  } finally {
    await ctx.close();
  }
  return username;
}

/** Whether two page boxes share any area.
 * @param a The first box.
 * @param b The second box.
 * @returns True when the boxes overlap by more than a rounding sliver.
 * @example
 * ```ts
 * intersects({ x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 5, width: 10, height: 10 }); // true
 * ```
 */
function intersects(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return a.x + a.width > b.x + 0.5 && b.x + b.width > a.x + 0.5 && a.y + a.height > b.y + 0.5 && b.y + b.height > a.y + 0.5;
}

/** Asserts that a tour card shares no area with any visible notice.
 * @param page The page to measure.
 * @param testId The tour card's test id.
 * @example
 * ```ts
 * declare const page: import("@playwright/test").Page;
 * await expectClearOfNotices(page, "tour-offer");
 * ```
 */
async function expectClearOfNotices(page: Page, testId: string): Promise<void> {
  const card = await page.getByTestId(testId).boundingBox();
  expect(card, `${testId} is on screen`).not.toBeNull();
  const notices = page.locator(".sc-notify");
  const count = await notices.count();
  expect(count, "a notice is on screen").toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    const box = await notices.nth(i).boundingBox();
    expect(box).not.toBeNull();
    expect(intersects(card!, box!), `${testId} overlaps notice ${i} at ${JSON.stringify({ card, box })}`).toBe(false);
  }
}

test("setup creates the first admin, the Welcome screen follows, and the first world offers a tour that Turn off tours silences", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByLabel("Username").fill(ADMIN_NAME);
  // A short password and a mismatched confirmation each name their problem and hold Create admin.
  await page.getByLabel("Password", { exact: true }).fill("elevenchars");
  await expect(page.getByText("Too short")).toBeVisible();
  await page.getByLabel("Password", { exact: true }).fill(ADMIN_PASSWORD);
  await page.getByLabel("Confirm password").fill(`${ADMIN_PASSWORD}-x`);
  await expect(page.getByText("Does not match")).toBeVisible();
  await expect(page.getByRole("button", { name: "Create admin" })).toHaveAttribute("aria-disabled", "true");
  await page.getByLabel("Password", { exact: true }).fill(ADMIN_PASSWORD);
  await page.getByLabel("Confirm password").fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Create admin" }).click();

  // The Welcome screen shows between setup and login, with the hosting guide link.
  const welcome = page.getByTestId("entry-welcome");
  await expect(welcome).toBeVisible();
  await expect(welcome.getByRole("link", { name: "Read the hosting guide" })).toHaveAttribute("href", /hosting\.md$/);
  await welcome.getByRole("button", { name: "Continue" }).click();

  // Continue lands on the login form; the new admin signs in.
  await expect(welcome).toHaveCount(0);
  await page.getByLabel("Username").fill(ADMIN_NAME);
  await page.getByLabel("Password", { exact: true }).fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  const worldName = `Welcome World ${Date.now().toString(36)}`;
  await createAndEnterWorld(page, worldName);

  // A first-time GM in a fresh world is offered a tour; "Turn off tours" closes it for good.
  const offer = page.getByTestId("tour-offer");
  await expect(offer).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("tour-offer-never").click();
  await expect(offer).toHaveCount(0);
  // The offer's own text names Settings > Replay tours, so no second card follows.
  await expect(page.getByTestId("tour-hint")).toHaveCount(0);

  // Entering again must not offer one (the switch is stored on the account, not the session).
  await page.reload();
  await reachStage(page, worldName);
  // The positive control above proves an offer arrives within 15 s of a stage being ready when the
  // account has not switched them off, so a 3 s quiet period here is a real absence.
  await page.waitForTimeout(3_000);
  await expect(offer).toHaveCount(0);
});

test("a GM's Not now spends that tour's offer, and Start walks a tour whose finish moves the offer on", async ({
  page,
  browser,
}) => {
  test.setTimeout(DUAL_SESSION_TIMEOUT_MS);
  const baseURL = test.info().project.use.baseURL;
  const gmName = await mintAccount(browser, baseURL, "gm");
  const worldName = `Offer World ${Date.now().toString(36)}`;

  await login(page, gmName, MEMBER_PASSWORD);
  await createAndEnterWorld(page, worldName);

  // Not now records the offered tour as done, so the next session offers the next tour.
  const offer = page.getByTestId("tour-offer");
  await expect(offer).toBeVisible({ timeout: 15_000 });

  // On the expanded layout the offer stands in the stage canvas's bottom-right corner, 12 px from
  // each edge, so no tool and no top-bar control sits under it.
  const stageBox = await page.locator('[data-tour="stage.canvas"]').boundingBox({ timeout: 10_000 });
  const wideOffer = await offer.boundingBox({ timeout: 10_000 });
  expect(stageBox, "the stage canvas is on screen").not.toBeNull();
  expect(wideOffer, "the offer is on screen").not.toBeNull();
  expect(Math.abs(wideOffer!.x + wideOffer!.width - (stageBox!.x + stageBox!.width - 12))).toBeLessThanOrEqual(2);
  expect(Math.abs(wideOffer!.y + wideOffer!.height - (stageBox!.y + stageBox!.height - 12))).toBeLessThanOrEqual(2);

  // On a narrow screen the offer sits under the top bar, clear of the panel switcher tabs along the
  // bottom and of the chat composer, which the compact layout draws mid-screen.
  await page.setViewportSize({ width: 700, height: 900 });
  await expect(page.locator(".layout.compact")).toBeVisible();
  // The compact view opens on the first panel in its order (the tool options), so the chat tab is
  // chosen to bring the composer on screen.
  await page.getByRole("tab", { name: "Chat", exact: true }).click();
  const composer = page.locator("#chat-composer-input");
  await expect(composer).toBeVisible();
  const narrowOffer = await offer.boundingBox();
  const composerBox = await composer.boundingBox();
  const disjoint =
    (narrowOffer?.y ?? 0) + (narrowOffer?.height ?? 0) <= (composerBox?.y ?? 0) ||
    (composerBox?.y ?? 0) + (composerBox?.height ?? 0) <= (narrowOffer?.y ?? 0);
  expect(disjoint).toBe(true);
  const narrowStatusBar = await page.locator("div.statusbar").boundingBox();
  expect((narrowOffer?.y ?? 0) + (narrowOffer?.height ?? 0)).toBeLessThanOrEqual(narrowStatusBar?.y ?? 0);
  await page.setViewportSize(VIEWPORT);

  // Not now opens no second card: the offer's own text says where tours live.
  await expect(offer).toContainText("Replay tours");
  await page.getByTestId("tour-offer-later").click();
  await expect(offer).toHaveCount(0);
  await expect(page.getByTestId("tour-hint")).toHaveCount(0);
  await page.reload();
  await reachStage(page, worldName);
  await expect(offer).toBeVisible({ timeout: 15_000 });

  // Start opens the first step; the tour is walked to its last step and finished.
  await page.getByTestId("tour-offer-start").click();
  await expect(offer).toHaveCount(0);
  const card = page.getByTestId("tour-card");
  await expect(card).toBeVisible();
  const firstTitle = await card.getByRole("heading").innerText();
  const total = Number(/of (\d+)/.exec(await page.getByTestId("tour-count").innerText())?.[1]);
  expect(total).toBeGreaterThan(0);
  await expect(page.getByTestId("tour-count")).toContainText(`Step 1 of ${total}`);
  for (let step = 1; step < total; step++) {
    await page.getByTestId("tour-next").click();
    await expect(page.getByTestId("tour-count")).toContainText(`Step ${step + 1} of ${total}`);
  }
  await expect(page.getByTestId("tour-next")).toHaveText("Done");
  await page.getByTestId("tour-next").click();
  await expect(page.getByTestId("tour-overlay")).toHaveCount(0);

  // The finished tour is recorded: the next session offers a different one.
  await page.reload();
  await reachStage(page, worldName);
  await expect(offer).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("tour-offer-start").click();
  await expect(card).toBeVisible();
  const secondTitle = await card.getByRole("heading").innerText();
  expect(secondTitle).not.toBe(firstTitle);
  await page.getByTestId("tour-skip").click();
  await expect(page.getByTestId("tour-overlay")).toHaveCount(0);

  // A fresh GM is offered the scene tools tour (`scene-tools.intro`) among the first-use tours: its
  // opening step is the tool rail's. Each offered tour is started and skipped until that one's
  // opening step shows; every skip records the tour as done, so the offers run out if it never comes.
  const seen = [firstTitle, secondTitle];
  let sceneToolsOffered = seen.includes("The tool rail");
  for (let attempt = 0; attempt < 8 && !sceneToolsOffered; attempt++) {
    await page.reload();
    await reachStage(page, worldName);
    if (!(await offer.isVisible({ timeout: 5_000 }).catch(() => false))) break;
    await page.getByTestId("tour-offer-start").click();
    await expect(card).toBeVisible();
    const title = await card.getByRole("heading").innerText();
    seen.push(title);
    sceneToolsOffered = title === "The tool rail";
    await page.getByTestId("tour-skip").click();
    await expect(page.getByTestId("tour-overlay")).toHaveCount(0);
  }
  expect(sceneToolsOffered, `the offered tours opened on: ${seen.join(", ")}`).toBe(true);
});

test("a fresh GM world offers the tour first and shows the invite card only after the tour is skipped and its how-to card is closed", async ({ page, browser }) => {
  test.setTimeout(DUAL_SESSION_TIMEOUT_MS);
  const baseURL = test.info().project.use.baseURL;
  const gmName = await mintAccount(browser, baseURL, "invite-order");
  await login(page, gmName, MEMBER_PASSWORD);
  await createAndEnterWorld(page, `Invite Order World ${Date.now().toString(36)}`);

  // The offer is up and the invite card waits behind it.
  await expect(page.getByTestId("tour-offer")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("invite-prompt")).toHaveCount(0);

  // It keeps waiting while the tour runs, and appears once the tour is skipped.
  await page.getByTestId("tour-offer-start").click();
  await expect(page.getByTestId("tour-card")).toBeVisible();
  await expect(page.getByTestId("invite-prompt")).toHaveCount(0);
  await page.getByTestId("tour-skip").click();
  await expect(page.getByTestId("tour-overlay")).toHaveCount(0);
  // The how-to card is the next first-run card; the invite card waits for its Got it.
  await expect(page.getByTestId("tour-hint")).toBeVisible();
  await expect(page.getByTestId("invite-prompt")).toHaveCount(0);
  await page.getByTestId("tour-hint-dismiss").click();
  await expect(page.getByTestId("invite-prompt")).toBeVisible();
});

test("a GM replays the actors tour from the settings panel", async ({ page, browser }) => {
  test.setTimeout(DUAL_SESSION_TIMEOUT_MS);
  const gmName = await mintAccount(browser, test.info().project.use.baseURL, "actors");
  await login(page, gmName, MEMBER_PASSWORD);
  await createAndEnterWorld(page, `Actors Tour World ${Date.now().toString(36)}`);

  // The offer's toast is answered first so it never covers the panels the tour points at.
  await expect(page.getByTestId("tour-offer")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("tour-offer-later").click();

  await openPanel(page, "actors:panel");
  await openPanel(page, "settings:panel");
  await page.getByTestId("tour-replay-actors.intro").click();
  const card = page.getByTestId("tour-card");
  await expect(card).toContainText("The actors panel");
  await page.getByTestId("tour-next").click();
  await expect(card).toContainText("Search");
  await page.getByTestId("tour-next").click();
  await expect(card).toContainText("Actor list");
  // The quick-edit step needs a selected token, so it is skipped and the list step is the last.
  await expect(page.getByTestId("tour-next")).toHaveText("Done");
  await page.getByTestId("tour-next").click();
  await expect(page.getByTestId("tour-overlay")).toHaveCount(0);
});

test("replaying the actors tour while the actors panel is minimized opens the panel and shows the tour", async ({ page, browser }) => {
  test.setTimeout(DUAL_SESSION_TIMEOUT_MS);
  const gmName = await mintAccount(browser, test.info().project.use.baseURL, "actorsmin");
  await login(page, gmName, MEMBER_PASSWORD);
  await createAndEnterWorld(page, `Actors Min World ${Date.now().toString(36)}`);

  await expect(page.getByTestId("tour-offer")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("tour-offer-later").click();

  // Choosing the visible actors panel in the launcher minimizes it; Replay opens the tour's panel first.
  await openPanel(page, "actors:panel");
  await page.getByTestId("launcher-trigger").click();
  await page.getByTestId("launcher-item-actors:panel").click();
  await expect(page.locator('[data-panel="actors:panel"]')).toBeHidden();

  await openPanel(page, "settings:panel");
  await page.getByTestId("tour-replay-actors.intro").click();
  await expect(page.getByTestId("tour-card")).toContainText("The actors panel");
  await expect(page.locator('[data-panel="actors:panel"]')).toBeVisible();
  await expect(page.getByText("This tour has nothing to show on the current screen.")).toHaveCount(0);
});

test("an invited player is offered a tour and replays the chat tour from settings", async ({ page, browser }) => {
  test.setTimeout(DUAL_SESSION_TIMEOUT_MS);
  const baseURL = test.info().project.use.baseURL;
  const gmName = await mintAccount(browser, baseURL, "chatgm");
  const playerName = await mintAccount(browser, baseURL, "chatpl");
  const worldName = `Chat Tour World ${Date.now().toString(36)}`;

  // The GM creates the world and an invite for the player.
  const gm = page;
  await login(gm, gmName, MEMBER_PASSWORD);
  await createAndEnterWorld(gm, worldName);
  await openPanel(gm, "settings:panel");
  await pickDropdown(gm.getByLabel("Role", { exact: true }), { label: "player" });
  await mainButton(gm, "Create invite").click();
  const code = await gm.getByLabel("Code", { exact: true }).inputValue();
  expect(code.length).toBeGreaterThan(0);

  const playerCtx = await newE2EContext(browser, { baseURL, viewport: VIEWPORT });
  try {
    const player = await playerCtx.newPage();
    await login(player, playerName, MEMBER_PASSWORD);
    await player.getByLabel("Invite code").fill(code);
    await player.getByRole("button", { name: "Join with an invite code" }).click();
    await expect(stageHost(player)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

    // A first-time player is offered a tour too.
    const offer = player.getByTestId("tour-offer");
    await expect(offer).toBeVisible({ timeout: 15_000 });
    await player.getByTestId("tour-offer-later").click();

    // The chat tour is in the player's replay list and starts on the chat panel's own step.
    await openPanel(player, "settings:panel");
    await player.getByTestId("tour-replay-chat.intro").click();
    const card = player.getByTestId("tour-card");
    await expect(card).toContainText("The chat panel");
    await player.getByTestId("tour-next").click();
    await expect(card).toContainText("Channels");
    await player.getByTestId("tour-skip").click();
    await expect(player.getByTestId("tour-overlay")).toHaveCount(0);
  } finally {
    await playerCtx.close();
  }
});

test("the tour offer never overlaps a visible notice, on the wide and the narrow layout", async ({ page, browser }) => {
  test.setTimeout(DUAL_SESSION_TIMEOUT_MS);
  const baseURL = test.info().project.use.baseURL;
  const gmName = await mintAccount(browser, baseURL, "stackgm", true);
  await login(page, gmName, MEMBER_PASSWORD);
  await createAndEnterWorld(page, `Stack World ${Date.now().toString(36)}`);
  const offer = page.getByTestId("tour-offer");
  await expect(offer).toBeVisible({ timeout: 15_000 });

  // Hold the backup response so the progress notice stays on screen while the cards are measured.
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/admin/backup", async (route) => {
    await held;
    await route.continue();
  });
  try {
    await openPanel(page, "settings:panel");
    await mainButton(page, "Back up now").click();
    await expect(page.locator(".sc-notify")).toBeVisible();

    await expectClearOfNotices(page, "tour-offer");
    await page.setViewportSize({ width: 700, height: 900 });
    await expect(page.locator(".layout.compact")).toBeVisible();
    await expectClearOfNotices(page, "tour-offer");
    await page.setViewportSize(VIEWPORT);

    // Turn off tours closes the offer and opens no second card.
    await page.getByTestId("tour-offer-never").click();
    await expect(page.getByTestId("tour-offer")).toHaveCount(0);
    await expect(page.getByTestId("tour-hint")).toHaveCount(0);
  } finally {
    release();
  }
});

for (const profile of COVER_PROFILES) {
  test.describe(`on the ${profile} profile`, () => {
    test.use(profileOptions(profile));

    test("the tour offer and a notice cover no control of the page, and the invite card follows Turn off tours, on a scene with floors", async ({ page, browser }) => {
      test.setTimeout(DUAL_SESSION_TIMEOUT_MS);
      const baseURL = test.info().project.use.baseURL;
      const gmName = await mintAccount(browser, baseURL, "coverg", true);
      await login(page, gmName, MEMBER_PASSWORD);
      await createAndEnterWorld(page, `Cover World ${Date.now().toString(36)}`);
      await expect(page.getByTestId("tour-offer")).toBeVisible({ timeout: 15_000 });
      await addTwoFloors(page);
      await openPanel(page, "settings:panel");
      expect(await coveredControls(page, CARDS), "the offer alone").toEqual([]);
      await withHeldNotice(page, async () => {
        expect(await coveredControls(page, CARDS), "the offer with a notice").toEqual([]);
        await page.getByRole("tab", { name: "Chat", exact: true }).first().click({ timeout: 10_000 });
        await expect(page.locator("#chat-composer-input")).toBeVisible({ timeout: 10_000 });
        expect(await coveredControls(page, CARDS), "the offer with a notice, on the chat tab").toEqual([]);
        // Turn off tours closes the offer and opens no second card; the invite card follows.
        await page.getByTestId("tour-offer-never").click({ timeout: 10_000 });
        await expect(page.getByTestId("tour-hint")).toHaveCount(0);
        // The check closes the Levels editor's docked options panel before the invite shows, because with that panel
        // open the card (below the Open Scenes button) can cover its fields. That overlap is accepted: automatic
        // placement avoids screen edges only, not other panels.
        await page.getByRole("region", { name: "scene-tools:options" }).getByRole("button", { name: "Close", exact: true }).click({ timeout: 10_000 });
        // The invite card shows once the settings panel is out of the way: bring it forward, then minimize it.
        await openPanel(page, "settings:panel");
        await page.getByTestId("launcher-trigger").click({ timeout: 10_000 });
        await page.getByTestId("launcher-item-settings:panel").click({ timeout: 10_000 });
        await expect(page.getByTestId("invite-prompt")).toBeVisible({ timeout: 10_000 });
        await expectClearOfNotices(page, "invite-prompt");
        expect(await coveredControls(page, CARDS), "the invite card").toEqual([]);
      });
    });
  });
}

/** The profiles on which a panel starts closed, so replaying a panel's tour has to open it first. */
const CLOSED_PANEL_PROFILES = ["android-tablet", "ipad-portrait"] as const;

for (const profile of CLOSED_PANEL_PROFILES) {
  test.describe(`on the ${profile} profile, with the panel closed`, () => {
    test.use(profileOptions(profile));

    test("replaying the notes tour from Settings opens the notes panel and shows its first step", async ({ page, browser }) => {
      test.setTimeout(DUAL_SESSION_TIMEOUT_MS);
      const gmName = await mintAccount(browser, test.info().project.use.baseURL, "notesreplay");
      await login(page, gmName, MEMBER_PASSWORD);
      await createAndEnterWorld(page, `Notes Replay World ${Date.now().toString(36)}`);
      await expect(page.getByTestId("tour-offer")).toBeVisible({ timeout: 15_000 });
      await page.getByTestId("tour-offer-later").click();

      await openPanel(page, "settings:panel");
      await page.getByTestId("tour-replay-notes.intro").click();
      await expect(page.getByTestId("tour-card")).toBeVisible({ timeout: 10_000 });
      await expect(page.getByText("This tour has nothing to show on the current screen.")).toHaveCount(0);
    });
  });
}

/** The phone sizes the default card spots are checked on. */
const PHONES = [
  { id: "phone-390x844", viewport: { width: 390, height: 844 } },
  { id: "phone-412x915", viewport: { width: 412, height: 915 } },
];

for (const phone of PHONES) {
  test.describe(`on the ${phone.id} phone`, () => {
    test.use({ viewport: phone.viewport, hasTouch: true, isMobile: true });

    test("the tour offer covers no control and the invite card follows Turn off tours, one first-run card at a time", async ({ page, browser }) => {
      test.setTimeout(DUAL_SESSION_TIMEOUT_MS);
      const baseURL = test.info().project.use.baseURL;
      const gmName = await mintAccount(browser, baseURL, "phonegm", true);
      await login(page, gmName, MEMBER_PASSWORD);
      await createAndEnterWorld(page, `Phone World ${Date.now().toString(36)}`);
      await expect(page.locator(".layout.compact")).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId("tour-offer")).toBeVisible({ timeout: 15_000 });
      expect(await coveredControls(page, CARDS), "the offer").toEqual([]);
      await expect(page.getByTestId("invite-prompt")).toHaveCount(0);
      await page.getByTestId("tour-offer-never").tap({ timeout: 10_000 });
      await expect(page.getByTestId("tour-hint")).toHaveCount(0);
      await expect(page.getByTestId("invite-prompt")).toBeVisible({ timeout: 10_000 });
      expect(await coveredControls(page, CARDS), "the invite card").toEqual([]);
    });
  });
}


/** The phone sizes whose tour cards are measured against their own targets. */
for (const phone of PHONES) {
  test.describe(`tour cards on the ${phone.id} phone`, () => {
    test.use({ viewport: phone.viewport, hasTouch: true, isMobile: true });

    test("no built-in tour step's card covers its own target unless the target fills the screen", async ({ page, browser }) => {
      test.setTimeout(DUAL_SESSION_TIMEOUT_MS);
      const baseURL = test.info().project.use.baseURL;
      const gmName = await mintAccount(browser, baseURL, "tourgm", true);
      await login(page, gmName, MEMBER_PASSWORD);
      await createAndEnterWorld(page, `Tour Cover ${Date.now().toString(36)}`);
      await expect(page.locator(".layout.compact")).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId("tour-offer")).toBeVisible({ timeout: 15_000 });
      await page.getByTestId("tour-offer-later").tap({ timeout: 10_000 });
      await openPanel(page, "settings:panel");
      const ids = await page.locator("button[data-testid^='tour-replay-']").evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")!.slice("tour-replay-".length)));
      expect(ids.length).toBeGreaterThan(3);
      const covered: string[] = [];
      const unclearable: string[] = [];
      for (const id of ids) {
        await openPanel(page, "settings:panel");
        await page.getByTestId(`tour-replay-${id}`).tap({ timeout: 10_000 });
        // A panel tour has nothing to show while its panel is not the one the phone layout displays.
        if ((await page.getByTestId("tour-card").count()) === 0) continue;
        for (let step = 0; step < 12; step += 1) {
          await expect(page.getByTestId("tour-card")).toBeVisible({ timeout: 10_000 });
          const { card, target, area } = await tourStepCover(page);
          if (area > 0) {
            // A target that leaves less than a card's height free above and below it (a whole panel or the whole stage)
            // cannot be cleared; its card must then sit flush with the bottom edge, where it covers the least.
            const freeAbove = target?.top ?? 0;
            const freeBelow = page.viewportSize()!.height - ((target?.top ?? 0) + (target?.height ?? 0));
            const clearable = Math.max(freeAbove, freeBelow) >= card.height;
            const atBottom = page.viewportSize()!.height - (card.top + card.height) < 24;
            (clearable || !atBottom ? covered : unclearable).push(`${id} step ${step}`);
          }
          const last = (await page.getByTestId("tour-next").innerText()) === "Done";
          await page.getByTestId("tour-next").tap({ timeout: 10_000 });
          if (last) break;
        }
        await expect(page.getByTestId("tour-overlay")).toHaveCount(0, { timeout: 10_000 });
      }
      expect(covered, "tour steps whose card covers a target it could clear").toEqual([]);
      expect(unclearable, "tour steps whose target fills the screen").toEqual(["stage.intro step 0", "settings.intro step 0", "actors.intro step 0", "chat.intro step 0"]);
    });
  });
}
