import { test, expect, describe, it, vi } from "vitest";
import { DocumentStore, AssetResolver, buildActorDoc, buildTokenFromActor, buildSceneDoc, buildTokenDoc, EMPTY_FOOTPRINTS } from "@shadowcat/core";
import { MockBackend, TokenView } from "./index";
import type { WireDocument, WireOperation, FootprintLookup, TokenVisual, TokenEngine, ActorEngine } from "@shadowcat/core";
import type { TokenNodeSpec } from "./types";
import { buildFactionRegistryDoc, buildConditionRegistryDoc } from "@shadowcat/core/test";

function tokenDoc(id: string, x: number, y: number, asset: string): WireDocument {
  return {
    id, scope: { kind: "world", world_id: "w1" }, doc_type: "token", schema_version: 1,
    name: null, source: null, owner: null,
    permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
    embedded: {}, parent_id: null,
    engine: { x, y, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset }, actor_id: null, overrides: null, face: null },
    system: {},
    created_at: 0, updated_at: 0,
  };
}
const cmd = (seq: number, ops: WireOperation[]) => ({ seq, world_id: "w1", author: "a", ts: 0, ops });

test("a dragging token snaps to its new position; a non-dragging one tweens", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const view = new TokenView(store, new AssetResolver(), backend);
  store.applyCommand(cmd(1, [{ op: "create", doc: tokenDoc("t1", 0, 0, "img1") }]));
  view.reconcile();
  // Mark dragging: the local dragger must follow the pointer with no tween lag.
  view.setDragging("t1");
  store.applyCommand(cmd(2, [{ op: "update", doc_id: "t1", changes: [{ path: "/engine/x", old: 0, new: 100 }] }]));
  view.reconcile();
  expect(backend.tokens.get("t1")!.x).toBe(100); // snapped immediately
  // Clear dragging: a subsequent move tweens (current lags behind target).
  view.setDragging(null);
  store.applyCommand(cmd(3, [{ op: "update", doc_id: "t1", changes: [{ path: "/engine/x", old: 100, new: 200 }] }]));
  view.reconcile();
  expect(backend.tokens.get("t1")!.x).toBeLessThan(200);
});

test("reconcile creates a token node at its center transform with the resolved url", () => {
  const store = new DocumentStore();
  const assets = new AssetResolver();
  const backend = new MockBackend();
  store.applyCommand(cmd(1, [{ op: "create", doc: tokenDoc("t1", 100, 50, "img1") }]));
  new TokenView(store, assets, backend).reconcile();
  expect(backend.tokens.get("t1")).toEqual({
    x: 100, y: 50, w: 100, h: 100, rotation: 0,
    visual: { kind: "image", url: assets.url("img1") },
    fallbackVisual: { kind: "generated", crop: "circle", background: { color: 0x6b6b6b }, border: { color: 0x2b2b2b, width: 0.06 }, defaultArt: { key: "sc-default-token", color: 0x2b2b2b } },
    borderColor: null, badges: [], shape: "square", perceived: false,
  });
});

test("a token with a picture carries the silhouette a token with no picture draws as its fallback", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const bare = tokenDoc("bare", 0, 0, "img");
  delete (bare.engine as Record<string, unknown>).visual;
  store.applyCommand(cmd(1, [{ op: "create", doc: tokenDoc("pic", 0, 0, "img1") }, { op: "create", doc: bare }]));
  new TokenView(store, new AssetResolver(), backend).reconcile();
  expect(backend.tokens.get("pic")!.fallbackVisual).toEqual(backend.tokens.get("bare")!.visual);
  expect(backend.tokens.get("bare")!.fallbackVisual).toBeUndefined();
});

test("a moved token tweens via tick toward the new position", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const view = new TokenView(store, new AssetResolver(), backend);
  store.applyCommand(cmd(1, [{ op: "create", doc: tokenDoc("t1", 0, 0, "img1") }]));
  view.reconcile();
  store.applyCommand(cmd(2, [{ op: "update", doc_id: "t1", changes: [{ path: "/engine/x", old: 0, new: 100 }] }]));
  view.reconcile(); // sets the new target; current still ~0 (existing token, not snapped)
  expect(backend.tokens.get("t1")!.x).toBeLessThan(100);
  view.tick(10_000); // settle
  expect(backend.tokens.get("t1")!.x).toBe(100);
});

test("transformOf returns the live tweened transform, distinct from specOf's target mid-tween", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const view = new TokenView(store, new AssetResolver(), backend);
  expect(view.transformOf("t1")).toBeUndefined(); // untracked id
  store.applyCommand(cmd(1, [{ op: "create", doc: tokenDoc("t1", 0, 0, "img1") }]));
  view.reconcile();
  store.applyCommand(cmd(2, [{ op: "update", doc_id: "t1", changes: [{ path: "/engine/x", old: 0, new: 100 }] }]));
  view.reconcile(); // retargets the tween; the doc-projected spec is already at 100
  expect(view.specOf("t1")!.x).toBe(100);
  view.tick(16); // partway through the tween
  const live = view.transformOf("t1");
  expect(live).toBeDefined();
  expect(live!.x).toBeGreaterThan(0);
  expect(live!.x).toBeLessThan(100);
  view.tick(10_000); // settle: live transform converges on the doc-projected target
  expect(view.transformOf("t1")!.x).toBe(100);
});

test("renders a linked token using the actor's visual", () => {
  const store = new DocumentStore();
  const assets = new AssetResolver();
  const backend = new MockBackend();
  const actor = buildActorDoc(
    "w1",
    "G",
    { displayName: "G", visual: { kind: "image", asset: "actorimg" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
    "act1",
  );
  const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 10, y: 20 }, { w: 100, h: 100 }, "tok1");
  store.applyCommand(cmd(1, [{ op: "create", doc: actor }, { op: "create", doc: token }]));
  new TokenView(store, assets, backend).reconcile();
  expect(backend.tokens.get("tok1")!.visual).toEqual({ kind: "image", url: assets.url("actorimg") });
});

test("a deleted token doc removes its node", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const view = new TokenView(store, new AssetResolver(), backend);
  store.applyCommand(cmd(1, [{ op: "create", doc: tokenDoc("t1", 0, 0, "img1") }]));
  view.reconcile();
  store.applyCommand(cmd(2, [{ op: "delete", doc: tokenDoc("t1", 0, 0, "img1") }]));
  view.reconcile();
  expect(backend.tokens.has("t1")).toBe(false);
});

test("resolves the faction border color from the registry", () => {
  const store = new DocumentStore();
  const assets = new AssetResolver();
  const backend = new MockBackend();
  const registry = buildFactionRegistryDoc("w1", { f1: { name: "F1", color: "#ff0000", stance: "hostile", movement: [] } }, "reg1");
  const actor = buildActorDoc(
    "w1",
    "G",
    { displayName: "G", visual: { kind: "image", asset: "actorimg" }, size: { w: 1, h: 1 }, shape: "square", faction: "f1", conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
    "act1",
  );
  const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
  store.applyCommand(cmd(1, [{ op: "create", doc: registry }, { op: "create", doc: actor }, { op: "create", doc: token }]));
  new TokenView(store, assets, backend).reconcile();
  expect(backend.tokens.get("tok1")!.borderColor).toBe(0xff0000);
});

test("a token with no faction has a null border", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const actor = buildActorDoc(
    "w1",
    "G",
    { displayName: "G", visual: { kind: "image", asset: "actorimg" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
    "act2",
  );
  const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok2");
  store.applyCommand(cmd(1, [{ op: "create", doc: actor }, { op: "create", doc: token }]));
  new TokenView(store, new AssetResolver(), backend).reconcile();
  expect(backend.tokens.get("tok2")!.borderColor).toBeNull();
});

test("resolves condition icon glyphs into token badges via the registry", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const registry = buildConditionRegistryDoc("w1", { dead: { name: "Dead", icon: "💀", overlay: false }, prone: { name: "Prone", icon: "🛌", overlay: false } }, "creg1");
  const actor = buildActorDoc(
    "w1",
    "G",
    { displayName: "G", visual: { kind: "image", asset: "actorimg" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: ["dead", "prone"], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
    "act1",
  );
  const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
  store.applyCommand(cmd(1, [{ op: "create", doc: registry }, { op: "create", doc: actor }, { op: "create", doc: token }]));
  new TokenView(store, new AssetResolver(), backend).reconcile();
  expect(backend.tokens.get("tok1")!.badges).toEqual(["💀", "🛌"]);
});

test("a token whose actor has no conditions has empty badges", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const actor = buildActorDoc(
    "w1",
    "G",
    { displayName: "G", visual: { kind: "image", asset: "actorimg" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
    "act2",
  );
  const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok2");
  store.applyCommand(cmd(1, [{ op: "create", doc: actor }, { op: "create", doc: token }]));
  new TokenView(store, new AssetResolver(), backend).reconcile();
  expect(backend.tokens.get("tok2")!.badges).toEqual([]);
});

/** A raw token doc at ground with the given stored elevation (raw = what the wire carries). */
function elevatedToken(id: string, elevation: number | null): WireDocument {
  const doc = tokenDoc(id, 0, 0, "img1");
  (doc.engine as { elevation?: number | null }).elevation = elevation;
  return doc;
}

test("a token off the ground plane gains an elevation chip after its condition glyphs", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  store.applyCommand(cmd(1, [
    { op: "create", doc: elevatedToken("t-up", 10) },
    { op: "create", doc: elevatedToken("t-down", -2.5) },
    { op: "create", doc: elevatedToken("t-noisy", 0.30000000000000004) },
  ]));
  new TokenView(store, new AssetResolver(), backend).reconcile();
  expect(backend.tokens.get("t-up")!.badges).toEqual(["↑10"]);
  expect(backend.tokens.get("t-down")!.badges).toEqual(["↓2.5"]);
  // Float noise prints clean (two-decimal display rounding), not the raw f64.
  expect(backend.tokens.get("t-noisy")!.badges).toEqual(["↑0.3"]);
});

test("grounded (0 / absent / non-finite stored) tokens get no elevation chip", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  store.applyCommand(cmd(1, [
    { op: "create", doc: elevatedToken("t-zero", 0) },
    { op: "create", doc: elevatedToken("t-absent", null) },
    { op: "create", doc: elevatedToken("t-nan", NaN) },
  ]));
  new TokenView(store, new AssetResolver(), backend).reconcile();
  expect(backend.tokens.get("t-zero")!.badges).toEqual([]);
  expect(backend.tokens.get("t-absent")!.badges).toEqual([]);
  expect(backend.tokens.get("t-nan")!.badges).toEqual([]);
});

test("reconciles a token to the server's resolved extent, with the shape still read from the actor", () => {
  // The store carries a 2x2 actor on a 100-unit square grid — the inputs a size formula would
  // multiply into 200x200 — while the wire states 173.2x200 (a hex extent). The pushed spec
  // reports the wire's numbers, so a formula reintroduced on this side fails here.
  const store = new DocumentStore();
  const assets = new AssetResolver();
  const backend = new MockBackend();
  const scene = buildSceneDoc("w1", { grid: { kind: "square", size: 100, distance: null } }, "scene1");
  const actor = buildActorDoc(
    "w1",
    "Ogre",
    { displayName: "Ogre", visual: { kind: "image", asset: "a1" }, size: { w: 2, h: 2 }, shape: "circle", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
    "act1",
  );
  const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
  store.applyCommand(cmd(1, [{ op: "create", doc: scene }, { op: "create", doc: actor }, { op: "create", doc: token }]));
  const footprints: FootprintLookup = { token: (id) => (id === "tok1" ? { w: 173.2, h: 200 } : null), unit: () => null, level: () => null };
  new TokenView(store, assets, backend, () => null, () => null, () => footprints).reconcile();
  const spec = backend.tokens.get("tok1")!;
  expect(spec.w).toBe(173.2);
  expect(spec.h).toBe(200);
  expect(spec.shape).toBe("circle");
});

test("a token the server has stated no extent for keeps its document's own authored extent", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const scene = buildSceneDoc("w1", { grid: { kind: "square", size: 100, distance: null } }, "scene1");
  const actor = buildActorDoc(
    "w1",
    "Ogre",
    { displayName: "Ogre", visual: { kind: "image", asset: "a1" }, size: { w: 2, h: 2 }, shape: "circle", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
    "act1",
  );
  const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
  store.applyCommand(cmd(1, [{ op: "create", doc: scene }, { op: "create", doc: actor }, { op: "create", doc: token }]));
  new TokenView(store, new AssetResolver(), backend).reconcile();
  const spec = backend.tokens.get("tok1")!;
  expect(spec.w).toBe(100);
  expect(spec.h).toBe(100);
});

test("raw token keeps its own size + defaults to square", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const token = buildTokenDoc("w1", "scene1", { x: 0, y: 0, w: 80, h: 80, rotation: 0, visual: { kind: "image", asset: "a1" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false }, "tok1");
  store.applyCommand(cmd(1, [{ op: "create", doc: token }]));
  new TokenView(store, new AssetResolver(), backend).reconcile();
  const spec = backend.tokens.get("tok1")!;
  expect(spec.w).toBe(80);
  expect(spec.h).toBe(80);
  expect(spec.shape).toBe("square");
});

test("renders an animated frame-list visual with resolved frame URLs", () => {
  const store = new DocumentStore();
  const assets = new AssetResolver();
  const backend = new MockBackend();
  const actor = buildActorDoc(
    "w1",
    "Wisp",
    { displayName: "Wisp", visual: { kind: "animated", source: { type: "frames", frames: ["f1", "f2"] }, fps: 6, loop: true }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
    "act1",
  );
  const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
  store.applyCommand(cmd(1, [{ op: "create", doc: actor }, { op: "create", doc: token }]));
  new TokenView(store, assets, backend).reconcile();
  expect(backend.tokens.get("tok1")!.visual).toEqual({
    kind: "animated",
    source: { type: "frames", urls: [assets.url("f1"), assets.url("f2")] },
    fps: 6,
    loop: true,
  });
});

test("renders an animated grid-sheet visual with a resolved sheet URL", () => {
  const store = new DocumentStore();
  const assets = new AssetResolver();
  const backend = new MockBackend();
  const actor = buildActorDoc(
    "w1",
    "Torch",
    { displayName: "Torch", visual: { kind: "animated", source: { type: "sheet", asset: "sheet1", rows: 2, cols: 4, count: 7 }, fps: 12, loop: false }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
    "act1",
  );
  const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
  store.applyCommand(cmd(1, [{ op: "create", doc: actor }, { op: "create", doc: token }]));
  new TokenView(store, assets, backend).reconcile();
  expect(backend.tokens.get("tok1")!.visual).toEqual({
    kind: "animated",
    source: { type: "sheet", url: assets.url("sheet1"), rows: 2, cols: 4, count: 7 },
    fps: 12,
    loop: false,
  });
});

test("renders an animated grid-sheet visual with a null count coalesced to undefined", () => {
  const store = new DocumentStore();
  const assets = new AssetResolver();
  const backend = new MockBackend();
  const actor = buildActorDoc(
    "w1",
    "Torch",
    { displayName: "Torch", visual: { kind: "animated", source: { type: "sheet", asset: "sheet1", rows: 2, cols: 4, count: null }, fps: 12, loop: false }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
    "act1",
  );
  const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
  store.applyCommand(cmd(1, [{ op: "create", doc: actor }, { op: "create", doc: token }]));
  new TokenView(store, assets, backend).reconcile();
  expect(backend.tokens.get("tok1")!.visual).toEqual({
    kind: "animated",
    source: { type: "sheet", url: assets.url("sheet1"), rows: 2, cols: 4, count: undefined },
    fps: 12,
    loop: false,
  });
});

test("renders a generated visual with resolved art URL and parsed frame colors", () => {
  const store = new DocumentStore();
  const assets = new AssetResolver();
  const backend = new MockBackend();
  const actor = buildActorDoc(
    "w1",
    "Framed",
    { displayName: "Framed", visual: { kind: "generated", art: { kind: "image", asset: "portrait" }, crop: "circle", border: { color: "#ff8800", width: 0.06 }, background: { color: "#102030" } }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
    "act1",
  );
  const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
  store.applyCommand(cmd(1, [{ op: "create", doc: actor }, { op: "create", doc: token }]));
  new TokenView(store, assets, backend).reconcile();
  expect(backend.tokens.get("tok1")!.visual).toEqual({
    kind: "generated",
    art: { kind: "image", url: assets.url("portrait") },
    crop: "circle",
    border: { color: 0xff8800, width: 0.06 },
    background: { color: 0x102030 },
  });
});

test("renders a generated visual with animated art and no authored frame fields", () => {
  const store = new DocumentStore();
  const assets = new AssetResolver();
  const backend = new MockBackend();
  const actor = buildActorDoc(
    "w1",
    "Framed Wisp",
    { displayName: "Framed Wisp", visual: { kind: "generated", art: { kind: "animated", source: { type: "frames", frames: ["f1", "f2"] }, fps: 6, loop: true }, crop: "square", border: null, background: null }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
    "act1",
  );
  const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
  store.applyCommand(cmd(1, [{ op: "create", doc: actor }, { op: "create", doc: token }]));
  new TokenView(store, assets, backend).reconcile();
  expect(backend.tokens.get("tok1")!.visual).toEqual({
    kind: "generated",
    art: { kind: "animated", source: { type: "frames", urls: [assets.url("f1"), assets.url("f2")] }, fps: 6, loop: true },
    crop: "square",
    border: undefined,
    background: undefined,
  });
});

/** Reconcile one linked token whose actor carries `visual`, and return the node the backend received. */
function specFor(visual: TokenVisual): { spec: TokenNodeSpec | undefined; assets: AssetResolver } {
  const store = new DocumentStore();
  const assets = new AssetResolver();
  const backend = new MockBackend();
  const actor = buildActorDoc(
    "w1",
    "Framed",
    { displayName: "Framed", visual, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
    "act1",
  );
  const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
  store.applyCommand(cmd(1, [{ op: "create", doc: actor }, { op: "create", doc: token }]));
  new TokenView(store, assets, backend).reconcile();
  return { spec: backend.tokens.get("tok1"), assets };
}

test("resolves a transform's anchor, scale and packed tint on an image visual", () => {
  const { spec, assets } = specFor({ kind: "image", asset: "p1", transform: { anchor: { x: 0.25, y: 0.75 }, scale: 1.5, tint: "#ff8800" } });
  expect(spec!.visual).toEqual({
    kind: "image",
    url: assets.url("p1"),
    transform: { anchorX: 0.25, anchorY: 0.75, scale: 1.5, tint: 0xff8800 },
  });
});

test("resolves a transform's facing onto the resolved art transform and omits it when unset", () => {
  const { spec } = specFor({ kind: "image", asset: "p1", transform: { anchor: { x: 0.5, y: 0.5 }, scale: 1, facing: 270 } });
  expect((spec!.visual as { transform: { facing?: number } }).transform.facing).toBe(270);
  const unset = specFor({ kind: "image", asset: "p1", transform: { anchor: { x: 0.5, y: 0.5 }, scale: 1 } });
  expect("facing" in (unset.spec!.visual as { transform: object }).transform).toBe(false);
});

test("resolves a transform with no tint on an animated visual, leaving tint absent", () => {
  const { spec, assets } = specFor({ kind: "animated", source: { type: "frames", frames: ["f1"] }, fps: 4, loop: true, transform: { anchor: { x: 0.5, y: 0.5 }, scale: 2 } });
  expect(spec!.visual).toEqual({
    kind: "animated",
    source: { type: "frames", urls: [assets.url("f1")] },
    fps: 4,
    loop: true,
    transform: { anchorX: 0.5, anchorY: 0.5, scale: 2 },
  });
  expect("tint" in (spec!.visual as { transform: object }).transform).toBe(false);
});

test("a visual with no transform resolves with no transform key", () => {
  const { spec } = specFor({ kind: "image", asset: "p1" });
  expect("transform" in spec!.visual).toBe(false);
});

test("a generated visual's own frame ignores a transform, which only its nested art carries", () => {
  const { spec, assets } = specFor({
    kind: "generated",
    art: { kind: "image", asset: "p1", transform: { anchor: { x: 0.5, y: 0.5 }, scale: 1.2, tint: "#102030" } },
    crop: "circle",
    border: { color: "#ff8800", width: 0.06 },
    background: null,
  });
  expect(spec!.visual).toEqual({
    kind: "generated",
    art: { kind: "image", url: assets.url("p1"), transform: { anchorX: 0.5, anchorY: 0.5, scale: 1.2, tint: 0x102030 } },
    crop: "circle",
    border: { color: 0xff8800, width: 0.06 },
    background: undefined,
  });
  expect("transform" in spec!.visual).toBe(false);
});

test("a token whose visual carries a malformed transform is skipped, not drawn", () => {
  const bad = { kind: "image", asset: "p1", transform: { anchor: { x: 0.5, y: 0.5 }, scale: 0 } } as TokenVisual;
  const { spec } = specFor(bad);
  expect(spec).toBeUndefined();
});

test("renders a generated face selected from a faces visual", () => {
  const store = new DocumentStore();
  const assets = new AssetResolver();
  const backend = new MockBackend();
  const actor = buildActorDoc(
    "w1",
    "Many",
    { displayName: "Many", visual: { kind: "faces", faces: { normal: { kind: "image", asset: "n1" }, framed: { kind: "generated", art: { kind: "image", asset: "p1" }, crop: "circle", border: null, background: null } }, default: "framed", faceMap: null }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
    "act1",
  );
  const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
  store.applyCommand(cmd(1, [{ op: "create", doc: actor }, { op: "create", doc: token }]));
  new TokenView(store, assets, backend).reconcile();
  expect(backend.tokens.get("tok1")!.visual).toEqual({
    kind: "generated",
    art: { kind: "image", url: assets.url("p1") },
    crop: "circle",
    border: undefined,
    background: undefined,
  });
});

test("a generated visual with nested generated art is skipped, not crashed", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const nested: TokenVisual = { kind: "generated", art: { kind: "generated", art: { kind: "image", asset: "p1" }, crop: "circle", border: null, background: null }, crop: "circle", border: null, background: null };
  const actor = buildActorDoc(
    "w1",
    "Nested",
    { displayName: "Nested", visual: nested, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
    "act1",
  );
  const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
  store.applyCommand(cmd(1, [{ op: "create", doc: actor }, { op: "create", doc: token }]));
  expect(() => new TokenView(store, new AssetResolver(), backend).reconcile()).not.toThrow();
  expect(backend.tokens.has("tok1")).toBe(false);
});

test("a token whose visual fails to resolve (empty faces) is skipped, not crashed", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const actor = buildActorDoc(
    "w1",
    "Broken",
    { displayName: "Broken", visual: { kind: "faces", faces: {}, default: "x", faceMap: null }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
    "act1",
  );
  const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
  store.applyCommand(cmd(1, [{ op: "create", doc: actor }, { op: "create", doc: token }]));
  expect(() => new TokenView(store, new AssetResolver(), backend).reconcile()).not.toThrow();
  expect(backend.tokens.has("tok1")).toBe(false);
});

describe("a token whose identity the server withheld", () => {
  const SILHOUETTE = { kind: "generated", crop: "circle", background: { color: 0x6b6b6b }, border: { color: 0x2b2b2b, width: 0.06 }, defaultArt: { key: "sc-default-token", color: 0x2b2b2b } };
  const registry = buildFactionRegistryDoc("w1", { f1: { name: "F1", color: "#ff0000", stance: "hostile", movement: [] } }, "reg1");
  const actor = buildActorDoc(
    "w1",
    "Cultist",
    { displayName: "Cultist", visual: { kind: "image", asset: "actorimg" }, size: { w: 1, h: 1 }, shape: "square", faction: "f1", conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
    "act1",
  );

  it("a linked token with no actor link or visual draws the generic silhouette and no faction border", () => {
    const store = new DocumentStore();
    const backend = new MockBackend();
    const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 10, y: 20 }, { w: 100, h: 100 }, "tok1");
    // The wire shape a non-owner receives: the link and the visual keys are gone.
    const engine = token.engine as Partial<TokenEngine>;
    delete engine.actor_id;
    delete engine.visual;
    store.applyCommand(cmd(1, [{ op: "create", doc: registry }, { op: "create", doc: actor }, { op: "create", doc: token }]));
    new TokenView(store, new AssetResolver(), backend).reconcile();
    const spec = backend.tokens.get("tok1")!;
    expect(spec.visual).toEqual(SILHOUETTE);
    expect(spec.borderColor).toBeNull();
  });

  it("an instanced token whose copy lost its visual and faction draws the silhouette with no border", () => {
    const store = new DocumentStore();
    const backend = new MockBackend();
    const token = buildTokenFromActor("w1", "scene1", actor, "instance", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
    const copyEngine = token.embedded!.actor![0].engine as Partial<ActorEngine>;
    delete copyEngine.visual;
    delete copyEngine.faction;
    delete copyEngine.displayName;
    store.applyCommand(cmd(1, [{ op: "create", doc: registry }, { op: "create", doc: token }]));
    new TokenView(store, new AssetResolver(), backend).reconcile();
    const spec = backend.tokens.get("tok1")!;
    expect(spec.visual).toEqual(SILHOUETTE);
    expect(spec.borderColor).toBeNull();
  });

  it("the same token for its owner (link and visual intact) still draws its real art and border", () => {
    const store = new DocumentStore();
    const assets = new AssetResolver();
    const backend = new MockBackend();
    const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
    store.applyCommand(cmd(1, [{ op: "create", doc: registry }, { op: "create", doc: actor }, { op: "create", doc: token }]));
    new TokenView(store, assets, backend).reconcile();
    const spec = backend.tokens.get("tok1")!;
    expect(spec.visual).toEqual({ kind: "image", url: assets.url("actorimg") });
    expect(spec.borderColor).toBe(0xff0000);
  });
});

test("tick() forwards dtMs to the backend's tickTokenAnimations", () => {
  const store = makeStoreWithToken("tok1", { x: 0, y: 0 });
  const backend = new MockBackend();
  const spy = vi.spyOn(backend, "tickTokenAnimations");
  const view = new TokenView(store, new AssetResolver(), backend);
  view.reconcile();
  view.tick(16);
  expect(spy).toHaveBeenCalledWith(16);
});

// ---- aura emission resolution ----

/** Build a linked actor+token pair in a fresh store; the actor carries the given aura (or none). */
function storeWithAuraToken(aura: { color: string; opacity: number; radius: number; enabled: boolean } | null, override?: { color: string; opacity: number; radius: number; enabled: boolean } | null): { store: DocumentStore; backend: MockBackend } {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const actor = buildActorDoc(
    "w1",
    "G",
    { displayName: "G", visual: { kind: "image", asset: "actorimg" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura, sound: null, vfx: null },
    "act1",
  );
  const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
  if (override !== undefined) {
    (token.engine as { overrides?: unknown }).overrides = { name: null, visual: null, size: null, shape: null, vision: null, aura: override, sound: null, vfx: null, disposition: null };
  }
  store.applyCommand(cmd(1, [{ op: "create", doc: actor }, { op: "create", doc: token }]));
  return { store, backend };
}

test("an enabled aura resolves to a spec disc: color packed, radius converted via the view's cell-size source, opacity clamped", () => {
  const { store, backend } = storeWithAuraToken({ color: "#ffcc66", opacity: 1.5, radius: 2, enabled: true });
  const view = new TokenView(store, new AssetResolver(), backend);
  view.setWorldUnitsPerCell(70);
  view.reconcile();
  expect(backend.tokens.get("tok1")!.aura).toEqual({ color: 0xffcc66, opacity: 1, radius: 140 });
});

test("a disabled or zero-radius aura, and a raw token, render no disc", () => {
  for (const aura of [
    { color: "#ffcc66", opacity: 0.4, radius: 2, enabled: false },
    { color: "#ffcc66", opacity: 0.4, radius: 0, enabled: true },
    null,
  ]) {
    const { store, backend } = storeWithAuraToken(aura);
    new TokenView(store, new AssetResolver(), backend).reconcile();
    expect(backend.tokens.get("tok1")!.aura).toBeUndefined();
  }
  const rawStore = new DocumentStore();
  const rawBackend = new MockBackend();
  rawStore.applyCommand(cmd(1, [{ op: "create", doc: tokenDoc("t1", 0, 0, "img1") }]));
  new TokenView(rawStore, new AssetResolver(), rawBackend).reconcile();
  expect(rawBackend.tokens.get("t1")!.aura).toBeUndefined();
});

test("a per-token aura override replaces the actor's base aura wholesale", () => {
  const { store, backend } = storeWithAuraToken(
    { color: "#ffcc66", opacity: 0.4, radius: 2, enabled: true },
    { color: "#0000ff", opacity: 0.9, radius: 1, enabled: true },
  );
  const view = new TokenView(store, new AssetResolver(), backend);
  view.setWorldUnitsPerCell(100);
  view.reconcile();
  expect(backend.tokens.get("tok1")!.aura).toEqual({ color: 0x0000ff, opacity: 0.9, radius: 100 });
});

// ---- condition fx + selection highlight resolution ----

/** Build a linked actor+token pair in a fresh store, with a condition registry whose entries
 * carry the given fx payloads; the actor carries `conditionIds` in that order. */
function storeWithFxToken(
  registry: Parameters<typeof buildConditionRegistryDoc>[1],
  conditionIds: string[],
): { store: DocumentStore; backend: MockBackend } {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const reg = buildConditionRegistryDoc("w1", registry, "creg1");
  const actor = buildActorDoc(
    "w1",
    "G",
    { displayName: "G", visual: { kind: "image", asset: "actorimg" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: conditionIds, prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
    "act1",
  );
  const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
  store.applyCommand(cmd(1, [{ op: "create", doc: reg }, { op: "create", doc: actor }, { op: "create", doc: token }]));
  return { store, backend };
}

test("condition fx folds into the TokenNodeSpec in condition array order, colors packed, at the condition strength", () => {
  const { store, backend } = storeWithFxToken(
    {
      poisoned: { name: "Poisoned", icon: "🤢", fx: { tint: "#66ff66" }, overlay: false },
      blinded: { name: "Blinded", icon: "🙈", fx: { desaturate: true }, overlay: false },
      hasted: { name: "Hasted", icon: "⚡", fx: { highlight: "#ffee00" }, overlay: false },
    },
    ["poisoned", "blinded", "hasted"],
  );
  new TokenView(store, new AssetResolver(), backend).reconcile();
  expect(backend.tokens.get("tok1")!.fx).toEqual([
    { kind: "tint", color: 0x66ff66, strength: 0.5 },
    { kind: "desaturate" },
    { kind: "highlight", color: 0xffee00, strength: 0.5 },
  ]);
});

test("one condition's fx fields fold tint → desaturate → highlight", () => {
  const { store, backend } = storeWithFxToken(
    { cursed: { name: "Cursed", icon: "🕸", fx: { highlight: "#ffffff", desaturate: true, tint: "#102030" }, overlay: false } },
    ["cursed"],
  );
  new TokenView(store, new AssetResolver(), backend).reconcile();
  expect(backend.tokens.get("tok1")!.fx).toEqual([
    { kind: "tint", color: 0x102030, strength: 0.5 },
    { kind: "desaturate" },
    { kind: "highlight", color: 0xffffff, strength: 0.5 },
  ]);
});

test("a malformed fx color contributes no entry (fail closed), and no conditions means no fx", () => {
  const { store, backend } = storeWithFxToken(
    { broken: { name: "Broken", icon: "🕸", fx: { tint: "green", highlight: "#fff" }, overlay: false } },
    ["broken"],
  );
  new TokenView(store, new AssetResolver(), backend).reconcile();
  expect(backend.tokens.get("tok1")!.fx).toBeUndefined();
  const plain = storeWithFxToken({ dead: { name: "Dead", icon: "💀", overlay: false } }, ["dead"]);
  new TokenView(plain.store, new AssetResolver(), plain.backend).reconcile();
  expect(plain.backend.tokens.get("tok1")!.fx).toBeUndefined();
});

test("a selected token's spec appends the selection highlight after every condition fx", () => {
  const { store, backend } = storeWithFxToken(
    { poisoned: { name: "Poisoned", icon: "🤢", fx: { tint: "#66ff66" }, overlay: false } },
    ["poisoned"],
  );
  const selected = new Set<string>(["tok1"]);
  new TokenView(store, new AssetResolver(), backend, () => null, () => null, undefined, undefined, () => selected).reconcile();
  expect(backend.tokens.get("tok1")!.fx).toEqual([
    { kind: "tint", color: 0x66ff66, strength: 0.5 },
    { kind: "highlight", color: 0xffd400, strength: 0.4 },
  ]);
});

test("an unselected token (or a view with no selection source) gains no highlight", () => {
  const { store, backend } = storeWithFxToken({ dead: { name: "Dead", icon: "💀", overlay: false } }, ["dead"]);
  const selected = new Set<string>(["someone-else"]);
  new TokenView(store, new AssetResolver(), backend, () => null, () => null, undefined, undefined, () => selected).reconcile();
  expect(backend.tokens.get("tok1")!.fx).toBeUndefined();
  // Selection is re-read per reconcile: selecting the token and re-reconciling adds the highlight.
  selected.add("tok1");
  const view = new TokenView(store, new AssetResolver(), backend, () => null, () => null, undefined, undefined, () => selected);
  view.reconcile();
  expect(backend.tokens.get("tok1")!.fx).toEqual([{ kind: "highlight", color: 0xffd400, strength: 0.4 }]);
});

describe("tokenFx budget", () => {
  it("tokenFx: false drops condition fx and keeps only the selection highlight", () => {
    // Same fixture shape as the condition-fx tests above: a condition that carries fx, with
    // the token additionally selected (the selection highlight is the one exempt entry).
    const { store, backend } = storeWithFxToken(
      { poisoned: { name: "Poisoned", icon: "🤢", fx: { tint: "#66ff66" }, overlay: false } },
      ["poisoned"],
    );
    const view = new TokenView(store, new AssetResolver(), backend, () => null, undefined, undefined, undefined, () => new Set(["tok1"]), undefined, () => false);
    view.reconcile();
    const spec = view.specOf("tok1")!;
    expect(spec.fx).toEqual([{ kind: "highlight", color: 0xffd400, strength: 0.4 }]);
  });
});

describe("creature-sense marker fx", () => {
  const MARKER = { kind: "tint", color: 0x4fc3ff, strength: 0.35 };
  const perceivedTok1 = (): ReadonlySet<string> => new Set(["tok1"]);

  it("a perceived token gets the reserved tint; an unperceived one does not", () => {
    const { store, backend } = storeWithFxToken({ dead: { name: "Dead", icon: "💀", overlay: false } }, ["dead"]);
    const view = new TokenView(store, new AssetResolver(), backend, () => null, () => null, undefined, perceivedTok1);
    view.reconcile();
    expect(view.specOf("tok1")!.fx).toEqual([MARKER]);
    const plain = new TokenView(store, new AssetResolver(), new MockBackend(), () => null, () => null, undefined, () => new Set());
    plain.reconcile();
    expect(plain.specOf("tok1")!.fx).toBeUndefined();
  });

  it("survives tokenFx off, which sheds condition fx", () => {
    const { store, backend } = storeWithFxToken({ poisoned: { name: "Poisoned", icon: "🤢", fx: { tint: "#66ff66" }, overlay: false } }, ["poisoned"]);
    const view = new TokenView(store, new AssetResolver(), backend, () => null, () => null, undefined, perceivedTok1, undefined, undefined, () => false);
    view.reconcile();
    expect(view.specOf("tok1")!.fx).toEqual([MARKER]);
  });

  it("sits after condition fx and before the selection highlight", () => {
    const { store, backend } = storeWithFxToken({ poisoned: { name: "Poisoned", icon: "🤢", fx: { tint: "#66ff66" }, overlay: false } }, ["poisoned"]);
    const view = new TokenView(store, new AssetResolver(), backend, () => null, () => null, undefined, perceivedTok1, () => new Set(["tok1"]));
    view.reconcile();
    const fx = view.specOf("tok1")!.fx!;
    expect(fx).toEqual([{ kind: "tint", color: 0x66ff66, strength: 0.5 }, MARKER, { kind: "highlight", color: 0xffd400, strength: 0.4 }]);
    expect(fx[fx.length - 1].kind).toBe("highlight");
  });
});

describe("overlay condition", () => {
  const registry = {
    prone: { name: "Prone", icon: "🛌", overlay: false },
    stunned: { name: "Stunned", icon: "💫", overlay: true },
    dead: { name: "Dead", icon: "💀", overlay: true },
  };

  it("picks the first overlay condition in effective order and keeps every badge", () => {
    const { store, backend } = storeWithFxToken(registry, ["prone", "dead", "stunned"]);
    const view = new TokenView(store, new AssetResolver(), backend);
    view.reconcile();
    const spec = view.specOf("tok1")!;
    expect(spec.overlayIcon).toBe("💀");
    expect(spec.badges).toEqual(["🛌", "💀", "💫"]);
  });

  it("omits overlayIcon when no active condition is flagged", () => {
    const { store, backend } = storeWithFxToken(registry, ["prone"]);
    const view = new TokenView(store, new AssetResolver(), backend);
    view.reconcile();
    expect(view.specOf("tok1")!.overlayIcon).toBeUndefined();
  });
});

// ---- helpers for animation-config tests ----
/** Extends MockBackend with convenience accessors for token position queries. */
class RecordingBackend extends MockBackend {
  lastTokenX(id: string): number {
    return this.tokens.get(id)!.x;
  }
  lastTokenY(id: string): number {
    return this.tokens.get(id)!.y;
  }
}

/** Build a DocumentStore pre-seeded with a single token at the given position. */
function makeStoreWithToken(id: string, pos: { x: number; y: number }): DocumentStore {
  const store = new DocumentStore();
  store.applyCommand(cmd(1, [{ op: "create", doc: tokenDoc(id, pos.x, pos.y, "img1") }]));
  return store;
}

/** Apply an authoritative move to a token already in the store. */
function moveToken(store: DocumentStore, id: string, pos: { x: number; y: number }): void {
  const prev = (store.query("token").find((d) => d.id === id)?.engine as { x: number; y: number }) ?? { x: 0, y: 0 };
  store.applyCommand(
    cmd(
      (store.query("token").find((d) => d.id === id)?.updated_at ?? 0) + 2,
      [
        { op: "update", doc_id: id, changes: [
          { path: "/engine/x", old: prev.x, new: pos.x },
          { path: "/engine/y", old: prev.y, new: pos.y },
        ]},
      ],
    ),
  );
}

// Animation config reaches the animator: a slow speed makes a move take longer.
it("setAnimationConfig + setWorldUnitsPerCell drive tween duration", () => {
  const store = makeStoreWithToken("tok1", { x: 0, y: 0 });
  const backend = new RecordingBackend();
  const view = new TokenView(store, new AssetResolver(), backend);
  view.setWorldUnitsPerCell(100);
  view.setAnimationConfig({ speedCellsPerSec: 1, easing: "linear" }); // 1 cell/s
  view.reconcile(); // snap at (0,0)
  moveToken(store, "tok1", { x: 100, y: 0 }); // 1 cell → 1000ms
  view.reconcile();
  view.tick(500); // half → ~x=50
  expect(backend.lastTokenX("tok1")).toBeCloseTo(50, 0);
  view.tick(500);
  expect(backend.lastTokenX("tok1")).toBeCloseTo(100, 0);
});

it("animateAlongPath walks the route polyline", () => {
  const store = makeStoreWithToken("tok1", { x: 0, y: 0 });
  const backend = new RecordingBackend();
  const view = new TokenView(store, new AssetResolver(), backend);
  view.setWorldUnitsPerCell(100);
  view.setAnimationConfig({ speedCellsPerSec: 6, easing: "linear" });
  view.reconcile();
  view.animateAlongPath("tok1", [[0, 0], [300, 0], [300, 300]]); // 6 cells → 1000ms
  view.tick(500);
  expect(backend.lastTokenX("tok1")).toBeCloseTo(300, 0); // at the corner
  expect(backend.lastTokenY("tok1")).toBeCloseTo(0, 0);
});

test("the perceived lookup flags matching tokens; leaving the set restores the flag on the next reconcile", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  let perceived: ReadonlySet<string> = new Set(["t1"]);
  const view = new TokenView(store, new AssetResolver(), backend, () => null, () => null, () => EMPTY_FOOTPRINTS, () => perceived);
  store.applyCommand(cmd(1, [
    { op: "create", doc: tokenDoc("t1", 0, 0, "img1") },
    { op: "create", doc: tokenDoc("t2", 0, 0, "img1") },
  ]));
  view.reconcile();
  expect(backend.tokens.get("t1")!.perceived).toBe(true);
  expect(backend.tokens.get("t2")!.perceived).toBe(false);

  perceived = new Set();
  view.reconcile();
  expect(backend.tokens.get("t1")!.perceived).toBe(false);
});

test("a viewedLevel function scopes reconcile() via levelOf over each token's own elevation", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const scene = buildSceneDoc(
    "w1",
    { levels: [{ id: "l1", name: "Ground", bottom: 0, top: 10, background: null }, { id: "l2", name: "Upper", bottom: 10, top: 20, background: null }] },
    "s1",
  );
  const ground = buildTokenDoc("w1", "s1", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: 0, lock_rotation: false, identity_hidden: false }, "tok-ground");
  const upper = buildTokenDoc("w1", "s1", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: 15, lock_rotation: false, identity_hidden: false }, "tok-upper");
  store.applyCommand(cmd(1, [{ op: "create", doc: scene }, { op: "create", doc: ground }, { op: "create", doc: upper }]));
  new TokenView(store, new AssetResolver(), backend, () => "s1", () => "l1").reconcile();
  expect(backend.tokens.has("tok-ground")).toBe(true);
  expect(backend.tokens.has("tok-upper")).toBe(false);
});

test("ghostOtherLevels: () => true renders an other-level token with the ghost TokenFx", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const scene = buildSceneDoc(
    "w1",
    { levels: [{ id: "l1", name: "Ground", bottom: 0, top: 10, background: null }, { id: "l2", name: "Upper", bottom: 10, top: 20, background: null }] },
    "s1",
  );
  const ground = buildTokenDoc("w1", "s1", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: 0, lock_rotation: false, identity_hidden: false }, "tok-ground");
  const upper = buildTokenDoc("w1", "s1", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: 15, lock_rotation: false, identity_hidden: false }, "tok-upper");
  store.applyCommand(cmd(1, [{ op: "create", doc: scene }, { op: "create", doc: ground }, { op: "create", doc: upper }]));
  const view = new TokenView(
    store, new AssetResolver(), backend, () => "s1", () => "l1",
    () => EMPTY_FOOTPRINTS, () => new Set(), () => new Set(), () => true,
  );
  view.reconcile();
  // Both tokens now render (the level filter is off while ghosting).
  expect(backend.tokens.has("tok-ground")).toBe(true);
  expect(backend.tokens.has("tok-upper")).toBe(true);
  // Only the OTHER-level token gets the ghost fx; the viewed-level one gets none.
  expect(backend.tokens.get("tok-ground")!.fx).toBeUndefined();
  expect(backend.tokens.get("tok-upper")!.fx).toEqual([{ kind: "desaturate" }, { kind: "alpha", strength: 0.3 }]);
});

test("ghostOtherLevels: () => false (default) excludes the other-level token entirely, matching plain level-scoping", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const scene = buildSceneDoc(
    "w1",
    { levels: [{ id: "l1", name: "Ground", bottom: 0, top: 10, background: null }, { id: "l2", name: "Upper", bottom: 10, top: 20, background: null }] },
    "s1",
  );
  const ground = buildTokenDoc("w1", "s1", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: 0, lock_rotation: false, identity_hidden: false }, "tok-ground");
  const upper = buildTokenDoc("w1", "s1", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: 15, lock_rotation: false, identity_hidden: false }, "tok-upper");
  store.applyCommand(cmd(1, [{ op: "create", doc: scene }, { op: "create", doc: ground }, { op: "create", doc: upper }]));
  const view = new TokenView(store, new AssetResolver(), backend, () => "s1", () => "l1");
  view.reconcile();
  expect(backend.tokens.has("tok-ground")).toBe(true);
  expect(backend.tokens.has("tok-upper")).toBe(false);
});

test("resolvedLevelOf prefers the server-resolved FootprintLookup.level over the local elevation-based derivation", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const scene = buildSceneDoc(
    "w1",
    { levels: [{ id: "l1", name: "Ground", bottom: 0, top: 10, background: null }, { id: "l2", name: "Upper", bottom: 10, top: 20, background: null }] },
    "s1",
  );
  // Locally, this token's stored elevation (0) resolves to "l1" — but the server's resolved
  // footprints entry states "l2". The server value must win.
  const tok = buildTokenDoc("w1", "s1", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: 0, lock_rotation: false, identity_hidden: false }, "tok1");
  store.applyCommand(cmd(1, [{ op: "create", doc: scene }, { op: "create", doc: tok }]));
  const footprints: FootprintLookup = {
    token: () => null,
    unit: () => null,
    level: (id) => (id === "tok1" ? "l2" : null),
  };
  const view = new TokenView(
    store, new AssetResolver(), backend, () => "s1", () => "l1",
    () => footprints, () => new Set(), () => new Set(), () => true,
  );
  view.reconcile();
  // Ghosting is enabled; the server's resolved level ("l2") disagrees with the viewed level
  // ("l1"), so the token renders ghosted despite its own stored elevation locally resolving to
  // "l1" — proof `resolvedLevelOf` consumed the server value rather than the local derivation.
  expect(backend.tokens.get("tok1")!.fx).toEqual([{ kind: "desaturate" }, { kind: "alpha", strength: 0.3 }]);
});

describe("the default token image and the mine ring", () => {
  /** A token doc whose `engine` carries the given extra fields on top of a picture-less body. */
  function pictureless(id: string, extra: Record<string, unknown> = {}): WireDocument {
    const doc = tokenDoc(id, 0, 0, "img");
    const engine = doc.engine as Record<string, unknown>;
    delete engine.visual;
    Object.assign(engine, extra);
    return doc;
  }
  const owns = (ids: string[]) => ({ owns: (d: WireDocument) => ids.includes(d.id), color: () => 0x123456 });

  it("a token with no picture and a hidden-identity token project identical visuals carrying the default art key", () => {
    const store = new DocumentStore();
    const backend = new MockBackend();
    const hidden = pictureless("hid", { identity_hidden: true });
    store.applyCommand(cmd(1, [{ op: "create", doc: pictureless("bare") }, { op: "create", doc: hidden }]));
    new TokenView(store, new AssetResolver(), backend).reconcile();
    const bare = backend.tokens.get("bare")!.visual;
    expect(bare).toEqual(backend.tokens.get("hid")!.visual);
    expect(bare).toMatchObject({ kind: "generated", defaultArt: { key: "sc-default-token" } });
  });

  it("setDefaultArtColor re-projects the default image in the new colour", () => {
    const store = new DocumentStore();
    const backend = new MockBackend();
    store.applyCommand(cmd(1, [{ op: "create", doc: pictureless("bare") }]));
    const view = new TokenView(store, new AssetResolver(), backend);
    view.reconcile();
    view.setDefaultArtColor(0x998877);
    expect(backend.tokens.get("bare")!.visual).toMatchObject({ defaultArt: { color: 0x998877 } });
  });

  it("an owned token draws the ring in the viewer colour when showOwnerRing is absent, and none when false", () => {
    const store = new DocumentStore();
    const backend = new MockBackend();
    store.applyCommand(cmd(1, [
      { op: "create", doc: tokenDoc("on", 0, 0, "a") },
      { op: "create", doc: pictureless("off", { show_owner_ring: false, visual: { kind: "image", asset: "a" } }) },
      { op: "create", doc: tokenDoc("theirs", 0, 0, "a") },
    ]));
    new TokenView(store, new AssetResolver(), backend, () => null, () => null, () => EMPTY_FOOTPRINTS, undefined, undefined, undefined, undefined, undefined, undefined, undefined, owns(["on", "off"])).reconcile();
    expect(backend.tokens.get("on")!.ownerRing).toEqual({ color: 0x123456 });
    expect(backend.tokens.get("off")!.ownerRing).toBeUndefined();
    expect(backend.tokens.get("theirs")!.ownerRing).toBeUndefined();
  });

  it("a viewer with no ring host (the GM) draws no ring", () => {
    const store = new DocumentStore();
    const backend = new MockBackend();
    store.applyCommand(cmd(1, [{ op: "create", doc: tokenDoc("t", 0, 0, "a") }]));
    new TokenView(store, new AssetResolver(), backend).reconcile();
    expect(backend.tokens.get("t")!.ownerRing).toBeUndefined();
  });
});
