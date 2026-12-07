<script lang="ts">
  import type { Asset } from "@shadowcat/types";
  import { getAppContext, Icon, ICONS, EmptyState, scrollFade } from "@shadowcat/ui-kit";
  import { createDragController, type DragTarget, type DropResult } from "@shadowcat/core";
  import { computeGridWindow } from "./windowing";
  import { applySelectionGesture } from "./selectionGesture";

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
    /** The account's favorite asset ids, drawn as a filled star on their tiles. */
    favorites?: string[];
    /** Called with an asset id when its star is pressed. Omitted = no star is drawn. */
    onToggleFavorite?: (id: string) => void;
    /** Called with the full next selection on any selection gesture. */
    onSelectionChange: (ids: string[]) => void;
    /** Double-click / keyboard activation of one tile. */
    onOpen?: (id: string) => void;
    /** Fired when the viewport scrolls near the last row (load-more). */
    onNearEnd?: () => void;
    /** Ordered multi-pick mode: a plain click APPENDS/toggles (preserving
     * pick order, shown as tile badges) instead of replacing the selection. */
    appendOnClick?: boolean;
    /** The drop targets (folder rows, the all-assets row) a tile drag can land on. Omitted =
     * tiles are not draggable. */
    getDropTargets?: () => DragTarget[];
    /** Called with the dragged asset ids (the selection when the dragged tile is selected, else
     * just that tile) and the target id the pointer was released over. */
    onDropAssets?: (ids: string[], targetId: string) => void;
    /** Reports the live drop resolution while a tile is dragged, `null` when the drag ends. */
    onDragHover?: (result: DropResult | null) => void;
    /** Called when the empty state's Clear search button is pressed. Omitted = the empty state is
     * plain text with no button, as for a library that has no assets at all. */
    onClearSearch?: () => void;
  } = $props();

  const { assets: resolver, t } = getAppContext();

  // Pointer-driven tile drag: touch-capable, unlike the native drag protocol. The controller
  // is a drop zone (no snapping): a release outside every target drops nothing.
  const drag = createDragController({
    axis: "grid",
    getTargets: () => getDropTargets?.() ?? [],
    overIsContainer: () => true,
    onHover: (result) => onDragHover?.(result),
    onDrop: (result) => {
      if (!result.over) return;
      onDropAssets?.(selected.includes(result.dragged) ? selected : [result.dragged], result.over);
    },
  });

  // Scroll geometry backing the virtualized window — written only from real measurement points, never
  // inferred: mount, the scroll handler, the resize observer and the items/columns effect below.
  let container = $state<HTMLDivElement | null>(null);
  let scrollTop = $state(0);
  let clientHeight = $state(0);
  let scrollHeight = $state(0);
  let clientWidth = $state(0);

  /** Re-measures the container's geometry into the `$state` mirrors above. Called on mount, from the scroll
   * handler, from the resize observer and from the effect that tracks the item and column counts.
   * @example
   * ```
   * // private function; invoked from the scroll handler and the effects below
   * syncScrollState();
   * ```
   */
  function syncScrollState(): void {
    if (!container) return;
    scrollTop = container.scrollTop;
    clientHeight = container.clientHeight;
    scrollHeight = container.scrollHeight;
    clientWidth = container.clientWidth;
  }

  $effect(() => {
    syncScrollState();
    if (!container || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => syncScrollState());
    ro.observe(container);
    return () => ro.disconnect();
  });

  // Tile track is minmax(96px,1fr) with a 0.25rem gap → ~100px per column. The 96px floor keeps the
  // tile's centre clear of the 44px favourite star anchored at its top-left corner (star right
  // edge 46px < centre 48px, bottom edge 46px < centre 48px), so a click or tap on the middle of a tile always reaches the tile.
  const columns = $derived(Math.max(1, Math.floor(clientWidth / 100)));
  // Items arriving or the column count changing changes the content height without resizing the box, so the
  // geometry is re-read after the DOM updates; a stale height would size every row from the empty list.
  $effect(() => {
    void items.length;
    void columns;
    syncScrollState();
  });

  const windowed = $derived.by(() =>
    computeGridWindow(scrollTop, clientHeight, scrollHeight, items.length, columns),
  );
  const windowedItems = $derived.by(() => items.slice(windowed.start, windowed.end));
  // Spacer heights keep the scrollbar's proportion stable as the window moves;
  // derived from the container's own current layout like the window itself.
  const rowHeight = $derived.by(() => {
    const rows = Math.ceil(items.length / columns);
    return rows > 0 && scrollHeight > 0 ? scrollHeight / rows : 0;
  });
  const topSpacer = $derived(Math.floor(windowed.start / columns) * rowHeight);
  const bottomSpacer = $derived(
    Math.max(0, Math.ceil((items.length - windowed.end) / columns)) * rowHeight,
  );

  // Shift-range anchor: the last plainly-clicked index.
  let anchor = $state<number | null>(null);

  /** Applies the click gesture's selection semantics for the tile at `idx`:
   * plain = only, ctrl/meta = toggle, shift = contiguous range from the anchor.
   * @param idx - The clicked tile's index into `items`.
   * @param ev - The click event carrying the modifier keys.
   * @example
   * ```
   * // private function; wired to each tile's onclick below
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
    if (
      onNearEnd &&
      scrollHeight > 0 &&
      scrollTop + clientHeight >= scrollHeight - 2 * Math.max(rowHeight, 100)
    ) {
      onNearEnd();
    }
  }
</script>

<div
  class="grid-viewport"
  data-testid="asset-browser-grid"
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
    <div class="grid">
      {#each windowedItems as a, i (a.id)}
        <div class="cell">
          <button
            type="button"
            class="tile"
            data-testid="asset-tile"
            aria-pressed={selected.includes(a.id)}
            title={a.original_name}
            onpointerdown={(e) => {
              if (getDropTargets) drag.beginDrag(a.id, e);
            }}
            onclick={(e) => select(windowed.start + i, e)}
            ondblclick={() => onOpen?.(a.id)}
          >
            {#if a.content_type.startsWith("audio/")}
              <!-- Audio has no raster thumbnail: a glyph and the file name stand in for it. -->
              <span class="audio-tile" data-testid="asset-tile-audio">
                <span class="audio-glyph" aria-hidden="true"><Icon svg={ICONS.audio} /></span>
                <span class="audio-name">{a.original_name}</span>
              </span>
            {:else}
              <img src={resolver.url(a.id, "thumb")} alt={a.original_name} loading="lazy" draggable="false" />
            {/if}
            {#if appendOnClick && selected.includes(a.id)}
              <span class="order-badge">{selected.indexOf(a.id) + 1}</span>
            {/if}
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
    </div>
    <div style:height="{bottomSpacer}px"></div>
  {/if}
</div>

<style lang="scss">
  // The smallest tile edge; the auto-fill track minimum and the listing's height floor both read it.
  $tile-min: 96px;
  .grid-viewport {
    overflow-y: auto;
    // The listing never shrinks below two tile rows (tiles are square), so a stacked layout's neighbours
    // cannot squeeze it to nothing; the enclosing column grows to this floor instead.
    min-height: calc(2 * #{$tile-min} + var(--gap-group) + 2 * var(--space-1));
    flex: 1;
    // Size containment makes the box's content size nothing to its parent: a column that sizes itself
    // from its content (the stacked layouts' auto row) reads only the floor above, never the full
    // virtualized list, so this box stays the scroll container and the window stays small.
    contain: size;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax($tile-min, 1fr));
    gap: var(--gap-group);
    padding: var(--space-1);
  }
  .cell {
    position: relative;
    display: grid;
  }
  .star {
    position: absolute;
    top: var(--space-0-5);
    left: var(--space-0-5);
    min-width: 44px;
    min-height: 44px;
    padding: 0;
    // The star floats over a thumbnail of any colour, so it takes the primary text colour on a
    // translucent backing instead of drawing muted text straight on the picture.
    color: var(--text-primary);
    background: color-mix(in srgb, var(--surface-base) 75%, transparent);
    border-radius: var(--radius-1);
    font-size: var(--font-size-icon);
    &.on {
      color: var(--accent);
    }
  }
  .tile {
    position: relative;
    min-width: 44px;
    min-height: 44px;
    aspect-ratio: 1;
    padding: 0;
    user-select: none;
    -webkit-touch-callout: none;
    // The image fills the padding box and covers the button's selected border; an overlay draws the
    // selection ring above the image. The ring is a box shadow, not an outline, so it stays visible
    // together with the focus ring below.
    &[aria-pressed="true"]::after {
      content: "";
      position: absolute;
      inset: 0;
      transform: none;
      border-radius: inherit;
      box-shadow: inset 0 0 0 2px var(--accent);
      pointer-events: none;
    }
    // Keyboard focus draws a ring in the text color outside the box, distinct from the accent
    // selection ring inside it.
    &:focus-visible {
      outline: 2px solid var(--text-primary);
      outline-offset: 1px;
    }
    img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }
    .audio-tile {
      width: 100%;
      height: 100%;
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: var(--space-1);
      // The top padding keeps the glyph and name clear of the 44px star at the tile's top-left corner.
      padding: calc(44px + var(--space-0-5) + var(--space-1)) var(--space-1) var(--space-1);
    }
    .audio-glyph {
      font-size: var(--font-size-icon);
    }
    .audio-name {
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: var(--font-size-caption);
    }
    .order-badge {
      position: absolute;
      top: var(--space-0-5);
      right: var(--space-0-5);
      min-width: 1.1rem;
      border-radius: 0.55rem;
      background: var(--accent);
      color: var(--on-accent);
      font-size: var(--font-size-caption);
      text-align: center;
    }
  }
  .empty {
    color: var(--text-muted);
    padding: 1rem;
  }
</style>
