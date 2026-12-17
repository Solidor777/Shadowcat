import { describe, expect, it } from "vitest";
import { shapeGeometry } from "./geometry";
import type { DieShapeId } from "./shapes";
import { facePolygon, faceLabelFit, fitCornerLabels, labelBox, polygonHalfPlanes, underlineBar, type LabelBox, type LabelFit, type TexPoint } from "./labelLayout";

const SHAPES: DieShapeId[] = ["d4", "d6", "d8", "d10", "d12", "d20"];

/** Signed distance of a point inside the polygon's tightest edge; negative when outside. */
function depth(polygon: ReadonlyArray<TexPoint>, p: TexPoint): number {
  return Math.min(...polygonHalfPlanes(polygon).map((h) => (p[0] - h.x) * h.nx + (p[1] - h.y) * h.ny));
}

/** The four corners of a fitted label's box in texture pixels, after its rotation. */
function labelCorners(fit: LabelFit, box: LabelBox): TexPoint[] {
  const halfW = (box.widthEm * fit.fontPx) / 2;
  const halfH = ((box.bottomEm - box.topEm) * fit.fontPx) / 2;
  const cos = Math.cos(fit.angle);
  const sin = Math.sin(fit.angle);
  return ([[-halfW, -halfH], [halfW, -halfH], [halfW, halfH], [-halfW, halfH]] as const).map(
    ([x, y]): TexPoint => [fit.x + x * cos - y * sin, fit.y + x * sin + y * cos],
  );
}

describe("faceLabelFit", () => {
  it.each(SHAPES.filter((s) => s !== "d4"))("%s: a two-digit label and an underlined 6 lie whole inside every face", (shape) => {
    const geom = shapeGeometry(shape);
    for (const [text, width, underline] of [["20", 1.12, false], ["6", 0.56, true], ["69", 1.12, true]] as const) {
      const box = labelBox(text, width, underline);
      geom.faces.forEach((_, f) => {
        const polygon = facePolygon(geom, f);
        const fit = faceLabelFit(polygon, box);
        expect(fit.fontPx).toBeGreaterThan(20);
        for (const corner of labelCorners(fit, box)) expect(depth(polygon, corner)).toBeGreaterThanOrEqual(-0.01);
      });
    }
  });

  it("the underline sits just under the digit and is wider than it, so it cannot pass for a 1", () => {
    const bar = underlineBar(0.56);
    expect(bar.top).toBeLessThan(0.12);
    expect(bar.width).toBeGreaterThan(0.56);
    expect(bar.left + bar.width / 2).toBeCloseTo(0, 6);
    expect(labelBox("6", 0.56, true).bottomEm).toBeGreaterThanOrEqual(bar.top + bar.thickness);
  });
});

describe("fitCornerLabels", () => {
  it("each d4 corner number lies whole inside the face, nearer its own corner than the others", () => {
    const geom = shapeGeometry("d4");
    geom.faces.forEach((_, f) => {
      const polygon = facePolygon(geom, f);
      const boxes = [labelBox("1", 0.56, false), labelBox("6", 0.56, true), labelBox("12", 1.12, false)];
      const fits = fitCornerLabels(polygon, boxes);
      fits.forEach((fit, i) => {
        expect(fit.fontPx).toBeGreaterThan(10);
        for (const corner of labelCorners(fit, boxes[i])) {
          expect(depth(polygon, corner)).toBeGreaterThanOrEqual(-0.01);
          const own = Math.hypot(corner[0] - polygon[i][0], corner[1] - polygon[i][1]);
          polygon.forEach((other, j) => {
            if (j !== i) expect(own).toBeLessThanOrEqual(Math.hypot(corner[0] - other[0], corner[1] - other[1]) + 0.01);
          });
        }
      });
    });
  });
});
