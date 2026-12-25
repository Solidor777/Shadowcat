import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { DocumentStore, buildSceneDoc, type WireDocument } from "@shadowcat/core";
import DialogHost from "./DialogHost.svelte";
import { deleteMenuItems, deleteEmbeddedMenuItems } from "./deleteMenu";

const scene = { ...buildSceneDoc("w1", {}, "s1"), name: "Crypt" };
const actor: WireDocument = {
  ...buildSceneDoc("w1", {}, "a1"),
  doc_type: "actor",
  name: "Goblin",
  embedded: { item: [{ ...buildSceneDoc("w1", {}, "i1"), doc_type: "item", name: "Knife" }] },
};

function context(allowed = true) {
  const documents = new DocumentStore();
  documents.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: scene }, { op: "create", doc: actor }] });
  return {
    documents,
    dispatchIntent: vi.fn(),
    canDelete: () => allowed,
    canEdit: () => allowed,
    t: (key: string, params?: Record<string, unknown>) => `${key} ${JSON.stringify(params ?? {})}`,
  };
}

describe("deleteMenuItems", () => {
  it("has no item for a document the user may not delete", () => {
    expect(deleteMenuItems(context(false), scene)).toEqual([]);
    expect(deleteEmbeddedMenuItems(context(false), actor, "i1")).toEqual([]);
  });

  it("asks with the name and what goes with it, and sends one delete only when confirmed", async () => {
    const ctx = context();
    render(DialogHost);
    const [item] = deleteMenuItems(ctx, scene);

    item.action();
    expect((await screen.findByTestId("confirm-dialog")).textContent).toContain('delete.scene {"name":"Crypt"}');
    await fireEvent.click(screen.getByTestId("confirm-dialog-cancel"));
    await vi.waitFor(() => expect(screen.queryByTestId("confirm-dialog")).toBeNull());
    expect(ctx.dispatchIntent).not.toHaveBeenCalled();

    item.action();
    await fireEvent.click(await screen.findByTestId("confirm-dialog-confirm"));
    await vi.waitFor(() => expect(ctx.dispatchIntent).toHaveBeenCalledTimes(1));
    expect(ctx.dispatchIntent).toHaveBeenCalledWith([{ op: "delete", doc: scene }]);
  });

  it("names the encounters that go with a scene that has some", async () => {
    const ctx = context();
    const combat: WireDocument = { ...buildSceneDoc("w1", {}, "f1"), doc_type: "combat", engine: { scene_id: "s1" } };
    ctx.documents.applyCommand({ seq: 2, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: combat }] });
    render(DialogHost);
    deleteMenuItems(ctx, scene)[0].action();
    expect((await screen.findByTestId("confirm-dialog")).textContent).toContain('delete.sceneFighting {"name":"Crypt"}');
    await fireEvent.click(screen.getByTestId("confirm-dialog-cancel"));
  });

  it("says how many linked tokens go with an actor", async () => {
    const ctx = context();
    const token = (id: string, actorId: string | null): WireDocument => ({ ...buildSceneDoc("w1", {}, id), doc_type: "token", parent_id: "s1", engine: { actor_id: actorId } });
    const docs = [token("k1", "a1"), token("k2", "a1"), token("k3", null)];
    ctx.documents.applyCommand({ seq: 2, world_id: "w1", author: "a", ts: 0, ops: docs.map((doc) => ({ op: "create", doc })) });
    render(DialogHost);
    deleteMenuItems(ctx, actor)[0].action();
    expect((await screen.findByTestId("confirm-dialog")).textContent).toContain('delete.actorTokens {"name":"Goblin","count":2}');
    await fireEvent.click(screen.getByTestId("confirm-dialog-cancel"));
  });

  it("says that a place in an encounter goes with a linked token's actor", async () => {
    const ctx = context();
    const token: WireDocument = { ...buildSceneDoc("w1", {}, "k1"), doc_type: "token", parent_id: "s1", engine: { actor_id: "a1" } };
    const combatant: WireDocument = { ...buildSceneDoc("w1", {}, "c1"), doc_type: "combatant", parent_id: "f1", engine: { kind: { type: "actor", token_id: "k1", actor_id: "a1" } } };
    ctx.documents.applyCommand({ seq: 2, world_id: "w1", author: "a", ts: 0, ops: [token, combatant].map((doc) => ({ op: "create", doc })) });
    render(DialogHost);
    deleteMenuItems(ctx, actor)[0].action();
    expect((await screen.findByTestId("confirm-dialog")).textContent).toContain('delete.actorTokenFighting {"name":"Goblin","count":1}');
    await fireEvent.click(screen.getByTestId("confirm-dialog-cancel"));
  });

  it("asks with the number for a selection of several, and deletes them as one change", async () => {
    const ctx = context();
    render(DialogHost);
    deleteMenuItems(ctx, scene, [actor])[0].action();
    expect((await screen.findByTestId("confirm-dialog")).textContent).toContain('delete.several {"count":2,');
    await fireEvent.click(screen.getByTestId("confirm-dialog-confirm"));
    await vi.waitFor(() => expect(ctx.dispatchIntent).toHaveBeenCalledWith([{ op: "delete", doc: scene }, { op: "delete", doc: actor }]));
  });

  it("takes an embedded document out of its parent with one update", async () => {
    const ctx = context();
    render(DialogHost);
    deleteEmbeddedMenuItems(ctx, actor, "i1")[0].action();
    await fireEvent.click(await screen.findByTestId("confirm-dialog-confirm"));
    await vi.waitFor(() => expect(ctx.dispatchIntent).toHaveBeenCalledTimes(1));
    expect(ctx.dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "a1", changes: [{ path: "/embedded/item", old: actor.embedded?.item, new: [] }] },
    ]);
  });
});
