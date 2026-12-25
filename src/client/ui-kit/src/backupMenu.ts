import { createWorldBackup, type WireDocument } from "@shadowcat/core";
import type { AppContext } from "./appContext";
import type { ContextMenuItem } from "./contextMenu";
import { documentName } from "./deleteMenu";

/** What backing a document up from its menu needs from the app. */
export type BackupMenuContext = Pick<AppContext, "t" | "documents" | "role" | "world" | "notify" | "backupNav" | "panels">;

/** The panel that lists what is saved. */
const BACKUP_PANEL = "backup-browser:panel";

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
    // The server made or found the item, so it is never the damaged row.
    const name = made.row.kind === "damaged" ? "" : made.row.name;
    ctx.notify(ctx.t(made.unchanged ? "backupMenu.unchanged" : "backupMenu.made", { name }), "info", undefined, {
      label: ctx.t("backupMenu.open"),
      // A selection has no one document to list the versions of: the browser shows its newest first.
      run: () => (docs.length === 1 ? showVersions(ctx, docs[0]) : ctx.panels.open(BACKUP_PANEL)),
      key: "backup-made",
    });
  } catch (error) {
    ctx.notify(ctx.t("backupMenu.failed", { message: error instanceof Error ? error.message : String(error) }), "error");
  }
}

/**
 * Opens the backup browser on one document's saved versions.
 * @param ctx - Supplies the request and the panel.
 * @param doc - The document.
 * @example
 * ```
 * declare const ctx: BackupMenuContext;
 * declare const actor: WireDocument;
 * showVersions(ctx, actor);
 * ```
 */
function showVersions(ctx: BackupMenuContext, doc: WireDocument): void {
  ctx.backupNav.open({ document: doc.id, name: documentName(ctx, doc) });
  ctx.panels.open(BACKUP_PANEL);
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
  if (also.length === 0) items.push({ id: "restore", labelKey: "backupMenu.restore", icon: "history", action: () => showVersions(ctx, doc) });
  return items;
}
