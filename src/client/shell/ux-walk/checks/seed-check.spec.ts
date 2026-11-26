import { request } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { enterWorldSteps, stageHost } from "../../e2e-support/ux-walk/steps";
import { SEED_ACCOUNTS, SEED_NAMES, seedWorld } from "../../e2e-support/ux-walk/seed-world";
import { test, expect } from "../../e2e-support/ux-walk/walk-fixture";

// The seed's own checks: the seeded world holds what the walks expect, and the GM can enter it.

/** The only profile these checks run on; the seed does not depend on the device. */
const CHECK_PROFILE = "desktop-1920";

/** The member rows `GET /api/worlds/{id}/members` returns, as far as these checks read them. */
interface MemberRow {
  /** The member's username. */
  username: string;
}

/**
 * A request context logged in as the seeded GM.
 * @param baseURL The server's origin.
 * @returns The logged-in context.
 * @example
 * ```ts
 * const api = await gmContext("http://127.0.0.1:41234");
 * ```
 */
async function gmContext(baseURL: string): Promise<APIRequestContext> {
  const api = await request.newContext({ baseURL });
  const response = await api.post("/api/login", { data: SEED_ACCOUNTS.gm });
  expect(response.ok(), await response.text()).toBe(true);
  return api;
}

test("the default seed lists every document and seats both players, and the GM enters it", async ({ walkServer, openWalk, profile }) => {
  test.skip(profile.id !== CHECK_PROFILE, "the seed check runs on one profile");
  const seeded = await seedWorld(walkServer.url);
  const api = await gmContext(walkServer.url);
  try {
    const names: (string | null)[] = [];
    for (const docType of ["scene", "actor", "note", "table", "playlist"]) {
      const response = await api.get(`/api/worlds/${seeded.worldId}/documents?type=${docType}`);
      expect(response.ok(), await response.text()).toBe(true);
      names.push(...((await response.json()) as { name: string | null }[]).map((doc) => doc.name));
    }
    for (const expected of [
      SEED_NAMES.keepScene,
      SEED_NAMES.heroA,
      SEED_NAMES.heroB,
      SEED_NAMES.foe,
      SEED_NAMES.note,
      SEED_NAMES.table,
      SEED_NAMES.playlist,
    ]) {
      expect(names).toContain(expected);
    }
    const members = (await (await api.get(`/api/worlds/${seeded.worldId}/members`)).json()) as MemberRow[];
    const usernames = members.map((member) => member.username);
    expect(usernames).toContain(SEED_ACCOUNTS.playerA.username);
    expect(usernames).toContain(SEED_ACCOUNTS.playerB.username);
  } finally {
    await api.dispose();
  }
  const session = await openWalk("gm");
  await enterWorldSteps(session, SEED_ACCOUNTS.gm, SEED_NAMES.world);
  await expect(stageHost(session.page)).toHaveAttribute("data-render-ready", "true");
});

test("an unseated second player gets an invite and is not a member", async ({ walkServer, profile }) => {
  test.skip(profile.id !== CHECK_PROFILE, "the seed check runs on one profile");
  const seeded = await seedWorld(walkServer.url, { seatPlayerB: false, activateScene: false });
  expect(seeded.inviteCode).toEqual(expect.any(String));
  expect(seeded.inviteCode?.length ?? 0).toBeGreaterThan(0);
  const api = await gmContext(walkServer.url);
  try {
    const members = (await (await api.get(`/api/worlds/${seeded.worldId}/members`)).json()) as MemberRow[];
    const usernames = members.map((member) => member.username);
    expect(usernames).toContain(SEED_ACCOUNTS.playerA.username);
    expect(usernames).not.toContain(SEED_ACCOUNTS.playerB.username);
  } finally {
    await api.dispose();
  }
});
