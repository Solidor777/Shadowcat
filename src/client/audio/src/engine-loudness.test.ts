// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AudioEngineOpts } from "./engine";
import { rig, entry, state, settle } from "./__fixtures__/engineHarness";

/** A loudness source over a table of corrections in decibels; an asset absent from the table is
 * loaded by `warm` from `later`. */
function source(known: Record<string, number | null>, later: Record<string, number | null> = {}) {
  const cache = new Map<string, { loudness_gain_db: number | null }>(
    Object.entries(known).map(([id, db]) => [id, { loudness_gain_db: db }]),
  );
  const warm = vi.fn(async (id: string) => {
    if (id in later) cache.set(id, { loudness_gain_db: later[id] });
  });
  return { get: (id: string) => cache.get(id) ?? null, warm };
}

/** A rig whose context constructor throws, so every sound plays through a bare element whose
 * `volume` a test reads directly. */
async function degradedRig(over: Partial<AudioEngineOpts>) {
  const r = rig({
    createContext: () => {
      throw new TypeError("undefined is not a constructor");
    },
    ...over,
  });
  await r.engine.unlock();
  return r;
}

afterEach(() => vi.restoreAllMocks());

describe("AudioEngine loudness correction", () => {
  it("scales a track by its stored correction before the user's own volume", async () => {
    const { engine, elements } = await degradedRig({ loudness: source({ a1: -6.0206 }) });
    engine.applyState(state(entry("e1", { gain: 1 })));
    expect(elements[0].volume).toBeCloseTo(0.5, 3);
    engine.setSound("a1", { gain: 0.5 });
    expect(elements[0].volume).toBeCloseTo(0.25, 3);
  });

  it("without Web Audio a boost does nothing, since an element cannot play above full volume", async () => {
    const { engine, elements } = await degradedRig({
      loudness: source({ a1: 6.0206, a2: null }),
    });
    engine.applyState(state(entry("e1", { gain: 0.25 }), entry("e2", { asset: "a2", gain: 0.25 })));
    expect(elements[0].volume).toBeCloseTo(0.25, 3);
    expect(elements[1].volume).toBeCloseTo(0.25, 3);
  });

  it("a track at full volume plays above 1 by its boost through Web Audio", async () => {
    const { engine, ctx } = rig({ loudness: source({ a1: 6.0206 }) });
    await engine.unlock();
    engine.applyState(state(entry("e1", { gain: 1 })));
    expect(ctx.gains.at(-1)!.gain.value).toBeCloseTo(2, 3);
    engine.applyState(state(entry("e1", { gain: 1.5 })));
    expect(ctx.gains.at(-1)!.gain.value, "the volume people set is held to 1 first").toBeCloseTo(2, 3);
  });

  it("a placed sound at full volume plays above 1 by its boost through Web Audio", async () => {
    const { engine, ctx } = rig({ loudness: source({ a1: 6.0206 }) });
    await engine.unlock();
    engine.applyAudibility({
      scene: "s1",
      listener: "tok-listener",
      spatial: true,
      emitters: [{ token: "tok-1", asset: "a1", gain: 1, pan: 0, muffled: false, loop: true }],
    });
    await settle();
    expect(ctx.gains.at(-1)!.gain.value).toBeCloseTo(2, 3);
  });

  it("a short effect at full volume plays above 1 by its boost through Web Audio", async () => {
    const { engine, ctx } = rig({ loudness: source({ fx1: 6.0206 }) });
    await engine.unlock();
    engine.playOneShot("fx1");
    await settle();
    expect(ctx.gains.at(-1)!.gain.value).toBeCloseTo(2, 3);
  });

  it("a track whose correction is not known yet starts only once it is, at the corrected volume", async () => {
    const loudness = source({}, { a1: -6.0206 });
    const { engine, elements } = await degradedRig({ loudness });
    engine.applyState(state(entry("e1", { gain: 1 })));
    expect(elements).toHaveLength(0);
    await settle();
    expect(elements).toHaveLength(1);
    expect(elements[0].volume).toBeCloseTo(0.5, 3);
    engine.applyState(state(entry("e1", { gain: 1 })));
    expect(loudness.warm).toHaveBeenCalledTimes(1);
  });

  it("a placed sound whose correction is not known yet starts only once it is", async () => {
    const { engine, ctx } = rig({ loudness: source({}, { a1: -6.0206 }) });
    await engine.unlock();
    const gainsBefore = ctx.gains.length;
    engine.applyAudibility({
      scene: "s1",
      listener: "tok-listener",
      spatial: true,
      emitters: [{ token: "tok-1", asset: "a1", gain: 1, pan: 0, muffled: false, loop: true }],
    });
    expect(ctx.gains).toHaveLength(gainsBefore);
    await settle();
    expect(ctx.gains.at(-1)!.gain.value).toBeCloseTo(0.5, 2);
  });

  it("a track whose correction cannot be loaded still plays, uncorrected", async () => {
    const { engine, elements } = await degradedRig({ loudness: source({}) });
    engine.applyState(state(entry("e1", { gain: 1 })));
    expect(elements).toHaveLength(0);
    await settle();
    expect(elements).toHaveLength(1);
    expect(elements[0].volume).toBeCloseTo(1, 3);
  });

  it("holds a one-shot until its metadata is known, then plays it corrected", async () => {
    const { engine, elements } = await degradedRig({ loudness: source({}, { fx1: -6.0206 }) });
    engine.playOneShot("fx1");
    expect(elements).toHaveLength(0);
    await settle();
    expect(elements).toHaveLength(1);
    expect(elements[0].volume).toBeCloseTo(0.5, 3);
  });

  it("plays a one-shot uncorrected when its metadata cannot be loaded, without asking again", async () => {
    const loudness = source({});
    const { engine, elements } = await degradedRig({ loudness });
    engine.playOneShot("fx1");
    await settle();
    expect(elements).toHaveLength(1);
    expect(elements[0].volume).toBeCloseTo(1, 3);
    engine.playOneShot("fx1");
    expect(elements).toHaveLength(2);
    expect(loudness.warm).toHaveBeenCalledTimes(1);
  });

  it("after the asset's loudness changes, the next play of the sound uses the new correction", async () => {
    const stored = new Map<string, { loudness_gain_db: number | null }>([["fx1", { loudness_gain_db: 0 }]]);
    const loudness = {
      get: (id: string) => stored.get(id) ?? null,
      warm: vi.fn(async (id: string) => {
        stored.set(id, { loudness_gain_db: -12.0412 });
      }),
    };
    const { engine, elements } = await degradedRig({ loudness });
    engine.playOneShot("fx1");
    expect(elements[0].volume).toBeCloseTo(1, 3);
    // The asset cache drops the entry on a replace; the engine drops its own record too.
    stored.delete("fx1");
    engine.forgetLoudness("fx1");
    engine.playOneShot("fx1");
    await settle();
    expect(elements[1].volume).toBeCloseTo(0.25, 3);
  });

  it("a one-shot with recent set is remembered once", async () => {
    const { engine } = await degradedRig({ loudness: source({}, { fx1: 0 }) });
    engine.playOneShot("fx1", { recent: true });
    await settle();
    expect(engine.recent.map((r) => r.asset)).toEqual(["fx1"]);
  });

  it("starts every channel at half volume", () => {
    const { engine } = rig({}, false);
    for (const id of ["master", "music", "ambience", "sfx", "ui"] as const) {
      expect(engine.channels[id]).toEqual({ gain: 0.5, muted: false });
    }
  });
});
