// The combat commands at the agent door. Each test runs a combat of its own on a scene of its own, since
// a combat that starts pauses the other one on its scene. The server lets a person give 30 combat
// commands a minute, so a test starts its combat only when it has to, and the tests that set a turn or an
// order have a server of their own.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUuid } from "../../uuid";
import { buildCombatDoc, buildCombatantDoc, buildSceneDoc, buildTokenDoc, newCombatEngine, type CombatantEngine, type CombatEngine } from "../../scene-docs";
import { startToolWorld, type ToolWorld } from "./support";

/** Starts a server whose combatants have movement to spend. */
async function movementWorld(): Promise<ToolWorld> {
  const world = await startToolWorld();
  const [registry] = await world.all("resource-registry");
  const { resources } = registry.engine as { resources: unknown };
  const recover = { turn_start: 0, turn_end: 0, round_start: 0, round_end: 0 };
  const movement = { name: "Movement", order: 0, binding: { kind: "tracked", max: 30, recover } };
  await world.change(registry.id, "/engine/resources", resources, { movement });
  return world;
}

let w: ToolWorld;
/** The server of the tests that set a turn or an order. */
let own: ToolWorld;
beforeAll(async () => {
  [w, own] = await Promise.all([movementWorld(), movementWorld()]);
});
afterAll(() => Promise.all([w?.stop(), own?.stop()]));

/** A combat with two combatants. */
interface Fight {
  /** The combat's id. */
  combat_id: string;
  /** The combatant with the higher initiative. */
  first: string;
  /** The other one. */
  second: string;
}

/** Makes a combat that has not begun. */
async function fight(at: ToolWorld = w): Promise<Fight> {
  const [scene, combat_id, first, second] = [randomUuid(), randomUuid(), randomUuid(), randomUuid()];
  const token = buildTokenDoc(at.world, scene, { x: 50, y: 50, w: 100, h: 100, rotation: 0, visual: null, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false });
  const combatant = (id: string, initiative: number): ReturnType<typeof buildCombatantDoc> => {
    const kind: CombatantEngine["kind"] = { type: "actor", token_id: token.id, actor_id: null };
    const resources = { movement: { current: 30 } };
    const engine: CombatantEngine = { kind, initiative, tiebreak: 0, defeated: false, group: null, resources };
    return buildCombatantDoc(at.world, combat_id, engine, { id });
  };
  const engine: CombatEngine = { ...newCombatEngine(scene), order: [first, second] };
  await at.create(buildSceneDoc(at.world, {}, scene), token, buildCombatDoc(at.world, engine, combat_id));
  await at.create(combatant(first, 10), combatant(second, 5));
  return { combat_id, first, second };
}

/** Makes a combat and starts it. */
async function running(at: ToolWorld = w): Promise<Fight> {
  const made = await fight(at);
  await at.agent.call("combat_start", { combat_id: made.combat_id });
  return made;
}

/** The state of a combat as it is now. */
const state = (of: Fight, at: ToolWorld = w): Promise<CombatEngine> => at.engine<CombatEngine>(of.combat_id);

describe("tool combat_start", () => {
  it("does: begins with the first combatant", async () => {
    const f = await fight();
    await w.agent.call("combat_start", { combat_id: f.combat_id });
    expect(await state(f)).toMatchObject({ active: true, round: 1, turn: f.first });
  });

  it("refuses: a combat that does not exist", async () => {
    const refused = await w.agent.refuse("combat_start", { combat_id: randomUuid() });
    expect(refused.reason).toBe("not_found");
  });
});

describe("tool combat_advance", () => {
  it("does: gives the turn to the next combatant", async () => {
    const f = await running();
    await w.agent.call("combat_advance", { combat_id: f.combat_id });
    expect(await state(f)).toMatchObject({ round: 1, turn: f.second });
  });

  it("refuses: a combat that is not running", async () => {
    const f = await fight();
    const refused = await w.agent.refuse("combat_advance", { combat_id: f.combat_id });
    expect(refused.reason).toBe("not_running");
  });
});

describe("tool combat_advance_round", () => {
  it("does: begins the next round", async () => {
    const f = await running();
    await w.agent.call("combat_advance_round", { combat_id: f.combat_id });
    expect(await state(f)).toMatchObject({ round: 2, turn: f.first });
  });

  it("refuses: a combat that is not running", async () => {
    const f = await fight();
    const refused = await w.agent.refuse("combat_advance_round", { combat_id: f.combat_id });
    expect(refused.reason).toBe("not_running");
  });
});

describe("tool combat_pause", () => {
  it("does: stops the clock and keeps the turn", async () => {
    const f = await running();
    await w.agent.call("combat_pause", { combat_id: f.combat_id });
    expect(await state(f)).toMatchObject({ active: false, round: 1, turn: f.first });
  });

  it("refuses: a combat that is not running", async () => {
    const f = await fight();
    const refused = await w.agent.refuse("combat_pause", { combat_id: f.combat_id });
    expect(refused.reason).toBe("not_running");
  });
});

describe("tool combat_end", () => {
  it("does: deletes the combat and its combatants", async () => {
    const f = await fight();
    await w.agent.call("combat_end", { combat_id: f.combat_id });
    expect([await w.read(f.combat_id), await w.read(f.first)]).toEqual([undefined, undefined]);
  });

  it("refuses: a combat that does not exist", async () => {
    const refused = await w.agent.refuse("combat_end", { combat_id: randomUuid() });
    expect(refused.reason).toBe("not_found");
  });
});

describe("tool combat_rewind", () => {
  it("does: goes back one turn", async () => {
    const f = await running();
    await w.agent.call("combat_advance", { combat_id: f.combat_id });
    await w.agent.call("combat_rewind", { combat_id: f.combat_id });
    expect(await state(f)).toMatchObject({ round: 1, turn: f.first });
  });

  it("refuses: to go back before the first turn", async () => {
    const f = await running();
    const refused = await w.agent.refuse("combat_rewind", { combat_id: f.combat_id });
    expect(refused.reason).toBe("invalid");
  });
});

describe("tool combat_rewind_round", () => {
  it("does: goes back to the first turn of the round", async () => {
    const f = await running();
    await w.agent.call("combat_advance", { combat_id: f.combat_id });
    await w.agent.call("combat_rewind_round", { combat_id: f.combat_id });
    expect(await state(f)).toMatchObject({ round: 1, turn: f.first });
  });

  it("refuses: to go back before the first turn", async () => {
    const f = await running();
    const refused = await w.agent.refuse("combat_rewind_round", { combat_id: f.combat_id });
    expect(refused.reason).toBe("invalid");
  });
});

describe("tool combat_sort", () => {
  it("does: puts the higher initiative first", async () => {
    const f = await fight();
    await w.change(f.combat_id, "/engine/order", [f.first, f.second], [f.second, f.first]);
    await w.agent.call("combat_sort", { combat_id: f.combat_id });
    expect((await state(f)).order).toEqual([f.first, f.second]);
  });

  it("refuses: a combat that does not exist", async () => {
    const refused = await w.agent.refuse("combat_sort", { combat_id: randomUuid() });
    expect(refused.reason).toBe("not_found");
  });
});

describe("tool combat_set_turn", () => {
  it("does: gives the turn to the named combatant", async () => {
    const f = await running(own);
    await own.agent.call("combat_set_turn", { combat_id: f.combat_id, combatant_id: f.second });
    expect(await state(f, own)).toMatchObject({ round: 1, turn: f.second, order: [f.first, f.second] });
  });

  it("refuses: the one who already has the turn", async () => {
    const f = await running(own);
    const input = { combat_id: f.combat_id, combatant_id: f.first };
    expect((await own.agent.refuse("combat_set_turn", input)).reason).toBe("invalid");
  });
});

describe("tool combat_set_order", () => {
  it("does: writes the order given", async () => {
    const f = await fight(own);
    await own.agent.call("combat_set_order", { combat_id: f.combat_id, order: [f.second, f.first] });
    expect((await state(f, own)).order).toEqual([f.second, f.first]);
  });

  it("refuses: an order that leaves a combatant out", async () => {
    const f = await fight(own);
    const input = { combat_id: f.combat_id, order: [f.second] };
    expect((await own.agent.refuse("combat_set_order", input)).reason).toBe("invalid");
  });
});

describe("tool combat_roll", () => {
  it("does: sets the initiative and posts the roll", async () => {
    const f = await fight();
    const before = (await w.all("message")).length;
    const rolls = [{ combatant_id: f.second, notation: "1d4+50" }];
    await w.agent.call("combat_roll", { combat_id: f.combat_id, channel: "general", rolls });
    expect((await w.engine<CombatantEngine>(f.second)).initiative).toBeGreaterThan(50);
    expect((await state(f)).order).toEqual([f.second, f.first]);
    expect((await w.all("message")).length).toBe(before + 1);
  });

  it("refuses: dice that cannot be read", async () => {
    const f = await fight();
    const rolls = [{ combatant_id: f.first, notation: "1d" }];
    const refused = await w.agent.refuse("combat_roll", { combat_id: f.combat_id, channel: "general", rolls });
    expect(refused.reason).toBe("invalid");
  });
});

describe("tool combat_resource", () => {
  /** The movement a combatant has left. */
  const left = async (id: string): Promise<number | undefined> =>
    (await w.engine<CombatantEngine>(id)).resources.movement?.current;

  it("does: takes an amount away", async () => {
    const f = await fight();
    const op = { kind: "delta", amount: -10 };
    await w.agent.call("combat_resource", { combat_id: f.combat_id, combatant_id: f.first, resource: "movement", op });
    expect(await left(f.first)).toBe(20);
  });

  it("refuses: a resource the combatant does not have", async () => {
    const f = await fight();
    const input = { combat_id: f.combat_id, combatant_id: f.first, resource: "luck", op: { kind: "set", value: 1 } };
    expect((await w.agent.refuse("combat_resource", input)).reason).toBe("not_found");
  });
});
