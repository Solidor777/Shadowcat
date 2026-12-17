// @vitest-environment node
import { describe, it, expect, afterEach } from "vitest";
import { vi } from "vitest";
import { entry, rig, settle, state } from "./__fixtures__/engineHarness";

/** Loudness metadata that gives every asset a ten-second length. */
const loudness = { get: () => ({ loudness_gain_db: 0, duration_ms: 10_000 }), warm: async () => {} };

afterEach(() => vi.restoreAllMocks());

/** A playlist entry on the music channel.
 * @param id The entry id.
 * @param over Fields to override.
 * @returns The entry.
 * @example
 * ```ts
 * track("e1").playlist; // "p1"
 * ```
 */
function track(id: string, over = {}) {
  return entry(id, { playlist: "p1", synced: false, ...over });
}

describe("AudioEngine - a listener behind the server", () => {
  it("finishes the track it hears, then plays the next one from its start", async () => {
    const { engine, elements, clock } = rig({ loudness });
    await engine.unlock();
    engine.applyState(state(track("e1")));
    expect(elements).toHaveLength(1);
    clock.ms = 10_000;
    engine.applyState(state(track("e2", { startedAt: 10_000 })));
    expect(elements).toHaveLength(1);
    expect(elements[0].paused).toBe(false);
    elements[0].onended?.(new Event("ended"));
    await settle();
    expect(elements).toHaveLength(2);
    expect(elements[1].paused).toBe(false);
    expect(elements[1].currentTime).toBe(0);
  });

  it("hears every track of a playlist that moved on twice, in order", async () => {
    const { engine, elements, clock } = rig({ loudness });
    await engine.unlock();
    engine.applyState(state(track("e1")));
    clock.ms = 10_000;
    engine.applyState(state(track("e2", { startedAt: 10_000 })));
    clock.ms = 20_000;
    engine.applyState(state(track("e3", { startedAt: 20_000 })));
    expect(elements).toHaveLength(1);
    elements[0].onended?.(new Event("ended"));
    await settle();
    expect(elements).toHaveLength(2);
    elements[1].onended?.(new Event("ended"));
    await settle();
    expect(elements).toHaveLength(3);
    expect(elements[2].paused).toBe(false);
  });

  it("drops what it still had to hear when the playlist is stopped", async () => {
    const { engine, elements, clock } = rig({ loudness });
    await engine.unlock();
    engine.applyState(state(track("e1")));
    clock.ms = 10_000;
    engine.applyState(state(track("e2", { startedAt: 10_000 })));
    engine.applyState(state());
    expect(elements[0].paused).toBe(true);
    elements[0].onended?.(new Event("ended"));
    await settle();
    expect(elements).toHaveLength(1);
  });

  it("cuts to the new track at once on Next, which removes a track before its end", async () => {
    const { engine, elements, clock } = rig({ loudness });
    await engine.unlock();
    engine.applyState(state(track("e1")));
    clock.ms = 3_000;
    engine.applyState(state(track("e2", { startedAt: 3_000 })));
    await settle();
    expect(elements[0].paused).toBe(true);
    expect(elements).toHaveLength(2);
    expect(elements[1].paused).toBe(false);
  });

  it("starts a Synced track at once and drops the track a listener was still hearing", async () => {
    const { engine, elements, clock } = rig({ loudness });
    await engine.unlock();
    engine.applyState(state(track("e1")));
    clock.ms = 10_000;
    engine.applyState(state(track("e2", { startedAt: 10_000, synced: true })));
    await settle();
    expect(elements[0].paused).toBe(true);
    expect(elements).toHaveLength(2);
    expect(elements[1].paused).toBe(false);
  });

  it("keeps a track playing through Pause and goes on from there on Resume", async () => {
    const { engine, elements, clock } = rig({ loudness });
    await engine.unlock();
    engine.applyState(state(track("e1")));
    clock.ms = 4_000;
    engine.applyState(state(track("e1", { pausedAt: 4_000 })));
    expect(elements).toHaveLength(1);
    expect(elements[0].paused).toBe(true);
    clock.ms = 9_000;
    engine.applyState(state(track("e1", { startedAt: 5_000 })));
    expect(elements).toHaveLength(1);
  });
});

describe("AudioEngine - effects and the wait", () => {
  it("plays an effect that is ready within the wait from its start, whatever the server time", async () => {
    const { engine, ctx, clock } = rig({ loudness });
    await engine.unlock();
    clock.ms = 4_000;
    engine.applyState(state(entry("fx", { channel: "sfx", synced: false })));
    await settle();
    expect(ctx.sources).toHaveLength(1);
    expect(ctx.sources[0].start).toHaveBeenCalledWith(0, 0);
  });

  it("skips an effect that is ready after the wait", async () => {
    const { engine, ctx, clock } = rig({ loudness });
    await engine.unlock();
    clock.ms = 7_000;
    engine.applyState(state(entry("fx", { channel: "sfx", synced: false })));
    await settle();
    expect(ctx.sources).toHaveLength(0);
  });

  it("takes the wait from the world setting", async () => {
    const { engine, ctx, clock } = rig({ loudness, lateSoundWaitSecs: () => 10 });
    await engine.unlock();
    clock.ms = 7_000;
    engine.applyState(state(entry("fx", { channel: "sfx", synced: false })));
    await settle();
    expect(ctx.sources).toHaveLength(1);
  });

  it("puts no wait on a looping effect", async () => {
    const { engine, ctx, clock } = rig({ loudness });
    await engine.unlock();
    clock.ms = 60_000;
    engine.applyState(state(entry("fire", { channel: "sfx", loop: true, synced: false })));
    await settle();
    expect(ctx.sources).toHaveLength(1);
  });

  it("lets effects overlap", async () => {
    const { engine, ctx } = rig({ loudness });
    await engine.unlock();
    engine.applyState(state(entry("a", { channel: "sfx", synced: false }), entry("b", { channel: "sfx", synced: false })));
    await settle();
    expect(ctx.sources).toHaveLength(2);
  });
});
