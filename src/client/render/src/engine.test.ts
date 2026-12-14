import { test, expect, describe, it, vi, afterEach } from "vitest";
import { DocumentStore, OptimisticClient, AssetResolver, DEFAULT_SCENE_BOUNDS, buildSceneDoc, buildTokenDoc, buildActorDoc, buildTokenFromActor, PRESETS, parseBars, EMPTY_BARS } from "@shadowcat/core";
import { RenderEngine, MockBackend, RULER_STALE_MS, STAGE_REVEAL_TIMEOUT_MS, fitTransform } from "./index";
import type { RevealOutcome } from "./index";
import type { SceneTool } from "./index";
import type { FootprintLookup, WireDocument } from "@shadowcat/core";

const noopTool = (over: Partial<SceneTool> = {}): SceneTool => ({
  onPointerDown: () => false,
  onPointerMove: () => {},
  onPointerUp: () => {},
  ...over,
});
const ev = {} as PointerEvent;

function tokenCmd(seq: number, id: string, x: number): { seq: number; world_id: string; author: string; ts: number; ops: { op: "create"; doc: import("@shadowcat/core").WireDocument }[] } {
  return {
    seq, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create", doc: {
      id, scope: { kind: "world", world_id: "w1" }, doc_type: "token", schema_version: 1, name: null,
      source: null, owner: null, permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
      embedded: {}, parent_id: "s1", engine: { x, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "i1" }, actor_id: null, overrides: null, face: null }, system: {}, created_at: 0, updated_at: 0,
    } }],
  };
}

function makeEngine() {
  const store = new DocumentStore();
  const assets = new AssetResolver();
  const backend = new MockBackend();
  const engine = new RenderEngine({ store, assets, backend, grid: { kind: "square", size: 100 } });
  return { store, backend, engine };
}

test("start ensures layers, draws the grid, and applies the camera", () => {
  const { backend, engine } = makeEngine();
  engine.setViewport(300, 200);
  engine.start();
  expect(backend.layers[0]).toBe("background");
  expect(backend.layers).toContain("mask");
  expect(backend.gridLineCount).toBeGreaterThan(0);
  expect(backend.camera).toEqual({ x: 0, y: 0, scale: 1 });
});

test("defaultTokenArtSvg reaches the backend, and is absent when not given", () => {
  const store = new DocumentStore();
  const withArt = new MockBackend();
  new RenderEngine({ store, assets: new AssetResolver(), backend: withArt, grid: { kind: "square", size: 100 }, defaultTokenArtSvg: "<svg></svg>" });
  expect(withArt.defaultTokenArtSvg).toBe("<svg></svg>");
  const without = new MockBackend();
  new RenderEngine({ store, assets: new AssetResolver(), backend: without, grid: { kind: "square", size: 100 } });
  expect(without.defaultTokenArtSvg).toBeNull();
});

test("a backend without setDefaultTokenArt still constructs and starts when art is given", () => {
  const backend = new MockBackend();
  Reflect.set(backend, "setDefaultTokenArt", undefined);
  const engine = new RenderEngine({ store: new DocumentStore(), assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 }, defaultTokenArtSvg: "<svg></svg>" });
  expect(() => engine.start()).not.toThrow();
  expect(backend.defaultTokenArtSvg).toBeNull();
});

test("a store change triggers a re-reconcile", () => {
  const { store, backend, engine } = makeEngine();
  engine.start();
  expect(backend.background).toBeNull();
  store.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create", doc: {
      id: "s1", scope: { kind: "world", world_id: "w1" }, doc_type: "scene",
      schema_version: 1, name: null, source: null, owner: null,
      permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
      embedded: {}, parent_id: null, engine: { grid: { kind: "square", size: 100, distance: null }, background: "u1", bounds: null, snapToGrid: null, vision: null, lighting: null }, system: {}, created_at: 0, updated_at: 0,
    } }],
  });
  expect(backend.background).not.toBeNull();
});

test("reconcileNow re-resolves the background after an asset rev bump", () => {
  const store = new DocumentStore();
  const assets = new AssetResolver();
  const backend = new MockBackend();
  const engine = new RenderEngine({ store, assets, backend, grid: { kind: "square", size: 100 } });
  store.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create", doc: {
      id: "s1", scope: { kind: "world", world_id: "w1" }, doc_type: "scene",
      schema_version: 1, name: null, source: null, owner: null,
      permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
      embedded: {}, parent_id: null, engine: { grid: { kind: "square", size: 100, distance: null }, background: "u1", bounds: null, snapToGrid: null, vision: null, lighting: null }, system: {}, created_at: 0, updated_at: 0,
    } }],
  });
  engine.start();
  const first = backend.background?.url;
  expect(first).toBe(assets.url("u1"));
  // An out-of-band AssetChanged(replaced) bumps the resolver rev (no store change);
  // reconcileNow must re-resolve to the cache-busted URL.
  assets.onAssetChanged({ uuid: "u1", op: "replaced", version: 2 });
  engine.reconcileNow();
  expect(backend.background?.url).not.toBe(first);
  expect(backend.background?.url).toBe(assets.url("u1"));
});

test("destroy unsubscribes (no reconcile after destroy) and destroys the backend", () => {
  const { store, backend, engine } = makeEngine();
  engine.start();
  engine.destroy();
  expect(backend.destroyed).toBe(true);
  const before = backend.background;
  store.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create", doc: {
      id: "s1", scope: { kind: "world", world_id: "w1" }, doc_type: "scene",
      schema_version: 1, name: null, source: null, owner: null,
      permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
      embedded: {}, parent_id: null, engine: { grid: { kind: "square", size: 100, distance: null }, background: "u1", bounds: null, snapToGrid: null, vision: null, lighting: null }, system: {}, created_at: 0, updated_at: 0,
    } }],
  });
  expect(backend.background).toBe(before); // unchanged: listener was removed
});

test("subscribeScene: an identity frame at/under the watermark applies immediately", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  const sub = { unsubscribe: () => {} };
  let applied = 0;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: (_c, cb) => { onUpdate = cb; return sub; },
    onDerivedApplied: () => { applied++; },
  });
  engine.start();
  onUpdate({ payload: { mode: "all" }, computedAtSeq: 0 }); // appliedSeq 0 >= 0
  expect(backend.visibility).toEqual({ mode: "all", visible: [], explored: [], perceived: [] }); // GM no-fog
  expect(applied).toBe(1);
});

function sceneCmd(seq: number, id: string): { seq: number; world_id: string; author: string; ts: number; ops: { op: "create"; doc: import("@shadowcat/core").WireDocument }[] } {
  return {
    seq, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create", doc: {
      id, scope: { kind: "world", world_id: "w1" }, doc_type: "scene", schema_version: 1, name: null,
      source: null, owner: null, permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
      embedded: {}, parent_id: null, engine: { grid: { kind: "square", size: 100, distance: null }, background: null, bounds: null, snapToGrid: null, vision: null, lighting: null }, system: {}, created_at: 0, updated_at: 0,
    } }],
  };
}

test("a masked vision frame parses the active scene's polygons into the VisibilityInput", () => {
  const store = new DocumentStore();
  store.applyCommand(sceneCmd(1, "s1"));
  const backend = new MockBackend();
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
  });
  engine.start();
  onUpdate({ payload: { mode: "masked", polygons: [{ scene: "s1", points: [0, 0, 10, 0, 10, 10] }] }, computedAtSeq: 1 });
  expect(backend.visibility).toEqual({ mode: "masked", visible: [{ points: [0, 0, 10, 0, 10, 10] }], explored: [], perceived: [] });
});

test("a polygon for another scene is filtered out (no cross-scene fog hole)", () => {
  const store = new DocumentStore();
  store.applyCommand(sceneCmd(1, "s1")); // active scene is s1
  const backend = new MockBackend();
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
  });
  engine.start();
  // A polygon tagged for scene s2 (a token the player owns elsewhere) must not cut s1's fog.
  onUpdate({ payload: { mode: "masked", polygons: [{ scene: "s2", points: [0, 0, 10, 0, 10, 10] }] }, computedAtSeq: 1 });
  expect(backend.visibility).toEqual({ mode: "masked", visible: [], explored: [], perceived: [] }); // full fog, no hole
});

test("a garbled/unknown-mode vision payload fails CLOSED to full fog (not see-all)", () => {
  const store = new DocumentStore();
  store.applyCommand(sceneCmd(1, "s1"));
  const backend = new MockBackend();
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
  });
  engine.start();
  // Only an explicit mode:"all" may clear fog; an unknown/garbled mode must mask everything.
  onUpdate({ payload: { mode: "wat", polygons: [{ scene: "s1", points: [0, 0, 10, 0, 10, 10] }] }, computedAtSeq: 1 });
  expect(backend.visibility).toEqual({ mode: "masked", visible: [], explored: [], perceived: [] });
  // A null payload likewise → full fog, never see-all.
  onUpdate({ payload: null, computedAtSeq: 2 });
  expect(backend.visibility).toEqual({ mode: "masked", visible: [], explored: [], perceived: [] });
});

test("a masked frame rasterizes the active scene's explored cells into dimmed-memory rects", () => {
  const store = new DocumentStore();
  store.applyCommand(sceneCmd(1, "s1")); // active scene
  const backend = new MockBackend();
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
  });
  engine.start();
  onUpdate({
    payload: {
      mode: "masked",
      polygons: [{ scene: "s1", points: [0, 0, 100, 0, 100, 100, 0, 100] }],
      explored: [
        { scene: "s1", cell: 100, cells: [0, 0, 1, 0] }, // cells (0,0) and (1,0)
        { scene: "s2", cell: 100, cells: [5, 5] }, // another scene → filtered out
        { scene: "s1", cells: [9, 9] }, // missing `cell` → fail-safe, dropped
      ],
    },
    computedAtSeq: 1,
  });
  expect(backend.visibility).toEqual({
    mode: "masked",
    visible: [{ points: [0, 0, 100, 0, 100, 100, 0, 100] }],
    explored: [
      { points: [0, 0, 100, 0, 100, 100, 0, 100] }, // cell (0,0)
      { points: [100, 0, 200, 0, 200, 100, 100, 100] }, // cell (1,0)
    ],
    perceived: [],
  });
});

// Regression: on a hex scene the server sends explored cells as axial (q,r) — `HexGrid`'s
// `axial_to_pixel` places cell (1,1) at x=150√3≈259.81, y=150, NOT the square position
// x=1*100=100, y=1*100=100 a naive `x=i*size, y=j*size` rasterization would paint. Pins the
// axial rasterization at `cellsToRects`'s own wiring site (via `toVisibility`), not just
// `Grid.cellVertices` in isolation — this test fails if `cellsToRects` indexes by `size` alone.
test("a masked frame rasterizes a hex scene's explored cells at their true axial position, not a square index", () => {
  const store = new DocumentStore();
  store.applyCommand(sceneCmd(1, "s1"));
  const backend = new MockBackend();
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "hex", size: 100 },
    subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
  });
  engine.start();
  onUpdate({
    payload: {
      mode: "masked",
      polygons: [],
      explored: [{ scene: "s1", cell: 100, cells: [1, 1] }], // hex cell axial (q=1, r=1)
    },
    computedAtSeq: 1,
  });
  const rects = backend.visibility!.explored;
  expect(rects.length).toBe(1);
  // Ground truth: the true hex (1,1) center, computed independently from the axial formula
  // (`axialToPixel`: x = size*(√3q + √3/2 r), y = size*1.5r), NOT restated from `Grid`.
  const expectedCenterX = 100 * (Math.sqrt(3) * 1 + (Math.sqrt(3) / 2) * 1);
  const expectedCenterY = 100 * 1.5 * 1;
  const pts = rects[0].points;
  expect(pts.length).toBe(12); // 6 hex corners
  let cx = 0, cy = 0;
  for (let k = 0; k + 1 < pts.length; k += 2) { cx += pts[k]; cy += pts[k + 1]; }
  cx /= 6; cy /= 6;
  expect(cx).toBeCloseTo(expectedCenterX, 6);
  expect(cy).toBeCloseTo(expectedCenterY, 6);
  // Witness the bug directly: the square-position formula would have centered this at (100,100).
  expect(cx).not.toBeCloseTo(100, 1);
  expect(cy).not.toBeCloseTo(100, 1);
});

test("setFogPreview renders a GM no-fog frame as full fog and restores on toggle off", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  const modes: string[] = [];
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
    onDerivedApplied: (i) => { modes.push(i.mode); },
  });
  engine.start();
  // A GM frame: no fog.
  onUpdate({ payload: { mode: "all" }, computedAtSeq: 0 });
  expect(backend.visibility).toEqual({ mode: "all", visible: [], explored: [], perceived: [] });
  // Preview on → the same frame renders as full fog (masked, empty) without a new derived frame.
  engine.setFogPreview(true);
  expect(backend.visibility).toEqual({ mode: "masked", visible: [], explored: [], perceived: [] });
  // Preview off → restores no-fog.
  engine.setFogPreview(false);
  expect(backend.visibility).toEqual({ mode: "all", visible: [], explored: [], perceived: [] });
  expect(modes).toEqual(["all", "masked", "all"]);
});

test("isTokenRevealed follows the applied fog mask and onVisibilityApplied fires per mask", () => {
  const store = new DocumentStore();
  store.applyCommand(sceneCmd(1, "s1"));
  const backend = new MockBackend();
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  let applied = 0;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
    onVisibilityApplied: () => { applied++; },
  });
  engine.start();
  const inside = { x: 150, y: 150 };
  const outside = { x: 900, y: 900 };
  onUpdate({ payload: { mode: "all" }, computedAtSeq: 0 });
  expect(applied).toBe(1);
  expect(engine.isTokenRevealed("t", outside)).toBe(true);
  // The GM fog preview paints full fog: nothing is revealed, and the mask change is announced.
  engine.setFogPreview(true);
  expect(applied).toBe(2);
  expect(engine.isTokenRevealed("t", inside)).toBe(false);
  engine.setFogPreview(false);
  // A masked frame whose only visible polygon is the square (100,100)-(200,200).
  onUpdate({
    payload: { mode: "masked", polygons: [{ scene: "s1", points: [100, 100, 200, 100, 200, 200, 100, 200] }] },
    computedAtSeq: 1,
  });
  expect(backend.visibility!.visible).toHaveLength(1);
  expect(engine.isTokenRevealed("t", inside)).toBe(true);
  expect(engine.isTokenRevealed("t", outside)).toBe(false);
});

test("setViewAsUser re-subscribes vision with as_user and resets the watermark", () => {
  const store = new DocumentStore();
  store.applyCommand(sceneCmd(1, "s1"));
  const backend = new MockBackend();
  const opts: ({ asUser?: string } | undefined)[] = [];
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  let unsubs = 0;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: (_c, cb, o) => { opts.push(o); onUpdate = cb; return { unsubscribe: () => { unsubs++; } }; },
  });
  engine.start();
  expect(opts[0]).toBeUndefined(); // own view (no as_user)
  onUpdate({ payload: { mode: "all" }, computedAtSeq: 1 });
  expect(backend.visibility).toEqual({ mode: "all", visible: [], explored: [], perceived: [] });

  // View as a player → the old subscription is torn down and a new one carries as_user.
  engine.setViewAsUser("u1");
  expect(unsubs).toBe(1);
  expect(opts[1]).toEqual({ asUser: "u1" });
  // The new view's first frame applies even at the SAME seq (watermark reset — a view switch is a
  // fresh stream, not a regression of the prior one).
  onUpdate({ payload: { mode: "masked", polygons: [{ scene: "s1", points: [0, 0, 10, 0, 10, 10] }] }, computedAtSeq: 1 });
  expect(backend.visibility).toEqual({ mode: "masked", visible: [{ points: [0, 0, 10, 0, 10, 10] }], explored: [], perceived: [] });

  // Back to "see all" (null) → re-subscribe without as_user.
  engine.setViewAsUser(null);
  expect(opts[2]).toBeUndefined();
});

test("reapplyViewedLevel unsubscribes the old vision handle and re-subscribes with the new level", () => {
  const store = new DocumentStore();
  store.applyCommand(sceneCmd(1, "s1"));
  const backend = new MockBackend();
  const opts: ({ asUser?: string; level?: string } | undefined)[] = [];
  let level: string | null = null;
  let unsubs = 0;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: (_c, _cb, o) => { opts.push(o); return { unsubscribe: () => { unsubs++; } }; },
    viewedLevel: () => level,
  });
  engine.start();
  expect(opts[0]).toBeUndefined(); // no level yet

  level = "l2";
  engine.reapplyViewedLevel();
  expect(unsubs).toBe(1);
  expect(opts[1]).toEqual({ level: "l2" });

  level = null;
  engine.reapplyViewedLevel();
  expect(unsubs).toBe(2);
  expect(opts[2]).toBeUndefined();
});

test("reapplyViewedLevel resets the mask watermark so a frame at the SAME seq still applies", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  let level: string | null = "l1";
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
    viewedLevel: () => level,
  });
  engine.start();
  store.applyCommand(sceneCmd(1, "s1"));
  // The pre-switch level's frame applies and leaves the watermark at seq 1.
  onUpdate({ payload: { mode: "all" }, computedAtSeq: 1 });
  expect(backend.visibility).toEqual({ mode: "all", visible: [], explored: [], perceived: [] });

  // Switch level: the server issues a fresh frame for the new level, but the world seq happens
  // not to have advanced past the pre-switch watermark. Without the reset this fix adds,
  // `onSceneFrame` would drop it outright (`computedAtSeq <= lastAppliedSeq`).
  level = "l2";
  engine.reapplyViewedLevel();
  backend.visibility = null; // clears the prior frame so a dropped new one is observable
  onUpdate({
    payload: { mode: "masked", polygons: [{ scene: "s1", level: "l2", points: [0, 0, 10, 0, 10, 10] }] },
    computedAtSeq: 1,
  });
  expect(backend.visibility).toEqual({ mode: "masked", visible: [{ points: [0, 0, 10, 0, 10, 10] }], explored: [], perceived: [] });
});

test("subscribeScene: a frame above the watermark defers until the store advances", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
  });
  engine.start();
  onUpdate({ payload: { mode: "all" }, computedAtSeq: 5 }); // appliedSeq 0 < 5 → deferred
  expect(backend.visibility).toBeNull();
  store.applyCommand({
    seq: 5, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create", doc: {
      id: "s1", scope: { kind: "world", world_id: "w1" }, doc_type: "scene", schema_version: 1, name: null,
      source: null, owner: null, permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
      embedded: {}, parent_id: null, engine: { grid: { kind: "square", size: 100, distance: null }, background: null, bounds: null, snapToGrid: null, vision: null, lighting: null }, system: {}, created_at: 0, updated_at: 0,
    } }],
  });
  expect(backend.visibility).toEqual({ mode: "all", visible: [], explored: [], perceived: [] });
});

test("destroy unsubscribes the scene subscription", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  let unsubscribed = false;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: () => ({ unsubscribe: () => { unsubscribed = true; } }),
  });
  engine.start();
  engine.destroy();
  expect(unsubscribed).toBe(true);
});

test("a lower-seq derived frame never supersedes a higher-seq pending one (latest wins)", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
  });
  engine.start();
  onUpdate({ payload: { mode: "all" }, computedAtSeq: 5 }); // defer (appliedSeq 0 < 5)
  onUpdate({ payload: { mode: "all" }, computedAtSeq: 3 }); // lower seq → ignored, does not replace seq 5
  const create = (seq: number) => ({
    seq, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create" as const, doc: {
      id: `d${seq}`, scope: { kind: "world" as const, world_id: "w1" }, doc_type: "scene", schema_version: 1, name: null,
      source: null, owner: null, permissions: { default: "observer" as const, users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
      embedded: {}, parent_id: null, engine: { grid: { kind: "square", size: 100, distance: null }, background: null, bounds: null, snapToGrid: null, vision: null, lighting: null }, system: {}, created_at: 0, updated_at: 0,
    } }],
  });
  store.applyCommand(create(3)); // appliedSeq 3 < pending 5 → no flush
  expect(backend.visibility).toBeNull();
  store.applyCommand(create(5)); // appliedSeq 5 >= 5 → the seq-5 frame flushes
  expect(backend.visibility).toEqual({ mode: "all", visible: [], explored: [], perceived: [] });
});

test("a frame at/below the last-applied seq is ignored (no regression)", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  let applied = 0;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
    onDerivedApplied: () => { applied++; },
  });
  engine.start();
  onUpdate({ payload: {}, computedAtSeq: 0 }); // appliedSeq 0 >= 0 → apply, lastApplied=0
  expect(applied).toBe(1);
  onUpdate({ payload: {}, computedAtSeq: 0 }); // <= lastApplied → ignored
  expect(applied).toBe(1);
});

test("start renders existing token docs and re-reconciles on store change", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const engine = new RenderEngine({ store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 } });
  store.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create", doc: {
      id: "t1", scope: { kind: "world", world_id: "w1" }, doc_type: "token", schema_version: 1, name: null,
      source: null, owner: null, permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
      embedded: {}, parent_id: null, engine: { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "i1" }, actor_id: null, overrides: null, face: null }, system: {}, created_at: 0, updated_at: 0,
    } }],
  });
  engine.start();
  expect(backend.tokens.has("t1")).toBe(true);
});

test("reconcileNow re-resolves token images (AssetChanged path)", () => {
  const store = new DocumentStore();
  const assets = new AssetResolver();
  const backend = new MockBackend();
  const engine = new RenderEngine({ store, assets, backend, grid: { kind: "square", size: 100 } });
  store.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create", doc: {
      id: "t1", scope: { kind: "world", world_id: "w1" }, doc_type: "token", schema_version: 1, name: null,
      source: null, owner: null, permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
      embedded: {}, parent_id: null, engine: { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "i1" }, actor_id: null, overrides: null, face: null }, system: {}, created_at: 0, updated_at: 0,
    } }],
  });
  engine.start();
  const before = backend.tokens.get("t1")!.visual;
  assets.onAssetChanged({ uuid: "i1", op: "replaced", version: 2 }); // cache-bust, no store change
  engine.reconcileNow();
  expect(backend.tokens.get("t1")!.visual).not.toEqual(before);
  expect((backend.tokens.get("t1")!.visual as { kind: "image"; url: string }).url).toBe(assets.url("i1"));
});

test("addPing renders an expanding ring driven by the ticker", () => {
  const { backend, engine } = makeEngine();
  engine.start();
  engine.addPing(5, 5);
  backend.tick!(100); // drive one frame
  expect(backend.pings).toHaveLength(1);
  expect(backend.pings[0]).toMatchObject({ x: 5, y: 5 });
  expect(backend.pings[0].alpha).toBeLessThan(1); // fading
});

test("addEmote anchors above the token at fire time, driven by the ticker; unknown ids drop", () => {
  const { store, backend, engine } = makeEngine();
  store.applyCommand(tokenCmd(1, "t1", 50)); // center (50, 0), extent 100×100
  engine.start();
  engine.addEmote("t1", "😀");
  backend.tick!(100); // drive one frame
  expect(backend.emotes).toHaveLength(1);
  expect(backend.emotes[0].emote).toBe("😀");
  // Top-center of the token box: center x, top edge y (0 − 100/2 = −50), already rising.
  expect(backend.emotes[0].x).toBe(50);
  expect(backend.emotes[0].y).toBeLessThan(-50);
  expect(backend.emotes[0].alpha).toBeLessThan(1); // fading

  engine.addEmote("unknown-token", "🔥"); // no overlay for an id this viewer cannot resolve
  backend.tick!(100);
  expect(backend.emotes).toHaveLength(1);
});

test("remote rulers are keyed per sending connection, drawn from the ticker, cleared per connection, and a scene switch drops them all", () => {
  const { backend, engine } = makeEngine();
  engine.start();
  engine.setRemoteRuler("a", "o1", [[0, 0], [10, 0]]);
  engine.setRemoteRuler("b", "o2", [[0, 5], [10, 5]]);
  backend.tick!(16);
  expect(backend.rulers.map((r) => r.user)).toEqual(["a", "b"]);
  expect(backend.rulers[0].points).toEqual([[0, 0], [10, 0]]);

  // A stop for one sender leaves the other untouched.
  engine.clearRemoteRuler("a", "o1");
  backend.tick!(16);
  expect(backend.rulers.map((r) => r.user)).toEqual(["b"]);

  // A scene switch ends every remote ruler; the ticker sends the one clearing draw.
  engine.reapplyViewedScene();
  backend.tick!(16);
  expect(backend.rulers).toEqual([]);
});

test("a remote ruler that is never refreshed expires on its own", () => {
  const { backend, engine } = makeEngine();
  engine.start();
  engine.setRemoteRuler("a", "o1", [[0, 0], [10, 0]]);
  backend.tick!(16);
  expect(backend.rulers).toHaveLength(1);
  backend.tick!(RULER_STALE_MS);
  expect(backend.rulers).toEqual([]);
});

test("start registers the backend ticker", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const engine = new RenderEngine({ store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 } });
  engine.start();
  expect(backend.tick).toBeTypeOf("function"); // engine registered a ticker callback
});

test("setActiveTool routes a scene-coord pointerdown to the tool; handled suppresses pan", () => {
  const { backend, engine } = makeEngine();
  engine.setViewport(300, 200);
  engine.start(); // identity camera: screen == scene
  const seen: Array<{ x: number; y: number }> = [];
  engine.setActiveTool(noopTool({ onPointerDown: (p) => { seen.push(p); return true; } }));
  const cam = backend.camera;
  engine.dispatchPointerDown({ x: 50, y: 60 }, ev);
  engine.dispatchPointerMove({ x: 90, y: 60 }, ev);
  expect(seen[0]).toEqual({ x: 50, y: 60 }); // scene coords
  expect(backend.camera).toBe(cam); // tool owned the gesture → camera untouched
});

test("a tool that does not handle pointerdown falls back to camera pan", () => {
  const { backend, engine } = makeEngine();
  engine.setViewport(300, 200);
  engine.start();
  engine.setActiveTool(noopTool()); // onPointerDown returns false
  engine.dispatchPointerDown({ x: 0, y: 0 }, ev);
  engine.dispatchPointerMove({ x: 40, y: 0 }, ev);
  expect(backend.camera!.x).toBe(40); // panned by the screen delta
});

test("setAuthoredBounds draws the authored rectangle's outline; null clears it; setGrid redraws it", () => {
  const { engine, backend } = makeEngine(); // square / 100
  engine.start();
  expect(backend.boundsOutline).toEqual([]);

  engine.setAuthoredBounds({ width: 10, height: 6 });
  expect(backend.boundsOutline[0]).toEqual({ x1: 0, y1: 0, x2: 1000, y2: 0 });
  expect(backend.boundsOutline).toHaveLength(4);

  engine.setGrid({ kind: "square", size: 50 });
  expect(backend.boundsOutline[0]).toEqual({ x1: 0, y1: 0, x2: 500, y2: 0 });

  engine.setAuthoredBounds(null);
  expect(backend.boundsOutline).toEqual([]);
});

test("a camera redraw leaves the bounds outline alone", () => {
  const { engine, backend } = makeEngine();
  engine.start();
  engine.setAuthoredBounds({ width: 4, height: 4 });
  engine.setViewport(300, 200);
  engine.applyCamera();
  expect(backend.boundsOutline).toHaveLength(4);
});

test("snap delegates to the active grid; setGrid changes it", () => {
  const { engine } = makeEngine(); // square / 100
  expect(engine.snap({ x: 140, y: 160 })).toEqual({ x: 150, y: 150 });
  engine.setGrid({ kind: "square", size: 50 });
  expect(engine.snap({ x: 140, y: 160 })).toEqual({ x: 125, y: 175 });
});

test("setSnapEnabled(false) makes snap identity; true restores the active grid's snap", () => {
  const { engine } = makeEngine(); // square / 100
  expect(engine.snap({ x: 140, y: 160 })).toEqual({ x: 150, y: 150 }); // default: enabled
  engine.setSnapEnabled(false);
  expect(engine.snap({ x: 140, y: 160 })).toEqual({ x: 140, y: 160 }); // identity
  engine.setSnapEnabled(true);
  expect(engine.snap({ x: 140, y: 160 })).toEqual({ x: 150, y: 150 }); // restored
});

test("setSnapMode('vertex') routes the single snap chokepoint through snapVertex; every ctx.scene.snap caller inherits it", () => {
  const { engine } = makeEngine(); // square / 100
  expect(engine.snap({ x: 140, y: 160 })).toEqual({ x: 150, y: 150 }); // default: center mode
  engine.setSnapMode("vertex");
  expect(engine.snap({ x: 140, y: 160 })).toEqual({ x: 100, y: 200 }); // nearest vertex
  engine.setSnapMode("center");
  expect(engine.snap({ x: 140, y: 160 })).toEqual({ x: 150, y: 150 }); // back to cell centers
});

test("setSnapMode('edge') routes the single snap chokepoint through snapEdge", () => {
  const { engine } = makeEngine(); // square / 100
  engine.setSnapMode("edge");
  expect(engine.snap({ x: 140, y: 170 })).toEqual({ x: 140, y: 200 }); // nearest edge point, not a corner
  engine.setSnapEnabled(false);
  expect(engine.snap({ x: 140, y: 170 })).toEqual({ x: 140, y: 170 }); // snap-off stays identity
  engine.setSnapEnabled(true);
  engine.setSnapMode("center");
  expect(engine.snap({ x: 140, y: 170 })).toEqual({ x: 150, y: 150 }); // back to cell centers
});

describe("camera pan-to", () => {
  /** An engine over a 800x600 viewport, with a reduced-motion switch and a token at (1000,500). */
  function makePanEngine(reducedMotion: boolean) {
    const store = new DocumentStore();
    const backend = new MockBackend();
    const engine = new RenderEngine({
      store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
      performance: () => ({ ...PRESETS.quality, reducedMotion }),
    });
    store.applyCommand(tokenCmd(1, "tok1", 1000));
    engine.setViewport(800, 600);
    engine.start();
    return { engine, backend };
  }
  /** The scene point at the viewport center, per the camera transform the backend last received. */
  const centerOf = (backend: MockBackend) => ({
    x: (400 - backend.camera!.x) / backend.camera!.scale,
    y: (300 - backend.camera!.y) / backend.camera!.scale,
  });

  it("panToPoint tweens the camera across ticker frames and lands on the point", () => {
    const { engine, backend } = makePanEngine(false);
    engine.setAnimation({ speedCellsPerSec: 6, easing: "linear" });
    engine.panToPoint(2000, 300, { durationMs: 400 });
    backend.runTicker(200);
    expect(centerOf(backend).x).toBeCloseTo(1200); // halfway from 400 to 2000, linear
    backend.runTicker(200);
    expect(centerOf(backend).x).toBeCloseTo(2000);
    expect(centerOf(backend).y).toBeCloseTo(300);
  });

  it("panToPoint reuses the resolved token-move easing: easeInOut trails linear early in the tween", () => {
    const eased = makePanEngine(false);
    eased.engine.setAnimation({ speedCellsPerSec: 6, easing: "easeInOut" });
    eased.engine.panToPoint(2000, 300, { durationMs: 400 });
    eased.backend.runTicker(100);
    expect(centerOf(eased.backend).x).toBeGreaterThan(400); // the tween has started
    expect(centerOf(eased.backend).x).toBeLessThan(400 + 1600 * 0.25);
  });

  it("panToToken follows the token's live position and ends on it", () => {
    const { engine, backend } = makePanEngine(false);
    engine.setAnimation({ speedCellsPerSec: 6, easing: "linear" });
    engine.panToToken("tok1", { durationMs: 400 });
    backend.runTicker(400);
    expect(centerOf(backend).x).toBeCloseTo(1000);
    expect(centerOf(backend).y).toBeCloseTo(0);
  });

  it.each([false, true])("panToToken with flash highlights the token for a fixed time then clears it, reduced motion %s", (reducedMotion) => {
    vi.useFakeTimers();
    try {
      const { engine, backend } = makePanEngine(reducedMotion);
      const highlighted = () => (backend.tokens.get("tok1")!.fx ?? []).some((f) => f.kind === "highlight");
      expect(highlighted()).toBe(false);
      engine.panToToken("tok1", { flash: true });
      expect(highlighted()).toBe(true);
      vi.advanceTimersByTime(1400);
      expect(highlighted()).toBe(true);
      vi.advanceTimersByTime(200);
      expect(highlighted()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("panToToken without flash adds no highlight", () => {
    const { engine, backend } = makePanEngine(false);
    engine.panToToken("tok1");
    expect(backend.tokens.get("tok1")!.fx ?? []).toEqual([]);
  });

  it("panToToken on an untracked token leaves the camera alone", () => {
    const { engine, backend } = makePanEngine(false);
    const before = { ...backend.camera! };
    engine.panToToken("nobody");
    backend.runTicker(500);
    expect(backend.camera).toEqual(before);
  });

  it("reduced motion snaps the camera immediately, with no ticker frame needed", () => {
    const { engine, backend } = makePanEngine(true);
    engine.panToPoint(2000, 300);
    expect(centerOf(backend).x).toBeCloseTo(2000);
    expect(centerOf(backend).y).toBeCloseTo(300);
  });

  it("onCameraApplied reports the scene point at the viewport center on start and after a pan", () => {
    const centers: Array<{ x: number; y: number }> = [];
    const store = new DocumentStore();
    const backend = new MockBackend();
    const engine = new RenderEngine({
      store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
      performance: () => ({ ...PRESETS.quality, reducedMotion: true }),
      onCameraApplied: (c) => centers.push(c),
    });
    engine.setViewport(800, 600);
    engine.start();
    expect(centers.at(-1)).toEqual({ x: 400, y: 300 });
    engine.panToPoint(2000, 700);
    expect(centers.at(-1)).toEqual({ x: 2000, y: 700 });
  });

  it("onTransformApplied reports the applied camera transform on start, after a pan and after a zoom", () => {
    const transforms: Array<{ x: number; y: number; scale: number }> = [];
    const store = new DocumentStore();
    const backend = new MockBackend();
    const engine = new RenderEngine({
      store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
      performance: () => ({ ...PRESETS.quality, reducedMotion: true }),
      onTransformApplied: (t) => transforms.push(t),
    });
    engine.setViewport(800, 600);
    engine.start();
    expect(transforms.at(-1)).toEqual(backend.camera);
    engine.panToPoint(2000, 700);
    expect(transforms.at(-1)).toEqual(backend.camera);
    expect(transforms.at(-1)?.x).not.toBe(0);
    engine.camera.zoomAt(2, 0, 0);
    engine.applyCamera();
    expect(transforms.at(-1)?.scale).toBe(2);
    expect(transforms.at(-1)).toEqual(backend.camera);
  });

  it("a user pan mid-tween cancels the pan", () => {
    const { engine, backend } = makePanEngine(false);
    engine.panToPoint(2000, 300, { durationMs: 400 });
    backend.runTicker(100);
    expect(centerOf(backend).x).toBeGreaterThan(400); // the pan was under way
    engine.dispatchPointerDown({ x: 0, y: 0 }, { pointerId: 1 } as PointerEvent);
    engine.dispatchPointerMove({ x: 10, y: 0 }, { pointerId: 1 } as PointerEvent);
    const held = { ...backend.camera! };
    backend.runTicker(300);
    expect(backend.camera).toEqual(held);
  });
});

test("the snap mode is orthogonal to setSnapEnabled: a snap-off scene stays identity under vertex mode", () => {
  const { engine } = makeEngine(); // square / 100
  engine.setSnapMode("vertex");
  engine.setSnapEnabled(false);
  expect(engine.snap({ x: 140, y: 160 })).toEqual({ x: 140, y: 160 }); // identity, mode irrelevant
  engine.setSnapEnabled(true);
  expect(engine.snap({ x: 140, y: 160 })).toEqual({ x: 100, y: 200 }); // mode applies again
});

test("a second pointer mid-gesture is ignored (single-pointer dispatch)", () => {
  const { backend, engine } = makeEngine();
  engine.setViewport(300, 200);
  engine.start();
  // Pointer 1 starts a camera pan.
  engine.dispatchPointerDown({ x: 0, y: 0 }, { pointerId: 1 } as PointerEvent);
  // Pointer 2 (a second finger) must not hijack the gesture or pan the camera.
  engine.dispatchPointerDown({ x: 100, y: 0 }, { pointerId: 2 } as PointerEvent);
  engine.dispatchPointerMove({ x: 200, y: 0 }, { pointerId: 2 } as PointerEvent);
  expect(backend.camera!.x).toBe(0); // only pointer 1 owns the gesture; no pan from p2
  // Pointer 1 still drives the pan.
  engine.dispatchPointerMove({ x: 40, y: 0 }, { pointerId: 1 } as PointerEvent);
  expect(backend.camera!.x).toBe(40);
});

test("switching the active tool releases the dragging latch", () => {
  const { store, backend, engine } = makeEngine();
  engine.start();
  store.applyCommand(tokenCmd(1, "t1", 0));
  engine.setDraggingToken("t1");
  engine.setActiveTool(null); // a tool swap must clear the latch
  // With dragging cleared, a move now tweens (does not snap to the new position).
  store.applyCommand({ seq: 2, world_id: "w1", author: "a", ts: 0, ops: [{ op: "update", doc_id: "t1", changes: [{ path: "/engine/x", old: 0, new: 100 }] }] });
  expect(backend.tokens.get("t1")!.x).toBeLessThan(100);
});

test("setDraggingToken makes a moved token snap instead of tween", () => {
  const { store, backend, engine } = makeEngine();
  engine.start();
  store.applyCommand(tokenCmd(1, "t1", 0));
  engine.setDraggingToken("t1");
  store.applyCommand({ seq: 2, world_id: "w1", author: "a", ts: 0, ops: [{ op: "update", doc_id: "t1", changes: [{ path: "/engine/x", old: 0, new: 100 }] }] });
  expect(backend.tokens.get("t1")!.x).toBe(100); // snapped, no tween lag
});

test("renders documents from an optimistic source (predicted, unconfirmed)", () => {
  const oc = new OptimisticClient();
  const backend = new MockBackend();
  const engine = new RenderEngine({ store: oc, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 } });
  engine.start();
  // A predicted create with no authoritative command behind it must still render.
  oc.applyIntent("i1", [{ op: "create", doc: {
    id: "t1", scope: { kind: "world", world_id: "w1" }, doc_type: "token", schema_version: 1, name: null,
    source: null, owner: null, permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
    embedded: {}, parent_id: "s1", engine: { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "i1" }, actor_id: null, overrides: null, face: null }, system: {}, created_at: 0, updated_at: 0,
  } }]);
  expect(backend.tokens.has("t1")).toBe(true);
});

test("start renders existing drawing and template docs", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const engine = new RenderEngine({ store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 } });
  store.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [
      { op: "create", doc: { id: "d1", scope: { kind: "world", world_id: "w1" }, doc_type: "drawing", schema_version: 1, name: null, source: null, owner: null, permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null }, embedded: {}, parent_id: "s1", engine: { shape: { kind: "freehand", points: [0, 0, 5, 5] }, stroke: { color: "#fff", width: 1 }, fill: null }, system: {}, created_at: 0, updated_at: 0 } },
      { op: "create", doc: { id: "tm1", scope: { kind: "world", world_id: "w1" }, doc_type: "template", schema_version: 1, name: null, source: null, owner: null, permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null }, embedded: {}, parent_id: "s1", engine: { shape: { kind: "circle", x: 0, y: 0, size: 10, direction: 0, angle: null, width: null }, color: "#3388ff" }, system: {}, created_at: 0, updated_at: 0 } },
    ],
  });
  engine.start();
  expect(backend.shapes.has("d1")).toBe(true);
  expect(backend.shapes.has("tm1")).toBe(true);
});

/** A store holding scene `s1` (walls flag as given) and one wall parented to it, with an engine viewing it. */
function wallsHarness(wallsVisible: boolean | null | undefined): { store: DocumentStore; backend: MockBackend; engine: RenderEngine } {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const engine = new RenderEngine({ store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 }, viewedSceneId: () => "s1" });
  const scene = buildSceneDoc("w1", wallsVisible === undefined ? {} : { wallsVisible }, "s1");
  store.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [
      { op: "create", doc: scene },
      { op: "create", doc: { id: "wl1", scope: { kind: "world", world_id: "w1" }, doc_type: "wall", schema_version: 1, name: null, source: null, owner: null, permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null }, embedded: {}, parent_id: "s1", engine: { seg: { x1: 0, y1: 0, x2: 50, y2: 50 }, blocksSight: true, blocksMove: true, blocksLight: true }, system: {}, created_at: 0, updated_at: 0 } },
    ],
  });
  engine.start();
  return { store, backend, engine };
}

test("walls draw only when the scene's wallsVisible is true", () => {
  expect(wallsHarness(true).backend.shapes.get("wl1")?.layer).toBe("walls");
  expect(wallsHarness(false).backend.shapes.has("wl1")).toBe(false);
  expect(wallsHarness(null).backend.shapes.has("wl1")).toBe(false);
  expect(wallsHarness(undefined).backend.shapes.has("wl1")).toBe(false);
});

test("a tool that reveals walls draws them while active and hides them again on a swap", () => {
  const { backend, engine } = wallsHarness(false);
  engine.setActiveTool(noopTool({ revealsWalls: true }));
  expect(backend.shapes.has("wl1")).toBe(true);
  engine.setActiveTool(noopTool());
  expect(backend.shapes.has("wl1")).toBe(false);
  engine.setActiveTool(noopTool({ revealsWalls: true }));
  engine.setActiveTool(null);
  expect(backend.shapes.has("wl1")).toBe(false);
});

test("turning wallsVisible on or off in the scene document redraws the walls", () => {
  const { store, backend } = wallsHarness(false);
  expect(backend.shapes.has("wl1")).toBe(false);
  store.applyCommand({ seq: 2, world_id: "w1", author: "a", ts: 0, ops: [{ op: "update", doc_id: "s1", changes: [{ path: "/engine/wallsVisible", old: false, new: true }] }] });
  expect(backend.shapes.has("wl1")).toBe(true);
  store.applyCommand({ seq: 3, world_id: "w1", author: "a", ts: 0, ops: [{ op: "update", doc_id: "s1", changes: [{ path: "/engine/wallsVisible", old: true, new: false }] }] });
  expect(backend.shapes.has("wl1")).toBe(false);
});

test("a scene that hides its walls still draws its door walls, in the style of any wall, and no plain wall", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const engine = new RenderEngine({ store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 }, viewedSceneId: () => "s1" });
  const wall = (id: string, door: string | null): WireDocument => ({ id, scope: { kind: "world", world_id: "w1" }, doc_type: "wall", schema_version: 1, name: null, source: null, owner: null, permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null }, embedded: {}, parent_id: "s1", engine: { seg: { x1: 0, y1: 0, x2: 50, y2: 50 }, blocksSight: true, blocksMove: true, blocksLight: true, ...(door ? { door } : {}) }, system: {}, created_at: 0, updated_at: 0 });
  store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: buildSceneDoc("w1", {}, "s1") }, { op: "create", doc: wall("plain", null) }, { op: "create", doc: wall("door", "closed") }] });
  engine.start();
  const wallShapes = (): string[] => [...backend.shapes].filter(([, s]) => s.layer === "walls").map(([id]) => id).sort();
  expect(wallShapes()).toEqual(["door", "door#edge"]);
  expect(backend.shapes.get("door")?.stroke).toEqual({ color: 0xe0a23b, width: 4 });
  engine.setActiveTool(noopTool({ revealsWalls: true }));
  expect(wallShapes()).toEqual(["door", "door#edge", "plain", "plain#edge"]);
  engine.setActiveTool(noopTool());
  expect(wallShapes()).toEqual(["door", "door#edge"]);
});

test("start renders existing wall docs into the walls layer", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  const engine = new RenderEngine({ store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 }, viewedSceneId: () => "s1" });
  store.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create", doc: buildSceneDoc("w1", { wallsVisible: true }, "s1") }, { op: "create", doc: { id: "wl1", scope: { kind: "world", world_id: "w1" }, doc_type: "wall", schema_version: 1, name: null, source: null, owner: null, permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null }, embedded: {}, parent_id: "s1", engine: { seg: { x1: 0, y1: 0, x2: 50, y2: 50 }, blocksSight: true, blocksMove: true, blocksLight: true }, system: {}, created_at: 0, updated_at: 0 } }],
  });
  engine.start();
  expect(backend.shapes.get("wl1")?.layer).toBe("walls");
});

test("previewOverlay / clearOverlay forward to the backend", () => {
  const { backend, engine } = makeEngine();
  engine.previewOverlay([{ points: [0, 0, 5, 5], closed: false, stroke: { color: 0, width: 1 }, fill: null }]);
  expect(backend.overlay).toHaveLength(1);
  engine.clearOverlay();
  expect(backend.overlay).toHaveLength(0);
});

test("gridDistance delegates to the grid; drawMeasure/clearMeasure forward", () => {
  const { backend, engine } = makeEngine(); // square / 100
  expect(engine.gridDistance({ x: 0, y: 0 }, { x: 250, y: 0 })).toBe(2);
  engine.drawMeasure({ x: 0, y: 0 }, { x: 10, y: 0 }, "1");
  expect(backend.measure).toEqual({ from: { x: 0, y: 0 }, to: { x: 10, y: 0 }, label: "1" });
  engine.clearMeasure();
  expect(backend.measure).toBeNull();
});

test("drawMeasure calls the onMeasureDrawn observability hook with the drawn label", () => {
  const store = new DocumentStore();
  const assets = new AssetResolver();
  const backend = new MockBackend();
  const labels: string[] = [];
  const engine = new RenderEngine({
    store, assets, backend, grid: { kind: "square", size: 100 },
    onMeasureDrawn: (label) => labels.push(label),
  });
  engine.drawMeasure({ x: 0, y: 0 }, { x: 10, y: 0 }, "10 ft over budget");
  expect(labels).toEqual(["10 ft over budget"]);
});

test("setActiveTool discards an in-progress preview overlay (mid-gesture tool swap)", () => {
  const { backend, engine } = makeEngine();
  engine.previewOverlay([{ points: [0, 0, 5, 5], closed: false, stroke: null, fill: null }]);
  expect(backend.overlay).toHaveLength(1);
  engine.setActiveTool(null);
  expect(backend.overlay).toHaveLength(0);
});

test("setActiveTool also clears a stranded measure overlay", () => {
  const { backend, engine } = makeEngine();
  engine.drawMeasure({ x: 0, y: 0 }, { x: 10, y: 0 }, "1");
  expect(backend.measure).not.toBeNull();
  engine.setActiveTool(null);
  expect(backend.measure).toBeNull();
});

test("registerLayerFilter forwards to the backend and disposes", () => {
  const backend = new MockBackend();
  const engine = new RenderEngine({ store: new DocumentStore(), assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 } });
  const filter = {};
  const dispose = engine.registerLayerFilter("tokens", filter);
  expect(backend.filters).toEqual([{ layerId: "tokens", filter }]);
  dispose();
  expect(backend.filters).toEqual([]);
});

test("the lighting layer is in the core z-order between templates and mask", () => {
  const { backend, engine } = makeEngine();
  engine.start();
  const li = backend.layers.indexOf("lighting");
  expect(li).toBeGreaterThan(backend.layers.indexOf("templates"));
  expect(li).toBeLessThan(backend.layers.indexOf("mask"));
});

test("applying a derived frame drives the lighting overlay; GM clears it", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
  });
  engine.start();
  store.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create", doc: {
      id: "s1", scope: { kind: "world", world_id: "w1" }, doc_type: "scene", schema_version: 1, name: null,
      source: null, owner: null,
      permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
      embedded: {}, parent_id: null, engine: { grid: { kind: "square", size: 100, distance: null }, background: null, bounds: null, snapToGrid: null, vision: null, lighting: null }, system: {}, created_at: 0, updated_at: 0,
    } }],
  });
  onUpdate({ payload: {
    mode: "masked", polygons: [], bands: [{ name: "bright", min: 0.67 }, { name: "dim", min: 0.34 }, { name: "dark", min: 0 }],
    renderHints: [{ kind: "desaturate" }], lit: [{ scene: "s1", cell: 100, cells: [0, 0, 2, 0, 0] }],
  }, computedAtSeq: 1 });
  backend.tick?.(1000); // settle the fade
  expect(backend.lighting!.cells.length).toBe(1);
  expect(backend.lighting!.cells[0].desaturate).toBe(true);

  onUpdate({ payload: { mode: "all" }, computedAtSeq: 2 });
  backend.tick?.(1000);
  expect(backend.lighting!.cells).toEqual([]); // GM → no overlay
});

test("toLighting narrows tagged renderHints entries and reads a bare string entry as no treatment", () => {
  const store = new DocumentStore();
  const engine = new RenderEngine({ store, assets: new AssetResolver(), backend: new MockBackend(), grid: { kind: "square", size: 100 } });
  engine.start();
  store.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create", doc: {
      id: "s1", scope: { kind: "world", world_id: "w1" }, doc_type: "scene", schema_version: 1, name: null,
      source: null, owner: null,
      permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
      embedded: {}, parent_id: null, engine: { grid: { kind: "square", size: 100, distance: null }, background: null, bounds: null, snapToGrid: null, vision: null, lighting: null }, system: {}, created_at: 0, updated_at: 0,
    } }],
  });
  const input = engine.toLightingForTest({
    mode: "masked", bands: [], lit: [{ scene: "s1", cell: 100, cells: [] }],
    renderHints: [{ kind: "colorWash", color: "#00aa00", opacity: 0.25 }, "desaturate", { kind: "custom", treatment: "t", params: { x: 1 } }],
  });
  expect(input!.hints).toEqual([
    { kind: "colorWash", color: "#00aa00", opacity: 0.25 },
    { kind: "none" },
    { kind: "custom", treatment: "t", params: { x: 1 } },
  ]);
});

test("lighting is applied eagerly on a deferred fog frame; fog flush does not restart the fade", () => {
  // Guards the eager-once design: lighting (cosmetic) must not wait behind the fog watermark.
  // When fog is deferred (computedAtSeq > store.appliedSeq), lighting must already be applied.
  // When the store advances and fog flushes, lighting must NOT receive a second setTarget call
  // (which would reset prev+elapsed and cause a visible stutter).
  const store = new DocumentStore();
  const backend = new MockBackend();
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
  });
  engine.start();
  store.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create", doc: {
      id: "s1", scope: { kind: "world", world_id: "w1" }, doc_type: "scene", schema_version: 1, name: null,
      source: null, owner: null,
      permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
      embedded: {}, parent_id: null, engine: { grid: { kind: "square", size: 100, distance: null }, background: null, bounds: null, snapToGrid: null, vision: null, lighting: null }, system: {}, created_at: 0, updated_at: 0,
    } }],
  });
  // Send a masked frame at seq=5 (store is at seq=1 → fog deferred, computedAtSeq 5 > 1).
  onUpdate({ payload: {
    mode: "masked", polygons: [], bands: [{ name: "bright", min: 0.67 }],
    renderHints: [],
    lit: [{ scene: "s1", cell: 100, cells: [3, 4, 0, 0, 0] }],
  }, computedAtSeq: 5 });
  // Lighting must already be applied (eager), even though fog is deferred.
  backend.tick?.(1000); // settle the lighting fade
  expect(backend.lighting!.cells.length).toBe(1); // lighting overlay present
  expect(backend.lighting!.cells[0]).toMatchObject({ i: 3, j: 4 });
  // Fog is still deferred — visibility not yet applied.
  expect(backend.visibility).toBeNull();
  // Advance the store past seq=5 so the fog flushes.
  store.applyCommand({
    seq: 5, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create", doc: {
      id: "d5", scope: { kind: "world", world_id: "w1" }, doc_type: "scene", schema_version: 1, name: null,
      source: null, owner: null,
      permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
      embedded: {}, parent_id: null, engine: { grid: { kind: "square", size: 100, distance: null }, background: null, bounds: null, snapToGrid: null, vision: null, lighting: null }, system: {}, created_at: 0, updated_at: 0,
    } }],
  });
  // Fog is now flushed.
  expect(backend.visibility).not.toBeNull();
  // Lighting cells must be unchanged: flush must NOT have called setTarget again (no fade restart).
  expect(backend.lighting!.cells.length).toBe(1);
  expect(backend.lighting!.cells[0]).toMatchObject({ i: 3, j: 4 });
});

function makeEngineWithToken(id: string, pos: { x: number; y: number }) {
  const { store, backend, engine } = makeEngine();
  store.applyCommand(tokenCmd(1, id, pos.x));
  return { store, backend, engine };
}

test("animateAlongPath forwards to the token view (SceneToolHost seam)", () => {
  const { engine, backend } = makeEngineWithToken("tok1", { x: 0, y: 0 }); // mirror existing engine test setup
  engine.setGrid({ kind: "square", size: 100 });
  engine.setAnimation({ speedCellsPerSec: 6, easing: "linear" });
  engine.start();
  engine.animateAlongPath("tok1", [[0, 0], [300, 0]]);
  backend.runTicker(500); // advance the injected ticker by 500ms
  expect(backend.lastTokenX("tok1")).toBeCloseTo(300, 0);
});

test("an anchored region rides its carrier's move animation, frame by frame, not only at the end", () => {
  const { store, engine, backend } = makeEngineWithToken("tok1", { x: 0, y: 0 });
  const region = {
    ...tokenCmd(2, "r1", 0).ops[0].doc,
    doc_type: "region",
    engine: {
      shape: { kind: "circle", points: [0, 0, 50] }, behavior: "terrain", cost: 1, cost_by_tag: {}, enabled: true,
      triggers: [], elevation: null, ambient_override: null, occludes: null,
      anchor: { token: "tok1", include_carrier: false, follow_rotation: false },
    },
  };
  store.applyCommand({ seq: 2, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: region }] });
  engine.setGrid({ kind: "square", size: 100 });
  engine.setAnimation({ speedCellsPerSec: 6, easing: "linear" });
  engine.start();
  const centreX = () => {
    const xs = backend.shapes.get("r1")!.points.filter((_, i) => i % 2 === 0);
    return (Math.min(...xs) + Math.max(...xs)) / 2;
  };
  expect(centreX()).toBeCloseTo(0, 5);
  engine.animateAlongPath("tok1", [[0, 0], [300, 0]]);
  backend.runTicker(100);
  const mid = backend.lastTokenX("tok1");
  expect(mid).toBeGreaterThan(0);
  expect(mid).toBeLessThan(300);
  // The region sits where the token's tween currently is. Fails if the engine's ticker stops
  // calling `RegionView.tick` or the view stops reading the token's live transform.
  expect(centreX()).toBeCloseTo(mid, 5);
  backend.runTicker(500);
  expect(centreX()).toBeCloseTo(300, 0);
});

// Invariant: a hex `RenderEngine` must time a token tween against `Grid.worldUnitsPerCell()`
// (the per-step distance, `size * sqrt(3)`), not `GridSpec.size` (the indexing scale/outer
// radius) — the two coincide on square grids, so a square-fixture tween test cannot distinguish
// them however it is worded. This exercises the constructor's own
// `this.tokens.setWorldUnitsPerCell(this.grid.worldUnitsPerCell())` call, the site where the grid
// kind is consumed to resolve which scale reaches the animator (an isolated `Grid`/`TokenAnimator`
// unit test proves neither unit's own arithmetic — only whether the correct value reaches the
// animator through this wiring).
test("a hex RenderEngine times a token tween against worldUnitsPerCell, not size", () => {
  const store = new DocumentStore();
  const assets = new AssetResolver();
  const backend = new MockBackend();
  const engine = new RenderEngine({ store, assets, backend, grid: { kind: "hex", size: 100 } });
  store.applyCommand(tokenCmd(1, "tok1", 0));
  engine.start();
  const worldUnitsPerCell = 100 * Math.sqrt(3); // the true per-step distance for a hex of size 100
  engine.animateAlongPath("tok1", [[0, 0], [worldUnitsPerCell, 0]]); // exactly one cell step
  // Correct duration: 1 cell / 6 cells-per-sec * 1000 ≈ 166.67ms, so the tween is complete by
  // 200ms. Dividing by `size` (100) instead computes ~1.732 cells ≈ 288.7ms duration — still
  // short of the target at 200ms — which is what distinguishes the two.
  backend.runTicker(200);
  expect(backend.lastTokenX("tok1")).toBeCloseTo(worldUnitsPerCell, 5);
});

test("animateSamples' moverVision progressively sweeps the fog, reverting to derived vision on completion", () => {
  const store = new DocumentStore();
  store.applyCommand(sceneCmd(1, "s1"));
  const backend = new MockBackend();
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
  });
  engine.start();
  // Baseline derived (subscription) vision: a small polygon.
  onUpdate({ payload: { mode: "masked", polygons: [{ scene: "s1", points: [0, 0, 10, 0, 10, 10] }] }, computedAtSeq: 1 });
  expect(backend.visibility).toEqual({ mode: "masked", visible: [{ points: [0, 0, 10, 0, 10, 10] }], explored: [], perceived: [] });

  // Mover's own MoveStream: two moverVision samples, small polygon → larger polygon.
  engine.animateSamples(
    "tok1",
    [{ tMs: 0, pos: [0, 0] }, { tMs: 500, pos: [100, 0] }],
    1000,
    0,
    () => 0,
    [
      { tMs: 0, polygons: [[[0, 0], [20, 0], [20, 20]]] },
      { tMs: 500, polygons: [[[0, 0], [50, 0], [50, 50]]] },
    ],
  );
  // At clock 0, the first (small) moverVision sample feeds the fog.
  expect(backend.visibility).toEqual({ mode: "masked", visible: [{ points: [0, 0, 20, 0, 20, 20] }], explored: [], perceived: [] });

  // Advance the clock past the second sample's tMs (500 < 1000, animation still in flight).
  backend.runTicker(500);
  expect(backend.visibility).toEqual({ mode: "masked", visible: [{ points: [0, 0, 50, 0, 50, 50] }], explored: [], perceived: [] });

  // Animation completes (elapsed reaches durationMs): fog reverts to the last derived vision.
  backend.runTicker(500);
  expect(backend.visibility).toEqual({ mode: "masked", visible: [{ points: [0, 0, 10, 0, 10, 10] }], explored: [], perceived: [] });
});

test("animateSamples with no moverVision (observer) leaves the fog untouched", () => {
  const store = new DocumentStore();
  store.applyCommand(sceneCmd(1, "s1"));
  const backend = new MockBackend();
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
  });
  engine.start();
  onUpdate({ payload: { mode: "masked", polygons: [{ scene: "s1", points: [0, 0, 10, 0, 10, 10] }] }, computedAtSeq: 1 });
  const before = backend.visibility;
  engine.animateSamples("tok1", [{ tMs: 0, pos: [0, 0] }, { tMs: 500, pos: [100, 0] }], 1000, 0, () => 0, null);
  expect(backend.visibility).toEqual(before);
  backend.runTicker(1000);
  expect(backend.visibility).toEqual(before);
});

test("a single in-flight sweep cross-fades the fog between consecutive samples (no snap)", () => {
  // Strictly between two sample tMs (not at a boundary), the compositor blends rather than
  // snapping: the mock backend records the (from, to, factor) triple, factor advancing 0→1
  // as the clock moves across the [0, 500) interval.
  const store = new DocumentStore();
  store.applyCommand(sceneCmd(1, "s1"));
  const backend = new MockBackend();
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
  });
  engine.start();
  onUpdate({ payload: { mode: "masked", polygons: [{ scene: "s1", points: [0, 0, 10, 0, 10, 10] }] }, computedAtSeq: 1 });

  engine.animateSamples(
    "tok1",
    [{ tMs: 0, pos: [0, 0] }, { tMs: 500, pos: [100, 0] }],
    1000,
    0,
    () => 0,
    [
      { tMs: 0, polygons: [[[0, 0], [20, 0], [20, 20]]] },
      { tMs: 500, polygons: [[[0, 0], [50, 0], [50, 50]]] },
    ],
  );
  // Immediately (elapsed 0, exactly tCur): factor 0, fully the first sample.
  expect(backend.visibilityBlend).toEqual({
    from: { mode: "masked", visible: [{ points: [0, 0, 20, 0, 20, 20] }], explored: [], perceived: [] },
    to: { mode: "masked", visible: [{ points: [0, 0, 50, 0, 50, 50] }], explored: [], perceived: [] },
    factor: 0,
  });

  // Advance 200ms into the [0,500) interval: factor 0.4, still blending toward the next sample.
  backend.runTicker(200);
  expect(backend.visibilityBlend?.factor).toBeCloseTo(0.4);
  expect(backend.visibilityBlend?.from.visible).toEqual([{ points: [0, 0, 20, 0, 20, 20] }]);
  expect(backend.visibilityBlend?.to.visible).toEqual([{ points: [0, 0, 50, 0, 50, 50] }]);

  // At exactly tMs=500 there is no further "next" sample (only two total): the sweep falls
  // back to the plain snap, clearing any stale blend record.
  backend.runTicker(300);
  expect(backend.visibility).toEqual({ mode: "masked", visible: [{ points: [0, 0, 50, 0, 50, 50] }], explored: [], perceived: [] });
});

test("a concurrent derived frame does not clobber an in-flight vision-sweep (no flicker)", () => {
  // A move commit's own server-recomputed vision broadcast (or any other scene update) arriving
  // WHILE the sweep animation plays must not clobber the sweep's progressive polygon with the
  // derived one — that would flicker until the next tick reasserts the sweep.
  const store = new DocumentStore();
  store.applyCommand(sceneCmd(1, "s1"));
  const backend = new MockBackend();
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
  });
  engine.start();
  onUpdate({ payload: { mode: "masked", polygons: [{ scene: "s1", points: [0, 0, 10, 0, 10, 10] }] }, computedAtSeq: 1 });

  engine.animateSamples(
    "tok1", [{ tMs: 0, pos: [0, 0] }, { tMs: 500, pos: [100, 0] }], 1000, 0, () => 0,
    [{ tMs: 0, polygons: [[[0, 0], [20, 0], [20, 20]]] }],
  );
  expect(backend.visibility).toEqual({ mode: "masked", visible: [{ points: [0, 0, 20, 0, 20, 20] }], explored: [], perceived: [] });

  // Bump the store to seq 2 so the seq-2 derived frame below applies IMMEDIATELY (not deferred
  // behind the appliedSeq watermark) — isolates the sweep-suppression behavior under test.
  store.applyCommand(tokenCmd(2, "tokX", 0));
  // A new derived (subscription) frame arrives mid-sweep, at a higher seq — normally this would
  // re-render immediately, but a sweep is in flight so the compositor must not be touched yet.
  onUpdate({ payload: { mode: "masked", polygons: [{ scene: "s1", points: [0, 0, 99, 0, 99, 99] }] }, computedAtSeq: 2 });
  expect(backend.visibility).toEqual({ mode: "masked", visible: [{ points: [0, 0, 20, 0, 20, 20] }], explored: [], perceived: [] }); // unchanged: still the sweep

  // The sweep completes: reverts to the LATEST derived vision (the seq=2 frame), not a stale one.
  backend.runTicker(1000);
  expect(backend.visibility).toEqual({ mode: "masked", visible: [{ points: [0, 0, 99, 0, 99, 99] }], explored: [], perceived: [] });
});

test("animateSamples' moverVision seeds a server-aligned catch-up mid-sample (startServerMs in the past)", () => {
  // Mirrors the "catch-up: jumps to the server-aligned position when startServerMs is in the
  // past" test — exercises the highest-risk untested path: initialElapsed
  // computed from a non-zero serverNow()-startServerMs delta, not always 0.
  const store = new DocumentStore();
  store.applyCommand(sceneCmd(1, "s1"));
  const backend = new MockBackend();
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
  });
  engine.start();
  onUpdate({ payload: { mode: "masked", polygons: [{ scene: "s1", points: [0, 0, 10, 0, 10, 10] }] }, computedAtSeq: 1 });

  // startServerMs=1000, serverNow()=1500 → initialElapsed=500 → the sweep must start already
  // seeded at the tMs=500 sample, NOT at tMs=0 (which `initialElapsed: 0` tests never exercise).
  engine.animateSamples(
    "tok1",
    [{ tMs: 0, pos: [0, 0] }, { tMs: 500, pos: [100, 0] }],
    1000,
    1000,
    () => 1500,
    [
      { tMs: 0, polygons: [[[0, 0], [20, 0], [20, 20]]] },
      { tMs: 500, polygons: [[[0, 0], [50, 0], [50, 50]]] },
    ],
  );
  // Applied immediately at call time (before any tick): the mid-sample (tMs=500), not tMs=0.
  expect(backend.visibility).toEqual({ mode: "masked", visible: [{ points: [0, 0, 50, 0, 50, 50] }], explored: [], perceived: [] });
});

test("concurrent sweeps for different tokens do not clobber each other; each settles independently", () => {
  // Guards the keyed (Map<string, …>) sweep state: a second token's sweep must not replace the
  // first's while both are in flight, and each must revert to derived vision only once ITS OWN
  // duration elapses (not when the other's does).
  const store = new DocumentStore();
  store.applyCommand(sceneCmd(1, "s1"));
  const backend = new MockBackend();
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
  });
  engine.start();
  onUpdate({ payload: { mode: "masked", polygons: [{ scene: "s1", points: [0, 0, 10, 0, 10, 10] }] }, computedAtSeq: 1 });

  engine.animateSamples(
    "tokA", [{ tMs: 0, pos: [0, 0] }, { tMs: 500, pos: [100, 0] }], 500, 0, () => 0,
    [{ tMs: 0, polygons: [[[0, 0], [20, 0], [20, 20]]] }],
  );
  // Second token's sweep starts while tokA's is still in flight: both polygons must be present
  // (union), proving tokA's entry was not replaced.
  engine.animateSamples(
    "tokB", [{ tMs: 0, pos: [0, 0] }, { tMs: 1000, pos: [100, 0] }], 1000, 0, () => 0,
    [{ tMs: 0, polygons: [[[100, 100], [120, 100], [120, 120]]] }],
  );
  expect(backend.visibility).toEqual({
    mode: "masked",
    visible: [{ points: [0, 0, 20, 0, 20, 20] }, { points: [100, 100, 120, 100, 120, 120] }],
    explored: [],
    perceived: [],
  });

  // tokA's 500ms sweep completes; tokB's 1000ms sweep is still in flight — the fog must NOT
  // revert to derived vision yet (tokB is still sweeping), only tokA's polygon drops out.
  backend.runTicker(500);
  expect(backend.visibility).toEqual({
    mode: "masked",
    visible: [{ points: [100, 100, 120, 100, 120, 120] }],
    explored: [],
    perceived: [],
  });

  // tokB's sweep also completes: NOW the fog reverts to the last derived vision.
  backend.runTicker(500);
  expect(backend.visibility).toEqual({ mode: "masked", visible: [{ points: [0, 0, 10, 0, 10, 10] }], explored: [], perceived: [] });
});

test("toLighting parses lit cells for the active scene and fails safe", () => {
  const { store, engine } = makeEngine();
  engine.start();
  // Seed an active scene "s1" (mirror the scene-create command in the fog tests).
  store.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create", doc: {
      id: "s1", scope: { kind: "world", world_id: "w1" }, doc_type: "scene", schema_version: 1, name: null,
      source: null, owner: null,
      permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
      embedded: {}, parent_id: null, engine: { grid: { kind: "square", size: 100, distance: null }, background: null, bounds: null, snapToGrid: null, vision: null, lighting: null }, system: {}, created_at: 0, updated_at: 0,
    } }],
  });
  const li = engine.toLightingForTest({
    mode: "masked", bands: [{ name: "bright", min: 0.67 }, { name: "dim", min: 0.34 }, { name: "dark", min: 0 }],
    renderHints: [{ kind: "desaturate" }],
    lit: [
      { scene: "s1", cell: 100, cells: [0, 0, 2, 0, 0] },      // active: dark band, hint "desaturate"
      { scene: "other", cell: 100, cells: [9, 9, 0, 0, -1] },  // other scene: dropped
    ],
  });
  expect(li).not.toBeNull();
  expect(li!.cell).toBe(100);
  expect(li!.cells).toEqual([
    { i: 0, j: 0, band: 2, tint: 0, hint: 0, corners: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] },
  ]);
  expect(li!.hints).toEqual([{ kind: "desaturate" }]);
  expect(li!.bands).toEqual([{ name: "bright", min: 0.67 }, { name: "dim", min: 0.34 }, { name: "dark", min: 0 }]);
  // GM / garbled → null (cosmetic, no overlay).
  expect(engine.toLightingForTest({ mode: "all" })).toBeNull();
  expect(engine.toLightingForTest({ mode: "masked", lit: "garbage" })).toBeNull();
  expect(engine.toLightingForTest(null)).toBeNull();
});

test("toVisibility/toLighting filter polygons/lit groups to the viewed level on the same scene", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
    subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
    viewedLevel: () => "l1",
  });
  engine.start();
  store.applyCommand(sceneCmd(1, "s1"));
  onUpdate({
    payload: {
      mode: "masked",
      polygons: [
        { scene: "s1", level: "l1", points: [0, 0, 10, 0, 10, 10] },
        { scene: "s1", level: "l2", points: [20, 20, 30, 20, 30, 30] },
      ],
      lit: [
        { scene: "s1", level: "l1", cell: 100, cells: [0, 0, 0, 0, -1] },
        { scene: "s1", level: "l2", cell: 100, cells: [5, 5, 0, 0, -1] },
      ],
      bands: [],
      renderHints: [],
    },
    computedAtSeq: 1,
  });
  // Only the "l1"-tagged polygon reaches the fog mask; the "l2" source on the same scene is
  // excluded even though it shares that scene id.
  expect(backend.visibility).toEqual({ mode: "masked", visible: [{ points: [0, 0, 10, 0, 10, 10] }], explored: [], perceived: [] });

  const li = engine.toLightingForTest({
    mode: "masked",
    bands: [],
    renderHints: [],
    lit: [
      { scene: "s1", level: "l1", cell: 100, cells: [0, 0, 0, 0, -1] },
      { scene: "s1", level: "l2", cell: 100, cells: [5, 5, 0, 0, -1] },
    ],
  });
  expect(li).not.toBeNull();
  // The "l2" group's cell (5,5) never reaches the lighting overlay; only "l1"'s (0,0) does.
  expect(li!.cells).toEqual([
    { i: 0, j: 0, band: 0, tint: 0, hint: -1, corners: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] },
  ]);
});

// Regression: on a hex scene the lighting overlay's `lit` cells are also axial (q,r) — this
// pins the axial rasterization at the RenderEngine wiring site (`toLighting` →
// `Lighting.setTarget/apply` → `backend.setLighting`). It builds the engine with `MockBackend`,
// which records the frame but never invokes `PixiBackend`'s paint math, so replacing
// `this.grid.cellVertices(i, j)` in `toLighting` with square indexing fails this test, while
// `PixiBackend.setLighting`'s own paint math is pinned separately by that class's own tests.
test("a masked frame paints a hex scene's lit cell at its true axial position, not a square index", () => {
  const store = new DocumentStore();
  const backend = new MockBackend();
  let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
  const engine = new RenderEngine({
    store, assets: new AssetResolver(), backend, grid: { kind: "hex", size: 100 },
    subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
  });
  engine.start();
  store.applyCommand(sceneCmd(1, "s1"));
  onUpdate({
    payload: {
      mode: "masked", polygons: [], bands: [{ name: "bright", min: 0.67 }, { name: "dark", min: 0 }],
      renderHints: [], lit: [{ scene: "s1", cell: 100, cells: [1, 1, 1, 0, -1] }], // hex axial (q=1, r=1)
    },
    computedAtSeq: 1,
  });
  backend.tick?.(1000); // settle the fade
  const cells = backend.lighting!.cells;
  expect(cells.length).toBe(1);
  const expectedCenterX = 100 * (Math.sqrt(3) * 1 + (Math.sqrt(3) / 2) * 1);
  const expectedCenterY = 100 * 1.5 * 1;
  const corners = cells[0].corners;
  expect(corners.length).toBe(6);
  let cx = 0, cy = 0;
  for (const p of corners) { cx += p.x; cy += p.y; }
  cx /= 6; cy /= 6;
  expect(cx).toBeCloseTo(expectedCenterX, 6);
  expect(cy).toBeCloseTo(expectedCenterY, 6);
  // Witness the bug directly: the square-position formula would have centered this at (100,100).
  expect(cx).not.toBeCloseTo(100, 1);
  expect(cy).not.toBeCloseTo(100, 1);
});

describe("multi-scene render filtering", () => {
  function seed() {
    const store = new DocumentStore();
    store.applyCommand({ seq: 1, world_id: "w1", author: "u", ts: 0, ops: [
      { op: "create", doc: buildSceneDoc("w1", { background: "bgA" }, "sA") },
      { op: "create", doc: buildSceneDoc("w1", { background: "bgB" }, "sB") },
      { op: "create", doc: buildTokenDoc("w1", "sA", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false }, "t-a") },
      { op: "create", doc: buildTokenDoc("w1", "sB", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false }, "t-b") },
    ] });
    return store;
  }

  it("renders only the viewed scene's tokens + background, and re-projects on switch", () => {
    const store = seed();
    let viewed = "sA";
    const backend = new MockBackend();
    const engine = new RenderEngine({ store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 }, viewedSceneId: () => viewed });
    engine.start();
    expect([...backend.tokens.keys()]).toEqual(["t-a"]);
    expect(backend.background?.url).toContain("bgA");

    viewed = "sB";
    engine.reapplyViewedScene();
    expect([...backend.tokens.keys()]).toEqual(["t-b"]);
    expect(backend.background?.url).toContain("bgB");
    engine.destroy();
  });

  it("a deferred scene-A vision frame flushing after a switch to scene B renders scene B's fog, not A's", () => {
    // Fog secrecy across the pendingDerived watermark: a vision frame deferred while viewing scene
    // A must NOT paint scene A's fog holes onto scene B once the store catches up and it flushes.
    // pendingDerived caches the RAW payload and re-filters at flush time against the CURRENT scene.
    const store = seed(); // scenes sA, sB seeded at seq 1 → appliedSeq 1
    let viewed = "sA";
    const backend = new MockBackend();
    let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
    const engine = new RenderEngine({
      store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
      viewedSceneId: () => viewed,
      subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
    });
    engine.start();

    // A masked vision frame for scene sA at seq 5 (store at 1 → deferred into pendingDerived).
    onUpdate({ payload: { mode: "masked", polygons: [{ scene: "sA", points: [0, 0, 10, 0, 10, 10] }] }, computedAtSeq: 5 });
    expect(backend.visibility).toBeNull(); // deferred, not yet applied

    // Switch to scene sB (client-local, no new server frame): reapply re-filters the cached raw
    // payload to sB → the sA polygon is dropped → full fog (fail-closed, no cross-scene hole).
    viewed = "sB";
    engine.reapplyViewedScene();
    expect(backend.visibility).toEqual({ mode: "masked", visible: [], explored: [], perceived: [] });

    // Store advances past seq 5 → the deferred frame flushes. It must re-filter against the CURRENT
    // scene (sB), NOT replay the stale sA-filtered input. Pins: scene B's fog still stands (no sA
    // hole leaking through) once the deferred frame is applied.
    store.applyCommand({
      seq: 5, world_id: "w1", author: "u", ts: 0,
      ops: [{ op: "create", doc: buildSceneDoc("w1", {}, "sC") }],
    });
    expect(backend.visibility).toEqual({ mode: "masked", visible: [], explored: [], perceived: [] });
    engine.destroy();
  });

  it("a stale deferred frame superseded by a later immediate-apply frame is discarded, not re-applied, on flush (no lastAppliedSeq regression)", () => {
    // Frame-ordering monotonicity hole: seq 5 defers behind the watermark, then seq 7 arrives and
    // takes the IMMEDIATE-apply branch (appliedSeq already caught up) without touching the still-set
    // pendingDerived(5) entry. A later flush must discard that stale entry, never regress the mask
    // back to seq 5's payload. `store.appliedSeq` is mutated directly (a plain field on
    // DocumentStore) to isolate RenderEngine's own onSceneFrame/flushPendingDerived contract from
    // DocumentStore's incidental commit-triggers-flush coupling — the engine's watermark logic must
    // hold for any ReadableDocuments whose appliedSeq can advance independently of a flush trigger.
    const store = new DocumentStore();
    const backend = new MockBackend();
    let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
    const engine = new RenderEngine({
      store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
      subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
    });
    engine.start();

    // (a) seq 5 arrives while appliedSeq (0) is behind → deferred into pendingDerived.
    onUpdate({ payload: { mode: "masked", polygons: [{ scene: null, points: [0, 0, 10, 0, 10, 10] }] }, computedAtSeq: 5 });
    expect(backend.visibility).toBeNull(); // deferred, not yet applied

    // (b) appliedSeq catches up to 7 (bypassing store.subscribe's flush trigger — see rationale
    // above); seq 7 then arrives and takes the immediate-apply branch, advancing lastAppliedSeq to 7.
    store.appliedSeq = 7;
    onUpdate({ payload: { mode: "all" }, computedAtSeq: 7 });
    expect(backend.visibility).toEqual({ mode: "all", visible: [], explored: [], perceived: [] });

    // (c) A later store commit (any commit — flushPendingDerived runs on every one) re-checks the
    // still-set pendingDerived(5). It must be discarded (5 <= lastAppliedSeq 7), never applied: the
    // mask must stay at the seq-7 payload, and lastAppliedSeq must not regress to 5.
    store.applyCommand({
      seq: 8, world_id: "w1", author: "a", ts: 0,
      ops: [{ op: "create", doc: buildSceneDoc("w1", {}, "s1") }],
    });
    expect(backend.visibility).toEqual({ mode: "all", visible: [], explored: [], perceived: [] }); // unchanged, not the stale masked payload

    // A genuinely-newer frame at seq 8 must still apply normally afterward (monotonic forward
    // progress is unaffected by the discard).
    onUpdate({ payload: { mode: "masked", polygons: [{ scene: "s1", points: [1, 1, 11, 1, 11, 11] }] }, computedAtSeq: 8 });
    expect(backend.visibility).toEqual({ mode: "masked", visible: [{ points: [1, 1, 11, 1, 11, 11] }], explored: [], perceived: [] });
    engine.destroy();
  });
});

test("the engine renders a token at the footprint lookup it was constructed with, refreshed by reapplyFootprints", () => {
  // The wiring under test is the engine passing its `footprints` accessor down to `TokenView`.
  // The accessor is read per reconcile, so replacing the lookup and calling `reapplyFootprints`
  // repaints without any document change.
  const store = new DocumentStore();
  const backend = new MockBackend();
  let footprints: FootprintLookup = { token: () => ({ w: 173.2, h: 200 }), unit: () => null, level: () => null };
  const engine = new RenderEngine({
    store,
    assets: new AssetResolver(),
    backend,
    grid: { kind: "hex", size: 100 },
    footprints: () => footprints,
  });
  engine.start();
  store.applyCommand(tokenCmd(1, "t1", 0));
  expect(backend.tokens.get("t1")!.w).toBe(173.2);
  expect(backend.tokens.get("t1")!.h).toBe(200);

  footprints = { token: () => ({ w: 346.4, h: 400 }), unit: () => null, level: () => null };
  engine.reapplyFootprints();
  expect(backend.tokens.get("t1")!.w).toBe(346.4);
  expect(backend.tokens.get("t1")!.h).toBe(400);
  engine.destroy();
});

describe("perceived (creature-sense) channel", () => {
  function perceivedEngine(store: DocumentStore, viewed?: () => string | null) {
    const backend = new MockBackend();
    let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
    const engine = new RenderEngine({
      store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
      viewedSceneId: viewed,
      subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
    });
    engine.start();
    return { backend, engine, onUpdate: (f: { payload: unknown; computedAtSeq: number }) => onUpdate(f) };
  }

  it("parses a masked payload's perceived ids, filtered to the viewed scene like polygons", () => {
    const store = new DocumentStore();
    store.applyCommand(sceneCmd(1, "s1"));
    const { backend, onUpdate } = perceivedEngine(store);
    onUpdate({
      payload: {
        mode: "masked", polygons: [],
        perceived: [
          { scene: "s1", tokens: ["t1", "t2"] },
          { scene: "s2", tokens: ["t3"] }, // another scene → filtered out, same rule as polygons
        ],
      },
      computedAtSeq: 1,
    });
    expect(backend.visibility?.perceived).toEqual(["t1", "t2"]);
  });

  it("fails closed to an empty perceived list on a garbled key or non-string ids", () => {
    const store = new DocumentStore();
    store.applyCommand(sceneCmd(1, "s1"));
    const { backend, onUpdate } = perceivedEngine(store, () => "s1");
    onUpdate({ payload: { mode: "masked", polygons: [], perceived: "nope" }, computedAtSeq: 1 });
    expect(backend.visibility?.perceived).toEqual([]);
    // Each later frame needs the store watermark at its seq, or it defers instead of applying.
    store.applyCommand(sceneCmd(2, "sA"));
    onUpdate({ payload: { mode: "masked", polygons: [], perceived: [{ scene: "s1" }] }, computedAtSeq: 2 });
    expect(backend.visibility?.perceived).toEqual([]);
    // Non-string ids are dropped individually; the well-formed id survives.
    store.applyCommand(sceneCmd(3, "sB"));
    onUpdate({ payload: { mode: "masked", polygons: [], perceived: [{ scene: "s1", tokens: [1, null, "t1"] }] }, computedAtSeq: 3 });
    expect(backend.visibility?.perceived).toEqual(["t1"]);
  });

  it("a mode:\"all\" (GM) frame carries no perceived ids, even if the key is present", () => {
    const store = new DocumentStore();
    store.applyCommand(sceneCmd(1, "s1"));
    const { backend, onUpdate } = perceivedEngine(store);
    onUpdate({ payload: { mode: "all", perceived: [{ scene: "s1", tokens: ["t1"] }] }, computedAtSeq: 1 });
    expect(backend.visibility).toEqual({ mode: "all", visible: [], explored: [], perceived: [] });
  });

  it("marks a listed token's spec perceived:true (raised above fog) and restores it when the set empties — no store commit needed", () => {
    const store = new DocumentStore();
    store.applyCommand(sceneCmd(1, "s1"));
    store.applyCommand(tokenCmd(2, "t1", 0));
    store.applyCommand(tokenCmd(3, "t2", 0));
    const { backend, onUpdate } = perceivedEngine(store);
    expect(backend.tokens.get("t1")!.perceived).toBe(false);

    onUpdate({ payload: { mode: "masked", polygons: [], perceived: [{ scene: "s1", tokens: ["t1"] }] }, computedAtSeq: 3 });
    expect(backend.tokens.get("t1")!.perceived).toBe(true);
    expect(backend.tokens.get("t2")!.perceived).toBe(false);

    // A later frame that no longer lists t1 lowers it immediately (applyDerived reconciles the
    // token views; a derived frame carries no document change to trigger one otherwise).
    store.applyCommand(tokenCmd(4, "t3", 0)); // bump the watermark so the seq-4 frame applies
    onUpdate({ payload: { mode: "masked", polygons: [], perceived: [] }, computedAtSeq: 4 });
    expect(backend.tokens.get("t1")!.perceived).toBe(false);
  });

  it("applies a deferred frame's perceived ids on flush-at-watermark", () => {
    const store = new DocumentStore();
    store.applyCommand(sceneCmd(1, "s1"));
    store.applyCommand(tokenCmd(2, "t1", 0));
    const { backend, onUpdate } = perceivedEngine(store);
    onUpdate({ payload: { mode: "masked", polygons: [], perceived: [{ scene: "s1", tokens: ["t1"] }] }, computedAtSeq: 9 }); // deferred: appliedSeq 2 < 9
    expect(backend.tokens.get("t1")!.perceived).toBe(false);
    store.applyCommand(sceneCmd(9, "sX")); // watermark catches up → flush
    expect(backend.tokens.get("t1")!.perceived).toBe(true);
  });

  it("re-filters the deferred payload's perceived ids against the NEW scene on a mid-deferral switch", () => {
    const store = new DocumentStore();
    store.applyCommand({ seq: 1, world_id: "w1", author: "u", ts: 0, ops: [
      { op: "create", doc: buildSceneDoc("w1", {}, "sA") },
      { op: "create", doc: buildSceneDoc("w1", {}, "sB") },
    ] });
    let viewed = "sA";
    const { backend, engine, onUpdate } = perceivedEngine(store, () => viewed);
    onUpdate({
      payload: {
        mode: "masked", polygons: [],
        perceived: [{ scene: "sA", tokens: ["t-a"] }, { scene: "sB", tokens: ["t-b"] }],
      },
      computedAtSeq: 5,
    }); // deferred: appliedSeq 1 < 5
    expect(backend.visibility).toBeNull();

    viewed = "sB";
    engine.reapplyViewedScene(); // re-filters the cached raw payload to sB
    expect(backend.visibility?.perceived).toEqual(["t-b"]);

    store.applyCommand({ seq: 5, world_id: "w1", author: "u", ts: 0, ops: [
      { op: "create", doc: buildSceneDoc("w1", {}, "sC") },
    ] }); // flush: re-parses the raw payload against the CURRENT scene (sB), never sA
    expect(backend.visibility?.perceived).toEqual(["t-b"]);
    engine.destroy();
  });

  it("a vision sweep neither drops nor freezes the perceived set", () => {
    const store = new DocumentStore();
    store.applyCommand(sceneCmd(1, "s1"));
    store.applyCommand(tokenCmd(2, "t1", 0));
    const { backend, engine, onUpdate } = perceivedEngine(store);
    onUpdate({ payload: { mode: "masked", polygons: [], perceived: [{ scene: "s1", tokens: ["t1"] }] }, computedAtSeq: 2 });
    expect(backend.tokens.get("t1")!.perceived).toBe(true);

    // Starting a mover fog-sweep replaces the fog input only — the perceived set stands.
    engine.animateSamples(
      "t1", [{ tMs: 0, pos: [0, 0] }, { tMs: 500, pos: [100, 0] }], 1000, 0, () => 0,
      [{ tMs: 0, polygons: [[[0, 0], [20, 0], [20, 20]]] }],
    );
    expect(backend.tokens.get("t1")!.perceived).toBe(true);

    // A new derived frame mid-sweep still re-projects the set (sweep suppression covers the
    // fog compositor only, never the perceived re-parenting).
    store.applyCommand(tokenCmd(4, "tX", 0)); // bump the watermark so seq 4 applies immediately
    onUpdate({ payload: { mode: "masked", polygons: [], perceived: [] }, computedAtSeq: 4 });
    expect(backend.tokens.get("t1")!.perceived).toBe(false);

    backend.runTicker(1000); // sweep completes — perceived reflects the latest applied frame
    expect(backend.tokens.get("t1")!.perceived).toBe(false);
  });
});

describe("carried-light sweep (moverLight)", () => {
  const BANDS = [{ name: "bright", min: 0.67 }, { name: "dim", min: 0.34 }, { name: "dark", min: 0 }];
  const OPEN = [[[-1000, -1000], [1000, -1000], [1000, 1000], [-1000, 1000]]] as [number, number][][];
  /** A masked frame whose LOS covers everything and whose lit set is `cells` (5-int tuples). */
  const frame = (cells: number[]) => ({
    mode: "masked",
    polygons: [{ scene: "s1", points: [-1000, -1000, 1000, -1000, 1000, 1000, -1000, 1000] }],
    bands: BANDS,
    renderHints: [],
    lit: [{ scene: "s1", cell: 100, cells }],
  });
  const torch = (tMs: number, x: number) => ({ tMs, pos: [x, 50] as [number, number], bright: 100, dim: 150, color: 0xffcc66, intensity: 1, falloff: "linear" as const, polygons: OPEN });

  function setup() {
    const store = new DocumentStore();
    store.applyCommand(sceneCmd(1, "s1"));
    const backend = new MockBackend();
    let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
    const applied: { cells: number; sweeping: boolean }[] = [];
    const engine = new RenderEngine({
      store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
      subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
      onLightingApplied: (f, sweeping) => applied.push({ cells: f.cells.length, sweeping }),
    });
    engine.start();
    // Pitch dark committed frame: LOS everywhere, nothing lit.
    onUpdate({ payload: frame([]), computedAtSeq: 1 });
    backend.runTicker(300); // settle the day/night fade
    const lit = () => backend.lighting!.cells;
    const has = (i: number, j: number) => lit().some((c) => c.i === i && c.j === j);
    return { engine, store, backend, onUpdate, applied, lit, has };
  }

  test("an admitted timeline lights the cells around each sample as it plays, holding only the torch's end cells of a mid-walk committed frame until the sweep ends", () => {
    const { engine, backend, onUpdate, applied, lit, has } = setup();
    expect(lit()).toEqual([]);
    engine.animateSamples(
      "tok1",
      [{ tMs: 0, pos: [50, 50] }, { tMs: 500, pos: [350, 50] }],
      1000,
      0,
      () => 0,
      null,
      [torch(0, 50), torch(500, 350)],
    );
    // Clock 0: the torch at (50,50) lights its own cell (tinted), not the far end of the corridor.
    expect(has(0, 0)).toBe(true);
    expect(lit().find((c) => c.i === 0 && c.j === 0)).toMatchObject({ tint: 0xffcc66, alpha: 0 });
    expect(has(3, 0)).toBe(false);
    expect(applied.at(-1)).toEqual({ cells: lit().length, sweeping: true });

    // The post-commit rebroadcast arrives mid-walk with the light already at its final cell
    // (3,0) AND an unrelated cell (7,7) lit by something else: the far end is held — it must
    // not light before the torch gets there — while the unrelated cell paints at once.
    onUpdate({ payload: frame([3, 0, 0, 0xffcc66, -1, 7, 7, 0, 0, -1]), computedAtSeq: 2 });
    expect(has(3, 0)).toBe(false);
    expect(has(7, 7)).toBe(true); // a cell new to the target snaps in — no fade tick needed

    // Clock 250: cross-fade between the two samples — both cells present, fading.
    backend.runTicker(250);
    const near = lit().find((c) => c.i === 0 && c.j === 0)!;
    const far = lit().find((c) => c.i === 3 && c.j === 0)!;
    expect(near.tintAlpha).toBeCloseTo(0.125);
    expect(far.tintAlpha).toBeCloseTo(0.125);

    // Clock 500: the second sample owns the overlay outright.
    backend.runTicker(250);
    expect(has(3, 0)).toBe(true);
    expect(has(0, 0)).toBe(false);

    // Sweep end (clock 1000): the held end cell applies through the normal fade.
    backend.runTicker(500);
    backend.runTicker(300);
    expect(applied.at(-1)?.sweeping).toBe(false);
    expect(lit().map((c) => [c.i, c.j, c.tint])).toEqual([[3, 0, 0xffcc66], [7, 7, 0]]);
  });

  test("a null moverLight (nothing reached this viewer) leaves the lighting overlay untouched", () => {
    const { engine, backend, lit, applied } = setup();
    const before = backend.lighting;
    const paints = applied.length;
    engine.animateSamples("tok1", [{ tMs: 0, pos: [50, 50] }, { tMs: 500, pos: [350, 50] }], 1000, 0, () => 0, null, null);
    backend.runTicker(1000);
    expect(backend.lighting).toBe(before);
    expect(lit()).toEqual([]);
    expect(applied.length).toBe(paints);
  });

  test("concurrent light sweeps union their chosen samples", () => {
    const { engine, has } = setup();
    engine.animateSamples("a", [{ tMs: 0, pos: [50, 50] }], 1000, 0, () => 0, null, [torch(0, 50)]);
    engine.animateSamples("b", [{ tMs: 0, pos: [650, 50] }], 1000, 0, () => 0, null, [torch(0, 650)]);
    expect(has(0, 0)).toBe(true);
    expect(has(6, 0)).toBe(true);
    expect(has(3, 0)).toBe(false);
  });

  test("a light sweep intersects with the viewer's own line of sight", () => {
    const { engine, store, onUpdate, backend, has } = setup();
    // LOS narrows to x <= 100 before the walk (fog is watermarked on the store's applied seq,
    // so the frame's seq must be reached first; lighting alone would apply eagerly).
    store.applyCommand(tokenCmd(2, "tX", 0));
    onUpdate({
      payload: { ...frame([]), polygons: [{ scene: "s1", points: [-1000, -1000, 100, -1000, 100, 1000, -1000, 1000] }] },
      computedAtSeq: 2,
    });
    backend.runTicker(300);
    engine.animateSamples("tok1", [{ tMs: 0, pos: [150, 50] }], 1000, 0, () => 0, null, [torch(0, 150)]);
    expect(has(0, 0)).toBe(true); // (50,50) is within 150 of the torch and inside LOS
    expect(has(1, 0)).toBe(false); // the torch's own cell is outside this viewer's sight
  });

  test("the sweep outlives a clipped duration up to the last admitted light sample", () => {
    const { engine, backend, has } = setup();
    // An observer whose position prefix was clipped to t=0 (durationMs 0) but whose light
    // timeline was admitted through t=500.
    engine.animateSamples("tok1", [{ tMs: 0, pos: [50, 50] }], 0, 0, () => 0, null, [torch(0, 50), torch(500, 350)]);
    backend.runTicker(499); // the far sample is fading in — the position tween ended at t=0
    expect(has(3, 0)).toBe(true);
    backend.runTicker(1); // elapsed reaches the last sample's tMs: the sweep completes
    expect(has(3, 0)).toBe(false); // back to the (dark) committed frame
  });

  test("a client-local scene switch ends every light sweep", () => {
    const { engine, has } = setup();
    engine.animateSamples("tok1", [{ tMs: 0, pos: [50, 50] }], 1000, 0, () => 0, null, [torch(0, 50)]);
    expect(has(0, 0)).toBe(true);
    engine.reapplyViewedScene();
    expect(has(0, 0)).toBe(false);
  });

  test("a glow-only frame (no position samples) plays the light sweep alone and tweens no token", () => {
    const { engine, store, backend, onUpdate, applied, has } = setup();
    // A token document this viewer holds at x=0; the glow-only frame names it but carries no
    // position for it, so the rendered token must stay where the document says.
    store.applyCommand(tokenCmd(2, "tok1", 0));
    onUpdate({ payload: frame([]), computedAtSeq: 2 });
    backend.runTicker(300);
    expect(backend.tokens.get("tok1")?.x).toBe(0);
    engine.animateSamples("tok1", [], 500, 0, () => 0, null, [torch(0, 50), torch(500, 350)]);
    expect(has(0, 0)).toBe(true);
    expect(applied.at(-1)?.sweeping).toBe(true);
    backend.runTicker(250);
    expect(has(3, 0)).toBe(true); // the far sample fading in
    expect(backend.tokens.get("tok1")?.x).toBe(0); // no tween: the token never moved on screen
    backend.runTicker(250);
    backend.runTicker(300);
    expect(applied.at(-1)?.sweeping).toBe(false);
    expect(backend.tokens.get("tok1")?.x).toBe(0);
  });

  test("the darkness overlay covers the committed line of sight and lifts under a GM's no-fog frame", () => {
    const { backend, onUpdate } = setup();
    // `frame([])`: line of sight everywhere, nothing lit — every in-sight cell is darkness.
    expect(backend.lighting!.darkness).toEqual([{ points: [-1000, -1000, 1000, -1000, 1000, 1000, -1000, 1000] }]);
    expect(backend.lighting!.cells).toEqual([]);
    onUpdate({ payload: { mode: "all" }, computedAtSeq: 2 });
    backend.runTicker(300);
    expect(backend.lighting!.darkness).toEqual([]);
  });

  test("the viewer's own vision sweep keeps the pre-move lit cells beside the post-move ones and darkens the sweeping sight", () => {
    const { engine, store, backend, onUpdate, has } = setup();
    // Committed before the move: the cell at the START is lit.
    store.applyCommand(tokenCmd(2, "tok1", 0));
    onUpdate({ payload: frame([0, 0, 0, 0, -1]), computedAtSeq: 2 });
    backend.runTicker(300);
    expect(has(0, 0)).toBe(true);
    const near = [[[0, 0], [200, 0], [200, 200], [0, 200]]] as [number, number][][];
    const far = [[[200, 0], [500, 0], [500, 200], [200, 200]]] as [number, number][][];
    engine.animateSamples(
      "tok1",
      [{ tMs: 0, pos: [50, 50] }, { tMs: 500, pos: [350, 50] }],
      1000,
      0,
      () => 0,
      [{ tMs: 0, polygons: near }, { tMs: 500, polygons: far }],
      null,
    );
    // Mid cross-fade both sweep endpoints darken, so a cell fading in never flashes lit.
    backend.runTicker(250);
    expect(backend.lighting!.darkness).toEqual([{ points: near[0].flat() }, { points: far[0].flat() }]);
    // The post-move frame lands mid-sweep, lit from the STOP: unioned with the START's cells.
    store.applyCommand(tokenCmd(3, "tX", 900));
    onUpdate({ payload: frame([3, 0, 0, 0, -1]), computedAtSeq: 3 });
    backend.runTicker(300);
    expect(has(0, 0)).toBe(true);
    expect(has(3, 0)).toBe(true);
    // Past the last sample: the chosen sample's polygon alone is the darkness.
    expect(backend.lighting!.darkness).toEqual([{ points: far[0].flat() }]);
    // Sweep end: the newest committed frame alone, and darkness back on the committed sight.
    backend.runTicker(450);
    backend.runTicker(300);
    expect(has(0, 0)).toBe(false);
    expect(has(3, 0)).toBe(true);
    expect(backend.lighting!.darkness).toEqual([{ points: [-1000, -1000, 1000, -1000, 1000, 1000, -1000, 1000] }]);
  });
});

describe("grid opacity and map placement", () => {
  /** An engine over one scene authored with `engine`, started and viewing that scene. */
  function sceneEngine(engine: Parameters<typeof buildSceneDoc>[1], gridOpacity?: number, viewedLevel?: () => string | null) {
    const store = new DocumentStore();
    store.applyCommand({ seq: 1, world_id: "w1", author: "u", ts: 0, ops: [{ op: "create", doc: buildSceneDoc("w1", engine, "s1") }] });
    const backend = new MockBackend();
    const render = new RenderEngine({ store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100, opacity: gridOpacity }, viewedSceneId: () => "s1", viewedLevel });
    render.setViewport(300, 200);
    render.start();
    return { backend, render };
  }

  it("pushes the scene's offset and scale with the background", () => {
    const { backend } = sceneEngine({ background: "bg", backgroundOffset: { x: 20, y: 10 }, backgroundScale: 1.1 });
    expect(backend.background).toMatchObject({ x: 20, y: 10, scale: 1.1 });
  });

  it("draws the viewed level's picture and follows the viewed level on reapplyViewedLevel", () => {
    let level: string | null = "low";
    const { backend, render } = sceneEngine(
      {
        background: "scene-bg",
        levels: [
          { id: "low", name: "Low", bottom: 0, top: 10, background: "low-bg" },
          { id: "high", name: "High", bottom: 10, top: 20, background: "high-bg" },
        ],
      },
      undefined,
      () => level,
    );
    const assets = new AssetResolver();
    expect(backend.background).toEqual({ url: assets.url("low-bg") });
    level = "high";
    render.reapplyViewedLevel();
    expect(backend.background).toEqual({ url: assets.url("high-bg") });
  });

  it("pushes no placement for an unplaced background", () => {
    const { backend } = sceneEngine({ background: "bg" });
    expect(backend.background).toEqual({ url: new AssetResolver().url("bg") });
  });

  it("strokes the grid at the authored opacity", () => {
    const { backend } = sceneEngine({}, 0.3);
    expect(backend.gridAlpha).toBe(0.3);
    expect(backend.gridLineCount).toBeGreaterThan(0);
  });

  it("strokes the grid at the default opacity when none is authored", () => {
    const { backend } = sceneEngine({});
    expect(backend.gridAlpha).toBe(0.5);
  });

  it("previewGrid redraws the grid at the draft size and moves the background, and null restores both", () => {
    const { backend, render } = sceneEngine({ background: "bg", backgroundOffset: { x: 20, y: 10 }, backgroundScale: 1.1 });
    const storedLines = backend.gridLineCount;
    render.previewGrid({ size: 50, offsetX: 25, offsetY: 5, scale: 2 });
    expect(backend.background).toMatchObject({ x: 25, y: 5, scale: 2 });
    expect(backend.gridLineCount).toBeGreaterThan(storedLines);
    render.previewGrid(null);
    expect(backend.background).toMatchObject({ x: 20, y: 10, scale: 1.1 });
    expect(backend.gridLineCount).toBe(storedLines);
  });

  it("a setGrid while previewing keeps the draft size until the preview ends", () => {
    const { backend, render } = sceneEngine({});
    render.previewGrid({ size: 50, offsetX: 0, offsetY: 0, scale: 1 });
    const previewLines = backend.gridLineCount;
    render.setGrid({ kind: "square", size: 100, opacity: 0.4 });
    expect(backend.gridLineCount).toBe(previewLines);
    render.previewGrid(null);
    expect(backend.gridLineCount).toBeLessThan(previewLines);
  });

  it("draws no grid lines at opacity 0, and draws them again when setGrid raises it", () => {
    const { backend, render } = sceneEngine({}, 0);
    expect(backend.gridLineCount).toBe(0);
    render.setGrid({ kind: "square", size: 100, opacity: 0.4 });
    expect(backend.gridLineCount).toBeGreaterThan(0);
    expect(backend.gridAlpha).toBe(0.4);
  });
});

test("setThemeColors routes the background to the backend clear color and redraws the grid in the new color", () => {
  const { backend, engine } = makeEngine();
  engine.setViewport(300, 200);
  engine.start();
  expect(backend.clearColor).toBeNull();
  expect(backend.gridColor).toBe(0x3a3a4a); // the default slate

  engine.setThemeColors({ background: 0x112233, gridColor: 0x445566 });

  expect(backend.clearColor).toBe(0x112233);
  expect(backend.gridColor).toBe(0x445566);
});

test("setThemeColors with only a background leaves the grid untouched (no redraw, same color)", () => {
  const { backend, engine } = makeEngine();
  engine.setViewport(300, 200);
  engine.start();
  backend.gridLineCount = -1; // sentinel: any redraw overwrites this

  engine.setThemeColors({ background: 0x000001 });

  expect(backend.clearColor).toBe(0x000001);
  expect(backend.gridLineCount).toBe(-1);
  expect(backend.gridColor).toBe(0x3a3a4a);
});

test("the engine highlights selected tokens via the selectedTokens accessor, refreshed by reapplyTokenSelection", () => {
  // The wiring under test is the engine passing its `selectedTokens` accessor down to
  // `TokenView`. The accessor is read per reconcile, so changing the selection and calling
  // `reapplyTokenSelection` repaints without any document change.
  const store = new DocumentStore();
  const backend = new MockBackend();
  let selected: ReadonlySet<string> = new Set();
  const engine = new RenderEngine({
    store,
    assets: new AssetResolver(),
    backend,
    grid: { kind: "square", size: 100 },
    selectedTokens: () => selected,
  });
  engine.start();
  store.applyCommand(tokenCmd(1, "t1", 0));
  expect(backend.tokens.get("t1")!.fx).toBeUndefined();

  selected = new Set(["t1"]);
  engine.reapplyTokenSelection();
  expect(backend.tokens.get("t1")!.fx).toEqual([{ kind: "highlight", color: 0xffd400, strength: 0.4 }]);

  selected = new Set();
  engine.reapplyTokenSelection();
  expect(backend.tokens.get("t1")!.fx).toBeUndefined();
  engine.destroy();
});

describe("RenderEngine VFX wiring", () => {
  function vfxTokenCmd(seq: number, tokenId = "tok1") {
    const actor = buildActorDoc(
      "w1",
      "G",
      { displayName: "G", visual: { kind: "image", asset: "actorimg" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: { asset: "fx1", anchor: "token", loop: true, enabled: true } },
      "act1",
    );
    const token = buildTokenFromActor("w1", "s1", actor, "link", { x: 10, y: 20 }, { w: 100, h: 100 }, tokenId);
    return { seq, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create" as const, doc: actor }, { op: "create" as const, doc: token }] };
  }

  function makeVfxEngine(opts: { onVfxChanged?: (count: number) => void; viewedSceneId?: () => string | null } = {}) {
    const store = new DocumentStore();
    const backend = new MockBackend();
    const engine = new RenderEngine({
      store,
      assets: new AssetResolver(),
      backend,
      grid: { kind: "square", size: 100 },
      vfxAssets: (id) => (id === "fx1" ? { type: "sheet", url: "/fx.webp", rows: 2, cols: 2, count: 3 } : null),
      onVfxChanged: opts.onVfxChanged,
      viewedSceneId: opts.viewedSceneId,
    });
    return { store, backend, engine };
  }

  it("reconciles an emitter-bearing token into one MockBackend.vfx entry", () => {
    const { store, backend, engine } = makeVfxEngine();
    engine.start();
    store.applyCommand(vfxTokenCmd(1));
    expect([...backend.vfx.keys()]).toEqual(["emitter:tok1"]);
    engine.destroy();
  });

  it("playVfx forwards to a live one-shot node keyed oneshot:<id>", () => {
    const { backend, engine } = makeVfxEngine();
    engine.start();
    engine.playVfx({ scene: "s1", asset: "fx1", x: 3, y: 4, id: "one" });
    const node = backend.vfx.get("oneshot:one");
    expect(node).toBeDefined();
    expect(node!.x).toBe(3);
    expect(node!.y).toBe(4);
    engine.destroy();
  });

  it("onVfxChanged fires exactly once per actual count change", () => {
    const counts: number[] = [];
    const { store, backend, engine } = makeVfxEngine({ onVfxChanged: (c) => counts.push(c) });
    engine.start();
    backend.tick!(16);
    expect(counts).toEqual([]); // still 0: no spurious initial call
    store.applyCommand(vfxTokenCmd(1));
    backend.tick!(16);
    expect(counts).toEqual([1]);
    backend.tick!(16); // unchanged count: no repeat call
    expect(counts).toEqual([1]);
    engine.playVfx({ scene: "s1", asset: "fx1", x: 0, y: 0, id: "one" });
    backend.tick!(16);
    expect(counts).toEqual([1, 2]);
    engine.destroy();
  });

  it("reapplyViewedScene removes the prior scene's emitter node", () => {
    let viewed: string | null = "s1";
    const { store, backend, engine } = makeVfxEngine({ viewedSceneId: () => viewed });
    engine.start();
    store.applyCommand(vfxTokenCmd(1));
    expect(backend.vfx.has("emitter:tok1")).toBe(true);
    viewed = "s2";
    engine.reapplyViewedScene();
    expect(backend.vfx.has("emitter:tok1")).toBe(false);
    engine.destroy();
  });

  it("reapplyVfx resolves an emitter that failed closed against a cold asset cache", () => {
    // The cold-cache race: the store commit's reconcile ran before the metadata warm landed,
    // so the emitter failed closed; the warm-settled re-projection is what makes it appear.
    const store = new DocumentStore();
    const backend = new MockBackend();
    let resolvable = false;
    const engine = new RenderEngine({
      store,
      assets: new AssetResolver(),
      backend,
      grid: { kind: "square", size: 100 },
      vfxAssets: (id) => (resolvable && id === "fx1" ? { type: "sheet", url: "/fx.webp", rows: 2, cols: 2, count: 3 } : null),
    });
    engine.start();
    store.applyCommand(vfxTokenCmd(1));
    expect(backend.vfx.has("emitter:tok1")).toBe(false); // cold cache: failed closed
    resolvable = true;
    engine.reapplyVfx();
    expect(backend.vfx.has("emitter:tok1")).toBe(true);
    engine.destroy();
  });
});

describe("idle-skip", () => {
  function makeIdleEngine(overrides: Partial<import("@shadowcat/core").PerformanceSettings> = {}) {
    const store = new DocumentStore();
    const assets = new AssetResolver();
    const backend = new MockBackend();
    const engine = new RenderEngine({
      store, assets, backend, grid: { kind: "square", size: 100 },
      performance: () => ({ ...PRESETS.quality, idleSkip: true, ...overrides }),
    });
    engine.start();
    backend.renderCount = 0; // discard start()'s own initial-reconcile render
    return { engine, backend, store };
  }

  /** An idle-skip engine reading a MUTABLE settings object, so a test can flip one budget key
   * mid-flight and assert the ticker reacts on that tick. */
  function makeLiveIdleEngine(settings: import("@shadowcat/core").PerformanceSettings) {
    const store = new DocumentStore();
    const assets = new AssetResolver();
    const backend = new MockBackend();
    const engine = new RenderEngine({
      store, assets, backend, grid: { kind: "square", size: 100 },
      performance: () => settings,
    });
    engine.start();
    backend.renderCount = 0; // discard start()'s own initial-reconcile render
    return { engine, backend, store };
  }

  it("N idle ticks call render() 0 times", () => {
    const { backend } = makeIdleEngine();
    backend.runTicker(16);
    backend.runTicker(16);
    backend.runTicker(16);
    expect(backend.renderCount).toBe(0);
  });

  it("a setCameraTransform makes the next tick render exactly once", () => {
    const { engine, backend } = makeIdleEngine();
    backend.runTicker(16);
    expect(backend.renderCount).toBe(0);
    engine.applyCamera();
    backend.runTicker(16);
    expect(backend.renderCount).toBe(1);
    backend.runTicker(16);
    expect(backend.renderCount).toBe(1); // consumed; back to idle
  });

  it("an in-flight tween renders every tick until it settles", () => {
    const { backend, store } = makeIdleEngine();
    backend.runTicker(16);
    expect(backend.renderCount).toBe(0);
    // A confirmed position change starts a TokenAnimator tween: every tick pushes a
    // `setToken`, which `wrapDirtyTracking` marks dirty. Same shape as this file's existing
    // move tests: `tokenCmd` seeds the token, an update command moves it.
    store.applyCommand(tokenCmd(1, "t1", 0));
    backend.runTicker(16); // the create's own reconcile render
    store.applyCommand({ seq: 2, world_id: "w1", author: "a", ts: 0, ops: [{ op: "update", doc_id: "t1", changes: [{ path: "/engine/x", old: 0, new: 400 }] }] });
    const before = backend.renderCount;
    backend.runTicker(16);
    backend.runTicker(16);
    expect(backend.renderCount).toBe(before + 2);
    backend.runTicker(1000); // past the tween's duration: it settles
    const settled = backend.renderCount;
    backend.runTicker(16);
    expect(backend.renderCount).toBe(settled); // idle again
  });

  it("a texture that finishes loading after start makes the next tick render exactly once", () => {
    const { backend } = makeIdleEngine();
    backend.runTicker(16);
    expect(backend.renderCount).toBe(0);
    backend.signalContentChanged(); // the backend's late texture attach
    backend.runTicker(16);
    expect(backend.renderCount).toBe(1);
    backend.runTicker(16);
    expect(backend.renderCount).toBe(1); // consumed; back to idle
  });

  it("!idleSkip renders every tick regardless of dirty state", () => {
    const { backend } = makeIdleEngine({ idleSkip: false });
    backend.runTicker(16);
    backend.runTicker(16);
    expect(backend.renderCount).toBe(2);
  });

  it("applies the frame cap/render scale at start and re-pushes only on change", () => {
    const settings: import("@shadowcat/core").PerformanceSettings = { ...PRESETS.quality, idleSkip: true, fpsCap: 30, renderScale: 0.75 };
    const store = new DocumentStore();
    const backend = new MockBackend();
    const capSpy = vi.spyOn(backend, "setFrameCap");
    const scaleSpy = vi.spyOn(backend, "setRenderScale");
    const engine = new RenderEngine({
      store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
      performance: () => settings,
    });
    engine.start(); // applies the initial budget (before the first frame)
    expect(capSpy).toHaveBeenCalledTimes(1);
    expect(scaleSpy).toHaveBeenCalledTimes(1);
    expect(backend.frameCap).toBe(30);
    expect(backend.renderScale).toBe(0.75);
    backend.runTicker(16);
    expect(capSpy).toHaveBeenCalledTimes(1); // unchanged: no re-push
    expect(scaleSpy).toHaveBeenCalledTimes(1);
    settings.fpsCap = 60;
    settings.renderScale = 1;
    backend.runTicker(16);
    expect(capSpy).toHaveBeenCalledTimes(2);
    expect(scaleSpy).toHaveBeenCalledTimes(2);
  });

  it("applies the texture budget at start and re-pushes only on change", () => {
    const settings: import("@shadowcat/core").PerformanceSettings = { ...PRESETS.quality, textureBudgetBytes: 111 };
    const store = new DocumentStore();
    const backend = new MockBackend();
    const budgetSpy = vi.spyOn(backend, "setTextureBudget");
    const engine = new RenderEngine({
      store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
      performance: () => settings,
    });
    engine.start();
    expect(budgetSpy).toHaveBeenCalledTimes(1);
    expect(backend.textureBudgetBytes).toBe(111);
    backend.runTicker(16);
    expect(budgetSpy).toHaveBeenCalledTimes(1); // unchanged: no re-push
    settings.textureBudgetBytes = 222;
    backend.runTicker(16);
    expect(budgetSpy).toHaveBeenCalledTimes(2);
    expect(backend.textureBudgetBytes).toBe(222);
  });

  it("a renderScale change on an idle engine renders on that tick (the backing-store realloc blanks the canvas)", () => {
    const settings: import("@shadowcat/core").PerformanceSettings = { ...PRESETS.quality, idleSkip: true, renderScale: 1 };
    const { backend } = makeLiveIdleEngine(settings);
    backend.runTicker(16);
    expect(backend.renderCount).toBe(0); // idle
    settings.renderScale = 0.75;
    backend.runTicker(16);
    expect(backend.renderScale).toBe(0.75);
    expect(backend.renderCount).toBe(1);
  });

  it("a lighting-mode change on an idle engine re-applies the committed lighting on that tick", () => {
    const settings: import("@shadowcat/core").PerformanceSettings = { ...PRESETS.quality, lighting: "full" };
    const { backend } = makeLiveIdleEngine(settings);
    expect(backend.lighting).toBeNull(); // nothing committed yet, nothing painted
    settings.lighting = "off";
    backend.runTicker(16);
    expect(backend.lighting).toEqual({ cell: 0, cells: [], darkness: [] }); // the off branch cleared the overlay
  });

  it("a tokenFx change re-reconciles the token view and renders on that tick", () => {
    const settings: import("@shadowcat/core").PerformanceSettings = { ...PRESETS.quality, idleSkip: true };
    const { backend, store } = makeLiveIdleEngine(settings);
    store.applyCommand(tokenCmd(1, "t1", 0));
    backend.runTicker(16); // the create's own reconcile render
    backend.renderCount = 0;
    backend.runTicker(16);
    expect(backend.renderCount).toBe(0); // idle
    settings.tokenFx = false;
    backend.runTicker(16);
    expect(backend.renderCount).toBe(1); // the re-reconcile's setToken marked dirty
  });

  it("a nameplatesAndBars flip re-reconciles the token view and drops the plate on that tick", () => {
    const settings: import("@shadowcat/core").PerformanceSettings = { ...PRESETS.quality, idleSkip: true };
    const store = new DocumentStore();
    const backend = new MockBackend();
    const bars = parseBars({ scenes: { s1: { tokens: { t1: { nameplate: "Goblin", nameplate_mode: "always", bars: [] } } } } });
    const engine = new RenderEngine({
      store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
      performance: () => settings, bars: () => bars,
    });
    engine.start();
    store.applyCommand(tokenCmd(1, "t1", 0));
    backend.runTicker(16);
    expect(backend.tokens.get("t1")!.nameplate).toBe("Goblin");
    settings.nameplatesAndBars = false;
    backend.runTicker(16);
    expect(backend.tokens.get("t1")!.nameplate).toBeUndefined();
  });

  it("reapplyBars projects a newly arrived bars frame without a store commit", () => {
    const store = new DocumentStore();
    const backend = new MockBackend();
    let bars = EMPTY_BARS;
    const engine = new RenderEngine({
      store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 }, bars: () => bars,
    });
    engine.start();
    store.applyCommand(tokenCmd(1, "t1", 0));
    expect(backend.tokens.get("t1")!.nameplate).toBeUndefined();
    bars = parseBars({ scenes: { s1: { tokens: { t1: { nameplate: "Goblin", nameplate_mode: "always", bars: [] } } } } });
    engine.reapplyBars();
    expect(backend.tokens.get("t1")!.nameplate).toBe("Goblin");
  });

  it("a pointer move over a token reveals its hover nameplate and leaving the canvas hides it", () => {
    const store = new DocumentStore();
    const backend = new MockBackend();
    const bars = parseBars({ scenes: { s1: { tokens: { t1: { nameplate: "Goblin", nameplate_mode: "hover", bars: [] } } } } });
    const engine = new RenderEngine({
      store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 }, bars: () => bars,
    });
    engine.setViewport(400, 400);
    engine.start();
    store.applyCommand(tokenCmd(1, "t1", 0));
    expect(backend.tokens.get("t1")!.nameplate).toBeUndefined();
    const center = engine.camera.sceneToScreen({ x: 0, y: 0 });
    engine.dispatchPointerMove(center, { pointerId: 1 } as PointerEvent);
    expect(backend.tokens.get("t1")!.nameplate).toBe("Goblin");
    engine.clearHoveredToken();
    expect(backend.tokens.get("t1")!.nameplate).toBeUndefined();
  });

  it("maps fpsCap uncapped to a 0 frame cap", () => {
    const { backend } = makeIdleEngine({ fpsCap: "uncapped" });
    backend.runTicker(16);
    expect(backend.frameCap).toBe(0);
  });
});

describe("lighting budget", () => {
  it("off clears the lighting overlay and never forwards a committed frame", () => {
    const store = new DocumentStore();
    const backend = new MockBackend();
    const engine = new RenderEngine({
      store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
      performance: () => ({ ...PRESETS.quality, lighting: "off" }),
    });
    engine.start();
    expect(backend.lighting).toEqual({ cell: 0, cells: [], darkness: [] });

  });
});

test("a RenderEngine given no viewedSceneId resolves the OLDEST scene, whatever the store order", () => {
  const { store, backend, engine } = makeEngine();
  const withBg = (id: string, background: string, createdAt: number) => ({
    ...buildSceneDoc("w1", { background }, id), created_at: createdAt,
  });
  store.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [
      { op: "create", doc: withBg("a-newer", "newer-bg", 200) },
      { op: "create", doc: withBg("z-older", "older-bg", 100) },
    ],
  });
  engine.start();
  expect(backend.background?.url).toBe(new AssetResolver().url("older-bg"));
});

describe("fit to the visible map", () => {
  /** An engine over scene `s1` with a 1280x800 viewport and a capturable vision channel. */
  function makeFitEngine() {
    const store = new DocumentStore();
    store.applyCommand(sceneCmd(1, "s1"));
    const backend = new MockBackend();
    let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
    const engine = new RenderEngine({
      store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
      subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
    });
    engine.setViewport(1280, 800);
    engine.start();
    return { backend, engine, frame: (payload: unknown, computedAtSeq = 1) => onUpdate({ payload, computedAtSeq }) };
  }
  const view = { w: 1280, h: 800 };

  it("a GM's first frame fits the scene bounds", () => {
    const { backend, frame } = makeFitEngine();
    backend.runTicker(16);
    expect(backend.camera).toEqual({ x: 0, y: 0, scale: 1 }); // no vision frame yet: waits
    frame({ mode: "all" });
    backend.runTicker(16);
    const want = fitTransform({ x: 0, y: 0, w: DEFAULT_SCENE_BOUNDS.width * 100, h: DEFAULT_SCENE_BOUNDS.height * 100 }, view);
    expect(backend.camera).toEqual(want);
  });

  it("a player's first frame fits the revealed cells' box", () => {
    const { backend, frame } = makeFitEngine();
    frame({ mode: "masked", polygons: [{ scene: "s1", points: [100, 100, 500, 100, 500, 300, 100, 300] }] });
    backend.runTicker(16);
    expect(backend.camera).toEqual(fitTransform({ x: 100, y: 100, w: 400, h: 200 }, view));
  });

  it("fits from a vision frame the document watermark still defers", () => {
    const { backend, frame } = makeFitEngine();
    frame({ mode: "masked", polygons: [{ scene: "s1", points: [100, 100, 500, 100, 500, 300, 100, 300] }] }, 9);
    backend.runTicker(16);
    expect(backend.camera).toEqual(fitTransform({ x: 100, y: 100, w: 400, h: 200 }, view));
  });

  it("refits when the viewed scene's background picture changes, and not on other changes", () => {
    const { backend, engine, frame } = makeFitEngine();
    frame({ mode: "all" });
    backend.runTicker(16);
    const fitted = { ...backend.camera! };
    engine.camera.panBy(40, 0);
    engine.applyCamera();
    const store = (engine as unknown as { opts: { store: DocumentStore } }).opts.store;
    store.applyCommand({ seq: 2, world_id: "w1", author: "a", ts: 0, ops: [{ op: "update", doc_id: "s1", changes: [{ path: "/engine/wallsVisible", old: null, new: true }] }] });
    backend.runTicker(16);
    expect(backend.camera!.x).toBe(fitted.x + 40);
    store.applyCommand({ seq: 3, world_id: "w1", author: "a", ts: 0, ops: [{ op: "update", doc_id: "s1", changes: [
      { path: "/engine/background", old: null, new: "asset-1" },
      { path: "/engine/bounds", old: null, new: { width: 14, height: 11 } },
    ] }] });
    backend.runTicker(16);
    expect(backend.camera).toEqual(fitTransform({ x: 0, y: 0, w: 1400, h: 1100 }, view));
  });

  it("does not refit on a later frame, and fitToVisible refits", () => {
    const { backend, engine, frame } = makeFitEngine();
    frame({ mode: "all" });
    backend.runTicker(16);
    const fitted = { ...backend.camera! };
    engine.camera.panBy(40, 0);
    engine.applyCamera();
    backend.runTicker(16);
    expect(backend.camera!.x).toBe(fitted.x + 40);
    engine.fitToVisible();
    expect(backend.camera).toEqual(fitted);
  });

  /** An engine over scenes `sA` and `sB` whose viewed scene the returned `view` setter switches. */
  function makeSwitchEngine() {
    const store = new DocumentStore();
    store.applyCommand({ seq: 1, world_id: "w1", author: "u", ts: 0, ops: [
      { op: "create", doc: buildSceneDoc("w1", {}, "sA") },
      { op: "create", doc: buildSceneDoc("w1", {}, "sB") },
    ] });
    const backend = new MockBackend();
    let viewed = "sA";
    let onUpdate!: (f: { payload: unknown; computedAtSeq: number }) => void;
    const engine = new RenderEngine({
      store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
      viewedSceneId: () => viewed,
      subscribeScene: (_c, cb) => { onUpdate = cb; return { unsubscribe: () => {} }; },
    });
    engine.setViewport(1280, 800);
    engine.start();
    return {
      backend,
      frame: (payload: unknown, computedAtSeq: number) => onUpdate({ payload, computedAtSeq }),
      switchTo: (id: string) => { viewed = id; engine.reapplyViewedScene(); },
    };
  }

  it("a fogged viewer's later scene waits for its own vision frame instead of fitting the previous scene's fog", () => {
    const { backend, frame, switchTo } = makeSwitchEngine();
    frame({ mode: "masked", polygons: [{ scene: "sA", points: [100, 100, 500, 100, 500, 300, 100, 300] }] }, 1);
    backend.runTicker(16);
    const fittedA = { ...backend.camera! };
    switchTo("sB");
    backend.runTicker(16);
    expect(backend.camera).toEqual(fittedA); // no fit yet: sB has no frame of its own
    frame({ mode: "masked", polygons: [{ scene: "sB", points: [200, 200, 600, 200, 600, 400, 200, 400] }] }, 2);
    backend.runTicker(16);
    expect(backend.camera).toEqual(fitTransform({ x: 200, y: 200, w: 400, h: 200 }, view));
  });

  it("fitWaitsForVision: false fits at once without any vision frame", () => {
    const store = new DocumentStore();
    store.applyCommand(sceneCmd(1, "s1"));
    const backend = new MockBackend();
    const engine = new RenderEngine({
      store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 },
      fitWaitsForVision: false,
      subscribeScene: () => ({ unsubscribe: () => {} }),
    });
    engine.setViewport(1280, 800);
    engine.start();
    backend.runTicker(16);
    const want = fitTransform({ x: 0, y: 0, w: DEFAULT_SCENE_BOUNDS.width * 100, h: DEFAULT_SCENE_BOUNDS.height * 100 }, view);
    expect(backend.camera).toEqual(want);
  });

  it("a GM's later scene fits at once from the cached unfogged frame, with no new frame", () => {
    const { backend, frame, switchTo } = makeSwitchEngine();
    frame({ mode: "all" }, 1);
    backend.runTicker(16);
    backend.camera = { x: 5, y: 5, scale: 2 }; // marks the camera as moved off the sA fit
    switchTo("sB");
    backend.runTicker(16);
    const want = fitTransform({ x: 0, y: 0, w: DEFAULT_SCENE_BOUNDS.width * 100, h: DEFAULT_SCENE_BOUNDS.height * 100 }, view);
    expect(backend.camera).toEqual(want);
  });
});

describe("scene reveal", () => {
  afterEach(() => { vi.useRealTimers(); });

  /** An engine over scene `s1` whose backend holds its first-frame loads on the returned `settle`. */
  function makeRevealEngine(withLoads: boolean) {
    const store = new DocumentStore();
    store.applyCommand(sceneCmd(1, "s1"));
    const backend = new MockBackend();
    let settle!: (loaded: boolean) => void;
    if (withLoads) backend.pendingLoads = new Promise<boolean>((resolve) => { settle = resolve; });
    const engine = new RenderEngine({ store, assets: new AssetResolver(), backend, grid: { kind: "square", size: 100 } });
    const outcomes: RevealOutcome[] = [];
    engine.onReveal((o) => outcomes.push(o));
    return { backend, engine, outcomes, settle: (loaded: boolean) => settle(loaded) };
  }

  it("hides the scene content while the first-frame pictures load", () => {
    const { backend, engine, outcomes } = makeRevealEngine(true);
    engine.start();
    expect(backend.sceneVisible).toBe(false);
    expect(outcomes).toEqual([]);
  });

  it("shows the content and reports loaded once every picture loaded", async () => {
    const { backend, engine, outcomes, settle } = makeRevealEngine(true);
    engine.start();
    settle(true);
    await vi.waitFor(() => expect(outcomes).toEqual(["loaded"]));
    expect(backend.sceneVisible).toBe(true);
  });

  it("shows the content and reports failed when a picture failed", async () => {
    const { backend, engine, outcomes, settle } = makeRevealEngine(true);
    engine.start();
    settle(false);
    await vi.waitFor(() => expect(outcomes).toEqual(["failed"]));
    expect(backend.sceneVisible).toBe(true);
  });

  it("shows the content and reports timeout when a picture never settles", () => {
    vi.useFakeTimers();
    const { backend, engine, outcomes } = makeRevealEngine(true);
    engine.start();
    vi.advanceTimersByTime(STAGE_REVEAL_TIMEOUT_MS - 1);
    expect(backend.sceneVisible).toBe(false);
    vi.advanceTimersByTime(1);
    expect(backend.sceneVisible).toBe(true);
    expect(outcomes).toEqual(["timeout"]);
  });

  it("a settle after the timeout reports nothing more", async () => {
    vi.useFakeTimers();
    const { engine, outcomes, settle } = makeRevealEngine(true);
    engine.start();
    vi.advanceTimersByTime(STAGE_REVEAL_TIMEOUT_MS);
    settle(true);
    await Promise.resolve();
    expect(outcomes).toEqual(["timeout"]);
  });

  it("reveals at once when nothing is loading", () => {
    const { backend, engine, outcomes } = makeRevealEngine(false);
    engine.start();
    expect(backend.sceneVisible).toBe(true);
    expect(outcomes).toEqual(["loaded"]);
  });
});
