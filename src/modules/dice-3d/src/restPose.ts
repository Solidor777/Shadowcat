import type { ShapeGeometry } from "./geometry";

/** A unit quaternion as `[x, y, z, w]`. */
export type Quat = readonly [number, number, number, number];

/** How far, in radians, a die's resting face may tilt from the ground and still count as resting
 * flat: 3 degrees, past which a die is leaning on a wall or another die. */
export const FLAT_TOLERANCE_RAD = (3 * Math.PI) / 180;

/** Rotates a vector by a unit quaternion.
 * Algorithm: v' = v + 2 * cross(q.xyz, cross(q.xyz, v) + q.w * v), the standard quaternion-vector product.
 * @param q The rotation as `[x, y, z, w]`.
 * @param v The vector to rotate.
 * @returns The rotated vector.
 * @example
 * ```ts
 * rotate([0, 0, Math.SQRT1_2, Math.SQRT1_2], [1, 0, 0]); // about [0, 1, 0]
 * ```
 */
export function rotate(q: Quat, v: readonly [number, number, number]): [number, number, number] {
  const [qx, qy, qz, qw] = q;
  const cross = (a: readonly [number, number, number], b: readonly [number, number, number]): [number, number, number] => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const inner = cross([qx, qy, qz], v);
  const t: [number, number, number] = [inner[0] + qw * v[0], inner[1] + qw * v[1], inner[2] + qw * v[2]];
  const outer = cross([qx, qy, qz], t);
  return [v[0] + 2 * outer[0], v[1] + 2 * outer[1], v[2] + 2 * outer[2]];
}

/** The index of the face whose outward normal points most nearly straight down: the face the die rests on.
 * @param q The die's rotation.
 * @param geom The die's shape.
 * @returns The face index.
 * @example
 * ```ts
 * import { shapeGeometry } from "./geometry";
 * lowestFace([0, 0, 0, 1], shapeGeometry("d6")); // 3: the cube's -y face
 * ```
 */
export function lowestFace(q: Quat, geom: ShapeGeometry): number {
  let best = 0;
  let bestY = Infinity;
  geom.faces.forEach((face, i) => {
    const y = rotate(q, face.normal)[1];
    if (y < bestY) {
      bestY = y;
      best = i;
    }
  });
  return best;
}

/** The index of the face whose outward normal points most nearly straight up: the face a viewer looking
 * straight down reads.
 * @param q The die's rotation.
 * @param geom The die's shape.
 * @returns The face index.
 * @example
 * ```ts
 * import { shapeGeometry } from "./geometry";
 * highestFace([0, 0, 0, 1], shapeGeometry("d6")); // 2: the cube's +y face
 * ```
 */
export function highestFace(q: Quat, geom: ShapeGeometry): number {
  let best = 0;
  let bestY = -Infinity;
  geom.faces.forEach((face, i) => {
    const y = rotate(q, face.normal)[1];
    if (y > bestY) {
      bestY = y;
      best = i;
    }
  });
  return best;
}

/** The distance from a die's centre to the plane of one face.
 * @param geom The die's shape.
 * @param faceIndex The face.
 * @returns The distance, in world units.
 * @example
 * ```ts
 * import { shapeGeometry } from "./geometry";
 * faceDistance(shapeGeometry("d6"), 0); // 1
 * ```
 */
export function faceDistance(geom: ShapeGeometry, faceIndex: number): number {
  const face = geom.faces[faceIndex];
  const v = face.indices[0];
  return (
    face.normal[0] * geom.vertices[v * 3] +
    face.normal[1] * geom.vertices[v * 3 + 1] +
    face.normal[2] * geom.vertices[v * 3 + 2]
  );
}

/** Whether a die lies flat on the ground: its lowest face is within {@link FLAT_TOLERANCE_RAD} of level
 * and its centre sits at that face's resting height, so it neither leans on something nor lies on another die.
 * @param q The die's rotation.
 * @param y The height of the die's centre above the ground.
 * @param geom The die's shape.
 * @param groundY The height of the ground surface.
 * @returns `true` when the die rests flat on the ground.
 * @example
 * ```ts
 * import { shapeGeometry } from "./geometry";
 * restsFlat([0, 0, 0, 1], 1.1, shapeGeometry("d6"), 0.1); // true
 * ```
 */
export function restsFlat(q: Quat, y: number, geom: ShapeGeometry, groundY: number): boolean {
  const down = lowestFace(q, geom);
  const level = rotate(q, geom.faces[down].normal)[1] <= -Math.cos(FLAT_TOLERANCE_RAD);
  return level && Math.abs(y - groundY - faceDistance(geom, down)) < 0.12;
}

/** The smallest rotation that, applied after `q`, lays the die's lowest face level.
 * @param q The die's rotation.
 * @param geom The die's shape.
 * @returns The corrected rotation, a unit quaternion.
 * @example
 * ```ts
 * import { shapeGeometry } from "./geometry";
 * snapFlat([0.05, 0, 0, 0.9988], shapeGeometry("d6")); // about [0, 0, 0, 1]
 * ```
 */
export function snapFlat(q: Quat, geom: ShapeGeometry): [number, number, number, number] {
  const n = rotate(q, geom.faces[lowestFace(q, geom)].normal);
  // Shortest-arc rotation taking n to (0, -1, 0): axis = n x target, angle from the dot product.
  const target: [number, number, number] = [0, -1, 0];
  const axis: [number, number, number] = [
    n[1] * target[2] - n[2] * target[1],
    n[2] * target[0] - n[0] * target[2],
    n[0] * target[1] - n[1] * target[0],
  ];
  const d = n[0] * target[0] + n[1] * target[1] + n[2] * target[2];
  let r: [number, number, number, number];
  if (d < -0.999999) r = [1, 0, 0, 0];
  else r = [axis[0], axis[1], axis[2], 1 + d];
  const rl = Math.hypot(r[0], r[1], r[2], r[3]) || 1;
  r = [r[0] / rl, r[1] / rl, r[2] / rl, r[3] / rl];
  // Hamilton product r * q.
  const [ax, ay, az, aw] = r;
  const [bx, by, bz, bw] = q;
  const out: [number, number, number, number] = [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
  const ol = Math.hypot(...out) || 1;
  return [out[0] / ol, out[1] / ol, out[2] / ol, out[3] / ol];
}

/** A die lying where a throw ended, for {@link layFlat}. */
export interface RestingDie {
  /** The die's shape. */
  geom: ShapeGeometry;
  /** The pose `[x, y, z, qx, qy, qz, qw]`, rewritten in place when the die is laid flat. */
  pose: number[];
}

/** The part of the ground a laid-flat die may be pushed within. */
export interface RestBounds {
  /** Smallest x. */
  minX: number;
  /** Largest x. */
  maxX: number;
  /** Smallest z. */
  minZ: number;
  /** Largest z. */
  maxZ: number;
}

/** Lays the named dice flat where they ended, then pushes them clear of every other die. A die that comes to
 * rest leaning on a neighbour or a wall is turned onto the face it leans toward, set down on the ground, and moved
 * along the line from each die it now overlaps until the two flat footprints (each die's {@link footprintReach}) no longer overlap, staying inside the bounds.
 * Algorithm: iterative position-based separation (relaxation): for a fixed number of passes, each laid-flat die
 * is moved away from every closer-than-allowed die by the overlap, along the line between their centres; a die still overlapping another afterwards moves to the nearest free spot in the bounds.
 * @param dice Every die of the throw, with its resting pose.
 * @param fixed The `[x, z, reach]` of every die already resting on the table, where `reach` is its {@link footprintReach}.
 * @param lay The indices into `dice` of the dice to lay flat.
 * @param bounds The ground the dice must stay on.
 * @param groundY The height of the ground surface.
 * @example
 * ```ts
 * import { shapeGeometry } from "./geometry";
 * const dice = [{ geom: shapeGeometry("d6"), pose: [0, 1.4, 0, 0.1, 0, 0, 0.995] }];
 * layFlat(dice, [], [0], { minX: -5, maxX: 5, minZ: -5, maxZ: 5 }, 0.1);
 * ```
 */
export function layFlat(
  dice: RestingDie[],
  fixed: ReadonlyArray<readonly [number, number, number]>,
  lay: readonly number[],
  bounds: RestBounds,
  groundY: number,
): void {
  const reach = dice.map((d) => footprintReach(d.geom));
  for (const i of lay) {
    const die = dice[i];
    const q = snapFlat([die.pose[3], die.pose[4], die.pose[5], die.pose[6]], die.geom);
    die.pose.splice(3, 4, ...q);
    die.pose[1] = groundY + faceDistance(die.geom, lowestFace(q, die.geom));
  }
  for (let pass = 0; pass < RELAX_PASSES; pass++) {
    for (const i of lay) {
      const pose = dice[i].pose;
      const push = (ox: number, oz: number, min: number): void => {
        const dx = pose[0] - ox;
        const dz = pose[2] - oz;
        const d = Math.hypot(dx, dz);
        if (d >= min) return;
        // Coincident centres have no direction; any fixed one separates them.
        const nx = d > 1e-6 ? dx / d : 1;
        const nz = d > 1e-6 ? dz / d : 0;
        pose[0] += nx * (min - d + RELAX_MARGIN);
        pose[2] += nz * (min - d + RELAX_MARGIN);
      };
      dice.forEach((other, j) => {
        if (j !== i) push(other.pose[0], other.pose[2], reach[i] + reach[j]);
      });
      for (const [x, z, r] of fixed) push(x, z, reach[i] + r);
      const [halfX, halfZ] = groundExtent(dice[i].geom, pose);
      pose[0] = clampBetween(pose[0], bounds.minX + halfX, bounds.maxX - halfX);
      pose[2] = clampBetween(pose[2], bounds.minZ + halfZ, bounds.maxZ - halfZ);
    }
  }
  // A die squeezed between neighbours the pairwise pushes cannot part (they push along one line) moves to the nearest free spot.
  for (const i of lay) {
    const pose = dice[i].pose;
    const clearAt = (x: number, z: number): boolean =>
      dice.every((other, j) => j === i || Math.hypot(x - other.pose[0], z - other.pose[2]) >= reach[i] + reach[j] - OVERLAP_TOLERANCE) &&
      fixed.every(([fx, fz, r]) => Math.hypot(x - fx, z - fz) >= reach[i] + r - OVERLAP_TOLERANCE);
    if (clearAt(pose[0], pose[2])) continue;
    const [halfX, halfZ] = groundExtent(dice[i].geom, pose);
    let best: [number, number] | null = null;
    let bestDistance = Infinity;
    for (let x = bounds.minX + halfX; x <= bounds.maxX - halfX; x += FREE_SPOT_STEP) {
      for (let z = bounds.minZ + halfZ; z <= bounds.maxZ - halfZ; z += FREE_SPOT_STEP) {
        const distance = Math.hypot(x - pose[0], z - pose[2]);
        if (distance < bestDistance && clearAt(x, z)) {
          best = [x, z];
          bestDistance = distance;
        }
      }
    }
    if (best) {
      pose[0] = best[0];
      pose[2] = best[1];
    }
  }
}

/** How far a die in a given pose reaches from its centre along x and along z: the largest offset of any of its
 * corners. The die's whole body lies inside the bounds when its centre is that far inside them.
 * @param geom The die's shape.
 * @param pose The pose `[x, y, z, qx, qy, qz, qw]`.
 * @returns `[halfX, halfZ]` in world units.
 * @example
 * ```ts
 * import { shapeGeometry } from "./geometry";
 * groundExtent(shapeGeometry("d6"), [0, 1, 0, 0, 0, 0, 1]); // [1, 1] for a cube of half-side 1
 * ```
 */
export function groundExtent(geom: ShapeGeometry, pose: readonly number[]): [number, number] {
  const q: Quat = [pose[3], pose[4], pose[5], pose[6]];
  let halfX = 0;
  let halfZ = 0;
  for (let i = 0; i < geom.vertices.length; i += 3) {
    const v = rotate(q, [geom.vertices[i], geom.vertices[i + 1], geom.vertices[i + 2]]);
    halfX = Math.max(halfX, Math.abs(v[0]));
    halfZ = Math.max(halfZ, Math.abs(v[2]));
  }
  return [halfX, halfZ];
}

/** Limits a value to a range; where the range is empty (`min` above `max`) the middle of the two is returned.
 * @param value The value.
 * @param min The lower end.
 * @param max The upper end.
 * @returns The limited value.
 * @example
 * ```ts
 * clampBetween(5, 0, 3); // 3
 * ```
 */
function clampBetween(value: number, min: number, max: number): number {
  if (min > max) return (min + max) / 2;
  return Math.min(Math.max(value, min), max);
}

/** How far from its centre a die lying flat is taken to reach along the ground: halfway between its
 * flat-to-centre distance (the least it can reach) and its corner distance (the most). Two dice at least
 * the sum of their reaches apart do not touch; the figure errs toward room because the true footprint depends on how the die lies.
 * @param geom The die's shape.
 * @returns The reach, in world units.
 * @example
 * ```ts
 * import { shapeGeometry } from "./geometry";
 * footprintReach(shapeGeometry("d6")); // between 1 and about 1.7
 * ```
 */
export function footprintReach(geom: ShapeGeometry): number {
  let outer = 0;
  for (let i = 0; i < geom.vertices.length; i += 3) {
    outer = Math.max(outer, Math.hypot(geom.vertices[i], geom.vertices[i + 1], geom.vertices[i + 2]));
  }
  return (faceDistance(geom, 0) + outer) / 2;
}

/** How many relaxation passes {@link layFlat} makes. */
const RELAX_PASSES = 40;
/** How far apart, in world units, the candidate spots {@link layFlat} tries for a squeezed die are. */
const FREE_SPOT_STEP = 0.4;
/** How much closer than the sum of their reaches two dice may be, in world units, and still count as apart. */
const OVERLAP_TOLERANCE = 0.01;
/** Extra clearance, in world units, a pushed die is given so it does not end exactly touching. */
const RELAX_MARGIN = 0.02;

/** Writes the pose a fraction `t` of the way from one pose to another: the position linearly, the rotation by
 * normalised linear interpolation (the shorter way round).
 * @param from The start pose `[x, y, z, qx, qy, qz, qw]`.
 * @param to The end pose.
 * @param t The fraction, 0 to 1.
 * @param out The array to write into.
 * @param offset The index in `out` where the seven values go.
 * @example
 * ```ts
 * const out = new Float32Array(7);
 * blendPose([0, 1, 0, 0, 0, 0, 1], [2, 1, 0, 0, 0, 0, 1], 0.5, out, 0); // out[0] is 1
 * ```
 */
export function blendPose(from: readonly number[], to: readonly number[], t: number, out: Float32Array, offset: number): void {
  for (let k = 0; k < 3; k++) out[offset + k] = from[k] + (to[k] - from[k]) * t;
  const sign = from[3] * to[3] + from[4] * to[4] + from[5] * to[5] + from[6] * to[6] < 0 ? -1 : 1;
  const q = [0, 1, 2, 3].map((k) => from[3 + k] + (sign * to[3 + k] - from[3 + k]) * t);
  const len = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  for (let k = 0; k < 4; k++) out[offset + 3 + k] = q[k] / len;
}
