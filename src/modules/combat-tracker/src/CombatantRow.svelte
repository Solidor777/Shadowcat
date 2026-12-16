<script lang="ts">
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext, escapeCoordinator, ESCAPE_PRIORITY, EffectsList, Icon, ICONS, RowMenuButton, createContextMenuTrigger, confirmDialog, Select, CONTEXT_MENU_SLOP_PX, type ContextMenuItem, type ContextMenuRequest } from "@shadowcat/ui-kit";
  import { resolveConditions, resolveTokenActor, resolveTokenVisual, firstChannel, type CombatAffordances, type CombatantEngine, type CombatantGroupEngine, type FactionStance, type Resource, type TokenVisual } from "@shadowcat/core";
  import { formatResource, type Row } from "./model";
  import { combatMenuItems } from "./combatMenu";

  /** CombatantRow props. */
  interface Props {
    /** The row to render. */
    row: Row;
    /** The combat this row belongs to (for `combatId`-scoped intent calls). */
    combatId: string;
    /** Resource-registry entries, in registry order — one column per entry. */
    registry: [string, Resource][];
    /** Whether this row currently holds the turn. */
    isTurn: boolean;
    /** Advisory UI-gating affordances for the combat. */
    can: CombatAffordances;
    /** Disables every control while an intent is in flight. */
    busy: boolean;
    /** Runs an intent under the panel's shared busy/notify gate. */
    run: (fn: () => Promise<void>) => Promise<void>;
    /** The initiative-roll notation for this row's per-row roll. */
    notation: string;
    /** Starts a reorder drag from this row.
     * @param index This row's index within the visible order.
     * @param ev The originating pointer event. */
    onDragStart: (index: number, ev: PointerEvent) => void;
    /** This row's index within the visible order (passed to `onDragStart`). */
    index: number;
    /** Receives the request to open the row menu; the panel renders one `ContextMenu` for every row. */
    onMenu: (request: ContextMenuRequest) => void;
    /** Consulted when a right-click or long press fires; `false` suppresses the menu. The panel
     * passes a guard that is `false` while a reorder drag runs. */
    canOpen?: () => boolean;
    /** Whether the panel is in the compact (narrow-viewport) layout. */
    compact?: boolean;
    /** Whether the whole-session pause freezes this user's combat controls. `busy` already
     * covers the buttons that gate on it; this disables the controls that do not. */
    frozen?: boolean;
  }
  const { row, combatId, registry, isTurn, can, busy, run, notation, onDragStart, index, onMenu, canOpen, compact = false, frozen = false }: Props = $props();

  const ctx = getAppContext();
  // Reactive bridge: `ctx.documents` is a plain-callback store, not a Svelte rune (mirrors
  // CombatTrackerPanel's own `subscribeDocs`) — without it a condition applied/removed during
  // play never updates this row's glyphs.
  const subscribeDocs = createSubscriber((update) => ctx.documents.subscribe(update));

  const engine = $derived(row.doc.engine as CombatantEngine);
  const mayRoll = $derived(can.roll(row.doc.id));
  const mayEditResource = $derived(can.resource(row.doc.id));

  // The document whose embedded effects this row lists: the token (its embedded actor copy)
  // when the combatant names one, else the linked actor.
  const effectHost = $derived.by(() => {
    subscribeDocs();
    const id = row.art.tokenId ?? row.art.actorId;
    return id ? ctx.documents.get(id) : undefined;
  });

  const conditions = $derived.by(() => {
    subscribeDocs();
    if (!row.art.tokenId) return [];
    const token = ctx.documents.get(row.art.tokenId);
    return token ? resolveConditions(token, ctx.documents) : [];
  });

  // The ring colour follows the token's effective disposition (its override, else its faction's
  // stance); a combatant with no token reads as neutral.
  const disposition = $derived.by((): FactionStance => {
    subscribeDocs();
    const token = row.art.tokenId ? ctx.documents.get(row.art.tokenId) : undefined;
    return (token && resolveTokenActor(token, ctx.documents)?.disposition) || "neutral";
  });

  // The portrait is the token's resolved image (the render boundary's `resolveTokenVisual`), else
  // the linked actor's own image; any other visual kind draws the default token glyph.
  /** Shape of an actor's `engine` band, narrowed to its portrait visual. */
  interface ActorVisualShape {
    /** The actor's own token visual, when it declares one. */
    visual?: TokenVisual;
  }

  const portraitAsset = $derived.by((): string | null => {
    subscribeDocs();
    if (row.art.tokenId) {
      const token = ctx.documents.get(row.art.tokenId);
      const visual = token ? resolveTokenVisual(token, ctx.documents) : null;
      return visual?.kind === "image" ? visual.asset : null;
    }
    const visual = row.art.actorId ? (ctx.documents.get(row.art.actorId)?.engine as ActorVisualShape | undefined)?.visual : undefined;
    return visual?.kind === "image" ? visual.asset : null;
  });

  // The combat's groups, for the group picker and the menu's Group entry.
  const groupDocs = $derived.by(() => {
    subscribeDocs();
    return ctx.combat.groups(combatId);
  });
  /** Whether the group picker shows under the row. */
  let groupOpen = $state(false);
  /** The picker's wrapper, for the outside-press and focus-out checks. */
  let groupPick = $state<HTMLElement | null>(null);

  // The picker closes with Escape, on a press outside it and its listbox, and when the combat's last
  // group is deleted. The listbox is a popover under the document body, so it counts as inside.
  $effect(() => {
    if (!groupOpen) return;
    if (groupDocs.length === 0) {
      groupOpen = false;
      return;
    }
    const disposeEscape = escapeCoordinator.register(ESCAPE_PRIORITY.MENU, () => (groupOpen = false));
    /**
     * Closes the picker on a press outside its wrapper and the listbox.
     * @param e The pointerdown event.
     * @example
     * ```
     * // private function; installed as a capture listener while the picker is open
     * declare const e: PointerEvent;
     * declare function onPress(e: PointerEvent): void;
     * onPress(e);
     * ```
     */
    function onPress(e: PointerEvent): void {
      const target = e.target as Element | null;
      if (target && (groupPick?.contains(target) || target.closest(".sc-popover"))) return;
      groupOpen = false;
    }
    document.addEventListener("pointerdown", onPress, true);
    return () => {
      disposeEscape();
      document.removeEventListener("pointerdown", onPress, true);
    };
  });

  /**
   * Closes the picker when focus moves to an element outside its wrapper and the listbox (Tab out).
   * @param e The focusout event; `relatedTarget` is the element gaining focus.
   * @example
   * ```
   * // private function; wired to the picker wrapper's onfocusout
   * declare const e: FocusEvent;
   * onGroupFocusOut(e);
   * ```
   */
  function onGroupFocusOut(e: FocusEvent): void {
    const next = e.relatedTarget as Element | null;
    if (next && !groupPick?.contains(next) && !next.closest(".sc-popover")) groupOpen = false;
  }

  /**
   * Moves this row's combatant into the chosen group, or out of every group for the empty value,
   * and closes the picker.
   * @param picked The chosen group document id, or `""` for no group.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the group picker
   * pickGroup("group-1");
   * ```
   */
  function pickGroup(picked: string): void {
    ctx.combat.setGroup(row.doc.id, picked === "" ? null : picked);
    groupOpen = false;
  }

  const isHidden = $derived(row.doc.permissions.default === "none");

  // Every entry but Update writes to the combat, so the panel's busy flag (which includes the
  // session pause) disables them; opening the sheet stays available.
  const menuItems = $derived(
    combatMenuItems(
      row,
      { gm: can.edit, owner: mayRoll, isTurn, hasGroups: groupDocs.length > 0 },
      { update: openSheet, clear: clearInitiative, reroll: rollOne, remove: () => void remove(), group: () => (groupOpen = true) },
    ).map((item): ContextMenuItem => {
      if (item.id === "update") return item;
      // The turn-holder's Remove explains itself; every other busy-disabled entry has no reason to give.
      const reason = item.id === "remove" && isTurn ? ctx.t("combatTracker.removeTurnHint") : undefined;
      return { ...item, disabled: item.disabled || busy, reason };
    }),
  );

  // One trigger per row: its long-press timer must survive re-renders.
  const trigger = createContextMenuTrigger({
    getItems: () => menuItems,
    onOpen: (request) => onMenu(request),
    canOpen: () => (canOpen ? canOpen() : true),
  });

  /** The pointerdown that may become a whole-row drag, held until the pointer travels past the slop. */
  let pendingDrag: PointerEvent | null = null;

  /**
   * Arms the context-menu hold on touch and, for a mouse or pen press on the row's own surface,
   * remembers the press so a later move can start the reorder drag. A press on a control never
   * starts a drag, and a touch drag starts from the grip only.
   * @param e The row's `pointerdown`.
   * @example
   * ```
   * // private function; not part of the public API — wired to the row's pointerdown
   * declare const e: PointerEvent;
   * onRowPointerDown(e);
   * ```
   */
  function onRowPointerDown(e: PointerEvent): void {
    trigger.onpointerdown(e);
    pendingDrag = null;
    if (!can.edit || frozen || e.pointerType === "touch" || e.button !== 0) return;
    if ((e.target as Element).closest("button, input, a, select, textarea")) return;
    pendingDrag = e;
  }

  /**
   * Starts the reorder drag once a held mouse or pen press has travelled past the slop; also
   * disarms the touch menu hold on the same travel.
   * @param e The row's `pointermove`.
   * @example
   * ```
   * // private function; not part of the public API — wired to the row's pointermove
   * declare const e: PointerEvent;
   * onRowPointerMove(e);
   * ```
   */
  function onRowPointerMove(e: PointerEvent): void {
    trigger.onpointermove(e);
    if (!pendingDrag) return;
    if (Math.hypot(e.clientX - pendingDrag.clientX, e.clientY - pendingDrag.clientY) <= CONTEXT_MENU_SLOP_PX) return;
    const start = pendingDrag;
    pendingDrag = null;
    onDragStart(index, start);
  }

  /**
   * Ends a pending press without a drag and disarms the touch menu hold.
   * @param e The row's `pointerup` or `pointercancel`.
   * @example
   * ```
   * // private function; not part of the public API — wired to the row's pointerup and pointercancel
   * declare const e: PointerEvent;
   * onRowPointerEnd(e);
   * ```
   */
  function onRowPointerEnd(e: PointerEvent): void {
    trigger.onpointerup(e);
    pendingDrag = null;
  }

  // Spread rather than inline attributes: the row is a pointer surface, not a control, so the
  // handlers carry no role.
  const rowHandlers = {
    oncontextmenu: trigger.oncontextmenu,
    onpointerdown: onRowPointerDown,
    onpointermove: onRowPointerMove,
    onpointerup: onRowPointerEnd,
    onpointercancel: onRowPointerEnd,
  };

  /**
   * Opens the row's own sheet: the token it names, else its linked actor. A no-op event row
   * (no token/actor) leaves the click without effect.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the row's name button
   * openSheet();
   * ```
   */
  function openSheet(): void {
    if (row.art.tokenId) ctx.openDocument({ tokenId: row.art.tokenId });
    else if (row.art.actorId) ctx.openDocument({ docId: row.art.actorId });
  }

  /**
   * Writes this row's initiative from the input's text, clearing it (`null`) on a blank or
   * non-finite value.
   * @param value The initiative input's raw text.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the initiative input
   * setInitiative("14");
   * ```
   */
  function setInitiative(value: string): void {
    const n = value === "" ? null : Number(value);
    ctx.combat.setInitiative(row.doc.id, Number.isFinite(n) ? n : null);
  }

  /**
   * Rolls this row's own initiative notation, posted to the first channel {@link firstChannel}
   * resolves. A no-op with a warning notice when no channel exists.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the row's roll button
   * rollOne();
   * ```
   */
  function rollOne(): void {
    const channel = firstChannel(ctx.documents);
    if (!channel) {
      ctx.notify(ctx.t("combatTracker.noChannel"), "warning");
      return;
    }
    void run(() => ctx.combat.roll(combatId, channel, [{ combatant_id: row.doc.id, notation }]));
  }

  /**
   * Toggles this row's hidden state (`permissions.default` between `none` and readable).
   * @example
   * ```
   * // private function; not part of the public API — invoked from the row's hide/reveal button
   * toggleHidden();
   * ```
   */
  function toggleHidden(): void {
    ctx.combat.setHidden(row.doc.id, row.doc.permissions.default !== "none");
  }

  /**
   * Toggles this row's defeated state; the turn walk skips a defeated combatant.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the row's defeated button
   * toggleDefeated();
   * ```
   */
  function toggleDefeated(): void {
    ctx.combat.setDefeated(row.doc.id, !engine.defeated);
  }

  /**
   * Removes this row's combatant from the combat after a confirmation. Inert on the row holding
   * the turn and while the session pause freezes combat controls.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the menu's Remove entry
   * void remove();
   * ```
   */
  async function remove(): Promise<void> {
    if (isTurn || frozen) return;
    const confirmed = await confirmDialog(ctx, {
      titleKey: "combatTracker.removeTitle",
      messageKey: "combatTracker.removeBody",
      confirmLabelKey: "combatTracker.remove",
      cancelLabelKey: "combatTracker.cancel",
      danger: true,
    });
    if (!confirmed) return;
    void run(async () => {
      ctx.combat.removeCombatant(combatId, row.doc.id);
    });
  }

  /**
   * Clears this row's initiative score.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the menu's Clear entry
   * clearInitiative();
   * ```
   */
  function clearInitiative(): void {
    ctx.combat.clearInitiative(combatId, [row.doc.id]);
  }

  /**
   * Applies a relative change to one of this row's resources.
   * @param key The resource-registry key being adjusted.
   * @param amount The signed delta to apply.
   * @example
   * ```
   * // private function; not part of the public API — invoked from a resource's +/− buttons
   * resourceDelta("movement", -1);
   * ```
   */
  function resourceDelta(key: string, amount: number): void {
    void run(() => ctx.combat.modifyResource(combatId, row.doc.id, key, { kind: "delta", amount }));
  }

  /**
   * Sets one of this row's resources to an absolute value.
   * @param key The resource-registry key being set.
   * @param value The new absolute value.
   * @example
   * ```
   * // private function; not part of the public API — invoked from a resource's number input
   * resourceSet("movement", 2);
   * ```
   */
  function resourceSet(key: string, value: number): void {
    void run(() => ctx.combat.modifyResource(combatId, row.doc.id, key, { kind: "set", value }));
  }
</script>

<div class="row" class:turn={isTurn} class:defeated={engine.defeated} class:greyed={isHidden} class:compact class:grouped={row.group !== null} style:--group-color={row.group?.color ?? undefined} title={row.group?.name} aria-current={isTurn ? "true" : undefined} data-testid={"combat-tracker:row-" + row.doc.id} {...rowHandlers}>
  {#if can.edit}
    <button type="button" class="drag-handle" disabled={frozen} aria-label={ctx.t("combatTracker.dragHandle")} onpointerdown={(e) => onDragStart(index, e)}><Icon svg={ICONS.grip} /></button>
  {/if}

  {#if row.kind === "event"}
    <span class="art" aria-hidden="true"><Icon svg={ICONS.announce} /></span>
  {:else}
    <span class={"portrait ring-" + disposition} aria-hidden="true">
      {#if portraitAsset}
        <img src={ctx.assets.url(portraitAsset)} alt="" draggable="false" />
      {:else}
        <Icon svg={ICONS.defaultToken} />
      {/if}
    </span>
  {/if}

  <div class="identity">
    <button type="button" class="name btn-ghost" onclick={openSheet}>{row.name ?? ctx.t("combatTracker.unnamed")}</button>
    <span class="marks">
      {#if can.edit}
        <button type="button" class="toggle btn-ghost" data-testid={"combat-tracker:hide-" + row.doc.id} aria-pressed={isHidden} aria-label={ctx.t("combatTracker.setHidden")} title={ctx.t("combatTracker.setHidden")} disabled={frozen} onclick={toggleHidden}><Icon svg={ICONS.eyeSlash} /></button>
      {/if}
      {#if row.kind === "actor" && (can.edit || mayEditResource)}
        <button type="button" class="toggle btn-ghost" data-testid={"combat-tracker:defeated-" + row.doc.id} aria-pressed={engine.defeated} aria-label={ctx.t("combatTracker.markDefeated")} title={ctx.t("combatTracker.markDefeated")} disabled={busy} onclick={toggleDefeated}><Icon svg={ICONS.skull} /></button>
      {/if}
      {#if row.kind === "actor"}
        {#each conditions as c (c.id)}
          <span class="glyph" title={c.name}>{c.icon}</span>
        {/each}
        <EffectsList host={effectHost} anchor={row.doc.id} compact />
      {/if}
    </span>
  </div>

  {#if row.kind === "event"}
    <span class="lifespan">{#if engine.kind.type === "event" && engine.kind.lifespan !== null}{engine.kind.lifespan}{:else}<Icon svg={ICONS.infinity} label={ctx.t("combatTracker.lifespanUnlimited")} />{/if}</span>
    {#if engine.kind.type === "event" && engine.kind.message}
      <span class="message">{engine.kind.message}</span>
    {/if}
  {:else}
    {#if registry.length > 0}
      {@const key = registry[0][0]}
      {@const resource = registry[0][1]}
      {@const view = row.view?.resources?.[key]}
      <span class="resource" data-testid={"combat-tracker:resource-" + key} title={view?.error ?? undefined}>
        <span class="resource-name">{resource.name}</span>
        {#if row.view === null}
          <!-- No resolved frame yet: the slot stays empty. -->
        {:else if view?.error}
          <Icon svg={ICONS.warning} label={ctx.t("combatTracker.resourceError")} />
        {:else if resource.binding.kind === "tracked" && mayEditResource}
          <button type="button" class="step btn-ghost" disabled={busy} aria-label={ctx.t("combatTracker.resourceDecrease")} title={ctx.t("combatTracker.resourceDecrease")} onclick={() => resourceDelta(key, -1)}><Icon svg={ICONS.minus} /></button>
          <input type="number" class="box" aria-label={resource.name} disabled={frozen} value={view?.current ?? ""} onchange={(e) => resourceSet(key, Number((e.currentTarget as HTMLInputElement).value))} />
          <button type="button" class="step btn-ghost" disabled={busy} aria-label={ctx.t("combatTracker.resourceIncrease")} title={ctx.t("combatTracker.resourceIncrease")} onclick={() => resourceDelta(key, 1)}><Icon svg={ICONS.plus} /></button>
        {:else}
          <span class="box">{formatResource(view)}</span>
        {/if}
      </span>
    {/if}

    {#if can.edit || mayEditResource}
      <input type="number" class="box" aria-label={ctx.t("combatTracker.initiative")} disabled={frozen} value={engine.initiative ?? ""}
        onchange={(e) => setInitiative((e.currentTarget as HTMLInputElement).value)} />
    {:else if !(engine.initiative === null && mayRoll)}
      <span class="box">{engine.initiative ?? ""}</span>
    {/if}
    {#if engine.initiative === null && mayRoll}
      <button type="button" class="roll btn-ghost" data-testid={"combat-tracker:roll-" + row.doc.id} aria-label={ctx.t("combatTracker.roll")} title={ctx.t("combatTracker.roll")} disabled={busy} onclick={rollOne}><Icon svg={ICONS.dice} /></button>
    {/if}
    {#if engine.tiebreak}
      <sub>{engine.tiebreak}</sub>
    {/if}
  {/if}

  {#if menuItems.length > 0}
    <RowMenuButton getItems={() => menuItems} label={ctx.t("combatTracker.rowActions")} onOpen={(request) => onMenu(request)} />
  {/if}

  {#if groupOpen && can.edit}
    <div class="group-pick" bind:this={groupPick} onfocusout={onGroupFocusOut}>
      <Select
        label={ctx.t("combatTracker.group")}
        options={[{ value: "", label: ctx.t("combatTracker.groupNone") }, ...groupDocs.map((g) => ({ value: g.id, label: (g.engine as CombatantGroupEngine).name }))]}
        value={engine.group ?? ""}
        onchange={pickGroup}
        testid={"combat-tracker:group-select-" + row.doc.id}
      />
    </div>
  {/if}
</div>

<style lang="scss">
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--gap-group);
    min-width: 0;
    padding: var(--space-1);
    // A mouse press-and-move on the row starts the reorder drag, so the row never starts a text selection.
    -webkit-user-select: none;
    user-select: none;

    // WebKit refuses typing into an input under a user-select: none ancestor, so the number boxes opt back in.
    input {
      -webkit-user-select: text;
      user-select: text;
    }

    // The group picker takes the line under the row's controls.
    .group-pick {
      flex: 1 1 100%;
    }

    // The identity column (name over the toggles) claims the first line's free width; the numbers and menu wrap beneath it instead of widening the row past its panel.
    .identity {
      display: flex;
      flex-direction: column;
      flex: 1 1 8em;
      min-width: 0;
    }

    .name {
      align-self: flex-start;
      max-width: 100%;
      overflow-wrap: anywhere;
      text-align: start;
    }

    .marks {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--space-1);
    }

    // The 2px ring is the portrait's own border, drawn in the token's disposition colour.
    .portrait {
      display: inline-flex;
      flex: none;
      align-items: center;
      justify-content: center;
      box-sizing: border-box;
      width: 32px;
      height: 32px;
      overflow: hidden;
      border: 2px solid var(--ring, var(--border));
      border-radius: 50%;
      color: var(--text-muted);

      img {
        width: 100%;
        height: 100%;
        object-fit: cover;
      }
    }
    .ring-friendly {
      --ring: var(--success);
    }
    .ring-neutral {
      --ring: var(--warning);
    }
    .ring-hostile {
      --ring: var(--danger);
    }

    .resource {
      display: inline-flex;
      align-items: center;
      gap: var(--space-1);
    }
    .resource-name {
      color: var(--text-muted);
    }

    // The number boxes (resource, initiative) share one width, so a column of rows lines up.
    .box {
      width: 3.5em;
      min-width: 0;
      text-align: center;
    }

    // A pressed toggle reads as the state it names.
    .toggle[aria-pressed="true"] {
      color: var(--accent);
    }

    // The resource steppers sit tight against the box; a fine pointer keeps them narrow.
    .step {
      min-width: 0;
      padding-inline: var(--space-1);
    }

    // A coarse pointer gets a square touch target on each icon toggle, stepper and the roll button.
    @media (pointer: coarse) {
      .toggle,
      .step,
      .roll {
        min-width: var(--input-height-coarse);
      }
    }

    // The 32px height floor applies to a fine pointer only: a scoped min-height outranks the global coarse-pointer rule, which sets the touch size.
    @media (pointer: fine) {
      .drag-handle,
      button,
      input:where(:not([type="checkbox"], [type="radio"])) {
        min-height: 32px;
      }
    }
    .drag-handle {
      min-width: 44px;
    }

    &.grouped {
      border-inline-end: 4px solid var(--group-color, var(--text-primary));
    }

    &.turn {
      background: var(--surface-raised);
      border-inline-start: 2px solid var(--accent);
    }

    &.greyed {
      opacity: 0.55;
    }

    &.defeated .name {
      opacity: 0.5;
      text-decoration: line-through;
    }

    &.compact {
      button,
      input:where(:not([type="checkbox"], [type="radio"])) {
        min-height: 44px;
      }
    }
  }
</style>
