import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createWorldBackup,
  deleteWorldBackup,
  getBackupDocument,
  listBackupDocuments,
  listBackupTypes,
  listWorldBackups,
  restoreWorldBackup,
  updateWorldBackup,
} from "./world-backup-rest";

/** The global the served page sets for a server mounted under a prefix. */
const BASE_KEY = "__SHADOWCAT_BASE__";

/** One call of each function, with the path it must ask for under the world's. */
const calls: [() => Promise<unknown>, string][] = [
  [() => createWorldBackup("w", { scope: { kind: "world" } }), "backups"],
  [() => listWorldBackups("w", { tags: ["a", "b"], automatic: false }), "backups?tags=a%2Cb&automatic=false"],
  [() => listBackupTypes("w"), "backup-types"],
  [() => listBackupDocuments("w", "c", { q: "rope" }), "backups/c/documents?q=rope"],
  [() => getBackupDocument("w", "c", "d"), "backups/c/documents/d"],
  [() => updateWorldBackup("w", "c", { name: "n" }), "backups/c"],
  [() => restoreWorldBackup("w", "c"), "backups/c/restore"],
  [() => deleteWorldBackup("w", "c"), "backups/c"],
];

describe("world-backup-rest", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    (globalThis as Record<string, unknown>)[BASE_KEY] = "/ttrpg";
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    delete (globalThis as Record<string, unknown>)[BASE_KEY];
    vi.unstubAllGlobals();
  });

  it("asks under the route prefix and throws the server's error text", async () => {
    for (const [call, path] of calls) {
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: "no such item" }), { status: 404 }));
      await expect(call()).rejects.toThrow("no such item");
      expect(fetchMock.mock.lastCall?.[0]).toBe(`/ttrpg/api/worlds/w/${path}`);
    }
  });
});
