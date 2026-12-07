import { expect } from "@playwright/test";
import { SEED_ACCOUNTS, SEED_NAMES, seedWorld } from "../../e2e-support/ux-walk/seed-world";
import { enterWorldSteps, openPanelSteps, showPanelSteps } from "../../e2e-support/ux-walk/steps";
import { test } from "../../e2e-support/ux-walk/walk-fixture";

// The GM (a server admin) walks the settings panels: the profile and theme in the settings panel,
// one combat rule in the game settings panel, then the keyboard shortcuts. Each section is always
// rendered inside its panel, so no step opens a section; a control below the panel edge records
// a blocked step because neither panel scrolls.

/** The accessible name of the theme select. */
const THEME_LABEL = "Theme";

/** The theme the walk switches to; the default theme is the dark one. */
const THEME_LIGHT = "Slate (light)";

/** The key the walk binds to the first shortcut. */
const REBIND_KEY = "F8";

test.use({ walkServerKind: "seeded" });

test("rest-settings-keys", async ({ openWalk, walkServer }) => {
  await seedWorld(walkServer.url);
  const session = await openWalk("gm");
  const page = session.page;
  await enterWorldSteps(session, SEED_ACCOUNTS.gm, SEED_NAMES.world);

  // Settings panel: profile and theme.
  const settingsPanel = page.locator('[data-tour="settings.panel"]');
  const settingsDeps = (await settingsPanel.isVisible()) ? [] : ["open-settings"];
  await openPanelSteps(session, "settings:panel", "open-settings", settingsPanel);

  session.note("open-profile-section: no such control; the profile form is always shown inside the settings panel");
  session.note("type-display-name: no such control; the profile form has colour and pronouns fields but no display name field");
  // The profile save answers with no visible sign; its request is the only signal.
  let profileSaved: Promise<boolean> = Promise.resolve(false);
  await session.step(
    "save-profile",
    (io) => {
      // A wait that never sees the request (the tap was blocked) resolves false instead of rejecting at teardown.
      profileSaved = page
        .waitForResponse((response) => response.url().includes("/api/account/profile") && response.request().method() === "PUT")
        .then((response) => response.ok(), () => false);
      return io.tap(settingsPanel.locator(".profile").getByRole("button", { name: "Save", exact: true }));
    },
    async () => {
      expect(await profileSaved).toBe(true);
    },
    { dependsOn: settingsDeps },
  );
  session.note("save-profile: the panel shows no confirmation after the save; the check is the profile request's answer");

  const themeSelect = settingsPanel.getByRole("button", { name: THEME_LABEL, exact: true });
  await session.step(
    "change-theme",
    (io) => io.choose(themeSelect, THEME_LIGHT),
    async () => {
      await expect
        .poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue("color-scheme")))
        .toBe("light");
    },
    { dependsOn: settingsDeps },
  );

  // Game settings panel: combat rules.
  const gamePanel = page.getByRole("region", { name: "game-settings:panel", exact: true });
  const gameDeps = (await gamePanel.isVisible()) ? [] : ["open-game-settings"];
  await openPanelSteps(session, "game-settings:panel", "open-game-settings", gamePanel);
  session.note("open-combat-settings: no such control; the combat rules are a fieldset inside the game settings panel");
  // The panel lists Effect cleanup twice, in the combat rules group and in the overrides group; the world setting is the combat rules one.
  const cleanup = gamePanel.getByRole("group").filter({ hasText: "Combat rules" }).getByRole("button", { name: "Effect cleanup", exact: true });
  await session.step(
    "toggle-a-setting",
    (io) => io.choose(cleanup, "On"),
    async () => {
      await expect(
        gamePanel
          .getByTestId("combat-tracker-effective-rules")
          .getByRole("row")
          .filter({ hasText: "combat.effectCleanup" })
          .getByRole("cell")
          .last(),
      ).toHaveText("World setting");
    },
    { dependsOn: gameDeps },
  );

  // Keyboard shortcuts, a section of the settings panel.
  session.note("open-keybindings: no such control; the shortcuts are a section of the settings panel, not a view of their own");
  // The game settings panel opened last and covers the settings panel, so the settings panel is brought forward again.
  const settingsAgainDeps = await showPanelSteps(session, "settings:panel", "show-settings", settingsPanel);
  const keyRow = settingsPanel.locator(".keybindings .row").first();
  const combo = keyRow.locator(".combo");
  const comboBefore = { text: "" };
  let rebound = false;
  if (session.profile.input === "pointer") {
    await session.step(
      "rebind-action",
      async (io) => {
        comboBefore.text = (await combo.textContent())?.trim() ?? "";
        await io.tap(keyRow.getByRole("button", { name: /^Change shortcut for / }));
        await expect(combo).toContainText("Press a key");
        await io.press(REBIND_KEY);
      },
      async () => {
        await expect(combo).not.toContainText("Press a key");
        await expect(combo).not.toHaveText(comboBefore.text);
      },
      { dependsOn: settingsAgainDeps },
    );
    rebound = true;
  } else {
    session.note("rebind-action: desktop only");
  }
  await session.step(
    "reset-keybinding",
    (io) => io.tap(keyRow.getByRole("button", { name: /^Clear shortcut for / })),
    async () => {
      await expect(combo).toHaveText("Unbound");
    },
    { dependsOn: rebound ? ["rebind-action"] : settingsAgainDeps },
  );
});
