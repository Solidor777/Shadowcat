<script lang="ts">
  import { createArrowGroup, Icon, ICONS, Popover, scrollFade } from "@shadowcat/ui-kit";
  import { EMOJI_SET } from "./emoji";

  let {
    onPick,
    label,
  }: {
    /** Called with the chosen emoji after the flyout closes. */
    onPick: (emoji: string) => void;
    /** Translated name of the smiley button and of the flyout. */
    label: string;
  } = $props();

  let open = $state(false);
  let trigger = $state<HTMLButtonElement | null>(null);
  let grid = $state<HTMLDivElement | null>(null);

  // One arrow-key group over the emoji buttons (a single Tab stop); focus lands on the first emoji
  // when the flyout opens so the keyboard can start at once. The grid wraps by width, so
  // "both" orientation steps through the emoji in reading order with any arrow key.
  $effect(() => {
    if (!open || !grid) return;
    const host = grid;
    const group = createArrowGroup({ getItems: () => [...host.querySelectorAll<HTMLElement>("button")], orientation: "both" });
    const detach = group.attach(host);
    host.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    return detach;
  });

  /** Closes the flyout, returns focus to the smiley button and reports the pick.
   * @param emoji The chosen emoji.
   * @example
   * ```
   * // internal; wired to each emoji button
   * choose("😀");
   * ```
   */
  function choose(emoji: string): void {
    open = false;
    trigger?.focus();
    onPick(emoji);
  }
</script>

<button
  type="button"
  class="emoji-trigger"
  data-testid="emoji-trigger"
  title={label}
  aria-label={label}
  aria-haspopup="dialog"
  aria-expanded={open}
  bind:this={trigger}
  onclick={() => (open = !open)}
><Icon svg={ICONS.smiley} /></button>
<Popover anchor={trigger} {open} onClose={() => (open = false)} placement="above" {label}>
  <div class="emoji-grid" bind:this={grid} use:scrollFade>
    {#each EMOJI_SET as emoji (emoji)}
      <button type="button" class="emoji-option" onclick={() => choose(emoji)}>{emoji}</button>
    {/each}
  </div>
</Popover>

<style lang="scss">
  .emoji-trigger {
    flex: 0 0 auto;
    min-width: 44px;
    min-height: 44px;
  }
  .emoji-grid {
    // Columns of at least 44px (the touch-target floor) share the row, so the row length follows the width.
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(44px, 1fr));
    width: min(22rem, calc(100vw - 24px));
    max-height: 240px;
    overflow-y: auto;
  }
  .emoji-option {
    min-width: 44px;
    min-height: 44px;
    padding: 0;
    font-size: var(--font-size-icon);
    background: transparent;
    border-color: transparent;
  }
  @media (hover: hover) and (pointer: fine) {
    .emoji-option:hover {
      background: var(--surface-base);
    }
  }
</style>
