import { isDoorWall } from "@shadowcat/core";
import type { ReadableDocuments, WireDocument, WallEngine } from "@shadowcat/core";
import type { DisplayBackend } from "./backend";
import type { ShapeNodeSpec } from "./types";
import { sceneScopedDocs } from "./scene-scope";

/** Walls render as a stroked amber segment (the theme's warning amber, distinct from the danger
 * red) over a dark edge stroke that keeps the line legible on any map art. The wall tool's preview
 * stroke reads the same constant, so a wall being drawn matches the wall it becomes. */
export const WALL_COLOR = 0xe0a23b;
/** Colour of the edge stroke drawn under a wall line (the theme's slate-950). */
const WALL_EDGE_COLOR = 0x16161f;
/** Width of a wall line, in scene units. */
const WALL_WIDTH = 4;
/** How much wider the edge stroke is than the wall line: 1 scene unit shows on each side. */
const WALL_EDGE_EXTRA = 2;
/** Suffix of the backend shape id that carries a wall's edge stroke. The edge is added to the
 * backend before the wall line so the line draws over it. */
const EDGE_SUFFIX = "#edge";
/** Dash pattern of a wall carrying a proximity tier (`WallEngine.proximity`), so a GM can tell it
 * from an ordinary wall. */
const PROXIMITY_DASH = { on: 12, off: 8 };

/** Reconciles `doc_type:"wall"` documents into the `walls` layer as line segments. */
export class WallView {
  /** Document ids currently tracked in the backend, refreshed each `reconcile()`. */
  private readonly ids = new Set<string>();

  /**
   * Constructs a view bound to `store`/`backend`; call `reconcile()` once to populate it.
   * @param store The document store to read `wall` docs from.
   * @param backend The display backend to push resolved shape nodes to.
   * @param viewedSceneId Resolves the currently-viewed scene id; `reconcile()` scopes its
   * query to this scene (falls back to unscoped — every `wall` doc in the store — when it
   * resolves to `null`). Defaults to always-`null` (legacy/test callers that never pass
   * one).
   * @param viewedLevel Resolves the currently-viewed level id; `reconcile()` additionally
   * scopes its query to this level (see `sceneScopedDocs`). Defaults to always-`null` (every
   * level — the degenerate pre-levels case).
   * @param visible Whether every wall draws (`RenderEngine` resolves it from the scene's
   * `wallsVisible` and the active tool). Defaults to always-visible. While it returns `false`,
   * `reconcile()` draws door walls only (`isDoorWall`), in the same style, and tears down every
   * other wall shape.
   * @example
   * ```ts
   * import { WallView, MockBackend } from "@shadowcat/render";
   * import type { ReadableDocuments } from "@shadowcat/core";
   *
   * declare const store: ReadableDocuments;
   * const view = new WallView(store, new MockBackend());
   * ```
   */
  constructor(
    private readonly store: ReadableDocuments,
    private readonly backend: DisplayBackend,
    private readonly viewedSceneId: () => string | null = () => null,
    private readonly viewedLevel: () => string | null = () => null,
    private readonly visible: () => boolean = () => true,
  ) {}

  /**
   * Diffs the store's `wall` docs (scoped to `viewedSceneId`) against the ids tracked in
   * `ids`: every current doc gets a fresh spec and an upsert via `backend.setShape`, and
   * every tracked id no longer present is torn down via `backend.removeShape`. A doc
   * whose `toSpec` resolves to `null` (a missing `engine.seg` or a non-finite endpoint)
   * is treated as absent — never added to `seen`, so it is torn down on this same pass if
   * it was tracked. The rendered segment is a single uniform color/width regardless of
   * `blocksSight`/`blocksMove`/`blocksLight` — this view does not visually distinguish
   * those flags; a wall carrying a `proximity` tier is dashed. Each wall is two shapes: the
   * amber line and, under it, its `EDGE_SUFFIX` edge stroke. While `visible()` is `false` only
   * door walls are current, so every other tracked shape is torn down.
   * @example
   * ```ts
   * import { WallView, MockBackend } from "@shadowcat/render";
   * import type { ReadableDocuments } from "@shadowcat/core";
   *
   * declare const store: ReadableDocuments;
   * const view = new WallView(store, new MockBackend());
   * view.reconcile();
   * ```
   */
  reconcile(): void {
    const seen = new Set<string>();
    const all = this.visible();
    const docs = sceneScopedDocs(this.store, "wall", this.viewedSceneId, this.viewedLevel);
    for (const doc of docs) {
      if (!all && !isDoorWall(doc.engine as WallEngine | undefined)) continue;
      const spec = toSpec(doc);
      if (!spec) continue;
      seen.add(doc.id);
      this.ids.add(doc.id);
      this.backend.setShape(doc.id + EDGE_SUFFIX, edgeSpec(spec));
      this.backend.setShape(doc.id, spec);
    }
    for (const id of [...this.ids]) {
      if (seen.has(id)) continue;
      this.ids.delete(id);
      this.backend.removeShape(id + EDGE_SUFFIX);
      this.backend.removeShape(id);
    }
  }
}

/**
 * Converts a `wall` doc's `engine.seg` into a 2-point `ShapeNodeSpec` line. Returns `null`
 * for a missing `engine.seg` or any non-finite endpoint.
 * @param doc The `wall` document to convert.
 * @returns A `ShapeNodeSpec` for the `walls` layer, or `null` if it can't be rendered.
 * @example
 * ```
 * // not exported from @shadowcat/render; internal to WallView.reconcile
 * declare const doc: WireDocument;
 * const spec = toSpec(doc); // null if doc.engine.seg is absent or non-finite
 * ```
 */
function toSpec(doc: WireDocument): ShapeNodeSpec | null {
  const s = doc.engine as WallEngine | undefined;
  if (!s?.seg) return null;
  const { x1, y1, x2, y2 } = s.seg;
  // `WallEngine` is round-tripped through serde on ingress (`normalize_engine`) but never
  // passed through a `.validate()` call (unlike the
  // "token" doc_type), so a non-finite endpoint isn't ruled out server-side; guard here
  // instead (a malformed wall just doesn't render rather than pushing NaN into the
  // geometry).
  if (![x1, y1, x2, y2].every((n) => Number.isFinite(n))) return null;
  return {
    layer: "walls",
    points: [x1, y1, x2, y2],
    closed: false,
    stroke: { color: WALL_COLOR, width: WALL_WIDTH, ...(s.proximity ? { dash: PROXIMITY_DASH } : {}) },
    fill: null,
  };
}

/**
 * Derives the edge stroke drawn under a wall line: the same segment and dash, in the edge colour,
 * `WALL_EDGE_EXTRA` scene units wider than the line.
 * @param spec The wall line's `ShapeNodeSpec` (its stroke is never `null`).
 * @returns The `ShapeNodeSpec` of the edge shape.
 * @example
 * ```
 * // not exported from @shadowcat/render; internal to WallView.reconcile
 * declare const line: ShapeNodeSpec;
 * const edge = edgeSpec(line); // same points, darker and 2 units wider
 * ```
 */
function edgeSpec(spec: ShapeNodeSpec): ShapeNodeSpec {
  return { ...spec, stroke: { ...spec.stroke!, color: WALL_EDGE_COLOR, width: WALL_WIDTH + WALL_EDGE_EXTRA } };
}
