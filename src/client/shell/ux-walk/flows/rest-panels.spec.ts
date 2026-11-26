import { expect } from "@playwright/test";
import { SEED_ACCOUNTS, SEED_NAMES, seedWorld } from "../../e2e-support/ux-walk/seed-world";
import { enterWorldSteps, openPanelSteps } from "../../e2e-support/ux-walk/steps";
import { test } from "../../e2e-support/ux-walk/walk-fixture";

// The GM rearranges panels: opens notes and chat from the launcher, drags the notes tab into the
// chat dock group, floats it, moves the floating window, resizes the dock split, docks it back and
// closes it. The seeded world uses the default panel layout.

test.use({ walkServerKind: "seeded" });

test("rest-panels", async ({ openWalk, walkServer }) => {
  await seedWorld(walkServer.url);
  const session = await openWalk("gm");
  const page = session.page;
  await enterWorldSteps(session, SEED_ACCOUNTS.gm, SEED_NAMES.world);

  const notesPanel = page.getByTestId("notes-panel");
  const notesDeps = (await notesPanel.isVisible()) ? [] : ["open-notes"];
  await openPanelSteps(session, "notes:panel", "open-notes", notesPanel);
  // The launcher item toggles a panel, so a tap on an open panel's item would close it. Chat is
  // docked in the default layout, which leaves its launcher item unused.
  const chatPanel = page.locator('[data-tour="chat.panel"]');
  await openPanelSteps(session, "chat:panel", "open-chat", chatPanel);

  const notesTab = page.locator(".dv-tab").filter({ hasText: "Notes" });
  const chatTab = page.locator(".dv-tab").filter({ hasText: "Chat" });
  const chatGroup = page.locator(".dv-groupview").filter({ has: chatTab });
  await session.step(
    "drag-tab-to-other-dock",
    (io) => io.drag(notesTab, chatGroup.locator(".dv-content-container")),
    async () => {
      await expect(chatGroup.filter({ has: notesTab })).toBeVisible();
    },
    { dependsOn: notesDeps },
  );

  const floating = page.getByRole("dialog", { name: /Notes — floating window/ });
  await session.step(
    "pop-out-panel",
    async (io) => {
      await io.tap(notesTab.getByRole("button", { name: "Panel options" }));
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
      await io.drag(page.locator(".dv-floating-titlebar"), { x: 700, y: 300 });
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
      await io.tap(notesTab.getByRole("button", { name: "Panel options" }));
      await io.tap(page.getByTestId("panel-menu-close"));
    },
    async () => {
      await expect(notesTab).toBeHidden();
    },
    { dependsOn: ["dock-panel-back"] },
  );

  session.note("reset-layout: no such control; no panel or settings control restores the default arrangement, so the step is left out");
});
