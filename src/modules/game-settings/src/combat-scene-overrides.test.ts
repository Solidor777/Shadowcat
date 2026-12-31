import { describe, it, expect, vi } from "vitest";
import { tick } from "svelte";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest, pickOption, readOptions } from "@shadowcat/ui-kit/test";
import { DocumentStore, buildSceneDoc, type CombatDefaults, type WireDocument } from "@shadowcat/core";
import GameSettingsPanel from "./GameSettingsPanel.svelte";
import { buildWorldSettingsDoc, buildResourceRegistryDoc } from "@shadowcat/core/test";

// Suppress listAssets fetch: the panel's dice-sound picker calls listAssets in an $effect
// which hits /api/... in jsdom.
vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return {
    ...actual,
    listAssets: vi.fn().mockResolvedValue([]),
  };
});

function storeWith(...docs: WireDocument[]): DocumentStore {
  const s = new DocumentStore();
  s.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: docs.map((doc) => ({ op: "create", doc })) });
  return s;
}

function ws(combat: CombatDefaults | null = null): WireDocument {
  return buildWorldSettingsDoc("w1", combat ? { combat } : {}, "ws1");
}

function scene(combat: CombatDefaults | null = null): WireDocument {
  return buildSceneDoc("w1", combat ? { combat } : {}, "s1");
}

describe("CombatSceneOverrides (per-scene chain editor)", () => {
  it("selecting an interpretation override dispatches a whole-object write with the raw pre-image", async () => {
    const dispatchIntent = vi.fn();
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws(), scene({ enforcement: "warn" })), dispatchIntent }) });
    const sel = screen.getByLabelText(/^gameSettings\.combat\.scene\.interpretation(: .*)?$/);
    await pickOption(sel, { value: "spaces" });
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "s1", changes: [{ path: "/engine/combat", old: { enforcement: "warn" }, new: { enforcement: "warn", interpretation: "spaces" } }] },
    ]);
  });

  it("selecting Inherit removes the key, collapsing to null when it was the last authored leaf", async () => {
    const dispatchIntent = vi.fn();
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws(), scene({ interpretation: "spaces" })), dispatchIntent }) });
    const sel = screen.getByLabelText(/^gameSettings\.combat\.scene\.interpretation(: .*)?$/);
    await pickOption(sel, { value: "__inherit" });
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "s1", changes: [{ path: "/engine/combat", old: { interpretation: "spaces" }, new: null }] },
    ]);
  });

  it("movementResource: selecting None writes null; selecting Inherit removes the key", async () => {
    const dispatchIntent = vi.fn();
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws(), scene({ movementResource: "gold" })), dispatchIntent }) });
    const sel = screen.getByLabelText(/^gameSettings\.combat\.scene\.movementResource(: .*)?$/);
    await pickOption(sel, { value: "__none" });
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "s1", changes: [{ path: "/engine/combat", old: { movementResource: "gold" }, new: { movementResource: null } }] },
    ]);
    await pickOption(sel, { value: "__inherit" });
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "s1", changes: [{ path: "/engine/combat", old: { movementResource: "gold" }, new: null }] },
    ]);
  });

  it("the expiry-note override writes the chosen audience onto the scene and reports the scene tier", async () => {
    const dispatchIntent = vi.fn();
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws({ expiryNotice: "visible" }), scene({ expiryNotice: "gm_only" })), dispatchIntent }) });
    expect(screen.getByRole("button", { name: "Reset gameSettings.combat.scene.expiryNotice" })).toBeTruthy();
    const sel = screen.getByLabelText(/^gameSettings\.combat\.scene\.expiryNotice(: .*)?$/);
    expect((await readOptions(sel)).selected).toBe("gm_only");
    await pickOption(sel, { value: "__inherit" });
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "s1", changes: [{ path: "/engine/combat", old: { expiryNotice: "gm_only" }, new: null }] },
    ]);
  });

  it("the Effect timing override writes the chosen link onto the scene", async () => {
    const dispatchIntent = vi.fn();
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws(), scene()), dispatchIntent }) });
    await pickOption(screen.getByLabelText(/^gameSettings\.combat\.scene\.effectLink(: .*)?$/), { value: "initiative" });
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "s1", changes: [{ path: "/engine/combat", old: null, new: { effectLink: "initiative" } }] },
    ]);
  });

  it("the movement-resource select lists the resource registry's keys", async () => {
    const store = storeWith(ws(), scene(), buildResourceRegistryDoc("w1", { gold: { name: "Gold", order: 0, binding: { kind: "mirror", value: 0 } } }));
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: store, dispatchIntent: vi.fn() }) });
    const sel = screen.getByLabelText(/^gameSettings\.combat\.scene\.movementResource(: .*)?$/);
    expect(sel.getAttribute("aria-haspopup")).toBe("listbox");
    expect((await readOptions(sel)).values).toContain("gold");
  });

  it("a lifecycle field of \"1\" writes the number 1", async () => {
    const dispatchIntent = vi.fn();
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws(), scene()), dispatchIntent }) });
    const input = screen.getByLabelText("gameSettings.combat.scene.onCombatEnd") as HTMLInputElement;
    await fireEvent.change(input, { target: { value: "1" } });
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "s1", changes: [{ path: "/engine/combat", old: null, new: { effectLifecycle: { onCombatEnd: 1 } } }] },
    ]);
  });

  it("an invalid lifecycle formula shows the inline error and writes nothing", async () => {
    const dispatchIntent = vi.fn();
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws(), scene()), dispatchIntent }) });
    const input = screen.getByLabelText("gameSettings.combat.scene.onCombatEnd") as HTMLInputElement;
    await fireEvent.change(input, { target: { value: "1 +" } });
    expect(dispatchIntent).not.toHaveBeenCalled();
    expect(screen.getByText("gameSettings.resources.invalid")).toBeTruthy();
  });

  it("a scene override shows its reset arrow, and the effective-rules summary in CombatSettings follows it", async () => {
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws(), scene({ enforcement: "hard" })), dispatchIntent: vi.fn() }) });
    expect(screen.getByRole("button", { name: "Reset gameSettings.combat.scene.enforcement" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reset gameSettings.combat.scene.interpretation" })).toBeNull();
    const cell = screen.getByTestId("gameSettings:combat-effective-combat.enforcement");
    expect(cell.textContent).toBe("gameSettings.combat.enforcement.hard");
  });

  it("the reset arrow and the effective-rules summary react to a scene override written after mount", async () => {
    // Mounted with NO scene override — both readouts must move once the override lands through
    // the shared store, not only reflect whatever was present at first render.
    const store = storeWith(ws(), scene());
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: store, dispatchIntent: vi.fn() }) });
    expect(screen.queryByRole("button", { name: "Reset gameSettings.combat.scene.enforcement" })).toBeNull();
    const cell = screen.getByTestId("gameSettings:combat-effective-combat.enforcement");
    expect(cell.textContent).not.toBe("gameSettings.combat.enforcement.hard");

    store.applyCommand({
      seq: 2, world_id: "w1", author: "a", ts: 1,
      ops: [{ op: "update", doc_id: "s1", changes: [{ path: "/engine/combat", old: null, new: { enforcement: "hard" } }] }],
    });
    await tick();

    expect(screen.getByRole("button", { name: "Reset gameSettings.combat.scene.enforcement" })).toBeTruthy();
    expect(cell.textContent).toBe("gameSettings.combat.enforcement.hard");
  });

  it("CombatSceneOverrides' resolved movement resource reacts to a WORLD-tier write with no scene override at all", async () => {
    // Isolates `prov`'s OWN `ctx.documents` subscription from the scene document's identity
    // change: the scene document here is never touched, so a reactivity path that only follows
    // the `scene` prop (as a scene-tier edit incidentally does, via `GameSettingsPanel`'s own
    // reactive `scene` derived re-deriving a fresh reference) would NOT catch a missing
    // subscription here — only `prov`'s own `subscribe()` call does.
    const store = storeWith(ws(), scene(), buildResourceRegistryDoc("w1", { gold: { name: "Gold", order: 0, binding: { kind: "mirror", value: 0 } } }));
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: store, dispatchIntent: vi.fn() }) });
    const sel = screen.getByLabelText(/^gameSettings\.combat\.scene\.movementResource(: .*)?$/);
    expect((await readOptions(sel)).selected).toBe("__inherit");

    store.applyCommand({
      seq: 2, world_id: "w1", author: "a", ts: 1,
      ops: [{ op: "update", doc_id: "ws1", changes: [{ path: "/engine/combat", old: null, new: { movementResource: "gold" } }] }],
    });
    await tick();

    expect((await readOptions(sel)).selected).toBe("gold");
  });
});
