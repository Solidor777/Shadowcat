// The tools for the stored files of a world.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PIXEL, startToolWorld, type Elsewhere, type ToolWorld } from "./support";

let w: ToolWorld;
let elsewhere: Elsewhere;
beforeAll(async () => {
  w = await startToolWorld();
  elsewhere = await w.elsewhere();
});
afterAll(() => w?.stop());

/** The bytes of a file a tool returned. */
const bytes = (data: Record<string, unknown> | undefined): Buffer => Buffer.from(String(data!.base64), "base64");

describe("tool asset_list", () => {
  it("does: lists the files that fit, page by page", async () => {
    const names = ["cave-a.png", "cave-b.png", "cave-c.png"];
    for (const name of names) await w.upload(name, PIXEL, "image/png");
    await w.upload("tower.png", PIXEL, "image/png");
    const wanted = { q: "cave", sort: "name", limit: 2 };
    const first = (await w.agent.call("asset_list", wanted)).data!;
    const rest = (await w.agent.call("asset_list", { ...wanted, cursor: first.next_cursor })).data!;
    const found = [first, rest].flatMap((page) => page.items as { original_name: string }[]);
    expect(found.map((a) => a.original_name)).toEqual(names);
    expect(rest.next_cursor).toBeNull();
  });

  it("refuses: a kind of file there is not", async () => {
    expect((await w.agent.refuse("asset_list", { kind: "smell" })).reason).toBe("invalid");
  });
});

describe("tool asset_get", () => {
  it("does: returns what is known of a file", async () => {
    const asset = await w.upload("gate.png", PIXEL, "image/png");
    const { data } = await w.agent.call("asset_get", { id: asset.id });
    expect(data).toMatchObject({ id: asset.id, original_name: "gate.png", width: 1, height: 1 });
  });

  it("refuses: a file of another world", async () => {
    expect((await w.agent.refuse("asset_get", { id: elsewhere.asset })).reason).toBe("not_found");
  });
});

describe("tool asset_read", () => {
  it("does: returns the file a browser gets", async () => {
    const asset = await w.upload("door.png", PIXEL, "image/png");
    const served = await w.fetch(`/api/assets/${asset.id}`);
    const { data } = await w.agent.call("asset_read", { id: asset.id });
    expect(data!.content_type).toBe(served.headers.get("content-type"));
    expect(bytes(data).equals(Buffer.from(await served.arrayBuffer()))).toBe(true);
  });

  it("refuses: a file of another world", async () => {
    expect((await w.agent.refuse("asset_read", { id: elsewhere.asset })).reason).toBe("not_found");
  });

  it("refuses: a file over 2 MiB, and names the address that sends it to the same key", async () => {
    const page = new TextEncoder().encode(JSON.stringify({ text: "x".repeat(2 * 1024 * 1024) }));
    const asset = await w.upload("atlas.json", page, "application/json");
    const refused = await w.agent.refuse("asset_read", { id: asset.id });
    expect(refused.reason).toBe("invalid");
    const [address] = /\/api\/assets\/\S+/.exec(refused.detail!)!;
    const sent = await w.asProgram(address.replace(/,$/, ""));
    expect((await sent.arrayBuffer()).byteLength).toBe(page.length);
  });
});

describe("tool asset_read_original", () => {
  it("does: returns the file that was uploaded", async () => {
    const asset = await w.upload("well.png", PIXEL, "image/png");
    const { data } = await w.agent.call("asset_read_original", { id: asset.id });
    expect(data!.content_type).toBe("image/png");
    expect(bytes(data).equals(Buffer.from(PIXEL))).toBe(true);
  });

  it("refuses: a file of another world", async () => {
    expect((await w.agent.refuse("asset_read_original", { id: elsewhere.asset })).reason).toBe("not_found");
  });
});
