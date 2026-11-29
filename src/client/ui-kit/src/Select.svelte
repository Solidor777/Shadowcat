<script module lang="ts">
  /** One choice of a `Select`. */
  export interface SelectOption {
    /** The value reported through `onchange` when this option is picked. */
    value: string;
    /** Translated text shown for the option. */
    label: string;
  }

  /** Longest list drawn as an app-styled listbox; a longer list falls back to the native select, whose own scrolling and search suit it. */
  export const SELECT_MENU_MAX_OPTIONS = 12;
</script>

<script lang="ts">
  import { tick } from "svelte";
  import Popover from "./Popover.svelte";

  let {
    options,
    value,
    onchange,
    label,
    disabled = false,
    id,
    testid,
  }: {
    /** The choices, in display order. */
    options: SelectOption[];
    /** The `value` of the chosen option. */
    value: string;
    /** Called with the picked option's value. */
    onchange: (value: string) => void;
    /** Translated accessible name of the control. */
    label: string;
    /** Renders the control inert when `true`. */
    disabled?: boolean;
    /** The id of the focusable control, for an external `<label for>`. */
    id?: string;
    /** Value of the control's `data-testid`. */
    testid?: string;
  } = $props();

  let open = $state(false);
  let button = $state<HTMLButtonElement | null>(null);
  let optionEls = $state<HTMLElement[]>([]);
  let menuWidth = $state(0);

  const chosen = $derived(options.find((o) => o.value === value));

  /**
   * Opens the listbox and moves focus to the chosen option (the first when none is chosen).
   * @example
   * ```
   * // private function; called from the button's handlers
   * openMenu();
   * ```
   */
  async function openMenu(): Promise<void> {
    if (disabled) return;
    menuWidth = button?.offsetWidth ?? 0;
    open = true;
    await tick();
    const index = Math.max(
      0,
      options.findIndex((o) => o.value === value),
    );
    optionEls[index]?.focus();
  }

  /**
   * Closes the listbox without touching focus.
   * @example
   * ```
   * // private function; passed to Popover as onClose
   * closeMenu();
   * ```
   */
  function closeMenu(): void {
    open = false;
  }

  /**
   * Reports the picked value, closes the listbox and returns focus to the button.
   * @param next - The picked option's value.
   * @example
   * ```
   * // private function; called from an option's click and Enter handlers
   * pick("v1");
   * ```
   */
  function pick(next: string): void {
    onchange(next);
    open = false;
    button?.focus();
  }

  /**
   * Opens the listbox from the keyboard: Enter, Space, ArrowDown and ArrowUp.
   * @param e - The keydown event on the button.
   * @example
   * ```
   * // private function; wired to the button's onkeydown
   * declare const e: KeyboardEvent;
   * onButtonKeydown(e);
   * ```
   */
  function onButtonKeydown(e: KeyboardEvent): void {
    if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (open) closeMenu();
      else void openMenu();
    }
  }

  /**
   * Suppresses the click a released Space would raise after its keydown already toggled the listbox.
   * @param e - The keyup event on the button.
   * @example
   * ```
   * // private function; wired to the button's onkeyup
   * declare const e: KeyboardEvent;
   * onButtonKeyup(e);
   * ```
   */
  function onButtonKeyup(e: KeyboardEvent): void {
    if (e.key === " ") e.preventDefault();
  }

  /**
   * Index of the next option after `from` (wrapping) whose label starts with `char`, or -1.
   * @param char - The typed character.
   * @param from - The index to search after.
   * @returns The matching index, or -1 when no label matches.
   * @example
   * ```
   * // private function; used by type-ahead
   * nextMatch("c", 0);
   * ```
   */
  function nextMatch(char: string, from: number): number {
    const lower = char.toLowerCase();
    for (let step = 1; step <= options.length; step++) {
      const i = (from + step) % options.length;
      if (options[i].label.toLowerCase().startsWith(lower)) return i;
    }
    return -1;
  }

  /**
   * Handles a key on the option at `index`: arrows, Home and End move, a letter jumps by first
   * letter, Enter and Space pick. Escape is handled by Popover.
   * @param e - The keydown event.
   * @param index - The index of the focused option.
   * @example
   * ```
   * // private function; wired to each option's onkeydown
   * declare const e: KeyboardEvent;
   * onOptionKeydown(e, 0);
   * ```
   */
  function onOptionKeydown(e: KeyboardEvent, index: number): void {
    const last = options.length - 1;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        optionEls[Math.min(index + 1, last)]?.focus();
        break;
      case "ArrowUp":
        e.preventDefault();
        optionEls[Math.max(index - 1, 0)]?.focus();
        break;
      case "Home":
        e.preventDefault();
        optionEls[0]?.focus();
        break;
      case "End":
        e.preventDefault();
        optionEls[last]?.focus();
        break;
      case "Enter":
      case " ":
        e.preventDefault();
        pick(options[index].value);
        break;
      default:
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const match = nextMatch(e.key, index);
          if (match >= 0) optionEls[match]?.focus();
        }
    }
  }

  /**
   * Reports the value of the native select's chosen option.
   * @param e - The change event of the native select.
   * @example
   * ```
   * // private function; wired to the native select's onchange
   * declare const e: Event;
   * onNativeChange(e);
   * ```
   */
  function onNativeChange(e: Event): void {
    onchange((e.currentTarget as HTMLSelectElement).value);
  }
</script>

{#if options.length <= SELECT_MENU_MAX_OPTIONS}
  <button
    type="button"
    class="sc-select"
    {id}
    data-testid={testid}
    aria-haspopup="listbox"
    aria-expanded={open}
    aria-label={label}
    {disabled}
    bind:this={button}
    onclick={() => (open ? closeMenu() : void openMenu())}
    onkeydown={onButtonKeydown}
    onkeyup={onButtonKeyup}
  >
    <span class="sc-select__value">{chosen?.label ?? ""}</span>
  </button>
  <Popover anchor={button} {open} onClose={closeMenu} {label}>
    <div class="sc-select__list" role="listbox" aria-label={label} style:min-width="{menuWidth}px">
      {#each options as option, i (option.value)}
        <div
          class="sc-select__option"
          role="option"
          tabindex="-1"
          aria-selected={option.value === value}
          data-value={option.value}
          bind:this={optionEls[i]}
          onclick={(e) => {
            // The listbox renders inline, so inside a <label> this click would activate the label,
            // which re-clicks the trigger and reopens the list. A cancelled click skips that
            // activation; stopPropagation cannot, because Svelte delegates click to the document.
            e.preventDefault();
            pick(option.value);
          }}
          onkeydown={(e) => onOptionKeydown(e, i)}
        >
          {option.label}
        </div>
      {/each}
    </div>
  </Popover>
{:else}
  <select {id} data-testid={testid} aria-label={label} {disabled} {value} onchange={onNativeChange}>
    {#each options as option (option.value)}
      <option value={option.value}>{option.label}</option>
    {/each}
  </select>
{/if}

<style lang="scss">
  // The trigger takes the global field look (surface, border, radius) and draws the same
  // theme-colored chevron as a single-row select.
  .sc-select {
    display: inline-flex;
    align-items: center;
    justify-content: flex-start;
    min-width: 0;
    padding: var(--space-2) var(--space-6) var(--space-2) var(--space-2);
    text-align: start;
    background-color: var(--surface-overlay);
    color: var(--text-primary);
    border: 1px solid var(--border-field);
    border-radius: var(--radius-1);
    cursor: pointer;
    background-image:
      linear-gradient(45deg, transparent 50%, var(--text-muted) 50%),
      linear-gradient(135deg, var(--text-muted) 50%, transparent 50%);
    background-position:
      calc(100% - 14px) 50%,
      calc(100% - 9px) 50%;
    background-size: 5px 5px;
    background-repeat: no-repeat;
    &:disabled {
      opacity: 0.5;
      cursor: default;
    }
    &:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 1px;
    }
  }
  // Long labels truncate inside the trigger instead of widening it.
  .sc-select__value {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sc-select__list {
    display: flex;
    flex-direction: column;
  }
  .sc-select__option {
    display: flex;
    align-items: center;
    padding: var(--space-2);
    border-radius: var(--radius-1);
    color: var(--text-primary);
    cursor: pointer;
    white-space: nowrap;
    &[aria-selected="true"] {
      background: color-mix(in srgb, var(--accent) 22%, var(--surface-overlay));
    }
    &:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
    }
  }
  @media (hover: hover) and (pointer: fine) {
    .sc-select__option:hover {
      background: var(--surface-base);
    }
  }
  @media (pointer: coarse) {
    .sc-select,
    .sc-select__option {
      min-height: var(--input-height-coarse);
    }
  }
</style>
