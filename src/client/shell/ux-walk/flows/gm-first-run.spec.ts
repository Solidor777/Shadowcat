import { stageHost, openPanelSteps } from "../../e2e-support/ux-walk/steps";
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

test.use({ walkServerKind: "empty-with-tours" });

test("gm-first-run", async ({ openWalk }) => {
  const session = await openWalk("gm");
  const page = session.page;
  const username = page.getByLabel("Username");
  const password = page.getByLabel("Password");

  await session.step("open-app", async () => { await page.goto("/"); }, page.getByRole("button", { name: "Create admin" }));
  await session.step("type-admin-name", (io) => io.typeInto(username, ADMIN.username), async () => {
    await expect(username).toHaveValue(ADMIN.username);
  });
  await session.step("type-admin-password", (io) => io.typeInto(password, ADMIN.password), async () => {
    await expect(password).toHaveValue(ADMIN.password);
  });
  await session.step(
    "create-admin",
    (io) => io.tap(page.getByRole("button", { name: "Create admin" })),
    page.getByTestId("entry-welcome"),
  );
  await session.step(
    "continue-from-welcome",
    (io) => io.tap(page.getByTestId("entry-welcome").getByRole("button", { name: "Continue" })),
    page.getByRole("button", { name: "Log in" }),
  );
  await session.step("type-username", (io) => io.typeInto(username, ADMIN.username), async () => {
    await expect(username).toHaveValue(ADMIN.username);
  });
  await session.step("type-password", (io) => io.typeInto(password, ADMIN.password), async () => {
    await expect(password).toHaveValue(ADMIN.password);
  });
  const worldName = page.getByLabel("New world name");
  await session.step("log-in", (io) => io.tap(page.getByRole("button", { name: "Log in" })), worldName);
  await session.step("type-world-name", (io) => io.typeInto(worldName, WORLD_NAME), async () => {
    await expect(worldName).toHaveValue(WORLD_NAME);
  });
  await session.step("create-world", (io) => io.tap(page.getByRole("button", { name: "Create world" })), async () => {
    await expect(stageHost(page)).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });
  });

  const offer = page.getByTestId("tour-offer");
  await session.step("see-tour-offer", async () => undefined, offer);
  const card = page.getByTestId("tour-card");
  await session.step("start-tour", (io) => io.tap(page.getByTestId("tour-offer-start")), card);

  const count = page.getByTestId("tour-count");
  const total = Number(/of (\d+)/.exec(await count.innerText())?.[1] ?? "1");
  const next = page.getByTestId("tour-next");
  const overlay = page.getByTestId("tour-overlay");
  for (let shown = 1; shown <= Math.min(MAX_NAMED_NEXT_STEPS, total - 1); shown += 1) {
    await session.step(`tour-next-${shown}`, (io) => io.tap(next), async () => {
      await expect(count).toContainText(`Step ${shown + 1} of ${total}`);
    });
  }
  await session.step(
    "finish-tour",
    async (io) => {
      while (await overlay.isVisible()) await io.tap(next);
    },
    async () => {
      await expect(overlay).toHaveCount(0);
    },
  );

  const hint = page.getByTestId("tour-hint");
  const hintShown = await hint.waitFor({ state: "visible", timeout: 5_000 }).then(() => true, () => false);
  if (hintShown) {
    await session.step("dismiss-tour-hint", (io) => io.tap(page.getByTestId("tour-hint-dismiss")), async () => {
      await expect(hint).toHaveCount(0);
    });
  } else {
    session.note("dismiss-tour-hint: no hint was shown after the tour");
  }

  const settings = page.locator('[data-tour="settings.panel"]');
  await openPanelSteps(session, "settings:panel", "open-settings", settings);

  const accountName = page.getByLabel("Account name");
  const accountPassword = page.getByLabel("Password", { exact: true });
  const createAccount = page.getByRole("button", { name: "Create account" });
  await session.step(
    "type-account-name",
    (io) => io.typeInto(accountName, PLAYER_A),
    async () => {
      await expect(accountName).toHaveValue(PLAYER_A);
    },
    { dependsOn: ["open-settings"] },
  );
  await session.step(
    "type-account-password",
    (io) => io.typeInto(accountPassword, PLAYER_PASSWORD),
    async () => {
      await expect(accountPassword).toHaveValue(PLAYER_PASSWORD);
    },
    { dependsOn: ["open-settings"] },
  );
  await session.step("create-account", (io) => io.tap(createAccount), page.getByText(`Created account ${PLAYER_A}.`), {
    dependsOn: ["type-account-name", "type-account-password"],
  });
  await session.step(
    "create-second-account",
    async (io) => {
      await io.typeInto(accountName, PLAYER_B);
      await io.typeInto(accountPassword, PLAYER_PASSWORD);
      await io.tap(createAccount);
    },
    page.getByText(`Created account ${PLAYER_B}.`),
    { dependsOn: ["create-account"] },
  );

  const createInvite = page.getByRole("button", { name: "Create invite" });
  const invitesTitle = page.getByRole("heading", { name: "World invites" });
  await session.step("open-members", (io) => io.tap(invitesTitle), invitesTitle, { dependsOn: ["open-settings"] });
  await session.step("create-invite", (io) => io.tap(createInvite), page.getByLabel("Invite code"), {
    dependsOn: ["open-members"],
  });
  session.note(`seat-existing-account: no such control; the settings panel seats a player only through an invite code the player redeems from their own login`);
  await session.step("view-member-list", async () => undefined, page.getByRole("heading", { name: "Current members" }), {
    dependsOn: ["open-members"],
  });
});
