// @vitest-environment node
// Exercises plain state and pure functions: no component render and no DOM API use, so
// the package-default jsdom environment would be constructed per file and never touched.
import { test, expect } from "vitest";
import { noticeOncePerGesture, DocumentStore, AssetResolver, PathfindError, buildSceneDoc, buildTokenDoc, type WireOperation, type MoveStream } from "@shadowcat/core";
import type { Point } from "@shadowcat/render";
import { SceneInteractionBridge, TokenSelection } from "@shadowcat/ui-kit";
import { fakeSceneHost } from "@shadowcat/ui-kit/test";
import { makeMeasureTool, ToolController, type ToolContext } from "./controller.svelte";

/** Stub PointerEvent for tests that need to pass an event object. */
function ev(): PointerEvent { return {} as PointerEvent; }

/** Drain the microtask queue so async pathfind stubs resolve. */
function flush(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}
/** Alias used by commit-gesture tests. */
const drain = flush;

/** A `moveRequest` stub for the one token a route commit moves.
 * @param answer Answers that token with its stream.
 * @returns The stub in the tool context's shape.
 * @example
 * ```
 * const moveRequest = oneToken(() => new Promise<MoveStream>(() => {}));
 * ```
 */
function oneToken(
  answer: (scene: string, tokenId: string, path: [number, number][], gesture?: object) => Promise<MoveStream>,
): NonNullable<ToolContext["moveRequest"]> {
  return (scene, [{ tokenId, path }], gesture) =>
    answer(scene, tokenId, path, gesture).then((stream) => ({ streams: [stream], refused: null }));
}

function setup() {
  const measures: Array<{ from: Point; to: Point; label: string }> = [];
  let cleared = 0;
  const bridge = new SceneInteractionBridge();
  bridge.attach(fakeSceneHost({
    gridDistance: () => 3,
    drawMeasure: (from, to, label) => measures.push({ from, to, label }),
    clearMeasure: () => { cleared++; },
  }));
  const sent: WireOperation[][] = [];
  const ctx: ToolContext = { scene: bridge, dispatchIntent: (ops) => sent.push(ops), documents: new DocumentStore(), assets: new AssetResolver(), world: "w1", role: "gm", sendPing: () => {}, t: (k) => k };
  return { tool: makeMeasureTool(ctx), measures, sent, clears: () => cleared };
}

test("measuring draws the distance label and persists nothing", () => {
  const { tool, measures, sent, clears } = setup();
  expect(tool.onPointerDown({ x: 0, y: 0 }, ev())).toBe(true);
  tool.onPointerMove({ x: 300, y: 0 }, ev());
  // No scene is viewed in this fixture: the fallback labels through the route branch's own
  // `formatCellDistance`, against `activeScene`'s no-scene default { perCell: 5, unit: "ft" } —
  // 3 cells (the `gridDistance` stub) × 5 = "15 ft", not a bare cell count.
  expect(measures.at(-1)).toEqual({ from: { x: 0, y: 0 }, to: { x: 300, y: 0 }, label: "15 ft" });
  tool.onPointerUp({ x: 300, y: 0 }, ev());
  expect(clears()).toBe(1);
  expect(sent).toHaveLength(0); // client-local: no document, no broadcast
});

// --- Route-mode tests ---

/** A translator that marks every call with its key and params, so a label assertion proves the
 * string went through `ctx.t` — there is no English default a label could have come from. */
const markedT: ToolContext["t"] = (key, params) => `<${key}${params ? ":" + JSON.stringify(params) : ""}>`;

/** Build a ToolContext with a scene + token seeded, a single token selected, and a pathfind stub. */
function setupRoute(over: {
  pathfind?: ToolContext["pathfind"];
  tokenIds?: string[];
  now?: ToolContext["now"];
  scheduleTimeout?: ToolContext["scheduleTimeout"];
  clearScheduledTimeout?: ToolContext["clearScheduledTimeout"];
  /** Scene-level vision overrides. Absent ⇒ grid-stepped default. */
  sceneVision?: { movementModel?: "grid-stepped" | "continuous" };
  /** Advisory combat seam; absent ⇒ no active combat (plain budget label). */
  combat?: ToolContext["combat"];
  /** Translate seam; absent ⇒ `markedT`. */
  t?: ToolContext["t"];
} = {}) {
  const docs = new DocumentStore();
  // Scene with grid.distance so the budget label can be computed.
  docs.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [
      {
        op: "create",
        doc: buildSceneDoc("w1", {
          grid: { kind: "square", size: 100, distance: { perCell: 5, unit: "ft" } },
          ...(over.sceneVision
            ? {
                vision: {
                  losRestriction: null, fog: null, observerVision: null, movementRestriction: null,
                  movementModel: over.sceneVision.movementModel ?? null, fogPooling: null,
                },
              }
            : {}),
        }, "s1"),
      },
      {
        op: "create",
        doc: buildTokenDoc("w1", "s1", { x: 50, y: 50, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false }, "tok-1"),
      },
    ],
  });

  const overlays: unknown[][] = [];
  const measures: Array<{ label: string }> = [];
  let measureClears = 0;
  let overlayClears = 0;

  const bridge = new SceneInteractionBridge();
  bridge.attach(fakeSceneHost({
    snap: (p: Point) => p,
    gridDistance: () => 1,
    previewOverlay: (shapes) => overlays.push([...shapes]),
    clearOverlay: () => { overlayClears++; },
    drawMeasure: (_f, _t, label) => measures.push({ label }),
    clearMeasure: () => { measureClears++; },
  }));

  const tokenIds = over.tokenIds ?? ["tok-1"];
  const sel = new TokenSelection();
  sel.set(tokenIds);

  const ctx: ToolContext = {
    scene: bridge,
    dispatchIntent: () => {},
    documents: docs,
    assets: new AssetResolver(),
    world: "w1",
    role: "gm",
    sendPing: () => {},
    tokenSelection: sel,
    pathfind: over.pathfind,
    now: over.now,
    scheduleTimeout: over.scheduleTimeout,
    clearScheduledTimeout: over.clearScheduledTimeout,
    combat: over.combat,
    t: over.t ?? markedT,
  };

  return { tool: makeMeasureTool(ctx), overlays, measures, overlayClears: () => overlayClears, measureClears: () => measureClears };
}

/** A fake `CombatApi` exposing only `activeFor`, returning a combat whose
 * `engine.movement.enforcement` is `enforcement` for every scene. */
function fakeCombat(enforcement: "none" | "warn" | "hard"): ToolContext["combat"] {
  return {
    activeFor: () =>
      ({
        id: "combat-1",
        engine: { movement: { resource: null, interpretation: "per_cell", enforcement } },
      }) as never,
  } as unknown as ToolContext["combat"];
}

test("measure tool routes via pathfind for the selected token and previews the path", async () => {
  const pathfind: ToolContext["pathfind"] = async () => ({
    path: [[50, 50], [150, 50]] as [number, number][],
    cost: 2,
    arrested: false,
      truncated: false,
      budgetCells: null,
  });
  const { tool, overlays, measures } = setupRoute({ pathfind });

  tool.onPointerDown({ x: 50, y: 50 }, ev());
  tool.onPointerMove({ x: 150, y: 50 }, ev());
  await flush(); // allow the async pathfind to resolve

  expect(overlays.length).toBeGreaterThan(0); // a routed polyline was previewed
  expect(measures.length).toBeGreaterThan(0);
  expect(measures.at(-1)!.label).toContain("10 ft"); // budget = cost(2) × perCell(5)
});

test("Warn overage: label gets the over-budget suffix, stroke turns ROUTE_WARN_COLOR", async () => {
  const pathfind: ToolContext["pathfind"] = async () => ({
    path: [[50, 50], [150, 50]] as [number, number][],
    cost: 7,
    arrested: false,
    truncated: false,
    budgetCells: 5,
  });
  const { tool, overlays, measures } = setupRoute({ pathfind, combat: fakeCombat("warn") });

  tool.onPointerDown({ x: 50, y: 50 }, ev());
  tool.onPointerMove({ x: 150, y: 50 }, ev());
  await flush();

  expect(measures.at(-1)!.label).toBe('35 ft · <tools.overBudget:{"over":"10 ft"}>');
  const stroke = (overlays.at(-1)![0] as { stroke: { color: number } }).stroke;
  expect(stroke.color).toBe(0xffa500);
});

test("Hard truncation: label gets the budget-stop suffix, polyline stroke is unchanged", async () => {
  const pathfind: ToolContext["pathfind"] = async () => ({
    path: [[50, 50], [150, 50]] as [number, number][],
    cost: 7,
    arrested: false,
    truncated: true,
    budgetCells: 5,
  });
  const { tool, overlays, measures } = setupRoute({ pathfind, combat: fakeCombat("hard") });

  tool.onPointerDown({ x: 50, y: 50 }, ev());
  tool.onPointerMove({ x: 150, y: 50 }, ev());
  await flush();

  expect(measures.at(-1)!.label).toBe("35 ft · <tools.budgetStop>");
  const stroke = (overlays.at(-1)![0] as { stroke: { color: number } }).stroke;
  expect(stroke.color).toBe(0x3399ff);
});

test("no overage/stop suffix under none enforcement, a null budget, or no active combat", async () => {
  const base = { path: [[50, 50], [150, 50]] as [number, number][], cost: 7, arrested: false };

  // enforcement: "none"
  {
    const pathfind: ToolContext["pathfind"] = async () => ({ ...base, truncated: false, budgetCells: 5 });
    const { tool, measures } = setupRoute({ pathfind, combat: fakeCombat("none") });
    tool.onPointerDown({ x: 50, y: 50 }, ev());
    tool.onPointerMove({ x: 150, y: 50 }, ev());
    await flush();
    expect(measures.at(-1)!.label).toBe("35 ft");
  }

  // budgetCells: null under Warn
  {
    const pathfind: ToolContext["pathfind"] = async () => ({ ...base, truncated: false, budgetCells: null });
    const { tool, measures } = setupRoute({ pathfind, combat: fakeCombat("warn") });
    tool.onPointerDown({ x: 50, y: 50 }, ev());
    tool.onPointerMove({ x: 150, y: 50 }, ev());
    await flush();
    expect(measures.at(-1)!.label).toBe("35 ft");
  }

  // no active combat
  {
    const pathfind: ToolContext["pathfind"] = async () => ({ ...base, truncated: false, budgetCells: 5 });
    const { tool, measures } = setupRoute({ pathfind });
    tool.onPointerDown({ x: 50, y: 50 }, ev());
    tool.onPointerMove({ x: 150, y: 50 }, ev());
    await flush();
    expect(measures.at(-1)!.label).toBe("35 ft");
  }
});

test("arrested keeps its warning suffix alongside a Warn overage label", async () => {
  const pathfind: ToolContext["pathfind"] = async () => ({
    path: [[50, 50], [150, 50]] as [number, number][],
    cost: 7,
    arrested: true,
    truncated: false,
    budgetCells: 5,
  });
  const { tool, measures } = setupRoute({ pathfind, combat: fakeCombat("warn") });

  tool.onPointerDown({ x: 50, y: 50 }, ev());
  tool.onPointerMove({ x: 150, y: 50 }, ev());
  await flush();

  expect(measures.at(-1)!.label).toBe('35 ft · <tools.overBudget:{"over":"10 ft"}> ⚠');
});

test("measure tool falls back to plain anchor-point measure when no token is selected", () => {
  const pathfinderCalled: boolean[] = [];
  const pathfind: ToolContext["pathfind"] = async () => {
    pathfinderCalled.push(true);
    return { path: [], cost: 0, arrested: false, truncated: false, budgetCells: null };
  };
  // Build the route context but override tokenIds to empty — no selection.
  const { tool, overlays } = setupRoute({ pathfind, tokenIds: [] });

  tool.onPointerDown({ x: 0, y: 0 }, ev());
  tool.onPointerMove({ x: 100, y: 0 }, ev());
  tool.onPointerUp({ x: 100, y: 0 }, ev());

  expect(pathfinderCalled).toHaveLength(0); // fallback: plain measure, no pathfind
  expect(overlays).toHaveLength(0);         // no overlay in plain-measure mode
});

test("measure tool clears overlay and measure label on pointer up (mid-gesture-clear)", async () => {
  const pathfind: ToolContext["pathfind"] = async () => ({
    path: [[50, 50], [150, 50]] as [number, number][],
    cost: 2,
    arrested: false,
      truncated: false,
      budgetCells: null,
  });
  const { tool, overlayClears, measureClears } = setupRoute({ pathfind });

  tool.onPointerDown({ x: 50, y: 50 }, ev());
  tool.onPointerMove({ x: 150, y: 50 }, ev());
  await flush();
  tool.onPointerUp({ x: 150, y: 50 }, ev());

  expect(overlayClears()).toBeGreaterThan(0);   // overlay cleared on release
  expect(measureClears()).toBeGreaterThan(0);   // measure label cleared on release
});

test("measure tool with no pathfind function falls back to plain measure", () => {
  // No pathfind: undefined means the seam is absent (e.g. older host).
  const measures: Array<{ from: Point; to: Point; label: string }> = [];
  let cleared = 0;
  const bridge = new SceneInteractionBridge();
  bridge.attach(fakeSceneHost({
    gridDistance: () => 4,
    drawMeasure: (from, to, label) => measures.push({ from, to, label }),
    clearMeasure: () => { cleared++; },
  }));
  const sel = new TokenSelection();
  sel.set(["tok-1"]);
  const ctx: ToolContext = {
    scene: bridge,
    dispatchIntent: () => {},
    documents: new DocumentStore(),
    assets: new AssetResolver(),
    world: "w1",
    role: "gm",
    sendPing: () => {}, t: (k) => k,
    tokenSelection: sel,
    // pathfind intentionally omitted — defensive fallback
  };
  const tool = makeMeasureTool(ctx);

  tool.onPointerDown({ x: 0, y: 0 }, ev());
  tool.onPointerMove({ x: 200, y: 0 }, ev());
  // No scene doc exists in this fixture's DocumentStore: `activeScene` returns null, so the
  // fallback labels through its no-scene default { perCell: 5, unit: "ft" } — 4 cells (the
  // `gridDistance` stub) × 5 = "20 ft", the SAME formatter the route branch uses.
  expect(measures.at(-1)?.label).toBe("20 ft");
  tool.onPointerUp({ x: 200, y: 0 }, ev());
  expect(cleared).toBe(1);
});

test("measure tool onDeactivate clears route overlay on tool swap (mid-gesture-clear on toggle)", async () => {
  // Verifies the ToolController.toggle contract: when switching away from measure mid-gesture,
  // onDeactivate fires and clears the live overlay + budget label. We test onDeactivate
  // directly because ToolController.toggle calls tool.onDeactivate?.() before swapping.
  const { tool, overlayClears, measureClears } = setupRoute({
    pathfind: async () => ({ path: [[50, 50], [150, 50]] as [number, number][], cost: 2, arrested: false, truncated: false, budgetCells: null }),
  });

  tool.onPointerDown({ x: 50, y: 50 }, ev());
  tool.onPointerMove({ x: 150, y: 50 }, ev());
  await flush();

  const before = overlayClears() + measureClears();
  tool.onDeactivate!();
  expect(overlayClears() + measureClears()).toBeGreaterThan(before);
});

test("ToolController.toggle fires onDeactivate on outgoing measure tool", () => {
  // End-to-end: toggle measure → toggle ping → ToolController must call onDeactivate on
  // the outgoing measure tool, which in turn calls clearRoute (clearOverlay + clearMeasure).
  const docs = new DocumentStore();
  docs.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [
      { op: "create", doc: buildSceneDoc("w1", { grid: { kind: "square", size: 100, distance: null } }, "s1") },
    ],
  });

  let overlayCleared = 0;
  let measureCleared = 0;
  const bridge = new SceneInteractionBridge();
  bridge.attach(fakeSceneHost({
    clearOverlay: () => { overlayCleared++; },
    clearMeasure: () => { measureCleared++; },
  }));

  const ctx: ToolContext = {
    scene: bridge,
    dispatchIntent: () => {},
    documents: docs,
    assets: new AssetResolver(),
    world: "w1",
    role: "gm",
    sendPing: () => {}, t: (k) => k,
  };

  const controller = new ToolController(ctx);
  controller.toggle("measure"); // activate measure tool

  const before = overlayCleared + measureCleared;
  controller.toggle("ping");   // swap to ping — must fire measure.onDeactivate
  // clearRoute calls clearOverlay + clearMeasure, so the combined count must increase.
  expect(overlayCleared + measureCleared).toBeGreaterThan(before);
});

test("measure tool accumulates multiple waypoints and passes them to pathfind in order", async () => {
  // Verifies that two onPointerDown clicks build [wp1, wp2, goal] for the pathfind call.
  const docs = new DocumentStore();
  docs.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [
      { op: "create", doc: buildSceneDoc("w1", { grid: { kind: "square", size: 100, distance: { perCell: 5, unit: "ft" } } }, "s1") },
      { op: "create", doc: buildTokenDoc("w1", "s1", { x: 50, y: 50, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false }, "tok-1") },
    ],
  });

  const calls: { start: [number,number]; waypoints: [number,number][] }[] = [];
  const pathfind: ToolContext["pathfind"] = async (_, start, waypoints) => {
    calls.push({ start, waypoints: [...waypoints] });
    return { path: [[start[0], start[1]], [waypoints.at(-1)![0], waypoints.at(-1)![1]]] as [number,number][], cost: waypoints.length, arrested: false, truncated: false, budgetCells: null };
  };

  const bridge = new SceneInteractionBridge();
  bridge.attach(fakeSceneHost({ snap: (p: Point) => p, previewOverlay: () => {}, clearOverlay: () => {}, drawMeasure: () => {}, clearMeasure: () => {} }));

  const sel = new TokenSelection();
  sel.set(["tok-1"]);
  const ctx: ToolContext = { scene: bridge, dispatchIntent: () => {}, documents: docs, assets: new AssetResolver(), world: "w1", role: "gm", sendPing: () => {}, t: (k) => k, tokenSelection: sel, pathfind };

  const tool = makeMeasureTool(ctx);

  // Click waypoint 1 at (100,50), waypoint 2 at (150,50), then hover to goal (200,50).
  tool.onPointerDown({ x: 100, y: 50 }, ev()); // wp1 pushed
  tool.onPointerDown({ x: 150, y: 50 }, ev()); // wp2 pushed
  tool.onPointerMove({ x: 200, y: 50 }, ev()); // triggers pathfind([100,50],[150,50],[200,50])
  await flush();

  expect(calls).toHaveLength(1);
  // start is the token center (50,50), NOT the first waypoint.
  expect(calls[0].start).toEqual([50, 50]);
  // waypoints must be [wp1, wp2, goal] in order.
  expect(calls[0].waypoints).toEqual([[100, 50], [150, 50], [200, 50]]);
});

test("route preview names the single selected token in the pathfind call", async () => {
  const calls: (string | undefined)[] = [];
  const pathfind: ToolContext["pathfind"] = async (_scene, _start, waypoints, _fp, token) => {
    calls.push(token);
    return { path: [[50, 50], [waypoints.at(-1)![0], waypoints.at(-1)![1]]] as [number, number][], cost: 1, arrested: false, truncated: false, budgetCells: null };
  };
  const { tool } = setupRoute({ pathfind });

  tool.onPointerDown({ x: 50, y: 50 }, ev());
  tool.onPointerMove({ x: 150, y: 50 }, ev());
  await flush();

  expect(calls).toEqual(["tok-1"]);
});

test("commit's fallback pathfind also names the single selected token", async () => {
  const calls: (string | undefined)[] = [];
  const pathfind: ToolContext["pathfind"] = async (_scene, _start, waypoints, _fp, token) => {
    calls.push(token);
    return { path: [[0, 0], [waypoints.at(-1)![0], waypoints.at(-1)![1]]] as [number, number][], cost: 1, arrested: false, truncated: false, budgetCells: null };
  };
  const { ctx, now } = seedRouteCtx({
    pathfind,
    moveRequest: oneToken(async (_s, tokenId, path) => ({ requestId: "r1", tokenId, mover: "u1", scene: "s1", startServerMs: 0, durationMs: 300, stop: path.at(-1)!, samples: [], moverVision: null, moverLight: null, cost: 1, truncated: false })),
    tokenAt: { id: "tok1", x: 0, y: 0 },
  });
  const tool = makeMeasureTool(ctx);

  // No preceding pointer-move, so there is no cached preview path — the double-click
  // forces commitRoute's own fallback pathfind call rather than reusing lastPreviewedPath.
  tool.onPointerDown({ x: 100, y: 100 }, ev()); tool.onPointerUp({ x: 100, y: 100 }, ev());
  now.advance(100);
  tool.onPointerDown({ x: 100, y: 100 }, ev()); tool.onPointerUp({ x: 100, y: 100 }, ev());
  await drain();

  expect(calls).toEqual(["tok1"]);
});

test("route mode is never entered with zero or multiple tokens selected, so pathfind never sees a token id", () => {
  const pathfinderCalled: unknown[] = [];
  const pathfind: ToolContext["pathfind"] = async (_scene, _start, _waypoints, _fp, token) => {
    pathfinderCalled.push(token);
    return { path: [], cost: 0, arrested: false, truncated: false, budgetCells: null };
  };
  const { tool: multiTool, overlays: multiOverlays } = setupRoute({ pathfind, tokenIds: ["tok-1", "tok-2"] });

  multiTool.onPointerDown({ x: 50, y: 50 }, ev());
  multiTool.onPointerMove({ x: 150, y: 50 }, ev());
  multiTool.onPointerUp({ x: 150, y: 50 }, ev());

  expect(pathfinderCalled).toHaveLength(0); // multi-selection: falls back to plain measure
  expect(multiOverlays).toHaveLength(0);
});

test("route mode: an arrested PathResult appends an arrest marker to the budget label", async () => {
  const pathfind: ToolContext["pathfind"] = async () => ({
    path: [[50, 50], [150, 50]] as [number, number][],
    cost: 2,
    arrested: true,
      truncated: false,
      budgetCells: null,
  });
  const { tool, measures } = setupRoute({ pathfind });

  tool.onPointerDown({ x: 50, y: 50 }, ev());
  tool.onPointerMove({ x: 150, y: 50 }, ev());
  await flush(); // allow the async pathfind to resolve

  expect(measures.at(-1)!.label).toContain("10 ft"); // budget = cost(2) × perCell(5)
  expect(measures.at(-1)!.label).toContain("⚠"); // arrest marker
});

test("route mode on a continuous-movement scene labels the wire cost as cells, not a doubled scene-unit value", async () => {
  // `SceneEcs::pathfind`'s wire contract is ONE unit, cells, on every movement model. A test that
  // stubs `pathfind`'s cost with an arbitrary number and asserts no label cannot catch a server
  // sending a world-unit value here and the client multiplying it by `perCell` a second time.
  // This test feeds a cost in the unit the server sends — a plain cell count, indistinguishable
  // in shape from a grid-stepped route's cost — and asserts the SAME single-multiply label math
  // applies regardless of `movementModel`.
  const pathfind: ToolContext["pathfind"] = async () => ({
    path: [[50, 50], [550, 50]] as [number, number][],
    cost: 5, // cells: a 500-scene-unit straight route at cell 100
    arrested: false,
      truncated: false,
      budgetCells: null,
  });
  const { tool, measures } = setupRoute({ pathfind, sceneVision: { movementModel: "continuous" } });

  tool.onPointerDown({ x: 50, y: 50 }, ev());
  tool.onPointerMove({ x: 550, y: 50 }, ev());
  await flush();

  // budget = cost(5 cells) × perCell(5) = 25 ft. A double-multiply regression (the client
  // treating an already-world-unit server cost as cells again) would instead read 2500 ft.
  expect(measures.at(-1)!.label).toContain("25 ft");
});

/** A deterministic logical clock + timer scheduler pair for route-preview debounce tests.
 * Pairs with `ctx.now`/`ctx.scheduleTimeout`/`ctx.clearScheduledTimeout` so `advance()` moves
 * BOTH the logical clock and any scheduled deferred-fire timers together — no real `setTimeout`
 * is ever armed, so a test that ends after a suppressed move (without a subsequent immediate-fire
 * or explicit teardown) cannot leave a background timer to fire during a later, unrelated test. */
interface FakeClock {
  now: () => number;
  scheduleTimeout: (fn: () => void, ms: number) => unknown;
  clearScheduledTimeout: (handle: unknown) => void;
  /** Advances the logical clock by `ms`, synchronously firing (in due-time order) any scheduled
   * timers whose due time falls within the advanced window. */
  advance(ms: number): void;
}

function makeFakeClock(initial = 0): FakeClock {
  let t = initial;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => t,
    scheduleTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: t + ms, fn });
      return id;
    },
    clearScheduledTimeout: (handle) => { timers.delete(handle as number); },
    advance(ms) {
      const target = t + ms;
      for (;;) {
        let due: [number, { at: number; fn: () => void }] | null = null;
        for (const entry of timers) {
          if (entry[1].at <= target && (due === null || entry[1].at < due[1].at)) due = entry;
        }
        if (due === null) break;
        timers.delete(due[0]);
        t = due[1].at;
        due[1].fn();
      }
      t = target;
    },
  };
}

test("rapid pointer moves during route preview are debounced to a bounded request rate, leading-edge", () => {
  const calls: number[] = [];
  const pathfind: ToolContext["pathfind"] = () =>
    new Promise((res) => { calls.push(1); res({ path: [[50, 50], [150, 50]], cost: 2, arrested: false, truncated: false, budgetCells: null }); });
  const clock = makeFakeClock();
  const { tool } = setupRoute({ pathfind, now: clock.now, scheduleTimeout: clock.scheduleTimeout, clearScheduledTimeout: clock.clearScheduledTimeout });

  tool.onPointerDown({ x: 50, y: 50 }, ev());
  tool.onPointerMove({ x: 60, y: 50 }, ev()); // leading-edge: fires immediately
  tool.onPointerMove({ x: 70, y: 50 }, ev()); // fires immediately after — suppressed
  tool.onPointerMove({ x: 80, y: 50 }, ev()); // still within the debounce window — suppressed
  expect(calls.length).toBe(1); // leading-edge: only the FIRST move in the burst fired

  clock.advance(1000); // well past the debounce window; also fires the deferred timer
  tool.onPointerMove({ x: 90, y: 50 }, ev()); // idle again — next move fires immediately
  expect(calls.length).toBe(3); // the deferred fire (from the last suppressed move) + this one
});

test("a stale route-preview pathfind response is ignored via the pendingSeq guard", async () => {
  // The debounce reduces REQUEST volume only: it must not touch or weaken the last-write-wins
  // staleness check on RESPONSES.
  const resolvers: Array<(r: { path: [number, number][]; cost: number; arrested: boolean; truncated: boolean; budgetCells: number | null }) => void> = [];
  const pathfind: ToolContext["pathfind"] = () => new Promise((res) => { resolvers.push(res); });
  const clock = makeFakeClock();
  const { tool, measures } = setupRoute({ pathfind, now: clock.now, scheduleTimeout: clock.scheduleTimeout, clearScheduledTimeout: clock.clearScheduledTimeout });

  tool.onPointerDown({ x: 50, y: 50 }, ev());
  tool.onPointerMove({ x: 60, y: 50 }, ev()); // request #1 (leading-edge)
  clock.advance(1000); // idle again
  tool.onPointerMove({ x: 200, y: 50 }, ev()); // request #2 (leading-edge)
  expect(resolvers.length).toBe(2);

  // Resolve the NEWER request first, then the STALE one — the stale one must be ignored.
  resolvers[1]({ path: [[50, 50], [200, 50]], cost: 4, arrested: false, truncated: false, budgetCells: null });
  await flush();
  resolvers[0]({ path: [[50, 50], [60, 50]], cost: 1, arrested: false, truncated: false, budgetCells: null });
  await flush();

  expect(measures.at(-1)!.label).toContain("20 ft"); // request #2's budget: cost(4) × perCell(5)
});

test("a move suppressed by the debounce still fires once the cooldown elapses, even with no further move event (hover-only stop)", () => {
  const calls: number[] = [];
  const pathfind: ToolContext["pathfind"] = () =>
    new Promise((res) => { calls.push(1); res({ path: [[50, 50], [150, 50]], cost: 2, arrested: false, truncated: false, budgetCells: null }); });
  const clock = makeFakeClock();
  const { tool } = setupRoute({ pathfind, now: clock.now, scheduleTimeout: clock.scheduleTimeout, clearScheduledTimeout: clock.clearScheduledTimeout });

  tool.onPointerDown({ x: 50, y: 50 }, ev());
  tool.onPointerMove({ x: 60, y: 50 }, ev()); // leading-edge: fires immediately
  tool.onPointerMove({ x: 70, y: 50 }, ev()); // suppressed (within cooldown)
  expect(calls.length).toBe(1);

  // The cursor comes to rest here — no further onPointerMove ever arrives.
  clock.advance(200); // well past the debounce window; synchronously fires the deferred timer
  expect(calls.length).toBe(2); // the deferred fire sent the latest suppressed goal
});

test("clearing the route before the deferred timer elapses cancels it (no leaked-timer stray request)", () => {
  const calls: number[] = [];
  const pathfind: ToolContext["pathfind"] = () =>
    new Promise((res) => { calls.push(1); res({ path: [[50, 50], [150, 50]], cost: 2, arrested: false, truncated: false, budgetCells: null }); });
  const clock = makeFakeClock();
  const { tool } = setupRoute({ pathfind, now: clock.now, scheduleTimeout: clock.scheduleTimeout, clearScheduledTimeout: clock.clearScheduledTimeout });

  tool.onPointerDown({ x: 50, y: 50 }, ev());
  tool.onPointerMove({ x: 60, y: 50 }, ev()); // leading-edge: fires immediately
  tool.onPointerMove({ x: 70, y: 50 }, ev()); // suppressed — schedules a deferred timer
  expect(calls.length).toBe(1);

  tool.onPointerUp({ x: 70, y: 50 }, ev()); // release: clearRoute() must cancel the timer

  clock.advance(200); // past when the deferred fire would have run — must NOT re-fire it
  expect(calls.length).toBe(1); // no stray request from the leaked timer
});

// --- Route-commit (double-click) tests ---

/** Controllable clock injected into ctx.now for double-click timing tests. */
interface FakeNow {
  /** Returns the current fake timestamp. */
  (): number;
  /** Advance the fake clock by `ms` milliseconds. */
  advance(ms: number): void;
}

function makeFakeNow(initial = 0): FakeNow {
  let t = initial;
  const fn = (): number => t;
  fn.advance = (ms: number): void => { t += ms; };
  return fn;
}

/**
 * Build a ToolContext wired for route-commit tests: a scene + token seeded in the store,
 * a single token selected, injected pathfind/moveRequest/animateAlongPath stubs, and
 * a controllable clock. Returns the ctx, the clock, and the backing store.
 */
function seedRouteCtx(over: {
  pathfind: ToolContext["pathfind"];
  moveRequest?: ToolContext["moveRequest"];
  dispatchIntent?: (ops: WireOperation[]) => void;
  animateAlongPath?: (id: string, path: [number, number][]) => void;
  onClearOverlay?: () => void;
  onClearMeasure?: () => void;
  tokenAt: { id: string; x: number; y: number };
  /** Receives every toast the tool raises. */
  notify?: ToolContext["notify"];
  /** Scene-level vision overrides. Absent ⇒ grid-stepped default. */
  sceneVision?: { movementModel?: "grid-stepped" | "continuous" };
}): { ctx: ToolContext; now: FakeNow; docs: DocumentStore } {
  const docs = new DocumentStore();
  docs.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [
      {
        op: "create",
        doc: buildSceneDoc("w1", {
          grid: { kind: "square", size: 100, distance: { perCell: 5, unit: "ft" } },
          ...(over.sceneVision
            ? {
                vision: {
                  losRestriction: null, fog: null, observerVision: null, movementRestriction: null,
                  movementModel: over.sceneVision.movementModel ?? null, fogPooling: null,
                },
              }
            : {}),
        }, "s1"),
      },
      {
        op: "create",
        doc: buildTokenDoc("w1", "s1", {
          x: over.tokenAt.x, y: over.tokenAt.y, w: 100, h: 100, rotation: 0,
          visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false,
        }, over.tokenAt.id),
      },
    ],
  });

  // Sequence counter for the store-advancing default dispatchIntent.
  let seq = 2;

  const now = makeFakeNow();

  const animateSpy = over.animateAlongPath ?? (() => {});
  const bridge = new SceneInteractionBridge();
  bridge.attach(fakeSceneHost({
    snap: (p: Point) => p,
    previewOverlay: () => {},
    clearOverlay: over.onClearOverlay ?? (() => {}),
    drawMeasure: () => {},
    clearMeasure: over.onClearMeasure ?? (() => {}),
    animateAlongPath: animateSpy,
  }));

  const sel = new TokenSelection();
  sel.set([over.tokenAt.id]);

  // Default dispatchIntent applies each batch's ops into `docs` via applyCommand so
  // subsequent ctx.documents.get() calls see the updated system values.
  const defaultDispatch = (ops: WireOperation[]): void => {
    docs.applyCommand({ seq: seq++, world_id: "w1", author: "a", ts: 0, ops });
  };

  const ctx: ToolContext = {
    scene: bridge,
    dispatchIntent: over.dispatchIntent ?? defaultDispatch,
    documents: docs,
    t: (k) => k,
    assets: new AssetResolver(),
    world: "w1",
    role: "gm",
    sendPing: () => {},
    tokenSelection: sel,
    pathfind: over.pathfind,
    moveRequest: over.moveRequest,
    notify: over.notify,
    now,
  };

  return { ctx, now, docs };
}

test("double-click commits via moveRequest (animation is broadcast-driven)", async () => {
  const moves: Array<{ tokenId: string; path: [number,number][] }> = [];
  const moveRequest: ToolContext["moveRequest"] = oneToken(async (_s, tokenId, path) => {
    moves.push({ tokenId, path });
    return { requestId: "r1", tokenId, mover: "u1", scene: "s1", startServerMs: 0, durationMs: 300, stop: path.at(-1)!, samples: [], moverVision: null, moverLight: null, cost: 1, truncated: false };
  });
  const { ctx, now } = seedRouteCtx({
    pathfind: async () => ({ path: [[0,0],[100,0],[100,100]] as [number,number][], cost: 2, arrested: false, truncated: false, budgetCells: null }),
    moveRequest,
    tokenAt: { id: "tok1", x: 0, y: 0 },
  });
  const tool = makeMeasureTool(ctx);
  tool.onPointerDown({ x: 100, y: 100 }, ev()); tool.onPointerUp({ x: 100, y: 100 }, ev());
  now.advance(100);
  tool.onPointerDown({ x: 100, y: 100 }, ev()); tool.onPointerUp({ x: 100, y: 100 }, ev());
  await drain();
  expect(moves).toEqual([{ tokenId: "tok1", path: [[0,0],[100,0],[100,100]] }]);
  // Animation is now broadcast-driven via onMoveStream for all scene viewers.
});

test("commitRoute fires via moveRequest in a continuous-movement-model scene", async () => {
  // `commitRoute` never branches on `movementModel`: committing a route proceeds identically
  // on a continuous scene and a grid-stepped one, so the move fires here rather than being
  // suppressed.
  const moves: Array<{ tokenId: string; path: [number, number][] }> = [];
  const moveRequest: ToolContext["moveRequest"] = oneToken(async (_s, tokenId, path) => {
    moves.push({ tokenId, path });
    return { requestId: "r1", tokenId, mover: "u1", scene: "s1", startServerMs: 0, durationMs: 300, stop: path.at(-1)!, samples: [], moverVision: null, moverLight: null, cost: 1, truncated: false };
  });
  const { ctx, now } = seedRouteCtx({
    pathfind: async () => ({ path: [[0, 0], [100, 0], [100, 100]] as [number, number][], cost: 2, arrested: false, truncated: false, budgetCells: null }),
    moveRequest,
    tokenAt: { id: "tok1", x: 0, y: 0 },
    sceneVision: { movementModel: "continuous" },
  });
  const tool = makeMeasureTool(ctx);
  tool.onPointerDown({ x: 100, y: 100 }, ev()); tool.onPointerUp({ x: 100, y: 100 }, ev());
  now.advance(100);
  tool.onPointerDown({ x: 100, y: 100 }, ev()); tool.onPointerUp({ x: 100, y: 100 }, ev());
  await drain();
  expect(moves).toEqual([{ tokenId: "tok1", path: [[0, 0], [100, 0], [100, 100]] }]);
});

test("double-click commit while the session pause freezes movement sends no moveRequest and raises the paused notice", async () => {
  const moves: Array<unknown> = [];
  const notices: string[] = [];
  const { ctx, now } = seedRouteCtx({
    pathfind: async () => ({ path: [[0, 0], [100, 0], [100, 100]] as [number, number][], cost: 2, arrested: false, truncated: false, budgetCells: null }),
    moveRequest: oneToken(async (_s, tokenId, path) => {
      moves.push({ tokenId, path });
      return { requestId: "r1", tokenId, mover: "u1", scene: "s1", startServerMs: 0, durationMs: 300, stop: path.at(-1)!, samples: [], moverVision: null, moverLight: null, cost: 1, truncated: false };
    }),
    tokenAt: { id: "tok1", x: 0, y: 0 },
    notify: (message) => { notices.push(message); },
  });
  ctx.movesFrozen = () => true;
  const tool = makeMeasureTool(ctx);
  tool.onPointerDown({ x: 100, y: 100 }, ev()); tool.onPointerUp({ x: 100, y: 100 }, ev());
  now.advance(100);
  tool.onPointerDown({ x: 100, y: 100 }, ev()); tool.onPointerUp({ x: 100, y: 100 }, ev());
  await drain();
  expect(moves).toEqual([]);
  expect(notices).toEqual(["intent.rejected.paused"]);
});

test("a single click in route mode does NOT commit", async () => {
  const moves: Array<unknown> = [];
  const { ctx } = seedRouteCtx({
    pathfind: async () => ({ path: [[0, 0], [100, 0]] as [number, number][], cost: 1, arrested: false, truncated: false, budgetCells: null }),
    moveRequest: oneToken(async (_s, tokenId, path) => {
      moves.push({ tokenId, path });
      return { requestId: "r1", tokenId, mover: "u1", scene: "s1", startServerMs: 0, durationMs: 300, stop: path.at(-1)!, samples: [], moverVision: null, moverLight: null, cost: 1, truncated: false };
    }),
    tokenAt: { id: "tok1", x: 0, y: 0 },
  });
  const tool = makeMeasureTool(ctx);
  tool.onPointerDown({ x: 100, y: 0 }, ev());
  await drain();
  expect(moves.length).toBe(0); // moveRequest must not fire on a single click
});

test("route commit survives its own pointer-up: moveRequest resolves after pointer-up and still fires", async () => {
  // REGRESSION guard: in production, onPointerDown(double) is immediately followed by
  // onPointerUp. The commit's ownership must suppress clearRoute() in onPointerUp so the
  // route is not torn down under the in-flight moveRequest.
  //
  // The deferred moveRequest resolves ONLY after both pointer-ups to catch any code that
  // allows onPointerUp to tear the commit down.

  let resolveMoveRequest!: (r: MoveStream) => void;
  const deferredMoveRequest = oneToken(() => new Promise((res) => { resolveMoveRequest = res; }));

  let clearCount = 0;

  const { ctx, now } = seedRouteCtx({
    pathfind: async () => ({ path: [[0, 0], [200, 0], [200, 200]] as [number, number][], cost: 4, arrested: false, truncated: false, budgetCells: null }),
    moveRequest: deferredMoveRequest,
    onClearOverlay: () => { clearCount++; },
    tokenAt: { id: "tok1", x: 0, y: 0 },
  });

  const tool = makeMeasureTool(ctx);

  // First pointer-down — starts the double-click window.
  tool.onPointerDown({ x: 200, y: 200 }, ev());
  tool.onPointerUp({ x: 200, y: 200 }, ev()); // trailing up (real engine always sends up)

  // Advance time within DOUBLE_CLICK_MS, then second pointer-down → commit fires.
  now.advance(100);
  tool.onPointerDown({ x: 200, y: 200 }, ev()); // second down → commitRoute called
  // The commit owns the route from here: no teardown may happen until it settles.
  const clearsAtCommit = clearCount;
  tool.onPointerUp({ x: 200, y: 200 }, ev()); // trailing up on the double-click release

  // Let the internal pathfind resolve so moveRequest is called and resolveMoveRequest is assigned.
  // moveRequest itself is still deferred (resolveMoveRequest not yet called).
  await drain();

  // moveRequest has been called but NOT resolved. The commit's ownership must have suppressed
  // the trailing pointer-up's clearRoute, so no teardown has happened since the commit began.
  expect(clearCount).toBe(clearsAtCommit);
  const clearsBefore = clearCount;

  resolveMoveRequest({
    requestId: "r1", tokenId: "tok1", mover: "u1", scene: "s1",
    startServerMs: 0, durationMs: 500,
    stop: [200, 200] as [number, number],
    samples: [], moverVision: null, moverLight: null, cost: 1, truncated: false,
  });
  await drain();

  // The commit must have survived: finish() ran, calling clearRoute() → clearOverlay.
  expect(clearCount).toBeGreaterThan(clearsBefore);
});

test("rejected moveRequest calls clearRoute and does NOT animate", async () => {
  // Reject path: moveRequest rejects → overlay/measure cleared, no animation.
  let overlayClears = 0;
  let measureClears = 0;
  const animated: Array<{ id: string; path: [number, number][] }> = [];

  const { ctx, now } = seedRouteCtx({
    pathfind: async () => ({ path: [[0, 0], [100, 0]] as [number, number][], cost: 1, arrested: false, truncated: false, budgetCells: null }),
    moveRequest: async () => Promise.reject(new Error("server denied")),
    animateAlongPath: (id, path) => animated.push({ id, path }),
    onClearOverlay: () => { overlayClears++; },
    onClearMeasure: () => { measureClears++; },
    tokenAt: { id: "tok1", x: 0, y: 0 },
  });

  const tool = makeMeasureTool(ctx);

  // First click — seeds lastDownAt / lastDownPt.
  tool.onPointerDown({ x: 100, y: 0 }, ev());
  tool.onPointerUp({ x: 100, y: 0 }, ev());
  // Double-click within window → commitRoute fires.
  now.advance(100);
  tool.onPointerDown({ x: 100, y: 0 }, ev());
  tool.onPointerUp({ x: 100, y: 0 }, ev());
  await drain();

  expect(animated.length).toBe(0);              // no animation on reject
  expect(overlayClears + measureClears).toBeGreaterThan(0); // route cleared via finish()
});

test("cache-hit: commitRoute reuses lastPreviewedPath and does not call pathfind again", async () => {
  // Preview populates lastPreviewedPath; double-click commit reuses it — pathfind
  // must NOT be called a second time, and moveRequest receives the cached path.
  const pathfindCalls: number[] = [];
  const cachedPath: [number, number][] = [[0, 0], [100, 0], [100, 100]];

  const moveRequestReceived: Array<[number, number][]> = [];
  const moveRequest: ToolContext["moveRequest"] = oneToken(async (_s, _id, path) => {
    moveRequestReceived.push(path);
    return { requestId: "r1", tokenId: "tok1", mover: "u1", scene: "s1", startServerMs: 0, durationMs: 300, stop: path.at(-1)!, samples: [], moverVision: null, moverLight: null, cost: 1, truncated: false };
  });

  const { ctx, now } = seedRouteCtx({
    pathfind: async () => {
      pathfindCalls.push(1);
      return { path: cachedPath, cost: 2, arrested: false, truncated: false, budgetCells: null };
    },
    moveRequest,
    tokenAt: { id: "tok1", x: 0, y: 0 },
  });

  const tool = makeMeasureTool(ctx);

  // Seed the preview: onPointerMove triggers pathfind → lastPreviewedPath = cachedPath.
  tool.onPointerDown({ x: 100, y: 100 }, ev());
  tool.onPointerMove({ x: 100, y: 100 }, ev());
  await flush(); // let preview pathfind resolve → lastPreviewedPath populated

  const pathfindCallsAfterPreview = pathfindCalls.length;
  expect(pathfindCallsAfterPreview).toBeGreaterThan(0); // preview did call pathfind

  // Double-click at the same goal (no intermediate clear).
  now.advance(100);
  tool.onPointerDown({ x: 100, y: 100 }, ev());
  tool.onPointerUp({ x: 100, y: 100 }, ev());
  await drain();

  // Pathfind must NOT have been called again — commit reuses lastPreviewedPath.
  expect(pathfindCalls.length).toBe(pathfindCallsAfterPreview);
  // moveRequest must have received the cached path.
  expect(moveRequestReceived).toHaveLength(1);
  expect(moveRequestReceived[0]).toEqual(cachedPath);
});

test("stale commit resolve does not clear a newer commit's suppression flag", async () => {
  // Invariant: only the still-attached commit may release the tool's commit ownership.
  // Commit A starts → onDeactivate detaches A → tool reactivated → commit B starts →
  // A's moveRequest resolves. The detached settle must not release B's ownership, or a
  // trailing pointer-up tears B's route down before B settles.

  // Two independently-controllable deferreds so A and B resolve in controlled order.
  let resolveA!: (r: MoveStream) => void;
  let resolveB!: (r: MoveStream) => void;
  let callCount = 0;
  const deferredMoveRequest = oneToken(() =>
    new Promise((res) => {
      if (callCount === 0) { resolveA = res; } else { resolveB = res; }
      callCount++;
    }));

  let clearCount = 0;

  const { ctx, now } = seedRouteCtx({
    pathfind: async (_s, _start, waypoints) => ({
      path: [_start, waypoints.at(-1)!] as [number, number][],
      cost: 1,
      arrested: false,
      truncated: false,
      budgetCells: null,
    }),
    moveRequest: deferredMoveRequest,
    onClearOverlay: () => { clearCount++; },
    tokenAt: { id: "tok1", x: 0, y: 0 },
  });

  const tool = makeMeasureTool(ctx);

  // Start commit A via double-click, then detach it with onDeactivate.
  tool.onPointerDown({ x: 100, y: 0 }, ev());
  now.advance(100);
  tool.onPointerDown({ x: 100, y: 0 }, ev()); // double-click → commit A in flight
  await drain(); // let A's pathfind resolve so moveRequest is called
  tool.onDeactivate!(); // detaches A; its request keeps running

  // Start commit B (tool reactivated on same instance, as ToolController reuses instances).
  tool.onPointerDown({ x: 200, y: 0 }, ev()); // first click of new double-click
  now.advance(100);
  tool.onPointerDown({ x: 200, y: 0 }, ev()); // double-click → commit B in flight
  await drain(); // let B's pathfind resolve so moveRequest is called
  const clearsAtB = clearCount;

  // A resolves while B is in flight. A is detached, so its settle must not release B's ownership.
  resolveA({ requestId: "rA", tokenId: "tok1", mover: "u1", scene: "s1", startServerMs: 0, durationMs: 300, stop: [100, 0] as [number, number], samples: [], moverVision: null, moverLight: null, cost: 1, truncated: false });
  await drain();

  // Neither A's settle nor a trailing pointer-up may tear B's route down.
  expect(clearCount).toBe(clearsAtB);
  tool.onPointerUp({ x: 200, y: 0 }, ev());
  expect(clearCount).toBe(clearsAtB);
  const clearsBefore = clearCount;

  // B resolves: it still owns the route, so its settle clears the overlay.
  resolveB({ requestId: "rB", tokenId: "tok1", mover: "u1", scene: "s1", startServerMs: 0, durationMs: 300, stop: [200, 0] as [number, number], samples: [], moverVision: null, moverLight: null, cost: 1, truncated: false });
  await drain();

  // B's finish() fired: clearRoute() was called, incrementing clearCount.
  expect(clearCount).toBeGreaterThan(clearsBefore);
});

test("a committed move still reaches moveRequest when the tool is deactivated before its pathfind resolves", async () => {
  // Deactivation cancels previews, never a commit the user already made: double-click then an
  // immediate tool swap must still send the move.
  let resolvePathfind!: (r: Awaited<ReturnType<NonNullable<ToolContext["pathfind"]>>>) => void;
  const moves: Array<{ tokenId: string; path: [number, number][] }> = [];
  const { ctx, now } = seedRouteCtx({
    pathfind: () => new Promise((res) => { resolvePathfind = res; }),
    moveRequest: oneToken(async (_s, tokenId, path) => {
      moves.push({ tokenId, path });
      return { requestId: "r1", tokenId, mover: "u1", scene: "s1", startServerMs: 0, durationMs: 300, stop: path.at(-1)!, samples: [], moverVision: null, moverLight: null, cost: 1, truncated: false };
    }),
    tokenAt: { id: "tok1", x: 0, y: 0 },
  });
  const tool = makeMeasureTool(ctx);
  tool.onPointerDown({ x: 100, y: 0 }, ev());
  tool.onPointerUp({ x: 100, y: 0 }, ev());
  now.advance(100);
  tool.onPointerDown({ x: 100, y: 0 }, ev()); // double-click: commit issues its own pathfind
  tool.onPointerUp({ x: 100, y: 0 }, ev());
  tool.onDeactivate!(); // tool swap while the pathfind is outstanding
  resolvePathfind({ path: [[0, 0], [100, 0]], cost: 1, arrested: false, truncated: false, budgetCells: null });
  await drain();
  expect(moves).toEqual([{ tokenId: "tok1", path: [[0, 0], [100, 0]] }]);
});

test("a commit detached by deactivation never clears the overlay a newer tool owns", async () => {
  let resolveMove!: (r: MoveStream) => void;
  let overlayClears = 0;
  const { ctx, now } = seedRouteCtx({
    pathfind: async () => ({ path: [[0, 0], [100, 0]] as [number, number][], cost: 1, arrested: false, truncated: false, budgetCells: null }),
    moveRequest: oneToken(() => new Promise((res) => { resolveMove = res; })),
    onClearOverlay: () => { overlayClears++; },
    tokenAt: { id: "tok1", x: 0, y: 0 },
  });
  const tool = makeMeasureTool(ctx);
  tool.onPointerDown({ x: 100, y: 0 }, ev());
  now.advance(100);
  tool.onPointerDown({ x: 100, y: 0 }, ev());
  await drain(); // moveRequest in flight
  tool.onDeactivate!();
  const clearsAfterDeactivate = overlayClears;
  resolveMove({ requestId: "r1", tokenId: "tok1", mover: "u1", scene: "s1", startServerMs: 0, durationMs: 300, stop: [100, 0] as [number, number], samples: [], moverVision: null, moverLight: null, cost: 1, truncated: false });
  await drain();
  expect(overlayClears).toBe(clearsAfterDeactivate);
});

test("a second commit while a detached one is in flight sends its own request for the same token", async () => {
  // Behaviour pinned by the `commitRoute` doc: a detached commit is not cancelled, so a re-commit
  // after a tool swap issues a second `move_request`; which one the server refuses (the per-token
  // moving lock) reaches the player through the host's move-outcome consumer, not the tool.
  const requests: Array<{ tokenId: string; path: [number, number][] }> = [];
  const moveRequest: ToolContext["moveRequest"] = oneToken((_s, tokenId, path) => {
    requests.push({ tokenId, path });
    return new Promise(() => {}); // both stay in flight
  });
  const { ctx, now } = seedRouteCtx({
    pathfind: async (_s, start, waypoints) => ({ path: [start, waypoints.at(-1)!] as [number, number][], cost: 1, arrested: false, truncated: false, budgetCells: null }),
    moveRequest,
    tokenAt: { id: "tok1", x: 0, y: 0 },
  });
  const tool = makeMeasureTool(ctx);
  tool.onPointerDown({ x: 100, y: 0 }, ev());
  now.advance(100);
  tool.onPointerDown({ x: 100, y: 0 }, ev());
  await drain();
  tool.onDeactivate!(); // detaches the first commit; its request stays in flight
  tool.onPointerDown({ x: 200, y: 0 }, ev());
  now.advance(100);
  tool.onPointerDown({ x: 200, y: 0 }, ev());
  await drain();
  expect(requests.map((r) => r.tokenId)).toEqual(["tok1", "tok1"]);
  expect(requests.map((r) => r.path.at(-1))).toEqual([[100, 0], [200, 0]]);
});

/** Runs one double-click commit against the given pathfind stub and returns the toasts raised. */
async function commitNotices(pathfind: ToolContext["pathfind"], moveRequest?: ToolContext["moveRequest"]): Promise<Array<{ message: string; level: string | undefined }>> {
  const notices: Array<{ message: string; level: string | undefined }> = [];
  const { ctx, now } = seedRouteCtx({
    pathfind,
    moveRequest: moveRequest ?? (async () => { throw new Error("unused"); }),
    notify: (message, level) => notices.push({ message, level }),
    tokenAt: { id: "tok1", x: 0, y: 0 },
  });
  const tool = makeMeasureTool(ctx);
  tool.onPointerDown({ x: 100, y: 0 }, ev());
  now.advance(100);
  tool.onPointerDown({ x: 100, y: 0 }, ev());
  await drain();
  return notices;
}


test("a commit-time route failure is worded by `routeFailureKey`: a typed rejection reaches its own notice", async () => {
  expect(await commitNotices(async () => { throw new PathfindError("boom", "invalid"); }))
    .toEqual([{ message: "tools.moveInvalid", level: "warning" }]);
  expect(await commitNotices(async () => { throw new Error("not connected"); }))
    .toEqual([{ message: "tools.moveRejected", level: "warning" }]);
});

test("a commit's moveRequest carries the commit's gesture, fresh per commit, and the tool's notice shares it with the host's", async () => {
  const gestures: (object | undefined)[] = [];
  const route: ToolContext["pathfind"] = async (_s, start, waypoints) => ({ path: [start, waypoints.at(-1)!] as [number, number][], cost: 1, arrested: false, truncated: false, budgetCells: null });
  const capture: ToolContext["moveRequest"] = (_s, _moves, gesture) => {
    gestures.push(gesture);
    throw new Error("transport seam threw");
  };
  // The tool's own notice (the transport threw synchronously) is raised under the commit's gesture...
  expect(await commitNotices(route, capture)).toEqual([{ message: "tools.moveRejected", level: "warning" }]);
  expect(await commitNotices(route, capture)).toEqual([{ message: "tools.moveRejected", level: "warning" }]);
  expect(gestures).toHaveLength(2);
  expect(gestures[0]).toBeDefined();
  expect(gestures[1]).not.toBe(gestures[0]);
  // ...so the host's rejection notice for the same request is coalesced away.
  const hostRaised: string[] = [];
  expect(noticeOncePerGesture(gestures[0], () => hostRaised.push("tools.moveRejected"))).toBe(false);
  expect(hostRaised).toEqual([]);
});

test("a synchronous throw from the commit's moveRequest raises one notice", async () => {
  // An unhandled rejection also fails the whole vitest run; the notice pins the catch path.
  expect(await commitNotices(
    async (_s, start, waypoints) => ({ path: [start, waypoints.at(-1)!] as [number, number][], cost: 1, arrested: false, truncated: false, budgetCells: null }),
    () => { throw new Error("transport seam threw"); },
  )).toEqual([{ message: "tools.moveRejected", level: "warning" }]);
});

test("a commit whose route never leaves the start raises the blocked notice only when truncated", async () => {
  expect(await commitNotices(async (_s, start) => ({ path: [start], cost: 0, arrested: false, truncated: true, budgetCells: 0 })))
    .toEqual([{ message: "tools.moveBlocked", level: "warning" }]);
  expect(await commitNotices(async (_s, start) => ({ path: [start], cost: 0, arrested: false, truncated: false, budgetCells: null })))
    .toEqual([]);
});

test("a rejected commit moveRequest raises no notice from the tool: the host's move-outcome consumer owns it", async () => {
  expect(await commitNotices(
    async (_s, start, waypoints) => ({ path: [start, waypoints.at(-1)!] as [number, number][], cost: 1, arrested: false, truncated: false, budgetCells: null }),
    async () => { throw new Error("token is moving"); },
  )).toEqual([]);
});
