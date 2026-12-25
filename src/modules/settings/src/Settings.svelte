<script lang="ts">
  import { untrack } from "svelte";
  import { createSubscriber } from "svelte/reactivity";
  import { SETTINGS_SECTION_CONTRACT, type ModuleContext } from "@shadowcat/core";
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
    return contributions
      .entriesFor(SETTINGS_SECTION_CONTRACT)
      .filter(({ contribution }) => (contribution.settingsSection?.scope ?? "user") === "user")
      .filter(({ contribution }) => !contribution.settingsSection?.serverAdminOnly || serverRole === "admin");
  });

  /** The built-in categories. A category with no section is dropped from the layout, so the
   * GM-only and admin-only pages are absent for other viewers. */
  const builtins: SettingsCategory[] = $derived([
    {
      id: "general",
      label: t("settings.category.general"),
      description: t("settings.category.generalDescription"),
      group: "core",
      sections: [
        { id: "language", label: t("settings.language"), render: languageSection },
        { id: "session", label: t("settings.session"), render: sessionSection },
      ],
    },
    {
      id: "appearance",
      label: t("settings.category.appearance"),
      description: t("settings.category.appearanceDescription"),
      group: "core",
      sections: [{ id: "theme", label: t("settings.theme.label"), render: themeSection }],
    },
    {
      id: "performance",
      label: t("settings.category.performance"),
      description: t("settings.category.performanceDescription"),
      group: "core",
      sections: [{ id: "performance", label: t("performance.title"), render: performanceSection }],
    },
    {
      id: "account",
      label: t("settings.category.account"),
      description: t("settings.category.accountDescription"),
      group: "core",
      sections: [
        { id: "profile", label: t("settings.profile.title"), render: profileSection },
        { id: "password", label: t("settings.account.title"), render: passwordSection },
      ],
    },
    {
      id: "keys",
      label: t("settings.category.keys"),
      description: t("settings.category.keysDescription"),
      group: "core",
      sections: [],
    },
    {
      id: "invites",
      label: t("settings.category.invites"),
      description: t("settings.category.invitesDescription"),
      group: "core",
      sections: role === "gm" ? [{ id: "invites", label: t("settings.invites.title"), render: invitesSection }] : [],
    },
    {
      id: "agents",
      label: t("settings.category.agents"),
      description: t("settings.category.agentsDescription"),
      group: "core",
      sections: role === "gm" ? [{ id: "agents", label: t("settings.agents.title"), render: agentsSection }] : [],
    },
    {
      id: "backups",
      label: t("settings.category.backups"),
      description: t("settings.category.backupsDescription"),
      group: "core",
      sections: [
        ...(role === "gm"
          ? [
              { id: "world", label: t("settings.backups.world"), render: worldBackupSection },
              { id: "settings", label: t("settings.backups.settings"), render: settingsBackupSection },
            ]
          : []),
        ...(serverRole === "admin" ? [{ id: "server", label: t("settings.backups.server"), render: serverBackupSection }] : []),
      ],
    },
    {
      id: "server",
      label: t("settings.category.server"),
      description: t("settings.category.serverDescription"),
      group: "core",
      sections:
        serverRole === "admin"
          ? [
              { id: "users", label: t("settings.users.title"), render: usersSection },
              { id: "trash", label: t("settings.trash.title"), render: trashSection },
            ]
          : [],
    },
  ]);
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
   * // private function; not part of the public API — wired to the "Log out" button
   * await doLogout();
   * ```
   */
  async function doLogout() {
    await logout();
  }
</script>

<section class="panel" data-tour="settings.panel">
  <SettingsLayout title={t("settings.title")} {groups} {categories} {transfer} bind:saved />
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
