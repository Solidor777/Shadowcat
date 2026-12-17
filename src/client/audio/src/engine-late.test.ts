// @vitest-environment node
import { describe, it, expect, afterEach } from "vitest";
import { vi } from "vitest";
import type { AudioStateEngine, PlayingTrack } from "@shadowcat/core";
import { entry, rig, settle, state } from "./__fixtures__/engineHarness";
import { stubBuffer } from "./__fixtures__/stubContext";

/** Loudness metadata that gives every asset a ten-second length. */
const loudness = { get: () => ({ loudness_gain_db: 0, duration_ms: 10_000 }), warm: async () => {} };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A track of playlist `p1` on the music channel that is not Synced.
 * @param id The entry id.
 * @param over Fields to override.
 * @returns The entry.
 * @example
 * ```ts
 * track("e1").playlist; // "p1"
 * ```
 */
function track(id: string, over: Partial<PlayingTrack> = {}): PlayingTrack {
  return entry(id, { playlist: "p1", synced: false, ...over });
}

/** A sound effect that is not Synced.
 * @param id The entry id.
 * @param over Fields to override.
 * @returns The entry.
 * @example
 * ```ts
 * effect("fx").channel; // "sfx"
 * ```
 */
function effect(id: string, over: Partial<PlayingTrack> = {}): PlayingTrack {
  return entry(id, { channel: "sfx", synced: false, ...over });
}

/** The state after the server moved on from `finished`, each followed by the next one and the last
 * by the first of `playing`.
 * @param finished The finished entries, in order.
 * @param playing The playing entries.
 * @returns The state.
 * @example
 * ```ts
 * behind([track("e1")], track("e2")).finished?.[0].next; // "e2"
 * ```
 */
function behind(finished: PlayingTrack[], ...playing: PlayingTrack[]): AudioStateEngine {
  const order = [...finished, ...playing.slice(0, 1)];
  return {
    ...state(...playing),
    finished: finished.map((t, i) => ({ track: t, next: order[i + 1]?.id ?? null })),
  };
}

/** An unlocked rig over ten-second sounds.
 * @param over Engine options to replace.
 * @returns The rig.
 * @example
 * ```ts
 * const { engine } = await unlocked();
 * ```
 */
async function unlocked(over: Parameters<typeof rig>[0] = {}) {
  const r = rig({ loudness, ...over });
  await r.engine.unlock();
  return r;
}

/** Two-second fades at both ends. */
const faded = { fadeInMs: 2_000, fadeOutMs: 2_000 };

const ended = new Event("ended");

describe("AudioEngine - a listener behind the server", () => {
  it("hears every track of a playlist that moved on three times, in order and from its start", async () => {
    const known = new Set<string>();
    const lazy = {
      get: (id: string) => (known.has(id) ? loudness.get() : null),
      warm: async (id: string) => void known.add(id),
    };
    const { engine, elements, clock } = await unlocked({ loudness: lazy });
    const [e1, e2, e3, e4] = [0, 1, 2, 3].map((i) =>
      track(`e${i + 1}`, { asset: `a${i + 1}`, startedAt: i * 10_000 }),
    );
    engine.applyState(state(e1));
    await settle();
    for (const [moves, finished, playing] of [[1, [e1], e2], [2, [e1, e2], e3], [3, [e1, e2, e3], e4]] as const) {
      clock.ms = moves * 10_000;
      engine.applyState(behind([...finished], playing));
      await settle();
    }
    for (let heard = 0; heard < 3; heard++) {
      expect(elements).toHaveLength(heard + 1);
      expect(elements[heard].paused).toBe(false);
      expect(elements[heard].currentTime).toBe(0);
      elements[heard].onended?.(ended);
    }
    expect(elements).toHaveLength(4);
    expect(elements[3].paused).toBe(false);
  });

  it("goes to the new position at once on a Seek two tracks ahead of it", async () => {
    const { engine, elements, clock } = await unlocked();
    const [e1, e2, e3] = [0, 1, 2].map((i) => track(`e${i + 1}`, { startedAt: i * 10_000 }));
    engine.applyState(state(e1));
    clock.ms = 10_000;
    engine.applyState(behind([e1], e2));
    clock.ms = 20_000;
    engine.applyState(behind([e1, e2], e3));
    clock.ms = 22_000;
    engine.applyState(state({ ...e3, startedAt: 15_000 }));
    expect(elements[0].paused).toBe(true);
    expect(elements).toHaveLength(2);
    expect(elements[1].currentTime).toBe(7);
  });

  it("gets the fade from one track to the next at its own change", async () => {
    const { engine, elements, timer } = await unlocked();
    const e1 = track("e1", faded);
    engine.applyState(state(e1));
    elements[0].currentTime = 3;
    engine.applyState(behind([e1], track("e2", faded)));
    expect(elements).toHaveLength(1);
    expect(timer.pendingTimeoutMs()).toEqual([5_000]);
    elements[0].currentTime = 8;
    timer.fireTimeouts();
    expect(elements).toHaveLength(2);
    expect(elements.map((el) => el.paused)).toEqual([false, false]);
    timer.fireTimeouts();
    expect(elements.map((el) => el.paused)).toEqual([true, false]);
  });

  it("does not play a track again that the browser ended before its stored length", async () => {
    const { engine, elements, clock } = await unlocked();
    const e1 = track("e1");
    engine.applyState(state(e1));
    elements[0].currentTime = 9.9;
    elements[0].pause();
    elements[0].onended?.(ended);
    clock.ms = 10_000;
    engine.applyState(behind([e1], track("e2")));
    expect(elements[0].paused).toBe(true);
    expect(elements).toHaveLength(2);
  });

  it("keeps its place through a pause longer than the track", async () => {
    const { engine, elements } = await unlocked();
    vi.useFakeTimers();
    const e1 = track("e1");
    engine.applyState(state(e1));
    engine.applyState(behind([e1], track("e2")));
    elements[0].currentTime = 4;
    engine.applyState(behind([track("e1", { pausedAt: 1 })], track("e2", { pausedAt: 1 })));
    expect(elements[0].paused).toBe(true);
    vi.advanceTimersByTime(3_600_000);
    engine.applyState(behind([e1], track("e2")));
    expect(elements).toHaveLength(1);
    expect(elements[0].paused).toBe(false);
    expect(elements[0].currentTime).toBe(4);
  });

  it("hears the end of a track whose connection stopped to load for longer than the track", async () => {
    const { engine, elements } = await unlocked();
    vi.useFakeTimers();
    const e1 = track("e1");
    engine.applyState(state(e1));
    elements[0].currentTime = 4;
    engine.applyState(behind([e1]));
    vi.advanceTimersByTime(60_000);
    expect(elements[0].paused).toBe(false);
  });
});

describe("AudioEngine - a press", () => {
  it("cuts a track in its last second", async () => {
    const { engine, elements, clock } = await unlocked();
    engine.applyState(state(track("e1")));
    clock.ms = 9_800;
    engine.applyState(state(track("e2", { startedAt: 9_800 })));
    expect(elements[0].paused).toBe(true);
    expect(elements).toHaveLength(2);
  });

  it("that starts a track by hand fades into it from what a listener far behind hears", async () => {
    const { engine, elements, timer, clock } = await unlocked();
    const [e1, e2, e3] = [0, 1, 2].map((i) => track(`e${i + 1}`, { ...faded, startedAt: i * 8_000 }));
    engine.applyState(state(e1));
    elements[0].currentTime = 8;
    engine.applyState(behind([e1], e2));
    clock.ms = 16_000;
    engine.applyState(behind([e1, e2], e3));
    clock.ms = 17_000;
    engine.applyState(state(track("e4", { ...faded, startedAt: 17_000 })));
    expect(elements.map((el) => el.paused)).toEqual([false, false, false]);
    expect(elements[2].currentTime).toBe(0);
    timer.fireTimeouts();
    expect(elements.map((el) => el.paused)).toEqual([true, true, false]);
  });

  it("of Stop all cuts a sound the server has finished with", async () => {
    const { engine, elements, clock } = await unlocked();
    const e1 = track("e1");
    engine.applyState(state(e1));
    clock.ms = 10_000;
    engine.applyState(behind([e1]));
    expect(elements[0].paused).toBe(false);
    engine.applyState(state());
    expect(elements[0].paused).toBe(true);
  });

  it("of a session pause holds a sound the server has finished with", async () => {
    const { engine, elements, clock } = await unlocked();
    const e1 = track("e1");
    engine.applyState(state(e1));
    clock.ms = 10_000;
    engine.applyState(behind([e1]));
    engine.applyState(behind([track("e1", { pausedAt: 10_500 })]));
    expect(elements[0].paused).toBe(true);
  });

  it("of Synced drops the track a listener was still hearing", async () => {
    const { engine, elements, clock } = await unlocked();
    const [e1, e2, e3] = [0, 1, 2].map((i) => track(`e${i + 1}`, { startedAt: i * 10_000 }));
    engine.applyState(state(e1));
    clock.ms = 10_000;
    engine.applyState(behind([e1], e2));
    clock.ms = 24_000;
    engine.applyState(behind([e1, e2], e3));
    engine.applyState(state({ ...e3, synced: true }));
    expect(elements[0].paused).toBe(true);
    expect(elements[1].currentTime).toBe(4);
  });
});

describe("AudioEngine - sounds of a soundboard", () => {
  it("start without waiting for one whose details are still loading", async () => {
    const slow = {
      get: (id: string) => (id === "slow" ? null : loudness.get()),
      warm: () => new Promise<void>(() => {}),
    };
    const { engine, elements } = await unlocked({ loudness: slow });
    engine.applyState(state(track("a", { asset: "slow" }), track("b"), track("c", { synced: true })));
    expect(elements).toHaveLength(2);
    expect(elements.every((el) => !el.paused)).toBe(true);
  });

  it("play on when another one is stopped", async () => {
    const { engine, elements, clock } = await unlocked();
    const a = track("a");
    engine.applyState(state(a, track("b", { startedAt: 6_000 })));
    clock.ms = 10_000;
    const tail = { track: a, next: null };
    engine.applyState({ ...state(track("b", { startedAt: 6_000 })), finished: [tail] });
    engine.applyState({ ...state(), finished: [tail] });
    expect(elements.map((el) => el.paused)).toEqual([false, true]);
  });
});

describe("AudioEngine - a sound that cannot be loaded", () => {
  it("lets the track after it start when its stream fails", async () => {
    const { engine, elements, clock } = await unlocked();
    const e1 = track("e1");
    engine.applyState(state(e1));
    clock.ms = 10_000;
    engine.applyState(behind([e1], track("e2", { startedAt: 10_000 })));
    elements[0].onerror?.(new Event("error"));
    expect(elements).toHaveLength(2);
    expect(elements[1].paused).toBe(false);
  });

  it("lets the sound after it start when its file cannot be decoded", async () => {
    const { engine, ctx, clock } = await unlocked();
    const decode = ctx.decodeAudioData;
    ctx.decodeAudioData = vi.fn(decode).mockRejectedValueOnce(new Error("unreadable"));
    const a = effect("a", { playlist: "p1", asset: "broken" });
    engine.applyState(state(a));
    clock.ms = 10_000;
    engine.applyState(behind([a], effect("b", { playlist: "p1", startedAt: 10_000 })));
    await settle();
    expect(ctx.sources).toHaveLength(1);
  });
});

describe("AudioEngine - Loop", () => {
  it("ticked on a playing track goes on from where the listener is", async () => {
    const { engine, elements, ctx, clock } = await unlocked();
    engine.applyState(state(track("e1")));
    elements[0].currentTime = 30;
    clock.ms = 45_000;
    engine.applyState(state(track("e1", { loop: true })));
    await settle();
    engine.applyState(state(track("e1", { loop: true })));
    expect(elements[0].paused).toBe(true);
    expect(ctx.sources.at(-1)!.start).toHaveBeenLastCalledWith(0, 30);
  });

  it("cleared lets the listener finish the pass, then the next track follows as it fades out", async () => {
    const { engine, elements, ctx, clock, timer } = await unlocked();
    ctx.decodeAudioData = async () => stubBuffer(10);
    engine.applyState(state(track("e1", { ...faded, loop: true })));
    await settle();
    const source = ctx.sources[0];
    // The listener is 4 s into the second pass of the ten-second file.
    ctx.currentTime = 14;
    clock.ms = 20_000;
    const cleared = track("e1", { ...faded, startedAt: 10_000 });
    engine.applyState(state(cleared));
    engine.applyState(behind([cleared], track("e2", { startedAt: 18_000 })));
    expect(source.loop).toBe(false);
    expect(source.stop).not.toHaveBeenCalled();
    expect(elements).toHaveLength(0);
    expect(timer.pendingTimeoutMs()).toEqual([4_000]);
    ctx.currentTime = 18;
    timer.fireTimeouts();
    expect(elements).toHaveLength(1);
    expect(source.stop).not.toHaveBeenCalled();
    timer.fireTimeouts();
    expect(source.stop).toHaveBeenCalled();
  });

  it.each([
    ["ticked while it plays", [track("e1"), track("e1", { loop: true })]],
    ["set from its start", [track("e1", { loop: true })]],
  ])("%s keeps repeating when the gapless copy cannot be loaded", async (_, states) => {
    const { engine, elements, ctx } = await unlocked();
    ctx.decodeAudioData = vi.fn().mockRejectedValue(new Error("unreadable"));
    for (const each of states) {
      engine.applyState(state(each));
      await settle();
    }
    expect(elements).toHaveLength(1);
    expect(elements[0].paused).toBe(false);
    expect(elements[0].loop).toBe(true);
  });

  it("plays at normal speed once Synced is off", async () => {
    const { engine, ctx, clock } = await unlocked();
    const loop = { loop: true, synced: true };
    engine.applyState(state(track("e1", loop)));
    await settle();
    clock.ms = 100;
    engine.applyState(state(track("e1", loop)));
    expect(ctx.sources[0].playbackRate.value).not.toBe(1);
    engine.applyState(state(track("e1", { loop: true })));
    expect(ctx.sources[0].playbackRate.value).toBe(1);
    expect(ctx.sources).toHaveLength(1);
  });
});

describe("AudioEngine - effects and the wait", () => {
  it("plays an effect whose details arrive within the wait, after the server ended it", async () => {
    let land!: () => void;
    let meta: ReturnType<typeof loudness.get> | null = null;
    const late = { get: () => meta, warm: () => new Promise<void>((r) => (land = r)) };
    const { engine, ctx, clock } = await unlocked({ loudness: late });
    const fx = effect("fx");
    engine.applyState(state(fx));
    clock.ms = 1_000;
    engine.applyState(behind([fx]));
    clock.ms = 4_000;
    meta = loudness.get();
    land();
    await settle();
    expect(ctx.sources).toHaveLength(1);
    expect(ctx.sources[0].start).toHaveBeenCalledWith(0, 0);
  });

  it("skips an effect that is ready after the wait", async () => {
    const { engine, ctx, clock } = await unlocked();
    clock.ms = 7_000;
    engine.applyState(state(effect("fx")));
    await settle();
    expect(ctx.sources).toHaveLength(0);
  });

  it("takes the wait from the world setting", async () => {
    const { engine, ctx, clock } = await unlocked({ lateSoundWaitSecs: () => 10 });
    clock.ms = 7_000;
    engine.applyState(state(effect("fx")));
    await settle();
    expect(ctx.sources).toHaveLength(1);
  });

  it("puts no wait on a looping effect", async () => {
    const { engine, ctx, clock } = await unlocked();
    clock.ms = 60_000;
    engine.applyState(state(effect("fire", { loop: true })));
    await settle();
    expect(ctx.sources).toHaveLength(1);
  });

  it("counts a one-shot's wait from its trigger, the loading of its details included", async () => {
    let land!: () => void;
    let meta: ReturnType<typeof loudness.get> | null = null;
    const late = { get: () => meta, warm: () => new Promise<void>((r) => (land = r)) };
    const { engine, ctx, clock } = await unlocked({ loudness: late });
    engine.playOneShot("fx");
    clock.ms = 6_000;
    meta = loudness.get();
    land();
    await settle();
    expect(ctx.sources).toHaveLength(0);
  });

  it("puts no wait on a music track replayed on its own", async () => {
    const { engine, ctx, clock } = await unlocked();
    const decode = ctx.decodeAudioData;
    ctx.decodeAudioData = async (data) => {
      clock.ms = 20_000;
      return decode(data);
    };
    engine.playOneShot("song", { channel: "music" });
    await settle();
    expect(ctx.sources).toHaveLength(1);
  });
});

describe("AudioEngine - leaving a world", () => {
  it("stops every sound, the fading and the finished ones too, and leaves no timer", async () => {
    const { engine, elements, ctx, timer } = await unlocked();
    engine.playOneShot("fx");
    engine.applyState(state(track("e1", faded)));
    await settle();
    vi.useFakeTimers();
    engine.applyState(state(track("e2", faded)));
    engine.applyState(behind([track("e2", faded)], track("e3")));
    expect(elements.map((el) => el.paused)).toEqual([false, false]);
    engine.dispose();
    expect(elements.map((el) => el.paused)).toEqual([true, true]);
    expect(ctx.sources[0].stop).toHaveBeenCalled();
    expect(ctx.state).toBe("closed");
    expect(timer.pendingTimeoutMs()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
