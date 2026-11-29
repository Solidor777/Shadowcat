<script lang="ts">
  import { getAppContext, TagChips, Icon, ICONS, Select } from "@shadowcat/ui-kit";
  import type { FilterState } from "./filterState";
  import type { ViewMode } from "./favorites";

  let {
    filter,
    onChange,
    viewMode = "grid",
    onViewModeChange,
  }: {
    /** The current filter (owned by the browser). */
    filter: FilterState;
    /** Called with the full next filter on any control change. */
    onChange: (next: FilterState) => void;
    /** The active listing layout. */
    viewMode?: ViewMode;
    /** Called with the chosen layout when a view-mode button is pressed. */
    onViewModeChange?: (mode: ViewMode) => void;
  } = $props();

  const { t } = getAppContext();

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

  <Select
    label={t("assetBrowser.filterKind")}
    options={[{ value: "", label: t("assetBrowser.kindAll") }, { value: "image", label: t("assetBrowser.kindImage") }, { value: "audio", label: t("assetBrowser.kindAudio") }, { value: "other", label: t("assetBrowser.kindOther") }]}
    value={filter.kind ?? ""}
    onchange={(picked) =>
    onChange({
    ...filter,
    kind: picked === "" ? undefined : (picked as "image" | "other" | "audio"),
    })}
    testid="filter-kind"
  />

  <Select
    label={t("assetBrowser.filterSort")}
    options={[{ value: "created", label: t("assetBrowser.sortCreated") }, { value: "name", label: t("assetBrowser.sortName") }, { value: "size", label: t("assetBrowser.sortSize") }]}
    value={filter.sort}
    onchange={(picked) => onChange({ ...filter, sort: picked as FilterState["sort"] })}
    testid="filter-sort"
  />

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
</div>

<style lang="scss">
  .filter-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--gap-group);
    padding: var(--space-2);
    border-bottom: 1px solid var(--border);

    input,
    :global(.sc-select),
    button {
      min-height: 2rem;
    }
  }
  .regex {
    font-family: var(--font-mono);
    padding: 0 var(--space-2);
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
    .filter-bar input:not([type="checkbox"], [type="radio"], [type="color"], [type="range"]),
    .filter-bar :global(.sc-select),
    .filter-bar button {
      min-height: var(--input-height-coarse);
    }
  }
</style>
