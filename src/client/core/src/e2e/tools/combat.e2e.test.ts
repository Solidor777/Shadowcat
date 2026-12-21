// The combat commands at the agent door. Each test runs a combat of its own on a scene of its own, since
// a combat that starts pauses the other one on its scene. The server lets one key give 30 combat
// commands a minute, so a test starts its combat only when it has to.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUuid } from "../../uuid";
import { buildCombatDoc, buildCombatantDoc, buildSceneDoc, buildTokenDoc, newCombatEngine, type CombatantEngine, type CombatEngine } from "../../scene-docs";
import { startToolWorld, type ToolWorld } from "./support";

let w: ToolWorld;
beforeAll(async () => {
  w = await startToolWorld();
  const [registry] = await w.all("resource-registry");
  const { resources } = registry.engine as { resources: unknown };
  const recover = { turn_start: 0, turn_end: 0, round_start: 0, round_end: 0 };
  const movement = { name: "Movement", order: 0, binding: { kind: "tracked", max: 30, recover } };
  await w.change(registry.id, "/engine/resources", resources, { movement });
});
afterAll(() => w?.stop());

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
async function fight(): Promise<Fight> {
  const [scene, combat_id, first, second] = [randomUuid(), randomUuid(), randomUuid(), randomUuid()];
  const token = buildTokenDoc(w.world, scene, { x: 50, y: 50, w: 100, h: 100, rotation: 0, visual: null, actor_id: null, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false });
  const combatant = (id: string, initiative: number): ReturnType<typeof buildCombatantDoc> => {
    const kind: CombatantEngine["kind"] = { type: "actor", token_id: token.id, actor_id: null };
    const resources = { movement: { current: 30 } };
    const engine: CombatantEngine = { kind, initiative, tiebreak: 0, defeated: false, group: null, resources };
    return buildCombatantDoc(w.world, combat_id, engine, { id });
  };
  const engine: CombatEngine = { ...newCombatEngine(scene), order: [first, second] };
  await w.create(buildSceneDoc(w.world, {}, scene), token, buildCombatDoc(w.world, engine, combat_id));
  await w.create(combatant(first, 10), combatant(second, 5));
  return { combat_id, first, second };
}

/** Makes a combat and starts it. */
async function running(): Promise<Fight> {
  const made = await fight();
  await w.agent.call("combat_start", { combat_id: made.combat_id });
  return made;
}

/** The state of a combat as it is now. */
const state = (of: Fight): Promise<CombatEngine> => w.engine<CombatEngine>(of.combat_id);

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
