// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest";
import { AssetResolver, type PlayingTrack } from "@shadowcat/core";
import type { AudioChannelId } from "@shadowcat/core";
import type { GainNodeLike } from "./context";
import { OneShotPlayer } from "./one-shot-player";
import { seekedTo, setMediaElementFactory, TrackPlayer } from "./track-player";
import { quietGate, stubAudioContext, stubMediaElement, stubWasmDecoder, wavBytes } from "./__fixtures__/stubContext";

afterEach(() => vi.restoreAllMocks());

/** A music entry.
 * @param over Fields to override.
 * @returns The entry.
 * @example
 * ```ts
 * track({ synced: true }).synced; // true
 * ```
 */
function track(over: Partial<PlayingTrack> = {}): PlayingTrack {
  return {
    id: "e1",
    playlist: null,
    trackIndex: 0,
    asset: "a1",
    channel: "music",
    gain: 1,
    loop: false,
    startedAt: 0,
    pausedAt: null,
    sessionPaused: false,
    synced: false,
    ...over,
  };
}

/** A pass-through gain node.
 * @returns The node.
 * @example
 * ```ts
 * gain().gain.value; // 1
 * ```
 */
function gain(): GainNodeLike {
  return { gain: { value: 1, setTargetAtTime: () => {} }, connect: () => {}, disconnect: () => {} };
}

/** A one-shot player over a stub context.
 * @param ctx The stub context.
 * @returns The player.
 * @example
 * ```ts
 * oneShot(stubAudioContext());
 * ```
 */
function oneShot(ctx: ReturnType<typeof stubAudioContext>): OneShotPlayer {
  const buses = { master: gain(), music: gain(), ambience: gain(), sfx: gain(), ui: gain() } as Record<AudioChannelId, GainNodeLike>;
  return new OneShotPlayer(ctx, new AssetResolver(), buses, async () => stubWasmDecoder());
}

describe("seekedTo", () => {
  it("reads a moved start of a playing entry as a Seek", () => {
    expect(seekedTo(track({ startedAt: 0 }), track({ startedAt: -20_000 }), 20)).toBe(20);
  });

  it("reads a changed paused offset as a Seek", () => {
    expect(seekedTo(track({ pausedAt: 5_000 }), track({ pausedAt: 9_000 }), 9)).toBe(9);
  });

  it("does not read Pause or Resume as a Seek", () => {
    expect(seekedTo(track(), track({ pausedAt: 5_000 }), 5)).toBeNull();
    expect(seekedTo(track({ pausedAt: 5_000 }), track({ startedAt: 8_000 }), 5)).toBeNull();
  });

  it("does not read clearing Loop as a Seek", () => {
    expect(seekedTo(track({ loop: true }), track({ startedAt: 30_000 }), 0)).toBeNull();
  });

  it("is no Seek before the first application", () => {
    expect(seekedTo(null, track(), 0)).toBeNull();
  });
});

describe("TrackPlayer - a late listener", () => {
  /** Sync a fresh streaming player at 50 s and return its element.
   * @param over Fields of the entry.
   * @returns The element.
   * @example
   * ```ts
   * lateElement({ synced: true });
   * ```
   */
  function lateElement(over: Partial<PlayingTrack>) {
    const ctx = stubAudioContext();
    const el = stubMediaElement();
    setMediaElementFactory(() => el);
    const player = new TrackPlayer(ctx, new AssetResolver(), oneShot(ctx), track(over), gain(), () => {}, quietGate());
    player.sync(track(over), 50_000);
    return { el, player };
  }

  it("puts a Synced track at the shared position", () => {
    expect(lateElement({ synced: true }).el.currentTime).toBeGreaterThan(40);
  });

  it("plays a track that is not Synced from its own start", () => {
    expect(lateElement({ synced: false }).el.currentTime).toBe(0);
  });

  it("moves a track that is not Synced only on a Seek", () => {
    const { el, player } = lateElement({ synced: false });
    player.sync(track({ startedAt: 10_000 }), 51_000);
    expect(el.currentTime).toBeGreaterThan(30);
  });
});

describe("OneShotPlayer.play with a wait", () => {
  it("plays a sound decoded within the wait", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(wavBytes()));
    const ctx = stubAudioContext();
    await oneShot(ctx).play("a1", {}, { now: () => 0, waitSecs: () => 5 });
    expect(ctx.sources).toHaveLength(1);
  });

  it("drops a sound decoded after the wait", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(wavBytes()));
    const ctx = stubAudioContext();
    let now = 0;
    ctx.decodeAudioData = async (...args) => {
      now = 6_000;
      return stubAudioContext().decodeAudioData(...args);
    };
    await oneShot(ctx).play("a1", {}, { now: () => now, waitSecs: () => 5 });
    expect(ctx.sources).toHaveLength(0);
  });
});
