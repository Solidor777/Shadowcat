<script lang="ts">
  import { getAppContext, TagChips, Icon, ICONS } from "@shadowcat/ui-kit";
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
    select,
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
    .filter-bar select,
    .filter-bar button {
      min-height: var(--input-height-coarse);
    }
  }
</style>
