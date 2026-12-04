<script lang="ts">
  import { getContext } from "svelte";
  import SettingsRow from "../SettingsRow.svelte";
  import Select from "../Select.svelte";
  import { SETTINGS_SAVED_KEY, type SettingsSaved } from "../settingsCategories";

  /** The sink the open settings layout publishes. */
  const saved = getContext<SettingsSaved | undefined>(SETTINGS_SAVED_KEY);

  /** A row's value, changed through its `Select`. */
  let choice = $state("a");
  /** The number of times the row's reset button ran. */
  let resets = $state(0);
</script>

<SettingsRow label="Toggle"><input type="checkbox" aria-label="Toggle" onchange={() => saved?.mark()} /></SettingsRow>
<SettingsRow label="Choice">
  <Select
    label="Choice"
    value={choice}
    options={[{ value: "a", label: "Option A" }, { value: "b", label: "Option B" }]}
    onchange={(next) => {
      choice = next;
      saved?.mark();
    }}
  />
</SettingsRow>
<SettingsRow label="Resettable" changed onreset={() => resets++}><span>{resets}</span></SettingsRow>
<!-- A row whose control applies nothing: a draft, or a value the app refused. -->
<SettingsRow label="Draft"><input type="text" aria-label="Draft" /></SettingsRow>
