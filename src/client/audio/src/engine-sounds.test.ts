// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { rig, entry, state } from "./__fixtures__/engineHarness";
import type { AudioEngineOpts } from "./engine";

/** A rig whose context constructor throws, so every sound plays through a bare element whose
 * `volume` a test reads directly (the mixer-graph gain nodes are not addressable per sound). */
async function degradedRig(over: Partial<AudioEngineOpts> = {}) {
  const r = rig({
    ...over,
    createContext: () => {
      throw new TypeError("undefined is not a constructor");
    },
  });
  await r.engine.unlock();
  return r;
}

afterEach(() => vi.restoreAllMocks());

describe("AudioEngine per-sound volume and mute", () => {
  it("a user's own volume replaces the GM's volume, survives a GM change, and a reset returns to the GM's", async () => {
    const { engine, elements } = await degradedRig();
    engine.applyState(state(entry("e1", { gain: 0.5 })));
    expect(elements[0].volume).toBeCloseTo(0.5);
    engine.setSound("a1", { gain: 0.2 });
    expect(elements[0].volume).toBeCloseTo(0.2);
    engine.applyState(state(entry("e1", { gain: 0.9 })));
    expect(elements[0].volume).toBeCloseTo(0.2);
    engine.setSound("a1", { gain: null });
    expect(elements[0].volume).toBeCloseTo(0.9);
    expect(engine.sounds).toEqual({});
  });

  it("an own volume a user saved does not apply to a sound whose default they may edit; a mute does", async () => {
    const { engine, elements } = await degradedRig({ editsDefault: (source) => source.playlist === "pl1" });
    engine.setSound("a1", { gain: 0.2 });
    engine.applyState(state(entry("e1", { playlist: "pl1", gain: 0.5 })));
    expect(elements[0].volume).toBeCloseTo(0.5);
    engine.playOneShot("a1", { gain: 0.5, source: { asset: "a1", playlist: "pl1", trackIndex: 0 } });
    expect(elements[1].volume).toBeCloseTo(0.5);
    engine.playOneShot("a1", { gain: 0.5 });
    expect(elements[2].volume).toBeCloseTo(0.2);
    engine.setSound("a1", { muted: true });
    expect(elements[0].volume).toBe(0);
  });

  it("the volume of a background playlist stays on top of a user's own volume", async () => {
    const { engine, elements } = await degradedRig();
    engine.setSound("a1", { gain: 0.4 });
    engine.applyState(state(entry("e1", { playlist: "pl1", gain: 0.25, backgroundGain: 0.5 })));
    expect(elements[0].volume).toBeCloseTo(0.2);
  });

  it("a mute silences the sound without changing its volume, and applies to the next play", async () => {
    const { engine, elements } = await degradedRig();
    engine.applyState(state(entry("e1", { gain: 0.5 })));
    engine.setSound("a1", { gain: 0.4, muted: true });
    expect(elements[0].volume).toBe(0);
    expect(engine.sounds.a1).toEqual({ gain: 0.4, muted: true });
    engine.applyState(state());
    engine.applyState(state(entry("e2", { gain: 0.5 })));
    expect(elements[1].volume).toBe(0);
    engine.setSound("a1", { muted: false });
    expect(elements[1].volume).toBeCloseTo(0.4);
  });

  it("an effect plays at full volume until the user sets their own volume or mutes it", async () => {
    const { engine, elements } = await degradedRig();
    engine.playOneShot("fx1");
    expect(elements[0].volume).toBe(1);
    engine.setSound("fx1", { gain: 0.3 });
    engine.playOneShot("fx1");
    expect(elements[1].volume).toBeCloseTo(0.3);
    engine.setSound("fx1", { muted: true });
    engine.playOneShot("fx1");
    expect(elements[2].volume).toBe(0);
  });
});

describe("AudioEngine preview of a muted sound", () => {
  it("a preview is heard at the user's own volume while an ordinary effect stays silent", async () => {
    const { engine, elements } = await degradedRig();
    engine.setSound("fx1", { gain: 0.3, muted: true });
    engine.playOneShot("fx1");
    expect(elements[0].volume).toBe(0);
    engine.playOneShot("fx1", { preview: true });
    expect(elements[1].volume).toBeCloseTo(0.3);
  });
});

describe("AudioEngine recent sounds", () => {
  it("lists playlist tracks and opted-in effects newest first without duplicates, and skips the rest", async () => {
    const { engine } = await degradedRig();
    engine.applyState(state(entry("e1", { asset: "t1", gain: 0.5 })));
    engine.playOneShot("fx1", { gain: 0.7, recent: true });
    engine.playOneShot("preview");
    engine.playOneShot("t1", { channel: "music", recent: true });
    expect(engine.recent.map((r) => r.asset)).toEqual(["t1", "fx1"]);
    expect(engine.recent[1]).toEqual({ asset: "fx1", channel: "sfx", gain: 0.7 });
  });

  it("a recent playlist track remembers the track it came from", async () => {
    const { engine } = await degradedRig();
    engine.applyState(state(entry("e1", { asset: "t1", playlist: "pl1", trackIndex: 2, gain: 0.5 })));
    expect(engine.recent[0].source).toMatchObject({ asset: "t1", playlist: "pl1", trackIndex: 2 });
  });

  it("keeps only the newest sounds up to the size, and none at size 0", async () => {
    const { engine } = await degradedRig();
    engine.setRecentSize(2);
    for (const asset of ["a", "b", "c"]) engine.playOneShot(asset, { recent: true });
    expect(engine.recent.map((r) => r.asset)).toEqual(["c", "b"]);
    engine.setRecentSize(1);
    expect(engine.recent.map((r) => r.asset)).toEqual(["c"]);
    engine.setRecentSize(0);
    engine.playOneShot("d", { recent: true });
    expect(engine.recent).toEqual([]);
    engine.setRecentSize(99);
    expect(engine.recentSize).toBe(10);
  });
});
