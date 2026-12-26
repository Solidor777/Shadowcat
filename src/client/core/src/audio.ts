import type { PlayingTrack } from "@shadowcat/types";
import type { WireAudioOp } from "./wire";

/** A device-independent audio bus. Mirrors `crate::data::engine::audio::AudioChannel`'s three
 * server-known values PLUS the two client-only mixer buses (`"master"`, `"ui"`) the server
 * never sees — a track or emitter always names one of the three server values; `"master"`/
 * `"ui"` exist only as `AudioApi.channels` keys for device volume/mute. */
export type AudioChannelId = "master" | "music" | "ambience" | "sfx" | "ui";

/** One channel's device gain + mute state (the values of `AudioApi.channels`). */
export interface AudioChannelState {
  /** Device gain multiplier, `0..=1`. */
  gain: number;
  /** Whether the channel is muted (mixed at gain 0 regardless of `gain`). */
  muted: boolean;
}

/** The fields `AudioApi.setChannel` changes; an omitted field is left as is. */
export interface AudioChannelPatch {
  /** The new gain, `0..=1`; omitted = unchanged. */
  gain?: number;
  /** The new mute state; omitted = unchanged. */
  muted?: boolean;
}

/** Where a sound comes from, the fields of its `PlayingTrack` that name its default volume: the
 * playlist track, or the active scene's background list when `backgroundGain` is set without a
 * playlist. */
export type SoundSource = Pick<PlayingTrack, "asset" | "playlist" | "trackIndex" | "backgroundGain">;

/** This device's own setting for one sound (an asset): it replaces the sound's playlist or
 * caller volume and can silence it, and applies whenever the sound plays again. */
export interface SoundPreference {
  /** The user's own volume, `0..=1`; absent = follow the volume the sound arrives with. Not used for
   * a sound whose default volume this user may edit: they hear the default. */
  gain?: number;
  /** Whether the user silenced this sound; the volume is kept. */
  muted?: boolean;
}

/** The fields `AudioApi.setSound` changes; an omitted field is left as is. */
export interface SoundPatch {
  /** The new own volume, `0..=1`; `null` resets to the volume the sound arrives with;
   * omitted = unchanged. */
  gain?: number | null;
  /** The new mute state; omitted = unchanged. */
  muted?: boolean;
}

/** One entry of `AudioApi.recent`: a sound this device played, with the bus and the volume it
 * arrived with, so a replay sounds as it did. */
export interface RecentSound {
  /** The asset id. */
  asset: string;
  /** The bus the sound played through. */
  channel: AudioChannelId;
  /** The volume the sound arrived with (the playlist track's gain, or the one-shot's gain),
   * before the user's own volume replaces it. */
  gain: number;
  /** The playlist track or background sound it was; absent for a one-shot. */
  source?: SoundSource;
}

/** Default length of `AudioApi.recent`. */
export const DEFAULT_RECENT_SIZE = 5;
/** Largest length of `AudioApi.recent`. */
export const MAX_RECENT_SIZE = 10;

/** The per-call options of `AudioApi.playOneShot`. */
export interface OneShotOptions {
  /** The bus to play through; default `"sfx"`. */
  channel?: AudioChannelId;
  /** Per-call gain multiplier against the channel's own gain; default `1`. */
  gain?: number;
  /** Whether the sound joins `AudioApi.recent`; default `false` (a preview or a replay is
   * not a played sound). */
  recent?: boolean;
  /** Whether the call is a preview button: the user's own mute for the sound is ignored (their
   * own volume, a muted channel and a muted master still apply); default `false`. */
  preview?: boolean;
  /** The playlist track or background sound the call previews or replays, so the user hears it at the
   * volume they would hear it at when the server plays it; absent = a sound of its own. */
  source?: SoundSource;
}

/** A registered ducking demand source (`DuckController.addSource`). Any number may be active;
 * the controller's effective gain is `1 - max(every source's current demand) * depth`. */
export interface DuckSource {
  /** Set this source's demand, `0..=1` (1 = fully ducked). The controller takes the max across
   * every registered source, never a sum (two simultaneous full-demand sources duck no harder
   * than one).
   * @param level The new demand level. */
  set(level: number): void;
}

/** Default duck depth: `gain = 1 - demand * depth` at full demand. */
export const DEFAULT_DUCK_DEPTH = 0.7;

/** The mixer's master ducking bus: any number of independent demand sources (mic voice-
 * activity, an OS audio-session monitor, a manual push-to-duck key) feed one shared duck gain,
 * applied to the `duckable` channels (music + ambience by default). */
export interface DuckController {
  /** Register a ducking source; returns its handle. Any number may be active simultaneously.
   * @param id A stable identifier for this source — it IS the dedup key: calling this twice
   * with the same `id` replaces the first source's demand slot rather than adding a second.
   * @returns The handle this source uses to report its demand. */
  addSource(id: string): DuckSource;
  /** Unregister a source by the id it was added with. A source that never registered is a
   * no-op.
   * @param id The source's id, as passed to `addSource`. */
  removeSource(id: string): void;
  /** The current effective duck gain, `0..=1` (1 = no ducking). Reactive: a caller reading this
   * through a framework-provided reactive wrapper (see `@shadowcat/ui-kit`'s shell wiring)
   * re-renders when it changes. */
  readonly gain: number;
  /** How hard an active demand source ducks, `0..=1` (the effective gain floor is `1 - depth`
   * when demand is fully saturated). Per-device: seeded from and persisted to this device's own
   * `shadowcat.audio` mirror, never server state. Reactive, same wrapper as `gain`. */
  readonly depth: number;
  /** Change the duck depth; clamped to `0..=1`. Re-targets the smoothed gain on the next tick
   * (does not jump instantly) and persists the new value to this device's `shadowcat.audio`
   * mirror.
   * @param depth The new depth, `0..=1`. */
  setDepth(depth: number): void;
}

/** The per-device mixer + transport-observer seam every UI surface reads. Server-side ownership
 * (the `playlist`/`audio-state` engine doc types, the `"audibility"` derived channel, the
 * transcode pipeline) lives entirely in the Rust server; this interface is the CLIENT's own
 * device state (channel gains/mutes, ducking, one-shot playback) plus a thin wrapper over the
 * `AudioTransport`/`AudioListenAs` wire frames. Exposed as `AppContext.audio`. */
export interface AudioApi {
  /** Per-channel device gain + mute state, keyed by `AudioChannelId` (all five buses, including
   * the client-only `"master"`/`"ui"`). Reactive when read through the shell's context wrapper. */
  readonly channels: Record<AudioChannelId, AudioChannelState>;
  /** Adjust one channel's device gain and/or mute state; omitted fields are unchanged.
   * @param id The channel to adjust.
   * @param patch The fields to change. */
  setChannel(id: AudioChannelId, patch: AudioChannelPatch): void;
  /** This device's own per-sound volume and mute, keyed by asset id; a sound with neither has no
   * entry. Reactive when read through the shell's context wrapper. */
  readonly sounds: Readonly<Record<string, SoundPreference>>;
  /** Change this device's own volume and/or mute for one sound; omitted fields are unchanged.
   * A playing sound follows at once; the setting applies whenever the sound plays again.
   * @param asset The asset id of the sound.
   * @param patch The fields to change. */
  setSound(asset: string, patch: SoundPatch): void;
  /** The sounds this device played last, newest first, without duplicates and at most
   * `recentSize` long: playlist tracks and one-shots that asked to be listed. Reactive when read
   * through the shell's context wrapper. */
  readonly recent: readonly RecentSound[];
  /** How many sounds `recent` keeps, `0..=MAX_RECENT_SIZE`; `0` keeps none. Reactive when read
   * through the shell's context wrapper. */
  readonly recentSize: number;
  /** Change how many sounds `recent` keeps; clamped and rounded to `0..=MAX_RECENT_SIZE`, and an
   * older entry beyond the new size is dropped.
   * @param size The new size. */
  setRecentSize(size: number): void;
  /** Unlocks this device's `AudioContext` — Web Audio requires a user gesture before any sound
   * can play; the shell's `AudioUnlock` control calls this from a click handler. Idempotent:
   * calling it again after a successful unlock resolves immediately. Also the retry path after
   * `needsGesture` turned `true`: it asks the context to resume and every refused element to
   * play again.
   * @returns Resolves once the context is running, or once the bounded resume wait elapsed
   * with `needsGesture` set. */
  unlock(): Promise<void>;
  /** Whether this device needs a user gesture before audio can play: the browser refused a
   * `play()`, a `resume()` was rejected, or the context is still not running after a bounded
   * wait (`RESUME_WAIT_MS` in `@shadowcat/audio`). The shell shows its unlock control while
   * this is `true`; a successful `unlock()` or the context running again clears it. Reactive
   * when read through the shell's context wrapper. */
  readonly needsGesture: boolean;
  /** The shared engine `AudioContext`, for a consumer that needs to register its own
   * `AudioWorkletNode` against the SAME graph `AudioApi` otherwise owns entirely (the
   * ducking module's `MicVadSource`). `null` until `unlock()` resolves —
   * Web Audio requires a user gesture before a context exists at all.
   * @returns The engine's `AudioContext`, or `null` before `unlock()` resolves. */
  context(): AudioContext | null;
  /** The shared ducking bus (see `DuckController`). */
  readonly duck: DuckController;
  /** Play a one-shot sound effect by asset id, at channel gain (times an optional per-call
   * override) — used by a VFX's paired sound and UI cues. Does nothing if the device is not
   * yet unlocked (the pending state is NOT queued for one-shots, unlike transport state — a
   * missed UI cue is inconsequential).
   * @param asset Asset id of the sound to play.
   * @param opts Optional channel override (default `"sfx"`) and gain multiplier. */
  playOneShot(asset: string, opts?: OneShotOptions): void;
  /** The calibrated server clock, ms — a thin forwarder to `WsClient.serverNow()`. Drives live
   * playlist-position readouts (a playhead computed from `PlayingTrack.startedAt` against this
   * clock, never `Date.now()` directly).
   * @returns The current calibrated server time, ms. */
  serverNow(): number;
  /** Send a GM-only transport op — a thin forwarder to `WsClient.audioTransport(op)`.
   * Fire-and-forget: success is the broadcast `audio-state` Update echo, a refusal arrives as
   * `onAudioError`.
   * @param op The transport operation to apply. */
  transport(op: WireAudioOp): void;
  /** Begin prefetching `asset`'s stream ahead of an anticipated playlist advance (see
   * `resolveNextTrackAsset`), so the advance itself has no audible gap while the browser
   * fetches/decodes. Never a playback command — the asset is not connected to the mixer graph
   * and never plays. Bounded to at most one preloaded track at a time: calling this again with
   * a different asset releases the currently-preloaded one unless real playback has already
   * taken it over. A no-op before `unlock()` (nothing to preload into before a device gesture).
   * @param asset Asset id to prefetch. */
  preload(asset: string): void;
  /** GM-only: set (or clear) this device's spatial-audio listening token — a preview seam
   * independent of any token this connection owns (`ClientMsg::AudioListenAs`). Fire-and-forget,
   * no correlated reply (mirrors `transport`'s own contract): takes effect on the next
   * `"audibility"` channel push. A non-GM caller is a no-op server-side (the frame is simply
   * ignored — `AudioListenAs` carries no refusal path since it can never disclose anything a
   * GM does not already see).
   * @param token The token to listen as, or `null` to clear the override. */
  listenAs(token: string | null): void;
  /** The token last passed to `listenAs`, whoever called it; `null` for the usual listening place.
   * Reactive, so a control showing the choice follows a change made elsewhere. */
  readonly listeningAs: string | null;
}
