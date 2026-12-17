import type { ShapeGeometry } from "./geometry";

/** Side length (px) of one runtime-drawn label texture: 256 x 256 RGBA is 256 KiB per face
 * before mipmaps, so a d20 holds about 5 MiB of textures; the size keeps glyph edges sharp
 * when a die fills a few hundred screen pixels. */
export const LABEL_TEXTURE_SIZE = 256;

/** The share of a face's texture, from the middle to the farthest of its corners, that the face polygon spans. */
const FACE_UV_EXTENT = 0.49;
/** The gap, in texture pixels, kept between a label and the edge of its face. */
const LABEL_MARGIN_PX = 5;
/** The height of a digit as a fraction of the font size; the common sans-serif fonts sit between 0.71 and 0.73. */
const DIGIT_HEIGHT_EM = 0.74;
/** How far the tail of a letter such as g or y reaches below the baseline, as a fraction of the font size. */
const DESCENDER_EM = 0.22;
/** The gap between the baseline of a label and its underline, as a fraction of the font size. */
const UNDERLINE_GAP_EM = 0.07;
/** The thickness of an underline, as a fraction of the font size. */
const UNDERLINE_THICKNESS_EM = 0.08;
/** How far an underline reaches past each end of its text, as a fraction of the font size. */
const UNDERLINE_OVERHANG_EM = 0.06;
/** The step, in texture pixels, between the label centres {@link fitLabel} tries. */
const CENTRE_STEP_PX = 4;
/** The largest font size {@link fitLabel} gives a label, in texture pixels: half the texture, so a number on a large face fills a part of it. */
const MAX_LABEL_FONT_PX = LABEL_TEXTURE_SIZE / 2;
/** How many label centres, from the middle of a corner label's face toward the corner, {@link fitCornerLabels} tries. */
const CORNER_CENTRE_STEPS = 40;

/** A point on a label texture, in pixels: x to the right, y down. */
export type TexPoint = readonly [number, number];

/** The extent of one label, text and underline together, in em (multiples of the font size). */
export interface LabelBox {
  /** The width of the text alone. */
  textWidthEm: number;
  /** The width of the whole box: the text, plus the underline's overhang at both ends when it is underlined. */
  widthEm: number;
  /** The top of the box relative to the text's baseline; negative, above the baseline. */
  topEm: number;
  /** The bottom of the box relative to the text's baseline; positive, below it. */
  bottomEm: number;
}

/** Where and how large a label is drawn on its face. */
export interface LabelFit {
  /** The centre of the label's box, in texture pixels. */
  x: number;
  /** The centre of the label's box, in texture pixels. */
  y: number;
  /** The font size in pixels. */
  fontPx: number;
  /** The rotation, in radians, that turns the label's up toward the direction it is drawn facing. */
  angle: number;
}

/** A half-plane a label must stay inside: the side of a line that its normal points to. */
export interface HalfPlane {
  /** The x of a point on the line. */
  x: number;
  /** The y of a point on the line. */
  y: number;
  /** The x of the unit normal, pointing to the allowed side. */
  nx: number;
  /** The y of the unit normal, pointing to the allowed side. */
  ny: number;
}

/** Options of {@link fitLabel}. */
export interface FitOptions {
  /** The label centres to try; a grid over the polygon when omitted. */
  centres?: ReadonlyArray<TexPoint>;
  /** The rotations to try, as {@link LabelFit.angle} gives them; toward each corner and each edge of the polygon when omitted. */
  angles?: ReadonlyArray<number>;
  /** Extra half-planes the whole box must lie inside, besides the polygon's own edges. */
  halfPlanes?: ReadonlyArray<HalfPlane>;
}

/** The vertex position of a shape.
 * @param geom The shape's geometry.
 * @param index The vertex index.
 * @returns The vertex position.
 * @example
 * ```ts
 * import { shapeGeometry } from "./geometry";
 * faceVertex(shapeGeometry("d6"), 0);
 * ```
 */
export function faceVertex(geom: ShapeGeometry, index: number): [number, number, number] {
  return [geom.vertices[index * 3], geom.vertices[index * 3 + 1], geom.vertices[index * 3 + 2]];
}

/** The texture coordinates of a face's corners: a planar projection onto an orthonormal in-plane
 * basis, scaled so the polygon fills the face's texture (its farthest corner lies {@link FACE_UV_EXTENT}
 * of the way from the middle to the edge along the larger axis).
 * @param geom The shape's geometry.
 * @param faceIndex The face.
 * @returns One `[u, v]` per entry of the face's `indices`, in that order; v runs up the image.
 * @example
 * ```ts
 * import { shapeGeometry } from "./geometry";
 * faceUvs(shapeGeometry("d4"), 0); // three corners
 * ```
 */
export function faceUvs(geom: ShapeGeometry, faceIndex: number): Array<[number, number]> {
  const face = geom.faces[faceIndex];
  const pts = face.indices.map((index) => faceVertex(geom, index));
  const centroid = pts.reduce<[number, number, number]>(
    (acc, p) => [acc[0] + p[0] / pts.length, acc[1] + p[1] / pts.length, acc[2] + p[2] / pts.length],
    [0, 0, 0],
  );
  const rel0: [number, number, number] = [pts[0][0] - centroid[0], pts[0][1] - centroid[1], pts[0][2] - centroid[2]];
  const len0 = Math.hypot(rel0[0], rel0[1], rel0[2]) || 1;
  const e1: [number, number, number] = [rel0[0] / len0, rel0[1] / len0, rel0[2] / len0];
  const e2raw = [
    face.normal[1] * e1[2] - face.normal[2] * e1[1],
    face.normal[2] * e1[0] - face.normal[0] * e1[2],
    face.normal[0] * e1[1] - face.normal[1] * e1[0],
  ];
  const coords = pts.map((p) => {
    const rel = [p[0] - centroid[0], p[1] - centroid[1], p[2] - centroid[2]];
    return [
      rel[0] * e1[0] + rel[1] * e1[1] + rel[2] * e1[2],
      rel[0] * e2raw[0] + rel[1] * e2raw[1] + rel[2] * e2raw[2],
    ];
  });
  const extent = Math.max(...coords.map(([u, v]) => Math.max(Math.abs(u), Math.abs(v)))) || 1;
  return coords.map(([u, v]): [number, number] => [0.5 + (FACE_UV_EXTENT * u) / extent, 0.5 + (FACE_UV_EXTENT * v) / extent]);
}

/** A face's corners on its label texture, in pixels (y down), in the order of the face's `indices`.
 * @param geom The shape's geometry.
 * @param faceIndex The face.
 * @returns One point per corner.
 * @example
 * ```ts
 * import { shapeGeometry } from "./geometry";
 * facePolygon(shapeGeometry("d20"), 0); // three points
 * ```
 */
export function facePolygon(geom: ShapeGeometry, faceIndex: number): TexPoint[] {
  return faceUvs(geom, faceIndex).map(([u, v]): TexPoint => [u * LABEL_TEXTURE_SIZE, (1 - v) * LABEL_TEXTURE_SIZE]);
}

/** The extent of a label: its text, and an underline when it has one.
 * @param label The text.
 * @param textWidthEm The width of the text in em, as the canvas measures it.
 * @param underline Whether the label carries an underline.
 * @returns The box, around the text's baseline.
 * @example
 * ```ts
 * labelBox("69", 1.1, true); // the width of "69" plus the underline's overhang, with room for the bar below
 * ```
 */
export function labelBox(label: string, textWidthEm: number, underline: boolean): LabelBox {
  const tail = /[gjpqy,;]/.test(label) ? DESCENDER_EM : 0;
  const bar = underline ? UNDERLINE_GAP_EM + UNDERLINE_THICKNESS_EM : 0;
  return {
    textWidthEm,
    widthEm: textWidthEm + (underline ? 2 * UNDERLINE_OVERHANG_EM : 0),
    topEm: -DIGIT_HEIGHT_EM,
    bottomEm: Math.max(tail, bar),
  };
}

/** The underline of a label, relative to its text's baseline and centre, in em.
 * @param textWidthEm The width of the text in em.
 * @returns The bar's left edge, top edge, width and thickness.
 * @example
 * ```ts
 * underlineBar(1.1); // { left: -0.61, top: 0.07, width: 1.22, thickness: 0.08 }
 * ```
 */
export function underlineBar(textWidthEm: number): {
  /** Left edge from the text's centre, in em (negative). */
  left: number;
  /** Top edge below the baseline, in em. */
  top: number;
  /** Bar length in em. */
  width: number;
  /** Bar thickness in em. */
  thickness: number;
} {
  const width = textWidthEm + 2 * UNDERLINE_OVERHANG_EM;
  return { left: -width / 2, top: UNDERLINE_GAP_EM, width, thickness: UNDERLINE_THICKNESS_EM };
}

/** The four corners of a fitted label's box in texture pixels, after its rotation.
 * @param fit Where the label is drawn.
 * @param box The label's extent.
 * @returns The four corners.
 * @example
 * ```ts
 * labelCorners({ x: 128, y: 128, fontPx: 100, angle: 0 }, { textWidthEm: 1, widthEm: 1, topEm: -0.74, bottomEm: 0 }); // four points around 128, 128
 * ```
 */
export function labelCorners(fit: LabelFit, box: LabelBox): TexPoint[] {
  const halfW = (box.widthEm * fit.fontPx) / 2;
  const halfH = ((box.bottomEm - box.topEm) * fit.fontPx) / 2;
  const cos = Math.cos(fit.angle);
  const sin = Math.sin(fit.angle);
  return ([[-halfW, -halfH], [halfW, -halfH], [halfW, halfH], [-halfW, halfH]] as const).map(
    ([x, y]): TexPoint => [fit.x + x * cos - y * sin, fit.y + x * sin + y * cos],
  );
}

/** The inward half-planes of a convex polygon, one per edge.
 * @param polygon The polygon's corners, in order, either winding.
 * @returns One half-plane per edge, its normal pointing into the polygon.
 * @example
 * ```ts
 * polygonHalfPlanes([[0, 0], [10, 0], [0, 10]]); // three half-planes
 * ```
 */
export function polygonHalfPlanes(polygon: ReadonlyArray<TexPoint>): HalfPlane[] {
  const cx = polygon.reduce((s, p) => s + p[0], 0) / polygon.length;
  const cy = polygon.reduce((s, p) => s + p[1], 0) / polygon.length;
  return polygon.map((a, i) => {
    const b = polygon[(i + 1) % polygon.length];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    let nx = -(b[1] - a[1]) / length;
    let ny = (b[0] - a[0]) / length;
    if ((cx - a[0]) * nx + (cy - a[1]) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }
    return { x: a[0], y: a[1], nx, ny };
  });
}

/** The rotation that turns a label's up toward a direction on the texture.
 * @param dx The direction's x, to the right.
 * @param dy The direction's y, down.
 * @returns The angle in radians; 0 keeps the label upright on the image.
 * @example
 * ```ts
 * angleToward(0, -1); // 0, straight up the image
 * ```
 */
export function angleToward(dx: number, dy: number): number {
  return Math.atan2(dx, -dy);
}

/** The largest font size at which a label's box, centred at a point and turned by an angle, stays
 * inside every half-plane with the margin kept. Closed form: each box corner moves outward from the
 * centre in proportion to the font size, so each half-plane gives one bound.
 * @param cx The box centre's x in pixels.
 * @param cy The box centre's y in pixels.
 * @param angle The rotation of the box.
 * @param box The label's extent.
 * @param planes The half-planes to stay inside.
 * @returns The font size in pixels, or 0 when the centre itself lies outside.
 * @example
 * ```ts
 * maxFontAt(10, 10, 0, { textWidthEm: 1, widthEm: 1, topEm: -0.5, bottomEm: 0.5 }, [{ x: 0, y: 0, nx: 1, ny: 0 }]); // 10 minus the margin, over half a width
 * ```
 */
function maxFontAt(cx: number, cy: number, angle: number, box: LabelBox, planes: ReadonlyArray<HalfPlane>): number {
  const halfW = box.widthEm / 2;
  const halfH = (box.bottomEm - box.topEm) / 2;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const offsets = ([[-halfW, -halfH], [halfW, -halfH], [halfW, halfH], [-halfW, halfH]] as const).map(
    ([x, y]) => [x * cos - y * sin, x * sin + y * cos] as const,
  );
  let best = Infinity;
  for (const plane of planes) {
    const room = (cx - plane.x) * plane.nx + (cy - plane.y) * plane.ny - LABEL_MARGIN_PX;
    if (room < 0) return 0;
    for (const [ox, oy] of offsets) {
      const toward = -(ox * plane.nx + oy * plane.ny);
      if (toward > 1e-9) best = Math.min(best, room / toward);
    }
  }
  return best;
}

/** Finds where to draw a label so the whole of it, underline included, lies inside its face: the
 * largest font size, over the candidate centres and rotations, at which the label's box stays
 * clear of every edge by {@link LABEL_MARGIN_PX}. Among equal sizes the centre nearest the middle of
 * the face wins.
 * @param polygon The face's corners on its texture.
 * @param box The label's extent.
 * @param options The candidate centres and rotations, and extra half-planes to stay inside.
 * @returns The fit; a zero font size when no candidate lies inside the face. The font size never passes
 * {@link MAX_LABEL_FONT_PX}.
 * @example
 * ```ts
 * fitLabel([[28, 28], [228, 28], [228, 228], [28, 228]], { textWidthEm: 0.56, widthEm: 0.56, topEm: -0.74, bottomEm: 0 }); // a large "6" centred on the square
 * ```
 */
export function fitLabel(polygon: ReadonlyArray<TexPoint>, box: LabelBox, options: FitOptions = {}): LabelFit {
  const planes = [...polygonHalfPlanes(polygon), ...(options.halfPlanes ?? [])];
  const cx = polygon.reduce((s, p) => s + p[0], 0) / polygon.length;
  const cy = polygon.reduce((s, p) => s + p[1], 0) / polygon.length;
  const edgeAngles = polygon.map((a, i) => {
    const b = polygon[(i + 1) % polygon.length];
    return angleToward((a[0] + b[0]) / 2 - cx, (a[1] + b[1]) / 2 - cy);
  });
  const cornerAngles = polygon.map((p) => angleToward(p[0] - cx, p[1] - cy));
  const angles = options.angles ?? [...cornerAngles, ...edgeAngles, 0];
  let centres: ReadonlyArray<TexPoint> | undefined = options.centres;
  if (!centres) {
    const grid: TexPoint[] = [];
    for (let y = 0; y <= LABEL_TEXTURE_SIZE; y += CENTRE_STEP_PX) {
      for (let x = 0; x <= LABEL_TEXTURE_SIZE; x += CENTRE_STEP_PX) grid.push([x, y]);
    }
    centres = grid;
  }
  let best: LabelFit = { x: cx, y: cy, fontPx: 0, angle: 0 };
  let bestScore = -Infinity;
  for (const [x, y] of centres) {
    for (const angle of angles) {
      const fontPx = Math.min(maxFontAt(x, y, angle, box, planes), MAX_LABEL_FONT_PX);
      // A pixel of font size outweighs any distance from the middle, which only breaks ties.
      const score = fontPx - 0.001 * Math.hypot(x - cx, y - cy);
      if (fontPx > 0 && score > bestScore) {
        bestScore = score;
        best = { x, y, fontPx, angle };
      }
    }
  }
  return best;
}

/** The fits already worked out by {@link faceLabelFit}, by face polygon and label extent. */
const FACE_FIT_CACHE = new Map<string, LabelFit>();

/** {@link fitLabel} for a label on a whole face, remembered: the faces of one shape share one polygon,
 * so a die of 20 faces works out each label extent once.
 * @param polygon The face's corners on its texture.
 * @param box The label's extent.
 * @returns The fit.
 * @example
 * ```ts
 * faceLabelFit([[28, 28], [228, 28], [228, 228], [28, 228]], { textWidthEm: 0.56, widthEm: 0.56, topEm: -0.74, bottomEm: 0 });
 * ```
 */
export function faceLabelFit(polygon: ReadonlyArray<TexPoint>, box: LabelBox): LabelFit {
  const key = [...polygon.flat(), box.widthEm, box.topEm, box.bottomEm].map((v) => v.toFixed(2)).join(",");
  let fit = FACE_FIT_CACHE.get(key);
  if (!fit) {
    fit = fitLabel(polygon, box);
    FACE_FIT_CACHE.set(key, fit);
  }
  return fit;
}

/** Finds where to draw the number at each corner of a d4 face. Each number stands upright toward its
 * own corner, and stays on that corner's side of the face (nearer to it than to the other corners), so
 * the three numbers neither cross an edge nor each other.
 * @param polygon The face's three corners on its texture.
 * @param boxes The extent of the label at each corner, in the order of `polygon`.
 * @returns One fit per corner.
 * @example
 * ```ts
 * fitCornerLabels(
 *   [[128, 14], [20, 200], [236, 200]],
 *   [{ textWidthEm: 0.56, widthEm: 0.56, topEm: -0.74, bottomEm: 0 }, { textWidthEm: 0.56, widthEm: 0.56, topEm: -0.74, bottomEm: 0 }, { textWidthEm: 0.56, widthEm: 0.56, topEm: -0.74, bottomEm: 0 }],
 * );
 * ```
 */
export function fitCornerLabels(polygon: ReadonlyArray<TexPoint>, boxes: ReadonlyArray<LabelBox>): LabelFit[] {
  const cx = polygon.reduce((sum, p) => sum + p[0], 0) / polygon.length;
  const cy = polygon.reduce((sum, p) => sum + p[1], 0) / polygon.length;
  return polygon.map((corner, i) => {
    const centres = Array.from({ length: CORNER_CENTRE_STEPS + 1 }, (_, k): TexPoint => {
      const t = k / CORNER_CENTRE_STEPS;
      return [cx + (corner[0] - cx) * t, cy + (corner[1] - cy) * t];
    });
    // The perpendicular bisector of this corner and each other corner, on this corner's side.
    const halfPlanes = polygon.flatMap((other, j): HalfPlane[] => {
      if (j === i) return [];
      const length = Math.hypot(corner[0] - other[0], corner[1] - other[1]) || 1;
      return [{ x: (corner[0] + other[0]) / 2, y: (corner[1] + other[1]) / 2, nx: (corner[0] - other[0]) / length, ny: (corner[1] - other[1]) / length }];
    });
    return fitLabel(polygon, boxes[i], { centres, angles: [angleToward(corner[0] - cx, corner[1] - cy)], halfPlanes });
  });
}
