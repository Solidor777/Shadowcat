import { describe, it, expect, vi, afterEach } from "vitest";
import { render, fireEvent, cleanup } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { confirmDialog } from "@shadowcat/ui-kit";
import { DocumentStore, buildCombatDoc, newCombatEngine, type WireDocument } from "@shadowcat/core";
import CombatBottomBar from "./CombatBottomBar.svelte";
import { fakeCombatApi } from "./__fixtures__/fakeCombatApi";

vi.mock("@shadowcat/ui-kit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/ui-kit")>();
  return { ...actual, confirmDialog: vi.fn() };
});

afterEach(() => {
  cleanup();
  vi.mocked(confirmDialog).mockReset();
});

function combat(round: number): WireDocument {
  const engine = newCombatEngine("scene-1");
  engine.active = round > 0;
  engine.round = round;
  return buildCombatDoc("w1", engine, "c1");
}

function renderBar(round: number, role: "gm" | "player", canAct: Parameters<ReturnType<typeof fakeCombatApi>["setCanAct"]>[0] = {}, busy = false) {
  const c = combat(round);
  const store = new DocumentStore();
  store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: c }] });
  const combatApi = fakeCombatApi(store, { role });
  combatApi.setCanAct(canAct);
  const utils = render(CombatBottomBar, {
    props: { combat: c, busy, run: async (fn: () => Promise<void>) => { await fn(); } },
    context: setAppContextForTest({ store, documents: store, combat: combatApi, role }),
  });
  return { ...utils, combatApi };
}

describe("CombatBottomBar for a GM", () => {
  it("before the first round shows Start in the middle slot and no End", () => {
    const { getByTestId, queryByTestId } = renderBar(0, "gm");
    expect(getByTestId("combat-tracker:start").classList.contains("btn-primary")).toBe(true);
    expect(queryByTestId("combat-tracker:end")).toBeNull();
  });

  it("once a round runs shows End combat in the middle slot and no Start", () => {
    const { getByTestId, queryByTestId } = renderBar(1, "gm");
    expect(getByTestId("combat-tracker:end")).toBeTruthy();
    expect(queryByTestId("combat-tracker:start")).toBeNull();
  });

  it("each step button calls its CombatApi method with the combat id", async () => {
    const { getByTestId, combatApi } = renderBar(1, "gm");
    await fireEvent.click(getByTestId("combat-tracker:rewind-round"));
    await fireEvent.click(getByTestId("combat-tracker:rewind"));
    await fireEvent.click(getByTestId("combat-tracker:advance"));
    await fireEvent.click(getByTestId("combat-tracker:advance-round"));
    expect(combatApi.calls.rewindRound).toEqual([["c1"]]);
    expect(combatApi.calls.rewind).toEqual([["c1"]]);
    expect(combatApi.calls.advance).toEqual([["c1"]]);
    expect(combatApi.calls.advanceRound).toEqual([["c1"]]);
  });

  it("Start calls CombatApi.start", async () => {
    const { getByTestId, combatApi } = renderBar(0, "gm");
    await fireEvent.click(getByTestId("combat-tracker:start"));
    expect(combatApi.calls.start).toEqual([["c1"]]);
  });

  it("End combat ends only once confirmed", async () => {
    vi.mocked(confirmDialog).mockResolvedValue(false);
    const declined = renderBar(1, "gm");
    await fireEvent.click(declined.getByTestId("combat-tracker:end"));
    await vi.waitFor(() => expect(confirmDialog).toHaveBeenCalled());
    expect(declined.combatApi.calls.end).toBeUndefined();
    cleanup();
    vi.mocked(confirmDialog).mockResolvedValue(true);
    const accepted = renderBar(1, "gm");
    await fireEvent.click(accepted.getByTestId("combat-tracker:end"));
    await vi.waitFor(() => expect(accepted.combatApi.calls.end).toEqual([["c1"]]));
  });

  it("the back steps are disabled where the affordance says there is nothing to rewind", () => {
    const { getByTestId } = renderBar(1, "gm", { rewind: false });
    expect((getByTestId("combat-tracker:rewind-round") as HTMLButtonElement).disabled).toBe(true);
    expect((getByTestId("combat-tracker:rewind") as HTMLButtonElement).disabled).toBe(true);
  });

  it("Next turn is the one primary button once a round runs", () => {
    const { container } = renderBar(1, "gm");
    const primary = container.querySelectorAll(".btn-primary");
    expect(primary).toHaveLength(1);
    expect((primary[0] as HTMLElement).dataset.testid).toBe("combat-tracker:advance");
  });

  it("busy disables every button", () => {
    const { container } = renderBar(1, "gm", {}, true);
    for (const b of Array.from(container.querySelectorAll("button")) as HTMLButtonElement[]) expect(b.disabled).toBe(true);
  });
});

describe("CombatBottomBar for a player", () => {
  it("shows only the end-turn button, in the Next turn slot, when the player may end the turn", () => {
    const { container, getByTestId } = renderBar(1, "player", { advance: true });
    expect(container.querySelectorAll("button")).toHaveLength(1);
    expect(getByTestId("combat-tracker:end-my-turn").closest(".next-turn")).toBeTruthy();
  });

  it("shows no control to a non-owner", () => {
    const { container } = renderBar(1, "player", { advance: false });
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });

  it("the end-turn button advances the turn", async () => {
    const { getByTestId, combatApi } = renderBar(1, "player", { advance: true });
    await fireEvent.click(getByTestId("combat-tracker:end-my-turn"));
    expect(combatApi.calls.advance).toEqual([["c1"]]);
  });
});
