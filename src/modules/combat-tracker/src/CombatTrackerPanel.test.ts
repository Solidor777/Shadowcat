import { describe, it, expect, vi } from "vitest";
import { render, fireEvent, cleanup } from "@testing-library/svelte";
import { afterEach } from "vitest";
import { confirmDialog, escapeCoordinator, ESCAPE_PRIORITY } from "@shadowcat/ui-kit";
import { pickOption, setAppContextForTest } from "@shadowcat/ui-kit/test";
import { DocumentStore, buildActorDoc, buildCombatDoc, buildCombatantDoc, buildCombatantGroupDoc, newCombatEngine, type WireDocument, type CombatantEngine, type ActorEngine } from "@shadowcat/core";
import CombatTrackerPanel from "./CombatTrackerPanel.svelte";
import { TurnBadge } from "./turnBadge";
import { fakeCombatApi } from "./__fixtures__/fakeCombatApi";
import { buildWorldSettingsDoc } from "@shadowcat/core/test";

vi.mock("@shadowcat/ui-kit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/ui-kit")>();
  return { ...actual, confirmDialog: vi.fn() };
});

afterEach(() => {
  cleanup();
  vi.mocked(confirmDialog).mockReset();
});

function combatOn(sceneId: string, opts: { id?: string; active?: boolean } = {}) {
  const engine = newCombatEngine(sceneId);
  if (opts.active) engine.active = true;
  return buildCombatDoc("w1", engine, opts.id);
}

describe("CombatTrackerPanel scoping/picker/create", () => {
  it("lists only the viewed scene's combats", () => {
    const store = new DocumentStore();
    const inScene = combatOn("scene-1", { id: "c1" });
    const otherScene = combatOn("scene-2", { id: "c2" });
    store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: inScene }, { op: "create", doc: otherScene }] });
    const combat = fakeCombatApi(store);
    const badge = new TurnBadge();
    const { getByTestId, queryByTestId } = render(CombatTrackerPanel, {
      props: { badge },
      context: setAppContextForTest({ store, documents: store, combat, viewedSceneId: "scene-1" }),
    });
    expect(getByTestId("combat-tracker:selected").textContent).toBe("c1");
    expect(queryByTestId("combat-tracker:encounter-next")).toBeNull();
    expect(queryByTestId("combat-tracker:encounter")).toBeNull();
  });

  it("defaults to the active combat (combatsFor's own active-first order) when more than one exists", () => {
    const store = new DocumentStore();
    const inactive = combatOn("scene-1", { id: "c1", active: false });
    const active = combatOn("scene-1", { id: "c2", active: true });
    store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: inactive }, { op: "create", doc: active }] });
    const combat = fakeCombatApi(store);
    const { getByTestId } = render(CombatTrackerPanel, {
      props: { badge: new TurnBadge() },
      context: setAppContextForTest({ store, documents: store, combat, viewedSceneId: "scene-1" }),
    });
    expect(getByTestId("combat-tracker:selected").textContent).toBe("c2");
  });

  it("shows the encounter switcher with two combats on one scene, and stepping it changes the selection", async () => {
    const store = new DocumentStore();
    const a = combatOn("scene-1", { id: "c1" });
    const b = combatOn("scene-1", { id: "c2" });
    store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: a }, { op: "create", doc: b }] });
    const combat = fakeCombatApi(store);
    const { getByTestId } = render(CombatTrackerPanel, {
      props: { badge: new TurnBadge() },
      context: setAppContextForTest({ store, documents: store, combat, viewedSceneId: "scene-1" }),
    });
    expect(getByTestId("combat-tracker:selected").textContent).toBe("c1");
    await fireEvent.click(getByTestId("combat-tracker:encounter-next"));
    expect(getByTestId("combat-tracker:selected").textContent).toBe("c2");
    await fireEvent.click(getByTestId("combat-tracker:encounter-prev"));
    expect(getByTestId("combat-tracker:selected").textContent).toBe("c1");
  });

  it("the header's create button creates a combat on the viewed scene once a combat exists", async () => {
    const store = new DocumentStore();
    const a = combatOn("scene-1", { id: "c1" });
    store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: a }] });
    const combat = fakeCombatApi(store);
    const { getByTestId } = render(CombatTrackerPanel, {
      props: { badge: new TurnBadge() },
      context: setAppContextForTest({ store, documents: store, combat, viewedSceneId: "scene-1" }),
    });
    await fireEvent.click(getByTestId("combat-tracker:create"));
    expect(combat.calls.createCombat).toEqual([["scene-1", {}]]);
  });

  it("GM with no combats sees a create button that calls createCombat(sceneId)", async () => {
    const store = new DocumentStore();
    const combat = fakeCombatApi(store);
    const { getByTestId } = render(CombatTrackerPanel, {
      props: { badge: new TurnBadge() },
      context: setAppContextForTest({ store, documents: store, combat, viewedSceneId: "scene-1", role: "gm" }),
    });
    await fireEvent.click(getByTestId("combat-tracker:create"));
    expect(combat.calls.createCombat).toEqual([["scene-1", {}]]);
  });

  it("a player with no combats sees the player hint, not a create button", () => {
    const store = new DocumentStore();
    const combat = fakeCombatApi(store, { role: "player" });
    const { getByText, queryByTestId } = render(CombatTrackerPanel, {
      props: { badge: new TurnBadge() },
      context: setAppContextForTest({ store, documents: store, combat, viewedSceneId: "scene-1", role: "player" }),
    });
    expect(queryByTestId("combat-tracker:create")).toBeNull();
    expect(getByText("combatTracker.noCombatPlayer")).toBeTruthy();
  });

  it("binds the badge on mount so an own combat:turn-start increments it and notifies", () => {
    const store = new DocumentStore();
    const combat = fakeCombatApi(store, { selfId: "player-1", role: "player" });
    const badge = new TurnBadge();
    const notify = vi.fn(() => ({ dismiss() {} }));
    render(CombatTrackerPanel, {
      props: { badge },
      context: setAppContextForTest({ store, documents: store, combat, viewedSceneId: "scene-1", role: "player", selfId: "player-1", notify }),
    });
    const combatantEngine: CombatantEngine = { kind: { type: "actor", token_id: null, actor_id: null }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {} };
    store.applyCommand({
      seq: 1, world_id: "w1", author: "a", ts: 0,
      ops: [{ op: "create", doc: buildCombatantDoc("w1", "combat-1", combatantEngine, { id: "own-combatant", owner: "player-1" }) }],
    });
    badge.onTurnStart({ combatId: "c1", round: 1, combatantId: "own-combatant", kind: "actor", initiative: null });
    expect(badge.get()).toBe(1);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("names the combatant in the own-turn notice, resolved through its actor", () => {
    const store = new DocumentStore();
    const combat = fakeCombatApi(store, { selfId: "player-1", role: "player" });
    const badge = new TurnBadge();
    const notify = vi.fn(() => ({ dismiss() {} }));
    render(CombatTrackerPanel, {
      props: { badge },
      context: setAppContextForTest({
        store, documents: store, combat, viewedSceneId: "scene-1", role: "player", selfId: "player-1", notify,
        t: (k: string, p?: Record<string, unknown>) => (p ? k + JSON.stringify(p) : k),
      }),
    });
    const actorEngine = { displayName: "Aria" } as unknown as ActorEngine;
    const combatantEngine: CombatantEngine = { kind: { type: "actor", token_id: null, actor_id: "actor-1" }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {} };
    store.applyCommand({
      seq: 1, world_id: "w1", author: "a", ts: 0,
      ops: [
        { op: "create", doc: buildActorDoc("w1", "Aria", actorEngine, "actor-1") },
        { op: "create", doc: buildCombatantDoc("w1", "combat-1", combatantEngine, { id: "own-combatant", owner: "player-1", name: null }) },
      ],
    });
    badge.onTurnStart({ combatId: "c1", round: 1, combatantId: "own-combatant", kind: "actor", initiative: null });
    expect(notify).toHaveBeenCalledWith('combatTracker.yourTurnNamed{"name":"Aria"}', "info");
  });

  it("falls back to the unnamed own-turn notice when no name resolves", () => {
    const store = new DocumentStore();
    const combat = fakeCombatApi(store, { selfId: "player-1", role: "player" });
    const badge = new TurnBadge();
    const notify = vi.fn(() => ({ dismiss() {} }));
    render(CombatTrackerPanel, {
      props: { badge },
      context: setAppContextForTest({ store, documents: store, combat, viewedSceneId: "scene-1", role: "player", selfId: "player-1", notify }),
    });
    const combatantEngine: CombatantEngine = { kind: { type: "actor", token_id: null, actor_id: null }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {} };
    store.applyCommand({
      seq: 1, world_id: "w1", author: "a", ts: 0,
      ops: [{ op: "create", doc: buildCombatantDoc("w1", "combat-1", combatantEngine, { id: "own-combatant", owner: "player-1", name: null }) }],
    });
    badge.onTurnStart({ combatId: "c1", round: 1, combatantId: "own-combatant", kind: "actor", initiative: null });
    expect(notify).toHaveBeenCalledWith("combatTracker.yourTurn", "info");
  });

  it("closes the own-turn notice when the turn moves to another combatant", () => {
    const store = new DocumentStore();
    const combat = fakeCombatApi(store, { selfId: "player-1", role: "player" });
    const badge = new TurnBadge();
    const handle = { dismiss: vi.fn() };
    const notify = vi.fn(() => handle);
    render(CombatTrackerPanel, {
      props: { badge },
      context: setAppContextForTest({ store, documents: store, combat, viewedSceneId: "scene-1", role: "player", selfId: "player-1", notify }),
    });
    const combatantEngine: CombatantEngine = { kind: { type: "actor", token_id: null, actor_id: null }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {} };
    store.applyCommand({
      seq: 1, world_id: "w1", author: "a", ts: 0,
      ops: [
        { op: "create", doc: buildCombatantDoc("w1", "combat-1", combatantEngine, { id: "own-combatant", owner: "player-1" }) },
        { op: "create", doc: buildCombatantDoc("w1", "combat-1", combatantEngine, { id: "other-combatant", owner: "player-2" }) },
      ],
    });
    badge.onTurnStart({ combatId: "c1", round: 1, combatantId: "own-combatant", kind: "actor", initiative: null });
    expect(handle.dismiss).not.toHaveBeenCalled();
    badge.onTurnStart({ combatId: "c1", round: 1, combatantId: "other-combatant", kind: "actor", initiative: null });
    expect(handle.dismiss).toHaveBeenCalledTimes(1);
  });

  it("a second own turn replaces the first notice", () => {
    const store = new DocumentStore();
    const combat = fakeCombatApi(store, { selfId: "player-1", role: "player" });
    const badge = new TurnBadge();
    const order: string[] = [];
    const first = { dismiss: vi.fn(() => order.push("dismiss-first")) };
    const second = { dismiss: vi.fn() };
    const handles = [first, second];
    const notify = vi.fn(() => {
      order.push("notify");
      return handles[notify.mock.calls.length - 1];
    });
    render(CombatTrackerPanel, {
      props: { badge },
      context: setAppContextForTest({ store, documents: store, combat, viewedSceneId: "scene-1", role: "player", selfId: "player-1", notify }),
    });
    const combatantEngine: CombatantEngine = { kind: { type: "actor", token_id: null, actor_id: null }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {} };
    store.applyCommand({
      seq: 1, world_id: "w1", author: "a", ts: 0,
      ops: [
        { op: "create", doc: buildCombatantDoc("w1", "combat-1", combatantEngine, { id: "own-a", owner: "player-1" }) },
        { op: "create", doc: buildCombatantDoc("w1", "combat-1", combatantEngine, { id: "own-b", owner: "player-1" }) },
      ],
    });
    badge.onTurnStart({ combatId: "c1", round: 1, combatantId: "own-a", kind: "actor", initiative: null });
    badge.onTurnStart({ combatId: "c1", round: 2, combatantId: "own-b", kind: "actor", initiative: null });
    expect(notify).toHaveBeenCalledTimes(2);
    expect(first.dismiss).toHaveBeenCalledTimes(1);
    expect(order.indexOf("dismiss-first")).toBeLessThan(order.lastIndexOf("notify"));
  });

  it("does not increment or notify for a combatant that is not the bound player's own", () => {
    const store = new DocumentStore();
    const combat = fakeCombatApi(store, { selfId: "player-1", role: "player" });
    const badge = new TurnBadge();
    const notify = vi.fn(() => ({ dismiss() {} }));
    render(CombatTrackerPanel, {
      props: { badge },
      context: setAppContextForTest({ store, documents: store, combat, viewedSceneId: "scene-1", role: "player", selfId: "player-1", notify }),
    });
    const combatantEngine: CombatantEngine = { kind: { type: "actor", token_id: null, actor_id: null }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {} };
    store.applyCommand({
      seq: 1, world_id: "w1", author: "a", ts: 0,
      ops: [{ op: "create", doc: buildCombatantDoc("w1", "combat-1", combatantEngine, { id: "someone-elses-combatant", owner: "player-2" }) }],
    });
    badge.onTurnStart({ combatId: "c1", round: 1, combatantId: "someone-elses-combatant", kind: "actor", initiative: null });
    expect(badge.get()).toBe(0);
    expect(notify).not.toHaveBeenCalled();
  });

  it("does not bind the notice for a GM viewer, even for a combatant they own", () => {
    const store = new DocumentStore();
    const combat = fakeCombatApi(store, { selfId: "gm-1", role: "gm" });
    const badge = new TurnBadge();
    const notify = vi.fn(() => ({ dismiss() {} }));
    render(CombatTrackerPanel, {
      props: { badge },
      context: setAppContextForTest({ store, documents: store, combat, viewedSceneId: "scene-1", role: "gm", selfId: "gm-1", notify }),
    });
    const combatantEngine: CombatantEngine = { kind: { type: "actor", token_id: null, actor_id: null }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {} };
    store.applyCommand({
      seq: 1, world_id: "w1", author: "a", ts: 0,
      ops: [{ op: "create", doc: buildCombatantDoc("w1", "combat-1", combatantEngine, { id: "gm-owned", owner: "gm-1" }) }],
    });
    badge.onTurnStart({ combatId: "c1", round: 1, combatantId: "gm-owned", kind: "actor", initiative: null });
    expect(badge.get()).toBe(0);
    expect(notify).not.toHaveBeenCalled();
  });

  it("a rejected create surfaces through notify and resets busy", async () => {
    const store = new DocumentStore();
    const combat = fakeCombatApi(store);
    combat.rejectNext("createCombat", "no such scene");
    const notify = vi.fn(() => ({ dismiss() {} }));
    const { getByTestId } = render(CombatTrackerPanel, {
      props: { badge: new TurnBadge() },
      context: setAppContextForTest({ store, documents: store, combat, viewedSceneId: "scene-1", role: "gm", notify }),
    });
    const button = getByTestId("combat-tracker:create") as HTMLButtonElement;
    await fireEvent.click(button);
    expect(notify).toHaveBeenCalledWith("no such scene", "warning");
    expect(button.disabled).toBe(false);
  });
});

describe("CombatTrackerPanel reorder wiring", () => {
  function twoCombatantCombat(): { store: DocumentStore; combatId: string } {
    const store = new DocumentStore();
    const c = combatOn("scene-1", { id: "c1", active: true });
    const engineA: CombatantEngine = { kind: { type: "actor", token_id: null, actor_id: null }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {} };
    const engineB: CombatantEngine = { kind: { type: "actor", token_id: null, actor_id: null }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {} };
    const a = buildCombatantDoc("w1", "c1", engineA, { id: "a", name: "a" });
    const b = buildCombatantDoc("w1", "c1", engineB, { id: "b", name: "b" });
    (c.engine as { order: string[] }).order = ["a", "b"];
    store.applyCommand({ seq: 1, world_id: "w1", author: "x", ts: 0, ops: [{ op: "create", doc: c }, { op: "create", doc: a }, { op: "create", doc: b }] });
    return { store, combatId: "c1" };
  }

  it("a completed pointer drag past the other row's midpoint dispatches ONE reorder with moveInOrder's result", async () => {
    const { store, combatId } = twoCombatantCombat();
    const combat = fakeCombatApi(store, { role: "gm" });
    const { container } = render(CombatTrackerPanel, {
      props: { badge: new TurnBadge() },
      context: setAppContextForTest({ store, documents: store, combat, viewedSceneId: "scene-1", role: "gm" }),
    });
    const rowEls = Array.from(container.querySelectorAll(".rows > div")) as HTMLElement[];
    expect(rowEls.length).toBe(2);
    rowEls[0].getBoundingClientRect = () => ({ top: 0, height: 40, bottom: 40, left: 0, right: 0, width: 0, x: 0, y: 0, toJSON: () => ({}) });
    rowEls[1].getBoundingClientRect = () => ({ top: 40, height: 40, bottom: 80, left: 0, right: 0, width: 0, x: 0, y: 40, toJSON: () => ({}) });
    const handle = rowEls[0].querySelector("button.drag-handle") as HTMLButtonElement;
    await fireEvent.pointerDown(handle, { clientY: 0 });
    await fireEvent(window, new PointerEvent("pointermove", { clientY: 70 }));
    await fireEvent(window, new PointerEvent("pointerup", { clientY: 70 }));
    expect(combat.calls.reorder).toEqual([[combatId, ["b", "a"]]]);
  });

  it("a two-step pointer drag (from 0 to 2 of three rows) discriminates argument order — moveInOrder(order, 0, 2) differs from moveInOrder(order, 2, 0)", async () => {
    const store = new DocumentStore();
    const c = combatOn("scene-1", { id: "c1", active: true });
    const mk = (id: string) => buildCombatantDoc("w1", "c1", { kind: { type: "actor", token_id: null, actor_id: null }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {} } as CombatantEngine, { id, name: id });
    (c.engine as { order: string[] }).order = ["a", "b", "c"];
    store.applyCommand({ seq: 1, world_id: "w1", author: "x", ts: 0, ops: [{ op: "create", doc: c }, { op: "create", doc: mk("a") }, { op: "create", doc: mk("b") }, { op: "create", doc: mk("c") }] });
    const combat = fakeCombatApi(store, { role: "gm" });
    const { container } = render(CombatTrackerPanel, {
      props: { badge: new TurnBadge() },
      context: setAppContextForTest({ store, documents: store, combat, viewedSceneId: "scene-1", role: "gm" }),
    });
    const rowEls = Array.from(container.querySelectorAll(".rows > div")) as HTMLElement[];
    expect(rowEls.length).toBe(3);
    const stub = (top: number): DOMRect => ({ top, height: 40, bottom: top + 40, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) });
    rowEls[0].getBoundingClientRect = () => stub(0);
    rowEls[1].getBoundingClientRect = () => stub(40);
    rowEls[2].getBoundingClientRect = () => stub(80);
    const handle = rowEls[0].querySelector("button.drag-handle") as HTMLButtonElement;
    await fireEvent.pointerDown(handle, { clientY: 0 });
    await fireEvent(window, new PointerEvent("pointermove", { clientY: 110 })); // past both other midpoints (60, 100)
    await fireEvent(window, new PointerEvent("pointerup", { clientY: 110 }));
    // moveInOrder(["a","b","c"], 0, 2) => ["b","c","a"]; the swapped-argument bug would instead
    // produce moveInOrder(["a","b","c"], 2, 0) => ["c","a","b"] — the two are NOT equal, so this
    // assertion is direction-sensitive, unlike a one-step (adjacent) move.
    expect(combat.calls.reorder).toEqual([["c1", ["b", "c", "a"]]]);
  });

  it("Alt+ArrowDown on a focused row dispatches the one-step move", async () => {
    const { store, combatId } = twoCombatantCombat();
    const combat = fakeCombatApi(store, { role: "gm" });
    const { container } = render(CombatTrackerPanel, {
      props: { badge: new TurnBadge() },
      context: setAppContextForTest({ store, documents: store, combat, viewedSceneId: "scene-1", role: "gm" }),
    });
    const rowEls = Array.from(container.querySelectorAll(".rows > div")) as HTMLElement[];
    await fireEvent.keyDown(rowEls[0], { key: "ArrowDown", altKey: true });
    expect(combat.calls.reorder).toEqual([[combatId, ["b", "a"]]]);
  });

  it("a player without edit affordance gets neither a drag handle nor the keyboard move", async () => {
    const { store } = twoCombatantCombat();
    const combat = fakeCombatApi(store, { role: "player" });
    combat.setCanAct({ edit: false });
    const { container } = render(CombatTrackerPanel, {
      props: { badge: new TurnBadge() },
      context: setAppContextForTest({ store, documents: store, combat, viewedSceneId: "scene-1", role: "player" }),
    });
    expect(container.querySelector("button.drag-handle")).toBeNull();
    const rowEls = Array.from(container.querySelectorAll(".rows > div")) as HTMLElement[];
    await fireEvent.keyDown(rowEls[0], { key: "ArrowDown", altKey: true });
    expect(combat.calls.reorder).toBeUndefined();
  });
});

describe("CombatTrackerPanel whole-session pause", () => {
  function pausedCombat(paused: boolean): DocumentStore {
    const store = new DocumentStore();
    const c = combatOn("scene-1", { id: "c1", active: true });
    const engine: CombatantEngine = { kind: { type: "actor", token_id: null, actor_id: null }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {} };
    (c.engine as { order: string[] }).order = ["a", "b"];
    store.applyCommand({
      seq: 1, world_id: "w1", author: "x", ts: 0,
      ops: [
        { op: "create", doc: c },
        { op: "create", doc: buildCombatantDoc("w1", "c1", engine, { id: "a", name: "a" }) },
        { op: "create", doc: buildCombatantDoc("w1", "c1", engine, { id: "b", name: "b" }) },
        { op: "create", doc: buildWorldSettingsDoc("w1", { session: { paused, pauseAudio: false } }) },
      ],
    });
    return store;
  }

  it("a paused session disables a player's combat controls, shows the notice, and blocks the keyboard reorder", async () => {
    const store = pausedCombat(true);
    const combat = fakeCombatApi(store, { role: "player" });
    combat.setCanAct({ edit: true });
    const { container, getByTestId } = render(CombatTrackerPanel, {
      props: { badge: new TurnBadge() },
      context: setAppContextForTest({ store, documents: store, combat, viewedSceneId: "scene-1", role: "player" }),
    });
    expect(getByTestId("combat-tracker:paused").textContent).toBe("combatTracker.paused");
    const controls = Array.from(container.querySelectorAll("button.drag-handle, [data-testid^='combat-tracker:hide-'], [data-testid='combat-tracker:add-event']")) as HTMLButtonElement[];
    expect(controls.length).toBeGreaterThan(0);
    for (const el of controls) expect(el.closest("fieldset[disabled]") !== null || el.disabled).toBe(true);
    const rowEls = Array.from(container.querySelectorAll(".rows > div")) as HTMLElement[];
    await fireEvent.keyDown(rowEls[0], { key: "ArrowDown", altKey: true });
    expect(combat.calls.reorder).toBeUndefined();
  });

  it("the GM keeps every control while paused, and a player keeps them when not paused", () => {
    const gmStore = pausedCombat(true);
    render(CombatTrackerPanel, {
      props: { badge: new TurnBadge() },
      context: setAppContextForTest({ store: gmStore, documents: gmStore, combat: fakeCombatApi(gmStore, { role: "gm" }), viewedSceneId: "scene-1", role: "gm" }),
    });
    expect(document.querySelector("[data-testid='combat-tracker:paused']")).toBeNull();
    expect((document.querySelector("button.drag-handle") as HTMLButtonElement).disabled).toBe(false);
    cleanup();
    const liveStore = pausedCombat(false);
    const combat = fakeCombatApi(liveStore, { role: "player" });
    combat.setCanAct({ edit: true });
    render(CombatTrackerPanel, {
      props: { badge: new TurnBadge() },
      context: setAppContextForTest({ store: liveStore, documents: liveStore, combat, viewedSceneId: "scene-1", role: "player" }),
    });
    expect(document.querySelector("[data-testid='combat-tracker:paused']")).toBeNull();
    expect((document.querySelector("button.drag-handle") as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("CombatTrackerPanel current-turn scroll", () => {
  it("scrolls the rows region so the current-turn row is in view when the turn changes", async () => {
    const store = new DocumentStore();
    const c = combatOn("scene-1", { id: "c1", active: true });
    const engine: CombatantEngine = { kind: { type: "actor", token_id: null, actor_id: null }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {} };
    (c.engine as { order: string[]; turn: string | null }).order = ["a", "b"];
    (c.engine as { turn: string | null }).turn = "a";
    store.applyCommand({
      seq: 1, world_id: "w1", author: "x", ts: 0,
      ops: [{ op: "create", doc: c }, { op: "create", doc: buildCombatantDoc("w1", "c1", engine, { id: "a", name: "a" }) }, { op: "create", doc: buildCombatantDoc("w1", "c1", engine, { id: "b", name: "b" }) }],
    });
    const { container } = render(CombatTrackerPanel, {
      props: { badge: new TurnBadge() },
      context: setAppContextForTest({ store, documents: store, combat: fakeCombatApi(store, { role: "gm" }), viewedSceneId: "scene-1", role: "gm" }),
    });
    // jsdom has no layout: the region is an 88px window over the top of the list, row b sits below it.
    const body = container.querySelector(".body") as HTMLElement;
    let scrollTop = 0;
    Object.defineProperty(body, "scrollTop", { get: () => scrollTop, set: (v: number) => (scrollTop = v) });
    body.getBoundingClientRect = () => ({ top: 100, bottom: 188 }) as DOMRect;
    const [, rowB] = Array.from(container.querySelectorAll(".rows > div")) as HTMLElement[];
    rowB.getBoundingClientRect = () => ({ top: 200 - scrollTop, bottom: 285 - scrollTop }) as DOMRect;

    store.applyCommand({ seq: 2, world_id: "w1", author: "x", ts: 0, ops: [{ op: "update", doc_id: "c1", changes: [{ path: "/engine/turn", old: "a", new: "b" }] }] });
    await vi.waitFor(() => expect(scrollTop).toBe(100));
  });

  it("scrolls the panel root, not the rows region, when the tracker is one scrolling column", async () => {
    const store = new DocumentStore();
    const c = combatOn("scene-1", { id: "c1", active: true });
    const engine: CombatantEngine = { kind: { type: "actor", token_id: null, actor_id: null }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {} };
    (c.engine as { order: string[]; turn: string | null }).order = ["a", "b"];
    (c.engine as { turn: string | null }).turn = "a";
    store.applyCommand({
      seq: 1, world_id: "w1", author: "x", ts: 0,
      ops: [{ op: "create", doc: c }, { op: "create", doc: buildCombatantDoc("w1", "c1", engine, { id: "a", name: "a" }) }, { op: "create", doc: buildCombatantDoc("w1", "c1", engine, { id: "b", name: "b" }) }],
    });
    // jsdom has no layout: a 100px panel cannot hold the 100px short header plus the 44px bottom bar, so the column layout is chosen.
    const rectSpy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.classList.contains("combat-tracker")) return { top: 100, bottom: 200, height: 100 } as DOMRect;
      if (this.classList.contains("short-probe")) return { height: 100 } as DOMRect;
      if (this.classList.contains("probe")) return { height: 200 } as DOMRect;
      if (this.classList.contains("bar")) return { height: 44 } as DOMRect;
      return { top: 0, bottom: 0, height: 0 } as DOMRect;
    });
    try {
      const { container } = render(CombatTrackerPanel, {
        props: { badge: new TurnBadge() },
        context: setAppContextForTest({ store, documents: store, combat: fakeCombatApi(store, { role: "gm" }), viewedSceneId: "scene-1", role: "gm" }),
      });
      const root = container.querySelector("section.combat-tracker") as HTMLElement;
      const body = container.querySelector(".body") as HTMLElement;
      await vi.waitFor(() => expect(root.classList.contains("column")).toBe(true));
      let rootScroll = 0;
      let bodyScroll = 0;
      Object.defineProperty(root, "scrollTop", { get: () => rootScroll, set: (v: number) => (rootScroll = v) });
      Object.defineProperty(body, "scrollTop", { get: () => bodyScroll, set: (v: number) => (bodyScroll = v) });
      const [, rowB] = Array.from(container.querySelectorAll(".rows > div")) as HTMLElement[];
      rowB.getBoundingClientRect = () => ({ top: 300 - rootScroll, bottom: 385 - rootScroll }) as DOMRect;

      store.applyCommand({ seq: 2, world_id: "w1", author: "x", ts: 0, ops: [{ op: "update", doc_id: "c1", changes: [{ path: "/engine/turn", old: "a", new: "b" }] }] });
      await vi.waitFor(() => expect(rootScroll).toBe(200));
      expect(bodyScroll).toBe(0);
    } finally {
      rectSpy.mockRestore();
    }
  });
});

describe("CombatTrackerPanel layout choice", () => {
  /** A store holding one active combat with `count` combatants and the order that lists them. */
  function combatWith(count: number): DocumentStore {
    const store = new DocumentStore();
    const c = combatOn("scene-1", { id: "c1", active: true });
    const engine: CombatantEngine = { kind: { type: "actor", token_id: null, actor_id: null }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {} };
    const ids = Array.from({ length: count }, (_, i) => "m" + i);
    (c.engine as { order: string[] }).order = ids;
    store.applyCommand({ seq: 1, world_id: "w1", author: "x", ts: 0, ops: [{ op: "create", doc: c }, ...ids.map((id) => ({ op: "create" as const, doc: buildCombatantDoc("w1", "c1", engine, { id, name: id }) }))] });
    return store;
  }

  /** Renders the panel in a root of `rootHeight` px whose full header copy is 100px, short header copy 60px, bottom bar 44px and rows `rowHeight` px each (80 unless given). */
  function mountAt(rootHeight: number, store: DocumentStore, rowHeight = 80) {
    const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.classList.contains("combat-tracker")) return { top: 0, bottom: rootHeight, height: rootHeight } as DOMRect;
      if (this.classList.contains("short-probe")) return { height: 60 } as DOMRect;
      if (this.classList.contains("probe")) return { height: 100 } as DOMRect;
      if (this.classList.contains("bar")) return { height: 44 } as DOMRect;
      if (this.classList.contains("row-wrap")) return { height: rowHeight } as DOMRect;
      return { top: 0, bottom: 0, height: 0 } as DOMRect;
    });
    // jsdom does not resolve the list region's CSS minimum height, so the spy supplies the 44px the stylesheet sets.
    const realStyle = window.getComputedStyle.bind(window);
    const styleSpy = vi.spyOn(window, "getComputedStyle").mockImplementation((el: Element, pseudo?: string | null) => {
      const style = realStyle(el, pseudo);
      return el.classList.contains("body") ? new Proxy(style, { get: (target, key) => (key === "minHeight" ? "44px" : Reflect.get(target, key) as unknown) }) : style;
    });
    const view = render(CombatTrackerPanel, {
      props: { badge: new TurnBadge() },
      context: setAppContextForTest({ store, documents: store, combat: fakeCombatApi(store, { role: "gm" }), viewedSceneId: "scene-1", role: "gm" }),
    });
    return { ...view, restore: () => { spy.mockRestore(); styleSpy.mockRestore(); } };
  }

  it("keeps the full header when the header, the bar and the two real rows fit (100 + 44 + 160)", async () => {
    const { container, queryByLabelText, restore } = mountAt(304, combatWith(3));
    try {
      await vi.waitFor(() => expect(container.querySelector(".rows")).not.toBeNull());
      expect(queryByLabelText("combatTracker.moreActions")).toBeNull();
      expect(container.querySelector("section.combat-tracker")?.classList.contains("column")).toBe(false);
    } finally {
      restore();
    }
  });

  it("moves to the menu header when the two real rows do not fit, though the minimum row would", async () => {
    const { container, getByLabelText, restore } = mountAt(303, combatWith(3));
    try {
      await vi.waitFor(() => expect(getByLabelText("combatTracker.moreActions")).toBeTruthy());
      expect(container.querySelector("section.combat-tracker")?.classList.contains("column")).toBe(false);
    } finally {
      restore();
    }
  });

  it("scrolls as one column only when the short header, the bar and the 44px list minimum do not fit (60 + 44 + 44), not for a tall real row", async () => {
    const fits = mountAt(148, combatWith(3), 148);
    try {
      await vi.waitFor(() => expect(fits.container.querySelector(".rows")).not.toBeNull());
      expect(fits.container.querySelector("section.combat-tracker")?.classList.contains("column")).toBe(false);
    } finally {
      fits.restore();
      cleanup();
    }
    const tight = mountAt(147, combatWith(3));
    try {
      await vi.waitFor(() => expect(tight.container.querySelector("section.combat-tracker")?.classList.contains("column")).toBe(true));
    } finally {
      tight.restore();
    }
  });

  it("counts a missing second row as the minimum, and re-runs the choice when a combatant is added", async () => {
    const store = combatWith(1);
    const { container, queryByLabelText, getByLabelText, restore } = mountAt(268, store);
    try {
      await vi.waitFor(() => expect(container.querySelectorAll(".rows > div").length).toBe(1));
      // One real row (80) plus the minimum for the missing second: 100 + 44 + 80 + 44 fits 268.
      expect(queryByLabelText("combatTracker.moreActions")).toBeNull();
      const engine: CombatantEngine = { kind: { type: "actor", token_id: null, actor_id: null }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {} };
      store.applyCommand({
        seq: 2, world_id: "w1", author: "x", ts: 0,
        ops: [
          { op: "create", doc: buildCombatantDoc("w1", "c1", engine, { id: "late", name: "late" }) },
          { op: "update", doc_id: "c1", changes: [{ path: "/engine/order", old: ["m0"], new: ["m0", "late"] }] },
        ],
      });
      // Two real rows now need 100 + 44 + 160, which does not fit 268.
      await vi.waitFor(() => expect(getByLabelText("combatTracker.moreActions")).toBeTruthy());
    } finally {
      restore();
    }
  });
});

describe("CombatTrackerPanel row menu", () => {
  function oneCombatant(opts: { initiative?: number | null; current?: boolean } = {}): DocumentStore {
    const store = new DocumentStore();
    const c = combatOn("scene-1", { id: "c1", active: true });
    const engine: CombatantEngine = { kind: { type: "actor", token_id: null, actor_id: null }, initiative: opts.initiative ?? null, tiebreak: 0, defeated: false, group: null, resources: {} };
    (c.engine as { order: string[]; turn: string | null }).order = ["a"];
    if (opts.current) (c.engine as { turn: string | null }).turn = "a";
    store.applyCommand({ seq: 1, world_id: "w1", author: "x", ts: 0, ops: [{ op: "create", doc: c }, { op: "create", doc: buildCombatantDoc("w1", "c1", engine, { id: "a", name: "a" }) }] });
    return store;
  }

  function mountPanel(store: DocumentStore) {
    const combat = fakeCombatApi(store, { role: "gm" });
    const view = render(CombatTrackerPanel, {
      props: { badge: new TurnBadge() },
      context: setAppContextForTest({ store, documents: store, combat, viewedSceneId: "scene-1", role: "gm" }),
    });
    return { ...view, combat };
  }

  it("Remove combatant removes only once the confirm dialog is accepted", async () => {
    const { getByLabelText, getByTestId, combat } = mountPanel(oneCombatant());
    vi.mocked(confirmDialog).mockResolvedValue(false);
    await fireEvent.click(getByLabelText("combatTracker.rowActions"));
    await fireEvent.click(getByTestId("context-menu-item-remove"));
    await vi.waitFor(() => expect(confirmDialog).toHaveBeenCalledTimes(1));
    expect(combat.calls.removeCombatant).toBeUndefined();
    vi.mocked(confirmDialog).mockResolvedValue(true);
    await fireEvent.click(getByLabelText("combatTracker.rowActions"));
    await fireEvent.click(getByTestId("context-menu-item-remove"));
    await vi.waitFor(() => expect(combat.calls.removeCombatant).toEqual([["a"]]));
  });

  it("Clear initiative sets that combatant's initiative to null through the one clear intent", async () => {
    const { getByLabelText, getByTestId, combat } = mountPanel(oneCombatant({ initiative: 12 }));
    await fireEvent.click(getByLabelText("combatTracker.rowActions"));
    await fireEvent.click(getByTestId("context-menu-item-clear"));
    expect(combat.calls.clearInitiative).toEqual([["c1", ["a"]]]);
  });

  it("Remove combatant removes the combatant holding the turn too", async () => {
    const { getByLabelText, getByTestId, combat } = mountPanel(oneCombatant({ current: true }));
    vi.mocked(confirmDialog).mockResolvedValue(true);
    await fireEvent.click(getByLabelText("combatTracker.rowActions"));
    await fireEvent.click(getByTestId("context-menu-item-remove"));
    await vi.waitFor(() => expect(combat.calls.removeCombatant).toEqual([["a"]]));
  });

  it("a touch long press on the row opens the menu, but a long press on the grip that arms a reorder drag opens none", async () => {
    vi.useFakeTimers();
    try {
      const { getByTestId, queryAllByRole } = mountPanel(oneCombatant());
      const row = getByTestId("combat-tracker:row-a");
      const touch = { pointerType: "touch", clientX: 5, clientY: 5 };
      // Control: a hold on the row's surface (not the grip) opens the menu through the same wiring.
      await fireEvent.pointerDown(row, touch);
      await vi.advanceTimersByTimeAsync(600);
      expect(queryAllByRole("menuitem").length).toBe(7);
      await fireEvent.pointerUp(row, touch);
      cleanup();

      const second = mountPanel(oneCombatant());
      const grip = second.container.querySelector("button.drag-handle") as HTMLButtonElement;
      await fireEvent.pointerDown(grip, touch);
      await vi.advanceTimersByTimeAsync(600);
      expect(second.queryAllByRole("menuitem").length).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("right-click on a row opens the one panel menu", async () => {
    const { getByTestId, getAllByRole } = mountPanel(oneCombatant());
    await fireEvent.contextMenu(getByTestId("combat-tracker:row-a"), { clientX: 10, clientY: 10 });
    expect(getAllByRole("menuitem").length).toBe(7);
  });
});

describe("CombatTrackerPanel row list arrow keys", () => {
  it("makes the name buttons one Tab stop and ArrowDown moves to the next row's name", async () => {
    const store = new DocumentStore();
    const c = combatOn("scene-1", { id: "c1", active: true });
    const engine: CombatantEngine = { kind: { type: "actor", token_id: null, actor_id: null }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {} };
    (c.engine as { order: string[] }).order = ["a", "b"];
    store.applyCommand({ seq: 1, world_id: "w1", author: "x", ts: 0, ops: [
      { op: "create", doc: c },
      { op: "create", doc: buildCombatantDoc("w1", "c1", engine, { id: "a", name: "a" }) },
      { op: "create", doc: buildCombatantDoc("w1", "c1", engine, { id: "b", name: "b" }) },
    ] });
    const combat = fakeCombatApi(store, { role: "gm" });
    const { container } = render(CombatTrackerPanel, {
      props: { badge: new TurnBadge() },
      context: setAppContextForTest({ store, documents: store, combat, viewedSceneId: "scene-1", role: "gm" }),
    });
    const names = [...container.querySelectorAll<HTMLElement>(".rows .name")];
    expect(names).toHaveLength(2);
    expect(names.filter((n) => n.getAttribute("tabindex") === "0")).toHaveLength(1);
    names[0]!.focus();
    await fireEvent.keyDown(names[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(names[1]);
  });
});

describe("CombatTrackerPanel groups", () => {
  /** One combatant `a` (optionally hidden), plus the group `g1` when `withGroup`. */
  function grouped(opts: { withGroup?: boolean; hidden?: boolean } = {}): DocumentStore {
    const store = new DocumentStore();
    const c = combatOn("scene-1", { id: "c1", active: true });
    const engine: CombatantEngine = { kind: { type: "actor", token_id: null, actor_id: null }, initiative: null, tiebreak: 0, defeated: false, group: opts.withGroup ? "g1" : null, resources: {} };
    (c.engine as { order: string[] }).order = ["a"];
    const ops: { op: "create"; doc: WireDocument }[] = [
      { op: "create", doc: c },
      { op: "create", doc: buildCombatantDoc("w1", "c1", engine, { id: "a", name: "a", hidden: opts.hidden }) },
    ];
    if (opts.withGroup) ops.push({ op: "create", doc: buildCombatantGroupDoc("w1", "c1", "Wolves", undefined, "g1") });
    store.applyCommand({ seq: 1, world_id: "w1", author: "x", ts: 0, ops });
    return store;
  }

  function mount(store: DocumentStore, role: "gm" | "player" = "gm", t?: (key: string, params?: Record<string, unknown>) => string) {
    const combat = fakeCombatApi(store, { role });
    const view = render(CombatTrackerPanel, {
      props: { badge: new TurnBadge() },
      context: setAppContextForTest({ store, documents: store, combat, viewedSceneId: "scene-1", role, ...(t ? { t } : {}) }),
    });
    return { ...view, combat };
  }

  it("the row menu's Group entry opens a picker, and choosing No group calls setGroup with null", async () => {
    const { getByLabelText, getByTestId, queryByTestId, combat } = mount(grouped({ withGroup: true }));
    expect(queryByTestId("combat-tracker:group-select-a")).toBeNull();
    await fireEvent.click(getByLabelText("combatTracker.rowActions"));
    await fireEvent.click(getByTestId("context-menu-item-group"));
    await pickOption(getByTestId("combat-tracker:group-select-a"), { value: "" });
    expect(combat.calls.setGroup).toEqual([["a", null]]);
    expect(queryByTestId("combat-tracker:group-select-a")).toBeNull();
  });

  it("the row menu has no Group entry while the combat has no group", async () => {
    const { getByLabelText, queryByTestId } = mount(grouped());
    await fireEvent.click(getByLabelText("combatTracker.rowActions"));
    expect(queryByTestId("context-menu-item-group")).toBeNull();
  });

  it("a declined confirmation deletes no group; an accepted one deletes it", async () => {
    const { getByTestId, combat } = mount(grouped({ withGroup: true }));
    vi.mocked(confirmDialog).mockResolvedValue(false);
    await fireEvent.click(getByTestId("combat-tracker:group-delete-g1"));
    await vi.waitFor(() => expect(confirmDialog).toHaveBeenCalledTimes(1));
    expect(combat.calls.deleteGroup).toBeUndefined();
    vi.mocked(confirmDialog).mockResolvedValue(true);
    await fireEvent.click(getByTestId("combat-tracker:group-delete-g1"));
    await vi.waitFor(() => expect(combat.calls.deleteGroup).toEqual([["g1"]]));
  });

  it("a right click on a group row deletes the group through the same confirmation", async () => {
    const { getByTestId, combat } = mount(grouped({ withGroup: true }));
    vi.mocked(confirmDialog).mockResolvedValue(true);
    await fireEvent.contextMenu(getByTestId("combat-tracker:group-g1"));
    expect(getByTestId("context-menu-item-back-up")).toBeTruthy();
    expect(getByTestId("context-menu-item-restore")).toBeTruthy();
    await fireEvent.click(getByTestId("context-menu-item-delete"));
    await vi.waitFor(() => expect(combat.calls.deleteGroup).toEqual([["g1"]]));
  });

  it("renames a group on change and restores the old name when the field is emptied", async () => {
    const { getByTestId, combat } = mount(grouped({ withGroup: true }));
    const input = getByTestId("combat-tracker:group-g1").querySelector("input") as HTMLInputElement;
    await fireEvent.change(input, { target: { value: "Pack" } });
    expect(combat.calls.renameGroup).toEqual([["g1", "Pack"]]);
    await fireEvent.change(input, { target: { value: "  " } });
    expect(combat.calls.renameGroup).toHaveLength(1);
    expect(input.value).toBe("Wolves");
  });

  it("the group picker closes on Escape, on a press outside, and when the last group is deleted", async () => {
    const store = grouped({ withGroup: true });
    const { getByLabelText, getByTestId, queryByTestId } = mount(store);
    const open = async () => {
      await fireEvent.click(getByLabelText("combatTracker.rowActions"));
      await fireEvent.click(getByTestId("context-menu-item-group"));
      expect(getByTestId("combat-tracker:group-select-a")).toBeTruthy();
    };
    await open();
    await fireEvent.keyDown(window, { key: "Escape" });
    expect(queryByTestId("combat-tracker:group-select-a")).toBeNull();
    await open();
    await fireEvent.pointerDown(document.body);
    expect(queryByTestId("combat-tracker:group-select-a")).toBeNull();
    await open();
    const group = store.get("g1") as WireDocument;
    store.applyCommand({ seq: 2, world_id: "w1", author: "x", ts: 0, ops: [{ op: "delete", doc: group }] });
    await vi.waitFor(() => expect(queryByTestId("combat-tracker:group-select-a")).toBeNull());
  });

  it("Escape closes only the group picker, not a floating panel's handler", async () => {
    const { getByLabelText, getByTestId, queryByTestId } = mount(grouped({ withGroup: true }));
    const panelEscape = vi.fn(() => true);
    const dispose = escapeCoordinator.register(ESCAPE_PRIORITY.FLOATING_PANEL, panelEscape);
    try {
      await fireEvent.click(getByLabelText("combatTracker.rowActions"));
      await fireEvent.click(getByTestId("context-menu-item-group"));
      await fireEvent.keyDown(window, { key: "Escape" });
      expect(queryByTestId("combat-tracker:group-select-a")).toBeNull();
      expect(panelEscape).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it("opening the group picker focuses its control, and Escape returns focus to the row menu button", async () => {
    const { getByLabelText, getByTestId } = mount(grouped({ withGroup: true }));
    const menuButton = getByLabelText("combatTracker.rowActions");
    await fireEvent.click(menuButton);
    await fireEvent.click(getByTestId("context-menu-item-group"));
    await vi.waitFor(() => expect(document.activeElement).toBe(getByTestId("combat-tracker:group-select-a")));
    await fireEvent.keyDown(window, { key: "Escape" });
    expect(document.activeElement).toBe(menuButton);
  });

  it("a press elsewhere in the row closes the group picker", async () => {
    const { getByLabelText, getByTestId, queryByTestId } = mount(grouped({ withGroup: true }));
    await fireEvent.click(getByLabelText("combatTracker.rowActions"));
    await fireEvent.click(getByTestId("context-menu-item-group"));
    await fireEvent.pointerDown(getByTestId("combat-tracker:row-a"));
    expect(queryByTestId("combat-tracker:group-select-a")).toBeNull();
  });

  it("the group picker closes when focus leaves it", async () => {
    const { getByLabelText, getByTestId, queryByTestId } = mount(grouped({ withGroup: true }));
    await fireEvent.click(getByLabelText("combatTracker.rowActions"));
    await fireEvent.click(getByTestId("context-menu-item-group"));
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    await fireEvent.focusOut(getByTestId("combat-tracker:group-select-a"), { relatedTarget: outside });
    outside.remove();
    expect(queryByTestId("combat-tracker:group-select-a")).toBeNull();
  });

  it("each group's name field and Delete button name their group", () => {
    const store = grouped({ withGroup: true });
    store.applyCommand({ seq: 2, world_id: "w1", author: "x", ts: 0, ops: [{ op: "create", doc: buildCombatantGroupDoc("w1", "c1", "Rats", undefined, "g2") }] });
    const { getByTestId } = mount(store, "gm", (key, params) => (params ? key + ":" + String(params.name) : key));
    const names = ["g1", "g2"].map((id) => getByTestId("combat-tracker:group-" + id).querySelector("input")?.getAttribute("aria-label"));
    const deletes = ["g1", "g2"].map((id) => getByTestId("combat-tracker:group-delete-" + id).getAttribute("aria-label"));
    expect(new Set(names).size).toBe(2);
    expect(new Set(deletes).size).toBe(2);
    expect(names[0]).toContain("Wolves");
    expect(deletes[1]).toContain("Rats");
  });

  it("shows no group list to a player who may not edit the combat", () => {
    const { queryByTestId } = mount(grouped({ withGroup: true }), "player");
    expect(queryByTestId("combat-tracker:groups")).toBeNull();
  });
});
