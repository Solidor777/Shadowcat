import type { TFunc } from "./appContext";

/** The name of a document type for people: the message `docType.<type>`, or `docTypes.<type>` for
 * several. A module that adds a type adds both messages with `ctx.i18n.addMessages`.
 * @param t The translation function.
 * @param docType The type.
 * @param many Whether the name stands for several documents.
 * @returns The message, or the type's own name when there is none.
 * @example
 * ```
 * declare const t: TFunc;
 * docTypeLabel(t, "wall", true); // "walls"
 * ```
 */
export function docTypeLabel(t: TFunc, docType: string, many = false): string {
  const key = `${many ? "docTypes" : "docType"}.${docType}`;
  const label = t(key);
  return label === key ? docType : label;
}
