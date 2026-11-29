<script lang="ts">
  import type { Snippet } from "svelte";
  import { getAppContext, TagChips, Icon, ICONS, Popover } from "@shadowcat/ui-kit";
  import { countActiveFilters, type FilterState } from "./filterState";
  import type { ViewMode } from "./favorites";
  import type { LayoutChoice } from "./layoutPreference.svelte";

  let {
    filter,
    onChange,
    viewMode = "grid",
    onViewModeChange,
    layout = "auto",
    onLayoutChange,
    actions,
  }: {
    /** The current filter (owned by the browser). */
    filter: FilterState;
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
  /** How many filter groups differ from their defaults, shown as the button's badge. */
  const activeCount = $derived(countActiveFilters(filter));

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
      value={filter.query}
      oninput={(e) => onChange({ ...filter, query: e.currentTarget.value })}
    />
    <button
      type="button"
      data-testid="filter-regex-toggle"
      class="regex"
      aria-pressed={filter.queryIsRegex}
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

    <select
      data-testid="filter-kind"
      aria-label={t("assetBrowser.filterKind")}
      value={filter.kind ?? ""}
      onchange={(e) =>
        onChange({
          ...filter,
          kind: e.currentTarget.value === "" ? undefined : (e.currentTarget.value as "image" | "other" | "audio"),
        })}
    >
      <option value="">{t("assetBrowser.kindAll")}</option>
      <option value="image">{t("assetBrowser.kindImage")}</option>
      <option value="audio">{t("assetBrowser.kindAudio")}</option>
      <option value="other">{t("assetBrowser.kindOther")}</option>
    </select>

    <select
      data-testid="filter-sort"
      aria-label={t("assetBrowser.filterSort")}
      value={filter.sort}
      onchange={(e) => onChange({ ...filter, sort: e.currentTarget.value as FilterState["sort"] })}
    >
      <option value="created">{t("assetBrowser.sortCreated")}</option>
      <option value="name">{t("assetBrowser.sortName")}</option>
      <option value="size">{t("assetBrowser.sortSize")}</option>
    </select>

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
      <select
        data-testid="filter-layout"
        aria-label={t("assetBrowser.layout")}
        value={layout}
        onchange={(e) => onLayoutChange(e.currentTarget.value as LayoutChoice)}
      >
        <option value="auto">{t("assetBrowser.layoutAuto")}</option>
        <option value="vertical">{t("assetBrowser.layoutVertical")}</option>
        <option value="horizontal">{t("assetBrowser.layoutHorizontal")}</option>
      </select>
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

    input,
    select,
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

    select,
    button {
      min-height: 2rem;
    }
  }
  .toggle {
    min-width: 44px;
    padding: 0 var(--space-2);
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
    .filter-bar select,
    .filter-bar button:not(.regex),
    .filter-panel select,
    .filter-panel button {
      min-height: var(--input-height-coarse);
    }
  }
</style>
