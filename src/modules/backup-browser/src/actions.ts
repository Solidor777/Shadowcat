import {
  deleteWorldBackup,
  listBackupDocuments,
  listWorldBackups,
  restoreWorldBackup,
  updateWorldBackup,
  type WorldRestoreRequest,
} from "@shadowcat/core";
import type { CheckpointEntry, SavedRow, SavedSettingsView } from "@shadowcat/types";
import { confirmDialog, promptDialog, type AppContext } from "@shadowcat/ui-kit";
import { restoredText, restoreText, type RestoreSubject } from "./restoreText";

/** What the list is narrowed to. */
export interface BackupFilterState {
  /** Part of a name. */
  q: string;
  /** Tags a row must all have. */
  tags: string[];
  /** A document type, or `""` for any. */
  docType: string;
  /** A scope, or `""` for every backup that holds documents of play. */
  scope: "" | NonNullable<import("@shadowcat/core").WorldBackupQuery["scope"]>;
  /** Only what the server made. */
  automatic: boolean;
}

/** One document in a checklist. */
export interface ChecklistItem {
  /** The document's id. */
  id: string;
  /** Its type. */
  docType: string;
  /** Its name, or `null` when it has none. */
  name: string | null;
  /** The document it sits under, or `null`. */
  parentId: string | null;
}

/** The rows of one kind. */
export type RowOf<K extends SavedRow["kind"]> = Extract<SavedRow, Record<"kind", K>>;

/** The largest page the server returns. */
export const MAX_PAGE = 200;

/** What a checkpoint or a backup holds. */
export interface Held {
  /** Every document in it. */
  entries: CheckpointEntry[];
  /** The saved settings of a settings backup; otherwise `null`. */
  settings: SavedSettingsView | null;
}

/**
 * Reads every page of the documents an item holds.
 *
 * @param world - The world's id.
 * @param item - The checkpoint's or backup's id.
 * @returns All its documents, and its settings.
 * @example
 * const { entries } = await allHeld("w1", "c1");
 */
export async function allHeld(world: string, item: string): Promise<Held> {
  const entries: CheckpointEntry[] = [];
  let settings: SavedSettingsView | null = null;
  let offset: number | null = 0;
  while (offset !== null) {
    const page: Awaited<ReturnType<typeof listBackupDocuments>> = await listBackupDocuments(world, item, { offset, limit: MAX_PAGE });
    entries.push(...page.entries);
    settings = page.settings;
    offset = page.next_offset;
  }
  return { entries, settings };
}

/**
 * What the checkpoint of a single backup holds, so the restore question can say that what was in
 * the document stays as it is.
 *
 * @param world - The world's id.
 * @param backup - The backup's id.
 * @returns The entries of one checkpoint that holds it, or `null` when none does.
 * @example
 * const beside = await besideBackup("w1", "d1.00ff");
 */
export async function besideBackup(world: string, backup: string): Promise<CheckpointEntry[] | null> {
  const page = await listWorldBackups(world, { document: backup.split(".")[0], limit: MAX_PAGE });
  const version = page.rows.find((row) => row.kind === "backup" && row.id === backup);
  const holder = version?.kind === "backup" ? version.checkpoints[0] : undefined;
  return holder === undefined ? null : (await allHeld(world, holder.id)).entries;
}

/**
 * Reports a failed request as a notice.
 *
 * @param ctx - The notice and translator seams.
 * @param error - What was thrown.
 * @example
 * await save().catch((error) => reportFailure(ctx, error));
 */
export function reportFailure(ctx: Pick<AppContext, "t" | "notify">, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  ctx.notify(ctx.t("backupBrowser.failed", { message }), "error");
}

/**
 * Asks, then restores, then says what came back.
 *
 * @param ctx - The session seams.
 * @param item - The id of the checkpoint or backup to restore from.
 * @param wanted - What the request names.
 * @param subject - What the question describes.
 * @returns `true` when the restore ran.
 * @example
 * await askRestore(ctx, "c1", {}, { item: checkpoint, chosen: null, settings: null });
 */
export async function askRestore(
  ctx: AppContext,
  item: string,
  wanted: WorldRestoreRequest,
  subject: RestoreSubject,
): Promise<boolean> {
  const saved = subject.item;
  const red =
    saved.kind === "checkpoint" && (saved.scope.kind === "settings" || (saved.scope.kind === "world" && subject.chosen === null));
  const confirmed = await confirmDialog(ctx, {
    ...restoreText(ctx, subject),
    confirmLabelKey: "backupBrowser.restore",
    cancelLabelKey: "common.cancel",
    danger: red,
  });
  if (!confirmed) return false;
  const report = await restoreWorldBackup(ctx.world, item, wanted);
  const nameOf = (id: string): string =>
    subject.chosen?.find((entry) => entry.document === id)?.name ?? ctx.documents.get(id)?.name ?? id;
  const level = report.left_out.length + report.moved_to_top.length > 0 ? "warning" : "info";
  ctx.notify(restoredText(ctx, report, nameOf), level);
  return true;
}

/**
 * Asks for a new name and saves it.
 *
 * @param ctx - The session seams.
 * @param item - The checkpoint's or backup's id.
 * @param current - The name the question shows.
 * @returns `true` when the name was saved.
 * @example
 * await askRename(ctx, "c1", "Friday");
 */
export async function askRename(ctx: AppContext, item: string, current: string): Promise<boolean> {
  const name = await promptDialog(ctx, {
    titleKey: "backupBrowser.renameTitle",
    messageKey: "backupBrowser.renameMessage",
    messageParams: { name: current },
    initialValue: current,
    confirmLabelKey: "backupBrowser.rename",
    cancelLabelKey: "common.cancel",
    validate: (value) => (value.trim() === "" ? ctx.t("backupBrowser.nameNeeded") : null),
  });
  if (name === null) return false;
  await updateWorldBackup(ctx.world, item, { name: name.trim() });
  return true;
}

/**
 * The name a row shows.
 *
 * @param row - A saved row.
 * @returns Its name, or the file's for a damaged one.
 * @example
 * rowName(row);
 */
export function rowName(row: SavedRow): string {
  return row.kind === "damaged" ? row.file : row.name;
}

/**
 * Asks, then deletes a checkpoint, a backup or a damaged file.
 *
 * @param ctx - The session seams.
 * @param row - The row to delete; it has an id.
 * @returns `true` when it was deleted.
 * @example
 * await askDelete(ctx, row);
 */
export async function askDelete(ctx: AppContext, row: SavedRow): Promise<boolean> {
  if (row.id === null) return false;
  const count = row.kind === "checkpoint" ? Object.values(row.types).reduce<number>((sum, n) => sum + (n ?? 0), 0) : 0;
  const confirmed = await confirmDialog(ctx, {
    titleKey: "backupBrowser.deleteTitle",
    messageKey: row.kind === "checkpoint" ? "backupBrowser.deleteCheckpoint" : "backupBrowser.deleteOne",
    messageParams: { name: rowName(row), count },
    confirmLabelKey: "common.delete",
    cancelLabelKey: "common.cancel",
    danger: true,
  });
  if (!confirmed) return false;
  await deleteWorldBackup(ctx.world, row.id);
  return true;
}
