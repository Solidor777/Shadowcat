<script lang="ts">
  import SettingsLayout from "../SettingsLayout.svelte";
  import SettingsRow from "../SettingsRow.svelte";
  import DialogHost from "../DialogHost.svelte";
  import type { SettingsCategory } from "../settingsCategories";
  import type { SettingsTransfer } from "../settingsTransfer";

  let {
    requestedCategory = null,
    onCategoryShown,
    transfer,
    width,
  }: {
    /** The category id to open, forwarded to the layout. */
    requestedCategory?: string | null;
    /** Called when the layout has handled the request. */
    onCategoryShown?: () => void;
    /** The transfer adapter forwarded to the layout; omitted for a layout without a toolbar. */
    transfer?: SettingsTransfer;
    /** The width in px of the wrapper around the layout. A test reads it back as the layout root's
     * `clientWidth` (jsdom reports 0 for every element); omitted leaves the width unmeasured. */
    width?: number;
  } = $props();

  /** Bumped by the rebuild button; every bump rebuilds the category and section objects. */
  let version = $state(0);

  const groups = [{ id: "core", label: "Core" }];
  const categories: SettingsCategory[] = $derived.by(() => {
    void version;
    return build();
  });

  /**
   * Builds fresh category and section objects, as a locale or contribution change does.
   * @returns The categories.
   * @example
   * const list = build();
   */
  function build(): SettingsCategory[] {
    return [
    {
      id: "general",
      label: "General",
      description: "Basics",
      group: "core",
      sections: [
        { id: "session", label: "Session", render: sessionBody },
        { id: "password", label: "Change password", render: passwordBody },
      ],
    },
    {
      id: "appearance",
      label: "Appearance",
      description: "Looks",
      tooltip: "Theme choices",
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
  }
</script>

<button type="button" onclick={() => version++}>Rebuild</button>

{#snippet sessionBody()}
  <SettingsRow label="Role"><input aria-label="Role" /></SettingsRow>
{/snippet}
{#snippet passwordBody()}
  <button type="button">Submit password</button>
{/snippet}
{#snippet themeBody()}
  <SettingsRow label="Theme"><input aria-label="Theme" /></SettingsRow>
{/snippet}
{#snippet languageBody()}
  <SettingsRow label="Language"><input aria-label="Language" /></SettingsRow>
{/snippet}

<div data-testid="settings-harness" style:width={width === undefined ? undefined : `${width}px`}>
  <SettingsLayout title="Settings" {groups} {categories} {requestedCategory} {onCategoryShown} {transfer} />
</div>
<DialogHost />
