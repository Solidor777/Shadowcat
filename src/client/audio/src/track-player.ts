import type { AssetResolver, AudioUrls, PlayingTrack } from "@shadowcat/core";
import type {
  AudioBufferLike,
  AudioContextLike,
  BufferSourceNodeLike,
  GainNodeLike,
  MediaElementLike,
  MediaElementSourceNodeLike,
} from "./context";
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
/** `AudioParam.setTargetAtTime`'s time constant for a `sync`-driven gain update outside an
 * active crossfade, seconds — a gain change (transport SetGain) arrives step-free without a
 * direct `.value` write that would click (or cancel an in-flight fade's automation). */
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

/** How far before an entry's computed end (its length less the playlist's crossfade lead) its
 * removal may fall, by the server clock, and still count as the track ending by itself, seconds. A
 * removal earlier than that is a Stop, Stop all, Next, Previous or scene change, which cut at once. */
export const NATURAL_END_SLACK_SECS = 1;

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

/** How a sound effect decides whether it is still worth playing. */
export interface EffectWait {
  /** The calibrated server clock, ms. */
  now: () => number;
  /** How long after its trigger an effect may become ready and still play, seconds. */
  waitSecs: () => number;
}

/** How close to a track's length, seconds, the element's `currentTime` must be to count as played out. */
const RELEASE_END_EPSILON_SECS = 0.05;

/** How often, ms, a released element is checked for having played out. */
const RELEASE_POLL_MS = 50;

/** How long past a released track's length, seconds, a file that never loads is waited for. */
const RELEASE_GIVE_UP_SECS = 10;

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

/** Streams one playlist track, or — when the entry loops, or is a sound effect — plays it from a
 * decoded buffer (a loop with a sample-accurate full-buffer loop: `loop` is a playback-time
 * flag, so a looping track never streams; it decodes through `OneShotPlayer`'s shared LRU,
 * preferring the Ogg derivative; an effect starts only if it is ready within its wait). The streaming path routes an `<audio>` element through a
 * `MediaElementAudioSourceNode` (never decoded to RAM — appropriate for long music). Both
 * modes follow the server-authoritative `PlayingTrack.startedAt`/`pausedAt` via
 * `sync`: a synced entry is held at the shared position, any other plays from its own beginning
 * and moves only on a Seek, a Pause or a Resume, which `AudioEngine.applyState` calls on every `audio-state` change and on every
 * `SYNC_TICK_MS` tick over the latest state. A buffered source's position is measured on the
 * audio context clock (`PositionAnchor`); a streaming element's on its own `currentTime`; both
 * decide seek versus rate nudge through `SYNC_SEEK_THRESHOLD_SECS` and `rateForDrift`. */
export class TrackPlayer {
  /** The mixer graph's `AudioContextLike`. */
  #context: AudioContextLike;
  /** The shared decode/LRU (buffered mode). */
  #oneShot: OneShotPlayer;
  /** The asset being played. */
  #asset: string;
  /** Whether this entry loops (selects buffered mode). */
  #loop: boolean;
  /** Whether the buffered source repeats: the latest entry's loop flag, so clearing Loop on a
   * playing track lets it end instead of playing its opening again. */
  #repeat: boolean;
  /** Whether this player plays a sound effect: a decoded buffer, played once from its start only
   * if it is ready within `#wait`. */
  #effect: boolean;
  /** Whether this player runs on a decoded buffer (a loop or an effect) rather than streaming. */
  #buffered: boolean;
  /** The effect's wait rule; `null` for any other entry. */
  #wait: EffectWait | null;
  /** Whether the effect was ready too late and stays silent. */
  #skipped = false;
  /** Whether the buffered source has been started once. */
  #started = false;
  /** The entry as last applied: `seekedTo` compares the next one with it. */
  #entry: PlayingTrack;
  /** Start the entry at a position a Seek chose while it waited to start: the next `sync` moves there.
   * @param secs The position, seconds.
   * @example
   * ```
   * // exercised through `engine.test.ts`'s Seek-while-behind case
   * ```
   */
  startAt(secs: number): void {
    this.#carriedSeek = secs;
  }

  /** Called once the player has played out and disposed itself, after `finish` took the entry. */
  #onDone: (() => void) | null = null;
  /** The per-track gain node (routes into the channel bus). */
  #gain: GainNodeLike;
  /** The current target gain (the entry's own gain; `fadeIn` ramps from 0 toward it). */
  #targetGain: number;
  /** The context-time the active crossfade's automation ends, or `null` outside a fade —
   * `sync` must never write the gain directly while one is in flight (a direct write cancels
   * the scheduled ramp and snaps to full volume). */
  #fadeUntil: number | null = null;
  /** Streaming-mode element (null in buffered mode). */
  #el: MediaElementLike | null = null;
  /** Streaming-mode graph source (null in buffered mode). */
  #source: MediaElementSourceNodeLike | null = null;
  /** The source playlist id, for `AudioEngine.applyState`'s replace-pairing (crossfade). */
  #playlist: string | null;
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
  /** Whether the live buffered source has played to its end (Loop was cleared, so it did not
   * repeat); a source that has ended cannot be restarted by setting its loop flag. */
  #sourceEnded = false;
  /** The decoded loop buffer (buffered mode, once decoded). */
  #buffer: AudioBufferLike | null = null;
  /** The buffered position anchor (buffered mode, while playing). */
  #anchor: PositionAnchor | null = null;
  /** The frozen unwrapped position while paused (buffered mode). */
  #frozen: number | null = null;
  /** A Seek seen while the buffer was still decoding, applied once it starts. */
  #carriedSeek: number | null = null;
  /** The latest `sync` arguments, applied once the buffer finishes decoding. */
  #pending: {
    /** The stashed entry. */
    entry: PlayingTrack;
    /** The stashed calibrated server-clock ms. */
    serverNow: number;
  } | null = null;

  /** Construct a player for `entry`, choosing the mode from `entry.loop` (buffered gapless
   * loop vs streaming element).
   * @param context The mixer graph's `AudioContextLike`.
   * @param resolver Resolves asset ids to playback URL sets (streaming mode).
   * @param oneShot The shared decode/LRU (buffered mode).
   * @param entry The server-authoritative entry to play.
   * @param dest The channel gain node to route through.
   * @param onTrackEnded The client-observed track-end reporter (streaming mode's natural
   * element end; the server decides the advance).
   * @param gate The engine's playback gate: starts the streaming element and reports an
   * autoplay refusal.
   * @param lengthSecs The track's length the server stored, seconds, or `null` when unknown.
   * @param wait The wait rule when the entry is a sound effect, else `null`.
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
    lengthSecs: number | null = null,
    wait: EffectWait | null = null,
  ) {
    this.#gate = gate;
    this.#lengthSecs = lengthSecs;
    this.#wait = wait;
    this.#effect = wait !== null;
    this.#buffered = entry.loop || this.#effect;
    this.#entry = entry;
    this.#repeat = entry.loop;
    this.#context = context;
    this.#oneShot = oneShot;
    this.#asset = entry.asset;
    this.#loop = entry.loop;
    this.#playlist = entry.playlist;
    this.#endReporter = new TrackEndReporter(() => onTrackEnded(entry.id));
    this.#gain = context.createGain();
    // Held at 0 or above; the engine has already held the volume to 0..1 and applied the loudness
    // correction, which can take the product above 1 (a gain node amplifies).
    const gain = Math.max(0, entry.gain);
    this.#targetGain = gain;
    this.#gain.gain.value = gain;
    this.#gain.connect(dest);
    if (!this.#buffered) {
      this.#el = createMediaElement();
      const urls = resolver.audioUrl(entry.asset);
      this.#el.src = pickStreamSrc(this.#el, urls);
      // Track END is client-observed but server-decided: a natural element end reports this
      // entry's id (the server acts on it only for a track of unknown length).
      // A looping entry or an effect never reaches here — buffered mode reports its own end.
      this.#el.onended = () => {
        if (!this.#disposed) this.#endReporter.ended();
      };
      this.#source = context.createMediaElementSource(this.#el);
      this.#source.connect(this.#gain);
    }
  }

  /** The buffered loop's current unwrapped audible position, seconds, measured on the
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
    source.loop = this.#repeat;
    source.loopStart = 0;
    source.loopEnd = buffer.duration;
    source.playbackRate.value = rate;
    source.connect(this.#gain);
    source.onended = () => {
      if (this.#bufferSource !== source) return;
      this.#sourceEnded = true;
      if (!this.#effect) return;
      this.#endReporter.ended();
      this.#finishNow();
    };
    source.start(0, target % buffer.duration);
    this.#bufferSource = source;
    this.#sourceEnded = false;
    this.#anchor = { offset: target, ctxTime: this.#context.currentTime, rate };
  }

  /** Decode the loop buffer on first use, then apply any stashed sync — latched
   * (`#decodeStarted`: concurrent syncs never double-decode) and liveness-guarded
   * (`#disposed`: a player disposed mid-decode never starts a source on a detached gain).
   * @example
   * ```
   * // private helper; exercised through the buffered-loop sync tests
   * ```
   */
  async #ensureBuffer(): Promise<void> {
    if (this.#buffer || this.#decodeStarted) return;
    this.#decodeStarted = true;
    const buffer = await this.#oneShot.getBuffer(this.#asset, "loop");
    if (this.#disposed) return;
    this.#buffer = buffer;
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
    const gain = Math.max(0, entry.gain);
    this.#targetGain = gain;
    const now = this.#context.currentTime;
    if (this.#fadeUntil !== null && now < this.#fadeUntil) {
      // A crossfade's automation is driving the gain toward its scheduled end — a direct
      // `.value` write here would cancel the ramp and snap to full volume, so the automation
      // is RE-TARGETED (never rewritten): the new target is approached over the fade's
      // remaining time (tau = remaining/3, the same 3τ ≈ full-fade shape fadeIn schedules).
      this.#gain.gain.setTargetAtTime(gain, now, (this.#fadeUntil - now) / 3);
    } else {
      this.#fadeUntil = null;
      this.#gain.gain.setTargetAtTime(gain, now, GAIN_RAMP_TAU_SECS);
    }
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
    if (this.#buffered) this.#syncBuffered(entry, targetSecs, seek, serverNow);
    else this.#syncStreaming(entry, targetSecs, seek);
  }

  /** The buffered arm of `sync`. A synced loop follows the shared position as every loop does; any
   * other buffer starts at its own beginning once it is decoded and moves only on a Seek, a Pause or a
   * Resume. A sound effect starts only if it became ready within its wait, counted from its trigger.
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
    this.#repeat = entry.loop;
    if (this.#bufferSource) this.#bufferSource.loop = entry.loop;
    if (this.#skipped) return;
    if (!this.#buffer) {
      this.#pending = { entry, serverNow };
      this.#carriedSeek = seek;
      void this.#ensureBuffer();
      return;
    }
    const synced = entry.synced;
    const playing = this.#bufferSource !== null;
    if (entry.pausedAt != null) {
      if (playing) {
        // A buffer source cannot pause, so it stops and resumes from the position it reached.
        this.#frozen = synced ? targetSecs : this.#positionAt();
        this.#bufferSource?.stop();
        this.#bufferSource = null;
        this.#anchor = null;
      } else if (synced) {
        // Every paused sync of a synced entry refreshes the frozen position from the authoritative
        // entry: the resume path starts the source at `#frozen`, so a Seek while paused would
        // otherwise resume at the pre-seek position.
        this.#frozen = targetSecs;
      }
      if (seek !== null) this.#frozen = seek;
      return;
    }
    if (!this.#started && this.#wait && (this.#wait.now() - entry.startedAt) / 1000 > this.#wait.waitSecs()) {
      this.#skipped = true;
      this.#finishNow();
      return;
    }
    if (!playing) {
      this.#startBufferedAt(seek ?? this.#frozen ?? (synced ? targetSecs : 0), 1);
      this.#frozen = null;
      this.#started = true;
      return;
    }
    if (this.#sourceEnded) {
      // Loop was cleared and ticked again after the source ended: the server still holds the
      // entry as a loop, so a new source starts again.
      if (entry.loop) this.#startBufferedAt(synced ? targetSecs : 0, 1);
      return;
    }
    if (seek !== null) {
      this.#startBufferedAt(seek, 1);
      return;
    }
    if (!synced) return;
    const position = this.#positionAt();
    const drift = targetSecs - position;
    if (Math.abs(drift) > SYNC_SEEK_THRESHOLD_SECS) {
      this.#startBufferedAt(targetSecs, 1);
    } else {
      const current = this.#anchor?.rate ?? 1;
      const rate = rateForDrift(drift, current);
      if (rate !== current) {
        if (this.#bufferSource) this.#bufferSource.playbackRate.value = rate;
        this.#anchor = { offset: position, ctxTime: this.#context.currentTime, rate };
      }
    }
  }

  /** The streaming arm of `sync`. A synced entry is held at the shared position; any other plays from
   * the beginning of its file and moves only on a Seek, a Pause or a Resume.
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
    if (!entry.synced && seek !== null) el.currentTime = seek;
    if (entry.pausedAt != null) {
      el.pause();
    } else if (this.#endReporter.holds(entry.synced ? targetSecs : el.currentTime, el.duration)) {
      return;
    }
    if (entry.synced) {
      syncElementPosition(el, targetSecs);
    } else if (el.playbackRate !== 1) {
      el.playbackRate = 1;
    }
    if (entry.pausedAt == null) this.#gate.play(el);
  }

  /** Let the streaming element, or the effect's buffer, play out after the entry left the state by
   * its own end, then dispose the player and call `done`. A paused element stays paused until
   * `hold` releases it. The player also ends after `RELEASE_GIVE_UP_SECS` more than the length
   * should the file never load.
   * @param done Called once the player has disposed itself.
   * @returns `true` when the player keeps itself and disposes itself later; `false` when the
   * caller must dispose it (nothing is left to play, or the length is unknown).
   * @example
   * ```
   * // exercised through `track-player.test.ts`'s natural-end cases
   * ```
   */
  finish(done: () => void): boolean {
    if (this.#disposed) return false;
    if (this.#effect) {
      if (this.#skipped || this.#sourceEnded) return false;
      this.#onDone = done;
      return true;
    }
    const el = this.#el;
    const length = this.#lengthSecs;
    if (!el || length === null || el.currentTime >= length - RELEASE_END_EPSILON_SECS) return false;
    const finish = (): void => {
      if (this.#disposed) return;
      clearInterval(poll);
      clearTimeout(giveUp);
      this.dispose();
      done();
    };
    el.onended = finish;
    const poll = setInterval(() => {
      if (el.currentTime >= length - RELEASE_END_EPSILON_SECS) finish();
    }, RELEASE_POLL_MS);
    const giveUp = setTimeout(finish, (length + RELEASE_GIVE_UP_SECS) * 1000);
    this.#onDone = done;
    if (this.#entry.pausedAt === null) this.#gate.play(el);
    return true;
  }

  /** Dispose the player and call the `finish` callback, when one is pending.
   * @example
   * ```
   * // private helper; exercised through the effect natural-end cases
   * ```
   */
  #finishNow(): void {
    const done = this.#onDone;
    if (!done) return;
    this.#onDone = null;
    this.dispose();
    done();
  }

  /** Hold or release a streaming player that is playing out (`finish` took it): the lane's current
   * entry was paused or resumed, and a track still to be heard follows it.
   * @param held `true` pauses the element, `false` lets it play on.
   * @example
   * ```
   * // exercised through `engine.test.ts`'s pause-while-behind case
   * ```
   */
  hold(held: boolean): void {
    const el = this.#el;
    if (!el || this.#onDone === null || this.#disposed) return;
    if (held) el.pause();
    else this.#gate.play(el);
  }

  /** Seconds of the track left to play, from the stored length and the element's position.
   * @returns The seconds left, or `null` when the length is unknown or this is no streaming player.
   * @example
   * ```
   * // exercised through `engine.test.ts`'s crossfade-while-behind case
   * ```
   */
  remainingSecs(): number | null {
    const el = this.#el;
    return el && this.#lengthSecs !== null ? Math.max(0, this.#lengthSecs - el.currentTime) : null;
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

  /** Whether the buffered loop is decoded and playing.
   * @returns `true` once a looping player has started its source.
   * @example
   * ```
   * // exercised through `engine.test.ts`'s loop-flag change case
   * ```
   */
  get ready(): boolean {
    return this.#bufferSource !== null;
  }

  /** Whether this player plays its entry as a buffered gapless loop.
   * @returns `true` for a looping player.
   * @example
   * ```
   * // exercised through `engine.test.ts`'s loop-flag change case
   * ```
   */
  get loops(): boolean {
    return this.#loop;
  }

  /** The source playlist id this entry plays from (drives replace-pairing in
   * `AudioEngine.applyState`'s crossfade).
   * @returns The playlist id, or `null` for a direct (playlist-less) entry.
   * @example
   * ```
   * // exercised through `engine.test.ts`'s crossfade-replace case
   * ```
   */
  get playlistId(): string | null {
    return this.#playlist;
  }

  /** Ramp this player's gain to its entry gain from 0 over `fadeMs` (the incoming half of a
   * crossfade — the server-assigned fresh entry on an advance).
   * @param fadeMs The crossfade duration, ms (the source playlist's own `fadeMs`).
   * @example
   * ```
   * // exercised through `engine.test.ts`'s crossfade-replace case
   * ```
   */
  fadeIn(fadeMs: number): void {
    const now = this.#context.currentTime;
    this.#gain.gain.value = 0;
    this.#gain.gain.setTargetAtTime(this.#targetGain, now, fadeMs / 3000);
    this.#fadeUntil = now + fadeMs / 1000;
  }

  /** Ramp this player's gain to 0 over `fadeMs`, then dispose (the outgoing half of a
   * crossfade — the superseded entry on an advance). The gain RAMP is immediate from the
   * caller's perspective; disposal lands on a timer so the fade is actually audible.
   * @param fadeMs The crossfade duration, ms (the source playlist's own `fadeMs`).
   * @example
   * ```
   * // exercised through `engine.test.ts`'s crossfade-replace case
   * ```
   */
  fadeOut(fadeMs: number): void {
    const now = this.#context.currentTime;
    this.#gain.gain.setTargetAtTime(0, now, fadeMs / 3000);
    this.#fadeUntil = now + fadeMs / 1000;
    setTimeout(() => this.dispose(), fadeMs);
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
      this.#el.onloadedmetadata = null;
    }
    this.#source?.disconnect();
    this.#bufferSource?.stop();
    this.#gain.disconnect();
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
