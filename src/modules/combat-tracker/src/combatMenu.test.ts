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
  return { update: vi.fn(), clear: vi.fn(), reroll: vi.fn(), remove: vi.fn(), group: vi.fn() };
}

describe("combatMenuItems", () => {
  it("gives a GM all four entries, in order, each with its icon", () => {
    const items = combatMenuItems(row(), { gm: true, owner: true, isTurn: false, hasGroups: false }, actions());
    expect(items.map((i) => [i.id, i.icon])).toEqual([
      ["update", "pencil"],
      ["clear", "eraser"],
      ["reroll", "dice"],
      ["remove", "trash"],
    ]);
    expect(items[3].danger).toBe(true);
  });

  it("gives an owner Update and Re-roll only", () => {
    const items = combatMenuItems(row(), { gm: false, owner: true, isTurn: false, hasGroups: false }, actions());
    expect(items.map((i) => i.id)).toEqual(["update", "reroll"]);
  });

  it("gives anyone else no entries", () => {
    expect(combatMenuItems(row(), { gm: false, owner: false, isTurn: false, hasGroups: false }, actions())).toEqual([]);
  });

  it("disables Remove on the current turn and leaves the other entries live", () => {
    const items = combatMenuItems(row(), { gm: true, owner: true, isTurn: true, hasGroups: false }, actions());
    expect(items.find((i) => i.id === "remove")?.disabled).toBe(true);
    expect(items.filter((i) => i.id !== "remove").every((i) => !i.disabled)).toBe(true);
  });

  it("runs the matching action for each entry", () => {
    const act = actions();
    for (const item of combatMenuItems(row(), { gm: true, owner: true, isTurn: false, hasGroups: false }, act)) item.action();
    expect(act.update).toHaveBeenCalledTimes(1);
    expect(act.clear).toHaveBeenCalledTimes(1);
    expect(act.reroll).toHaveBeenCalledTimes(1);
    expect(act.remove).toHaveBeenCalledTimes(1);
  });

  it("gives a GM only Remove for an event row, which has no sheet and no initiative", () => {
    const items = combatMenuItems(row("event"), { gm: true, owner: true, isTurn: false, hasGroups: false }, actions());
    expect(items.map((i) => i.id)).toEqual(["remove"]);
  });

  it("gives a GM a Group entry only while the combat has a group, and never an owner or a bystander", () => {
    const withGroups = { owner: true, isTurn: false, hasGroups: true };
    const act = actions();
    const gm = combatMenuItems(row(), { gm: true, ...withGroups }, act);
    expect(gm.map((i) => i.id)).toEqual(["update", "clear", "reroll", "group", "remove"]);
    gm.find((i) => i.id === "group")?.action();
    expect(act.group).toHaveBeenCalledTimes(1);
    expect(combatMenuItems(row(), { gm: false, ...withGroups }, actions()).map((i) => i.id)).toEqual(["update", "reroll"]);
  });
});
