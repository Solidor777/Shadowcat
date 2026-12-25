import { restError } from "./user-rest";
import { apiPath } from "./base-path";

// World export and import REST, beside `server-backup-rest`: both routes (`http::world_bundle`) are gated
// on ServerRole::Admin. The bundle holds every document of the world verbatim, hidden ones
// included, so it is never shown to or kept by anything but the caller who asked for it.

/** The outcome of a world import, the shape of the server's `ImportSummary`. */
export interface ImportSummary {
  /** The imported world's id; the same id the exported world had. */
  world_id: string;
  /** Member rows dropped because their username has no account on this server. */
  skipped_members: number;
  /** Explored-fog rows dropped because their username has no account on this server. */
  skipped_fog: number;
  /** Files the import left out because they failed the check an upload gets; the rest of the world imported. */
  left_out: LeftOutAsset[];
}

/** One file a world import left out. */
export interface LeftOutAsset {
  /** The file's name as the bundle records it. */
  name: string;
  /** Why it was left out, in plain words. */
  reason: string;
}

/**
 * Downloads one world as a tar bundle. Server-admin only.
 * @param worldId - The world to export.
 * @returns The tar file's bytes.
 * @example
 * ```ts
 * import { exportWorld } from "@shadowcat/core";
 *
 * const blob = await exportWorld("00000000-0000-0000-0000-000000000001");
 * ```
 */
export async function exportWorld(worldId: string): Promise<Blob> {
  const res = await fetch(apiPath(`/api/worlds/${encodeURIComponent(worldId)}/export`), { method: "POST" });
  if (!res.ok) throw new Error(await restError(res, "export world failed"));
  return await res.blob();
}

/**
 * Uploads a world tar bundle; the server refuses it when a world with the same id exists.
 * Server-admin only.
 * @param file - The tar bundle an export produced.
 * @returns The new world's id, how many member and fog rows had no matching account, and the files left out.
 * @example
 * ```ts
 * import { importWorld } from "@shadowcat/core";
 *
 * declare const file: File;
 * const { world_id } = await importWorld(file);
 * ```
 */
export async function importWorld(file: File): Promise<ImportSummary> {
  const body = new FormData();
  body.append("file", file);
  const res = await fetch(apiPath("/api/worlds/import"), { method: "POST", body });
  if (!res.ok) throw new Error(await restError(res, "import world failed"));
  return (await res.json()) as ImportSummary;
}
