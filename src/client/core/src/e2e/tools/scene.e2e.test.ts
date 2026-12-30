// The scene commands at the agent door: walking, doors, portals, area effects and the explored fog.
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUuid } from "../../uuid";
import { buildSceneDoc, buildSceneEntityDoc, buildTokenDoc } from "../../scene-docs";
import type { WireDocument } from "../../wire";
import { startToolWorld, type ToolWorld } from "./support";

let w: ToolWorld;
const scene = randomUuid();
beforeAll(async () => {
  // A fixed folder that every run writes anew, since a new one per run would never be cleaned up.
  const modulesDir = path.join(tmpdir(), "shadowcat-tool-tests-modules");
  mkdirSync(path.join(modulesDir, "spells"), { recursive: true });
  w = await startToolWorld({ modulesDir });
  const triggers = [{ on: "enter", effect: { type: "condition_add", condition: "burning" } }];
  const placements = [{ id: "web", who: "gm", shapes: ["circle"], maxExtent: 500, triggers }];
  const manifest = { id: "spells", version: "1.0.0", engines: { shadowcat: `^${w.version}` }, placements };
  writeFileSync(path.join(modulesDir, "spells", "module.json"), JSON.stringify(manifest));
  const enabled = await w.fetch(`/api/worlds/${w.world}/enabled-modules`, {
    method: "PUT",
    body: JSON.stringify([{ id: "spells", validators_enabled: false }]),
  });
  expect(enabled.status).toBe(204);
  const grid = { kind: "square" as const, size: 100, distance: { perCell: 5, unit: "ft" } };
  await w.create(buildSceneDoc(w.world, { grid, bounds: { width: 1000, height: 1000 } }, scene));
});
afterAll(() => w?.stop());

/** Puts a token of the fixture's player at a point and returns its id. */
async function tokenAt(x: number, y: number): Promise<string> {
  const token = buildTokenDoc(w.world, scene, { x, y, w: 100, h: 100, rotation: 0, visual: null, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false });
  await w.create({ ...token, owner: w.player });
  return token.id;
}

/** Where a token stands now. */
async function place(token: string): Promise<[number, number]> {
  const { x, y } = await w.engine<{
    /** Across. */
    x: number;
    /** Down. */
    y: number;
  }>(token);
  return [x, y];
}

/** A wall from one point to another. */
const wall = (from: [number, number], to: [number, number], door: string | null): WireDocument =>
  buildSceneEntityDoc(w.world, scene, "wall", {
    seg: { x1: from[0], y1: from[1], x2: to[0], y2: to[1] },
    blocksMove: true,
    door,
  });

describe("tool move_request", () => {
  it("does: walks the token to the goal", async () => {
    const token = await tokenAt(50, 50);
    const moves = [{ token_id: token, path: [[50, 50], [150, 50]] }];
    const moved = await w.agent.call("move_request", { scene, moves });
    expect(moved.reply!.type).toBe("move_stream");
    expect(await place(token)).toEqual([150, 50]);
  });

  it("does: walks the others when one token is refused, and names the refused one", async () => {
    const [walker, held] = [await tokenAt(50, 150), await tokenAt(50, 350)];
    const moves = [
      { token_id: walker, path: [[50, 150], [150, 150]] },
      { token_id: held, path: [[250, 350], [350, 350]] },
    ];
    const moved = await w.agent.call("move_request", { scene, moves });
    expect(moved.reply).toMatchObject({ type: "move_error", tokens: [held] });
    expect(await place(walker)).toEqual([150, 150]);
    expect(await place(held)).toEqual([50, 350]);
  });

  it("refuses: a path that does not begin at the token", async () => {
    const token = await tokenAt(50, 250);
    const path = [[250, 250], [350, 250]];
    const refused = await w.agent.refuse("move_request", { scene, moves: [{ token_id: token, path }] });
    expect(refused.reason).toBe("forbidden");
    expect(await place(token)).toEqual([50, 250]);
  });
});

describe("tool pathfind", () => {
  it("does: finds a way around a wall", async () => {
    await w.create(wall([300, 300], [300, 500], null));
    const input = { scene, start: [250, 350], waypoints: [[350, 350]], footprint_radius: 0.4 };
    const found = await w.agent.call("pathfind", input);
    expect(found.reply!.type).toBe("path_result");
    expect((found.reply!.path as unknown[]).length).toBeGreaterThan(2);
  });

  it("refuses: a goal behind walls on every side", async () => {
    const corners: [number, number][] = [[600, 300], [700, 300], [700, 400], [600, 400]];
    await w.create(...corners.map((from, i) => wall(from, corners[(i + 1) % 4], null)));
    const input = { scene, start: [450, 350], waypoints: [[650, 350]], footprint_radius: 0.4 };
    expect((await w.agent.refuse("pathfind", input)).reason).toBe("unreachable");
  });
});

describe("tool toggle_door", () => {
  it("does: opens the door", async () => {
    const door = wall([600, 0], [600, 100], "closed");
    await w.create(door);
    await w.agent.call("toggle_door", { scene_id: scene, wall_id: door.id, to: "open" });
    expect(await w.engine(door.id)).toMatchObject({ door: "open" });
  });

  it("refuses: a wall that does not exist", async () => {
    const refused = await w.agent.refuse("toggle_door", { scene_id: scene, wall_id: randomUuid(), to: "open" });
    expect(refused.reason).toBe("not_found");
  });
});

/** Puts a token in a new portal at a cell of the lowest row and returns the token's id. */
async function tokenInPortal(x: number): Promise<string> {
  const options = [{ label: "Back room", target: { x: 450, y: 750 } }, { label: "Attic", target: { x: 550, y: 750 } }];
  const effect = { type: "portal_choice", prompt: "Where to?", options };
  await w.create(
    buildSceneEntityDoc(w.world, scene, "region", {
      shape: { kind: "rect", points: [x, 900, x + 100, 1000] },
      behavior: "terrain",
      cost: 1,
      enabled: true,
      triggers: [{ on: "enter", effect }],
    }),
  );
  return tokenAt(x + 50, 950);
}

describe("tool open_portal", () => {
  it("does: sends the token's owner the destinations", async () => {
    const token = await tokenInPortal(0);
    const owner = await w.watch();
    await w.agent.call("open_portal", { token });
    const offer = await owner.next((f) => f.type === "portal_offer");
    expect(JSON.stringify(offer)).toContain("Back room");
  });

  it("refuses: a token that stands in no portal", async () => {
    const refused = await w.agent.refuse("open_portal", { token: await tokenAt(850, 50) });
    expect(refused.reason).toBe("not_found");
  });
});

describe("tool choose_portal", () => {
  it("does: puts the token at the destination", async () => {
    const token = await tokenInPortal(200);
    const owner = await w.watch();
    await w.agent.call("open_portal", { token });
    const offer = await owner.next((f) => f.type === "portal_offer" && f.token === token);
    await w.agent.call("choose_portal", { offer_id: offer.offer_id, choice: 1 });
    expect(await place(token)).toEqual([550, 750]);
  });

  it("refuses: an offer that was never made", async () => {
    const refused = await w.agent.refuse("choose_portal", { offer_id: randomUuid(), choice: 0 });
    expect(refused.reason).toBe("not_found");
  });
});

describe("tool place_effect", () => {
  const shape = { kind: "circle", points: [500, 500, 100] };

  it("does: puts the module's area on the scene", async () => {
    const before = (await w.all("region")).length;
    await w.agent.call("place_effect", { module: "spells", placement: "web", scene_id: scene, shape });
    const regions = await w.all("region");
    expect(regions.length).toBe(before + 1);
    expect(regions.map((r) => (r.engine as { shape: unknown }).shape)).toContainEqual(expect.objectContaining(shape));
  });

  it("refuses: a placement no module offers", async () => {
    const input = { module: "spells", placement: "cloud", scene_id: scene, shape };
    expect((await w.agent.refuse("place_effect", input)).reason).toBe("not_found");
  });
});

describe("tool reset_explored_fog", () => {
  it("does: tells a player's tab to forget the scene", async () => {
    const player = await w.watch();
    await w.agent.call("reset_explored_fog", { scene });
    expect(await player.next((f) => f.type === "explored_fog_reset")).toMatchObject({ scene });
  });

  it("refuses: a scene that does not exist", async () => {
    const refused = await w.agent.refuse("reset_explored_fog", { scene: randomUuid() });
    expect(refused.reason).toBe("forbidden");
  });
});
