import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/svelte";
import {
  DocumentStore,
  buildPlaylistDoc,
  buildSceneDoc,
  sliderPositionToGain,
  type AudioApi,
  type SoundSource,
  type WireDocument,
  type WireOperation,
} from "@shadowcat/core";
import { buildWorldSettingsDoc } from "@shadowcat/core/test";
import { setAppContextForTest } from "./__fixtures__/appContextTest";
import SoundVolume from "./SoundVolume.svelte";

afterEach(cleanup);

const TRACK: SoundSource = { asset: "a1", playlist: "pl1", trackIndex: 0 };
const ALONE: SoundSource = { asset: "fx1", playlist: null, trackIndex: 0 };
const HALF = sliderPositionToGain(0.5);

/** The slider, its value text and its reset button, over a world with one playlist track at 60 % that
 * starts its tracks at 40 %, and one background sound at 70 %. Edits land in the store.
 * @param source What plays.
 * @param edits Whether this user may edit documents.
 * @param sounds This user's own volumes.
 * @returns The controls and what they sent.
 * @example
 * ```
 * const { slider } = show(TRACK, true);
 * ```
 */
function show(source: SoundSource, edits: boolean, sounds: AudioApi["sounds"] = {}) {
  const documents = new DocumentStore();
  const apply = (seq: number, ops: WireOperation[]) => documents.applyCommand({ seq, world_id: "w1", author: "u", ts: 0, ops });
  const docs: WireDocument[] = [
    buildPlaylistDoc(
      "w1",
      "Weather",
      { tracks: [{ asset: "a1", name: null, gain: 0.6, loop: false, synced: false }], mode: "sequential", channel: "music", startGain: 0.4 },
      { id: "pl1" },
    ),
    buildSceneDoc("w1", { backgroundAudio: [{ kind: "sound", asset: "rain", gain: 0.7 }] }, "s1"),
    buildWorldSettingsDoc("w1", { activeScene: "s1" }, "ws1"),
  ];
  apply(1, docs.map((doc) => ({ op: "create" as const, doc })));
  const changes: unknown[] = [];
  const setSound = vi.fn();
  let seq = 1;
  const context = setAppContextForTest({
    documents,
    canEdit: () => edits,
    audio: { sounds, setSound } as unknown as AudioApi,
    dispatchIntent: (ops: WireOperation[]) => {
      changes.push(...ops.flatMap((op) => (op.op === "update" ? op.changes : [])));
      apply(++seq, ops);
    },
  });
  render(SoundVolume, { props: { source, name: "Rain", arrived: 0.9, testid: "x" }, context });
  return {
    slider: screen.getByTestId("x-gain") as HTMLInputElement,
    value: () => screen.getByTestId("x-gain-value").textContent,
    reset: screen.getByTestId("x-gain-reset") as HTMLButtonElement,
    changes,
    setSound,
  };
}

describe("SoundVolume", () => {
  it("for a user who may edit the playlist it moves the track's default for everyone, whatever own volume they saved", async () => {
    const { slider, value, reset, changes, setSound } = show(TRACK, true, { a1: { gain: 0.1 } });
    expect(value()).toBe("60%");
    expect(slider.getAttribute("aria-label")).toBe("audio.defaultGainOf");
    await fireEvent.change(slider, { target: { value: "0.5" } });
    expect(changes).toEqual([{ path: "/engine/tracks/0/gain", old: 0.6, new: HALF }]);
    expect(value()).toBe(`${Math.round(HALF * 100)}%`);
    expect(reset.getAttribute("aria-label")).toBe("audio.resetDefaultGain");
    await fireEvent.click(reset);
    expect(changes[1]).toEqual({ path: "/engine/tracks/0/gain", old: HALF, new: 0.4 });
    expect(value()).toBe("40%");
    expect(reset.disabled).toBe(true);
    expect(setSound).not.toHaveBeenCalled();
  });

  it("for any other user it moves only their own volume, and the reset returns to the default", async () => {
    const { slider, value, reset, changes, setSound } = show(TRACK, false, { a1: { gain: 0.1 } });
    expect(value()).toBe("10%");
    expect(slider.getAttribute("aria-label")).toBe("audio.ownGainOf");
    await fireEvent.change(slider, { target: { value: "0.5" } });
    expect(setSound).toHaveBeenLastCalledWith("a1", { gain: HALF });
    expect(reset.getAttribute("aria-label")).toBe("audio.resetOwnGain");
    await fireEvent.click(reset);
    expect(setSound).toHaveBeenLastCalledWith("a1", { gain: null });
    expect(changes).toEqual([]);
    cleanup();
    const without = show(TRACK, false);
    expect(without.value()).toBe("60%");
    expect(without.reset.disabled).toBe(true);
  });

  it("the mute button toggles only this user's own mute of the sound, for every user, and leaves the volume alone", async () => {
    const { value, setSound } = show(TRACK, true, { a1: { muted: true } });
    const mute = screen.getByTestId("x-own-mute");
    expect(mute.getAttribute("aria-label")).toBe("audio.unmuteSound");
    await fireEvent.click(mute);
    expect(setSound).toHaveBeenLastCalledWith("a1", { muted: false });
    expect(value()).toBe("60%");
    cleanup();
    const other = show(TRACK, false);
    const unmuted = screen.getByTestId("x-own-mute");
    expect(unmuted.getAttribute("aria-label")).toBe("audio.muteSound");
    await fireEvent.click(unmuted);
    expect(other.setSound).toHaveBeenLastCalledWith("a1", { muted: true });
  });

  it("a background sound's default is its volume in the scene's list", async () => {
    const source: SoundSource = { asset: "rain", playlist: null, trackIndex: 0, backgroundGain: 0.7 };
    const { slider, reset, changes } = show(source, true);
    await fireEvent.change(slider, { target: { value: "0.5" } });
    await fireEvent.click(reset);
    expect(changes).toEqual([
      { path: "/engine/backgroundAudio/0/gain", old: 0.7, new: HALF },
      { path: "/engine/backgroundAudio/0/gain", old: HALF, new: 1 },
    ]);
  });

  it("a sound nobody can edit a default of keeps the personal slider for everyone, starting at the volume it arrived with", async () => {
    const { slider, value, changes, setSound } = show(ALONE, true);
    expect(value()).toBe("90%");
    expect(slider.getAttribute("aria-label")).toBe("audio.ownGainOf");
    await fireEvent.change(slider, { target: { value: "0.5" } });
    expect(setSound).toHaveBeenCalledWith("fx1", { gain: HALF });
    expect(changes).toEqual([]);
  });
});
