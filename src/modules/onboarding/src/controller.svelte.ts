import type { TourMeta } from "@shadowcat/core";
import { offerableTours, type AnchorResolver, type TourViewer } from "./eligibility";
import type { TourProgress } from "./progress";

/** What the controller needs from the module: persisted done-state and the server switch. Both
 * exist as soon as the module registers. */
export interface TourControllerDeps {
  /** The viewer's done-state. */
  progress: TourProgress;
  /** Whether the server allows tours (`onboarding_enabled`); resolves `true` when it cannot say. */
  serverEnabled: () => Promise<boolean>;
}

/** What the controller reads from the running app. The contribution registry and the viewer are
 * reachable only through `AppContext`, which exists once the UI mounts, so the host component
 * supplies these through `TourController.attach`. */
export interface TourEnvironment {
  /** Every contributed tour, in registration order. */
  tours: () => readonly TourMeta[];
  /** The current viewer; read on every decision, so a role or world change is honoured. */
  viewer: () => TourViewer;
  /** Looks a step's anchor id up in the document. */
  resolve: AnchorResolver;
  /** Brings whatever holds a step's anchor on screen (a background panel tab, a covered window)
   * before the anchor is looked up; does nothing when no panel holds it. Called only for a tour
   * the user starts or steps through, never for an automatic offer. */
  reveal: (target: string) => void;
}

/** A tour in progress. */
export interface ActiveTour {
  /** The running tour. */
  tour: TourMeta;
  /** Index into `tour.steps` of the step on screen. */
  stepIndex: number;
  /** Indexes of the steps whose target was mounted at the last move, in step order; the step
   * counter ("2 of 4") counts these, not the declared steps. */
  shown: number[];
}

/** Decides which tour to offer, runs the tour the user starts, and records how it ended.
 *
 * At most one offer is made per controller (one per session), and a tour is offered once per
 * version: "Not now" records the offered tour as done, and "Turn off tours" switches offers off
 * and records every registered tour as done. The offer's own text says where tours live, so "Not now"
 * and "Turn off tours" show nothing more; the instructions for starting a tour later (`howTo`) show
 * when a started tour ends, or in place of the offer when "Take the tour" finds nothing to show. After the user
 * answers, further tours wait for a later session or the replay list. That paces topic tours instead of chaining
 * a new offer behind every finished one. State is reactive; the offer and the running tour are
 * what the overlay components render. Until `attach` supplies the environment, nothing is
 * offered and `start` refuses. */
export class TourController {
  /** The tour currently offered through the toast, or `null`. */
  offer = $state<TourMeta | null>(null);
  /** The tour currently running, or `null`. */
  active = $state<ActiveTour | null>(null);
  /** Whether the instructions for reaching tours later are on screen. */
  howTo = $state(false);
  /** Whether the first decision about offering a tour is still open: from `attach` until `evaluate`
   * either offers a tour or finds nothing to offer. Keeps `busy` true across the async server
   * switch read, so a prompt that waits on `busy` never shows ahead of the offer. */
  #deciding = $state(false);
  /** Whether this session already made its one offer. */
  #offered = false;
  /** Whether the instructions are owed once the tour the user started ends. */
  #howToAfterTour = false;
  /** The running app's registry, viewer, anchor lookup and reveal; `null` until the host attaches. */
  #env: TourEnvironment | null = null;

  /** Builds a controller over the module's persisted state and server switch.
   * @param deps Done-state and the server switch.
   * @example
   * ```ts
   * import { TourProgress } from "./progress";
   *
   * const progress = new TourProgress({ getUser: () => ({}), setUser: async () => {} }, () => {});
   * const controller = new TourController({ progress, serverEnabled: async () => true });
   * ```
   */
  constructor(private readonly deps: TourControllerDeps) {}

  /** Connects the controller to the running app.
   * @param env The registry, viewer and anchor lookup.
   * @returns A function that disconnects it again; the controller then stops offering.
   * @example
   * ```ts
   * import { TourProgress } from "./progress";
   *
   * const progress = new TourProgress({ getUser: () => ({}), setUser: async () => {} }, () => {});
   * const controller = new TourController({ progress, serverEnabled: async () => true });
   * const detach = controller.attach({
   *   tours: () => [],
   *   viewer: () => ({ world: "w1", role: "gm", serverRole: "user" }),
   *   resolve: () => null,
   *   reveal: () => {},
   * });
   * detach();
   * ```
   */
  attach(env: TourEnvironment): () => void {
    this.#env = env;
    this.#deciding = !this.#offered;
    return () => {
      if (this.#env === env) {
        this.#env = null;
        this.#deciding = false;
      }
    };
  }

  /** Whether the tour engine owns the screen's attention: an offer is showing, a tour is running,
   * the instructions for reaching tours later are on screen, or the decision about offering one is
   * still open. Reactive. The first-run cards (offer, instructions, then the top bar's invite card)
   * show one at a time because the invite card waits for this to turn `false`.
   * @returns `true` until the offer is answered, any started tour has ended and the instructions
   * are closed.
   * @example
   * ```ts
   * import { TourProgress } from "./progress";
   *
   * const progress = new TourProgress({ getUser: () => ({}), setUser: async () => {} }, () => {});
   * const controller = new TourController({ progress, serverEnabled: async () => true });
   * const busy = controller.busy();
   * ```
   */
  busy(): boolean {
    return this.offer !== null || this.active !== null || this.howTo || this.#deciding;
  }

  /** Offers the first eligible tour, unless this session already offered one, a tour is running,
   * the user switched tours off, or the server disallows them. Safe to call repeatedly.
   * @returns Resolves once the decision is made.
   * @example
   * ```ts
   * import { TourProgress } from "./progress";
   *
   * const progress = new TourProgress({ getUser: () => ({}), setUser: async () => {} }, () => {});
   * const controller = new TourController({ progress, serverEnabled: async () => true });
   * await controller.evaluate();
   * ```
   */
  async evaluate(): Promise<void> {
    if (this.#env === null) return;
    if (this.#offered || this.active !== null || this.deps.progress.isDisabled()) {
      this.#deciding = false;
      return;
    }
    if (!(await this.deps.serverEnabled())) {
      this.#deciding = false;
      return;
    }
    const env = this.#env;
    this.#deciding = false;
    if (env === null || this.#offered || this.active !== null) return;
    const [first] = offerableTours(env.tours(), env.viewer(), this.deps.progress, env.resolve);
    if (first === undefined) return;
    this.#offered = true;
    this.offer = first;
  }

  /** The indexes of `tour`'s steps that can be shown, bringing each off-screen step's anchor on
   * screen first so a step in a hidden panel tab counts.
   * @param tour The tour to resolve.
   * @param env The attached environment.
   * @returns Indexes into `tour.steps`, in step order.
   * @example
   * ```
   * // private method; not part of the public API — invoked from start, next and back
   * // const shown = this.#reveal(tour, env);
   * ```
   */
  #reveal(tour: TourMeta, env: TourEnvironment): number[] {
    const shown: number[] = [];
    tour.steps.forEach((step, index) => {
      if (env.resolve(step.target) === null) env.reveal(step.target);
      if (env.resolve(step.target) !== null) shown.push(index);
    });
    return shown;
  }

  /** Brings the anchor of step `index` back on screen: revealing a later step's panel may have
   * hidden it again.
   * @param tour The running tour.
   * @param index The step about to be shown.
   * @param env The attached environment.
   * @example
   * ```
   * // private method; not part of the public API — invoked from start, next and back
   * // this.#revealStep(tour, 0, env);
   * ```
   */
  #revealStep(tour: TourMeta, index: number, env: TourEnvironment): void {
    env.reveal(tour.steps[index].target);
  }

  /** Starts `tour` at its first step that can be shown, closing any offer.
   * @param tour The tour to run.
   * @returns `false` when the controller is not attached or no step of the tour can be shown, in
   * which case nothing starts.
   * @example
   * ```ts
   * import { TourProgress } from "./progress";
   *
   * const progress = new TourProgress({ getUser: () => ({}), setUser: async () => {} }, () => {});
   * const controller = new TourController({ progress, serverEnabled: async () => true });
   * controller.start({
   *   id: "example.tour",
   *   labelKey: "example.tour.name",
   *   version: 1,
   *   audience: "any",
   *   scope: "global",
   *   trigger: "manual",
   *   steps: [{ target: "example.panel", titleKey: "t", bodyKey: "b", placement: { screen: "centre" } }],
   * });
   * ```
   */
  start(tour: TourMeta): boolean {
    if (this.#env === null) return false;
    const shown = this.#reveal(tour, this.#env);
    const [stepIndex] = shown;
    if (stepIndex === undefined) return false;
    this.#revealStep(tour, stepIndex, this.#env);
    this.#deciding = false;
    this.offer = null;
    this.active = { tour, stepIndex, shown };
    return true;
  }

  /** Starts the offered tour.
   * @example
   * ```ts
   * // wired to the offer's Start button
   * ```
   */
  startOffer(): void {
    if (this.offer === null) return;
    if (this.start(this.offer)) this.#howToAfterTour = true;
    else {
      // Only one first-run card shows at a time: the instructions replace the offer.
      this.offer = null;
      this.howTo = true;
    }
  }

  /** Closes the instructions for reaching tours later.
   * @example
   * ```ts
   * // wired to the instructions' Got it button
   * ```
   */
  acknowledgeHowTo(): void {
    this.howTo = false;
  }

  /** Closes the offer and records the offered tour's current version as done, so "Not now" spends
   * the tour's one offer: it is not offered again until its version is bumped, and the replay list
   * still runs it on request. No second card follows: the offer's text already named the replay list.
   * @example
   * ```ts
   * // wired to the offer's Not now button
   * ```
   */
  dismissOffer(): void {
    const offered = this.offer;
    if (offered !== null && this.#env !== null) this.deps.progress.markDone(offered, this.#env.viewer().world);
    this.#deciding = false;
    this.offer = null;
  }

  /** Switches automatic offers off for this account, records every registered tour as done, and
   * closes the offer. The replay list still runs any tour.
   * @example
   * ```ts
   * // wired to the offer's Turn off tours button; no second card follows
   * ```
   */
  disableForever(): void {
    this.deps.progress.setDisabled();
    if (this.#env !== null) {
      const world = this.#env.viewer().world;
      for (const tour of this.#env.tours()) this.deps.progress.markDone(tour, world);
    }
    this.#deciding = false;
    this.offer = null;
  }

  /** Moves to the next step whose target is mounted now, or ends the tour after the last one.
   * @example
   * ```ts
   * // wired to the step card's Next button
   * ```
   */
  next(): void {
    const current = this.active;
    if (current === null || this.#env === null) return;
    const shown = this.#reveal(current.tour, this.#env);
    const stepIndex = shown.find((index) => index > current.stepIndex);
    if (stepIndex === undefined) {
      this.end();
      return;
    }
    this.#revealStep(current.tour, stepIndex, this.#env);
    this.active = { tour: current.tour, stepIndex, shown };
  }

  /** Moves to the previous step whose target is mounted now; stays put on the first.
   * @example
   * ```ts
   * // wired to the step card's Back button
   * ```
   */
  back(): void {
    const current = this.active;
    if (current === null || this.#env === null) return;
    const shown = this.#reveal(current.tour, this.#env);
    const stepIndex = shown.filter((index) => index < current.stepIndex).pop();
    if (stepIndex === undefined) return;
    this.#revealStep(current.tour, stepIndex, this.#env);
    this.active = { tour: current.tour, stepIndex, shown };
  }

  /** Ends the running tour, finished or skipped, and records its current version as done so it
   * is not offered again until the version is bumped.
   * @example
   * ```ts
   * // wired to the step card's Skip and Done buttons and to Escape
   * ```
   */
  end(): void {
    const current = this.active;
    if (current === null || this.#env === null) return;
    this.deps.progress.markDone(current.tour, this.#env.viewer().world);
    this.active = null;
    if (this.#howToAfterTour) {
      this.#howToAfterTour = false;
      this.howTo = true;
    }
  }
}
