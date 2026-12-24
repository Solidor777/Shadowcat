import type { ServerBackup, ServerRestoreRow } from "@shadowcat/types";

import { apiPath } from "./base-path";
import { restError } from "./user-rest";

/**
 * The path of the server backups, or of one of them, under the server's route prefix.
 *
 * @param id - The id of one server backup.
 * @returns The path.
 * @example
 * serverBackupsPath("b1"); // "/api/admin/backups/b1"
 */
const serverBackupsPath = (id?: string): string => {
  const all = apiPath("/api/admin/backups");
  return id === undefined ? all : `${all}/${encodeURIComponent(id)}`;
};

/**
 * Lists the server backups, newest first. Only a server admin may.
 *
 * @returns The backups.
 * @example
 * import { listServerBackups } from "@shadowcat/core";
 * const backups = await listServerBackups();
 */
export async function listServerBackups(): Promise<ServerBackup[]> {
  const res = await fetch(serverBackupsPath());
  if (!res.ok) throw new Error(await restError(res, "listing the server backups failed"));
  return (await res.json()) as ServerBackup[];
}

/**
 * Backs up the documents of every world.
 *
 * @param name - The backup's name; without one, the server names it.
 * @returns The new backup.
 * @example
 * import { createServerBackup } from "@shadowcat/core";
 * await createServerBackup("Before the update");
 */
export async function createServerBackup(name?: string): Promise<ServerBackup> {
  const res = await fetch(serverBackupsPath(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) throw new Error(await restError(res, "server backup failed"));
  return (await res.json()) as ServerBackup;
}

/**
 * Puts the documents of every world of a server backup back as they were saved.
 *
 * @param id - The backup's id.
 * @returns What happened in each world.
 * @example
 * import { restoreServerBackup } from "@shadowcat/core";
 * const rows = await restoreServerBackup("b1");
 */
export async function restoreServerBackup(id: string): Promise<ServerRestoreRow[]> {
  const res = await fetch(`${serverBackupsPath(id)}/restore`, { method: "POST" });
  if (!res.ok) throw new Error(await restError(res, "server restore failed"));
  return (await res.json()) as ServerRestoreRow[];
}

/**
 * Deletes a server backup; it goes to the server's trash.
 *
 * @param id - The backup's id.
 * @returns When it is gone.
 * @example
 * import { deleteServerBackup } from "@shadowcat/core";
 * await deleteServerBackup("b1");
 */
export async function deleteServerBackup(id: string): Promise<void> {
  const res = await fetch(serverBackupsPath(id), { method: "DELETE" });
  if (!res.ok) throw new Error(await restError(res, "deleting the server backup failed"));
}
