<script lang="ts">
  import { createServerBackup, deleteServerBackup, fmtBytes, listServerBackups, restoreServerBackup } from "@shadowcat/core";
  import { EmptyState, confirmDialog, getAppContext } from "@shadowcat/ui-kit";
  import BackupForm from "./BackupForm.svelte";
  import { withNotice } from "./backupRun";

  // Every server backup route is gated on a server admin; the settings layout offers this section to
  // no one else.
  /** One server backup, as the server lists it. */
  type ServerBackup = Awaited<ReturnType<typeof listServerBackups>>[number];
  /** What a restore did in one world. */
  type ServerRestoreRow = Awaited<ReturnType<typeof restoreServerBackup>>[number];

  const ctx = getAppContext();
  const { t, plural, notify } = ctx;

  let backups = $state.raw<ServerBackup[] | null>(null);
  let error = $state<string | null>(null);
  let busy = $state(false);
  /** What the last restore did in each world. */
  let outcome = $state.raw<ServerRestoreRow[] | null>(null);

  const refused = $derived(outcome?.filter((row) => row.refused !== null) ?? []);

  /**
   * The words of a failure.
   * @param failure What was thrown.
   * @returns Its message.
   * @example
   * ```
   * words(new Error("disk full")); // "disk full"
   * ```
   */
  const words = (failure: unknown): string => (failure instanceof Error ? failure.message : String(failure));

  /**
   * Reads the server backups.
   * @returns Once the list or the failure is shown.
   * @example
   * ```
   * await load();
   * ```
   */
  async function load(): Promise<void> {
    error = null;
    try {
      backups = await listServerBackups();
    } catch (failure) {
      error = words(failure);
    }
  }
  void load();

  /**
   * Backs up the documents of every world, then lists the backups again.
   * @param name The backup's name; without one, the server names it.
   * @returns `true` when the backup was made.
   * @example
   * ```
   * await backUp("Before the update");
   * ```
   */
  async function backUp(name: string | undefined): Promise<boolean> {
    const made = await withNotice(ctx, "settings.backups.running", "backupMenu.failed", () => createServerBackup(name));
    if (!made) return false;
    notify(t("settings.backups.serverMade", { name: made.name }), "info");
    await load();
    return true;
  }

  /**
   * Restores a server backup once the admin confirms, and keeps what happened in each world.
   * @param backup The backup.
   * @returns Once the server answered, or at once when the admin cancels.
   * @example
   * ```
   * declare const backup: ServerBackup;
   * await restore(backup);
   * ```
   */
  async function restore(backup: ServerBackup): Promise<void> {
    const confirmed = await confirmDialog(ctx, {
      titleKey: "settings.backups.restoreTitle",
      messageKey: "settings.backups.restoreConfirm",
      messageParams: {
        name: backup.name,
        worlds: backup.worlds.map((world) => world.name).join(", "),
        when: new Date(backup.made_at).toLocaleString(),
      },
      confirmLabelKey: "settings.backups.restore",
      cancelLabelKey: "common.cancel",
      danger: true,
    });
    if (!confirmed) return;
    busy = true;
    outcome = null;
    outcome = await withNotice(ctx, "settings.backups.restoring", "settings.backups.restoreError", () => restoreServerBackup(backup.id));
    busy = false;
  }

  /**
   * Deletes a server backup once the admin confirms, then lists the backups again.
   * @param backup The backup.
   * @returns Once the list is read again, or at once when the admin cancels.
   * @example
   * ```
   * declare const backup: ServerBackup;
   * await remove(backup);
   * ```
   */
  async function remove(backup: ServerBackup): Promise<void> {
    const confirmed = await confirmDialog(ctx, {
      titleKey: "settings.backups.deleteTitle",
      messageKey: "settings.backups.deleteConfirm",
      messageParams: { name: backup.name },
      confirmLabelKey: "common.delete",
      cancelLabelKey: "common.cancel",
      danger: true,
    });
    if (!confirmed) return;
    busy = true;
    try {
      await deleteServerBackup(backup.id);
    } catch (failure) {
      notify(t("settings.backups.deleteError", { message: words(failure) }), "error");
    }
    await load();
    busy = false;
  }
</script>

<div class="server-backups">
  <BackupForm hint={t("settings.backups.serverHint")} onbackup={backUp} />
  {#if outcome}
    <div class="outcome" role="status">
      <p>{plural("settings.backups.restored", outcome.length - refused.length, { n: outcome.length - refused.length })}</p>
      {#each refused as row (row.world)}
        <p class="error">{t("settings.backups.refused", { name: row.name, reason: row.refused ?? "" })}</p>
      {/each}
    </div>
  {/if}
  {#if error !== null}
    <p class="error" role="alert">{t("settings.backups.error", { message: error })}</p>
  {:else if backups === null}
    <p class="hint">{t("settings.backups.loading")}</p>
  {:else if backups.length === 0}
    <EmptyState icon="archive" message={t("settings.backups.empty")} />
  {:else}
    <ul>
      {#each backups as backup (backup.id)}
        <li>
          <span class="item">
            <span class="name">{backup.name}</span>
            <span class="hint">
              {new Date(backup.made_at).toLocaleString()}
              · {plural("settings.backups.worlds", backup.worlds.length, { n: backup.worlds.length })}
              · {fmtBytes(backup.bytes)}
            </span>
          </span>
          <span class="actions">
            <button type="button" aria-label={t("settings.backups.restoreRow", { name: backup.name })} disabled={busy} onclick={() => restore(backup)}>
              {t("settings.backups.restore")}
            </button>
            <button type="button" class="btn-danger" aria-label={t("settings.backups.deleteRow", { name: backup.name })} disabled={busy} onclick={() => remove(backup)}>
              {t("common.delete")}
            </button>
          </span>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style lang="scss">
  .server-backups {
    display: grid;
    gap: var(--gap-row);
  }
  p {
    margin: 0;
  }
  .hint {
    color: var(--text-muted);
  }
  .error {
    color: var(--danger);
  }
  ul {
    list-style: none;
    padding: 0;
    margin: 0;
    display: grid;
    gap: var(--gap-row);
  }
  li {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
    align-items: center;
    justify-content: space-between;
  }
  .item {
    display: grid;
    min-width: 0;
    flex: 1 1 14rem;
  }
  .name {
    overflow-wrap: anywhere;
  }
  .actions {
    display: flex;
    gap: var(--gap-group);
  }
  @media (pointer: coarse) {
    button {
      min-height: var(--input-height-coarse);
      min-width: var(--input-height-coarse);
    }
  }
</style>
