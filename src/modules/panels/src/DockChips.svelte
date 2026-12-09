<script lang="ts">
  import type { PanelMeta } from "@shadowcat/core";
  import { getAppContext, PanelIcon, createPanelNames, createArrowGroup, createMenuKeyboard, overflowLayout, Popover } from "@shadowcat/ui-kit";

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

  /** Width of the row's content box; infinite until the observer reports. */
  let available = $state(Number.POSITIVE_INFINITY);
  /** Each chip's measured width, in `minimized` order; empty until measured. */
  let widths = $state<number[]>([]);
  /** Width of the "+N" button, measured with the largest N. */
  let moreWidth = $state(0);
  /** The row's flex gap in px. */
  let gap = $state(0);
  let rootEl = $state<HTMLDivElement | null>(null);
  let measureRow = $state<HTMLDivElement | null>(null);
  let measureMore = $state<HTMLButtonElement | null>(null);
  let moreButton = $state<HTMLButtonElement | null>(null);
  let moreOpen = $state(false);
  let menuEls: HTMLButtonElement[] = $state([]);

  // Chips and the "+N" button are laid out by the shared overflow rule; a chip has no icon-only form,
  // so the label-less widths passed to the rule equal the labeled ones and the rule goes straight from
  // "everything fits" to "a prefix fits beside the button".
  const layout = $derived(
    widths.length === minimized.length
      ? overflowLayout(
          available + gap,
          widths.map((w) => w + gap),
          widths.map((w) => w + gap),
          moreWidth + gap,
        )
      : { mode: "full" as const, visible: minimized.length },
  );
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

  const menuKeyboard = createMenuKeyboard(menuItems, () => (moreOpen = false));

  // Each width carries one trailing flex gap and the available width one extra gap, so the layout's sums
  // equal the rendered row width (n widths have n - 1 gaps between them). Measures every chip and the
  // "+N" button from the hidden measuring row; reruns when the chips or their names change.
  $effect(() => {
    void minimized.map(labelOf);
    if (!measureRow || !measureMore) return;
    widths = Array.from(measureRow.children, (c) => (c as HTMLElement).offsetWidth).slice(0, minimized.length);
    moreWidth = measureMore.offsetWidth;
    gap = Number.parseFloat(getComputedStyle(measureRow).columnGap) || 0;
  });

  // Tracks the row's own width, so a window resize re-fits the chips.
  $effect(() => {
    if (!rootEl) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) available = entry.contentRect.width;
    });
    observer.observe(rootEl);
    return () => observer.disconnect();
  });

  // The visible chips and the "+N" button are one Tab stop; arrow keys move along the row.
  $effect(() => {
    const root = rootEl;
    if (!root) return;
    return createArrowGroup({
      getItems: () => [...root.querySelectorAll<HTMLElement>(":scope > button")],
      orientation: "horizontal",
    }).attach(root);
  });

  // Moves focus to the first menu entry when the menu opens.
  $effect(() => {
    if (moreOpen) menuItems()[0]?.focus();
  });

  // The menu closes once nothing is hidden behind the button (the chips fit again, or the last one was restored).
  $effect(() => {
    if (hidden.length === 0) moreOpen = false;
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
    moreOpen = false;
    moreButton?.focus();
    onRestore(id);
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
      aria-expanded={moreOpen}
      aria-label={ctx.plural("panels.hiddenMore", hidden.length, { n: hidden.length })}
      title={ctx.plural("panels.hiddenMore", hidden.length, { n: hidden.length })}
      bind:this={moreButton}
      onclick={() => (moreOpen = !moreOpen)}
    >+{hidden.length}</button>
  {/if}
  <Popover anchor={moreButton} open={moreOpen} onClose={() => (moreOpen = false)} label={t("panels.moreViews")} placement="above">
    <div role="menu" class="menu">
      {#each hidden as id, i (id)}
        {@const m = meta.get(id)}
        {@const name = labelOf(id)}
        <button
          type="button"
          role="menuitem"
          class="menu-item"
          data-testid="chip-{id}"
          aria-label="{t('panels.restore')} {name}"
          title="{t('panels.restore')} {name}"
          bind:this={menuEls[i]}
          onclick={() => choose(id)}
          onkeydown={(e) => menuKeyboard.handleKeydown(e, i)}
        ><PanelIcon icon={m?.icon ?? ""} /> {name}</button>
      {/each}
    </div>
  </Popover>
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
  .chip {
    flex: none;
    /* Touch target floor (mobile invariant). */
    min-height: 44px;
    padding: 0 0.75rem;
    border-radius: 999px;
    font-size: var(--font-size-label);
  }
  .menu {
    display: flex;
    flex-direction: column;
    min-width: 10rem;
  }
  .menu-item {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: 0 var(--space-2);
    border-radius: var(--radius-1);
    color: var(--text-primary);
    text-align: left;
    cursor: pointer;
    &:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
    }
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
  /* Touch-target floor: menu entries keep the coarse-pointer hit size. */
  @media (pointer: coarse) {
    .menu-item {
      min-height: var(--input-height-coarse);
    }
  }
</style>
