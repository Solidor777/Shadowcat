<script lang="ts">
  import { getContext, setContext, untrack } from "svelte";
  import { __APP_CONTEXT_KEY__, type AppContext } from "./appContext";
  import { createArrowGroup } from "./arrowGroup";
  import { confirmDialog } from "./confirmDialog";
  import { escapeCoordinator, ESCAPE_PRIORITY } from "./escapeCoordinator";
  import Popover from "./Popover.svelte";
  import SavedNote from "./SavedNote.svelte";
  import SettingsSection from "./SettingsSection.svelte";
  import { t } from "./i18n.svelte";
  import { scrollFade } from "./scrollFade";
  import { parseSettingsFile, SettingsFileError, type ImportPlan, type SettingsTransfer } from "./settingsTransfer";
  import {
    SETTINGS_FILTER_KEY,
    SETTINGS_SAVED_KEY,
    matchesSectionQuery,
    SETTINGS_NARROW_WIDTH,
    type SettingsCategory,
    type SettingsFilter,
    type SettingsSaved,
  } from "./settingsCategories";

  let {
    title,
    groups,
    categories,
    requestedCategory = null,
    onCategoryShown,
    transfer,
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
    /** The export, import and reset adapter for this window's settings. When set, the header shows the
     * transfer buttons; when omitted there is no toolbar. */
    transfer?: SettingsTransfer;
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
  /** The measured width of the layout root in px; 0 until measured. */
  let rootWidth = $state(0);
  /** Whether the narrow layout's section popover is open. */
  let pickerOpen = $state(false);
  /** The narrow section button, the popover's anchor. */
  let pickerButton = $state<HTMLElement | null>(null);
  /** The scroller that holds the settings sections. */
  let contentEl = $state<HTMLElement | null>(null);
  /** The id of the section last chosen from the list on the open page; null until one is chosen. */
  let chosenSectionId = $state<string | null>(null);
  /** The app context, read for the notice and confirm-dialog seams; absent only where no provider wraps the layout. */
  const ctx = getContext<AppContext | undefined>(__APP_CONTEXT_KEY__);
  /** The hidden file input the Import button opens. */
  let importInput = $state<HTMLInputElement | null>(null);
  /** The result of the last import, shown in the summary dialog; null while no summary is open. */
  let summary = $state<ImportPlan | null>(null);
  /** The Done button of the summary dialog, focused when the dialog opens. */
  let summaryClose = $state<HTMLButtonElement | null>(null);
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
  const visible = $derived(categories.filter((category) => matchesSectionQuery(category, categoryQuery)));
  const pages = $derived([allCategory, ...visible]);
  const active = $derived([allCategory, ...categories].find((category) => category.id === activeId) ?? allCategory);
  // The one Tab stop: the open page, or "All settings" while the open page is filtered out of the list.
  const stopId = $derived(pages.some((page) => page.id === active.id) ? active.id : ALL_ID);
  // A width of 0 is "not measured yet" and lays out wide.
  const narrow = $derived(rootWidth > 0 && rootWidth < SETTINGS_NARROW_WIDTH);
  // The section the narrow button names: the one last chosen from the list, else the open page's first.
  const shownSection = $derived(active.sections.find((section) => section.id === chosenSectionId) ?? active.sections[0]);

  // The note describes the page it was raised on, so opening another page clears it.
  $effect(() => {
    void activeId;
    untrack(() => {
      saved = false;
      chosenSectionId = null;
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
      orientation: "vertical",
      onMove: (index) => {
        const id = list.querySelectorAll<HTMLElement>("[data-category]")[index]?.dataset.category;
        if (id !== undefined) activeId = id;
      },
    });
    return group.attach(list);
  });

  // Escape closes the summary dialog like Done does.
  $effect(() => (summary === null ? undefined : escapeCoordinator.register(ESCAPE_PRIORITY.MODAL, closeSummary)));

  $effect(() => {
    summaryClose?.focus();
  });

  /**
   * Downloads the transfer's export as a JSON file named by `transfer.fileName()`.
   * @example
   * await exportSettings();
   */
  async function exportSettings(): Promise<void> {
    if (transfer === undefined) return;
    const blob = new Blob([JSON.stringify(await transfer.exportFile(), null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = transfer.fileName();
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }

  /**
   * Reads the chosen file, validates it for this window's scope, asks for confirmation and imports it.
   * A file that is not a settings file for this scope posts the import error notice and changes nothing.
   * @param event The change event of the file input.
   * @example
   * await importSettings(event);
   */
  async function importSettings(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement;
    const chosen = input.files?.[0];
    input.value = "";
    if (transfer === undefined || chosen === undefined) return;
    let file;
    try {
      file = parseSettingsFile(await chosen.text(), transfer.scope);
    } catch (error) {
      if (!(error instanceof SettingsFileError)) throw error;
      ctx?.notify(t("ui.settingsImportError"), "error");
      return;
    }
    if (!(await confirm("ui.settingsImportConfirm", false))) return;
    summary = await transfer.importFile(file);
  }

  /**
   * Asks the user to confirm with the dialog texts under `prefix` (`Title`, `Body` and `Confirm` keys).
   * @param prefix The i18n key prefix of the dialog's texts.
   * @param danger Whether the action is styled as destructive.
   * @returns Whether the user confirmed.
   * @example
   * if (await confirm("ui.settingsResetAllConfirm", true)) reset();
   */
  function confirm(prefix: string, danger: boolean): Promise<boolean> {
    return confirmDialog(
      { t },
      {
        titleKey: prefix + "Title",
        messageKey: prefix + "Body",
        confirmLabelKey: prefix + "Confirm",
        cancelLabelKey: "ui.settingsCancel",
        danger,
      },
    );
  }

  /**
   * Resets every setting of the window after a confirmation.
   * @example
   * await resetAll();
   */
  async function resetAll(): Promise<void> {
    if (transfer === undefined || !(await confirm("ui.settingsResetAllConfirm", true))) return;
    await transfer.resetAll();
  }

  /**
   * Resets the settings of the open page after a confirmation.
   * @example
   * await resetSection();
   */
  async function resetSection(): Promise<void> {
    if (transfer === undefined || !(await confirm("ui.settingsResetSectionConfirm", true))) return;
    await transfer.resetSection(active.id);
  }

  /**
   * Closes the import summary; a user-scope import then reloads the page so every module reads the
   * imported values (the shell flushes pending UI state on `pagehide`).
   * @example
   * closeSummary();
   */
  function closeSummary(): void {
    summary = null;
    if (transfer?.scope === "user") window.location.reload();
  }

  /**
   * Opens a page from the section list and closes the narrow picker.
   * @param id The category id to open.
   * @example
   * openCategory("general");
   */
  function openCategory(id: string): void {
    activeId = id;
    pickerOpen = false;
  }

  /**
   * Scrolls the settings content to a section of the open page and closes the narrow picker.
   * @param id The section id, as the page's `SettingsSection` carries it in `data-section`.
   * @example
   * openSection("password");
   */
  function openSection(id: string): void {
    chosenSectionId = id;
    const target = [...(contentEl?.querySelectorAll<HTMLElement>("[data-section]") ?? [])].find((el) => el.dataset.section === id);
    target?.scrollIntoView({ block: "start" });
    pickerOpen = false;
  }
</script>

<div class="sc-settings-root" data-testid="settings-layout" bind:clientWidth={rootWidth}>
  <div class="sc-settings-header">
    <h2 class="panel-title">{title}</h2>
    {#if transfer !== undefined}
      <div class="sc-settings-transfer" data-testid="settings-transfer">
        <button type="button" data-testid="settings-export" onclick={exportSettings}>{t("ui.settingsExport")}</button>
        <button type="button" data-testid="settings-import" onclick={() => importInput?.click()}>{t("ui.settingsImport")}</button>
        <button type="button" data-testid="settings-reset-all" onclick={resetAll}>{t("ui.settingsResetAll")}</button>
        {#if transfer.canResetSection(active.id)}
          <button type="button" data-testid="settings-reset-section" onclick={resetSection}>{t("ui.settingsResetSection")}</button>
        {/if}
        <input
          type="file"
          accept="application/json"
          hidden
          data-testid="settings-import-input"
          bind:this={importInput}
          onchange={importSettings}
        />
      </div>
    {/if}
  </div>
  <div class="sc-settings-body" class:narrow>
    {#if narrow}
      <button
        type="button"
        class="sc-settings-section-button"
        data-testid="settings-section-button"
        aria-label={t("ui.settingsChooseSection")}
        aria-haspopup="dialog"
        aria-expanded={pickerOpen}
        bind:this={pickerButton}
        onclick={() => (pickerOpen = !pickerOpen)}
        ><span>{active.label}</span>{#if shownSection !== undefined}<span aria-hidden="true"> › </span><span>{shownSection.label}</span>{/if}</button
      >
      <Popover anchor={pickerButton} open={pickerOpen} onClose={() => (pickerOpen = false)} label={t("ui.settingsChooseSection")}>
        <div class="sc-settings-picker" data-testid="settings-section-popover">
          {@render sectionNav()}
        </div>
      </Popover>
    {/if}
    {#if !narrow}
      <nav class="sc-settings-column" aria-label={title}>
        {@render sectionNav()}
      </nav>
    {/if}
    <div class="sc-settings-column">
      <div class="sc-settings-pinned">
        <input
          type="search"
          class="sc-settings-search"
          data-testid="settings-search"
          aria-label={t("ui.settingsSearch")}
          placeholder={t("ui.settingsSearch")}
          bind:value={filter.query}
        />
        <div class="sc-settings-page-head">
          <h3 class="sc-settings-page-title">{active.label}</h3>
          <SavedNote shown={saved} label={t("ui.saved")} />
        </div>
      </div>
      <div class="sc-settings-scroller sc-settings-content" data-testid="settings-content" bind:this={contentEl} use:scrollFade>
        {#if active.description}<p class="sc-settings-page-description">{active.description}</p>{/if}
        <!-- Keyed by id, not object: the category and section objects are rebuilt on a locale, role or
             contribution change, and a rebuilt section must keep its mounted state. -->
        {#each active.sections as section (active.id + ":" + section.id)}
          <SettingsSection {section} landed={active.id === landedId} {landRequest} />
        {/each}
      </div>
    </div>
  </div>
</div>

{#if summary !== null}
  <div class="sc-settings-summary-scrim" role="presentation">
    <div
      class="sc-settings-summary"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sc-settings-summary-title"
      data-testid="settings-transfer-summary"
    >
      <h2 id="sc-settings-summary-title" class="panel-title">{t("ui.settingsSummaryTitle")}</h2>
      <p>{t("ui.settingsSummaryApplied", { count: summary.appliedCount })}</p>
      {#if summary.unused.length > 0}
        <div data-testid="settings-summary-unused">
          <p>{t("ui.settingsSummaryUnused")}</p>
          <ul>
            {#each summary.unused as unused (unused.moduleId)}<li>{unused.moduleId}</li>{/each}
          </ul>
        </div>
      {/if}
      {#if summary.skipped.length > 0}
        <div data-testid="settings-summary-skipped">
          <p>{t("ui.settingsSummarySkipped")}</p>
          <ul>
            {#each summary.skipped as skipped (skipped.moduleId + ":" + skipped.key)}<li>{skipped.key}</li>{/each}
          </ul>
        </div>
      {/if}
      <div class="sc-settings-summary-actions">
        <button type="button" class="btn-primary" data-testid="settings-summary-close" bind:this={summaryClose} onclick={closeSummary}
          >{t("ui.settingsSummaryClose")}</button
        >
      </div>
    </div>
  </div>
{/if}

{#snippet sectionNav()}
  <div class="sc-settings-column sc-settings-nav">
    <input
      type="search"
      class="sc-settings-search"
      data-testid="settings-section-search"
      aria-label={t("ui.settingsSearchCategories")}
      placeholder={t("ui.settingsSearchCategories")}
      bind:value={categoryQuery}
    />
    <div class="sc-settings-scroller sc-settings-list" data-testid="settings-section-list" bind:this={listEl} use:scrollFade>
      <button
        type="button"
        class="sc-settings-category"
        data-category={ALL_ID}
        aria-current={active.id === ALL_ID ? "page" : undefined}
        tabindex={stopId === ALL_ID ? 0 : -1}
        onclick={() => openCategory(ALL_ID)}>{allCategory.label}</button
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
              onclick={() => openCategory(page.id)}>{page.label}</button
            >
            {#if page.id === active.id}
              <div class="sc-settings-subsections">
                {#each page.sections as section (section.id)}
                  <button type="button" class="sc-settings-subsection" data-subsection={section.id} onclick={() => openSection(section.id)}
                    >{section.label}</button
                  >
                {/each}
              </div>
            {/if}
          {/each}
        {/if}
      {/each}
    </div>
  </div>
{/snippet}

<style lang="scss">
  // The root fills the panel slot's content box exactly and never grows past it: the title row sizes to
  // its text and the body takes the rest, so only the two inner scrollers scroll.
  .sc-settings-root {
    height: 100%;
    min-height: 0;
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
    gap: var(--gap-row);
  }
  .panel-title {
    margin: 0;
  }
  .sc-settings-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--gap-group);
  }
  .sc-settings-transfer {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
  }
  .sc-settings-summary-scrim {
    position: fixed;
    inset: 0;
    background: var(--scrim);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: var(--z-popover);
  }
  .sc-settings-summary {
    background: var(--surface-raised);
    color: var(--text-primary);
    border: 1px solid var(--border);
    border-radius: var(--radius-2);
    padding: var(--space-3);
    max-width: min(90vw, 28rem);
    display: flex;
    flex-direction: column;
    gap: var(--gap-row);
    p {
      margin: 0;
    }
    ul {
      margin: 0;
      padding-inline-start: var(--space-3);
    }
  }
  .sc-settings-summary-actions {
    display: flex;
    justify-content: flex-end;
  }
  .sc-settings-body {
    min-height: 0;
    display: grid;
    grid-template-columns: minmax(10rem, 14rem) minmax(0, 1fr);
    gap: var(--gap-section);
    &.narrow {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto minmax(0, 1fr);
      gap: var(--gap-group);
    }
  }
  // A column pins its search (and page head) as the first row; the scroller takes the rest.
  .sc-settings-column {
    min-height: 0;
    min-width: 0;
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
    gap: var(--gap-group);
  }
  .sc-settings-pinned {
    display: grid;
    gap: var(--gap-group);
  }
  .sc-settings-scroller {
    min-height: 0;
    overflow-y: auto;
  }
  .sc-settings-content {
    display: grid;
    align-content: start;
    gap: var(--gap-group);
  }
  .sc-settings-picker {
    display: grid;
    grid-template-rows: minmax(0, 1fr);
    width: min(20rem, calc(100vw - 2rem));
    max-height: 70vh;
  }
  .sc-settings-search {
    width: 100%;
    box-sizing: border-box;
  }
  .sc-settings-section-button {
    text-align: start;
    padding: var(--space-1-5) var(--space-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-1);
    background: var(--surface-raised);
    color: var(--text-primary);
    cursor: pointer;
  }
  .sc-settings-list {
    display: grid;
    align-content: start;
    gap: var(--space-0-5);
  }
  .sc-settings-subsections {
    display: grid;
    gap: var(--space-0-5);
    padding-inline-start: var(--space-3);
  }
  .sc-settings-group {
    margin: var(--gap-group) 0 0;
    color: var(--text-muted);
    font-size: var(--font-size-label);
    font-weight: var(--font-weight-label);
  }
  .sc-settings-category {
    text-align: start;
    padding: var(--space-1-5) var(--space-2);
    border: 1px solid transparent;
    border-radius: var(--radius-1);
    background: transparent;
    color: var(--text-primary);
    cursor: pointer;
    &[aria-current="page"] {
      background: var(--surface-overlay);
      border-color: var(--accent);
    }
    &:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
    }
  }
  .sc-settings-subsection {
    text-align: start;
    padding: var(--space-1-5) var(--space-2);
    border: 1px solid transparent;
    border-radius: var(--radius-1);
    background: transparent;
    color: var(--text-muted);
    cursor: pointer;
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
  @media (hover: hover) and (pointer: fine) {
    .sc-settings-category:hover,
    .sc-settings-subsection:hover {
      background: var(--surface-overlay);
    }
  }
  @media (pointer: coarse) {
    .sc-settings-category,
    .sc-settings-subsection,
    .sc-settings-section-button,
    .sc-settings-transfer button,
    .sc-settings-summary-actions button,
    .sc-settings-search {
      min-height: var(--input-height-coarse);
    }
  }
</style>
