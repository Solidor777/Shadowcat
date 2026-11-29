import { expect } from "@playwright/test";
import { SEED_ACCOUNTS, SEED_NAMES, seedWorld } from "../../e2e-support/ux-walk/seed-world";
import { enterWorldSteps, openPanelSteps } from "../../e2e-support/ux-walk/steps";
import { test } from "../../e2e-support/ux-walk/walk-fixture";

// The GM rearranges panels: opens notes from the launcher (it joins the chat dock group as a tab),
// switches between the chat and notes tabs, floats notes, moves the floating window, resizes the
// dock split, docks it back and closes it. The seeded world uses the default panel layout.

test.use({ walkServerKind: "seeded" });

test("rest-panels", async ({ openWalk, walkServer }) => {
  await seedWorld(walkServer.url);
  const session = await openWalk("gm");
  const page = session.page;
  await enterWorldSteps(session, SEED_ACCOUNTS.gm, SEED_NAMES.world);

  const notesPanel = page.getByTestId("notes-panel");
  const notesDeps = (await notesPanel.isVisible()) ? [] : ["open-notes"];
  await openPanelSteps(session, "notes:panel", "open-notes", notesPanel);
  // Chat is docked in the default layout and notes joins its group as the active tab, so chat is
  // reached through its tab; the launcher item would toggle it closed.
  const chatPanel = page.locator('[data-tour="chat.panel"]');
  const notesTab = page.locator(".dv-tab").filter({ hasText: "Notes" });
  const chatTab = page.locator(".dv-tab").filter({ hasText: "Chat" });
  await session.step("switch-to-chat-tab", (io) => io.tap(chatTab), chatPanel, { dependsOn: notesDeps });
  await session.step("switch-to-notes-tab", (io) => io.tap(notesTab), notesPanel, {
    dependsOn: ["switch-to-chat-tab"],
  });

  // The menu and close buttons sit in the header of the group that holds the active tab, not in the tab.
  const notesGroup = page.locator(".dv-groupview", { has: notesTab });
  const floating = page.getByRole("dialog", { name: /Notes — floating window/ });
  await session.step(
    "pop-out-panel",
    async (io) => {
      await io.tap(notesGroup.locator(".sc-group-menu-btn"));
      await io.tap(page.getByTestId("panel-menu-float"));
    },
    floating,
    { dependsOn: notesDeps },
  );

  let floatingBefore = { x: 0, y: 0 };
  await session.step(
    "move-floating-panel",
    async (io) => {
      const box = await floating.boundingBox();
      floatingBefore = { x: box?.x ?? 0, y: box?.y ?? 0 };
      await io.drag(floating.locator(".dv-void-container"), { x: 700, y: 300 });
    },
    async () => {
      await expect.poll(async () => (await floating.boundingBox())?.x ?? 0).not.toBe(floatingBefore.x);
    },
    { dependsOn: ["pop-out-panel"] },
  );

  const sash = page.locator(".dv-sash").first();
  let sashBefore = 0;
  await session.step(
    "resize-split",
    async (io) => {
      const box = await sash.boundingBox();
      sashBefore = box?.x ?? 0;
      await io.drag(sash, { x: sashBefore - 150, y: (box?.y ?? 0) + 200 });
    },
    async () => {
      await expect.poll(async () => (await sash.boundingBox())?.x ?? 0).not.toBe(sashBefore);
    },
    { dependsOn: notesDeps },
  );

  await session.step(
    "dock-panel-back",
    async (io) => {
      await io.tap(floating.getByRole("button", { name: "Panel options" }));
      await io.tap(page.getByTestId("panel-menu-dockRight"));
    },
    async () => {
      await expect(floating).toBeHidden();
      await expect(notesTab).toBeVisible();
    },
    { dependsOn: ["pop-out-panel"] },
  );

  await session.step(
    "close-panel",
    async (io) => {
      await io.tap(notesGroup.locator(".sc-group-close-btn"));
    },
    async () => {
      await expect(notesTab).toBeHidden();
    },
    { dependsOn: ["dock-panel-back"] },
  );

  session.note("reset-layout: the launcher menu's Reset layout item restores the default arrangement; no step in this flow taps it");
});
