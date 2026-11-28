<script lang="ts">
  import type { PanelMeta } from "@shadowcat/core";
  import { getAppContext, PanelIcon } from "@shadowcat/ui-kit";

  /** Renders minimized panel ids as labeled restore chips. Trusts `minimized`/
   * `meta` to already be gmOnly-filtered by the caller (PanelHost is the one
   * place that filters registrations by role) — this component applies no
   * additional role logic. */
  let {
    minimized,
    meta,
    onRestore,
  }: {
    /** Minimized panel ids to render as chips; caller-filtered by role (see this
     * component's own doc). */
    minimized: readonly string[];
    /** Per-panel display metadata (title, icon) keyed by panel id. */
    meta: ReadonlyMap<string, PanelMeta>;
    /** Called when a chip is clicked, with the panel id to restore. */
    onRestore: (id: string) => void;
  } = $props();

  const ctx = getAppContext();
  const t = ctx.t;
</script>

<div class="dock-chips" role="toolbar" aria-label={t("panels.moreViews")}>
  {#each minimized as id (id)}
    {@const m = meta.get(id)}
    <button
      type="button"
      class="chip"
      data-testid="chip-{id}"
      aria-label="{t('panels.restore')} {m ? t(m.labelKey) : t('panels.unknownPanel', { id })}"
      title="{t('panels.restore')} {m ? t(m.labelKey) : t('panels.unknownPanel', { id })}"
      onclick={() => onRestore(id)}
    ><PanelIcon icon={m?.icon ?? ""} /> {m ? t(m.labelKey) : t('panels.unknownPanel', { id })}</button>
  {/each}
</div>

<style lang="scss">
  .dock-chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
    padding: var(--space-1);
  }
  .chip {
    /* Touch target floor (mobile invariant). */
    min-height: 44px;
    padding: 0 0.75rem;
    border-radius: 999px;
    font-size: var(--font-size-label);
  }
</style>
