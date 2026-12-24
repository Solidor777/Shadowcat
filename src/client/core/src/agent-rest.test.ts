import { describe, it, expect, vi, afterEach } from "vitest";
import { createAgentKey, listAgentKeys, revokeAgentKey } from "./agent-rest";

afterEach(() => vi.unstubAllGlobals());

describe("agent-rest", () => {
  it("sends each request under the server's base path", async () => {
    vi.stubGlobal("__SHADOWCAT_BASE__", "/vtt");
    const fetchMock = vi.fn(async () => new Response("[]", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await listAgentKeys();
    await createAgentKey("laptop");
    await revokeAgentKey("k1");
    expect(fetchMock.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
      "/vtt/api/me/agent-keys",
      "/vtt/api/me/agent-keys",
      "/vtt/api/me/agent-keys/k1",
    ]);
  });

  it("throws the server's error text", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "forbidden" }), { status: 403 })));
    await expect(revokeAgentKey("k1")).rejects.toThrow("forbidden");
  });
});
