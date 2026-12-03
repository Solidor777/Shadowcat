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
  /** Whether the first round has begun; before it, the middle slot starts the combat. */
  const started = $derived(engine.round > 0);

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
    {#if started}
      <IconButton svg={ICONS.stop} label={ctx.t("combatTracker.endCombat")} testid="combat-tracker:end" danger disabled={busy || !can.end} onclick={() => void endCombat()} />
    {:else}
      <IconButton svg={ICONS.play} label={ctx.t("combatTracker.start")} testid="combat-tracker:start" primary disabled={busy || !can.start} onclick={() => void run(() => ctx.combat.start(combat.id))} />
    {/if}
    <IconButton svg={ICONS.caretRight} label={ctx.t("combatTracker.nextTurn")} testid="combat-tracker:advance" primary={started} disabled={busy || !can.advance} onclick={() => void run(() => ctx.combat.advance(combat.id))} />
    <IconButton svg={ICONS.skipForward} label={ctx.t("combatTracker.nextRound")} testid="combat-tracker:advance-round" disabled={busy || !can.advance} onclick={() => void run(() => ctx.combat.advanceRound(combat.id))} />
  {:else if can.advance}
    <span class="next-turn">
      <IconButton svg={ICONS.caretRight} label={ctx.t("combatTracker.endMyTurn")} testid="combat-tracker:end-my-turn" primary disabled={busy} onclick={() => void run(() => ctx.combat.advance(combat.id))} />
    </span>
  {/if}
</div>

<style lang="scss">
  // Five fixed columns so each control keeps its slot whichever are present. The bar sticks to the
  // bottom of the panel's scroll area so the clock steps stay reachable beside a long row list.
  .bar {
    position: sticky;
    bottom: 0;
    background: var(--surface-base);
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    justify-items: center;
    gap: var(--gap-group);
  }

  // A player's one control sits in the Next turn slot.
  .next-turn {
    grid-column: 4;
  }
</style>
