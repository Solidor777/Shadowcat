<script lang="ts">
  import SettingsLayout from "../SettingsLayout.svelte";
  import SettingsSavedControls from "./SettingsSavedControls.svelte";
  import type { SettingsCategory } from "../settingsCategories";

  /** Whether the layout shows its note; bound so code outside the layout can raise it. */
  let saved = $state(false);

  const groups = [{ id: "core", label: "Core" }];
  const categories: SettingsCategory[] = [
    {
      id: "applied",
      label: "Applied",
      description: "",
      group: "core",
      sections: [{ id: "rows", label: "Rows", render: rowsBody }],
    },
    {
      id: "other",
      label: "Other",
      description: "",
      group: "core",
      sections: [{ id: "empty", label: "Empty", render: otherBody }],
    },
  ];
</script>

{#snippet rowsBody()}
  <SettingsSavedControls />
{/snippet}
{#snippet otherBody()}
  <p>Nothing here.</p>
{/snippet}

<button type="button" onclick={() => (saved = true)}>Apply outside</button>
<SettingsLayout title="Settings" {groups} {categories} bind:saved />
