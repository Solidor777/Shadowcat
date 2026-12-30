<script lang="ts">
  import { getContext, type Snippet } from "svelte";
  import Icon from "./Icon.svelte";
  import { ICONS } from "./icons";
  import { t } from "./i18n.svelte";
  import { longPressLabel } from "./longPressLabel";
  import {
    SETTINGS_FILTER_KEY,
    SETTINGS_SAVED_KEY,
    SETTINGS_SECTION_KEY,
    type SettingsFilter,
    type SettingsSaved,
    type SettingsSectionState,
  } from "./settingsCategories";

  let {
    label,
    description,
    tooltip,
    changed = false,
    onreset,
    children,
    controlId,
  }: {
    /** The translated setting name, shown left of the control. */
    label: string;
    /** An optional translated line under the label. */
    description?: string;
    /** An optional translated explanation shown on hovering the name, or on holding it by touch. */
    tooltip?: string;
    /** Whether the value differs from its default; shows the reset button when `onreset` is also given. */
    changed?: boolean;
    /** Called when the reset button is pressed. */
    onreset?: () => void;
    /** The control, drawn right of the label. */
    children: Snippet;
    /** The id of the control inside `children`; the label then targets it. */
    controlId?: string;
  } = $props();

  // Present only inside a `SettingsLayout`; elsewhere the row never hides.
  const filter = getContext<SettingsFilter | undefined>(SETTINGS_FILTER_KEY);
  const section = getContext<SettingsSectionState | undefined>(SETTINGS_SECTION_KEY);
  const saved = getContext<SettingsSaved | undefined>(SETTINGS_SAVED_KEY);
  const hidden = $derived.by(() => {
    if (section?.matched) return false;
    const query = filter?.query.trim().toLowerCase() ?? "";
    if (query === "") return false;
    return !label.toLowerCase().includes(query) && !(description ?? "").toLowerCase().includes(query);
  });
</script>

{#snippet name()}
  {#if controlId}
    <label class="sc-settings-row-label" for={controlId}>{label}</label>
  {:else}
    <span class="sc-settings-row-label">{label}</span>
  {/if}
{/snippet}

<div class="sc-settings-row" {hidden}>
  <div class="sc-settings-row-text">
    {#if tooltip}
      <span title={tooltip} use:longPressLabel={{ label: tooltip }}>{@render name()}</span>
    {:else}
      {@render name()}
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
        onclick={() => {
          onreset?.();
          saved?.mark();
        }}
      ><Icon svg={ICONS.reset} /></button>
    {/if}
  </div>
</div>

<style lang="scss">
  .sc-settings-row {
    display: grid;
    // The label never shrinks below its longest word; a wide control gives way to it.
    grid-template-columns: minmax(min-content, 1fr) auto;
    align-items: center;
    gap: var(--space-2) var(--space-3);
    padding: var(--space-1) 0;
    // An author `display` would otherwise override the `hidden` attribute's own display rule.
    &[hidden] {
      display: none;
    }
  }
  .sc-settings-row-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .sc-settings-row-description {
    color: var(--text-muted);
    font-size: var(--font-size-sm);
  }
  .sc-settings-row-control {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    min-width: 0;
    :global(.sc-select) {
      min-width: 0;
      max-width: 100%;
    }
  }
  .sc-settings-row-reset {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    min-width: var(--input-height-coarse);
    min-height: var(--input-height-coarse);
    color: var(--text-muted);
    cursor: pointer;
    &:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
    }
  }
</style>
