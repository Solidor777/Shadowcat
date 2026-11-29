import { describe, it, expect, vi } from "vitest";
import { tick } from "svelte";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { DocumentStore, buildFactionRegistryDoc, type WireDocument } from "@shadowcat/core";
import FactionsPanel from "./FactionsPanel.svelte";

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

function gmStoreWith(...docs: WireDocument[]) {
  const s = new DocumentStore();
  s.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: docs.map((doc) => ({ op: "create" as const, doc })) });
  return s;
}

describe("FactionsPanel field edits", () => {
  it("reads the raw stored value as `old` on a SECOND edit to the same field (OCC regression)", async () => {
    const dispatchIntent = vi.fn();
    const registry = buildFactionRegistryDoc("w1", { f1: { name: "Friendly", color: "#3fb950", stance: "friendly", movement: [] } }, "reg1");
    const store = gmStoreWith(registry);
    render(FactionsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: store, dispatchIntent }) });

    const nameInput = screen.getByLabelText("factions.name") as HTMLInputElement;

    // First edit: pristine doc, `old` correctly matches the stored value.
    await fireEvent.change(nameInput, { target: { value: "Allies" } });
    expect(dispatchIntent).toHaveBeenNthCalledWith(1, [
      { op: "update", doc_id: "reg1", changes: [{ path: "/engine/factions/f1/name", old: "Friendly", new: "Allies" }] },
    ]);

    // Apply the first write to the store, as the server would on success, before the second edit.
    store.applyCommand({
      seq: 2, world_id: "w1", author: "a", ts: 0,
      ops: [{ op: "update", doc_id: "reg1", changes: [{ path: "/engine/factions/f1/name", old: "Friendly", new: "Allies" }] }],
    });
    await tick();

    // Second edit to the SAME field: `old` must reflect the first write's result, not stay
    // hardcoded at null (a stale `old` gets rejected by the server's field-level OCC check).
    await fireEvent.change(nameInput, { target: { value: "Allies2" } });
    expect(dispatchIntent).toHaveBeenNthCalledWith(2, [
      { op: "update", doc_id: "reg1", changes: [{ path: "/engine/factions/f1/name", old: "Allies", new: "Allies2" }] },
    ]);
  });
});

describe("FactionsPanel stance control", () => {
  it("renders the stance as a listbox button and writes a picked stance with the stored pre-image", async () => {
    const dispatchIntent = vi.fn();
    const registry = buildFactionRegistryDoc("w1", { f1: { name: "Friendly", color: "#3fb950", stance: "friendly", movement: [] } }, "reg1");
    render(FactionsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(registry), dispatchIntent }) });
    const stance = screen.getByLabelText("factions.stance");
    expect(stance.getAttribute("aria-haspopup")).toBe("listbox");
    await pickOption(stance, "hostile");
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "reg1", changes: [{ path: "/engine/factions/f1/stance", old: "friendly", new: "hostile" }] },
    ]);
  });
});

describe("server-seeded faction registry", () => {
  it("mounting the panel never dispatches a registry create, even for a GM on an empty store (the server seeds it at world creation/join)", async () => {
    const dispatchIntent = vi.fn();
    render(FactionsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: new DocumentStore(), dispatchIntent }) });
    await Promise.resolve();
    expect(dispatchIntent).not.toHaveBeenCalled();
  });
});

describe("FactionsPanel movement tags", () => {
  it("a row tag toggle dispatches a whole-array update with the raw stored list as old", async () => {
    const dispatchIntent = vi.fn();
    const registry = buildFactionRegistryDoc("w1", { f1: { name: "Friendly", color: "#3fb950", stance: "friendly", movement: ["flying"] } }, "reg1");
    render(FactionsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(registry), dispatchIntent }) });

    await fireEvent.click(screen.getByTestId("movement-toggle-incorporeal"));
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "reg1", changes: [{ path: "/engine/factions/f1/movement", old: ["flying"], new: ["flying", "incorporeal"] }] },
    ]);
  });

  it("add seeds a new faction with an empty movement list", async () => {
    const dispatchIntent = vi.fn();
    const registry = buildFactionRegistryDoc("w1", {}, "reg1");
    render(FactionsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(registry), dispatchIntent }) });

    await fireEvent.click(screen.getByText("factions.add"));
    const calls = dispatchIntent.mock.calls[0][0];
    expect(calls[0].changes[0].new).toMatchObject({ movement: [] });
  });
});

describe("FactionsPanel — buttons and title", () => {
  it("factions panel has no primary button", () => {
    const registry = buildFactionRegistryDoc("w1", { f1: { name: "Friendly", color: "#3fb950", stance: "friendly", movement: [] } }, "reg1");
    const { container } = render(FactionsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(registry), dispatchIntent: vi.fn() }) });
    expect(container.querySelectorAll(".btn-primary")).toHaveLength(0);
  });

  it("factions panel title carries the panel-title class", () => {
    const { container } = render(FactionsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: new DocumentStore(), dispatchIntent: vi.fn() }) });
    expect(container.querySelector("h3")?.classList.contains("panel-title")).toBe(true);
  });
});
