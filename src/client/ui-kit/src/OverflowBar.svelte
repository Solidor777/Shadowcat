<script lang="ts">
  import { disabledReason } from "./disabledReason";
  import { t } from "./i18n.svelte";
  import Icon from "./Icon.svelte";
  import OverflowMenu from "./OverflowMenu.svelte";
  import { ICONS } from "./icons";
  import { createOverflowController } from "./overflowController.svelte";

  /** One action in an {@link OverflowBar}. */
  interface OverflowBarItem {
    /** Stable key. */
    id: string;
    /** Raw SVG markup, normally a value of `ICONS`. */
    icon: string;
    /** Translated label; shown beside the icon when there is room, otherwise the accessible name and tooltip. */
    label: string;
    /** Runs when the item is pressed. */
    onclick: () => void;
    /** Shows the item as toggled on. */
    pressed?: boolean;
    /** Renders the item inert. */
    disabled?: boolean;
    /** Tooltip explaining why the item is disabled. */
    reason?: string;
    /** Extra attributes set on the item's button, such as `data-testid` or a tour anchor; carried to the More menu button when the item moves there. */
    attrs?: Record<string, string>;
  }

  let {
    items,
    label,
    reserve = false,
  }: {
    /** The actions, in display order; the last ones move into the More menu first. */
    items: OverflowBarItem[];
    /** Translated accessible name of the toolbar. */
    label: string;
    /** Makes the bar ask its row for the width of every icon, also while some of them are in the More menu. Without it a
     * collapsed bar asks only for the buttons it shows, and a sibling as wide as the free space keeps it collapsed. */
    reserve?: boolean;
  } = $props();

  let rootEl = $state<HTMLDivElement | null>(null);
  let fullRow = $state<HTMLDivElement | null>(null);
  let iconRow = $state<HTMLDivElement | null>(null);
  let moreEl = $state<HTMLButtonElement | null>(null);
  let moreButton = $state<HTMLButtonElement | null>(null);
  let menuEls: HTMLButtonElement[] = $state([]);

  /**
   * The enabled buttons of the More menu, in order; arrow keys skip disabled items.
   * @returns The enabled menu item buttons.
   * @example
   * ```
   * // private function; read by the keyboard handler on every keypress
   * enabledMenuEls();
   * ```
   */
  function enabledMenuEls(): HTMLButtonElement[] {
    return menuEls.filter((el) => el && !el.disabled && el.getAttribute("aria-disabled") !== "true");
  }

  const overflow = createOverflowController({
    count: () => items.length,
    signature: () => items.map((i) => i.label),
    root: () => rootEl,
    fullRow: () => fullRow,
    narrowRow: () => iconRow,
    moreProbe: () => moreEl,
    moreButton: () => moreButton,
    barItems: (root) => [...root.querySelectorAll<HTMLElement>(":scope > .sc-overflow-visible > button")],
    // The only aria-disabled buttons here are items with a reason (the disabledReason action), which
    // explain themselves on activation, so every one stays reachable by arrow keys.
    focusableWhenDisabled: () => true,
    menuItems: enabledMenuEls,
  });
  const layout = $derived(overflow.layout);
  const iconOnly = $derived(layout.mode !== "full");
  const shown = $derived(layout.mode === "overflow" ? items.slice(0, layout.visible) : items);
  const hidden = $derived(layout.mode === "overflow" ? items.slice(layout.visible) : []);

  /**
   * Runs a hidden item chosen from the More menu, after closing the menu.
   * @param item - The chosen item.
   * @example
   * ```
   * // private function; wired to each menu item's onclick
   * declare const item: OverflowBarItem;
   * choose(item);
   * ```
   */
  function choose(item: OverflowBarItem): void {
    if (item.disabled) return;
    overflow.choose(item.onclick);
  }
</script>

<div class="sc-overflow" role="toolbar" aria-label={label} bind:this={rootEl}>
  <div class="sc-overflow-visible">
    {#each shown as item (item.id)}
      <button
        type="button"
        class="sc-overflow-item btn-ghost"
        aria-label={iconOnly ? item.label : undefined}
        title={item.disabled && item.reason ? item.reason : iconOnly ? item.label : undefined}
        aria-pressed={item.pressed}
        disabled={item.disabled && !item.reason}
        use:disabledReason={{ disabled: !!item.disabled && !!item.reason, reason: item.reason ?? "" }}
        onclick={() => {
          if (!item.disabled) item.onclick();
        }}
        {...item.attrs}
      ><Icon svg={item.icon} />{#if !iconOnly}<span>{item.label}</span>{/if}</button>
    {/each}
    {#if layout.mode === "overflow"}
      <button
        type="button"
        class="sc-overflow-item btn-ghost"
        aria-haspopup="menu"
        aria-expanded={overflow.moreOpen}
        aria-label={t("ui.more")}
        title={t("ui.more")}
        bind:this={moreButton}
        onclick={() => (overflow.moreOpen = !overflow.moreOpen)}
      ><Icon svg={ICONS.more} /></button>
    {/if}
  </div>
  <OverflowMenu anchor={moreButton} open={overflow.moreOpen} onClose={() => (overflow.moreOpen = false)} label={t("ui.more")} placement="below">
    {#each hidden as item, i (item.id)}
      <button
        type="button"
        role={item.pressed === undefined ? "menuitem" : "menuitemcheckbox"}
        class="sc-overflow-menu-item btn-ghost"
        aria-checked={item.pressed}
        title={item.disabled && item.reason ? item.reason : undefined}
        disabled={item.disabled && !item.reason}
        use:disabledReason={{ disabled: !!item.disabled && !!item.reason, reason: item.reason ?? "" }}
        bind:this={menuEls[i]}
        onclick={() => choose(item)}
        {...item.attrs}
        onkeydown={(e) => overflow.menuKeyboard.handleKeydown(e, enabledMenuEls().indexOf(menuEls[i] as HTMLButtonElement))}
      ><Icon svg={item.icon} />{item.label}</button>
    {/each}
  </OverflowMenu>
  <!-- Hidden rows the widths are read from: every item with its label, every item as an icon, and the More button. -->
  <div class="sc-overflow-measure" class:reserve aria-hidden="true" inert>
    <div data-measure="full" bind:this={fullRow}>
      {#each items as item (item.id)}
        <button type="button" class="sc-overflow-item btn-ghost" tabindex="-1"><Icon svg={item.icon} /><span>{item.label}</span></button>
      {/each}
    </div>
    <div data-measure="icons" bind:this={iconRow}>
      {#each items as item (item.id)}
        <button type="button" class="sc-overflow-item btn-ghost" tabindex="-1"><Icon svg={item.icon} /></button>
      {/each}
      <button type="button" class="sc-overflow-item btn-ghost" tabindex="-1" bind:this={moreEl}><Icon svg={ICONS.more} /></button>
    </div>
  </div>
</div>

<style lang="scss">
  .sc-overflow {
    position: relative;
    min-width: 0;
    flex: 1 1 auto;
    overflow: hidden;
  }
  .sc-overflow-visible {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    white-space: nowrap;
  }
  .sc-overflow-item {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    flex: none;
    cursor: pointer;
    &:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
    }
  }
  .sc-overflow-measure {
    position: absolute;
    visibility: hidden;
    pointer-events: none;
    height: 0;
    overflow: hidden;
    white-space: nowrap;
    > div {
      display: flex;
      gap: var(--space-1);
      width: max-content;
    }
    /* In flow at no height, the icon row gives the bar its natural width. */
    &.reserve {
      position: static;
      > [data-measure="full"] {
        position: absolute;
      }
    }
  }
  /* Touch-target floor: every control keeps the coarse-pointer hit size. */
  @media (pointer: coarse) {
    .sc-overflow-item {
      min-width: var(--input-height-coarse);
      min-height: var(--input-height-coarse);
    }
  }
</style>
