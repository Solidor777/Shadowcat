import { render, screen, fireEvent, waitFor } from "@testing-library/svelte";
import { test, expect, vi, afterEach } from "vitest";
import { setAppContextForTest, pickOption, selectedLabel } from "@shadowcat/ui-kit/test";
import { DocumentStore, buildSceneDoc, type WireOperation } from "@shadowcat/core";
import * as api from "@shadowcat/core";
import ToolRail from "./ToolRail.svelte";
import { captureScene, sceneStore } from "./__fixtures__/railStores";
import { SceneInteractionBridge } from "@shadowcat/ui-kit";
import { fakeSceneHost } from "@shadowcat/ui-kit/test";
import type { GridPreview } from "@shadowcat/render";
import toolOptionsSource from "./ToolOptions.svelte?raw";
import ToolOptionsPanel from "./ToolOptionsPanel.svelte";
import { HOLD_DELAY_MS, HOLD_INTERVAL_MS } from "./gridEdit";
import { loadGrayscale } from "./gridImage";
import { drawnGrid, noisePicture } from "./__fixtures__/gridPictures";

vi.mock("./gridImage", () => ({ loadGrayscale: vi.fn() }));

/** Mounts the rail, which owns the tool controller, and a panel that renders that controller's state. */
function renderWithRail(Panel: typeof ToolOptionsPanel, options: { context: ReturnType<typeof setAppContextForTest> }) {
  render(ToolRail, options);
  return render(Panel, options);
}

test("the draw and template tools activate and reveal their controls", async () => {
  const { scene, tools } = captureScene();
  renderWithRail(ToolOptionsPanel, { context: setAppContextForTest({ role: "gm", scene }) });
  await fireEvent.click(screen.getByTestId("tool-draw"));
  expect(tools.at(-1)).not.toBeNull();
  expect(screen.getByTestId("draw-mode")).toBeTruthy(); // draw controls shown
  await fireEvent.click(screen.getByTestId("tool-template"));
  expect(screen.getByTestId("template-mode")).toBeTruthy();
  expect(screen.queryByTestId("draw-mode")).toBeNull(); // switched away from draw
});

test("the template tool's angle/width inputs appear only for their respective shape modes", async () => {
  const { scene } = captureScene();
  renderWithRail(ToolOptionsPanel, { context: setAppContextForTest({ role: "gm", scene }) });
  await fireEvent.click(screen.getByTestId("tool-template"));

  // Default mode is "circle": neither input is shown.
  expect(screen.queryByTestId("template-angle")).toBeNull();
  expect(screen.queryByTestId("template-width")).toBeNull();

  await pickOption(screen.getByTestId("template-mode"), "cone");
  expect(screen.getByTestId("template-angle")).toBeTruthy();
  expect(screen.queryByTestId("template-width")).toBeNull();

  await pickOption(screen.getByTestId("template-mode"), "line");
  expect(screen.queryByTestId("template-angle")).toBeNull();
  expect(screen.getByTestId("template-width")).toBeTruthy();

  await pickOption(screen.getByTestId("template-mode"), "rect");
  expect(screen.queryByTestId("template-angle")).toBeNull();
  expect(screen.getByTestId("template-width")).toBeTruthy();
});

test("selecting the ambient_light region behavior reveals the mode/level inputs; switching away hides them", async () => {
  const { scene } = captureScene();
  renderWithRail(ToolOptionsPanel, { context: setAppContextForTest({ role: "gm", scene }) });
  await fireEvent.click(screen.getByTestId("tool-region"));
  expect(screen.queryByTestId("region-ambient-mode")).toBeNull();
  expect(screen.queryByTestId("region-ambient-level")).toBeNull();

  await pickOption(screen.getByTestId("region-behavior"), "ambient_light");
  expect(screen.getByTestId("region-ambient-mode")).toBeTruthy();
  expect(screen.getByTestId("region-ambient-level")).toBeTruthy();

  await pickOption(screen.getByTestId("region-behavior"), "terrain");
  expect(screen.queryByTestId("region-ambient-mode")).toBeNull();
  expect(screen.queryByTestId("region-ambient-level")).toBeNull();
});

test("the per-tag cost table is shown only for the terrain behavior", async () => {
  const { scene } = captureScene();
  renderWithRail(ToolOptionsPanel, { context: setAppContextForTest({ role: "gm", scene }) });
  await fireEvent.click(screen.getByTestId("tool-region"));
  // Default behavior is "terrain": the add button is present.
  expect(screen.getByTestId("region-cost-by-tag-add")).toBeTruthy();

  await pickOption(screen.getByTestId("region-behavior"), "impassable");
  expect(screen.queryByTestId("region-cost-by-tag-add")).toBeNull();

  await pickOption(screen.getByTestId("region-behavior"), "terrain");
  expect(screen.getByTestId("region-cost-by-tag-add")).toBeTruthy();
});

test("adding, editing and removing per-tag cost rows through the rail persists the surviving rows", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  renderWithRail(ToolOptionsPanel, {
    context: setAppContextForTest({
      role: "gm",
      scene,
      documents: sceneStore(),
      dispatchIntent: (ops) => dispatched.push(ops),
    }),
  });
  await fireEvent.click(screen.getByTestId("tool-region"));

  // Add two rows and fill each through its own inputs.
  await fireEvent.click(screen.getByTestId("region-cost-by-tag-add"));
  await fireEvent.click(screen.getByTestId("region-cost-by-tag-add"));
  await waitFor(() => expect(screen.getAllByTestId("region-cost-by-tag-row")).toHaveLength(2));
  const tagInputs = screen.getAllByTestId("region-cost-by-tag-tag") as HTMLInputElement[];
  const costInputs = screen.getAllByTestId("region-cost-by-tag-cost") as HTMLInputElement[];
  await fireEvent.input(tagInputs[0], { target: { value: "flying" } });
  await fireEvent.input(costInputs[0], { target: { value: "1" } });
  await fireEvent.input(tagInputs[1], { target: { value: "swimming" } });
  await fireEvent.input(costInputs[1], { target: { value: "3" } });
  expect((tagInputs[0] as HTMLInputElement).value).toBe("flying");
  expect((costInputs[1] as HTMLInputElement).value).toBe("3");

  // Remove the first row; only "swimming" survives.
  const removeButtons = screen.getAllByTestId("region-cost-by-tag-remove");
  await fireEvent.click(removeButtons[0]);
  await waitFor(() => expect(screen.getAllByTestId("region-cost-by-tag-row")).toHaveLength(1));
  expect((screen.getByTestId("region-cost-by-tag-tag") as HTMLInputElement).value).toBe("swimming");

  // Drag to persist: the created region's cost_by_tag carries only the surviving row.
  const tool = tools.at(-1)!;
  const ev = {} as PointerEvent;
  tool.onPointerDown({ x: 0, y: 0 }, ev);
  tool.onPointerUp({ x: 100, y: 100 }, ev);
  expect(dispatched).toHaveLength(1);
  const op = dispatched[0][0];
  expect(op.op).toBe("create");
  if (op.op === "create") {
    expect(op.doc.engine).toMatchObject({ cost_by_tag: { swimming: 3 } });
  }
});

test("with the levels tool active the levels editor shows the viewed scene's floors and writes them back", async () => {
  const { scene } = captureScene();
  const documents = new DocumentStore();
  documents.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create", doc: buildSceneDoc("w1", { levels: [{ id: "l1", name: "Ground", bottom: 0, top: 10, background: null }] }, "s1") }],
  });
  const dispatched: WireOperation[][] = [];
  renderWithRail(ToolOptionsPanel, {
    context: setAppContextForTest({ role: "gm", scene, documents, viewedSceneId: "s1", dispatchIntent: (ops) => dispatched.push(ops) }),
  });
  expect(screen.queryByTestId("levels-editor")).toBeNull();
  await fireEvent.click(screen.getByTestId("tool-levels"));
  expect(screen.getByTestId("levels-editor")).toBeTruthy();
  expect(screen.getAllByTestId("level-row")).toHaveLength(1);

  await fireEvent.click(screen.getByTestId("level-add"));
  const op = dispatched[0][0];
  if (op.op !== "update") throw new Error("expected an update op");
  expect(op.doc_id).toBe("s1");
  expect(op.changes[0].path).toBe("/engine/levels");
  expect(op.changes[0].new).toHaveLength(2);
});

test("a typed level name goes to its own scene when another scene is viewed before the field is left", async () => {
  const { scene } = captureScene();
  const level = (name: string) => ({ levels: [{ id: "l1", name, bottom: 0, top: 10, background: null }] });
  const documents = new DocumentStore();
  const create = (seq: number, id: string, name: string) =>
    documents.applyCommand({ seq, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: buildSceneDoc("w1", level(name), id) }] });
  create(1, "s1", "Ground");
  const dispatched: WireOperation[][] = [];
  const context = setAppContextForTest({ role: "gm", scene, documents, viewedSceneId: "s1", dispatchIntent: (ops) => dispatched.push(ops) });
  let viewed = "s1";
  Object.defineProperty([...context.values()][0] as object, "viewedSceneId", { get: () => viewed });
  renderWithRail(ToolOptionsPanel, { context });
  await fireEvent.click(screen.getByTestId("tool-levels"));
  await fireEvent.input(screen.getByTestId("level-name"), { target: { value: "Cellar" } });
  viewed = "s2";
  create(2, "s2", "Roof");
  await waitFor(() => expect((screen.getByTestId("level-name") as HTMLInputElement).value).toBe("Roof"));
  expect(dispatched).toEqual([
    [{ op: "update", doc_id: "s1", changes: [{ path: "/engine/levels", old: level("Ground").levels, new: level("Cellar").levels }] }],
  ]);
});

// --- Region trigger `Teleport` editor ---

/** Activates the region tool and adds one trigger row, ready for effect-type selection. */
async function openRegionTriggerRow(): Promise<void> {
  await fireEvent.click(screen.getByTestId("tool-region"));
  await fireEvent.click(screen.getByTestId("region-trigger-add"));
}

test("the trigger-event select offers every event the server fires, and the row binds the choice", async () => {
  const { scene } = captureScene();
  renderWithRail(ToolOptionsPanel, { context: setAppContextForTest({ role: "gm", scene }) });
  await openRegionTriggerRow();
  const select = screen.getByTestId("region-trigger-on");
  expect(select.getAttribute("aria-haspopup")).toBe("listbox");
  await fireEvent.click(select);
  expect(screen.getAllByRole("option").map((o) => o.textContent?.trim())).toEqual([
    "enter",
    "arrest",
    "exit",
    "turn_start",
    "turn_end",
    "round_start",
    "round_end",
  ]);

  await fireEvent.click(select);
  await pickOption(select, "turn_start");
  expect(selectedLabel(select)).toBe("turn_start");
});

test("the scrolling-text limit is visible text beside the input, not a tooltip", async () => {
  const { scene } = captureScene();
  renderWithRail(ToolOptionsPanel, { context: setAppContextForTest({ role: "gm", scene }) });
  await openRegionTriggerRow();
  await pickOption(screen.getByTestId("region-trigger-effect"), "scrolling_text");
  expect(screen.getByTestId("region-trigger-scrolling-text-hint").textContent).toContain("tools.triggerScrollingTextHint");
  expect(screen.getByTestId("region-trigger-scrolling-text").getAttribute("title")).toBeNull();
});

test("every button in the tool controls and the portal editors meets the touch-target floor", async () => {
  const controlsButton = toolOptionsSource.match(/\.controls button\s*\{([^}]*)\}/);
  expect(controlsButton?.[1]).toContain("min-height: var(--input-height-coarse)");
  expect(controlsButton?.[1]).toContain("min-width: var(--input-height-coarse)");
  const editors = await Promise.all([
    import("./RegionTriggerTeleportEditor.svelte?raw"),
    import("./PortalTargetFields.svelte?raw"),
  ]);
  for (const mod of editors) {
    const rule = (mod.default as string).match(/\n\s*button\s*\{([^}]*)\}/);
    expect(rule?.[1]).toContain("min-height: var(--input-height-coarse)");
    expect(rule?.[1]).toContain("min-width: var(--input-height-coarse)");
  }
});

test("selecting teleport seeds the default target (same scene, origin, no elevation/vfx override)", async () => {
  const { scene } = captureScene();
  renderWithRail(ToolOptionsPanel, { context: setAppContextForTest({ role: "gm", scene }) });
  await openRegionTriggerRow();
  await pickOption(screen.getByTestId("region-trigger-effect"), "teleport");

  expect((screen.getByTestId("region-trigger-teleport-x") as HTMLInputElement).value).toBe("0");
  expect((screen.getByTestId("region-trigger-teleport-y") as HTMLInputElement).value).toBe("0");
  expect((screen.getByTestId("region-trigger-teleport-elevation") as HTMLInputElement).value).toBe("");
});

/**
 * A translate stub that fills the label-and-value pattern as "label: value" and echoes every other key.
 * @param key - The i18n key.
 * @param params - The placeholder values.
 * @returns The translated text.
 * @example
 * const text = labelValueT("ui.labelWithValue", { label: "VFX", value: "a" });
 */
function labelValueT(key: string, params?: Record<string, string | number>): string {
  return key === "ui.labelWithValue" ? `${params?.label}: ${params?.value}` : key;
}

test("editing scene/x/y/elevation/vfx updates the trigger row's target", async () => {
  const { scene } = captureScene();
  const vaultDoc = buildSceneDoc("w1", {}, "scene-2");
  renderWithRail(ToolOptionsPanel, {
    context: setAppContextForTest({
      role: "gm",
      scene,
      searchDocuments: (_q, _opts, onUpdate) => {
        onUpdate([{ document: vaultDoc, score: 0, snippet: "" }]);
        return Promise.resolve({ unsubscribe: () => {} });
      },
      pickAsset: (async () => "vfx-asset-1") as never,
      t: labelValueT,
    }),
  });
  await openRegionTriggerRow();
  await pickOption(screen.getByTestId("region-trigger-effect"), "teleport");

  await fireEvent.input(screen.getByTestId("region-trigger-teleport-scene"), { target: { value: "vault" } });
  await fireEvent.click(screen.getByTestId("region-trigger-teleport-scene-hit"));
  await fireEvent.change(screen.getByTestId("region-trigger-teleport-x"), { target: { value: "50" } });
  await fireEvent.change(screen.getByTestId("region-trigger-teleport-y"), { target: { value: "75" } });
  await fireEvent.change(screen.getByTestId("region-trigger-teleport-elevation"), { target: { value: "12" } });
  await fireEvent.click(screen.getByTestId("region-trigger-teleport-vfx"));

  expect((screen.getByTestId("region-trigger-teleport-x") as HTMLInputElement).value).toBe("50");
  expect((screen.getByTestId("region-trigger-teleport-y") as HTMLInputElement).value).toBe("75");
  expect((screen.getByTestId("region-trigger-teleport-elevation") as HTMLInputElement).value).toBe("12");
  expect(screen.getByTestId("region-trigger-teleport-vfx").textContent).toContain("vfx-asset-1");
});

test("the teleport VFX clear button resets target.vfx to null and disappears until a VFX is picked again", async () => {
  const { scene } = captureScene();
  renderWithRail(ToolOptionsPanel, {
    context: setAppContextForTest({
      role: "gm", scene,
      pickAsset: (async () => "vfx-asset-1") as never,
      t: labelValueT,
    }),
  });
  await openRegionTriggerRow();
  await pickOption(screen.getByTestId("region-trigger-effect"), "teleport");

  // No clear button until a VFX is picked.
  expect(screen.queryByTestId("region-trigger-teleport-vfx-clear")).toBeNull();

  await fireEvent.click(screen.getByTestId("region-trigger-teleport-vfx"));
  expect(screen.getByTestId("region-trigger-teleport-vfx").textContent).toContain("vfx-asset-1");
  const clearBtn = screen.getByTestId("region-trigger-teleport-vfx-clear");

  await fireEvent.click(clearBtn);
  expect(screen.getByTestId("region-trigger-teleport-vfx").textContent).not.toContain("vfx-asset-1");
  expect(screen.queryByTestId("region-trigger-teleport-vfx-clear")).toBeNull();
});

test("a persisted region document's triggers includes the authored Teleport effect verbatim", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  renderWithRail(ToolOptionsPanel, {
    context: setAppContextForTest({
      role: "gm", scene, documents: sceneStore(),
      dispatchIntent: (ops) => dispatched.push(ops),
    }),
  });
  await openRegionTriggerRow();
  await pickOption(screen.getByTestId("region-trigger-effect"), "teleport");
  await fireEvent.change(screen.getByTestId("region-trigger-teleport-x"), { target: { value: "50" } });
  await fireEvent.change(screen.getByTestId("region-trigger-teleport-y"), { target: { value: "75" } });

  const tool = tools.at(-1)!;
  tool.onPointerDown({ x: 0, y: 0 }, {} as PointerEvent);
  tool.onPointerUp({ x: 100, y: 100 }, {} as PointerEvent);

  const op = dispatched.at(-1)![0];
  expect(op.op).toBe("create");
  if (op.op === "create") {
    const engine = op.doc.engine as { triggers: Array<{ on: string; effect: unknown }> };
    expect(engine.triggers).toEqual([
      { on: "enter", effect: { type: "teleport", target: { scene: null, x: 50, y: 75, elevation: null, vfx: null } } },
    ]);
  }
});

test("the several-destinations switch turns a teleport row into a portal_choice row, carrying the first target across, and back", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  renderWithRail(ToolOptionsPanel, {
    context: setAppContextForTest({ role: "gm", scene, documents: sceneStore(), dispatchIntent: (ops) => dispatched.push(ops) }),
  });
  await openRegionTriggerRow();
  await pickOption(screen.getByTestId("region-trigger-effect"), "teleport");
  await fireEvent.change(screen.getByTestId("region-trigger-teleport-x"), { target: { value: "50" } });

  await fireEvent.click(screen.getByTestId("region-trigger-portal-several"));
  expect(screen.getAllByTestId("region-trigger-portal-option")).toHaveLength(1);
  expect((screen.getByTestId("region-trigger-teleport-x") as HTMLInputElement).value).toBe("50");
  // The effect select keeps reading "teleport" while the row holds a portal_choice effect.
  expect(selectedLabel(screen.getByTestId("region-trigger-effect"))).toBe("teleport");

  await fireEvent.input(screen.getByTestId("region-trigger-portal-label"), { target: { value: "The Library" } });
  await fireEvent.click(screen.getByTestId("region-trigger-portal-reveal"));
  await fireEvent.click(screen.getByTestId("region-trigger-portal-add"));
  expect(screen.getAllByTestId("region-trigger-portal-option")).toHaveLength(2);

  const tool = tools.at(-1)!;
  tool.onPointerDown({ x: 0, y: 0 }, {} as PointerEvent);
  tool.onPointerUp({ x: 100, y: 100 }, {} as PointerEvent);
  const op = dispatched.at(-1)![0];
  if (op.op !== "create") throw new Error("expected a create op");
  const engine = op.doc.engine as { triggers: Array<{ effect: unknown }> };
  expect(engine.triggers[0].effect).toEqual({
    type: "portal_choice",
    prompt: null,
    options: [
      { label: "The Library", target: { scene: null, x: 50, y: 0, elevation: null, vfx: null }, reveal_scene: true },
      { label: "", target: { scene: null, x: 0, y: 0, elevation: null, vfx: null }, reveal_scene: false },
    ],
  });

  await fireEvent.click(screen.getByTestId("region-trigger-portal-several"));
  expect(screen.queryByTestId("region-trigger-portal-option")).toBeNull();
  expect((screen.getByTestId("region-trigger-teleport-x") as HTMLInputElement).value).toBe("50");
});

test("removing an option drops it from the row", async () => {
  const { scene } = captureScene();
  renderWithRail(ToolOptionsPanel, { context: setAppContextForTest({ role: "gm", scene }) });
  await openRegionTriggerRow();
  await pickOption(screen.getByTestId("region-trigger-effect"), "teleport");
  await fireEvent.click(screen.getByTestId("region-trigger-portal-several"));
  await fireEvent.click(screen.getByTestId("region-trigger-portal-add"));
  await fireEvent.click(screen.getAllByTestId("region-trigger-portal-remove")[0]);
  expect(screen.getAllByTestId("region-trigger-portal-option")).toHaveLength(1);
});

test("removing an option does not hand its search text to the option that took its place", async () => {
  const { scene } = captureScene();
  renderWithRail(ToolOptionsPanel, { context: setAppContextForTest({ role: "gm", scene }) });
  await openRegionTriggerRow();
  await pickOption(screen.getByTestId("region-trigger-effect"), "teleport");
  await fireEvent.click(screen.getByTestId("region-trigger-portal-several"));
  await fireEvent.click(screen.getByTestId("region-trigger-portal-add"));
  const searches = (): HTMLInputElement[] => screen.getAllByTestId("region-trigger-teleport-scene") as HTMLInputElement[];
  await fireEvent.input(searches()[0], { target: { value: "first" } });
  await fireEvent.click(screen.getAllByTestId("region-trigger-portal-remove")[0]);
  expect(searches()).toHaveLength(1);
  expect(searches()[0].value).toBe("");
});

test("beginPickPortalTarget switches ctx.setGmViewedScene and overrides the active tool; endPickPortalTarget restores both and writes the captured point", async () => {
  const { scene, tools } = captureScene();
  const gmViewedScenes: (string | null)[] = [];
  const vaultDoc = buildSceneDoc("w1", {}, "scene-2");
  renderWithRail(ToolOptionsPanel, {
    context: setAppContextForTest({
      role: "gm", scene, viewedSceneId: "s1",
      setGmViewedScene: (id) => gmViewedScenes.push(id),
      searchDocuments: (_q, _opts, onUpdate) => {
        onUpdate([{ document: vaultDoc, score: 0, snippet: "" }]);
        return Promise.resolve({ unsubscribe: () => {} });
      },
    }),
  });
  await openRegionTriggerRow();
  await pickOption(screen.getByTestId("region-trigger-effect"), "teleport");
  // Author a destination scene distinct from the viewed one, so beginPickPortalTarget has
  // somewhere to roam to.
  await fireEvent.input(screen.getByTestId("region-trigger-teleport-scene"), { target: { value: "vault" } });
  await fireEvent.click(screen.getByTestId("region-trigger-teleport-scene-hit"));

  await fireEvent.click(screen.getByTestId("region-trigger-teleport-pick"));
  expect(screen.getByTestId("region-trigger-teleport-pick").textContent).toBe("tools.triggerTeleportPicking");
  // The roam call fires with the authored target scene, switching away from the viewed one.
  expect(gmViewedScenes).toEqual(["scene-2"]);
  const pickTool = tools.at(-1)!;
  expect(pickTool).not.toBeNull();

  pickTool!.onPointerDown({ x: 33, y: 44 }, {} as PointerEvent);
  await new Promise((r) => setTimeout(r, 0)); // drain the $state update microtask
  expect(screen.getByTestId("region-trigger-teleport-pick").textContent).toBe("tools.triggerTeleportPick");
  expect((screen.getByTestId("region-trigger-teleport-x") as HTMLInputElement).value).toBe("33");
  expect((screen.getByTestId("region-trigger-teleport-y") as HTMLInputElement).value).toBe("44");
  // The original viewed scene is restored once the pick ends.
  expect(gmViewedScenes).toEqual(["scene-2", "s1"]);
  // The tool active before the pick began (the region tool) is restored, not left null.
  expect(tools.at(-1)).not.toBe(pickTool);
});

test("the region tool shows the three sense checkboxes", async () => {
  const { scene } = captureScene();
  renderWithRail(ToolOptionsPanel, { context: setAppContextForTest({ role: "gm", scene }) });
  await fireEvent.click(screen.getByTestId("tool-region"));
  for (const sense of ["sight", "light", "sound"]) {
    expect(screen.getByTestId(`region-occludes-${sense}`)).toBeTruthy();
  }
});

// The compound-region part-list gesture, driven through the REAL rail: arming via
// `region-part-add` switches the region tool's drags from immediate single-shape persists
// to staged parts (no document until commit), the per-row hole checkbox flips that part's
// flag, and `region-create-commit` folds the whole list into ONE compound region doc.
test("the compound region gesture stages parts via the rail and commits one compound region", async () => {
  const { scene, tools } = captureScene();
  const dispatched: WireOperation[][] = [];
  renderWithRail(ToolOptionsPanel, {
    context: setAppContextForTest({
      role: "gm",
      scene,
      documents: sceneStore(),
      dispatchIntent: (ops) => dispatched.push(ops),
    }),
  });
  await fireEvent.click(screen.getByTestId("tool-region"));
  const tool = tools.at(-1)!;
  const ev = {} as PointerEvent;

  // Arm the compound gesture, then drag two rects — nothing may persist yet.
  await fireEvent.click(screen.getByTestId("region-part-add"));
  tool.onPointerDown({ x: 0, y: 0 }, ev);
  tool.onPointerUp({ x: 100, y: 100 }, ev);
  await fireEvent.click(screen.getByTestId("region-part-add"));
  tool.onPointerDown({ x: 200, y: 200 }, ev);
  tool.onPointerUp({ x: 300, y: 300 }, ev);
  expect(dispatched).toEqual([]);

  // The rail lists both staged parts with a hole checkbox each; flip the second row's.
  await waitFor(() => expect(screen.getAllByTestId("region-part-hole")).toHaveLength(2));
  const holeBoxes = screen.getAllByTestId("region-part-hole");
  expect(screen.getAllByTestId("region-part-kind")[0].textContent).toBe("tools.regionPartKind.rect");
  await fireEvent.click(holeBoxes[1]);

  await fireEvent.click(screen.getByTestId("region-create-commit"));
  expect(dispatched).toHaveLength(1);
  const op = dispatched[0][0];
  expect(op.op).toBe("create");
  if (op.op === "create") {
    expect(op.doc.doc_type).toBe("region");
    expect(op.doc.engine).toMatchObject({
      behavior: "terrain",
      shape: [
        { shape: { kind: "rect", points: [0, 0, 100, 100] }, hole: false },
        { shape: { kind: "rect", points: [200, 200, 300, 300] }, hole: true },
      ],
    });
  }
  // The gesture reset: the part rows are gone, and a plain drag persists immediately again.
  await waitFor(() => expect(screen.queryByTestId("region-part-hole")).toBeNull());
  tool.onPointerDown({ x: 0, y: 0 }, ev);
  tool.onPointerUp({ x: 50, y: 50 }, ev);
  expect(dispatched).toHaveLength(2);
  const single = dispatched[1][0];
  if (single.op === "create") {
    expect(single.doc.engine).toMatchObject({ shape: { kind: "rect", points: [0, 0, 50, 50] } });
  }
});

test("tool rail has no primary button", async () => {
  const { scene } = captureScene();
  const { container } = renderWithRail(ToolOptionsPanel, { context: setAppContextForTest({ role: "gm", scene }) });
  await fireEvent.click(screen.getByTestId("tool-region"));
  expect(container.querySelectorAll(".btn-primary")).toHaveLength(0);
});

test("the trigger row's grow rule skips choice boxes", () => {
  // jsdom applies no component styles, so the rules are read from the source.
  const rule = toolOptionsSource.match(/\.trigger-row input([^{]*)\{([^}]*)\}/);
  expect(rule?.[1]).toMatch(/:not\(\[type="checkbox"\]/);
  expect(rule?.[2]).toContain("flex: 1");
});

test("a tool with no options shows the empty line", async () => {
  const { scene } = captureScene();
  renderWithRail(ToolOptionsPanel, { context: setAppContextForTest({ role: "gm", scene }) });
  await fireEvent.click(screen.getByTestId("tool-measure"));
  expect(screen.getByTestId("tool-options-empty").textContent).toBe("tools.noOptions");
  expect(screen.queryByTestId("draw-mode")).toBeNull();
});

test.each(["gm", "player"] as const)("the Ping tool shows how to ping instead of the empty line for a %s", async (role) => {
  const { scene } = captureScene();
  renderWithRail(ToolOptionsPanel, { context: setAppContextForTest({ role, scene }) });
  await fireEvent.click(screen.getByTestId("tool-ping"));
  expect(screen.getByTestId("ping-hint").textContent).toBe("tools.pingHint");
  expect(screen.queryByTestId("tool-options-empty")).toBeNull();
});

test("a tool with options replaces the empty line with them", async () => {
  const { scene } = captureScene();
  renderWithRail(ToolOptionsPanel, { context: setAppContextForTest({ role: "gm", scene }) });
  await fireEvent.click(screen.getByTestId("tool-draw"));
  expect(screen.getByTestId("draw-mode")).toBeTruthy();
  expect(screen.queryByTestId("tool-options-empty")).toBeNull();
});

test("the panel shows the empty line while no rail is mounted", () => {
  render(ToolOptionsPanel, { context: setAppContextForTest({ role: "gm" }) });
  expect(screen.getByTestId("tool-options-empty")).toBeTruthy();
});

afterEach(() => vi.useRealTimers());

/** Mounts the rail and options panel over a GM scene "s1" whose host records every grid preview.
 * @returns The dispatched op batches and the recorded previews.
 */
function renderGridEdit(system: Record<string, unknown> = {}) {
  const previews: (GridPreview | null)[] = [];
  const scene = new SceneInteractionBridge();
  scene.attach(fakeSceneHost({ previewGrid: (d) => previews.push(d) }));
  const dispatched: WireOperation[][] = [];
  renderWithRail(ToolOptionsPanel, {
    context: setAppContextForTest({ role: "gm", scene, documents: sceneStore({ grid: { kind: "square", size: 100 }, ...system }), viewedSceneId: "s1", dispatchIntent: (ops) => dispatched.push(ops) }),
  });
  return { scene, dispatched, previews };
}

test("the grid tool shows its controls and a readout of the stored values; the rail has no button for it", async () => {
  const { scene, previews } = renderGridEdit({ backgroundOffset: { x: 3, y: 4 }, backgroundScale: 1.5 });
  expect(screen.queryByTestId("tool-grid")).toBeNull();
  expect(scene.requestTool("grid")).toBe(true);
  await waitFor(() => expect(screen.getByTestId("grid-readout-size").textContent).toBe("100"));
  expect(screen.getByTestId("grid-readout-offset").textContent).toBe("3, 4");
  expect(screen.getByTestId("grid-readout-scale").textContent).toBe("150");
  expect(previews.at(-1)).toEqual({ size: 100, offsetX: 3, offsetY: 4, scale: 1.5 });
});

test("a step button moves the live draft and Keep writes ONE update with the changed fields only", async () => {
  const { scene, dispatched, previews } = renderGridEdit();
  scene.requestTool("grid");
  await waitFor(() => screen.getByTestId("grid-keep"));
  await fireEvent.click(screen.getByTestId("grid-step-right"));
  await fireEvent.click(screen.getByTestId("grid-step-right"));
  await fireEvent.click(screen.getByTestId("grid-step-sizeUp"));
  expect(previews.at(-1)).toEqual({ size: 101, offsetX: 2, offsetY: 0, scale: 1 });
  expect(dispatched).toEqual([]);
  await fireEvent.click(screen.getByTestId("grid-keep"));
  expect(dispatched).toEqual([
    [{ op: "update", doc_id: "s1", changes: [
      { path: "/engine/grid/size", old: 100, new: 101 },
      { path: "/engine/backgroundOffset", old: null, new: { x: 2, y: 0 } },
    ] }],
  ]);
  expect(previews.at(-1)).toBeNull();
  expect(screen.queryByTestId("grid-keep")).toBeNull();
});

test("Keep under a background picture rewrites the bounds to cover it on the kept grid", async () => {
  const listAssets = vi.spyOn(api, "listAssets").mockResolvedValue([{ id: "bg1", width: 1400, height: 1050 }] as never);
  const { scene, dispatched } = renderGridEdit({ background: "bg1", bounds: { width: 14, height: 11 } });
  scene.requestTool("grid");
  await waitFor(() => screen.getByTestId("grid-keep"));
  await waitFor(() => expect(listAssets).toHaveBeenCalled());
  await listAssets.mock.results[0].value;
  for (let i = 0; i < 30; i++) await fireEvent.click(screen.getByTestId("grid-step-sizeDown"));
  await fireEvent.click(screen.getByTestId("grid-keep"));
  expect(dispatched).toEqual([
    [{ op: "update", doc_id: "s1", changes: [
      { path: "/engine/grid/size", old: 100, new: 70 },
      { path: "/engine/bounds", old: { width: 14, height: 11 }, new: { width: 20, height: 15 } },
    ] }],
  ]);
});

test("Keep still writes the grid change when the picture lookup fails, and leaves the bounds alone", async () => {
  const listAssets = vi.spyOn(api, "listAssets").mockRejectedValue(new Error("list failed: 500"));
  const { scene, dispatched } = renderGridEdit({ background: "bg1", bounds: { width: 14, height: 11 } });
  scene.requestTool("grid");
  await waitFor(() => screen.getByTestId("grid-keep"));
  await waitFor(() => expect(listAssets).toHaveBeenCalled());
  await listAssets.mock.results[0].value.catch(() => undefined);
  await fireEvent.click(screen.getByTestId("grid-step-sizeDown"));
  await fireEvent.click(screen.getByTestId("grid-keep"));
  expect(dispatched).toEqual([[{ op: "update", doc_id: "s1", changes: [{ path: "/engine/grid/size", old: 100, new: 99 }] }]]);
});

test("Cancel dispatches nothing, drops the preview and leaves the mode", async () => {
  const { scene, dispatched, previews } = renderGridEdit();
  scene.requestTool("grid");
  await waitFor(() => screen.getByTestId("grid-cancel"));
  await fireEvent.click(screen.getByTestId("grid-step-down"));
  await fireEvent.click(screen.getByTestId("grid-cancel"));
  expect(dispatched).toEqual([]);
  expect(previews.at(-1)).toBeNull();
  expect(screen.queryByTestId("grid-cancel")).toBeNull();
});

test("Keep with no change dispatches nothing", async () => {
  const { scene, dispatched } = renderGridEdit();
  scene.requestTool("grid");
  await waitFor(() => screen.getByTestId("grid-keep"));
  await fireEvent.click(screen.getByTestId("grid-keep"));
  expect(dispatched).toEqual([]);
});

test("the Fine/Coarse toggle stands in for Shift on the step buttons", async () => {
  const { scene, previews } = renderGridEdit();
  scene.requestTool("grid");
  await waitFor(() => screen.getByTestId("grid-coarse"));
  const toggle = screen.getByTestId("grid-coarse");
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  await fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  await fireEvent.click(screen.getByTestId("grid-step-scaleUp"));
  expect(previews.at(-1)).toEqual({ size: 100, offsetX: 0, offsetY: 0, scale: 1.05 });
});

test("holding a step button repeats the step until the pointer is released", async () => {
  const { scene, previews } = renderGridEdit();
  scene.requestTool("grid");
  await waitFor(() => screen.getByTestId("grid-step-left"));
  vi.useFakeTimers();
  const button = screen.getByTestId("grid-step-left");
  await fireEvent.pointerDown(button);
  expect(previews.at(-1)?.offsetX).toBe(-1);
  vi.advanceTimersByTime(HOLD_DELAY_MS + HOLD_INTERVAL_MS * 2);
  expect(previews.at(-1)?.offsetX).toBe(-4);
  await fireEvent.pointerUp(button);
  vi.advanceTimersByTime(HOLD_INTERVAL_MS * 5);
  expect(previews.at(-1)?.offsetX).toBe(-4);
});

test("every grid button is at least 44px", () => {
  expect(toolOptionsSource).toContain("min-height: var(--input-height-coarse)");
  expect(toolOptionsSource).toMatch(/\.grid-controls button[^}]*min-width: var\(--input-height-coarse\)/s);
});

test("Escape cancels the grid edit mode like the Cancel button", async () => {
  const { scene, dispatched, previews } = renderGridEdit();
  scene.requestTool("grid");
  await waitFor(() => screen.getByTestId("grid-keep"));
  await fireEvent.click(screen.getByTestId("grid-step-up"));
  await fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
  expect(dispatched).toEqual([]);
  expect(previews.at(-1)).toBeNull();
  expect(screen.queryByTestId("grid-keep")).toBeNull();
});

test("entering the grid mode never reads the picture; Detect shows its hint and needs a click", async () => {
  vi.mocked(loadGrayscale).mockClear();
  const { scene } = renderGridEdit({ background: "bg-asset" });
  scene.requestTool("grid");
  await waitFor(() => screen.getByTestId("grid-detect"));
  expect(screen.getByTestId("grid-detect-hint").textContent).toBe("tools.gridDetectHint");
  expect(loadGrayscale).not.toHaveBeenCalled();
});

test("Detect with a printed grid moves the live draft only; Keep writes it and Cancel writes nothing", async () => {
  vi.mocked(loadGrayscale).mockResolvedValue(drawnGrid(640, 480, { px: 64, py: 64 }));
  const { scene, dispatched, previews } = renderGridEdit({ background: "bg-asset", backgroundScale: 1.5 });
  scene.requestTool("grid");
  await waitFor(() => screen.getByTestId("grid-detect"));
  await fireEvent.click(screen.getByTestId("grid-detect"));
  await waitFor(() => expect(previews.at(-1)?.size).toBeGreaterThan(90));
  const size = previews.at(-1)!.size;
  expect(Math.abs(size - 96) / 96).toBeLessThanOrEqual(0.03);
  expect(screen.getByTestId("grid-readout-size").textContent).toBe(String(size));
  expect(dispatched).toEqual([]);
  expect(screen.queryByTestId("grid-detect-none")).toBeNull();
  await fireEvent.click(screen.getByTestId("grid-keep"));
  expect(dispatched).toHaveLength(1);
  expect(dispatched).toEqual([[{ op: "update", doc_id: "s1", changes: [{ path: "/engine/grid/size", old: 100, new: size }] }]]);
});

test("Cancel after Detect restores the stored cell size and writes nothing", async () => {
  vi.mocked(loadGrayscale).mockResolvedValue(drawnGrid(640, 480, { px: 64, py: 64 }));
  const { scene, dispatched, previews } = renderGridEdit({ background: "bg-asset" });
  scene.requestTool("grid");
  await waitFor(() => screen.getByTestId("grid-detect"));
  await fireEvent.click(screen.getByTestId("grid-detect"));
  await waitFor(() => expect(previews.at(-1)?.size).not.toBe(100));
  await fireEvent.click(screen.getByTestId("grid-cancel"));
  expect(previews.at(-1)).toBeNull();
  expect(dispatched).toEqual([]);
});

test("Detect on a picture with no grid says so and leaves the draft alone", async () => {
  vi.mocked(loadGrayscale).mockResolvedValue(noisePicture(600, 400));
  const { scene, dispatched } = renderGridEdit({ background: "bg-asset" });
  scene.requestTool("grid");
  await waitFor(() => screen.getByTestId("grid-detect"));
  await fireEvent.click(screen.getByTestId("grid-detect"));
  await waitFor(() => screen.getByTestId("grid-detect-none"));
  expect(screen.getByTestId("grid-detect-none").textContent).toBe("tools.gridDetectNone");
  expect(screen.getByTestId("grid-readout-size").textContent).toBe("100");
  expect(dispatched).toEqual([]);
});

test("Detect on a scene with no background says no grid found without reading a picture", async () => {
  vi.mocked(loadGrayscale).mockClear();
  const { scene } = renderGridEdit();
  scene.requestTool("grid");
  await waitFor(() => screen.getByTestId("grid-detect"));
  await fireEvent.click(screen.getByTestId("grid-detect"));
  await waitFor(() => screen.getByTestId("grid-detect-none"));
  expect(loadGrayscale).not.toHaveBeenCalled();
});
