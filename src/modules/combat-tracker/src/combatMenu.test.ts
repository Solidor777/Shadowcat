import { describe, it, expect, vi } from "vitest";
import { buildCombatantDoc, type CombatantEngine } from "@shadowcat/core";
import { combatMenuItems, type CombatRowActions } from "./combatMenu";
import type { Row } from "./model";

function row(kind: "actor" | "event" = "actor"): Row {
  const engine: CombatantEngine =
    kind === "actor"
      ? { kind: { type: "actor", token_id: null, actor_id: null }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {} }
      : { kind: { type: "event", lifespan: null, message: null }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {} };
  return { doc: buildCombatantDoc("w1", "c1", engine, { id: "a", name: "a" }), kind, view: null, name: "a", group: null, art: {} };
}

function actions(): CombatRowActions {
  return { setTurn: vi.fn(), update: vi.fn(), clear: vi.fn(), reroll: vi.fn(), remove: vi.fn(), group: vi.fn() };
}

describe("combatMenuItems", () => {
  it("gives a GM all four entries, in order, each with its icon", () => {
    const items = combatMenuItems(row(), { gm: true, owner: true, hasGroups: false, turnRefusal: null }, actions());
    expect(items.map((i) => [i.id, i.icon])).toEqual([
      ["set-turn", "play"],
      ["update", "pencil"],
      ["clear", "eraser"],
      ["reroll", "dice"],
      ["remove", "trash"],
    ]);
    expect(items[4].danger).toBe(true);
  });

  it("gives an owner Update and Re-roll only", () => {
    const items = combatMenuItems(row(), { gm: false, owner: true, hasGroups: false, turnRefusal: null }, actions());
    expect(items.map((i) => i.id)).toEqual(["update", "reroll"]);
  });

  it("gives anyone else no entries", () => {
    expect(combatMenuItems(row(), { gm: false, owner: false, hasGroups: false, turnRefusal: null }, actions())).toEqual([]);
  });

  it("runs the matching action for each entry", () => {
    const act = actions();
    for (const item of combatMenuItems(row(), { gm: true, owner: true, hasGroups: false, turnRefusal: null }, act)) item.action();
    expect(act.setTurn).toHaveBeenCalledTimes(1);
    expect(act.update).toHaveBeenCalledTimes(1);
    expect(act.clear).toHaveBeenCalledTimes(1);
    expect(act.reroll).toHaveBeenCalledTimes(1);
    expect(act.remove).toHaveBeenCalledTimes(1);
  });

  it("gives a GM only Remove for an event row, which has no sheet and no initiative", () => {
    const items = combatMenuItems(row("event"), { gm: true, owner: true, hasGroups: false, turnRefusal: null }, actions());
    expect(items.map((i) => i.id)).toEqual(["remove"]);
  });

  it("greys Set turn with the reason it cannot be chosen", () => {
    const [setTurn] = combatMenuItems(row(), { gm: true, owner: true, hasGroups: false, turnRefusal: "Not running" }, actions());
    expect(setTurn).toMatchObject({ id: "set-turn", disabled: true, reason: "Not running" });
  });

  it("gives a GM a Group entry only while the combat has a group, and never an owner or a bystander", () => {
    const withGroups = { owner: true, hasGroups: true, turnRefusal: null };
    const act = actions();
    const gm = combatMenuItems(row(), { gm: true, ...withGroups }, act);
    expect(gm.map((i) => i.id)).toEqual(["set-turn", "update", "clear", "reroll", "group", "remove"]);
    gm.find((i) => i.id === "group")?.action();
    expect(act.group).toHaveBeenCalledTimes(1);
    expect(combatMenuItems(row(), { gm: false, ...withGroups }, actions()).map((i) => i.id)).toEqual(["update", "reroll"]);
  });
});
