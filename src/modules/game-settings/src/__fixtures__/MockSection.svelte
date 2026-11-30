<script lang="ts">
  import { SettingsRow } from "@shadowcat/ui-kit";

  let {
    label,
  }: {
    /** The row's label text. */
    label: string;
  } = $props();
</script>

<SettingsRow {label}><input aria-label={label} /></SettingsRow>
