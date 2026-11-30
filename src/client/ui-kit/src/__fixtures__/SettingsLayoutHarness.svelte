<script lang="ts">
  import SettingsLayout from "../SettingsLayout.svelte";
  import SettingsRow from "../SettingsRow.svelte";
  import type { SettingsCategory } from "../settingsCategories";

  let {
    requestedCategory = null,
    onCategoryShown,
  }: {
    /** The category id to open, forwarded to the layout. */
    requestedCategory?: string | null;
    /** Called when the layout has handled the request. */
    onCategoryShown?: () => void;
  } = $props();

  const groups = [{ id: "core", label: "Core" }];
  const categories: SettingsCategory[] = [
    {
      id: "general",
      label: "General",
      description: "Basics",
      group: "core",
      sections: [{ id: "session", label: "Session", render: sessionBody }],
    },
    {
      id: "appearance",
      label: "Appearance",
      description: "Looks",
      group: "core",
      sections: [{ id: "theme", label: "Theme section", render: themeBody }],
    },
    {
      id: "languages",
      label: "Languages",
      description: "Speech",
      group: "core",
      sections: [{ id: "language", label: "Language section", render: languageBody }],
    },
  ];
</script>

{#snippet sessionBody()}
  <SettingsRow label="Role"><input aria-label="Role" /></SettingsRow>
{/snippet}
{#snippet themeBody()}
  <SettingsRow label="Theme"><input aria-label="Theme" /></SettingsRow>
{/snippet}
{#snippet languageBody()}
  <SettingsRow label="Language"><input aria-label="Language" /></SettingsRow>
{/snippet}

<SettingsLayout title="Settings" {groups} {categories} {requestedCategory} {onCategoryShown} />
