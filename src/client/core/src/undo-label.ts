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
export interface LabelDocs {
  /** Looks one document up by id.
   * @param id The document.
   * @returns The document; `undefined` when it is not held. */
  get(id: string): WireDocument | undefined;
}

/** Names the change `ops` makes. A change of several documents is named after its first operation.
 * @param ops The operations of one change, at least one.
 * @param docs The documents without the change applied.
 * @returns The label.
 * @example
 * ```
 * labelOf([{ op: "update", doc_id: "wall-1", changes: [] }], { get: () => undefined }).verb; // "changed"
 * ```
 */
export function labelOf(ops: WireOperation[], docs: LabelDocs): UndoLabel {
  const first = ops[0];
  const doc = "doc" in first ? first.doc : docs.get(first.doc_id);
  const count = new Set(ops.map((op) => ("doc" in op ? op.doc.id : op.doc_id))).size;
  return { verb: VERBS[first.op], docType: doc?.doc_type ?? "", name: count === 1 ? (doc?.name ?? null) : null, count };
}
