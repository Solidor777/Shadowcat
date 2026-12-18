import { remapFaces } from "./remapFaces";
import { footprintReach, highestFace, blendPose, layFlat, lowestFace, restsFlat, type Quat, type RestingDie } from "./restPose";
import { needsUnderline } from "./underline";
import {
  LABEL_TEXTURE_SIZE, faceLabelFit, facePolygon, faceUvs, faceVertex, fitCornerLabels, labelBox, underlineBar,
  type LabelBox, type LabelFit, type TexPoint,
} from "./labelLayout";
import { highlightColorFor, readableNumberColor } from "./dieColors";
import { shapeFor, realFaceCountOf, type DieShapeId } from "./shapes";
import { shapeGeometry, type ShapeGeometry } from "./geometry";
import { mulberry32, seedFromRollId } from "./rng";
import type { WireDieKind } from "@shadowcat/core";

/** The surface material preset of a die. */
export type DiceMaterial = "plastic" | "metal" | "glass";

/** How a die looks: body color, label color and surface material. */
export interface DiceLook {
  /** Die-body color, a css color string. */
  color: string;
  /** Face-label glyph color, a css color string. */
  labelColor: string;
  /** Surface material preset. */
  material: DiceMaterial;
}

/** Fixed physics substep: a throw is worked out at 60 steps per second whatever the render rate. */
const FIXED_DT = 1 / 60;
/** A body's linear+angular speed must stay below this to count as still. */
const SETTLE_EPSILON = 0.08;
/** How many consecutive still steps (300 ms) end a throw's simulation. */
const SETTLE_HOLD_STEPS = 18;
/** Hard cap on a throw's simulation, in steps (8 s); a die still moving then ends where it is. */
const MAX_SIM_STEPS = 480;
/** The step at which the table starts to slow the dice (2 s into the throw): from here a die that keeps
 * rolling loses speed, so a round die such as a d20 comes to rest within the time cap. */
const BRAKE_STEP = 120;
/** Linear damping per second applied from {@link BRAKE_STEP}. */
const BRAKE_LINEAR_DAMPING = 1.5;
/** Angular damping per second applied from {@link BRAKE_STEP}. */
const BRAKE_ANGULAR_DAMPING = 3;
/** How long, in ms, the simulation runs before it hands the main thread back to the browser. */
const SIM_SLICE_MS = 6;
/** How many of a throw's last frames blend a die that ended leaning into the flat pose it is laid in (0.25 s). */
const SETTLE_BLEND_FRAMES = 15;
/** Upper bound on the device pixel ratio the dice canvas renders at; a ratio past 2 costs
 * fill rate for detail a die this small cannot show. */
const MAX_PIXEL_RATIO = 2;
/** The tallest a single die should look on screen, in CSS pixels; {@link cameraDistanceScale}
 * pulls the camera back on an overlay tall enough to push a die past it. */
const MAX_DIE_SCREEN_PX = 100;
/** Roughness of a metal die; with metalness 1 it gives a brushed-metal sheen. It is high enough that the
 * overhead reflection a top-down camera sees spreads out instead of burning the face to white, so the
 * label glyph stays readable on every face. */
const METAL_ROUGHNESS = 0.4;
/** Roughness of a glass die; low, so the key light leaves a sharp highlight. */
const GLASS_ROUGHNESS = 0.1;
/** Opacity of a glass die's body fill. The label glyph is drawn opaque, so the numbers keep their
 * full contrast against whatever shows through the body; a die-wide opacity would fade the glyph
 * with the body and lose that contrast. */
const GLASS_OPACITY = 0.3;
/** Strength of the reflected environment on a metal die; kept below 1 so the reflection never outshines
 * the label glyph. */
const METAL_ENV_INTENSITY = 0.6;
/** Strength of the reflected environment on a glass die; the reflections are what separate glass
 * from a tinted plastic. */
const GLASS_ENV_INTENSITY = 0.6;
/** Blur radius, in radians, of the environment map's reflection prefilter (see
 * `PMREMGenerator.fromScene`); 0.04 is the value three's own environment examples use. */
const ENV_BLUR_SIGMA = 0.04;
/** The camera's height above the ground at the base distance, before {@link cameraDistanceScale}.
 * The camera looks straight down, so a resting die's top face is square to the screen. With {@link MAX_DIE_SCREEN_PX}
 * this height sets the on-screen size of a die: the higher the camera, the smaller the die. */
export const BASE_CAMERA_HEIGHT = 17.2;
/** The camera's vertical field of view in degrees. A wide angle shows the sides of dice away from the centre
 * clearly; a wider one also makes a side face of a die at the edge of the stage as large as its top. At 50
 * the rolled face is the largest face of most d20 on the usual stage, and of fewer on a very wide one. */
export const CAMERA_FOV = 50;
/** The far clip distance. The camera is never farther than {@link BASE_CAMERA_HEIGHT} times
 * {@link MAX_DISTANCE_SCALE} from the ground, so doubling that keeps every die inside the frustum. */
const CAMERA_FAR_DISTANCE = BASE_CAMERA_HEIGHT * 8 * 2;
/** Height of the ground surface: the top face of the ground slab. */
const GROUND_Y = 0.1;
/** The height of the top of the tallest die at rest (a d20 stands about 3 units tall), which
 * sets how far the tray stands inside the visible ground: a die's top is nearer the camera than its
 * foot, so it appears farther from the view's centre and would otherwise poke past the edge. */
const DIE_TOP_HEIGHT = 3.1;
/** How far inside the edge a die's top may reach, in world units, as a margin. */
const TRAY_INSET = 0.3;
/** Ground area, in world units squared, a die of a roll needs to land without piling onto
 * another: a d6 tumbling occupies a footprint about 3 units across (9), and three times that
 * leaves room to come to rest apart. */
export const AREA_PER_DIE = 18;
/** Smallest width or depth, in world units, the tray may have: room for one die to land and stop. */
const MIN_TRAY_SIDE = 4.5;
/** The camera distance multiplier is searched in steps of this size. */
const FIT_STEP = 0.05;
/** The farthest the camera is pulled back (a multiple of the base distance) to fit the dice. */
const MAX_DISTANCE_SCALE = 8;
/** How close, in world units, a new landing spot may be to a die already resting on the table. */
const OCCUPIED_CLEARANCE = 3;
/** Half-thickness of the ground slab, in world units. */
const GROUND_HALF_THICKNESS = 1;
/** Half-extent of the ground plane, in world units; far larger than any visible tray. */
const GROUND_HALF_EXTENT = 300;
/** Fraction of the tray's half-extents, per axis, on which a roll's dice spawn. A die in the air looks larger
 * and farther from the centre than on the ground, so dice start well inside the tray, where even a large die
 * at its spawn height is wholly in view, and are thrown toward their landing spots. */
const SPAWN_RING = 0.45;
/** Height above the ground a die spawns at; successive dice of one roll stack in steps of
 * {@link SPAWN_STEP} so neighbours on the ring do not start overlapping. */
const SPAWN_HEIGHT = 2;
/** Height added per spawn-slot (three slots) to the height of successive dice, at most; the step shrinks
 * so the highest slot stays under {@link FLIGHT_CEILING_FRACTION} of the camera's height. */
const SPAWN_STEP = 2.2;
/** How much of the camera's height the top of a flying die may reach. A die at half the camera's height
 * appears twice its size on the ground, so no die in flight can fill the screen or touch the camera. The walls
 * lean inward above the tallest resting die (see `#buildTray`), which keeps a die in the air inside the view. */
const FLIGHT_CEILING_FRACTION = 0.5;
/** How far above its centre a flying die's highest point may reach (the longest corner distance of the
 * largest shape, plus the rise from the launch speed). */
const DIE_FLIGHT_REACH = 2.25;
/** The rate, in world units per second squared, at which a thrown die's sliding and rolling
 * slow down on the ground; the launch speed is `sqrt(2 * rate * distance)` so a die stops about
 * at its landing spot. Tuned against the physics world's default friction. */
const THROW_DECELERATION = 1.6;
/** The farthest, in world units, a die is thrown from its start to its landing spot. */
const MAX_THROW_REACH = 10;
/** The slowest launch speed, so a die that spawns beside its landing spot still tumbles. */
const MIN_THROW_SPEED = 2;
/** Smallest half-length of the leaning part of a tray wall. The leaning part's half-length is the camera's height
 * times {@link FLIGHT_CEILING_FRACTION}, so the part is as long as the camera is high and rises above the highest
 * point a flying die reaches: no die can leave the tray. */
const WALL_HALF_HEIGHT = 3;
/** Half-thickness of a tray wall. */
const WALL_HALF_THICKNESS = 0.5;

/** The renderer pixel ratio: the device ratio capped at {@link MAX_PIXEL_RATIO}, times the
 * device's render scale.
 * @param devicePixelRatio The browser's `devicePixelRatio` (0 or NaN falls back to 1).
 * @param renderScale The performance budget's render scale multiplier.
 * @returns The ratio to pass to `WebGLRenderer.setPixelRatio`.
 * @example
 * ```ts
 * dicePixelRatio(3, 1); // 2
 * ```
 */
export function dicePixelRatio(devicePixelRatio: number, renderScale: number): number {
  return Math.min(devicePixelRatio || 1, MAX_PIXEL_RATIO) * renderScale;
}

/** How many times farther than the base distance the camera sits, so a die stays within
 * {@link MAX_DIE_SCREEN_PX} on a tall overlay; 1 while the overlay is short enough. A 2-unit die seen
 * straight down from the base height spans `heightPx / (BASE_CAMERA_HEIGHT * tan(CAMERA_FOV / 2))` pixels.
 * @param heightPx The overlay height in CSS pixels.
 * @returns A multiplier of at least 1 for the base camera height.
 * @example
 * ```ts
 * cameraDistanceScale(1080); // 1
 * ```
 */
export function cameraDistanceScale(heightPx: number): number {
  const halfView = Math.tan((CAMERA_FOV * Math.PI) / 360);
  return Math.max(1, heightPx / (BASE_CAMERA_HEIGHT * halfView * MAX_DIE_SCREEN_PX));
}

/** The ground rectangle a die may rest on, in world units, centred wherever the view is. */
export interface TrayRect {
  /** Smallest x. */
  minX: number;
  /** Largest x. */
  maxX: number;
  /** Smallest z (the top edge of the screen). */
  minZ: number;
  /** Largest z (the bottom edge of the screen). */
  maxZ: number;
}

/** The part of the ground plane a die can rest on and stay wholly in view. The camera looks
 * straight down from {@link BASE_CAMERA_HEIGHT} times `distanceScale`, so the visible ground is a
 * rectangle centred on the origin with half-height `height * tan(CAMERA_FOV / 2)`. A point at height
 * `DIE_TOP_HEIGHT` appears farther from the centre by `height / (height - DIE_TOP_HEIGHT)` (pinhole
 * projection), so the rectangle is shrunk by the inverse of that factor, then by {@link TRAY_INSET}.
 * The strip at the top of the view that the stage's controls cover is left out: the rectangle's top edge
 * stands just below it, so no die rests under the controls.
 * @param distanceScale The camera distance multiplier, as {@link cameraDistanceScale} gives.
 * @param aspect The overlay's width divided by its height.
 * @param reservedTop The fraction of the view's height, from its top edge, that the controls cover (0 for none).
 * @returns The rectangle the walls enclose; `min` may exceed `max` when the view is too small.
 * @example
 * ```ts
 * trayRect(1, 16 / 9); // about { minX: -13.5, maxX: 13.5, minZ: -7.5, maxZ: 7.5 }
 * ```
 */
export function trayRect(distanceScale: number, aspect: number, reservedTop = 0): TrayRect {
  const height = BASE_CAMERA_HEIGHT * distanceScale;
  const halfView = Math.tan((CAMERA_FOV * Math.PI) / 360);
  const shrink = (height - DIE_TOP_HEIGHT) / height;
  const halfZ = height * halfView * shrink - TRAY_INSET;
  const halfX = height * halfView * aspect * shrink - TRAY_INSET;
  // The top of a die at rest stands on the plane DIE_TOP_HEIGHT up, whose visible half-depth is halfZ + TRAY_INSET.
  const visibleZ = halfZ + TRAY_INSET;
  return { minX: -halfX, maxX: halfX, minZ: -visibleZ + 2 * visibleZ * reservedTop + TRAY_INSET, maxZ: halfZ };
}

/** The smallest camera distance multiplier, at least `minScale`, at which the tray holds
 * `diceCount` dice apart: its area is {@link AREA_PER_DIE} per die and neither side is shorter
 * than {@link MIN_TRAY_SIDE}. Capped at {@link MAX_DISTANCE_SCALE}.
 * @param minScale The multiplier the overlay's height asks for ({@link cameraDistanceScale}).
 * @param aspect The overlay's width divided by its height.
 * @param diceCount How many dice are on the table, counting the ones about to be thrown.
 * @param reservedTop The fraction of the view's height the stage's controls cover from the top, as {@link trayRect} takes it.
 * @returns The camera distance multiplier to use.
 * @example
 * ```ts
 * fitDistanceScale(1, 16 / 9, 1); // 1
 * ```
 */
export function fitDistanceScale(minScale: number, aspect: number, diceCount: number, reservedTop = 0): number {
  let scale = minScale;
  while (scale < MAX_DISTANCE_SCALE) {
    const t = trayRect(scale, aspect, reservedTop);
    const width = t.maxX - t.minX;
    const depth = t.maxZ - t.minZ;
    if (width >= MIN_TRAY_SIDE && depth >= MIN_TRAY_SIDE && width * depth >= AREA_PER_DIE * diceCount) break;
    scale += FIT_STEP;
  }
  return Math.min(scale, MAX_DISTANCE_SCALE);
}

/** Spreads `count` landing spots over the tray: one jittered cell of a grid for each die, the cells
 * shuffled so neighbouring spawn positions do not land neighbouring. Cells within {@link OCCUPIED_CLEARANCE}
 * of a die already resting on the table are skipped while enough other cells remain; otherwise the
 * cells farthest from the resting dice are used. Deterministic for a given random stream and table, so
 * every client throws the same roll the same way.
 * @param tray The ground rectangle to fill.
 * @param count How many dice are thrown.
 * @param next The roll's seeded random stream, values in [0, 1).
 * @param occupied The `[x, z]` of every die resting on the table.
 * @returns One `[x, z]` per die.
 * @example
 * ```ts
 * landingSpots({ minX: -4, maxX: 4, minZ: -3, maxZ: 3 }, 1, () => 0.5); // [[0, 0]]
 * ```
 */
export function landingSpots(
  tray: TrayRect,
  count: number,
  next: () => number,
  occupied: ReadonlyArray<readonly [number, number]> = [],
): Array<[number, number]> {
  const width = tray.maxX - tray.minX;
  const depth = tray.maxZ - tray.minZ;
  const total = count + occupied.length;
  const cols = Math.max(1, Math.round(Math.sqrt((total * width) / Math.max(depth, 1e-6))));
  const rows = Math.max(1, Math.ceil(total / cols));
  const cellX = (k: number): number => tray.minX + (((k % cols) + 0.5) * width) / cols;
  const cellZ = (k: number): number => tray.minZ + ((Math.floor(k / cols) + 0.5) * depth) / rows;
  const clearance = (k: number): number =>
    occupied.reduce((least, [x, z]) => Math.min(least, Math.hypot(cellX(k) - x, cellZ(k) - z)), Infinity);
  let cells = Array.from({ length: cols * rows }, (_, k) => k);
  if (occupied.length > 0) {
    const free = cells.filter((k) => clearance(k) >= OCCUPIED_CLEARANCE);
    cells = free.length >= count ? free : [...cells].sort((a, b) => clearance(b) - clearance(a)).slice(0, count);
  }
  for (let k = cells.length - 1; k > 0; k--) {
    const swap = Math.floor(next() * (k + 1));
    [cells[k], cells[swap]] = [cells[swap], cells[k]];
  }
  return Array.from({ length: count }, (_, i) => {
    const col = cells[i] % cols;
    const row = Math.floor(cells[i] / cols);
    return [
      tray.minX + ((col + 0.5 + (next() - 0.5) * 0.5) * width) / cols,
      tray.minZ + ((row + 0.5 + (next() - 0.5) * 0.5) * depth) / rows,
    ];
  });
}

/** The angle, around the tray's centre, each die of a roll spawns at: the dice keep the angular order
 * of their landing spots but spread evenly round the ring, so neighbours on the ring neither start
 * overlapping nor cross each other's paths.
 * @param tray The ground rectangle the dice are thrown in.
 * @param spots Each die's landing spot, as {@link landingSpots} gives.
 * @returns One angle in radians per spot, in `spots` order; angles are in the tray's normalised
 * coordinates (x over half the width, z over half the depth).
 * @example
 * ```ts
 * spawnAnglesFor({ minX: -4, maxX: 4, minZ: -3, maxZ: 3 }, [[1, 1], [-1, -1]]); // two opposite angles
 * ```
 */
export function spawnAnglesFor(tray: TrayRect, spots: Array<[number, number]>): number[] {
  const centreX = (tray.minX + tray.maxX) / 2;
  const centreZ = (tray.minZ + tray.maxZ) / 2;
  const halfX = Math.max((tray.maxX - tray.minX) / 2, 1e-6);
  const halfZ = Math.max((tray.maxZ - tray.minZ) / 2, 1e-6);
  const around = spots.map(([x, z], i) => ({ i, a: Math.atan2((z - centreZ) / halfZ, (x - centreX) / halfX) }));
  around.sort((p, q) => p.a - q.a);
  const angles = new Array<number>(spots.length);
  around.forEach((p, k) => {
    angles[p.i] = around[0].a + (k / spots.length) * Math.PI * 2;
  });
  return angles;
}

/** One die's request to `DiceEngine.throwDice`. */
export interface DieThrowSpec {
  /** The die's face space (drives shape + real face count). */
  kind: WireDieKind;
  /** The label strings to draw onto the physical shape's real faces, in `DieKind`'s own
   * face order (numeric faces: `String(value)` per face; symbolic faces: the face's own
   * `symbols.join(",")`, or `String(value)` for an ordered numeric-valued Faces die). */
  labels: string[];
  /** The face-list index (0-based) that must end up showing on top once the die settles —
   * resolved by the caller from the die's final `value`/`natural` (see `DiceOverlay`'s
   * per-die target derivation). */
  targetIndex: number;
}

/** One settled die's remap result, consumed by the label-texture swap. */
export interface SettledDie {
  /** Index into the `dice` array passed to `throwDice`. */
  index: number;
  /** The shape id this die rendered on. */
  shape: DieShapeId;
  /** `labelOrder[faceIndex]` — which label index each physical face now shows. */
  labelOrder: number[];
}

/** One face's lit replacement: shown in place of the face's normal material once the die is at rest. */
interface LitFace {
  /** The physical face the material replaces. */
  face: number;
  /** The lit material, not yet on the mesh while the die is rolling. */
  material: import("three").MeshStandardMaterial;
}

/** One live tumble: the physics body, its resolved shape/geometry, its visual mesh and the materials
 * that light the face holding its result. */
interface LiveDie {
  /** The rapier rigid body. */
  body: import("@dimforge/rapier3d-compat").RigidBody;
  /** The resolved physical shape (face counts, sameLabel flag). */
  shape: ReturnType<typeof shapeFor>;
  /** The shape's convex geometry (vertex cloud + oriented faces). */
  geom: ShapeGeometry;
  /** The visual mesh (one material per physical face). */
  mesh: import("three").Mesh;
  /** `labelOrder[faceIndex]` — which label index each physical face shows (for a d4, each
   * vertex, the vertex opposite face `i` being vertex `i`). */
  labelOrder: number[];
  /** The lit materials, still waiting for the die to come to rest; emptied once they are on the mesh. A d4 has
   * one per face that meets the rolled corner, any other die has one, for the face that holds the result. */
  lit: LitFace[];
}

/** One throw whose landing is worked out: the dice and their recorded motion. */
interface Play {
  /** The dice of the throw, in `dice` order. */
  dice: LiveDie[];
  /** The recorded poses: for each frame, for each die, `x, y, z` then the rotation `x, y, z, w`. */
  frames: Float32Array;
  /** How many frames were recorded; the last one is the resting pose. */
  frameCount: number;
  /** The `performance.now()` time the motion started playing. */
  start: number;
  /** The last frame already shown, `-1` before the first. */
  shown: number;
  /** Whether the motion plays out; when `false` the dice appear at rest. */
  animate: boolean;
  /** Resolves the throw's promise with the remap result. */
  resolve: (settled: SettledDie[]) => void;
}

/** What the simulation of a throw returns when the view changed while it ran: the landing spots no longer fit, so the throw is worked out again. */
const RESTART = Symbol("restart");

/** The result of simulating a throw. */
interface Attempt {
  /** The recorded poses, as in {@link Play.frames}. */
  frames: Float32Array;
  /** How many frames were recorded. */
  frameCount: number;
  /** The indices of the dice that did not end flat on the ground. */
  leaning: number[];
}

/** Floats recorded per die per frame: position (3) and rotation (4). */
const POSE_FLOATS = 7;

/** Construction options for {@link DiceEngine} (a named interface rather than an inline
 * object-literal type so every property can be documented). */
export interface DiceEngineOpts {
  /** Whether the WebGL context multisamples. */
  antialias: boolean;
  /** The renderer pixel ratio (see `dicePixelRatio`); 1 when omitted. */
  pixelRatio?: number;
  /** Resolved die-body color (the device's choice, else the theme accent). */
  color: string;
  /** Resolved label glyph color (the device's choice, else the color that reads best on `color`). */
  labelColor: string;
  /** Surface material preset; `"plastic"` when omitted. */
  material?: DiceMaterial;
}

/** Options of {@link DiceEngine.throwDice}. */
export type ThrowOptions = {
  /** `false` shows the dice already at rest, with no motion. */
  animate?: boolean;
};

/** A throw that has been worked out and is appearing. */
type PlannedThrow = {
  /** Resolves once the recorded motion has played out. */
  played: Promise<SettledDie[]>;
};

/** A canvas already filled with a die's face colour. */
type PaintedCanvas = {
  /** The canvas. */
  canvas: HTMLCanvasElement;
  /** Its 2D context, or `null` when the environment gives none. */
  ctx: CanvasRenderingContext2D | null;
};

/**
 * Owns one tray's worth of tumbling dice: lazily-imported `three` scene/renderer and
 * `@dimforge/rapier3d-compat` physics world, stepped at a fixed 60 Hz substep and rendered
 * on `requestAnimationFrame`. Created once per overlay mount; `dispose()` releases both the
 * WebGL context and the physics world (idle disposal is `DiceOverlay`'s concern, not this
 * class's — it owns WHEN to construct/dispose an engine, not the engine's own lifecycle).
 */
export class DiceEngine {
  /** The transparent overlay canvas the renderer draws into. */
  #canvas: HTMLCanvasElement;
  /** Whether the WebGL context multisamples. */
  #antialias: boolean;
  /** The renderer pixel ratio applied right after the renderer is created. */
  #pixelRatio: number;
  /** The look the next thrown die takes. `DiceOverlay` resolves the theme tokens and the device
   * override and passes the result in (the `Stage.svelte` `readColor` precedent), since
   * `DiceEngine` itself never touches the DOM's computed style. */
  #look: DiceLook;
  /** The lazily-imported `three` module, `null` until {@link init} resolves. */
  #three: typeof import("three") | null = null;
  /** The lazily-imported rapier module, `null` until {@link init} resolves. */
  #rapier: typeof import("@dimforge/rapier3d-compat") | null = null;
  /** The WebGL renderer, `null` until {@link init} and after {@link dispose}. */
  #renderer: import("three").WebGLRenderer | null = null;
  /** The three scene holding the tray's dice meshes. */
  #scene: import("three").Scene | null = null;
  /** The camera that looks straight down at the table. */
  #camera: import("three").PerspectiveCamera | null = null;
  /** How many dice the throw being worked out has; 0 when none is. */
  #planning = 0;
  /** Set by {@link DiceEngine.resize} while a throw is being worked out: the throw starts over for the new view. */
  #restart = false;
  /** The physics world (gravity -9.81 on Y). */
  #world: import("@dimforge/rapier3d-compat").World | null = null;
  /** The render loop's current animation-frame handle, `null` when unscheduled. */
  #rafHandle: number | null = null;
  /** Every die currently in the scene, from spawn until {@link clearDice}. */
  #live: LiveDie[] = [];
  /** Set by {@link dispose}: stops the render loop and makes a racing {@link init} a no-op. */
  #disposed = false;
  /** The one in-flight or finished {@link init} construction, `null` before the first call. */
  #initPromise: Promise<void> | null = null;
  /** The render target that owns {@link #envMap}'s graphics memory; disposing the texture alone leaves it allocated. */
  #envTarget: import("three").WebGLRenderTarget | null = null;
  /** The one in-flight or finished construction of {@link #envMap}. */
  #envPromise: Promise<import("three").Texture | null> | null = null;
  /** The overlay's width over height; 1 until {@link resize} runs. */
  #aspect = 1;
  /** The camera distance multiplier the overlay's height asks for; 1 until {@link resize} runs. */
  #heightScale = 1;
  /** The overlay's height in CSS pixels; 1 until {@link resize} runs. */
  #heightPx = 1;
  /** The height, in CSS pixels, of the strip at the top of the view that the stage's controls cover. */
  #reservedTopPx = 0;
  /** The wall bodies of the current tray (a vertical and a leaning part on each of the four sides), rebuilt by {@link resize}. */
  #walls: import("@dimforge/rapier3d-compat").RigidBody[] = [];
  /** The ground rectangle the walls enclose. */
  #tray: TrayRect = trayRect(1, 1);
  /** The throws whose motion is playing. */
  #plays: Play[] = [];
  /** The latest throw's simulation: throws are worked out one at a time in one physics world. */
  #simChain: Promise<unknown> = Promise.resolve();
  /** Bumped by {@link clearDice} and {@link dispose}; a throw that started under an older value spawns nothing. */
  #epoch = 0;
  /** The fixed ground body, `null` until the first {@link #buildTray}. */
  #ground: import("@dimforge/rapier3d-compat").RigidBody | null = null;

  /** Creates an engine bound to one overlay canvas; the WebGL context and physics
   * world are not constructed until {@link init} (or the first {@link throwDice}).
   * @param canvas The transparent overlay canvas to render into.
   * @param opts The render options (see {@link DiceEngineOpts}).
   * @example
   * ```ts
   * declare const canvas: HTMLCanvasElement;
   * const engine = new DiceEngine(canvas, { antialias: true, pixelRatio: 2, color: "#2d6ee8", labelColor: "#ffffff" });
   * ```
   */
  constructor(canvas: HTMLCanvasElement, opts: DiceEngineOpts) {
    this.#canvas = canvas;
    this.#antialias = opts.antialias;
    this.#pixelRatio = opts.pixelRatio ?? 1;
    this.#look = { color: opts.color, labelColor: opts.labelColor, material: opts.material ?? "plastic" };
  }

  /**
   * Sets the look the dice thrown from now on take. Dice already on the table keep the look
   * they were thrown with.
   * @param look The body color, label color and material.
   * @example
   * ```ts
   * declare const engine: DiceEngine;
   * engine.setAppearance({ color: "#2d6ee8", labelColor: "#ffffff", material: "metal" });
   * ```
   */
  setAppearance(look: DiceLook): void {
    this.#look = { ...look };
  }

  /**
   * Lazily loads `three` and `@dimforge/rapier3d-compat` (their chunks never load for a
   * device with 3D dice off) and constructs the renderer/scene/camera/physics world. Must
   * resolve before the first {@link throwDice} call. Concurrent and repeated calls share one
   * construction: a second construction would replace the scene and world that dice already
   * spawned into, leaving those dice in a world `clearDice` cannot free.
   * @returns Resolves once both libraries are loaded and the scene is constructed.
   * @example
   * ```ts
   * declare const engine: DiceEngine;
   * await engine.init();
   * ```
   */
  init(): Promise<void> {
    this.#initPromise ??= this.#construct();
    return this.#initPromise;
  }

  /** Builds the renderer, scene, camera and physics world; {@link init} runs it at most once.
   * @returns Resolves once the scene is constructed, or at once when disposed during the import.
   * @example
   * ```ts
   * // private; invoked only from `init`
   * await this.#construct();
   * ```
   */
  async #construct(): Promise<void> {
    const [THREE, RAPIER] = await Promise.all([
      import("three"),
      import("@dimforge/rapier3d-compat"),
    ]);
    if (this.#disposed) return; // teardown raced the async import
    await RAPIER.init();
    this.#three = THREE;
    this.#rapier = RAPIER;
    this.#renderer = new THREE.WebGLRenderer({
      canvas: this.#canvas,
      alpha: true,
      antialias: this.#antialias,
      powerPreference: "low-power",
    });
    this.#renderer.setPixelRatio(this.#pixelRatio);
    this.#scene = new THREE.Scene();
    // MeshStandardMaterial is physically based and renders black without a light: a soft
    // ambient fill keeps the shaded sides readable and a directional key light from the
    // camera side gives the faces form.
    this.#scene.add(new THREE.AmbientLight(0xffffff, 1.2));
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(4, 12, 6);
    this.#scene.add(key);
    const camera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, 0.1, CAMERA_FAR_DISTANCE);
    // Screen-up is world -z, so the far edge of the tray is the top of the screen.
    camera.up.set(0, 0, -1);
    camera.position.set(0, BASE_CAMERA_HEIGHT, 0);
    camera.lookAt(0, 0, 0);
    this.#camera = camera;
    this.#world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.#buildTray(RAPIER, this.#world);
    this.#loop();
  }

  /** A ground plane plus invisible walls on the four edges of the tray rectangle ({@link trayRect}), so a die
   * can only rest where the camera shows it. Each wall stands vertically up to the height of the tallest resting
   * die, then leans inward at the slope of the view's own edge, so a die in the air stays inside the view too.
   * Replaces the walls of an earlier call.
   * @param RAPIER The lazily-imported rapier module (the caller already holds it).
   * @param world The physics world to build the tray into.
   * @example
   * ```ts
   * // private; invoked from `init` once the physics world exists and from `resize`
   * declare const RAPIER: typeof import("@dimforge/rapier3d-compat");
   * this.#buildTray(RAPIER, new RAPIER.World({ x: 0, y: -9.81, z: 0 }));
   * ```
   */
  #buildTray(RAPIER: typeof import("@dimforge/rapier3d-compat"), world: import("@dimforge/rapier3d-compat").World): void {
    for (const wall of this.#walls) world.removeRigidBody(wall);
    this.#walls = [];
    if (!this.#ground) {
      // The slab's top face is at GROUND_Y; its thickness keeps a fast die from passing through it.
      this.#ground = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, GROUND_Y - GROUND_HALF_THICKNESS, 0));
      world.createCollider(RAPIER.ColliderDesc.cuboid(GROUND_HALF_EXTENT, GROUND_HALF_THICKNESS, GROUND_HALF_EXTENT), this.#ground);
    }
    const { minX, maxX, minZ, maxZ } = this.#tray;
    const midX = (minX + maxX) / 2;
    const midZ = (minZ + maxZ) / 2;
    const halfX = (maxX - minX) / 2 + WALL_HALF_THICKNESS * 2;
    const halfZ = (maxZ - minZ) / 2 + WALL_HALF_THICKNESS * 2;
    const slopeZ = Math.tan((CAMERA_FOV * Math.PI) / 360);
    const slopeX = slopeZ * this.#aspect;
    // Half the length of a leaning wall; it reaches past the flight ceiling.
    const halfLength = Math.max(WALL_HALF_HEIGHT, (this.#camera?.position.y ?? 0) * FLIGHT_CEILING_FRACTION);
    const add = (desc: import("@dimforge/rapier3d-compat").RigidBodyDesc, hx: number, hy: number, hz: number): void => {
      const body = world.createRigidBody(desc);
      world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz), body);
      this.#walls.push(body);
    };
    const lowHalf = DIE_TOP_HEIGHT / 2;
    // A die at rest touches the vertical part, which stands on the edge of the tray rectangle.
    add(RAPIER.RigidBodyDesc.fixed().setTranslation(maxX + WALL_HALF_THICKNESS, lowHalf, midZ), WALL_HALF_THICKNESS, lowHalf, halfZ);
    add(RAPIER.RigidBodyDesc.fixed().setTranslation(minX - WALL_HALF_THICKNESS, lowHalf, midZ), WALL_HALF_THICKNESS, lowHalf, halfZ);
    add(RAPIER.RigidBodyDesc.fixed().setTranslation(midX, lowHalf, maxZ + WALL_HALF_THICKNESS), halfX, lowHalf, WALL_HALF_THICKNESS);
    add(RAPIER.RigidBodyDesc.fixed().setTranslation(midX, lowHalf, minZ - WALL_HALF_THICKNESS), halfX, lowHalf, WALL_HALF_THICKNESS);
    // Above the tallest resting die each wall leans inward at the slope of the view's own edge, so a die in the
    // air stays inside what the camera shows: the visible ground narrows by `tan(FOV / 2)` per unit of height.
    // Rotation of a cuboid whose long axis (local y) runs along the wall's rise and whose thin axis (local x
    // or z) is its normal; the slab's inner face passes through the top of the vertical part.
    const lean = (slope: number, wall: "x" | "z", side: 1 | -1, edge: number, mid: number, half: number): void => {
      const norm = Math.hypot(1, slope);
      const turn = Math.atan(slope) * side;
      const along = [(-side * slope) / norm, 1 / norm];
      const out = [side / norm, slope / norm];
      const rise = halfLength * along[1] + WALL_HALF_THICKNESS * out[1];
      const run = halfLength * along[0] + WALL_HALF_THICKNESS * out[0];
      const rotation = wall === "x" ? { x: 0, y: 0, z: Math.sin(turn / 2), w: Math.cos(turn / 2) } : { x: -Math.sin(turn / 2), y: 0, z: 0, w: Math.cos(turn / 2) };
      const centre = wall === "x" ? [edge + run, DIE_TOP_HEIGHT + rise, mid] : [mid, DIE_TOP_HEIGHT + rise, edge + run];
      const desc = RAPIER.RigidBodyDesc.fixed().setTranslation(centre[0], centre[1], centre[2]).setRotation(rotation);
      if (wall === "x") add(desc, WALL_HALF_THICKNESS, halfLength, half);
      else add(desc, half, halfLength, WALL_HALF_THICKNESS);
    };
    lean(slopeX, "x", 1, maxX, midZ, halfZ);
    lean(slopeX, "x", -1, minX, midZ, halfZ);
    lean(slopeZ, "z", 1, maxZ, midX, halfX);
    lean(slopeZ, "z", -1, minZ, midX, halfX);
  }

  /** Resizes the renderer/camera to the overlay's current CSS size (`DiceOverlay`'s
   * `ResizeObserver` calls this).
   * @param width CSS pixel width.
   * @param height CSS pixel height.
   * @example
   * ```ts
   * declare const engine: DiceEngine;
   * engine.resize(800, 600);
   * ```
   */
  resize(width: number, height: number): void {
    if (!this.#renderer || !this.#camera) return;
    this.#renderer.setSize(width, height, false);
    this.#camera.aspect = width / Math.max(1, height);
    this.#camera.updateProjectionMatrix();
    this.#aspect = width / Math.max(1, height);
    this.#heightScale = cameraDistanceScale(height);
    this.#heightPx = Math.max(1, height);
    this.#applyView(this.#live.length + this.#planning);
    if (this.#planning > 0) this.#restart = true;
  }

  /** Sets how much of the view's top edge the stage's controls cover, so dice come to rest below them. Takes
   * effect with the next throw, or the next {@link resize}.
   * @param px The height of the covered strip in CSS pixels, 0 for none.
   * @example
   * ```ts
   * declare const engine: DiceEngine;
   * engine.setReservedTop(56);
   * ```
   */
  setReservedTop(px: number): void {
    this.#reservedTopPx = Math.max(0, px);
  }

  /** Places the camera at the distance that fits `diceCount` dice (never nearer than the
   * overlay's height asks for), then rebuilds the tray walls to the visible ground and moves
   * back inside any die the new tray leaves outside.
   * @param diceCount How many dice are, or are about to be, on the table.
   * @example
   * ```ts
   * // private; invoked from `resize` and before every throw
   * this.#applyView(10);
   * ```
   */
  #applyView(diceCount: number): void {
    const camera = this.#camera;
    if (!camera) return;
    const reservedTop = Math.min(0.5, this.#reservedTopPx / this.#heightPx);
    const distance = fitDistanceScale(this.#heightScale, this.#aspect, diceCount, reservedTop);
    camera.position.set(0, BASE_CAMERA_HEIGHT * distance, 0);
    camera.lookAt(0, 0, 0);
    this.#tray = trayRect(distance, this.#aspect, reservedTop);
    if (this.#world && this.#rapier) {
      this.#buildTray(this.#rapier, this.#world);
      this.#clampLiveDice();
    }
  }

  /** Moves every die that lies outside the current tray rectangle back inside it, body and mesh,
   * so a resize never leaves a die out of view. A die already inside stays where it is.
   * @example
   * ```ts
   * // private; invoked from `resize` after the walls are rebuilt
   * this.#clampLiveDice();
   * ```
   */
  #clampLiveDice(): void {
    const { minX, maxX, minZ, maxZ } = this.#tray;
    for (const die of this.#live) {
      const p = die.body.translation();
      const x = Math.min(Math.max(p.x, minX), maxX);
      const z = Math.min(Math.max(p.z, minZ), maxZ);
      if (x === p.x && z === p.z) continue;
      die.body.setTranslation({ x, y: p.y, z }, true);
      die.mesh.position.set(x, p.y, z);
    }
  }

  /**
   * Throws one roll's dice, seeded from `rollId` so every client throws the SAME throw for the same
   * roll on the same table. The landing is worked out in full before any die appears: the physics runs
   * to rest out of sight, the face that ends on top is relabelled to the rolled value, and only then do
   * the dice appear, replaying the recorded motion. A die never changes its number while it is visible.
   * Resolves once the motion has played out. A die that ends leaning on a wall or on another die is laid
   * flat beside the others by {@link layFlat}, blended over the last frames.
   * @param dice The dice to throw.
   * @param rollId The roll's stable id (RNG seed source).
   * @param opts Throw options.
   * @param opts.animate `false` shows the dice already at rest, with no motion.
   * @returns Resolves with the remap result per die, in `dice` order; empty when the dice were cleared
   * or the engine disposed before the throw appeared.
   * @example
   * ```ts
   * declare const engine: DiceEngine;
   * await engine.throwDice(
   *   [{ kind: { Numeric: { min: 1, max: 6 } }, labels: ["1", "2", "3", "4", "5", "6"], targetIndex: 3 }],
   *   "roll-1",
   * );
   * ```
   */
  async throwDice(dice: DieThrowSpec[], rollId: string, opts: ThrowOptions = {}): Promise<SettledDie[]> {
    const epoch = this.#epoch;
    if (!this.#three || !this.#rapier || !this.#world || !this.#scene) await this.init();
    if (this.#disposed || epoch !== this.#epoch) return [];
    const look = this.#look;
    const envMap = look.material === "plastic" ? null : await this.#environment();
    if (this.#disposed || epoch !== this.#epoch) return [];
    // Only the planning is serialised: a throw is worked out after the one before it, but it plays while
    // earlier throws are still playing.
    const planned = this.#simChain.then(() => this.#planThrow(dice, rollId, look, envMap, epoch, opts.animate !== false));
    this.#simChain = planned.then(
      () => undefined,
      () => undefined,
    );
    return (await planned).played;
  }

  /** Whether a throw begun under `epoch` must give up: the engine was disposed or its dice were cleared.
   * @param epoch The {@link #epoch} the throw started under.
   * @returns `true` when the throw is stale.
   * @example
   * ```ts
   * // private; invoked between the steps of a throw's simulation
   * if (this.#stale(0)) return;
   * ```
   */
  #stale(epoch: number): boolean {
    return this.#disposed || epoch !== this.#epoch;
  }

  /** Removes the bodies of a simulation that was abandoned or started over from the world.
   * @param bodies The bodies to remove.
   * @example
   * ```ts
   * // private; invoked when a simulation is discarded
   * this.#removeBodies([]);
   * ```
   */
  #removeBodies(bodies: import("@dimforge/rapier3d-compat").RigidBody[]): void {
    if (!this.#world) return;
    for (const body of bodies) this.#world.removeRigidBody(body);
  }

  /** Works out one throw: simulates it once (again from the start when the view is resized meanwhile), lays
   * every die that ended leaning on a wall or another die flat beside the others, builds the dice with their final labels, fixes
   * them where they rest so later throws land around them, and starts the replay.
   * @param specs The dice to throw.
   * @param rollId The roll's id.
   * @param look The look the dice take.
   * @param envMap The reflection map of a metal or glass look, else `null`.
   * @param epoch The {@link #epoch} the throw started under.
   * @param animate Whether the recorded motion plays out.
   * @returns Resolves, once the throw is worked out and its dice are on the table, with a promise for the
   * remap result that settles when the replay ends (empty when the throw went stale).
   * @example
   * ```ts
   * // private; invoked from `throwDice`, one throw at a time
   * await this.#planThrow([], "roll-1", { color: "#fff", labelColor: "#000", material: "plastic" }, null, 0, true);
   * ```
   */
  async #planThrow(
    specs: DieThrowSpec[],
    rollId: string,
    look: DiceLook,
    envMap: import("three").Texture | null,
    epoch: number,
    animate: boolean,
  ): Promise<PlannedThrow> {
    const none = { played: Promise.resolve<SettledDie[]>([]) };
    if (this.#stale(epoch) || !this.#three || !this.#rapier || !this.#world || !this.#scene) return none;
    const THREE = this.#three;
    const RAPIER = this.#rapier;
    this.#planning = specs.length;
    let attempt: Attempt | null | typeof RESTART;
    try {
      // A resize while the throw is worked out changes the tray; the throw is worked out again for the new one.
      do {
        this.#restart = false;
        this.#applyView(this.#live.length + specs.length);
        const occupied = this.#live.map((d): [number, number] => {
          const p = d.body.translation();
          return [p.x, p.z];
        });
        attempt = await this.#simulate(specs, mulberry32(seedFromRollId(rollId)), occupied, epoch);
      } while (attempt === RESTART);
    } finally {
      this.#planning = 0;
    }
    if (!attempt || this.#stale(epoch)) return none;
    const { frames, frameCount } = attempt;
    const stride = specs.length * POSE_FLOATS;
    const last = (frameCount - 1) * stride;
    const geoms = specs.map((spec) => shapeGeometry(shapeFor(realFaceCountOf(spec.kind)).shape));
    // A die that ended leaning on a wall or another die is laid flat beside it; the last frames blend the
    // die from the pose it came to rest in to the laid-flat one, so it reads as the die settling.
    if (attempt.leaning.length > 0) {
      const resting = geoms.map((geom, i): RestingDie => ({ geom, pose: Array.from(frames.slice(last + i * POSE_FLOATS, last + (i + 1) * POSE_FLOATS)) }));
      const before = resting.map((d) => [...d.pose]);
      layFlat(resting, this.#live.map((d) => [d.body.translation().x, d.body.translation().z, footprintReach(d.geom)] as const), attempt.leaning, this.#tray, GROUND_Y);
      const blendFrames = Math.min(SETTLE_BLEND_FRAMES, frameCount - 1);
      for (const i of attempt.leaning) {
        for (let k = 0; k <= blendFrames; k++) {
          const t = k / blendFrames;
          const eased = t * t * (3 - 2 * t);
          const o = last - (blendFrames - k) * stride + i * POSE_FLOATS;
          blendPose(before[i], resting[i].pose, eased, frames, o);
        }
      }
    }
    const live = specs.map((spec, i): LiveDie => {
      const shape = shapeFor(realFaceCountOf(spec.kind));
      const geom = shapeGeometry(shape.shape);
      const o = last + i * POSE_FLOATS;
      const q: Quat = [frames[o + 3], frames[o + 4], frames[o + 5], frames[o + 6]];
      // A d4 is read at its top corner, which is the corner opposite the face it rests on.
      const reading = shape.shape === "d4" ? lowestFace(q, geom) : highestFace(q, geom);
      const labelOrder = remapFaces(reading, shape.physicalFaceCount, spec.targetIndex);
      // The die stays on the table as a fixed body where it rests, so later throws land around it.
      const body = this.#world!.createRigidBody(
        RAPIER.RigidBodyDesc.fixed()
          .setTranslation(frames[o], frames[o + 1], frames[o + 2])
          .setRotation({ x: q[0], y: q[1], z: q[2], w: q[3] }),
      );
      this.#world!.createCollider(RAPIER.ColliderDesc.convexHull(geom.vertices) ?? RAPIER.ColliderDesc.ball(0.6), body);
      const mesh = new THREE.Mesh(meshGeometry(THREE, geom), faceMaterials(THREE, spec, shape, geom, labelOrder, look, envMap));
      const lit = litFaces(THREE, spec, shape, geom, labelOrder, reading, look);
      return { body, shape, geom, mesh, labelOrder, lit };
    });
    this.#live.push(...live);
    const played = new Promise<SettledDie[]>((resolve) => {
      this.#plays.push({ dice: live, frames, frameCount, start: performance.now(), shown: -1, animate, resolve: (r) => resolve(r) });
    });
    // The first frame is shown now so a die never appears at the wrong place.
    this.#advancePlays(performance.now());
    return { played };
  }

  /** Runs the physics of a throw, out of sight, recording every die's pose at each step. The
   * run hands the main thread back every {@link SIM_SLICE_MS} ms so a roll of 30 dice never holds up a frame.
   * @param specs The dice to throw.
   * @param next The throw's seeded random stream.
   * @param occupied The `[x, z]` of every die already resting on the table.
   * @param epoch The {@link #epoch} the throw started under.
   * @returns The result; `null` when the throw went stale while it ran; `RESTART` when the view was resized while it ran.
   * @example
   * ```ts
   * // private; invoked from `planThrow`
   * const attempt = await this.#simulate([], () => 0.5, [], 0);
   * ```
   */
  async #simulate(
    specs: DieThrowSpec[],
    next: () => number,
    occupied: Array<[number, number]>,
    epoch: number,
  ): Promise<Attempt | null | typeof RESTART> {
    const RAPIER = this.#rapier!;
    const world = this.#world!;
    const tray = this.#tray;
    const targets = landingSpots(tray, specs.length, next, occupied);
    const spawnAngles = spawnAnglesFor(tray, targets);
    const centreX = (tray.minX + tray.maxX) / 2;
    const centreZ = (tray.minZ + tray.maxZ) / 2;
    const halfX = (tray.maxX - tray.minX) / 2;
    const halfZ = (tray.maxZ - tray.minZ) / 2;
    const geoms = specs.map((spec) => shapeGeometry(shapeFor(realFaceCountOf(spec.kind)).shape));
    // The three spawn slots fit under the flight ceiling: the die in the highest slot, at its highest, stays below it.
    const ceiling = this.#camera!.position.y * FLIGHT_CEILING_FRACTION - DIE_FLIGHT_REACH;
    const spawnStep = Math.max(0, Math.min(SPAWN_STEP, (ceiling - SPAWN_HEIGHT) / 2));
    const bodies = specs.map((_, i) => {
      // Each die starts at the tray edge on the line from the tray's centre through its own landing
      // spot and is thrown inward along that line, so no two throws cross.
      const [goalX, goalZ] = targets[i];
      const angle = spawnAngles[i];
      const ringX = centreX + Math.cos(angle) * SPAWN_RING * halfX;
      const ringZ = centreZ + Math.sin(angle) * SPAWN_RING * halfZ;
      // A die that lands near the ring starts on it; one that lands deeper starts at most
      // MAX_THROW_REACH before its spot, so a long tray does not need a hard throw.
      const ringReach = Math.hypot(goalX - ringX, goalZ - ringZ);
      const startFraction = ringReach > MAX_THROW_REACH ? MAX_THROW_REACH / ringReach : 1;
      const spawnX = goalX + (ringX - goalX) * startFraction;
      const spawnZ = goalZ + (ringZ - goalZ) * startFraction;
      // Launch speed that carries the die about as far as its landing spot before friction stops it.
      const reach = Math.hypot(goalX - spawnX, goalZ - spawnZ) || 1;
      const speed = Math.max(MIN_THROW_SPEED, Math.sqrt(2 * THROW_DECELERATION * reach));
      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(spawnX, SPAWN_HEIGHT + (i % 3) * spawnStep, spawnZ)
          .setLinvel(((goalX - spawnX) / reach) * speed, 2, ((goalZ - spawnZ) / reach) * speed)
          .setAngvel({ x: (next() - 0.5) * 10, y: (next() - 0.5) * 10, z: (next() - 0.5) * 10 }),
      );
      world.createCollider(RAPIER.ColliderDesc.convexHull(geoms[i].vertices) ?? RAPIER.ColliderDesc.ball(0.6), body);
      return body;
    });
    const poses: number[] = [];
    const record = (): void => {
      for (const body of bodies) {
        const p = body.translation();
        const q = body.rotation();
        poses.push(p.x, p.y, p.z, q.x, q.y, q.z, q.w);
      }
    };
    // The dice that do not lie flat on the ground right now (leaning on a wall or a die, or on top of one).
    const leaningNow = (): number[] =>
      bodies.flatMap((body, i) => {
        const p = body.translation();
        const q = body.rotation();
        return restsFlat([q.x, q.y, q.z, q.w], p.y, geoms[i], GROUND_Y) ? [] : [i];
      });
    record();
    let frameCount = 1;
    let stillSteps = 0;
    let sliceStart = performance.now();
    for (;;) {
      if (stillSteps >= SETTLE_HOLD_STEPS || frameCount > MAX_SIM_STEPS) break;
      if (performance.now() - sliceStart > SIM_SLICE_MS) {
        await new Promise<void>((r) => setTimeout(r, 0));
        if (this.#stale(epoch)) {
          this.#removeBodies(bodies);
          return null;
        }
        if (this.#restart) {
          this.#removeBodies(bodies);
          return RESTART;
        }
        sliceStart = performance.now();
      }
      if (frameCount === BRAKE_STEP) {
        for (const body of bodies) {
          body.setLinearDamping(BRAKE_LINEAR_DAMPING);
          body.setAngularDamping(BRAKE_ANGULAR_DAMPING);
        }
      }
      world.step();
      record();
      frameCount++;
      const still = bodies.every((b) => {
        const v = b.linvel();
        const w = b.angvel();
        return Math.hypot(v.x, v.y, v.z) + Math.hypot(w.x, w.y, w.z) < SETTLE_EPSILON;
      });
      stillSteps = still ? stillSteps + 1 : 0;
    }
    const leaning = leaningNow();
    this.#removeBodies(bodies);
    if (this.#stale(epoch)) return null;
    if (this.#restart) return RESTART;
    return { frames: Float32Array.from(poses), frameCount, leaning };
  }

  /** Moves every playing throw to the frame its elapsed time calls for, and finishes the ones that
   * reached their last frame: the dice sit exactly where their bodies rest and the throw resolves.
   * @param now The current `performance.now()`.
   * @example
   * ```ts
   * // private; invoked on every animation frame
   * this.#advancePlays(performance.now());
   * ```
   */
  #advancePlays(now: number): void {
    const scene = this.#scene;
    if (!scene) return;
    for (const play of [...this.#plays]) {
      const lastFrame = play.frameCount - 1;
      const frame = play.animate ? Math.min(lastFrame, Math.floor(((now - play.start) / 1000) / FIXED_DT)) : lastFrame;
      if (frame !== play.shown) {
        const stride = play.dice.length * POSE_FLOATS;
        play.dice.forEach((die, i) => {
          const o = frame * stride + i * POSE_FLOATS;
          const f = play.frames;
          die.mesh.position.set(f[o], f[o + 1], f[o + 2]);
          die.mesh.quaternion.set(f[o + 3], f[o + 4], f[o + 5], f[o + 6]);
          if (play.shown < 0) scene.add(die.mesh);
        });
        play.shown = frame;
      }
      if (frame === lastFrame) {
        // The bodies hold the final pose, which a resize may have moved back inside the tray.
        for (const die of play.dice) {
          this.#syncMesh(die);
          this.#light(die);
        }
        this.#plays.splice(this.#plays.indexOf(play), 1);
        play.resolve(play.dice.map((die, i) => ({ index: i, shape: die.shape.shape, labelOrder: die.labelOrder })));
      }
    }
  }

  /** Lights the face that holds a die's result: the lit materials replace the face's own, and the replaced
   * ones are released. Called once the die is at rest, so nothing is lit while a die rolls.
   * @param die The die that came to rest.
   * @example
   * ```ts
   * // private; invoked when a throw ends
   * declare const die: LiveDie;
   * this.#light(die);
   * ```
   */
  #light(die: LiveDie): void {
    const materials = die.mesh.material as import("three").MeshStandardMaterial[];
    for (const { face, material } of die.lit.splice(0)) {
      materials[face].map?.dispose();
      materials[face].dispose();
      materials[face] = material;
    }
  }

  /** Copies a die's physics pose onto its mesh; the mesh shows what the body did.
   * @param die The die whose mesh to move.
   * @example
   * ```ts
   * // private; invoked when a throw ends
   * declare const die: LiveDie;
   * this.#syncMesh(die);
   * ```
   */
  #syncMesh(die: LiveDie): void {
    const p = die.body.translation();
    const q = die.body.rotation();
    die.mesh.position.set(p.x, p.y, p.z);
    die.mesh.quaternion.set(q.x, q.y, q.z, q.w);
  }

  /** Removes every die from the scene and the physics world, releases their geometry,
   * materials and label textures, and renders once so the canvas shows no dice. A throw
   * still playing, or still being worked out, resolves with no dice. Safe to call with nothing in the scene.
   * @example
   * ```ts
   * declare const engine: DiceEngine;
   * engine.clearDice();
   * ```
   */
  clearDice(): void {
    this.#epoch += 1;
    for (const play of this.#plays.splice(0)) play.resolve([]);
    const live = this.#live;
    this.#live = [];
    for (const die of live) {
      this.#scene?.remove(die.mesh);
      this.#world?.removeRigidBody(die.body);
      die.mesh.geometry.dispose();
      const materials = Array.isArray(die.mesh.material) ? die.mesh.material : [die.mesh.material];
      for (const material of [...materials, ...die.lit.map((l) => l.material)]) {
        (material as import("three").MeshStandardMaterial).map?.dispose();
        material.dispose();
      }
    }
    if (this.#renderer && this.#scene && this.#camera) {
      this.#renderer.render(this.#scene, this.#camera);
    }
  }

  /**
   * Builds, once, the reflection environment metal and glass dice sample: three's `RoomEnvironment`
   * (a small lit room of boxes, shipped inside the `three` package) prefiltered by
   * `PMREMGenerator` into a cube-UV map. Without one a fully metallic surface reflects only the
   * key light and renders near black. Concurrent callers share one construction.
   * @returns Resolves with the prefiltered environment texture, or `null` when the engine was disposed
   * while the modules loaded (no renderer is left to build it with).
   * @example
   * ```ts
   * // private; invoked from `throwDice` before a metal or glass die is spawned
   * const envMap = await this.#environment();
   * ```
   */
  #environment(): Promise<import("three").Texture | null> {
    this.#envPromise ??= (async () => {
      const [THREE, { RoomEnvironment }] = await Promise.all([
        import("three"),
        import("three/examples/jsm/environments/RoomEnvironment.js"),
      ]);
      const renderer = this.#renderer;
      if (this.#disposed || !renderer) return null;
      const generator = new THREE.PMREMGenerator(renderer);
      const room = new RoomEnvironment();
      const target = generator.fromScene(room, ENV_BLUR_SIGMA);
      room.dispose();
      generator.dispose();
      this.#envTarget = target;
      return target.texture;
    })();
    return this.#envPromise;
  }

  /** Advances the playing throws and renders the scene on every animation frame until disposed.
   * @example
   * ```ts
   * // private; invoked from `init` and self-reschedules on every animation frame
   * this.#loop();
   * ```
   */
  #loop(): void {
    const render = (): void => {
      if (this.#disposed) return;
      this.#advancePlays(performance.now());
      if (this.#renderer && this.#scene && this.#camera) {
        this.#renderer.render(this.#scene, this.#camera);
      }
      this.#rafHandle = requestAnimationFrame(render);
    };
    this.#rafHandle = requestAnimationFrame(render);
  }

  /** Releases the WebGL context and the physics world. Idempotent.
   * @example
   * ```ts
   * declare const engine: DiceEngine;
   * engine.dispose();
   * ```
   */
  dispose(): void {
    this.#disposed = true;
    if (this.#rafHandle !== null) cancelAnimationFrame(this.#rafHandle);
    this.#epoch += 1;
    for (const play of this.#plays.splice(0)) play.resolve([]);
    this.#live = [];
    this.#envTarget?.dispose();
    this.#envTarget = null;
    this.#envPromise = null;
    this.#renderer?.dispose();
    this.#world?.free();
    this.#renderer = null;
    this.#scene = null;
    this.#world = null;
  }
}

/** The `MeshStandardMaterial` parameters a material preset adds to the label texture map.
 * Plastic adds none (three's defaults); metal is fully metallic; glass is translucent.
 * @param material The preset.
 * @returns The parameters to spread into the material options.
 * @example
 * ```ts
 * materialParams("metal"); // { metalness: 1, roughness: 0.4, envMapIntensity: 0.6 }
 * ```
 */
export function materialParams(material: DiceMaterial): {
  /** How strongly the environment reflects, 0 and up. */
  envMapIntensity?: number;
  /** How metallic the surface is, 0 to 1. */
  metalness?: number;
  /** How rough the surface is, 0 to 1. */
  roughness?: number;
  /** Whether the surface blends with what is behind it. */
  transparent?: boolean;
  /** Whether the surface writes depth; off for glass, so its far faces draw through its near ones. */
  depthWrite?: boolean;
} {
  if (material === "metal") {
    return { metalness: 1, roughness: METAL_ROUGHNESS, envMapIntensity: METAL_ENV_INTENSITY };
  }
  if (material === "glass") {
    return {
      metalness: 0,
      roughness: GLASS_ROUGHNESS,
      transparent: true,
      depthWrite: false,
      envMapIntensity: GLASS_ENV_INTENSITY,
    };
  }
  return {};
}

/** Builds the visual mesh's geometry from a shape's {@link ShapeGeometry}: a
 * non-indexed triangle soup (vertices duplicated per face, so
 * `computeVertexNormals` yields flat per-face shading) with one `addGroup` entry per
 * physical face — the mechanism three uses to route each triangle range to its own
 * per-face `MeshStandardMaterial` — plus planar-projected UVs so each face's label
 * texture lands centered on the face polygon.
 * @param THREE The lazily-imported `three` module (the caller already holds it).
 * @param geom The shape's convex geometry.
 * @returns A geometry with `geom.faces.length` groups, in face order.
 * @example
 * ```ts
 * declare const THREE: typeof import("three");
 * declare const geom: ShapeGeometry;
 * meshGeometry(THREE, geom);
 * ```
 */
function meshGeometry(
  THREE: typeof import("three"),
  geom: ShapeGeometry,
): import("three").BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const geometry = new THREE.BufferGeometry();
  geom.faces.forEach((face, faceIndex) => {
    const start = positions.length / 3;
    const pts = face.indices.map((index) => faceVertex(geom, index));
    const uv = faceUvs(geom, faceIndex);
    // Fan triangulation of the (convex, boundary-ordered) face polygon.
    for (let k = 1; k < pts.length - 1; k++) {
      for (const idx of [0, k, k + 1]) {
        positions.push(pts[idx][0], pts[idx][1], pts[idx][2]);
        uvs.push(uv[idx][0], uv[idx][1]);
      }
    }
    geometry.addGroup(start, positions.length / 3 - start, faceIndex);
  });
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.computeVertexNormals();
  return geometry;
}

/** The label texture of one physical face. A d4 face carries its three corner numbers; every other face its
 * one label.
 * @param THREE The lazily-imported `three` module.
 * @param spec The die's throw request.
 * @param shape The die's resolved shape.
 * @param geom The shape's geometry.
 * @param labelOrder Which label each face (for a d4, each corner) shows, from `remapFaces`.
 * @param faceIndex The physical face.
 * @param look The look the face is painted in.
 * @param rolledCorner For a d4, the corner whose number is drawn on a highlight disc, else `null`.
 * @returns The face's texture.
 * @example
 * ```ts
 * // private; invoked when a throw's dice are built
 * declare const THREE: typeof import("three");
 * declare const throwSpec: DieThrowSpec;
 * declare const shape: ReturnType<typeof shapeFor>;
 * declare const geom: ShapeGeometry;
 * faceTexture(THREE, throwSpec, shape, geom, [0, 1, 2, 3], 0, { color: "#fff", labelColor: "#000", material: "plastic" }, null);
 * ```
 */
function faceTexture(
  THREE: typeof import("three"),
  spec: DieThrowSpec,
  shape: ReturnType<typeof shapeFor>,
  geom: ShapeGeometry,
  labelOrder: number[],
  faceIndex: number,
  look: DiceLook,
  rolledCorner: number | null,
): import("three").CanvasTexture {
  const labelAt = (index: number): string => spec.labels[labelOrder[index]] ?? "";
  const polygon = facePolygon(geom, faceIndex);
  if (shape.shape === "d4") {
    const vertices = geom.faces[faceIndex].indices;
    const corners = vertices.map((vertex) => ({
      label: labelAt(vertex),
      underline: needsUnderline(labelAt(vertex), spec.kind, spec.labels),
    }));
    const lit = rolledCorner === null ? null : { corner: vertices.indexOf(rolledCorner), colors: litColors(look) };
    return buildCornerTexture(THREE, corners, polygon, look, lit);
  }
  const label = labelAt(faceIndex);
  return buildLabelTexture(THREE, label, look, needsUnderline(label, spec.kind, spec.labels), polygon);
}

/** One material per physical face, each mapping a runtime-drawn label texture. Every face's label is
 * decided here, from the die's final resting pose, so the die shows the rolled value from its first
 * frame. A d4 is read at its top corner, so each of its faces carries the three corner numbers, the
 * label of the corner that points up standing at that corner on all three faces seen from above.
 * @param THREE The lazily-imported `three` module.
 * @param spec The die's throw request.
 * @param shape The die's resolved shape.
 * @param geom The shape's geometry.
 * @param labelOrder Which label each face (for a d4, each corner) shows, from `remapFaces`.
 * @param look The die's look.
 * @param envMap The reflection map of a metal or glass look, else `null`.
 * @returns `shape.physicalFaceCount` materials, in face order.
 * @example
 * ```ts
 * // private; invoked when a throw's dice are built
 * declare const THREE: typeof import("three");
 * declare const throwSpec: DieThrowSpec;
 * declare const shape: ReturnType<typeof shapeFor>;
 * declare const geom: ShapeGeometry;
 * faceMaterials(THREE, throwSpec, shape, geom, [0, 1, 2, 3], { color: "#fff", labelColor: "#000", material: "plastic" }, null);
 * ```
 */
function faceMaterials(
  THREE: typeof import("three"),
  spec: DieThrowSpec,
  shape: ReturnType<typeof shapeFor>,
  geom: ShapeGeometry,
  labelOrder: number[],
  look: DiceLook,
  envMap: import("three").Texture | null,
): import("three").MeshStandardMaterial[] {
  return Array.from({ length: shape.physicalFaceCount }, (_, faceIndex) => {
    const map = faceTexture(THREE, spec, shape, geom, labelOrder, faceIndex, look, null);
    return new THREE.MeshStandardMaterial({ map, ...materialParams(look.material), ...(envMap ? { envMap } : {}) });
  });
}

/** The colours the result is lit in: the highlight fill that stands out from the die's body, and the number
 * colour that reads best on it, whatever number colour the die itself uses.
 * @param look The die's look.
 * @returns The highlight fill and the number colour on it.
 * @example
 * ```ts
 * litColors({ color: "#2d6ee8", labelColor: "#ffffff", material: "plastic" }); // { fill: "#ffd23f", number: "#000000" }
 * ```
 */
function litColors(look: DiceLook): { /** The highlight fill. */ fill: string; /** The number colour on the fill. */ number: string } {
  const fill = highlightColorFor(look.color);
  return { fill, number: readableNumberColor(fill) };
}

/** The material of a lit face: it shows its texture exactly as drawn. The texture is the only light (emissive, at full
 * strength), and the surface takes nothing from the scene's lights or the reflection map and is opaque, so the
 * highlight and the number keep their contrast on every material, at every tilt and place on the stage.
 * @param THREE The lazily-imported `three` module.
 * @param map The lit face's texture.
 * @returns The material.
 * @example
 * ```ts
 * // private; invoked when a throw's dice are built
 * declare const THREE: typeof import("three");
 * declare const map: import("three").CanvasTexture;
 * litMaterial(THREE, map);
 * ```
 */
function litMaterial(THREE: typeof import("three"), map: import("three").CanvasTexture): import("three").MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ map, color: "#000000", emissive: "#ffffff", emissiveMap: map, emissiveIntensity: 1, metalness: 0, roughness: 1 });
}

/** The materials that light the face holding a die's result. A die other than a d4 gets one: its rolled face, filled
 * in the highlight colour, with the number in the colour that
 * reads best on that fill, shown by {@link litMaterial}. A d4 is read at its corners, so it gets one per face that meets the rolled corner, each
 * with the rolled number on a highlight disc, in the same material, on the die's own body colour.
 * @param THREE The lazily-imported `three` module.
 * @param spec The die's throw request.
 * @param shape The die's resolved shape.
 * @param geom The shape's geometry.
 * @param labelOrder Which label each face (for a d4, each corner) shows, from `remapFaces`.
 * @param reading The face the die rests on for a d4 (the rolled corner is the vertex of the same index), else
 * the face that points up.
 * @param look The die's look.
 * @returns The lit replacements, each with the face it replaces.
 * @example
 * ```ts
 * // private; invoked when a throw's dice are built
 * declare const THREE: typeof import("three");
 * declare const throwSpec: DieThrowSpec;
 * declare const shape: ReturnType<typeof shapeFor>;
 * declare const geom: ShapeGeometry;
 * litFaces(THREE, throwSpec, shape, geom, [0, 1, 2, 3], 0, { color: "#fff", labelColor: "#000", material: "plastic" });
 * ```
 */
function litFaces(
  THREE: typeof import("three"),
  spec: DieThrowSpec,
  shape: ReturnType<typeof shapeFor>,
  geom: ShapeGeometry,
  labelOrder: number[],
  reading: number,
  look: DiceLook,
): LitFace[] {
  // The face is opaque whatever the material, so a lit glass face is not see-through.
  const opaque: DiceLook["material"] = look.material === "glass" ? "plastic" : look.material;
  if (shape.shape === "d4") {
    return geom.faces.flatMap((face, faceIndex) => {
      if (!face.indices.includes(reading)) return [];
      const map = faceTexture(THREE, spec, shape, geom, labelOrder, faceIndex, { ...look, material: opaque }, reading);
      return [{ face: faceIndex, material: litMaterial(THREE, map) }];
    });
  }
  const colors = litColors(look);
  const litLook: DiceLook = { color: colors.fill, labelColor: colors.number, material: opaque };
  const map = faceTexture(THREE, spec, shape, geom, labelOrder, reading, litLook, null);
  return [{ face: reading, material: litMaterial(THREE, map) }];
}

/** The width of a text as the canvas draws it, as a multiple of the font size.
 * @param ctx The 2D drawing context.
 * @param label The text.
 * @returns The text's width in em.
 * @example
 * ```ts
 * declare const ctx: CanvasRenderingContext2D;
 * measureEm(ctx, "20"); // about 1.1
 * ```
 */
function measureEm(ctx: CanvasRenderingContext2D, label: string): number {
  ctx.font = `${REFERENCE_FONT_PX}px sans-serif`;
  return ctx.measureText(label).width / REFERENCE_FONT_PX;
}

/** The font size, in pixels, a text is measured at; large enough that the width has no rounding error. */
const REFERENCE_FONT_PX = 100;

/** Draws a label where {@link fitLabel} placed it, turned toward the way it faces, with its underline
 * just under the text and as wide as the text.
 * @param ctx The 2D drawing context.
 * @param label The text.
 * @param fit Where, how large and how turned the label is drawn.
 * @param box The label's extent, as it was fitted.
 * @param underline Whether to draw an underline.
 * @example
 * ```ts
 * declare const ctx: CanvasRenderingContext2D;
 * drawLabel(ctx, "6", { x: 128, y: 128, fontPx: 100, angle: 0 }, { textWidthEm: 0.56, widthEm: 0.68, topEm: -0.74, bottomEm: 0.15 }, true);
 * ```
 */
function drawLabel(ctx: CanvasRenderingContext2D, label: string, fit: LabelFit, box: LabelBox, underline: boolean): void {
  const font = Math.floor(fit.fontPx);
  ctx.save();
  ctx.translate(fit.x, fit.y);
  ctx.rotate(fit.angle);
  // The box centre sits at the fit's point; the text's baseline is below the box's middle.
  ctx.translate(0, (-(box.topEm + box.bottomEm) / 2) * font);
  ctx.font = `${font}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(label, 0, 0);
  if (underline) {
    const bar = underlineBar(box.textWidthEm);
    ctx.fillRect(bar.left * font, bar.top * font, bar.width * font, Math.max(2, bar.thickness * font));
  }
  ctx.restore();
}

/** Fills a label canvas with the die's body colour; a glass die's fill carries {@link GLASS_OPACITY} as
 * texture alpha (the glyph stays opaque).
 * @param look The die's look.
 * @returns The canvas and its 2D context (`null` where the environment has none).
 * @example
 * ```ts
 * paintedCanvas({ color: "#2d6ee8", labelColor: "#ffffff", material: "plastic" });
 * ```
 */
function paintedCanvas(look: DiceLook): PaintedCanvas {
  const canvas = document.createElement("canvas");
  canvas.width = LABEL_TEXTURE_SIZE;
  canvas.height = LABEL_TEXTURE_SIZE;
  // Guard on a null 2D context: this repo's own jsdom test convention stubs
  // `HTMLCanvasElement.prototype.getContext` to always return `null`, so every DiceEngine unit test
  // constructs a blank-but-valid texture here; real label pixels are checked in the browser.
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.globalAlpha = look.material === "glass" ? GLASS_OPACITY : 1;
    ctx.fillStyle = look.color;
    ctx.fillRect(0, 0, LABEL_TEXTURE_SIZE, LABEL_TEXTURE_SIZE);
    ctx.globalAlpha = 1;
    ctx.fillStyle = look.labelColor;
  }
  return { canvas, ctx };
}

/**
 * Draws one face's label onto a 2D canvas and returns it as a `CanvasTexture` — face labels
 * are drawn at runtime onto a canvas texture per die (numbers or `Face` labels/symbols), so
 * custom face sets need no art. The label is sized and placed so the whole of it, underline included,
 * lies inside the face. An empty `label` (an unused-face-padded slot, `shapes.ts`) draws just the
 * body color with no glyph — a blank face.
 * @param THREE The lazily-imported `three` module (the caller already holds it).
 * @param label The text to draw (a number, a comma-joined symbol list, or `""` for blank).
 * @param look The die's look: `color` fills the body, `labelColor` draws the glyph, and a glass
 * `material` fills the body at {@link GLASS_OPACITY} while the glyph stays opaque.
 * @param underline Whether to underline the label (see `needsUnderline`).
 * @param polygon The face's corners on its texture.
 * @returns A texture ready to assign to a `MeshStandardMaterial.map`.
 * @example
 * ```ts
 * declare const THREE: typeof import("three");
 * buildLabelTexture(THREE, "7", { color: "#2d6ee8", labelColor: "#ffffff", material: "plastic" }, false, [[28, 28], [228, 28], [228, 228], [28, 228]]);
 * ```
 */
function buildLabelTexture(
  THREE: typeof import("three"),
  label: string,
  look: DiceLook,
  underline: boolean,
  polygon: ReadonlyArray<TexPoint>,
): import("three").CanvasTexture {
  const { canvas, ctx } = paintedCanvas(look);
  if (ctx && label !== "") {
    const box = labelBox(label, measureEm(ctx, label), underline);
    drawLabel(ctx, label, faceLabelFit(polygon, box), box, underline);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

/** How much larger than the number's own box the highlight disc behind a d4's rolled number is drawn. */
const ROLLED_DISC_MARGIN = 1.15;

/** One corner label of a d4 face. */
interface CornerLabel {
  /** The text at the corner. */
  label: string;
  /** Whether the text is underlined. */
  underline: boolean;
}

/** Draws a d4 face: each of its three corners carries a number, standing upright toward that corner, so
 * the number at the corner that points up reads the same on all three faces seen from above. Each
 * number lies whole inside the face, on its own corner's side.
 * @param THREE The lazily-imported `three` module.
 * @param corners The face's three corner labels, in the order of `polygon`.
 * @param polygon The face's three corners on its texture.
 * @param look The die's look.
 * @param rolled The corner whose number stands out (an index into `corners`) and the colours it is drawn in: a
 * filled disc behind the number, and the number in the colour that reads on it. `null` draws every corner alike.
 * @returns A texture ready to assign to a `MeshStandardMaterial.map`.
 * @example
 * ```ts
 * declare const THREE: typeof import("three");
 * buildCornerTexture(
 *   THREE,
 *   [{ label: "1", underline: false }, { label: "2", underline: false }, { label: "3", underline: false }],
 *   [[128, 14], [20, 200], [236, 200]],
 *   { color: "#fff", labelColor: "#000", material: "plastic" },
 *   null,
 * );
 * ```
 */
function buildCornerTexture(
  THREE: typeof import("three"),
  corners: CornerLabel[],
  polygon: ReadonlyArray<TexPoint>,
  look: DiceLook,
  rolled: { /** Index of the rolled corner. */ corner: number; /** Its colours. */ colors: { /** Disc fill. */ fill: string; /** Number colour. */ number: string } } | null,
): import("three").CanvasTexture {
  const { canvas, ctx } = paintedCanvas(look);
  if (ctx) {
    const boxes = corners.map((corner) => labelBox(corner.label, corner.label === "" ? 0 : measureEm(ctx, corner.label), corner.underline));
    const fits = fitCornerLabels(polygon, boxes);
    corners.forEach((corner, i) => {
      if (corner.label === "") return;
      if (rolled?.corner === i) {
        const font = Math.floor(fits[i].fontPx);
        const radius = (Math.hypot(boxes[i].widthEm, boxes[i].bottomEm - boxes[i].topEm) / 2) * font * ROLLED_DISC_MARGIN;
        ctx.fillStyle = rolled.colors.fill;
        ctx.beginPath();
        ctx.arc(fits[i].x, fits[i].y, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = rolled.colors.number;
        drawLabel(ctx, corner.label, fits[i], boxes[i], corner.underline);
        ctx.fillStyle = look.labelColor;
        return;
      }
      drawLabel(ctx, corner.label, fits[i], boxes[i], corner.underline);
    });
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}
