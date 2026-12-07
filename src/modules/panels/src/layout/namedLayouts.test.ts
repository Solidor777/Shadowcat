import { test, expect } from "vitest";
import { MAX_LAYOUT_NAME_CHARS, MAX_NAMED_LAYOUTS } from "@shadowcat/ui-kit";
import { defaultLayout } from "./tree";
import { encodeLayout } from "./persist";
import { listNamed, removeNamed, saveNamed } from "./namedLayouts";

const LAYOUT = defaultLayout([{ id: "a:panel" }]);

test("saveNamed stores the encoded layout under the name and leaves the input store untouched", () => {
  const store: Record<string, unknown> = {};
  const next = saveNamed(store, "Mock layout", LAYOUT);
  expect(next).toEqual({ "Mock layout": encodeLayout(LAYOUT) });
  expect(store).toEqual({});
});

test("saving an existing name replaces its layout", () => {
  const other = defaultLayout([{ id: "b:panel" }]);
  const first = saveNamed({}, "Mock layout", LAYOUT);
  const second = saveNamed(first, "Mock layout", other);
  expect(Object.keys(second)).toEqual(["Mock layout"]);
  expect(second["Mock layout"]).toEqual(encodeLayout(other));
});

test("saving a new name past the limit refuses and returns the input store", () => {
  let store: Record<string, unknown> = {};
  for (let i = 0; i < MAX_NAMED_LAYOUTS; i++) store = saveNamed(store, `Mock ${i}`, LAYOUT);
  expect(Object.keys(store)).toHaveLength(MAX_NAMED_LAYOUTS);
  expect(saveNamed(store, "One more", LAYOUT)).toBe(store);
});

test("a full store still accepts a replacement of an existing name", () => {
  let store: Record<string, unknown> = {};
  for (let i = 0; i < MAX_NAMED_LAYOUTS; i++) store = saveNamed(store, `Mock ${i}`, LAYOUT);
  expect(saveNamed(store, "Mock 3", defaultLayout([{ id: "b:panel" }]))).not.toBe(store);
});

test("a name that is empty or longer than the limit is refused", () => {
  const store: Record<string, unknown> = {};
  expect(saveNamed(store, "", LAYOUT)).toBe(store);
  expect(saveNamed(store, "x".repeat(MAX_LAYOUT_NAME_CHARS + 1), LAYOUT)).toBe(store);
  expect(Object.keys(saveNamed(store, "x".repeat(MAX_LAYOUT_NAME_CHARS), LAYOUT))).toHaveLength(1);
});

test("removeNamed drops one name and returns the same store when the name is absent", () => {
  const store = saveNamed(saveNamed({}, "A", LAYOUT), "B", LAYOUT);
  expect(Object.keys(removeNamed(store, "A"))).toEqual(["B"]);
  expect(removeNamed(store, "Missing")).toBe(store);
});

test("listNamed returns the names sorted with the shared locale compare", () => {
  let store: Record<string, unknown> = {};
  for (const n of ["beta", "Alpha", "alpha2", "Gamma"]) store = saveNamed(store, n, LAYOUT);
  expect(listNamed(store)).toEqual(["Alpha", "alpha2", "beta", "Gamma"]);
});
