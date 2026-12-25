<script lang="ts">
  import { createWorldBackup } from "@shadowcat/core";
  import { getAppContext } from "@shadowcat/ui-kit";
  import BackupForm from "./BackupForm.svelte";
  import { openBackups, reportMade, withNotice } from "./backupRun";

  const ctx = getAppContext();
  const { t, serverRole } = ctx;

  /**
   * Backs up the world's settings.
   * @param name The backup's name; without one, the server names it.
   * @returns `true` when the server answered with a backup.
   * @example
   * ```
   * await backUp("Friday's rules");
   * ```
   */
  async function backUp(name: string | undefined): Promise<boolean> {
    const made = await withNotice(ctx, "settings.backups.running", "backupMenu.failed", () =>
      createWorldBackup(ctx.world, { scope: { kind: "settings" }, name }),
    );
    if (made) reportMade(ctx, made);
    return made !== null;
  }
</script>

<BackupForm
  hint={t(serverRole === "admin" ? "settings.backups.settingsHintAdmin" : "settings.backups.settingsHint")}
  onbackup={backUp}
  onrestore={() => openBackups(ctx, "settings")}
/>
