<script lang="ts">
  import { getAppContext, confirmDialog, ICONS, ContextMenu, RowMenuButton, createRowMenuTriggers, backupMenuItems, type IconName, type ContextMenuItem, type ContextMenuRequest } from "@shadowcat/ui-kit";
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
    /** The panel is short: the secondary controls move into one "More actions" menu so the header stays within two control lines. */
    short?: boolean;
    /** The border-box height, in px, the full layout takes at the header's current width, reported from a hidden measuring copy that is rendered in both layouts; `0` before the first measurement. */
    fullHeight?: number;
    /** The border-box height, in px, the short layout takes at the header's current width, reported from a second hidden measuring copy that is rendered in both layouts; `0` before the first measurement. */
    shortHeight?: number;
  }
  let { combat, rows, busy, run, notation = $bindable(), combats, onPick, onCreate, short = false, fullHeight = $bindable(0), shortHeight = $bindable(0) }: Props = $props();

  /** The full-layout measuring copy's inner element, whose natural height is the full layout's height at the header's width. */
  let probeEl = $state<HTMLElement | null>(null);
  /** The short-layout measuring copy's inner element, whose natural height is the short layout's height at the header's width. */
  let shortProbeEl = $state<HTMLElement | null>(null);
  // Both copies are laid out at the header's width in either layout and their content does not
  // depend on which layout is showing, so the reported heights cannot change when the layout switches.
  $effect(() => {
    const full = probeEl;
    const compactProbe = shortProbeEl;
    if (full === null || compactProbe === null || typeof ResizeObserver === "undefined") return;
    const update = (): void => {
      fullHeight = full.getBoundingClientRect().height;
      shortHeight = compactProbe.getBoundingClientRect().height;
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(full);
    observer.observe(compactProbe);
    return () => observer.disconnect();
  });

  /** The open "More actions" menu request, or `null` while it is closed. */
  let menu = $state<ContextMenuRequest | null>(null);

  /** Where the full header draws a secondary action: the start or end of its first or second control line. */
  type ActionArea = "top-start" | "top-end" | "bottom-start" | "bottom-end";

  /** One secondary header action: a button in the full header and an entry of the short header's "More actions" menu. */
  interface HeaderAction {
    /** The action's name: the suffix of the button's test id and the menu entry's id. */
    id: string;
    /** The i18n key of the action's name: the button's accessible name and the menu entry's label. */
    labelKey: string;
    /** The action's icon. */
    icon: IconName;
    /** Runs the action. */
    run: () => void;
    /** Whether the action is inert. */
    disabled: boolean;
    /** Draws the action as destructive. */
    danger?: boolean;
    /** Starts a new group in the "More actions" menu: the menu draws a divider above the entry. */
    separatorBefore?: boolean;
    /** The full header's control line and side the action's button sits on. */
    area: ActionArea;
  }

  const ctx = getAppContext();

  const engine = $derived(combat.engine as CombatEngine);
  const isGm = $derived(ctx.role === "gm");
  const can = $derived(ctx.combat.canAct(combat.id));
  /** Display name of the combatant whose turn it is; null when no turn is set or its row is absent (redacted). */
  const turnName = $derived(rows.find((r) => r.doc.id === engine.turn)?.name ?? null);
  /** Zero-based position of this combat in the switcher. */
  const position = $derived(Math.max(0, combats.findIndex((c) => c.id === combat.id)));
  /** Whether the combat has siblings on the scene; the switcher is drawn only then. */
  const multiple = $derived(combats.length > 1);
  /** The switcher's accessible name and hover text: "Encounter 1 of 2". */
  const encounterName = $derived(ctx.t("combatTracker.encounter", { n: position + 1, m: combats.length }));
  /** The turn label's text; also its hover text, since the stylesheet caps the label to two lines. */
  const turnText = $derived(engine.turn ? (turnName ? ctx.t("combatTracker.turnOf", { name: turnName }) : ctx.t("combatTracker.turn")) : ctx.t("combatTracker.noTurn"));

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
   * its combat-end effects and then deletes it, and no undo reverses that; any other combat is
   * deleted outright, as an undoable change.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the Delete encounter button
   * void deleteEncounter();
   * ```
   */
  async function deleteEncounter(): Promise<void> {
    const confirmed = await confirmDialog(ctx, {
      titleKey: "combatTracker.deleteTitle",
      messageKey: engine.turn ? "combatTracker.endBody" : "combatTracker.deleteBody",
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

  /**
   * Rolls the shared notation for every combatant the viewer may roll for: all of them for a GM,
   * the viewer's own for a player.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the Roll all button
   * rollAll();
   * ```
   */
  function rollAll(): void {
    rollFor(rollTargets(rows, isGm ? "gm" : "player", ctx.selfId));
  }

  /** The secondary actions a GM has, in the order the "More actions" menu lists them and, within a control line side, the full header draws them; empty for a player. The menu groups them as bulk rolls and ordering, then encounter-level controls, then deletion. */
  const actions = $derived.by((): HeaderAction[] => {
    if (!isGm) return [];
    const list: HeaderAction[] = [{ id: "roll-npcs", labelKey: "combatTracker.rollNpcs", icon: "userGear", run: () => rollFor(npcRollTargets(rows, ctx.selfId)), disabled: busy, area: "bottom-start" }];
    if (can.sort) list.push({ id: "sort", labelKey: "combatTracker.sort", icon: "list", run: () => void run(() => ctx.combat.sort(combat.id)), disabled: busy, area: "bottom-end" });
    list.push(
      { id: "reset-initiative", labelKey: "combatTracker.resetInitiative", icon: "reset", run: () => void resetInitiative(), disabled: busy, area: "top-start" },
      { id: "create", labelKey: "combatTracker.createEncounter", icon: "plus", run: onCreate, disabled: busy, area: "bottom-start", separatorBefore: true },
      { id: "settings", labelKey: "combatTracker.settings", icon: "gear", run: openConfiguration, disabled: false, area: "top-end" },
      { id: "delete", labelKey: "combatTracker.delete", icon: "trash", run: () => void deleteEncounter(), disabled: busy, danger: true, area: "bottom-end", separatorBefore: true },
    );
    return list;
  });

  /** Whether the full header draws its first control line: only when the switcher or a top-line action has something to show, so a player with one encounter has no empty line. */
  const hasTopLine = $derived(multiple || actions.some((a) => a.area === "top-start" || a.area === "top-end"));

  /**
   * Builds the "More actions" menu entries from {@link actions}, so each entry runs the handler and
   * takes the gating its full-header button has. The encounter's backup entries stand above Delete.
   * @returns The entries in display order; empty for a player.
   * @example
   * ```
   * // private function; not part of the public API — read when the "More actions" button is pressed
   * moreItems();
   * ```
   */
  function moreItems(): ContextMenuItem[] {
    return actions.flatMap((a): ContextMenuItem[] => {
      const item: ContextMenuItem = { id: a.id, labelKey: a.labelKey, icon: a.icon, disabled: a.disabled, danger: a.danger, separatorBefore: a.separatorBefore, action: a.run };
      // The backup entries bring the divider of the group they share with Delete.
      return a.id === "delete" ? [...backupMenuItems(ctx, combat), { ...item, separatorBefore: false }] : [item];
    });
  }

  /** The menu a right click or long press on the header opened, or `null`. */
  let headerMenu = $state<ContextMenuRequest | null>(null);
  /** The header's own menu: the encounter's backup entries and its Delete, as the "More actions" menu has them. */
  const headerTrigger = createRowMenuTriggers(
    () => moreItems().filter((item) => ["back-up", "restore", "delete"].includes(item.id)),
    (request) => (headerMenu = request),
  );

  // The menu is drawn only by the short header, so a layout switch closes it; otherwise it would
  // reappear already open when the panel shrinks again.
  $effect(() => {
    if (!short) menu = null;
  });
</script>

{#snippet actionButtons(area: ActionArea, live: boolean)}
  {#each actions.filter((a) => a.area === area) as a (a.id)}
    <IconButton svg={ICONS[a.icon]} label={live ? ctx.t(a.labelKey) : ""} testid={live ? "combat-tracker:" + a.id : undefined} danger={a.danger} disabled={a.disabled} onclick={a.run} />
  {/each}
{/snippet}

{#snippet switcher(live: boolean)}
  <span class="switcher" role={multiple ? "group" : undefined} aria-label={live && multiple ? encounterName : undefined} title={live && multiple ? encounterName : undefined}>
    {#if multiple}
      <IconButton svg={ICONS.caretLeft} label={live ? ctx.t("combatTracker.encounterPrev") : ""} testid={live ? "combat-tracker:encounter-prev" : undefined} disabled={position === 0} onclick={() => onPick(combats[position - 1].id)} />
      <span data-testid={live ? "combat-tracker:encounter" : undefined}>{ctx.t("combatTracker.encounterPosition", { n: position + 1, m: combats.length })}</span>
      <IconButton svg={ICONS.caretRight} label={live ? ctx.t("combatTracker.encounterNext") : ""} testid={live ? "combat-tracker:encounter-next" : undefined} disabled={position === combats.length - 1} onclick={() => onPick(combats[position + 1].id)} />
    {/if}
  </span>
{/snippet}

{#snippet round(live: boolean)}
  <span class="round" data-testid={live ? "combat-tracker:round" : undefined}>{ctx.t("combatTracker.combatRound", { n: engine.round })}</span>
{/snippet}

{#snippet rollAllButton(live: boolean)}
  <IconButton svg={ICONS.usersThree} label={live ? ctx.t("combatTracker.rollAllCombatants") : ""} testid={live ? "combat-tracker:roll-all" : undefined} disabled={busy} onclick={rollAll} />
{/snippet}

{#snippet turnLabel(live: boolean)}
  <span class="turn" title={live ? turnText : undefined} data-testid={live ? "combat-tracker:turn" : undefined}>{turnText}</span>
{/snippet}

{#snippet metaLine(live: boolean)}
  <div class="line meta">
    {@render turnLabel(live)}
    <label class="notation">
      <span>{ctx.t("combatTracker.notation")}</span>
      {#if live}
        <input type="text" data-testid="combat-tracker:notation" disabled={busy} bind:value={notation} />
      {:else}
        <input type="text" tabindex="-1" disabled value={notation} />
      {/if}
    </label>
  </div>
{/snippet}

{#snippet shortLine(live: boolean)}
  <div class="line short">
    {@render switcher(live)}
    {@render round(live)}
    <span class="slot end">
      {@render rollAllButton(live)}
      {#if isGm}
        {#if live}
          <RowMenuButton getItems={moreItems} label={ctx.t("combatTracker.moreActions")} outlined onOpen={(request) => (menu = request)} />
        {:else}
          <RowMenuButton getItems={() => []} label="" outlined onOpen={() => {}} />
        {/if}
      {/if}
    </span>
  </div>
{/snippet}

{#snippet fullLines(live: boolean)}
  {#if hasTopLine}
    <div class="line">
      <span class="slot start">{@render actionButtons("top-start", live)}</span>
      {@render switcher(live)}
      <span class="slot end">{@render actionButtons("top-end", live)}</span>
    </div>
  {/if}

  <div class="line">
    <span class="slot start">{@render actionButtons("bottom-start", live)}</span>
    {@render round(live)}
    <span class="slot end">
      {@render rollAllButton(live)}
      {@render actionButtons("bottom-end", live)}
    </span>
  </div>
{/snippet}

<div class="header-frame">
<header {...headerTrigger("header")}>
  {#if short}
    {@render shortLine(true)}
    {#if menu}
      <ContextMenu items={menu.items} x={menu.x} y={menu.y} onClose={() => (menu = null)} />
    {/if}
  {:else}
    {@render fullLines(true)}
  {/if}

  {@render metaLine(true)}
  {#if headerMenu}
    <ContextMenu items={headerMenu.items} x={headerMenu.x} y={headerMenu.y} onClose={() => (headerMenu = null)} />
  {/if}
</header>

<!-- A hidden, inert copy of the full layout at this header's width; its height is reported as fullHeight. The zero-height clip keeps it out of the scrollable overflow of the dock. -->
<div class="probe-clip" aria-hidden="true" inert>
  <div class="probe" bind:this={probeEl}>
    {@render fullLines(false)}
    {@render metaLine(false)}
  </div>
</div>

<!-- The same for the short layout; its height is reported as shortHeight. -->
<div class="probe-clip" aria-hidden="true" inert>
  <div class="probe short-probe" bind:this={shortProbeEl}>
    {@render shortLine(false)}
    {@render metaLine(false)}
  </div>
</div>
</div>

<style lang="scss">
  // The frame is the one flex item of the panel; it positions the measuring copy at the live header's width.
  .header-frame {
    flex: none;
    position: relative;
  }

  header {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
    // A held touch opens the header menu, so the browser's own callout must not claim the gesture.
    -webkit-touch-callout: none;
  }

  // The measuring copy takes the header's width and the full layout's natural height, and is
  // clipped to nothing so it neither shows nor extends the dock's scrollable area.
  .probe-clip {
    position: absolute;
    inset-inline: 0;
    top: 0;
    height: 0;
    overflow: hidden;
    visibility: hidden;
    pointer-events: none;
  }

  .probe {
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
  // The turn label takes its own line when it and the notation field do not fit one line. Its
  // flex basis is zero and its minimum width is 4em (about two short words), so the wrap decision
  // depends on that minimum and not on the name's length: a typical label or a long name sits beside
  // Notation, wrapping within its two lines, down to the width where 4em and Notation no longer fit
  // (about 257px); below that the label has the line to itself. Narrowing the header therefore only
  // ever adds a line to the label's row, so the header never gets shorter as it gets narrower there.
  .meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
  }

  // A long name shows two lines and is cut after them. The full text stays in the element, so
  // assistive technology reads all of it; a pointer user reads it on the title, and a touch user
  // reads it on the current-turn row, which wraps the name in full and is scrolled into view.
  .turn {
    flex: 1 1 0;
    min-width: 4em;
    // Two tight lines are shorter than the 44px notation field they sit beside, so a two-line name
    // adds nothing to the header's height.
    line-height: var(--line-height-tight);
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
  }

  // The short layout is one wrapping line: the switcher, the round counter and the Roll all and
  // "More actions" buttons wrap onto a second line when the dock is narrow.
  .short {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;

    .slot.end {
      margin-inline-start: auto;
    }

    // With one encounter the switcher is empty and takes no room, not even a gap.
    .switcher:empty {
      display: none;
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
