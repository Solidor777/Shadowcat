<script lang="ts">
  import type { Asset } from "@shadowcat/types";
  import { getAppContext, Icon, ICONS, EmptyState, scrollFade } from "@shadowcat/ui-kit";
  import { createDragController, fmtBytes, type DragTarget, type DropResult } from "@shadowcat/core";
  import { computeListWindow } from "./windowing";
  import { applySelectionGesture } from "./selectionGesture";

  /** The fixed height of one row in px; also the touch-target minimum. */
  const ROW_HEIGHT = 44;

  /** The fewest rows the listing keeps visible, so a stacked layout's neighbours cannot squeeze it to nothing. */
  const MIN_VISIBLE_ROWS = 2;

  let {
    items,
    selected,
    favorites = [],
    onToggleFavorite,
    onSelectionChange,
    onOpen,
    onNearEnd,
    appendOnClick = false,
    getDropTargets,
    onDropAssets,
    onDragHover,
    onClearSearch,
  }: {
    /** The filtered listing, in server sort order. */
    items: Asset[];
    /** Selected asset ids (owned by the browser). */
    selected: string[];
    /** The account's favorite asset ids, drawn as a filled star on their rows. */
    favorites?: string[];
    /** Called with an asset id when its star is pressed. Omitted = no star is drawn. */
    onToggleFavorite?: (id: string) => void;
    /** Called with the full next selection on any selection gesture. */
    onSelectionChange: (ids: string[]) => void;
    /** Double-click / keyboard activation of one row. */
    onOpen?: (id: string) => void;
    /** Fired when the viewport scrolls near the last row (load-more). */
    onNearEnd?: () => void;
    /** Ordered multi-pick mode: a plain click APPENDS/toggles instead of replacing the selection. */
    appendOnClick?: boolean;
    /** The drop targets a row drag can land on. Omitted = rows are not draggable. */
    getDropTargets?: () => DragTarget[];
    /** Called with the dragged asset ids (the selection when the dragged row is selected, else
     * just that row) and the target id the pointer was released over. */
    onDropAssets?: (ids: string[], targetId: string) => void;
    /** Reports the live drop resolution while a row is dragged, `null` when the drag ends. */
    onDragHover?: (result: DropResult | null) => void;
    /** Called when the empty state's Clear search button is pressed. Omitted = the empty state is
     * plain text with no button, as for a library that has no assets at all. */
    onClearSearch?: () => void;
  } = $props();

  const { t } = getAppContext();

  const drag = createDragController({
    axis: "vertical",
    getTargets: () => getDropTargets?.() ?? [],
    overIsContainer: () => true,
    onHover: (result) => onDragHover?.(result),
    onDrop: (result) => {
      if (!result.over) return;
      onDropAssets?.(selected.includes(result.dragged) ? selected : [result.dragged], result.over);
    },
  });

  let container = $state<HTMLDivElement | null>(null);
  let scrollTop = $state(0);
  let clientHeight = $state(0);
  let scrollHeight = $state(0);

  /** Re-measures the container's geometry into the `$state` mirrors above.
   * @example
   * ```
   * // private function; invoked from the mount effect, the resize observer and the scroll handler below
   * syncScrollState();
   * ```
   */
  function syncScrollState(): void {
    if (!container) return;
    scrollTop = container.scrollTop;
    clientHeight = container.clientHeight;
    scrollHeight = container.scrollHeight;
  }

  $effect(() => {
    syncScrollState();
    if (!container || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => syncScrollState());
    ro.observe(container);
    return () => ro.disconnect();
  });

  const windowed = $derived.by(() =>
    computeListWindow(scrollTop, clientHeight, scrollHeight, items.length, ROW_HEIGHT),
  );
  const windowedItems = $derived.by(() => items.slice(windowed.start, windowed.end));
  const topSpacer = $derived(windowed.start * ROW_HEIGHT);
  const bottomSpacer = $derived(Math.max(0, items.length - windowed.end) * ROW_HEIGHT);

  // Shift-range anchor: the last plainly-clicked index.
  let anchor = $state<number | null>(null);

  /** Applies the click gesture's selection semantics for the row at `idx`.
   * @param idx - The clicked row's index into `items`.
   * @param ev - The click event carrying the modifier keys.
   * @example
   * ```
   * // private function; wired to each row's onclick below
   * declare const ev: MouseEvent;
   * select(0, ev);
   * ```
   */
  function select(idx: number, ev: MouseEvent): void {
    const next = applySelectionGesture(
      items.map((a) => a.id),
      idx,
      ev,
      anchor,
      selected,
      appendOnClick,
    );
    anchor = next.anchor;
    onSelectionChange(next.selection);
  }

  /** Scroll handler: refreshes geometry and fires load-more near the end.
   * @example
   * ```
   * // private function; wired to the viewport's onscroll below
   * onScroll();
   * ```
   */
  function onScroll(): void {
    syncScrollState();
    if (onNearEnd && scrollHeight > 0 && scrollTop + clientHeight >= scrollHeight - 2 * ROW_HEIGHT) {
      onNearEnd();
    }
  }

  /** The kind icon markup for an asset, from its stored content type.
   * @param a - The asset.
   * @returns The curated svg for image, audio or other files.
   * @example
   * ```
   * // private function; used by each row below
   * declare const a: Asset;
   * kindIcon(a);
   * ```
   */
  function kindIcon(a: Asset): string {
    if (a.content_type.startsWith("image/")) return ICONS.image;
    if (a.content_type.startsWith("audio/")) return ICONS.audio;
    return ICONS.fileText;
  }
</script>

<div
  class="list-viewport"
  data-testid="asset-browser-list"
  style:min-height="{MIN_VISIBLE_ROWS * ROW_HEIGHT}px"
  bind:this={container}
  onscroll={onScroll}
  use:scrollFade
>
  {#if items.length === 0}
    <div class="empty" data-testid="asset-browser-empty">
      {#if onClearSearch}
        <EmptyState
          icon="magnifyingGlass"
          message={t("assetBrowser.empty")}
          actionLabel={t("assetBrowser.clearSearch")}
          onaction={onClearSearch}
        />
      {:else}
        <p>{t("assetBrowser.empty")}</p>
      {/if}
    </div>
  {:else}
    <div style:height="{topSpacer}px"></div>
    {#each windowedItems as a, i (a.id)}
      <div class="entry" style:height="{ROW_HEIGHT}px">
        <button
          type="button"
          class="row"
          data-testid="asset-row"
          aria-pressed={selected.includes(a.id)}
          title={a.original_name}
          onpointerdown={(e) => {
            if (getDropTargets) drag.beginDrag(a.id, e);
          }}
          onclick={(e) => select(windowed.start + i, e)}
          ondblclick={() => onOpen?.(a.id)}
        >
          {#if appendOnClick && selected.includes(a.id)}
            <span class="order-badge">{selected.indexOf(a.id) + 1}</span>
          {/if}
          <span class="kind" aria-hidden="true"><Icon svg={kindIcon(a)} /></span>
          <span class="name">{a.original_name}</span>
          <span class="size">{fmtBytes(a.byte_size)}</span>
          <span class="tags">{[...a.tags, ...a.derived_tags].join(", ")}</span>
        </button>
        {#if onToggleFavorite}
          <button
            type="button"
            class="star btn-ghost"
            class:on={favorites.includes(a.id)}
            data-testid="asset-favorite"
            aria-pressed={favorites.includes(a.id)}
            aria-label={favorites.includes(a.id) ? t("assetBrowser.unfavorite") : t("assetBrowser.favorite")}
            onclick={() => onToggleFavorite(a.id)}
          ><Icon svg={favorites.includes(a.id) ? ICONS.starFilled : ICONS.star} /></button>
        {/if}
      </div>
    {/each}
    <div style:height="{bottomSpacer}px"></div>
  {/if}
</div>

<style lang="scss">
  .list-viewport {
    overflow-y: auto;
    flex: 1;
    // Size containment makes the box's content size nothing to its parent: a column that sizes itself
    // from its content (the stacked layouts' auto row) reads only the inline min-height floor, never the full
    // virtualized list, so this box stays the scroll container and the window stays small.
    contain: size;
  }
  .entry {
    display: flex;
    align-items: stretch;
    box-sizing: border-box;
    border-bottom: 1px solid var(--border);
  }
  .row {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0 var(--space-2);
    text-align: left;
    cursor: pointer;
    user-select: none;
    -webkit-touch-callout: none;
    .name {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .size {
      color: var(--text-muted);
      white-space: nowrap;
    }
    .tags {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--text-muted);
    }
    .order-badge {
      min-width: 1.1rem;
      border-radius: 0.55rem;
      background: var(--accent);
      color: var(--on-accent);
      font-size: var(--font-size-caption);
      text-align: center;
    }
  }
  .star {
    min-width: 44px;
    color: var(--text-muted);
    font-size: var(--font-size-icon);
    &.on {
      color: var(--accent);
    }
  }
  .empty {
    color: var(--text-muted);
    padding: 1rem;
  }
</style>
