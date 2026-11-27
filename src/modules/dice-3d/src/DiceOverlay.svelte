<script lang="ts">
  import { getAppContext } from "@shadowcat/ui-kit";
  import { DiceEngine, type DieThrowSpec } from "./DiceEngine";
  import { shapeFor, realFaceCountOf } from "./shapes";
  import { readDice3DSettings } from "./settings";
  import {
    createTriggerState, seedFromSnapshot, scanForPlays,
    createRollQueue, enqueueRoll, dequeueRoll, toQueuedRoll,
    type RollQueue, type RollPlay, type QueuedRoll,
  } from "./trigger";
  import { dice3dEnabled, reducedMotionPreferred, antialiasPreferred } from "./performanceSeam";
  import { playThrowSound } from "./audioSeam";
  import { DICE_SETTINGS_DOC_TYPE, consoleLogger, type DieRecord, type DiceSettingsEngine } from "@shadowcat/core";

  /** How long an idle (no roll tumbling, no roll queued) engine stays alive before
   * `dispose()` releases its WebGL context: disposed after 60 s idle,
   * re-created on the next roll. */
  const IDLE_DISPOSE_MS = 60_000;

  const ctx = getAppContext();
  const log = consoleLogger();
  let host: HTMLDivElement;
  let canvas: HTMLCanvasElement;
  let engine: DiceEngine | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let queue: RollQueue = createRollQueue();
  let settledState = $state<"idle" | "tumbling" | "settled">("idle");
  let lastSettledValues = $state("");
  /** Bumped by every dismissal and failure; a roll started under an older value is
   * abandoned, so a late-resolving throw cannot re-show the dismiss layer. */
  let generation = 0;
  /** Set once 3D rendering failed (no WebGL context, a failed init or throw): later rolls
   * skip the overlay for the rest of the session, as when 3D dice are off. */
  let renderFailed = false;

  /** This device's resolved die-body and label colors (a named interface rather than an
   * inline object-literal type so both properties can be documented). */
  interface DeviceColors {
    /** The die-body color, a css color string. */
    color: string;
    /** The face-label glyph color, a css color string. */
    labelColor: string;
  }

  /** The face-shape subset `faceLabel` reads (mirrors one `WireDieKind.Faces.faces`
   * entry). */
  interface FaceLabelSource {
    /** Optional numeric reference value for the face. */
    value?: number | null;
    /** Symbol labels printed on this face. */
    symbols: string[];
  }

  /** Resolves a CSS custom property NAME (a design token — e.g. `--accent`, `--text-primary`)
   * to a css color string, by reading the computed `color` off a throwaway probe span — the
   * `Stage.svelte` `readColor` precedent, returning a string here (three's `CanvasTexture`
   * material takes a css color directly) rather than that helper's packed 0xRRGGBB number.
   * @param token The CSS custom property name to resolve.
   * @param fallback The css color returned when resolution fails (no `getComputedStyle`, or
   * `host` not yet mounted).
   * @returns The resolved css color, or `fallback`.
   * @example
   * ```
   * // private helper; not part of the public API — invoked from `resolveDeviceColors`
   * readCssColor("--accent", "#2d6ee8");
   * ```
   */
  function readCssColor(token: string, fallback: string): string {
    if (typeof getComputedStyle !== "function" || !host) return fallback;
    const probe = document.createElement("span");
    probe.style.color = `var(${token})`;
    probe.style.display = "none";
    host.appendChild(probe);
    const rgb = getComputedStyle(probe).color;
    host.removeChild(probe);
    return rgb || fallback;
  }

  /** Resolves this device's die-body and label colors: a per-device override
   * (`readDice3DSettings`) when set, else the active theme's accent/primary-text tokens.
   * @returns The resolved body and label colors.
   * @example
   * ```
   * // private helper; not part of the public API — invoked from `ensureEngine`
   * resolveDeviceColors();
   * ```
   */
  function resolveDeviceColors(): DeviceColors {
    const device = readDice3DSettings();
    return {
      color: device.color || readCssColor("--accent", "#2d6ee8"),
      labelColor: device.labelColor || readCssColor("--text-primary", "#ffffff"),
    };
  }

  /** Lazily constructs (or reuses) the engine, cancelling any pending idle-disposal timer.
   * @returns The live engine, initialized and ready to throw.
   * @example
   * ```
   * // private helper; not part of the public API — invoked from `playQueued`
   * await ensureEngine();
   * ```
   */
  async function ensureEngine(): Promise<DiceEngine> {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (!engine) {
      engine = new DiceEngine(canvas, { antialias: antialiasPreferred(ctx), ...resolveDeviceColors() });
      await engine.init();
    }
    return engine;
  }

  /** Schedules disposal after `IDLE_DISPOSE_MS` with nothing tumbling or queued.
   * @example
   * ```
   * // private helper; not part of the public API — invoked when the last roll dismisses
   * scheduleIdleDisposal();
   * ```
   */
  function scheduleIdleDisposal(): void {
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (queue.active.length === 0 && queue.pending.length === 0) {
        engine?.dispose();
        engine = null;
      }
    }, IDLE_DISPOSE_MS);
  }

  /** The label a `Faces` face renders: its symbols, else its numeric value.
   * @param f The face to label.
   * @returns The label string (comma-joined symbols, the numeric value, or `""`).
   * @example
   * ```
   * // private helper; not part of the public API — invoked from `throwSpecsFor`
   * faceLabel({ value: 3, symbols: [] }); // "3"
   * ```
   */
  function faceLabel(f: FaceLabelSource): string {
    return f.symbols.length > 0 ? f.symbols.join(",") : String(f.value ?? "");
  }

  /** Derives each die's physical-shape throw spec and up-face target from its `DieRecord`.
   * The remap target is derived from the record's FINAL `value` — never `natural`, which a
   * reroll/explode leaves at the pre-reroll draw.
   * @param records The roll's per-die records (records without a `kind` — a roll stored
   * before the face space became an every-recipient fact — are skipped, fail closed).
   * @returns One throw spec per renderable record.
   * @example
   * ```
   * // private helper; not part of the public API — invoked from `playQueued`
   * throwSpecsFor([]);
   * ```
   */
  function throwSpecsFor(records: DieRecord[]): DieThrowSpec[] {
    return records
      .filter((r) => r.kind != null)
      .map((r) => {
        const kind = r.kind!;
        const shape = shapeFor(realFaceCountOf(kind));
        const allLabels =
          "Numeric" in kind
            ? Array.from({ length: shape.realFaceCount }, (_, i) => String(kind.Numeric.min + i))
            : kind.Faces.faces.map(faceLabel);
        let valueIndex: number;
        if ("Numeric" in kind) {
          valueIndex = r.value - kind.Numeric.min;
        } else {
          const byValue = kind.Faces.faces.findIndex((f) => f.value === r.value);
          valueIndex = byValue >= 0 ? byValue : kind.Faces.faces.findIndex((f) => faceLabel(f) === r.symbols.join(","));
        }
        valueIndex = Math.max(0, Math.min(shape.realFaceCount - 1, valueIndex));
        if (shape.sameLabel) {
          // Value chip: every physical face shows the final value; target face 0 is arbitrary.
          return { kind, labels: Array.from({ length: shape.physicalFaceCount }, () => allLabels[valueIndex] ?? String(r.value)), targetIndex: 0 };
        }
        return { kind, labels: allLabels, targetIndex: valueIndex };
      });
  }

  /** How many of a queued roll's dice actually render (the rest are the "+N" badge on
   * the chat card path).
   * @param q The queued roll.
   * @returns The renderable die count (`records.length - overflow`).
   * @example
   * ```
   * // private helper; not part of the public API — invoked from `playQueued`
   * declare const q: QueuedRoll;
   * specsCap(q);
   * ```
   */
  function specsCap(q: QueuedRoll): number {
    return q.outcome.records.length - q.overflow;
  }

  /** Plays one queued roll: throws its dice, waits for settle, records the settled values,
   * fades, then dequeues (promoting the next pending roll, if any).
   * @param q The queued roll to play.
   * @example
   * ```
   * // private helper; not part of the public API — invoked from `handlePlay` and the
   * // dequeue-promotion path
   * declare const q: QueuedRoll;
   * await playQueued(q);
   * ```
   */
  async function playQueued(q: QueuedRoll): Promise<void> {
    const startedIn = generation;
    settledState = "tumbling";
    const specs = throwSpecsFor(q.outcome.records.slice(0, specsCap(q)));
    if (reducedMotionPreferred(ctx)) {
      // Dice appear already settled (one frame) and fade — no tumble animation.
      settledState = "settled";
      lastSettledValues = q.outcome.records.map((r) => r.value).join(",");
    } else {
      try {
        const e = await ensureEngine();
        // A dismissal while the engine loaded: spawn nothing.
        if (startedIn !== generation) {
          releaseIfIdle();
          return;
        }
        await e.throwDice(specs, q.rollId);
      } catch (error) {
        abandonRendering(error);
        return;
      }
      if (startedIn !== generation) {
        releaseIfIdle();
        return;
      }
      settledState = "settled";
      lastSettledValues = q.outcome.records.map((r) => r.value).join(",");
    }
    setTimeout(() => {
      if (startedIn !== generation) return;
      const result = dequeueRoll(queue, q.rollId);
      queue = result.queue;
      if (result.promoted) void playQueued(result.promoted);
      if (queue.active.length === 0) {
        engine?.clearDice();
        settledState = "idle";
        scheduleIdleDisposal();
      }
    }, reducedMotionPreferred(ctx) ? 0 : 2500);
  }

  /** Clears the stage and schedules engine disposal when no roll is active; a roll still
   * tumbling keeps its dice.
   * @example
   * ```
   * // private helper; not part of the public API — invoked when a dismissed roll ends
   * releaseIfIdle();
   * ```
   */
  function releaseIfIdle(): void {
    if (queue.active.length > 0) return;
    engine?.clearDice();
    scheduleIdleDisposal();
  }

  /** Gives up on 3D rendering for the session: drops every queued roll and the engine,
   * hides the dismiss layer, and makes `handlePlay` skip later rolls. The chat card stays
   * the source of truth for the roll.
   * @param error What the engine or throw rejected with; logged at debug level only.
   * @example
   * ```
   * // private helper; not part of the public API — invoked when the engine fails
   * abandonRendering(new Error("no webgl"));
   * ```
   */
  function abandonRendering(error: unknown): void {
    log.debug("dice-3d: 3D rendering failed; the overlay is skipped for this session", error);
    renderFailed = true;
    generation += 1;
    queue = createRollQueue();
    settledState = "idle";
    engine?.dispose();
    engine = null;
  }

  /** Reads the world's `dice-settings.sound` asset id, or `null` if the singleton doc is
   * absent or carries none — the same fail-closed-to-silent read the server's own
   * `DiceSettingsEngine::default()` implies.
   * @returns The sound asset id, or `null` for silent.
   * @example
   * ```
   * // private helper; not part of the public API — invoked from `handlePlay`
   * diceThrowSound();
   * ```
   */
  function diceThrowSound(): string | null {
    const doc = ctx.documents.query(DICE_SETTINGS_DOC_TYPE)[0];
    const engine = doc?.engine as DiceSettingsEngine | undefined;
    return engine?.sound ?? null;
  }

  /** Handles one newly-triggered play: enqueues it (immediate play, or queued behind the
   * concurrency cap) and plays the sound cue at throw time.
   * @param play The play to handle.
   * @example
   * ```
   * // private helper; not part of the public API — invoked from the store scan and the
   * // `ctx.dice3d` bridge attach below
   * declare const play: RollPlay;
   * handlePlay(play);
   * ```
   */
  function handlePlay(play: RollPlay): void {
    if (renderFailed || !dice3dEnabled(ctx)) return; // seen-bookkeeping already ran in scanForPlays
    const queued = toQueuedRoll(play);
    const before = queue.active.length;
    queue = enqueueRoll(queue, queued);
    playThrowSound(ctx, diceThrowSound());
    if (queue.active.length > before) void playQueued(queued);
  }

  $effect(() => {
    const state = createTriggerState();
    seedFromSnapshot(state, ctx.documents);
    const scan = (): void => {
      for (const play of scanForPlays(state, ctx.documents)) handlePlay(play);
    };
    const unsubscribeStore = ctx.documents.subscribe(scan);
    const detach = ctx.dice3d.attach({
      roll: (outcome, rollId) => handlePlay({ rollId, recalcCount: 0, outcome }),
      clear: () => {
        generation += 1;
        queue = createRollQueue();
        settledState = "idle";
        engine?.clearDice();
        scheduleIdleDisposal();
      },
    });
    const observer = new ResizeObserver(() => {
      engine?.resize(host.clientWidth, host.clientHeight);
    });
    observer.observe(host);
    return () => {
      unsubscribeStore();
      detach();
      observer.disconnect();
      if (idleTimer !== null) clearTimeout(idleTimer);
      engine?.dispose();
      engine = null;
    };
  });

  /** Whether the most recent pointerdown landed on the dismiss layer. */
  let pressedOnLayer = false;

  /** A click on the overlay while dice are visible dismisses them. The synthesized click of a
   * pointer that went down off the layer (a tap that began before the dice appeared) is ignored:
   * it belongs to the stage. A keyboard activation (`detail` 0) has no pointer and always dismisses.
   * @param e The click event on the dismiss layer.
   * @example
   * ```
   * // private helper; not part of the public API — bound to the dismiss layer's `onclick`
   * declare const e: MouseEvent;
   * dismiss(e);
   * ```
   */
  function dismiss(e: MouseEvent): void {
    if (e.detail > 0 && !pressedOnLayer) return;
    ctx.dice3d.clear();
  }

  /** Ids of the pointers that went down anywhere but on the dismiss layer and are still down. */
  const earlyPointerIds = new Set<number>();
  /** Size of `earlyPointerIds`, reactive so the dismiss layer can react to it. */
  let earlyPointerCount = $state(0);

  /** Records every pointer that goes down off the dismiss layer: its gesture belongs to whatever
   * is underneath, so a layer that appears (or is already showing) mid-gesture must not take its
   * events. A pointer that goes down on the layer starts a new gesture there and is not recorded,
   * so it dismisses. A pointer that goes down while the layer is already pass-through lands on the
   * stage and is recorded, which keeps the layer pass-through until that pointer is up too.
   * @param e The window-level pointerdown event.
   * @example
   * ```
   * // private helper; not part of the public API — registered on window by the effect below
   * declare const e: PointerEvent;
   * trackPointerDown(e);
   * ```
   */
  function trackPointerDown(e: PointerEvent): void {
    pressedOnLayer = e.target instanceof Element && e.target.closest(".dice3d-dismiss") !== null;
    if (pressedOnLayer) return;
    earlyPointerIds.add(e.pointerId);
    earlyPointerCount = earlyPointerIds.size;
  }

  /** Forgets every recorded pointer: a release the window never sees (focus lost mid-press) must
   * not leave the layer pass-through.
   * @example
   * ```
   * // private helper; not part of the public API — registered on window blur by the effect below
   * forgetAllPointers();
   * ```
   */
  function forgetAllPointers(): void {
    earlyPointerIds.clear();
    earlyPointerCount = 0;
  }

  /** Forgets a pointer once its gesture ends (release or cancel).
   * @param e The window-level pointerup or pointercancel event.
   * @example
   * ```
   * // private helper; not part of the public API — registered on window by the effect below
   * declare const e: PointerEvent;
   * trackPointerEnd(e);
   * ```
   */
  function trackPointerEnd(e: PointerEvent): void {
    earlyPointerIds.delete(e.pointerId);
    earlyPointerCount = earlyPointerIds.size;
  }

  // Capture phase so the record happens before any stage handler can stop propagation.
  $effect(() => {
    window.addEventListener("pointerdown", trackPointerDown, true);
    window.addEventListener("pointerup", trackPointerEnd, true);
    window.addEventListener("pointercancel", trackPointerEnd, true);
    window.addEventListener("blur", forgetAllPointers);
        return () => {
      window.removeEventListener("pointerdown", trackPointerDown, true);
      window.removeEventListener("pointerup", trackPointerEnd, true);
      window.removeEventListener("pointercancel", trackPointerEnd, true);
      window.removeEventListener("blur", forgetAllPointers);
    };
  });
</script>

<div
  bind:this={host}
  class="dice3d-overlay"
  data-dice3d-state={settledState}
  data-dice3d-values={lastSettledValues}
>
  <canvas bind:this={canvas}></canvas>
  {#if settledState !== "idle"}
    <button
      type="button"
      class="dice3d-dismiss"
      class:dice3d-dismiss-passthrough={earlyPointerCount > 0}
      aria-label={ctx.t("dice3d.dismiss")}
      onclick={dismiss}
    ></button>
  {/if}
</div>

<style lang="scss">
  .dice3d-overlay {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }
  canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    display: block;
  }
  .dice3d-dismiss {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: auto;
    background: transparent;
    border: none;
    cursor: pointer;
  }
  // While a gesture that began before the layer appeared is still down, the layer lets every
  // event through to the stage; only a gesture that starts on the layer dismisses.
  .dice3d-dismiss-passthrough {
    pointer-events: none;
  }
</style>
