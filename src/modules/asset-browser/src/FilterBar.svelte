<script lang="ts">
  import type { Snippet } from "svelte";
  import { getAppContext, TagChips, Icon, ICONS, Popover, Select, longPressLabel, type LayoutChoice } from "@shadowcat/ui-kit";
  import { countActiveFilters, DEFAULT_SORT_DIRECTION, type FilterState } from "./filterState";
  import type { ViewMode } from "./favorites";

  let {
    filter,
    lockedKind,
    onChange,
    viewMode = "grid",
    onViewModeChange,
    layout = "auto",
    onLayoutChange,
    actions,
  }: {
    /** The current filter (owned by the browser). */
    filter: FilterState;
    /** The kind a pick is fixed to; when set the Kind filter is not drawn and is not counted. */
    lockedKind?: FilterState["kind"];
    /** Called with the full next filter on any control change. */
    onChange: (next: FilterState) => void;
    /** The active listing layout. */
    viewMode?: ViewMode;
    /** Called with the chosen layout when a view-mode button is pressed. */
    onViewModeChange?: (mode: ViewMode) => void;
    /** The browser's chosen arrangement (`auto`, `vertical` or `horizontal`). */
    layout?: LayoutChoice;
    /** Called with the chosen arrangement; the layout select renders only when given. */
    onLayoutChange?: (choice: LayoutChoice) => void;
    /** Extra buttons drawn at the end of the row, after the Filters button. */
    actions?: Snippet;
  } = $props();

  const { t } = getAppContext();

  /** The Filters button, the popover's anchor. */
  let trigger = $state<HTMLButtonElement | null>(null);
  /** Whether the Filters popover is open. */
  let open = $state(false);
  /** The search field's tooltip: what it searches, or in regex mode, that the text is a pattern over names. */
  const searchTip = $derived(t(filter.queryIsRegex ? "assetBrowser.filterRegex" : "assetBrowser.filterQueryTip"));
  /** How many filter groups differ from their defaults, shown as the button's badge. */
  const activeCount = $derived(countActiveFilters(filter, lockedKind));

  /** Toggles a quick-filter tag chip on/off (the same state a hand-typed chip drives).
   * @param tag The tag to add when absent or remove when present.
   * @example
   * ```
   * // private function; wired to the VFX quick-filter chip below
   * toggleTag("vfx");
   * ```
   */
  function toggleTag(tag: string): void {
    onChange({
      ...filter,
      tags: filter.tags.includes(tag)
        ? filter.tags.filter((x) => x !== tag)
        : [...filter.tags, tag],
    });
  }
</script>

<div class="filter-bar">
  <span class="search">
    <input
      data-testid="filter-query"
      type="search"
      placeholder={filter.queryIsRegex ? t("assetBrowser.filterRegex") : t("assetBrowser.filterQuery")}
      aria-label={filter.queryIsRegex ? t("assetBrowser.filterRegex") : t("assetBrowser.filterQuery")}
      title={searchTip}
      use:longPressLabel={{ label: searchTip }}
      value={filter.query}
      oninput={(e) => onChange({ ...filter, query: e.currentTarget.value })}
    />
    <button
      type="button"
      data-testid="filter-regex-toggle"
      class="regex"
      aria-pressed={filter.queryIsRegex}
      aria-label={t("assetBrowser.filterRegex")}
      title={t("assetBrowser.filterRegex")}
      onclick={() => onChange({ ...filter, queryIsRegex: !filter.queryIsRegex })}
    >.*</button>
  </span>

  <button
    type="button"
    class="filters-toggle"
    data-testid="filter-toggle"
    aria-haspopup="dialog"
    aria-expanded={open}
    bind:this={trigger}
    onclick={() => (open = !open)}
  >
    <Icon svg={ICONS.filter} />
    {t("assetBrowser.filters")}
    {#if activeCount > 0}
      <span class="badge" data-testid="filter-count">{activeCount}</span>
    {/if}
  </button>

  {@render actions?.()}
</div>

<Popover anchor={trigger} {open} onClose={() => (open = false)} label={t("assetBrowser.filters")}>
  <div class="filter-panel">
    <span class="tags">
      <button
        type="button"
        class="chip quick"
        data-testid="filter-vfx"
        aria-pressed={filter.tags.includes("vfx")}
        onclick={() => toggleTag("vfx")}
      >{t("assetBrowser.vfxFilter")}</button>
      <TagChips
        tags={filter.tags}
        onChange={(tags) => onChange({ ...filter, tags })}
        placeholder={t("assetBrowser.filterTags")}
        removeLabel={(tag) => t("assetBrowser.removeTag", { tag })}
        testIdPrefix="filter-tag"
      />
    </span>

    {#if lockedKind === undefined}
    <Select
      label={t("assetBrowser.filterKind")}
      options={[{ value: "", label: t("assetBrowser.kindAll") }, { value: "image", label: t("assetBrowser.kindImage") }, { value: "audio", label: t("assetBrowser.kindAudio") }, { value: "pdf", label: t("assetBrowser.kindPdf") }, { value: "video", label: t("assetBrowser.kindVideo") }, { value: "other", label: t("assetBrowser.kindOther") }]}
      value={filter.kind ?? ""}
      onchange={(picked) => onChange({ ...filter, kind: picked === "" ? undefined : (picked as NonNullable<FilterState["kind"]>) })}
      testid="filter-kind"
    />
    {/if}

    <span class="sort">
      <Select
        label={t("assetBrowser.filterSort")}
        options={[{ value: "modified", label: t("assetBrowser.sortModified") }, { value: "name", label: t("assetBrowser.sortName") }, { value: "size", label: t("assetBrowser.sortSize") }]}
        value={filter.sort}
        onchange={(picked) => {
          const sort = picked as FilterState["sort"];
          onChange({ ...filter, sort, sortDir: DEFAULT_SORT_DIRECTION[sort] });
        }}
        testid="filter-sort"
      />
      <button
        type="button"
        class="toggle"
        data-testid="filter-sort-dir"
        aria-label={t("assetBrowser.sortDirection")}
        title={t(filter.sortDir === "asc" ? "assetBrowser.sortAscending" : "assetBrowser.sortDescending")}
        onclick={() => onChange({ ...filter, sortDir: filter.sortDir === "asc" ? "desc" : "asc" })}
      ><Icon svg={filter.sortDir === "asc" ? ICONS.arrowUp : ICONS.arrowDown} /></button>
    </span>

    <button
      type="button"
      class="toggle"
      data-testid="filter-favorites"
      aria-pressed={filter.favoritesOnly}
      onclick={() => onChange({ ...filter, favoritesOnly: !filter.favoritesOnly })}
    ><Icon svg={ICONS.star} /> {t("assetBrowser.favoritesOnly")}</button>

    {#if onViewModeChange}
      <span class="view-modes">
        <button
          type="button"
          class="toggle"
          data-testid="view-mode-grid"
          aria-pressed={viewMode === "grid"}
          aria-label={t("assetBrowser.viewGrid")}
          title={t("assetBrowser.viewGrid")}
          onclick={() => onViewModeChange("grid")}
        ><Icon svg={ICONS.grid} /></button>
        <button
          type="button"
          class="toggle"
          data-testid="view-mode-list"
          aria-pressed={viewMode === "list"}
          aria-label={t("assetBrowser.viewList")}
          title={t("assetBrowser.viewList")}
          onclick={() => onViewModeChange("list")}
        ><Icon svg={ICONS.list} /></button>
      </span>
    {/if}

    {#if onLayoutChange}
      <Select
        label={t("assetBrowser.layout")}
        options={[{ value: "auto", label: t("assetBrowser.layoutAuto") }, { value: "vertical", label: t("assetBrowser.layoutVertical") }, { value: "horizontal", label: t("assetBrowser.layoutHorizontal") }]}
        value={layout}
        onchange={(picked) => onLayoutChange(picked as LayoutChoice)}
        testid="filter-layout"
      />
    {/if}
  </div>
</Popover>

<style lang="scss">
  // One compact row: the search field takes the spare width; the buttons keep their size.
  .filter-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--gap-group);
    padding: var(--space-2);
    border-bottom: 1px solid var(--border);

    input:where(:not([type="checkbox"], [type="radio"])),
    :global(.sc-select),
    button {
      min-height: 2rem;
    }
  }
  // The regex toggle sits inside the field's end; the input's end padding reserves its width.
  .search {
    --regex-width: 2rem;
    position: relative;
    display: flex;
    flex: 1 1 8rem;
    min-width: 0;
    input {
      flex: 1;
      min-width: 0;
      padding-inline-end: calc(var(--regex-width) + var(--space-1));
      &::-webkit-search-cancel-button {
        -webkit-appearance: none;
        appearance: none;
      }
    }
  }
  .regex {
    position: absolute;
    inset-block: var(--space-0-5);
    inset-inline-end: var(--space-0-5);
    min-height: 0;
    min-width: var(--regex-width);
    padding: 0 var(--space-1);
    font-family: var(--font-mono);
  }
  // Off, the toggle is an unboxed muted glyph inside the field, so it does not read as the bar's
  // primary action; on, the shared selected state (accent border over a tinted fill) marks it.
  .regex:not([aria-pressed="true"]) {
    background: transparent;
    border-color: transparent;
    color: var(--text-muted);
  }
  .filters-toggle {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    padding: 0 var(--space-2);
  }
  .badge {
    min-width: 1.25rem;
    padding: 0 var(--space-1);
    border-radius: 1rem;
    background: var(--accent);
    color: var(--on-accent);
    font-size: var(--font-size-label);
    line-height: 1.25rem;
    text-align: center;
  }
  .filter-panel {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
    min-width: 14rem;
    padding: var(--space-1);

    :global(.sc-select),
    button {
      min-height: 2rem;
    }
  }
  .toggle {
    min-width: 44px;
    padding: 0 var(--space-2);
  }
  .sort {
    display: inline-flex;
    align-items: center;
    gap: var(--gap-group);
  }
  .view-modes {
    display: inline-flex;
    gap: var(--gap-group);
  }
  .tags {
    display: inline-flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
    align-items: center;
  }
  button.chip.quick {
    display: inline-flex;
    align-items: center;
    padding: var(--space-0-5) var(--space-1-5);
    border-radius: 1rem;
    font-size: var(--font-size-label);
  }
  @media (pointer: coarse) {
    .search {
      --regex-width: var(--input-height-coarse);
    }
    .filter-bar input:not([type="checkbox"], [type="radio"], [type="color"], [type="range"]),
    .filter-bar :global(.sc-select),
    .filter-bar button:not(.regex),
    .filter-panel :global(.sc-select),
    .filter-panel button {
      min-height: var(--input-height-coarse);
    }
  }
</style>
