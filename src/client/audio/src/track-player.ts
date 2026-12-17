import type { AssetResolver, AudioUrls, PlayingTrack } from "@shadowcat/core";
import type {
  AudioBufferLike,
  AudioContextLike,
  BufferSourceNodeLike,
  GainNodeLike,
  MediaElementLike,
  MediaElementSourceNodeLike,
} from "./context";
import { Fader } from "./fader";
import type { OneShotPlayer } from "./one-shot-player";
import type { PlaybackGate } from "./playback-gate";

/** Position drift beyond which `TrackPlayer.sync` performs a hard seek rather than a rate
 * nudge, seconds. */
export const SYNC_SEEK_THRESHOLD_SECS = 0.25;
/** Playback-rate nudge applied inside the seek threshold to close small drift inaudibly. */
export const SYNC_RATE_NUDGE = 0.02;
/** Drift magnitude above which an idle (rate 1) player engages the `SYNC_RATE_NUDGE`
 * correction, seconds. A once-per-second tick at a 2 percent nudge moves the position 20 ms
 * per tick, so the engage bound sits above ordinary measurement jitter and the release bound
 * below it. */
export const SYNC_RATE_ENGAGE_SECS = 0.025;
/** Drift magnitude below which an engaged player returns to rate 1, seconds. Strictly below
 * `SYNC_RATE_ENGAGE_SECS`: the gap is the hysteresis band inside which a player keeps its
 * current rate instead of toggling it every tick. */
export const SYNC_RATE_RELEASE_SECS = 0.01;
/** `AudioParam.setTargetAtTime`'s time constant for a `sync`-driven volume update, seconds: the new
 * volume arrives without the click a direct `.value` write makes. Also how long a sound moved out of
 * its fade out takes to be back at its volume. */
export const GAIN_RAMP_TAU_SECS = 0.05;

/** Largest difference between the offset read before a hard seek and the offset read after it
 * for which `syncElementPosition` treats the seek as having changed nothing, seconds. Below
 * `SYNC_SEEK_THRESHOLD_SECS`, so a seek that does land (reading near zero after a drift just
 * beyond the threshold) never counts as ineffective. */
export const SYNC_STEADY_OFFSET_TOLERANCE_SECS = 0.1;

/** Per-element offset bookkeeping for `syncElementPosition`. */
interface ElementOffsetState {
  /** The constant target-minus-`currentTime` reading the element holds after a seek, seconds
   * (`0` for an element that reports its position faithfully). Drift is measured against it. */
  baseline: number;
  /** The reading taken just before the last hard seek, awaiting the post-seek reading that
   * says whether the seek changed it; `null` when no seek is pending evaluation. */
  seekReading: number | null;
}

/** Offset bookkeeping per element; keyed weakly so a disposed element releases its entry. */
const elementOffsets = new WeakMap<MediaElementLike, ElementOffsetState>();

/** The one rate-hysteresis decision for every playback arm (buffered source, graph-routed
 * element, bare element): engage the `SYNC_RATE_NUDGE` correction above
 * `SYNC_RATE_ENGAGE_SECS` of drift, hold it until the drift falls below
 * `SYNC_RATE_RELEASE_SECS`, then return to rate 1. A drift beyond `SYNC_SEEK_THRESHOLD_SECS`
 * is the caller's hard seek, not a rate. A rate returned equal to `rate` means "no write".
 * @param drift Target position minus audible position, seconds (positive = behind).
 * @param rate The playback rate currently applied.
 * @returns The rate to apply.
 * @example
 * ```ts
 * rateForDrift(0.005, 1); // 1: inside the deadband, no write
 * ```
 */
export function rateForDrift(drift: number, rate: number): number {
  const magnitude = Math.abs(drift);
  const engaged = rate !== 1;
  if (engaged ? magnitude < SYNC_RATE_RELEASE_SECS : magnitude <= SYNC_RATE_ENGAGE_SECS) return 1;
  return drift > 0 ? 1 + SYNC_RATE_NUDGE : 1 - SYNC_RATE_NUDGE;
}

/** Reconcile one element's position and rate against the server target: a hard seek beyond
 * `SYNC_SEEK_THRESHOLD_SECS`, otherwise `rateForDrift`'s hysteresis. Writes `playbackRate`
 * only when the rate changes. Some engines (WebKit-GStreamer) report `currentTime` a constant
 * offset ahead of the audible position and keep reporting it after a seek; when the reading
 * right after a hard seek equals the one before it, that offset is adopted as the element's
 * baseline and drift is measured from it, so a steady offset costs one seek rather than one per
 * call. A reading that moves away from the baseline by more than the seek threshold is still a
 * real drift or jump and is seeked. An element that is still seeking is left alone: a second seek
 * abandons the first one's loading, so on a connection that needs longer than one call interval to
 * answer, seeking again on every call would never let any seek finish and the track would stay
 * silent. The call after the seek lands measures the lag it left and seeks again to close it.
 * Shared by `TrackPlayer`'s streaming arm and `FallbackTrackPlayer` so the two cannot disagree on
 * the decision.
 * @param el The element to reconcile.
 * @param targetSecs The server-derived target position, seconds.
 * @example
 * ```ts
 * // package-internal seam — exercised through both element arms' `sync`
 * ```
 */
export function syncElementPosition(el: MediaElementLike, targetSecs: number): void {
  let state = elementOffsets.get(el);
  if (el.seeking) {
    // The lag this seek lands with is loading time, so it must not be compared with the reading
    // taken before the seek and adopted as the element's constant offset.
    if (state) state.seekReading = null;
    return;
  }
  const reading = targetSecs - el.currentTime;
  if (!state) {
    state = { baseline: 0, seekReading: null };
    elementOffsets.set(el, state);
  }
  if (state.seekReading !== null) {
    // The first reading after a hard seek. A seek sets `currentTime` to the target, so a
    // healthy element reads near zero. An element that reads the same offset it read before
    // the seek reports its position with a constant bias, which the seek cannot remove.
    if (Math.abs(reading - state.seekReading) <= SYNC_STEADY_OFFSET_TOLERANCE_SECS) {
      state.baseline = reading;
    } else if (Math.abs(reading - state.baseline) > SYNC_SEEK_THRESHOLD_SECS) {
      state.baseline = 0;
    }
    state.seekReading = null;
  }
  const drift = reading - state.baseline;
  if (Math.abs(drift) > SYNC_SEEK_THRESHOLD_SECS) {
    state.seekReading = reading;
    el.currentTime = targetSecs;
    if (el.playbackRate !== 1) el.playbackRate = 1;
    return;
  }
  const rate = rateForDrift(drift, el.playbackRate);
  if (rate !== el.playbackRate) el.playbackRate = rate;
}

/** Waits between repeated track-end reports, seconds of playback position. The first repeat goes out
 * on the first `sync` after the end, and each wait then precedes the next one. Their sum covers an
 * element that ends several seconds early, and the fixed count bounds what one end can spend of the
 * sender's server-side audio command budget, including on a track whose length the server does not
 * know, where it accepts only a GM's report. */
const END_REPORT_WAITS_SECS: readonly number[] = [1, 2, 4, 8];

/** How far before the element's own `duration` an end may fall and still count as the track's end,
 * seconds: the span `END_REPORT_WAITS_SECS` covers. An earlier end is a stream that broke off, which
 * the normal seek-and-play sync recovers. */
const TRACK_END_WINDOW_SECS = END_REPORT_WAITS_SECS.reduce((sum, wait) => sum + wait, 0);

/** Reports a track's natural end until the server acts on it. The server moves a track of known
 * length on by itself and ignores the report; it acts only on a GM's report for a track whose
 * length it does not know, and sends no reply. An accepted report makes the entry leave the `playing` set,
 * which disposes the player, so a player still being synced after an end has an unaccepted report.
 * The element's own `duration` cannot time a single exact repeat, because some engines estimate it
 * seconds short. Shared by `TrackPlayer`'s streaming arm and `FallbackTrackPlayer`. */
export class TrackEndReporter {
  /** Sends one report. */
  #report: () => void;
  /** The server-derived position of the latest `holds` call, seconds. */
  #position = 0;
  /** The position at which the element ended, or `null` while no end awaits acceptance. */
  #endedAt: number | null = null;
  /** The position from which the next repeat is due, seconds. */
  #nextAt = 0;
  /** Repeats sent for the current end. */
  #repeats = 0;

  /** Construct a reporter.
   * @param report Sends one track-end report to the server.
   * @example
   * ```
   * // constructed by `TrackPlayer` and `FallbackTrackPlayer`
   * ```
   */
  constructor(report: () => void) {
    this.#report = report;
  }

  /** Report the element's natural end now and arm the repeats.
   * @example
   * ```
   * // called from the players' `onended` handlers
   * ```
   */
  ended(): void {
    this.#endedAt = this.#position;
    this.#nextAt = this.#position;
    this.#repeats = 0;
    this.#report();
  }

  /** Forget the end: the GM moved the track, so it plays again.
   * @example
   * ```
   * // exercised through `track-player.test.ts`'s unaccepted-end cases
   * ```
   */
  release(): void {
    this.#endedAt = null;
  }

  /** Whether the element has ended and must be left alone, repeating the report when one is due.
   * Starting an ended element would play the track's opening again and fire a second end, so the
   * hold lasts until the entry is replaced. A position before the end (the GM seeked back) or an end
   * that fell mid-track releases it. Not called for a paused entry.
   * @param position The server-derived playback position, seconds.
   * @param duration The element's own `duration`, seconds.
   * @returns `true` when the caller must neither seek nor start the element.
   * @example
   * ```
   * // exercised through `track-player.test.ts`'s unaccepted-end cases
   * ```
   */
  holds(position: number, duration: number): boolean {
    this.#position = position;
    if (this.#endedAt === null) return false;
    if (position < this.#endedAt - SYNC_SEEK_THRESHOLD_SECS || duration - position > TRACK_END_WINDOW_SECS) {
      this.#endedAt = null;
      return false;
    }
    if (position >= this.#nextAt && this.#repeats <= END_REPORT_WAITS_SECS.length) {
      this.#nextAt = position + (END_REPORT_WAITS_SECS[this.#repeats] ?? 0);
      this.#repeats += 1;
      this.#report();
    }
    return true;
  }
}

/** Pick the `<audio>`-element source for a streaming track: the first candidate the element
 * reports playable (Ogg derivative, then WebM, then the native original). Shared by
 * `TrackPlayer`'s streaming mode and `FallbackTrackPlayer`'s bare-element mode.
 * @param el The media element (its `canPlayType` is the device truth).
 * @param urls The asset's playback URL set.
 * @returns The URL to assign to `el.src`.
 * @example
 * ```ts
 * // package-internal seam — exercised through `TrackPlayer`'s constructor
 * ```
 */
export function pickStreamSrc(el: MediaElementLike, urls: AudioUrls): string {
  if (el.canPlayType(urls.oggType) !== "") return urls.ogg;
  if (el.canPlayType(urls.webmType) !== "") return urls.webm;
  return urls.fallback;
}

/** Smallest change of an entry's `startedAt` or paused offset, ms, that `seekedTo` reads as a Seek.
 * The server writes these fields only on a Seek, so this bound only rejects float noise. */
const SEEK_DETECT_MS = 1;

/** Where a Seek put the entry, seconds, or `null` when `next` is no Seek of `prev`. A Seek changes
 * `startedAt` while the entry plays, or the offset `pausedAt - startedAt` while it is paused; Pause
 * leaves `startedAt` alone and Resume moves it by the time spent paused, so neither reads as a Seek.
 * Clearing Loop moves `startedAt` to the start of the current pass, which is no Seek either.
 * @param prev The entry as last applied, or `null` before the first application.
 * @param next The entry now.
 * @param position The server position of `next`, seconds.
 * @returns The position the Seek put the entry at, or `null`.
 * @example
 * ```ts
 * // package-internal seam — exercised through `track-player.test.ts`'s Seek cases
 * ```
 */
export function seekedTo(prev: PlayingTrack | null, next: PlayingTrack, position: number): number | null {
  if (!prev || (prev.loop && !next.loop)) return null;
  let moved = false;
  if (prev.pausedAt === null) moved = Math.abs(next.startedAt - prev.startedAt) > SEEK_DETECT_MS;
  else if (next.pausedAt !== null) {
    moved = Math.abs(next.pausedAt - next.startedAt - (prev.pausedAt - prev.startedAt)) > SEEK_DETECT_MS;
  }
  return moved ? position : null;
}

/** What `AudioEngine` tells a `TrackPlayer` beyond its entry. */
export interface TrackPlayerOptions {
  /** The track's length the server stored, seconds; `null` or absent when unknown. */
  lengthSecs?: number | null;
  /** Whether a sound effect triggered at `startedAt` (server clock, ms) is still worth starting.
   * Given for a sound effect only, which then plays from a decoded buffer. */
  inTime?: ((startedAt: number) => boolean) | null;
  /** The decoded file, when the caller already has it; the player then plays from it. */
  buffer?: AudioBufferLike;
  /** Called when the player has nothing left to play: its sound ended, cannot be loaded, or was
   * ready too late. */
  onDone?: () => void;
  /** Called when the sound begins, from which on `endFadeDueInMs` can tell when its fade out is due. */
  onBegin?: () => void;
}

/** Position anchor for the buffered mode: the unwrapped buffer position at the moment the
 * context clock read `ctxTime`, plus the rate it is advancing at. `#positionAt` is arithmetic
 * over the anchor and the CONTEXT's own clock (`AudioContextLike.currentTime`) — a suspended
 * or interrupted context stops that clock, so the source's audible position stalls and the
 * stall surfaces as drift against the server position instead of being masked by wall-clock
 * arithmetic. A rate nudge mid-flight stays tracked exactly because each nudge re-anchors. */
interface PositionAnchor {
  /** Unwrapped position, seconds, at `ctxTime`. */
  offset: number;
  /** The context's `currentTime`, seconds, the anchor was taken at. */
  ctxTime: number;
  /** Advance rate (the source's `playbackRate`). */
  rate: number;
}

/** Streams one playlist track, or, when the entry loops or is a sound effect, plays it from a
 * decoded buffer. A buffered loop repeats sample-accurately (the whole buffer, decoded through
 * `OneShotPlayer`'s shared LRU, preferring the Ogg derivative); an effect starts only if it is ready
 * in time. The streaming path routes an `<audio>` element through a `MediaElementAudioSourceNode`
 * (never decoded to RAM, appropriate for long music). `AudioEngine.applyState` calls `sync` on every
 * `audio-state` change and on every `SYNC_TICK_MS` tick over the latest state. A Synced entry is
 * held at the server's shared position; any other plays from its own beginning and moves only on a
 * Seek, a Pause or a Resume. A buffered source's position is measured on the audio context clock
 * (`PositionAnchor`), a streaming element's on its own `currentTime`; a Synced entry decides seek
 * versus rate nudge through `SYNC_SEEK_THRESHOLD_SECS` and `rateForDrift`.
 *
 * The sound fades in over its entry's `fadeInMs` from the moment this device really begins it, which
 * may be long after the server did, and out over `fadeOutMs` before its natural end (`endFade`) or
 * when the engine lets it go (`fadeOut`). A Synced entry joined in the middle begins at the level of
 * that point. The fade out takes at most half of a short track and the fade in at most the rest. A loop fades once at
 * its start and once when it is let go, never at a repeat. */
export class TrackPlayer {
  /** The mixer graph's `AudioContextLike`. */
  #context: AudioContextLike;
  /** The shared decode/LRU (buffered mode). */
  #oneShot: OneShotPlayer;
  /** The asset being played. */
  #asset: string;
  /** Whether this player runs on a decoded buffer (a loop or an effect) rather than streaming. */
  #buffered: boolean;
  /** Whether a sound effect is still worth starting; `null` for any other entry. */
  #inTime: ((startedAt: number) => boolean) | null;
  /** Whether the buffered source has been started once. */
  #started = false;
  /** Whether the sound has ended, or was ready too late: it stays silent until a Seek or Loop. */
  #over = false;
  /** Whether the file cannot be loaded or played. */
  #failed = false;
  /** The entry as last applied: `seekedTo` compares the next one with it. */
  #entry: PlayingTrack;
  /** Called when the player has nothing left to play. */
  #onDone: () => void;
  /** Called when the sound begins. */
  #onBegin: () => void;
  /** The node carrying the entry's volume (routes into the fader). */
  #gain: GainNodeLike;
  /** The node carrying the fades (routes into the channel bus). */
  #fader: Fader;
  /** Whether the sound has begun on this device. */
  #begun = false;
  /** Whether the fade out before the natural end has begun. */
  #ending = false;
  /** Resolves asset ids to playback URL sets (streaming mode). */
  #resolver: AssetResolver;
  /** Streaming-mode element (null in buffered mode). */
  #el: MediaElementLike | null = null;
  /** Streaming-mode graph source (null in buffered mode). */
  #source: MediaElementSourceNodeLike | null = null;
  /** Reports this entry's natural end until the server advances it (streaming mode). The entry id
   * is stable: an advance assigns a fresh id, which creates a NEW player. */
  #endReporter: TrackEndReporter;
  /** The track's length the server stored, seconds, or `null` when unknown. */
  #lengthSecs: number | null;
  /** The one place the streaming element is started (`play()` only while paused). */
  #gate: PlaybackGate;
  /** Set on `dispose()`; async continuations (decode) check it before touching the graph. */
  #disposed = false;
  /** The buffered decode is started at most once, however many syncs arrive meanwhile. */
  #decodeStarted = false;
  /** The live buffered source, when started (null in streaming mode and while paused). */
  #bufferSource: BufferSourceNodeLike | null = null;
  /** The decoded file (buffered mode, once decoded). */
  #buffer: AudioBufferLike | null = null;
  /** The buffered position anchor (buffered mode, while playing). */
  #anchor: PositionAnchor | null = null;
  /** The frozen unwrapped position while paused (buffered mode). */
  #frozen: number | null = null;
  /** A position chosen before the sound could take it (`startAt`, or a Seek while the buffer was
   * still decoding), applied by the next `sync` that can. */
  #carriedSeek: number | null = null;
  /** The latest `sync` arguments, applied once the buffer finishes decoding. */
  #pending: {
    /** The stashed entry. */
    entry: PlayingTrack;
    /** The stashed calibrated server-clock ms. */
    serverNow: number;
  } | null = null;

  /** Construct a player for `entry`: buffered for a loop, a sound effect or a file already decoded,
   * streaming otherwise.
   * @param context The mixer graph's `AudioContextLike`.
   * @param resolver Resolves asset ids to playback URL sets (streaming mode).
   * @param oneShot The shared decode/LRU (buffered mode).
   * @param entry The server-authoritative entry to play.
   * @param dest The channel gain node to route through.
   * @param onTrackEnded The client-observed track-end reporter (streaming mode's natural
   * element end; the server decides the advance).
   * @param gate The engine's playback gate: starts the streaming element and reports an
   * autoplay refusal.
   * @param opts What the engine knows beyond the entry.
   * @example
   * ```
   * // constructed by `AudioEngine.applyState` — exercised through this package's tests
   * ```
   */
  constructor(
    context: AudioContextLike,
    resolver: AssetResolver,
    oneShot: OneShotPlayer,
    entry: PlayingTrack,
    dest: GainNodeLike,
    onTrackEnded: (id: string) => void,
    gate: PlaybackGate,
    opts: TrackPlayerOptions = {},
  ) {
    this.#gate = gate;
    this.#lengthSecs = opts.lengthSecs ?? null;
    this.#inTime = opts.inTime ?? null;
    this.#buffer = opts.buffer ?? null;
    this.#onDone = opts.onDone ?? (() => {});
    this.#onBegin = opts.onBegin ?? (() => {});
    this.#buffered = entry.loop || this.#inTime !== null || this.#buffer !== null;
    this.#entry = entry;
    this.#context = context;
    this.#resolver = resolver;
    this.#oneShot = oneShot;
    this.#asset = entry.asset;
    this.#endReporter = new TrackEndReporter(() => onTrackEnded(entry.id));
    this.#fader = new Fader(context, dest);
    if (entry.fadeInMs > 0) this.#fader.fade(0, 0);
    this.#gain = context.createGain();
    // Held at 0 or above; the engine has already held the volume to 0..1 and applied the loudness
    // correction, which can take the product above 1 (a gain node amplifies).
    this.#gain.gain.value = Math.max(0, entry.gain);
    this.#gain.connect(this.#fader.node);
    if (!this.#buffered) this.#openStream();
  }

  /** Create the streaming element and route it through the gain node.
   * @example
   * ```
   * // private helper; exercised through `track-player.test.ts`'s streaming cases
   * ```
   */
  #openStream(): void {
    const el = createMediaElement();
    el.src = pickStreamSrc(el, this.#resolver.audioUrl(this.#asset));
    // Track END is client-observed but server-decided: a natural element end reports this
    // entry's id (the server acts on it only for a track of unknown length).
    el.onended = () => {
      this.#endReporter.ended();
      // An end far from the file's own length is a stream that broke off, not the track's end.
      if (!(el.duration - el.currentTime > TRACK_END_WINDOW_SECS)) this.#finish();
    };
    el.onerror = () => this.#fail();
    el.onplaying = () => this.#begin(el.currentTime);
    this.#el = el;
    this.#source = this.#context.createMediaElementSource(el);
    this.#source.connect(this.#gain);
  }

  /** Start the fade in, once, when the sound begins on this device.
   * @param position Where it begins, seconds.
   * @example
   * ```
   * // private helper; exercised through `engine-fade.test.ts`
   * ```
   */
  #begin(position: number): void {
    if (this.#begun) return;
    this.#begun = true;
    const fadeIn = this.#fadeSecs.in;
    const level = this.#entry.synced && fadeIn > 0 ? Math.min(1, position / fadeIn) : 0;
    this.#fader.fade(1, fadeIn * (1 - level), level);
    this.#onBegin();
  }

  /** The entry's fades, seconds. The fade out takes at most half the track, as in the server's
   * `PlayingTrack::end_fade_ms`, and the fade in at most the rest.
   * @returns The fade in and the fade out. */
  get #fadeSecs(): {
    /** The fade in. */
    in: number;
    /** The fade out. */
    out: number;
  } {
    const { fadeInMs, fadeOutMs, loop } = this.#entry;
    const length = (loop ? null : this.#length) ?? Infinity;
    const out = Math.min(fadeOutMs / 1000, length / 2);
    return { in: Math.min(fadeInMs / 1000, length - out), out };
  }

  /** The sound's length, seconds: the stored one, because a converted file can end in up to a second of
   * silence, or the decoded file's when none is stored.
   * @returns The length, or `null` while it is unknown. */
  get #length(): number | null {
    return this.#lengthSecs ?? this.#buffer?.duration ?? null;
  }

  /** What this listener still has to hear of the pass they are in, seconds.
   * @returns The time, or `null` while the length is unknown. */
  get #leftSecs(): number | null {
    const length = this.#length;
    if (length === null) return null;
    return Math.max(0, length - (this.#buffer ? this.positionSecs % this.#buffer.duration : this.positionSecs));
  }

  /** Mark the sound as played out and tell the engine.
   * @example
   * ```
   * // private helper; exercised through `engine-late.test.ts`'s cases
   * ```
   */
  #finish(): void {
    this.#over = true;
    this.#onDone();
  }

  /** Mark the file as unplayable and tell the engine.
   * @example
   * ```
   * // private helper; exercised through `engine-late.test.ts`'s cannot-be-loaded cases
   * ```
   */
  #fail(): void {
    this.#failed = true;
    this.#onDone();
  }

  /** The buffered source's current unwrapped audible position, seconds, measured on the
   * context's audio clock.
   * @returns The unwrapped position, seconds.
   * @example
   * ```
   * // private helper; exercised through the buffered-loop sync tests
   * ```
   */
  #positionAt(): number {
    const anchor = this.#anchor;
    if (!anchor) return 0;
    return anchor.offset + (this.#context.currentTime - anchor.ctxTime) * anchor.rate;
  }

  /** (Re)start the buffered source at unwrapped position `target`, rate `rate`.
   * @param target The unwrapped position to start from, seconds (mod the buffer duration).
   * @param rate The source's playback rate (`1` = unity).
   * @example
   * ```
   * // private helper; exercised through the buffered-loop sync tests
   * ```
   */
  #startBufferedAt(target: number, rate: number): void {
    const buffer = this.#buffer;
    if (!buffer) return;
    this.#bufferSource?.stop();
    const source = this.#context.createBufferSource();
    source.buffer = buffer;
    source.loop = this.#entry.loop;
    source.loopStart = 0;
    source.loopEnd = buffer.duration;
    source.playbackRate.value = rate;
    source.connect(this.#gain);
    source.onended = () => {
      if (this.#bufferSource !== source) return;
      this.#bufferSource = null;
      this.#anchor = null;
      this.#endReporter.ended();
      this.#finish();
    };
    source.start(0, target % buffer.duration);
    this.#bufferSource = source;
    this.#started = true;
    this.#anchor = { offset: target, ctxTime: this.#context.currentTime, rate };
    this.#begin(target);
  }

  /** Decode the file on first use, then apply any stashed sync — latched
   * (`#decodeStarted`: concurrent syncs never double-decode) and liveness-guarded
   * (`#disposed`: a player disposed mid-decode never starts a source on a detached gain). A file
   * that cannot be fetched or decoded ends an effect; any other entry streams instead, and repeats
   * with a short gap at each end.
   * @example
   * ```
   * // private helper; exercised through the buffered-loop sync tests
   * ```
   */
  async #ensureBuffer(): Promise<void> {
    if (this.#buffer || this.#decodeStarted) return;
    this.#decodeStarted = true;
    let buffer: AudioBufferLike;
    try {
      buffer = await this.#oneShot.getBuffer(this.#asset, "loop");
    } catch {
      if (this.#disposed) return;
      if (this.#inTime !== null) {
        this.#fail();
        return;
      }
      this.#buffered = false;
      this.#openStream();
      this.#applyPending();
      return;
    }
    if (this.#disposed) return;
    this.#buffer = buffer;
    this.#applyPending();
  }

  /** Apply the sync that waited for the file.
   * @example
   * ```
   * // private helper; exercised through the buffered-loop sync tests
   * ```
   */
  #applyPending(): void {
    const pending = this.#pending;
    this.#pending = null;
    if (pending) this.sync(pending.entry, pending.serverNow);
  }

  /** Reconcile playback position/rate against the server-authoritative entry. `serverNow` is
   * the CALLER's calibrated clock (`WsClient.serverNow()`), never `Date.now()` directly.
   * @param entry The current `PlayingTrack` state.
   * @param serverNow The calibrated server-clock ms at the moment of this call.
   * @example
   * ```
   * // exercised through `track-player.test.ts`'s streaming and buffered-loop sync cases
   * ```
   */
  sync(entry: PlayingTrack, serverNow: number): void {
    // Held at 0 or above: a negative value must never reach a real `AudioParam`. The engine has
    // already held the volume to 0..1 and applied the loudness correction on top.
    this.#gain.gain.setTargetAtTime(Math.max(0, entry.gain), this.#context.currentTime, GAIN_RAMP_TAU_SECS);
    // Clamped ≥ 0: a negatively-skewed clock calibration must never reach
    // `source.start(0, negative)` or `el.currentTime = negative` (both throw).
    const targetSecs = Math.max(
      0,
      entry.pausedAt != null
        ? (entry.pausedAt - entry.startedAt) / 1000
        : (serverNow - entry.startedAt) / 1000,
    );
    const seek = seekedTo(this.#entry, entry, targetSecs) ?? this.#carriedSeek;
    this.#carriedSeek = null;
    this.#entry = entry;
    if (this.#failed) return;
    if (this.#ending && (seek !== null || entry.loop)) {
      this.#ending = false;
      this.#fader.fade(1, GAIN_RAMP_TAU_SECS);
    }
    if (entry.pausedAt === null) this.#fader.release();
    else this.#fader.hold();
    if (this.#buffered) this.#syncBuffered(entry, targetSecs, seek, serverNow);
    else this.#syncStreaming(entry, targetSecs, seek);
  }

  /** The buffered arm of `sync`. A Synced entry follows the shared position; any other starts at its
   * own beginning once it is decoded and moves only on a Seek, a Pause or a Resume. A sound effect
   * starts only if it is ready in time, counted from its trigger. Clearing Loop lets the source run
   * to the end of the pass it is in.
   * @param entry The current entry.
   * @param targetSecs The server position of `entry`, seconds.
   * @param seek Where a Seek put the entry, or `null`.
   * @param serverNow The calibrated server-clock ms.
   * @example
   * ```
   * // private helper; exercised through the buffered-loop and effect sync tests
   * ```
   */
  #syncBuffered(entry: PlayingTrack, targetSecs: number, seek: number | null, serverNow: number): void {
    if (this.#bufferSource) this.#bufferSource.loop = entry.loop;
    if (!this.#buffer) {
      this.#pending = { entry, serverNow };
      this.#carriedSeek = seek;
      void this.#ensureBuffer();
      return;
    }
    if (this.#over) {
      // Only a Seek, or Loop ticked again while the server still plays the entry, starts it anew.
      if (seek === null && !entry.loop) {
        this.#endReporter.holds(targetSecs, this.#buffer.duration);
        return;
      }
      this.#over = false;
      this.#endReporter.release();
      this.#frozen = 0;
    }
    if (entry.pausedAt != null) {
      if (this.#bufferSource) {
        // A buffer source cannot pause, so it stops and resumes from the position it reached.
        this.#frozen = this.#positionAt();
        this.#bufferSource.stop();
        this.#bufferSource = null;
        this.#anchor = null;
      }
      if (seek !== null) this.#frozen = seek;
      return;
    }
    if (!this.#bufferSource) {
      const fresh = !this.#started && seek === null && !entry.loop;
      if (fresh && this.#inTime && !this.#inTime(entry.startedAt)) {
        this.#finish();
        return;
      }
      this.#startBufferedAt(entry.synced ? targetSecs : (seek ?? this.#frozen ?? 0), 1);
      this.#frozen = null;
      return;
    }
    if (!entry.synced && seek !== null) {
      this.#startBufferedAt(seek, 1);
      return;
    }
    const position = this.#positionAt();
    const drift = entry.synced ? targetSecs - position : 0;
    if (Math.abs(drift) > SYNC_SEEK_THRESHOLD_SECS) {
      this.#startBufferedAt(targetSecs, 1);
      return;
    }
    const current = this.#anchor?.rate ?? 1;
    const rate = rateForDrift(drift, current);
    if (rate !== current) {
      this.#bufferSource.playbackRate.value = rate;
      this.#anchor = { offset: position, ctxTime: this.#context.currentTime, rate };
    }
  }

  /** The streaming arm of `sync`. A Synced entry is held at the shared position; any other plays from
   * the beginning of its file, moves only on a Seek, a Pause or a Resume, and once it has ended is
   * not started again unless it loops, whatever length the server stored.
   * @param entry The current entry.
   * @param targetSecs The server position of `entry`, seconds.
   * @param seek Where a Seek put the entry, or `null`.
   * @example
   * ```
   * // private helper; exercised through the streaming sync tests
   * ```
   */
  #syncStreaming(entry: PlayingTrack, targetSecs: number, seek: number | null): void {
    const el = this.#el;
    if (!el) return;
    el.loop = entry.loop;
    const playing = entry.pausedAt == null;
    if (!playing) el.pause();
    if (entry.synced) {
      if (playing) {
        if (this.#endReporter.holds(targetSecs, el.duration)) return;
        this.#over = false;
      }
      syncElementPosition(el, entry.loop && el.duration > 0 ? targetSecs % el.duration : targetSecs);
    } else {
      if (seek !== null) {
        this.#over = false;
        this.#endReporter.release();
        el.currentTime = seek;
      }
      if (entry.loop) this.#over = false;
      if (this.#over) {
        if (playing) this.#endReporter.holds(targetSecs, el.duration);
        return;
      }
      if (el.playbackRate !== 1) el.playbackRate = 1;
    }
    if (playing) this.#gate.play(el);
  }

  /** Put the entry at a position before its first `sync`, which then starts it there; a Synced
   * entry ignores it.
   * @param secs The position, seconds.
   * @example
   * ```
   * // exercised through `engine-late.test.ts`'s Seek and Loop cases
   * ```
   */
  startAt(secs: number): void {
    this.#carriedSeek = secs;
  }

  /** Where this listener is in the track, seconds (unwrapped for a loop).
   * @returns The position.
   * @example
   * ```
   * // exercised through `engine-late.test.ts`'s Loop cases
   * ```
   */
  get positionSecs(): number {
    if (this.#el) return this.#el.currentTime;
    return this.#anchor ? this.#positionAt() : (this.#frozen ?? 0);
  }

  /** How long until this listener reaches the fade out before the track's natural end.
   * @returns The time, ms, `0` once it is due; `null` when none is ahead: the entry repeats, is paused,
   * has not begun, is fading out already, has no fade out or is of unknown length.
   * @example
   * ```
   * // exercised through `engine-fade.test.ts`'s natural-end cases
   * ```
   */
  get endFadeDueInMs(): number | null {
    const due = this.untilEndFadeSecs;
    if (!this.#sounding || this.#ending || this.#fadeSecs.out <= 0 || due === Infinity) return null;
    return due * 1000;
  }

  /** How much of the track this listener has before the fade out at its natural end, or before the end
   * itself when it has no fade out.
   * @returns The time, seconds; `Infinity` when the entry repeats or its length is unknown.
   * @example
   * ```
   * // exercised through `engine-fade.test.ts`'s short-track case
   * ```
   */
  get untilEndFadeSecs(): number {
    const left = this.#entry.loop ? null : this.#leftSecs;
    return left === null ? Infinity : Math.max(0, left - this.#fadeSecs.out);
  }

  /** Fade out over what is left of the track.
   * @example
   * ```
   * // exercised through `engine-fade.test.ts`'s natural-end cases
   * ```
   */
  endFade(): void {
    this.#ending = true;
    this.#fader.fade(0, this.#leftSecs ?? 0);
  }

  /** Whether this listener is in the fade out before the track's natural end, or past the end, so the
   * next track starts.
   * @returns `true` when the next track may start.
   * @example
   * ```
   * // exercised through `engine-fade.test.ts`'s natural-end cases
   * ```
   */
  get ending(): boolean {
    return this.#ending || this.done;
  }

  /** Whether this device is playing the sound now.
   * @returns `false` before it begins, while it is paused and once it is done. */
  get #sounding(): boolean {
    return this.#begun && this.#entry.pausedAt === null && !this.done;
  }

  /** Whether the player has nothing left to play: its sound ended, cannot be loaded, or was ready
   * too late.
   * @returns `true` when the player is silent for good unless the GM seeks or ticks Loop.
   * @example
   * ```
   * // exercised through `engine-late.test.ts`'s cases
   * ```
   */
  get done(): boolean {
    return this.#over || this.#failed;
  }

  /** The entry as last applied.
   * @returns The latest entry this player was synced to.
   * @example
   * ```
   * // exercised through `engine.test.ts`'s removal cases
   * ```
   */
  get entry(): PlayingTrack {
    return this.#entry;
  }

  /** Whether this player plays from a decoded buffer, which repeats on its own when Loop is ticked.
   * @returns `false` for a streaming player.
   * @example
   * ```
   * // exercised through `engine.test.ts`'s loop-flag change case
   * ```
   */
  get buffered(): boolean {
    return this.#buffered;
  }

  /** Fade out because the entry was stopped or replaced. The caller disposes the player afterwards.
   * @param within The longest the fade may take, seconds.
   * @returns How long the fade takes, seconds: the entry's fade out, or what is left of the track or of a
   * running fade out when that is less; `0` when nothing sounds, so there is nothing to fade.
   * @example
   * ```
   * // exercised through `engine-fade.test.ts`'s Stop cases
   * ```
   */
  fadeOut(within = Infinity): number {
    if (!this.#sounding) return 0;
    const left = this.#entry.loop ? null : this.#leftSecs;
    const own = this.#ending ? this.#fader.leftSecs : Math.min(this.#fadeSecs.out, left ?? Infinity);
    const secs = Math.min(own, within);
    this.#fader.fade(0, secs);
    return secs;
  }

  /** Take over from another player of the same entry before the first `sync`: start where it is, at
   * its level and with the rest of its fade.
   * @param old The player to take over from.
   * @example
   * ```
   * // exercised through `engine-fade.test.ts`'s loop case
   * ```
   */
  takeOver(old: TrackPlayer): void {
    this.startAt(old.positionSecs);
    this.#begun = old.#begun;
    this.#fader.follow(old.#fader);
  }

  /** Stop and detach from the graph. Idempotent-ish: marks the player dead first, so an
   * in-flight decode continuation becomes a no-op (never starts a source on a detached gain).
   * @example
   * ```
   * // exercised through `track-player.test.ts`'s dispose calls
   * ```
   */
  dispose(): void {
    this.#disposed = true;
    this.#pending = null;
    this.#el?.pause();
    if (this.#el) {
      this.#el.onended = null;
      this.#el.onerror = null;
      this.#el.onloadedmetadata = null;
      this.#el.onplaying = null;
    }
    this.#source?.disconnect();
    if (this.#bufferSource) this.#bufferSource.onended = null;
    this.#bufferSource?.stop();
    this.#gain.disconnect();
    this.#fader.node.disconnect();
  }
}

/** The installed element factory — throws until `setMediaElementFactory` runs (the shell
 * installs the real `<audio>` factory at app start; tests install `stubMediaElement`).
 * @example
 * ```
 * // private module state; exercised through `setMediaElementFactory` + `TrackPlayer`
 * ```
 */
let mediaElementFactory: () => MediaElementLike = () => {
  throw new Error("no MediaElementLike factory configured — call setMediaElementFactory first");
};

/** Production/shell entry point: install the real `<audio>`-element factory once, at app start.
 * @param factory Returns a fresh `MediaElementLike` each call.
 * @example
 * ```ts
 * import { setMediaElementFactory } from "@shadowcat/audio";
 * setMediaElementFactory(() => document.createElement("audio"));
 * ```
 */
export function setMediaElementFactory(factory: () => MediaElementLike): void {
  mediaElementFactory = factory;
}

/** Construct a fresh media element through the installed factory. Package-internal: shared by
 * `TrackPlayer` (graph-routed streaming) and `FallbackTrackPlayer` (bare-element mode).
 * @returns The new element.
 * @example
 * ```
 * // package-internal helper; exercised through `TrackPlayer`'s streaming-mode construction
 * ```
 */
export function createMediaElement(): MediaElementLike {
  return mediaElementFactory();
}
