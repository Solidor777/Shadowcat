<script lang="ts">
  import { getContext } from "svelte";
  import { getAppContext, Select, SettingsRow, SETTINGS_SAVED_KEY, type SettingsSaved } from "@shadowcat/ui-kit";
  import type { SettingField } from "./registerSetting";
  import { userSettingWrites, writeUserSetting } from "./userSettings.svelte";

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

  // A write through `writeUserSetting` (this row's, or a tool's) re-reads the getter, which
  // need read no reactive state of its own.
  const value = $derived.by(() => {
    userSettingWrites();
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
        writeUserSetting({ field }, e.currentTarget.checked);
        saved?.mark();
      }}
    />
  {:else if field.kind === "select"}
    <Select
      label={t(labelKey)}
      options={field.options.map((option) => ({ value: option.value, label: t(option.labelKey) }))}
      value={value as string}
      onchange={(next) => {
        writeUserSetting({ field }, next);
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
        writeUserSetting({ field }, e.currentTarget.value);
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
