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

describe("CombatSettings (world chain editor)", () => {
  it("selecting an interpretation dispatches a whole-object write with the raw pre-image", async () => {
    const dispatchIntent = vi.fn();
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws({ enforcement: "warn" })), dispatchIntent }) });
    const sel = screen.getByLabelText(/^gameSettings\.combat\.interpretation(: .*)?$/);
    await pickOption(sel, { value: "spaces" });
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "ws1", changes: [{ path: "/engine/combat", old: { enforcement: "warn" }, new: { enforcement: "warn", interpretation: "spaces" } }] },
    ]);
  });

  it("selecting Inherit removes the key, collapsing to null when it was the last authored leaf", async () => {
    const dispatchIntent = vi.fn();
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws({ interpretation: "spaces" })), dispatchIntent }) });
    const sel = screen.getByLabelText(/^gameSettings\.combat\.interpretation(: .*)?$/);
    await pickOption(sel, { value: "__inherit" });
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "ws1", changes: [{ path: "/engine/combat", old: { interpretation: "spaces" }, new: null }] },
    ]);
  });

  it("selecting Inherit when other leaves remain keeps the object, minus that key", async () => {
    const dispatchIntent = vi.fn();
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws({ interpretation: "spaces", enforcement: "hard" })), dispatchIntent }) });
    const sel = screen.getByLabelText(/^gameSettings\.combat\.interpretation(: .*)?$/);
    await pickOption(sel, { value: "__inherit" });
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "ws1", changes: [{ path: "/engine/combat", old: { interpretation: "spaces", enforcement: "hard" }, new: { enforcement: "hard" } }] },
    ]);
  });

  it("movementResource: selecting None writes null; selecting Inherit removes the key", async () => {
    const dispatchIntent = vi.fn();
    const store = storeWith(ws({ movementResource: "gold" }));
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: store, dispatchIntent }) });
    const sel = screen.getByLabelText(/^gameSettings\.combat\.movementResource(: .*)?$/);
    await pickOption(sel, { value: "__none" });
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "ws1", changes: [{ path: "/engine/combat", old: { movementResource: "gold" }, new: { movementResource: null } }] },
    ]);
    await pickOption(sel, { value: "__inherit" });
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "ws1", changes: [{ path: "/engine/combat", old: { movementResource: "gold" }, new: null }] },
    ]);
  });

  it("the movement-resource select lists the resource registry's keys", async () => {
    const store = storeWith(ws(), buildResourceRegistryDoc("w1", { gold: { name: "Gold", order: 0, binding: { kind: "mirror", value: 0 } } }));
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: store, dispatchIntent: vi.fn() }) });
    const sel = screen.getByLabelText(/^gameSettings\.combat\.movementResource(: .*)?$/);
    expect(sel.getAttribute("aria-haspopup")).toBe("listbox");
    expect((await readOptions(sel)).values).toContain("gold");
  });

  it("a lifecycle field of \"1\" writes the number 1", async () => {
    const dispatchIntent = vi.fn();
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws()), dispatchIntent }) });
    const input = screen.getByLabelText("gameSettings.combat.onCombatEnd") as HTMLInputElement;
    await fireEvent.change(input, { target: { value: "1" } });
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "ws1", changes: [{ path: "/engine/combat", old: null, new: { effectLifecycle: { onCombatEnd: 1 } } }] },
    ]);
  });

  it("an invalid lifecycle formula shows the inline error and writes nothing", async () => {
    const dispatchIntent = vi.fn();
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws()), dispatchIntent }) });
    const input = screen.getByLabelText("gameSettings.combat.onCombatEnd") as HTMLInputElement;
    await fireEvent.change(input, { target: { value: "1 +" } });
    expect(dispatchIntent).not.toHaveBeenCalled();
    expect(screen.getByText("gameSettings.resources.invalid")).toBeTruthy();
  });

  it("a valid formula string writes the trimmed string", async () => {
    const dispatchIntent = vi.fn();
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws()), dispatchIntent }) });
    const input = screen.getByLabelText("gameSettings.combat.onTurnEnd") as HTMLInputElement;
    await fireEvent.change(input, { target: { value: "max(hp, 0)" } });
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "ws1", changes: [{ path: "/engine/combat", old: null, new: { effectLifecycle: { onTurnEnd: "max(hp, 0)" } } }] },
    ]);
  });

  it("the expiry-note select writes the chosen audience and Inherit removes the key", async () => {
    const dispatchIntent = vi.fn();
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws({ expiryNotice: "visible" })), dispatchIntent }) });
    const sel = screen.getByLabelText(/^gameSettings\.combat\.expiryNotice(: .*)?$/);
    await pickOption(sel, { value: "gm_only" });
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "ws1", changes: [{ path: "/engine/combat", old: { expiryNotice: "visible" }, new: { expiryNotice: "gm_only" } }] },
    ]);
    await pickOption(sel, { value: "__inherit" });
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "ws1", changes: [{ path: "/engine/combat", old: { expiryNotice: "visible" }, new: null }] },
    ]);
  });

  it("Effect timing explains itself on its name and writes the chosen link", async () => {
    const dispatchIntent = vi.fn();
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws()), dispatchIntent }) });
    expect(screen.getByText("gameSettings.combat.effectLink", { selector: ".sc-settings-row-label" }).closest("[title]")?.getAttribute("title")).toBe("gameSettings.combat.effectLink.tooltip");
    await pickOption(screen.getByLabelText(/^gameSettings\.combat\.effectLink(: .*)?$/), { value: "initiative" });
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "ws1", changes: [{ path: "/engine/combat", old: null, new: { effectLink: "initiative" } }] },
    ]);
  });

  it("the rule selects name their options instead of showing stored values", async () => {
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws(), buildSceneDoc("w1", {}, "s1")), dispatchIntent: vi.fn() }) });
    for (const [leaf, values] of [["interpretation", ["per_cell", "spaces"]], ["enforcement", ["none", "warn", "hard"]], ["turnControl", ["owner_may_end", "gm_only"]]] as const) {
      for (const sel of [
        screen.getByLabelText(new RegExp(`^gameSettings\\.combat\\.${leaf}(: .*)?$`)),
        screen.getByLabelText(new RegExp(`^gameSettings\\.combat\\.scene\\.${leaf}(: .*)?$`)),
      ]) {
        expect((await readOptions(sel)).labels.slice(1)).toEqual(values.map((v) => `gameSettings.combat.${leaf}.${v}`));
      }
    }
  });

  it("the effective-rules rows show each setting's name and a readable value", () => {
    const scene = buildSceneDoc("w1", {}, "s1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws({ effectLifecycle: { onTurnEnd: "max(hp, 0)" } }), scene), dispatchIntent: vi.fn() }) });
    const row = (path: string): string[] =>
      Array.from(screen.getByTestId("gameSettings:combat-effective-" + path).parentElement!.querySelectorAll("td"), (td) => td.textContent ?? "").slice(0, 2);
    expect(row("combat.enforcement")).toEqual(["gameSettings.combat.enforcement", "gameSettings.combat.enforcement.none"]);
    expect(row("combat.effectCleanup")).toEqual(["gameSettings.combat.effectCleanup", "gameSettings.combat.on"]);
    expect(row("combat.movementResource")).toEqual(["gameSettings.combat.movementResource", "gameSettings.combat.none"]);
    expect(row("combat.effectLink")).toEqual(["gameSettings.combat.effectLink", "gameSettings.combat.effectLink.turn"]);
    expect(row("combat.effectLifecycle.onTurnEnd")).toEqual(["gameSettings.combat.onTurnEnd", "max(hp, 0)"]);
    expect(row("combat.effectLifecycle.onAdvance")).toEqual(["gameSettings.combat.onAdvance", "gameSettings.combat.none"]);
  });

  it("the expiry-note reset arrow and effective-rules row follow the world layer", () => {
    const scene = buildSceneDoc("w1", {}, "s1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws({ expiryNotice: "gm_only" }), scene), dispatchIntent: vi.fn() }) });
    expect(screen.getByRole("button", { name: "Reset gameSettings.combat.expiryNotice" })).toBeTruthy();
    expect(screen.getByTestId("gameSettings:combat-effective-combat.expiryNotice").textContent).toBe("gameSettings.combat.expiryNotice.gm_only");
  });

  it("the effective-rules source column is blank for an engine default and names any other source", () => {
    const scene = buildSceneDoc("w1", {}, "s1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws({ enforcement: "hard" }), scene), dispatchIntent: vi.fn() }) });
    const sourceOf = (path: string): string | undefined =>
      screen.getByTestId("gameSettings:combat-effective-" + path).parentElement!.querySelectorAll("td")[2]?.textContent ?? undefined;
    expect(sourceOf("combat.enforcement")).toBe("gameSettings.source.world");
    expect(sourceOf("combat.interpretation")).toBe("");
  });

  it("the reset arrow appears only for a world leaf", () => {
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws({ enforcement: "hard" })), dispatchIntent: vi.fn() }) });
    expect(screen.getByRole("button", { name: "Reset gameSettings.combat.enforcement" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reset gameSettings.combat.interpretation" })).toBeNull();
  });

  it("the effective-rules summary includes the three effectLifecycle leaves", () => {
    const scene = buildSceneDoc("w1", {}, "s1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws({ effectLifecycle: { onCombatEnd: 1, onTurnEnd: 2, onAdvance: 3 } }), scene), dispatchIntent: vi.fn() }) });
    expect(screen.getByTestId("gameSettings:combat-effective-combat.effectLifecycle.onCombatEnd").textContent).toBe("1");
    expect(screen.getByTestId("gameSettings:combat-effective-combat.effectLifecycle.onTurnEnd").textContent).toBe("2");
    expect(screen.getByTestId("gameSettings:combat-effective-combat.effectLifecycle.onAdvance").textContent).toBe("3");
  });

  it("the effective-rules summary shows every combat leaf resolved for the selected scene", () => {
    const scene = buildSceneDoc("w1", { combat: { enforcement: "warn" } }, "s1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(ws(), scene), dispatchIntent: vi.fn() }) });
    const cell = screen.getByTestId("gameSettings:combat-effective-combat.enforcement");
    expect(cell.textContent).toBe("gameSettings.combat.enforcement.warn");
  });

  it("the effective-rules summary updates through the shared store, reflecting a change made after mount", async () => {
    // Mounted with NO scene override, so the table starts at the system-or-engine baseline —
    // then a world-settings write (the shape a server confirmation applies through the store)
    // lands after mount, and the table must follow it without a remount.
    const scene = buildSceneDoc("w1", {}, "s1");
    const store = storeWith(ws(), scene);
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: store, dispatchIntent: vi.fn() }) });
    const cell = screen.getByTestId("gameSettings:combat-effective-combat.enforcement");
    expect(cell.textContent).not.toBe("gameSettings.combat.enforcement.hard");

    store.applyCommand({
      seq: 2, world_id: "w1", author: "a", ts: 1,
      ops: [{ op: "update", doc_id: "ws1", changes: [{ path: "/engine/combat", old: null, new: { enforcement: "hard" } }] }],
    });
    await tick();

    expect(cell.textContent).toBe("gameSettings.combat.enforcement.hard");
    expect(screen.getByRole("button", { name: "Reset gameSettings.combat.enforcement" })).toBeTruthy();
  });
});
