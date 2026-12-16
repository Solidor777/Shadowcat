import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest, pickOption, readOptions } from "@shadowcat/ui-kit/test";
import { i18n } from "@shadowcat/ui-kit";
import { DocumentStore, deterministicId, SYSTEM_DEFAULTS_DOC_TYPE, type WireDocument } from "@shadowcat/core";
import GameSettingsPanel from "./GameSettingsPanel.svelte";
import { buildWorldSettingsDoc, buildSystemDefaultsDoc } from "@shadowcat/core/test";

// Suppress listAssets fetch: the panel's dice-sound picker calls listAssets in an $effect
// which hits /api/... in jsdom.
vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return {
    ...actual,
    listAssets: vi.fn().mockResolvedValue([]),
  };
});

function gmStoreWith(...docs: WireDocument[]) {
  const s = new DocumentStore();
  s.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: docs.map((doc) => ({ op: "create", doc })) });
  return s;
}

describe("world defaults editor", () => {
  it("changing movement restriction dispatches a JSON-pointer update", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws), dispatchIntent }) });

    const sel = screen.getByLabelText(/^gameSettings\.movementRestriction(: .*)?$/);
    await pickOption(sel, { value: "revealed" });

    // The seeded doc is the empty overlay: the leaf's stored pre-image is
    // genuinely absent, so OCC's `old` is null even though the DISPLAYED
    // effective value was the engine default.
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "ws1", changes: [{ path: "/engine/scene/movementRestriction", old: null, new: "revealed" }] },
    ]);
  });

  it("changing diagonal rule dispatches the pathfinding pointer", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws), dispatchIntent }) });
    const sel = screen.getByLabelText(/^gameSettings\.diagonalRule(: .*)?$/);
    await pickOption(sel, { value: "alternating" });
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "ws1", changes: [{ path: "/engine/pathfinding/diagonalRule", old: null, new: "alternating" }] },
    ]);
  });

  // Insurance: pins the panel's rendered option VALUES to the exact `DiagonalRule` wire strings
  // (the ts-rs-generated union). A drift here (a variant added to the server enum but not the
  // panel, or vice versa) must fail loudly rather than silently omit an option.
  it("diagonal rule select exposes exactly the DiagonalRule wire strings", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws), dispatchIntent }) });
    const sel = screen.getByLabelText(/^gameSettings\.diagonalRule(: .*)?$/);
    expect(sel.getAttribute("aria-haspopup")).toBe("listbox");
    expect((await readOptions(sel)).values).toEqual([
      "chebyshev", "alternating", "euclidean", "manhattan", "approximate", "orthogonal",
    ]);
  });

  it("changing movement model dispatches a JSON-pointer update", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws), dispatchIntent }) });

    const sel = screen.getByLabelText(/^gameSettings\.movementModel(: .*)?$/);
    await pickOption(sel, { value: "continuous" });

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "ws1", changes: [{ path: "/engine/scene/movementModel", old: null, new: "continuous" }] },
    ]);
  });

  it("the facing-vision switch is off by default and the turn rule defaults to free; each writes the raw stored old", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws), dispatchIntent }) });

    const box = screen.getByLabelText("gameSettings.facingVision") as HTMLInputElement;
    expect(box.checked).toBe(false);
    await fireEvent.click(box);
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "ws1", changes: [{ path: "/engine/scene/facingVision", old: null, new: true }] },
    ]);

    const rule = screen.getByLabelText(/^gameSettings\.facingTurnRule(: .*)?$/);
    expect((await readOptions(rule)).selected).toBe("free");
    await pickOption(rule, { value: "own_turn" });
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "ws1", changes: [{ path: "/engine/scene/facingTurnRule", old: null, new: "own_turn" }] },
    ]);
  });

  it("the auto-rotate toggle is off by default and writes the raw stored old on change", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws), dispatchIntent }) });

    const box = screen.getByLabelText("gameSettings.autoRotateTokens") as HTMLInputElement;
    expect(box.checked).toBe(false);
    await fireEvent.click(box);

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "ws1", changes: [{ path: "/engine/scene/autoRotateTokens", old: null, new: true }] },
    ]);
  });
});

// The reset button's accessible name carries the setting it resets, which only the catalog-backed
// `t` renders (the fixture's identity-echo `t` drops interpolation params).
const t = (k: string, p?: Parameters<typeof i18n.t>[1]) => i18n.t(k, p);

describe("world defaults reset arrows", () => {
  /** The system-defaults document that sets the movement restriction to `revealed`. */
  const systemDefaults = () =>
    buildSystemDefaultsDoc("w1", { scene: { movementRestriction: "revealed" } }, deterministicId("w1", SYSTEM_DEFAULTS_DOC_TYPE));

  it("draws no source line under any world default", () => {
    const ws = buildWorldSettingsDoc("w1", { scene: { movementRestriction: "unrestricted", fog: true } }, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(systemDefaults(), ws), dispatchIntent: vi.fn(), t }) });
    expect(document.querySelectorAll('[data-testid^="provenance:scene."], [data-testid^="provenance:pathfinding."], [data-testid^="provenance:animation."]')).toHaveLength(0);
  });

  it("shows no reset arrow when the world value equals the default it would reset to", () => {
    const ws = buildWorldSettingsDoc("w1", { scene: { movementRestriction: "revealed" } }, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(systemDefaults(), ws), dispatchIntent: vi.fn(), t }) });
    expect(screen.queryByRole("button", { name: "Reset Restriction" })).toBeNull();
  });

  it("shows a reset arrow for a differing world value and clicking it clears the leaf", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", { scene: { movementRestriction: "unrestricted" } }, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(systemDefaults(), ws), dispatchIntent, t }) });
    await fireEvent.click(screen.getByRole("button", { name: "Reset Restriction" }));
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "ws1", changes: [{ path: "/engine/scene/movementRestriction", old: "unrestricted", new: null }] },
    ]);
  });
});
