// @vitest-environment node
import { expect, it } from "vitest";
import { buildItemDoc } from "./scene-docs";
import { labelOf } from "./undo-label";

const rope = buildItemDoc("w1", "Rope", {}, "rope");
const docs = { get: (id: string) => (id === "rope" ? rope : undefined) };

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
