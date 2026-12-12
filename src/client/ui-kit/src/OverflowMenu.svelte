<script lang="ts">
  import type { Snippet } from "svelte";
  import Popover from "./Popover.svelte";

  let {
    anchor,
    open,
    onClose,
    label,
    placement = "below",
    children,
  }: {
    /** The overflow button the menu attaches to. */
    anchor: HTMLElement | null;
    /** Whether the menu is shown. */
    open: boolean;
    /** Called when Escape, an outside press or Tab out asks to close. */
    onClose: () => void;
    /** Translated accessible name of the menu popover. */
    label: string;
    /** Which side of the anchor the menu opens on. */
    placement?: "below" | "above";
    /** The entries: buttons with the `sc-overflow-menu-item` and `btn-ghost` classes. */
    children: Snippet;
  } = $props();
</script>

<Popover {anchor} {open} {onClose} {label} {placement}>
  <div role="menu" class="sc-overflow-menu">{@render children()}</div>
</Popover>

<style lang="scss">
  // The entries render in the caller's markup, so their rules reach them with :global.
  .sc-overflow-menu {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    min-width: 10rem;
  }
  .sc-overflow-menu :global(.sc-overflow-menu-item) {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-height: 2rem;
    padding: 0 var(--space-2);
    border-radius: var(--radius-1);
    color: var(--text-primary);
    text-align: left;
    white-space: nowrap;
    cursor: pointer;
  }
  .sc-overflow-menu :global(.sc-overflow-menu-item:focus-visible) {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  /* Touch-target floor: menu entries keep the coarse-pointer hit size. */
  @media (pointer: coarse) {
    .sc-overflow-menu :global(.sc-overflow-menu-item) {
      min-height: var(--input-height-coarse);
    }
  }
</style>
