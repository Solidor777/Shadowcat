import type { ReadableDocuments, TokenEngine } from "@shadowcat/core";
import type { WorldRole } from "@shadowcat/types";
import type { AppContext } from "./appContext";
import { ownedTokenIds } from "./ownedTokens";

/** The inputs of `effectiveTokenId`, each read from `AppContext` by `effectiveTokenFor`. */
export interface EffectiveTokenInput {
  /** The ids in the token selection. */
  selected: ReadonlySet<string>;
  /** The viewer's world role. */
  role: WorldRole;
  /** The viewer's user id. */
  selfId: string;
  /** The scene the viewer is looking at, or `null` for none. */
  viewedSceneId: string | null;
  /** The viewer's default actor id, or `null` when none is chosen. */
  defaultActorId: string | null;
  /** The document view tokens are read from. */
  documents: ReadableDocuments;
}

/**
 * The token a control acts on: the selected token, or, for a player with nothing selected, the
 * one the player implicitly means. Exactly one selected id is that token; two or more selected
 * ids name none. With nothing selected a GM has none, and a player has the token of their default
 * actor in the viewed scene when exactly one owned token links that actor, else their only owned
 * token when they own exactly one, else none. An instanced token embeds its actor and has no
 * `actor_id`, so only a linked token matches the default actor.
 * @param input The selection, viewer and document view to decide from.
 * @returns The token id, or `null` when no single token is meant.
 * @example
 * ```ts
 * import { effectiveTokenId } from "@shadowcat/ui-kit";
 * import { DocumentStore } from "@shadowcat/core";
 *
 * effectiveTokenId({ selected: new Set(["t1"]), role: "player", selfId: "u1", viewedSceneId: null, defaultActorId: null, documents: new DocumentStore() }); // "t1"
 * ```
 */
export function effectiveTokenId(input: EffectiveTokenInput): string | null {
  const { selected, role, selfId, viewedSceneId, defaultActorId, documents } = input;
  if (selected.size === 1) return [...selected][0];
  if (selected.size > 1 || role === "gm") return null;
  const owned = ownedTokenIds(documents, selfId, viewedSceneId);
  if (defaultActorId !== null) {
    const linked = owned.filter((id) => (documents.get(id)?.engine as TokenEngine | undefined)?.actor_id === defaultActorId);
    if (linked.length === 1) return linked[0];
  }
  return owned.length === 1 ? owned[0] : null;
}

/**
 * `effectiveTokenId` over an `AppContext`: reads the selection, role, self id, viewed scene,
 * default actor and documents from `ctx`. Call it inside the `documents.subscribe`-driven read a
 * control already uses, so a document change recomputes it.
 * @param ctx The app context to read from.
 * @returns The token id, or `null` when no single token is meant.
 * @example
 * ```ts
 * import { effectiveTokenFor, type AppContext } from "@shadowcat/ui-kit";
 *
 * declare const ctx: AppContext;
 * effectiveTokenFor(ctx);
 * ```
 */
export function effectiveTokenFor(ctx: AppContext): string | null {
  return effectiveTokenId({
    selected: ctx.tokenSelection.ids,
    role: ctx.role,
    selfId: ctx.selfId,
    viewedSceneId: ctx.viewedSceneId,
    defaultActorId: ctx.defaultActor.get(),
    documents: ctx.documents,
  });
}
