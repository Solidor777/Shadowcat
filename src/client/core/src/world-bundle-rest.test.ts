import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { exportWorld, importWorld } from "./world-bundle-rest";

/** A fetch response with a JSON body. */
function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("world-bundle-rest", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("exportWorld POSTs the encoded world route and returns the tar as a Blob", async () => {
    fetchMock.mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    const blob = await exportWorld("w 1");
    expect(fetchMock.mock.calls[0][0]).toBe("/api/worlds/w%201/export");
    expect(fetchMock.mock.calls[0][1]).toEqual({ method: "POST" });
    expect(blob.size).toBe(3);
  });

  it("exportWorld rejects with the server's error text", async () => {
    fetchMock.mockResolvedValue(json(403, { error: "forbidden" }));
    await expect(exportWorld("w1")).rejects.toThrow("forbidden");
  });

  it("importWorld POSTs the file in the multipart field 'file' and returns the summary", async () => {
    const summary = { world_id: "w1", skipped_members: 1, skipped_fog: 2, left_out: [{ name: "a.ogg", reason: "damaged" }] };
    fetchMock.mockResolvedValue(json(200, summary));
    const file = new File([new Uint8Array([9])], "world-w1.tar");
    expect(await importWorld(file)).toEqual(summary);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/worlds/import");
    const init = fetchMock.mock.calls[0][1] as { method: string; body: FormData };
    expect(init.method).toBe("POST");
    expect((init.body.get("file") as File).name).toBe("world-w1.tar");
  });

  it("importWorld rejects a 413 with the server's text", async () => {
    fetchMock.mockResolvedValue(json(413, { error: "upload too large" }));
    await expect(importWorld(new File([], "a.tar"))).rejects.toThrow("upload too large");
  });

  it("importWorld falls back to a status message when the body has no text", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 401 }));
    await expect(importWorld(new File([], "a.tar"))).rejects.toThrow("401");
  });
});
