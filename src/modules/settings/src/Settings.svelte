<script lang="ts">
  import type { Component } from "svelte";
  import { createSubscriber } from "svelte/reactivity";
  import { SETTINGS_SECTION_CONTRACT } from "@shadowcat/core";
  import { getAppContext, confirmDialog } from "@shadowcat/ui-kit";
  import { i18n, locale } from "@shadowcat/ui-kit";
  import { BUILTIN_THEMES, theme, Select, type SelectOption } from "@shadowcat/ui-kit";
  import ModuleManager from "./ModuleManager.svelte";
  import InviteManager from "./InviteManager.svelte";
  import UserManager from "./UserManager.svelte";
  import ChangePasswordForm from "./ChangePasswordForm.svelte";
  import ProfileEditor from "./ProfileEditor.svelte";
  import TrashManager from "./TrashManager.svelte";
  import ThemeEditor from "./ThemeEditor.svelte";
  import PerformanceEditor from "./PerformanceEditor.svelte";

  const { role, serverRole, t, leaveWorld, logout, contributions } = getAppContext();

  // Bridges the framework-neutral registry's subscribe/snapshot to Svelte's reactivity —
  // the same pattern `Surface` uses, inlined here (rather than reusing `<Surface>`)
  // because each section also needs its own `settingsSection.labelKey` heading, which
  // `Surface` does not render.
  const subscribeSections = createSubscriber((update) => {
    const off = contributions.subscribe(update);
    return () => off();
  });
  const sections = $derived.by(() => {
    subscribeSections();
    return contributions
      .contributionsFor(SETTINGS_SECTION_CONTRACT)
      .filter((section) => !section.settingsSection?.serverAdminOnly || serverRole === "admin");
  });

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
    i18n.locales.map((loc) => ({ value: loc, label: new Intl.DisplayNames([loc], { type: "language" }).of(loc) ?? loc })),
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
  <h2 class="panel-title">{t("settings.title")}</h2>
  <p>{t("settings.role", { role })}</p>
  <div>{t("settings.language")}
    <span data-tour="settings.language">
      <Select options={languageOptions} value={locale()} onchange={(next) => i18n.setLocale(next)} label={t("settings.language")} />
    </span>
  </div>
  <div>{t("settings.theme.label")}
    <Select options={themeOptions} value={theme.active} onchange={(next) => theme.setActive(next)} label={t("settings.theme.label")} />
  </div>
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
  <PerformanceEditor />
  {#if role === "gm"}
    <ModuleManager />
  {/if}
  {#each sections as section (section.id)}
    {@const SectionComponent = section.component as Component<Record<string, unknown>>}
    <section class="contributed-settings-section">
      <h3 class="section-title">{t(section.settingsSection?.labelKey ?? "")}</h3>
      <SectionComponent {...(section.props ?? {})} />
    </section>
  {/each}
  <!-- Each self-gates: InviteManager on the world GM role, UserManager and TrashManager on
       the server admin tier. All gates are advisory; the server re-checks. -->
  <InviteManager />
  <ProfileEditor />
  <ChangePasswordForm />
  <UserManager />
  <TrashManager />
  <button onclick={leaveWorld}>{t("settings.leaveWorld")}</button>
  <button onclick={doLogout}>{t("settings.logout")}</button>
</section>

<style lang="scss">
  .panel {
    display: grid;
    gap: var(--gap-row);
  }
  // A section that opens with a heading sits a section gap below the controls above it.
  .panel > :global(section) {
    margin-block-start: calc(var(--gap-section) - var(--gap-row));
  }
  .panel p {
    color: var(--text-muted);
    margin: 0;
  }
  .custom-themes {
    display: grid;
    gap: var(--gap-row);
    justify-items: start;
  }
  .contributed-settings-section {
    display: grid;
    gap: var(--gap-row);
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
