import type { AppContext } from "@shadowcat/ui-kit";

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
 * declare const ctx: AppContext;
 * const made = await withNotice(ctx, "settings.backups.running", "backupMenu.failed", async () => "made");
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
