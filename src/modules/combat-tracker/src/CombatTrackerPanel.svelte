<script lang="ts">
  import { onMount } from "svelte";
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext, createArrowGroup, scrollFade, type NoticeHandle, sizeClass, ContextMenu, type ContextMenuRequest } from "@shadowcat/ui-kit";
  import { createDragController, resolveTokenActor, dropIndex, sessionFreezes, SessionPausedError, type DropResult, type WireDocument, type ResourceRegistryEngine, type Resource } from "@shadowcat/core";
  import type { TurnBadge } from "./turnBadge";
  import { rowsFor, moveInOrder, type Row } from "./model";
  import CombatHeader from "./CombatHeader.svelte";
  import CombatBottomBar from "./CombatBottomBar.svelte";
  import CombatantRow from "./CombatantRow.svelte";
  import AddCombatants from "./AddCombatants.svelte";
  import GroupList from "./GroupList.svelte";

  /** CombatTrackerPanel props. */
  interface Props {
    /** The badge instance bound on mount — passed as a contribution prop so the same instance
     * the panel-tab chrome reads is the one this panel binds identity to. */
    badge: TurnBadge;
  }
  const { badge }: Props = $props();

  /** Shape of `CombatEngine`'s `order` field, narrowed for the reorder helpers. */
  type CombatOrderShape = {
    /** The combat's turn-order sequence of combatant document ids. */
    order: string[];
  };
  /** Shape of `CombatEngine`'s `turn` field, narrowed for the current-row highlight. */
  type CombatTurnShape = {
    /** Whether the combat's clock is running. */
    active: boolean;
    /** The combatant id whose turn is current, or `null` outside an active turn. */
    turn: string | null;
  };

  const ctx = getAppContext();

  // Reactive bridge: every reactive read below calls subscribe() so it re-resolves once the
  // resync stream populates the store after mount (the GameSettingsPanel/ConditionsPanel
  // pattern — a plain document-store read registers no dependency in Svelte 5's runes system).
  const subscribeDocs = createSubscriber((update) => ctx.documents.subscribe(update));
  const subscribeResolved = createSubscriber((update) => ctx.combat.subscribe(update));

  /**
   * Resolves a token or actor document id to its readable name. A token reads through its
   * effective actor (linked or embedded, with overrides) before its own envelope name; an actor
   * reads its envelope name. `null` when the document is absent, unnamed or redacted.
   * @param id A token or actor document id.
   * @returns The readable name, or `null`.
   * @example
   * ```
   * // private function; not part of the public API — passed to rowsFor and the turn notice
   * nameOf("token-1");
   * ```
   */
  function nameOf(id: string): string | null {
    const doc = ctx.documents.get(id);
    if (!doc) return null;
    if (doc.doc_type === "token") return resolveTokenActor(doc, ctx.documents)?.name ?? doc.name;
    return doc.name;
  }

  /** The own-turn notice while it is showing, so the turn ending can close it. */
  let ownTurnNotice: NoticeHandle | null = null;

  /**
   * Posts the own-turn notice, naming the combatant when a name resolves.
   * @param combatantId The combatant whose turn started.
   * @example
   * ```
   * // private function; not part of the public API — the badge's own-turn notifier
   * notifyOwnTurn("combatant-1");
   * ```
   */
  function notifyOwnTurn(combatantId: string): void {
    const row = rowsFor(
      [ctx.documents.get(combatantId)].filter((d): d is WireDocument => d !== undefined),
      { combats: [] },
      [],
      nameOf,
    )[0];
    ownTurnNotice?.dismiss();
    ownTurnNotice = ctx.notify(row?.name ? ctx.t("combatTracker.yourTurnNamed", { name: row.name }) : ctx.t("combatTracker.yourTurn"), "info");
  }

  onMount(() => {
    badge.bind(
      (combatantId) => ctx.documents.get(combatantId)?.owner === ctx.selfId && ctx.role !== "gm",
      notifyOwnTurn,
      () => {
        ownTurnNotice?.dismiss();
        ownTurnNotice = null;
      },
    );
  });

  const combats = $derived.by((): WireDocument[] => {
    subscribeDocs();
    return ctx.viewedSceneId ? ctx.combat.combatsFor(ctx.viewedSceneId) : [];
  });

  let selectedId = $state<string | null>(null);

  // The active combat, else the first, is the default selection — relying on CombatApi.combatsFor's
  // own documented active-first ordering rather than re-deriving it here; a manual pick persists
  // until the combat set changes shape again (mirrors GameSettingsPanel's scene-selection pattern).
  const selectedCombat = $derived.by((): WireDocument | undefined => combats.find((c) => c.id === selectedId) ?? combats[0]);

  const rows = $derived.by((): Row[] => {
    subscribeDocs();
    subscribeResolved();
    if (!selectedCombat) return [];
    return rowsFor(ctx.combat.combatants(selectedCombat.id), ctx.combat.resolved, ctx.combat.groups(selectedCombat.id), nameOf);
  });

  const groups = $derived.by((): WireDocument[] => {
    subscribeDocs();
    return selectedCombat ? ctx.combat.groups(selectedCombat.id) : [];
  });

  const registry = $derived.by((): [string, Resource][] => {
    subscribeDocs();
    const doc = ctx.documents.query("resource-registry")[0];
    const eng = doc?.engine as ResourceRegistryEngine | undefined;
    return Object.entries(eng?.resources ?? {}).sort(([, a], [, b]) => a.order - b.order);
  });

  const can = $derived.by(() => (selectedCombat ? ctx.combat.canAct(selectedCombat.id) : null));
  // The whole-session pause refuses a non-GM's combat intents and combat-document writes, so every
  // control that issues one is disabled; opening a combatant's sheet stays available.
  const frozen = $derived.by((): boolean => {
    subscribeDocs();
    return sessionFreezes(ctx.documents, ctx.role);
  });
  const compact = $derived(sizeClass() === "compact");

  let busy = $state(false);
  let notation = $state("1d20");

  /** Runs `fn` under the panel's busy flag, surfacing a rejection through `ctx.notify`. Passed
   * down to the header/rows so every intent call shares one busy gate.
   * @param fn The async intent call to run.
   * @example
   * ```
   * // private function; not part of the public API — invoked from every intent-dispatching
   * // control this panel and its children own
   * void run(async () => {});
   * ```
   */
  async function run(fn: () => Promise<void>): Promise<void> {
    busy = true;
    try {
      await fn();
    } catch (e) {
      ctx.notify(
        e instanceof SessionPausedError ? ctx.t("intent.rejected.paused") : e instanceof Error ? e.message : String(e),
        "warning",
      );
    } finally {
      busy = false;
    }
  }

  /**
   * Creates a combat on the currently viewed scene. A no-op when no scene is viewed.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the "Create" button
   * create();
   * ```
   */
  function create(): void {
    const sceneId = ctx.viewedSceneId;
    if (!sceneId) return;
    void run(async () => {
      ctx.combat.createCombat(sceneId);
    });
  }

  // Reorder: a pointer drag over the row elements, plus Alt+ArrowUp/Down on a focused row. Both
  // paths compute the same `moveInOrder` result and dispatch ONE `reorder` call. Row elements are
  // tracked by id through a `use:` action rather than `bind:this` on an array index — Svelte 5
  // treats `bind:this={arr[i]}` inside a keyed `{#each}` as a non-reactive binding, since the
  // array index is not itself a stable reactive target as rows reorder.
  const rowEls = new Map<string, HTMLElement>();
  /** `use:` action registering `node` under `id` for the reorder drag's geometry lookup.
   * @param node The row's root element.
   * @param id The row's combatant document id.
   * @returns A teardown removing the registration on unmount.
   * @example
   * ```svelte
   * <div use:trackRow={row.doc.id}></div>
   * ```
   */
  function trackRow(node: HTMLElement, id: string): {
    /** Removes `id`'s registration on unmount. */
    destroy: () => void;
  } {
    rowEls.set(id, node);
    return { destroy: () => rowEls.delete(id) };
  }
  let hover = $state<DropResult | null>(null);
  // The one open row menu: every row reports its request here, so a single `ContextMenu` serves all rows.
  let rowMenu = $state<ContextMenuRequest | null>(null);
  const drag = createDragController({
    axis: "vertical",
    snapToNearest: true,
    getTargets: () => rows.map((r) => ({ id: r.doc.id, rect: () => rowEls.get(r.doc.id)?.getBoundingClientRect() ?? new DOMRect() })),
    onHover: (result) => (hover = result),
    onDrop: (result) => {
      if (!result.over || result.placement === "into") return;
      const ids = rows.map((r) => r.doc.id);
      const from = ids.indexOf(result.dragged);
      const to = dropIndex(ids, result.dragged, result.over, result.placement);
      if (to !== null && to !== from) dispatchReorder(from, to);
    },
  });

  /**
   * Computes the reordered turn sequence via `moveInOrder` and dispatches the one `reorder`
   * intent both the pointer-drag and keyboard paths share. A no-op with no selected combat or
   * without edit capability.
   * @param from The row's index before the move.
   * @param to The row's index after the move.
   * @example
   * ```
   * // private function; not part of the public API — invoked from onDragStart/onRowKeydown
   * dispatchReorder(0, 2);
   * ```
   */
  function dispatchReorder(from: number, to: number): void {
    if (!selectedCombat || !can?.edit) return;
    const engine = selectedCombat.engine as CombatOrderShape;
    ctx.combat.reorder(selectedCombat.id, moveInOrder(engine.order, from, to));
  }

  /**
   * Begins a pointer-drag reorder on the row at `index`; the shared drag controller tracks the
   * pointer on `window` until release, at which point the computed move (if any) dispatches via
   * {@link dispatchReorder}. A no-op without edit capability.
   * @param index The dragged row's index.
   * @param ev The originating `pointerdown` event.
   * @example
   * ```
   * // private function; not part of the public API — invoked from a row's pointerdown handler
   * declare const event: PointerEvent;
   * onDragStart(0, event);
   * ```
   */
  function onDragStart(index: number, ev: PointerEvent): void {
    if (!can?.edit || frozen) return;
    drag.beginDrag(rows[index].doc.id, ev);
  }

  /**
   * Alt+ArrowUp/Down keyboard reorder on the row at `index`, dispatching the same
   * {@link dispatchReorder} the pointer-drag path uses. A no-op without edit capability, without
   * the Alt modifier, or at either end of the order.
   * @param index The focused row's index.
   * @param ev The originating `keydown` event.
   * @example
   * ```
   * // private function; not part of the public API — invoked from a row's keydown handler
   * declare const event: KeyboardEvent;
   * onRowKeydown(0, event);
   * ```
   */
  function onRowKeydown(index: number, ev: KeyboardEvent): void {
    if (!can?.edit || !ev.altKey || frozen) return;
    if (ev.key === "ArrowUp" && index > 0) {
      ev.preventDefault();
      dispatchReorder(index, index - 1);
    } else if (ev.key === "ArrowDown" && index < rows.length - 1) {
      ev.preventDefault();
      dispatchReorder(index, index + 1);
    }
  }

  /** The scroll region holding the rows while the header and bottom bar stay pinned. */
  let bodyEl = $state<HTMLElement | null>(null);
  /** The panel root, whose height decides the layout. */
  let rootEl = $state<HTMLElement | null>(null);
  /** The height, in px, the full header takes at the panel's width, reported by the header's full-layout measuring copy. */
  let fullHeaderHeight = $state(0);
  /** The height, in px, the short header takes at the panel's width, reported by the header's short-layout measuring copy. */
  let shortHeaderHeight = $state(0);
  /** Whether the full header and two rows of the list do not fit the panel's height; the header then moves its secondary controls into a menu. */
  let short = $state(false);
  /** Whether even the short header and the list's one-row minimum do not fit the panel's height; the whole tracker then scrolls as one column. */
  let column = $state(false);
  /** The row list element: the arrow-key group's root and the source of the real row heights the layout choice reads. */
  let listEl = $state<HTMLElement | null>(null);
  const currentTurn = $derived((selectedCombat?.engine as CombatTurnShape | undefined)?.turn ?? null);
  // Scrolls the current-turn row into whichever element is the scroll region (the root in the
  // column layout, the rows region otherwise) whenever the turn or the layout changes, so a short
  // dock still shows whose turn it is. Only that element's own scrollTop moves: scrollIntoView
  // would also scroll the dock and push the header or bottom bar out of view.
  $effect(() => {
    const region = column ? rootEl : bodyEl;
    const row = currentTurn === null ? undefined : rowEls.get(currentTurn);
    if (region === null || row === undefined) return;
    const regionRect = region.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    if (rowRect.top < regionRect.top || rowRect.bottom > regionRect.bottom) region.scrollTop += rowRect.top - regionRect.top;
  });

  /**
   * The height, in px, the first `count` rendered rows of the list take with the gaps between them.
   * A row not rendered yet (fewer rows than `count`, or none) counts as `minimum`, the list
   * region's minimum height.
   * @param list The row list element, or `null` before it is bound.
   * @param count How many rows to add up.
   * @param minimum The height a missing row counts as.
   * @returns The summed height of the `count` rows and the gaps between them.
   * @example
   * ```
   * // private function; not part of the public API — read by the layout-fit effect
   * declare const list: HTMLElement;
   * rowsHeight(list, 2, 44);
   * ```
   */
  function rowsHeight(list: HTMLElement | null, count: number, minimum: number): number {
    const gap = list === null ? 0 : parseFloat(getComputedStyle(list).rowGap) || 0;
    let total = 0;
    for (let i = 0; i < count; i += 1) {
      const row = list?.children[i];
      total += (row === undefined ? minimum : row.getBoundingClientRect().height) + (i > 0 ? gap : 0);
    }
    return total;
  }

  // A CSS container query cannot move buttons into a menu or change what scrolls, so the layout is
  // chosen by measurement. The full header needs two rows beside it at the height they really take
  // (the list region's minimum height stands in for a row that is not rendered), else the menu
  // layout takes over. The short header needs only the list region's minimum height (one 44px row
  // partly visible, the list scrolling), else the whole panel scrolls as one column; a tall real
  // row (a touch row is about 148px) therefore never forces the column layout. Each comparison adds
  // the other in-flow children (the paused notice, the bottom bar) and the gaps between them. The
  // inputs are the panel's own box, the two width-dependent copies, the rows (which have the same
  // width in every layout) and children that do not depend on the layout, so the comparison reads
  // the same inputs in every layout. The one exception is the scroll bar the column layout adds: it
  // narrows the width the header copies and the rows measure at, which keeps or raises their heights,
  // so a layout choice can keep itself but never reverses itself. The first read, every observer callback
  // and every change of the row set run the same comparison; the list and each row are observed, so
  // a row that is added, removed or resized re-runs it.
  $effect(() => {
    const root = rootEl;
    const list = listEl;
    const fullHeight = fullHeaderHeight;
    const shortHeight = shortHeaderHeight;
    // Re-measure when the paused notice, the selected combat's controls or the row set come or go.
    void frozen;
    void selectedCombat;
    void rows;
    if (root === null || typeof ResizeObserver === "undefined") return;
    const update = (): void => {
      const height = root.getBoundingClientRect().height;
      // A zero height is a hidden or unmeasured panel, which keeps the full header.
      if (height <= 0 || fullHeight <= 0 || shortHeight <= 0) {
        short = false;
        column = false;
        return;
      }
      const style = getComputedStyle(root);
      const gap = parseFloat(style.rowGap) || 0;
      let minimum = 0;
      let others = 0;
      let count = 1;
      for (const child of root.children) {
        const childStyle = getComputedStyle(child);
        // The header frame is counted by the header copies' heights; hidden children take no space; the
        // transient busy indicator is skipped so an intent in flight does not flip the layout.
        if (child.classList.contains("header-frame") || child.tagName === "SPAN" || childStyle.display === "none") continue;
        if (child.classList.contains("body")) minimum = parseFloat(childStyle.minHeight) || 0;
        else others += child.getBoundingClientRect().height;
        count += 1;
      }
      const twoRows = rowsHeight(list, 2, minimum);
      const gaps = gap * (count - 1);
      column = height < shortHeight + others + minimum + gaps;
      short = column || height < fullHeight + others + twoRows + gaps;
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(root);
    for (const child of root.children) observer.observe(child);
    if (list !== null) {
      observer.observe(list);
      for (const row of list.children) observer.observe(row);
    }
    return () => observer.disconnect();
  });

  // The row list is one Tab stop: arrow keys move between the rows' name buttons.
  $effect(() => {
    const list = listEl;
    if (list === null) return;
    return createArrowGroup({ getItems: () => [...list.querySelectorAll<HTMLElement>(".name")], orientation: "vertical" }).attach(list);
  });
</script>

<section class="combat-tracker" class:compact class:column bind:this={rootEl} use:scrollFade aria-label={ctx.t("combatTracker.title")}>
  <h2 class="panel-title">{ctx.t("combatTracker.title")}</h2>
  {#if frozen}
    <p role="status" data-testid="combat-tracker:paused" title={ctx.t("combatTracker.paused")}>{ctx.t("combatTracker.paused")}</p>
  {/if}

  {#if selectedCombat && can}
    <p data-testid="combat-tracker:selected" hidden>{selectedCombat.id}</p>
    <CombatHeader combat={selectedCombat} {rows} busy={busy || frozen} {run} bind:notation {combats} onPick={(id) => (selectedId = id)} onCreate={create} {short} bind:fullHeight={fullHeaderHeight} bind:shortHeight={shortHeaderHeight} />
    <div class="body" bind:this={bodyEl} use:scrollFade>
      <div class="rows" class:compact bind:this={listEl}>
        {#each rows as row, i (row.doc.id)}
          <div class="row-wrap" class:stacked={compact} class:drop-before={hover?.over === row.doc.id && hover.placement === "before"} class:drop-after={hover?.over === row.doc.id && hover.placement === "after"} use:trackRow={row.doc.id} onkeydown={(e) => onRowKeydown(i, e)} role="presentation">
            <CombatantRow {row} combatId={selectedCombat.id} {registry} isTurn={(selectedCombat.engine as CombatTurnShape).turn === row.doc.id} running={(selectedCombat.engine as CombatTurnShape).active} {can} busy={busy || frozen} {frozen} {run} {notation} {onDragStart} index={i} onMenu={(request) => (rowMenu = request)} canOpen={() => drag.dragging === null} {compact} />
          </div>
        {/each}
      </div>
      {#if rowMenu}
        <ContextMenu items={rowMenu.items} x={rowMenu.x} y={rowMenu.y} onClose={() => (rowMenu = null)} />
      {/if}
      {#if can.edit}
        <GroupList {groups} {frozen} />
      {/if}
      <AddCombatants combatId={selectedCombat.id} {rows} {groups} {frozen} />
    </div>
    <CombatBottomBar combat={selectedCombat} busy={busy || frozen} {run} />
  {:else if ctx.role === "gm"}
    <p>{ctx.t("combatTracker.noCombat")}</p>
    <button type="button" data-testid="combat-tracker:create" disabled={busy} onclick={create}>{ctx.t("combatTracker.create")}</button>
  {:else}
    <p>{ctx.t("combatTracker.noCombatPlayer")}</p>
  {/if}
  {#if busy}<span aria-hidden="true">{ctx.t("combatTracker.busy")}</span>{/if}
</section>

<style lang="scss">
  .combat-tracker {
    display: flex;
    flex-direction: column;
    gap: var(--gap-row);
    color: var(--text-primary);
    // Fills the dock so the header and bottom bar stay in view while only .body scrolls. The root
    // itself scrolls only in the column layout, when nothing else fits. The scroll bar that layout
    // adds narrows the width the header copies measure at, which keeps or raises their heights, so a
    // layout choice can keep itself but never reverses itself.
    height: 100%;
    min-height: 0;
    overflow-y: auto;

    // The column layout: every child keeps its natural height and the rows region stops being a
    // scroll region, so the header, the rows and the bottom bar scroll together.
    &.column {
      > :global(*) {
        flex-shrink: 0;
      }

      .body {
        flex: none;
        overflow: visible;
      }
    }

    &.compact {
      button,
      :global(.sc-select) {
        min-height: 44px;
      }
    }
  }

  // The scroll region between the header and the bottom bar. The minimum height keeps one 44px row
  // visible when the dock is short, instead of letting the flex column squeeze the rows to nothing.
  // A taller minimum would push the bottom bar out of the dock, so when the full header and two
  // rows do not fit CombatHeader moves its secondary controls into a menu, and when even the short
  // header and the list's one-row minimum do not fit the whole panel scrolls as one column.
  .body {
    flex: 1 1 auto;
    min-height: var(--input-height-coarse);
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: var(--gap-row);
  }

  .rows {
    display: grid;
    gap: var(--gap-row);

    &.compact {
      grid-template-columns: 1fr;
    }
  }

  .row-wrap.drop-before {
    box-shadow: 0 -2px 0 var(--accent);
  }

  .row-wrap.drop-after {
    box-shadow: 0 2px 0 var(--accent);
  }

  .row-wrap.stacked {
    display: grid;
    grid-template-columns: 1fr;
  }
</style>
