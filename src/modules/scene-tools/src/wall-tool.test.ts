// @vitest-environment node
// Exercises plain state and pure functions: no component render and no DOM API use, so
// the package-default jsdom environment would be constructed per file and never touched.
import { test, expect } from "vitest";
import { DocumentStore, AssetResolver, buildSceneDoc, buildSceneEntityDoc, type WireOperation } from "@shadowcat/core";
import { SceneInteractionBridge } from "@shadowcat/ui-kit";
import { fakeSceneHost } from "@shadowcat/ui-kit/test";
import { ToolController, makeWallTool, type ToolContext } from "./controller.svelte";

const ev = {} as PointerEvent;

function setup(withScene = true, viewedLevelBand?: () => { bottom: number; top: number } | null) {
  const docs = new DocumentStore();
  if (withScene) docs.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: buildSceneDoc("w1", {}, "scene-1") }] });
  let previews = 0;
  let cleared = 0;
  const bridge = new SceneInteractionBridge();
  bridge.attach(fakeSceneHost({ previewOverlay: () => { previews++; }, clearOverlay: () => { cleared++; } }));
  const sent: WireOperation[][] = [];
  const ctx: ToolContext = { scene: bridge, dispatchIntent: (ops) => sent.push(ops), documents: docs, assets: new AssetResolver(), world: "w1", role: "gm", sendPing: () => {}, t: (k) => k, viewedLevelBand };
  // Construct the controller so the tool is wired the same way the rail builds it.
  const controller = new ToolController(ctx);
  return { tool: makeWallTool(ctx, controller), controller, docs, sent, previews: () => previews, clears: () => cleared };
}

test("a wall drag previews then persists a wall doc with seg + both flags", () => {
  const { tool, sent, previews, clears } = setup();
  expect(tool.onPointerDown({ x: 0, y: 0 }, ev)).toBe(true);
  tool.onPointerMove({ x: 100, y: 50 }, ev);
  expect(previews()).toBeGreaterThan(0);
  tool.onPointerUp({ x: 100, y: 50 }, ev);
  expect(clears()).toBe(1);
  const op = sent[0][0];
  expect(op.op).toBe("create");
  if (op.op === "create") {
    expect(op.doc.doc_type).toBe("wall");
    expect(op.doc.parent_id).toBe("scene-1");
    expect(op.doc.engine).toMatchObject({ seg: { x1: 0, y1: 0, x2: 100, y2: 50 }, blocksSight: true, blocksMove: true, blocksLight: true });
  }
});

test("the wall tool reveals the wall layer while it is active", () => {
  expect(setup().tool.revealsWalls).toBe(true);
});

test("a no-extent click persists no wall; no active scene is unhandled", () => {
  const a = setup();
  a.tool.onPointerDown({ x: 5, y: 5 }, ev);
  a.tool.onPointerUp({ x: 5, y: 5 }, ev);
  expect(a.sent).toHaveLength(0);

  const b = setup(false);
  expect(b.tool.onPointerDown({ x: 0, y: 0 }, ev)).toBe(false);
});

test("with viewedLevelBand set, a new wall's engine body carries the expected elevation", () => {
  const { tool, sent } = setup(true, () => ({ bottom: 10, top: 20 }));
  tool.onPointerDown({ x: 0, y: 0 }, ev);
  tool.onPointerUp({ x: 100, y: 50 }, ev);
  const op = sent[0][0];
  if (op.op === "create") expect(op.doc.engine).toMatchObject({ elevation: { bottom: 10, top: 20 } });
});

test("with viewedLevelBand unset, a new wall's engine body's elevation stays null", () => {
  const { tool, sent } = setup(true);
  tool.onPointerDown({ x: 0, y: 0 }, ev);
  tool.onPointerUp({ x: 100, y: 50 }, ev);
  const op = sent[0][0];
  if (op.op === "create") expect(op.doc.engine).toMatchObject({ elevation: null });
});

/** Adds a wall (optionally a door) to scene-1 of `docs`; the scene hides its walls. */
function addWall(docs: DocumentStore, id: string, door?: "closed", elevation: { bottom: number; top: number } | null = null): void {
  const doc = buildSceneEntityDoc("w1", "scene-1", "wall", { seg: { x1: 0, y1: 100, x2: 200, y2: 100 }, blocksSight: true, blocksMove: true, blocksLight: true, elevation, ...(door ? { door } : {}) });
  docs.applyCommand({ seq: docs.appliedSeq + 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: { ...doc, id } }] });
}

test("a click on a plain wall of a scene that hides its walls picks it for editing, and sends nothing", () => {
  const { tool, controller, docs, sent } = setup();
  addWall(docs, "plain");
  tool.onPointerDown({ x: 100, y: 102 }, ev);
  tool.onPointerUp({ x: 100, y: 102 }, ev);
  expect(controller.editingEntity).toEqual({ kind: "wall", id: "plain" });
  expect(sent).toHaveLength(0);
});

test("a click on a door wall picks it for editing too", () => {
  const { tool, controller, docs } = setup();
  addWall(docs, "door", "closed");
  tool.onPointerDown({ x: 50, y: 100 }, ev);
  tool.onPointerUp({ x: 50, y: 100 }, ev);
  expect(controller.editingEntity).toEqual({ kind: "wall", id: "door" });
});

test("a click away from every wall picks nothing, and a drag that starts on a wall still draws a wall", () => {
  const { tool, controller, docs, sent } = setup();
  addWall(docs, "plain");
  tool.onPointerDown({ x: 100, y: 500 }, ev);
  tool.onPointerUp({ x: 100, y: 500 }, ev);
  expect(controller.editingEntity).toBeNull();
  tool.onPointerDown({ x: 100, y: 100 }, ev);
  tool.onPointerUp({ x: 100, y: 300 }, ev);
  expect(controller.editingEntity).toBeNull();
  expect(sent).toHaveLength(1);
});

test("a click on empty canvas clears the picked wall", () => {
  const { tool, controller, docs } = setup();
  addWall(docs, "plain");
  tool.onPointerDown({ x: 100, y: 102 }, ev);
  tool.onPointerUp({ x: 100, y: 102 }, ev);
  expect(controller.editingEntity).toEqual({ kind: "wall", id: "plain" });
  tool.onPointerDown({ x: 100, y: 500 }, ev);
  tool.onPointerUp({ x: 100, y: 500 }, ev);
  expect(controller.editingEntity).toBeNull();
});

test("the pick reaches only walls whose band holds the viewed level's bottom", () => {
  const { tool, controller, docs } = setup(true, () => ({ bottom: 0, top: 10 }));
  addWall(docs, "upstairs", undefined, { bottom: 30, top: 40 });
  tool.onPointerDown({ x: 100, y: 102 }, ev);
  tool.onPointerUp({ x: 100, y: 102 }, ev);
  expect(controller.editingEntity).toBeNull();
  addWall(docs, "here", undefined, { bottom: 0, top: 10 });
  tool.onPointerDown({ x: 100, y: 102 }, ev);
  tool.onPointerUp({ x: 100, y: 102 }, ev);
  expect(controller.editingEntity).toEqual({ kind: "wall", id: "here" });
});
