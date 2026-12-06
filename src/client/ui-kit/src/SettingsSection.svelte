<script lang="ts">
  import { getContext, setContext, type Component } from "svelte";
  import {
    SETTINGS_FILTER_KEY,
    SETTINGS_SECTION_KEY,
    type SettingsCategorySection,
    type SettingsFilter,
    type SettingsSectionState,
  } from "./settingsCategories";

  let {
    section,
    landed = false,
    landRequest = 0,
  }: {
    /** The section to draw: its heading, optional description and body. */
    section: SettingsCategorySection;
    /** Whether another panel's request just opened this section's page; draws an accent border. */
    landed?: boolean;
    /** Counts the requests that landed on this section's page; each increase scrolls a landed section into view again, including one whose `landed` flag stays true. */
    landRequest?: number;
  } = $props();

  // Present only inside a `SettingsLayout`; elsewhere the section never filters.
  const filter = getContext<SettingsFilter | undefined>(SETTINGS_FILTER_KEY);
  const query = $derived(filter?.query.trim().toLowerCase() ?? "");
  // A section whose heading or description matches the search stays whole: a manager section holds
  // no `SettingsRow`, and a row inside it must not hide behind a query that names the section.
  const matched = $derived(
    query !== "" && (section.label.toLowerCase().includes(query) || (section.description ?? "").toLowerCase().includes(query)),
  );
  setContext<SettingsSectionState>(SETTINGS_SECTION_KEY, {
    get matched() {
      return matched;
    },
  });

  /** The section's element, for scrolling a landed section into view. */
  let sectionEl = $state<HTMLDetailsElement | null>(null);

  // A section a request landed on scrolls into view: its page can sit below the fold of the panel's
  // scroller (a short viewport), and the highlight alone does not reveal it. "nearest" moves the
  // scroller only as far as needed. `landRequest` is read so a repeat request for the section that
  // is already landed, after the user scrolled away, scrolls again.
  $effect(() => {
    void landRequest;
    if (landed && sectionEl !== null) sectionEl.scrollIntoView({ block: "nearest" });
  });
</script>

<details bind:this={sectionEl} data-section={section.id} class="sc-settings-section" class:filtering={query !== ""} class:matched class:landed data-landed={landed ? "true" : undefined} open>
  <summary>{section.label}</summary>
  {#if section.description}<p class="sc-settings-section-description">{section.description}</p>{/if}
  <div class="sc-settings-section-body">
    {#if section.render}
      {@render section.render()}
    {:else if section.contribution}
      {@const SectionComponent = section.contribution.component as Component<Record<string, unknown>>}
      <SectionComponent {...(section.contribution.props ?? {})} />
    {/if}
  </div>
</details>

<style lang="scss">
  .sc-settings-section {
    border: 1px solid var(--border);
    border-radius: var(--radius-1);
    background: var(--surface-raised);
    summary {
      padding: var(--space-2) var(--space-3);
      font-weight: var(--font-weight-heading);
      cursor: pointer;
    }
    > :not(summary) {
      margin-inline: var(--space-3);
    }
    > :last-child {
      margin-block-end: var(--space-3);
    }
  }
  // The section a request just opened: a thicker accent border, so the arrival shows without relying on
  // the fill colour alone.
  .sc-settings-section.landed {
    border-color: var(--accent);
    box-shadow: 0 0 0 1px var(--accent);
  }
  .sc-settings-section-description {
    margin: 0;
    color: var(--text-muted);
  }
  .sc-settings-section-body {
    display: grid;
    gap: var(--gap-row);
  }
  // While a settings search is active, a section that does not match disappears once every row
  // inside it is hidden.
  .sc-settings-section.filtering:not(.matched):not(:has(:global(.sc-settings-row):not([hidden]))) {
    display: none;
  }
  @media (pointer: coarse) {
    .sc-settings-section summary {
      min-height: var(--input-height-coarse);
    }
  }
</style>
