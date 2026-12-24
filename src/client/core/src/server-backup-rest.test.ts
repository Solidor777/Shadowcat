import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createServerBackup,
  deleteServerBackup,
  listServerBackups,
  restoreServerBackup,
} from "./server-backup-rest";

/** The global the served page sets for a server mounted under a prefix. */
const BASE_KEY = "__SHADOWCAT_BASE__";

/** One call of each function, with the path it must ask for. */
const calls: [() => Promise<unknown>, string][] = [
  [() => listServerBackups(), ""],
  [() => createServerBackup("n"), ""],
  [() => restoreServerBackup("b"), "/b/restore"],
  [() => deleteServerBackup("b"), "/b"],
];

describe("server-backup-rest", () => {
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
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }));
      await expect(call()).rejects.toThrow("forbidden");
      expect(fetchMock.mock.lastCall?.[0]).toBe(`/ttrpg/api/admin/backups${path}`);
    }
  });
});
