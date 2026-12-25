// The document commands at the agent door: changes, templates and the search.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUuid } from "../../uuid";
import { buildActorDoc, buildItemDoc, buildSceneDoc, buildTokenFromActor, type ActorEngine } from "../../scene-docs";
import type { WireDocument } from "../../wire";
import { startToolWorld, type ToolWorld } from "./support";

let w: ToolWorld;
beforeAll(async () => {
  w = await startToolWorld();
});
afterAll(() => w?.stop());

/** An item with a weight. */
const item = (name: string, weight = 1): WireDocument => buildItemDoc(w.world, name, { weight });

/** Makes a template and a document made from it; both weigh 1. */
async function pair(): Promise<{
  /** The template. */
  template: WireDocument;
  /** The document made from it. */
  copy: WireDocument;
}> {
  const template = item("Lantern");
  const copy = item("Lantern");
  copy.source = { id: template.id, pack: null, version: 1 };
  await w.create(template, copy);
  return { template, copy };
}

/** The weight of an item as it is now. */
const weight = async (id: string): Promise<unknown> => ((await w.read(id))!.system as Record<string, unknown>).weight;

describe("tool intent", () => {
  it("does: creates, changes and deletes documents", async () => {
    const doc = item("Rope");
    await w.agent.call("intent", { ops: [{ op: "create", doc }] });
    const changes = [{ path: "/system/weight", old: 1, new: 5 }];
    await w.agent.call("intent", { ops: [{ op: "update", doc_id: doc.id, changes }] });
    expect(await weight(doc.id)).toBe(5);
    await w.agent.call("intent", { ops: [{ op: "delete", doc: (await w.read(doc.id))! }] });
    expect(await w.read(doc.id)).toBeUndefined();
  });

  it("does: a dry run of deleting an actor names its linked tokens", async () => {
    const engine: ActorEngine = { displayName: "Unknown", visual: { kind: "image", asset: randomUuid() }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: true, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null };
    const actor = buildActorDoc(w.world, "Goblin", engine);
    const scene = buildSceneDoc(w.world);
    const token = buildTokenFromActor(w.world, scene.id, actor, "link", { x: 0, y: 0 }, null);
    await w.create(actor, scene, token);
    const answer = await w.agent.call("intent", { ops: [{ op: "delete", doc: (await w.read(actor.id))! }], dry_run: true });
    expect(JSON.stringify(answer)).toContain(token.id);
    expect(await w.read(token.id)).toBeDefined();
  });

  it("does: 50 documents in one intent", async () => {
    const docs = Array.from({ length: 50 }, (_, i) => item(`Torch ${i}`));
    const made = await w.agent.call("intent", { ops: docs.map((doc) => ({ op: "create", doc })) });
    expect(made.commands).toHaveLength(1);
    expect(await weight(docs[49].id)).toBe(1);
  });

  it("refuses: a change of a value that is not there any more", async () => {
    const doc = item("Rope", 2);
    await w.create(doc);
    const changes = [{ path: "/system/weight", old: 1, new: 5 }];
    const refused = await w.agent.refuse("intent", { ops: [{ op: "update", doc_id: doc.id, changes }] });
    expect(refused.reason).toBe("conflict");
    expect(await weight(doc.id)).toBe(2);
  });
});

describe("tool merge_pull", () => {
  it("does: brings the template's change into the copy", async () => {
    const { template, copy } = await pair();
    await w.change(template.id, "/system/weight", 1, 3);
    await w.agent.call("merge_pull", { child_id: copy.id });
    expect(await weight(copy.id)).toBe(3);
  });

  it("refuses: a document that was not made from a template", async () => {
    const doc = item("Rope");
    await w.create(doc);
    const refused = await w.agent.refuse("merge_pull", { child_id: doc.id });
    expect(refused.reason).toBe("invalid");
  });
});

describe("tool merge_push", () => {
  it("does: brings the template's change into every copy", async () => {
    const { template, copy } = await pair();
    const second = item("Lantern");
    second.source = copy.source;
    await w.create(second);
    await w.change(template.id, "/system/weight", 1, 4);
    await w.agent.call("merge_push", { template_id: template.id });
    expect([await weight(copy.id), await weight(second.id)]).toEqual([4, 4]);
  });

  it("refuses: a template that does not exist", async () => {
    const refused = await w.agent.refuse("merge_push", { template_id: randomUuid() });
    expect(refused.reason).toBe("not_found");
  });
});

describe("tool merge_revert", () => {
  it("does: puts the copy back to its template", async () => {
    const { copy } = await pair();
    await w.change(copy.id, "/system/weight", 1, 9);
    await w.agent.call("merge_revert", { child_id: copy.id });
    expect(await weight(copy.id)).toBe(1);
  });

  it("refuses: a document that was not made from a template", async () => {
    const doc = item("Rope");
    await w.create(doc);
    const refused = await w.agent.refuse("merge_revert", { child_id: doc.id });
    expect(refused.reason).toBe("invalid");
  });
});

describe("tool search", () => {
  it("does: finds a document by its name", async () => {
    const doc = item("Astrolabe");
    await w.create(doc);
    const found = await w.agent.call("search", { query: "astrolabe", limit: 5 });
    expect(found.reply!.type).toBe("search_result");
    expect(JSON.stringify(found.reply)).toContain(doc.id);
  });

  it("refuses: a question without a limit", async () => {
    const refused = await w.agent.refuse("search", { query: "astrolabe" });
    expect(refused.reason).toBe("invalid");
  });
});
