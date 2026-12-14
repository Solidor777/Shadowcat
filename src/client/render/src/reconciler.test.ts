import { test, expect } from "vitest";
import { DocumentStore, AssetResolver } from "@shadowcat/core";
import { MockBackend, SceneReconciler } from "./index";
import type { WireDocument } from "@shadowcat/core";

function sceneDoc(background: string | null): WireDocument {
  return {
    id: "scene-1",
    scope: { kind: "world", world_id: "w1" },
    doc_type: "scene",
    schema_version: 1,
    name: null,
    source: null,
    owner: null,
    permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
    embedded: {},
    parent_id: null,
    engine: {
      grid: { kind: "square", size: 100, distance: null },
      background,
      bounds: null, snapToGrid: null, vision: null, lighting: null,
    },
    system: {},
    created_at: 0,
    updated_at: 0,
  };
}

test("reconcile resolves the scene background UUID to a URL", () => {
  const store = new DocumentStore();
  store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: sceneDoc("asset-uuid") }] });
  const assets = new AssetResolver();
  const backend = new MockBackend();
  new SceneReconciler(store, assets, backend).reconcile();
  expect(backend.background).toEqual({ url: assets.url("asset-uuid") });
});

test("reconcile clears the background when the scene has none", () => {
  const store = new DocumentStore();
  store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: sceneDoc(null) }] });
  const backend = new MockBackend();
  new SceneReconciler(store, new AssetResolver(), backend).reconcile();
  expect(backend.background).toBeNull();
});

test("reconcile with no scene doc clears the background", () => {
  const backend = new MockBackend();
  new SceneReconciler(new DocumentStore(), new AssetResolver(), backend).reconcile();
  expect(backend.background).toBeNull();
});

test("reconcile with no host resolver draws the OLDEST scene's background, whatever the store order", () => {
  const store = new DocumentStore();
  // The store holds the newer scene first, so a `query("scene")[0]` fallback would pick it.
  const newer = { ...sceneDoc("newer-bg"), id: "a-newer", created_at: 200 };
  const older = { ...sceneDoc("older-bg"), id: "z-older", created_at: 100 };
  store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: newer }, { op: "create", doc: older }] });
  const assets = new AssetResolver();
  const backend = new MockBackend();
  new SceneReconciler(store, assets, backend).reconcile();
  expect(backend.background).toEqual({ url: assets.url("older-bg") });
});

function levelScene(id: string, background: string | null): WireDocument {
  const doc = sceneDoc(background);
  return {
    ...doc,
    id,
    engine: {
      ...(doc.engine as Record<string, unknown>),
      levels: [
        { id: "low", name: "Low", bottom: 0, top: 10, background: "low-bg" },
        { id: "high", name: "High", bottom: 10, top: 20, background: null },
      ],
    },
  };
}

test("the viewed level's picture is drawn; a level without one falls back to the scene's picture", () => {
  const store = new DocumentStore();
  store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: levelScene("sA", "scene-bg") }] });
  const assets = new AssetResolver();
  const backend = new MockBackend();
  let level: string | null = "low";
  const reconciler = new SceneReconciler(store, assets, backend, () => "sA", () => level);
  reconciler.reconcile();
  expect(backend.background).toEqual({ url: assets.url("low-bg") });
  level = "high";
  reconciler.reconcile();
  expect(backend.background).toEqual({ url: assets.url("scene-bg") });
});

test("a level picture draws at the scene picture's stored placement", () => {
  const store = new DocumentStore();
  const scene = levelScene("sA", "scene-bg");
  scene.engine = { ...(scene.engine as Record<string, unknown>), backgroundOffset: { x: 5, y: 6 }, backgroundScale: 2 };
  store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: scene }] });
  const assets = new AssetResolver();
  const backend = new MockBackend();
  new SceneReconciler(store, assets, backend, () => "sA", () => "low").reconcile();
  expect(backend.background).toEqual({ url: assets.url("low-bg"), x: 5, y: 6, scale: 2 });
});

test("moving to a level of a scene with no picture at all clears the old picture", () => {
  const store = new DocumentStore();
  const bare = { ...sceneDoc(null), id: "sB" };
  store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: levelScene("sA", null) }, { op: "create", doc: bare }] });
  const assets = new AssetResolver();
  const backend = new MockBackend();
  let viewed = "sA";
  let level: string | null = "low";
  const reconciler = new SceneReconciler(store, assets, backend, () => viewed, () => level);
  reconciler.reconcile();
  expect(backend.background).toEqual({ url: assets.url("low-bg") });
  viewed = "sB";
  level = "none";
  reconciler.reconcile();
  expect(backend.background).toBeNull();
});

test("a viewed-scene change clears the old background before the new one is set; a same-scene change does not", () => {
  const store = new DocumentStore();
  store.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [
      { op: "create", doc: { ...sceneDoc("bg-a"), id: "sA" } },
      { op: "create", doc: { ...sceneDoc("bg-b"), id: "sB" } },
    ],
  });
  const assets = new AssetResolver();
  const calls: Array<{ url: string } | null> = [];
  class RecordingBackend extends MockBackend {
    override setBackground(spec: { url: string } | null): void {
      calls.push(spec);
      super.setBackground(spec);
    }
  }
  let viewed = "sA";
  const reconciler = new SceneReconciler(store, assets, new RecordingBackend(), () => viewed);
  reconciler.reconcile();
  reconciler.reconcile(); // same scene, unchanged: no clear
  expect(calls).toEqual([{ url: assets.url("bg-a") }, { url: assets.url("bg-a") }]);
  calls.length = 0;
  viewed = "sB";
  reconciler.reconcile();
  // The old art is cleared first, so a slow load of the new texture never shows it under the new scene.
  expect(calls).toEqual([null, { url: assets.url("bg-b") }]);
  calls.length = 0;
  store.applyCommand({ seq: 2, world_id: "w1", author: "a", ts: 1, ops: [{ op: "update", doc_id: "sB", changes: [{ path: "/engine/background", old: "bg-b", new: "bg-c" }] }] });
  reconciler.reconcile();
  expect(calls).toEqual([{ url: assets.url("bg-c") }]);
});
