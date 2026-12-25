import { createWorldBackup, type WireDocument } from "@shadowcat/core";
import type { AppContext } from "./appContext";
import type { BackupNavTarget } from "./backupNav.svelte";
import type { ContextMenuItem } from "./contextMenu";
import { documentName } from "./deleteMenu";

/** What backing a document up from its menu needs from the app. */
export type BackupMenuContext = Pick<AppContext, "t" | "documents" | "role" | "world" | "notify" | "backupNav" | "panels">;

/** The id of the panel that lists what is saved. */
export const BACKUP_PANEL = "backup-browser:panel";

/**
 * Opens the backup browser.
 * @param ctx - Supplies the request and the panel.
 * @param target - What to show; `null` opens it as it stands.
 * @example
 * ```ts
 * import { showBackups, type BackupMenuContext } from "@shadowcat/ui-kit";
 *
 * declare const ctx: BackupMenuContext;
 * showBackups(ctx, { scope: "settings" });
 * ```
 */
export function showBackups(ctx: Pick<AppContext, "backupNav" | "panels">, target: BackupNavTarget | null): void {
  if (target) ctx.backupNav.open(target);
  ctx.panels.open(BACKUP_PANEL);
}

/**
 * Says that a backup of the world was made, or that one already holds the same, with a button that
 * opens the backup browser.
 * @param ctx - Supplies the translator, the notices and the browser.
 * @param made - The server's answer.
 * @param target - What the button shows; `null` opens the browser as it stands.
 * @example
 * ```ts
 * import { createWorldBackup } from "@shadowcat/core";
 * import { notifyBackedUp, type BackupMenuContext } from "@shadowcat/ui-kit";
 *
 * declare const ctx: BackupMenuContext;
 * void createWorldBackup(ctx.world, { scope: { kind: "world" } }).then((made) => notifyBackedUp(ctx, made, { scope: "world" }));
 * ```
 */
export function notifyBackedUp(
  ctx: Pick<AppContext, "t" | "notify" | "backupNav" | "panels">,
  made: Awaited<ReturnType<typeof createWorldBackup>>,
  target: BackupNavTarget | null,
): void {
  // The server made or found the item, so it is never the damaged row.
  const name = made.row.kind === "damaged" ? "" : made.row.name;
  ctx.notify(ctx.t(made.unchanged ? "backupMenu.unchanged" : "backupMenu.made", { name }), "info", undefined, {
    label: ctx.t("backupMenu.open"),
    run: () => showBackups(ctx, target),
    key: "backup-made",
  });
}

/**
 * Backs the documents up as one item and says so, with a button that opens the backup browser.
 * @param ctx - Supplies the world, the notices and the browser.
 * @param docs - The documents; more than one are saved together as one checkpoint.
 * @example
 * ```
 * declare const ctx: BackupMenuContext;
 * declare const actor: WireDocument;
 * void backUp(ctx, [actor]);
 * ```
 */
async function backUp(ctx: BackupMenuContext, docs: WireDocument[]): Promise<void> {
  try {
    const made = await createWorldBackup(ctx.world, { scope: { kind: "documents", ids: docs.map((d) => d.id) } });
    // A selection has no one document to list the versions of: the browser opens as it stands.
    notifyBackedUp(ctx, made, docs.length === 1 ? versionsTarget(ctx, docs[0]) : null);
  } catch (error) {
    ctx.notify(ctx.t("backupMenu.failed", { message: error instanceof Error ? error.message : String(error) }), "error");
  }
}

/**
 * The request for one document's saved versions.
 * @param ctx - Supplies the translator and the documents.
 * @param doc - The document.
 * @returns The request.
 * @example
 * ```
 * declare const ctx: BackupMenuContext;
 * declare const actor: WireDocument;
 * showBackups(ctx, versionsTarget(ctx, actor));
 * ```
 */
function versionsTarget(ctx: BackupMenuContext, doc: WireDocument): BackupNavTarget {
  return { document: doc.id, name: documentName(ctx, doc) };
}

/**
 * The context-menu entries that back a document up and restore it. They stand above its "Delete".
 * @param ctx - Supplies the role, the world, the notices and the backup browser.
 * @param doc - The document the menu opens for; a document of its own, not one held inside another.
 * @param also - More documents "Back up" saves with it (a selection); "Restore" is then left out.
 * @returns "Back up" and "Restore" after a divider, or none for anyone but a GM.
 * @example
 * ```ts
 * import { backupMenuItems, type BackupMenuContext, type ContextMenuItem } from "@shadowcat/ui-kit";
 * import type { WireDocument } from "@shadowcat/core";
 *
 * declare const ctx: BackupMenuContext;
 * declare const playlist: WireDocument;
 * const items: ContextMenuItem[] = [...backupMenuItems(ctx, playlist)];
 * ```
 */
export function backupMenuItems(ctx: BackupMenuContext, doc: WireDocument, also: WireDocument[] = []): ContextMenuItem[] {
  if (ctx.role !== "gm") return [];
  const items: ContextMenuItem[] = [
    { id: "back-up", labelKey: "backupMenu.backUp", icon: "archive", separatorBefore: true, action: () => void backUp(ctx, [doc, ...also]) },
  ];
  if (also.length === 0) items.push({ id: "restore", labelKey: "backupMenu.restore", icon: "history", action: () => showBackups(ctx, versionsTarget(ctx, doc)) });
  return items;
}
