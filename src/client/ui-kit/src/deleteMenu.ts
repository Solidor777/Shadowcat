import { buildUpdate, type CombatEngine, type CombatantEngine, queryScenesInCreationOrder, type TokenEngine, type WireDocument, tokenDisplayName } from "@shadowcat/core";
import type { AppContext } from "./appContext";
import { confirmDialog } from "./confirmDialog";
import type { ContextMenuItem } from "./contextMenu";
import { docTypeLabel } from "./docTypeLabel";
import { sceneDisplayName } from "./sceneDisplayName";

/** What deleting a document needs from the app. */
export type DeleteContext = Pick<AppContext, "t" | "documents" | "canDelete" | "dispatchIntent">;

/**
 * The name a document's menu gives it (the delete question, the backup browser): what its lists
 * call it.
 * @param ctx - Supplies the translator and the documents.
 * @param doc - The document the menu is for.
 * @returns The name, or `null` for a thing that has none (a wall, a light).
 * @example
 * ```
 * declare const ctx: DeleteContext;
 * declare const scene: WireDocument;
 * documentName(ctx, scene); // "Scene 2"
 * ```
 */
export function documentName(ctx: Pick<DeleteContext, "t" | "documents">, doc: WireDocument): string | null {
  if (doc.doc_type === "scene") {
    const index = queryScenesInCreationOrder(ctx.documents).findIndex((s) => s.id === doc.id);
    return sceneDisplayName(doc.name, index, ctx.t);
  }
  if (doc.doc_type === "token") {
    return tokenDisplayName(doc, ctx.documents);
  }
  if (doc.doc_type === "note") return doc.name ?? ctx.t("sheetNote.untitled");
  return doc.name ?? null;
}

/** The text the delete dialog asks with. */
interface DeleteQuestion {
  /** The body's i18n key. */
  messageKey: string;
  /** The body's values. */
  messageParams: Record<string, string | number>;
}

/**
 * Whether a place in an encounter goes with one of the documents: a combatant goes with its
 * token, and one that names no token goes with its actor. Only the combatants the user can read
 * are known here.
 * @param ctx - Supplies the documents.
 * @param docs - The documents being deleted.
 * @returns `true` when a combatant goes with them.
 * @example
 * ```
 * declare const ctx: DeleteContext;
 * declare const token: WireDocument;
 * isFighting(ctx, [token]); // true while the token is in an encounter
 * ```
 */
function isFighting(ctx: DeleteContext, docs: WireDocument[]): boolean {
  const going = new Set(docs.map((doc) => doc.id));
  for (const token of ctx.documents.query("token")) {
    const actor = (token.engine as TokenEngine | undefined)?.actor_id;
    if (actor && going.has(actor)) going.add(token.id);
  }
  return ctx.documents.query("combatant").some((combatant) => {
    const kind = (combatant.engine as CombatantEngine | undefined)?.kind;
    if (kind?.type !== "actor") return false;
    const creature = kind.token_id ?? kind.actor_id;
    return creature != null && going.has(creature);
  });
}

/**
 * The delete question: the name, and what else goes when something does.
 * @param ctx - Supplies the translator and the documents.
 * @param docs - The documents being deleted; more than one share one type.
 * @returns The message key and its values.
 * @example
 * ```
 * declare const ctx: DeleteContext;
 * declare const wall: WireDocument;
 * deleteQuestion(ctx, [wall]); // { messageKey: "delete.unnamed", messageParams: { type: "wall" } }
 * ```
 */
function deleteQuestion(ctx: DeleteContext, docs: WireDocument[]): DeleteQuestion {
  const [doc] = docs;
  const fighting = isFighting(ctx, docs) ? "Fighting" : "";
  if (docs.length > 1) {
    return { messageKey: `delete.several${fighting}`, messageParams: { count: docs.length, type: docTypeLabel(ctx.t, doc.doc_type, true) } };
  }
  const name = documentName(ctx, doc);
  if (name === null) return { messageKey: `delete.unnamed${fighting}`, messageParams: { type: docTypeLabel(ctx.t, doc.doc_type) } };
  if (doc.doc_type === "scene") {
    const fought = ctx.documents.query("combat").some((combat) => (combat.engine as CombatEngine | undefined)?.scene_id === doc.id);
    return { messageKey: fought ? "delete.sceneFighting" : "delete.scene", messageParams: { name } };
  }
  if (doc.doc_type === "actor") {
    // Only a link makes a token go with the actor; one that carries its own copy stays.
    const count = ctx.documents.query("token").filter((tok) => (tok.engine as TokenEngine | undefined)?.actor_id === doc.id).length;
    if (count > 0) return { messageKey: `${count === 1 ? "delete.actorToken" : "delete.actorTokens"}${fighting}`, messageParams: { name, count } };
  }
  const holdsNotes = doc.doc_type === "note" && ctx.documents.query("note").some((n) => n.parent_id === doc.id);
  return { messageKey: holdsNotes ? "delete.noteTree" : `delete.named${fighting}`, messageParams: { name } };
}

/**
 * Shows the danger dialog every delete asks with.
 * @param ctx - Supplies the translator.
 * @param question - The message key and its values.
 * @returns `true` when confirmed.
 * @example
 * ```
 * declare const ctx: DeleteContext;
 * void ask(ctx, { messageKey: "delete.named", messageParams: { name: "Crypt" } });
 * ```
 */
function ask(ctx: DeleteContext, question: DeleteQuestion): Promise<boolean> {
  return confirmDialog(ctx, {
    titleKey: "common.delete",
    ...question,
    confirmLabelKey: "common.delete",
    cancelLabelKey: "common.cancel",
    danger: true,
  });
}

/**
 * Asks before deleting, then deletes all of the documents in one change, so one undo brings them
 * back. A button that deletes a document calls this, so it asks what the menu item asks.
 * @param ctx - Supplies the dialog text and the write.
 * @param docs - The documents; more than one share one type.
 * @returns `true` when the delete was sent.
 * @example
 * ```ts
 * import { confirmDelete, type DeleteContext } from "@shadowcat/ui-kit";
 * import type { WireDocument } from "@shadowcat/core";
 *
 * declare const ctx: DeleteContext;
 * declare const wall: WireDocument;
 * void confirmDelete(ctx, [wall]);
 * ```
 */
export async function confirmDelete(ctx: DeleteContext, docs: WireDocument[]): Promise<boolean> {
  if (!(await ask(ctx, deleteQuestion(ctx, docs)))) return false;
  ctx.dispatchIntent(docs.map((doc) => ({ op: "delete", doc })));
  return true;
}

/**
 * The context-menu entry that deletes a document.
 * @param ctx - Supplies the permission, the dialog text and the write.
 * @param doc - The document the menu opens for.
 * @param also - More documents of the same type the entry deletes with it (a selection).
 * @returns The "Delete" item, or none when the user may not delete every one of them.
 * @example
 * ```ts
 * import { deleteMenuItems, type ContextMenuItem, type DeleteContext } from "@shadowcat/ui-kit";
 * import type { WireDocument } from "@shadowcat/core";
 *
 * declare const ctx: DeleteContext;
 * declare const playlist: WireDocument;
 * const items: ContextMenuItem[] = [...deleteMenuItems(ctx, playlist)];
 * ```
 */
export function deleteMenuItems(ctx: DeleteContext, doc: WireDocument, also: WireDocument[] = []): ContextMenuItem[] {
  const docs = [doc, ...also];
  if (!docs.every((d) => ctx.canDelete(d))) return [];
  return [{ id: "delete", labelKey: "common.delete", icon: "trash", danger: true, action: () => void confirmDelete(ctx, docs) }];
}

/** Where an embedded document sits: its collection's pointer and contents. */
interface EmbeddedPlace {
  /** JSON pointer of the collection, from the root document. */
  path: string;
  /** The collection as stored. */
  children: WireDocument[];
  /** The document sought. */
  child: WireDocument;
}

/**
 * Finds an embedded document at any depth.
 * @param doc - The document to search.
 * @param childId - The embedded document's id.
 * @param at - JSON pointer of `doc` from the root document.
 * @returns Its place, or `null` when `doc` holds no such document.
 * @example
 * ```
 * declare const actor: WireDocument;
 * findEmbedded(actor, "item-1", ""); // { path: "/embedded/item", ... }
 * ```
 */
function findEmbedded(doc: WireDocument, childId: string, at: string): EmbeddedPlace | null {
  for (const [collection, children] of Object.entries(doc.embedded ?? {})) {
    const path = `${at}/embedded/${collection}`;
    for (const [index, child] of children.entries()) {
      if (child.id === childId) return { path, children, child };
      const found = findEmbedded(child, childId, `${path}/${index}`);
      if (found) return found;
    }
  }
  return null;
}

/**
 * The context-menu entry that deletes a document held inside another (an actor's item or effect).
 * The delete is an edit of the holder, so it is allowed where that edit is.
 * @param ctx - Supplies the permission, the dialog text and the write.
 * @param root - The stored document that holds it, at any depth.
 * @param childId - The embedded document's id.
 * @returns The "Delete" item, or none when `root` holds no such document or may not be edited.
 * @example
 * ```ts
 * import { deleteEmbeddedMenuItems, type ContextMenuItem } from "@shadowcat/ui-kit";
 * import type { AppContext } from "@shadowcat/ui-kit";
 * import type { WireDocument } from "@shadowcat/core";
 *
 * declare const ctx: AppContext;
 * declare const actor: WireDocument;
 * const items: ContextMenuItem[] = deleteEmbeddedMenuItems(ctx, actor, "item-1");
 * ```
 */
export function deleteEmbeddedMenuItems(ctx: DeleteContext & Pick<AppContext, "canEdit">, root: WireDocument, childId: string): ContextMenuItem[] {
  const place = findEmbedded(root, childId, "");
  if (!place || !ctx.canEdit(root, place.path)) return [];
  const { path, children, child } = place;
  return [{
    id: "delete",
    labelKey: "common.delete",
    icon: "trash",
    danger: true,
    action: () => void ask(ctx, deleteQuestion(ctx, [child])).then((confirmed) => {
      if (confirmed) ctx.dispatchIntent([buildUpdate(root.id, [{ path, old: children, value: children.filter((c) => c !== child) }])]);
    }),
  }];
}
