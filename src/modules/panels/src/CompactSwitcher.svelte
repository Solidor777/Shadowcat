<script lang="ts">
  import type { PanelMeta } from "@shadowcat/core";
  import { getAppContext, sizeClass, PanelIcon, createPanelNames } from "@shadowcat/ui-kit";
  
  /** Bottom switcher for the compact (narrow-viewport) presentation: a full-
   * screen active view plus a tab strip listing every registered panel in
   * registry order. Adopts ONLY `activeView`'s slot into its content area;
   * every other `order` id stays in PanelHost's staging container. `release`
   * returns the currently adopted slot to staging whenever the active id
   * changes, this leaves compact presentation, or the component unmounts —
   * a launcher-only panel (absent from `expanded`) has no other reclaim
   * path, so ownership of releasing an adopted slot lives here. */
  let {
    order,
    activeView,
    meta,
    slotFor,
    release,
    onSwitch,
    onClose,
  }: {
    /** Panel ids in display order for the tab strip; see `CompactLayout.order`. */
    order: string[];
    /** The currently-shown panel id; see `CompactLayout.activeView`. */
    activeView: string | null;
    /** Per-panel display metadata (title, icon) keyed by panel id. */
    meta: ReadonlyMap<string, PanelMeta>;
    /** Resolves a panel id to its persistent, already-mounted slot element. */
    slotFor: (id: string) => HTMLElement;
    /** Returns an adopted slot element to PanelHost's staging container. */
    release: (el: HTMLElement) => void;
    /** Called when the user picks a different tab, with the newly-selected panel id. */
    onSwitch: (id: string) => void;
    /** Called when the user closes the shown panel, with that panel's id. */
    onClose: (id: string) => void;
  } = $props();

  const ctx = getAppContext();
  const t = ctx.t;
  const nameOf = createPanelNames(() => meta, t);

  let contentEl: HTMLElement;
  let adoptedId: string | null = null;
  let adoptedEl: HTMLElement | null = null;

  /** Returns the currently-adopted slot (if any) to `release`, and clears the
   * adopted-id/-element bookkeeping. A no-op when nothing is adopted.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the
   * // adoption effect below and this component's own unmount cleanup
   * releaseAdopted();
   * ```
   */
  function releaseAdopted(): void {
    if (adoptedEl) release(adoptedEl);
    adoptedEl = null;
    adoptedId = null;
  }

  $effect(() => {
    if (sizeClass() !== "compact" || !contentEl) {
      releaseAdopted();
      return;
    }
    if (activeView === adoptedId) return;
    releaseAdopted();
    if (activeView !== null) {
      const slot = slotFor(activeView);
      if (slot.parentElement !== contentEl) contentEl.appendChild(slot);
      slot.style.display = "";
      adoptedEl = slot;
      adoptedId = activeView;
    }
  });

  // No reactive dependencies read: runs once at mount, cleanup fires only on unmount.
  $effect(() => {
    return () => releaseAdopted();
  });

  /** Resolves a switcher tab's accessible/tooltip label.
   * @param id The panel id to label.
   * @returns The panel's display name (its live title, else its translated `labelKey`), or `id` itself if it has no
   * registered `PanelMeta`.
   * @example
   * ```
   * // private function; not part of the public API — used only in this
   * // component's own switcher-tab template below
   * label("chat");
   * ```
   */
  function label(id: string): string {
    return nameOf(id) ?? id;
  }
</script>

<div class="compact-switcher" class:open={activeView !== null} hidden={sizeClass() !== "compact"}>
  <div class="active-view" bind:this={contentEl}></div>
  <div class="switcher-bar">
    <div class="switcher-tabs" role="tablist">
    {#each order as id (id)}
      {@const m = meta.get(id)}
      <button
        type="button"
        class="switcher-btn"
        role="tab"
        aria-selected={id === activeView}
        aria-label={label(id)}
        title={label(id)}
        data-testid="compact-switch-{id}"
        onclick={() => onSwitch(id)}
      ><PanelIcon icon={m?.icon ?? id.slice(0, 1)} /></button>
    {/each}
    </div>
    {#if activeView !== null}
      <!-- The compact view has no tab menu, so the shown panel's close control lives here. -->
      <button
        type="button"
        class="switcher-close"
        aria-label={t("panels.close")}
        title={t("panels.close")}
        data-testid="compact-close"
        onclick={() => onClose(activeView)}
      ><PanelIcon icon="close" /></button>
    {/if}
  </div>
</div>

<style lang="scss">
  .compact-switcher {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    // With no panel open the stage canvas behind the switcher shows and takes the pointer.
    pointer-events: none;
    &.open {
      // Opaque so the canvas never shows through a panel that paints no background of its own.
      background: var(--surface-base);
      pointer-events: auto;
    }
    // A plain `[hidden]` selector (the UA default `[hidden]{display:none}`)
    // has the same specificity as this scoped class selector; being the
    // scoped rule declared LATER in the cascade, `display: flex` above wins
    // over `[hidden]`'s `display: none` without this override — an expanded-
    // mode `.compact-switcher` would otherwise still lay out at full height,
    // stealing flex space and pointer events from `.engine-host`'s sibling
    // content (e.g. the stage canvas).
    &[hidden] {
      display: none;
    }
  }
  .active-view {
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }
  .switcher-bar {
    pointer-events: auto;
    display: flex;
    flex-direction: row;
    align-items: center;
    gap: var(--gap-group);
    padding: var(--space-1);
    border-top: 1px solid var(--border);
    background: var(--surface-overlay);
  }
  .switcher-tabs {
    display: flex;
    flex: 1;
    flex-direction: row;
    gap: var(--gap-group);
    min-width: 0;
  }
  .switcher-close {
    /* Touch target floor (mobile invariant). */
    min-width: 44px;
    min-height: 44px;
    border-radius: 0.375rem;
    font-size: var(--font-size-icon);
  }
  .switcher-btn {
    /* Touch target floor (mobile invariant). */
    min-width: 44px;
    min-height: 44px;
    border-radius: 0.375rem;
    font-size: var(--font-size-icon);
  }
</style>
