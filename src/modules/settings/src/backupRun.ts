import type { createWorldBackup } from "@shadowcat/core";
import type { AppContext, BackupNavTarget } from "@shadowcat/ui-kit";

/** The panel that lists what is saved. */
const BACKUP_PANEL = "backup-browser:panel";

/**
 * Runs a request that can take a while, with a progress notice until the server answers. A failure
 * becomes an error notice.
 * @param ctx - Supplies the notices and the translator.
 * @param runningKey - The progress notice's text.
 * @param failedKey - The error notice's text; it takes `{message}`.
 * @param work - The request.
 * @returns What `work` gave, or `null` when it failed.
 * @example
 * ```
 * const made = await withNotice(ctx, "settings.backups.running", "backupMenu.failed", () => createServerBackup());
 * ```
 */
export async function withNotice<T>(
  ctx: Pick<AppContext, "t" | "notify" | "notifyProgress">,
  runningKey: string,
  failedKey: string,
  work: () => Promise<T>,
): Promise<T | null> {
  // No byte signal exists for the request, so the notice is indeterminate.
  const notice = ctx.notifyProgress(ctx.t(runningKey), { value: null, max: 0 });
  try {
    return await work();
  } catch (error) {
    ctx.notify(ctx.t(failedKey, { message: error instanceof Error ? error.message : String(error) }), "error");
    return null;
  } finally {
    notice.dismiss();
  }
}

/**
 * Opens the backup browser on the saved copies of one kind.
 * @param ctx - Supplies the request and the panel.
 * @param scope - Which copies to list.
 * @example
 * ```
 * openBackups(ctx, "settings");
 * ```
 */
export function openBackups(
  ctx: Pick<AppContext, "backupNav" | "panels">,
  scope: Extract<BackupNavTarget, Record<"scope", string>>["scope"],
): void {
  ctx.backupNav.open({ scope });
  ctx.panels.open(BACKUP_PANEL);
}

/**
 * Says that a backup of the world was made, or that one already holds the same.
 * @param ctx - Supplies the notices and the translator.
 * @param made - The server's answer.
 * @example
 * ```
 * reportMade(ctx, await createWorldBackup(ctx.world, { scope: { kind: "world" } }));
 * ```
 */
export function reportMade(ctx: Pick<AppContext, "t" | "notify">, made: Awaited<ReturnType<typeof createWorldBackup>>): void {
  // The server made or found the item, so it is never the damaged row.
  const name = made.row.kind === "damaged" ? "" : made.row.name;
  ctx.notify(ctx.t(made.unchanged ? "backupMenu.unchanged" : "backupMenu.made", { name }), "info");
}
