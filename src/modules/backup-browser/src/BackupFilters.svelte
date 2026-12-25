<script lang="ts" module>
  /** What the list is narrowed to. */
  export interface BackupFilterState {
    /** Part of a name. */
    q: string;
    /** Tags a row must all have. */
    tags: string[];
    /** A document type, or `""` for any. */
    docType: string;
    /** A scope, or `""` for every backup that holds documents of play. */
    scope: "" | NonNullable<import("@shadowcat/core").WorldBackupQuery["scope"]>;
    /** Only what the server made. */
    automatic: boolean;
  }
</script>

<script lang="ts">
  import { listBackupTypes } from "@shadowcat/core";
  import { Icon, ICONS, Popover, Select, TagChips, docTypeLabel, getAppContext } from "@shadowcat/ui-kit";

  let {
    filter,
    onChange,
  }: {
    /** The current filter. */
    filter: BackupFilterState;
    /** Called with the whole next filter on any change. */
    onChange: (next: BackupFilterState) => void;
  } = $props();

  const ctx = getAppContext();
  const t = ctx.t;

  const SCOPES = ["world", "type", "documents", "single", "settings"] as const;

  let trigger = $state<HTMLButtonElement | null>(null);
  let open = $state(false);
  let types = $state<string[]>([]);
  const activeCount = $derived(
    [filter.tags.length > 0, filter.docType !== "", filter.scope !== "", filter.automatic].filter(Boolean).length,
  );

  /**
   * Opens or closes the filters; opening reads which types the world holds.
   * @returns Nothing; a failed read leaves the type choice with "any" only.
   * @example
   * ```
   * toggle();
   * ```
   */
  function toggle(): void {
    open = !open;
    if (!open) return;
    listBackupTypes(ctx.world).then(
      (counts) => (types = counts.map((count) => count.doc_type)),
      () => (types = []),
    );
  }
</script>

<div class="filter-bar">
  <input
    type="search"
    placeholder={t("backupBrowser.search")}
    aria-label={t("backupBrowser.search")}
    value={filter.q}
    oninput={(e) => onChange({ ...filter, q: e.currentTarget.value })}
  />
  <button type="button" class="filters-toggle" aria-haspopup="dialog" aria-expanded={open} bind:this={trigger} onclick={toggle}>
    <Icon svg={ICONS.filter} />
    {t("backupBrowser.filters")}
    {#if activeCount > 0}<span class="badge">{activeCount}</span>{/if}
  </button>
</div>

<Popover anchor={trigger} {open} onClose={() => (open = false)} label={t("backupBrowser.filters")}>
  <div class="filter-panel">
    <span class="tags">
      <TagChips
        tags={filter.tags}
        onChange={(tags) => onChange({ ...filter, tags })}
        placeholder={t("backupBrowser.addTag")}
        removeLabel={(tag) => t("backupBrowser.removeTag", { tag })}
        testIdPrefix="backup-filter-tag"
      />
    </span>
    <Select
      label={t("backupBrowser.type")}
      options={[{ value: "", label: t("backupBrowser.anyType") }, ...types.map((type) => ({ value: type, label: docTypeLabel(t, type, true) }))]}
      value={filter.docType}
      onchange={(docType) => onChange({ ...filter, docType })}
      testid="backup-filter-type"
    />
    <Select
      label={t("backupBrowser.scope")}
      options={[{ value: "", label: t("backupBrowser.anyScope") }, ...SCOPES.map((scope) => ({ value: scope, label: t(`backupBrowser.scope.${scope}`) }))]}
      value={filter.scope}
      onchange={(scope) => onChange({ ...filter, scope: scope as BackupFilterState["scope"] })}
      testid="backup-filter-scope"
    />
    <button type="button" class="auto" aria-pressed={filter.automatic} onclick={() => onChange({ ...filter, automatic: !filter.automatic })}>
      {t("backupBrowser.auto")}
    </button>
  </div>
</Popover>

<style lang="scss">
  .filter-bar {
    display: flex;
    align-items: center;
    gap: var(--gap-group);
    input {
      flex: 1;
      min-width: 0;
    }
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
  }
  .tags {
    display: inline-flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
    align-items: center;
  }
  // A checkbox or radio keeps the global box size.
  .filter-bar input:where(:not([type="checkbox"], [type="radio"])),
  .filter-bar button,
  .filter-panel :global(.sc-select),
  .auto {
    min-height: 2rem;
    @media (pointer: coarse) {
      min-height: var(--input-height-coarse);
    }
  }
</style>
