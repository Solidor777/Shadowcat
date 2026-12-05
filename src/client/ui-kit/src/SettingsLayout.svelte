<script lang="ts">
  import { setContext, untrack } from "svelte";
  import { createArrowGroup } from "./arrowGroup";
  import { deviceClass } from "./deviceClass.svelte";
  import SavedNote from "./SavedNote.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import { t } from "./i18n.svelte";
  import { SETTINGS_FILTER_KEY, SETTINGS_SAVED_KEY, type SettingsCategory, type SettingsFilter, type SettingsSaved } from "./settingsCategories";

  let {
    title,
    groups,
    categories,
    requestedCategory = null,
    onCategoryShown,
    saved = $bindable(false),
  }: {
    /** The translated window title, drawn as the top heading. */
    title: string;
    /** The group headings of the category list, in display order; a category lists under its `group`. */
    groups: {
      /** The group id a category names in its `group`. */
      id: string;
      /** The translated heading text. */
      label: string;
    }[];
    /** The pages, in display order. The layout adds the "All settings" page before them. */
    categories: SettingsCategory[];
    /** A category id to open. When it names one of `categories` that category becomes the open
     * page; an unknown id changes nothing. Either way `onCategoryShown` is called once per request. */
    requestedCategory?: string | null;
    /** Called after a `requestedCategory` was handled, so the requester can clear it. */
    onCategoryShown?: () => void;
    /** Whether the "Saved" note shows. Bind it to raise the note from code outside the layout (a panel's own
     * apply function); code inside the layout reports through `SETTINGS_SAVED_KEY`. */
    saved?: boolean;
  } = $props();

  /** The id of the built-in page that holds every section. */
  const ALL_ID = "all";

  /** The settings-search state, published to `SettingsRow`; mutated in place so readers stay current. */
  const filter: SettingsFilter = $state({ query: "" });
  setContext(SETTINGS_FILTER_KEY, filter);

  setContext<SettingsSaved>(SETTINGS_SAVED_KEY, {
    mark() {
      saved = true;
    },
  });

  /** The text typed in the category search. */
  let categoryQuery = $state("");
  /** The id of the open page. */
  let activeId = $state(ALL_ID);
  /** The id of the page a `requestedCategory` opened, while that page is still the open one; its sections
   * draw highlighted so the arrival is visible. Opening any other page clears it. */
  let landedId = $state<string | null>(null);
  /** Counts the requests that named a known category; `SettingsSection` scrolls a landed section into view on each, so a repeat request for the open page scrolls again. */
  let landRequest = $state(0);
  /** The element that holds the category buttons, for the arrow-key group. */
  let listEl = $state<HTMLElement | null>(null);

  const allCategory: SettingsCategory = $derived({
    id: ALL_ID,
    label: t("ui.settingsAll"),
    description: t("ui.settingsAllDescription"),
    group: "",
    // Section ids are unique per category only, so the combined page prefixes the category id.
    sections: categories.flatMap((category) => category.sections.map((section) => ({ ...section, id: category.id + ":" + section.id }))),
  });
  const visible = $derived(
    categories.filter((category) => category.label.toLowerCase().includes(categoryQuery.trim().toLowerCase())),
  );
  const pages = $derived([allCategory, ...visible]);
  const active = $derived([allCategory, ...categories].find((category) => category.id === activeId) ?? allCategory);
  // The one Tab stop: the open page, or "All settings" while the open page is filtered out of the list.
  const stopId = $derived(pages.some((page) => page.id === active.id) ? active.id : ALL_ID);
  const tabs = $derived(deviceClass() !== "pc");

  // The note describes the page it was raised on, so opening another page clears it.
  $effect(() => {
    void activeId;
    untrack(() => {
      saved = false;
      if (landedId !== activeId) landedId = null;
    });
  });

  // Only `requestedCategory` triggers the effect: a category list that changes while the request
  // is still waiting must not re-run it.
  $effect(() => {
    const id = requestedCategory;
    if (id === null) return;
    untrack(() => {
      if (categories.some((category) => category.id === id)) {
        activeId = id;
        landedId = id;
        landRequest += 1;
      }
      onCategoryShown?.();
    });
  });

  $effect(() => {
    const list = listEl;
    if (list === null) return;
    const group = createArrowGroup({
      getItems: () => [...list.querySelectorAll<HTMLElement>("[data-category]")],
      orientation: tabs ? "horizontal" : "vertical",
      onMove: (index) => {
        const id = list.querySelectorAll<HTMLElement>("[data-category]")[index]?.dataset.category;
        if (id !== undefined) activeId = id;
      },
    });
    return group.attach(list);
  });
</script>

<div class="sc-settings-root">
<div class="sc-settings-layout" class:tabs>
  <h2 class="panel-title">{title}</h2>
  <nav class="sc-settings-nav" aria-label={title}>
    <input
      type="search"
      class="sc-settings-search"
      aria-label={t("ui.settingsSearchCategories")}
      placeholder={t("ui.settingsSearchCategories")}
      bind:value={categoryQuery}
    />
    {#if tabs}
      <div class="sc-settings-tabs" role="tablist" aria-label={title} bind:this={listEl}>
        {#each pages as page (page.id)}
          <button
            type="button"
            role="tab"
            class="sc-settings-category"
            data-category={page.id}
            aria-selected={page.id === active.id}
            tabindex={page.id === stopId ? 0 : -1}
            onclick={() => (activeId = page.id)}>{page.label}</button
          >
        {/each}
      </div>
    {:else}
      <div class="sc-settings-list" bind:this={listEl}>
        <button
          type="button"
          class="sc-settings-category"
          data-category={ALL_ID}
          aria-current={active.id === ALL_ID ? "page" : undefined}
          tabindex={stopId === ALL_ID ? 0 : -1}
          onclick={() => (activeId = ALL_ID)}>{allCategory.label}</button
        >
        {#each groups as group (group.id)}
          {@const members = visible.filter((category) => category.group === group.id)}
          {#if members.length > 0}
            <h3 class="sc-settings-group">{group.label}</h3>
            {#each members as page (page.id)}
              <button
                type="button"
                class="sc-settings-category"
                data-category={page.id}
                aria-current={page.id === active.id ? "page" : undefined}
                tabindex={page.id === stopId ? 0 : -1}
                onclick={() => (activeId = page.id)}>{page.label}</button
              >
            {/each}
          {/if}
        {/each}
      </div>
    {/if}
  </nav>
  <div class="sc-settings-page" role={tabs ? "tabpanel" : undefined}>
    <input
      type="search"
      class="sc-settings-search"
      aria-label={t("ui.settingsSearch")}
      placeholder={t("ui.settingsSearch")}
      bind:value={filter.query}
    />
    <div class="sc-settings-page-head">
      <h3 class="sc-settings-page-title">{active.label}</h3>
      <SavedNote shown={saved} label={t("ui.saved")} />
    </div>
    {#if active.description}<p class="sc-settings-page-description">{active.description}</p>{/if}
    <!-- Keyed by id, not object: the category and section objects are rebuilt on a locale, role or
         contribution change, and a rebuilt section must keep its mounted state. -->
    {#each active.sections as section (active.id + ":" + section.id)}
      <SettingsSection {section} landed={active.id === landedId} {landRequest} />
    {/each}
  </div>
</div>
</div>

<style lang="scss">
  // The layout reacts to the width of the space it is placed in, not the viewport: a docked panel
  // is narrow even on a wide screen.
  .sc-settings-root {
    container-type: inline-size;
  }
  .sc-settings-layout {
    display: grid;
    grid-template-columns: minmax(10rem, 14rem) minmax(0, 1fr);
    grid-template-areas:
      "title title"
      "nav page";
    gap: var(--gap-row) var(--gap-section);
    align-items: start;
    &.tabs {
      grid-template-columns: minmax(0, 1fr);
      grid-template-areas:
        "title"
        "nav"
        "page";
    }
  }
  .panel-title {
    grid-area: title;
    margin: 0;
  }
  .sc-settings-nav {
    grid-area: nav;
    display: grid;
    gap: var(--gap-group);
    min-width: 0;
  }
  .sc-settings-page {
    grid-area: page;
    display: grid;
    gap: var(--gap-group);
    min-width: 0;
  }
  .sc-settings-search {
    width: 100%;
    box-sizing: border-box;
  }
  .sc-settings-list {
    display: grid;
    gap: var(--space-0-5);
  }
  .sc-settings-tabs {
    display: flex;
    gap: var(--space-1);
    overflow-x: auto;
  }
  .sc-settings-group {
    margin: var(--gap-group) 0 0;
    color: var(--text-muted);
    font-size: var(--font-size-label);
    font-weight: var(--font-weight-label);
  }
  .sc-settings-category {
    flex: none;
    text-align: start;
    padding: var(--space-1-5) var(--space-2);
    border: 1px solid transparent;
    border-radius: var(--radius-1);
    background: transparent;
    color: var(--text-primary);
    cursor: pointer;
    &[aria-current="page"],
    &[aria-selected="true"] {
      background: var(--surface-overlay);
      border-color: var(--accent);
    }
    &:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
    }
  }
  .sc-settings-page-head {
    display: flex;
    align-items: baseline;
    gap: var(--gap-group);
  }
  .sc-settings-page-title {
    margin: 0;
    font-family: var(--font-display);
    font-size: var(--font-size-title);
  }
  .sc-settings-page-description {
    margin: 0;
    color: var(--text-muted);
  }
  @container (max-width: 36rem) {
    .sc-settings-layout:not(.tabs) {
      grid-template-columns: minmax(0, 1fr);
      grid-template-areas:
        "title"
        "nav"
        "page";
    }
    .sc-settings-list {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
    }
    .sc-settings-group {
      flex-basis: 100%;
    }
  }
  @media (hover: hover) and (pointer: fine) {
    .sc-settings-category:hover {
      background: var(--surface-overlay);
    }
  }
  @media (pointer: coarse) {
    .sc-settings-category,
    .sc-settings-search {
      min-height: var(--input-height-coarse);
    }
  }
</style>
