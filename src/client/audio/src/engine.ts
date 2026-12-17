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
  SoundSource,
  SceneAudibility,
  SoundPatch,
  SoundPreference,
  WireAudioOp,
} from "@shadowcat/core";
import { DEFAULT_RECENT_SIZE, MAX_RECENT_SIZE } from "@shadowcat/core";
import type { AudioBufferLike, AudioContextLike, GainNodeLike, MediaElementLike, WasmOpusDecoderLike } from "./context";
import { DEFAULT_DUCK_DEPTH, DuckControllerImpl } from "./duck-controller";
import { EmitterPlayer } from "./emitter-player";
import { FallbackTrackPlayer } from "./fallback-player";
import { OneShotPlayer } from "./one-shot-player";
import { PlaybackGate } from "./playback-gate";
import { createMediaElement, pickStreamSrc, seekedTo, TrackPlayer, type TrackPlayerOptions } from "./track-player";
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
  /** How long after its trigger a sound effect may become ready and still play, seconds: the
   * world's audio setting, read at each use so a change needs no reload. Absent = `DEFAULT_LATE_SOUND_WAIT_SECS`. */
  lateSoundWaitSecs?: () => number;
  /** Whether this user may edit the sound's default volume, read at each use. They hear the default,
   * which their slider changes for everyone, and not a volume of their own. Absent = nobody may. */
  editsDefault?: (source: SoundSource) => boolean;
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

/** An entry that has not started on this device: its loudness correction is still loading, or the
 * listener still hears a track that came before it on its playlist. */
interface Waiting {
  /** The entry as the state holds it now. */
  entry: PlayingTrack;
  /** Where a Seek put the entry while it waited, seconds, or `null`. */
  seekTo: number | null;
  /** The player of the track this entry follows, which plays on until this entry starts. */
  replaces: TrackPlayer | null;
  /** Whether the listener heard an earlier track of the playlist first. The effect wait counts from
   * the trigger the server set, which such a listener has not reached yet. */
  behind: boolean;
}

/** A player fading out that no entry of the state plays any longer. */
interface Tail {
  /** The timer that disposes the player. */
  timer: number;
  /** The entry that took over from it, whose Pause silences it too; `null` after a Stop. */
  under: string | null;
}

/** How much early, ms, the fade timer may fire and still count as due: timers and the audio clock are
 * not the same clock. */
const FADE_DUE_SLACK_MS = 50;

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
  /** Entries that have not started, by `PlayingTrack.id`, in arrival order. */
  #pending = new Map<string, Waiting>();
  /** Players fading out that no entry of the state plays any longer. */
  #fading = new Map<TrackPlayer, Tail>();
  /** The timer for the next fade out before a natural end, which also starts the track after it, or
   * `null`. */
  #fadeTimer: number | null = null;
  /** The entries whose Loop was ticked while they stream and whose file is being decoded for the
   * gapless loop; a file that cannot be decoded keeps its id here, so it is not asked for again. */
  #loopLoads = new Set<string>();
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
   * user's own volume when it applies, else the volume it arrived with (held to 0..1), times the
   * loudness correction. An own volume does not apply to a sound whose default this user edits
   * (`AudioEngineOpts.editsDefault`); it takes the place of a playlist track's volume, so the volume of
   * a background item that plays the playlist stays on top. The correction comes after the 0..1 hold,
   * so a boosted sound can play above 1 and sounds of different source loudness play equally loud at
   * the same slider position.
   * @param source What plays.
   * @param arrived The volume the sound arrived with.
   * @param ignoreMute Whether the user's own mute is skipped (a preview).
   * @returns The volume to play at.
   * @example
   * ```
   * // private helper; exercised through `engine-sounds.test.ts`
   * ```
   */
  #soundGain(source: SoundSource, arrived: number, ignoreMute = false): number {
    const own = this.#sounds[source.asset];
    if (own?.muted && !ignoreMute) return 0;
    if (own?.gain === undefined || this.#opts.editsDefault?.(source)) return this.#corrected(source.asset, arrived);
    const itemGain = source.playlist == null ? 1 : (source.backgroundGain ?? 1);
    return this.#corrected(source.asset, own.gain * itemGain);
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
    const gain = this.#soundGain(entry, entry.gain);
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

  /** Put a sound the server plays at the front of `recent`.
   * @param entry The entry that starts on this device.
   * @example
   * ```
   * // private helper; exercised through `engine-sounds.test.ts`
   * ```
   */
  #rememberEntry(entry: PlayingTrack): void {
    const { asset, channel, gain, playlist, trackIndex, backgroundGain } = entry;
    this.#remember({ asset, channel, gain, source: { asset, playlist, trackIndex, backgroundGain } });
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
   * sample-accurate loops, per-bus gains, ducking, and fades.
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
    if (opts?.recent) this.#remember({ asset, channel, gain: opts.gain ?? 1 });
    this.#sound(asset, opts ?? {}, this.#opts.serverNow());
  }

  /** Play a one-shot once its loudness correction is known: it cannot be corrected after it started.
   * @param asset Asset id of the sound to play.
   * @param opts The one-shot's options.
   * @param triggeredAt When it was triggered, calibrated server-clock ms.
   * @example
   * ```
   * // private helper; exercised through `engine-loudness.test.ts`'s one-shot cases
   * ```
   */
  #sound(asset: string, opts: OneShotOptions, triggeredAt: number): void {
    if (this.#correction(asset) === null) {
      const disposals = this.#disposals;
      void this.#loadCorrection(asset).then(() => {
        // A world left while the sound waited must not start it.
        if (disposals === this.#disposals) this.#sound(asset, opts, triggeredAt);
      });
      return;
    }
    const channel = opts.channel ?? "sfx";
    const played = { ...opts, gain: this.#soundGain(opts.source ?? { asset, playlist: null, trackIndex: 0 }, opts.gain ?? 1, opts.preview) };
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
    // Only an effect has the wait: a preview is the previewing GM's own, and music or ambience
    // replayed on its own is worth hearing whenever it is ready.
    const effect = !opts.preview && (channel === "sfx" || channel === "ui");
    void this.#oneShot.play(asset, played, effect ? () => this.#inTime(triggeredAt) : undefined);
  }

  /** Whether a sound effect is still worth starting: at most the world's effect wait has passed since
   * its trigger.
   * @param triggeredAt When it was triggered, calibrated server-clock ms.
   * @returns `false` when it is ready too late.
   * @example
   * ```
   * // private helper; exercised through `engine-late.test.ts`'s effect-wait cases
   * ```
   */
  #inTime(triggeredAt: number): boolean {
    const waitSecs = this.#opts.lateSoundWaitSecs?.() ?? DEFAULT_LATE_SOUND_WAIT_SECS;
    return (this.#opts.serverNow() - triggeredAt) / 1000 <= waitSecs;
  }

  /** Reconcile the live `TrackPlayer` set with the state.
   *
   * Every sound this device plays is in `playing` or in `finished`. `playing` holds what the server
   * plays now; `finished` holds what reached its end by the server's clock and what came after it,
   * so a listener who began late hears it out and then the next one, in order and in full. A sound in
   * neither list was stopped or skipped: it fades out, while the entry that takes over from it, if any,
   * fades in. A track that ends by itself fades out at this listener's own end of it, and the one after
   * it starts when that fade begins. A pause silences everything of its entry at once. Sounds that follow nothing (a soundboard's, a lone one) never wait for each
   * other, and a finished sound this device never began is not started, except one still waiting for
   * its loudness correction.
   *
   * A track that is not Synced plays from its own beginning for each listener and moves only on a
   * Seek, a Pause or a Resume; a Synced track is held at the shared position. A sound effect is heard
   * whole when it is ready within the world's effect wait, and is not heard otherwise.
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
    const listed = [...(state.finished ?? []).map((f) => f.track), ...state.playing];
    const ids = new Set(listed.map((e) => e.id));
    const cut: TrackPlayer[] = [];
    for (const [id, player] of this.#trackPlayers) {
      if (ids.has(id)) continue;
      this.#trackPlayers.delete(id);
      this.#loopLoads.delete(id);
      cut.push(player);
    }
    for (const [id, waiting] of this.#pending) {
      if (ids.has(id)) continue;
      this.#pending.delete(id);
      if (waiting.replaces) cut.push(waiting.replaces);
    }
    const added: Waiting[] = [];
    for (const entry of state.playing) {
      if (this.#trackPlayers.has(entry.id) || this.#pending.has(entry.id)) continue;
      const waiting: Waiting = { entry, seekTo: null, replaces: null, behind: false };
      this.#pending.set(entry.id, waiting);
      added.push(waiting);
    }
    for (const player of cut) this.#replace(player, added);
    for (const entry of listed) this.#refresh(entry, serverNow);
    this.#start();
  }

  /** Hand a cut player to the new entry of its playlist, which takes over from it when it starts (a
   * skip or a start by hand), or let it fade out when there is none. A paused entry is not waited for.
   * @param player The cut player.
   * @param added The entries new in this state.
   * @example
   * ```
   * // private helper; exercised through `engine-fade.test.ts`'s Next and Stop cases
   * ```
   */
  #replace(player: TrackPlayer, added: Waiting[]): void {
    const playlist = player.entry.playlist;
    const next = added.find(
      (w) => playlist !== null && w.entry.playlist === playlist && w.entry.pausedAt === null && !w.replaces,
    );
    if (next) {
      next.replaces = player;
      return;
    }
    this.#letGo(player, null);
  }

  /** Let a player that no entry plays any longer fade out, then dispose it.
   * @param player The player.
   * @param under The entry that takes over from it, or `null`.
   * @param within The longest the fade may take, seconds.
   * @example
   * ```
   * // private helper; exercised through `engine-fade.test.ts`'s Next and Stop cases
   * ```
   */
  #letGo(player: TrackPlayer, under: string | null, within = Infinity): void {
    // What was fading under the player now fades under the entry that takes over from it.
    for (const tail of this.#fading.values()) if (tail.under === player.entry.id) tail.under = under;
    const secs = player.fadeOut(within);
    if (secs <= 0) {
      player.dispose();
      return;
    }
    const end = (): void => {
      this.#fading.delete(player);
      player.dispose();
    };
    this.#fading.set(player, { timer: this.#opts.timer.setTimeout(end, secs * 1000), under });
  }

  /** Bring what this device holds for an entry up to the state: its player, or its place in the queue.
   * @param entry The entry as the state holds it now.
   * @param serverNow The calibrated server-clock ms.
   * @example
   * ```
   * // private helper; exercised through `engine-late.test.ts`'s Seek and Pause cases
   * ```
   */
  #refresh(entry: PlayingTrack, serverNow: number): void {
    const paused = entry.pausedAt !== null;
    if (paused) this.#cutTails(entry.id);
    const waiting = this.#pending.get(entry.id);
    if (waiting) {
      const position = Math.max(0, ((entry.pausedAt ?? serverNow) - entry.startedAt) / 1000);
      waiting.seekTo = seekedTo(waiting.entry, entry, position) ?? waiting.seekTo;
      waiting.entry = entry;
      if (paused) {
        waiting.replaces?.dispose();
        waiting.replaces = null;
      }
      return;
    }
    const player = this.#trackPlayers.get(entry.id);
    if (!player || this.#correction(entry.asset) === null) return;
    player.sync(this.#heard(entry), serverNow);
    if (entry.loop && !player.buffered) this.#loadLoop(entry);
  }

  /** Begin every fade out that is due, start every entry that may start, then arm the timer for the next
   * fade out. An entry waits for its loudness correction, and for the track before it on its playlist
   * while this device still plays or awaits that one, until that one's fade out begins.
   * @example
   * ```
   * // private helper; exercised through `engine-late.test.ts`'s cases
   * ```
   */
  #start(): void {
    const state = this.#latestState;
    if (!state || !this.#context) return;
    // A finished sound that this listener has heard out makes room for the one after it.
    for (const { track } of state.finished ?? []) {
      const player = this.#trackPlayers.get(track.id);
      if (!player?.done) continue;
      player.dispose();
      this.#trackPlayers.delete(track.id);
    }
    for (const player of this.#players()) {
      const due = player.endFadeDueInMs;
      if (due !== null && due <= FADE_DUE_SLACK_MS) player.endFade();
    }
    const before = new Map((state.finished ?? []).map((f) => [f.next, f.track.id]));
    for (const [id, waiting] of [...this.#pending]) {
      // Starting an entry can end it at once, which runs this method again inside the loop.
      if (!this.#pending.has(id) || this.#correction(waiting.entry.asset) === null) continue;
      let prior = before.get(id);
      while (prior !== undefined && !this.#trackPlayers.has(prior) && !this.#pending.has(prior)) {
        prior = before.get(prior);
      }
      if (prior !== undefined) {
        waiting.behind = true;
        const earlier = this.#trackPlayers.get(prior);
        if (!earlier?.ending) continue;
        this.#trackPlayers.delete(prior);
        waiting.replaces = earlier;
      }
      this.#pending.delete(id);
      this.#startEntry(waiting);
    }
    this.#armFade();
  }

  /** The players of the state's entries, with the cut ones that play on until the entry taking over from
   * them starts.
   * @returns The players.
   * @example
   * ```
   * // private helper; exercised through `engine-fade.test.ts`'s natural-end cases
   * ```
   */
  #players(): TrackPlayer[] {
    return [...this.#trackPlayers.values(), ...[...this.#pending.values()].flatMap((w) => w.replaces ?? [])];
  }

  /** Set the timer for the next fade out before a natural end.
   * @example
   * ```
   * // private helper; exercised through `engine-fade.test.ts`'s natural-end cases
   * ```
   */
  #armFade(): void {
    if (this.#fadeTimer !== null) this.#opts.timer.clearTimeout(this.#fadeTimer);
    this.#fadeTimer = null;
    const due = Math.min(...this.#players().map((p) => p.endFadeDueInMs ?? Infinity));
    if (due < Infinity) this.#fadeTimer = this.#opts.timer.setTimeout(() => this.#start(), due);
  }

  /** Create the player of an entry and start it, while the track it takes over from fades out.
   * @param waiting The entry with where it starts and what it takes over from.
   * @example
   * ```
   * // private helper; exercised through `engine.test.ts`'s applyState diff cases
   * ```
   */
  #startEntry(waiting: Waiting): void {
    const { entry, replaces } = waiting;
    this.#rememberEntry(entry);
    // A looping or Synced effect has no wait: it is worth hearing whenever it is ready.
    const effect = entry.channel === "sfx" && !entry.loop && !entry.synced;
    const late = waiting.behind;
    const player = this.#createPlayer(entry, {
      inTime: effect ? (startedAt) => late || this.#inTime(startedAt) : null,
    });
    if (waiting.seekTo !== null) player.startAt(waiting.seekTo);
    player.sync(this.#heard(entry), this.#opts.serverNow());
    // Silent by the time the track after this one starts, so never more than two of them sound at once.
    if (replaces) this.#letGo(replaces, entry.id, player.untilEndFadeSecs);
  }

  /** Create the player of an entry and make it the one this device plays the entry with.
   * @param entry The entry.
   * @param opts The player options that depend on how it starts.
   * @returns The player, not yet started.
   * @example
   * ```
   * // private helper; exercised through `engine.test.ts`'s applyState diff cases
   * ```
   */
  #createPlayer(entry: PlayingTrack, opts: Pick<TrackPlayerOptions, "inTime" | "buffer">): TrackPlayer {
    const player = new TrackPlayer(
      this.#context!,
      this.#opts.resolver,
      this.#oneShot!,
      this.#heard(entry),
      this.#channelNodes.get(channelIdOf(entry))!,
      this.#endReport(entry.asset),
      this.#playGate,
      { ...opts, lengthSecs: this.#knownLengthSecs(entry.asset), onDone: () => this.#start(), onBegin: () => this.#armFade() },
    );
    this.#trackPlayers.set(entry.id, player);
    return player;
  }

  /** Silence at once what is fading out under an entry.
   * @param id The entry id.
   * @example
   * ```
   * // private helper; exercised through `engine-loudness.test.ts`'s pause case
   * ```
   */
  #cutTails(id: string): void {
    for (const [player, tail] of this.#fading) {
      if (tail.under !== id) continue;
      this.#opts.timer.clearTimeout(tail.timer);
      this.#fading.delete(player);
      player.dispose();
    }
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

  /** Decode the file of a streaming entry whose Loop was ticked, then let a buffered loop take over
   * where the listener is. The streaming player keeps playing meanwhile, so the music never drops
   * out while the whole file decodes.
   * @param entry The entry.
   * @example
   * ```
   * // private helper; exercised through `engine.test.ts`'s loop-flag change cases
   * ```
   */
  #loadLoop(entry: PlayingTrack): void {
    if (this.#loopLoads.has(entry.id)) return;
    this.#loopLoads.add(entry.id);
    const takeOver = (buffer: AudioBufferLike): void => {
      this.#loopLoads.delete(entry.id);
      const old = this.#trackPlayers.get(entry.id);
      if (!old?.entry.loop) return;
      const next = this.#createPlayer(old.entry, { buffer });
      next.takeOver(old);
      next.sync(old.entry, this.#opts.serverNow());
      old.dispose();
    };
    void this.#oneShot!.getBuffer(entry.asset, "loop").then(takeOver, () => {});
  }

  /** The degraded-mode `applyState` arm: the same create/sync/dispose id-diff the graph mode
   * runs, over `FallbackTrackPlayer`s. Nothing fades here — a degraded start, stop or
   * replace is a hard cut (one of the three accepted degradations `FallbackTrackPlayer`'s doc lists).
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
        this.#rememberEntry(entry);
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

  /** Leave the world: stop every sound and timer, drop everything loaded for it and close the
   * `AudioContext`. A later `unlock()` builds a new graph.
   * @example
   * ```
   * // exercised through `engine.test.ts`'s dispose cases
   * ```
   */
  dispose(): void {
    this.#disposals++;
    this.#latestState = null;
    this.#latestAudibility = null;
    this.#pendingAudibility = null;
    for (const player of this.#trackPlayers.values()) player.dispose();
    this.#trackPlayers.clear();
    for (const waiting of this.#pending.values()) waiting.replaces?.dispose();
    this.#pending.clear();
    for (const [player, { timer }] of this.#fading) {
      this.#opts.timer.clearTimeout(timer);
      player.dispose();
    }
    this.#fading.clear();
    if (this.#fadeTimer !== null) this.#opts.timer.clearTimeout(this.#fadeTimer);
    this.#fadeTimer = null;
    this.#loopLoads.clear();
    for (const player of this.#emitterPlayers.values()) player.dispose();
    this.#emitterPlayers.clear();
    for (const player of this.#fallbackPlayers.values()) player.dispose();
    this.#fallbackPlayers.clear();
    for (const entry of this.#fallbackEmitters.values()) entry.el.pause();
    this.#fallbackEmitters.clear();
    this.#oneShot?.dispose();
    this.#oneShot = null;
    this.#loudnessLoads.clear();
    this.#loudnessSettled.clear();
    this.#releasePreload();
    if (this.#tickHandle !== null) {
      this.#opts.timer.clearInterval(this.#tickHandle);
      this.#tickHandle = null;
    }
    this.#visibilityOff?.();
    this.#visibilityOff = null;
    if (this.#duckLoopHandle !== null) {
      this.#opts.caf(this.#duckLoopHandle);
      this.#duckLoopHandle = null;
    }
    const context = this.#context;
    if (!context) return;
    context.onstatechange = null;
    this.#context = null;
    this.#master = null;
    this.#duckNode = null;
    this.#lastAppliedDuckGain = null;
    this.#channelNodes.clear();
    void context.close();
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
