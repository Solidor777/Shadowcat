<script lang="ts">
  import { getAppContext, escapeCoordinator, ESCAPE_PRIORITY } from "@shadowcat/ui-kit";
  import type { RollOutcome, RecalcHistoryEntry } from "@shadowcat/core";
  import { natExtreme } from "./roll-display";

  let {
    outcome,
    recalcHistory,
  }: {
    /** The executed roll's full audit record — every die, kept/dropped, plus any labeled constants. */
    outcome: RollOutcome;
    /** Present iff this roll has been recalculated at least once — renders a
     * passive "recalculated" indicator. Never interactive here (see
     * `MessageCard.svelte`'s decomposition note for where the GM recalc menu
     * lives). */
    recalcHistory?: RecalcHistoryEntry[] | null;
  } = $props();

  const ctx = getAppContext();
  const t = ctx.t;

  // The displayed chip value; the accessible name starts with it so speech input that says
  // the visible text reaches the control.
  const shown = $derived(outcome.successes ?? outcome.total);

  // Stable per-instance id: a message can carry multiple inline rolls and many MessageCards
  // mount simultaneously, so a hardcoded id would collide across on-screen instances. Same
  // `$props.id()` idiom `LauncherMenu`'s `menuId` uses for its own per-instance id — see
  // `menuId`'s own comment for its (different) ARIA rationale; the reason here is the
  // collision above.
  const uid = $props.id();
  const popoverId = `roll-tooltip-popover-${uid}`;

  let open = $state(false);

  /** Opens the popover (hover/focus enter).
   * @example
   * ```
   * // internal; wired to onfocus/onmouseenter
   * show();
   * ```
   */
  function show(): void {
    open = true;
  }
  /** Closes the popover (hover/focus leave and the Escape registration).
   * @example
   * ```
   * // internal; wired to onblur/onmouseleave and the Escape registration
   * hide();
   * ```
   */
  function hide(): void {
    open = false;
  }

  /** iOS Safari moves neither focus nor mouseenter on tap, so hover/focus alone leave the
   * popover unreachable on touch. Hover-capable (mouse) devices already get open/close from
   * hover/focus; toggling here too would immediately re-close a hover-just-opened popover
   * (mouseenter fires before click). Gated on `(hover: hover)`, the same media query
   * `MessageCard`'s `.actions` hover-reveal rule already uses for its own touch-affordance
   * decision.
   * @example
   * ```
   * // internal; wired to onclick
   * onClick();
   * ```
   */
  function onClick(): void {
    if (window.matchMedia("(hover: hover)").matches) return;
    open = !open;
  }

  // WAI-ARIA `tooltip` pattern: Escape dismisses the open popover without moving focus off the
  // trigger. One registration with the shared coordinator covers the focused and the
  // hover-opened (unfocused) cases alike and ranks the tooltip below any open overlay or modal.
  $effect(() => {
    if (!open) return;
    return escapeCoordinator.register(ESCAPE_PRIORITY.TOOLTIP, hide);
  });
</script>

<span class="roll-tooltip">
  <button
    type="button"
    class="roll-tooltip-trigger btn-ghost"
    aria-label={t("chat.roll.details", { total: shown })}
    aria-describedby={open ? popoverId : undefined}
    onfocus={show}
    onblur={hide}
    onmouseenter={show}
    onmouseleave={hide}
    onclick={onClick}
  >
    {shown}
  </button>
  {#if recalcHistory?.length}
    <span class="chip recalculated">{t("chat.roll.recalculated")}</span>
  {/if}
  {#if open}
    <div role="tooltip" id={popoverId} class="roll-tooltip-popover">
      <table>
        <tbody>
          {#each outcome.records as r, i (i)}
            {@const extreme = natExtreme(r)}
            <tr data-dropped={!r.kept} data-nat-extreme={extreme}>
              <td class="value">{r.value}</td>
              {#if r.label}<td class="label">{r.label}</td>{/if}
              {#if extreme}
                <td class="nat-tag">
                  {t(extreme === "max" ? "chat.roll.naturalMax" : "chat.roll.naturalMin")}
                </td>
              {/if}
              {#if !r.kept}
                <td class="dropped-tag">
                  {t(r.best_of_branch == null ? "chat.roll.dropped" : "chat.roll.droppedBestOf")}
                </td>
              {/if}
            </tr>
          {/each}
          {#each outcome.labeled_consts as c, i (i)}
            <tr>
              <td class="value">{c.value}</td>
              {#if c.label}<td class="label">{c.label}</td>{/if}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</span>

<style lang="scss">
  .roll-tooltip {
    position: relative;
    display: inline-flex;
  }
  .roll-tooltip-trigger {
    position: relative;
    display: inline-flex;
    padding: 0 var(--space-1-5);
    border-radius: var(--radius-1);
    font-weight: var(--font-weight-bold);
    color: inherit;
    font: inherit;
    cursor: pointer;
    align-items: center;
    justify-content: center;
  }
  // Touch floor via invisible hit-slop rather than a visible min-height/min-width: this
  // chip sits inline in running message text (unlike .roll-btn/.actions button, standalone
  // controls below the message), so inflating its own box would balloon line-height around
  // every inline roll result. An absolutely-positioned pseudo-element is out of flow, so it
  // widens the tap target to 44px without affecting text layout.
  .roll-tooltip-trigger::after {
    content: "";
    position: absolute;
    top: 50%;
    left: 50%;
    width: 44px;
    height: 44px;
    transform: translate(-50%, -50%);
  }
  .roll-tooltip-trigger:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .chip.recalculated {
    font-size: var(--font-size-label);
    padding: 0 4px;
    border-radius: var(--radius-1);
    border: 1px solid var(--border);
    margin-left: 4px;
  }
  .roll-tooltip-popover {
    position: absolute;
    z-index: 10;
    top: 100%;
    left: 0;
    margin-top: 4px;
    padding: var(--space-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-1);
    background: var(--surface-raised);
    box-shadow: var(--shadow-elevated);
    font-size: var(--font-size-sm);
    white-space: nowrap;
  }
  .roll-tooltip-popover table {
    border-collapse: collapse;
  }
  .roll-tooltip-popover td {
    padding: 0 var(--space-1) 0 0;
  }
  tr[data-dropped="true"] {
    opacity: 0.5;
    text-decoration: line-through;
  }
  // The left border and the text tag together mark a natural extreme, so the cue is not colour
  // alone; both compose with the dropped strike-through because they key off a separate attribute.
  tr[data-nat-extreme="max"] td:first-child {
    border-left: 3px solid var(--success);
  }
  tr[data-nat-extreme="min"] td:first-child {
    border-left: 3px solid var(--danger);
  }
  .nat-tag {
    font-size: var(--font-size-label);
    opacity: 0.8;
  }
  .dropped-tag {
    font-size: var(--font-size-label);
    text-decoration: none;
    opacity: 0.8;
  }
</style>
