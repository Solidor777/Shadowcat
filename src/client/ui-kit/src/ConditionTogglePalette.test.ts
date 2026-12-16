import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/svelte";
import { DocumentStore, buildActorDoc, buildTokenFromActor, type WireDocument, type WireOperation } from "@shadowcat/core";
import ConditionTogglePalette from "./ConditionTogglePalette.svelte";
import { TokenSelection } from "./tokenSelection.svelte";
import { setAppContextForTest } from "./__fixtures__/appContextTest";
import { buildConditionRegistryDoc } from "@shadowcat/core/test";

function storeWith(...docs: WireDocument[]): DocumentStore {
  const s = new DocumentStore();
  s.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: docs.map((doc) => ({ op: "create", doc }) as WireOperation) });
  return s;
}

describe("ConditionTogglePalette", () => {
  it("shows each condition's name as text beside its icon", () => {
    const actor = buildActorDoc("w1", "G", { displayName: "G", visual: { kind: "image", asset: "a" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null }, "act1");
    const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
    const store = storeWith(
      buildConditionRegistryDoc("w1", { dead: { name: "Dead", icon: "💀", overlay: false }, prone: { name: "Prone", icon: "🛌", overlay: false } }, "creg1"),
      actor,
      token,
    );
    const tokenSelection = new TokenSelection();
    tokenSelection.set(["tok1"]);
    render(ConditionTogglePalette, { context: setAppContextForTest({ role: "gm", world: "w1", documents: store, tokenSelection, canEdit: () => true }) });
    for (const [name, icon] of [["Dead", "💀"], ["Prone", "🛌"]]) {
      const button = screen.getByRole("button", { name: new RegExp(name) });
      expect(button.textContent).toContain(icon);
      expect(button.textContent).toContain(name);
      expect(button.textContent!.indexOf(icon)).toBeLessThan(button.textContent!.indexOf(name));
    }
  });
});
