// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { AssetResolver, type AudioStateEngine, type PlayingTrack, type SceneAudibility } from "@shadowcat/core";
import { AudioEngine, type AudioEngineOpts } from "./engine";
import { setMediaElementFactory } from "./track-player";
import { timerHarness, visibilityHarness } from "./__fixtures__/engineHarness";
import { stubAudioContext, stubBuffer, stubMediaElement, stubWasmDecoder, wavBytes } from "./__fixtures__/stubContext";

function entry(id: string, over: Partial<PlayingTrack> = {}): PlayingTrack {
  return {
    id,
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

function state(...playing: PlayingTrack[]): AudioStateEngine {
  return { playing, shuffleSeed: 0 };
}

/** A manually pumped raf/caf pair (production passes `requestAnimationFrame`). */
function pumpHarness() {
  let queued: ((now: number) => void) | null = null;
  return {
    raf: (cb: (now: number) => void): number => {
      queued = cb;
      return 1;
    },
    caf: (): void => {
      queued = null;
    },
    pump(now: number): void {
      const cb = queued;
      queued = null;
      cb?.(now);
    },
    hasQueued: (): boolean => queued !== null,
  };
}

function makeOpts(over: Partial<AudioEngineOpts> = {}): AudioEngineOpts {
  const pump = pumpHarness();
  return {
    resolver: new AssetResolver(),
    serverNow: () => 0,
    transport: vi.fn(),
    createContext: () => stubAudioContext(),
    createOggOpusDecoder: async () => stubWasmDecoder(),
    raf: pump.raf,
    caf: pump.caf,
    timer: timerHarness(),
    visibility: visibilityHarness(),
    ...over,
  };
}

beforeEach(() => {
  setMediaElementFactory(() => stubMediaElement());
});
afterEach(() => vi.restoreAllMocks());

describe("AudioEngine", () => {
  it("tracks pending state before unlock and applies it once unlock resolves", async () => {
    let elements = 0;
    setMediaElementFactory(() => {
      elements++;
      return stubMediaElement();
    });
    const engine = new AudioEngine(makeOpts());
    engine.applyState(state(entry("e1")));
    // No context yet: NO player exists — a streaming entry would have needed an element.
    expect(elements).toBe(0);
    await engine.unlock();
    expect(elements).toBe(1); // the queued state produced exactly one live player
    engine.applyState(state());
  });

  it("diffs applyState across successive calls: create, keep, remove", async () => {
    const engine = new AudioEngine(makeOpts());
    await engine.unlock();
    engine.applyState(state(entry("a"), entry("b")));
    engine.applyState(state(entry("b"), entry("c")));
    engine.applyState(state());
  });

  describe("preload", () => {
    it("is a no-op before unlock (nothing to preload into before a device gesture)", () => {
      let elements = 0;
      setMediaElementFactory(() => {
        elements++;
        return stubMediaElement();
      });
      const engine = new AudioEngine(makeOpts());
      engine.preload("next-track");
      expect(elements).toBe(0);
    });

    it("begins fetching the named asset once unlocked", async () => {
      const engine = new AudioEngine(makeOpts());
      await engine.unlock();
      let elements = 0;
      setMediaElementFactory(() => {
        elements++;
        return stubMediaElement();
      });
      engine.preload("next-track");
      expect(elements).toBe(1);
    });

    it("calls load() on the preload element — assigning src alone does not guarantee a fetch starts", async () => {
      const engine = new AudioEngine(makeOpts());
      await engine.unlock();
      const load = vi.fn();
      setMediaElementFactory(() => ({ ...stubMediaElement(), load }));
      engine.preload("next-track");
      expect(load).toHaveBeenCalledTimes(1);
    });

    it("is bounded to one preloaded track: preloading a second releases the first", async () => {
      const engine = new AudioEngine(makeOpts());
      await engine.unlock();
      const paused: string[] = [];
      let created = 0;
      setMediaElementFactory(() => {
        created++;
        const src = String(created);
        return {
          ...stubMediaElement(),
          get src() {
            return src;
          },
          set src(_v: string) {},
          pause: () => paused.push(src),
        };
      });
      engine.preload("track-a");
      engine.preload("track-b");
      expect(created).toBe(2);
      expect(paused).toEqual(["1"]); // the first preload was released, never a third
    });

    it("releases an unused preload on dispose", async () => {
      const engine = new AudioEngine(makeOpts());
      await engine.unlock();
      const paused: boolean[] = [];
      setMediaElementFactory(() => ({ ...stubMediaElement(), pause: () => paused.push(true) }));
      engine.preload("track-a");
      engine.dispose();
      expect(paused).toEqual([true]);
    });

    it("releases the preload once the real player takes over the same asset", async () => {
      const engine = new AudioEngine(makeOpts());
      await engine.unlock();
      const paused: boolean[] = [];
      setMediaElementFactory(() => ({ ...stubMediaElement(), pause: () => paused.push(true) }));
      engine.preload("a1"); // matches the entry() fixture's default asset
      engine.applyState(state(entry("e1", { asset: "a1" })));
      expect(paused).toEqual([true]);
    });
  });

  it("setChannel writes the live channel GainNode and clamps gain to 0..=1", async () => {
    const opts = makeOpts();
    const ctx = stubAudioContext();
    opts.createContext = () => ctx;
    const engine = new AudioEngine(opts);
    await engine.unlock();
    // Channel node order in unlock(): master, duck, then master/music/ambience/sfx/ui.
    const sfxNode = ctx.gains[5];
    engine.setChannel("sfx", { gain: 0.4 });
    expect(sfxNode.gain.value).toBe(0.4);
    engine.setChannel("sfx", { muted: true });
    expect(sfxNode.gain.value).toBe(0);
    engine.setChannel("sfx", { muted: false });
    expect(sfxNode.gain.value).toBe(0.4);
    engine.setChannel("sfx", { gain: 5 });
    expect(engine.channels.sfx.gain).toBe(1);
    expect(sfxNode.gain.value).toBe(1);
  });

  it("playOneShot before unlock is a silent no-op (never throws)", () => {
    const engine = new AudioEngine(makeOpts());
    expect(() => engine.playOneShot("a1")).not.toThrow();
  });

  it("reports the constructor's duckDepth before unlock", () => {
    const engine = new AudioEngine(makeOpts({ duckDepth: 0.2 }));
    expect(engine.duck.depth).toBe(0.2);
  });

  it("context() is null before unlock and the constructed context after", async () => {
    const opts = makeOpts();
    const ctx = stubAudioContext();
    opts.createContext = () => ctx;
    const engine = new AudioEngine(opts);
    expect(engine.context()).toBeNull();
    await engine.unlock();
    expect(engine.context()).toBe(ctx);
  });

  it("subscribe fires on setChannel and notifyAudioChanged, and unsubscribe stops it", () => {
    const engine = new AudioEngine(makeOpts());
    const calls: number[] = [];
    const unsub = engine.subscribe(() => calls.push(1));
    engine.setChannel("sfx", { gain: 0.5 });
    engine.notifyAudioChanged();
    expect(calls).toHaveLength(2);
    unsub();
    engine.setChannel("sfx", { gain: 0.7 });
    // An unsubscribed listener no longer fires.
    expect(calls).toHaveLength(2);
  });

  it("the duck loop drives the duck GainNode toward 1 - depth and back", async () => {
    const pump = pumpHarness();
    const opts = makeOpts({ raf: pump.raf, caf: pump.caf });
    const engine = new AudioEngine(opts);
    await engine.unlock();
    expect(pump.hasQueued()).toBe(true);
    engine.duck.addSource("mic").set(1);
    pump.pump(1_000);
    pump.pump(1_100);
    const ducked = engine.duck.gain;
    expect(ducked).toBeLessThan(1);
    expect(ducked).toBeGreaterThan(1 - engine.duck.depth);
    engine.duck.addSource("mic").set(0);
    for (let t = 1_200; t < 6_000; t += 200) pump.pump(t);
    expect(engine.duck.gain).toBeGreaterThan(ducked);
    engine.dispose();
    expect(pump.hasQueued()).toBe(false);
  });

  it("the duck loop notifies subscribe listeners only when the applied gain actually changes", async () => {
    const pump = pumpHarness();
    const opts = makeOpts({ raf: pump.raf, caf: pump.caf });
    const engine = new AudioEngine(opts);
    await engine.unlock();
    const calls: number[] = [];
    engine.subscribe(() => calls.push(1));

    // Moving the duck target: a pump that changes the applied gain fires a notification.
    engine.duck.addSource("mic").set(1);
    pump.pump(1_000);
    pump.pump(1_100);
    expect(calls.length).toBeGreaterThan(0);

    // A huge elapsed gap saturates the exponential smoothing to exact float parity with its
    // target, so the applied gain stops changing from here on.
    pump.pump(100_000);
    const settledCalls = calls.length;
    for (let t = 100_200; t < 102_000; t += 200) pump.pump(t);
    expect(calls.length, "no further notifications once the applied gain has settled").toBe(
      settledCalls,
    );
  });

  it("dispose cancels the duck loop's raf handle and disconnects every player node", async () => {
    const pump = pumpHarness();
    const opts = makeOpts({ raf: pump.raf, caf: pump.caf });
    const ctx = stubAudioContext();
    opts.createContext = () => ctx;
    const caf = vi.spyOn(opts, "caf");
    const engine = new AudioEngine(opts);
    await engine.unlock();
    engine.applyState(state(entry("e1")));
    engine.dispose();
    expect(caf).toHaveBeenCalledTimes(1);
    expect(ctx.mediaSources[0].disconnect).toHaveBeenCalledTimes(1);
    pump.pump(9_999); // no re-arm after dispose
    expect(pump.hasQueued()).toBe(false);
  });

  it("crossfades a replaced entry over the playlist's fadeMs instead of a hard cut", async () => {
    const opts = makeOpts({ fadeMsFor: (pid) => (pid === "pl1" ? 5 : 0) });
    const ctx = stubAudioContext();
    opts.createContext = () => ctx;
    const engine = new AudioEngine(opts);
    await engine.unlock();
    engine.applyState(state(entry("a", { playlist: "pl1" })));
    const oldSource = ctx.mediaSources[0];
    // The advance: same playlist, fresh id.
    engine.applyState(state(entry("b", { playlist: "pl1" })));
    // The outgoing player RAMPED to 0 (crossfade) rather than disconnecting immediately...
    const oldPlayerGains = ctx.gains.filter((g) => g.gain.value === 0);
    expect(oldPlayerGains.length).toBeGreaterThan(0);
    expect(oldSource.disconnect).not.toHaveBeenCalled();
    // ...and the incoming player exists (second element created).
    expect(ctx.mediaSources.length).toBe(2);
    // The deferred dispose lands after fadeMs.
    await new Promise((r) => setTimeout(r, 30));
    expect(oldSource.disconnect).toHaveBeenCalledTimes(1);
  });

  it("a buffered-loop entry creates a player without a media element", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(wavBytes()));
    const engine = new AudioEngine(makeOpts());
    await engine.unlock();
    engine.applyState(state(entry("e1", { loop: true })));
    engine.applyState(state());
  });

  it("with no Web Audio API, unlock resolves into the degraded bare-element mode (loops included)", async () => {
    const created: ReturnType<typeof stubMediaElement>[] = [];
    setMediaElementFactory(() => {
      const el = stubMediaElement();
      created.push(el);
      return el;
    });
    const engine = new AudioEngine(
      makeOpts({
        createContext: () => {
          throw new TypeError("undefined is not a constructor");
        },
      }),
    );
    // State arriving BEFORE unlock must still replay after the degraded unlock.
    engine.applyState(state(entry("e1", { loop: true })));
    await engine.unlock(); // must RESOLVE, not reject — streaming playback is still available
    expect(created).toHaveLength(1);
    expect(created[0].loop).toBe(true); // the element-loop fallback (a seam hiccup is accepted)
    // A state change drops the degraded player.
    engine.applyState(state());
    engine.applyState(state(entry("e2")));
    expect(created).toHaveLength(2);
    expect(created[1].loop).toBe(false);
  });

  it("in the degraded mode, setChannel drives the element's volume (mute included)", async () => {
    const created: ReturnType<typeof stubMediaElement>[] = [];
    setMediaElementFactory(() => {
      const el = stubMediaElement();
      created.push(el);
      return el;
    });
    const engine = new AudioEngine(
      makeOpts({
        createContext: () => {
          throw new TypeError("undefined is not a constructor");
        },
      }),
    );
    await engine.unlock();
    engine.setChannel("master", { gain: 1 });
    engine.setChannel("sfx", { gain: 1 });
    engine.applyState(state(entry("e1", { gain: 0.5 })));
    expect(created[0].volume).toBeCloseTo(0.5);
    engine.setChannel("sfx", { gain: 0.4 });
    expect(created[0].volume).toBeCloseTo(0.2);
    engine.setChannel("sfx", { muted: true });
    expect(created[0].volume).toBe(0);
  });

  it("in the degraded mode, playOneShot fires a detached element rather than no-op", async () => {
    const created: ReturnType<typeof stubMediaElement>[] = [];
    setMediaElementFactory(() => {
      const el = stubMediaElement();
      created.push(el);
      return el;
    });
    const engine = new AudioEngine(
      makeOpts({
        createContext: () => {
          throw new TypeError("undefined is not a constructor");
        },
      }),
    );
    await engine.unlock();
    engine.setChannel("master", { gain: 1 });
    engine.setChannel("sfx", { gain: 1 });
    engine.playOneShot("a1", { gain: 0.5 });
    expect(created).toHaveLength(1);
    expect(created[0].src).toContain("variant=opus");
    expect(created[0].volume).toBeCloseTo(0.5);
    expect(created[0].loop).toBe(false);
  });

  it("applyAudibility diffs emitters by token id: create, keep, remove", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(wavBytes()));
    const engine = new AudioEngine(makeOpts());
    await engine.unlock();
    const slice = (...tokens: string[]): SceneAudibility => ({
      scene: "s1",
      listener: "tok-listener",
      spatial: true,
      emitters: tokens.map((token) => ({ token, asset: "a-wind", gain: 0.5, pan: 0.2, muffled: false, loop: true })),
    });
    engine.applyAudibility(slice("a", "b"));
    engine.applyAudibility(slice("b", "c"));
    engine.applyAudibility(slice());
  });

  it("applyAudibility is queued until unlock, then replays", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(wavBytes()));
    const ctx = stubAudioContext();
    const engine = new AudioEngine(makeOpts({ createContext: () => ctx }));
    engine.applyAudibility({
      scene: "s1",
      listener: "tok-listener",
      spatial: true,
      emitters: [{ token: "tok-1", asset: "a-wind", gain: 0.5, pan: 0.2, muffled: false, loop: true }],
    });
    expect(ctx.sources).toHaveLength(0);
    await engine.unlock();
    await new Promise((r) => setTimeout(r, 20));
    expect(ctx.sources, "the queued slice produced exactly one live emitter").toHaveLength(1);
  });

  it("the local spatial() override composes with payload.spatial via AND, never touching gain", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(wavBytes()));
    const ctx = stubAudioContext();
    ctx.decodeAudioData = async () => stubBuffer(1, 48_000, 2);
    const engine = new AudioEngine(makeOpts({ createContext: () => ctx, spatial: () => false }));
    await engine.unlock();
    engine.applyAudibility({
      scene: "s1",
      listener: "tok-listener",
      spatial: true,
      emitters: [{ token: "tok-1", asset: "a-wind", gain: 0.5, pan: 0.9, muffled: false, loop: true }],
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(ctx.panners[0].pan.value, "the local opt-out centers panning").toBe(0);
    expect(ctx.gains[ctx.gains.length - 1].gain.value, "gain is never second-guessed").toBe(0.5);
  });

  it("in the degraded mode, emitters play through bare elements with loop and composed volume", async () => {
    const created: ReturnType<typeof stubMediaElement>[] = [];
    setMediaElementFactory(() => {
      const el = stubMediaElement();
      created.push(el);
      return el;
    });
    const engine = new AudioEngine(
      makeOpts({
        createContext: () => {
          throw new TypeError("undefined is not a constructor");
        },
      }),
    );
    await engine.unlock();
    engine.setChannel("master", { gain: 1 });
    engine.setChannel("sfx", { gain: 1 });
    engine.applyAudibility({
      scene: "s1",
      listener: "tok-listener",
      spatial: true,
      emitters: [{ token: "tok-1", asset: "a-wind", gain: 0.5, pan: 0.9, muffled: false, loop: true }],
    });
    expect(created).toHaveLength(1);
    expect(created[0].loop).toBe(true);
    expect(created[0].volume).toBeCloseTo(0.5);
    engine.setChannel("sfx", { muted: true });
    expect(created[0].volume, "a bus mute zeroes the degraded emitter immediately").toBe(0);
    // Removal pauses the element.
    engine.applyAudibility({ scene: "s1", listener: null, spatial: true, emitters: [] });
    engine.applyAudibility({
      scene: "s1",
      listener: null,
      spatial: true,
      emitters: [{ token: "tok-2", asset: "a-rain", gain: 1, pan: 0, muffled: false, loop: false }],
    });
    expect(created).toHaveLength(2);
  });

  it("in the degraded mode, a negative server-sent emitter gain clamps to 0 rather than reaching el.volume negative", async () => {
    const created: ReturnType<typeof stubMediaElement>[] = [];
    setMediaElementFactory(() => {
      const el = stubMediaElement();
      created.push(el);
      return el;
    });
    const engine = new AudioEngine(
      makeOpts({
        createContext: () => {
          throw new TypeError("undefined is not a constructor");
        },
      }),
    );
    await engine.unlock();
    engine.setChannel("master", { gain: 1 });
    engine.setChannel("sfx", { gain: 1 });
    engine.applyAudibility({
      scene: "s1",
      listener: "tok-listener",
      spatial: true,
      emitters: [{ token: "tok-1", asset: "a-wind", gain: -0.9, pan: 0, muffled: false, loop: true }],
    });
    expect(created[0].volume).toBeGreaterThanOrEqual(0);
    expect(created[0].volume).toBe(0);
  });

  async function flush(): Promise<void> {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  }

  it("keeps the streaming player playing until the loop player plays, when Loop is ticked", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(wavBytes()));
    const els: ReturnType<typeof stubMediaElement>[] = [];
    setMediaElementFactory(() => {
      const el = stubMediaElement();
      els.push(el);
      return el;
    });
    const engine = new AudioEngine(makeOpts());
    await engine.unlock();
    engine.applyState(state(entry("e1")));
    expect(els[0].paused).toBe(false);
    engine.applyState(state(entry("e1", { loop: true })));
    // The loop's file is still decoding: the music goes on.
    expect(els[0].paused).toBe(false);
    await flush();
    engine.applyState(state(entry("e1", { loop: true })));
    expect(els[0].paused).toBe(true);
    expect(els).toHaveLength(1);
  });

  it("keeps the loop player when Loop is cleared, for the server to move the entry on", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(wavBytes()));
    let elements = 0;
    setMediaElementFactory(() => {
      elements++;
      return stubMediaElement();
    });
    const engine = new AudioEngine(makeOpts());
    await engine.unlock();
    engine.applyState(state(entry("e1", { loop: true })));
    await flush();
    engine.applyState(state(entry("e1", { loop: false })));
    expect(elements).toBe(0);
  });

  it("lets a sound removed at its end finish and cuts one removed earlier", async () => {
    const els: ReturnType<typeof stubMediaElement>[] = [];
    setMediaElementFactory(() => {
      const el = stubMediaElement();
      el.duration = 2;
      els.push(el);
      return el;
    });
    let now = 1_000;
    const loudness = { get: () => ({ loudness_gain_db: 0, duration_ms: 2_000 }), warm: async () => {} };
    const engine = new AudioEngine(makeOpts({ serverNow: () => now, loudness }));
    await engine.unlock();
    engine.applyState(state(entry("a"), entry("b")));
    now = 500;
    engine.applyState(state(entry("a")));
    expect(els[1].paused).toBe(true);
    now = 1_950;
    engine.applyState(state());
    expect(els[0].paused).toBe(false);
    engine.dispose();
    expect(els[0].paused).toBe(true);
  });

  it("reports a track's end only for a sound whose length the server does not know", async () => {
    const els: ReturnType<typeof stubMediaElement>[] = [];
    setMediaElementFactory(() => {
      const el = stubMediaElement();
      els.push(el);
      return el;
    });
    const meta = { loudness_gain_db: 0, duration_ms: 1_000 };
    const loudness = {
      get: (id: string) => (id === "known" ? meta : { ...meta, duration_ms: null }),
      warm: async () => {},
    };
    const onTrackEnded = vi.fn();
    const engine = new AudioEngine(makeOpts({ loudness, onTrackEnded }));
    await engine.unlock();
    engine.applyState(state(entry("e1", { asset: "known" }), entry("e2", { asset: "unknown" })));
    els[0].onended?.(new Event("ended"));
    expect(onTrackEnded).not.toHaveBeenCalled();
    els[1].onended?.(new Event("ended"));
    expect(onTrackEnded).toHaveBeenCalledWith("e2");
  });

  /** A loudness source whose metadata (a stored length of `durationMs`) arrives when `open` runs. */
  function lateDetails(durationMs: number) {
    let known = false;
    let open!: () => void;
    const gate = new Promise<void>((r) => {
      open = () => {
        known = true;
        r();
      };
    });
    const loudness = { get: () => (known ? { loudness_gain_db: 0, duration_ms: durationMs } : null), warm: () => gate };
    return { loudness, open };
  }

  it("plays a short sound from its start when its details arrive after the first syncs", async () => {
    const els: ReturnType<typeof stubMediaElement>[] = [];
    setMediaElementFactory(() => {
      const el = stubMediaElement();
      els.push(el);
      return el;
    });
    const late = lateDetails(2_000);
    let now = 50;
    const engine = new AudioEngine(makeOpts({ serverNow: () => now, loudness: late.loudness }));
    await engine.unlock();
    engine.applyState(state(entry("e1")));
    expect(els).toHaveLength(0);
    now = 700;
    late.open();
    await flush();
    expect(els).toHaveLength(1);
    expect(els[0].paused).toBe(false);
    expect(els[0].currentTime).toBe(0);
    now = 1_700;
    engine.applyState(state(entry("e1")));
    expect(els[0].currentTime).toBe(0);
  });

  it("plays out a short sound that ended meanwhile, but not one that was stopped or first seen part-way", async () => {
    const els: ReturnType<typeof stubMediaElement>[] = [];
    setMediaElementFactory(() => {
      const el = stubMediaElement();
      els.push(el);
      return el;
    });
    const late = lateDetails(2_000);
    let now = 50;
    const engine = new AudioEngine(makeOpts({ serverNow: () => now, loudness: late.loudness }));
    await engine.unlock();
    engine.applyState(state(entry("ended")));
    now = 1_500;
    engine.applyState(state(entry("ended"), entry("stopped", { startedAt: 1_450 }), entry("joined")));
    now = 2_050;
    engine.applyState(state());
    expect(els).toHaveLength(0);
    late.open();
    await flush();
    const heard = els.filter((el) => !el.paused);
    expect(heard).toHaveLength(1);
    expect(heard[0].currentTime).toBe(0);
    heard[0].onended?.(new Event("ended"));
    expect(heard[0].paused).toBe(true);
  });
});
