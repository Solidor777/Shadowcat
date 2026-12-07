import { request } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { enterWorldSteps, stageHost } from "../../e2e-support/ux-walk/steps";
import { SEED_ACCOUNTS, SEED_NAMES, seedWorld } from "../../e2e-support/ux-walk/seed-world";
import { GRID_PX, MAP_HEIGHT, MAP_WIDTH } from "../../e2e-support/ux-walk/synthetic-art";
import { test, expect } from "../../e2e-support/ux-walk/walk-fixture";

// The seed's own checks: the seeded world holds what the walks expect, and the GM can enter it.

/** The only profile these checks run on; the seed does not depend on the device. */
const CHECK_PROFILE = "desktop-1920";

/** The member rows `GET /api/worlds/{id}/members` returns, as far as these checks read them. */
interface MemberRow {
  /** The member's username. */
  username: string;
}

/** The part of a world-settings document these checks read. */
interface SettingsRow {
  /** The engine body. */
  engine?: {
    /** The active scene's id. */
    activeScene?: string | null;
  };
}

/**
 * The usernames of a world's members.
 * @param api A request context logged in as the GM.
 * @param worldId The world.
 * @returns The usernames.
 * @example
 * ```ts
 * declare const api: import("@playwright/test").APIRequestContext;
 * const names = await listMembers(api, "world-1");
 * ```
 */
async function listMembers(api: APIRequestContext, worldId: string): Promise<string[]> {
  const response = await api.get(`/api/worlds/${worldId}/members`);
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as MemberRow[]).map((member) => member.username);
}

/**
 * The world's active scene id, or `null` when none is set.
 * @param api A request context logged in as the GM.
 * @param worldId The world.
 * @returns The active scene id or `null`.
 * @example
 * ```ts
 * declare const api: import("@playwright/test").APIRequestContext;
 * const active = await activeSceneOf(api, "world-1");
 * ```
 */
async function activeSceneOf(api: APIRequestContext, worldId: string): Promise<string | null> {
  const response = await api.get(`/api/worlds/${worldId}/documents?type=world-settings`);
  expect(response.ok(), await response.text()).toBe(true);
  const settings = (await response.json()) as SettingsRow[];
  return settings[0]?.engine?.activeScene ?? null;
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
    const usernames = await listMembers(api, seeded.worldId);
    expect(usernames).toContain(SEED_ACCOUNTS.playerA.username);
    expect(usernames).toContain(SEED_ACCOUNTS.playerB.username);
    expect(await activeSceneOf(api, seeded.worldId)).toBe(seeded.keepSceneId);
    // The scene's bounds are grid cells: the 1400 x 1050 pixel map on a 70-pixel grid is 20 x 15 cells.
    const sceneResponse = await api.get(`/api/worlds/${seeded.worldId}/documents?type=scene`);
    expect(sceneResponse.ok(), await sceneResponse.text()).toBe(true);
    const keep = ((await sceneResponse.json()) as { engine?: { bounds?: { width: number; height: number } | null } }[])[0];
    expect(keep?.engine?.bounds).toEqual({ width: MAP_WIDTH / GRID_PX, height: MAP_HEIGHT / GRID_PX });
  } finally {
    await api.dispose();
  }
  const session = await openWalk("gm");
  await enterWorldSteps(session, SEED_ACCOUNTS.gm, SEED_NAMES.world);
  await expect(stageHost(session.page)).toHaveAttribute("data-render-ready", "true");
});

test("an unseated second player gets an invite, is not a member, and the keep stays inactive", async ({ walkServer, profile }) => {
  test.skip(profile.id !== CHECK_PROFILE, "the seed check runs on one profile");
  const seeded = await seedWorld(walkServer.url, { seatPlayerB: false, activateScene: false });
  expect(seeded.inviteCode).toEqual(expect.any(String));
  expect(seeded.inviteCode?.length ?? 0).toBeGreaterThan(0);
  const api = await gmContext(walkServer.url);
  try {
    const usernames = await listMembers(api, seeded.worldId);
    expect(usernames).toContain(SEED_ACCOUNTS.playerA.username);
    expect(usernames).not.toContain(SEED_ACCOUNTS.playerB.username);
    expect(await activeSceneOf(api, seeded.worldId)).toBeNull();
  } finally {
    await api.dispose();
  }
});
