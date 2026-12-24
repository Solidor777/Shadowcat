import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest, pickOption } from "@shadowcat/ui-kit/test";
import { DocumentStore, buildSceneDoc, listAssets, boundsForPicture, type SceneEngine } from "@shadowcat/core";
import { SceneInteractionBridge } from "@shadowcat/ui-kit";
import SceneSettings from "./SceneSettings.svelte";
import { buildWorldSettingsDoc } from "@shadowcat/core/test";

// The grid edits read the background picture's pixel size from the asset list.
vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return { ...actual, listAssets: vi.fn().mockResolvedValue([]) };
});


/** Types into a field, then leaves it, the gesture that saves it.
 * @param field The input.
 * @param value The text typed.
 * @returns Resolves once both events are handled.
 * @example
 * await typeAndLeave(input, "5");
 */
async function typeAndLeave(field: Element, value: string): Promise<void> {
  await fireEvent.input(field, { target: { value } });
  await fireEvent.blur(field);
}
/** Renders the category over one scene.
 * @returns The `dispatchIntent` spy.
 * @example
 * renderCategory({ vision: { fog: true } });
 */
function renderCategory(engine: Partial<SceneEngine> = {}) {
  const dispatchIntent = vi.fn();
  const scene = buildSceneDoc("w1", engine, "s1");
  const documents = new DocumentStore();
  documents.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create", doc: buildWorldSettingsDoc("w1", undefined, "ws1") }, { op: "create", doc: scene }],
  });
  render(SceneSettings, {
    context: setAppContextForTest({ role: "gm", world: "w1", documents, dispatchIntent }),
    props: { scenes: [scene], scene, ssys: scene.engine as SceneEngine, onpick: vi.fn() },
  });
  return dispatchIntent;
}

describe("SceneSettings grid edits under a background picture", () => {
  const picture = { id: "a1", width: 1400, height: 1050 } as unknown as Awaited<ReturnType<typeof listAssets>>[number];

  it("changing the cell size rewrites the bounds to cover the picture on the new size, in the same update", async () => {
    vi.mocked(listAssets).mockResolvedValueOnce([picture]);
    const dispatchIntent = renderCategory({ background: "a1", bounds: { width: 14, height: 11 } });
    await typeAndLeave(screen.getByLabelText("gameSettings.scene.gridSize"), "70");
    await vi.waitFor(() => expect(dispatchIntent).toHaveBeenCalledTimes(1));
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "s1", changes: [
        { path: "/engine/grid/size", old: 100, new: 70 },
        { path: "/engine/bounds", old: { width: 14, height: 11 }, new: { width: 20, height: 15 } },
      ] },
    ]);
  });

  it("under a stored background scale and offset the cell size rewrites the bounds to the picture as drawn", async () => {
    vi.mocked(listAssets).mockResolvedValueOnce([picture]);
    const dispatchIntent = renderCategory({ background: "a1", backgroundScale: 2, backgroundOffset: { x: 10, y: 0 }, bounds: { width: 28, height: 21 } });
    await typeAndLeave(screen.getByLabelText("gameSettings.scene.gridSize"), "70");
    await vi.waitFor(() => expect(dispatchIntent).toHaveBeenCalledTimes(1));
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "s1", changes: [
        { path: "/engine/grid/size", old: 100, new: 70 },
        { path: "/engine/bounds", old: { width: 28, height: 21 }, new: { width: 41, height: 30 } },
      ] },
    ]);
  });

  it("changing the grid kind to hex rewrites the bounds with the hex reach of the picture", async () => {
    vi.mocked(listAssets).mockResolvedValueOnce([picture]);
    const dispatchIntent = renderCategory({ background: "a1", bounds: { width: 14, height: 11 } });
    await pickOption(screen.getByLabelText(/^gameSettings\.scene\.gridKind(: .*)?$/), { value: "hex" });
    await vi.waitFor(() => expect(dispatchIntent).toHaveBeenCalledTimes(1));
    const changes = dispatchIntent.mock.calls[0][0][0].changes;
    expect(changes[0]).toEqual({ path: "/engine/grid/kind", old: "square", new: "hex" });
    expect(changes[1]).toEqual({ path: "/engine/bounds", old: { width: 14, height: 11 }, new: boundsForPicture(1400, 1050, { kind: "hex", size: 100 }) });
  });

  it("a failed picture lookup still applies the grid edit and leaves the bounds alone", async () => {
    vi.mocked(listAssets).mockRejectedValueOnce(new Error("list failed: 500"));
    const dispatchIntent = renderCategory({ background: "a1", bounds: { width: 14, height: 11 } });
    await typeAndLeave(screen.getByLabelText("gameSettings.scene.gridSize"), "70");
    await vi.waitFor(() => expect(dispatchIntent).toHaveBeenCalledTimes(1));
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "s1", changes: [{ path: "/engine/grid/size", old: 100, new: 70 }] },
    ]);
  });

  it("an edit that lands while the picture lookup runs is the base of the pending edit's pre-image", async () => {
    let resolveLookup: (v: (typeof picture)[]) => void = () => undefined;
    vi.mocked(listAssets).mockReturnValueOnce(new Promise((r) => (resolveLookup = r)));
    const dispatchIntent = vi.fn();
    const scene = buildSceneDoc("w1", { background: "a1", bounds: { width: 14, height: 11 } }, "s1");
    const documents = new DocumentStore();
    documents.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: buildWorldSettingsDoc("w1", undefined, "ws1") }, { op: "create", doc: scene }] });
    const context = setAppContextForTest({ role: "gm", world: "w1", documents, dispatchIntent });
    const view = render(SceneSettings, { context, props: { scenes: [scene], scene, ssys: scene.engine as SceneEngine, onpick: vi.fn() } });
    await typeAndLeave(screen.getByLabelText("gameSettings.scene.gridSize"), "80");
    const landed = buildSceneDoc("w1", { background: "a1", bounds: { width: 20, height: 15 }, grid: { kind: "square", size: 70, distance: null } }, "s1");
    await view.rerender({ scenes: [landed], scene: landed, ssys: landed.engine as SceneEngine, onpick: vi.fn() });
    resolveLookup([picture]);
    await vi.waitFor(() => expect(dispatchIntent).toHaveBeenCalledTimes(1));
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "s1", changes: [
        { path: "/engine/grid/size", old: 70, new: 80 },
        { path: "/engine/bounds", old: { width: 20, height: 15 }, new: { width: 18, height: 14 } },
      ] },
    ]);
  });

  it("a scene with no background writes only the grid field", async () => {
    const dispatchIntent = renderCategory();
    await typeAndLeave(screen.getByLabelText("gameSettings.scene.gridSize"), "70");
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "s1", changes: [{ path: "/engine/grid/size", old: 100, new: 70 }] },
    ]);
  });
});

describe("SceneSettings", () => {
  it("draws settings rows with no reset arrow or source line while the scene overrides nothing", () => {
    renderCategory();
    expect(document.querySelectorAll(".sc-settings-row").length).toBeGreaterThan(20);
    expect(document.querySelector(".sc-settings-row-reset")).toBeNull();
    expect(document.querySelector('[data-testid^="provenance:"]')).toBeNull();
  });

  it("a Walls checkbox is unchecked while the flag is absent, and ticking it writes wallsVisible true with the stored pre-image", async () => {
    const dispatchIntent = renderCategory();
    const box = screen.getByRole("checkbox", { name: "gameSettings.scene.walls" }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    await fireEvent.click(box);
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "s1", changes: [{ path: "/engine/wallsVisible", old: null, new: true }] },
    ]);
  });

  it("the Walls checkbox is checked when wallsVisible is true, and unticking writes false", async () => {
    const dispatchIntent = renderCategory({ wallsVisible: true });
    const box = screen.getByRole("checkbox", { name: "gameSettings.scene.walls" }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    await fireEvent.click(box);
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "s1", changes: [{ path: "/engine/wallsVisible", old: true, new: false }] },
    ]);
  });

  it("shows a reset arrow for an overridden value, and the arrow writes null with the stored pre-image", async () => {
    const dispatchIntent = renderCategory({ vision: { fog: true } } as Partial<SceneEngine>);
    await fireEvent.click(screen.getByRole("button", { name: "Reset gameSettings.scene.fog" }));
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "s1", changes: [{ path: "/engine/vision/fog", old: true, new: null }] },
    ]);
  });

  it("the Edit grid button turns the grid tool on through ctx.scene.requestTool, once per click", async () => {
    const scene = new SceneInteractionBridge();
    const requestTool = vi.spyOn(scene, "requestTool");
    const sceneDoc = buildSceneDoc("w1", {}, "s1");
    const documents = new DocumentStore();
    documents.applyCommand({
      seq: 1, world_id: "w1", author: "a", ts: 0,
      ops: [{ op: "create", doc: buildWorldSettingsDoc("w1", undefined, "ws1") }, { op: "create", doc: sceneDoc }],
    });
    render(SceneSettings, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents, scene }),
      props: { scenes: [sceneDoc], scene: sceneDoc, ssys: sceneDoc.engine as SceneEngine, onpick: vi.fn() },
    });
    await fireEvent.click(screen.getByRole("button", { name: "gameSettings.scene.editGrid" }));
    expect(requestTool).toHaveBeenCalledTimes(1);
    expect(requestTool).toHaveBeenCalledWith("grid");
  });

  it("the Edit grid button gives up focus once the grid tool is on, so Enter and Escape reach the mode's keys", async () => {
    const scene = new SceneInteractionBridge();
    const sceneDoc = buildSceneDoc("w1", {}, "s1");
    const documents = new DocumentStore();
    documents.applyCommand({
      seq: 1, world_id: "w1", author: "a", ts: 0,
      ops: [{ op: "create", doc: buildWorldSettingsDoc("w1", undefined, "ws1") }, { op: "create", doc: sceneDoc }],
    });
    render(SceneSettings, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents, scene }),
      props: { scenes: [sceneDoc], scene: sceneDoc, ssys: sceneDoc.engine as SceneEngine, onpick: vi.fn() },
    });
    const button = screen.getByRole("button", { name: "gameSettings.scene.editGrid" });
    button.focus();
    expect(document.activeElement).toBe(button);
    await fireEvent.click(button);
    expect(document.activeElement).not.toBe(button);
  });
});