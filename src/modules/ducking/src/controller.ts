import type { Logger } from "@shadowcat/core";
import { KeySource, NULL_SINK, type DuckSink, type KeySourceBindings } from "./keySource";
import { OsMonitorSource } from "./osMonitor";
import type { DuckingPreferences } from "./duckingMirror";
import type { MicVadDenialReason } from "./micVad";

/** Reads and sets the audio engine's duck depth. */
export interface DuckDepthAccessor {
  /** Returns the current depth.
   * @returns The depth, `0..=1`. */
  get(): number;
  /** Sets the depth.
   * @param depth The new depth, `0..=1`. */
  set(depth: number): void;
}

/**
 * Owns the two sources that need no `AudioContext` (`KeySource`, `OsMonitorSource`) and
 * applies a `DuckingPreferences` snapshot to their running state. Constructed once in
 * `register(ctx)` and shared across every mount/unmount of the contributed settings section
 * — the sources must keep running while Settings is closed, since ducking is a background
 * effect, not a settings-panel-only feature. The mic source needs the engine's shared
 * `AudioContext`, so it is owned separately and wired only once `AudioApi.context()` exists.
 */
export class DuckSourcesController {
  /** The push-to-duck key source. */
  readonly key: KeySource;
  /** The OS audio-session monitor source. */
  readonly osMonitor: OsMonitorSource;
  /** Enables/disables the mic source for real. `null` until `DuckingRuntime` (the always-
   * mounted `shadowcat.surface:overlay` contribution) has wired it — that component, not
   * `register(ctx)`, is where `AppContext.audio` first becomes reachable, since `ModuleContext`
   * (the framework-neutral type `register(ctx)` receives) carries no `audio` member. Read by
   * `DuckingSettings.svelte`'s mic checkbox at click time, so a Settings mount that races
   * `DuckingRuntime`'s own mount sees whatever is currently set (still persists the preference
   * either way; see `DuckingSettings.svelte`'s `toggleMic`). */
  micToggle: ((enabled: boolean) => Promise<MicVadDenialReason | null>) | null = null;
  /** Forwards a live sensitivity change to the currently-enabled `MicVadSource` (owned by
   * `DuckingRuntime`, which wires this the same way it wires `micToggle` — `MicVadSource`
   * itself only applies a changed sensitivity on its NEXT `enable()` cycle, so a live slider
   * drag needs this seam to reach the running instance rather than waiting for a re-enable).
   * `null` until `DuckingRuntime` has wired it, same lifecycle as `micToggle`. */
  micSetSensitivity: ((sensitivity: number) => void) | null = null;
  /** Reads and sets the audio engine's duck depth. `null` until `DuckingRuntime` wires it on
   * mount from `ctx.audio.duck`; set back to `null` when the runtime is destroyed (same
   * lifecycle as `micToggle`). */
  depth: DuckDepthAccessor | null = null;
  /** Listeners told that the stored values changed outside the settings section's own controls. */
  readonly #valuesListeners = new Set<() => void>();

  /**
   * Constructs a controller owning the key and OS-monitor sources.
   * @param prefs The initial preferences snapshot (from `readDuckingMirror`).
   * @param logger Diagnostic sink, forwarded to `OsMonitorSource`.
   * @param keybindings The module's `ctx.keybindings`, where the push-to-duck binding registers.
   * @example
   * ```
   * declare const keybindings: KeySourceBindings;
   * const controller = new DuckSourcesController(({} as DuckingPreferences), { debug() {}, warn() {}, error() {} }, keybindings);
   * ```
   */
  constructor(prefs: DuckingPreferences, logger: Logger, keybindings: KeySourceBindings) {
    this.key = new KeySource(keybindings, NULL_SINK);
    this.osMonitor = new OsMonitorSource({ port: prefs.osPort, watch: prefs.watchList, logger });
    this.osMonitor.setThreshold(prefs.osThreshold);
    this.applyEnablement(prefs);
  }

  /**
   * Applies a preferences snapshot's threshold/watch-list/enablement fields to the
   * running sources. Called on every settings change, not just construction.
   * @param prefs The preferences snapshot to apply.
   * @example
   * ```
   * declare const keybindings: KeySourceBindings;
   * const controller = new DuckSourcesController(({} as DuckingPreferences), { debug() {}, warn() {}, error() {} }, keybindings);
   * controller.applyPreferences(({} as DuckingPreferences));
   * ```
   */
  applyPreferences(prefs: DuckingPreferences): void {
    this.osMonitor.setThreshold(prefs.osThreshold);
    this.osMonitor.setWatch(prefs.watchList);
    this.applyEnablement(prefs);
  }

  /**
   * Subscribes to value changes made by a settings transfer (write or reset).
   * @param listener Called after each change.
   * @returns The unsubscribe function.
   * @example
   * ```
   * declare const keybindings: KeySourceBindings;
   * const controller = new DuckSourcesController(({} as DuckingPreferences), { debug() {}, warn() {}, error() {} }, keybindings);
   * const off = controller.onValuesChanged(() => {});
   * off();
   * ```
   */
  onValuesChanged(listener: () => void): () => void {
    this.#valuesListeners.add(listener);
    return () => {
      this.#valuesListeners.delete(listener);
    };
  }

  /**
   * Tells every `onValuesChanged` listener that the stored values changed.
   * @example
   * ```
   * declare const keybindings: KeySourceBindings;
   * const controller = new DuckSourcesController(({} as DuckingPreferences), { debug() {}, warn() {}, error() {} }, keybindings);
   * controller.emitValuesChanged();
   * ```
   */
  emitValuesChanged(): void {
    for (const listener of [...this.#valuesListeners]) listener();
  }

  /**
   * Wires both sources' demand output to real `DuckSource` sinks. `DuckingRuntime` calls this
   * from `onMount`, since `ctx.audio.duck` is reachable only through the Svelte-side
   * `AppContext`, not `register(ctx)`'s framework-neutral `ModuleContext`.
   * @param keySink The sink for the key source's demand.
   * @param osSink The sink for the OS monitor source's demand.
   * @example
   * ```
   * declare const keybindings: KeySourceBindings;
   * const controller = new DuckSourcesController(({} as DuckingPreferences), { debug() {}, warn() {}, error() {} }, keybindings);
   * controller.wireToAudioDuck(NULL_SINK, NULL_SINK);
   * ```
   */
  wireToAudioDuck(keySink: DuckSink, osSink: DuckSink): void {
    this.key.setSink(keySink);
    this.osMonitor.setSink(osSink);
  }

  /**
   * Tears down both sources (called from the module's `unregister()`).
   * @example
   * ```
   * declare const keybindings: KeySourceBindings;
   * const controller = new DuckSourcesController(({} as DuckingPreferences), { debug() {}, warn() {}, error() {} }, keybindings);
   * controller.dispose();
   * ```
   */
  dispose(): void {
    this.key.stop();
    this.osMonitor.stop();
  }

  /**
   * Starts/stops each source per `masterEnabled` AND its own per-source flag.
   * @param prefs The preferences snapshot to derive enablement from.
   * @example
   * ```
   * // private method; not part of the public API — called from the constructor and applyPreferences
   * this.applyEnablement(({} as DuckingPreferences));
   * ```
   */
  private applyEnablement(prefs: DuckingPreferences): void {
    if (prefs.masterEnabled && prefs.keyEnabled) this.key.start();
    else this.key.stop();
    if (prefs.masterEnabled && prefs.osEnabled) this.osMonitor.start();
    else this.osMonitor.stop();
  }
}
