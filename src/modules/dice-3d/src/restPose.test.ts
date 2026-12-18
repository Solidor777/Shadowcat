import { describe, it, expect } from "vitest";
import { shapeGeometry } from "./geometry";
import { rotate, lowestFace, highestFace, faceDistance, footprintReach, groundExtent, restsFlat, snapFlat, layFlat, blendPose, type Quat } from "./restPose";

const IDENTITY: Quat = [0, 0, 0, 1];

/** A rotation of `angle` radians about the x axis. */
function aboutX(angle: number): Quat {
  return [Math.sin(angle / 2), 0, 0, Math.cos(angle / 2)];
}

describe("restPose", () => {
  const d6 = shapeGeometry("d6");

  it("rotate turns a vector by a quaternion", () => {
    const v = rotate(aboutX(Math.PI / 2), [0, 1, 0]);
    expect(v[0]).toBeCloseTo(0);
    expect(v[1]).toBeCloseTo(0);
    expect(v[2]).toBeCloseTo(1);
  });

  it("lowestFace and highestFace pick opposite faces of an upright d6", () => {
    const low = lowestFace(IDENTITY, d6);
    const high = highestFace(IDENTITY, d6);
    expect(rotate(IDENTITY, d6.faces[low].normal as [number, number, number])[1]).toBeCloseTo(-1);
    expect(rotate(IDENTITY, d6.faces[high].normal as [number, number, number])[1]).toBeCloseTo(1);
  });

  it("restsFlat is true on a face at the ground and false when tilted or raised", () => {
    const y = 0.1 + faceDistance(d6, lowestFace(IDENTITY, d6));
    expect(restsFlat(IDENTITY, y, d6, 0.1)).toBe(true);
    expect(restsFlat(aboutX(0.2), y, d6, 0.1)).toBe(false);
    expect(restsFlat(IDENTITY, y + 1, d6, 0.1)).toBe(false);
  });

  it("snapFlat turns a leaning die onto the face it leans toward", () => {
    const snapped = snapFlat(aboutX(0.3), d6);
    expect(restsFlat(snapped, 0.1 + faceDistance(d6, lowestFace(snapped, d6)), d6, 0.1)).toBe(true);
  });

  it("layFlat lays a leaning die flat and pushes it clear of the dice beside it", () => {
    const reach = footprintReach(d6);
    const flatY = 0.1 + faceDistance(d6, 0);
    const dice = [
      { geom: d6, pose: [0, flatY, 0, 0, 0, 0, 1] },
      { geom: d6, pose: [0.3, flatY + 0.5, 0, ...aboutX(0.4)] },
    ];
    layFlat(dice, [[9, 0, reach]], [1], { minX: -10, maxX: 10, minZ: -10, maxZ: 10 }, 0.1);
    const q = dice[1].pose.slice(3) as unknown as Quat;
    expect(restsFlat(q, dice[1].pose[1], d6, 0.1)).toBe(true);
    expect(Math.hypot(dice[1].pose[0] - dice[0].pose[0], dice[1].pose[2] - dice[0].pose[2])).toBeGreaterThanOrEqual(2 * reach - 1e-6);
    expect(Math.hypot(dice[1].pose[0] - 9, dice[1].pose[2])).toBeGreaterThanOrEqual(2 * reach - 1e-6);
  });

  it("groundExtent is the half-width of the die's shadow on each ground axis", () => {
    const side = faceDistance(d6, 0);
    const [x, z] = groundExtent(d6, [0, 1, 0, ...IDENTITY]);
    expect(x).toBeCloseTo(side);
    expect(z).toBeCloseTo(side);
    const [tx, tz] = groundExtent(d6, [0, 1, 0, ...aboutX(Math.PI / 4)]);
    expect(tx).toBeCloseTo(side);
    expect(tz).toBeCloseTo(side * Math.SQRT2);
  });

  it("layFlat keeps a laid die's whole shadow inside the bounds", () => {
    const dice = [{ geom: d6, pose: [9.9, 0.1 + faceDistance(d6, 0), 0, ...aboutX(0.4)] }];
    layFlat(dice, [], [0], { minX: -10, maxX: 10, minZ: -10, maxZ: 10 }, 0.1);
    const [halfX] = groundExtent(d6, dice[0].pose);
    expect(dice[0].pose[0] + halfX).toBeLessThanOrEqual(10 + 1e-6);
  });

  it("layFlat moves a die squeezed between two neighbours to a free spot", () => {
    const reach = footprintReach(d6);
    const flatY = 0.1 + faceDistance(d6, 0);
    const dice = [{ geom: d6, pose: [0, flatY, 0, ...aboutX(0.4)] }];
    layFlat(dice, [[-reach, 0, reach], [reach, 0, reach]], [0], { minX: -10, maxX: 10, minZ: -10, maxZ: 10 }, 0.1);
    for (const x of [-reach, reach]) {
      expect(Math.hypot(dice[0].pose[0] - x, dice[0].pose[2])).toBeGreaterThanOrEqual(2 * reach - 1e-6);
    }
  });

  it("footprintReach lies between a face distance and the corner distance", () => {
    const reach = footprintReach(d6);
    expect(reach).toBeGreaterThan(faceDistance(d6, 0));
    expect(reach).toBeLessThan(Math.sqrt(3) * faceDistance(d6, 0));
  });

  it("blendPose interpolates position and rotation", () => {
    const out = new Float32Array(7);
    blendPose([0, 0, 0, 0, 0, 0, 1], [2, 4, 6, ...aboutX(Math.PI / 2)], 0.5, out, 0);
    expect([out[0], out[1], out[2]]).toEqual([1, 2, 3]);
    expect(Math.hypot(out[3], out[4], out[5], out[6])).toBeCloseTo(1);
    expect(out[3]).toBeGreaterThan(0);
  });
});
