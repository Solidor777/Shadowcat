import { describe, it, expect, vi, afterEach } from "vitest";
import { tick } from "svelte";
import { render, fireEvent, cleanup } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import type { ContextMenuRequest } from "@shadowcat/ui-kit";
import { DocumentStore, buildCombatantDoc, buildActorDoc, buildEffectDoc, buildTokenDoc, type CombatantEngine, type ActorEngine, type TokenEngine, type CombatAffordances, type Resource } from "@shadowcat/core";
import CombatantRow from "./CombatantRow.svelte";
import { fakeCombatApi } from "./__fixtures__/fakeCombatApi";
import { rowsFor, type Row } from "./model";
import { buildFactionRegistryDoc, buildChannelRegistryDoc, buildConditionRegistryDoc } from "@shadowcat/core/test";

afterEach(() => cleanup());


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
const FULL_CAN: CombatAffordances = {
  start: true, pause: true, end: true, advance: true, rewind: true, sort: true, edit: true,
  roll: () => true, resource: () => true,
};

function actorRow(id: string, opts: { initiative?: number | null; tiebreak?: number; owner?: string | null; hidden?: boolean; defeated?: boolean; view?: Row["view"] } = {}): Row {
  const engine: CombatantEngine = {
    kind: { type: "actor", token_id: null, actor_id: null },
    initiative: opts.initiative ?? null,
    tiebreak: opts.tiebreak ?? 0, defeated: opts.defeated ?? false,
    group: null,
    resources: {},
  };
  const doc = buildCombatantDoc("w1", "combat-1", engine, { id, owner: opts.owner, hidden: opts.hidden, name: id });
  return { doc, kind: "actor", view: opts.view ?? null, name: id, group: null, art: {} };
}

function eventRow(id: string, lifespan: number | null, message: string | null): Row {
  const engine: CombatantEngine = { kind: { type: "event", lifespan, message }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {} };
  const doc = buildCombatantDoc("w1", "combat-1", engine, { id, name: "An event" });
  return { doc, kind: "event", view: null, name: "An event", group: null, art: {} };
}

function renderRow(row: Row, opts: { can?: Partial<CombatAffordances>; registry?: [string, Resource][]; isTurn?: boolean; busy?: boolean; onDragStart?: (i: number, e: PointerEvent) => void; openDocument?: (ref: unknown) => void; onMenu?: (r: ContextMenuRequest) => void; canOpen?: () => boolean } = {}) {
  const store = new DocumentStore();
  const combat = fakeCombatApi(store);
  return {
    ...render(CombatantRow, {
      props: {
        row, combatId: "combat-1", registry: opts.registry ?? [],
        isTurn: opts.isTurn ?? false, running: true, can: { ...FULL_CAN, ...opts.can }, busy: opts.busy ?? false,
        run: async (fn: () => Promise<void>) => fn(),
        notation: "1d20",
        onDragStart: opts.onDragStart ?? (() => {}),
        index: 0,
        onMenu: opts.onMenu ?? (() => {}),
        canOpen: opts.canOpen,
      },
      context: setAppContextForTest({ store, documents: store, combat, openDocument: opts.openDocument as never }),
    }),
    combat,
  };
}

describe("CombatantRow", () => {
  it("marks the current-turn row with aria-current", () => {
    const { getByTestId } = renderRow(actorRow("a"), { isTurn: true });
    expect(getByTestId("combat-tracker:row-a").getAttribute("aria-current")).toBe("true");
  });

  it("gives the combatant the turn from the Set turn entry", async () => {
    const onMenu = vi.fn<(request: ContextMenuRequest) => void>();
    const { getByLabelText, combat } = renderRow(actorRow("a"), { onMenu });
    await fireEvent.click(getByLabelText("combatTracker.rowActions"));
    onMenu.mock.calls[0][0].items.find((item) => item.id === "set-turn")?.action();
    expect(combat.calls.setTurn).toEqual([["combat-1", "a"]]);
  });

  it("holds Back up and Restore above Remove for a GM", async () => {
    const onMenu = vi.fn<(request: ContextMenuRequest) => void>();
    const { getByLabelText } = renderRow(actorRow("a"), { onMenu });
    await fireEvent.click(getByLabelText("combatTracker.rowActions"));
    const ids = onMenu.mock.calls[0][0].items.map((item) => item.id);
    expect(ids.slice(-3)).toEqual(["back-up", "restore", "remove"]);
  });

  it("falls back to the unnamed label when name is null (a redacted name)", () => {
    const row = actorRow("a");
    row.name = null;
    const { getByText } = renderRow(row);
    expect(getByText("combatTracker.unnamed")).toBeTruthy();
  });

  it("shows the unnamed label for a combatant whose token identity is hidden although its actor is named", () => {
    const engine: CombatantEngine = { kind: { type: "actor", token_id: "secret-tok", actor_id: "act" }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {} };
    const doc = buildCombatantDoc("w1", "combat-1", engine, { id: "x", name: null });
    const names: Record<string, string | null> = { "secret-tok": null, act: "Actor Name" };
    const [row] = rowsFor([doc], { combats: [] }, [], (id) => names[id] ?? null);
    const { getByText, queryByText } = renderRow(row);
    expect(getByText("combatTracker.unnamed")).toBeTruthy();
    expect(queryByText("Actor Name")).toBeNull();
  });

  it("shows the resolved name the row carries for an unnamed combatant", () => {
    const row = actorRow("a");
    row.name = "Token Name";
    const { getByText, queryByText } = renderRow(row);
    expect(getByText("Token Name")).toBeTruthy();
    expect(queryByText("combatTracker.unnamed")).toBeNull();
  });

  it("opens the sheet with a tokenId ref on name click when a token resolves", async () => {
    const row = actorRow("a");
    row.art = { tokenId: "token-1" };
    const openDocument = vi.fn();
    const { getByText } = renderRow(row, { openDocument });
    await fireEvent.click(getByText("a"));
    expect(openDocument).toHaveBeenCalledWith({ tokenId: "token-1" });
  });

  it("initiative input dispatches setInitiative", async () => {
    const { getByLabelText, combat } = renderRow(actorRow("a", { initiative: 5 }));
    await typeAndLeave(getByLabelText("combatTracker.initiative"), "12");
    expect(combat.calls.setInitiative).toEqual([["a", 12, undefined]]);
  });

  it("clearing initiative dispatches null", async () => {
    const { getByLabelText, combat } = renderRow(actorRow("a", { initiative: 5 }));
    await typeAndLeave(getByLabelText("combatTracker.initiative"), "");
    expect(combat.calls.setInitiative).toEqual([["a", null, undefined]]);
  });

  it("per-row roll dispatches roll with one entry", async () => {
    const store = new DocumentStore();
    store.applyCommand({
      seq: 1, world_id: "w1", author: "a", ts: 0,
      ops: [{ op: "create", doc: buildChannelRegistryDoc("w1", { general: { name: "General" } }) }],
    });
    const combat = fakeCombatApi(store);
    const { getByTestId } = render(CombatantRow, {
      props: {
        row: actorRow("a"), combatId: "combat-1", registry: [],
        isTurn: false, running: true, can: FULL_CAN, busy: false,
        run: async (fn: () => Promise<void>) => fn(),
        notation: "1d20", onDragStart: () => {}, index: 0, onMenu: () => {},
      },
      context: setAppContextForTest({ store, documents: store, combat }),
    });
    await fireEvent.click(getByTestId("combat-tracker:roll-a"));
    expect(combat.calls.roll).toEqual([["combat-1", "general", [{ combatant_id: "a", notation: "1d20" }]]]);
  });

  it("condition glyphs update through the shared store after a condition is applied post-mount", async () => {
    const actorEngine: ActorEngine = {
      displayName: "Goblin", visual: { kind: "image", asset: "goblin.png" },
      size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [],
      prototype: false, vision: null, aura: null, sound: null, vfx: null,
      light: null, movement: [],
    };
    const actor = buildActorDoc("w1", "Goblin", actorEngine, "actor-1");
    const tokenEngine: TokenEngine = { x: 0, y: 0, w: 1, h: 1, rotation: 0, visual: null, actor_id: "actor-1", overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false };
    const token = buildTokenDoc("w1", "scene-1", tokenEngine, "token-1");
    const registry = buildConditionRegistryDoc("w1", { prone: { name: "Prone", icon: "🔻", overlay: false } });
    const store = new DocumentStore();
    store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [actor, token, registry].map((doc) => ({ op: "create", doc })) });
    const combat = fakeCombatApi(store);
    const row = actorRow("a");
    row.art = { tokenId: "token-1" };
    const { queryByTitle } = render(CombatantRow, {
      props: {
        row, combatId: "combat-1", registry: [],
        isTurn: false, running: true, can: FULL_CAN, busy: false,
        run: async (fn: () => Promise<void>) => fn(),
        notation: "1d20", onDragStart: () => {}, index: 0, onMenu: () => {},
      },
      context: setAppContextForTest({ store, documents: store, combat }),
    });
    expect(queryByTitle("Prone")).toBeNull();

    store.applyCommand({
      seq: 2, world_id: "w1", author: "a", ts: 1,
      ops: [{ op: "update", doc_id: "actor-1", changes: [{ path: "/engine/conditions", old: [], new: ["prone"] }] }],
    });
    await tick();

    expect(queryByTitle("Prone")).toBeTruthy();
  });

  it("direct entry in the resource box dispatches modifyResource with the set shape", async () => {
    const tracked: Resource = { name: "HP", order: 0, binding: { kind: "tracked", max: 10, recover: { turn_start: 0, turn_end: 0, round_start: 0, round_end: 0 } } };
    const row = actorRow("a", { view: { id: "a", resources: { hp: { binding: "tracked", current: 5, max: 10, error: null } }, movementCells: null } });
    const { getByTestId, combat } = renderRow(row, { registry: [["hp", tracked]] });
    const input = getByTestId("combat-tracker:resource-hp").querySelector("input") as HTMLInputElement;
    expect(input.value).toBe("5");
    await typeAndLeave(input, "7");
    expect(combat.calls.modifyResource).toEqual([["combat-1", "a", "hp", { kind: "set", value: 7 }]]);
  });

  it("shows only the first resource of the registry", () => {
    const hp: Resource = { name: "HP", order: 0, binding: { kind: "mirror", value: 3 } };
    const mana: Resource = { name: "Mana", order: 1, binding: { kind: "mirror", value: 4 } };
    const { queryByTestId } = renderRow(actorRow("a"), { registry: [["hp", hp], ["mana", mana]] });
    expect(queryByTestId("combat-tracker:resource-hp")).toBeTruthy();
    expect(queryByTestId("combat-tracker:resource-mana")).toBeNull();
  });

  it("renders a Mirror resource read-only", () => {
    const mirror: Resource = { name: "Morale", order: 0, binding: { kind: "mirror", value: 3 } };
    const row = actorRow("a", { view: { id: "a", resources: { morale: { binding: "mirror", current: 3, max: null, error: null } }, movementCells: null } });
    const { getByTestId } = renderRow(row, { registry: [["morale", mirror]] });
    const cell = getByTestId("combat-tracker:resource-morale");
    expect(cell.querySelector("input")).toBeNull();
    expect(cell.querySelector("button")).toBeNull();
    expect(cell.querySelector(".box")?.textContent?.trim()).toBe("3");
  });

  it("renders an svg error icon with an accessible name on an evaluation error", () => {
    const tracked: Resource = { name: "HP", order: 0, binding: { kind: "tracked", max: 10, recover: { turn_start: 0, turn_end: 0, round_start: 0, round_end: 0 } } };
    const row = actorRow("a", { view: { id: "a", resources: { hp: { binding: "tracked", current: null, max: null, error: "bad" } }, movementCells: null } });
    const { getByTestId } = renderRow(row, { registry: [["hp", tracked]] });
    const cell = getByTestId("combat-tracker:resource-hp");
    expect(cell.querySelector("svg")).not.toBeNull();
    expect(cell.querySelector(".box")).toBeNull();
    expect(cell.querySelector("[role='img']")?.getAttribute("aria-label")).toBe("combatTracker.resourceError");
  });

  it("renders a blank resource cell when the row's view is null", () => {
    const tracked: Resource = { name: "HP", order: 0, binding: { kind: "tracked", max: 10, recover: { turn_start: 0, turn_end: 0, round_start: 0, round_end: 0 } } };
    const { getByTestId } = renderRow(actorRow("a", { view: null }), { registry: [["hp", tracked]] });
    expect(getByTestId("combat-tracker:resource-hp").querySelector(".box")).toBeNull();
  });

  it("renders an event row's lifespan and message, with no resource cells or roll button", () => {
    const tracked: Resource = { name: "HP", order: 0, binding: { kind: "tracked", max: 10, recover: { turn_start: 0, turn_end: 0, round_start: 0, round_end: 0 } } };
    const row = eventRow("e1", 3, "The floor shakes");
    const { getByText, queryByTestId } = renderRow(row, { registry: [["hp", tracked]] });
    expect(getByText("3")).toBeTruthy();
    expect(getByText("The floor shakes")).toBeTruthy();
    expect(queryByTestId("combat-tracker:resource-hp")).toBeNull();
    expect(queryByTestId("combat-tracker:roll-e1")).toBeNull();
  });

  it("draws an event row's art placeholder as a hidden svg icon", () => {
    const { getByTestId } = renderRow(eventRow("e1", 3, null));
    const art = getByTestId("combat-tracker:row-e1").querySelector(".art") as HTMLElement;
    expect(art.querySelector("svg")).not.toBeNull();
    expect(art.textContent?.trim()).toBe("");
  });

  it("draws infinity as a named svg icon for an event with no lifespan", () => {
    const row = eventRow("e1", null, null);
    const { getByTestId } = renderRow(row);
    const lifespan = getByTestId("combat-tracker:row-e1").querySelector(".lifespan") as HTMLElement;
    expect(lifespan.querySelector("svg")).not.toBeNull();
    expect(lifespan.textContent?.trim()).toBe("");
    expect(lifespan.querySelector("[role='img']")?.getAttribute("aria-label")).toBe("combatTracker.lifespanUnlimited");
  });

  it("draws the drag handle, the toggles, the dice and the menu button as named svg icons with no glyph text", () => {
    const { getByLabelText } = renderRow(actorRow("a"));
    for (const label of ["combatTracker.dragHandle", "combatTracker.setHidden", "combatTracker.markDefeated", "combatTracker.roll", "combatTracker.rowActions"]) {
      const button = getByLabelText(label);
      expect(button.querySelector("svg"), label).not.toBeNull();
      expect(button.textContent?.trim(), label).toBe("");
    }
  });

  it("the hide toggle reports its state with aria-pressed and dispatches setHidden both ways", async () => {
    const open = renderRow(actorRow("a", { hidden: false }));
    const openToggle = open.getByTestId("combat-tracker:hide-a");
    expect(openToggle.getAttribute("aria-pressed")).toBe("false");
    await fireEvent.click(openToggle);
    expect(open.combat.calls.setHidden).toEqual([["a", true]]);
    cleanup();
    const hidden = renderRow(actorRow("a", { hidden: true }));
    const hiddenToggle = hidden.getByTestId("combat-tracker:hide-a");
    expect(hiddenToggle.getAttribute("aria-pressed")).toBe("true");
    await fireEvent.click(hiddenToggle);
    expect(hidden.combat.calls.setHidden).toEqual([["a", false]]);
  });

  it("a hidden combatant's row carries the greyed class and a visible one does not", () => {
    expect(renderRow(actorRow("a", { hidden: true })).getByTestId("combat-tracker:row-a").classList.contains("greyed")).toBe(true);
    cleanup();
    expect(renderRow(actorRow("a")).getByTestId("combat-tracker:row-a").classList.contains("greyed")).toBe(false);
  });

  it("a grouped row carries the group accent color and name, an ungrouped row neither", () => {
    const grouped = { ...actorRow("a"), group: { id: "g1", name: "Wolves", color: "#112233" } };
    const withGroup = renderRow(grouped).getByTestId("combat-tracker:row-a");
    expect(withGroup.classList.contains("grouped")).toBe(true);
    expect(withGroup.style.getPropertyValue("--group-color")).toBe("#112233");
    expect(withGroup.getAttribute("title")).toBe("Wolves");
    cleanup();
    const plain = renderRow(actorRow("a")).getByTestId("combat-tracker:row-a");
    expect(plain.classList.contains("grouped")).toBe(false);
  });

  it("the defeated toggle reports its state with aria-pressed and dispatches setDefeated both ways", async () => {
    const live = renderRow(actorRow("a"));
    expect(live.getByTestId("combat-tracker:defeated-a").getAttribute("aria-pressed")).toBe("false");
    await fireEvent.click(live.getByTestId("combat-tracker:defeated-a"));
    expect(live.combat.calls.setDefeated).toEqual([["a", true]]);
    cleanup();
    const down = renderRow(actorRow("a", { defeated: true }));
    expect(down.getByTestId("combat-tracker:row-a").classList.contains("defeated")).toBe(true);
    expect(down.getByTestId("combat-tracker:defeated-a").getAttribute("aria-pressed")).toBe("true");
    await fireEvent.click(down.getByTestId("combat-tracker:defeated-a"));
    expect(down.combat.calls.setDefeated).toEqual([["a", false]]);
  });

  it("a live row carries no defeated styling, and a player without edit or resource rights gets no toggle", () => {
    const { getByTestId, queryByTestId } = renderRow(actorRow("a"), { can: { edit: false, resource: () => false } });
    expect(getByTestId("combat-tracker:row-a").classList.contains("defeated")).toBe(false);
    expect(queryByTestId("combat-tracker:defeated-a")).toBeNull();
  });

  it("hides GM-only controls (drag handle, hidden toggle, clear and remove entries) for a non-editing owner", async () => {
    const onMenu = vi.fn();
    const { queryByLabelText, getByLabelText } = renderRow(actorRow("a"), { can: { edit: false }, onMenu });
    expect(queryByLabelText("combatTracker.dragHandle")).toBeNull();
    expect(queryByLabelText("combatTracker.setHidden")).toBeNull();
    await fireEvent.click(getByLabelText("combatTracker.rowActions"));
    expect(onMenu.mock.calls[0][0].items.map((i: { id: string }) => i.id)).toEqual(["update", "reroll"]);
  });

  it("shows no menu button when the viewer may neither edit nor roll", () => {
    const { queryByLabelText } = renderRow(actorRow("a"), { can: { edit: false, roll: () => false } });
    expect(queryByLabelText("combatTracker.rowActions")).toBeNull();
  });

  it("draws the portrait with the ring of the token's disposition", () => {
    const store = new DocumentStore();
    const actorEngine = { displayName: "Wolf", visual: { kind: "image", asset: "wolf.png" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, aura: null, sound: null, vfx: null, light: null, movement: [] } as unknown as ActorEngine;
    const tokenEngine = { x: 0, y: 0, w: 1, h: 1, rotation: 0, visual: null, actor_id: "actor-1", overrides: { name: null, visual: null, size: null, shape: null, vision: null, light: null, movement: null, aura: null, sound: null, vfx: null, disposition: "hostile" }, face: null, elevation: null, lock_rotation: false, identity_hidden: false } as unknown as TokenEngine;
    store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [buildActorDoc("w1", "Wolf", actorEngine, "actor-1"), buildTokenDoc("w1", "scene-1", tokenEngine, "token-1")].map((doc) => ({ op: "create" as const, doc })) });
    const row = actorRow("a");
    row.art = { tokenId: "token-1" };
    const { getByTestId } = render(CombatantRow, {
      props: { row, combatId: "combat-1", registry: [], isTurn: false, running: true, can: FULL_CAN, busy: false, run: async (fn: () => Promise<void>) => fn(), notation: "1d20", onDragStart: () => {}, index: 0, onMenu: () => {} },
      context: setAppContextForTest({ store, documents: store, combat: fakeCombatApi(store) }),
    });
    const portrait = getByTestId("combat-tracker:row-a").querySelector(".portrait") as HTMLElement;
    expect(portrait.classList.contains("ring-hostile")).toBe(true);
    expect(portrait.querySelector("img")?.getAttribute("draggable")).toBe("false");
  });

  it("draws a neutral ring and the default token glyph for a combatant with no token", () => {
    const portrait = renderRow(actorRow("a")).getByTestId("combat-tracker:row-a").querySelector(".portrait") as HTMLElement;
    expect(portrait.classList.contains("ring-neutral")).toBe(true);
    expect(portrait.querySelector("img")).toBeNull();
    expect(portrait.querySelector("svg")).not.toBeNull();
  });

  it("shows the number box with a dice button beside it for an empty initiative, and the box alone once set", () => {
    const empty = renderRow(actorRow("a"));
    expect((empty.getByLabelText("combatTracker.initiative") as HTMLInputElement).value).toBe("");
    expect(empty.getByTestId("combat-tracker:roll-a").querySelector("svg")).not.toBeNull();
    cleanup();
    const set = renderRow(actorRow("a", { initiative: 14 }));
    expect((set.getByLabelText("combatTracker.initiative") as HTMLInputElement).value).toBe("14");
    expect(set.queryByTestId("combat-tracker:roll-a")).toBeNull();
  });

  it("typing into an empty initiative box sets it, and the dice button still rolls", async () => {
    const store = new DocumentStore();
    store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: buildChannelRegistryDoc("w1", { general: { name: "General" } }) }] });
    const combat = fakeCombatApi(store);
    const { getByLabelText, getByTestId } = render(CombatantRow, {
      props: { row: actorRow("a"), combatId: "combat-1", registry: [], isTurn: false, running: true, can: FULL_CAN, busy: false, run: async (fn: () => Promise<void>) => fn(), notation: "1d20", onDragStart: () => {}, index: 0, onMenu: () => {} },
      context: setAppContextForTest({ store, documents: store, combat }),
    });
    await typeAndLeave(getByLabelText("combatTracker.initiative"), "17");
    expect(combat.calls.setInitiative).toEqual([["a", 17, undefined]]);
    await fireEvent.click(getByTestId("combat-tracker:roll-a"));
    expect(combat.calls.roll).toEqual([["combat-1", "general", [{ combatant_id: "a", notation: "1d20" }]]]);
  });

  it("a roller who may not edit gets the dice button alone for an empty initiative", () => {
    const view = renderRow(actorRow("a"), { can: { edit: false, resource: () => false } });
    expect(view.queryByLabelText("combatTracker.initiative")).toBeNull();
    expect(view.getByTestId("combat-tracker:roll-a")).toBeTruthy();
  });

  it("the resource steppers apply a delta of minus one and plus one, and the box still sets", async () => {
    const tracked: Resource = { name: "HP", order: 0, binding: { kind: "tracked", max: 10, recover: { turn_start: 0, turn_end: 0, round_start: 0, round_end: 0 } } };
    const row = actorRow("a", { view: { id: "a", resources: { hp: { binding: "tracked", current: 5, max: 10, error: null } }, movementCells: null } });
    const { getByLabelText, combat } = renderRow(row, { registry: [["hp", tracked]] });
    await fireEvent.click(getByLabelText("combatTracker.resourceDecrease"));
    await fireEvent.click(getByLabelText("combatTracker.resourceIncrease"));
    expect(combat.calls.modifyResource).toEqual([
      ["combat-1", "a", "hp", { kind: "delta", amount: -1 }],
      ["combat-1", "a", "hp", { kind: "delta", amount: 1 }],
    ]);
  });

  it("a read-only mirror resource and a viewer without resource rights get no steppers", () => {
    const mirror: Resource = { name: "Morale", order: 0, binding: { kind: "mirror", value: 3 } };
    const tracked: Resource = { name: "HP", order: 0, binding: { kind: "tracked", max: 10, recover: { turn_start: 0, turn_end: 0, round_start: 0, round_end: 0 } } };
    const view = (key: string, binding: "mirror" | "tracked") => ({ id: "a", resources: { [key]: { binding, current: 3, max: null, error: null } }, movementCells: null });
    expect(renderRow(actorRow("a", { view: view("m", "mirror") }), { registry: [["m", mirror]] }).queryByLabelText("combatTracker.resourceDecrease")).toBeNull();
    cleanup();
    expect(renderRow(actorRow("a", { view: view("hp", "tracked") }), { registry: [["hp", tracked]], can: { resource: () => false } }).queryByLabelText("combatTracker.resourceDecrease")).toBeNull();
  });

  it("offers Remove on the current turn", () => {
    const onMenu = vi.fn();
    const { getByLabelText } = renderRow(actorRow("a"), { isTurn: true, onMenu });
    getByLabelText("combatTracker.rowActions").click();
    const remove = onMenu.mock.calls[0][0].items.find((i: { id: string }) => i.id === "remove");
    expect(remove.disabled).toBe(false);
  });

  it("draws the ring in each stance: friendly and hostile from a token override, neutral from none, and the faction stance when no override is set", async () => {
    const mk = (overrideStance: "friendly" | "hostile" | null, faction: string | null, registry: boolean) => {
      const store = new DocumentStore();
      const actorEngine = { displayName: "Wolf", visual: { kind: "image", asset: "wolf.png" }, size: { w: 1, h: 1 }, shape: "square", faction, conditions: [], prototype: false, vision: null, aura: null, sound: null, vfx: null, light: null, movement: [] } as unknown as ActorEngine;
      const tokenEngine = { x: 0, y: 0, w: 1, h: 1, rotation: 0, visual: null, actor_id: "actor-1", overrides: { name: null, visual: null, size: null, shape: null, vision: null, light: null, movement: null, aura: null, sound: null, vfx: null, disposition: overrideStance }, face: null, elevation: null, lock_rotation: false, identity_hidden: false } as unknown as TokenEngine;
      const docs = [buildActorDoc("w1", "Wolf", actorEngine, "actor-1"), buildTokenDoc("w1", "scene-1", tokenEngine, "token-1")];
      if (registry) docs.push(buildFactionRegistryDoc("w1", { orcs: { name: "Orcs", color: "#aa0000", stance: "hostile", movement: [] } }));
      store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: docs.map((doc) => ({ op: "create" as const, doc })) });
      const row = actorRow("a");
      row.art = { tokenId: "token-1" };
      const view = render(CombatantRow, {
        props: { row, combatId: "combat-1", registry: [], isTurn: false, running: true, can: FULL_CAN, busy: false, run: async (fn: () => Promise<void>) => fn(), notation: "1d20", onDragStart: () => {}, index: 0, onMenu: () => {} },
        context: setAppContextForTest({ store, documents: store, combat: fakeCombatApi(store) }),
      });
      const cls = (view.getByTestId("combat-tracker:row-a").querySelector(".portrait") as HTMLElement).className;
      cleanup();
      return cls;
    };
    expect(mk("friendly", null, false)).toContain("ring-friendly");
    expect(mk("hostile", null, false)).toContain("ring-hostile");
    expect(mk(null, null, false)).toContain("ring-neutral");
    expect(mk(null, "orcs", true)).toContain("ring-hostile");
  });

  it("right-click and the menu button open the same entries", async () => {
    const onMenu = vi.fn();
    const { getByTestId, getByLabelText } = renderRow(actorRow("a"), { onMenu });
    await fireEvent.contextMenu(getByTestId("combat-tracker:row-a"), { clientX: 5, clientY: 6 });
    await fireEvent.click(getByLabelText("combatTracker.rowActions"));
    expect(onMenu).toHaveBeenCalledTimes(2);
    const ids = (call: number) => onMenu.mock.calls[call][0].items.map((i: { id: string }) => i.id);
    expect(ids(0)).toEqual(["set-turn", "update", "clear", "reroll", "back-up", "restore", "remove"]);
    expect(ids(1)).toEqual(ids(0));
  });

  it("a long press opens the menu, but not while a drag is active", async () => {
    vi.useFakeTimers();
    try {
      const onMenu = vi.fn();
      const idle = renderRow(actorRow("a"), { onMenu, canOpen: () => true });
      await fireEvent.pointerDown(idle.getByTestId("combat-tracker:row-a"), { pointerType: "touch", clientX: 1, clientY: 1 });
      vi.advanceTimersByTime(600);
      expect(onMenu).toHaveBeenCalledTimes(1);
      cleanup();
      const dragging = renderRow(actorRow("a"), { onMenu, canOpen: () => false });
      await fireEvent.pointerDown(dragging.getByTestId("combat-tracker:row-a"), { pointerType: "touch", clientX: 1, clientY: 1 });
      vi.advanceTimersByTime(600);
      expect(onMenu).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a mouse press that moves past the slop on the row starts the drag, a short move does not, and touch never does", async () => {
    const onDragStart = vi.fn();
    const { getByTestId } = renderRow(actorRow("a"), { onDragStart });
    const row = getByTestId("combat-tracker:row-a");
    await fireEvent.pointerDown(row, { pointerType: "mouse", button: 0, clientX: 0, clientY: 0 });
    await fireEvent.pointerMove(row, { pointerType: "mouse", clientX: 3, clientY: 0 });
    expect(onDragStart).not.toHaveBeenCalled();
    await fireEvent.pointerMove(row, { pointerType: "mouse", clientX: 30, clientY: 0 });
    expect(onDragStart).toHaveBeenCalledTimes(1);
    expect(onDragStart.mock.calls[0][0]).toBe(0);
    await fireEvent.pointerUp(row, { pointerType: "mouse" });
    await fireEvent.pointerDown(row, { pointerType: "touch", clientX: 0, clientY: 0 });
    await fireEvent.pointerMove(row, { pointerType: "touch", clientX: 60, clientY: 0 });
    expect(onDragStart).toHaveBeenCalledTimes(1);
  });

  it("a mouse press on a control inside the row never starts the row drag", async () => {
    const onDragStart = vi.fn();
    const { getByTestId } = renderRow(actorRow("a"), { onDragStart });
    const row = getByTestId("combat-tracker:row-a");
    await fireEvent.pointerDown(getByTestId("combat-tracker:hide-a"), { pointerType: "mouse", button: 0, clientX: 0, clientY: 0 });
    await fireEvent.pointerMove(row, { pointerType: "mouse", clientX: 40, clientY: 0 });
    expect(onDragStart).not.toHaveBeenCalled();
  });

  it("renders the drag handle only when can.edit", () => {
    const { getByLabelText } = renderRow(actorRow("a"), { can: { edit: true } });
    expect(getByLabelText("combatTracker.dragHandle")).toBeTruthy();
  });

  it("lists the host actor's effects with their origin", () => {
    const row = actorRow("a");
    row.art = { actorId: "actor-1" };
    const store = new DocumentStore();
    const actor = buildActorDoc("w1", "Goblin", { displayName: null } as unknown as ActorEngine, "actor-1");
    const effect = buildEffectDoc("w1", { active: true, transfer: false, duration: null, origin: { label: "Spider Queen" } }, {}, "eff-1", "Poison");
    actor.embedded = { effect: [effect] };
    store.applyCommand({ seq: 1, world_id: "w1", author: "u", ts: 0, ops: [{ op: "create", doc: actor }] });
    const { getByTestId } = render(CombatantRow, {
      props: { row, combatId: "combat-1", registry: [], isTurn: false, running: true, can: FULL_CAN, busy: false, run: async (fn: () => Promise<void>) => fn(), notation: "1d20", onDragStart: () => {}, index: 0, onMenu: () => {} },
      context: setAppContextForTest({ store, documents: store, combat: fakeCombatApi(store), t: (k, p) => (p ? k + ":" + p.origin : k) }),
    });
    expect(getByTestId("effects-list:eff-1").textContent).toContain("effects.origin:Spider Queen");
  });
});
