// The tools for the stored files of a world.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUuid } from "../../uuid";
import { PIXEL, plainDoc, startToolWorld, type Elsewhere, type ToolWorld } from "./support";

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

/** A PNG that ends after its first bytes. */
const DAMAGED = PIXEL.slice(0, 20);

/** A file as a tool takes it. */
const base64 = (file: Uint8Array): string => Buffer.from(file).toString("base64");

/** Makes a folder of stored files. */
async function folder(name: string, parent: string | null = null): Promise<string> {
  const doc = plainDoc(w.world, "asset_folder", { sort: 0 }, { name, parent_id: parent });
  await w.create(doc);
  return doc.id;
}

describe("tool asset_upload", () => {
  it("does: stores a file with its folder and tags", async () => {
    const folder_id = await folder("Caves");
    const file = { name: "den.png", content_type: "image/png", base64: base64(PIXEL), folder_id, tags: ["dark"] };
    const { data } = await w.agent.call("asset_upload", file);
    expect(data).toMatchObject({ original_name: "den.png", folder_id, tags: ["dark"], width: 1 });
    expect((await w.fetch(`/api/assets/${String(data!.id)}`)).status).toBe(200);
  });

  it("refuses: a damaged file", async () => {
    const file = { name: "den.png", content_type: "image/png", base64: base64(DAMAGED) };
    expect((await w.agent.refuse("asset_upload", file)).reason).toBe("invalid");
  });

  it("refuses: a file over 2 MiB, and names the tool for it", async () => {
    const file = { name: "big.json", content_type: "application/json", base64: "A".repeat(2_800_000) };
    const refused = await w.agent.refuse("asset_upload", file);
    expect(refused.reason).toBe("invalid");
    expect(refused.detail).toContain("asset_upload_start");
  });
});

/** What `asset_upload_start` answers. */
interface Started {
  upload_id: string;
  chunk_size: number;
  chunk_address: string;
}

/** Begins to send a file in parts. */
async function start(name: string, byte_size: number): Promise<Started> {
  const { data } = await w.agent.call("asset_upload_start", { name, content_type: "image/png", byte_size });
  return data as unknown as Started;
}

/** Sends one part of a file. */
const part = (begun: Started, offset: number, body: BodyInit): Promise<Response> =>
  w.asProgram(begun.chunk_address.replace("{offset}", String(offset)), { method: "PUT", body });

describe("tool asset_upload_start", () => {
  it("does: names the address that takes the parts", async () => {
    const begun = await start("part.png", PIXEL.length);
    expect(begun.chunk_size).toBeGreaterThan(1024 * 1024);
    expect((await part(begun, 0, PIXEL)).status).toBe(204);
  });

  it("refuses: an empty file", async () => {
    const file = { name: "none.png", content_type: "image/png", byte_size: 0 };
    expect((await w.agent.refuse("asset_upload_start", file)).reason).toBe("invalid");
  });
});

describe("tool asset_upload_finish", () => {
  it("does: stores the file that was sent in parts", async () => {
    const begun = await start("parts.png", PIXEL.length);
    await part(begun, 0, PIXEL.slice(0, 30));
    await part(begun, 30, PIXEL.slice(30));
    const { data } = await w.agent.call("asset_upload_finish", { id: begun.upload_id });
    expect(data).toMatchObject({ original_name: "parts.png", width: 1 });
  });

  it("refuses: a file with bytes missing", async () => {
    const begun = await start("half.png", PIXEL.length);
    expect((await w.agent.refuse("asset_upload_finish", { id: begun.upload_id })).reason).toBe("conflict");
  });
});

describe("tool asset_upload_cancel", () => {
  it("does: gives the file up", async () => {
    const begun = await start("dropped.png", PIXEL.length);
    await w.agent.call("asset_upload_cancel", { id: begun.upload_id });
    expect((await w.agent.refuse("asset_upload_finish", { id: begun.upload_id })).reason).toBe("not_found");
  });

  it("refuses: an upload there is not", async () => {
    expect((await w.agent.refuse("asset_upload_cancel", { id: randomUuid() })).reason).toBe("not_found");
  });
});

describe("tool asset_replace", () => {
  it("does: puts another file behind the same id", async () => {
    const { id } = await w.upload("sign.json", new TextEncoder().encode("{}"), "application/json");
    const next = new TextEncoder().encode('{"open":true}');
    const file = { id, content_type: "application/json", base64: base64(next) };
    const { data } = await w.agent.call("asset_replace", file);
    expect(data).toMatchObject({ id, version: 2 });
    expect(await (await w.fetch(`/api/assets/${id}`)).text()).toBe('{"open":true}');
  });

  it("refuses: a file of another world", async () => {
    const file = { id: elsewhere.asset, content_type: "image/png", base64: base64(PIXEL) };
    expect((await w.agent.refuse("asset_replace", file)).reason).toBe("not_found");
  });
});

describe("tool asset_update", () => {
  it("does: renames, tags and moves a file, and leaves the rest", async () => {
    const { id } = await w.upload("old.png", PIXEL, "image/png");
    const folder_id = await folder("Signs");
    await w.agent.call("asset_update", { id, tags: ["wood"], folder_id });
    const renamed = await w.agent.call("asset_update", { id, name: "new.png" });
    expect(renamed.data).toMatchObject({ original_name: "new.png", tags: ["wood"], folder_id });
    const out = await w.agent.call("asset_update", { id, folder_id: null });
    expect(out.data).toMatchObject({ original_name: "new.png", folder_id: null });
  });

  it("refuses: a file of another world", async () => {
    const refused = await w.agent.refuse("asset_update", { id: elsewhere.asset, name: "mine.png" });
    expect(refused.reason).toBe("not_found");
  });
});

describe("tool asset_bulk", () => {
  it("does: moves and tags many files", async () => {
    const files = [await w.upload("b1.png", PIXEL, "image/png"), await w.upload("b2.png", PIXEL, "image/png")];
    const folder_id = await folder("Pairs");
    const { data } = await w.agent.call("asset_bulk", { ids: files.map((f) => f.id), folder_id, add_tags: ["pair"] });
    const both = expect.objectContaining({ folder_id, tags: ["pair"] });
    expect(data).toEqual([both, both]);
  });

  it("refuses: a file of another world, and changes none", async () => {
    const { id } = await w.upload("b3.png", PIXEL, "image/png");
    const refused = await w.agent.refuse("asset_bulk", { ids: [id, elsewhere.asset], add_tags: ["taken"] });
    expect(refused.reason).toBe("not_found");
    expect((await w.agent.call("asset_get", { id })).data!.tags).toEqual([]);
  });
});

describe("tool asset_reconvert", () => {
  it("does: converts the kept file again", async () => {
    const { id } = await w.upload("again.png", PIXEL, "image/png");
    const { data } = await w.agent.call("asset_reconvert", { id });
    expect(data).toMatchObject({ id, version: 2, width: 1 });
  });

  it("refuses: a file of another world", async () => {
    expect((await w.agent.refuse("asset_reconvert", { id: elsewhere.asset })).reason).toBe("not_found");
  });
});

describe("tool asset_delete", () => {
  it("does: deletes a file", async () => {
    const { id } = await w.upload("gone.png", PIXEL, "image/png");
    await w.agent.call("asset_delete", { id });
    expect((await w.fetch(`/api/assets/${id}`)).status).toBe(404);
  });

  it("refuses: a file of another world", async () => {
    expect((await w.agent.refuse("asset_delete", { id: elsewhere.asset })).reason).toBe("not_found");
    expect((await w.fetch(`/api/assets/${elsewhere.asset}`)).status).toBe(200);
  });
});

describe("tool asset_delete_many", () => {
  it("does: deletes a selection as one change", async () => {
    const files = [await w.upload("m1.png", PIXEL, "image/png"), await w.upload("m2.png", PIXEL, "image/png")];
    const { commands } = await w.agent.call("asset_delete_many", { ids: files.map((f) => f.id) });
    expect(commands).toHaveLength(1);
    for (const { id } of files) expect((await w.fetch(`/api/assets/${id}`)).status).toBe(404);
  });

  it("refuses: a selection holding a file of another world, and deletes none", async () => {
    const { id } = await w.upload("m3.png", PIXEL, "image/png");
    const refused = await w.agent.refuse("asset_delete_many", { ids: [id, elsewhere.asset] });
    expect(refused.reason).toBe("not_found");
    expect((await w.fetch(`/api/assets/${id}`)).status).toBe(200);
  });

  it("refuses: a selection holding an id there is not, and deletes none", async () => {
    const { id } = await w.upload("m4.png", PIXEL, "image/png");
    const refused = await w.agent.refuse("asset_delete_many", { ids: [id, randomUuid()] });
    expect(refused.reason).toBe("not_found");
    expect((await w.fetch(`/api/assets/${id}`)).status).toBe(200);
  });
});

describe("tool asset_folder_delete", () => {
  /** Makes a folder with a folder and a file in it. */
  async function filled(name: string): Promise<{ outer: string; file: string }> {
    const outer = await folder(name);
    const { id } = await w.upload(`${name}.png`, PIXEL, "image/png");
    await w.agent.call("asset_update", { id, folder_id: await folder("Inner", outer) });
    return { outer, file: id };
  }

  it("does: deletes a folder, keeps its files and lists the change, which change_undo takes back", async () => {
    const { outer, file } = await filled("Attic");
    const { commands } = await w.agent.call("asset_folder_delete", { id: outer });
    expect(commands.flatMap((c) => c.ops)).toContainEqual(expect.objectContaining({ op: "delete" }));
    expect(await w.read(outer)).toBeUndefined();
    expect((await w.agent.call("asset_get", { id: file })).data!.folder_id).toBeNull();
    await w.agent.call("change_undo", {});
    expect(await w.read(outer)).toBeDefined();
    expect((await w.agent.call("asset_get", { id: file })).data!.folder_id).not.toBeNull();
  });

  it("does: deletes the files too when asked", async () => {
    const { outer, file } = await filled("Cellar");
    await w.agent.call("asset_folder_delete", { id: outer, assets: "delete" });
    expect((await w.agent.refuse("asset_get", { id: file })).reason).toBe("not_found");
  });

  it("refuses: a document that is no folder", async () => {
    const note = plainDoc(w.world, "note", { source: "A page" });
    await w.create(note);
    expect((await w.agent.refuse("asset_folder_delete", { id: note.id })).reason).toBe("not_found");
    expect(await w.read(note.id)).toBeDefined();
  });
});
