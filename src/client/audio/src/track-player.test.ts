// @vitest-environment node
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { AssetResolver, type PlayingTrack } from "@shadowcat/core";
import type { AudioParamLike, GainNodeLike } from "./context";
import { OneShotPlayer } from "./one-shot-player";
import { setMediaElementFactory, SYNC_SEEK_THRESHOLD_SECS, TrackPlayer } from "./track-player";
import { quietGate, stubAudioContext, stubBuffer, stubMediaElement, stubWasmDecoder, wavBytes } from "./__fixtures__/stubContext";

function entry(over: Partial<PlayingTrack> = {}): PlayingTrack {
  return {
    id: "e1",
    playlist: null,
    trackIndex: 0,
    asset: "a1",
    channel: "sfx",
    gain: 1,
    loop: false,
    startedAt: 0,
    pausedAt: null,
    sessionPaused: false,
    ...over,
  };
}

function dest(): GainNodeLike {
  return { gain: { value: 1, setTargetAtTime: () => {} }, connect: () => {}, disconnect: () => {} };
}

function oneShotFor(ctx: ReturnType<typeof stubAudioContext>): OneShotPlayer {
  return new OneShotPlayer(
    ctx,
    new AssetResolver(),
    { master: dest(), music: dest(), ambience: dest(), sfx: dest(), ui: dest() },
    async () => stubWasmDecoder(),
  );
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

beforeEach(() => {
  setMediaElementFactory(() => stubMediaElement());
});
afterEach(() => vi.restoreAllMocks());

describe("TrackPlayer — streaming mode", () => {
  it("picks the ogg derivative when playable, webm when not, the original last", () => {
    const ctx = stubAudioContext();
    const el = stubMediaElement();
    el.canPlayType = () => "probably";
    setMediaElementFactory(() => el);
    new TrackPlayer(ctx, new AssetResolver(), oneShotFor(ctx), entry(), dest(), () => {}, quietGate());
    expect(el.src).toBe("/api/assets/a1?variant=opus");

    const el2 = stubMediaElement();
    el2.canPlayType = (t) => (t.includes("ogg") ? "" : "probably");
    setMediaElementFactory(() => el2);
    new TrackPlayer(ctx, new AssetResolver(), oneShotFor(ctx), entry(), dest(), () => {}, quietGate());
    expect(el2.src).toBe("/api/assets/a1?variant=opus-webm");

    const el3 = stubMediaElement();
    el3.canPlayType = () => "";
    setMediaElementFactory(() => el3);
    new TrackPlayer(ctx, new AssetResolver(), oneShotFor(ctx), entry(), dest(), () => {}, quietGate());
    expect(el3.src).toBe("/api/assets/a1");
  });

  it("seeks when drift exceeds the threshold, nudges inside it, and pauses on pausedAt", () => {
    const ctx = stubAudioContext();
    const el = stubMediaElement();
    setMediaElementFactory(() => el);
    const player = new TrackPlayer(ctx, new AssetResolver(), oneShotFor(ctx), entry(), dest(), () => {}, quietGate());

    el.currentTime = 0;
    player.sync(entry(), (SYNC_SEEK_THRESHOLD_SECS + 1) * 1000);
    expect(el.currentTime).toBeCloseTo(SYNC_SEEK_THRESHOLD_SECS + 1, 5);
    expect(el.playbackRate).toBe(1);

    el.currentTime = 10.05;
    player.sync(entry(), 10_000);
    expect(el.playbackRate).toBeLessThan(1);

    el.currentTime = 0;
    player.sync(entry({ pausedAt: 5_000 }), 20_000);
    expect(el.currentTime).toBeCloseTo(5, 5);
  });

  it("leaves a seek that is still loading alone, then corrects the lag once it lands", () => {
    const ctx = stubAudioContext();
    const el = stubMediaElement();
    setMediaElementFactory(() => el);
    const player = new TrackPlayer(ctx, new AssetResolver(), oneShotFor(ctx), entry(), dest(), () => {}, quietGate());
    player.sync(entry(), 900_000);
    expect(el.currentTime).toBe(900);

    el.seeking = true;
    for (const secs of [901, 902, 903]) player.sync(entry(), secs * 1000);
    expect(el.currentTime).toBe(900);

    el.seeking = false;
    player.sync(entry(), 904_000);
    expect(el.currentTime).toBe(904);
  });

  it("does not take the lag of a slow seek for the element's own constant offset", () => {
    const ctx = stubAudioContext();
    const el = stubMediaElement();
    setMediaElementFactory(() => el);
    const player = new TrackPlayer(ctx, new AssetResolver(), oneShotFor(ctx), entry(), dest(), () => {}, quietGate());
    el.currentTime = 10;
    player.sync(entry(), 13_000);
    el.seeking = true;
    for (const secs of [14, 15]) player.sync(entry(), secs * 1000);

    // The seek lands 3 s late, exactly the drift read before it.
    el.seeking = false;
    player.sync(entry(), 16_000);
    expect(el.currentTime).toBe(16);
  });

  it("clamps a negative server-sent gain to 0, both at construction and on sync", () => {
    const ctx = stubAudioContext();
    setMediaElementFactory(() => stubMediaElement());
    new TrackPlayer(ctx, new AssetResolver(), oneShotFor(ctx), entry({ gain: -0.3 }), dest(), () => {}, quietGate());
    expect(ctx.gains[0].gain.value).toBe(0);

    const player = new TrackPlayer(ctx, new AssetResolver(), oneShotFor(ctx), entry(), dest(), () => {}, quietGate());
    player.sync(entry({ gain: -1.5 }), 0);
    expect(ctx.gains[1].gain.value).toBeGreaterThanOrEqual(0);
    expect(ctx.gains[1].gain.value).toBe(0);
  });
});

describe("TrackPlayer — track-end report", () => {
  it("a natural element end reports the entry id once, and never after dispose", () => {
    const ctx = stubAudioContext();
    const el = stubMediaElement();
    setMediaElementFactory(() => el);
    const reports: string[] = [];
    const player = new TrackPlayer(
      ctx,
      new AssetResolver(),
      oneShotFor(ctx),
      entry({ id: "e-end" }),
      dest(),
      (id) => reports.push(id),
      quietGate(),
    );
    expect(el.onended).not.toBeNull();
    el.onended!(new Event("ended"));
    expect(reports).toEqual(["e-end"]);
    player.dispose();
    expect(el.onended).toBeNull();
  });
});

describe("TrackPlayer — a track end the server has not accepted", () => {
  /** A playing streaming player with its element, its end reports, and a sync at a position. */
  function playing() {
    const ctx = stubAudioContext();
    const el = stubMediaElement();
    setMediaElementFactory(() => el);
    const reports: string[] = [];
    const player = new TrackPlayer(ctx, new AssetResolver(), oneShotFor(ctx), entry(), dest(), (id) => reports.push(id), quietGate());
    const at = (secs: number, over: Partial<PlayingTrack> = {}): void => player.sync(entry(over), secs * 1000);
    return { el, reports, at };
  }

  it("repeats the report at growing intervals while the entry keeps playing, then stops", () => {
    const { el, reports, at } = playing();
    at(99);
    el.onended!(new Event("ended"));
    const sentAt: number[] = [];
    for (let secs = 100; secs < 160; secs++) {
      const before = reports.length;
      at(secs);
      if (reports.length > before) sentAt.push(secs);
    }
    expect(sentAt).toEqual([100, 101, 103, 107, 115]);
    expect(reports).toHaveLength(6);
  });

  it("never restarts the ended element, between repeats and after the last one", () => {
    const { el, at } = playing();
    el.duration = 100;
    at(99);
    el.currentTime = 100;
    el.pause();
    el.onended!(new Event("ended"));
    for (let secs = 100; secs < 160; secs++) {
      at(secs);
      expect([secs, el.paused, el.currentTime]).toEqual([secs, true, 100]);
    }
  });

  it("recovers a stream that breaks off mid-track on the next sync", () => {
    const { el, reports, at } = playing();
    el.duration = 1200;
    at(99);
    el.currentTime = 60;
    el.pause();
    el.onended!(new Event("ended"));
    at(100);
    expect(el.paused).toBe(false);
    expect(el.currentTime).toBe(100);
    expect(reports).toHaveLength(1);
  });

  it("sends nothing while paused and nothing after a seek back", () => {
    const { el, reports, at } = playing();
    at(99);
    el.onended!(new Event("ended"));
    at(100, { pausedAt: 100_000 });
    expect(reports).toHaveLength(1);
    at(20);
    at(100);
    expect(reports).toHaveLength(1);
  });
});

describe("TrackPlayer — buffered loop mode", () => {
  it("decodes the buffer, then starts a full-buffer loop at the position offset", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(wavBytes()));
    const ctx = stubAudioContext();
    const player = new TrackPlayer(ctx, new AssetResolver(), oneShotFor(ctx), entry({ loop: true }), dest(), () => {}, quietGate());
    player.sync(entry({ loop: true }), 1_500);
    await flush();
    const source = ctx.sources[0];
    expect(source.loop).toBe(true);
    expect(source.loopStart).toBe(0);
    expect(source.loopEnd).toBe(1); // the stub buffer's one-second duration
    // startedAt 0, serverNow 1500 ⇒ position 1.5 s into a 1 s buffer ⇒ offset 0.5.
    expect(source.start).toHaveBeenCalledWith(0, 0.5);
    player.dispose();
  });

  it("pause stops and freezes; resume restarts at the frozen offset", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(wavBytes()));
    const ctx = stubAudioContext();
    const e = entry({ loop: true });
    const player = new TrackPlayer(ctx, new AssetResolver(), oneShotFor(ctx), e, dest(), () => {}, quietGate());
    player.sync(e, 1_000);
    await flush();
    const first = ctx.sources[0];
    expect(first.start).toHaveBeenCalledWith(0, 0);

    player.sync(entry({ loop: true, pausedAt: 2_000 }), 2_000);
    expect(first.stop).toHaveBeenCalledTimes(1);

    player.sync(e, 3_000);
    const second = ctx.sources[1];
    // Frozen at position 2.0 (1.0 s of track time at start plus 1.0 s elapsed at pause) ⇒
    // restart offset 2.0 % 1 = 0.
    expect(second.start).toHaveBeenCalledWith(0, 0);
    player.dispose();
  });

  it("restarts at the corrected offset when drift exceeds the threshold", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(wavBytes()));
    const ctx = stubAudioContext();
    const e = entry({ loop: true, startedAt: 200 });
    const player = new TrackPlayer(ctx, new AssetResolver(), oneShotFor(ctx), e, dest(), () => {}, quietGate());
    player.sync(e, 1_000);
    await flush();
    const first = ctx.sources[0];
    // A server-side seek re-anchors the entry: startedAt -300 ⇒ target (3000 + 300)/1000 = 3.3
    // while the local player tracked only to 2.8 — drift 0.5 s forces a restart.
    player.sync(entry({ loop: true, startedAt: -300 }), 3_000);
    expect(first.stop).toHaveBeenCalledTimes(1);
    const second = ctx.sources[1];
    expect(second.start).toHaveBeenCalledWith(0, expect.closeTo(0.3, 10));
    player.dispose();
  });

  it("stops repeating once Loop is cleared, so the opening is not heard again at the end", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(wavBytes()));
    const ctx = stubAudioContext();
    const looping = entry({ loop: true });
    const player = new TrackPlayer(ctx, new AssetResolver(), oneShotFor(ctx), looping, dest(), () => {}, quietGate());
    player.sync(looping, 100);
    await flush();
    const source = ctx.sources[0];
    expect(source.loop).toBe(true);
    player.sync(entry({ loop: false }), 200);
    expect(source.loop).toBe(false);
    player.sync(looping, 300);
    expect(source.loop).toBe(true);
    player.dispose();
  });

  it("starts a new source when Loop is ticked again after the cleared sound already ended", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(wavBytes()));
    const ctx = stubAudioContext();
    const looping = entry({ loop: true });
    const player = new TrackPlayer(ctx, new AssetResolver(), oneShotFor(ctx), looping, dest(), () => {}, quietGate());
    player.sync(looping, 100);
    await flush();
    const source = ctx.sources[0];
    player.sync(entry({ loop: false }), 200);
    source.onended?.(new Event("ended"));
    player.sync(looping, 300);
    expect(ctx.sources).toHaveLength(2);
    expect(ctx.sources[1].loop).toBe(true);
    expect(ctx.sources[1].start).toHaveBeenCalled();
    player.dispose();
  });

  it("a mid-fade sync re-targets the fade's automation rather than snapping the gain directly", () => {
    const ctx = stubAudioContext();
    const e = entry({ id: "e-fade", gain: 0.8 });
    const player = new TrackPlayer(ctx, new AssetResolver(), oneShotFor(ctx), e, dest(), () => {}, quietGate());
    // Swap the player's gain param for a recording one: a direct `.value` write during a fade
    // is exactly the defect under test; an automation call is the correct re-target.
    const directWrites: number[] = [];
    const ramp = vi.fn();
    let current = 0.8;
    (ctx.gains[0] as { gain: AudioParamLike }).gain = {
      get value() {
        return current;
      },
      set value(v: number) {
        current = v;
        directWrites.push(v);
      },
      setTargetAtTime: (target: number, at: number, tau: number) => ramp(target, at, tau),
    };
    player.fadeIn(1_000);
    expect(directWrites, "fadeIn zeroes the gain directly, then automates").toEqual([0]);
    directWrites.length = 0;
    ramp.mockClear();

    player.sync(e, 0); // mid-fade (stub context sits at currentTime 0)
    expect(directWrites, "no direct write may cancel the in-flight fade").toEqual([]);
    expect(ramp, "the automation is re-targeted over the fade's remaining time").toHaveBeenCalledTimes(1);

    // Past the fade's end a sync ramps normally again (small tau — no click, no snap).
    (ctx as { currentTime: number }).currentTime = 2;
    ramp.mockClear();
    player.sync(e, 0);
    expect(directWrites).toEqual([]);
    expect(ramp).toHaveBeenCalledWith(0.8, 2, expect.any(Number));
    player.dispose();
  });
});

describe("TrackPlayer — audio-clock position", () => {
  /** A buffered player started at server time 0 over a 100-second decoded buffer. */
  async function bufferedAtZero() {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(wavBytes()));
    const ctx = stubAudioContext();
    ctx.decodeAudioData = async () => stubBuffer(100);
    const e = entry({ loop: true });
    const player = new TrackPlayer(ctx, new AssetResolver(), oneShotFor(ctx), e, dest(), () => {}, quietGate());
    player.sync(e, 0);
    await flush();
    return { ctx, e, player };
  }

  it("a context clock that stops while the server clock advances restarts the source at the server position", async () => {
    const { ctx, e, player } = await bufferedAtZero();
    expect(ctx.sources).toHaveLength(1);
    // The context is suspended for 30 s: its clock does not move, the server clock does.
    player.sync(e, 30_000);
    expect(ctx.sources).toHaveLength(2);
    expect(ctx.sources[0].stop).toHaveBeenCalledTimes(1);
    expect(ctx.sources[1].start).toHaveBeenCalledWith(0, 30);
    player.dispose();
  });

  it("a context clock that advances with the server clock leaves the running source alone", async () => {
    const { ctx, e, player } = await bufferedAtZero();
    ctx.currentTime = 30;
    player.sync(e, 30_000);
    expect(ctx.sources).toHaveLength(1);
    expect(ctx.sources[0].stop).not.toHaveBeenCalled();
    player.dispose();
  });

  it("after the recovery restart the audible position is within the seek threshold of the server position", async () => {
    const { ctx, e, player } = await bufferedAtZero();
    player.sync(e, 30_000);
    // The new source is anchored on the context clock at the restart: a further 10 s of both
    // clocks keeps it in step, so no second restart.
    ctx.currentTime = 10;
    player.sync(e, 40_000);
    expect(ctx.sources).toHaveLength(2);
    player.dispose();
  });
});

describe("TrackPlayer — short sounds and removal", () => {
  function started(durationSecs: number, lengthSecs: number | null = null, fromStart = true) {
    const ctx = stubAudioContext();
    const el = stubMediaElement();
    el.duration = durationSecs;
    setMediaElementFactory(() => el);
    const player = new TrackPlayer(ctx, new AssetResolver(), oneShotFor(ctx), entry(), dest(), () => {}, quietGate(), lengthSecs, fromStart);
    return { el, player };
  }

  it("does not pull a short sound forward when its element loaded late", () => {
    const { el, player } = started(0.8, 0.8);
    el.currentTime = 0.1;
    player.sync(entry(), 600);
    expect(el.currentTime).toBe(0.1);
  });

  it("leaves a short sound at its start through every sync while its file loads", () => {
    const { el, player } = started(Number.NaN, 2);
    player.sync(entry(), 50);
    player.sync(entry(), 700);
    player.sync(entry({ gain: 0.5 }), 1_700);
    expect(el.currentTime).toBe(0);
  });

  it("pulls a short sound that was already under way when it was first seen to the shared position", () => {
    const { el, player } = started(Number.NaN, 2, false);
    player.sync(entry(), 700);
    expect(el.currentTime).toBeCloseTo(0.7, 5);
  });

  it("still pulls a long track to the shared position", () => {
    const { el, player } = started(120);
    player.sync(entry(), 30_000);
    expect(el.currentTime).toBeCloseTo(30, 5);
  });

  it("lets a sound removed at its end finish, but cuts one removed earlier", () => {
    vi.useFakeTimers();
    const { el, player } = started(2, 2);
    player.sync(entry(), 1_000);
    expect(player.release(500, () => {})).toBe(false);
    const done = vi.fn();
    expect(player.release(1_950, done)).toBe(true);
    expect(el.paused).toBe(false);
    el.onended?.(new Event("ended"));
    expect(done).toHaveBeenCalledTimes(1);
    expect(el.paused).toBe(true);
    vi.useRealTimers();
  });

  it("goes by the length the server stored when the element's own duration is longer", () => {
    vi.useFakeTimers();
    const cut = started(1.006, 0.3);
    cut.player.sync(entry(), 0);
    expect(cut.player.release(100, () => {})).toBe(false);

    const { el, player } = started(1.006, 0.3);
    player.sync(entry(), 0);
    const done = vi.fn();
    expect(player.release(300, done)).toBe(true);
    el.currentTime = 0.2;
    vi.advanceTimersByTime(100);
    expect(done).not.toHaveBeenCalled();
    el.currentTime = 0.3;
    vi.advanceTimersByTime(100);
    expect(done).toHaveBeenCalledTimes(1);
    expect(el.paused).toBe(true);
    vi.useRealTimers();
  });

  it("stops a long track or one of unknown length when its entry is gone, however late", () => {
    const long = started(120, 120);
    long.player.sync(entry(), 0);
    expect(long.player.release(120_000, () => {})).toBe(false);

    const unknown = started(2);
    unknown.player.sync(entry(), 0);
    expect(unknown.player.release(2_000, () => {})).toBe(false);
  });

  it("does not release a paused or already ended player", () => {
    const { el, player } = started(2, 2);
    player.sync(entry({ pausedAt: 1_900 }), 1_900);
    expect(player.release(1_950, () => {})).toBe(false);
    player.sync(entry(), 1_900);
    el.currentTime = 2;
    expect(player.release(1_950, () => {})).toBe(false);
  });
});
