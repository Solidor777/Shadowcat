<script lang="ts">
  import { getContext } from "svelte";
  import { getAppContext, Select, SettingsRow, SETTINGS_SAVED_KEY, type SettingsSaved } from "@shadowcat/ui-kit";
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
  // Present inside a `SettingsLayout`; a write shows its "Saved" note.
  const saved = getContext<SettingsSaved | undefined>(SETTINGS_SAVED_KEY);
  /** The id tying the row label to a toggle or text input. */
  const controlId = $props.id();

  /** Bumped after every write so `value` re-reads `field.get()` even when the getter reads no
   * reactive state of its own. */
  let revision = $state(0);
  const value = $derived.by(() => {
    revision;
    return field.get();
  });

</script>

<SettingsRow label={t(labelKey)} controlId={field.kind === "select" ? undefined : controlId}>
  {#if field.kind === "toggle"}
    <input
      id={controlId}
      type="checkbox"
      aria-label={t(labelKey)}
      checked={value as boolean}
      onchange={(e) => {
        field.set(e.currentTarget.checked);
        revision += 1;
        saved?.mark();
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
        saved?.mark();
      }}
    />
  {:else}
    <input
      id={controlId}
      type="text"
      aria-label={t(labelKey)}
      placeholder={field.placeholder}
      value={value as string}
      onchange={(e) => {
        field.set(e.currentTarget.value);
        revision += 1;
        saved?.mark();
      }}
    />
  {/if}
</SettingsRow>

<style lang="scss">
  @media (pointer: coarse) {
    :global(.sc-settings-row-control) input:where(:not([type="checkbox"], [type="radio"])) {
      min-height: var(--input-height-coarse);
    }
  }
</style>
