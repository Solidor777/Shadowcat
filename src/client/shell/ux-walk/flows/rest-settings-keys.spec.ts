import { expect } from "@playwright/test";
import { SEED_ACCOUNTS, SEED_NAMES, seedWorld } from "../../e2e-support/ux-walk/seed-world";
import { enterWorldSteps, openPanelSteps, openSettingsPageSteps, showPanelSteps } from "../../e2e-support/ux-walk/steps";
import { test } from "../../e2e-support/ux-walk/walk-fixture";

// The GM (a server admin) walks the settings panels: the profile and theme in the settings panel,
// one combat rule in the game settings panel, then the keyboard shortcuts. Each control lies on one
// page of its panel, which the walk opens first.

/** The accessible name of the theme select, which reads its label and then the chosen theme. */
const THEME_BUTTON = /^Theme: /;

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

  const accountSteps = await openSettingsPageSteps(session, settingsPanel, "account", "Account", "open-account", settingsDeps);
  session.note("type-display-name: no such control; the profile form has colour and pronouns fields but no display name field");
  const profile = settingsPanel.locator(".profile");
  await session.step(
    "save-profile",
    (io) => io.tap(profile.getByRole("button", { name: "Save", exact: true })),
    async () => {
      await expect(profile.getByRole("status")).toHaveText("Saved");
    },
    { dependsOn: accountSteps },
  );

  const appearanceSteps = await openSettingsPageSteps(session, settingsPanel, "appearance", "Appearance", "open-appearance", settingsDeps);
  const themeSelect = settingsPanel.getByRole("button", { name: THEME_BUTTON });
  await session.step(
    "change-theme",
    (io) => io.choose(themeSelect, THEME_LIGHT),
    async () => {
      await expect
        .poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue("color-scheme")))
        .toBe("light");
    },
    { dependsOn: appearanceSteps },
  );

  // Game settings panel: combat rules.
  const gamePanel = page.getByRole("region", { name: "game-settings:panel", exact: true });
  const gameDeps = (await gamePanel.isVisible()) ? [] : ["open-game-settings"];
  await openPanelSteps(session, "game-settings:panel", "open-game-settings", gamePanel);
  const combatSteps = await openSettingsPageSteps(session, gamePanel, "combat", "Combat", "open-combat", gameDeps);
  const cleanup = gamePanel.getByRole("button", { name: /^Effect cleanup: / });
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
    { dependsOn: combatSteps },
  );

  // Keyboard shortcuts, a page of the settings panel.
  // The game settings panel opened last and covers the settings panel, so the settings panel is brought forward again.
  const settingsAgainDeps = await showPanelSteps(session, "settings:panel", "show-settings", settingsPanel);
  const keysSteps = await openSettingsPageSteps(session, settingsPanel, "keys", "Shortcuts", "open-shortcuts", settingsAgainDeps);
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
      { dependsOn: keysSteps },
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
    { dependsOn: rebound ? ["rebind-action"] : keysSteps },
  );
});
