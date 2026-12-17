// The default volume of a sound the server plays, and where it is stored: the playlist track it comes
// from, or the item of the active scene's background list. A sound played on its own (a token's sound,
// an effect) has none.
import type { SoundSource } from "./audio";
import type { AudioChannel, PlaylistEngine } from "./playlist-docs";
import type { SceneEngine, WorldSettingsEngine } from "@shadowcat/types";
import type { ReadableDocuments } from "./store";
import type { WireDocument } from "./wire";

/** The volume a sound gets when it is added to a scene's background list. */
export const BACKGROUND_SOUND_START_GAIN = 1;

/** A sound's default volume: what everybody without a volume of their own hears. */
export interface SoundDefault {
  /** The document that holds it: the playlist, or the active scene. */
  doc: WireDocument;
  /** The JSON pointer of the volume within `doc`. */
  path: string;
  /** The volume, `0..=1`. */
  gain: number;
  /** The volume the sound would have if it were added now, `0..=1`. */
  startGain: number;
  /** The volume of the background item that plays the playlist, on top of the track's; `1` without
   * one. */
  itemGain: number;
}

/** The starting volume of a playlist: the volume a track gets when it is added. The playlist's own
 * where it sets one, else the world's for its channel, else full volume.
 * @param playlist The playlist's engine body.
 * @param documents The store the world's setting is read from.
 * @returns The volume, `0..=1`.
 * @example
 * ```ts
 * import { playlistStartGain, type ReadableDocuments } from "@shadowcat/core";
 *
 * declare const documents: ReadableDocuments;
 * playlistStartGain({ tracks: [], mode: "sequential", channel: "music", startGain: 0.4 }, documents); // 0.4
 * ```
 */
export function playlistStartGain(playlist: PlaylistEngine, documents: ReadableDocuments): number {
  return playlist.startGain ?? worldStartGain(playlist.channel, documents);
}

/** The world's starting volume for a channel, which a playlist that sets none of its own uses.
 * @param channel The playlist's channel.
 * @param documents The store the world's setting is read from.
 * @returns The volume, `0..=1`; full volume when the world sets none.
 * @example
 * ```ts
 * import { worldStartGain, type ReadableDocuments } from "@shadowcat/core";
 *
 * declare const documents: ReadableDocuments;
 * worldStartGain("music", documents);
 * ```
 */
export function worldStartGain(channel: AudioChannel, documents: ReadableDocuments): number {
  const audio = worldSettings(documents)?.audio;
  const leaf = { music: audio?.musicStartGain, ambience: audio?.ambienceStartGain, sfx: audio?.sfxStartGain }[channel];
  return leaf ?? 1;
}

/** The world's settings.
 * @param documents The store they are read from.
 * @returns The engine body, or `undefined` while the document is not loaded.
 * @example
 * ```
 * // private helper; exercised through the starting-volume cases
 * ```
 */
function worldSettings(documents: ReadableDocuments): WorldSettingsEngine | undefined {
  return documents.query("world-settings")[0]?.engine as WorldSettingsEngine | undefined;
}

/** The default volume of a sound and where it is stored. A playlist entry remembers the index its
 * track had when it started; a track moved within the playlist since is found again by its asset, the
 * nearest one when several tracks share it (server: `audio::state::source_track`).
 * @param source What plays.
 * @param documents The store the playlist or the scene is read from.
 * @returns The default, or `undefined` for a sound without one: played on its own, or no longer in
 *   the playlist or the list it came from.
 * @example
 * ```ts
 * import { soundDefault, type ReadableDocuments } from "@shadowcat/core";
 *
 * declare const documents: ReadableDocuments;
 * soundDefault({ asset: "a1", playlist: "pl1", trackIndex: 0 }, documents)?.path; // "/engine/tracks/0/gain"
 * ```
 */
export function soundDefault(source: SoundSource, documents: ReadableDocuments): SoundDefault | undefined {
  if (source.playlist == null) return source.backgroundGain == null ? undefined : backgroundDefault(source.asset, documents);
  const doc = documents.get(source.playlist);
  const playlist = doc?.engine as PlaylistEngine | undefined;
  if (!doc || !playlist) return undefined;
  let index = -1;
  playlist.tracks.forEach((track, i) => {
    const nearer = index < 0 || Math.abs(i - source.trackIndex) < Math.abs(index - source.trackIndex);
    if (track.asset === source.asset && nearer) index = i;
  });
  if (index < 0) return undefined;
  return {
    doc,
    path: `/engine/tracks/${index}/gain`,
    gain: playlist.tracks[index].gain,
    startGain: playlistStartGain(playlist, documents),
    itemGain: source.backgroundGain ?? 1,
  };
}

/** The default volume of a single sound of the active scene's background list.
 * @param asset The asset id of the sound.
 * @param documents The store the scene is read from.
 * @returns The default, or `undefined` when the list does not hold the sound.
 * @example
 * ```
 * // private helper; exercised through `soundDefault`
 * ```
 */
function backgroundDefault(asset: string, documents: ReadableDocuments): SoundDefault | undefined {
  const scene = worldSettings(documents)?.activeScene;
  const doc = scene == null ? undefined : documents.get(scene);
  const list = (doc?.engine as SceneEngine | undefined)?.backgroundAudio ?? [];
  const index = list.findIndex((item) => item.kind === "sound" && item.asset === asset);
  if (!doc || index < 0) return undefined;
  return {
    doc,
    path: `/engine/backgroundAudio/${index}/gain`,
    gain: list[index].gain,
    startGain: BACKGROUND_SOUND_START_GAIN,
    itemGain: 1,
  };
}
