<script lang="ts">
  import { createMenuKeyboard } from "./MenuKeyboard";
  import { t } from "./i18n.svelte";
  import Icon from "./Icon.svelte";
  import { disabledReason } from "./disabledReason";
  import { ICONS, type IconName } from "./icons";
  import type { ContextMenuItem } from "./contextMenu";
  import { toBody } from "./toBody";

  let {
    items,
    x,
    y,
    onClose,
  }: {
    /** The entries, in display order. */
    items: ContextMenuItem[];
    /** Viewport x of the opening gesture; the menu's left edge, shifted left to stay on screen. */
    x: number;
    /** Viewport y of the opening gesture; the menu's top edge, shifted up to stay on screen. */
    y: number;
    /** Called once when the menu should leave the page (item chosen, Escape, outside press, Tab). */
    onClose: () => void;
  } = $props();

  /** Gap kept between the menu and the viewport edge when it is shifted to fit. */
  const EDGE_PX = 4;

  let menuEl = $state<HTMLDivElement | null>(null);
  let itemEls: HTMLButtonElement[] = $state([]);
  /** The element focused when the menu opened; focus returns there on a keyboard dismissal. */
  let opener: Element | null = null;
  let left = $state(0);
  let top = $state(0);

  /**
   * Closes the menu, optionally returning focus to the element that held it on open.
   * @param returnFocus - Whether to restore focus; `false` when focus is moving on purpose.
   * @example
   * ```
   * // private function; wired to Escape, Tab, outside press and item choice
   * close(true);
   * ```
   */
  function close(returnFocus = true): void {
    menuKeyboard.deactivate();
    onClose();
    if (returnFocus && opener instanceof HTMLElement) opener.focus();
  }

  /**
   * The focusable items in order: a disabled button cannot take focus, so arrow navigation skips it.
   * @returns The enabled item buttons.
   * @example
   * ```
   * // private function; read by the keyboard handler on every keypress
   * enabledEls();
   * ```
   */
  function enabledEls(): HTMLButtonElement[] {
    return itemEls.filter((el) => el && !el.disabled);
  }

  const menuKeyboard = createMenuKeyboard(enabledEls, close);

  /**
   * Runs one item's action after closing the menu.
   * @param item - The chosen item.
   * @example
   * ```
   * // private function; wired to each item's onclick
   * declare const item: ContextMenuItem;
   * choose(item);
   * ```
   */
  function choose(item: ContextMenuItem): void {
    if (item.disabled) return;
    close();
    item.action();
  }

  // Lifetime: remember the opener, register Escape, focus the first enabled item. A change of
  // `items` identity does not re-run this; the menu is rebuilt per open.
  $effect(() => {
    opener = document.activeElement;
    menuKeyboard.activate();
    itemEls.find((el) => !el.disabled)?.focus();
    return () => menuKeyboard.deactivate();
  });

  // Shift the menu so its box stays inside the viewport once its size is known.
  $effect(() => {
    const rect = menuEl?.getBoundingClientRect();
    const width = rect?.width ?? 0;
    const height = rect?.height ?? 0;
    left = Math.max(EDGE_PX, Math.min(x, window.innerWidth - width - EDGE_PX));
    top = Math.max(EDGE_PX, Math.min(y, window.innerHeight - height - EDGE_PX));
  });
</script>

<!-- The host is the template's single root and lives under the body (see `toBody`), so a scroll
  area's fade mask around the opener cannot hold the menu below the status bar.
  Outside-press dismissal: the menu itself sits one layer above the backdrop. -->
<div class="sc-context-host" use:toBody>
  <div
    class="sc-context-backdrop"
    role="presentation"
    data-testid="context-menu-backdrop"
    onpointerdown={() => close(false)}
    oncontextmenu={(e) => {
      e.preventDefault();
      close(false);
    }}
  ></div>
  <div
    class="sc-context-menu sc-enter-drop"
    role="menu"
    aria-label={t("contextMenu.label")}
    data-testid="context-menu"
    bind:this={menuEl}
    style:left="{left}px"
    style:top="{top}px"
  >
    {#each items as item, i (item.id)}
      {#if item.separatorBefore && i > 0}<div class="sc-context-separator" role="separator"></div>{/if}
      <button
        type="button"
        role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
        aria-checked={item.checked}
        class="sc-context-item btn-ghost"
        class:danger={item.danger}
        data-testid={"context-menu-item-" + item.id}
        disabled={item.disabled && !item.reason}
        aria-disabled={item.disabled && item.reason ? "true" : undefined}
        title={item.disabled ? item.reason : undefined}
        use:disabledReason={{ disabled: !!item.disabled && !!item.reason, reason: item.reason ?? "" }}
        bind:this={itemEls[i]}
        onclick={() => choose(item)}
        onkeydown={(e) => menuKeyboard.handleKeydown(e, enabledEls().indexOf(itemEls[i] as HTMLButtonElement))}
      >{#if item.checked !== undefined}<span class="sc-context-check" aria-hidden="true">{#if item.checked}<Icon svg={ICONS.check} />{/if}</span>{/if}{#if item.icon}<Icon svg={ICONS[item.icon as IconName]} />{/if}{t(item.labelKey)}</button>
    {/each}
  </div>
</div>

<style lang="scss">
  .sc-context-host {
    display: contents;
  }
  .sc-context-backdrop {
    position: fixed;
    inset: 0;
    z-index: calc(var(--z-popover) - 1);
  }
  .sc-context-menu {
    position: fixed;
    z-index: var(--z-popover);
    display: flex;
    flex-direction: column;
    min-width: 10rem;
    padding: var(--space-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-2);
    background: var(--surface-overlay);
    // The menu items are ghost buttons; their hover fill must differ from the menu's own fill.
    --ghost-hover-fill: var(--surface-base);
    box-shadow: var(--shadow-elevated);
  }
  /* Touch-target floor (mobile invariant). */
  // Reserves the check mark's width so toggle labels line up whether checked or not.
  .sc-context-check {
    display: inline-flex;
    width: 1.25em;
  }
  // A divider between item groups; it is a flex child, so it spans the menu's inner width.
  .sc-context-separator {
    height: 1px;
    margin: var(--space-1) var(--space-2);
    background: var(--border);
  }
  .sc-context-item {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-height: 44px;
    padding: 0 var(--space-2);
    border-radius: var(--radius-1);
    color: var(--text-primary);
    text-align: left;
    cursor: pointer;
    &.danger {
      color: var(--danger);
    }
    &:disabled,
    &[aria-disabled="true"] {
      opacity: 0.5;
      cursor: default;
    }
    &:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
    }
  }
</style>
