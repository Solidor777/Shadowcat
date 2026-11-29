// Pure helpers over the account's saved-layout store: a record of name to `encodeLayout` blob.
// Every helper returns a new record, or the SAME record when the call changes nothing (the
// same-reference contract `applyOp` keeps), so a caller can skip persisting on `===`.
import { compare, isValidLayoutName, MAX_LAYOUT_NAME_CHARS, MAX_NAMED_LAYOUTS } from "@shadowcat/ui-kit";
import { encodeLayout } from "./persist";
import type { PanelLayoutV1 } from "./tree";

// The limits and the name rule live in ui-kit so the launcher's name prompt and this store
// decide through the same symbols.
export { MAX_LAYOUT_NAME_CHARS, MAX_NAMED_LAYOUTS };

/** Saves `layout` under `name`, replacing a layout of that name. Refused, returning `store`
 * itself, when the name is not valid (`isValidLayoutName`) or `name` is new and the store
 * already holds `MAX_NAMED_LAYOUTS` names.
 * @param store The saved layouts, keyed by name; never mutated.
 * @param name The name to save under.
 * @param layout The layout to encode and store.
 * @returns A new store holding the layout, or `store` when the save is refused.
 * @example
 * ```ts
 * import { defaultLayout, saveNamed } from "@shadowcat/module-panels";
 *
 * const store = saveNamed({}, "Mock layout", defaultLayout([]));
 * ```
 */
export function saveNamed(store: Record<string, unknown>, name: string, layout: PanelLayoutV1): Record<string, unknown> {
  if (!isValidLayoutName(name)) return store;
  const isNew = !Object.hasOwn(store, name);
  if (isNew && Object.keys(store).length >= MAX_NAMED_LAYOUTS) return store;
  return { ...store, [name]: encodeLayout(layout) };
}

/** Removes `name` from the store.
 * @param store The saved layouts, keyed by name; never mutated.
 * @param name The name to remove.
 * @returns A new store without `name`, or `store` itself when it holds no such name.
 * @example
 * ```ts
 * import { removeNamed } from "@shadowcat/module-panels";
 *
 * const next = removeNamed({ "Mock layout": {} }, "Mock layout");
 * ```
 */
export function removeNamed(store: Record<string, unknown>, name: string): Record<string, unknown> {
  if (!Object.hasOwn(store, name)) return store;
  return Object.fromEntries(Object.entries(store).filter(([key]) => key !== name));
}

/** The saved names, sorted with the shared locale compare.
 * @param store The saved layouts, keyed by name.
 * @returns The names in display order.
 * @example
 * ```ts
 * import { listNamed } from "@shadowcat/module-panels";
 *
 * const names = listNamed({ b: {}, a: {} });
 * ```
 */
export function listNamed(store: Record<string, unknown>): string[] {
  return Object.keys(store).sort(compare);
}
