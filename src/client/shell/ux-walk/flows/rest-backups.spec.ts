import { expect } from "@playwright/test";
import { SEED_ACCOUNTS, SEED_NAMES, seedWorld } from "../../e2e-support/ux-walk/seed-world";
import { enterWorldSteps, openPanelSteps } from "../../e2e-support/ux-walk/steps";
import { test } from "../../e2e-support/ux-walk/walk-fixture";

// The GM (a server admin) walks the backups section of the settings panel: takes a backup, opens
// and cancels its restore confirmation, then deletes it. Every action acts on the walk's own
// throwaway server data folder. The section is always rendered inside the settings panel, so no
// step opens it; a control below the panel edge records a blocked step because the panel does
// not scroll.

test.use({ walkServerKind: "seeded" });

test("rest-backups", async ({ openWalk, walkServer }) => {
  await seedWorld(walkServer.url);
  const session = await openWalk("gm");
  const page = session.page;
  await enterWorldSteps(session, SEED_ACCOUNTS.gm, SEED_NAMES.world);

  const settingsPanel = page.locator('[data-tour="settings.panel"]');
  const settingsDeps = (await settingsPanel.isVisible()) ? [] : ["open-settings"];
  await openPanelSteps(session, "settings:panel", "open-settings", settingsPanel);
  session.note("open-backups: no such control; the backups section is always shown inside the settings panel");

  const restoreRow = settingsPanel.getByRole("button", { name: /^Restore the backup from / });
  const deleteRow = settingsPanel.getByRole("button", { name: /^Delete the backup from / });
  const dialog = page.getByTestId("confirm-dialog");
  await session.step(
    "create-backup",
    (io) => io.tap(settingsPanel.getByRole("button", { name: "Back up now", exact: true }).and(page.locator(":not(.sc-empty-state-action)"))),
    restoreRow.first(),
    { dependsOn: settingsDeps },
  );
  await session.step(
    "open-restore",
    (io) => io.tap(restoreRow.first()),
    dialog,
    { dependsOn: ["create-backup"] },
  );
  await session.step(
    "cancel-restore",
    (io) => io.tap(page.getByTestId("confirm-dialog-cancel")),
    async () => {
      await expect(dialog).toBeHidden();
      await expect(restoreRow.first()).toBeVisible();
    },
    { dependsOn: ["open-restore"] },
  );
  await session.step(
    "delete-backup",
    (io) => io.tap(deleteRow.first()),
    dialog,
    { dependsOn: ["create-backup"] },
  );
  await session.step(
    "confirm-delete-backup",
    (io) => io.tap(page.getByTestId("confirm-dialog-confirm")),
    async () => {
      await expect(dialog).toBeHidden();
      await expect(deleteRow).toHaveCount(0);
      await expect(settingsPanel.getByText("No backups yet.")).toBeVisible();
    },
    { dependsOn: ["delete-backup"] },
  );
});
