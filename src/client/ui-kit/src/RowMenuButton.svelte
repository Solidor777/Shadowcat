<script lang="ts">
  import Icon from "./Icon.svelte";
  import { ICONS } from "./icons";
  import type { ContextMenuItem, ContextMenuRequest } from "./contextMenu";

  let {
    getItems,
    label,
    onOpen,
    disabled = false,
    outlined = false,
  }: {
    /** Reads the row's menu items when the button is pressed; an empty list opens nothing. */
    getItems: () => ContextMenuItem[];
    /** Translated accessible name of the button. */
    label: string;
    /** Receives the request to open; the caller renders `ContextMenu` from it. */
    onOpen: (request: ContextMenuRequest) => void;
    /** Renders the button inert when `true`. */
    disabled?: boolean;
    /** Draws a border and a raised fill so the button reads as a control on a plain background. */
    outlined?: boolean;
  } = $props();

  /**
   * Opens the row menu at the button's bottom-left corner.
   * @param e - The click event; its current target is the button.
   * @example
   * ```
   * // private function; wired to the button's onclick
   * declare const e: MouseEvent;
   * openMenu(e);
   * ```
   */
  function openMenu(e: MouseEvent): void {
    const items = getItems();
    if (items.length === 0) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    onOpen({ x: rect.left, y: rect.bottom, items });
  }
</script>

<button
  type="button"
  class="sc-row-menu-button btn-ghost"
  class:outlined
  aria-haspopup="menu"
  aria-label={label}
  {disabled}
  onclick={openMenu}
><Icon svg={ICONS.more} /></button>

<style lang="scss">
  .sc-row-menu-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    min-width: var(--input-height-coarse);
    min-height: var(--input-height-coarse);
    color: var(--text-muted);
    cursor: pointer;
    // --border-field is the control-edge token (3:1 against the field fill); --border is a divider tone that vanishes on a card of the same fill.
    // The raised fill is skipped on hover and press so the ghost hover fill stays visible regardless of cascade order.
    &.outlined {
      border: 1px solid var(--border-field);
    }
    &.outlined:not(:hover, :active) {
      background: var(--surface-raised);
    }
    &:disabled {
      opacity: 0.5;
      cursor: default;
    }
    &:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
    }
  }
</style>
