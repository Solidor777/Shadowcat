import { render, screen, fireEvent } from "@testing-library/svelte";
import { test, expect, vi } from "vitest";
import { setAppContextForTest, pickOption, selectedLabel } from "@shadowcat/ui-kit/test";
import { DocumentStore, buildTokenDoc, buildLightDoc, buildSceneEntityDoc, buildRegionDoc, ContributionRegistry, type WireOperation } from "@shadowcat/core";
import ToolRail from "./ToolRail.svelte";
import { captureScene, sceneStore } from "./__fixtures__/railStores";
import { sceneTools } from "./index";
import InspectorPanel from "./InspectorPanel.svelte";
import { DialogHost } from "@shadowcat/ui-kit";
import selectionInspectorSource from "./SelectionInspector.svelte?raw";

/** An app context whose registry carries the module's own contributions, so the inspector finds
 * the scene-entity sections the module provides. */
function inspectorContext(over: Parameters<typeof setAppContextForTest>[0] = {}): ReturnType<typeof setAppContextForTest> {
  const contributions = new ContributionRegistry();
  sceneTools.register({ contributions, hooks: { on: () => () => {} }, keybindings: { register: () => ({ dispose() {}, conflictsWith: null }) } } as never);
  return setAppContextForTest({ ...over, contributions });
}

/** Mounts the rail, which owns the tool controller, and the inspector that renders its selection. */
function renderWithRail(Panel: typeof InspectorPanel, options: { context: ReturnType<typeof setAppContextForTest> }) {
  render(ToolRail, options);
  return render(Panel, options);
}

/** Types into a field and leaves it.
 * @param field The input.
 * @param value The text typed.
 * @example
 * ```
 * await fireEvent.change(input, { target: { value: "5" } });
 * ```
 */
async function typeAndLeave(field: Element, value: string): Promise<void> {
  await fireEvent.input(field, { target: { value } });
  await fireEvent.blur(field);
}

// --- Light/wall editors (the shared editing selection) ---

/** A store with one scene, one light at (200,200), one wall along y=700, one rect region at
 * (1000,1000)-(1100,1100), one rect drawing at (1300,1300)-(1400,1400), and one circle template
 * at (1600,1600) r=50 — every shape spatially disjoint so the select tool's light→wall→region→
 * drawing→template pick precedence never has to arbitrate between fixtures. */
function editorStore(): DocumentStore {
  const docs = sceneStore({ wallsVisible: true });
  docs.applyCommand({
    seq: 2, world_id: "w1", author: "a", ts: 0,
    ops: [
      {
        op: "create",
        doc: buildLightDoc("w1", "s1", {
          x: 200, y: 200,
          elevation: null,
          emission: { color: "#ffcc66", intensity: 0.8, brightRadius: 2, dimRadius: 6, falloff: null, enabled: true, rotation: 0, followTokenRotation: false },
        }, "light-1"),
      },
      {
        op: "create",
        doc: buildSceneEntityDoc("w1", "s1", "wall", {
          seg: { x1: 0, y1: 700, x2: 400, y2: 700 }, blocksSight: true, blocksMove: true, blocksLight: true,
        }),
      },
      {
        op: "create",
        doc: buildRegionDoc("w1", "s1", {
          shape: { kind: "rect", points: [1000, 1000, 1100, 1100] },
          behavior: "terrain", cost: 1, cost_by_tag: {}, enabled: true, triggers: [], elevation: null, ambient_override: null, occludes: null, anchor: null,
        }, "region-1"),
      },
      {
        op: "create",
        doc: buildSceneEntityDoc("w1", "s1", "drawing", {
          shape: { kind: "rect", points: [1300, 1300, 1400, 1400] },
          stroke: null, fill: null, elevation: null,
        }, "drawing-1"),
      },
      {
        op: "create",
        doc: buildSceneEntityDoc("w1", "s1", "template", {
          shape: { kind: "circle", x: 1600, y: 1600, size: 50, direction: 0 },
          color: "#3388ff", elevation: null,
        }, "template-1"),
      },
    ],
  });
  return docs;
}

test("clicking a light with the light tool opens the editor; edits dispatch whole-payload writes with the raw stored emission as old", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  renderWithRail(InspectorPanel, {
    context: inspectorContext({ role: "gm", scene, documents: editorStore(), dispatchIntent: (ops) => dispatched.push(ops) }),
  });
  await fireEvent.click(screen.getByTestId("tool-light"));
  const tool = tools.at(-1)!;
  tool.onPointerDown({ x: 200, y: 200 }, {} as PointerEvent);
  tool.onPointerUp({ x: 200, y: 200 }, {} as PointerEvent);
  expect(await screen.findByTestId("light-editor")).toBeTruthy();

  const stored = { color: "#ffcc66", intensity: 0.8, brightRadius: 2, dimRadius: 6, falloff: null, enabled: true, rotation: 0, followTokenRotation: false };

  // Intensity edit: one `/engine/emission` write carrying the whole payload.
  await typeAndLeave(screen.getByTestId("emission-intensity"), "0.5");
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: "light-1",
    changes: [{ path: "/engine/emission", old: stored, new: { ...stored, intensity: 0.5 } }],
  });

  // Enabled toggle off (suppress, not delete).
  await fireEvent.click(screen.getByTestId("emission-enabled"));
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: "light-1",
    changes: [{ path: "/engine/emission", old: stored, new: { ...stored, enabled: false } }],
  });

  // Falloff select writes the wrapper object inside the whole payload; the raw stored
  // `falloff` was absent → null in both pre-image and payload.
  await pickOption(screen.getByTestId("emission-falloff"), "tools.falloffQuadratic");
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: "light-1",
    changes: [{ path: "/engine/emission", old: stored, new: { ...stored, falloff: { curve: "quadratic" } } }],
  });
});

test("a radius typed for one light is saved to it when another is selected", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  const emission = (dimRadius: number) => ({ color: "#ffcc66", intensity: 0.8, brightRadius: 2, dimRadius, falloff: null, enabled: true, rotation: 0, followTokenRotation: false });
  const documents = editorStore();
  documents.applyCommand({
    seq: 3, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create", doc: buildLightDoc("w1", "s1", { x: 500, y: 200, elevation: null, emission: emission(9) }, "light-2") }],
  });
  renderWithRail(InspectorPanel, {
    context: inspectorContext({ role: "gm", scene, documents, dispatchIntent: (ops) => dispatched.push(ops) }),
  });
  await fireEvent.click(screen.getByTestId("tool-light"));
  const tool = tools.at(-1)!;
  tool.onPointerDown({ x: 200, y: 200 }, {} as PointerEvent);
  tool.onPointerUp({ x: 200, y: 200 }, {} as PointerEvent);
  await fireEvent.input(await screen.findByTestId("emission-dim"), { target: { value: "5" } });
  tool.onPointerDown({ x: 500, y: 200 }, {} as PointerEvent);
  tool.onPointerUp({ x: 500, y: 200 }, {} as PointerEvent);
  await vi.waitFor(() => expect((screen.getByTestId("emission-dim") as HTMLInputElement).value).toBe("9"));
  expect(dispatched).toEqual([
    [{ op: "update", doc_id: "light-1", changes: [{ path: "/engine/emission", old: emission(6), new: emission(5) }] }],
  ]);
});

test("the light editor's delete dispatches the full pre-image and closes the editor", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  renderWithRail(InspectorPanel, {
    context: inspectorContext({ role: "gm", scene, documents: editorStore(), dispatchIntent: (ops) => dispatched.push(ops) }),
  });
  await fireEvent.click(screen.getByTestId("tool-light"));
  tools.at(-1)!.onPointerDown({ x: 200, y: 200 }, {} as PointerEvent);
  tools.at(-1)!.onPointerUp({ x: 200, y: 200 }, {} as PointerEvent);
  await screen.findByTestId("light-editor");
  render(DialogHost);
  await fireEvent.click(screen.getByTestId("light-delete"));
  await fireEvent.click(await screen.findByTestId("confirm-dialog-confirm"));
  await vi.waitFor(() => expect(dispatched).not.toHaveLength(0));
  const op = dispatched.at(-1)![0];
  expect(op.op).toBe("delete");
  if (op.op === "delete") expect(op.doc.id).toBe("light-1");
  expect(screen.queryByTestId("light-editor")).toBeNull();
});

test("selecting a wall with the select tool opens the flag editor; a flag toggle dispatches raw-old", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  const docs = editorStore();
  renderWithRail(InspectorPanel, {
    context: inspectorContext({ role: "gm", scene, documents: docs, dispatchIntent: (ops) => dispatched.push(ops) }),
  });
  tools.at(-1)!.onPointerDown({ x: 200, y: 700 }, { shiftKey: false } as PointerEvent);
  expect(await screen.findByTestId("wall-editor")).toBeTruthy();

  await fireEvent.click(screen.getByTestId("wall-blocks-light")); // uncheck blocksLight
  const wallId = docs.query("wall")[0].id;
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: wallId,
    changes: [{ path: "/engine/blocksLight", old: true, new: false }],
  });
});

test("the wall editor's blocksSound checkbox authors an explicit override with raw-old", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  const docs = editorStore();
  renderWithRail(InspectorPanel, {
    context: inspectorContext({ role: "gm", scene, documents: docs, dispatchIntent: (ops) => dispatched.push(ops) }),
  });
  tools.at(-1)!.onPointerDown({ x: 200, y: 700 }, { shiftKey: false } as PointerEvent);
  expect(await screen.findByTestId("wall-editor")).toBeTruthy();
  const wallId = docs.query("wall")[0].id;

  // The fixture wall blocks sight and authors no `blocksSound`: it inherits blocksSight, so the
  // box reads checked, and unchecking it writes an explicit `false` with a null OCC pre-image.
  const box = screen.getByTestId("wall-blocks-sound") as HTMLInputElement;
  expect(box.checked).toBe(true);
  await fireEvent.click(box);
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: wallId,
    changes: [{ path: "/engine/blocksSound", old: null, new: false }],
  });
});

test("the wall editor's door select dispatches /engine/door with the raw stored value as old", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  const docs = editorStore();
  renderWithRail(InspectorPanel, {
    context: inspectorContext({ role: "gm", scene, documents: docs, dispatchIntent: (ops) => dispatched.push(ops) }),
  });
  tools.at(-1)!.onPointerDown({ x: 200, y: 700 }, { shiftKey: false } as PointerEvent);
  expect(await screen.findByTestId("wall-editor")).toBeTruthy();

  // The fixture wall carries no door: the select reads "none".
  const wallId = docs.query("wall")[0].id;
  const select = screen.getByTestId("wall-door");
  expect(selectedLabel(select)).toBe("—");

  // Authoring a closed door: old is the raw ABSENT value (null), per the OCC convention.
  await pickOption(select, "tools.doorState.closed");
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: wallId,
    changes: [{ path: "/engine/door", old: null, new: "closed" }],
  });

  // Selecting "none" removes the door (writes null with the raw stored value as old).
  docs.applyCommand({
    seq: 2, world_id: "w1", author: "a", ts: 1,
    ops: [{
      op: "update", doc_id: wallId,
      changes: [{ path: "/engine/door", old: null, new: "closed" }],
    }],
  });
  // Let the store commit's re-render flush BEFORE the next change event, so the controlled
  // select value ("closed" now) settles before the event's own value assignment — otherwise
  // the flush lands between assignment and dispatch and the handler reads the stale value.
  await new Promise((r) => setTimeout(r, 0));
  await pickOption(screen.getByTestId("wall-door"), "—");
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: wallId,
    changes: [{ path: "/engine/door", old: "closed", new: null }],
  });
});

test("the wall editor's one-way and limited controls dispatch /engine/direction and /engine/sightTier with raw-old", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  const docs = editorStore();
  renderWithRail(InspectorPanel, {
    context: inspectorContext({ role: "gm", scene, documents: docs, dispatchIntent: (ops) => dispatched.push(ops) }),
  });
  tools.at(-1)!.onPointerDown({ x: 200, y: 700 }, { shiftKey: false } as PointerEvent);
  expect(await screen.findByTestId("wall-editor")).toBeTruthy();
  const wallId = docs.query("wall")[0].id;

  // The fixture wall carries no `direction`: the checkbox reads unchecked, and enabling it
  // writes `{ blockingSide: 1 }` with the raw ABSENT value (null) as old, per the OCC
  // convention.
  const oneWay = screen.getByTestId("wall-one-way") as HTMLInputElement;
  expect(oneWay.checked).toBe(false);
  expect(screen.queryByTestId("wall-flip-side")).toBeNull();
  await fireEvent.click(oneWay);
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: wallId,
    changes: [{ path: "/engine/direction", old: null, new: { blockingSide: 1 } }],
  });

  // With a direction stored, the flip button negates the sign, carrying the raw stored
  // object as old. Flush the store commit's re-render first (the same settle discipline the
  // door-select case above needs).
  docs.applyCommand({
    seq: 3, world_id: "w1", author: "a", ts: 1,
    ops: [{
      op: "update", doc_id: wallId,
      changes: [{ path: "/engine/direction", old: null, new: { blockingSide: 1 } }],
    }],
  });
  await new Promise((r) => setTimeout(r, 0));
  await fireEvent.click(screen.getByTestId("wall-flip-side"));
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: wallId,
    changes: [{ path: "/engine/direction", old: { blockingSide: 1 }, new: { blockingSide: -1 } }],
  });

  // The limited-sight checkbox writes the tier's wire spelling, raw-null as old.
  await fireEvent.click(screen.getByTestId("wall-limited"));
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: wallId,
    changes: [{ path: "/engine/sightTier", old: null, new: "limited" }],
  });
});

test("the wall editor's proximity controls write the whole /engine/proximity tier with raw-old", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  const notified: Array<{ message: string; level?: string }> = [];
  const docs = editorStore();
  renderWithRail(InspectorPanel, {
    context: inspectorContext({
      role: "gm", scene, documents: docs, dispatchIntent: (ops) => dispatched.push(ops),
      notify: (message, level) => { notified.push({ message, level }); return { dismiss() {} }; },
    }),
  });
  tools.at(-1)!.onPointerDown({ x: 200, y: 700 }, { shiftKey: false } as PointerEvent);
  expect(await screen.findByTestId("wall-editor")).toBeTruthy();
  const wallId = docs.query("wall")[0].id;
  const path = "/engine/proximity";
  let seq = 10;
  /** Applies an update to the store and lets the editor re-render before the next event. */
  const store = async (old: unknown, value: unknown): Promise<void> => {
    docs.applyCommand({
      seq: seq++, world_id: "w1", author: "a", ts: 1,
      ops: [{ op: "update", doc_id: wallId, changes: [{ path, old, new: value }] }],
    });
    await new Promise((r) => setTimeout(r, 0));
  };
  const tier = { within: 1, senses: ["sight"], soundGain: null };

  // No tier: the toggle is off and the tier controls are absent. Enabling writes the default
  // tier with a null pre-image.
  expect((screen.getByTestId("wall-proximity") as HTMLInputElement).checked).toBe(false);
  expect(screen.queryByTestId("wall-proximity-within")).toBeNull();
  await fireEvent.click(screen.getByTestId("wall-proximity"));
  expect(dispatched.at(-1)![0]).toEqual({ op: "update", doc_id: wallId, changes: [{ path, old: null, new: tier }] });
  await store(null, tier);

  // The only checked sense cannot be unchecked; the gain slider needs the sound sense.
  expect((screen.getByTestId("wall-proximity-sight") as HTMLInputElement).disabled).toBe(true);
  expect(screen.queryByTestId("wall-proximity-gain")).toBeNull();

  // The distance writes the whole tier; invalid input writes nothing.
  const count = dispatched.length;
  const within = screen.getByTestId("wall-proximity-within") as HTMLInputElement;
  for (const bad of ["", "0", "-2", "1001"]) {
    await typeAndLeave(within, bad);
    // A refused distance is not left as stale text: the input shows the stored value again.
    expect(within.value).toBe("1");
  }
  expect(dispatched.length).toBe(count);
  expect(notified.filter((n) => n.message === "tools.wallProximityOutOfRange")).toHaveLength(4);
  await typeAndLeave(within, "3");
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: wallId, changes: [{ path, old: tier, new: { ...tier, within: 3 } }],
  });

  // Adding sound reveals the gain slider; the gain writes into the same tier.
  await fireEvent.click(screen.getByTestId("wall-proximity-sound"));
  const withSound = { ...tier, senses: ["sight", "sound"] };
  expect(dispatched.at(-1)![0]).toEqual({ op: "update", doc_id: wallId, changes: [{ path, old: tier, new: withSound }] });
  await store(tier, withSound);
  expect(screen.getByTestId("wall-proximity-gain-value").textContent, "an unset volume reads as full").toBe("100%");
  await fireEvent.change(screen.getByTestId("wall-proximity-gain"), { target: { value: "0.4" } });
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: wallId, changes: [{ path, old: withSound, new: { ...withSound, soundGain: 0.4 } }],
  });
  await store(withSound, { ...withSound, soundGain: 0.4 });
  expect(screen.getByTestId("wall-proximity-gain-value").textContent).toBe("40%");

  // Removing sound clears the gain in the same write (the server rejects a gain without sound).
  await fireEvent.click(screen.getByTestId("wall-proximity-sound"));
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: wallId,
    changes: [{ path, old: { ...withSound, soundGain: 0.4 }, new: tier }],
  });
  await store({ ...withSound, soundGain: 0.4 }, tier);

  // The toggle off removes the tier, carrying the stored tier as old.
  await fireEvent.click(screen.getByTestId("wall-proximity"));
  expect(dispatched.at(-1)![0]).toEqual({ op: "update", doc_id: wallId, changes: [{ path, old: tier, new: null }] });
});

test("Escape clears the open editor", async () => {
  const { scene, tools } = captureScene();
  renderWithRail(InspectorPanel, { context: inspectorContext({ role: "gm", scene, documents: editorStore(), dispatchIntent: () => {} }) });
  await fireEvent.click(screen.getByTestId("tool-light"));
  tools.at(-1)!.onPointerDown({ x: 200, y: 200 }, {} as PointerEvent);
  tools.at(-1)!.onPointerUp({ x: 200, y: 200 }, {} as PointerEvent);
  await screen.findByTestId("light-editor");
  await fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByTestId("light-editor")).toBeNull();
});

test("the light editor's elevation input writes /engine/elevation, normalizing ground to null", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  const docs = editorStore();
  renderWithRail(InspectorPanel, {
    context: inspectorContext({ role: "gm", scene, documents: docs, dispatchIntent: (ops) => dispatched.push(ops) }),
  });
  await fireEvent.click(screen.getByTestId("tool-light"));
  tools.at(-1)!.onPointerDown({ x: 200, y: 200 }, {} as PointerEvent);
  tools.at(-1)!.onPointerUp({ x: 200, y: 200 }, {} as PointerEvent);
  await screen.findByTestId("light-editor");

  const input = screen.getByTestId("light-elevation") as HTMLInputElement;
  expect(input.value).toBe("0"); // absent stored value displays as ground
  await typeAndLeave(input, "10");
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: "light-1",
    changes: [{ path: "/engine/elevation", old: null, new: 10 }],
  });
});

test("a text .tool button does not get the icon-only class", () => {
  const textButtons = [...selectionInspectorSource.matchAll(/<button[^>]*class="tool( btn-danger)?"[^>]*>\{t\(/g)];
  expect(textButtons.length).toBeGreaterThan(0);
  for (const m of textButtons) expect(m[0]).not.toContain("icon-only");
});

test("the wall editor's band inputs write the whole /engine/elevation object, preserving the other end; both empty writes null", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  const docs = editorStore();
  renderWithRail(InspectorPanel, {
    context: inspectorContext({
      role: "gm", scene, documents: docs,
      dispatchIntent: (ops) => {
        dispatched.push(ops);
        // Apply the intent back so the next edit's `old` re-derives from confirmed state.
        docs.applyCommand({ seq: docs.appliedSeq + 1, world_id: "w1", author: "a", ts: 0, ops });
      },
    }),
  });
  tools.at(-1)!.onPointerDown({ x: 200, y: 700 }, { shiftKey: false } as PointerEvent);
  await screen.findByTestId("wall-editor");
  const wallId = docs.query("wall")[0].id;

  // Setting a bottom end on an unbounded (absent) band creates the band object.
  await typeAndLeave(screen.getByTestId("wall-elevation-bottom"), "2");
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: wallId,
    changes: [{ path: "/engine/elevation", old: null, new: { bottom: 2, top: null } }],
  });

  // Setting the top end preserves the confirmed bottom.
  await typeAndLeave(screen.getByTestId("wall-elevation-top"), "10");
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: wallId,
    changes: [{ path: "/engine/elevation", old: { bottom: 2, top: null }, new: { bottom: 2, top: 10 } }],
  });

  // Clearing both ends writes null — the canonical "occludes every elevation".
  await typeAndLeave(screen.getByTestId("wall-elevation-bottom"), "");
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: wallId,
    changes: [{ path: "/engine/elevation", old: { bottom: 2, top: 10 }, new: { bottom: null, top: 10 } }],
  });
  await typeAndLeave(screen.getByTestId("wall-elevation-top"), "");
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: wallId,
    changes: [{ path: "/engine/elevation", old: { bottom: null, top: 10 }, new: null }],
  });
});

test("selecting a region with the select tool opens its elevation editor; the band inputs write /engine/elevation", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  renderWithRail(InspectorPanel, {
    context: inspectorContext({ role: "gm", scene, documents: editorStore(), dispatchIntent: (ops) => dispatched.push(ops) }),
  });
  tools.at(-1)!.onPointerDown({ x: 1050, y: 1050 }, { shiftKey: false } as PointerEvent);
  expect(await screen.findByTestId("region-editor")).toBeTruthy();

  await typeAndLeave(screen.getByTestId("region-elevation-bottom"), "2");
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: "region-1",
    changes: [{ path: "/engine/elevation", old: null, new: { bottom: 2, top: null } }],
  });
});

test("the region editor's sense checkboxes write /engine/occludes and clearing the last one writes null", async () => {
  // Fails if a checkbox writes the wrong flag, drops the other flags, uses a derived `old`, or
  // leaves an all-false block (which the server rejects) instead of null.
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  const documents = editorStore();
  let seq = 10;
  renderWithRail(InspectorPanel, {
    context: inspectorContext({
      role: "gm", scene, documents,
      dispatchIntent: (ops) => {
        dispatched.push(ops);
        documents.applyCommand({ seq: seq++, world_id: "w1", author: "a", ts: 0, ops });
      },
    }),
  });
  tools.at(-1)!.onPointerDown({ x: 1050, y: 1050 }, { shiftKey: false } as PointerEvent);
  await screen.findByTestId("region-editor");

  await fireEvent.click(screen.getByTestId("region-editor-occludes-sight"));
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: "region-1",
    changes: [{ path: "/engine/occludes", old: null, new: { sight: true, light: false, sound: false } }],
  });
  await fireEvent.click(screen.getByTestId("region-editor-occludes-sound"));
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: "region-1",
    changes: [{
      path: "/engine/occludes",
      old: { sight: true, light: false, sound: false },
      new: { sight: true, light: false, sound: true },
    }],
  });
  await fireEvent.click(screen.getByTestId("region-editor-occludes-sight"));
  await fireEvent.click(screen.getByTestId("region-editor-occludes-sound"));
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: "region-1",
    changes: [{ path: "/engine/occludes", old: { sight: false, light: false, sound: true }, new: null }],
  });
});

test("the region editor's delete dispatches the full pre-image and closes the editor", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  renderWithRail(InspectorPanel, {
    context: inspectorContext({ role: "gm", scene, documents: editorStore(), dispatchIntent: (ops) => dispatched.push(ops) }),
  });
  tools.at(-1)!.onPointerDown({ x: 1050, y: 1050 }, { shiftKey: false } as PointerEvent);
  await screen.findByTestId("region-editor");
  render(DialogHost);
  await fireEvent.click(screen.getByTestId("region-delete"));
  await fireEvent.click(await screen.findByTestId("confirm-dialog-confirm"));
  await vi.waitFor(() => expect(dispatched).not.toHaveLength(0));
  const op = dispatched.at(-1)![0];
  expect(op.op).toBe("delete");
  if (op.op === "delete") expect(op.doc.id).toBe("region-1");
  expect(screen.queryByTestId("region-editor")).toBeNull();
});

/** `editorStore()` plus a carrier token at (500,500) and an anchored region following it, whose
 * stored shape is a 300x300 box of offsets (so it is drawn, and picked, at (350,350)-(650,650)). */
function anchoredEditorStore(): DocumentStore {
  const docs = editorStore();
  docs.applyCommand({
    seq: 3, world_id: "w1", author: "a", ts: 0,
    ops: [
      { op: "create", doc: buildTokenDoc("w1", "s1", { x: 500, y: 500, w: 100, h: 100, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false }, "carrier-1") },
      {
        op: "create",
        doc: buildRegionDoc("w1", "s1", {
          shape: { kind: "rect", points: [-150, -150, 150, 150] },
          behavior: "terrain", cost: 1, cost_by_tag: {}, enabled: true, triggers: [], elevation: null, ambient_override: null, occludes: null,
          anchor: { token: "carrier-1", include_carrier: false, follow_rotation: false },
        }, "region-2"),
      },
    ],
  });
  return docs;
}

test("the region editor's Follows token picker attaches without moving the region: one update writes the anchor and the offset shape", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  renderWithRail(InspectorPanel, {
    context: inspectorContext({ role: "gm", scene, documents: anchoredEditorStore(), dispatchIntent: (ops) => dispatched.push(ops) }),
  });
  tools.at(-1)!.onPointerDown({ x: 1050, y: 1050 }, { shiftKey: false } as PointerEvent); // the static region
  await screen.findByTestId("region-editor");
  expect(screen.queryByTestId("region-follow-rotation")).toBeNull(); // flags only appear once attached
  await fireEvent.click(screen.getByTestId("region-follow-token"));
  // The first option is "none"; the only carrier token on the scene follows it.
  await fireEvent.click(screen.getAllByRole("option")[1]);
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: "region-1",
    changes: [
      { path: "/engine/anchor", old: null, new: { include_carrier: false, follow_rotation: false, token: "carrier-1" } },
      // (1000,1000)-(1100,1100) minus the carrier centre (500,500): the region stays put.
      { path: "/engine/shape", old: { kind: "rect", points: [1000, 1000, 1100, 1100] }, new: { kind: "rect", points: [500, 500, 600, 600] } },
    ],
  });
});

test("an anchored region is picked where it is drawn (at its carrier); its flags and Detach write back absolute coordinates", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  renderWithRail(InspectorPanel, {
    context: inspectorContext({ role: "gm", scene, documents: anchoredEditorStore(), dispatchIntent: (ops) => dispatched.push(ops) }),
  });
  // The stored offsets put the box at the scene origin; the pick lands only at the carrier.
  tools.at(-1)!.onPointerDown({ x: -10, y: -10 }, { shiftKey: false } as PointerEvent);
  expect(screen.queryByTestId("region-editor")).toBeNull();
  tools.at(-1)!.onPointerDown({ x: 400, y: 400 }, { shiftKey: false } as PointerEvent); // inside the region, outside the carrier token
  await screen.findByTestId("region-editor");

  await fireEvent.click(screen.getByTestId("region-follow-include-carrier"));
  const flag = dispatched.at(-1)![0];
  expect(flag.op === "update" && flag.changes[0]).toEqual({
    path: "/engine/anchor",
    old: { token: "carrier-1", include_carrier: false, follow_rotation: false },
    new: { include_carrier: true, follow_rotation: false, token: "carrier-1" },
  });

  await pickOption(screen.getByTestId("region-follow-token"), "tools.regionFollowNone");
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: "region-2",
    changes: [
      { path: "/engine/anchor", old: { token: "carrier-1", include_carrier: false, follow_rotation: false }, new: null },
      { path: "/engine/shape", old: { kind: "rect", points: [-150, -150, 150, 150] }, new: { kind: "rect", points: [350, 350, 650, 650] } },
    ],
  });
});

test("selecting a drawing with the select tool opens its elevation editor; the band inputs write /engine/elevation", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  renderWithRail(InspectorPanel, {
    context: inspectorContext({ role: "gm", scene, documents: editorStore(), dispatchIntent: (ops) => dispatched.push(ops) }),
  });
  tools.at(-1)!.onPointerDown({ x: 1350, y: 1350 }, { shiftKey: false } as PointerEvent);
  expect(await screen.findByTestId("drawing-editor")).toBeTruthy();

  await typeAndLeave(screen.getByTestId("drawing-elevation-bottom"), "3");
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: "drawing-1",
    changes: [{ path: "/engine/elevation", old: null, new: { bottom: 3, top: null } }],
  });
});

test("the drawing editor's delete dispatches the full pre-image and closes the editor", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  renderWithRail(InspectorPanel, {
    context: inspectorContext({ role: "gm", scene, documents: editorStore(), dispatchIntent: (ops) => dispatched.push(ops) }),
  });
  tools.at(-1)!.onPointerDown({ x: 1350, y: 1350 }, { shiftKey: false } as PointerEvent);
  await screen.findByTestId("drawing-editor");
  render(DialogHost);
  await fireEvent.click(screen.getByTestId("drawing-delete"));
  await fireEvent.click(await screen.findByTestId("confirm-dialog-confirm"));
  await vi.waitFor(() => expect(dispatched).not.toHaveLength(0));
  const op = dispatched.at(-1)![0];
  expect(op.op).toBe("delete");
  if (op.op === "delete") expect(op.doc.id).toBe("drawing-1");
  expect(screen.queryByTestId("drawing-editor")).toBeNull();
});

test("selecting a template with the select tool opens its elevation editor; the band inputs write /engine/elevation", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  renderWithRail(InspectorPanel, {
    context: inspectorContext({ role: "gm", scene, documents: editorStore(), dispatchIntent: (ops) => dispatched.push(ops) }),
  });
  tools.at(-1)!.onPointerDown({ x: 1600, y: 1600 }, { shiftKey: false } as PointerEvent);
  expect(await screen.findByTestId("template-editor")).toBeTruthy();

  await typeAndLeave(screen.getByTestId("template-elevation-bottom"), "4");
  expect(dispatched.at(-1)![0]).toEqual({
    op: "update", doc_id: "template-1",
    changes: [{ path: "/engine/elevation", old: null, new: { bottom: 4, top: null } }],
  });
});

test("the template editor's delete dispatches the full pre-image and closes the editor", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  renderWithRail(InspectorPanel, {
    context: inspectorContext({ role: "gm", scene, documents: editorStore(), dispatchIntent: (ops) => dispatched.push(ops) }),
  });
  tools.at(-1)!.onPointerDown({ x: 1600, y: 1600 }, { shiftKey: false } as PointerEvent);
  await screen.findByTestId("template-editor");
  render(DialogHost);
  await fireEvent.click(screen.getByTestId("template-delete"));
  await fireEvent.click(await screen.findByTestId("confirm-dialog-confirm"));
  await vi.waitFor(() => expect(dispatched).not.toHaveLength(0));
  const op = dispatched.at(-1)![0];
  expect(op.op).toBe("delete");
  if (op.op === "delete") expect(op.doc.id).toBe("template-1");
  expect(screen.queryByTestId("template-editor")).toBeNull();
});

/** `editorStore()` plus a zero-width line template at (2000,2000) facing +x, length 100. */
function editorStoreWithBareLine(): DocumentStore {
  const docs = editorStore();
  docs.applyCommand({
    seq: 3, world_id: "w1", author: "a", ts: 0,
    ops: [
      {
        op: "create",
        doc: buildSceneEntityDoc("w1", "s1", "template", {
          shape: { kind: "line", x: 2000, y: 2000, size: 100, direction: 0 },
          color: "#3388ff", elevation: null,
        }, "template-line"),
      },
    ],
  });
  return docs;
}

test("the template editor's make-region action dispatches one create-region + delete-template batch and opens the region editor", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  const documents = editorStore();
  renderWithRail(InspectorPanel, {
    context: inspectorContext({
      role: "gm", scene, documents,
      dispatchIntent: (ops) => {
        dispatched.push(ops);
        documents.applyCommand({ seq: 10, world_id: "w1", author: "a", ts: 0, ops });
      },
    }),
  });
  tools.at(-1)!.onPointerDown({ x: 1600, y: 1600 }, { shiftKey: false } as PointerEvent);
  await screen.findByTestId("template-editor");
  await fireEvent.click(screen.getByTestId("template-make-region"));

  expect(dispatched).toHaveLength(1);
  const [create, del] = dispatched[0];
  expect(dispatched[0]).toHaveLength(2);
  expect(create.op).toBe("create");
  expect(del.op).toBe("delete");
  if (create.op === "create") {
    expect(create.doc.doc_type).toBe("region");
    expect(create.doc.parent_id).toBe("s1");
    expect((create.doc.engine as { shape: unknown }).shape).toEqual({ kind: "circle", points: [1600, 1600, 50] });
  }
  if (del.op === "delete") expect(del.doc.id).toBe("template-1");
  expect(await screen.findByTestId("region-editor")).toBeTruthy();
  expect(screen.queryByTestId("template-editor")).toBeNull();
});

test("a zero-width line template shows a disabled make-region button with its reason", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  renderWithRail(InspectorPanel, {
    context: inspectorContext({ role: "gm", scene, documents: editorStoreWithBareLine(), dispatchIntent: (ops) => dispatched.push(ops) }),
  });
  tools.at(-1)!.onPointerDown({ x: 2050, y: 2000 }, { shiftKey: false } as PointerEvent);
  await screen.findByTestId("template-editor");
  const button = screen.getByTestId("template-make-region") as HTMLButtonElement;
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.hasAttribute("disabled")).toBe(false);
  expect(screen.getByTestId("template-make-region-reason").textContent).toBe("tools.templateMakeRegionZeroWidth");
  await fireEvent.click(button);
  expect(document.body.querySelector('[role="status"]')?.textContent).toBe("tools.templateMakeRegionZeroWidth");
  expect(dispatched).toHaveLength(0);
});

test("the make-region action is absent when the caller cannot create regions or cannot delete the template", async () => {
  for (const denied of [{ canCreate: () => false }, { canDelete: () => false }]) {
    const { scene, tools } = captureScene();
    const view = renderWithRail(InspectorPanel, {
      context: inspectorContext({ role: "gm", scene, documents: editorStore(), ...denied }),
    });
    tools.at(-1)!.onPointerDown({ x: 1600, y: 1600 }, { shiftKey: false } as PointerEvent);
    await screen.findByTestId("template-editor");
    expect(screen.queryByTestId("template-make-region")).toBeNull();
    view.unmount();
  }
});

/** Pointer positions that open each entity editor with the select tool, with the delete button's test id. */
const EDITOR_DELETES: { editor: string; remove: string; at: { x: number; y: number } }[] = [
  { editor: "wall-editor", remove: "wall-delete", at: { x: 200, y: 700 } },
  { editor: "region-editor", remove: "region-delete", at: { x: 1050, y: 1050 } },
  { editor: "drawing-editor", remove: "drawing-delete", at: { x: 1350, y: 1350 } },
  { editor: "template-editor", remove: "template-delete", at: { x: 1600, y: 1600 } },
];

test.each(EDITOR_DELETES)("tool rail's $remove button is the danger outline", async ({ editor, remove, at }) => {
  const { scene, tools } = captureScene();
  renderWithRail(InspectorPanel, { context: inspectorContext({ role: "gm", scene, documents: editorStore() }) });
  tools.at(-1)!.onPointerDown(at, { shiftKey: false } as PointerEvent);
  await screen.findByTestId(editor);
  expect(screen.getByTestId(remove).classList.contains("btn-danger")).toBe(true);
});

test("tool rail's light-delete button is the danger outline", async () => {
  const { scene, tools } = captureScene();
  renderWithRail(InspectorPanel, { context: inspectorContext({ role: "gm", scene, documents: editorStore() }) });
  await fireEvent.click(screen.getByTestId("tool-light"));
  tools.at(-1)!.onPointerDown({ x: 200, y: 200 }, {} as PointerEvent);
  tools.at(-1)!.onPointerUp({ x: 200, y: 200 }, {} as PointerEvent);
  await screen.findByTestId("light-editor");
  expect(screen.getByTestId("light-delete").classList.contains("btn-danger")).toBe(true);
});