import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { ACTOR_SHEET_SECTION_CONTRACT, ContributionRegistry, DocumentStore, buildActorDoc, buildTokenFromActor, type BarAttribute } from "@shadowcat/core";
import ActorSheetSection from "./ActorSheetSection.svelte";
import { actors } from "./index";

// Suppress listAssets fetch: the visual editor lists assets in an effect, which would hit the
// network in jsdom.
vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return { ...actual, listAssets: vi.fn().mockResolvedValue([]) };
});

const hp: BarAttribute = { label: "HP", current: "hp.value", max: 10, color: "#cc2222", mode: "always" };
const base = { displayName: "Troll", visual: { kind: "image" as const, asset: "a1" }, size: { w: 1, h: 1 }, shape: "square" as const, faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null, bars: [hp] };

/** A store holding the actor `act1` and an instanced token `tok1` of it. */
function stores() {
  const actor = buildActorDoc("w1", "Troll", base, "act1");
  const token = buildTokenFromActor("w1", "scene1", actor, "instance", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
  const s = new DocumentStore();
  s.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [actor, token].map((doc) => ({ op: "create" as const, doc })) });
  return s;
}

describe("actors sheet section", () => {
  it("contributes ActorSheetSection under the actor-sheet-section contract", () => {
    const contributions = new ContributionRegistry();
    actors.register({
      contributions: { contribute: (c: Parameters<typeof contributions.contribute>[0]) => contributions.contribute(c, { module: "actors" }) },
    } as never);
    const entry = contributions.entriesFor(ACTOR_SHEET_SECTION_CONTRACT)[0];
    expect(entry?.contribution.component).toBe(ActorSheetSection);
    expect(entry?.module).toBe("actors");
  });

  it("edits the actor's bars with the raw stored list as old", async () => {
    const dispatchIntent = vi.fn();
    render(ActorSheetSection, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: stores(), dispatchIntent }),
      props: { docId: "act1", systemPrefix: "/system" },
    });
    await fireEvent.change(screen.getByTestId("bar-color"), { target: { value: "#00ff00" } });
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "act1", changes: [{ path: "/engine/bars", old: [hp], new: [{ ...hp, color: "#00ff00" }] }] },
    ]);
  });

  it("edits an instanced token's embedded actor copy through the token document", async () => {
    const dispatchIntent = vi.fn();
    render(ActorSheetSection, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: stores(), dispatchIntent }),
      props: { docId: "tok1", systemPrefix: "/embedded/actor/0/system" },
    });
    await fireEvent.click(screen.getByTestId("bar-remove"));
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "tok1", changes: [{ path: "/embedded/actor/0/engine/bars", old: [hp], new: null }] },
    ]);
  });

  it("renders nothing for a player", () => {
    render(ActorSheetSection, {
      context: setAppContextForTest({ role: "player", world: "w1", documents: stores() }),
      props: { docId: "act1", systemPrefix: "/system" },
    });
    expect(screen.queryByTestId("actor-sheet-token-options")).toBeNull();
  });
});
