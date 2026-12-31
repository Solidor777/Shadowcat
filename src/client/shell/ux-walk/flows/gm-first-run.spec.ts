import { errors } from "@playwright/test";
import type { Locator } from "@playwright/test";
import { stageHost, openPanelSteps, STAGE_READY_TIMEOUT_MS } from "../../e2e-support/ux-walk/steps";
import { test, expect } from "../../e2e-support/ux-walk/walk-fixture";

// The first-run story of a new host on a fresh server: create the admin, read the welcome screen,
// log in, create a world, meet the tour offer, then add accounts and an invite from the settings
// panel. The server has no seeded admin and the tour offers are on.

/** The administrator the setup form creates. */
const ADMIN = { username: "ux-first-gm", password: "pw-ux-walk-first" };

/** The name of the world the administrator creates. */
const WORLD_NAME = "First Run World";

/** The password both new player accounts share. */
const PLAYER_PASSWORD = "pw-ux-walk-player";

/** The first new player account. */
const PLAYER_A = "ux-new-player-a";

/** The second new player account. */
const PLAYER_B = "ux-new-player-b";

/** The most tour steps the walk advances one at a time before it finishes the tour. */
const MAX_NAMED_NEXT_STEPS = 4;

/**
 * Builds a step's feedback: it resolves once the field holds the given text.
 * @param field The text field.
 * @param value The text the field must hold.
 * @returns The feedback function a step waits on.
 * @example
 * ```ts
 * declare const field: import("@playwright/test").Locator;
 * const feedback = hasValue(field, "ux-first-gm");
 * ```
 */
function hasValue(field: Locator, value: string): () => Promise<void> {
  return async () => {
    await expect(field).toHaveValue(value);
  };
}

/** How often the spotlight's box is sampled while it settles, in milliseconds. */
const SPOTLIGHT_SAMPLE_MS = 250;

/** How long the walk waits for the tour spotlight to stop moving, in milliseconds. */
const SPOTLIGHT_SETTLE_TIMEOUT_MS = 5_000;

/**
 * Builds a step's feedback: it resolves once the spotlight, when one is shown, has stopped moving
 * between two samples, so the step's screenshot shows it on its target.
 * @param spotlight The tour spotlight.
 * @returns The feedback function a step waits on.
 * @example
 * ```ts
 * declare const spotlight: import("@playwright/test").Locator;
 * const feedback = spotlightSettled(spotlight);
 * ```
 */
function spotlightSettled(spotlight: Locator): () => Promise<void> {
  return async () => {
    if ((await spotlight.count()) === 0) return;
    let last = "";
    await expect
      .poll(
        async () => {
          const now = JSON.stringify(await spotlight.boundingBox());
          const settled = now === last;
          last = now;
          return settled;
        },
        { intervals: [SPOTLIGHT_SAMPLE_MS], timeout: SPOTLIGHT_SETTLE_TIMEOUT_MS },
      )
      .toBe(true);
  };
}

/** How long the walk waits for the tour hint to appear, in milliseconds. */
const HINT_WAIT_MS = 5_000;

test.use({ walkServerKind: "empty-with-tours" });

test("gm-first-run", async ({ openWalk }) => {
  const session = await openWalk("gm");
  const page = session.page;
  const username = page.getByLabel("Username");
  const password = page.getByLabel("Password", { exact: true });
  const confirm = page.getByLabel("Confirm password");

  await session.step("open-app", async () => { await page.goto("/"); }, page.getByRole("button", { name: "Create admin" }));
  await session.step("type-admin-name", (io) => io.typeInto(username, ADMIN.username), hasValue(username, ADMIN.username));
  await session.step("type-admin-password", (io) => io.typeInto(password, ADMIN.password), hasValue(password, ADMIN.password));
  await session.step("type-admin-confirm", (io) => io.typeInto(confirm, ADMIN.password), hasValue(confirm, ADMIN.password));
  await session.step(
    "create-admin",
    (io) => io.tap(page.getByRole("button", { name: "Create admin" })),
    page.getByTestId("entry-welcome"),
  );
  await session.step(
    "continue-from-welcome",
    (io) => io.tap(page.getByTestId("entry-welcome").getByRole("button", { name: "Continue" })),
    page.getByRole("button", { name: "Sign in" }),
  );
  await session.step("type-username", (io) => io.typeInto(username, ADMIN.username), hasValue(username, ADMIN.username));
  await session.step("type-password", (io) => io.typeInto(password, ADMIN.password), hasValue(password, ADMIN.password));
  const worldName = page.getByLabel("Name", { exact: true });
  await session.step("log-in", (io) => io.tap(page.getByRole("button", { name: "Sign in" })), worldName);
  await session.step("type-world-name", (io) => io.typeInto(worldName, WORLD_NAME), hasValue(worldName, WORLD_NAME));
  await session.step("create-world", (io) => io.tap(page.getByRole("button", { name: "Create world" })), async () => {
    await expect(stageHost(page)).toHaveAttribute("data-render-ready", "true", { timeout: STAGE_READY_TIMEOUT_MS });
  });

  const offer = page.getByTestId("tour-offer");
  await session.step("see-tour-offer", async () => undefined, offer);
  const card = page.getByTestId("tour-card");
  await session.step("start-tour", (io) => io.tap(page.getByTestId("tour-offer-start")), card);

  const startedTour = session.lastOutcome === "ok";
  const count = page.getByTestId("tour-count");
  const next = page.getByTestId("tour-next");
  const overlay = page.getByTestId("tour-overlay");
  const settled = spotlightSettled(page.getByTestId("tour-spotlight"));
  let total = 0;
  if (startedTour) {
    const parsed = /of (\d+)/.exec(await count.innerText());
    if (parsed === null) throw new Error("the tour count text does not name the number of steps");
    total = Number(parsed[1]);
  }
  const named = Math.max(0, Math.min(MAX_NAMED_NEXT_STEPS, total - 1));
  for (let shown = 1; shown <= named; shown += 1) {
    await session.step(
      `tour-next-${shown}`,
      (io) => io.tap(next),
      async () => {
        await expect(count).toContainText(`Step ${shown + 1} of ${total}`);
        await settled();
      },
      { dependsOn: ["start-tour"] },
    );
  }
  await session.step(
    "finish-tour",
    async (io) => {
      // The taps left to reach "Done" from the step after the named ones.
      for (let left = total - named; left > 0 && (await overlay.isVisible()); left -= 1) await io.tap(next);
    },
    async () => {
      await expect(overlay).toHaveCount(0);
    },
    { dependsOn: ["start-tour"] },
  );

  const hint = page.getByTestId("tour-hint");
  await session.step(
    "dismiss-tour-hint",
    async (io) => {
      try {
        await hint.waitFor({ state: "visible", timeout: HINT_WAIT_MS });
      } catch (error) {
        if (!(error instanceof errors.TimeoutError)) throw error;
        session.note("dismiss-tour-hint: the hint did not appear after the tour");
        return;
      }
      await io.tap(page.getByTestId("tour-hint-dismiss"));
    },
    async () => {
      await expect(hint).toHaveCount(0);
    },
    { dependsOn: ["start-tour"] },
  );

  const settings = page.locator('[data-tour="settings.panel"]');
  // The panel-opening steps record nothing when the panel is already open.
  const settingsDeps = (await settings.isVisible()) ? [] : ["open-settings"];
  await openPanelSteps(session, "settings:panel", "open-settings", settings);

  const accountName = page.getByLabel("Username", { exact: true });
  const accountPassword = page.getByLabel("Password", { exact: true });
  const createAccount = page.getByRole("button", { name: "Create account" });
  await session.step(
    "type-account-name",
    (io) => io.typeInto(accountName, PLAYER_A),
    hasValue(accountName, PLAYER_A),
    { dependsOn: settingsDeps },
  );
  await session.step(
    "type-account-password",
    (io) => io.typeInto(accountPassword, PLAYER_PASSWORD),
    hasValue(accountPassword, PLAYER_PASSWORD),
    { dependsOn: settingsDeps },
  );
  await session.step("create-account", (io) => io.tap(createAccount), page.getByText(`Created account ${PLAYER_A}.`).and(page.locator(":not([aria-live])")), {
    dependsOn: ["type-account-name", "type-account-password"],
  });
  await session.step(
    "create-second-account",
    async (io) => {
      await io.typeInto(accountName, PLAYER_B);
      await io.typeInto(accountPassword, PLAYER_PASSWORD);
      await io.tap(createAccount);
    },
    page.getByText(`Created account ${PLAYER_B}.`).and(page.locator(":not([aria-live])")),
    { dependsOn: ["create-account"] },
  );

  const createInvite = page.getByRole("button", { name: "Create invite" }).and(page.locator(":not(.sc-empty-state-action)"));
  const invitesTitle = page.getByRole("heading", { name: "Invites", exact: true });
  // The heading is not a control: a touch tap on it snaps to the section's summary just above it and
  // collapses the section, so the step only checks the invites section is shown.
  await session.step("open-members", async () => undefined, invitesTitle, { dependsOn: settingsDeps });
  await session.step("create-invite", (io) => io.tap(createInvite), page.getByLabel("Code", { exact: true }), {
    dependsOn: ["open-members"],
  });
  session.note(
    "seat-existing-account: no such control; the settings panel seats a player only through an invite code " +
      "the player redeems from their own login",
  );
  await session.step("view-member-list", async () => undefined, page.getByRole("heading", { name: "Members", exact: true }), {
    dependsOn: ["open-members"],
  });
});
