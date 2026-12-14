import type { LightingInput, LitCell } from "./types";
import type { Grid } from "./grid";
import { parseRenderHint } from "./lighting";

/** Parse the `vision` payload's lighting dimension into a LightingInput for the ACTIVE scene, or
 * null. Lighting is COSMETIC — fog (toVisibility) is the secrecy gate — so any non-masked,
 * missing, or malformed input yields null (no overlay), never an over/under-reveal. Mirrors
 * toVisibility's active-scene filter so a lit set for a token in another scene cannot tint
 * this scene.
 * @param payload The raw `vision` channel payload — the same untyped value `toVisibility` reads.
 * @param sceneId The viewed scene's id, or `null` when none is viewed.
 * @param levelId The viewed level's id, or `null` for ground / a level-less scene.
 * @param grid The active grid; its `cellVertices` places each lit cell.
 * @returns The active scene's `LightingInput`, or `null` when the payload is non-`masked`,
 * missing a `lit` array, or has no group tagged for the active scene.
 * @example
 * ```
 * // module-private helper; not exported from @shadowcat/render
 * declare const grid: Grid;
 * parseLightingPayload({ mode: "all" }, "s1", null, grid); // null (not "masked")
 * ```
 */
export function parseLightingPayload(
  payload: unknown,
  sceneId: string | null,
  levelId: string | null,
  grid: Grid,
): LightingInput | null {
  const p = payload as {
    /** `"masked"` required — anything else yields no overlay (the function returns `null`). */
    mode?: string;
    /** Gradation bands, brightest-first. */
    bands?: {
      /** Band name (e.g. `"bright"`, `"dim"`, `"dark"`). */
      name?: string;
      /** Band floor — the minimum [0,1] illumination value admitting this band; mirrors
       * `scene::lighting::Band.min_illumination`, wire-keyed `min` by `compute_derived`. */
      min?: number;
    }[];
    /** `renderHints` lookup table of tagged `RenderHint` objects; indexed by a cell's packed
     * `hint` field. Each entry is narrowed by `parseRenderHint`. */
    renderHints?: unknown[];
    /** Per-token lit-cell groups. */
    lit?: {
      /** The scene id this cell group belongs to. */
      scene?: string;
      /** The level id this cell group's source occupies (`""` = ground/a level-less scene) —
       * filtered against the `levelId` parameter, mirroring `toVisibility`'s `polygons` filter. */
      level?: string;
      /** World-unit length of one cell's edge. */
      cell?: number;
      /** Flat `[i,j,band,tint,hint,…]` 5-int cell tuples — see `LitCell`. */
      cells?: number[];
    }[];
  } | null | undefined;
  if (p?.mode !== "masked" || !Array.isArray(p.lit)) return null;
  const activeScene = sceneId;
  const activeLevel = levelId ?? "";
  const group = p.lit.find(
    (g): g is {
      /** The scene id this cell group belongs to. */
      scene?: string;
      /** The level id this cell group's source occupies. */
      level?: string;
      /** World-unit length of one cell's edge. */
      cell: number;
      /** Flat `[i,j,band,tint,hint,…]` 5-int cell tuples. */
      cells: number[];
    } =>
      !!g &&
      g.scene === activeScene &&
      (g.level ?? "") === activeLevel &&
      typeof g.cell === "number" &&
      g.cell > 0 &&
      Array.isArray(g.cells),
  );
  if (!group) return null;
  const cells: LitCell[] = [];
  for (let k = 0; k + 4 < group.cells.length; k += 5) {
    const i = group.cells[k], j = group.cells[k + 1];
    cells.push({
      i, j, band: group.cells[k + 2],
      tint: group.cells[k + 3], hint: group.cells[k + 4],
      // Resolved via the active grid, not `x=i*cell, y=j*cell`: on a hex scene the wire
      // indices are axial, and a square rect there paints the wrong scene position.
      corners: grid.cellVertices(i, j),
    });
  }
  const bands = Array.isArray(p.bands)
    ? p.bands
        .filter(
          (b): b is {
            /** Band name. */
            name: string;
            /** Band floor. */
            min: number;
          } => !!b && typeof b.name === "string" && typeof b.min === "number",
        )
        .map((b) => ({ name: b.name, min: b.min }))
    : [];
  const hints = Array.isArray(p.renderHints) ? p.renderHints.map(parseRenderHint) : [];
  return { cell: group.cell, bands, hints, cells };
}
