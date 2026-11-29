import { describe, it, expect, afterEach } from "vitest";
import { tick } from "svelte";
import { render, fireEvent, cleanup } from "@testing-library/svelte";
import { TokenSelection } from "@shadowcat/ui-kit";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { DocumentStore, buildCombatDoc, buildCombatantDoc, buildCombatantGroupDoc, newCombatEngine, type CombatantEngine, type WireDocument } from "@shadowcat/core";
import AddCombatants from "./AddCombatants.svelte";
import { fakeCombatApi } from "./__fixtures__/fakeCombatApi";
import type { Row } from "./model";

/**
 * Opens the app dropdown behind `trigger` and returns its option elements.
 * @param trigger - The dropdown's trigger button.
 * @returns The option elements in display order.
 * @example
 * ```
 * const options = await openOptions(screen.getByTestId("filter-kind"));
 * ```
 */
async function openOptions(trigger: HTMLElement): Promise<HTMLElement[]> {
  await fireEvent.click(trigger);
  return Array.from(document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]'));
}

/**
 * Opens the app dropdown behind `trigger` and clicks the option holding `value`.
 * @param trigger - The dropdown's trigger button.
 * @param value - The option's value.
 * @example
 * ```
 * await pickOption(screen.getByTestId("filter-kind"), "image");
 * ```
 */
async function pickOption(trigger: HTMLElement, value: string): Promise<void> {
  const option = (await openOptions(trigger)).find((o) => o.dataset.value === value);
  if (!option) throw new Error(`no option with value "${value}"`);
  await fireEvent.click(option);
}

/**
 * Reads the option values, labels and chosen value of the app dropdown behind `trigger`, leaving it closed.
 * @param trigger - The dropdown's trigger button.
 * @returns The option values and labels in display order, and the chosen value (null when none is chosen).
 * @example
 * ```
 * const { values, selected } = await readOptions(screen.getByTestId("filter-kind"));
 * ```
 */
async function readOptions(
  trigger: HTMLElement,
): Promise<{ values: string[]; labels: string[]; selected: string | null }> {
  const options = await openOptions(trigger);
  const result = {
    values: options.map((o) => o.dataset.value ?? ""),
    labels: options.map((o) => o.textContent?.trim() ?? ""),
    selected: options.find((o) => o.getAttribute("aria-selected") === "true")?.dataset.value ?? null,
  };
  await fireEvent.click(trigger);
  return result;
}

afterEach(() => cleanup());

function actorRow(id: string, tokenId: string | null): Row {
  const engine: CombatantEngine = { kind: { type: "actor", token_id: tokenId, actor_id: null }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {} };
  return { doc: buildCombatantDoc("w1", "combat-1", engine, { id }), kind: "actor", view: null, name: id, group: null, art: {} };
}

// A fixture-driven `plural` stub, distinct from the identity-echo `t` default: it names both
// the key AND the count it was called with, so a test can assert AddCombatants dispatched the
// right count through `ctx.plural` (the AppContext seam) without depending on the real ui-kit
// `i18n` singleton's actual English catalog text.
const fixturePlural = (key: string, count: number): string => `${key}=${count}`;

/** Creates a store already holding the combat document `"combat-1"`, which the component reads to ask
 * whether the combat's turn order may be edited. */
function storeWithCombat(): DocumentStore {
  const store = new DocumentStore();
  store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: buildCombatDoc("w1", newCombatEngine("scene-1"), "combat-1") }] });
  return store;
}

function renderAdd(rows: Row[], selectedTokenIds: string[], groups: WireDocument[] = []) {
  const store = storeWithCombat();
  const combat = fakeCombatApi(store);
  const tokenSelection = new TokenSelection();
  tokenSelection.set(selectedTokenIds);
  return {
    ...render(AddCombatants, {
      props: { combatId: "combat-1", rows, groups },
      context: setAppContextForTest({ store, documents: store, combat, tokenSelection, plural: fixturePlural }),
    }),
    combat,
  };
}

describe("AddCombatants", () => {
  it("counts only selected tokens NOT already in the combat", () => {
    const rows = [actorRow("a", "token-1")];
    const { getByTestId } = renderAdd(rows, ["token-1", "token-2"]);
    // token-1 is already in the combat (row "a"); only token-2 counts. Asserted through the
    // fixture-driven `ctx.plural` seam (see `fixturePlural`) rather than the real ui-kit `i18n`
    // singleton's English text, since the component now goes through AppContext for this.
    expect(getByTestId("combat-tracker:add-selected").textContent?.trim()).toBe("combatTracker.addSelected=1");
  });

  it("clicking Add selected calls addCombatants with the filtered token set", async () => {
    const rows = [actorRow("a", "token-1")];
    const { getByTestId, combat } = renderAdd(rows, ["token-1", "token-2"]);
    await fireEvent.click(getByTestId("combat-tracker:add-selected"));
    expect(combat.calls.addCombatants).toEqual([["combat-1", [{ tokenId: "token-2", hidden: false }]]]);
  });

  it("the hidden checkbox applies to the whole added batch", async () => {
    const { getByTestId, container, combat } = renderAdd([], ["token-1", "token-2"]);
    const checkbox = container.querySelector("input[type=checkbox]") as HTMLInputElement;
    await fireEvent.click(checkbox);
    await fireEvent.click(getByTestId("combat-tracker:add-selected"));
    expect(combat.calls.addCombatants).toEqual([["combat-1", [{ tokenId: "token-1", hidden: true }, { tokenId: "token-2", hidden: true }]]]);
  });

  it("an existing group picked in the picker is stamped on every added combatant", async () => {
    const { getByTestId, combat } = renderAdd([], ["token-1"], [buildCombatantGroupDoc("w1", "combat-1", "Wolves", undefined, "g1")]);
    await pickOption(getByTestId("combat-tracker:group-picker"), "g1");
    await fireEvent.click(getByTestId("combat-tracker:add-selected"));
    expect(combat.calls.addCombatants).toEqual([["combat-1", [{ tokenId: "token-1", hidden: false, group: "g1" }]]]);
    expect(combat.calls.createGroup).toBeUndefined();
  });

  it("the new-group choice creates the group first, then stamps its id on the batch", async () => {
    const { getByTestId, getByLabelText, combat } = renderAdd([], ["token-1"]);
    await pickOption(getByTestId("combat-tracker:group-picker"), "new");
    await fireEvent.input(getByLabelText("combatTracker.groupName"), { target: { value: "Wolves" } });
    await fireEvent.click(getByTestId("combat-tracker:add-selected"));
    expect(combat.calls.createGroup?.[0].slice(0, 2)).toEqual(["combat-1", "Wolves"]);
    expect(combat.calls.addCombatants).toEqual([["combat-1", [{ tokenId: "token-1", hidden: false, group: "new-group" }]]]);
  });

  it("the new-group choice with a blank name adds nothing", async () => {
    const { getByTestId, combat } = renderAdd([], ["token-1"]);
    await pickOption(getByTestId("combat-tracker:group-picker"), "new");
    await fireEvent.click(getByTestId("combat-tracker:add-selected"));
    expect(combat.calls.createGroup).toBeUndefined();
    expect(combat.calls.addCombatants).toBeUndefined();
  });

  it("is disabled when there are no addable selected tokens, and calls ctx.plural with count 0", () => {
    const { getByTestId } = renderAdd([], []);
    const btn = getByTestId("combat-tracker:add-selected") as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.textContent?.trim()).toBe("combatTracker.addSelected=0");
  });

  it("the event form requires a name", async () => {
    const { getByText, getByTestId, combat } = renderAdd([], []);
    await fireEvent.click(getByText("combatTracker.addEvent"));
    await fireEvent.click(getByTestId("combat-tracker:add-event"));
    expect(combat.calls.addEvent).toBeUndefined();
  });

  it("a blank lifespan parses to null (infinite)", async () => {
    const { getByText, getByLabelText, getByTestId, combat } = renderAdd([], []);
    await fireEvent.click(getByText("combatTracker.addEvent"));
    await fireEvent.input(getByLabelText("combatTracker.eventName"), { target: { value: "A rumble" } });
    await fireEvent.click(getByTestId("combat-tracker:add-event"));
    expect(combat.calls.addEvent).toEqual([["combat-1", { name: "A rumble", lifespan: null, message: null, hidden: false }]]);
  });

  it("submitting the event form calls addEvent with the parsed lifespan and message", async () => {
    const { getByText, getByLabelText, getByTestId, combat } = renderAdd([], []);
    await fireEvent.click(getByText("combatTracker.addEvent"));
    await fireEvent.input(getByLabelText("combatTracker.eventName"), { target: { value: "The floor shakes" } });
    await fireEvent.input(getByLabelText("combatTracker.eventLifespan"), { target: { value: "3" } });
    await fireEvent.input(getByLabelText("combatTracker.eventMessage"), { target: { value: "Rumble!" } });
    await fireEvent.click(getByTestId("combat-tracker:add-event"));
    expect(combat.calls.addEvent).toEqual([["combat-1", { name: "The floor shakes", lifespan: 3, message: "Rumble!", hidden: false }]]);
  });
});

describe("AddCombatants role gating", () => {
  function renderGated(canCreate: (docType: string) => boolean, canEdit: (doc: WireDocument, path: string) => boolean = () => true) {
    const store = storeWithCombat();
    return render(AddCombatants, {
      props: { combatId: "combat-1", rows: [], groups: [] },
      context: setAppContextForTest({ store, documents: store, combat: fakeCombatApi(store), canCreate, canEdit, plural: fixturePlural }),
    });
  }

  it("renders no controls when the user may not create combatants", () => {
    const { container } = renderGated(() => false);
    expect(container.querySelector("fieldset")).toBeNull();
  });

  it("renders the controls when the user may create combatants", () => {
    const asked: string[] = [];
    const { container } = renderGated((docType) => {
      asked.push(docType);
      return true;
    });
    expect(container.querySelector("fieldset")).not.toBeNull();
    expect(asked).toContain("combatant");
  });

  it("renders no controls when the combat's turn order is not editable, since adding rewrites it", () => {
    const edited: string[] = [];
    const { container } = renderGated(() => true, (doc, path) => {
      edited.push(`${doc.id}${path}`);
      return false;
    });
    expect(container.querySelector("fieldset")).toBeNull();
    expect(edited).toContain("combat-1/engine/order");
  });

  it("shows the controls once the combat document arrives after mount", async () => {
    const store = new DocumentStore();
    const { container } = render(AddCombatants, {
      props: { combatId: "combat-1", rows: [], groups: [] },
      context: setAppContextForTest({ store, documents: store, combat: fakeCombatApi(store), plural: fixturePlural }),
    });
    expect(container.querySelector("fieldset")).toBeNull();
    store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: buildCombatDoc("w1", newCombatEngine("scene-1"), "combat-1") }] });
    await tick();
    expect(container.querySelector("fieldset")).not.toBeNull();
  });

  it("offers the new-group choice only when the user may create combatant groups", async () => {
    const allowed = renderGated(() => true);
    const allowedPicker = allowed.getByTestId("combat-tracker:group-picker");
    expect(allowedPicker.getAttribute("aria-haspopup")).toBe("listbox");
    expect((await readOptions(allowedPicker)).values).toContain("new");
    cleanup();
    const denied = renderGated((docType) => docType !== "combatant-group");
    expect(denied.container.querySelector("fieldset")).not.toBeNull();
    expect((await readOptions(denied.getByTestId("combat-tracker:group-picker"))).values).not.toContain("new");
  });
});
