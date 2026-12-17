// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { AudioStateEngine, PlayingTrack } from "@shadowcat/core";
import { entry, rig, settle, state } from "./__fixtures__/engineHarness";
import { stubBuffer, type StubParam } from "./__fixtures__/stubContext";

/** Stored lengths other than ten seconds, ms. */
const LENGTHS: Record<string, number> = { short: 1_000, effect: 1_500 };

/** Loudness metadata that gives every asset its stored length. */
const loudness = {
  get: (id: string) => ({ loudness_gain_db: 0, duration_ms: LENGTHS[id] ?? 10_000 }),
  warm: async () => {},
};

/** A track of playlist `p1` with a two-second fade in and a one-second fade out.
 * @param id The entry id.
 * @param over Fields to override.
 * @returns The entry.
 * @example
 * ```ts
 * track("e1").fadeOutMs; // 1000
 * ```
 */
function track(id: string, over: Partial<PlayingTrack> = {}): PlayingTrack {
  return entry(id, { playlist: "p1", channel: "music", synced: false, fadeInMs: 2_000, fadeOutMs: 1_000, ...over });
}

/** The state after the server moved on from one track to the next.
 * @param old The finished entry.
 * @param next The entry that follows it.
 * @returns The state.
 * @example
 * ```ts
 * moved(track("e1"), track("e2")).finished?.[0].next; // "e2"
 * ```
 */
function moved(old: PlayingTrack, next: PlayingTrack): AudioStateEngine {
  return { ...state(next), finished: [{ track: old, next: next.id }] };
}

/** An unlocked rig over ten-second sounds.
 * @returns The rig, with `at`, which moves the audio clock and every playing element to a time, and
 * `levels`, the fade level of each sound so far at the given times.
 * @example
 * ```ts
 * const { engine, at, levels } = await unlocked();
 * ```
 */
async function unlocked() {
  const r = rig({ loudness });
  await r.engine.unlock();
  const buses = r.ctx.gains.length;
  return {
    ...r,
    at: (secs: number): void => {
      for (const el of r.elements) if (!el.paused) el.currentTime += secs - r.ctx.currentTime;
      r.ctx.currentTime = secs;
    },
    // Each sound makes two nodes, its fade and then its volume.
    levels: (...secs: number[]): number[][] =>
      r.ctx.gains.slice(buses).filter((_, i) => i % 2 === 0).map((node) => secs.map((s) => (node.gain as StubParam).at(s))),
  };
}

describe("AudioEngine - fades", () => {
  it("fades a track started by hand in over its own time while the one before fades out over its own", async () => {
    const { engine, elements, timer, at, levels } = await unlocked();
    engine.applyState(state(track("e1")));
    at(4);
    engine.applyState(state(track("e2", { fadeInMs: 4_000, fadeOutMs: 500 })));
    expect(levels(4, 4.5, 5, 6, 8)).toEqual([
      [1, 0.5, 0, 0, 0],
      [0, 0.125, 0.25, 0.5, 1],
    ]);
    expect(elements.map((el) => el.paused)).toEqual([false, false]);
    at(5);
    timer.fireTimeouts();
    expect(elements.map((el) => el.paused)).toEqual([true, false]);
  });

  it("starts the next track so that the old one's fade ends with its file", async () => {
    const { engine, elements, timer, at, levels } = await unlocked();
    const e1 = track("e1");
    engine.applyState(state(e1));
    at(9);
    timer.fireTimeouts();
    engine.applyState(moved(e1, track("e2")));
    expect(levels(9, 9.5, 10, 11)).toEqual([
      [1, 0.5, 0, 0],
      [0, 0.25, 0.5, 1],
    ]);
    expect(elements[1].currentTime).toBe(0);
  });

  it("fades the last track out at its natural end with nothing after it", async () => {
    const { engine, timer, at, levels } = await unlocked();
    engine.applyState(state(track("e1")));
    at(9);
    timer.fireTimeouts();
    expect(levels(9, 9.5, 10)).toEqual([[1, 0.5, 0]]);
  });

  it("fades every stopped track out over its own time, from the level it is at", async () => {
    const { engine, elements, timer, at, levels } = await unlocked();
    engine.applyState(state(track("a"), track("b", { playlist: "p2", fadeInMs: 4_000, fadeOutMs: 2_000 })));
    at(2);
    engine.applyState(state());
    expect(levels(2, 3, 4)).toEqual([
      [1, 0, 0],
      [0.5, 0.25, 0],
    ]);
    expect(elements.map((el) => el.paused)).toEqual([false, false]);
    timer.fireTimeouts();
    expect(elements.map((el) => el.paused)).toEqual([true, true]);
  });

  it("pauses at once and goes on with the rest of the fade", async () => {
    const { engine, elements, at, levels } = await unlocked();
    engine.applyState(state(track("e1")));
    at(1);
    engine.applyState(state(track("e1", { pausedAt: 1_000 })));
    expect(elements[0].paused).toBe(true);
    at(30);
    expect(levels(30)).toEqual([[0.5]]);
    engine.applyState(state(track("e1")));
    expect(elements[0].paused).toBe(false);
    expect(levels(30, 31)).toEqual([[0.5, 1]]);
  });

  it("silences with a pause only what the paused track took over from", async () => {
    const { engine, elements } = await unlocked();
    engine.applyState(state(track("e1"), track("x", { playlist: "p2" }), track("y", { playlist: "p2" })));
    engine.applyState(state(track("e2"), track("y", { playlist: "p2" })));
    engine.applyState(state(track("e2", { pausedAt: 1 }), track("y", { playlist: "p2", pausedAt: 1 })));
    expect(elements.map((el) => el.paused)).toEqual([true, false, true, true]);
  });

  it("fades a loop at its start and when it is stopped, not at a repeat", async () => {
    const { engine, ctx, timer, at, levels } = await unlocked();
    const loop = track("e1", { loop: true });
    engine.applyState(state(loop));
    await settle();
    expect(levels(0, 1, 2)).toEqual([[0, 0.5, 1]]);
    // Half a second before the end of the 100-second file's first pass.
    at(99.5);
    timer.fireTimeouts();
    engine.applyState(state(loop));
    expect(levels(99.5, 100, 101)).toEqual([[1, 1, 1]]);
    at(150);
    engine.applyState(state());
    expect(levels(150, 150.5, 151)).toEqual([[1, 0.5, 0]]);
    expect(ctx.sources).toHaveLength(1);
  });

  it("goes on with the running fade when Loop is ticked", async () => {
    const { engine, at, levels } = await unlocked();
    engine.applyState(state(track("e1")));
    at(1);
    engine.applyState(state(track("e1", { loop: true })));
    await settle();
    expect(levels(1, 2)[1]).toEqual([0.5, 1]);
  });

  it("gives a listener who starts long after the server the whole fade in", async () => {
    const { engine, ctx, elements, clock, levels } = await unlocked();
    clock.ms = 60_000;
    ctx.currentTime = 60;
    engine.applyState(state(track("e1")));
    expect(elements[0].currentTime).toBe(0);
    expect(levels(60, 61, 62)).toEqual([[0, 0.5, 1]]);
  });

  it.each([
    [1, [0.5, 1]],
    [5, [1, 1]],
  ])("joins a Synced track %s s in at the level of that point", async (secs, expected) => {
    const { engine, clock, levels } = await unlocked();
    clock.ms = secs * 1_000;
    engine.applyState(state(track("e1", { synced: true })));
    expect(levels(0, 1)).toEqual([expected]);
  });

  it("gives the fade out at most half of a short track and the fade in the rest", async () => {
    const { engine, timer, at, levels } = await unlocked();
    engine.applyState(state(track("e1", { asset: "short", fadeInMs: 3_000, fadeOutMs: 1_000 })));
    expect(levels(0, 0.5)).toEqual([[0, 1]]);
    at(0.5);
    timer.fireTimeouts();
    expect(levels(0.5, 1)).toEqual([[1, 0]]);
  });

  it("plays tracks shorter than their fade out one after another, two at once at most", async () => {
    const { engine, elements, timer, at, levels } = await unlocked();
    const over = { fadeInMs: 0, fadeOutMs: 5_000 };
    const [long, b, c] = [track("e1", over), track("e2", { ...over, asset: "short" }), track("e3", { ...over, asset: "short" })];
    engine.applyState(state(long));
    at(5);
    timer.fireTimeouts();
    engine.applyState(moved(long, b));
    // The server already plays the third track; this listener waits for half of the second.
    const ahead = { ...state(c), finished: [{ track: long, next: "e2" }, { track: b, next: "e3" }] };
    engine.applyState(ahead);
    expect(elements).toHaveLength(2);
    expect(levels(5, 5.25, 5.5)).toEqual([
      [1, 0.5, 0],
      [1, 1, 1],
    ]);
    at(5.5);
    timer.fireTimeouts();
    expect(levels(5.5, 6)).toEqual([
      [0, 0],
      [1, 0],
      [1, 1],
    ]);
    expect(elements.map((el) => el.paused)).toEqual([true, false, false]);
  });

  it("fades an effect out on the sound itself when its decoded file is longer than the sound", async () => {
    const { engine, ctx, timer, at, levels } = await unlocked();
    ctx.decodeAudioData = async () => stubBuffer(2);
    engine.applyState(state(track("e1", { asset: "effect", channel: "sfx", fadeInMs: 0, fadeOutMs: 500 })));
    await settle();
    at(1);
    timer.fireTimeouts();
    expect(levels(1, 1.25, 1.5)).toEqual([[1, 0.5, 0]]);
  });

  it("comes back to full level when a Seek leaves the fade out", async () => {
    const { engine, timer, at, levels } = await unlocked();
    engine.applyState(state(track("e1")));
    at(9.5);
    timer.fireTimeouts();
    engine.applyState(state(track("e1", { startedAt: 7_500 })));
    expect(levels(10)).toEqual([[1]]);
  });

  it("starts a track with no fade in at full level", async () => {
    const { engine, levels } = await unlocked();
    engine.applyState(state(track("e1", { fadeInMs: 0 })));
    expect(levels(0)).toEqual([[1]]);
  });
});
