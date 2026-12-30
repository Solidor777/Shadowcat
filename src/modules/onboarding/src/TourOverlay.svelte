<script lang="ts">
  import { onDestroy } from "svelte";
  import {
    ESCAPE_PRIORITY,
    escapeCoordinator,
    findTourAnchor,
    getAppContext,
    placedCard,
    sizeClass,
    trapFocus,
  } from "@shadowcat/ui-kit";
  import type { Box, CardPlacement, TourPlacementSpot } from "@shadowcat/core";
  import type { TourController } from "./controller.svelte";

  let {
    controller,
  }: {
    /** The controller whose running tour this overlay draws. */
    controller: TourController;
  } = $props();

  const { t } = getAppContext();
  const uid = $props.id();
  const titleId = `sc-tour-title-${uid}`;
  const bodyId = `sc-tour-body-${uid}`;

  /** Padding in pixels the spotlight keeps around the target's box. */
  const SPOTLIGHT_PAD = 4;
  /** Downward drag distance in pixels that dismisses the card on a touch screen. */
  const SWIPE_DISMISS_PX = 64;

  // The element focused before the tour opened; focus returns to it when the overlay closes.
  const previouslyFocused = document.activeElement;

  const active = $derived(controller.active);
  const step = $derived(active === null ? null : active.tour.steps[active.stepIndex]);
  const position = $derived(active === null ? 0 : active.shown.indexOf(active.stepIndex) + 1);
  const total = $derived(active === null ? 0 : active.shown.length);
  const isFirst = $derived(position <= 1);
  const isLast = $derived(position >= total);
  const compact = $derived(sizeClass() === "compact");

  let rect = $state<Box | null>(null);
  let viewport = $state({ width: window.innerWidth, height: window.innerHeight });
  let cardEl = $state<HTMLElement | null>(null);
  let nextEl = $state<HTMLButtonElement | null>(null);
  let swipeStartY: number | null = null;

  /** Turns one of a step's placements into a card placement whose element anchor is the step's target.
   * @param spot The step's placement fields.
   * @param target The step's `data-tour` anchor id.
   * @returns The card placement: `screen` defaults to `"centre"`, and `spot` becomes the element anchor.
   * @example
   * ```
   * // private function; feeds `cardPlacement`
   * toCardPlacement({ spot: "top-middle" }, "scene-tools.rail");
   * ```
   */
  function toCardPlacement(spot: TourPlacementSpot, target: string): Omit<CardPlacement, "compact"> {
    const { screen, offset } = spot;
    return {
      screen: screen ?? "centre",
      ...(spot.spot === undefined ? {} : { element: { id: target, spot: spot.spot } }),
      ...(offset === undefined ? {} : { offset }),
    };
  }

  /** Re-reads the viewport size and the target's box; the spotlight follows resize and scroll.
   * @example
   * ```
   * // private function; installed as the window resize and scroll listener
   * measure();
   * ```
   */
  function measure(): void {
    viewport = { width: window.innerWidth, height: window.innerHeight };
    const el = step === null ? null : findTourAnchor(document, step.target);
    if (el === null) {
      rect = null;
      return;
    }
    const box = el.getBoundingClientRect();
    rect = { left: box.left, top: box.top, width: box.width, height: box.height };
  }

  /** Splits the viewport into the four boxes (top, bottom, left, right) around the padded target
   * box, so the page is dimmed everywhere except the hole without a shadow spread. Edges clamp to
   * the viewport, so a target partly off screen yields zero-size boxes rather than negative ones.
   * @param box The target's box in viewport pixels.
   * @returns The four scrim boxes.
   * @example
   * ```
   * // private function; feeds the scrim boxes in the template
   * scrimParts({ left: 10, top: 20, width: 30, height: 40 });
   * ```
   */
  function scrimParts(box: Box): Box[] {
    const left = Math.min(Math.max(box.left - SPOTLIGHT_PAD, 0), viewport.width);
    const top = Math.min(Math.max(box.top - SPOTLIGHT_PAD, 0), viewport.height);
    const right = Math.min(Math.max(box.left + box.width + SPOTLIGHT_PAD, 0), viewport.width);
    const bottom = Math.min(Math.max(box.top + box.height + SPOTLIGHT_PAD, 0), viewport.height);
    return [
      { left: 0, top: 0, width: viewport.width, height: top },
      { left: 0, top: bottom, width: viewport.width, height: viewport.height - bottom },
      { left: 0, top, width: left, height: bottom - top },
      { left: right, top, width: viewport.width - right, height: bottom - top },
    ];
  }

  // The step's placement in the shared card model: its target is the element anchor, and the screen
  // spot (centred unless the step names one) is where the card goes with no `spot` or no target on screen.
  const cardPlacement = $derived.by((): CardPlacement | undefined => {
    if (step === null) return undefined;
    const { compact, ...own } = step.placement;
    return { ...toCardPlacement(own, step.target), ...(compact === undefined ? {} : { compact: toCardPlacement(compact, step.target) }) };
  });

  $effect(() => {
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  });

  // One Escape path: the shared coordinator at modal priority. Escape ends the tour like Skip.
  $effect(() => escapeCoordinator.register(ESCAPE_PRIORITY.MODAL, () => controller.end()));

  $effect(() => (cardEl ? trapFocus(cardEl) : undefined));

  // Each step moves focus to its primary button, so keyboard users continue from the card.
  $effect(() => {
    void step;
    nextEl?.focus();
  });

  onDestroy(() => {
    if (previouslyFocused instanceof HTMLElement && previouslyFocused.isConnected) previouslyFocused.focus();
  });

  /** Remembers where a touch drag on the card started, on the compact layout.
   * @param event The pointer-down event on the card.
   * @example
   * ```
   * // private handler; wired to the card's pointerdown
   * ```
   */
  function onPointerDown(event: PointerEvent): void {
    swipeStartY = compact && event.pointerType === "touch" ? event.clientY : null;
  }

  /** Ends the tour when a touch drag on the card moved far enough downward.
   * @param event The pointer-up event on the card.
   * @example
   * ```
   * // private handler; wired to the card's pointerup
   * ```
   */
  function onPointerUp(event: PointerEvent): void {
    if (swipeStartY !== null && event.clientY - swipeStartY > SWIPE_DISMISS_PX) controller.end();
    swipeStartY = null;
  }
</script>

{#if step !== null}
  <div class="tour" data-testid="tour-overlay">
    <!-- Inert backdrop: it swallows pointer input so the page behind the tour stays untouched.
         Without a target the backdrop itself dims the page; with one, four scrim boxes do. -->
    <div class="blocker" class:dim={rect === null} role="presentation"></div>
    {#if rect !== null}
      {#each scrimParts(rect) as part, i (i)}
        <div
          class="scrim"
          data-testid="tour-scrim"
          style:left="{part.left}px"
          style:top="{part.top}px"
          style:width="{part.width}px"
          style:height="{part.height}px"
        ></div>
      {/each}
      <div
        class="spotlight"
        data-testid="tour-spotlight"
        style:left="{rect.left - SPOTLIGHT_PAD}px"
        style:top="{rect.top - SPOTLIGHT_PAD}px"
        style:width="{rect.width + SPOTLIGHT_PAD * 2}px"
        style:height="{rect.height + SPOTLIGHT_PAD * 2}px"
      ></div>
    {/if}
    <div
      class="card sc-enter-drop"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      tabindex="-1"
      data-escape-home
      data-testid="tour-card"
      bind:this={cardEl}
      use:placedCard={{ placement: cardPlacement, stacked: false }}
      onpointerdown={onPointerDown}
      onpointerup={onPointerUp}
      onpointercancel={() => (swipeStartY = null)}
    >
      <h2 id={titleId} class="panel-title">{t(step.titleKey)}</h2>
      <p id={bodyId}>{t(step.bodyKey)}</p>
      <p class="count" data-testid="tour-count">{t("onboarding.step", { n: position, total })}</p>
      <div class="actions">
        <button type="button" data-testid="tour-skip" onclick={() => controller.end()}>{t("onboarding.skip")}</button>
        <button type="button" data-testid="tour-back" disabled={isFirst} onclick={() => controller.back()}>
          {t("onboarding.back")}
        </button>
        <button type="button" class="btn-primary" data-testid="tour-next" bind:this={nextEl} onclick={() => controller.next()}>
          {isLast ? t("onboarding.done") : t("onboarding.next")}
        </button>
      </div>
    </div>
  </div>
{/if}

<style lang="scss">
  .tour {
    position: fixed;
    inset: 0;
    z-index: calc(var(--z-popover) + 1);
  }
  .blocker {
    position: fixed;
    inset: 0;
  }
  .blocker.dim {
    background: var(--scrim);
  }
  /* One of four boxes that dim the page around the target. */
  .scrim {
    position: fixed;
    background: var(--scrim);
    pointer-events: none;
  }
  /* The hole's outline. The dimming comes from the four `.scrim` boxes, never from a box-shadow
   * spread around the hole. */
  .spotlight {
    position: fixed;
    border-radius: var(--radius-1);
    outline: 2px solid var(--accent);
    pointer-events: none;
  }
  .card {
    position: fixed;
    box-sizing: border-box;
    width: min(22rem, calc(100vw - var(--space-3) * 2));
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
    padding: var(--space-3);
    background: var(--surface-raised);
    color: var(--text-primary);
    border: 1px solid var(--border);
    border-radius: var(--radius-2);
    box-shadow: var(--shadow-elevated);
  }
  p {
    margin: 0;
  }
  .count {
    color: var(--text-muted);
    font-size: var(--font-size-sm);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: var(--gap-group);
  }
  button {
    min-height: 44px;
    min-width: 44px;
    padding: 0 var(--space-3);
    border-radius: var(--radius-1);
  }
  /* The spotlight, the scrim boxes and the card jump between steps by default; the move only
   * animates for users who have not asked for reduced motion. The scrim boxes share the outline's
   * transition so the dimmed hole moves with it. */
  @media (prefers-reduced-motion: no-preference) {
    :global(:root:not([data-reduced-motion])) .spotlight,
    :global(:root:not([data-reduced-motion])) .scrim,
    :global(:root:not([data-reduced-motion])) .card {
      transition:
        left var(--motion-panel) var(--motion-ease),
        top var(--motion-panel) var(--motion-ease),
        width var(--motion-panel) var(--motion-ease),
        height var(--motion-panel) var(--motion-ease);
    }
  }
</style>
