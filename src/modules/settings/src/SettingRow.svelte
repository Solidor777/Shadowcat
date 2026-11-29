<script lang="ts">
  import { getAppContext, Select } from "@shadowcat/ui-kit";
  import type { SettingField } from "./registerSetting";

  let {
    field,
    labelKey,
  }: {
    /** The value binding rendered as a toggle, select or text input. */
    field: SettingField;
    /** i18n key of the row's label. */
    labelKey: string;
  } = $props();

  const { t } = getAppContext();

  /** Bumped after every write so `value` re-reads `field.get()` even when the getter reads no
   * reactive state of its own. */
  let revision = $state(0);
  const value = $derived.by(() => {
    revision;
    return field.get();
  });

</script>

<!-- A select draws its listbox inside this element; a <label> would forward a click on an option to the select's button and reopen it, so only the toggle and text rows are labels. -->
<svelte:element this={field.kind === "select" ? "div" : "label"} class="setting-row">
  <span>{t(labelKey)}</span>
  {#if field.kind === "toggle"}
    <input
      type="checkbox"
      aria-label={t(labelKey)}
      checked={value as boolean}
      onchange={(e) => {
        field.set(e.currentTarget.checked);
        revision += 1;
      }}
    />
  {:else if field.kind === "select"}
    <Select
      label={t(labelKey)}
      options={field.options.map((option) => ({ value: option.value, label: t(option.labelKey) }))}
      value={value as string}
      onchange={(next) => {
        field.set(next);
        revision += 1;
      }}
    />
  {:else}
    <input
      type="text"
      aria-label={t(labelKey)}
      placeholder={field.placeholder}
      value={value as string}
      onchange={(e) => {
        field.set(e.currentTarget.value);
        revision += 1;
      }}
    />
  {/if}
</svelte:element>

<style lang="scss">
  .setting-row {
    display: flex;
    align-items: center;
    gap: var(--gap-group);
  }
  @media (pointer: coarse) {
    .setting-row input {
      min-height: var(--input-height-coarse);
    }
  }
</style>
