<script lang="ts">
  import type { Snippet } from "svelte";
  import Icon from "./Icon.svelte";
  import { ICONS } from "./icons";
  import { t } from "./i18n.svelte";

  let {
    label,
    description,
    changed = false,
    onreset,
    children,
    controlId,
  }: {
    /** The translated setting name, shown left of the control. */
    label: string;
    /** An optional translated line under the label. */
    description?: string;
    /** Whether the value differs from its default; shows the reset button when `onreset` is also given. */
    changed?: boolean;
    /** Called when the reset button is pressed. */
    onreset?: () => void;
    /** The control, drawn right of the label. */
    children: Snippet;
    /** The id of the control inside `children`; the label then targets it. */
    controlId?: string;
  } = $props();
</script>

<div class="sc-settings-row">
  <div class="sc-settings-row-text">
    {#if controlId}
      <label class="sc-settings-row-label" for={controlId}>{label}</label>
    {:else}
      <span class="sc-settings-row-label">{label}</span>
    {/if}
    {#if description}<span class="sc-settings-row-description">{description}</span>{/if}
  </div>
  <div class="sc-settings-row-control">
    {@render children()}
    {#if changed && onreset}
      <button
        type="button"
        class="sc-settings-row-reset btn-ghost"
        aria-label={t("ui.resetSetting", { setting: label })}
        title={t("ui.reset")}
        onclick={() => onreset?.()}
      ><Icon svg={ICONS.reset} /></button>
    {/if}
  </div>
</div>

<style lang="scss">
  .sc-settings-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--space-2) var(--space-3);
    padding: var(--space-1) 0;
  }
  .sc-settings-row-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .sc-settings-row-description {
    color: var(--text-secondary);
    font-size: var(--font-size-sm);
  }
  .sc-settings-row-control {
    display: flex;
    align-items: center;
    gap: var(--space-1);
  }
  .sc-settings-row-reset {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    min-width: var(--input-height-coarse);
    min-height: var(--input-height-coarse);
    color: var(--text-secondary);
    cursor: pointer;
    &:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
    }
  }
</style>
