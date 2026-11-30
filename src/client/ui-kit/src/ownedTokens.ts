import { ownerFloorApplies, type ReadableDocuments } from "@shadowcat/core";

/**
 * The ids of the scene's tokens that `selfId` effectively owns: the token's own owner, or the
 * owner of its linked actor (`ownerFloorApplies`). The single definition of "my tokens" the tool
 * rail's pan-to-owned button and the stage's edge arrows share.
 * @param documents The document view to read tokens and linked actors from.
 * @param selfId The viewing user's id.
 * @param sceneId The scene whose tokens count, or `null` for none.
 * @returns The owned token ids, in store order; `[]` when `sceneId` is `null`.
 * @example
 * ```ts
 * import { ownedTokenIds } from "@shadowcat/ui-kit";
 * import { DocumentStore } from "@shadowcat/core";
 *
 * ownedTokenIds(new DocumentStore(), "user-1", "scene-1"); // []
 * ```
 */
export function ownedTokenIds(documents: ReadableDocuments, selfId: string, sceneId: string | null): string[] {
  if (sceneId === null) return [];
  return documents
    .query("token")
    .filter((tok) => tok.parent_id === sceneId && ownerFloorApplies(tok, selfId, documents))
    .map((tok) => tok.id);
}
