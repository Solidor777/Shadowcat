// The commands that show or play something and save no document of their own.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUuid } from "../../uuid";
import { buildSceneDoc, buildTokenDoc } from "../../scene-docs";
import { plainDoc, startToolWorld, type ToolWorld, type Watcher } from "./support";

let w: ToolWorld;
let player: Watcher;
const scene = randomUuid();
const token = randomUuid();
beforeAll(async () => {
  w = await startToolWorld();
  await w.create(
    buildSceneDoc(w.world, { bounds: { width: 1000, height: 1000 } }, scene),
    buildTokenDoc(w.world, scene, { x: 50, y: 50, w: 100, h: 100, rotation: 0, visual: null, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false }, token),
  );
  player = await w.watch();
});
afterAll(() => w?.stop());

describe("tool scene_ping", () => {
  it("does: shows the ping to a player", async () => {
    await w.agent.call("scene_ping", { scene, x: 120, y: 80 });
    expect(await player.next((f) => f.type === "scene_ping")).toMatchObject({ scene, x: 120, y: 80 });
  });

  it("refuses: a scene that does not exist", async () => {
    const refused = await w.agent.refuse("scene_ping", { scene: randomUuid(), x: 0, y: 0 });
    expect(refused.reason).toBe("forbidden");
  });
});

describe("tool emote", () => {
  it("does: shows the emote to a player", async () => {
    await w.agent.call("emote", { scene, token, emote: "👍" });
    expect(await player.next((f) => f.type === "emote")).toMatchObject({ scene, token, emote: "👍" });
  });

  it("refuses: a text that is no emote", async () => {
    const refused = await w.agent.refuse("emote", { scene, token, emote: "far too long to be one" });
    expect(refused.reason).toBe("invalid");
  });
});

describe("tool ruler_update", () => {
  it("does: shows the ruler to a player", async () => {
    const points = [[0, 0], [100, 0], [100, 200]];
    await w.agent.call("ruler_update", { scene, points, active: true });
    expect(await player.next((f) => f.type === "ruler")).toMatchObject({ scene, points, active: true });
  });

  it("refuses: a scene that does not exist", async () => {
    const refused = await w.agent.refuse("ruler_update", { scene: randomUuid(), points: [[0, 0]], active: true });
    expect(refused.reason).toBe("forbidden");
  });
});

describe("tool play_vfx", () => {
  it("does: plays the effect for a player", async () => {
    const asset = randomUuid();
    await w.agent.call("play_vfx", { scene, asset, x: 200, y: 300 });
    expect(await player.next((f) => f.type === "vfx")).toMatchObject({ scene, asset, x: 200, y: 300 });
  });

  it("refuses: a size no effect can have", async () => {
    const refused = await w.agent.refuse("play_vfx", { scene, asset: randomUuid(), x: 0, y: 0, scale: -1 });
    expect(refused.reason).toBe("invalid");
  });
});

describe("tool audio_transport", () => {
  /** What plays now. */
  const playing = async (): Promise<{
    /** The playlist it comes from. */
    playlist: string | null;
  }[]> => {
    const [state] = await w.all("audio-state");
    return (state.engine as { playing: { playlist: string | null }[] }).playing;
  };

  it("does: plays and stops a playlist", async () => {
    const tracks = [{ asset: randomUuid(), gain: 1, loop: false, synced: false }];
    const list = plainDoc(w.world, "playlist", { tracks, mode: "sequential", channel: "music" });
    await w.create(list);
    await w.agent.call("audio_transport", { op: { type: "play", playlist: list.id } });
    expect((await playing()).map((p) => p.playlist)).toEqual([list.id]);
    await w.agent.call("audio_transport", { op: { type: "stop_all" } });
    expect(await playing()).toEqual([]);
  });

  it("refuses: a sound that is not playing", async () => {
    const refused = await w.agent.refuse("audio_transport", { op: { type: "pause", id: randomUuid() } });
    expect(refused.reason).toBe("not_found");
  });
});
