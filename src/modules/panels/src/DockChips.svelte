<script lang="ts">
  import type { PanelMeta } from "@shadowcat/core";
  import { getAppContext, PanelIcon, createPanelNames, createOverflowController, OverflowMenu } from "@shadowcat/ui-kit";

  /** Renders minimized panel ids as labeled restore chips on one row. Chips that do not fit the
   * row's width move behind one "+N" button (N = how many moved) that opens a menu of them.
   * Trusts `minimized`/`meta` to already be gmOnly-filtered by the caller (PanelHost is the one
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
    /** Called when a chip or a menu entry is chosen, with the panel id to restore. */
    onRestore: (id: string) => void;
  } = $props();

  const ctx = getAppContext();
  const t = ctx.t;
  const nameOf = createPanelNames(() => meta, t);

  let rootEl = $state<HTMLDivElement | null>(null);
  let measureRow = $state<HTMLDivElement | null>(null);
  let measureMore = $state<HTMLButtonElement | null>(null);
  let moreButton = $state<HTMLButtonElement | null>(null);
  let menuEls: HTMLButtonElement[] = $state([]);

  /**
   * The menu's entries, in order, for arrow-key movement.
   * @returns The menu item buttons.
   * @example
   * ```
   * // private function; read by the keyboard handler on every keypress
   * menuItems();
   * ```
   */
  function menuItems(): HTMLButtonElement[] {
    return menuEls.filter((el) => el);
  }

  // A chip has no narrow form, so the controller measures one row: the layout goes straight from
  // "everything fits" to "a prefix fits beside the button".
  const overflow = createOverflowController({
    count: () => minimized.length,
    signature: () => minimized.map(labelOf),
    root: () => rootEl,
    fullRow: () => measureRow,
    moreProbe: () => measureMore,
    moreButton: () => moreButton,
    barItems: (root) => [...root.querySelectorAll<HTMLElement>(":scope > button")],
    menuItems,
  });
  const layout = $derived(overflow.layout);
  const shown = $derived(layout.mode === "overflow" ? minimized.slice(0, layout.visible) : minimized);
  const hidden = $derived(layout.mode === "overflow" ? minimized.slice(layout.visible) : []);

  /**
   * Resolves a panel id to its display name, falling back to the translated unknown-panel text.
   * @param id - The panel id.
   * @returns The name shown on its chip.
   * @example
   * ```
   * // private function; read by the chip, menu and measuring markup
   * labelOf("chat:panel");
   * ```
   */
  function labelOf(id: string): string {
    return nameOf(id) ?? t("panels.unknownPanel", { id });
  }

  // The menu closes once nothing is hidden behind the button (the chips fit again, or the last one was restored).
  $effect(() => {
    if (hidden.length === 0) overflow.moreOpen = false;
  });

  /**
   * Restores a panel chosen from the menu, after closing the menu and returning focus to the "+N" button.
   * @param id - The panel id chosen.
   * @example
   * ```
   * // private function; wired to each menu entry's onclick
   * choose("chat:panel");
   * ```
   */
  function choose(id: string): void {
    overflow.choose(() => onRestore(id));
  }
</script>

<div class="dock-chips" role="toolbar" aria-label={t("panels.moreViews")} bind:this={rootEl}>
  {#each shown as id (id)}
    {@const m = meta.get(id)}
    {@const name = labelOf(id)}
    <button
      type="button"
      class="chip"
      data-testid="chip-{id}"
      aria-label="{t('panels.restore')} {name}"
      title="{t('panels.restore')} {name}"
      onclick={() => onRestore(id)}
    ><PanelIcon icon={m?.icon ?? ""} /> {name}</button>
  {/each}
  {#if hidden.length > 0}
    <button
      type="button"
      class="chip more"
      data-testid="chip-more"
      aria-haspopup="menu"
      aria-expanded={overflow.moreOpen}
      aria-label={ctx.plural("panels.hiddenMore", hidden.length, { n: hidden.length })}
      title={ctx.plural("panels.hiddenMore", hidden.length, { n: hidden.length })}
      bind:this={moreButton}
      onclick={() => (overflow.moreOpen = !overflow.moreOpen)}
    >+{hidden.length}</button>
  {/if}
  <OverflowMenu anchor={moreButton} open={overflow.moreOpen} onClose={() => (overflow.moreOpen = false)} label={t("panels.moreViews")} placement="above">
      {#each hidden as id, i (id)}
        {@const m = meta.get(id)}
        {@const name = labelOf(id)}
        <button
          type="button"
          role="menuitem"
          class="sc-overflow-menu-item btn-ghost"
          data-testid="chip-{id}"
          aria-label="{t('panels.restore')} {name}"
          title="{t('panels.restore')} {name}"
          bind:this={menuEls[i]}
          onclick={() => choose(id)}
          onkeydown={(e) => overflow.menuKeyboard.handleKeydown(e, i)}
        ><PanelIcon icon={m?.icon ?? ""} /> {name}</button>
      {/each}
  </OverflowMenu>
  <!-- Hidden row the widths are read from: every chip, then the "+N" button for the largest N. -->
  <div class="measure" aria-hidden="true" inert>
    <div bind:this={measureRow}>
      {#each minimized as id (id)}
        {@const m = meta.get(id)}
        <button type="button" class="chip" tabindex="-1"><PanelIcon icon={m?.icon ?? ""} /> {labelOf(id)}</button>
      {/each}
      <button type="button" class="chip more" tabindex="-1" bind:this={measureMore}>+{minimized.length}</button>
    </div>
  </div>
</div>

<style lang="scss">
  // The row takes the width the status bar leaves it and clips nothing visible: chips that do not fit
  // were moved behind the "+N" button by the script, so no chip wraps onto a row the bar would cut off.
  .dock-chips {
    position: relative;
    display: flex;
    flex: 1 1 auto;
    min-width: 0;
    justify-content: flex-end;
    gap: var(--gap-group);
    padding: var(--space-1);
    overflow: hidden;
    white-space: nowrap;
  }
  // The chip is as tall as its text and padding on a fine pointer, so it sits inside the status bar's
  // row; the global button rule gives it the coarse-pointer height.
  .chip {
    flex: none;
    padding: 0 0.75rem;
    border-radius: 999px;
    font-size: var(--font-size-label);
  }
  // The measuring row has the real row's gap and chip styles but takes no space and shows nothing.
  .measure {
    position: absolute;
    visibility: hidden;
    pointer-events: none;
    height: 0;
    overflow: hidden;
    > div {
      display: flex;
      gap: var(--gap-group);
      width: max-content;
    }
  }
  /* Touch-target floor: the "+N" button is as wide as it is tall. */
  @media (pointer: coarse) {
    .chip.more {
      min-width: var(--input-height-coarse);
    }
  }
</style>
