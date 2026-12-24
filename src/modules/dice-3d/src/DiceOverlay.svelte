<script lang="ts">
  import { getAppContext } from "@shadowcat/ui-kit";
  import { DiceEngine, dicePixelRatio, type DiceMaterial, type DieThrowSpec } from "./DiceEngine";
  import { shapeFor, realFaceCountOf } from "./shapes";
  import { readDice3DSettings } from "./settings";
  import {
    createTriggerState, seedFromSnapshot, scanForPlays,
    createRollQueue, enqueueRoll, dequeueRoll, toQueuedRoll,
    type RollQueue, type RollPlay, type QueuedRoll,
  } from "./trigger";
  import { dice3dEnabled, reducedMotionPreferred, antialiasPreferred, renderScalePreferred } from "./performanceSeam";
  import { playThrowSound } from "./audioSeam";
  import { cssColorToHex } from "./cssColor";
  import { readableNumberColor } from "./dieColors";
  import { bannerFor, bannerHeightPx, BANNER_MARGIN_PX, type BannerData } from "./banner";
  import ResultBanner from "./ResultBanner.svelte";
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
  /** The banner of the roll that came to rest last, or `null` while nothing rests. */
  let banner = $state<BannerData | null>(null);
  /** Distance of the banner from the stage's top edge, in CSS pixels. */
  let bannerTop = $state(0);
  /** Whether the banner may animate in. */
  let bannerAnimate = $state(false);
  /** Height each roll on the table asks the top of the view to keep for its banner, margin included, by roll id.
   * Any of the banners may show while the others' dice are at rest, so the dice rest below the tallest. */
  const bannerReserves = new Map<string, number>();
  /** The tallest height in {@link bannerReserves}; 0 when no roll is on the table. */
  let bannerReserve = 0;
  /** Bumped by every dismissal and failure; a roll started under an older value is
   * abandoned, so a late-resolving throw cannot re-show the dismiss layer. */
  let generation = 0;
  /** Set once 3D rendering failed (no WebGL context, a failed init or throw): later rolls
   * skip the overlay for the rest of the session, as when 3D dice are off. */
  let renderFailed = false;

  /** This device's resolved die look: body and label colors and material (a named interface
   * rather than an inline object-literal type so every property can be documented). */
  interface DeviceColors {
    /** The die-body color, a css color string. */
    color: string;
    /** The face-label glyph color, a css color string. */
    labelColor: string;
    /** The surface material preset. */
    material: DiceMaterial;
  }

  /** The face-shape subset `faceLabel` reads (mirrors one `WireDieKind.Faces.faces`
   * entry). */
  interface FaceLabelSource {
    /** Optional numeric reference value for the face. */
    value?: number | null;
    /** Symbol labels printed on this face. */
    symbols: string[];
  }

  /** Resolves this device's die look: a per-device body color (`readDice3DSettings`) when set, else the
   * active theme's accent, and a per-device number color when set, else the one that reads best on that body
   * ({@link readableNumberColor}), plus the device's material.
   * @returns The resolved body color, label color and material.
   * @example
   * ```
   * // private helper; not part of the public API — invoked from `ensureEngine`
   * resolveDeviceColors();
   * ```
   */
  function resolveDeviceColors(): DeviceColors {
    const device = readDice3DSettings();
    const color = device.color || cssColorToHex("var(--accent)", "#2d6ee8");
    return { color, labelColor: device.labelColor || readableNumberColor(color), material: device.material };
  }

  /** Records (or, with `null`, drops) one roll's banner height and recomputes {@link bannerReserve}.
   * @param rollId The roll the height belongs to.
   * @param height The banner's height with its margin, or `null` once the roll has left the table.
   * @example
   * ```
   * // private helper; not part of the public API — invoked when a roll starts and when it ends
   * reserveBanner("r1", 62);
   * ```
   */
  function reserveBanner(rollId: string, height: number | null): void {
    if (height === null) bannerReserves.delete(rollId);
    else bannerReserves.set(rollId, height);
    bannerReserve = Math.max(0, ...bannerReserves.values());
  }

  /** The height of the strip at the top of the overlay that the stage's GM controls (the "View" bar) cover,
   * measured now, so dice come to rest below it. 0 when the stage shows no controls.
   * @returns The strip's height in CSS pixels.
   * @example
   * ```
   * // private helper; not part of the public API — invoked before a roll and on every resize
   * controlsHeightPx();
   * ```
   */
  function controlsHeightPx(): number {
    const controls = host.closest(".stage-host")?.querySelector(".stage-controls");
    return controls ? Math.max(0, controls.getBoundingClientRect().bottom - host.getBoundingClientRect().top) : 0;
  }

  /** Lazily constructs (or reuses) the engine, cancelling any pending idle-disposal timer, and
   * hands it the device's current look so a change made since the last roll applies to this one.
   * @param reserve The height of the banner the roll will show at the top of the view, margin included.
   * @returns The live engine, initialized and ready to throw.
   * @example
   * ```
   * // private helper; not part of the public API — invoked from `playQueued`
   * await ensureEngine(0);
   * ```
   */
  async function ensureEngine(reserve: number): Promise<DiceEngine> {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (!engine) {
      engine = new DiceEngine(canvas, {
        antialias: antialiasPreferred(ctx),
        pixelRatio: dicePixelRatio(globalThis.devicePixelRatio, renderScalePreferred(ctx)),
        ...resolveDeviceColors(),
      });
      await engine.init();
      // The ResizeObserver fires before the engine exists and again only on a size change, so
      // a new engine is sized here to apply the camera distance for the current height.
      engine.setReservedTop(controlsHeightPx() + reserve);
      engine.resize(host.clientWidth, host.clientHeight);
    }
    engine.setReservedTop(controlsHeightPx() + reserve);
    engine.setAppearance(resolveDeviceColors());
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

  /** The display name of whoever sent a roll, from the world's member list.
   * @param q The queued roll.
   * @returns The sender's name, or `null` for a roll that names no sender.
   * @example
   * ```
   * // private helper; not part of the public API — invoked from `playQueued`
   * declare const q: QueuedRoll;
   * rollerName(q);
   * ```
   */
  function rollerName(q: QueuedRoll): string | null {
    return q.card ? (ctx.members.get(q.card.userOwner) ?? null) : null;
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
    const data = bannerFor({ rollId: q.rollId, outcome: q.outcome, ...q.card }, rollerName(q));
    reserveBanner(q.rollId, bannerHeightPx(data));
    // With reduced motion the dice appear already at rest, showing the rolled values, with no tumble.
    const animate = !reducedMotionPreferred(ctx);
    try {
      const e = await ensureEngine(bannerReserve);
      // A dismissal while the engine loaded: spawn nothing.
      if (startedIn !== generation) {
        releaseIfIdle();
        return;
      }
      await e.throwDice(specs, q.rollId, { animate });
    } catch (error) {
      abandonRendering(error);
      return;
    }
    if (startedIn !== generation) {
      releaseIfIdle();
      return;
    }
    settledState = "settled";
    bannerTop = controlsHeightPx() + BANNER_MARGIN_PX;
    bannerAnimate = animate;
    banner = data;
    lastSettledValues = q.outcome.records.map((r) => r.value).join(",");
    setTimeout(() => {
      if (startedIn !== generation) return;
      const result = dequeueRoll(queue, q.rollId);
      queue = result.queue;
      if (banner?.rollId === q.rollId) banner = null;
      reserveBanner(q.rollId, null);
      if (result.promoted) void playQueued(result.promoted);
      if (queue.active.length === 0) {
        engine?.clearDice();
        settledState = "idle";
        scheduleIdleDisposal();
      }
    }, 2500);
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
    banner = null;
    bannerReserves.clear();
    bannerReserve = 0;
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
    banner = null;
    bannerReserves.clear();
    bannerReserve = 0;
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
      for (const play of scanForPlays(state, ctx.documents, ctx.audio.serverNow())) handlePlay(play);
    };
    const unsubscribeStore = ctx.documents.subscribe(scan);
    const detach = ctx.dice3d.attach({
      roll: (outcome, rollId) => handlePlay({ rollId, recalcCount: 0, outcome }),
      clear: () => {
        banner = null;
        bannerReserves.clear();
        bannerReserve = 0;
        generation += 1;
        queue = createRollQueue();
        settledState = "idle";
        engine?.clearDice();
        scheduleIdleDisposal();
      },
    });
    const observer = new ResizeObserver(() => {
      engine?.setReservedTop(controlsHeightPx() + bannerReserve);
      engine?.resize(host.clientWidth, host.clientHeight);
    });
    observer.observe(host);
    return () => {
      unsubscribeStore();
      detach();
      observer.disconnect();
      if (idleTimer !== null) clearTimeout(idleTimer);
      // Rolls still waiting, or about to be promoted, must start nothing once the overlay is gone.
      generation += 1;
      queue = createRollQueue();
      engine?.dispose();
      engine = null;
    };
  });

  /** Ids of the primary-button pointers that went down and were not taken by the dice, and are
   * still down. */
  const earlyPointerIds = new Set<number>();
  /** Set when a press was taken to dismiss the dice, so the click that press still synthesizes on
   * release is swallowed too. Cleared by the next pointerdown. */
  let swallowClick = false;

  /** Whether a pointerdown is a press the dice take: dice are showing, the press is a
   * primary-button press (left mouse button, touch contact or pen tip; a right or middle press
   * is never taken), it lands on the stage canvas this overlay sits over, and no earlier
   * primary pointer is still down (its gesture belongs to the stage, so a gesture begun before
   * the dice appeared is never taken).
   * @param e The window-level pointerdown event.
   * @returns `true` when the press dismisses the dice instead of reaching the stage.
   * @example
   * ```
   * // private helper; not part of the public API — called by `trackPointerDown`
   * declare const e: PointerEvent;
   * pressDismissesDice(e);
   * ```
   */
  function pressDismissesDice(e: PointerEvent): boolean {
    if (settledState === "idle" || e.button !== 0 || earlyPointerIds.size > 0) return false;
    const stage = host?.closest(".stage-host");
    return e.target instanceof HTMLCanvasElement && !!stage && stage.contains(e.target);
  }

  /** A take listener registered on the stage host (a named interface so both members can be documented). */
  interface PendingTake {
    /** The stage host the listener is registered on. */
    stage: Element;
    /** The one-shot capture listener. */
    listener: (e: Event) => void;
  }

  /** The stage host a taken press is being delivered through, with the one-shot capture listener
   * that takes it there; both are cleared once the listener runs or the next press starts. */
  let pendingTake: PendingTake | null = null;

  /** Drops a take listener whose press never reached the stage host (stopped earlier in the path).
   * @example
   * ```
   * // private helper; not part of the public API — called when the next press starts and on teardown
   * cancelPendingTake();
   * ```
   */
  function cancelPendingTake(): void {
    if (!pendingTake) return;
    pendingTake.stage.removeEventListener("pointerdown", pendingTake.listener, true);
    pendingTake = null;
  }

  /** Decides a window-level pointerdown. A primary press on the stage while dice show is taken:
   * a one-shot capture listener on the stage host (the closest ancestor of the stage canvas, so
   * it runs after every window and document capture listener, such as an open popover's
   * outside-press closer, and before the canvas's own listeners) dismisses the dice and stops
   * the press there, so the stage never sees it. Any other pointerdown (a right or middle press,
   * a press off the stage, a press during an earlier gesture) is left untouched; a primary one
   * is recorded so the gesture that owns it is never taken. The dice cover nothing, so a right
   * press and its contextmenu reach the stage exactly as with no dice.
   * @param e The window-level pointerdown event.
   * @example
   * ```
   * // private helper; not part of the public API — registered on window by the effect below
   * declare const e: PointerEvent;
   * trackPointerDown(e);
   * ```
   */
  function trackPointerDown(e: PointerEvent): void {
    cancelPendingTake();
    swallowClick = false;
    if (pressDismissesDice(e)) {
      const stage = host.closest(".stage-host")!;
      const listener = (taken: Event): void => {
        pendingTake = null;
        taken.preventDefault();
        taken.stopImmediatePropagation();
        swallowClick = true;
        ctx.dice3d.clear();
      };
      stage.addEventListener("pointerdown", listener, { capture: true, once: true });
      pendingTake = { stage, listener };
      return;
    }
    if (e.button === 0) earlyPointerIds.add(e.pointerId);
  }

  /** Swallows the click a taken press still synthesizes on release (a keyboard activation, which
   * has no pointer, is not a pointer click and passes).
   * @param e The window-level click event.
   * @example
   * ```
   * // private helper; not part of the public API — registered on window by the effect below
   * declare const e: MouseEvent;
   * swallowTakenClick(e);
   * ```
   */
  function swallowTakenClick(e: MouseEvent): void {
    if (!swallowClick || e.detail === 0) return;
    swallowClick = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  /** Forgets every recorded pointer: a release the window never sees (focus lost mid-press) must
   * not leave the dice unable to take a press.
   * @example
   * ```
   * // private helper; not part of the public API — registered on window blur by the effect below
   * forgetAllPointers();
   * ```
   */
  function forgetAllPointers(): void {
    earlyPointerIds.clear();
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
  }

  // Capture phase so the press is taken or recorded before any stage handler can see it.
  $effect(() => {
    window.addEventListener("pointerdown", trackPointerDown, true);
    window.addEventListener("pointerup", trackPointerEnd, true);
    window.addEventListener("pointercancel", trackPointerEnd, true);
    window.addEventListener("click", swallowTakenClick, true);
    window.addEventListener("blur", forgetAllPointers);
    return () => {
      window.removeEventListener("pointerdown", trackPointerDown, true);
      window.removeEventListener("pointerup", trackPointerEnd, true);
      window.removeEventListener("pointercancel", trackPointerEnd, true);
      window.removeEventListener("click", swallowTakenClick, true);
      window.removeEventListener("blur", forgetAllPointers);
      cancelPendingTake();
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
  {#if banner}
    <ResultBanner data={banner} top={bannerTop} animate={bannerAnimate} />
  {/if}
  {#if settledState !== "idle"}
    <button
      type="button"
      class="dice3d-dismiss"
      aria-label={ctx.t("dice3d.dismiss")}
      onclick={() => ctx.dice3d.clear()}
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
  // Keyboard-only dismissal: the button is never a pointer target, so a press of any kind goes
  // to the stage and the window-level handler decides whether the dice take it.
  .dice3d-dismiss {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
    background: transparent;
    border: none;
  }
</style>
