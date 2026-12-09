import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest, pickOption, selectedLabel } from "@shadowcat/ui-kit/test";
import { DocumentStore, buildActorDoc, buildTokenFromActor, type BarAttribute, type WireDocument } from "@shadowcat/core";
import TokenActorEditor from "./TokenActorEditor.svelte";

// Suppress listAssets fetch: the visual editor lists assets in an effect, which would hit the
// network in jsdom.
vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return { ...actual, listAssets: vi.fn().mockResolvedValue([]) };
});

const hp: BarAttribute = { label: "HP", current: "hp.value", max: 10, color: "#cc2222", mode: "always" };
const base = { displayName: "Troll", visual: { kind: "image" as const, asset: "a1" }, size: { w: 1, h: 1 }, shape: "square" as const, faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null };
const assets = { url: (id: string) => `/assets/${id}`, reconcile: () => {} } as never;

/** A store holding `actor` and a linked token `tok1` of it. */
function linked(actor: WireDocument): DocumentStore {
  const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
  const s = new DocumentStore();
  s.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [actor, token].map((doc) => ({ op: "create" as const, doc })) });
  return s;
}

function mount(actor: WireDocument, over: Record<string, unknown> = {}) {
  const dispatchIntent = vi.fn();
  const view = render(TokenActorEditor, {
    context: setAppContextForTest({ role: "gm", world: "w1", documents: linked(actor), dispatchIntent, assets, ...over }),
    props: { tokenId: "tok1" },
  });
  return { dispatchIntent, ...view };
}

describe("TokenActorEditor", () => {
  it("renders nothing for a player", () => {
    mount(buildActorDoc("w1", "Troll", base, "act1"), { role: "player" });
    expect(screen.queryByTestId("token-actor-editor")).toBeNull();
  });

  it("renders nothing for a token with no linked actor", () => {
    const token = buildTokenFromActor("w1", "scene1", buildActorDoc("w1", "Troll", base, "act1"), "instance", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
    const s = new DocumentStore();
    s.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create" as const, doc: token }] });
    render(TokenActorEditor, { context: setAppContextForTest({ role: "gm", world: "w1", documents: s }), props: { tokenId: "tok1" } });
    expect(screen.queryByTestId("token-actor-editor")).toBeNull();
  });

  it("a bar edit commits the whole /engine/bars list with the raw stored list as old", async () => {
    const { dispatchIntent } = mount(buildActorDoc("w1", "Troll", { ...base, bars: [hp] }, "act1"));
    await fireEvent.change(screen.getByTestId("bar-color"), { target: { value: "#00ff00" } });
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "act1", changes: [{ path: "/engine/bars", old: [hp], new: [{ ...hp, color: "#00ff00" }] }] },
    ]);
  });

  it("removing the last bar normalizes the write to null", async () => {
    const { dispatchIntent } = mount(buildActorDoc("w1", "Troll", { ...base, bars: [hp] }, "act1"));
    await fireEvent.click(screen.getByTestId("bar-remove"));
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "act1", changes: [{ path: "/engine/bars", old: [hp], new: null }] },
    ]);
  });

  it("nameplate mode commits /engine/nameplate_mode with a null old when absent", async () => {
    const { dispatchIntent } = mount(buildActorDoc("w1", "Troll", base, "act1"));
    const select = screen.getByTestId("actor-nameplate-mode");
    expect(selectedLabel(select)).toBe("actors.barMode.hover");
    await pickOption(select, "actors.barMode.always");
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "act1", changes: [{ path: "/engine/nameplate_mode", old: null, new: "always" }] },
    ]);
  });

  it("the visual editor initializes from the actor's visual and applies a raw-old update, then closes", async () => {
    const pickAsset = vi.fn().mockResolvedValue("a2");
    const { dispatchIntent } = mount(buildActorDoc("w1", "Troll", base, "act1"), { pickAsset: pickAsset as never });
    await fireEvent.click(screen.getByText("actors.editVisual"));
    expect(selectedLabel(screen.getByLabelText(/^actors\.visualKind(: .*)?$/))).toBe("actors.visualKindImage");
    await fireEvent.click(screen.getByTestId("visual-pick"));
    await vi.waitFor(() => expect(pickAsset).toHaveBeenCalledWith({ kind: "image" }));
    await fireEvent.click(screen.getByText("actors.applyVisual"));
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "act1", changes: [{ path: "/engine/visual", old: { kind: "image", asset: "a1" }, new: { kind: "image", asset: "a2" } }] },
    ]);
    expect(screen.queryByLabelText(/^actors\.visualKind(: .*)?$/)).toBeNull();
  });

  it("cancel closes the visual editor without dispatching", async () => {
    const { dispatchIntent } = mount(buildActorDoc("w1", "Troll", base, "act1"));
    await fireEvent.click(screen.getByText("actors.editVisual"));
    await fireEvent.click(screen.getByText("actors.cancelVisual"));
    expect(screen.queryByLabelText(/^actors\.visualKind(: .*)?$/)).toBeNull();
    expect(dispatchIntent).not.toHaveBeenCalled();
  });
});
