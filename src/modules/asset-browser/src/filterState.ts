// The browser's listing filter model. Lives in a plain module (not a
// `.svelte` module script) so type-only imports resolve everywhere the
// tooling compiles — a named export from an SFC resolves only through the
// ambient `*.svelte` default-export shim.

/**
 * How many filter groups differ from their defaults: tags, kind, sort and favorites. The search
 * text is not counted, since it has its own field in the controls row.
 * @param filter - The current filter.
 * @returns The count of groups set away from their defaults, from 0 to 4.
 * @example
 * ```ts
 * import { countActiveFilters, type FilterState } from "./filterState";
 *
 * declare const filter: FilterState;
 * countActiveFilters({ ...filter, favoritesOnly: true });
 * ```
 */
export function countActiveFilters(filter: FilterState): number {
  return (
    (filter.tags.length > 0 ? 1 : 0) +
    (filter.kind !== undefined ? 1 : 0) +
    (filter.sort !== "created" ? 1 : 0) +
    (filter.favoritesOnly ? 1 : 0)
  );
}

/** The browser's listing filter, mapped 1:1 onto `queryAssets` params. */
export interface FilterState {
  /** Search text: a full-text query over name + tags (`q`), or a Rust-syntax
   * regex over the display name when `queryIsRegex`. */
  query: string;
  /** Whether `query` is sent as `name_regex` instead of the full-text `q`. */
  queryIsRegex: boolean;
  /** Tag chips; every listed tag must match (explicit or derived). */
  tags: string[];
  /** Kind filter, or undefined = all kinds. */
  kind?: "image" | "other" | "audio";
  /** Sort key. */
  sort: "name" | "created" | "size";
  /** Show only the account's favorites. The listing fetches just those ids (the server's `ids`
   * filter); the flag itself is never sent. */
  favoritesOnly: boolean;
}
