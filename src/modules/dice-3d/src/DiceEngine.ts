import { remapFaces } from "./remapFaces";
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

/** Fixed physics substep, decoupled from render framerate: the world steps at a fixed
 * 60 Hz substep regardless of the render frame rate. */
const FIXED_DT = 1 / 60;
/** A body's linear+angular speed must stay below this for `SETTLE_HOLD_MS` to count as
 * settled. */
const SETTLE_EPSILON = 0.02;
/** How long a body must stay under `SETTLE_EPSILON` before it is considered settled. */
const SETTLE_HOLD_MS = 300;
/** Hard cap: settle (damped to rest) regardless of velocity past this many ms. */
const SETTLE_TIMEOUT_MS = 4000;
/** Upper bound on the device pixel ratio the dice canvas renders at; a ratio past 2 costs
 * fill rate for detail a die this small cannot show. */
const MAX_PIXEL_RATIO = 2;
/** The tallest a single die should look on screen, in CSS pixels; `cameraDistanceScale`
 * pulls the camera back on an overlay tall enough to push a die past it. */
const MAX_DIE_SCREEN_PX = 200;
/** The share of the overlay height one die spans at the base camera distance; with
 * {@link MAX_DIE_SCREEN_PX} it sets the overlay height at which the camera starts moving back. */
const DIE_HEIGHT_FRACTION = 0.5;
/** Roughness of a metal die; with metalness 1 it gives a brushed-metal highlight. */
const METAL_ROUGHNESS = 0.2;
/** Roughness of a glass die; low, so the key light leaves a sharp highlight. */
const GLASS_ROUGHNESS = 0.1;
/** Opacity of a glass die's body fill. The label glyph is drawn opaque, so the numbers keep their
 * full contrast against whatever shows through the body; a die-wide opacity would fade the glyph
 * with the body and lose that contrast. */
const GLASS_OPACITY = 0.3;
/** Strength of the reflected environment on a metal die. */
const METAL_ENV_INTENSITY = 1.2;
/** Strength of the reflected environment on a glass die; the reflections are what separate glass
 * from a tinted plastic. */
const GLASS_ENV_INTENSITY = 0.6;
/** Blur radius, in radians, of the environment map's reflection prefilter (see
 * `PMREMGenerator.fromScene`); 0.04 is the value three's own environment examples use. */
const ENV_BLUR_SIGMA = 0.04;
/** The camera position at the base distance, before {@link cameraDistanceScale}. */
const BASE_CAMERA_POSITION: readonly [number, number, number] = [0, 12, 6];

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
 * {@link MAX_DIE_SCREEN_PX} on a tall overlay; 1 while the overlay is short enough.
 * @param heightPx The overlay height in CSS pixels.
 * @returns A multiplier of at least 1 for the base camera position.
 * @example
 * ```ts
 * cameraDistanceScale(1080); // 2.7
 * ```
 */
export function cameraDistanceScale(heightPx: number): number {
  return Math.max(1, (heightPx * DIE_HEIGHT_FRACTION) / MAX_DIE_SCREEN_PX);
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

/** One live tumble: the physics body, its throw spec, its resolved shape/geometry, and
 * its visual mesh. */
interface LiveDie {
  /** The rapier rigid body. */
  body: import("@dimforge/rapier3d-compat").RigidBody;
  /** The throw request this die was spawned from. */
  spec: DieThrowSpec;
  /** The look the die was spawned with; a later {@link DiceEngine.setAppearance} never changes it. */
  look: DiceLook;
  /** The resolved physical shape (face counts, sameLabel flag). */
  shape: ReturnType<typeof shapeFor>;
  /** The shape's convex geometry (vertex cloud + oriented faces). */
  geom: ShapeGeometry;
  /** The visual mesh (one material per physical face). */
  mesh: import("three").Mesh;
  /** Set by {@link DiceEngine.clearDice}: the body is freed and the mesh released, so the
   * pending settle loop must not touch either. */
  cleared: boolean;
}

/** Construction options for {@link DiceEngine} (a named interface rather than an inline
 * object-literal type so every property can be documented). */
export interface DiceEngineOpts {
  /** Whether the WebGL context multisamples. */
  antialias: boolean;
  /** The renderer pixel ratio (see `dicePixelRatio`); 1 when omitted. */
  pixelRatio?: number;
  /** Resolved die-body color (device override or theme accent). */
  color: string;
  /** Resolved label glyph color (device override or theme primary text). */
  labelColor: string;
  /** Surface material preset; `"plastic"` when omitted. */
  material?: DiceMaterial;
}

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
  /** The top-down-with-tilt camera the dice read from. */
  #camera: import("three").PerspectiveCamera | null = null;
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
  /** The reflection environment that metal and glass dice sample; built on the first throw of such
   * a die, so a plastic-only device never pays for it. */
  #envMap: import("three").Texture | null = null;
  /** The one in-flight or finished construction of {@link #envMap}. */
  #envPromise: Promise<import("three").Texture> | null = null;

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
    const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
    camera.position.set(...BASE_CAMERA_POSITION);
    camera.lookAt(0, 0, 0);
    this.#camera = camera;
    this.#world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.#buildTray(RAPIER, this.#world);
    this.#loop();
  }

  /** Four invisible walls plus a ground plane, sized to the visible tray rect: the
   * visible stage rect projected onto a ground plane with four invisible walls.
   * @param RAPIER The lazily-imported rapier module (the caller already holds it).
   * @param world The physics world to build the tray into.
   * @example
   * ```ts
   * // private; invoked from `init` once the physics world exists
   * declare const RAPIER: typeof import("@dimforge/rapier3d-compat");
   * this.#buildTray(RAPIER, new RAPIER.World({ x: 0, y: -9.81, z: 0 }));
   * ```
   */
  #buildTray(RAPIER: typeof import("@dimforge/rapier3d-compat"), world: import("@dimforge/rapier3d-compat").World): void {
    const groundBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    world.createCollider(RAPIER.ColliderDesc.cuboid(20, 0.1, 20), groundBody);
    const wallAt = (x: number, z: number, hx: number, hz: number): void => {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(x, 1, z));
      world.createCollider(RAPIER.ColliderDesc.cuboid(hx, 1, hz), body);
    };
    wallAt(20, 0, 0.5, 20);
    wallAt(-20, 0, 0.5, 20);
    wallAt(0, 20, 20, 0.5);
    wallAt(0, -20, 20, 0.5);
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
    const distance = cameraDistanceScale(height);
    this.#camera.position.set(
      BASE_CAMERA_POSITION[0] * distance,
      BASE_CAMERA_POSITION[1] * distance,
      BASE_CAMERA_POSITION[2] * distance,
    );
    this.#camera.lookAt(0, 0, 0);
    this.#camera.aspect = width / Math.max(1, height);
    this.#camera.updateProjectionMatrix();
  }

  /**
   * Spawns and throws one roll's dice, seeded from `rollId` so every client throws the SAME
   * throw for the same roll. Resolves once every die has settled and its label texture
   * swapped to show `targetIndex` — no motion after the last frame moves.
   * @param dice The dice to throw.
   * @param rollId The roll's stable id (RNG seed source).
   * @returns Resolves with the settled remap result per die, in `dice` order.
   * @example
   * ```ts
   * declare const engine: DiceEngine;
   * await engine.throwDice(
   *   [{ kind: { Numeric: { min: 1, max: 6 } }, labels: ["1", "2", "3", "4", "5", "6"], targetIndex: 3 }],
   *   "roll-1",
   * );
   * ```
   */
  async throwDice(dice: DieThrowSpec[], rollId: string): Promise<SettledDie[]> {
    if (!this.#three || !this.#rapier || !this.#world || !this.#scene) await this.init();
    const THREE = this.#three!;
    const RAPIER = this.#rapier!;
    const world = this.#world!;
    const scene = this.#scene!;
    const next = mulberry32(seedFromRollId(rollId));
    const look = this.#look;
    const envMap = look.material === "plastic" ? null : await this.#environment();

    const bodies: LiveDie[] = [];
    dice.forEach((spec, i) => {
      const shape = shapeFor(realFaceCountOf(spec.kind));
      const geom = shapeGeometry(shape.shape);
      const angle = (i / Math.max(1, dice.length)) * Math.PI * 2;
      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(Math.cos(angle) * 15, 3, Math.sin(angle) * 15)
          .setLinvel((next() - 0.5) * 6, 2, (next() - 0.5) * 6)
          .setAngvel({ x: (next() - 0.5) * 10, y: (next() - 0.5) * 10, z: (next() - 0.5) * 10 }),
      );
      world.createCollider(RAPIER.ColliderDesc.convexHull(geom.vertices) ?? RAPIER.ColliderDesc.ball(0.6), body);
      // One MeshStandardMaterial PER PHYSICAL FACE, each mapping a runtime-drawn canvas
      // texture: face labels are drawn at runtime onto a canvas texture per die, so
      // custom face sets need no art. `spec.labels[faceIndex]` is blank ("")
      // for a face beyond the die's own real label count (unused-face padding, `shapes.ts`).
      const geometry = meshGeometry(THREE, geom);
      const materials = Array.from({ length: shape.physicalFaceCount }, (_, faceIndex) =>
        new THREE.MeshStandardMaterial({
          map: buildLabelTexture(THREE, spec.labels[faceIndex] ?? "", look),
          ...materialParams(look.material),
          ...(envMap ? { envMap } : {}),
        }),
      );
      const mesh = new THREE.Mesh(geometry, materials);
      scene.add(mesh);
      bodies.push({ body, spec, look, shape, geom, mesh, cleared: false });
    });
    this.#live.push(...bodies);

    return this.#stepUntilSettled(THREE, world, bodies);
  }

  /** Fixed-substep physics loop + settle detection; resolves the moment every body has
   * either gone quiet for `SETTLE_HOLD_MS` or hit `SETTLE_TIMEOUT_MS`. Swaps each settled
   * die's per-face label textures to `remapFaces`'s result BEFORE resolving — only the
   * texture is swapped after settling, no motion after the last frame moves.
   * @param THREE The lazily-imported `three` module (the caller already holds it).
   * @param world The physics world to step.
   * @param bodies The live dice to settle.
   * @returns Resolves with the settled remap result per die, in `bodies` order.
   * @example
   * ```ts
   * // private; invoked from `throwDice` after every die is spawned
   * declare const THREE: typeof import("three");
   * declare const world: import("@dimforge/rapier3d-compat").World;
   * this.#stepUntilSettled(THREE, world, []);
   * ```
   */
  #stepUntilSettled(
    THREE: typeof import("three"),
    world: import("@dimforge/rapier3d-compat").World,
    bodies: LiveDie[],
  ): Promise<SettledDie[]> {
    return new Promise((resolve) => {
      const quietSince = new Map<number, number>();
      const start = performance.now();
      const tick = (): void => {
        // clearDice freed these bodies mid-tumble; there is nothing left to settle.
        if (bodies.some((b) => b.cleared)) {
          resolve([]);
          return;
        }
        world.step();
        const now = performance.now();
        const elapsed = now - start;
        let allSettled = true;
        bodies.forEach((b, i) => {
          const v = b.body.linvel();
          const w = b.body.angvel();
          const speed = Math.hypot(v.x, v.y, v.z) + Math.hypot(w.x, w.y, w.z);
          if (speed < SETTLE_EPSILON) {
            if (!quietSince.has(i)) quietSince.set(i, now);
          } else {
            quietSince.delete(i);
          }
          const settled = (quietSince.has(i) && now - quietSince.get(i)! >= SETTLE_HOLD_MS) || elapsed >= SETTLE_TIMEOUT_MS;
          if (!settled) allSettled = false;
        });
        if (allSettled) {
          resolve(bodies.map((b, i) => {
            b.body.setEnabled(false); // freeze — no motion after the last frame moves
            const upIndex = upFaceIndex(b.body, b.geom);
            const labelOrder = remapFaces(upIndex, b.shape.physicalFaceCount, b.spec.targetIndex);
            // Swap each physical face's material to the label its remapped index now shows —
            // the ONLY visual change settle makes; the mesh's transform is frozen above.
            const materials = Array.isArray(b.mesh.material) ? b.mesh.material : [b.mesh.material];
            labelOrder.forEach((labelIndex, faceIndex) => {
              const mat = materials[faceIndex] as import("three").MeshStandardMaterial | undefined;
              if (!mat) return;
              mat.map?.dispose();
              mat.map = buildLabelTexture(THREE, b.spec.labels[labelIndex] ?? "", b.look);
              mat.needsUpdate = true;
            });
            return { index: i, shape: b.shape.shape, labelOrder };
          }));
          return;
        }
        setTimeout(tick, FIXED_DT * 1000);
      };
      tick();
    });
  }

  /** Removes every die from the scene and the physics world, releases their geometry,
   * materials and label textures, and renders once so the canvas shows no dice. A throw
   * still tumbling resolves with no settled dice. Safe to call with nothing in the scene.
   * @example
   * ```ts
   * declare const engine: DiceEngine;
   * engine.clearDice();
   * ```
   */
  clearDice(): void {
    const live = this.#live;
    this.#live = [];
    for (const die of live) {
      die.cleared = true;
      this.#scene?.remove(die.mesh);
      this.#world?.removeRigidBody(die.body);
      die.mesh.geometry.dispose();
      const materials = Array.isArray(die.mesh.material) ? die.mesh.material : [die.mesh.material];
      for (const material of materials) {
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
   * @returns Resolves with the prefiltered environment texture.
   * @example
   * ```ts
   * // private; invoked from `throwDice` before a metal or glass die is spawned
   * const envMap = await this.#environment();
   * ```
   */
  #environment(): Promise<import("three").Texture> {
    this.#envPromise ??= (async () => {
      const [THREE, { RoomEnvironment }] = await Promise.all([
        import("three"),
        import("three/examples/jsm/environments/RoomEnvironment.js"),
      ]);
      const generator = new THREE.PMREMGenerator(this.#renderer!);
      const room = new RoomEnvironment();
      const texture = generator.fromScene(room, ENV_BLUR_SIGMA).texture;
      room.dispose();
      generator.dispose();
      this.#envMap = texture;
      return texture;
    })();
    return this.#envPromise;
  }

  /** Renders the scene on every animation frame until disposed.
   * @example
   * ```ts
   * // private; invoked from `init` and self-reschedules on every animation frame
   * this.#loop();
   * ```
   */
  #loop(): void {
    const render = (): void => {
      if (this.#disposed) return;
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
    // Mark every die cleared so a tumble still ticking resolves instead of stepping the
    // freed world.
    for (const die of this.#live) die.cleared = true;
    this.#live = [];
    this.#envMap?.dispose();
    this.#envMap = null;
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
 * materialParams("metal"); // { metalness: 1, roughness: 0.2, envMapIntensity: 1.2 }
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
  const vertexAt = (index: number): [number, number, number] => [
    geom.vertices[index * 3],
    geom.vertices[index * 3 + 1],
    geom.vertices[index * 3 + 2],
  ];
  geom.faces.forEach((face, faceIndex) => {
    const start = positions.length / 3;
    const pts = face.indices.map(vertexAt);
    const centroid = pts.reduce<[number, number, number]>(
      (acc, p) => [acc[0] + p[0] / pts.length, acc[1] + p[1] / pts.length, acc[2] + p[2] / pts.length],
      [0, 0, 0],
    );
    // Planar UV projection: an orthonormal in-plane basis, each vertex projected and
    // scaled so the face polygon lands inside the middle of its label texture (the
    // glyph `buildLabelTexture` draws is centered, so it reads centered on the face).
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
    const maxR = Math.max(...coords.map(([u, v]) => Math.hypot(u, v))) || 1;
    // Fan triangulation of the (convex, boundary-ordered) face polygon.
    for (let k = 1; k < pts.length - 1; k++) {
      for (const idx of [0, k, k + 1]) {
        positions.push(pts[idx][0], pts[idx][1], pts[idx][2]);
        uvs.push(0.5 + (0.45 * coords[idx][0]) / maxR, 0.5 + (0.45 * coords[idx][1]) / maxR);
      }
    }
    geometry.addGroup(start, positions.length / 3 - start, faceIndex);
  });
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.computeVertexNormals();
  return geometry;
}

/** Side length (px) of one runtime-drawn label texture: 256 x 256 RGBA is 256 KiB per face
 * before mipmaps, so a d20 holds about 5 MiB of textures; the size keeps glyph edges sharp
 * when a die fills a few hundred screen pixels. */
const LABEL_TEXTURE_SIZE = 256;

/**
 * Draws one face's label onto a 2D canvas and returns it as a `CanvasTexture` — face labels
 * are drawn at runtime onto a canvas texture per die (numbers or `Face` labels/symbols), so
 * custom face sets need no art. An empty `label` (an unused-face-padded slot,
 * `shapes.ts`) draws just the body color with no glyph — a blank face.
 * @param THREE The lazily-imported `three` module (the caller already holds it).
 * @param label The text to draw (a number, a comma-joined symbol list, or `""` for blank).
 * @param look The die's look: `color` fills the body, `labelColor` draws the glyph, and a glass
 * `material` fills the body at {@link GLASS_OPACITY} while the glyph stays opaque.
 * @returns A texture ready to assign to a `MeshStandardMaterial.map`.
 * @example
 * ```ts
 * declare const THREE: typeof import("three");
 * buildLabelTexture(THREE, "7", { color: "#2d6ee8", labelColor: "#ffffff", material: "plastic" });
 * ```
 */
function buildLabelTexture(
  THREE: typeof import("three"),
  label: string,
  look: DiceLook,
): import("three").CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = LABEL_TEXTURE_SIZE;
  canvas.height = LABEL_TEXTURE_SIZE;
  // Guard on a null 2D context: this repo's own jsdom test convention stubs
  // `HTMLCanvasElement.prototype.getContext` to always return `null` (see
  // `src/modules/stage/vitest.setup.ts`, copied into this package's own setup),
  // so every DiceEngine unit test constructs a blank-but-valid texture here — real label
  // pixel content is Playwright-covered, never unit-tested.
  const ctx = canvas.getContext("2d");
  if (ctx) {
    // The body fill carries the glass opacity as texture alpha (the material itself is opaque to
    // the glyph); a canvas fill with globalAlpha below 1 writes that alpha into the texture.
    ctx.globalAlpha = look.material === "glass" ? GLASS_OPACITY : 1;
    ctx.fillStyle = look.color;
    ctx.fillRect(0, 0, LABEL_TEXTURE_SIZE, LABEL_TEXTURE_SIZE);
    ctx.globalAlpha = 1;
    if (label !== "") {
      ctx.fillStyle = look.labelColor;
      ctx.font = `${Math.floor(LABEL_TEXTURE_SIZE * 0.4)}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, LABEL_TEXTURE_SIZE / 2, LABEL_TEXTURE_SIZE / 2);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

/** Reads which physical face is currently pointing most toward world +Y (this engine's up
 * axis — three's Y-up convention, rather than +Z) from a settled body's rotation:
 * transforms every face's local outward normal (`ShapeGeometry.faces[].normal`) by the
 * body's rotation quaternion and returns the index of the maximum dot product against
 * +Y — the max-dot-of-face-normals-with-the-up-axis test.
 * @param body The settled rigid body.
 * @param geom The shape's geometry, whose face-normal table to read.
 * @returns The physical face index most nearly pointing up.
 * @example
 * ```ts
 * declare const body: import("@dimforge/rapier3d-compat").RigidBody;
 * declare const geom: ShapeGeometry;
 * upFaceIndex(body, geom);
 * ```
 */
function upFaceIndex(body: import("@dimforge/rapier3d-compat").RigidBody, geom: ShapeGeometry): number {
  const q = body.rotation();
  const qv: [number, number, number] = [q.x, q.y, q.z];
  const cross = (a: [number, number, number], b: [number, number, number]): [number, number, number] => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  // Standard quaternion-vector rotation: v' = v + 2 * cross(q.xyz, cross(q.xyz, v) + q.w * v).
  const rotateY = (v: [number, number, number]): number => {
    const inner = cross(qv, v);
    const t: [number, number, number] = [inner[0] + q.w * v[0], inner[1] + q.w * v[1], inner[2] + q.w * v[2]];
    const outer = cross(qv, t);
    return v[1] + 2 * outer[1];
  };
  let bestIndex = 0;
  let bestDot = -Infinity;
  geom.faces.forEach((face, i) => {
    const y = rotateY(face.normal);
    if (y > bestDot) {
      bestDot = y;
      bestIndex = i;
    }
  });
  return bestIndex;
}
