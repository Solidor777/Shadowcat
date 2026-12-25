// @vitest-environment node
import { expect, it } from "vitest";
import type { ActorEngine } from "@shadowcat/types";
import { buildActorDoc, buildItemDoc, buildTokenDoc } from "./scene-docs";
import { labelOf } from "./undo-label";
import type { WireDocument } from "./wire";

const rope = buildItemDoc("w1", "Rope", {}, "rope");
const actor = buildActorDoc(
  "w1",
  "Goblin",
  { displayName: "Hooded Figure", visual: { kind: "image", asset: "a" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [] } as unknown as ActorEngine,
  "actor1",
);
const token = buildTokenDoc("w1", "s1", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: "actor1", overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false }, "tok1");
const reading = (...held: WireDocument[]) => ({
  get: (id: string) => held.find((d) => d.id === id),
  query: (type: string) => held.filter((d) => d.doc_type === type),
});
const docs = reading(rope);

it("one changed document has its name", () => {
  expect(labelOf([{ op: "update", doc_id: "rope", changes: [] }], docs)).toEqual({
    verb: "changed",
    docType: "item",
    name: "Rope",
    count: 1,
  });
});

it("fifty created documents have their count", () => {
  const ops = Array.from({ length: 50 }, (_, i) => ({ op: "create" as const, doc: buildItemDoc("w1", `Torch ${i}`) }));
  expect(labelOf(ops, docs)).toEqual({ verb: "added", docType: "item", name: null, count: 50 });
});

it("a deletion has the name from before", () => {
  expect(labelOf([{ op: "delete", doc: rope }], docs)).toMatchObject({ verb: "deleted", name: "Rope" });
});

it("a token has its actor's name, the public one for a person who may not read the real one", () => {
  const moved = [{ op: "update" as const, doc_id: "tok1", changes: [{ path: "/engine/x", old: 0, new: 5 }] }];
  expect(labelOf(moved, reading(token, actor))).toMatchObject({ verb: "moved", name: "Goblin" });
  expect(labelOf(moved, reading(token, { ...actor, name: null })).name).toBe("Hooded Figure");
});

it("a change of a token that is more than its place reads changed", () => {
  const changes = [{ path: "/engine/x", old: 0, new: 5 }, { path: "/engine/rotation", old: 0, new: 90 }];
  expect(labelOf([{ op: "update", doc_id: "tok1", changes }], reading(token, actor)).verb).toBe("changed");
});
