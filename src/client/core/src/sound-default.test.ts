import { describe, expect, it } from "vitest";
import { DocumentStore } from "./store";
import { buildPlaylistDoc, type PlaylistTrack } from "./playlist-docs";
import { buildSceneDoc } from "./scene-docs";
import { buildWorldSettingsDoc } from "./__fixtures__/config-docs";
import { playlistStartGain, soundDefault } from "./sound-default";
import type { WireDocument } from "./wire";

function storeWith(...docs: WireDocument[]): DocumentStore {
  const store = new DocumentStore();
  store.applyCommand({ seq: 1, world_id: "w1", author: "u", ts: 0, ops: docs.map((doc) => ({ op: "create" as const, doc })) });
  return store;
}

function track(asset: string, gain: number): PlaylistTrack {
  return { asset, name: null, gain, loop: false, synced: false };
}

/** World settings that start ambience at 0.3 and show the scene `s1`. */
const SETTINGS = buildWorldSettingsDoc(
  "w1",
  {
    activeScene: "s1",
    audio: { spatial: null, occlusion: null, throughWallGain: null, musicStartGain: null, ambienceStartGain: 0.3, sfxStartGain: null, lateSoundWaitSecs: null },
  },
  "ws1",
);

describe("playlistStartGain", () => {
  it("is the playlist's own, else the world's for its channel, else full volume", () => {
    const store = storeWith(SETTINGS);
    expect(playlistStartGain({ tracks: [], mode: "sequential", channel: "ambience", startGain: 0 }, store)).toBe(0);
    expect(playlistStartGain({ tracks: [], mode: "sequential", channel: "ambience" }, store)).toBe(0.3);
    expect(playlistStartGain({ tracks: [], mode: "sequential", channel: "music" }, store)).toBe(1);
  });
});

describe("soundDefault", () => {
  const tracks = [track("a1", 0.2), track("b1", 0.4), track("a1", 0.6)];
  const playlist = buildPlaylistDoc("w1", "Weather", { tracks, mode: "sequential", channel: "ambience" }, { id: "pl1" });

  it("finds a playlist track at the place it has now, the nearest of several with the same sound", () => {
    const store = storeWith(playlist, SETTINGS);
    const found = (asset: string, trackIndex: number) => soundDefault({ asset, playlist: "pl1", trackIndex, backgroundGain: 0.5 }, store);
    expect(found("a1", 0)).toMatchObject({ path: "/engine/tracks/0/gain", gain: 0.2, startGain: 0.3, itemGain: 0.5 });
    expect(found("a1", 2)).toMatchObject({ path: "/engine/tracks/2/gain", gain: 0.6 });
    expect(found("b1", 0)).toMatchObject({ path: "/engine/tracks/1/gain", gain: 0.4 });
    expect(found("gone", 0)).toBeUndefined();
  });

  it("finds a single background sound in the active scene's list, and nothing for a sound played on its own", () => {
    const backgroundAudio = [
      { kind: "playlist" as const, playlist: "pl1", gain: 1 },
      { kind: "sound" as const, asset: "rain", gain: 0.7 },
    ];
    const store = storeWith(SETTINGS, buildSceneDoc("w1", { backgroundAudio }, "s1"));
    const found = soundDefault({ asset: "rain", playlist: null, trackIndex: 0, backgroundGain: 0.7 }, store);
    expect(found).toMatchObject({ path: "/engine/backgroundAudio/1/gain", gain: 0.7, startGain: 1, itemGain: 1 });
    expect(found?.doc.id).toBe("s1");
    expect(soundDefault({ asset: "rain", playlist: null, trackIndex: 0 }, store)).toBeUndefined();
    expect(soundDefault({ asset: "pl1", playlist: null, trackIndex: 0, backgroundGain: 1 }, store)).toBeUndefined();
  });
});
