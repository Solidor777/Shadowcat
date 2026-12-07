import { describe, it, expect } from "vitest";
import { DocumentStore, buildActorDoc, buildSceneDoc, buildTokenDoc, type ActorEngine, type WireDocument } from "@shadowcat/core";
import { ownedTokenIds } from "./ownedTokens";

/** A token document for scene `scene`, owned by `owner` and linked to actor `actorId`. */
const token = (id: string, scene: string, owner: string | null, actorId: string | null = null): WireDocument => ({
  ...buildTokenDoc(
    "w1", scene,
    { x: 0, y: 0, w: 1, h: 1, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: actorId, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false },
    id,
  ),
  owner,
});

/** A store with two scenes, an actor owned by `u-self`, and tokens exercising each ownership path. */
function store(): DocumentStore {
  const documents = new DocumentStore();
  documents.applyCommand({
    seq: 1, world_id: "w1", author: "gm", ts: 0,
    ops: [
      { op: "create", doc: buildSceneDoc("w1", {}, "S1") },
      { op: "create", doc: buildSceneDoc("w1", {}, "S2") },
      { op: "create", doc: { ...buildActorDoc("w1", "Mock", {} as ActorEngine, "act1"), owner: "u-self" } },
      { op: "create", doc: token("direct", "S1", "u-self") },
      { op: "create", doc: token("linked", "S1", null, "act1") },
      { op: "create", doc: token("other-scene", "S2", "u-self") },
      { op: "create", doc: token("unowned", "S1", "someone-else") },
    ],
  });
  return documents;
}

describe("ownedTokenIds", () => {
  it("lists a directly owned token and one owned through its linked actor", () => {
    expect(ownedTokenIds(store(), "u-self", "S1").sort()).toEqual(["direct", "linked"]);
  });

  it("leaves out a token in another scene and an unowned one", () => {
    const ids = ownedTokenIds(store(), "u-self", "S1");
    expect(ids).not.toContain("other-scene");
    expect(ids).not.toContain("unowned");
  });

  it("is empty with no scene", () => {
    expect(ownedTokenIds(store(), "u-self", null)).toEqual([]);
  });
});
