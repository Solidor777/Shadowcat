import { test, expect, vi } from "vitest";
import { render, fireEvent, within } from "@testing-library/svelte";
import Stage from "./Stage.svelte";
import type { DisplayBackend, RemoteRulerPath, TokenNodeSpec } from "@shadowcat/render";
import { RenderEngine } from "@shadowcat/render";
import { DocumentStore, AssetResolver, buildSceneDoc, buildTokenDoc, buildRegionDoc, ContributionRegistry, resolveViewedScene, EMPTY_FOOTPRINTS, EMPTY_BARS, silentLogger, STAGE_OVERLAY_CONTRACT } from "@shadowcat/core";
import type { ReadableDocuments, FootprintLookup, BarsLookup, Logger, RulerNotice } from "@shadowcat/core";
import { setAppContextForTest, Probe, selectedLabel } from "@shadowcat/ui-kit/test";
import { __APP_CONTEXT_KEY__, theme, TokenSelection, PerformanceController, SnapModePreference, StageView } from "@shadowcat/ui-kit";
import type { AppContext } from "@shadowcat/ui-kit";

const OWNER = "11111111-2222-3333-4444-555555555555";

/** A documents view exposing a single token owned by OWNER. */
function tokenDocs(): ReadableDocuments {
  return {
    query: (t: string) => (t === "token" ? [{ id: "tok", doc_type: "token", owner: OWNER }] : []),
    get: () => undefined,
    subscribe: () => () => {},
    snapshot: () => [],
    appliedSeq: 0,
  } as unknown as ReadableDocuments;
}

/** A documents view exposing a single scene doc with the given `engine` body, read by
 * `resolveSceneSettings` via `documents.query("scene")[0]`. */
function sceneDocs(engine: Record<string, unknown>): ReadableDocuments {
  const scene = { id: "s1", doc_type: "scene", engine, system: {}, created_at: 0 };
  return {
    query: (t: string) => (t === "scene" ? [scene] : []),
    get: (id: string) => (id === "s1" ? scene : undefined),
    subscribe: () => () => {},
    snapshot: () => [],
    appliedSeq: 0,
  } as unknown as ReadableDocuments;
}

function fakeBackend(): DisplayBackend & { destroyed: boolean; clearColor: number | null; gridColor: number | null; tick: ((dtMs: number) => void) | null; rulers: RemoteRulerPath[]; outlineSegments: number } {
  return {
    rulers: [],
    outlineSegments: 0,
    drawBoundsOutline(lines: unknown[]) { this.outlineSegments = lines.length; },
    destroyed: false,
    clearColor: null,
    gridColor: null,
    tick: null,
    ensureLayers() {},
    setBackground() {},
    setClearColor(color: number) { this.clearColor = color; },
    setDefaultTokenArt() {},
    drawGrid(_lines: unknown, color: number) { this.gridColor = color; },
    setCameraTransform() {},
    setVisibility() {},
    addLayerFilter() { return () => {}; },
    setToken() {},
    removeToken() {},
    tickTokenAnimations() {},
    setShape() {},
    removeShape() {},
    drawOverlay() {},
    clearOverlay() {},
    drawMeasure() {},
    clearMeasure() {},
    drawPings() {},
    drawEmotes() {},
    drawRulers(rulers: RemoteRulerPath[]) { this.rulers = rulers; },
    setVfx() {},
    removeVfx() {},
    tickVfx() {},
    setLighting() {},
    startTicker(cb: (dtMs: number) => void) { this.tick = cb; },
    resize() {},
    setFrameCap() {},
    setRenderScale() {},
    setTextureBudget() {},
    render() {},
    destroy() { this.destroyed = true; },
  };
}

test("mounts a canvas, subscribes to the scene channel, and tears down on unmount", async () => {
  const backend = fakeBackend();
  const createBackend = vi.fn(async () => backend);
  const subscribeScene = vi.fn(() => ({ unsubscribe: () => {} }));
  const { container, unmount } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({ subscribeScene }),
  });
  // The host renders a canvas element synchronously.
  expect(container.querySelector("[data-testid='stage-canvas']")).not.toBeNull();
  // The $effect's async init runs after mount; wait for the backend factory.
  await vi.waitFor(() => expect(createBackend).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(subscribeScene).toHaveBeenCalledWith("vision", expect.any(Function), undefined));
  // Unmount tears the engine/backend down (async when unmount races the init).
  unmount();
  await vi.waitFor(() => expect(backend.destroyed).toBe(true));
});

/** A `t` that renders the see-as option template, passing every other key through. */
/**
 * Opens the GM-view dropdown of a rendered stage and returns its option list.
 * @param getByTestId - The render result's test-id query.
 * @returns The open listbox element.
 * @example
 * ```
 * // test helper; `view` is a rendered Stage
 * declare const view: { getByTestId: (id: string) => HTMLElement };
 * await openGmView(view.getByTestId);
 * ```
 */
async function openGmView(getByTestId: (id: string) => HTMLElement): Promise<HTMLElement> {
  await fireEvent.click(getByTestId("gm-view-select"));
  return document.querySelector("[role='listbox']") as HTMLElement;
}

const seeAsT = (k: string, p?: Record<string, unknown>): string => (k === "stage.gmView.seeAs" ? `See as ${String(p?.name)}` : k);

test("the GM vision select takes its label and option texts from the locale keys", async () => {
  const createBackend = vi.fn(async () => fakeBackend());
  const { getByLabelText, getByTestId } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      role: "gm",
      documents: tokenDocs(),
      members: new Map([[OWNER, "Alice"]]),
      subscribeScene: () => ({ unsubscribe() {} }),
      t: (k: string, p?: Record<string, unknown>) => (p ? `${k}|${JSON.stringify(p)}` : k),
    }),
  });
  await vi.waitFor(() => expect(getByLabelText(/^stage\.gmView\.label(: .*)?$/)).toBeTruthy());
  expect(getByTestId("gm-view-select").getAttribute("aria-haspopup")).toBe("listbox");
  const list = within(await openGmView(getByTestId));
  expect(list.getByText("stage.gmView.all")).toBeTruthy();
  expect(list.getByText("stage.gmView.fog")).toBeTruthy();
  await vi.waitFor(() => expect(list.getByText('stage.gmView.seeAs|{"name":"Alice"}')).toBeTruthy());
});

test("see-as picker labels options by username from the members map", async () => {
  const createBackend = vi.fn(async () => fakeBackend());
  const { getByTestId } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      role: "gm",
      documents: tokenDocs(),
      members: new Map([[OWNER, "Alice"]]),
      t: seeAsT,
      subscribeScene: () => ({ unsubscribe() {} }),
    }),
  });
  const list = within(await openGmView(getByTestId));
  await vi.waitFor(() => expect(list.getByText("See as Alice")).toBeTruthy());
});

test("see-as picker lists the player who owns a token through its linked actor", async () => {
  const scope = { kind: "world", world_id: "w" };
  const actor = { id: "act", doc_type: "actor", owner: OWNER, scope, name: "Mock Hero", engine: { displayName: "Mock Hero", visual: { kind: "image", asset: "a" }, size: { w: 1, h: 1 }, faction: null, conditions: [] } };
  const token = { id: "tok", doc_type: "token", owner: null, scope, engine: { actor_id: "act" } };
  const docs = {
    query: (t: string) => (t === "token" ? [token] : []),
    get: (id: string) => (id === "act" ? actor : id === "tok" ? token : undefined),
    subscribe: () => () => {},
    snapshot: () => [],
    appliedSeq: 0,
  } as unknown as ReadableDocuments;
  const createBackend = vi.fn(async () => fakeBackend());
  const { getByTestId } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      role: "gm",
      documents: docs,
      members: new Map([[OWNER, "Alice"]]),
      t: seeAsT,
      subscribeScene: () => ({ unsubscribe() {} }),
    }),
  });
  const list = within(await openGmView(getByTestId));
  await vi.waitFor(() => expect(list.getByText("See as Alice")).toBeTruthy());
});

test("see-as picker lists nobody for a linked token whose actor has no owner", async () => {
  const scope = { kind: "world", world_id: "w" };
  const actor = { id: "act", doc_type: "actor", owner: null, scope, name: "Mock Hero", engine: { displayName: "Mock Hero", visual: { kind: "image", asset: "a" }, size: { w: 1, h: 1 }, faction: null, conditions: [] } };
  const token = { id: "tok", doc_type: "token", owner: null, scope, engine: { actor_id: "act" } };
  const docs = {
    query: (t: string) => (t === "token" ? [token] : []),
    get: (id: string) => (id === "act" ? actor : id === "tok" ? token : undefined),
    subscribe: () => () => {},
    snapshot: () => [],
    appliedSeq: 0,
  } as unknown as ReadableDocuments;
  const createBackend = vi.fn(async () => fakeBackend());
  const { getByTestId, container } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      role: "gm",
      documents: docs,
      members: new Map([[OWNER, "Alice"]]),
      subscribeScene: () => ({ unsubscribe() {} }),
    }),
  });
  const select = getByTestId("gm-view-select");
  // The ready marker is set after the first document projection, which assigns the see-as options.
  await vi.waitFor(() => expect(container.querySelector("[data-render-ready='true']")).not.toBeNull());
  const options = within(await openGmView(getByTestId)).getAllByRole("option");
  expect(options.map((o) => o.textContent?.trim())).toEqual(["stage.gmView.all", "stage.gmView.fog"]);
  expect(selectedLabel(select)).toBe("stage.gmView.all");
});

test("see-as picker falls back to the short id for an unknown owner", async () => {
  const createBackend = vi.fn(async () => fakeBackend());
  const { getByTestId } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      role: "gm",
      documents: tokenDocs(),
      members: new Map(),
      t: seeAsT,
      subscribeScene: () => ({ unsubscribe() {} }),
    }),
  });
  const list = within(await openGmView(getByTestId));
  await vi.waitFor(() => expect(list.getByText(`See as ${OWNER.slice(0, 8)}`)).toBeTruthy());
});

test("see-as picker lists players alphabetically by name and picking one views as that user", async () => {
  const owners: Record<string, string> = { "u-cleo": "Mock Cleo", "u-abe": "Mock Abe", "u-bea": "Mock Bea" };
  const docs = {
    query: (t: string) => (t === "token" ? Object.keys(owners).map((o) => ({ id: `tok-${o}`, doc_type: "token", owner: o })) : []),
    get: () => undefined,
    subscribe: () => () => {},
    snapshot: () => [],
    appliedSeq: 0,
  } as unknown as ReadableDocuments;
  const createBackend = vi.fn(async () => fakeBackend());
  const subscribeScene = vi.fn(() => ({ unsubscribe: () => {} }));
  const { getByTestId, container } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      role: "gm",
      documents: docs,
      members: new Map(Object.entries(owners)),
      t: seeAsT,
      compare: (a: string, b: string) => a.localeCompare(b),
      subscribeScene,
    }),
  });
  await vi.waitFor(() => expect(container.querySelector("[data-render-ready='true']")).not.toBeNull());
  const list = within(await openGmView(getByTestId));
  expect(list.getAllByRole("option").map((o) => o.textContent?.trim())).toEqual(["stage.gmView.all", "stage.gmView.fog", "See as Mock Abe", "See as Mock Bea", "See as Mock Cleo"]);
  await fireEvent.click(list.getByText("See as Mock Bea"));
  await vi.waitFor(() => expect(subscribeScene).toHaveBeenCalledWith("vision", expect.any(Function), expect.objectContaining({ asUser: "u-bea" })));
});

test("the ghost-other-levels toggle is GM-only", async () => {
  const createBackend = vi.fn(async () => fakeBackend());
  const gm = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({ role: "gm", documents: tokenDocs(), subscribeScene: () => ({ unsubscribe() {} }) }),
  });
  await vi.waitFor(() => expect(gm.getByTestId("ghost-other-levels")).toBeTruthy());
  gm.unmount();

  const player = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({ role: "player", documents: tokenDocs(), subscribeScene: () => ({ unsubscribe() {} }) }),
  });
  await vi.waitFor(() => expect(player.container.querySelector(".stage-host")).toBeTruthy());
  expect(player.queryByTestId("ghost-other-levels")).toBeNull();
});

test("the authored-rectangle outline shows for the GM on a padded scene only", async () => {
  const padded = sceneDocs({ grid: { kind: "square", size: 100 }, bounds: { width: 10, height: 8 }, padding: 2 });
  const unpadded = sceneDocs({ grid: { kind: "square", size: 100 }, bounds: { width: 10, height: 8 } });
  const run = async (role: "gm" | "player", documents: ReadableDocuments): Promise<number> => {
    const backend = fakeBackend();
    const view = render(Stage, {
      props: { createBackend: async () => backend },
      context: setAppContextForTest({ role, documents, subscribeScene: () => ({ unsubscribe() {} }) }),
    });
    await vi.waitFor(() => expect(view.container.querySelector(".stage-host")).toBeTruthy());
    await vi.waitFor(() => expect(backend.tick).not.toBeNull());
    view.unmount();
    return backend.outlineSegments;
  };
  expect(await run("gm", padded)).toBe(4);
  expect(await run("player", padded)).toBe(0);
  expect(await run("gm", unpadded)).toBe(0);
});

test("a backend-init failure logs through the injected logger, not silently", async () => {
  const failure = new Error("no webgl context");
  const createBackend = vi.fn(async () => {
    throw failure;
  });
  const errors: unknown[][] = [];
  const logger: Logger = { ...silentLogger, error: (...args) => errors.push(args) };
  const { container } = render(Stage, {
    props: { createBackend, logger },
    context: setAppContextForTest({ subscribeScene: () => ({ unsubscribe: () => {} }) }),
  });
  const host = container.querySelector(".stage-host") as HTMLElement | null;
  await vi.waitFor(() => {
    expect(host?.dataset.renderError).toBe("true");
  });
  expect(errors).toHaveLength(1);
  expect(errors[0][0]).toContain("Stage backend init failed");
});

test("a stage-overlay contribution renders inside .stage-overlays", async () => {
  const createBackend = vi.fn(async () => fakeBackend());
  const contributions = new ContributionRegistry();
  contributions.contribute({ id: "test:overlay", contract: STAGE_OVERLAY_CONTRACT, component: Probe, props: { label: "overlay-probe" } });
  const { container } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({ contributions, subscribeScene: () => ({ unsubscribe: () => {} }) }),
  });
  const overlays = container.querySelector(".stage-overlays");
  expect(overlays).not.toBeNull();
  await vi.waitFor(() => {
    expect(overlays?.querySelector("[data-testid='probe']")?.textContent).toBe("overlay-probe");
  });
});

test("pushes the resolved snapToGrid to the engine (grid-stepped scene: default true)", async () => {
  const createBackend = vi.fn(async () => fakeBackend());
  const spy = vi.spyOn(RenderEngine.prototype, "setSnapEnabled");
  render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      documents: sceneDocs({ grid: { kind: "square", size: 100 } }),
      subscribeScene: () => ({ unsubscribe() {} }),
    }),
  });
  await vi.waitFor(() => expect(spy).toHaveBeenCalledWith(true));
  spy.mockRestore();
});

test("pushes the resolved snapToGrid to the engine (continuous scene: default false)", async () => {
  const createBackend = vi.fn(async () => fakeBackend());
  const spy = vi.spyOn(RenderEngine.prototype, "setSnapEnabled");
  render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      documents: sceneDocs({ grid: { kind: "square", size: 100 }, vision: { movementModel: "continuous" } }),
      subscribeScene: () => ({ unsubscribe() {} }),
    }),
  });
  await vi.waitFor(() => expect(spy).toHaveBeenCalledWith(false));
  spy.mockRestore();
});

test("pushes the session snap-mode preference to the engine (default center, then vertex on toggle)", async () => {
  const createBackend = vi.fn(async () => fakeBackend());
  const spy = vi.spyOn(RenderEngine.prototype, "setSnapMode");
  const snapModePreference = new SnapModePreference();
  render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      documents: sceneDocs({ grid: { kind: "square", size: 100 } }),
      subscribeScene: () => ({ unsubscribe() {} }),
      snapModePreference,
    }),
  });
  // The engine gets the session's current mode at attach, with no document involvement.
  await vi.waitFor(() => expect(spy).toHaveBeenCalledWith("center"));
  // A preference change re-runs the engine-push effect and reaches the engine.
  snapModePreference.set("vertex");
  await vi.waitFor(() => expect(spy).toHaveBeenCalledWith("vertex"));
  spy.mockRestore();
});

test("mirrors the engine's camera transform and fog probe into ctx.stageView", async () => {
  const createBackend = vi.fn(async () => fakeBackend());
  const stageView = new StageView();
  const { unmount } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      documents: sceneDocs({ grid: { kind: "square", size: 100 } }),
      subscribeScene: () => ({ unsubscribe() {} }),
      stageView,
    }),
  });
  // The engine's first camera push reaches the view, and the probe answers from the engine's
  // applied mask: the pre-vision default is no fog, so a token is revealed.
  await vi.waitFor(() => expect(stageView.isTokenRevealed("t", { x: 5, y: 5 })).toBe(true));
  expect(stageView.transform).toEqual({ x: 0, y: 0, scale: 1 });
  expect(stageView.sceneToScreen({ x: 5, y: 5 })).toEqual({ x: 5, y: 5 });
  // Unmounting detaches the probe: fail-closed again.
  unmount();
  expect(stageView.isTokenRevealed("t", { x: 5, y: 5 })).toBe(false);
});

test("drives the initial reconcile from ctx.viewedSceneId", async () => {
  const store = new DocumentStore();
  store.applyCommand({
    seq: 1,
    world_id: "w1",
    author: "u",
    ts: 0,
    ops: [
      { op: "create", doc: buildSceneDoc("w1", { grid: { kind: "square", size: 100, distance: null } }, "sA") },
      { op: "create", doc: buildSceneDoc("w1", { grid: { kind: "square", size: 50, distance: null } }, "sB") },
      {
        op: "create",
        doc: buildTokenDoc(
          "w1",
          "sB",
          { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false },
          "t-b",
        ),
      },
    ],
  } as never);
  const createBackend = vi.fn(async () => fakeBackend());
  const { container } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      documents: store,
      store,
      assets: new AssetResolver(),
      viewedSceneId: "sA",
      subscribeScene: () => ({ unsubscribe() {} }),
    }),
  });
  await vi.waitFor(() => expect(createBackend).toHaveBeenCalledOnce());
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  // sA is viewed, has no tokens (t-b is parented to sB); the Stage must filter tokenCount
  // by the viewed scene, not report the whole store's token count.
  expect(host.dataset.tokenCount).toBe("0");
});

test("exposes the viewed scene's engine.background as data-background, empty when unset", async () => {
  const store = new DocumentStore();
  store.applyCommand({
    seq: 1,
    world_id: "w1",
    author: "u",
    ts: 0,
    ops: [
      { op: "create", doc: buildSceneDoc("w1", { grid: { kind: "square", size: 100, distance: null }, background: "asset-1" }, "sA") },
    ],
  } as never);
  const createBackend = vi.fn(async () => fakeBackend());
  const { container } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      documents: store,
      store,
      assets: new AssetResolver(),
      viewedSceneId: "sA",
      subscribeScene: () => ({ unsubscribe() {} }),
    }),
  });
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  expect(host.dataset.background).toBe("asset-1");
});

test("exposes the viewed scene's committed token positions as data-token-positions", async () => {
  const store = new DocumentStore();
  const token = (id: string, scene: string, x: number, y: number): unknown => ({
    op: "create",
    doc: buildTokenDoc(
      "w1",
      scene,
      { x, y, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false },
      id,
    ),
  });
  store.applyCommand({
    seq: 1,
    world_id: "w1",
    author: "u",
    ts: 0,
    ops: [
      { op: "create", doc: buildSceneDoc("w1", { grid: { kind: "hex", size: 100, distance: null } }, "sA") },
      { op: "create", doc: buildSceneDoc("w1", { grid: { kind: "hex", size: 100, distance: null } }, "sB") },
      token("t-b", "sA", 250, -125),
      token("t-a", "sA", 0, 0),
      token("t-other", "sB", 900, 900),
    ],
  } as never);
  const createBackend = vi.fn(async () => fakeBackend());
  const { container } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      documents: store,
      store,
      assets: new AssetResolver(),
      viewedSceneId: "sA",
      subscribeScene: () => ({ unsubscribe() {} }),
    }),
  });
  await vi.waitFor(() => expect(createBackend).toHaveBeenCalledOnce());
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  // Id-sorted, viewed-scene-only: a token parented to another scene never appears.
  expect(host.dataset.tokenPositions).toBe("t-a:0,0;t-b:250,-125");

  // A committed position change is reflected on the next store pass — this is the
  // signal a rollback is observed through (a rejected write reverts the string).
  store.applyCommand({
    seq: 2,
    world_id: "w1",
    author: "u",
    ts: 0,
    ops: [
      {
        op: "update",
        doc_id: "t-a",
        changes: [
          { path: "/engine/x", old: 0, new: 100 },
          { path: "/engine/y", old: 0, new: 50 },
        ],
      },
    ],
  } as never);
  await vi.waitFor(() => expect(host.dataset.tokenPositions).toBe("t-a:100,50;t-b:250,-125"));
});

test("writes the lighting observability attributes only when their values change", async () => {
  const store = new DocumentStore();
  store.applyCommand({
    seq: 1,
    world_id: "w1",
    author: "u",
    ts: 0,
    ops: [{ op: "create", doc: buildSceneDoc("w1", { grid: { kind: "square", size: 100, distance: null } }, "s1") }],
  } as never);
  let onVision: ((f: { payload: unknown; computedAtSeq: number }) => void) | undefined;
  const createBackend = vi.fn(async () => fakeBackend());
  const { container } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      documents: store,
      store,
      assets: new AssetResolver(),
      viewedSceneId: "s1",
      subscribeScene: (channel: string, cb: (f: { payload: unknown; computedAtSeq: number }) => void) => {
        if (channel === "vision") onVision = cb;
        return { unsubscribe() {} };
      },
    }),
  });
  await vi.waitFor(() => expect(createBackend).toHaveBeenCalledOnce());
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  await vi.waitFor(() => expect(onVision).toBeDefined());
  /** A masked frame lighting `cells` (5-int tuples) in the viewed scene. */
  const lit = (cells: number[]): unknown => ({
    mode: "masked",
    polygons: [{ scene: "s1", points: [-1000, -1000, 1000, -1000, 1000, 1000, -1000, 1000] }],
    bands: [{ name: "bright", min: 0.67 }, { name: "dim", min: 0.34 }, { name: "dark", min: 0 }],
    renderHints: [],
    lit: [{ scene: "s1", cell: 100, cells }],
    perceived: [],
  });
  onVision!({ payload: lit([0, 0, 0, 0, -1]), computedAtSeq: 1 });
  expect(host.dataset.litCells).toBe("1");
  expect(host.dataset.lightSweep).toBe("0");
  expect(host.dataset.litBbox).toBe("0,0,0,0");
  const observer = new MutationObserver(() => {});
  observer.observe(host, { attributes: true, attributeFilter: ["data-lit-cells", "data-light-sweep", "data-lit-bbox"] });
  // An identical frame repaints the overlay (lighting applies eagerly per frame) but changes
  // no value: zero attribute mutations.
  onVision!({ payload: lit([0, 0, 0, 0, -1]), computedAtSeq: 2 });
  expect(observer.takeRecords()).toEqual([]);
  // A frame lighting one more cell changes the count and the bbox, not the sweep flag.
  onVision!({ payload: lit([0, 0, 0, 0, -1, 2, 3, 0, 0, -1]), computedAtSeq: 3 });
  expect(observer.takeRecords().map((r) => r.attributeName).sort()).toEqual(["data-lit-bbox", "data-lit-cells"]);
  expect(host.dataset.litCells).toBe("2");
  expect(host.dataset.litBbox).toBe("0,0,2,3");
  observer.disconnect();
});

test("exposes each viewed-scene token's resolved visual kind as data-token-visuals", async () => {
  const store = new DocumentStore();
  store.applyCommand({
    seq: 1,
    world_id: "w1",
    author: "u",
    ts: 0,
    ops: [
      { op: "create", doc: buildSceneDoc("w1", { grid: { kind: "square", size: 100, distance: null } }, "sA") },
      {
        op: "create",
        doc: buildTokenDoc(
          "w1",
          "sA",
          { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "generated", art: { kind: "image", asset: "p1" }, crop: "circle", border: { color: "#ff8800", width: 0.06 }, background: { color: "#102030" } }, elevation: null, lock_rotation: false, identity_hidden: false, actor_id: null, overrides: null, face: null },
          "t-gen",
        ),
      },
      {
        op: "create",
        doc: buildTokenDoc(
          "w1",
          "sA",
          { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, elevation: null, lock_rotation: false, identity_hidden: false, actor_id: null, overrides: null, face: null },
          "t-img",
        ),
      },
    ],
  } as never);
  const createBackend = vi.fn(async () => fakeBackend());
  const { container } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      documents: store,
      store,
      assets: new AssetResolver(),
      viewedSceneId: "sA",
      subscribeScene: () => ({ unsubscribe() {} }),
    }),
  });
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  // Id-sorted `id:kind` pairs, resolved through the same resolveTokenVisual the render layer
  // draws from: a generated visual reports its own kind, not its art's.
  expect(host.dataset.tokenVisuals).toBe("t-gen:generated;t-img:image");
});

test("re-projects tokens with the selection highlight fx when the token selection changes", async () => {
  const store = new DocumentStore();
  store.applyCommand({
    seq: 1,
    world_id: "w1",
    author: "u",
    ts: 0,
    ops: [
      { op: "create", doc: buildSceneDoc("w1", { grid: { kind: "square", size: 100, distance: null } }, "sA") },
      {
        op: "create",
        doc: buildTokenDoc(
          "w1",
          "sA",
          { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, elevation: null, lock_rotation: false, identity_hidden: false, actor_id: null, overrides: null, face: null },
          "t1",
        ),
      },
    ],
  } as never);
  /** The last `setToken` spec per token id, recorded verbatim (a MockBackend-shaped read of what
   * the engine pushed). */
  const specs = new Map<string, TokenNodeSpec>();
  const backend = { ...fakeBackend(), setToken(id: string, spec: TokenNodeSpec): void { specs.set(id, spec); } };
  const tokenSelection = new TokenSelection();
  const { container } = render(Stage, {
    props: { createBackend: async () => backend },
    context: setAppContextForTest({
      documents: store,
      store,
      assets: new AssetResolver(),
      viewedSceneId: "sA",
      subscribeScene: () => ({ unsubscribe() {} }),
      tokenSelection,
    }),
  });
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  expect(specs.get("t1")!.fx).toBeUndefined();

  // A selection change carries no store commit; the Stage's watcher must re-project explicitly.
  tokenSelection.set(["t1"]);
  await vi.waitFor(() => expect(specs.get("t1")!.fx).toEqual([{ kind: "highlight", color: 0xffd400, strength: 0.4 }]));

  tokenSelection.clear();
  await vi.waitFor(() => expect(specs.get("t1")!.fx).toBeUndefined());
});

test("exposes the server's move-resolution outcome as data-last-move-outcome", async () => {
  const createBackend = vi.fn(async () => fakeBackend());
  let capturedCb: ((msg: { tokenId: string; outcome: "executed" | "truncated" | "rejected" }) => void) | null = null;
  const { container } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      subscribeScene: () => ({ unsubscribe() {} }),
      onMoveOutcome: (cb) => {
        capturedCb = cb;
        return () => { capturedCb = null; };
      },
    }),
  });
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  expect(host.dataset.lastMoveOutcome).toBeUndefined();
  capturedCb!({ tokenId: "tok1", outcome: "truncated" });
  expect(host.dataset.lastMoveOutcome).toBe("truncated");

  capturedCb!({ tokenId: "tok1", outcome: "executed" });
  expect(host.dataset.lastMoveOutcome).toBe("executed");
});

test("a rejected move outcome raises one warning notice; executed and truncated raise none", async () => {
  const createBackend = vi.fn(async () => fakeBackend());
  let capturedCb: ((msg: { tokenId: string; outcome: "executed" | "truncated" | "rejected" }) => void) | null = null;
  const notices: Array<{ message: string; level: string | undefined }> = [];
  const { container } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      subscribeScene: () => ({ unsubscribe() {} }),
      t: (k) => k,
      notify: (message, level) => { notices.push({ message, level }); return { dismiss() {} }; },
      onMoveOutcome: (cb) => {
        capturedCb = cb;
        return () => { capturedCb = null; };
      },
    }),
  });
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  capturedCb!({ tokenId: "tok1", outcome: "executed" });
  capturedCb!({ tokenId: "tok1", outcome: "truncated" });
  expect(notices).toEqual([]);
  capturedCb!({ tokenId: "tok1", outcome: "rejected" });
  expect(notices).toEqual([{ message: "tools.moveRejected", level: "warning" }]);
});

test("a rejected move outcome flagged paused raises the paused notice, not the generic refusal", async () => {
  const createBackend = vi.fn(async () => fakeBackend());
  let capturedCb: ((msg: { tokenId: string; outcome: "executed" | "truncated" | "rejected"; paused?: boolean }) => void) | null = null;
  const notices: string[] = [];
  const { container } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      subscribeScene: () => ({ unsubscribe() {} }),
      t: (k) => k,
      notify: (message) => { notices.push(message); return { dismiss() {} }; },
      onMoveOutcome: (cb) => {
        capturedCb = cb;
        return () => { capturedCb = null; };
      },
    }),
  });
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  capturedCb!({ tokenId: "tok1", outcome: "rejected", paused: true });
  expect(notices).toEqual(["intent.rejected.paused"]);
});

test("rejections sharing one gesture raise one notice; a new gesture or a gestureless rejection raises its own", async () => {
  const createBackend = vi.fn(async () => fakeBackend());
  let capturedCb: ((msg: { tokenId: string; gesture?: object; outcome: "executed" | "truncated" | "rejected" }) => void) | null = null;
  const notices: string[] = [];
  const { container } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      subscribeScene: () => ({ unsubscribe() {} }),
      t: (k) => k,
      notify: (message) => { notices.push(message); return { dismiss() {} }; },
      onMoveOutcome: (cb) => {
        capturedCb = cb;
        return () => { capturedCb = null; };
      },
    }),
  });
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  const g1 = {};
  const g2 = {};
  capturedCb!({ tokenId: "a", gesture: g1, outcome: "rejected" });
  capturedCb!({ tokenId: "b", gesture: g1, outcome: "rejected" });
  capturedCb!({ tokenId: "c", gesture: g1, outcome: "rejected" });
  expect(notices).toHaveLength(1);
  capturedCb!({ tokenId: "a", gesture: g2, outcome: "rejected" });
  expect(notices).toHaveLength(2);
  capturedCb!({ tokenId: "a", outcome: "rejected" });
  capturedCb!({ tokenId: "b", outcome: "rejected" });
  expect(notices).toHaveLength(4);
  // An interleaved gestureless outcome must not make an earlier gesture speak again.
  capturedCb!({ tokenId: "c", gesture: g1, outcome: "rejected" });
  capturedCb!({ tokenId: "c", gesture: g2, outcome: "rejected" });
  expect(notices).toHaveLength(4);
});

test("answers each viewed-scene token's projected badge chips on the scene seam", async () => {
  const store = new DocumentStore();
  store.applyCommand({
    seq: 1,
    world_id: "w1",
    author: "u",
    ts: 0,
    ops: [
      { op: "create", doc: buildSceneDoc("w1", { grid: { kind: "square", size: 100, distance: null } }, "sA") },
      {
        op: "create",
        doc: buildTokenDoc(
          "w1", "sA",
          { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: 3, lock_rotation: false, identity_hidden: false },
          "t-a",
        ),
      },
      {
        op: "create",
        doc: buildTokenDoc(
          "w1", "sA",
          { x: 200, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false },
          "t-b",
        ),
      },
    ],
  } as never);
  const createBackend = vi.fn(async () => fakeBackend());
  const context = setAppContextForTest({
    documents: store,
    store,
    assets: new AssetResolver(),
    viewedSceneId: "sA",
    subscribeScene: () => ({ unsubscribe() {} }),
  });
  const { scene } = context.get(__APP_CONTEXT_KEY__) as AppContext;
  const { container } = render(Stage, { props: { createBackend }, context });
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  // The elevated token shows its chip, the grounded one none, and an id not drawn is null.
  expect([scene.tokenBadges("t-a"), scene.tokenBadges("t-b"), scene.tokenBadges("t-c")]).toEqual([["↑3"], [], null]);

  // A committed elevation change re-projects on the next store pass.
  store.applyCommand({
    seq: 2, world_id: "w1", author: "u", ts: 0,
    ops: [{ op: "update", doc_id: "t-a", changes: [{ path: "/engine/elevation", old: 3, new: 0 }] }],
  } as never);
  await vi.waitFor(() => expect(scene.tokenBadges("t-a")).toEqual([]));
});

test("exposes the applied vision frame's creature-sense ids as data-perceived-tokens", async () => {
  const store = new DocumentStore();
  store.applyCommand({
    seq: 1,
    world_id: "w1",
    author: "u",
    ts: 0,
    ops: [
      { op: "create", doc: buildSceneDoc("w1", { grid: { kind: "square", size: 100, distance: null } }, "sA") },
      {
        op: "create",
        doc: buildTokenDoc(
          "w1", "sA",
          { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false },
          "t-a",
        ),
      },
    ],
  } as never);
  const createBackend = vi.fn(async () => fakeBackend());
  let frameHandler: ((f: { payload: unknown; computedAtSeq: number }) => void) | null = null;
  const { container } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      documents: store,
      store,
      assets: new AssetResolver(),
      viewedSceneId: "sA",
      subscribeScene: (_channel: string, cb: typeof frameHandler) => {
        frameHandler = cb;
        return { unsubscribe() {} };
      },
    }),
  });
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  expect(frameHandler).not.toBeNull();

  // appliedSeq (1) >= computedAtSeq (1): the frame applies immediately.
  frameHandler!({ payload: { mode: "masked", polygons: [], explored: [], perceived: [{ scene: "sA", tokens: ["t-a"] }] }, computedAtSeq: 1 });
  expect(host.dataset.perceivedTokens).toBe("t-a");

  // A later frame naming nothing clears the attribute; a frame for ANOTHER scene contributes
  // no ids (the active-scene filter). computedAtSeq 2 is ahead of the store's appliedSeq, so
  // the frame sits deferred behind the fog-secrecy watermark until a store commit catches up
  // (`flushPendingDerived`).
  frameHandler!({ payload: { mode: "masked", polygons: [], explored: [], perceived: [{ scene: "sB", tokens: ["t-x"] }] }, computedAtSeq: 2 });
  expect(host.dataset.perceivedTokens).toBe("t-a"); // still the last APPLIED frame
  store.applyCommand({
    seq: 2, world_id: "w1", author: "u", ts: 0,
    ops: [{ op: "update", doc_id: "t-a", changes: [{ path: "/engine/x", old: 0, new: 50 }] }],
  } as never);
  expect(host.dataset.perceivedTokens).toBe("");
});

test("the viewedSceneId-change watcher calls reapplyViewedScene exactly once per genuine change", async () => {
  const store = new DocumentStore();
  store.applyCommand({
    seq: 1,
    world_id: "w1",
    author: "u",
    ts: 0,
    ops: [
      { op: "create", doc: buildSceneDoc("w1", { grid: { kind: "square", size: 100, distance: null } }, "sA") },
      { op: "create", doc: buildSceneDoc("w1", { grid: { kind: "square", size: 100, distance: null } }, "sB") },
    ],
  } as never);
  const createBackend = vi.fn(async () => fakeBackend());
  const context = setAppContextForTest({
    documents: store,
    store,
    assets: new AssetResolver(),
    viewedSceneId: "sA",
    subscribeScene: () => ({ unsubscribe() {} }),
  });
  // Install a LIVE getter on the actual ctx object so the Stage's `ctx.viewedSceneId` reads
  // reflect this closure variable, mirroring how the real session's reactive `gmViewedScene`
  // $state is read live rather than snapshotted at context-creation time.
  let viewed = "sA";
  Object.defineProperty(context.get(__APP_CONTEXT_KEY__), "viewedSceneId", {
    get: () => viewed,
    configurable: true,
  });
  const spy = vi.spyOn(RenderEngine.prototype, "reapplyViewedScene");
  const { container } = render(Stage, { props: { createBackend }, context });
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  expect(spy).not.toHaveBeenCalled();

  // Change the viewed scene, then drive a real document-store mutation (the thing
  // `vsSub()`'s `createSubscriber(documents.subscribe)` bridge actually observes) to fire
  // the watcher's $effect re-run.
  viewed = "sB";
  store.applyCommand({
    seq: 2,
    world_id: "w1",
    author: "u",
    ts: 0,
    ops: [
      {
        op: "create",
        doc: buildTokenDoc(
          "w1",
          "sA",
          { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false },
          "t1",
        ),
      },
    ],
  } as never);
  await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1));

  // A second, unrelated doc mutation with `viewed` unchanged must NOT re-trigger the watcher
  // (the `if (now !== lastViewed)` guard).
  store.applyCommand({
    seq: 3,
    world_id: "w1",
    author: "u",
    ts: 0,
    ops: [
      {
        op: "create",
        doc: buildTokenDoc(
          "w1",
          "sA",
          { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false },
          "t2",
        ),
      },
    ],
  } as never);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(spy).toHaveBeenCalledTimes(1);
  spy.mockRestore();
});

test("a viewedLevel context change re-subscribes vision exactly once per genuine change", async () => {
  const store = new DocumentStore();
  store.applyCommand({
    seq: 1,
    world_id: "w1",
    author: "u",
    ts: 0,
    ops: [
      { op: "create", doc: buildSceneDoc("w1", { grid: { kind: "square", size: 100, distance: null }, levels: [{ id: "l1", name: "Ground", bottom: 0, top: 10, background: null }, { id: "l2", name: "Upper", bottom: 10, top: 20, background: null }] }, "sA") },
    ],
  } as never);
  const createBackend = vi.fn(async () => fakeBackend());
  const context = setAppContextForTest({
    documents: store,
    store,
    assets: new AssetResolver(),
    viewedSceneId: "sA",
    subscribeScene: () => ({ unsubscribe() {} }),
  });
  let level: string | null = "l1";
  Object.defineProperty(context.get(__APP_CONTEXT_KEY__), "viewedLevel", {
    get: () => level,
    configurable: true,
  });
  const spy = vi.spyOn(RenderEngine.prototype, "reapplyViewedLevel");
  const { container } = render(Stage, { props: { createBackend }, context });
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  expect(spy).not.toHaveBeenCalled();

  // Change the viewed level, then drive a real document-store mutation to fire the watcher's
  // $effect re-run (mirrors the viewedSceneId-change watcher's own test shape).
  level = "l2";
  store.applyCommand({
    seq: 2,
    world_id: "w1",
    author: "u",
    ts: 0,
    ops: [
      {
        op: "create",
        doc: buildTokenDoc(
          "w1",
          "sA",
          { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false },
          "t1",
        ),
      },
    ],
  } as never);
  await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1));

  // A second, unrelated doc mutation with `level` unchanged must NOT re-trigger the watcher.
  store.applyCommand({
    seq: 3,
    world_id: "w1",
    author: "u",
    ts: 0,
    ops: [
      {
        op: "create",
        doc: buildTokenDoc(
          "w1",
          "sA",
          { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false },
          "t2",
        ),
      },
    ],
  } as never);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(spy).toHaveBeenCalledTimes(1);
  spy.mockRestore();
});

test("data-level reflects ctx.viewedLevel", async () => {
  const store = new DocumentStore();
  store.applyCommand({
    seq: 1, world_id: "w1", author: "u", ts: 0,
    ops: [
      {
        op: "create",
        doc: buildSceneDoc(
          "w1",
          { grid: { kind: "square", size: 100, distance: null }, levels: [{ id: "l1", name: "Ground", bottom: 0, top: 10, background: null }, { id: "l2", name: "Upper", bottom: 10, top: 20, background: null }] },
          "sA",
        ),
      },
    ],
  } as never);
  const createBackend = vi.fn(async () => fakeBackend());
  const { container } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      documents: store,
      store,
      assets: new AssetResolver(),
      viewedSceneId: "sA",
      viewedLevel: "l2",
      subscribeScene: () => ({ unsubscribe() {} }),
    }),
  });
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  await vi.waitFor(() => expect(host.dataset.level).toBe("l2"));
});

test("data-token-count reflects the level-scoped token count, changing when a token's elevation moves it across the viewed level's boundary", async () => {
  const store = new DocumentStore();
  const scene = buildSceneDoc(
    "w1",
    { grid: { kind: "square", size: 100, distance: null }, levels: [{ id: "l1", name: "Ground", bottom: 0, top: 10, background: null }, { id: "l2", name: "Upper", bottom: 10, top: 20, background: null }] },
    "sA",
  );
  const token = buildTokenDoc(
    "w1", "sA",
    { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: 0, lock_rotation: false, identity_hidden: false },
    "t1",
  );
  store.applyCommand({ seq: 1, world_id: "w1", author: "u", ts: 0, ops: [{ op: "create", doc: scene }, { op: "create", doc: token }] } as never);
  const createBackend = vi.fn(async () => fakeBackend());
  const { container } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      documents: store,
      store,
      assets: new AssetResolver(),
      viewedSceneId: "sA",
      viewedLevel: "l1",
      subscribeScene: () => ({ unsubscribe() {} }),
    }),
  });
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  await vi.waitFor(() => expect(host.dataset.tokenCount).toBe("1")); // t1 is on the viewed level (l1)

  // Move t1's elevation into l2's band: the level-scoped count on l1 must drop to 0.
  store.applyCommand({
    seq: 2, world_id: "w1", author: "u", ts: 0,
    ops: [{ op: "update", doc_id: "t1", changes: [{ path: "/engine/elevation", old: 0, new: 15 }] }],
  } as never);
  await vi.waitFor(() => expect(host.dataset.tokenCount).toBe("0"));
});

test("a new footprints lookup re-projects the tokens exactly once per genuine change", async () => {
  const store = new DocumentStore();
  store.applyCommand({
    seq: 1,
    world_id: "w1",
    author: "u",
    ts: 0,
    ops: [{ op: "create", doc: buildSceneDoc("w1", { grid: { kind: "square", size: 100, distance: null } }, "sA") }],
  } as never);
  const createBackend = vi.fn(async () => fakeBackend());
  const context = setAppContextForTest({
    documents: store,
    store,
    assets: new AssetResolver(),
    viewedSceneId: "sA",
    subscribeScene: () => ({ unsubscribe() {} }),
  });
  // A live getter, mirroring the session's reactive `#footprints` $state: a frame replaces the
  // lookup wholesale, so the Stage watches the reference.
  let footprints: FootprintLookup = EMPTY_FOOTPRINTS;
  Object.defineProperty(context.get(__APP_CONTEXT_KEY__), "footprints", {
    get: () => footprints,
    configurable: true,
  });
  const spy = vi.spyOn(RenderEngine.prototype, "reapplyFootprints");
  const { container } = render(Stage, { props: { createBackend }, context });
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  expect(spy).not.toHaveBeenCalled();

  footprints = { token: () => ({ w: 173.2, h: 200 }), unit: () => null, level: () => null };
  store.applyCommand({
    seq: 2,
    world_id: "w1",
    author: "u",
    ts: 0,
    ops: [
      {
        op: "create",
        doc: buildTokenDoc(
          "w1",
          "sA",
          { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false },
          "t1",
        ),
      },
    ],
  } as never);
  await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1));

  // An unrelated doc mutation with the same lookup must not re-project.
  store.applyCommand({
    seq: 3,
    world_id: "w1",
    author: "u",
    ts: 0,
    ops: [
      {
        op: "create",
        doc: buildTokenDoc(
          "w1",
          "sA",
          { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false },
          "t2",
        ),
      },
    ],
  } as never);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(spy).toHaveBeenCalledTimes(1);
  spy.mockRestore();
});

test("a new bars lookup re-projects the tokens exactly once per genuine change", async () => {
  const store = new DocumentStore();
  store.applyCommand({
    seq: 1,
    world_id: "w1",
    author: "u",
    ts: 0,
    ops: [{ op: "create", doc: buildSceneDoc("w1", { grid: { kind: "square", size: 100, distance: null } }, "sA") }],
  } as never);
  const createBackend = vi.fn(async () => fakeBackend());
  const context = setAppContextForTest({
    documents: store,
    store,
    assets: new AssetResolver(),
    viewedSceneId: "sA",
    subscribeScene: () => ({ unsubscribe() {} }),
  });
  // A live getter, mirroring the session's reactive `#bars` $state: a frame replaces the lookup
  // wholesale, so the Stage watches the reference.
  let bars: BarsLookup = EMPTY_BARS;
  Object.defineProperty(context.get(__APP_CONTEXT_KEY__), "bars", { get: () => bars, configurable: true });
  const spy = vi.spyOn(RenderEngine.prototype, "reapplyBars");
  const { container } = render(Stage, { props: { createBackend }, context });
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  expect(spy).not.toHaveBeenCalled();

  const tokenDoc = (id: string) =>
    buildTokenDoc(
      "w1",
      "sA",
      { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false },
      id,
    );
  bars = { token: () => ({ nameplate: "Goblin", nameplateMode: "always", bars: [] }) };
  store.applyCommand({ seq: 2, world_id: "w1", author: "u", ts: 0, ops: [{ op: "create", doc: tokenDoc("t1") }] } as never);
  await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1));

  // An unrelated doc mutation with the same lookup must not re-project.
  store.applyCommand({ seq: 3, world_id: "w1", author: "u", ts: 0, ops: [{ op: "create", doc: tokenDoc("t2") }] } as never);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(spy).toHaveBeenCalledTimes(1);
  spy.mockRestore();
});

test("the pointer leaving the canvas clears the hovered token", async () => {
  const createBackend = vi.fn(async () => fakeBackend());
  const spy = vi.spyOn(RenderEngine.prototype, "clearHoveredToken");
  const { container } = render(Stage, { props: { createBackend }, context: setAppContextForTest({ subscribeScene: () => ({ unsubscribe() {} }) }) });
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  host.querySelector("canvas")!.dispatchEvent(new Event("pointerleave"));
  expect(spy).toHaveBeenCalledTimes(1);
  spy.mockRestore();
});

test("a theme change re-reads the color tokens and pushes them into the engine", async () => {
  // `readColor` resolves a token through a throwaway probe span's computed
  // `color`; jsdom never resolves `var(...)`, so stub `getComputedStyle` to
  // answer from this per-test map, keyed off the probe's inline `color`.
  const colors: Record<string, string> = {
    "--surface-base": "rgb(16, 16, 20)",
    "--grid-line": "rgb(54, 54, 69)",
  };
  vi.stubGlobal("getComputedStyle", (el: Element) => {
    const token = /var\((--[\w-]+)\)/.exec((el as HTMLElement).style?.color ?? "")?.[1] ?? "";
    return { color: colors[token] ?? "" } as CSSStyleDeclaration;
  });
  try {
    const backend = fakeBackend();
    render(Stage, {
      props: { createBackend: async () => backend },
      context: setAppContextForTest({ subscribeScene: () => ({ unsubscribe: () => {} }) }),
    });
    // The mount effect applies the current theme's colors once the engine exists.
    await vi.waitFor(() => expect(backend.clearColor).toBe(0x101014));
    expect(backend.gridColor).toBe(0x363645);

    // Simulate the swapped theme's token values, then swap the theme.
    colors["--surface-base"] = "rgb(240, 240, 244)";
    colors["--grid-line"] = "rgb(200, 200, 210)";
    theme.setActive("slate-light");

    await vi.waitFor(() => expect(backend.clearColor).toBe(0xf0f0f4));
    expect(backend.gridColor).toBe(0xc8c8d2);
  } finally {
    theme.setActive("slate-dark");
    vi.unstubAllGlobals();
  }
});

test("a relayed vfx notice plays a one-shot through the engine; data-vfx-count becomes 1", async () => {
  const backend = fakeBackend();
  const createBackend = vi.fn(async () => backend);
  let vfxCb: ((msg: unknown) => void) | null = null;
  // getAssetMeta's fetch: an asset whose metadata carries a server-derived grid sheet, so
  // resolveVfxSource resolves a playable source for the warmed id.
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({
      id: "fx1", tags: [],
      sheet: { rows: 1, cols: 2, count: 2, frame_ms: [100, 100], width: 8, height: 8 },
    }), { status: 200 }),
  );
  vi.stubGlobal("fetch", fetchMock);
  const store = new DocumentStore();
  const playOneShot = vi.fn();
  const { container } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      documents: store,
      store,
      assets: new AssetResolver(),
      subscribeScene: () => ({ unsubscribe() {} }),
      vfx: { play: () => {}, onVfx: (cb: (msg: never) => void) => { vfxCb = cb as (msg: unknown) => void; return () => {}; } },
      audio: {
        channels: {
          master: { gain: 1, muted: false }, music: { gain: 1, muted: false },
          ambience: { gain: 1, muted: false }, sfx: { gain: 1, muted: false }, ui: { gain: 1, muted: false },
        },
        setChannel: () => {},
        unlock: async () => {},
        needsGesture: false,
        context: () => null,
        duck: { addSource: () => ({ set: () => {} }), removeSource: () => {}, gain: 1, depth: 0.7, setDepth: () => {} },
        playOneShot,
        serverNow: () => 0,
        transport: () => {},
        listenAs: () => {}, listeningAs: null,
        preload: () => {},
    sounds: {},
    setSound: () => {},
    recent: [],
    recentSize: 0,
    setRecentSize: () => {},
      },
    }),
  });
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  expect(vfxCb).not.toBeNull();
  // A one-shot with no paired sound never touches the audio API.
  vfxCb!({
    scene: "s1", user: "u9", asset: "fx1", x: 1, y: 2,
    scale: null, rotation: null, durationMs: null, sound: null, elevation: null, id: "one",
  });
  // The Stage warms the asset's metadata first, then plays; the count attribute flips on
  // the next engine tick after the warm resolves.
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/assets/fx1/meta"));
  await vi.waitFor(() => {
    backend.tick!(16);
    expect(host.dataset.vfxCount).toBe("1");
  });
  expect(playOneShot).not.toHaveBeenCalled();
  // A one-shot WITH a paired sound plays it through the sfx channel.
  vfxCb!({
    scene: "s1", user: "u9", asset: "fx1", x: 1, y: 2,
    scale: null, rotation: null, durationMs: null, sound: "snd1", elevation: null, id: "two",
  });
  await vi.waitFor(() => expect(playOneShot).toHaveBeenCalledWith("snd1", { channel: "sfx", recent: true }));
  vi.unstubAllGlobals();
});

test("onRuler drives the engine's remote rulers per connection: active draws, stop clears exactly that connection's", async () => {
  const backend = fakeBackend();
  const createBackend = vi.fn(async () => backend);
  let rulerCb: ((m: RulerNotice) => void) | null = null;
  const { container } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      subscribeScene: () => ({ unsubscribe() {} }),
      onRuler: (cb) => {
        rulerCb = cb;
        return () => {};
      },
    }),
  });
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  expect(rulerCb).not.toBeNull();

  rulerCb!({ from: "a", scene: "s1", points: [[0, 0], [10, 0]], active: true, origin: "o1" });
  rulerCb!({ from: "b", scene: "s1", points: [[0, 5], [10, 5]], active: true, origin: "o2" });
  backend.tick!(16);
  expect(backend.rulers.map((r) => r.user)).toEqual(["a", "b"]);

  rulerCb!({ from: "a", scene: "s1", points: [], active: false, origin: "o1" });
  backend.tick!(16);
  expect(backend.rulers.map((r) => r.user)).toEqual(["b"]);

  // `active: false` ends the ruler whatever points ride along: the flag, not the point count, decides.
  rulerCb!({ from: "b", scene: "s1", points: [[3, 3]], active: false, origin: "o2" });
  backend.tick!(16);
  expect(backend.rulers).toEqual([]);
});

test("onRuler keys a remote ruler by connection: two origins of one user both render, and stopping one leaves the other", async () => {
  const backend = fakeBackend();
  const createBackend = vi.fn(async () => backend);
  let rulerCb: ((m: RulerNotice) => void) | null = null;
  const { container } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      subscribeScene: () => ({ unsubscribe() {} }),
      onRuler: (cb) => {
        rulerCb = cb;
        return () => {};
      },
    }),
  });
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));

  rulerCb!({ from: "u1", scene: "s1", points: [[0, 0], [10, 0]], active: true, origin: "tablet" });
  rulerCb!({ from: "u1", scene: "s1", points: [[0, 9], [10, 9]], active: true, origin: "laptop" });
  backend.tick!(16);
  expect(backend.rulers.map((r) => r.origin)).toEqual(["tablet", "laptop"]);

  rulerCb!({ from: "u1", scene: "s1", points: [], active: false, origin: "tablet" });
  backend.tick!(16);
  expect(backend.rulers.map((r) => r.origin)).toEqual(["laptop"]);
});

test("an emitter-bearing token committed into the store warms its emission asset's metadata", async () => {
  const backend = fakeBackend();
  const createBackend = vi.fn(async () => backend);
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({
      id: "fx1", tags: [],
      sheet: { rows: 1, cols: 2, count: 2, frame_ms: [100, 100], width: 8, height: 8 },
    }), { status: 200 }),
  );
  vi.stubGlobal("fetch", fetchMock);
  const store = new DocumentStore();
  const { buildActorDoc, buildTokenFromActor } = await import("@shadowcat/core");
  const actor = buildActorDoc(
    "w1",
    "G",
    { displayName: "G", visual: { kind: "image", asset: "actorimg" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: { asset: "fx1", anchor: "token", loop: true, enabled: true } },
    "act1",
  );
  const token = buildTokenFromActor("w1", "s1", actor, "link", { x: 10, y: 20 }, { w: 100, h: 100 }, "tok1");
  const { container } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      documents: store,
      store,
      assets: new AssetResolver(),
      viewedSceneId: "s1",
      subscribeScene: () => ({ unsubscribe() {} }),
    }),
  });
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  fetchMock.mockClear();
  store.applyCommand({
    seq: 1, world_id: "w1", author: "u", ts: 0,
    ops: [{ op: "create", doc: actor }, { op: "create", doc: token }],
  });
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/assets/fx1/meta"));
  vi.unstubAllGlobals();
});

test("toggling antialias re-creates the backend once and destroys the old one", async () => {
  const backend1 = fakeBackend();
  const backend2 = fakeBackend();
  const createBackend = vi.fn(async () => (createBackend.mock.calls.length === 1 ? backend1 : backend2));
  const controller = new PerformanceController();
  controller.setPreset("quality"); // antialias: true
  render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({ performance: controller }),
  });
  await vi.waitFor(() => expect(createBackend).toHaveBeenCalledOnce());
  expect(backend1.destroyed).toBe(false);
  controller.set({ antialias: false });
  await vi.waitFor(() => expect(createBackend).toHaveBeenCalledTimes(2));
  expect(backend1.destroyed).toBe(true);
});

test("a non-antialias performance edit does NOT re-create the backend", async () => {
  const backend1 = fakeBackend();
  const createBackend = vi.fn(async () => backend1);
  const controller = new PerformanceController();
  controller.setPreset("quality");
  render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({ performance: controller }),
  });
  await vi.waitFor(() => expect(createBackend).toHaveBeenCalledOnce());
  controller.set({ fpsCap: 30 });
  controller.set({ idleSkip: false });
  // Let any effect flush settle; the backend must not have been rebuilt.
  await new Promise((r) => setTimeout(r, 50));
  expect(createBackend).toHaveBeenCalledOnce();
  expect(backend1.destroyed).toBe(false);
});

test("an antialias-flip backend re-init replaces the canvas element and the data-* attributes track every edit", async () => {
  const backend1 = fakeBackend();
  const backend2 = fakeBackend();
  const createBackend = vi.fn(async (_canvas: HTMLCanvasElement) =>
    createBackend.mock.calls.length === 1 ? backend1 : backend2);
  const controller = new PerformanceController();
  controller.setPreset("quality"); // fpsCap "uncapped" → 0, renderScale 1, idleSkip true
  const { container } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({ performance: controller }),
  });
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(createBackend).toHaveBeenCalledOnce());
  const canvas1 = container.querySelector("[data-testid='stage-canvas']") as HTMLCanvasElement;
  // The observability attributes are markup-owned: present from the first render, no effect needed.
  expect(host.dataset.fpsCap).toBe("0");
  expect(host.dataset.renderScale).toBe("1");
  expect(host.dataset.idleSkip).toBe("1");

  controller.set({ fpsCap: 30, renderScale: 0.75, antialias: false });
  await vi.waitFor(() => expect(createBackend).toHaveBeenCalledTimes(2));
  const canvas2 = container.querySelector("[data-testid='stage-canvas']") as HTMLCanvasElement;
  // The canvas element itself is replaced (a destroyed GL context is never re-initialized),
  // and the re-init runs against the NEW element, not the detached one.
  expect(canvas2).not.toBe(canvas1);
  expect(createBackend.mock.calls[1][0]).toBe(canvas2);
  expect(backend1.destroyed).toBe(true);
  // The host div was NOT replaced, and its attributes reflect the edited settings.
  expect(host.dataset.fpsCap).toBe("30");
  expect(host.dataset.renderScale).toBe("0.75");
  expect(host.dataset.idleSkip).toBe("1");
});

test("exposes the viewed scene's region geometry forms as data-region-shapes", async () => {
  const store = new DocumentStore();
  store.applyCommand({
    seq: 1,
    world_id: "w1",
    author: "u",
    ts: 0,
    ops: [
      { op: "create", doc: buildSceneDoc("w1", { grid: { kind: "square", size: 100, distance: null } }, "sA") },
      {
        op: "create",
        doc: buildRegionDoc("w1", "sA", {
          shape: [
            { shape: { kind: "rect", points: [0, 0, 100, 100] }, hole: false },
            { shape: { kind: "circle", points: [50, 50, 25] }, hole: true },
          ],
          behavior: "terrain",
          cost: 1,
          cost_by_tag: {},
          enabled: true,
          triggers: [],
          elevation: null,
          ambient_override: null,
          occludes: null,
          anchor: null,
        }, "r-compound"),
      },
      {
        op: "create",
        doc: buildRegionDoc("w1", "sA", {
          shape: { kind: "circle", points: [50, 50, 25] },
          behavior: "arrest",
          cost: 1,
          cost_by_tag: {},
          enabled: true,
          triggers: [],
          elevation: null,
          ambient_override: null,
          occludes: null,
          anchor: null,
        }, "r-legacy"),
      },
    ],
  } as never);
  const createBackend = vi.fn(async () => fakeBackend());
  const { container } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      documents: store,
      store,
      assets: new AssetResolver(),
      viewedSceneId: "sA",
      subscribeScene: () => ({ unsubscribe() {} }),
    }),
  });
  await vi.waitFor(() => expect(createBackend).toHaveBeenCalledOnce());
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  // Id-sorted; a `!` prefix marks the hole part of the compound form; the legacy singular
  // form reports its bare kind.
  expect(host.dataset.regionShapes).toBe("r-compound:rect+!circle;r-legacy:circle");
});

test("writes the wall and region markers only when their values change", async () => {
  const store = new DocumentStore();
  store.applyCommand({
    seq: 1,
    world_id: "w1",
    author: "u",
    ts: 0,
    ops: [{ op: "create", doc: buildSceneDoc("w1", { grid: { kind: "square", size: 100, distance: null } }, "sA") }],
  } as never);
  const createBackend = vi.fn(async () => fakeBackend());
  const { container } = render(Stage, {
    props: { createBackend },
    context: setAppContextForTest({
      documents: store,
      store,
      assets: new AssetResolver(),
      viewedSceneId: "sA",
      subscribeScene: () => ({ unsubscribe() {} }),
    }),
  });
  await vi.waitFor(() => expect(createBackend).toHaveBeenCalledOnce());
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  const observer = new MutationObserver(() => {});
  observer.observe(host, { attributes: true, attributeFilter: ["data-wall-segments", "data-region-shapes"] });
  // A commit that touches neither walls nor regions rewrites neither marker.
  store.applyCommand({
    seq: 2,
    world_id: "w1",
    author: "u",
    ts: 1,
    ops: [{ op: "create", doc: buildTokenDoc("w1", "sA", {
      x: 0, y: 0, w: 10, h: 10, rotation: 0,
      visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false,
    }, "tok1") }],
  } as never);
  expect(host.dataset.tokenCount).toBe("1");
  expect(observer.takeRecords()).toEqual([]);
  // A region commit changes the region marker alone.
  store.applyCommand({
    seq: 3,
    world_id: "w1",
    author: "u",
    ts: 2,
    ops: [{ op: "create", doc: buildRegionDoc("w1", "sA", {
      shape: { kind: "circle", points: [50, 50, 25] },
      behavior: "terrain", cost: 1, cost_by_tag: {}, enabled: true, triggers: [], elevation: null, ambient_override: null, occludes: null, anchor: null,
    }, "r1") }],
  } as never);
  expect(observer.takeRecords().map((r) => r.attributeName)).toEqual(["data-region-shapes"]);
  expect(host.dataset.regionShapes).toBe("r1:circle");
  observer.disconnect();
});

test("an empty world shows the no-active-scene block, with an Open scenes button for the GM only", async () => {
  const open = vi.fn();
  const panels = { open } as unknown as import("@shadowcat/ui-kit").AppContext["panels"];
  const gm = render(Stage, {
    props: { createBackend: async () => fakeBackend() },
    context: setAppContextForTest({ role: "gm", viewedSceneId: null, panels, subscribeScene: () => ({ unsubscribe() {} }) }),
  });
  const block = gm.getByText("stage.noActiveScene");
  expect(block.textContent).toContain("stage.noActiveScene");
  await fireEvent.click(gm.getByText("stage.openScenes"));
  expect(open).toHaveBeenCalledWith("scene-browser:panel");
  gm.unmount();

  const player = render(Stage, {
    props: { createBackend: async () => fakeBackend() },
    context: setAppContextForTest({ role: "player", viewedSceneId: null, panels, subscribeScene: () => ({ unsubscribe() {} }) }),
  });
  expect(player.getByText("stage.noActiveScene")).not.toBeNull();
  expect(player.queryByText("stage.openScenes")).toBeNull();
});

test("a world with a viewed scene shows no no-active-scene block", async () => {
  const view = render(Stage, {
    props: { createBackend: async () => fakeBackend() },
    context: setAppContextForTest({ role: "gm", viewedSceneId: "s1", documents: sceneDocs({ grid: { kind: "square", size: 100 }, background: "asset-1" }), subscribeScene: () => ({ unsubscribe() {} }) }),
  });
  expect(view.queryByText("stage.noActiveScene")).toBeNull();
  expect(view.queryByText("stage.openScenes")).toBeNull();
});

test("a viewed scene with no background and no token shows the empty-scene block; a background or a token hides it", async () => {
  const empty = render(Stage, {
    props: { createBackend: async () => fakeBackend() },
    context: setAppContextForTest({ role: "gm", viewedSceneId: "s1", documents: sceneDocs({ grid: { kind: "square", size: 100 } }), subscribeScene: () => ({ unsubscribe() {} }) }),
  });
  expect(empty.getByText("stage.emptyScene")).not.toBeNull();
  expect(empty.getByText("stage.emptySceneHintGm")).not.toBeNull();
  expect(empty.getByText("stage.openScenes")).not.toBeNull();
  expect(empty.queryByText("stage.noActiveScene")).toBeNull();
  empty.unmount();

  const player = render(Stage, {
    props: { createBackend: async () => fakeBackend() },
    context: setAppContextForTest({ role: "player", viewedSceneId: "s1", documents: sceneDocs({ grid: { kind: "square", size: 100 } }), subscribeScene: () => ({ unsubscribe() {} }) }),
  });
  expect(player.getByText("stage.emptySceneHintPlayer")).not.toBeNull();
  expect(player.queryByText("stage.openScenes")).toBeNull();
  player.unmount();

  const withBackground = render(Stage, {
    props: { createBackend: async () => fakeBackend() },
    context: setAppContextForTest({ role: "gm", viewedSceneId: "s1", documents: sceneDocs({ grid: { kind: "square", size: 100 }, background: "asset-1" }), subscribeScene: () => ({ unsubscribe() {} }) }),
  });
  expect(withBackground.queryByText("stage.emptyScene")).toBeNull();
});

test("a scene with only a level picture is not an empty scene, and data-background follows the viewed level", async () => {
  const documents = sceneDocs({
    grid: { kind: "square", size: 100 },
    levels: [
      { id: "l1", name: "Low", bottom: 0, top: 10, background: "low-bg" },
      { id: "l2", name: "High", bottom: 10, top: 20, background: null },
    ],
  });
  const view = render(Stage, {
    props: { createBackend: async () => fakeBackend() },
    context: setAppContextForTest({ role: "gm", viewedSceneId: "s1", viewedLevel: "l1", documents, subscribeScene: () => ({ unsubscribe() {} }) }),
  });
  expect(view.queryByText("stage.emptyScene")).toBeNull();
  const host = view.container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.background).toBe("low-bg"));
  view.unmount();

  const other = render(Stage, {
    props: { createBackend: async () => fakeBackend() },
    context: setAppContextForTest({ role: "gm", viewedSceneId: "s1", viewedLevel: "l2", documents, subscribeScene: () => ({ unsubscribe() {} }) }),
  });
  expect(other.getByText("stage.emptyScene")).not.toBeNull();
});

test("a viewed scene with a token on the viewed level and no background shows no empty-scene block", async () => {
  const scene = { id: "s1", doc_type: "scene", engine: { grid: { kind: "square", size: 100 } }, system: {}, created_at: 0 };
  const token = { id: "tok", doc_type: "token", parent_id: "s1", owner: null, engine: { x: 0, y: 0 }, system: {}, created_at: 0 };
  const documents = {
    query: (t: string) => (t === "scene" ? [scene] : t === "token" ? [token] : []),
    get: (id: string) => (id === "s1" ? scene : id === "tok" ? token : undefined),
    subscribe: () => () => {},
    snapshot: () => [],
    appliedSeq: 0,
  } as unknown as ReadableDocuments;
  const view = render(Stage, {
    props: { createBackend: async () => fakeBackend() },
    context: setAppContextForTest({ role: "gm", viewedSceneId: "s1", documents, subscribeScene: () => ({ unsubscribe() {} }) }),
  });
  expect(view.queryByText("stage.emptyScene")).toBeNull();
  expect(view.queryByTestId("stage-empty-scene")).toBeNull();
});

test("the GM view controls sit in one named group holding both the ghost toggle and the vision select", async () => {
  const view = render(Stage, {
    props: { createBackend: async () => fakeBackend() },
    context: setAppContextForTest({ role: "gm", documents: tokenDocs(), subscribeScene: () => ({ unsubscribe() {} }) }),
  });
  const group = view.getByRole("group", { name: "stage.viewGroup" });
  expect(group.contains(view.getByTestId("ghost-other-levels"))).toBe(true);
  expect(group.contains(view.getByTestId("gm-view-select"))).toBe(true);
});

test("the no-active-scene block follows a real store: it hides when the first scene is created and shows again when it is deleted", async () => {
  const store = new DocumentStore();
  const map = setAppContextForTest({ role: "gm", documents: store, subscribeScene: () => ({ unsubscribe() {} }) });
  // A live getter, as `WorldSession.viewedSceneId` reads the optimistic store on every access.
  Object.defineProperty(map.get(__APP_CONTEXT_KEY__), "viewedSceneId", { get: () => resolveViewedScene(store) });
  const view = render(Stage, { props: { createBackend: async () => fakeBackend() }, context: map });
  expect(view.queryByText("stage.noActiveScene")).not.toBeNull();
  const scene = buildSceneDoc("w1", { grid: { kind: "square", size: 100, distance: null } }, "sA");
  store.applyCommand({ seq: 1, world_id: "w1", author: "u", ts: 0, ops: [{ op: "create", doc: scene }] } as never);
  await vi.waitFor(() => expect(view.queryByText("stage.noActiveScene")).toBeNull());
  store.applyCommand({ seq: 2, world_id: "w1", author: "u", ts: 1, ops: [{ op: "delete", doc: scene }] } as never);
  await vi.waitFor(() => expect(view.queryByText("stage.noActiveScene")).not.toBeNull());
});

test("the stage host is the skip-link target for the map", async () => {
  const { container } = render(Stage, {
    props: { createBackend: async () => fakeBackend() },
    context: setAppContextForTest({ subscribeScene: () => ({ unsubscribe() {} }) }),
  });
  await vi.waitFor(() => expect(container.querySelector(".stage-host")).toBeTruthy());
  expect(container.querySelector(".stage-host")?.id).toBe("sc-stage");
});

/**
 * Renders a Stage over scene `s1` whose backend holds its first-frame loads until `settle` runs.
 * @returns The rendered container, the recorded notices and the settle callback.
 * @example
 * ```
 * // test helper
 * const { container, settle } = await renderHeldStage();
 * ```
 */
async function renderHeldStage(): Promise<{ container: HTMLElement; notices: { message: string; level: string | undefined }[]; settle: (loaded: boolean) => void }> {
  let settle!: (loaded: boolean) => void;
  const held = new Promise<boolean>((resolve) => { settle = resolve; });
  const backend = { ...fakeBackend(), settleLoads: () => held };
  const notices: { message: string; level: string | undefined }[] = [];
  const { container } = render(Stage, {
    props: { createBackend: async () => backend },
    context: setAppContextForTest({
      documents: sceneDocs({ grid: { kind: "square", size: 100 } }),
      viewedSceneId: "s1",
      subscribeScene: () => ({ unsubscribe() {} }),
      notify: (message, level) => { notices.push({ message, level }); return { dismiss() {} }; },
    }),
  });
  const host = container.querySelector(".stage-host") as HTMLElement;
  await vi.waitFor(() => expect(host.dataset.renderReady).toBe("true"));
  return { container, notices, settle };
}

test("shows the loading spinner until the engine reveals the map", async () => {
  const { container, notices, settle } = await renderHeldStage();
  const spinner = container.querySelector(".stage-spinner") as HTMLElement;
  expect(spinner.getAttribute("role")).toBe("status");
  expect(spinner.dataset.state).toBe("loading");
  settle(true);
  await vi.waitFor(() => expect(spinner.dataset.state).toBe("done"));
  expect(notices).toEqual([]);
});

test("warns when some map images failed to load", async () => {
  const { container, notices, settle } = await renderHeldStage();
  settle(false);
  await vi.waitFor(() => expect((container.querySelector(".stage-spinner") as HTMLElement).dataset.state).toBe("done"));
  expect(notices).toEqual([{ message: "stage.imagesFailed", level: "warning" }]);
});

test("the GM view controls are one Tab stop and ArrowRight moves from the ghost toggle to the vision select", async () => {
  const view = render(Stage, {
    props: { createBackend: async () => fakeBackend() },
    context: setAppContextForTest({ role: "gm", documents: tokenDocs(), subscribeScene: () => ({ unsubscribe() {} }) }),
  });
  const ghost = view.getByTestId("ghost-other-levels");
  const select = view.getByTestId("gm-view-select");
  expect([ghost, select].filter((el) => el.getAttribute("tabindex") === "0")).toHaveLength(1);
  ghost.focus();
  await fireEvent.keyDown(ghost, { key: "ArrowRight" });
  expect(document.activeElement).toBe(select);
});
