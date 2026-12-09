<script lang="ts">
  import { getAppContext, confirmDialog, ICONS } from "@shadowcat/ui-kit";
  import { firstChannel, type WireDocument, type CombatEngine } from "@shadowcat/core";
  import { rollTargets, npcRollTargets, type Row } from "./model";
  import IconButton from "./IconButton.svelte";

  /** CombatHeader props. */
  interface Props {
    /** The combat document this header controls. */
    combat: WireDocument;
    /** The panel's current rows, for the roll buttons' target sets. */
    rows: Row[];
    /** Disables every intent control while an intent is in flight. */
    busy: boolean;
    /** Runs an intent under the panel's shared busy/notify gate. */
    run: (fn: () => Promise<void>) => Promise<void>;
    /** The initiative-roll notation, bindable so the panel keeps it across renders and the rows roll with it. */
    notation: string;
    /** Every combat on the viewed scene, in switcher order. */
    combats: WireDocument[];
    /** Selects another combat from the switcher. */
    onPick: (combatId: string) => void;
    /** Creates a combat on the viewed scene. */
    onCreate: () => void;
  }
  let { combat, rows, busy, run, notation = $bindable(), combats, onPick, onCreate }: Props = $props();

  const ctx = getAppContext();

  const engine = $derived(combat.engine as CombatEngine);
  const isGm = $derived(ctx.role === "gm");
  const can = $derived(ctx.combat.canAct(combat.id));
  /** Display name of the combatant whose turn it is; null when no turn is set or its row is absent (redacted). */
  const turnName = $derived(rows.find((r) => r.doc.id === engine.turn)?.name ?? null);
  /** Zero-based position of this combat in the switcher. */
  const position = $derived(Math.max(0, combats.findIndex((c) => c.id === combat.id)));

  /**
   * Rolls the shared notation for `targets`, posted to the first channel {@link firstChannel}
   * resolves. A no-op with a warning notice when no channel exists, or silently when `targets`
   * is empty.
   * @param targets Combatant and group ids to roll for.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the roll buttons
   * rollFor(["combatant-1"]);
   * ```
   */
  function rollFor(targets: string[]): void {
    const channel = firstChannel(ctx.documents);
    if (!channel) {
      ctx.notify(ctx.t("combatTracker.noChannel"), "warning");
      return;
    }
    if (targets.length === 0) return;
    void run(() =>
      ctx.combat.roll(
        combat.id,
        channel,
        targets.map((combatant_id) => ({ combatant_id, notation })),
      ),
    );
  }

  /**
   * Clears every combatant's initiative after a confirmation.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the Reset initiative button
   * void resetInitiative();
   * ```
   */
  async function resetInitiative(): Promise<void> {
    const confirmed = await confirmDialog(ctx, {
      titleKey: "combatTracker.resetTitle",
      messageKey: "combatTracker.resetBody",
      confirmLabelKey: "combatTracker.resetConfirm",
      cancelLabelKey: "combatTracker.cancel",
      danger: true,
    });
    if (!confirmed) return;
    ctx.combat.clearInitiative(
      combat.id,
      rows.map((r) => r.doc.id),
    );
  }

  /**
   * Deletes this combat after a confirmation. A started combat goes through `end`, which expires
   * its combat-end effects and then deletes it; any other combat is deleted outright.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the Delete encounter button
   * void deleteEncounter();
   * ```
   */
  async function deleteEncounter(): Promise<void> {
    const confirmed = await confirmDialog(ctx, {
      titleKey: "combatTracker.deleteTitle",
      messageKey: "combatTracker.deleteBody",
      confirmLabelKey: "combatTracker.deleteConfirm",
      cancelLabelKey: "combatTracker.cancel",
      danger: true,
    });
    if (!confirmed) return;
    void run(async () => {
      if (engine.turn) await ctx.combat.end(combat.id);
      else ctx.combat.deleteCombat(combat.id);
    });
  }

  /**
   * Opens the game-settings panel on its combat section.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the Tracker configuration button
   * openConfiguration();
   * ```
   */
  function openConfiguration(): void {
    ctx.settingsNav.open("game-settings:panel", "combat");
    ctx.panels.open("game-settings:panel");
  }
</script>

<header>
  <div class="line">
    <span class="slot start">
      {#if isGm}
        <IconButton svg={ICONS.reset} label={ctx.t("combatTracker.resetInitiative")} testid="combat-tracker:reset-initiative" disabled={busy} onclick={() => void resetInitiative()} />
      {/if}
    </span>
    <span class="switcher">
      {#if combats.length > 1}
        <IconButton svg={ICONS.caretLeft} label={ctx.t("combatTracker.encounterPrev")} testid="combat-tracker:encounter-prev" disabled={position === 0} onclick={() => onPick(combats[position - 1].id)} />
      {/if}
      <span data-testid="combat-tracker:encounter">{ctx.t("combatTracker.encounter", { n: position + 1, m: combats.length })}</span>
      {#if combats.length > 1}
        <IconButton svg={ICONS.caretRight} label={ctx.t("combatTracker.encounterNext")} testid="combat-tracker:encounter-next" disabled={position === combats.length - 1} onclick={() => onPick(combats[position + 1].id)} />
      {/if}
    </span>
    <span class="slot end">
      {#if isGm}
        <IconButton svg={ICONS.gear} label={ctx.t("combatTracker.settings")} testid="combat-tracker:settings" onclick={openConfiguration} />
      {/if}
    </span>
  </div>

  <div class="line">
    <span class="slot start">
      {#if isGm}
        <IconButton svg={ICONS.plus} label={ctx.t("combatTracker.createEncounter")} testid="combat-tracker:create" disabled={busy} onclick={onCreate} />
        <IconButton svg={ICONS.userGear} label={ctx.t("combatTracker.rollNpcs")} testid="combat-tracker:roll-npcs" disabled={busy} onclick={() => rollFor(npcRollTargets(rows, ctx.selfId))} />
      {/if}
    </span>
    <span class="round" data-testid="combat-tracker:round">{ctx.t("combatTracker.combatRound", { n: engine.round })}</span>
    <span class="slot end">
      <IconButton svg={ICONS.usersThree} label={ctx.t("combatTracker.rollAllCombatants")} testid="combat-tracker:roll-all" disabled={busy} onclick={() => rollFor(rollTargets(rows, isGm ? "gm" : "player", ctx.selfId))} />
      {#if isGm}
        {#if can.sort}
          <IconButton svg={ICONS.list} label={ctx.t("combatTracker.sort")} testid="combat-tracker:sort" disabled={busy} onclick={() => void run(() => ctx.combat.sort(combat.id))} />
        {/if}
        <IconButton svg={ICONS.trash} label={ctx.t("combatTracker.delete")} testid="combat-tracker:delete" danger disabled={busy} onclick={() => void deleteEncounter()} />
      {/if}
    </span>
  </div>

  <div class="line meta">
    <span class="turn" data-testid="combat-tracker:turn">{engine.turn ? (turnName ? ctx.t("combatTracker.turnOf", { name: turnName }) : ctx.t("combatTracker.turn")) : ctx.t("combatTracker.noTurn")}</span>
    <label class="notation">
      <span>{ctx.t("combatTracker.notation")}</span>
      <input type="text" data-testid="combat-tracker:notation" disabled={busy} bind:value={notation} />
    </label>
  </div>
</header>

<style lang="scss">
  header {
    flex: none;
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
  }

  // The outer columns take the width their controls need, down to one control when the dock is
  // narrow (the controls wrap), and the centre takes the rest, so a row is never wider than the dock.
  .line {
    display: grid;
    grid-template-columns: auto minmax(min-content, 1fr) auto;
    align-items: center;
    gap: var(--gap-group);
  }

  .slot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--gap-group);

    &.end {
      justify-content: flex-end;
    }
  }

  .switcher {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--gap-group);
  }

  .round {
    font-weight: 600;
    text-align: center;
  }

  // The turn label and the roll notation share one line under the two reference rows, so the
  // header stays short enough for the rows to show in a short dock.
  .meta {
    grid-template-columns: 1fr auto;
  }

  .turn {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  // A short panel (the container is CombatTrackerPanel's size container) packs the two control
  // lines into one wrapping flow in DOM order, with a tight gap, so the header takes three 44px
  // lines instead of four: the lines and their slots drop out of the box tree and every control
  // becomes a direct flex item of the header. The turn and notation line keeps its own full-width
  // row. Keep the threshold above the dock height at which the header, one 44px row and the
  // bottom bar stop fitting.
  @container combat-tracker (max-height: 22.5rem) {
    header {
      flex-flow: row wrap;
      align-items: center;
      gap: var(--space-1);
    }

    .line,
    .slot,
    .switcher {
      display: contents;
    }

    // The encounter label and the round counter wrap onto tight lines inside one 44px line, so the
    // previous and next arrows, the label and the first controls share the first flow line and the
    // rest, with the round counter, share the second: two encounters still take three 44px lines
    // in a 288px dock.
    .round,
    .switcher > span {
      line-height: 1.2;
      text-align: center;
    }

    // Caption-size text in a 3rem box: the word "Combat" fits one line, so the counter takes two lines
    // inside one 44px line.
    .round {
      max-width: 3rem;
      font-size: var(--font-size-caption);
      font-weight: normal;
      line-height: 1;
    }

    .switcher > span {
      max-width: 6em;
      font-size: var(--font-size-label);
    }

    .meta {
      display: grid;
      flex: 1 1 100%;
    }
  }

  .notation {
    display: flex;
    align-items: center;
    gap: var(--gap-group);

    input:where(:not([type="checkbox"], [type="radio"])) {
      width: 7em;
      min-height: var(--input-height-coarse);
    }
  }
</style>
