import type {
  AssetResolver,
  AudioApi,
  AudioChannelId,
  AudioChannelPatch,
  AudioChannelState,
  AudioStateEngine,
  DuckController,
  OneShotOptions,
  PlayingTrack,
  RecentSound,
  SceneAudibility,
  SoundPatch,
  SoundPreference,
  WireAudioOp,
} from "@shadowcat/core";
import { DEFAULT_RECENT_SIZE, MAX_RECENT_SIZE } from "@shadowcat/core";
import type { AudioContextLike, GainNodeLike, MediaElementLike, WasmOpusDecoderLike } from "./context";
import { DEFAULT_DUCK_DEPTH, DuckControllerImpl } from "./duck-controller";
import { EmitterPlayer } from "./emitter-player";
import { FallbackTrackPlayer } from "./fallback-player";
import { OneShotPlayer } from "./one-shot-player";
import { PlaybackGate } from "./playback-gate";
import { createMediaElement, NATURAL_END_SLACK_SECS, pickStreamSrc, seekedTo, TrackPlayer } from "./track-player";
import { createOggOpusDecoder } from "./wasm";

/** A degraded-mode carried emitter's playback state (`AudioEngine.#fallbackEmitters`): the bare
 * element, the asset it currently plays (the restart key), and the server's resolved gain from
 * the latest audibility frame (recomposed with the live channel state on every `setChannel`). */
interface FallbackEmitter {
  /** The bare element (the ONLY playback object — there is no graph). */
  el: MediaElementLike;
  /** The asset the element currently plays. */
  asset: string;
  /** The server's resolved emitter gain from the latest audibility frame. */
  gain: number;
}

/** Period of the engine's synchronisation tick, ms: every tick re-applies the latest
 * `audio-state` so each player's position is re-measured against the server clock. */
export const SYNC_TICK_MS = 1000;

/** Longest the engine waits for a context to reach `"running"` after a `resume()` request,
 * ms. `resume()` can stay pending forever (WebKit before a gesture), so "not running after
 * this wait" is itself the signal that a user gesture is needed. */
export const RESUME_WAIT_MS = 2000;

/** The timer seam `AudioEngine` drives its synchronisation tick and its bounded resume wait
 * through (production passes the window's timers; tests drive a manual set). */
export interface AudioTimer {
  /** Schedule `cb` once after `ms` milliseconds.
   * @param cb The callback.
   * @param ms The delay, milliseconds.
   * @returns A handle for `clearTimeout`. */
  setTimeout(cb: () => void, ms: number): number;
  /** Cancel a schedule made by `setTimeout`.
   * @param handle The handle `setTimeout` returned. */
  clearTimeout(handle: number): void;
  /** Schedule `cb` every `ms` milliseconds.
   * @param cb The callback to run each period.
   * @param ms The period, milliseconds.
   * @returns A handle for `clearInterval`. */
  setInterval(cb: () => void, ms: number): number;
  /** Cancel a schedule made by `setInterval`.
   * @param handle The handle `setInterval` returned. */
  clearInterval(handle: number): void;
}

/** The page-visibility seam `AudioEngine` observes (production wraps `document.hidden` and the
 * `visibilitychange` event; the engine itself has no direct DOM access). */
export interface VisibilitySource {
  /** Whether the page is currently visible.
   * @returns `true` when visible. */
  isVisible(): boolean;
  /** Observe every visibility change.
   * @param cb Called after each change.
   * @returns An unsubscribe function. */
  subscribe(cb: () => void): () => void;
}

/** Channels every `AudioEngine` mixer graph carries (server-known three plus the two
 * client-only buses `AudioApi.channels` exposes device volume/mute for). */
const ALL_CHANNELS: AudioChannelId[] = ["master", "music", "ambience", "sfx", "ui"];
/** The volume every channel starts at for a user who never set one. */
export const DEFAULT_CHANNEL_GAIN = 0.5;
/** Channels the duck bus attenuates by default. */
const DEFAULT_DUCKABLE: AudioChannelId[] = ["music", "ambience"];

/** The part of an asset's metadata the engine reads. */
export interface LoudnessMeta {
  /** The stored correction in decibels; `null` when none is stored. */
  loudness_gain_db: number | null;
  /** The stored length in ms; `null` or absent when the server recorded none. The server moves a
   * sound of known length on by itself, so the engine reports a track's end only without it. */
  duration_ms?: number | bigint | null;
}

/** Where the engine reads each sound's loudness correction: the asset metadata the server stores
 * (`AssetMetaCache` satisfies it). */
export interface LoudnessSource {
  /** The cached metadata of an asset, or `null` while it is not loaded.
   * @param id The asset id.
   * @returns The asset's stored loudness correction in decibels (`null` when none is stored), or
   * `null` for the whole result while the asset is not loaded. */
  get(id: string): LoudnessMeta | null;
  /** Loads an asset's metadata into the cache.
   * @param id The asset id.
   * @returns Resolves once the load finished, whether it succeeded or not. */
  warm(id: string): Promise<unknown>;
}

/** Constructor options for `AudioEngine`. */
export interface AudioEngineOpts {
  /** The source of each sound's loudness correction. Without it every sound plays uncorrected. */
  loudness?: LoudnessSource;
  /** Resolves asset ids to serve URLs (the shell's shared `AssetResolver`). */
  resolver: AssetResolver;
  /** The calibrated server clock (`WsClient.serverNow()`), never `Date.now()` directly. */
  serverNow: () => number;
  /** Sends a GM transport op — a thin forwarder to `WsClient.audioTransport(op)`, injected so
   * this framework-neutral package never references `WsClient` directly. */
  transport: (op: WireAudioOp) => void;
  /** Lazily constructs the underlying `AudioContext`-shaped object, called exactly once, from
   * `unlock()` (Web Audio requires a user gesture before a context may run). */
  createContext: () => AudioContextLike;
  /** The WASM Ogg/Opus decoder factory behind the WebKit Ogg path — production defaults to
   * `wasm.ts`'s lazy singleton; tests inject a stub. */
  createOggOpusDecoder?: () => Promise<WasmOpusDecoderLike>;
  /** Called when a streaming track whose length the server does not store reaches its natural
   * end on this device; the server acts on it only when a GM sends it (see `AudioOp::TrackEnded`).
   * A track with a stored length reports nothing, because the server ends it by its own clock. The
   * shell wires this to `WsClient.audioTransport`. */
  onTrackEnded?: (id: string) => void;
  /** The crossfade duration for a replaced entry, ms, by source playlist id — the playlist
   * document's own `fadeMs`, looked up by the caller (this package never touches the
   * document store). `0`/absent = hard cut. */
  fadeMsFor?: (playlistId: string | null) => number;
  /** How long after its trigger a sound effect may become ready and still play, seconds: the
   * world's audio setting, read at each use so a change needs no reload. Absent = `DEFAULT_LATE_SOUND_WAIT_SECS`. */
  lateSoundWaitSecs?: () => number;
  /** Sets (or clears) the connection's spatial-audio listening override — connection state the
   * shell forwards to `WsClient.audioListenAs`, injected for the same reason `transport` is
   * (this framework-neutral package never references `WsClient` directly). Optional: a host
   * with no listen-as surface leaves it unset and `AudioEngine.listenAs` is a no-op. */
  listenAs?: (token: string | null) => void;
  /** Local device override for spatial rendering — the performance-settings seam
   * (`ctx.performance.current.spatialAudio`). Defaults to always-on when omitted, so every
   * environment without that wiring renders full spatial panning unconditionally. */
  spatial?: () => boolean;
  /** Starting duck depth, `0..=1` — seeded from this device's persisted audio mirror by the
   * caller; defaults to `DEFAULT_DUCK_DEPTH` when the caller has no persisted value. */
  duckDepth?: number;
  /** Schedules `cb` for the next animation frame; injected so tests can pump frames manually
   * without a browser event loop (production passes `requestAnimationFrame`). */
  raf: (cb: (now: number) => void) => number;
  /** Cancels a frame scheduled by `raf` (production passes `cancelAnimationFrame`). */
  caf: (handle: number) => void;
  /** The periodic source of the synchronisation tick (`SYNC_TICK_MS`). */
  timer: AudioTimer;
  /** The page-visibility source: a page returning to the foreground re-applies the latest
   * state immediately, because a background page's timers are throttled. */
  visibility: VisibilitySource;
}

/** A removed entry and the player that was playing it, if any. */
interface Gone {
  /** The `PlayingTrack.id`. */
  id: string;
  /** The entry as last known. */
  entry: PlayingTrack;
  /** Its player, or `null` when it had not started. */
  player: TrackPlayer | null;
}

/** An entry waiting for its loudness correction or for earlier tracks of its playlist to be heard. */
interface Waiting {
  /** The entry as the state holds it now. */
  entry: PlayingTrack;
  /** Where a Seek put the entry while it waited, seconds, or `null`. */
  seekTo: number | null;
}

/** What a listener still has to hear on one playlist. */
interface Lane {
  /** The players that play out their track after the entry left the state. */
  finishing: Set<TrackPlayer>;
  /** The timer that starts the next track while the current one has its crossfade left, or `null`. */
  timer: number | null;
}

/** How early, ms, past the crossfade length the overlap timer may fire and still count as due. */
const OVERLAP_SLACK_MS = 50;

/** How long after its trigger a sound effect may become ready and still play, seconds, when the
 * world sets none. */
export const DEFAULT_LATE_SOUND_WAIT_SECS = 5;

/** The per-world mixer graph: `master ← duck ← {music, ambience, sfx, ui}` `GainNode`s, one
 * `AudioContext` created lazily on `unlock()`. Implements `AudioApi` — this IS the concrete
 * class the shell wraps in a reactive adapter for `AppContext.audio`. */
export class AudioEngine implements AudioApi {
  /** The constructor options. */
  #opts: AudioEngineOpts;
  /** The lazily-constructed context (`null` until `unlock()`). */
  #context: AudioContextLike | null = null;
  /** The graph's master gain. */
  #master: GainNodeLike | null = null;
  /** The duck bus's gain node. */
  #duckNode: GainNodeLike | null = null;
  /** Every bus's live gain node, by channel id. */
  #channelNodes = new Map<AudioChannelId, GainNodeLike>();
  /** Every bus's device gain/mute state, by channel id. */
  #channelState: Record<AudioChannelId, AudioChannelState>;
  /** This device's own per-sound volume and mute, by asset id; an entry with neither is absent. */
  #sounds: Record<string, SoundPreference> = {};
  /** The sounds this device played, newest first (at most `#recentSize`). */
  #recent: RecentSound[] = [];
  /** How many sounds `#recent` keeps. */
  #recentSize = DEFAULT_RECENT_SIZE;
  /** The metadata load of each asset this engine asked for. */
  #loudnessLoads = new Map<string, Promise<void>>();
  /** Assets whose metadata load ended. */
  #loudnessSettled = new Set<string>();
  /** The latest audibility slice, re-applied when a loudness correction arrives. */
  #latestAudibility: SceneAudibility | null = null;
  /** The duck bus implementation. */
  #duckImpl: DuckControllerImpl;
  /** `subscribe` listeners, fired on every device-state mutation (`setChannel`, and paths
   * that mutate device state outside it via `notifyAudioChanged`). */
  #listeners = new Set<() => void>();
  /** The shared one-shot decode/LRU player (`null` until `unlock()`). */
  #oneShot: OneShotPlayer | null = null;
  /** Live track players, by `PlayingTrack.id`. */
  #trackPlayers = new Map<string, TrackPlayer>();
  /** Entries that have not started: waiting for their loudness correction or for the tracks
   * before them on their playlist, by `PlayingTrack.id`, in arrival order. */
  #pending = new Map<string, Waiting>();
  /** What each playlist's listener still has to hear, by playlist id. */
  #lanes = new Map<string, Lane>();
  /** Players whose entry was removed as their sound ended by itself: they play out the rest of
   * the sound and leave this set when done; `dispose()` stops them. */
  #finishing = new Set<TrackPlayer>();
  /** Loop players being prepared, by `PlayingTrack.id`, for an entry whose Loop was ticked: the
   * streaming player keeps playing until its replacement is decoded and playing. */
  #loopReplacements = new Map<string, TrackPlayer>();
  /** Live carried-emitter players, by emitter token id (`applyAudibility`'s diff key). */
  #emitterPlayers = new Map<string, EmitterPlayer>();
  /** Pending audibility slice to apply once `unlock()` completes — same rationale as
   * `#latestState`. */
  #pendingAudibility: SceneAudibility | null = null;
  /** True once `unlock()` found no Web Audio API at all — every playback path then degrades
   * to bare `<audio>` elements (`FallbackTrackPlayer` / a fire-and-forget one-shot element). */
  #noWebAudio = false;
  /** Live degraded players (`#noWebAudio` mode only), by `PlayingTrack.id`. */
  #fallbackPlayers = new Map<string, FallbackTrackPlayer>();
  /** Live degraded carried emitters (`#noWebAudio` mode only), by emitter token id. */
  #fallbackEmitters = new Map<string, FallbackEmitter>();
  /** The latest `AudioStateEngine` every `applyState` call received — the one source the
   * `unlock()` replay (Web Audio node creation before a context exists is impossible), the
   * synchronisation tick and the visibility trigger all re-apply. */
  #latestState: AudioStateEngine | null = null;
  /** Counts `dispose()` calls. A resume wait captures it before it awaits and abandons its
   * continuation when it changed, so a wait that outlives `dispose()` installs and notifies
   * nothing. */
  #disposals = 0;
  /** Whether the device needs a user gesture before it will play: set when the browser refuses
   * a `play()` for want of one, read through `needsGesture`. */
  #needsGesture = false;
  /** The one place every media element this engine owns is started (`PlaybackGate.play`). */
  #playGate = new PlaybackGate(() => this.#setNeedsGesture(true));
  /** The synchronisation tick's timer handle, or `null` before it starts / after `dispose()`. */
  #tickHandle: number | null = null;
  /** Unsubscribes the visibility observer, or `null` before it is installed / after `dispose()`. */
  #visibilityOff: (() => void) | null = null;
  /** The `raf` handle for the running duck-gain driver loop, or `null` before `unlock()`/after
   * `dispose()`. */
  #duckLoopHandle: number | null = null;
  /** The last duck gain applied to `#duckNode` — the driver writes `setTargetAtTime` only when
   * `DuckControllerImpl.gain` differs from this, avoiding a redundant ramp restart every frame. */
  #lastAppliedDuckGain: number | null = null;
  /** The single in-flight preload (`preload`'s bound of at most one track), or `null`. The
   * element is never connected to the graph and never played — its ONLY purpose is to start
   * the browser fetching the resource ahead of an anticipated playlist advance. */
  #preload: {
    /** The asset being preloaded. */
    asset: string;
    /** The element fetching it (never played, never graph-connected). */
    el: MediaElementLike;
  } | null = null;

  /** Construct the engine (no graph yet — `unlock()` builds it on the first user gesture).
   * @param opts The engine's dependencies and device hooks.
   * @example
   * ```
   * // constructed by the shell's world session — exercised through `engine.test.ts`
   * ```
   */
  constructor(opts: AudioEngineOpts) {
    this.#opts = opts;
    this.#duckImpl = new DuckControllerImpl(opts.duckDepth ?? DEFAULT_DUCK_DEPTH);
    this.#channelState = Object.fromEntries(
      ALL_CHANNELS.map((c) => [c, { gain: DEFAULT_CHANNEL_GAIN, muted: false }]),
    ) as Record<AudioChannelId, AudioChannelState>;
  }

  /** Whether the device needs a user gesture before audio can play (a refused `play()`).
   * @returns `true` while a gesture is required. */
  get needsGesture(): boolean {
    return this.#needsGesture;
  }

  /** Record a `needsGesture` change and notify subscribers when it changed.
   * @param value The new state.
   * @example
   * ```
   * // private; exercised through the `AudioEngine interruption and suspension recovery` and
   * // `AudioEngine start-up through the gate` describe blocks
   * ```
   */
  #setNeedsGesture(value: boolean): void {
    if (this.#needsGesture === value) return;
    this.#needsGesture = value;
    this.notifyAudioChanged();
  }

  /** Per-channel device gain + mute state, keyed by `AudioChannelId` (all five buses).
   * @returns The live channel state record. */
  get channels(): Record<AudioChannelId, AudioChannelState> {
    return this.#channelState;
  }

  /** The shared engine `AudioContext` (thin accessor over `#context`).
   * @returns The real `AudioContext`, or `null` before `unlock()` resolves.
   * @example
   * ```ts
   * // implements `AudioApi.context` — see that interface's own doc
   * ```
   */
  context(): AudioContext | null {
    // `#context` is typed `AudioContextLike` (the injected abstraction every other member of
    // this class uses), but `AudioEngineOpts.createContext`'s production implementation
    // constructs a real DOM `AudioContext`, which structurally satisfies `AudioContextLike`
    // (see `AudioNodeLike`'s own doc for the same real-class-satisfies-the-`*Like`-interface
    // precedent). A consumer needing `AudioWorkletNode` construction (`MicVadSource`) needs the
    // real type the abstraction does not model; a test double is never routed through this
    // accessor by production code.
    return this.#context as unknown as AudioContext | null;
  }

  /** This device's own per-sound volume and mute.
   * @returns The live record, keyed by asset id. */
  get sounds(): Readonly<Record<string, SoundPreference>> {
    return this.#sounds;
  }

  /** The sounds this device played last, newest first.
   * @returns The list. */
  get recent(): readonly RecentSound[] {
    return this.#recent;
  }

  /** How many sounds `recent` keeps.
   * @returns The size, `0..=MAX_RECENT_SIZE`. */
  get recentSize(): number {
    return this.#recentSize;
  }

  /** Change how many sounds `recent` keeps; the oldest beyond the new size are dropped.
   * @param size The new size, clamped and rounded to `0..=MAX_RECENT_SIZE`.
   * @example
   * ```ts
   * // implements `AudioApi.setRecentSize` — see that interface's own doc
   * ```
   */
  setRecentSize(size: number): void {
    this.#recentSize = Math.max(0, Math.min(MAX_RECENT_SIZE, Math.round(Number.isFinite(size) ? size : DEFAULT_RECENT_SIZE)));
    this.#recent = this.#recent.slice(0, this.#recentSize);
    this.notifyAudioChanged();
  }

  /** Change this device's own volume and/or mute for one sound, then re-apply the playing state
   * so a playing track follows at once. A sound left with neither a volume nor a mute loses its
   * entry.
   * @param asset The asset id of the sound.
   * @param patch The fields to change.
   * @example
   * ```ts
   * // implements `AudioApi.setSound` — see that interface's own doc
   * ```
   */
  setSound(asset: string, patch: SoundPatch): void {
    const next: SoundPreference = { ...this.#sounds[asset] };
    if (patch.gain === null) delete next.gain;
    else if (patch.gain !== undefined) next.gain = Math.max(0, Math.min(1, patch.gain));
    if (patch.muted !== undefined) {
      if (patch.muted) next.muted = true;
      else delete next.muted;
    }
    const sounds = { ...this.#sounds };
    if (next.gain === undefined && next.muted === undefined) delete sounds[asset];
    else sounds[asset] = next;
    this.#sounds = sounds;
    if (this.#latestState) this.applyState(this.#latestState);
    this.notifyAudioChanged();
  }

  /** Drops what the engine knows about a sound's loudness correction, so the next play reads the
   * asset's current metadata; the latest state and audibility are re-applied once it loads. Called
   * when the asset was replaced or reconverted.
   * @param asset The asset id of the sound.
   * @example
   * ```ts
   * // implements the loudness half of an asset-changed notice; exercised through `engine-loudness.test.ts`
   * ```
   */
  forgetLoudness(asset: string): void {
    this.#loudnessLoads.delete(asset);
    this.#loudnessSettled.delete(asset);
    if (this.#latestState) this.applyState(this.#latestState);
    if (this.#latestAudibility) this.applyAudibility(this.#latestAudibility);
  }

  /** The linear multiplier that brings a sound to the shared playback loudness: the correction
   * the server stored with the asset, or `1` when none is stored. `null` while the asset's
   * metadata is not loaded; the first call for an asset starts the load, and the latest state is
   * re-applied once it lands. Without Web Audio a bare element cannot play above full volume, so
   * the multiplier is capped at `1` there and only cuts apply.
   * @param asset The asset id of the sound.
   * @returns The multiplier, or `null` while it is not known yet.
   * @example
   * ```
   * // private helper; exercised through `engine-loudness.test.ts`
   * ```
   */
  #correction(asset: string): number | null {
    const source = this.#opts.loudness;
    if (!source) return 1;
    const meta = source.get(asset);
    if (meta) {
      const boost = 10 ** ((meta.loudness_gain_db ?? 0) / 20);
      return this.#noWebAudio ? Math.min(1, boost) : boost;
    }
    // A load that ended without metadata (network error, 404) leaves the sound uncorrected.
    if (this.#loudnessSettled.has(asset)) return 1;
    void this.#loadCorrection(asset);
    return null;
  }

  /** Loads an asset's metadata once and re-applies the latest state and audibility when it lands.
   * @param asset The asset id of the sound.
   * @returns Resolves once the load ended and the re-apply ran.
   * @example
   * ```
   * // private helper; exercised through `engine-loudness.test.ts`
   * ```
   */
  #loadCorrection(asset: string): Promise<void> {
    const pending = this.#loudnessLoads.get(asset);
    if (pending) return pending;
    const disposals = this.#disposals;
    const load: Promise<void> = this.#opts.loudness!.warm(asset).then(() => {
      // A request that `forgetLoudness` replaced ends without recording anything: the newer
      // request decides when the sound's correction is known.
      if (this.#loudnessLoads.get(asset) !== load) return;
      this.#loudnessSettled.add(asset);
      if (disposals !== this.#disposals) return;
      if (this.#latestState) this.applyState(this.#latestState);
      if (this.#latestAudibility) this.applyAudibility(this.#latestAudibility);
    });
    this.#loudnessLoads.set(asset, load);
    return load;
  }

  /** The volume a sound plays at on this device: silence when the user muted it, else the
   * user's own volume when set, else the volume it arrived with (held to 0..1), times the loudness
   * correction. The correction comes after the 0..1 hold, so a boosted sound can play above 1
   * and sounds of different source loudness play equally loud at the same slider position.
   * @param asset The asset id of the sound.
   * @param arrived The volume the sound arrived with.
   * @param ignoreMute Whether the user's own mute is skipped (a preview).
   * @returns The volume to play at.
   * @example
   * ```
   * // private helper; exercised through `engine-sounds.test.ts`
   * ```
   */
  #soundGain(asset: string, arrived: number, ignoreMute = false): number {
    const own = this.#sounds[asset];
    if (own?.muted && !ignoreMute) return 0;
    return this.#corrected(asset, own?.gain ?? arrived);
  }

  /** A volume held to 0..1 and then multiplied by the asset's loudness correction.
   * @param asset The asset id of the sound.
   * @param volume The volume to correct.
   * @returns The corrected volume.
   * @example
   * ```
   * // private helper; exercised through `engine-loudness.test.ts`
   * ```
   */
  #corrected(asset: string, volume: number): number {
    return Math.max(0, Math.min(1, volume)) * (this.#correction(asset) ?? 1);
  }

  /** The entry as this device plays it: its gain replaced by `#soundGain`.
   * @param entry The server-authoritative entry.
   * @returns The entry itself when nothing changes, else a copy with the replaced gain.
   * @example
   * ```
   * // private helper; exercised through `engine-sounds.test.ts`
   * ```
   */
  #heard(entry: PlayingTrack): PlayingTrack {
    const gain = this.#soundGain(entry.asset, entry.gain);
    return gain === entry.gain ? entry : { ...entry, gain };
  }

  /** Put a sound at the front of `recent`, dropping an older entry for the same asset and
   * anything beyond `recentSize`.
   * @param sound The sound that started playing.
   * @example
   * ```
   * // private helper; exercised through `engine-sounds.test.ts`
   * ```
   */
  #remember(sound: RecentSound): void {
    if (this.#recentSize === 0) return;
    this.#recent = [sound, ...this.#recent.filter((r) => r.asset !== sound.asset)].slice(0, this.#recentSize);
    this.notifyAudioChanged();
  }

  /** The shared ducking bus.
   * @returns The duck controller. */
  get duck(): DuckController {
    return this.#duckImpl;
  }

  /** Subscribe to device-state mutations (channel gain/mute, duck depth) — the shell's
   * reactivity bridge (`createSubscriber`) hooks here so `AppContext.audio` reads re-render
   * on change, the same pattern `DocumentStore.subscribe` provides for documents.
   * @param fn Called synchronously after each mutation.
   * @returns An unsubscribe function.
   * @example
   * ```ts
   * // consumed by the shell's `AppContext.audio` wrapper — exercised through
   * // `engine.test.ts`'s subscribe case
   * ```
   */
  subscribe(fn: () => void): () => void {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  /** Notify `subscribe` listeners of a device-state change made outside `setChannel` (the
   * shell's duck-depth persist path mutates `DuckControllerImpl` directly).
   * @example
   * ```
   * // exercised through `engine.test.ts`'s subscribe case
   * ```
   */
  notifyAudioChanged(): void {
    for (const fn of this.#listeners) fn();
  }

  /** The calibrated server clock, ms (thin forwarder to `AudioEngineOpts.serverNow`).
   * @returns The current calibrated server time, ms.
   * @example
   * ```ts
   * // implements `AudioApi.serverNow` — see that interface's own doc
   * ```
   */
  serverNow(): number {
    return this.#opts.serverNow();
  }

  /** Send a GM-only transport op (thin forwarder to `AudioEngineOpts.transport`).
   * @param op The transport operation to apply.
   * @example
   * ```ts
   * // implements `AudioApi.transport` — see that interface's own doc
   * ```
   */
  transport(op: WireAudioOp): void {
    this.#opts.transport(op);
  }

  /** Set (or clear) the spatial-audio listening override (thin forwarder to
   * `AudioEngineOpts.listenAs`; a no-op when the host wired none).
   * @param token The token to listen as, or `null` to clear the override.
   * @example
   * ```ts
   * // implements `AudioApi.listenAs` — see that interface's own doc
   * ```
   */
  listenAs(token: string | null): void {
    this.#opts.listenAs?.(token);
  }

  /** Adjust one channel's device gain and/or mute state; omitted fields are unchanged. A live
   * channel node follows immediately (muted ⇒ gain 0).
   * @param id The channel to adjust.
   * @param patch The fields to change.
   * @example
   * ```ts
   * // implements `AudioApi.setChannel` — see that interface's own doc
   * ```
   */
  setChannel(id: AudioChannelId, patch: AudioChannelPatch): void {
    const gain = patch.gain === undefined ? undefined : Math.max(0, Math.min(1, patch.gain));
    this.#channelState[id] = { ...this.#channelState[id], ...patch, ...(gain === undefined ? {} : { gain }) };
    const node = this.#channelNodes.get(id);
    if (node) {
      node.gain.value = this.#channelState[id].muted ? 0 : this.#channelState[id].gain;
    }
    if (this.#noWebAudio) {
      // Degraded players and emitters have no gain node — their element volume recomputes now,
      // not on the next sync tick.
      for (const player of this.#fallbackPlayers.values()) player.applyChannelGain();
      for (const entry of this.#fallbackEmitters.values()) {
        entry.el.volume = this.#degradedVolume("sfx", entry.gain);
      }
    }
    this.notifyAudioChanged();
  }

  /** Unlock the device's `AudioContext` — constructs the mixer graph on first call, resumes
   * the context inside the calling gesture, replays any pending transport state, and starts
   * the duck-gain driver loop. Idempotent. When the device has NO Web Audio API at all
   * (`createContext` throws), the engine degrades instead of rejecting: every playback path
   * falls back to bare `<audio>` elements (`FallbackTrackPlayer`, loops included via the
   * element's own `loop`), so streaming playback still works — just without the graph's
   * sample-accurate loops, per-bus gains, ducking, and crossfades.
   * @returns Resolves once the context is running, once the bounded resume wait
   * (`RESUME_WAIT_MS`) elapsed with `needsGesture` set, or once the degraded mode is armed.
   * @example
   * ```ts
   * // implements `AudioApi.unlock` — see that interface's own doc
   * ```
   */
  async unlock(): Promise<void> {
    // A user gesture lifts every earlier autoplay refusal: the elements are asked again.
    this.#playGate.release();
    const disposals = this.#disposals;
    if (this.#noWebAudio) {
      this.#setNeedsGesture(false);
      this.#restartDegraded();
      return;
    }
    if (this.#context !== null) {
      if (this.#context.state !== "running") await this.#resumeContext(this.#context);
      else this.#setNeedsGesture(false);
      if (disposals !== this.#disposals) return;
      if (this.#latestState) this.applyState(this.#latestState);
      return;
    }
    let context: AudioContextLike;
    try {
      context = this.#opts.createContext();
    } catch {
      // No Web Audio API at all: arm the degraded mode and replay any pending state through
      // it. RESOLVING (not rejecting) is the contract — streaming playback is available.
      this.#noWebAudio = true;
      this.#startSync();
      this.#restartDegraded();
      return;
    }
    this.#master = context.createGain();
    this.#master.connect(context.destination);
    this.#duckNode = context.createGain();
    this.#duckNode.connect(this.#master);
    for (const id of ALL_CHANNELS) {
      const node = context.createGain();
      node.gain.value = this.#channelState[id].muted ? 0 : this.#channelState[id].gain;
      // "master"/"ui" are client-only buses with no server-authored playback source — they
      // exist only so `setChannel` has a uniform target; only music/ambience/sfx ever receive
      // a TrackPlayer/OneShotPlayer/EmitterPlayer connection.
      node.connect(DEFAULT_DUCKABLE.includes(id) ? this.#duckNode : this.#master);
      this.#channelNodes.set(id, node);
    }
    this.#context = context;
    this.#oneShot = new OneShotPlayer(
      context,
      this.#opts.resolver,
      {
        master: this.#channelNodes.get("master")!,
        music: this.#channelNodes.get("music")!,
        ambience: this.#channelNodes.get("ambience")!,
        sfx: this.#channelNodes.get("sfx")!,
        ui: this.#channelNodes.get("ui")!,
      },
      this.#opts.createOggOpusDecoder ?? createOggOpusDecoder,
    );
    context.onstatechange = () => this.#onContextStateChange();
    await this.#resumeContext(context);
    if (disposals !== this.#disposals) return;
    if (this.#latestState) this.applyState(this.#latestState);
    if (this.#pendingAudibility) {
      this.applyAudibility(this.#pendingAudibility);
      this.#pendingAudibility = null;
    }
    this.#startDuckLoop();
    this.#startSync();
  }

  /** Ask `context` to resume and wait at most `RESUME_WAIT_MS` for it to run. The wait ends
   * on a settled `resume()` or on the timeout; afterwards `needsGesture` is `true` when the
   * request was rejected or the context is still not `"running"`, `false` otherwise. Never
   * loops: one request per call. A wait that finishes after `dispose()` changes nothing.
   * @param context The context to resume.
   * @example
   * ```
   * // private; exercised through `engine-recovery.test.ts`
   * ```
   */
  async #resumeContext(context: AudioContextLike): Promise<void> {
    const disposals = this.#disposals;
    let timeout: number | null = null;
    const elapsed = new Promise<void>((resolve) => {
      timeout = this.#opts.timer.setTimeout(resolve, RESUME_WAIT_MS);
    });
    try {
      await Promise.race([context.resume(), elapsed]);
    } catch {
      if (disposals === this.#disposals) this.#setNeedsGesture(true);
      return;
    } finally {
      if (timeout !== null) this.#opts.timer.clearTimeout(timeout);
    }
    if (disposals === this.#disposals) this.#setNeedsGesture(context.state !== "running");
  }

  /** Recovery from a context state change: a context that ran again re-applies the latest
   * state (and asks the gated elements again); a context that left `"running"` for anything
   * but `"closed"` (suspension, a WebKit interruption) is asked to resume once. No player is
   * created, started or stopped here — `applyState` is the only path that touches players.
   * @example
   * ```
   * // private; exercised through `engine-recovery.test.ts`
   * ```
   */
  #onContextStateChange(): void {
    const context = this.#context;
    if (!context) return;
    if (context.state === "running") {
      this.#setNeedsGesture(false);
      this.#playGate.release();
      if (this.#latestState) this.applyState(this.#latestState);
    } else if (context.state !== "closed") {
      void this.#resumeContext(context);
    }
  }

  /** The degraded (no Web Audio) restart after a gesture: re-apply the latest state and ask
   * every carried emitter's element to play again.
   * @example
   * ```
   * // private; exercised through `playback-gate.test.ts`
   * ```
   */
  #restartDegraded(): void {
    if (this.#latestState) this.applyState(this.#latestState);
    for (const entry of this.#fallbackEmitters.values()) this.#playGate.play(entry.el);
  }

  /** Start the synchronisation tick and the visibility trigger, once. Both run the same path:
   * `applyState` over `#latestState`, which is idempotent per entry id (an existing player is
   * only re-synced), so a trigger never starts a second player.
   * @example
   * ```
   * // private; exercised through `engine-sync.test.ts`
   * ```
   */
  #startSync(): void {
    if (this.#tickHandle !== null) return;
    const resync = (): void => {
      if (this.#latestState) this.applyState(this.#latestState);
    };
    this.#tickHandle = this.#opts.timer.setInterval(resync, SYNC_TICK_MS);
    this.#visibilityOff = this.#opts.visibility.subscribe(() => {
      if (!this.#opts.visibility.isVisible()) return;
      const context = this.#context;
      if (context && context.state !== "running" && context.state !== "closed") {
        void this.#resumeContext(context);
      }
      resync();
    });
  }

  /** Drives `DuckControllerImpl.tick` off `#opts.raf` and applies its output to `#duckNode`.
   * Started once by `unlock()`; stopped by `dispose()`.
   * @example
   * ```
   * // private driver; exercised through `engine.test.ts`'s pumped-raf duck cases
   * ```
   */
  #startDuckLoop(): void {
    const frame = (now: number): void => {
      this.#duckImpl.tick(now);
      const gain = this.#duckImpl.gain;
      if (this.#duckNode && this.#context && gain !== this.#lastAppliedDuckGain) {
        this.#duckNode.gain.setTargetAtTime(gain, this.#context.currentTime, 0.02);
        this.#lastAppliedDuckGain = gain;
        // `duck.depth` already notifies on every mutation; `duck.gain` only changes here, so a
        // reactive consumer needs this fired from the same only-on-real-change branch.
        this.notifyAudioChanged();
      }
      this.#duckLoopHandle = this.#opts.raf(frame);
    };
    this.#duckLoopHandle = this.#opts.raf(frame);
  }

  /** Play a one-shot sound effect; a no-op until `unlock()` has run (one-shots are never
   * queued — a missed UI cue is inconsequential).
   * @param asset Asset id of the sound to play.
   * @param opts Optional channel override and gain multiplier.
   * @example
   * ```ts
   * // implements `AudioApi.playOneShot` — see that interface's own doc
   * ```
   */
  playOneShot(asset: string, opts?: OneShotOptions): void {
    const channel = opts?.channel ?? "sfx";
    const arrived = opts?.gain ?? 1;
    if (opts?.recent) this.#remember({ asset, channel, gain: arrived });
    // A one-shot cannot be corrected after it started, so it waits for the asset's metadata.
    if (this.#correction(asset) === null) {
      const disposals = this.#disposals;
      void this.#loadCorrection(asset).then(() => {
        // A world left while the effect waited must not start it.
        if (disposals === this.#disposals) this.playOneShot(asset, { ...opts, recent: false });
      });
      return;
    }
    const played = { ...opts, gain: this.#soundGain(asset, arrived, opts?.preview) };
    if (this.#noWebAudio) {
      // Degraded mode: a detached fire-and-forget element plays the cue straight to the
      // device (no graph, no LRU — nothing tracks the element after `play()`).
      const el = createMediaElement();
      el.src = pickStreamSrc(el, this.#opts.resolver.audioUrl(asset));
      el.volume = this.#degradedVolume(channel, played.gain);
      this.#playGate.play(el);
      return;
    }
    if (!this.#oneShot) return; // not yet unlocked: one-shots are never queued
    // A preview is the previewing GM's own and always plays; any other effect plays only if it is
    // decoded within the wait, counted from this trigger.
    const wait = opts?.preview ? undefined : { now: this.#opts.serverNow, waitSecs: () => this.#lateSoundWaitSecs() };
    void this.#oneShot.play(asset, played, wait);
  }

  /** Reconcile the live `TrackPlayer` set with `state.playing`.
   *
   * A track that is no Synced track plays from its own beginning for each listener, however late it
   * loads, and moves only on a Seek, a Pause or a Resume; a Synced track is held at the shared
   * position. When the server moves a playlist on by itself (the entry's length has run out), a
   * listener who is behind keeps the track they hear and then hears the next ones in order, each
   * in full, the playlist's crossfade closing each change; a listener who is not behind changes at
   * once. Every other removal (Stop, Stop all, Next, Previous, a scene change) and every Synced
   * start cuts what the listener still had to hear on that playlist. A sound effect is heard whole,
   * from its start, when it is ready within the world's effect wait, and is not heard otherwise.
   * Called from the shell's `audio-state` document-store subscription on every change, from the
   * engine's own synchronisation tick (`SYNC_TICK_MS`, over the latest state) and when the page
   * becomes visible. No-ops (tracks the state for replay) until `unlock()` has run.
   * @param state The world's current `AudioStateEngine`.
   * @example
   * ```
   * // exercised through `engine.test.ts`'s applyState diff cases
   * ```
   */
  applyState(state: AudioStateEngine): void {
    this.#latestState = state;
    this.#releasePreloadIfNowPlaying(state);
    if (this.#noWebAudio) {
      this.#applyStateFallback(state);
      return;
    }
    if (!this.#context) return;
    const serverNow = this.#opts.serverNow();
    const seen = new Set(state.playing.map((e) => e.id));
    const added = state.playing.filter((e) => !this.#trackPlayers.has(e.id) && !this.#pending.has(e.id));
    const removed: Gone[] = [];
    for (const [id, player] of this.#trackPlayers) if (!seen.has(id)) removed.push({ id, entry: player.entry, player });
    for (const [id, waiting] of this.#pending) if (!seen.has(id)) removed.push({ id, entry: waiting.entry, player: null });
    // An entry that replaces a removed one of the same playlist is that playlist's advance.
    const successors = new Map<string, PlayingTrack>();
    // An entry still waiting to start pairs too: a removal seen again on a later call finds it.
    const unpaired = state.playing.filter((e) => !this.#trackPlayers.has(e.id));
    for (const gone of removed) {
      if (gone.entry.playlist === null) continue;
      const at = unpaired.findIndex((e) => e.playlist === gone.entry.playlist);
      const [successor] = at >= 0 ? unpaired.splice(at, 1) : [];
      if (successor) successors.set(gone.id, successor);
    }
    const fades = new Map<string, number>();
    const deferred = new Set<string>();
    for (const gone of removed) {
      const successor = successors.get(gone.id);
      if (this.#endedByItself(gone.entry, serverNow) && !successor?.synced) {
        // The entry ran out its length: this listener still hears it, and the next one after it.
        if (successor) this.#queue(successor);
        if (gone.player) this.#letPlayOut(gone);
        continue;
      }
      const fadeMs = successor ? (this.#opts.fadeMsFor?.(successor.playlist) ?? 0) : 0;
      // A replacement still waiting for its correction has not started; the old track keeps
      // playing until it does, so the crossfade pairs the two as it would with the correction
      // known and no gap opens between them. A paused replacement is not waited for: the
      // pause silences the old track at once.
      const waiting = successor !== undefined && this.#correction(successor.asset) === null;
      if (gone.player && waiting && successor.pausedAt === null) {
        deferred.add(successor.id);
        continue;
      }
      if (gone.player) {
        this.#trackPlayers.delete(gone.id);
        this.#dropLoopReplacement(gone.id);
        if (successor && fadeMs > 0 && !waiting) {
          gone.player.fadeOut(fadeMs);
          fades.set(successor.id, fadeMs);
        } else {
          gone.player.dispose();
        }
      }
      this.#pending.delete(gone.id);
      if (gone.entry.playlist !== null) this.#cutLane(gone.entry.playlist);
    }
    for (const entry of added) {
      if (this.#pending.has(entry.id) || deferred.has(entry.id)) continue;
      // A Synced track starts at once for everyone, a listener still behind included.
      if (entry.synced && entry.playlist !== null) this.#cutLane(entry.playlist);
      this.#pending.set(entry.id, { entry, seekTo: null });
    }
    for (const entry of state.playing) {
      const waiting = this.#pending.get(entry.id);
      if (waiting) this.#refreshPending(waiting, entry, serverNow);
      const existing = this.#trackPlayers.get(entry.id);
      if (!existing || this.#correction(entry.asset) === null) continue;
      const heard = this.#heard(entry);
      if (heard.loop && !existing.loops) this.#swapToLoop(existing, heard, serverNow).sync(heard, serverNow);
      else {
        this.#dropLoopReplacement(entry.id);
        existing.sync(heard, serverNow);
      }
    }
    for (const [playlist, lane] of this.#lanes) {
      // Pause and Resume reach a track a listener is still playing out.
      const current = state.playing.find((e) => e.playlist === playlist);
      if (current) for (const player of lane.finishing) player.hold(current.pausedAt !== null);
    }
    this.#start(fades, serverNow);
  }

  /** Whether an entry that left the state did so because its track ran out by the server's clock.
   * The playlist's crossfade lead counts: the server moves a track on that much before its end.
   * @param entry The entry as last known.
   * @param serverNow The calibrated server-clock ms.
   * @returns `true` for a track that ended by itself; `false` for a loop, a paused entry, a track of
   * unknown length and anything removed before its end.
   * @example
   * ```
   * // private helper; exercised through `engine.test.ts`'s late-listener cases
   * ```
   */
  #endedByItself(entry: PlayingTrack, serverNow: number): boolean {
    const length = this.#knownLengthSecs(entry.asset);
    if (entry.loop || entry.pausedAt !== null || length === null) return false;
    const lead = Math.min((this.#opts.fadeMsFor?.(entry.playlist) ?? 0) / 1000, length / 2);
    return (serverNow - entry.startedAt) / 1000 >= length - lead - NATURAL_END_SLACK_SECS;
  }

  /** Queue an entry that replaced one a listener is still hearing: it starts once that one is done.
   * @param entry The entry to hear next.
   * @example
   * ```
   * // private helper; exercised through `engine.test.ts`'s late-listener cases
   * ```
   */
  #queue(entry: PlayingTrack): void {
    this.#pending.set(entry.id, { entry, seekTo: null });
  }

  /** Let a removed entry's player play out what is left, then start what follows it.
   * @param gone The removed entry and its player.
   * @example
   * ```
   * // private helper; exercised through `engine.test.ts`'s late-listener cases
   * ```
   */
  #letPlayOut(gone: Gone): void {
    const player = gone.player!;
    this.#trackPlayers.delete(gone.id);
    this.#dropLoopReplacement(gone.id);
    const playlist = gone.entry.playlist;
    const done = (): void => {
      this.#finishing.delete(player);
      if (playlist !== null) {
        const lane = this.#lanes.get(playlist);
        lane?.finishing.delete(player);
        if (lane && lane.finishing.size === 0) this.#clearOverlap(lane);
      }
      this.#start(new Map(), this.#opts.serverNow());
    };
    if (!player.finish(done)) {
      player.dispose();
      return;
    }
    this.#finishing.add(player);
    if (playlist !== null) this.#laneOf(playlist).finishing.add(player);
  }

  /** The lane of a playlist: the players of it that are playing out their track, with the timer that
   * overlaps the next track for the crossfade.
   * @param playlist The playlist id.
   * @returns The lane, created on first use.
   * @example
   * ```
   * // private helper; exercised through `engine.test.ts`'s late-listener cases
   * ```
   */
  #laneOf(playlist: string): Lane {
    let lane = this.#lanes.get(playlist);
    if (!lane) {
      lane = { finishing: new Set(), timer: null };
      this.#lanes.set(playlist, lane);
    }
    return lane;
  }

  /** Cancel a lane's crossfade timer.
   * @param lane The lane.
   * @example
   * ```
   * // private helper; exercised through `engine.test.ts`'s late-listener cases
   * ```
   */
  #clearOverlap(lane: Lane): void {
    if (lane.timer !== null) this.#opts.timer.clearTimeout(lane.timer);
    lane.timer = null;
  }

  /** Drop what a listener still had to hear on a playlist: the tracks playing out and the queued ones.
   * @param playlist The playlist id.
   * @param keep The id of a queued entry that stays.
   * @example
   * ```
   * // private helper; exercised through `engine.test.ts`'s Stop and Next cases
   * ```
   */
  #cutLane(playlist: string, keep?: string): void {
    const lane = this.#lanes.get(playlist);
    if (lane) {
      for (const player of lane.finishing) {
        player.dispose();
        this.#finishing.delete(player);
      }
      lane.finishing.clear();
      this.#clearOverlap(lane);
    }
    for (const [id, waiting] of this.#pending) {
      if (waiting.entry.playlist === playlist && id !== keep) this.#pending.delete(id);
    }
  }

  /** Take the latest state of a queued entry: its volume and pause follow the state, and a Seek or a
   * newly set Synced puts the listener on the entry at once.
   * @param waiting The queued entry.
   * @param entry The entry as the state holds it now.
   * @param serverNow The calibrated server-clock ms.
   * @example
   * ```
   * // private helper; exercised through `engine.test.ts`'s Seek and Synced cases
   * ```
   */
  #refreshPending(waiting: Waiting, entry: PlayingTrack, serverNow: number): void {
    const position = Math.max(0, ((entry.pausedAt ?? serverNow) - entry.startedAt) / 1000);
    const seek = seekedTo(waiting.entry, entry, position);
    const newlySynced = entry.synced && !waiting.entry.synced;
    waiting.entry = entry;
    if (seek !== null) waiting.seekTo = seek;
    if ((seek !== null || newlySynced) && entry.playlist !== null) this.#cutLane(entry.playlist, entry.id);
  }

  /** Start the queued entries that may start: their loudness correction is known and nothing earlier
   * on their playlist is still playing out. Then arm the crossfade overlap of each lane.
   * @param fades The crossfade-in duration, ms, by entry id, for entries that replace a faded-out one.
   * @param serverNow The calibrated server-clock ms.
   * @example
   * ```
   * // private helper; exercised through `engine.test.ts`'s applyState diff cases
   * ```
   */
  #start(fades: Map<string, number>, serverNow: number): void {
    const blocked = new Set<string>();
    for (const [id, waiting] of [...this.#pending]) {
      const playlist = waiting.entry.playlist;
      if (playlist !== null && blocked.has(playlist)) continue;
      // A track that left the state but still plays occupies its playlist's lane like a finishing one.
      const occupied =
        playlist !== null &&
        [...this.#trackPlayers.entries()].some(
          ([pid, p]) => p.playlistId === playlist && !this.#latestState?.playing.some((e) => e.id === pid),
        );
      const behind = playlist !== null && ((this.#lanes.get(playlist)?.finishing.size ?? 0) > 0 || occupied);
      // The correction is asked for even while the entry waits behind a track: the stored length
      // it brings tells a natural advance from a cut when the entry leaves the state.
      const unknown = this.#correction(waiting.entry.asset) === null;
      if (behind || unknown) {
        if (playlist !== null) blocked.add(playlist);
        continue;
      }
      this.#pending.delete(id);
      this.#startEntry(waiting, fades.get(id) ?? 0, serverNow);
      if (playlist !== null) blocked.add(playlist);
      // An entry the server already moved on from plays out, then lets the next queued one start.
      const player = this.#trackPlayers.get(id);
      if (player && !this.#latestState?.playing.some((e) => e.id === id)) {
        this.#letPlayOut({ id, entry: waiting.entry, player });
      }
    }
    for (const playlist of this.#lanes.keys()) this.#armOverlap(playlist);
  }

  /** Create the player of an entry and start it.
   * @param waiting The entry and the position a Seek put it at, if any.
   * @param fadeInMs The crossfade-in duration, ms; `0` starts at full volume.
   * @param serverNow The calibrated server-clock ms.
   * @example
   * ```
   * // private helper; exercised through `engine.test.ts`'s applyState diff cases
   * ```
   */
  #startEntry(waiting: Waiting, fadeInMs: number, serverNow: number): void {
    const entry = waiting.entry;
    const heard = this.#heard(entry);
    this.#remember({ asset: entry.asset, channel: entry.channel, gain: entry.gain });
    const dest = this.#channelNodes.get(channelIdOf(entry))!;
    // Only a sound effect plays under the wait: a looping or Synced entry keeps its own rule.
    const effect =
      entry.channel === "sfx" && !entry.loop && !entry.synced
        ? { now: this.#opts.serverNow, waitSecs: () => this.#lateSoundWaitSecs() }
        : null;
    const player = new TrackPlayer(
      this.#context!,
      this.#opts.resolver,
      this.#oneShot!,
      heard,
      dest,
      this.#endReport(entry.asset),
      this.#playGate,
      this.#knownLengthSecs(entry.asset),
      effect,
    );
    if (waiting.seekTo !== null) player.startAt(waiting.seekTo);
    player.sync(heard, serverNow);
    if (fadeInMs > 0) player.fadeIn(fadeInMs);
    this.#trackPlayers.set(entry.id, player);
  }

  /** Arm the timer that starts a lane's next track while the one before it still has its crossfade
   * left to play, so a listener who is behind gets the playlist's crossfade on their own change.
   * @param playlist The playlist id.
   * @example
   * ```
   * // private helper; exercised through `engine.test.ts`'s late-listener cases
   * ```
   */
  #armOverlap(playlist: string): void {
    const lane = this.#lanes.get(playlist);
    if (!lane) return;
    this.#clearOverlap(lane);
    const fadeMs = this.#opts.fadeMsFor?.(playlist) ?? 0;
    const next = [...this.#pending.values()].find((w) => w.entry.playlist === playlist);
    if (fadeMs <= 0 || lane.finishing.size === 0 || !next) return;
    let leftSecs = Infinity;
    for (const player of lane.finishing) {
      const left = player.remainingSecs();
      if (left === null) return;
      leftSecs = Math.min(leftSecs, left);
    }
    lane.timer = this.#opts.timer.setTimeout(() => {
      lane.timer = null;
      this.#overlap(playlist, lane);
    }, Math.max(0, leftSecs * 1000 - fadeMs));
  }

  /** The crossfade timer fired: fade out what plays out and start the next queued track, unless the
   * track still has more than the fade left (it was paused meanwhile), when the timer is armed again.
   * @param playlist The playlist id.
   * @param lane The playlist's lane.
   * @example
   * ```
   * // private helper; exercised through `engine.test.ts`'s late-listener cases
   * ```
   */
  #overlap(playlist: string, lane: Lane): void {
    const fadeMs = this.#opts.fadeMsFor?.(playlist) ?? 0;
    for (const player of lane.finishing) {
      if ((player.remainingSecs() ?? 0) * 1000 > fadeMs + OVERLAP_SLACK_MS) {
        this.#armOverlap(playlist);
        return;
      }
    }
    const entry = [...this.#pending.entries()].find(([, w]) => w.entry.playlist === playlist);
    if (!entry || this.#correction(entry[1].entry.asset) === null) return;
    for (const player of lane.finishing) {
      player.fadeOut(fadeMs);
      this.#finishing.delete(player);
    }
    lane.finishing.clear();
    this.#start(new Map([[entry[0], fadeMs]]), this.#opts.serverNow());
  }

  /** The length the server stored for an asset, seconds.
   * @param asset The asset id.
   * @returns The length, or `null` when the metadata is not at hand or holds none.
   * @example
   * ```
   * // private helper; exercised through `engine.test.ts`'s end-report cases
   * ```
   */
  #knownLengthSecs(asset: string): number | null {
    const ms = this.#opts.loudness?.get(asset)?.duration_ms;
    return ms == null ? null : Number(ms) / 1000;
  }

  /** The effect wait in force, seconds.
   * @returns The world's setting, or `DEFAULT_LATE_SOUND_WAIT_SECS`.
   * @example
   * ```
   * // private helper; exercised through `engine.test.ts`'s effect-wait cases
   * ```
   */
  #lateSoundWaitSecs(): number {
    return this.#opts.lateSoundWaitSecs?.() ?? DEFAULT_LATE_SOUND_WAIT_SECS;
  }

  /** The end reporter of an entry's player: a track's end is reported only for a sound whose
   * length the server does not know, because the server moves any other on by itself and ignores
   * the report, which would still spend the sender's audio commands.
   * @param asset The asset id of the sound.
   * @returns The callback the player calls with its entry id when its element ends.
   * @example
   * ```
   * // private helper; exercised through `engine.test.ts`'s track-end report cases
   * ```
   */
  #endReport(asset: string): (id: string) => void {
    return (id) => {
      if (this.#knownLengthSecs(asset) === null) this.#opts.onTrackEnded?.(id);
    };
  }

  /** Prepare the buffered loop player of an entry whose Loop was ticked while a streaming player
   * plays it. The streaming player keeps playing, so the music never drops out while the whole
   * file decodes; the loop player runs muted until it plays and then takes over.
   * @param old The entry's streaming player.
   * @param heard The entry as heard (its loop flag set).
   * @param serverNow The calibrated server-clock ms.
   * @returns The player that now plays the entry: the loop player once it plays, else `old`.
   * @example
   * ```
   * // private helper; exercised through `engine.test.ts`'s loop-flag change cases
   * ```
   */
  #swapToLoop(old: TrackPlayer, heard: PlayingTrack, serverNow: number): TrackPlayer {
    const muted = { ...heard, gain: 0 };
    let next = this.#loopReplacements.get(heard.id);
    if (!next) {
      const dest = this.#channelNodes.get(channelIdOf(heard))!;
      next = new TrackPlayer(
        this.#context!,
        this.#opts.resolver,
        this.#oneShot!,
        muted,
        dest,
        this.#endReport(heard.asset),
        this.#playGate,
      );
      this.#loopReplacements.set(heard.id, next);
    }
    next.sync(muted, serverNow);
    if (!next.ready) return old;
    old.dispose();
    this.#loopReplacements.delete(heard.id);
    this.#trackPlayers.set(heard.id, next);
    return next;
  }

  /** Discard the loop player being prepared for an entry, when the entry no longer wants one.
   * @param id The `PlayingTrack.id`.
   * @example
   * ```
   * // private helper; exercised through `engine.test.ts`'s loop-flag change cases
   * ```
   */
  #dropLoopReplacement(id: string): void {
    this.#loopReplacements.get(id)?.dispose();
    this.#loopReplacements.delete(id);
  }

  /** The degraded-mode `applyState` arm: the same create/sync/dispose id-diff the graph mode
   * runs, over `FallbackTrackPlayer`s. Crossfades are NOT paired here — a degraded replace is
   * a hard cut (one of the three accepted degradations `FallbackTrackPlayer`'s doc lists).
   * @param state The world's current `AudioStateEngine`.
   * @example
   * ```
   * // private arm; exercised through `engine.test.ts`'s degraded-mode cases
   * ```
   */
  #applyStateFallback(state: AudioStateEngine): void {
    const serverNow = this.#opts.serverNow();
    const seen = new Set<string>();
    for (const entry of state.playing) {
      seen.add(entry.id);
      if (this.#correction(entry.asset) === null) continue;
      const heard = this.#heard(entry);
      const existing = this.#fallbackPlayers.get(entry.id);
      if (existing) {
        existing.sync(heard, serverNow);
      } else {
        this.#remember({ asset: entry.asset, channel: entry.channel, gain: entry.gain });
        const player = new FallbackTrackPlayer(
          this.#opts.resolver,
          (id) => this.#channelState[id],
          heard,
          this.#endReport(entry.asset),
          this.#playGate,
        );
        player.sync(heard, serverNow);
        this.#fallbackPlayers.set(entry.id, player);
      }
    }
    for (const [id, player] of this.#fallbackPlayers) {
      if (!seen.has(id)) {
        player.dispose();
        this.#fallbackPlayers.delete(id);
      }
    }
  }

  /** Diff `payload.emitters` by token id against the live `EmitterPlayer` set: create/sync/
   * dispose exactly like `applyState`'s own `TrackPlayer` diff. No-ops (tracks the payload for
   * replay) until `unlock()` has run. Takes ONE scene's already-filtered slice — the caller
   * picks it out of the full multi-scene `AudibilityPayload` via `sceneAudibility`.
   *
   * The LOCAL `spatial()` override (a device-performance opt-out, distinct from the SERVER's
   * own world-level `payload.spatial` overlay) affects panning ONLY, never gain: disabling
   * panning is a CPU/accessibility choice (mono mixdown), while `payload.gain` already folds in
   * the server's own distance falloff as a plain volume decision no client should second-guess
   * by trying to reconstruct an un-attenuated volume it was never sent.
   * @param payload The viewed scene's current `"audibility"` slice.
   * @example
   * ```
   * // exercised through `engine.test.ts`'s applyAudibility diff cases
   * ```
   */
  applyAudibility(payload: SceneAudibility): void {
    this.#latestAudibility = payload;
    if (this.#noWebAudio) {
      this.#applyAudibilityFallback(payload);
      return;
    }
    if (!this.#context) {
      this.#pendingAudibility = payload;
      return;
    }
    const spatialOverride = payload.spatial && (this.#opts.spatial?.() ?? true);
    const seen = new Set<string>();
    for (const emitter of payload.emitters) {
      seen.add(emitter.token);
      // An emitter starts only once its correction is known.
      if (this.#correction(emitter.asset) === null) continue;
      let player = this.#emitterPlayers.get(emitter.token);
      if (!player) {
        player = new EmitterPlayer(this.#context, this.#oneShot!, this.#channelNodes.get("sfx")!);
        this.#emitterPlayers.set(emitter.token, player);
      }
      void player.sync(
        { ...emitter, gain: this.#corrected(emitter.asset, emitter.gain) },
        spatialOverride,
      );
    }
    for (const [token, player] of this.#emitterPlayers) {
      if (!seen.has(token)) {
        player.dispose();
        this.#emitterPlayers.delete(token);
      }
    }
  }

  /** The degraded-mode `applyAudibility` arm: each emitter plays through a bare element —
   * `loop` from the emission (the element-seam hiccup, accepted), the server's resolved gain
   * composed with the live sfx/master buses on the element's `volume` (panning does not exist
   * without a graph, so there is nothing to center).
   * @param payload The viewed scene's current `"audibility"` slice.
   * @example
   * ```
   * // private arm; exercised through `engine.test.ts`'s degraded-mode cases
   * ```
   */
  #applyAudibilityFallback(payload: SceneAudibility): void {
    const seen = new Set<string>();
    for (const emitter of payload.emitters) {
      seen.add(emitter.token);
      if (this.#correction(emitter.asset) === null) continue;
      let entry = this.#fallbackEmitters.get(emitter.token);
      if (!entry) {
        const el = createMediaElement();
        el.src = pickStreamSrc(el, this.#opts.resolver.audioUrl(emitter.asset));
        el.loop = emitter.loop;
        entry = { el, asset: emitter.asset, gain: emitter.gain };
        this.#fallbackEmitters.set(emitter.token, entry);
      } else if (entry.asset !== emitter.asset) {
        entry.el.src = pickStreamSrc(entry.el, this.#opts.resolver.audioUrl(emitter.asset));
        entry.el.loop = emitter.loop;
        entry.asset = emitter.asset;
      }
      entry.gain = this.#corrected(emitter.asset, emitter.gain);
      entry.el.volume = this.#degradedVolume("sfx", entry.gain);
      this.#playGate.play(entry.el);
    }
    for (const [token, entry] of this.#fallbackEmitters) {
      if (!seen.has(token)) {
        entry.el.pause();
        this.#fallbackEmitters.delete(token);
      }
    }
  }

  /** The degraded-mode volume product: `gain` × channel bus × master bus, any mute zeroing it,
   * clamped to the element's 0..=1 range (shared by `FallbackTrackPlayer`'s one-shot path and
   * `#applyAudibilityFallback`).
   * @param id The channel bus to compose.
   * @param gain The per-source gain (entry gain, one-shot gain, or emitter gain).
   * @returns The element volume.
   * @example
   * ```
   * // private helper; exercised through `engine.test.ts`'s degraded-mode cases
   * ```
   */
  #degradedVolume(id: AudioChannelId, gain: number): number {
    const channel = this.#channelState[id];
    const master = this.#channelState.master;
    return channel.muted || master.muted ? 0 : Math.max(0, Math.min(1, gain * channel.gain * master.gain));
  }

  /** Begin prefetching `asset`'s stream ahead of an anticipated playlist advance (see
   * `resolveNextTrackAsset`), so the advance itself has no audible gap while the browser
   * fetches/decodes. Bounded to at most one preloaded track: a second call releases the first.
   * The preload element is never connected to the mixer graph and never played — `load()` (never
   * `play()`, which would make it audible) is the fetch trigger: assigning `src` alone queues a
   * source but does not itself start fetching, so a detached `<audio>` element with no other
   * live reference may never fetch at all on iOS Safari without an explicit `load()` call. A
   * no-op before `unlock()` (nothing to preload into before a device gesture) — unlike transport
   * state, a missed preload window is not queued, since the caller re-issues it on every
   * relevant `audio-state`/`playlist` change.
   * @param asset Asset id to prefetch.
   * @example
   * ```ts
   * // implements `AudioApi.preload` — see that interface's own doc
   * ```
   */
  preload(asset: string): void {
    if (!this.#context && !this.#noWebAudio) return;
    if (this.#preload?.asset === asset) return;
    this.#releasePreload();
    const el = createMediaElement();
    el.src = pickStreamSrc(el, this.#opts.resolver.audioUrl(asset));
    el.load(); // triggers the fetch; never play() — this element must stay inaudible
    this.#preload = { asset, el };
  }

  /** Release the in-flight preload, if any (idempotent).
   * @example
   * ```
   * // private helper; exercised through `engine.test.ts`'s preload cases
   * ```
   */
  #releasePreload(): void {
    if (this.#preload) {
      this.#preload.el.pause();
      this.#preload = null;
    }
  }

  /** Release the in-flight preload once its asset appears in a fresh `AudioStateEngine.playing`
   * set — a real `TrackPlayer`/`FallbackTrackPlayer` is about to stream that same asset, so the
   * preload element would otherwise sit forever as an unused duplicate fetch.
   * @param state The world's current `AudioStateEngine`.
   * @example
   * ```
   * // private helper; exercised through `engine.test.ts`'s preload cases
   * ```
   */
  #releasePreloadIfNowPlaying(state: AudioStateEngine): void {
    if (this.#preload && state.playing.some((entry) => entry.asset === this.#preload!.asset)) {
      this.#releasePreload();
    }
  }

  /** Release every node, player, and the duck-loop `raf` handle; the `AudioContext` itself is
   * left to the shell (one `AudioEngine` per world session — the context's own lifecycle is the
   * shell's, not this class's, since `unlock()` may be called again on rejoin).
   * @example
   * ```
   * // exercised through `engine.test.ts`'s dispose cases
   * ```
   */
  dispose(): void {
    this.#disposals++;
    for (const player of this.#trackPlayers.values()) player.dispose();
    this.#trackPlayers.clear();
    this.#pending.clear();
    for (const lane of this.#lanes.values()) this.#clearOverlap(lane);
    this.#lanes.clear();
    for (const player of this.#finishing) player.dispose();
    this.#finishing.clear();
    for (const player of this.#loopReplacements.values()) player.dispose();
    this.#loopReplacements.clear();
    for (const player of this.#emitterPlayers.values()) player.dispose();
    this.#emitterPlayers.clear();
    for (const player of this.#fallbackPlayers.values()) player.dispose();
    this.#fallbackPlayers.clear();
    for (const entry of this.#fallbackEmitters.values()) entry.el.pause();
    this.#fallbackEmitters.clear();
    this.#releasePreload();
    if (this.#tickHandle !== null) {
      this.#opts.timer.clearInterval(this.#tickHandle);
      this.#tickHandle = null;
    }
    this.#visibilityOff?.();
    this.#visibilityOff = null;
    if (this.#context) this.#context.onstatechange = null;
    if (this.#duckLoopHandle !== null) {
      this.#opts.caf(this.#duckLoopHandle);
      this.#duckLoopHandle = null;
    }
  }
}

/** Maps a `PlayingTrack`'s server channel (`"music" | "ambience" | "sfx"`) onto this engine's
 * `AudioChannelId` — a pure passthrough today (the sets already coincide on those three), kept
 * as a named function so a future divergence between the two vocabularies has one seam to
 * change.
 * @param entry The playing entry whose channel maps.
 * @returns The mixer bus id for the entry's channel.
 * @example
 * ```
 * // private helper; exercised through `AudioEngine.applyState`'s player construction
 * ```
 */
function channelIdOf(entry: PlayingTrack): AudioChannelId {
  return entry.channel;
}
