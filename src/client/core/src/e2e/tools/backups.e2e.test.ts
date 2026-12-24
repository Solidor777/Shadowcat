// The tools that save documents of a world and put them back.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildItemDoc, buildSceneDoc } from "../../scene-docs";
import type { WireDocument } from "../../wire";
import { plainDoc, startToolWorld, type ToolWorld } from "./support";

/** A row of a list, as far as these tests read it. */
interface Row {
  /** The kind of row. */
  kind: "checkpoint" | "backup";
  /** The id of the item. */
  id: string;
  /** Its name. */
  name: string;
}

let w: ToolWorld;
/** A checkpoint of a second world of the same GM. */
let far: string;
beforeAll(async () => {
  w = await startToolWorld();
  const made = await w.fetch("/api/worlds", { method: "POST", body: JSON.stringify({ name: "Far" }) });
  const { id } = (await made.json()) as {
    /** The world's id. */
    id: string;
  };
  const scope = { kind: "world" };
  const saved = await w.fetch(`/api/worlds/${id}/backups`, { method: "POST", body: JSON.stringify({ scope }) });
  far = ((await saved.json()) as {
    /** The new item. */
    row: Row;
  }).row.id;
});
afterAll(() => w?.stop());

/** Makes items. */
async function items(...names: string[]): Promise<WireDocument[]> {
  const docs = names.map((name) => buildItemDoc(w.world, name));
  await w.create(...docs);
  return docs;
}

/** Saves what `scope` names and returns the new item's id. */
async function save(scope: object, name?: string): Promise<string> {
  const { data } = await w.agent.call("backup_create", { scope, name });
  return (data!.row as Row).id;
}

/** Saves these documents and returns the new item's id. */
const saveDocuments = (...docs: WireDocument[]): Promise<string> => save({ kind: "documents", ids: docs.map((d) => d.id) });

/** The rows a list gives. */
async function rows(input: object = {}): Promise<Row[]> {
  return (await w.agent.call("backup_list", input)).data!.rows as Row[];
}

/** Renames a document. */
const rename = async (doc: WireDocument, name: string): Promise<void> =>
  w.change(doc.id, "/name", (await w.read(doc.id))!.name, name);

/** The name a document has now. */
const nameOf = async (id: string): Promise<string | null | undefined> => (await w.read(id))?.name;

/** Checks that a tool refuses the item of the other world. */
async function refusesFar(tool: string, input: object = {}): Promise<void> {
  expect((await w.agent.refuse(tool, { item: far, ...input })).reason).toBe("not_found");
}

describe("tool backup_create", () => {
  it("does: saves one document alone and more as a checkpoint", async () => {
    const [rope, chalk] = await items("Rope", "Chalk");
    const one = await w.agent.call("backup_create", { scope: { kind: "documents", ids: [rope.id] } });
    expect(one.data!.row).toMatchObject({ kind: "backup", document_name: "Rope" });
    const two = await w.agent.call("backup_create", {
      scope: { kind: "documents", ids: [rope.id, chalk.id] },
      name: "Kit",
      tags: ["cellar"],
    });
    expect(two.data!.row).toMatchObject({ kind: "checkpoint", name: "Kit", types: { item: 2 } });
    expect((await rows({ tags: "cellar" })).map((r) => r.name)).toEqual(["Kit"]);
  });

  it("does: the settings of a world", async () => {
    const item = await save({ kind: "settings" });
    const { data } = await w.agent.call("backup_documents", { item });
    const types = (data!.entries as { doc_type: string }[]).map((e) => e.doc_type);
    expect(types).toContain("dice-settings");
    expect(types).not.toContain("item");
    expect(data!.settings).toMatchObject({ modules: [], permissions: { requirements: expect.any(Array) }, port_forwarding: null });
  });

  it("refuses: a document that is not there", async () => {
    const scope = { kind: "documents", ids: ["00000000-0000-4000-8000-00000000dead"] };
    expect((await w.agent.refuse("backup_create", { scope })).reason).toBe("not_found");
  });
});

describe("tool backup_list", () => {
  it("does: the versions of one document from two checkpoints", async () => {
    const [lamp, oil] = await items("Lamp", "Oil");
    const first = await saveDocuments(lamp, oil);
    await rename(lamp, "Lit lamp");
    const second = await saveDocuments(lamp, oil);
    const versions = (await w.agent.call("backup_list", { document: lamp.id })).data!.rows as {
      document_name: string;
      checkpoints: { id: string }[];
    }[];
    const held = versions.map((v) => [v.document_name, v.checkpoints.map((c) => c.id)]);
    expect(held.sort()).toEqual([
      ["Lamp", [first]],
      ["Lit lamp", [second]],
    ]);
  });

  it("refuses: a field it does not know", async () => {
    const refused = await w.agent.refuse("backup_list", { everything: true });
    expect(refused).toMatchObject({ reason: "invalid", detail: expect.stringContaining("everything") });
  });
});

describe("tool backup_types", () => {
  it("does: counts the documents of each type", async () => {
    await items("Stake");
    const { data } = await w.agent.call("backup_types", {});
    const held = (await w.all("item")).length;
    expect(data).toContainEqual({ doc_type: "item", count: held, standalone: true });
  });

  it("refuses: a field it does not know", async () => {
    const refused = await w.agent.refuse("backup_types", { everything: true });
    expect(refused).toMatchObject({ reason: "invalid", detail: expect.stringContaining("everything") });
  });
});

describe("tool backup_documents", () => {
  it("does: lists what a checkpoint holds, in parts", async () => {
    const docs = await items("Pan", "Pot", "Pin");
    const item = await saveDocuments(...docs);
    const first = (await w.agent.call("backup_documents", { item, q: "p", limit: 2 })).data!;
    const rest = (await w.agent.call("backup_documents", { item, q: "p", offset: 2 })).data!;
    const names = [first, rest].flatMap((part) => (part.entries as { name: string }[]).map((e) => e.name));
    expect(names.sort()).toEqual(["Pan", "Pin", "Pot"]);
    expect([first.next_offset, rest.next_offset]).toEqual([2, null]);
  });

  it("refuses: the item of another world", () => refusesFar("backup_documents"));
});

describe("tool backup_document", () => {
  it("does: shows a whisper as it was saved", async () => {
    const audience = { kind: "whisper", recipients: [w.player] };
    const sent = await w.agent.call("send_message", { channel: "general", content: "Meet at dusk.", audience });
    const [op] = sent.commands[0].ops;
    const message = (op as { doc: WireDocument }).doc;
    const item = await saveDocuments(message);
    await w.agent.call("edit_message", { message_id: message.id, content: "Meet at dawn." });
    const { data } = await w.agent.call("backup_document", { item, document: message.id });
    expect(data).toMatchObject({ id: message.id, engine: { source: "Meet at dusk." }, permissions: message.permissions });
  });

  it("refuses: the item of another world", () =>
    refusesFar("backup_document", { document: "00000000-0000-4000-8000-00000000dead" }));
});

describe("tool backup_update", () => {
  it("does: renames an item and tags it", async () => {
    const [bell] = await items("Bell");
    const item = await saveDocuments(bell);
    const { data } = await w.agent.call("backup_update", { item, name: "Bell, whole", tags: ["tower"] });
    expect(data).toMatchObject({ id: item, name: "Bell, whole", tags: ["tower"] });
  });

  it("refuses: the item of another world", () => refusesFar("backup_update", { name: "Mine" }));
});

describe("tool backup_delete", () => {
  it("does: takes an item off the list", async () => {
    const [cup] = await items("Cup");
    const item = await saveDocuments(cup);
    await w.agent.call("backup_delete", { item });
    expect((await rows()).map((r) => r.id)).not.toContain(item);
  });

  it("refuses: the item of another world", () => refusesFar("backup_delete"));
});

describe("tool backup_restore", () => {
  it("does: one scene with its walls out of a world checkpoint, and the rest stays", async () => {
    const scene = buildSceneDoc(w.world);
    const wall = plainDoc(w.world, "wall", { seg: { x1: 0, y1: 0, x2: 100, y2: 0 } }, { parent_id: scene.id });
    const [door] = await items("Door");
    await w.create(scene, wall);
    const item = await save({ kind: "world" });
    await w.agent.call("intent", { ops: [{ op: "delete", doc: await w.read(wall.id) }] });
    await rename(door, "Broken door");
    await w.agent.call("backup_restore", { item, documents: [scene.id] });
    expect((await w.read(wall.id))?.parent_id).toBe(scene.id);
    expect(await nameOf(door.id)).toBe("Broken door");
  });

  it("does: a whole world", async () => {
    const [key] = await items("Key");
    const item = await save({ kind: "world" });
    await rename(key, "Bent key");
    const [junk] = await items("Junk");
    const { data } = await w.agent.call("backup_restore", { item });
    expect(data).toMatchObject({ changed: 1, removed: 1, safety: { row: { kind: "checkpoint" } } });
    expect(await nameOf(key.id)).toBe("Key");
    expect(await w.read(junk.id)).toBeUndefined();
  });

  it("does: the settings of a world", async () => {
    const [dice] = await w.all("dice-settings");
    const mode = (await w.engine<{ mode: string }>(dice.id)).mode;
    const item = await save({ kind: "settings" });
    await w.change(dice.id, "/engine/mode", mode, "success_count");
    const refused = await w.agent.refuse("backup_restore", { item, documents: [dice.id] });
    expect(refused.reason).toBe("invalid");
    const { data } = await w.agent.call("backup_restore", { item });
    expect(data).toMatchObject({ changed: 1, left_out: [], safety: { row: { scope: { kind: "settings" } } } });
    expect((await w.engine<{ mode: string }>(dice.id)).mode).toBe(mode);
  });

  it("refuses: the item of another world", () => refusesFar("backup_restore"));
});
