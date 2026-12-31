<script lang="ts">
  import { untrack, type Snippet } from "svelte";
  import { createSubscriber } from "svelte/reactivity";
  import type { ModuleContext } from "@shadowcat/core";
  import { getAppContext, confirmDialog } from "@shadowcat/ui-kit";
  import { i18n, locale, locales } from "@shadowcat/ui-kit";
  import {
    BUILTIN_THEMES,
    theme,
    Select,
    SettingsLayout,
    SettingsRow,
    groupSections,
    type SelectOption,
    type SettingsCategory,
  } from "@shadowcat/ui-kit";
  import InviteManager from "./InviteManager.svelte";
  import AgentKeys from "./AgentKeys.svelte";
  import UserManager from "./UserManager.svelte";
  import ChangePasswordForm from "./ChangePasswordForm.svelte";
  import ProfileEditor from "./ProfileEditor.svelte";
  import TrashManager from "./TrashManager.svelte";
  import WorldBackupSection from "./WorldBackupSection.svelte";
  import SettingsBackupSection from "./SettingsBackupSection.svelte";
  import ServerBackupSection from "./ServerBackupSection.svelte";
  import ThemeEditor from "./ThemeEditor.svelte";
  import PerformanceEditor from "./PerformanceEditor.svelte";
  import { createUserSettingsTransfer } from "./userSettingsTransfer";
  import { builtinPages, userSections } from "./userSettings.svelte";

  let {
    keybindings,
  }: {
    /** The settings module's own keybindings slice, which the user-settings transfer reads and writes overrides through. */
    keybindings: ModuleContext["keybindings"];
  } = $props();

  const ctx = getAppContext();
  const { role, serverRole, t, leaveWorld, logout, contributions, activeModuleManifests } = ctx;
  // The slice is fixed for the module's lifetime, so the adapter reads it once.
  const transfer = createUserSettingsTransfer(ctx, untrack(() => keybindings));

  // Bridges the framework-neutral registry's subscribe/snapshot to Svelte's reactivity —
  // the same pattern `Surface` uses, inlined here (rather than reusing `<Surface>`)
  // because `SettingsLayout` places each section under its own category and heading, which
  // `Surface` does not do.
  const subscribeSections = createSubscriber((update) => {
    const off = contributions.subscribe(update);
    return () => off();
  });
  const sections = $derived.by(() => {
    subscribeSections();
    return userSections(contributions, serverRole);
  });

  /** A section the window draws itself. */
  interface DrawnSection {
    /** The i18n key of its heading. */
    labelKey: string;
    /** Its body. */
    render: Snippet;
  }

  /** The heading and body of each section the window draws itself, by the id `builtinPages`
   * names it with. */
  const drawn: Record<string, DrawnSection> = {
    language: { labelKey: "settings.language", render: languageSection },
    session: { labelKey: "settings.session", render: sessionSection },
    theme: { labelKey: "settings.theme.label", render: themeSection },
    performance: { labelKey: "performance.title", render: performanceSection },
    profile: { labelKey: "settings.profile.title", render: profileSection },
    password: { labelKey: "settings.account.title", render: passwordSection },
    invites: { labelKey: "settings.invites.title", render: invitesSection },
    agents: { labelKey: "settings.agents.title", render: agentsSection },
    world: { labelKey: "settings.backups.world", render: worldBackupSection },
    settings: { labelKey: "settings.backups.settings", render: settingsBackupSection },
    server: { labelKey: "settings.backups.server", render: serverBackupSection },
    users: { labelKey: "settings.users.title", render: usersSection },
    trash: { labelKey: "settings.trash.title", render: trashSection },
  };

  /** The built-in categories. A category with no section is dropped from the layout, so the
   * GM-only and admin-only pages are absent for other viewers. */
  const builtins: SettingsCategory[] = $derived(
    builtinPages(role, serverRole).map((page) => ({
      id: page.id,
      label: t(`settings.category.${page.id}`),
      // Where an agent key works is a security fact, so that line stays on the page itself.
      [page.id === "agents" ? "description" : "tooltip"]: t(`settings.category.${page.id}Description`),
      group: "core",
      sections: page.sections.map((id) => ({ id, label: t(drawn[id]!.labelKey), render: drawn[id]!.render })),
    })),
  );
  const categories = $derived(
    groupSections(sections, builtins, moduleName, (key) => t(key)).filter((category) => category.sections.length > 0),
  );
  /**
   * Names a module's category: the manifest's display name, or the module id when it declares none.
   * @param moduleId The registering module's id.
   * @returns The category name.
   * @example
   * ```
   * // private function; not part of the public API — passed to groupSections
   * moduleName("ducking");
   * ```
   */
  function moduleName(moduleId: string): string {
    return activeModuleManifests().find((manifest) => manifest.id === moduleId)?.name ?? moduleId;
  }
  /** This panel's contribution id; the key `AppContext.settingsNav` holds page requests under. */
  const PANEL_ID = "settings:panel";

  const groups = $derived([
    { id: "core", label: t("settings.group.core") },
    { id: "modules", label: t("settings.group.modules") },
  ]);

  /** Whether the layout shows its "Saved" note; set when a language, theme or theme deletion applies. */
  let saved = $state(false);

  /** Which theme the editor is open on, when it is open. */
  interface EditingTarget {
    /** The custom theme id being edited, or `null` for a new theme. Read
     * once at mount — the editor remounts when the edit target changes. */
    id: string | null;
  }
  /** The open editor's target, or `null` when the editor is closed. */
  let editing = $state<EditingTarget | null>(null);

  // Each locale is named in its own language so a reader can find theirs in any active locale.
  const languageOptions: SelectOption[] = $derived(
    locales().map((loc) => ({ value: loc, label: new Intl.DisplayNames([loc], { type: "language" }).of(loc) ?? loc })),
  );
  // Built-in themes first, then the user's saved custom themes under their verbatim labels.
  const themeOptions: SelectOption[] = $derived([
    ...BUILTIN_THEMES.map((builtin) => ({ value: builtin.id, label: t(builtin.labelKey) })),
    ...Object.entries(theme.customThemes).map(([id, custom]) => ({ value: `custom:${id}`, label: custom.label })),
  ]);

  /**
   * Deletes a saved custom theme after an explicit confirm dialog. Declining
   * the dialog is a true no-op. When the deleted theme was active, the controller
   * itself falls back to the default theme.
   * @param id The custom theme id to delete.
   * @param label The theme's display label, for the confirm message.
   * @returns Resolves once the dialog is answered and, if confirmed, the theme is deleted.
   * @example
   * ```
   * // private function; not part of the public API — wired to each custom theme row's delete button
   * await removeCustomTheme("mine", "My Theme");
   * ```
   */
  async function removeCustomTheme(id: string, label: string): Promise<void> {
    const confirmed = await confirmDialog(
      { t },
      {
        titleKey: "settings.theme.editor.deleteTitle",
        messageKey: "settings.theme.editor.deleteConfirm",
        messageParams: { label },
        confirmLabelKey: "settings.theme.editor.delete",
        cancelLabelKey: "settings.theme.editor.cancel",
        danger: true,
      },
    );
    if (!confirmed) return;
    theme.deleteCustom(id);
    saved = true;
  }

  /**
   * Closes the theme editor (the editor has already saved or discarded its
   * draft through the controller).
   * @example
   * ```
   * // private function; not part of the public API — wired to ThemeEditor's onclose
   * closeEditor();
   * ```
   */
  function closeEditor(): void {
    editing = null;
  }

  /**
   * Logs the current user out entirely — distinct from `leaveWorld` (the
   * button above this one): that only tears down the WS session and
   * navigates back to the worlds list (`leaveWorld`),
   * without touching the HTTP session, while `logout()` posts to
   * `/api/logout` to end it.
   * @returns Resolves once `logout()`'s own request completes; it does not
   *   surface a failed request to this caller (see `logout()`'s own doc).
   * @example
   * ```
   * // private function; not part of the public API — wired to the "Sign out" button
   * await doLogout();
   * ```
   */
  async function doLogout() {
    await logout();
  }
</script>

<section class="panel" data-tour="settings.panel">
  <SettingsLayout
    title={t("settings.title")}
    {groups}
    {categories}
    requestedCategory={ctx.settingsNav.pending(PANEL_ID)}
    onCategoryShown={() => ctx.settingsNav.consume(PANEL_ID)}
    {transfer}
    bind:saved
  />
</section>

{#snippet languageSection()}
  <SettingsRow label={t("settings.language")}>
    <span data-tour="settings.language">
      <Select options={languageOptions} value={locale()} onchange={(next) => {
        i18n.setLocale(next);
        saved = true;
      }} label={t("settings.language")} />
    </span>
  </SettingsRow>
{/snippet}

{#snippet sessionSection()}
  <p class="role">{t("settings.role", { role: t("role." + role) })}</p>
  <div class="session-buttons">
    <button onclick={leaveWorld}>{t("settings.leaveWorld")}</button>
    <button onclick={doLogout}>{t("settings.logout")}</button>
  </div>
{/snippet}

{#snippet themeSection()}
  <SettingsRow label={t("settings.theme.label")}>
    <Select options={themeOptions} value={theme.active} onchange={(next) => {
        theme.setActive(next);
        saved = true;
      }} label={t("settings.theme.label")} />
  </SettingsRow>
  <div class="custom-themes">
    {#each Object.entries(theme.customThemes) as [id, custom] (id)}
      <div class="custom-theme-row">
        <span>{custom.label}</span>
        <button onclick={() => (editing = { id })}>{t("settings.theme.editor.edit")}</button>
        <button class="btn-danger" onclick={() => removeCustomTheme(id, custom.label)}>
          {t("settings.theme.editor.delete")}
        </button>
      </div>
    {/each}
    <button onclick={() => (editing = { id: null })}>{t("settings.theme.editor.new")}</button>
  </div>
  {#if editing !== null}
    <!-- Keyed remount: the editor reads its target theme once at mount. -->
    {#key editing.id}
      <ThemeEditor themeId={editing.id} onclose={closeEditor} />
    {/key}
  {/if}
{/snippet}

{#snippet performanceSection()}
  <PerformanceEditor />
{/snippet}

{#snippet profileSection()}
  <ProfileEditor />
{/snippet}

{#snippet passwordSection()}
  <ChangePasswordForm />
{/snippet}

{#snippet invitesSection()}
  <InviteManager />
{/snippet}

{#snippet agentsSection()}
  <AgentKeys />
{/snippet}

{#snippet worldBackupSection()}
  <WorldBackupSection />
{/snippet}

{#snippet settingsBackupSection()}
  <SettingsBackupSection />
{/snippet}

{#snippet serverBackupSection()}
  <ServerBackupSection />
{/snippet}

{#snippet usersSection()}
  <UserManager />
{/snippet}

{#snippet trashSection()}
  <TrashManager />
{/snippet}

<style lang="scss">
  // Fills the panel slot and gives the layout one row of exactly that height, so the layout's two lists
  // scroll on their own and the slot itself does not.
  .panel {
    display: grid;
    grid-template-rows: minmax(0, 1fr);
    height: 100%;
    min-height: 0;
  }
  .role {
    color: var(--text-muted);
    margin: 0;
  }
  .session-buttons {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
  }
  .custom-themes {
    display: grid;
    gap: var(--gap-row);
    justify-items: start;
  }
  .custom-theme-row {
    display: flex;
    align-items: center;
    gap: var(--gap-group);
  }
  @media (pointer: coarse) {
    button {
      min-height: var(--input-height-coarse);
    }
  }
</style>
