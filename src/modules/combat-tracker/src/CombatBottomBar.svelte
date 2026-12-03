<script lang="ts">
  import { getAppContext, confirmDialog, ICONS } from "@shadowcat/ui-kit";
  import type { WireDocument, CombatEngine } from "@shadowcat/core";
  import IconButton from "./IconButton.svelte";

  /** CombatBottomBar props. */
  interface Props {
    /** The combat document this bar steps. */
    combat: WireDocument;
    /** Disables every control while an intent is in flight. */
    busy: boolean;
    /** Runs an intent under the panel's shared busy/notify gate. */
    run: (fn: () => Promise<void>) => Promise<void>;
  }
  const { combat, busy, run }: Props = $props();

  const ctx = getAppContext();

  const engine = $derived(combat.engine as CombatEngine);
  const can = $derived(ctx.combat.canAct(combat.id));
  const isGm = $derived(ctx.role === "gm");
  /** Whether the server will step this combat: it refuses every turn step unless the combat is
   * the scene's active one, so the middle slot offers Start (which also resumes) until then. */
  const running = $derived(engine.active);

  /**
   * Ends the combat after a confirmation.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the End combat button
   * void endCombat();
   * ```
   */
  async function endCombat(): Promise<void> {
    const confirmed = await confirmDialog(ctx, {
      titleKey: "combatTracker.endTitle",
      messageKey: "combatTracker.endBody",
      confirmLabelKey: "combatTracker.endCombatConfirm",
      cancelLabelKey: "combatTracker.cancel",
      danger: true,
    });
    if (confirmed) void run(() => ctx.combat.end(combat.id));
  }
</script>

<div class="bar" role="toolbar" aria-label={ctx.t("combatTracker.title")} data-testid="combat-tracker:bottom-bar">
  {#if isGm}
    <IconButton svg={ICONS.skipBack} label={ctx.t("combatTracker.prevRound")} testid="combat-tracker:rewind-round" disabled={busy || !can.rewind} onclick={() => void run(() => ctx.combat.rewindRound(combat.id))} />
    <IconButton svg={ICONS.caretLeft} label={ctx.t("combatTracker.prevTurn")} testid="combat-tracker:rewind" disabled={busy || !can.rewind} onclick={() => void run(() => ctx.combat.rewind(combat.id))} />
    {#if running}
      <button type="button" class="middle btn-danger" data-testid="combat-tracker:end" disabled={busy || !can.end} onclick={() => void endCombat()}>{ctx.t("combatTracker.endCombat")}</button>
    {:else}
      <button type="button" class="middle btn-primary" data-testid="combat-tracker:start" disabled={busy || !can.start} onclick={() => void run(() => ctx.combat.start(combat.id))}>{ctx.t("combatTracker.start")}</button>
    {/if}
    {#if running}
      <IconButton svg={ICONS.caretRight} label={ctx.t("combatTracker.nextTurn")} testid="combat-tracker:advance" primary disabled={busy || !can.advance} onclick={() => void run(() => ctx.combat.advance(combat.id))} />
      <IconButton svg={ICONS.skipForward} label={ctx.t("combatTracker.nextRound")} testid="combat-tracker:advance-round" disabled={busy || !can.advance} onclick={() => void run(() => ctx.combat.advanceRound(combat.id))} />
    {/if}
  {:else if running && can.advance}
    <span class="next-turn">
      <IconButton svg={ICONS.caretRight} label={ctx.t("combatTracker.endMyTurn")} testid="combat-tracker:end-my-turn" primary disabled={busy} onclick={() => void run(() => ctx.combat.advance(combat.id))} />
    </span>
  {/if}
</div>

<style lang="scss">
  // The bar is the last item of the panel's column and takes its own height in the flow, so it
  // never lies over a row however far the dock scrolls. The middle control takes the free width
  // so the two step pairs sit at the edges.
  .bar {
    display: flex;
    align-items: center;
    gap: var(--gap-group);
  }

  .middle {
    flex: 1 1 auto;
    min-height: var(--input-height-coarse);
  }

  // A player's one control sits at the Next turn end of the bar.
  .next-turn {
    margin-inline-start: auto;
  }
</style>
