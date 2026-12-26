// The tour-activity seam. A stable handle owned by the shell and exposed on AppContext so a module
// that must stay quiet while a guided tour is up (the top bar's invite card) can read the state
// without importing the onboarding module. Onboarding's host component feeds it; with no onboarding
// module the bridge stays idle.

/** A tour that can be replayed. */
export interface ReplayableTour {
  /** The tour's id. */
  id: string;
  /** The i18n key of its name. */
  labelKey: string;
}

/** The tour engine as others drive it, bound by the onboarding module. */
export interface TourPlayer {
  /** The tours the person at this tab may replay.
   * @returns Them, in the order the Replay section lists them. */
  list(): ReplayableTour[];
  /** Replays the tour `id`: opens its panel when it names one, then starts it.
   * @param id - A listed tour's id.
   * @returns `false` when none of its steps is on screen. */
  replay(id: string): boolean;
}

/** What a module reads: whether a guided tour is pending, offered or running. */
export interface ToursApi {
  /** Whether a tour offer is showing, a tour is running, or the decision about offering one is
   * still open. Reactive: reading it inside `$derived` or `$effect` tracks changes.
   * @returns `true` while the tour engine owns the screen's attention. */
  busy(): boolean;
  /** Runs `cb` after every change of `busy()`.
   * @param cb - Called with no arguments after the value changed.
   * @returns A function that stops the notifications. */
  subscribe(cb: () => void): () => void;
  /** The tours that can be replayed.
   * @returns Them; empty with no onboarding module. */
  list(): ReplayableTour[];
  /** Replays the tour `id`.
   * @param id - A listed tour's id.
   * @returns `false` when none of its steps is on screen, or there is no onboarding module. */
  replay(id: string): boolean;
}

/** The feed side of {@link ToursApi}, used by the onboarding module. */
export interface ToursFeed extends ToursApi {
  /** Records the tour engine's current activity; notifies subscribers only when it changed.
   * @param busy - Whether an offer is showing, a tour is running or the offer decision is open. */
  report(busy: boolean): void;
  /** Makes `player` answer `list` and `replay`.
   * @param player - The tour engine's two calls.
   * @returns A function that removes it again. */
  bind(player: TourPlayer): () => void;
}

/** {@link ToursFeed} over reactive state: idle until the onboarding host reports. */
export class ToursBridge implements ToursFeed {
  /** The last reported activity. */
  #busy = $state(false);
  /** The bound tour engine, or `null` while none is. */
  #player: TourPlayer | null = null;
  /** Callbacks registered through `subscribe`. */
  #subscribers = new Set<() => void>();

  /** Reads the last reported activity.
   * @returns `true` while a tour offer or tour owns attention.
   * @example
   * ```ts
   * const idle = new ToursBridge().busy();
   * ```
   */
  busy(): boolean {
    return this.#busy;
  }

  /** Registers `cb` to run after each change of `busy()`.
   * @param cb - Called with no arguments after the value changed.
   * @returns A function that removes the callback.
   * @example
   * ```ts
   * const stop = new ToursBridge().subscribe(() => {});
   * stop();
   * ```
   */
  subscribe(cb: () => void): () => void {
    this.#subscribers.add(cb);
    return () => {
      this.#subscribers.delete(cb);
    };
  }

  /** Makes `player` answer `list` and `replay`.
   * @param player - The tour engine's two calls.
   * @returns A function that removes it, unless a later one took its place.
   * @example
   * ```ts
   * const unbind = new ToursBridge().bind({ list: () => [], replay: () => false });
   * unbind();
   * ```
   */
  bind(player: TourPlayer): () => void {
    this.#player = player;
    return () => {
      if (this.#player === player) this.#player = null;
    };
  }

  /** The tours that can be replayed.
   * @returns Them; empty while no tour engine is bound.
   * @example
   * ```ts
   * new ToursBridge().list(); // []
   * ```
   */
  list(): ReplayableTour[] {
    return this.#player?.list() ?? [];
  }

  /** Replays the tour `id` through the bound tour engine.
   * @param id - A listed tour's id.
   * @returns `false` when none of its steps is on screen, or no tour engine is bound.
   * @example
   * ```ts
   * new ToursBridge().replay("core:welcome"); // false
   * ```
   */
  replay(id: string): boolean {
    return this.#player?.replay(id) ?? false;
  }

  /** Stores the tour engine's activity and notifies subscribers when it differs from the last.
   * @param busy - Whether an offer is showing, a tour is running or the offer decision is open.
   * @example
   * ```ts
   * new ToursBridge().report(true);
   * ```
   */
  report(busy: boolean): void {
    if (this.#busy === busy) return;
    this.#busy = busy;
    for (const cb of [...this.#subscribers]) cb();
  }
}
