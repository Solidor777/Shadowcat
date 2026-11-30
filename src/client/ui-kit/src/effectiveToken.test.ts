import { describe, it, expect } from "vitest";
import { DocumentStore, buildSceneDoc, buildTokenDoc, type WireDocument } from "@shadowcat/core";
import { effectiveTokenId } from "./effectiveToken";

/** A token document for `scene`, owned by `owner` and linked to `actorId` when given. */
const token = (id: string, scene: string, owner: string | null, actorId: string | null = null): WireDocument => ({
  ...buildTokenDoc(
    "w1", scene,
    { x: 0, y: 0, w: 1, h: 1, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: actorId, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false },
    id,
  ),
  owner,
});

/** A store holding scenes S1 and S2 and the given token docs. */
function store(...tokens: WireDocument[]): DocumentStore {
  const documents = new DocumentStore();
  documents.applyCommand({
    seq: 1, world_id: "w1", author: "gm", ts: 0,
    ops: [
      { op: "create", doc: buildSceneDoc("w1", {}, "S1") },
      { op: "create", doc: buildSceneDoc("w1", {}, "S2") },
      ...tokens.map((doc) => ({ op: "create" as const, doc })),
    ],
  });
  return documents;
}

/** Decide with a player who has nothing selected. */
const player = (documents: DocumentStore, defaultActorId: string | null = null, selected: string[] = []) =>
  effectiveTokenId({ selected: new Set(selected), role: "player", selfId: "me", viewedSceneId: "S1", defaultActorId, documents });

describe("effectiveTokenId", () => {
  it("is null for a player who owns no token", () => {
    expect(player(store(token("x", "S1", "other")))).toBeNull();
  });

  it("is the only owned token", () => {
    expect(player(store(token("mine", "S1", "me"), token("x", "S1", "other")))).toBe("mine");
  });

  it("is null with two owned tokens and no default actor", () => {
    expect(player(store(token("a", "S1", "me"), token("b", "S1", "me")))).toBeNull();
  });

  it("is the default actor's token when two are owned", () => {
    expect(player(store(token("a", "S1", "me"), token("b", "S1", "me", "act1")), "act1")).toBe("b");
  });

  it("is null when the default actor's token is in another scene and two are owned here", () => {
    expect(player(store(token("a", "S1", "me"), token("b", "S1", "me"), token("c", "S2", "me", "act1")), "act1")).toBeNull();
  });

  it("is null for a GM with nothing selected", () => {
    const documents = store(token("a", "S1", "me"));
    expect(effectiveTokenId({ selected: new Set(), role: "gm", selfId: "me", viewedSceneId: "S1", defaultActorId: null, documents })).toBeNull();
  });

  it("is the single selected id, for a GM or a player", () => {
    const documents = store(token("a", "S1", "me"), token("b", "S1", "me"));
    expect(player(documents, null, ["b"])).toBe("b");
    expect(effectiveTokenId({ selected: new Set(["b"]), role: "gm", selfId: "gm", viewedSceneId: "S1", defaultActorId: null, documents })).toBe("b");
  });

  it("is null with two selected, even when one token is owned", () => {
    expect(player(store(token("a", "S1", "me")), null, ["a", "b"])).toBeNull();
  });
});
