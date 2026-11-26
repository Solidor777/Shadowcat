import { expect } from "@playwright/test";
import { SEED_ACCOUNTS, SEED_NAMES, seedWorld } from "../../e2e-support/ux-walk/seed-world";
import { enterWorldSteps, loginSteps, stageHost } from "../../e2e-support/ux-walk/steps";
import { test } from "../../e2e-support/ux-walk/walk-fixture";

// A player joins a world with an invite code, answers the first-use tour offer, and a second player
// who is already seated enters the same world. The world is seeded with player B unseated and an
// invite minted for them; the tour offers are on.

/** How long the stage may take to become ready after the invite is redeemed, in milliseconds. */
const STAGE_READY_TIMEOUT_MS = 30_000;

test.use({ walkServerKind: "seeded-with-tours" });

test("player-join", async ({ openWalk, walkServer }) => {
  const seeded = await seedWorld(walkServer.url, { seatPlayerB: false });
  const inviteCode = seeded.inviteCode;
  if (inviteCode === null) throw new Error("the seed minted no invite code for player B");

  const joiner = await openWalk("player-b");
  const page = joiner.page;
  await loginSteps(joiner, SEED_ACCOUNTS.playerB);

  // The invite form sits on the world list beside the create form; tapping its field is how a
  // player opens the invite entry.
  const inviteField = page.getByLabel("Invite code");
  await joiner.step("open-invite-entry", (io) => io.tap(inviteField), async () => {
    await expect(inviteField).toBeFocused();
  });
  await joiner.step("type-invite-code", (io) => io.typeInto(inviteField, inviteCode), async () => {
    await expect(inviteField).toHaveValue(inviteCode);
  });
  await joiner.step(
    "join-world",
    (io) => io.tap(page.getByRole("button", { name: "Join with an invite code" })),
    async () => {
      await expect(stageHost(page)).toHaveAttribute("data-render-ready", "true", { timeout: STAGE_READY_TIMEOUT_MS });
    },
    { dependsOn: ["type-invite-code"] },
  );

  const offer = page.getByTestId("tour-offer");
  await joiner.step("see-tour-offer", async () => {}, offer, { dependsOn: ["join-world"] });
  await joiner.step(
    "decline-tour",
    (io) => io.tap(page.getByTestId("tour-offer-later")),
    async () => {
      await expect(offer).toBeHidden();
    },
    { dependsOn: ["see-tour-offer"] },
  );

  const seated = await openWalk("player-a");
  await enterWorldSteps(seated, SEED_ACCOUNTS.playerA, SEED_NAMES.world);
});
