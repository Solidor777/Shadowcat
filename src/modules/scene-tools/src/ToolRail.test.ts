import { render, screen, fireEvent, cleanup } from "@testing-library/svelte";
import { test, expect, vi, afterEach } from "vitest";
import type { SceneTool } from "@shadowcat/render";
import { SceneInteractionBridge, PanelsBridge, type AppContext, TokenSelection, SnapModePreference, ShareRulerPreference } from "@shadowcat/ui-kit";
import { fakeSceneHost, setAppContextForTest } from "@shadowcat/ui-kit/test";
import { DocumentStore, silentLogger, buildSceneDoc, buildTokenDoc, buildRegionDoc, ContributionRegistry, SCENE_TOOL_CONTRACT, type WireOperation } from "@shadowcat/core";
import ToolRail from "./ToolRail.svelte";
import toolRailSource from "./ToolRail.svelte?raw";
import { captureScene, sceneStore } from "./__fixtures__/railStores";
import { toolLabelsPreference } from "./toolLabels.svelte";
import { buildWorldSettingsDoc } from "@shadowcat/core/test";

test("a GM sees tool buttons; selecting toggles the active tool on the scene", async () => {
  const { scene, tools } = captureScene();
  render(ToolRail, { context: setAppContextForTest({ role: "gm", scene }) });

  const select = screen.getByTestId("tool-select");
  expect(tools.at(-1)).not.toBeNull(); // the select tool is active from the start
  expect(select.getAttribute("aria-pressed")).toBe("true");

  await fireEvent.click(select);
  expect(tools.at(-1)).toBeNull(); // toggled off
  expect(select.getAttribute("aria-pressed")).toBe("false");
});

test("unmounting the rail deactivates the active tool so its live state ends with the session", async () => {
  const { scene, tools } = captureScene();
  const { unmount } = render(ToolRail, { context: setAppContextForTest({ role: "gm", scene }) });
  await fireEvent.click(screen.getByTestId("tool-measure"));
  expect(tools.at(-1)).not.toBeNull();
  unmount();
  expect(tools.at(-1)).toBeNull();
});

test("selecting a different tool switches the active tool", async () => {
  const { scene, tools } = captureScene();
  render(ToolRail, { context: setAppContextForTest({ role: "gm", scene }) });
  await fireEvent.click(screen.getByTestId("tool-place"));
  expect(tools.at(-1)).not.toBeNull(); // place tool now active (select replaced)
  expect(screen.getByTestId("tool-select").getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByTestId("tool-place").getAttribute("aria-pressed")).toBe("true");
});

test("the measure and ping tools are available and activate", async () => {
  const { scene, tools } = captureScene();
  render(ToolRail, { context: setAppContextForTest({ role: "gm", scene }) });
  await fireEvent.click(screen.getByTestId("tool-measure"));
  expect(tools.at(-1)).not.toBeNull();
  await fireEvent.click(screen.getByTestId("tool-ping"));
  expect(tools.at(-1)).not.toBeNull();
  expect(screen.getByTestId("tool-ping").getAttribute("aria-pressed")).toBe("true");
});

// Regression: AppContext.moveRequest exists (setAppContextForTest defaults it, and
// commitRoute's own unit tests in `measure-tool.test` prove the commit logic works when
// wired) but ToolRail's `new ToolController({...})` call omitted the field, so the
// double-click route-commit was permanently unreachable through the real UI — silently
// falling back to `commitRoute`'s "moveRequest absent" no-op every time, regardless of
// connection state. Drives the tool instance ToolRail itself hands to the scene bridge,
// exactly as the render engine would via real pointer events.
test("the measure tool's double-click route-commit reaches AppContext.moveRequest (ToolRail must wire it into the controller)", async () => {
  const docs = sceneStore();
  docs.applyCommand({
    seq: 2, world_id: "w1", author: "a", ts: 0,
    ops: [{
      op: "create",
      doc: buildTokenDoc("w1", "s1", {
        x: 0, y: 0, w: 100, h: 100, rotation: 0,
        visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false,
      }, "tok1"),
    }],
  });
  const sel = new TokenSelection();
  sel.set(["tok1"]);

  const moves: Array<{ tokenId: string; path: [number, number][] }> = [];
  const { scene, tools } = captureScene();
  render(ToolRail, {
    context: setAppContextForTest({
      role: "gm",
      scene,
      documents: docs,
      tokenSelection: sel,
      pathfind: async () => ({ path: [[0, 0], [100, 0]], cost: 1, arrested: false, truncated: false, budgetCells: null }),
      moveRequest: async (_s, [{ tokenId, path }]) => {
        moves.push({ tokenId, path });
        const stream = {
          requestId: "r1", tokenId, mover: "u1", scene: "s1", startServerMs: 0,
          durationMs: 300, stop: path.at(-1)!, samples: [], moverVision: null, moverLight: null, cost: 1, truncated: false,
        };
        return { streams: [stream], refused: null };
      },
    }),
  });
  await fireEvent.click(screen.getByTestId("tool-measure"));
  const tool = tools.at(-1)!;

  // Double-click commit gesture (mirrors `measure-tool.test`'s own commit tests).
  const ev = {} as PointerEvent;
  tool.onPointerDown({ x: 100, y: 100 }, ev);
  tool.onPointerUp({ x: 100, y: 100 }, ev);
  tool.onPointerDown({ x: 100, y: 100 }, ev);
  tool.onPointerUp({ x: 100, y: 100 }, ev);
  await new Promise((r) => setTimeout(r, 0)); // drain the pathfind/moveRequest microtasks

  expect(moves.length).toBe(1);
  expect(moves[0].tokenId).toBe("tok1");
});

// Regression, same class as the `moveRequest` omission above: `AppContext.t` exists and
// `requestRoute`'s label logic is proven under a unit-level `ToolContext`, but ToolRail's
// `new ToolController({...})` literal is the ONE place the host's seams become the tools',
// and a member it leaves out degrades silently. Drives the real rail with a translator that
// marks every call, so the label can only carry the marker if the rail wired `t` through.
test("the measure tool's Warn-overage label reaches AppContext.t (ToolRail must wire it into the controller)", async () => {
  const docs = new DocumentStore();
  docs.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [
      { op: "create", doc: buildSceneDoc("w1", { grid: { kind: "square", size: 100, distance: { perCell: 5, unit: "ft" } } }, "s1") },
      {
        op: "create",
        doc: buildTokenDoc("w1", "s1", {
          x: 50, y: 50, w: 100, h: 100, rotation: 0,
          visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false,
        }, "tok1"),
      },
    ],
  });
  const sel = new TokenSelection();
  sel.set(["tok1"]);
  const labels: string[] = [];
  const tools: (SceneTool | null)[] = [];
  const scene = new SceneInteractionBridge();
  scene.attach(fakeSceneHost({
    setActiveTool: (t) => tools.push(t),
    snap: (p) => p,
    drawMeasure: (_f, _t, label) => labels.push(label),
  }));
  const combat = {
    activeFor: () => ({ id: "combat-1", engine: { movement: { resource: "movement", interpretation: "per_cell", enforcement: "warn" } } }),
  } as unknown as AppContext["combat"];
  render(ToolRail, {
    context: setAppContextForTest({
      role: "gm",
      scene,
      documents: docs,
      tokenSelection: sel,
      combat,
      t: (key, params) => `<${key}${params ? ":" + JSON.stringify(params) : ""}>`,
      pathfind: async () => ({ path: [[50, 50], [150, 50]], cost: 7, arrested: false, truncated: false, budgetCells: 5 }),
    }),
  });
  await fireEvent.click(screen.getByTestId("tool-measure"));
  const tool = tools.at(-1)!;
  const ev = {} as PointerEvent;
  tool.onPointerDown({ x: 50, y: 50 }, ev);
  tool.onPointerMove({ x: 150, y: 50 }, ev);
  await new Promise((r) => setTimeout(r, 0)); // drain the pathfind microtasks

  expect(labels.at(-1)).toBe('35 ft · <tools.overBudget:{"over":"10 ft"}>');
});

/** A document store holding a world-settings doc whose session block is `paused`. */
function pausedStore(paused: boolean): DocumentStore {
  const docs = new DocumentStore();
  docs.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create", doc: buildWorldSettingsDoc("w1", { session: { paused, pauseAudio: false } }) }],
  });
  return docs;
}

test("a paused session marks a non-GM's move tools with the paused tooltip and leaves ping alone", () => {
  render(ToolRail, { context: setAppContextForTest({ role: "player", documents: pausedStore(true), t: patternT("{label}: {value}") }) });
  for (const id of ["select", "measure"]) {
    const btn = screen.getByTestId(`tool-${id}`);
    expect(btn.getAttribute("data-moves-frozen")).toBe("true");
    // The tool's name stays first; the paused note follows it.
    expect(btn.getAttribute("title")).toBe(`tools.${id}: tools.paused`);
  }
  expect(screen.getByTestId("tool-ping").getAttribute("data-moves-frozen")).toBeNull();
});

test("the paused tooltip is absent for a GM and for a session that is not paused", () => {
  render(ToolRail, { context: setAppContextForTest({ role: "gm", documents: pausedStore(true) }) });
  expect(screen.getByTestId("tool-select").getAttribute("data-moves-frozen")).toBeNull();
  cleanup();
  render(ToolRail, { context: setAppContextForTest({ role: "player", documents: pausedStore(false) }) });
  expect(screen.getByTestId("tool-select").getAttribute("data-moves-frozen")).toBeNull();
});

/** Every authoring tool: creates or edits scene content, GM-only. */
const AUTHORING_TOOLS = ["place", "draw", "template", "wall", "region"] as const;

test("a non-GM sees exactly the player tools (select/measure/ping) and NO authoring tool", () => {
  render(ToolRail, { context: setAppContextForTest({ role: "player" }) });
  expect(screen.getByTestId("tool-select")).toBeTruthy();
  expect(screen.getByTestId("tool-measure")).toBeTruthy();
  expect(screen.getByTestId("tool-ping")).toBeTruthy();
  // Negative assertion per authoring tool: a length/count check passes even when the
  // WRONG set of three is rendered, so each absent tool is named individually.
  for (const id of AUTHORING_TOOLS) {
    expect(screen.queryByTestId(`tool-${id}`)).toBeNull();
  }
});

test("a GM still sees the full rail (every player tool AND every authoring tool)", () => {
  render(ToolRail, { context: setAppContextForTest({ role: "gm" }) });
  for (const id of ["select", "measure", "ping", ...AUTHORING_TOOLS]) {
    expect(screen.getByTestId(`tool-${id}`)).toBeTruthy();
  }
});

// The controller is built for EVERY user; only the authoring entries are role-conditional.
// A rail whose ToolController construction sits inside a single `{#if isGm}` leaves a non-GM
// with no active tool at all, and every canvas drag then falls through to camera pan.
test("a non-GM's ToolController is constructed and activates the select tool on the scene bridge", async () => {
  const { scene, tools } = captureScene();
  render(ToolRail, { context: setAppContextForTest({ role: "player", scene }) });
  expect(tools.at(-1)).not.toBeNull();
  expect(screen.getByTestId("tool-select").getAttribute("aria-pressed")).toBe("true");
});

// Pins the write path a non-GM's drag reaches: since a player's move is server-executed
// (`execute_move`, gated by wall + visibility-mask + arrest regions), the client must never
// write a token position directly — it requests one via pathfind + moveRequest instead, and
// the rendered position only advances once the resulting MoveStream arrives.
test("a non-GM's select drag issues a moveRequest and writes no document update", async () => {
  const docs = sceneStore();
  docs.applyCommand({
    seq: 2, world_id: "w1", author: "a", ts: 0,
    ops: [{
      op: "create",
      doc: buildTokenDoc("w1", "s1", {
        x: 0, y: 0, w: 100, h: 100, rotation: 0,
        visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false,
      }, "tok1"),
    }],
  });
  const dispatched: WireOperation[][] = [];
  const moves: Array<{ tokenId: string; path: [number, number][] }> = [];
  const { scene, tools } = captureScene();
  render(ToolRail, {
    context: setAppContextForTest({
      role: "player",
      scene,
      documents: docs,
      tokenSelection: new TokenSelection(),
      dispatchIntent: (ops) => dispatched.push(ops),
      pathfind: async (_s, start, waypoints) => ({ path: [start, waypoints.at(-1)!], cost: 1, arrested: false, truncated: false, budgetCells: null }),
      moveRequest: async (s, [{ tokenId, path }]) => {
        moves.push({ tokenId, path });
        const stream = {
          requestId: "r1", tokenId, mover: "u1", scene: s, startServerMs: 0,
          durationMs: 300, stop: path.at(-1)!, samples: [], moverVision: null, moverLight: null, cost: 1, truncated: false,
        };
        return { streams: [stream], refused: null };
      },
    }),
  });
  const tool = tools.at(-1)!;
  const ev = { shiftKey: false } as PointerEvent;
  tool.onPointerDown({ x: 0, y: 0 }, ev);
  tool.onPointerMove({ x: 100, y: 0 }, ev);
  tool.onPointerUp({ x: 100, y: 0 }, ev);
  await new Promise((r) => setTimeout(r, 0)); // drain the pathfind/moveRequest microtasks

  expect(dispatched).toEqual([]);
  expect(moves).toEqual([{ tokenId: "tok1", path: [[0, 0], [100, 0]] }]);
});

test("the snap toggle reflects the resolved snapToGrid (grid-stepped default: pressed) and dispatches an update on click", async () => {
  const dispatched: WireOperation[][] = [];
  render(ToolRail, {
    context: setAppContextForTest({
      role: "gm",
      documents: sceneStore(),
      dispatchIntent: (ops) => dispatched.push(ops),
    }),
  });
  const toggle = screen.getByTestId("snap-toggle");
  expect(toggle.getAttribute("aria-pressed")).toBe("true"); // grid-stepped default
  await fireEvent.click(toggle);
  expect(dispatched.at(-1)).toEqual([
    { op: "update", doc_id: "s1", changes: [{ path: "/engine/snapToGrid", old: null, new: false }] },
  ]);
});

test("the snap toggle sends the ACTUAL stored value as `old`, not null, when snapToGrid was already explicitly stored (regression: repeated toggles must not hit a stale optimistic-concurrency conflict)", async () => {
  const dispatched: WireOperation[][] = [];
  render(ToolRail, {
    context: setAppContextForTest({
      role: "gm",
      documents: sceneStore({ snapToGrid: true }),
      dispatchIntent: (ops) => dispatched.push(ops),
    }),
  });
  const toggle = screen.getByTestId("snap-toggle");
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  await fireEvent.click(toggle);
  expect(dispatched.at(-1)).toEqual([
    { op: "update", doc_id: "s1", changes: [{ path: "/engine/snapToGrid", old: true, new: false }] },
  ]);
});

test("the snap toggle reflects a continuous scene's false default", () => {
  render(ToolRail, {
    context: setAppContextForTest({
      role: "gm",
      documents: sceneStore({ vision: { movementModel: "continuous" } }),
    }),
  });
  expect(screen.getByTestId("snap-toggle").getAttribute("aria-pressed")).toBe("false");
});

test("no active scene: the snap toggle does not render", () => {
  render(ToolRail, { context: setAppContextForTest({ role: "gm", documents: new DocumentStore() }) });
  expect(screen.queryByTestId("snap-toggle")).toBeNull();
});

test("a non-GM does not see the snap toggle even with an active scene", () => {
  render(ToolRail, { context: setAppContextForTest({ role: "player", documents: sceneStore() }) });
  expect(screen.queryByTestId("snap-toggle")).toBeNull();
});

test("the snap-mode toggle flips the session preference and reflects it (center default)", async () => {
  const snapModePreference = new SnapModePreference();
  render(ToolRail, {
    context: setAppContextForTest({ role: "gm", documents: sceneStore(), snapModePreference }),
  });
  const toggle = screen.getByTestId("snap-mode-toggle");
  expect(toggle.getAttribute("aria-pressed")).toBe("false"); // default: center mode
  await fireEvent.click(toggle);
  expect(snapModePreference.mode).toBe("vertex");
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  await fireEvent.click(toggle);
  expect(snapModePreference.mode).toBe("edge");
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  await fireEvent.click(toggle);
  expect(snapModePreference.mode).toBe("center");
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
});

test("the snap-mode toggle dispatches no document write (client-local session state)", async () => {
  const dispatched: WireOperation[][] = [];
  render(ToolRail, {
    context: setAppContextForTest({
      role: "gm",
      documents: sceneStore(),
      dispatchIntent: (ops) => dispatched.push(ops),
    }),
  });
  await fireEvent.click(screen.getByTestId("snap-mode-toggle"));
  expect(dispatched).toEqual([]);
});

test("the share-ruler toggle is offered only while the measure tool is active, and is off by default", async () => {
  const shareRuler = new ShareRulerPreference("u1");
  render(ToolRail, { context: setAppContextForTest({ role: "player", documents: sceneStore(), shareRuler }) });
  // Hidden until the measure tool is chosen: off by default and easy to miss unless looked for.
  expect(screen.queryByTestId("share-ruler-toggle")).toBeNull();
  await fireEvent.click(screen.getByTestId("tool-measure"));
  const toggle = screen.getByTestId("share-ruler-toggle");
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  // Accessible name present and identical to the tooltip (the harness `t` echoes the key).
  expect(toggle.getAttribute("aria-label")).toBeTruthy();
  expect(toggle.getAttribute("aria-label")).toBe(toggle.getAttribute("title"));
  expect(shareRuler.enabled).toBe(false);
  // Choosing another tool hides it again.
  await fireEvent.click(screen.getByTestId("tool-ping"));
  expect(screen.queryByTestId("share-ruler-toggle")).toBeNull();
});

test("the share-ruler toggle flips the local preference, reflects it, and dispatches no document write", async () => {
  const shareRuler = new ShareRulerPreference("u1");
  const dispatched: WireOperation[][] = [];
  render(ToolRail, {
    context: setAppContextForTest({
      role: "player",
      documents: sceneStore(),
      shareRuler,
      dispatchIntent: (ops) => dispatched.push(ops),
    }),
  });
  await fireEvent.click(screen.getByTestId("tool-measure"));
  const toggle = screen.getByTestId("share-ruler-toggle");
  await fireEvent.click(toggle);
  expect(shareRuler.enabled).toBe(true);
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  await fireEvent.click(toggle);
  expect(shareRuler.enabled).toBe(false);
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  expect(dispatched).toEqual([]);
});

test("no active scene: the snap-mode toggle does not render", () => {
  render(ToolRail, { context: setAppContextForTest({ role: "gm", documents: new DocumentStore() }) });
  expect(screen.queryByTestId("snap-mode-toggle")).toBeNull();
});

test("a non-GM does not see the snap-mode toggle even with an active scene", () => {
  render(ToolRail, { context: setAppContextForTest({ role: "player", documents: sceneStore() }) });
  expect(screen.queryByTestId("snap-mode-toggle")).toBeNull();
});

test("the tool rail renders as a non-compact side rail under jsdom (expanded default)", () => {
  const { scene } = captureScene();
  const { container } = render(ToolRail, { context: setAppContextForTest({ role: "gm", scene }) });
  const rail = container.querySelector(".tool-rail");
  expect(rail).toBeTruthy();
  expect(rail?.classList.contains("compact")).toBe(false);
});

/** Documents with scene `S1`, an `S2`, and tokens: two owned by `u-self` on S1 at (100,200) and
 * (300,400), one owned by someone else on S1, one owned by `u-self` on S2. */
function ownedTokenStore(): DocumentStore {
  const documents = new DocumentStore();
  documents.applyCommand({
    seq: 1, world_id: "w1", author: "gm", ts: 0,
    ops: [
      { op: "create" as const, doc: buildSceneDoc("w1", {}, "S1") },
      { op: "create" as const, doc: buildSceneDoc("w1", {}, "S2") },
    ],
  });
  const tok = (id: string, scene: string, x: number, y: number, owner: string) => ({
    ...buildTokenDoc(
      "w1", scene,
      { x, y, w: 1, h: 1, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false },
      id,
    ),
    owner,
  });
  documents.applyCommand({
    seq: 2, world_id: "w1", author: "gm", ts: 0,
    ops: [
      { op: "create" as const, doc: tok("mine-a", "S1", 100, 200, "u-self") },
      { op: "create" as const, doc: tok("mine-b", "S1", 300, 400, "u-self") },
      { op: "create" as const, doc: tok("theirs", "S1", 9000, 9000, "someone-else") },
      { op: "create" as const, doc: tok("mine-elsewhere", "S2", 5000, 5000, "u-self") },
    ],
  });
  return documents;
}

test("pan-to-owned pans the camera to the average of the viewer's own tokens on the viewed scene", async () => {
  const pans: unknown[][] = [];
  const scene = new SceneInteractionBridge();
  scene.attach(fakeSceneHost({ panToPoint: (x, y) => pans.push([x, y]) }));
  render(ToolRail, {
    context: setAppContextForTest({ role: "player", selfId: "u-self", scene, documents: ownedTokenStore(), viewedSceneId: "S1" }),
  });
  const button = screen.getByTestId("pan-to-owned");
  expect(button.hasAttribute("aria-disabled")).toBe(false);
  await fireEvent.click(button);
  // The average of the two S1 tokens this user owns; another user's token and the token on S2 are excluded.
  expect(pans).toEqual([[200, 300]]);
});

test("pan-to-owned is unavailable, says why on a tap, and pans nowhere, when the viewer owns no token on the viewed scene", async () => {
  const pans: unknown[][] = [];
  const scene = new SceneInteractionBridge();
  scene.attach(fakeSceneHost({ panToPoint: (x, y) => pans.push([x, y]) }));
  render(ToolRail, {
    context: setAppContextForTest({ role: "player", selfId: "u-other", scene, documents: ownedTokenStore(), viewedSceneId: "S1", t: patternT("{label}: {value}") }),
  });
  const button = screen.getByTestId("pan-to-owned");
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.getAttribute("title")).toBe("tools.panToOwnedTokens: tools.panToOwnedTokensNone");
  await fireEvent.click(button);
  expect(pans).toEqual([]);
  // A tap explains why in a status bubble.
  expect(screen.getByRole("status").textContent).toBe("tools.panToOwnedTokensNone");
});

test("the Fit button asks the scene host to fit the visible map", async () => {
  let fits = 0;
  const scene = new SceneInteractionBridge();
  scene.attach(fakeSceneHost({ fitToVisible: () => { fits++; } }));
  render(ToolRail, { context: setAppContextForTest({ role: "player", scene }) });
  await fireEvent.click(screen.getByTestId("fit-view"));
  expect(fits).toBe(1);
});

test("the rail carries no speak-as button: it lives in the token inspector section", () => {
  const { scene } = captureScene();
  render(ToolRail, { context: setAppContextForTest({ role: "gm", scene }) });
  expect(screen.queryByTestId("speak-as-token")).toBeNull();
});

test("the rail carries no emote palette: emotes are sent from the chat box", () => {
  const { scene } = captureScene();
  render(ToolRail, { context: setAppContextForTest({ role: "gm", scene }) });
  expect(screen.queryByTestId("emote-divider")).toBeNull();
  expect(screen.queryByRole("group", { name: "tools.emote" })).toBeNull();
  expect(screen.queryByTestId("emote-send")).toBeNull();
  expect(screen.queryByTestId("emote-input")).toBeNull();
  expect(screen.queryByTestId("emote-0")).toBeNull();
});

test("the light tool is GM-only in the rail; a GM sees it, a player does not", () => {
  const { scene } = captureScene();
  render(ToolRail, { context: setAppContextForTest({ role: "gm", scene }) });
  expect(screen.getByTestId("tool-light")).toBeTruthy();

  const second = captureScene();
  render(ToolRail, { context: setAppContextForTest({ role: "player", scene: second.scene }) });
  expect(screen.queryAllByTestId("tool-light")).toHaveLength(1); // only the GM instance's
});

test("a paused session shows a non-GM a rail chip named by the reason; a GM sees none", () => {
  render(ToolRail, { context: setAppContextForTest({ role: "player", documents: pausedStore(true) }) });
  const chip = screen.getByTestId("moves-paused-note");
  // The vertical rail is too narrow for a sentence: an icon chip carries the text as its name and tooltip.
  expect(chip.textContent?.trim()).toBe("");
  expect(chip.querySelector("svg")).not.toBeNull();
  expect(chip.getAttribute("aria-label")).toBe("tools.paused");
  expect(chip.getAttribute("title")).toBe("tools.paused");
  cleanup();
  render(ToolRail, { context: setAppContextForTest({ role: "gm", documents: pausedStore(true) }) });
  expect(screen.queryByTestId("moves-paused-note")).toBeNull();
});

test("the icon size sits on the icon-only modifier, not on every .tool text button", () => {
  const baseRule = toolRailSource.match(/\n {2}\.tool \{([^}]*)\}/);
  expect(baseRule?.[1]).not.toContain("font-size");
  expect(baseRule?.[1]).not.toContain("display: inline-flex");
  const iconRule = toolRailSource.match(/\.tool\.icon-only \{([^}]*)\}/);
  expect(iconRule?.[1]).toContain("font-size: var(--font-size-icon)");
  // Rail tool buttons carry the modifier; a text button (the active tool's delete) does not.
  render(ToolRail, { context: setAppContextForTest({ role: "gm" }) });
  expect(screen.getByTestId("tool-select").classList.contains("icon-only")).toBe(true);
  expect(screen.getByTestId("fit-view").classList.contains("icon-only")).toBe(true);
});

/** A store holding a portal region over (0,0)-(100,100) and a token at its centre. */
function portalStore(): DocumentStore {
  const docs = sceneStore();
  docs.applyCommand({
    seq: 2, world_id: "w1", author: "a", ts: 0,
    ops: [
      {
        op: "create",
        doc: buildRegionDoc("w1", "s1", {
          shape: { kind: "rect", points: [0, 0, 100, 100] },
          behavior: "terrain", cost: 1, cost_by_tag: {}, enabled: true, ambient_override: null, occludes: null, anchor: null, elevation: null,
          triggers: [{ on: "enter", effect: { type: "portal_choice", prompt: null, options: [{ label: "A", target: { scene: null, x: 0, y: 0, elevation: null, vfx: null }, reveal_scene: false }] } }],
        }, "portal-region"),
      },
      {
        op: "create",
        doc: buildTokenDoc("w1", "s1", {
          x: 50, y: 50, w: 10, h: 10, rotation: 0,
          visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false,
        }, "tok1"),
      },
    ],
  });
  return docs;
}

test("Use portal appears for a selected token standing in a portal region and asks the server to re-offer", async () => {
  const sel = new TokenSelection();
  sel.set(["tok1"]);
  const opened: string[] = [];
  const { scene } = captureScene();
  render(ToolRail, {
    context: setAppContextForTest({
      role: "gm", scene, documents: portalStore(), tokenSelection: sel,
      portal: { onOffer: () => () => {}, choose: async () => {}, decline: async () => {}, open: async (t) => { opened.push(t); } },
    }),
  });
  await fireEvent.click(screen.getByTestId("use-portal"));
  expect(opened).toEqual(["tok1"]);
});

test("Use portal is absent when no selected token stands in a portal region", async () => {
  const sel = new TokenSelection();
  const { scene } = captureScene();
  render(ToolRail, { context: setAppContextForTest({ role: "gm", scene, documents: portalStore(), tokenSelection: sel }) });
  expect(screen.queryByTestId("use-portal")).toBeNull();
});

test("a refused Use portal surfaces the server's text as a notification", async () => {
  const sel = new TokenSelection();
  sel.set(["tok1"]);
  const notes: string[] = [];
  const { scene } = captureScene();
  render(ToolRail, {
    context: setAppContextForTest({
      role: "gm", scene, documents: portalStore(), tokenSelection: sel,
      notify: (m) => { notes.push(m); return { dismiss() {} }; },
      portal: { onOffer: () => () => {}, choose: async () => {}, decline: async () => {}, open: () => Promise.reject(new Error("portal rejected")) },
    }),
  });
  await fireEvent.click(screen.getByTestId("use-portal"));
  await new Promise((r) => setTimeout(r, 0));
  expect(notes).toEqual(["portal rejected"]);
});

test("the rail renders one button per SCENE_TOOL_CONTRACT contribution and clicking it activates the contributed tool", async () => {
  const { scene, tools } = captureScene();
  const contributions = new ContributionRegistry();
  const clicks: Array<{ x: number; y: number }> = [];
  contributions.contribute({
    id: "test:fx",
    contract: SCENE_TOOL_CONTRACT,
    component: null,
    sceneTool: { id: "fx", icon: "✨", labelKey: "test.fxTool", onSceneClick: (x, y) => clicks.push({ x, y }) },
  });
  contributions.contribute({
    id: "test:other",
    contract: SCENE_TOOL_CONTRACT,
    component: null,
    sceneTool: { id: "other", icon: "🎯", labelKey: "test.otherTool", onSceneClick: () => {} },
  });
  render(ToolRail, { context: setAppContextForTest({ role: "gm", scene, contributions }) });

  const fx = screen.getByTestId("scene-tool-fx");
  expect(screen.getByTestId("scene-tool-other")).toBeTruthy();
  await fireEvent.click(fx);
  expect(fx.getAttribute("aria-pressed")).toBe("true");
  // The installed tool claims the click and forwards the scene point to onSceneClick.
  const tool = tools.at(-1);
  expect(tool).not.toBeNull();
  expect(tool!.onPointerDown({ x: 11, y: 22 }, {} as PointerEvent)).toBe(true);
  expect(clicks).toEqual([{ x: 11, y: 22 }]);
  // A built-in activation clears the contributed one (mutual exclusion).
  await fireEvent.click(screen.getByTestId("tool-ping"));
  expect(fx.getAttribute("aria-pressed")).toBe("false");
});

/** The rail's direct tool buttons (the active tool's controls and the emote palette sit elsewhere). */
function railButtons(container: HTMLElement): HTMLButtonElement[] {
  return [...container.querySelectorAll<HTMLButtonElement>(".tool-rail > button.tool")];
}

test("every rail tool button has an accessible name, a tooltip and an icon, and no text label", async () => {
  const { scene } = captureScene();
  const contributions = new ContributionRegistry();
  contributions.contribute({
    id: "test:fx",
    contract: SCENE_TOOL_CONTRACT,
    component: null,
    sceneTool: { id: "fx", icon: "no-such-icon", labelKey: "test.fxTool", onSceneClick: () => {} },
  });
  const { container } = render(ToolRail, {
    context: setAppContextForTest({ role: "gm", scene, documents: sceneStore(), contributions }),
  });
  // The share-ruler button appears only while the measure tool is active.
  await fireEvent.click(screen.getByTestId("tool-measure"));
  const buttons = railButtons(container);
  expect(buttons.length).toBeGreaterThanOrEqual(12);
  for (const button of buttons) {
    const id = button.dataset.testid;
    expect(button.getAttribute("aria-label"), id).toBeTruthy();
    expect(button.getAttribute("title"), id).toBeTruthy();
    const icon = button.querySelector(".icon svg");
    expect(icon, id).not.toBeNull();
    expect(button.querySelector(".icon")!.getAttribute("aria-hidden"), id).toBe("true");
    expect(button.textContent?.trim(), id).toBe("");
  }
  // The accessible name is the localized label, found through the role query a user would make.
  expect(screen.getByRole("button", { name: "tools.select" })).toBe(screen.getByTestId("tool-select"));
  expect(screen.getByRole("button", { name: "test.fxTool" })).toBe(screen.getByTestId("scene-tool-fx"));
});

test("the snap-mode button names the current mode and changes icon with it", async () => {
  const snapModePreference = new SnapModePreference();
  render(ToolRail, {
    context: setAppContextForTest({ role: "gm", documents: sceneStore(), snapModePreference, t: patternT("{label}: {value}") }),
  });
  const toggle = screen.getByTestId("snap-mode-toggle");
  expect(toggle.getAttribute("aria-label")).toBe("tools.snapMode: tools.snapModeCenter");
  expect(toggle.getAttribute("title")).toBe("tools.snapMode: tools.snapModeCenter");
  const centerIcon = toggle.querySelector(".icon")!.innerHTML;
  await fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-label")).toContain("tools.snapModeVertex");
  expect(toggle.querySelector(".icon")!.innerHTML).not.toBe(centerIcon);
});

/** Stubs `matchMedia` so the coarse-pointer query matches (a touch screen).
 * @example
 * ```ts
 * stubCoarsePointer();
 * ```
 */
function stubCoarsePointer(): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("pointer: coarse"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

/** Dispatches a touch pointer event on `node`.
 * @param node The element to fire on.
 * @param type The pointer event name.
 * @example
 * ```ts
 * touch(document.body, "pointerdown");
 * ```
 */
function touch(node: HTMLElement, type: string): void {
  const e = new Event(type, { bubbles: true }) as Event & { pointerType: string; clientX: number; clientY: number };
  e.pointerType = "touch";
  e.clientX = 0;
  e.clientY = 0;
  node.dispatchEvent(e);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  toolLabelsPreference.set("names");
});

test("on a coarse pointer the default setting prints each tool's short name under its icon", () => {
  stubCoarsePointer();
  const { scene } = captureScene();
  render(ToolRail, { context: setAppContextForTest({ role: "gm", scene }) });
  const select = screen.getByTestId("tool-select");
  expect(select.querySelector(".tool-name")?.textContent).toBe("tools.selectShort");
  expect(screen.getByTestId("tool-place").querySelector(".tool-name")?.textContent).toBe("tools.placeShort");
  expect(screen.getByTestId("tool-wall").querySelector(".tool-name")?.textContent).toBe("tools.wall");
  expect(screen.getByTestId("tool-template").querySelector(".tool-name")?.textContent).toBe("tools.templateShort");
  expect(screen.getByTestId("tool-measure").querySelector(".tool-name")?.textContent).toBe("tools.measureShort");
});

/**
 * A translate stub that fills the label-and-value pattern with the given template and echoes every other key.
 * @param pattern - The template, with `{label}` and `{value}` placeholders.
 * @returns The stub, usable as the context's `t`.
 * @example
 * const t = patternT("{label}: {value}");
 */
function patternT(pattern: string): (key: string, params?: Record<string, string | number>) => string {
  return (key, params) => (key === "ui.labelWithValue" ? pattern.replace("{label}", String(params?.label)).replace("{value}", String(params?.value)) : key);
}

test("the short-name and full-label accessible name follows the locale's label-and-value pattern", () => {
  stubCoarsePointer();
  const { scene } = captureScene();
  render(ToolRail, { context: setAppContextForTest({ role: "gm", scene, t: patternT("{value} / {label}") }) });
  expect(screen.getByTestId("tool-template").getAttribute("aria-label")).toBe("tools.template / tools.templateShort");
});

test("while a tool shows its short name, its accessible name starts with that visible text and keeps the full label", () => {
  stubCoarsePointer();
  const { scene } = captureScene();
  render(ToolRail, { context: setAppContextForTest({ role: "gm", scene, t: patternT("{label}: {value}") }) });
  expect(screen.getByTestId("tool-template").getAttribute("aria-label")).toBe("tools.templateShort: tools.template");
  expect(screen.getByTestId("tool-measure").getAttribute("aria-label")).toBe("tools.measureShort: tools.measure");
  // A tool whose short name equals its label keeps the bare label.
  expect(screen.getByTestId("tool-wall").getAttribute("aria-label")).toBe("tools.wall");
  expect(screen.getByTestId("tool-template").getAttribute("title")).toBe("tools.template");
});

test("with no visible names a tool is named by its full label alone", () => {
  const { scene } = captureScene();
  render(ToolRail, { context: setAppContextForTest({ role: "gm", scene }) });
  expect(screen.getByTestId("tool-template").getAttribute("aria-label")).toBe("tools.template");
});

test("on a fine pointer no tool shows a name", () => {
  const { scene } = captureScene();
  render(ToolRail, { context: setAppContextForTest({ role: "gm", scene }) });
  expect(document.querySelector(".tool-name")).toBeNull();
});

test("the hold setting hides the names and a 500 ms touch hold shows one", () => {
  stubCoarsePointer();
  toolLabelsPreference.set("hold");
  vi.useFakeTimers();
  const { scene } = captureScene();
  render(ToolRail, { context: setAppContextForTest({ role: "gm", scene }) });
  expect(document.querySelector(".tool-name")).toBeNull();
  const select = screen.getByTestId("tool-select");
  touch(select, "pointerdown");
  vi.advanceTimersByTime(499);
  expect(document.body.querySelector("[data-long-press-label]")).toBeNull();
  vi.advanceTimersByTime(1);
  expect(document.body.querySelector("[data-long-press-label]")?.textContent).toBe("tools.select");
});

test("the names setting does not arm the hold label", () => {
  stubCoarsePointer();
  vi.useFakeTimers();
  const { scene } = captureScene();
  render(ToolRail, { context: setAppContextForTest({ role: "gm", scene }) });
  touch(screen.getByTestId("tool-select"), "pointerdown");
  vi.advanceTimersByTime(1000);
  expect(document.body.querySelector("[data-long-press-label]")).toBeNull();
});

test("another module turns on a tool through ctx.scene.requestTool, and the options panel opens", async () => {
  const { scene } = captureScene();
  const panels = new PanelsBridge(silentLogger);
  const open = vi.spyOn(panels, "open");
  const { unmount } = render(ToolRail, { context: setAppContextForTest({ role: "gm", scene, panels }) });
  expect(scene.requestTool("wall")).toBe(true);
  await Promise.resolve();
  expect(screen.getByTestId("tool-wall").getAttribute("aria-pressed")).toBe("true");
  expect(open).toHaveBeenCalledWith("scene-tools:options");
  unmount();
  expect(scene.requestTool("wall")).toBe(false);
});

test("the Levels tool: a GM's request activates it and opens the options panel; a player's rail has no Levels button", async () => {
  const { scene } = captureScene();
  const panels = new PanelsBridge(silentLogger);
  const open = vi.spyOn(panels, "open");
  const gm = render(ToolRail, { context: setAppContextForTest({ role: "gm", scene, panels }) });
  expect(scene.requestTool("levels")).toBe(true);
  await Promise.resolve();
  expect(screen.getByTestId("tool-levels").getAttribute("aria-pressed")).toBe("true");
  expect(open).toHaveBeenCalledWith("scene-tools:options");
  gm.unmount();

  const player = captureScene();
  render(ToolRail, { context: setAppContextForTest({ role: "player", scene: player.scene }) });
  expect(screen.queryByTestId("tool-levels")).toBeNull();
});

test("a player's request for a GM-only tool is refused and opens no panel", async () => {
  const { scene } = captureScene();
  const panels = new PanelsBridge(silentLogger);
  const open = vi.spyOn(panels, "open");
  render(ToolRail, { context: setAppContextForTest({ role: "player", scene, panels }) });
  expect(scene.requestTool("wall")).toBe(false);
  expect(open).not.toHaveBeenCalled();
});

test("the rail is one Tab stop and ArrowDown moves focus to the next tool", async () => {
  const { scene } = captureScene();
  render(ToolRail, { context: setAppContextForTest({ role: "gm", scene }) });
  const buttons = [...screen.getByRole("toolbar").querySelectorAll<HTMLElement>(":scope > button")];
  expect(buttons.filter((b) => b.getAttribute("tabindex") === "0")).toHaveLength(1);
  buttons[0]!.focus();
  await fireEvent.keyDown(buttons[0]!, { key: "ArrowDown" });
  expect(document.activeElement).toBe(buttons[1]);
  expect(buttons.filter((b) => b.getAttribute("tabindex") === "0")).toEqual([buttons[1]]);
});

test("a keyboard user reaches the unavailable Center on my tokens button with the arrow keys and gets its reason on activation", async () => {
  const { scene } = captureScene();
  render(ToolRail, { context: setAppContextForTest({ role: "player", selfId: "u-other", scene, documents: ownedTokenStore(), viewedSceneId: "S1" }) });
  const buttons = [...screen.getByRole("toolbar").querySelectorAll<HTMLElement>(":scope > button")];
  const pan = screen.getByTestId("pan-to-owned");
  expect(pan.getAttribute("aria-disabled")).toBe("true");
  const before = buttons[buttons.indexOf(pan) - 1]!;
  before.focus();
  await fireEvent.keyDown(before, { key: "ArrowDown" });
  expect(document.activeElement).toBe(pan);
  // A native button turns Enter and Space into a click, which jsdom does not do; the click stands in
  // for both keys, and the disabledReason action turns it into the reason bubble.
  await fireEvent.click(pan);
  expect(screen.getByRole("status").textContent).toBe("tools.panToOwnedTokensNone");
});
