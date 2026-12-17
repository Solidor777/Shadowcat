import type { AudioContextLike, AudioNodeLike, GainNodeLike } from "./context";

/** A gain node of its own for the fades of one sound: a level from 0 (silent) to 1 (the sound's own
 * volume) that moves in a straight line and ends exactly at the set time. The sound's volume sits on
 * another node, so a volume change during a fade moves nothing here. The level is computed from the
 * context clock, because engines disagree on what `AudioParam.value` reads during a ramp. */
export class Fader {
  /** The node the sound's volume node feeds. */
  readonly node: GainNodeLike;
  /** The context whose clock times the fade. */
  #context: AudioContextLike;
  /** The level the running fade began at. */
  #from = 1;
  /** The level the fade ends at, and stays at afterwards. */
  #to = 1;
  /** The context time the fade began at, seconds. */
  #start = 0;
  /** The context time the fade ends at, seconds. */
  #end = 0;
  /** The rest of a held fade; `null` while none is held. */
  #held: {
    /** The level it ends at. */
    to: number;
    /** How long it still takes, seconds. */
    secs: number;
  } | null = null;

  /** Create the node at full level and connect it.
   * @param context The mixer graph's context.
   * @param dest The node the sound goes to.
   * @example
   * ```
   * // constructed by `TrackPlayer`; exercised through `fader.test.ts`
   * ```
   */
  constructor(context: AudioContextLike, dest: AudioNodeLike) {
    this.#context = context;
    this.node = context.createGain();
    this.node.connect(dest);
  }

  /** The level now.
   * @returns The level, 0 to 1. */
  get level(): number {
    const done = this.#end > this.#start ? (this.#context.currentTime - this.#start) / (this.#end - this.#start) : 1;
    return done >= 1 ? this.#to : this.#from + (this.#to - this.#from) * done;
  }

  /** What is left of the fade, seconds.
   * @returns The time, `0` when no fade runs. */
  get leftSecs(): number {
    return this.#held?.secs ?? Math.max(0, this.#end - this.#context.currentTime);
  }

  /** Fade from `from` to `to`, replacing a running fade.
   * @param to The level to end at.
   * @param secs How long the fade takes, seconds; `0` sets the level at once.
   * @param from The level to begin at; the level now when absent.
   * @example
   * ```
   * // exercised through `fader.test.ts`
   * ```
   */
  fade(to: number, secs: number, from: number = this.level): void {
    const now = this.#context.currentTime;
    this.#from = from;
    this.#to = to;
    this.#start = now;
    this.#end = now + secs;
    this.#held = null;
    const { gain } = this.node;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(secs > 0 ? from : to, now);
    if (secs > 0) gain.linearRampToValueAtTime(to, this.#end);
  }

  /** Stop the fade where it is, for a pause.
   * @example
   * ```
   * // exercised through `fader.test.ts`
   * ```
   */
  hold(): void {
    if (this.#held) return;
    const rest = { to: this.#to, secs: this.leftSecs };
    this.fade(this.level, 0);
    this.#held = rest;
  }

  /** Run the rest of a held fade.
   * @example
   * ```
   * // exercised through `fader.test.ts`
   * ```
   */
  release(): void {
    if (this.#held) this.fade(this.#held.to, this.#held.secs);
  }

  /** Take over the fade of another sound where it is.
   * @param other The fader to continue.
   * @example
   * ```
   * // exercised through `engine-fade.test.ts`'s loop case
   * ```
   */
  follow(other: Fader): void {
    this.fade(other.#held?.to ?? other.#to, other.leftSecs, other.level);
    if (other.#held) this.hold();
  }
}
