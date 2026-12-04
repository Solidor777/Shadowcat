<script lang="ts">
  import SettingsLayout from "../SettingsLayout.svelte";
  import SettingsRow from "../SettingsRow.svelte";
  import Select from "../Select.svelte";
  import type { SettingsCategory } from "../settingsCategories";

  /** A row's value, changed through its `Select`. */
  let choice = $state("a");
  /** The number of times the row's reset button ran. */
  let resets = $state(0);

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
      id: "drafts",
      label: "Drafts",
      description: "",
      group: "core",
      sections: [{ id: "form", label: "Form", render: formBody }],
    },
  ];
</script>

{#snippet rowsBody()}
  <SettingsRow label="Toggle"><input type="checkbox" aria-label="Toggle" /></SettingsRow>
  <SettingsRow label="Choice">
    <Select
      label="Choice"
      value={choice}
      options={[{ value: "a", label: "Option A" }, { value: "b", label: "Option B" }]}
      onchange={(next) => (choice = next)}
    />
  </SettingsRow>
  <SettingsRow label="Resettable" changed onreset={() => resets++}><span>{resets}</span></SettingsRow>
{/snippet}
{#snippet formBody()}
  <!-- A form with its own Save button: editing a field applies nothing yet. -->
  <input type="text" aria-label="Draft" />
{/snippet}

<SettingsLayout title="Settings" {groups} {categories} />
