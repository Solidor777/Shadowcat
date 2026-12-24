import type {
  BackupScope,
  BackupTypeCount,
  CheckpointPage,
  Made,
  RestoreReport,
  SavedPage,
  SavedRow,
} from "@shadowcat/types";

import { apiPath } from "./base-path";
import { restError } from "./user-rest";
import type { WireDocument } from "./wire";

/** What to back up, and how to find it again. */
export interface NewWorldBackup {
  /** What to back up. */
  scope: BackupScope;
  /** Its name; without one, the server names it. */
  name?: string;
  /** Its tags. */
  tags?: string[];
}

/** Which saved items to list. */
export interface WorldBackupQuery {
  /** Part of a name, in any case. */
  q?: string;
  /** Tags a row must all have. */
  tags?: string[];
  /** A backup of this type, or a checkpoint that holds one. */
  doc_type?: string;
  /** `world`, `type`, `documents`, `settings` or `single`; without it, no settings checkpoint. */
  scope?: BackupScope["kind"] | "single";
  /** Only what the server made, or only what a person asked for. */
  automatic?: boolean;
  /** The saved versions of this document, instead of the whole list. */
  document?: string;
  /** Rows to skip. */
  offset?: number;
  /** Rows to return: 50 without it, at most 200. */
  limit?: number;
}

/** Which documents of a saved item to list. */
export interface BackupDocumentsQuery {
  /** Part of a document's name, in any case. */
  q?: string;
  /** Only documents of this type. */
  doc_type?: string;
  /** Documents to skip. */
  offset?: number;
  /** Documents to return: 50 without it, at most 200. */
  limit?: number;
}

/** What to change of a saved item; a field that is left out stays. */
export interface WorldBackupChange {
  /** Its new name. */
  name?: string;
  /** All its tags from now on. */
  tags?: string[];
}

/** Which documents of a saved item to put back. */
export interface WorldRestoreRequest {
  /** The documents; without it, all the item holds, and a checkpoint of the world puts the world back. */
  documents?: string[];
  /** Whether what sat under a named document goes back with it; true without it. */
  children?: boolean;
}

/**
 * The path of the backups of a world, or of one of them, under the server's route prefix.
 *
 * @param world - The world's id.
 * @param item - The id of one checkpoint or backup.
 * @returns The path.
 * @example
 * backupsPath("w1", "c1"); // "/api/worlds/w1/backups/c1"
 */
const backupsPath = (world: string, item?: string): string => {
  const all = apiPath(`/api/worlds/${encodeURIComponent(world)}/backups`);
  return item === undefined ? all : `${all}/${encodeURIComponent(item)}`;
};

/**
 * A query string from the fields that are set.
 *
 * @param values - The fields; a list is joined with commas.
 * @returns The string with its `?`, or nothing when no field is set.
 * @example
 * queryOf({ q: "a", tags: ["x", "y"] }); // "?q=a&tags=x%2Cy"
 */
const queryOf = (values: object): string => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    const text = Array.isArray(value) ? value.join(",") : value === undefined ? "" : String(value);
    if (text !== "") params.set(key, text);
  }
  const query = params.toString();
  return query === "" ? "" : `?${query}`;
};

/**
 * A request that sends a body as JSON.
 *
 * @param method - The HTTP method.
 * @param body - What to send.
 * @returns The options for `fetch`.
 * @example
 * sending("PATCH", { name: "Friday" });
 */
const sending = (method: string, body: object): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

/**
 * Makes a backup or a checkpoint of a world.
 *
 * @param world - The world's id.
 * @param backup - What to back up.
 * @returns The new item, or the one that already holds the same.
 * @example
 * import { createWorldBackup } from "@shadowcat/core";
 * await createWorldBackup("w1", { scope: { kind: "world" }, name: "Before the fight" });
 */
export async function createWorldBackup(world: string, backup: NewWorldBackup): Promise<Made> {
  const res = await fetch(backupsPath(world), sending("POST", backup));
  if (!res.ok) throw new Error(await restError(res, "backup failed"));
  return (await res.json()) as Made;
}

/**
 * Lists what is saved of a world: checkpoints first, then single backups, each newest first.
 *
 * @param world - The world's id.
 * @param query - Which rows.
 * @returns One page of rows.
 * @example
 * import { listWorldBackups } from "@shadowcat/core";
 * const { rows } = await listWorldBackups("w1", { scope: "single" });
 */
export async function listWorldBackups(world: string, query: WorldBackupQuery = {}): Promise<SavedPage> {
  const res = await fetch(`${backupsPath(world)}${queryOf(query)}`);
  if (!res.ok) throw new Error(await restError(res, "listing the backups failed"));
  return (await res.json()) as SavedPage;
}

/**
 * Counts the documents of a world by type.
 *
 * @param world - The world's id.
 * @returns The count of each type.
 * @example
 * import { listBackupTypes } from "@shadowcat/core";
 * const types = await listBackupTypes("w1");
 */
export async function listBackupTypes(world: string): Promise<BackupTypeCount[]> {
  const res = await fetch(apiPath(`/api/worlds/${encodeURIComponent(world)}/backup-types`));
  if (!res.ok) throw new Error(await restError(res, "counting the documents failed"));
  return (await res.json()) as BackupTypeCount[];
}

/**
 * Lists the documents that a checkpoint or a backup holds.
 *
 * @param world - The world's id.
 * @param item - The id of the checkpoint or of the backup.
 * @param query - Which documents.
 * @returns One page of documents.
 * @example
 * import { listBackupDocuments } from "@shadowcat/core";
 * const { entries } = await listBackupDocuments("w1", "c1", { doc_type: "actor" });
 */
export async function listBackupDocuments(
  world: string,
  item: string,
  query: BackupDocumentsQuery = {},
): Promise<CheckpointPage> {
  const res = await fetch(`${backupsPath(world, item)}/documents${queryOf(query)}`);
  if (!res.ok) throw new Error(await restError(res, "listing the documents failed"));
  return (await res.json()) as CheckpointPage;
}

/**
 * Reads one document as a checkpoint or a backup saved it.
 *
 * @param world - The world's id.
 * @param item - The id of the checkpoint or of the backup.
 * @param document - The document's id.
 * @returns The document, with nothing left out.
 * @example
 * import { getBackupDocument } from "@shadowcat/core";
 * const saved = await getBackupDocument("w1", "c1", "d1");
 */
export async function getBackupDocument(world: string, item: string, document: string): Promise<WireDocument> {
  const path = `${backupsPath(world, item)}/documents/${encodeURIComponent(document)}`;
  const res = await fetch(path);
  if (!res.ok) throw new Error(await restError(res, "reading the saved document failed"));
  return (await res.json()) as WireDocument;
}

/**
 * Gives a checkpoint or a backup a new name, new tags, or both.
 *
 * @param world - The world's id.
 * @param item - The id of the checkpoint or of the backup.
 * @param change - What to change.
 * @returns The row as it is now.
 * @example
 * import { updateWorldBackup } from "@shadowcat/core";
 * await updateWorldBackup("w1", "c1", { name: "Friday" });
 */
export async function updateWorldBackup(world: string, item: string, change: WorldBackupChange): Promise<SavedRow> {
  const res = await fetch(backupsPath(world, item), sending("PATCH", change));
  if (!res.ok) throw new Error(await restError(res, "renaming the backup failed"));
  return (await res.json()) as SavedRow;
}

/**
 * Puts documents back as a checkpoint or a backup saved them.
 *
 * @param world - The world's id.
 * @param item - The id of the checkpoint or of the backup.
 * @param wanted - Which documents.
 * @returns What the restore did.
 * @example
 * import { restoreWorldBackup } from "@shadowcat/core";
 * await restoreWorldBackup("w1", "c1", { documents: ["d1"] });
 */
export async function restoreWorldBackup(
  world: string,
  item: string,
  wanted: WorldRestoreRequest = {},
): Promise<RestoreReport> {
  const res = await fetch(`${backupsPath(world, item)}/restore`, sending("POST", wanted));
  if (!res.ok) throw new Error(await restError(res, "restore failed"));
  return (await res.json()) as RestoreReport;
}

/**
 * Deletes a checkpoint or a backup; it goes to the server's trash.
 *
 * @param world - The world's id.
 * @param item - The id of the checkpoint or of the backup.
 * @returns When it is gone.
 * @example
 * import { deleteWorldBackup } from "@shadowcat/core";
 * await deleteWorldBackup("w1", "c1");
 */
export async function deleteWorldBackup(world: string, item: string): Promise<void> {
  const res = await fetch(backupsPath(world, item), { method: "DELETE" });
  if (!res.ok) throw new Error(await restError(res, "deleting the backup failed"));
}
