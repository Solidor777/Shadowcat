<script lang="ts">
  import { t, createMenuKeyboard } from "@shadowcat/ui-kit";
  import type { MenuCommand } from "./engine/policy";

  /** The per-tab/floating-header command menu. Framework-only: no dockview
   * import here — `mountPanelMenu` mounts this component imperatively via
   * Svelte's `mount()` and translates its `onCommand` callback into a
   * `LayoutOp` via `opForMenuCommand` on its own side, so this component
   * never needs to know an engine exists at all. */
  let {
    onCommand,
    onClose,
  }: {
    /** Called once with the chosen command, right before the popover closes itself. */
    onCommand: (cmd: MenuCommand) => void;
    /** Closes the popover. `returnFocus` (default true) lets Tab close it WITHOUT forcing
     * focus back to the invoking tab — see the Tab case below. */
    onClose: (returnFocus?: boolean) => void;
  } = $props();

  const items: {
    /** The command this item dispatches on activation. */
    cmd: MenuCommand;
    /** The i18n key for this item's visible label. */
    labelKey: string;
  }[] = [
    { cmd: "dockRight", labelKey: "panels.dockRight" },
    { cmd: "dockBottom", labelKey: "panels.dockBottom" },
    { cmd: "dockLeft", labelKey: "panels.dockLeft" },
    { cmd: "float", labelKey: "panels.float" },
    { cmd: "minimize", labelKey: "panels.minimize" },
    { cmd: "popOut", labelKey: "panels.popOut" },
    { cmd: "close", labelKey: "panels.close" },
  ];

  let itemEls: HTMLButtonElement[] = [];

  // Menu items are a flat list per the WAI-ARIA Menu pattern: arrow keys move
  // DOM focus directly — no separate "activate" step, since a menuitem's own
  // activation IS selecting it via Enter/Space/click. Escape closes the MENU
  // POPUP only, through `menuKeyboard`'s coordinator registration (held for
  // the component's mounted lifetime); a floating PANEL's own Escape-to-close
  // is a separate registration made by `DockviewEngine.#wireFloatingA11y`.
  const menuKeyboard = createMenuKeyboard(() => itemEls, (returnFocus) => onClose(returnFocus));
  $effect(() => {
    menuKeyboard.activate();
    return () => menuKeyboard.deactivate();
  });
  /** Forwards a menu item's keydown to the shared APG menu-keyboard handler.
   * @param event The keydown event.
   * @param index The item's index within `items`.
   * @example
   * ```
   * // private function; not part of the public API — used only in this
   * // component's own menu-item template below
   * declare const event: KeyboardEvent;
   * onKeydown(event, 0);
   * ```
   */
  function onKeydown(event: KeyboardEvent, index: number): void {
    menuKeyboard.handleKeydown(event, index);
  }
</script>

<div class="sc-panel-menu sc-enter-drop" role="menu">
  {#each items as item, i (item.cmd)}
    <button
      type="button"
      role="menuitem"
      class="sc-panel-menu-item btn-ghost"
      data-testid="panel-menu-{item.cmd}"
      bind:this={itemEls[i]}
      onclick={() => onCommand(item.cmd)}
      onkeydown={(event) => onKeydown(event, i)}
    >{t(item.labelKey)}</button>
  {/each}
  <!-- Discovery for the floating window's keyboard move/resize (the floating
       dialog's aria-label carries the same text for AT users; sighted
       keyboard users get it here). Presentation only — not a menuitem. -->
  <div class="sc-panel-menu-hint">{t("panels.floatingShortcuts")}</div>
</div>

<style lang="scss">
  .sc-panel-menu {
    display: flex;
    flex-direction: column;
    min-width: 9rem;
    // The menu is painted --surface-overlay, so a ghost item's default hover fill would match it.
    --ghost-hover-fill: var(--surface-base);
    padding: var(--space-1);
    border: 1px solid var(--border);
    border-radius: 0.375rem;
    background: var(--surface-overlay);
    box-shadow: var(--shadow-elevated);
  }
  .sc-panel-menu-hint {
    margin-top: var(--gap-group);
    padding: var(--space-1-5) 0.75rem 0.25rem;
    border-top: 1px solid var(--border);
    color: var(--text-muted);
    font-size: var(--font-size-label);
  }
  .sc-panel-menu-item {
    /* Touch target floor (mobile invariant); comfortably above the 24px a11y floor too. */
    min-height: 36px;
    padding: 0 0.75rem;
    border-radius: 0.25rem;
    color: var(--text-primary);
    font-size: var(--font-size-label);
    text-align: left;

    &:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
    }

    @media (pointer: coarse) {
      min-height: var(--input-height-coarse);
    }
  }
</style>
