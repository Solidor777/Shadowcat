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

/**
 * Ten seconds of silence as a WAV file: the server moves a playlist on at once from a track that is no stored sound.
 *
 * @returns The bytes of the file.
 * @example
 * await w.upload("silence.wav", silence(), "audio/wav");
 */
function silence(): Uint8Array<ArrayBuffer> {
  const rate = 8000;
  const size = rate * 2 * 10;
  const view = new DataView(new ArrayBuffer(44 + size));
  const text = (at: number, value: string): void => [...value].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + size, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, size, true);
  return new Uint8Array(view.buffer);
}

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
    const sound = await w.upload("silence.wav", silence(), "audio/wav");
    const tracks = [{ asset: sound.id, gain: 1, loop: false, synced: false }];
    const list = plainDoc(w.world, "playlist", { tracks, mode: "sequential", channel: "music" });
    await w.create(list);
    await w.agent.call("audio_transport", { op: { type: "play", playlist: list.id } });
    // Longer than two of the server's looks for ended tracks.
    await new Promise((done) => setTimeout(done, 600));
    expect((await playing()).map((p) => p.playlist)).toEqual([list.id]);
    await w.agent.call("audio_transport", { op: { type: "stop_all" } });
    expect(await playing()).toEqual([]);
  });

  it("refuses: a sound that is not playing", async () => {
    const refused = await w.agent.refuse("audio_transport", { op: { type: "pause", id: randomUuid() } });
    expect(refused.reason).toBe("not_found");
  });
});
