<script lang="ts">
  import { getAppContext } from "./appContext";
  import { copyText } from "./clipboard";
  import TextBox from "./TextBox.svelte";

  let {
    value,
    label,
    rows,
    copyLabel,
    copiedText,
    testid,
    onbegin,
    onfail,
  }: {
    /** The text shown and copied. */
    value: string;
    /** Accessible name of the field. */
    label: string;
    /** Visible line count. */
    rows: number;
    /** The Copy button's text. */
    copyLabel: string;
    /** The notification shown after a copy. */
    copiedText: string;
    /** Test hook on the field. */
    testid?: string;
    /** Runs before each copy, so the owner can clear its last result; the copy waits for it. */
    onbegin: () => Promise<void>;
    /** Runs when the clipboard refuses the write; the field is then selected for a copy by hand. */
    onfail: () => void;
  } = $props();

  const { notify } = getAppContext();

  let element = $state<HTMLTextAreaElement | undefined>(undefined);

  /**
   * Copies the shown text; on failure selects the field.
   * @returns Resolves once the outcome is shown; never rejects.
   * @example
   * ```
   * // private function; not part of the public API — wired to the Copy button
   * await copy();
   * ```
   */
  async function copy(): Promise<void> {
    await onbegin();
    if (await copyText(value)) {
      notify(copiedText);
      return;
    }
    onfail();
    element?.focus();
    element?.select();
  }
</script>

<!-- A read-only field and its Copy button, as two siblings so the owner's layout places them. A
     textarea wraps a long value instead of clipping it, and focusing selects it, so the value can be
     copied by hand where there is no clipboard API (plain-HTTP LAN). -->
<TextBox
  class="copy-field"
  readonly
  {rows}
  aria-label={label}
  data-testid={testid}
  {value}
  bind:element
  onfocus={(e) => e.currentTarget.select()}
/>
<button type="button" onclick={copy}>{copyLabel}</button>

<style lang="scss">
  :global(.sc-textbox.copy-field) {
    justify-self: stretch;
  }
  :global(.sc-textbox.copy-field textarea) {
    font-family: var(--font-mono);
    overflow-wrap: anywhere;
  }
</style>
