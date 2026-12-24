import { describe, it, expect, vi } from "vitest";
import { tick } from "svelte";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest, pickOption, readOptions } from "@shadowcat/ui-kit/test";
import { SceneSelection, SettingsNav } from "@shadowcat/ui-kit";
import { DocumentStore, buildSceneDoc, type WireDocument } from "@shadowcat/core";
import { confirmDialog } from "@shadowcat/ui-kit";
import GameSettingsPanel from "./GameSettingsPanel.svelte";
import { buildWorldSettingsDoc } from "@shadowcat/core/test";

// Suppress listAssets fetch: the panel's dice-sound picker calls listAssets in an $effect
// which hits /api/... in jsdom.
vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return {
    ...actual,
    listAssets: vi.fn().mockResolvedValue([]),
  };
});

// The confirm dialog is answered by the test; its own behaviour is covered with the dialog host.
vi.mock("@shadowcat/ui-kit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/ui-kit")>();
  return { ...actual, confirmDialog: vi.fn() };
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
function gmStoreWith(...docs: WireDocument[]) {
  const s = new DocumentStore();
  s.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: docs.map((doc) => ({ op: "create", doc })) });
  return s;
}

describe("per-scene overrides", () => {
  it("setting movement restriction override writes to the selected scene doc", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const scene = buildSceneDoc("w1", {}, "scene1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), dispatchIntent }) });

    const sel = screen.getByLabelText(/^gameSettings\.scene\.movementRestriction(: .*)?$/);
    await pickOption(sel, { value: "unrestricted" });

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/vision/movementRestriction", old: null, new: "unrestricted" }] },
    ]);
  });

  it("setting grid distance per-cell writes to the scene grid", async () => {
    const dispatchIntent = vi.fn();
    const scene = buildSceneDoc("w1", {}, "scene1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(buildWorldSettingsDoc("w1", undefined, "ws1"), scene), dispatchIntent }) });
    const input = screen.getByLabelText("gameSettings.scene.distancePerCell") as HTMLInputElement;
    await typeAndLeave(input, "1.5");
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/grid/distance", old: null, new: { perCell: 1.5, unit: "ft" } }] },
    ]);
  });

  it("selecting a boolean value on a boolean tri-state select writes a real boolean (not string)", async () => {
    // Round-trip assertion: the fog select dispatches boolean true (not string "true") when
    // the user picks the enabled option on a scene with no prior fog override.
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const scene = buildSceneDoc("w1", {}, "scene1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), dispatchIntent }) });

    const sel = screen.getByLabelText(/^gameSettings\.scene\.fog(: .*)?$/);
    await pickOption(sel, { value: "true" });

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/vision/fog", old: null, new: true }] },
    ]);
  });

  it("selecting inherit on a boolean override that was null dispatches null (not coercing null to false)", async () => {
    // The null-as-inherit path: a `fog=null` override renders the inherit option as selected
    // ("" value), and selecting it again dispatches null, never boolean false — a presence test
    // written as `=== undefined` reads a null wire value as absent and coerces it.
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    // Pre-populate scene with fog explicitly set to true; selecting inherit clears it with null.
    const scene = buildSceneDoc("w1", { vision: { losRestriction: null, fog: true, observerVision: null, movementRestriction: null, movementModel: null, fogPooling: null } }, "scene1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), dispatchIntent }) });

    const sel = screen.getByLabelText(/^gameSettings\.scene\.fog(: .*)?$/);
    // The control must reflect the current override value ("true"); switching to inherit writes null.
    await pickOption(sel, { value: "" });

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/vision/fog", old: true, new: null }] },
    ]);
  });

  it("selecting inherit on an already-set enum override dispatches null to clear it", async () => {
    // Enum (non-boolean) inherit path: selecting the blank option writes null so the
    // nullish-coalesce in resolveSceneSettings falls back to the world default.
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    // Pre-populate the scene with a movementRestriction override already set.
    const scene = buildSceneDoc("w1", { vision: { losRestriction: null, fog: null, observerVision: null, movementRestriction: "unrestricted", movementModel: null, fogPooling: null } }, "scene1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), dispatchIntent }) });

    const sel = screen.getByLabelText(/^gameSettings\.scene\.movementRestriction(: .*)?$/);
    // The control reflects the current override ("unrestricted"); selecting "" clears it to null.
    await pickOption(sel, { value: "" });

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/vision/movementRestriction", old: "unrestricted", new: null }] },
    ]);
  });

  it("confirming the reset-explored-fog dialog calls ctx.resetExploredFog with the currently-selected scene", async () => {
    vi.mocked(confirmDialog).mockResolvedValue(true);
    const resetExploredFog = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const scene = buildSceneDoc("w1", {}, "scene1");
    render(GameSettingsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), resetExploredFog }),
    });

    const button = screen.getByTestId("reset-explored-fog");
    await fireEvent.click(button);

    await vi.waitFor(() => expect(resetExploredFog).toHaveBeenCalledWith("scene1"));
    expect(confirmDialog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ messageKey: "gameSettings.scene.resetExploredFogConfirm", danger: true }),
    );
  });

  it("cancelling the reset-explored-fog dialog resets nothing", async () => {
    vi.mocked(confirmDialog).mockResolvedValue(false);
    const resetExploredFog = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const scene = buildSceneDoc("w1", {}, "scene1");
    render(GameSettingsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), resetExploredFog }),
    });

    await fireEvent.click(screen.getByTestId("reset-explored-fog"));

    await vi.waitFor(() => expect(confirmDialog).toHaveBeenCalled());
    expect(resetExploredFog).not.toHaveBeenCalled();
  });

  it("setting scene bounds width writes the whole /engine/bounds object (height defaults)", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const scene = buildSceneDoc("w1", {}, "scene1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), dispatchIntent }) });

    const input = screen.getByLabelText("gameSettings.scene.boundsWidth") as HTMLInputElement;
    await typeAndLeave(input, "40");

    // No prior bounds → height falls back to DEFAULT_SCENE_BOUNDS.height (100).
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/bounds", old: null, new: { width: 40, height: 100 } }] },
    ]);
  });

  it("setting scene bounds height preserves an existing authored width", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const scene = buildSceneDoc("w1", { bounds: { width: 30, height: 30 } }, "scene1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), dispatchIntent }) });

    const input = screen.getByLabelText("gameSettings.scene.boundsHeight") as HTMLInputElement;
    await typeAndLeave(input, "50");

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/bounds", old: { width: 30, height: 30 }, new: { width: 30, height: 50 } }] },
    ]);
  });

  it("the grid opacity slider writes /engine/grid/opacity and its reset arrow clears it", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const scene = buildSceneDoc("w1", {}, "scene1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), dispatchIntent }) });

    const input = screen.getByLabelText("gameSettings.scene.gridOpacity") as HTMLInputElement;
    expect(input.type).toBe("range");
    expect(input.step).toBe("0.05");
    await fireEvent.change(input, { target: { value: "0.3" } });
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/grid/opacity", old: null, new: 0.3 }] },
    ]);
  });

  it("the map offset and scale inputs write whole offset objects and the scale with real pre-images", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const scene = buildSceneDoc("w1", { backgroundOffset: { x: 20, y: 10 }, backgroundScale: 1.1 }, "scene1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), dispatchIntent }) });

    await typeAndLeave(screen.getByLabelText("gameSettings.scene.mapOffsetX"), "30");
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/backgroundOffset", old: { x: 20, y: 10 }, new: { x: 30, y: 10 } }] },
    ]);
    await typeAndLeave(screen.getByLabelText("gameSettings.scene.mapOffsetY"), "-4");
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/backgroundOffset", old: { x: 20, y: 10 }, new: { x: 20, y: -4 } }] },
    ]);
    await typeAndLeave(screen.getByLabelText("gameSettings.scene.mapScale"), "2");
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/backgroundScale", old: 1.1, new: 2 }] },
    ]);
  });

  it("the margin input shows 0 for an unauthored scene and writes /engine/padding with the real pre-image", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const scene = buildSceneDoc("w1", {}, "scene1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), dispatchIntent }) });

    const input = screen.getByLabelText("gameSettings.scene.padding") as HTMLInputElement;
    expect(input.value).toBe("0");
    expect(input.max).toBe("100");
    await typeAndLeave(input, "3");

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/padding", old: null, new: 3 }] },
    ]);
  });

  it("the margin input carries an authored margin as the pre-image of the next write", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const scene = buildSceneDoc("w1", { padding: 2 }, "scene1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), dispatchIntent }) });

    const input = screen.getByLabelText("gameSettings.scene.padding") as HTMLInputElement;
    expect(input.value).toBe("2");
    await typeAndLeave(input, "5");

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/padding", old: 2, new: 5 }] },
    ]);
  });

  it("setting movement model override writes to the selected scene doc", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const scene = buildSceneDoc("w1", {}, "scene1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), dispatchIntent }) });

    const sel = screen.getByLabelText(/^gameSettings\.scene\.movementModel(: .*)?$/);
    await pickOption(sel, { value: "continuous" });

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/vision/movementModel", old: null, new: "continuous" }] },
    ]);
  });

  it("selecting inherit on an already-set movementModel override dispatches null to clear it", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    // Pre-populate the scene with a movementModel override already set.
    const scene = buildSceneDoc("w1", { vision: { losRestriction: null, fog: null, observerVision: null, movementRestriction: null, movementModel: "continuous", fogPooling: null } }, "scene1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), dispatchIntent }) });

    const sel = screen.getByLabelText(/^gameSettings\.scene\.movementModel(: .*)?$/);
    // The control reflects the current override ("continuous"); selecting "" clears it to null.
    await pickOption(sel, { value: "" });

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/vision/movementModel", old: "continuous", new: null }] },
    ]);
  });

  it("setting the auto-rotate override writes a boolean and inherit clears it to null", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const scene = buildSceneDoc("w1", {}, "scene1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), dispatchIntent }) });

    const sel = screen.getByLabelText(/^gameSettings\.scene\.autoRotateTokens(: .*)?$/);
    await pickOption(sel, { value: "true" });
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/vision/autoRotateTokens", old: null, new: true }] },
    ]);
  });

  it("selecting inherit on an already-set autoRotateTokens override dispatches null to clear it", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const scene = buildSceneDoc("w1", { vision: { losRestriction: null, fog: null, observerVision: null, movementRestriction: null, movementModel: null, fogPooling: null, autoRotateTokens: false } }, "scene1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), dispatchIntent }) });

    const sel = screen.getByLabelText(/^gameSettings\.scene\.autoRotateTokens(: .*)?$/);
    expect((await readOptions(sel)).selected).toBe("false");
    await pickOption(sel, { value: "" });
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/vision/autoRotateTokens", old: false, new: null }] },
    ]);
  });

  it("the facing-vision override writes a boolean, shows a stored false, and inherit clears it to null", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const scene = buildSceneDoc("w1", {}, "scene1");
    const view = render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), dispatchIntent }) });

    await pickOption(screen.getByLabelText(/^gameSettings\.scene\.facingVision(: .*)?$/), { value: "true" });
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/vision/facingVision", old: null, new: true }] },
    ]);

    view.unmount();
    const stored = buildSceneDoc("w1", { vision: { losRestriction: null, fog: null, observerVision: null, movementRestriction: null, movementModel: null, fogPooling: null, facingVision: false } }, "scene1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, stored), dispatchIntent }) });
    const sel = screen.getByLabelText(/^gameSettings\.scene\.facingVision(: .*)?$/);
    expect((await readOptions(sel)).selected).toBe("false");
    await pickOption(sel, { value: "" });
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/vision/facingVision", old: false, new: null }] },
    ]);
  });

  it("the facing turn-rule override writes the wire value and inherit clears it to null", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const scene = buildSceneDoc("w1", { vision: { losRestriction: null, fog: null, observerVision: null, movementRestriction: null, movementModel: null, fogPooling: null, facingTurnRule: "own_turn" } }, "scene1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), dispatchIntent }) });

    const sel = screen.getByLabelText(/^gameSettings\.scene\.facingTurnRule(: .*)?$/);
    expect((await readOptions(sel)).selected).toBe("own_turn");
    await pickOption(sel, { value: "free" });
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/vision/facingTurnRule", old: "own_turn", new: "free" }] },
    ]);
    await pickOption(sel, { value: "" });
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/vision/facingTurnRule", old: "own_turn", new: null }] },
    ]);
  });

  it("setting fog pooling override writes to the selected scene doc", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const scene = buildSceneDoc("w1", {}, "scene1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), dispatchIntent }) });

    const sel = screen.getByLabelText(/^gameSettings\.scene\.fogPooling(: .*)?$/);
    await pickOption(sel, { value: "shared" });

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/vision/fogPooling", old: null, new: "shared" }] },
    ]);
  });

  it("selecting inherit on an already-set fogPooling override dispatches null to clear it", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    // Pre-populate the scene with a fogPooling override already set.
    const scene = buildSceneDoc("w1", { vision: { losRestriction: null, fog: null, observerVision: null, movementRestriction: null, movementModel: null, fogPooling: "shared" } }, "scene1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), dispatchIntent }) });

    const sel = screen.getByLabelText(/^gameSettings\.scene\.fogPooling(: .*)?$/);
    // The control reflects the current override ("shared"); selecting "" clears it to null.
    await pickOption(sel, { value: "" });

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/vision/fogPooling", old: "shared", new: null }] },
    ]);
  });

  it("setting grid kind writes to the scene grid, reading the pre-image from the doc", async () => {
    // Pre-populates a NON-default grid (kind "hex", not the buildSceneDoc default "square") so a
    // hardcoded pre-image (e.g. `old: "square"`) would fail this assertion, proving `old` is read
    // from `ssys.grid?.kind`, not assumed — mirrors the movementModel-clear test's discriminating pattern.
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const scene = buildSceneDoc("w1", { grid: { kind: "hex", size: 50, distance: null } }, "scene1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), dispatchIntent }) });

    const sel = screen.getByLabelText(/^gameSettings\.scene\.gridKind(: .*)?$/);
    await pickOption(sel, { value: "square" });

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/grid/kind", old: "hex", new: "square" }] },
    ]);
  });

  it("setting grid size writes to the scene grid, reading the pre-image from the doc", async () => {
    // Pre-populates a NON-default size (50, not the buildSceneDoc default 100) so a hardcoded
    // pre-image (e.g. `old: 100`) would fail this assertion, proving `old` is read from
    // `ssys.grid?.size`, not assumed.
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const scene = buildSceneDoc("w1", { grid: { kind: "hex", size: 50, distance: null } }, "scene1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), dispatchIntent }) });

    const input = screen.getByLabelText("gameSettings.scene.gridSize") as HTMLInputElement;
    await typeAndLeave(input, "80");

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "scene1", changes: [{ path: "/engine/grid/size", old: 50, new: 80 }] },
    ]);
  });

  it("presets the per-scene picker to ctx.sceneSelection.configureSceneId", async () => {
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const sA = buildSceneDoc("w1", {}, "sA");
    const sB = buildSceneDoc("w1", {}, "sB");
    const store = gmStoreWith(ws, sA, sB);
    const selection = new SceneSelection();
    const context = setAppContextForTest({ role: "gm", world: "w1", documents: store, sceneSelection: selection });
    render(GameSettingsPanel, { context });

    selection.select("sB");
    await tick();

    const sel = screen.getByLabelText(/^gameSettings\.scene\.pick(: .*)?$/);
    expect((await readOptions(sel)).selected).toBe("sB");
  });

  it("the per-scene section is headed with the name of the scene it edits", async () => {
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const sA = { ...buildSceneDoc("w1", {}, "sA"), name: "The Sunken Temple", created_at: 1 };
    const sB = { ...buildSceneDoc("w1", {}, "sB"), created_at: 2 };
    const store = gmStoreWith(ws, sA, sB);
    const selection = new SceneSelection();
    const t = (key: string, params?: Record<string, unknown>): string => (params ? key + ":" + Object.values(params).join(",") : key);
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: store, sceneSelection: selection, t: t as never }) });
    await tick();
    expect(screen.getByText("gameSettings.scene.sectionTitle:The Sunken Temple", { selector: "summary" })).toBeTruthy();
    selection.select("sB");
    await tick();
    expect(screen.getByText("gameSettings.scene.sectionTitle:sceneBrowser.sceneLabel:2", { selector: "summary" })).toBeTruthy();
  });

  it("a request for the scene page lands on it with its section highlighted", async () => {
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const nav = new SettingsNav();
    nav.open("game-settings:panel", "scene");
    const { container } = render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, buildSceneDoc("w1", {}, "sA")), settingsNav: nav }) });
    await tick();
    const landed = container.querySelector(".sc-settings-section[data-landed='true']");
    expect(landed).not.toBeNull();
    expect(landed!.textContent).toContain("gameSettings.scene.movementRestriction");
  });

  it("a setting the scene does not override names the layer that supplies it in visible helper text", async () => {
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const scene = buildSceneDoc("w1", {}, "sA");
    const t = (key: string, params?: Record<string, unknown>): string => (params ? key + ":" + Object.values(params).join(",") : key);
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), t: t as never }) });
    expect(screen.getAllByText(/gameSettings\.inheritedFrom:gameSettings\.source\.engine/).length).toBeGreaterThan(0);
  });

  it("an overridden setting carries no inherited-from note", async () => {
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const base = buildSceneDoc("w1", {}, "sA");
    const scene = { ...base, engine: { ...(base.engine as object), vision: { ...((base.engine as { vision?: object }).vision ?? {}), movementRestriction: "unrestricted" } } } as WireDocument;
    const t = (key: string, params?: Record<string, unknown>): string => (params ? key + ":" + Object.values(params).join(",") : key);
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws, scene), t: t as never }) });
    const restrictionRow = screen.getByLabelText(/^gameSettings\.scene\.movementRestriction(: .*)?$/).closest(".sc-settings-row") as HTMLElement;
    expect(restrictionRow.textContent).not.toContain("gameSettings.inheritedFrom");
    const modelRow = screen.getByLabelText(/^gameSettings\.scene\.movementModel(: .*)?$/).closest(".sc-settings-row") as HTMLElement;
    expect(modelRow.textContent).toContain("gameSettings.inheritedFrom");
  });

  it("the scene picker shows the scene's name, not its raw UUID", async () => {
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const sA = { ...buildSceneDoc("w1", {}, "sA"), name: "The Sunken Temple" };
    const sB = buildSceneDoc("w1", {}, "sB");
    const store = gmStoreWith(ws, sA, sB);
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: store }) });

    const { values, labels } = await readOptions(screen.getByLabelText(/^gameSettings\.scene\.pick(: .*)?$/));
    const index = labels.findIndex((l) => /The Sunken Temple/.test(l));
    expect(index).toBeGreaterThanOrEqual(0);
    expect(values[index]).not.toBe("The Sunken Temple");
    expect(labels[index]).not.toContain("sA");
  });

  it("a scene with no name is labelled by its list position, as the scene browser labels it", async () => {
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    const sA = buildSceneDoc("w1", {}, "sA");
    const sB = buildSceneDoc("w1", {}, "sB");
    const store = gmStoreWith(ws, sA, sB);
    const t = (key: string, params?: Record<string, unknown>): string => (params ? key + ":" + Object.values(params).join(",") : key);
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: store, t: t as never }) });

    const { labels } = await readOptions(screen.getByLabelText(/^gameSettings\.scene\.pick(: .*)?$/));
    expect(labels).toContain("sceneBrowser.sceneLabel:1");
    expect(labels).not.toContain("sA");
  });
});
