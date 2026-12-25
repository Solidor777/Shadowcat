import { tokenDisplayName } from "./actor";
import type { ReadableDocuments } from "./store";
import type { WireDocument, WireOperation } from "./wire";

/** What one change of the person did, as the history names it. */
export interface UndoLabel {
  /** What was done. */
  verb: "added" | "deleted" | "changed" | "moved";
  /** The type of the changed document; the first one's when there are several. */
  docType: string;
  /** The document's name; `null` when it has none or the change holds several documents. */
  name: string | null;
  /** How many documents the change holds. */
  count: number;
}

/** The verb of each kind of operation. */
const VERBS: Record<WireOperation["op"], UndoLabel["verb"]> = {
  create: "added",
  delete: "deleted",
  update: "changed",
  move: "moved",
};

/** The documents a label is read from. */
export type LabelDocs = Pick<ReadableDocuments, "get" | "query">;

/** The name the history and the notices give a document for the person reading it.
 * @param doc The document, as that person holds it.
 * @param docs The documents they hold.
 * @returns A token's name as `tokenDisplayName` has it, else the document's own; `null` when none.
 * @example
 * ```
 * declare const wall: WireDocument;
 * labelName(wall, { get: () => undefined, query: () => [] });
 * ```
 */
export function labelName(doc: WireDocument, docs: LabelDocs): string | null {
  return doc.doc_type === "token" ? tokenDisplayName(doc, docs) : (doc.name ?? null);
}

/** Whether `op` writes nothing but a token's place.
 * @param op The operation.
 * @param docs The documents without it applied.
 * @returns `true` for an update of a token's position alone.
 * @example
 * ```
 * // private helper; not part of the public API
 * onlyMovesToken({ op: "update", doc_id: "t1", changes: [] }, { get: () => undefined, query: () => [] });
 * ```
 */
function onlyMovesToken(op: WireOperation, docs: LabelDocs): boolean {
  if (op.op !== "update" || op.changes.length === 0) return false;
  const position = op.changes.every((c) => c.path === "/engine/x" || c.path === "/engine/y");
  return position && docs.get(op.doc_id)?.doc_type === "token";
}

/** Names the change `ops` makes. A change of several documents is named after its first operation,
 * and one that only moves tokens reads "moved".
 * @param ops The operations of one change, at least one.
 * @param docs The documents without the change applied.
 * @returns The label.
 * @example
 * ```
 * labelOf([{ op: "update", doc_id: "wall-1", changes: [] }], { get: () => undefined, query: () => [] }).verb; // "changed"
 * ```
 */
export function labelOf(ops: WireOperation[], docs: LabelDocs): UndoLabel {
  const first = ops[0];
  const doc = "doc" in first ? first.doc : docs.get(first.doc_id);
  const count = new Set(ops.map((op) => ("doc" in op ? op.doc.id : op.doc_id))).size;
  const verb = ops.every((op) => onlyMovesToken(op, docs)) ? "moved" : VERBS[first.op];
  return { verb, docType: doc?.doc_type ?? "", name: count === 1 && doc ? labelName(doc, docs) : null, count };
}
