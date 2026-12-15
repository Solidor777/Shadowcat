// The browser's listing filter model. Lives in a plain module (not a
// `.svelte` module script) so type-only imports resolve everywhere the
// tooling compiles — a named export from an SFC resolves only through the
// ambient `*.svelte` default-export shim.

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
  kind?: "image" | "other" | "audio" | "pdf" | "video";
  /** Sort key. */
  sort: "name" | "modified" | "size";
  /** Sort direction, sent as `dir`. Choosing a sort key resets it to `DEFAULT_SORT_DIRECTION`. */
  sortDir: "asc" | "desc";
  /** Show only the account's favorites. The listing fetches just those ids (the server's `ids`
   * filter); the flag itself is never sent. */
  favoritesOnly: boolean;
}

/** The direction each sort key starts in when chosen: newest and largest first, names A to Z. */
export const DEFAULT_SORT_DIRECTION: Record<FilterState["sort"], "asc" | "desc"> = {
  modified: "desc",
  name: "asc",
  size: "desc",
};

/** The filter with nothing set: no search, tags or kind, newest first, every asset. */
export const DEFAULT_FILTER: FilterState = {
  query: "",
  queryIsRegex: false,
  tags: [],
  kind: undefined,
  sort: "modified",
  sortDir: "desc",
  favoritesOnly: false,
};

/**
 * How many filter groups differ from `DEFAULT_FILTER`: tags, kind, sort (key or direction) and
 * favorites. The search text is not counted, since it has its own field in the controls row.
 * @param filter - The current filter.
 * @param lockedKind - The kind a pick is fixed to; the kind group is not counted when it is set.
 * @returns The count of groups set away from their defaults, from 0 to 4.
 * @example
 * ```ts
 * import { countActiveFilters, DEFAULT_FILTER } from "./filterState";
 *
 * countActiveFilters({ ...DEFAULT_FILTER, favoritesOnly: true });
 * ```
 */
export function countActiveFilters(filter: FilterState, lockedKind?: FilterState["kind"]): number {
  return (
    (filter.tags.length > 0 ? 1 : 0) +
    (filter.kind !== undefined && lockedKind === undefined ? 1 : 0) +
    (filter.sort !== DEFAULT_FILTER.sort || filter.sortDir !== DEFAULT_FILTER.sortDir ? 1 : 0) +
    (filter.favoritesOnly ? 1 : 0)
  );
}

/**
 * Whether a filter change alters what the browser fetches. Every field does: the favorites
 * filter switches the listing between the paged query and the favorites' ids.
 * @param prev - The current filter.
 * @param next - The incoming filter.
 * @returns `true` when any server-side field differs.
 * @example
 * ```ts
 * import { changesListing, DEFAULT_FILTER } from "./filterState";
 *
 * changesListing(DEFAULT_FILTER, { ...DEFAULT_FILTER, favoritesOnly: true }); // true
 * ```
 */
export function changesListing(prev: FilterState, next: FilterState): boolean {
  return (
    prev.query !== next.query ||
    prev.queryIsRegex !== next.queryIsRegex ||
    prev.favoritesOnly !== next.favoritesOnly ||
    prev.kind !== next.kind ||
    prev.sort !== next.sort ||
    prev.sortDir !== next.sortDir ||
    prev.tags.length !== next.tags.length ||
    prev.tags.some((tag, i) => tag !== next.tags[i])
  );
}
