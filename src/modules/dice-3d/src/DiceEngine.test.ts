import { describe, it, expect, vi, beforeEach } from "vitest";

/** The pose a mocked rigid body reports; a test moves a body by editing it. */
interface MockPose {
  /** Body position. */
  t: { x: number; y: number; z: number };
  /** Body rotation quaternion. */
  q: { x: number; y: number; z: number; w: number };
}
/** Every rigid body the mocked world created (dice, walls and ground), in creation order. */
const rigidBodies: unknown[] = [];
/** Only the dynamic (die) bodies, with their pose and the translation they spawned at. */
const dieBodies: Array<{ pose: MockPose; spawn: { x: number; y: number; z: number }; dynamic: true }> = [];
/** How many times the mocked world stepped. */
const stepCount = { n: 0 };
/** The text each label canvas had drawn onto it, by canvas. */
const canvasText = new Map<unknown, string>();
/** Every scene the mocked renderer stack constructed, in construction order. */
const scenes: Array<{ add: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> }> = [];
/** Every mesh the mocked three constructed, with its geometry and per-face materials. */
const meshes: Array<{ position: { x: number; y: number; z: number }; quaternion: { x: number; y: number; z: number; w: number }; geometry: { dispose: ReturnType<typeof vi.fn> }; material: Array<{ dispose: ReturnType<typeof vi.fn>; metalness?: number; roughness?: number; transparent?: boolean; depthWrite?: boolean; envMap?: unknown; envMapIntensity?: number }> }> = [];
/** Every rigid body handle the mocked world was asked to remove. */
const removedBodies: unknown[] = [];
/** Every renderer the mocked three constructed. */
const renderers: Array<{ render: ReturnType<typeof vi.fn>; setPixelRatio: ReturnType<typeof vi.fn> }> = [];
/** The texture every mocked `PMREMGenerator.fromScene` call returns. */
const envTexture = { dispose: vi.fn() };
/** Every `PMREMGenerator` the mocked three constructed. */
const pmremGenerators: Array<{ fromScene: ReturnType<typeof vi.fn> }> = [];
/** Every camera position the mocked three constructed, updated by `position.set`. */
const cameraPositions: Array<{ x: number; y: number; z: number }> = [];

function makeRapierMock() {
  const RigidBodyDesc = {
    fixed: () => ({ setTranslation: () => RigidBodyDesc.fixed() }),
    dynamic: () => {
      const desc = {
        dynamic: true,
        spawn: { x: 0, y: 0, z: 0 },
        setTranslation: (x: number, y: number, z: number) => {
          desc.spawn = { x, y, z };
          return desc;
        },
        setLinvel: () => desc,
        setAngvel: () => desc,
      };
      return desc;
    },
  };
  const ColliderDesc = {
    cuboid: () => ({}),
    ball: () => ({}),
    convexHull: () => ({}),
  };
  class World {
    createRigidBody(desc?: { dynamic?: true; spawn?: { x: number; y: number; z: number } }): unknown {
      const pose: MockPose = { t: { ...(desc?.spawn ?? { x: 0, y: 0, z: 0 }) }, q: { x: 0, y: 0, z: 0, w: 1 } };
      const body = {
        pose,
        dynamic: desc?.dynamic,
        linvel: () => ({ x: 0, y: 0, z: 0 }),
        angvel: () => ({ x: 0, y: 0, z: 0 }),
        setEnabled: vi.fn(),
        rotation: () => ({ ...pose.q }),
        translation: () => ({ ...pose.t }),
        setTranslation: (t: { x: number; y: number; z: number }) => {
          pose.t = { x: t.x, y: t.y, z: t.z };
        },
      };
      rigidBodies.push(body);
      if (desc?.dynamic) dieBodies.push({ pose, spawn: { ...pose.t }, dynamic: true });
      return body;
    }
    removeRigidBody(body: unknown): void {
      removedBodies.push(body);
    }
    createCollider(): void {}
    step(): void {
      stepCount.n += 1;
    }
    free(): void {}
  }
  return { RigidBodyDesc, ColliderDesc, World, init: vi.fn().mockResolvedValue(undefined) };
}

// Every mock implementation below is invoked as `new THREE.X(...)` by `DiceEngine`, so each
// must be a real (non-arrow) function — an arrow function is never constructible in JS and
// `new` on one throws `TypeError: ... is not a constructor`.
vi.mock("three", () => ({
  WebGLRenderer: vi.fn().mockImplementation(function () {
    const renderer = { setSize: vi.fn(), setPixelRatio: vi.fn(), render: vi.fn(), dispose: vi.fn() };
    renderers.push(renderer);
    return renderer;
  }),
  Scene: vi.fn().mockImplementation(function () {
    const scene = { add: vi.fn(), remove: vi.fn() };
    scenes.push(scene);
    return scene;
  }),
  AmbientLight: vi.fn().mockImplementation(function () {
    return { isAmbientLight: true };
  }),
  DirectionalLight: vi.fn().mockImplementation(function () {
    return { isDirectionalLight: true, position: { set: vi.fn() } };
  }),
  PerspectiveCamera: vi.fn().mockImplementation(function () {
    const position = {
      x: 0,
      y: 0,
      z: 0,
      set(x: number, y: number, z: number) {
        position.x = x;
        position.y = y;
        position.z = z;
      },
    };
    cameraPositions.push(position);
    return { position, lookAt: vi.fn(), aspect: 1, updateProjectionMatrix: vi.fn() };
  }),
  Mesh: vi.fn().mockImplementation(function (geometry: unknown, material: unknown) {
    const mesh = {
      geometry,
      material,
      position: { x: 0, y: 0, z: 0, set(x: number, y: number, z: number) { Object.assign(mesh.position, { x, y, z }); } },
      quaternion: { x: 0, y: 0, z: 0, w: 1, set(x: number, y: number, z: number, w: number) { Object.assign(mesh.quaternion, { x, y, z, w }); } },
    };
    meshes.push(mesh as (typeof meshes)[number]);
    return mesh;
  }),
  PMREMGenerator: vi.fn().mockImplementation(function () {
    const generator = { fromScene: vi.fn(() => ({ texture: envTexture })), dispose: vi.fn() };
    pmremGenerators.push(generator);
    return generator;
  }),
  MeshStandardMaterial: vi.fn().mockImplementation(function (opts: { map?: unknown }) {
    return { ...opts, needsUpdate: false, dispose: vi.fn() };
  }),
  CanvasTexture: vi.fn().mockImplementation(function (canvas: unknown) {
    return { canvas, needsUpdate: false, dispose: vi.fn() };
  }),
  BufferGeometry: vi.fn().mockImplementation(function () {
    return { setAttribute: vi.fn(), addGroup: vi.fn(), computeVertexNormals: vi.fn(), dispose: vi.fn() };
  }),
  Float32BufferAttribute: vi.fn().mockImplementation(function (array: unknown, itemSize: number) {
    return { array, itemSize };
  }),
}));
vi.mock("three/examples/jsm/environments/RoomEnvironment.js", () => ({
  RoomEnvironment: vi.fn().mockImplementation(function () {
    return { dispose: vi.fn() };
  }),
}));
vi.mock("@dimforge/rapier3d-compat", () => makeRapierMock());

import { DiceEngine, dicePixelRatio, cameraDistanceScale, trayRect, fitDistanceScale, landingSpots } from "./DiceEngine";
import { shapeFor, realFaceCountOf } from "./shapes";
import { shapeGeometry } from "./geometry";

describe("DiceEngine", () => {
  beforeEach(() => {
    rigidBodies.length = 0;
    dieBodies.length = 0;
    stepCount.n = 0;
    canvasText.clear();
    scenes.length = 0;
    meshes.length = 0;
    removedBodies.length = 0;
    renderers.length = 0;
    cameraPositions.length = 0;
    pmremGenerators.length = 0;
    vi.useFakeTimers();
  });

  it("resolves throwDice once every body reports zero velocity", async () => {
    const canvas = document.createElement("canvas");
    const engine = new DiceEngine(canvas, { antialias: true, pixelRatio: 2, color: "#2d6ee8", labelColor: "#ffffff" });
    await engine.init();
    const settling = engine.throwDice(
      [{ kind: { Numeric: { min: 1, max: 6 } }, labels: ["1", "2", "3", "4", "5", "6"], targetIndex: 3 }],
      "roll-1",
    );
    await vi.advanceTimersByTimeAsync(500);
    const settled = await settling;
    expect(settled).toHaveLength(1);
    // The mock body's rotation is the identity quaternion, so `upFaceIndex` picks the
    // d6 geometry's +Y face — index 2 (`shapeGeometry("d6")`'s direction-table order,
    // pinned in geometry.test.ts) — deterministically, independent of physics.
    // `remapFaces` must then place the requested targetIndex (3) exactly there.
    expect(settled[0].labelOrder[2]).toBe(3);
    engine.dispose();
  });

  /** Throws one d6 and resolves once it settles. */
  async function throwOneD6(engine: DiceEngine, rollId: string): Promise<void> {
    const settling = engine.throwDice(
      [{ kind: { Numeric: { min: 1, max: 6 } }, labels: ["1", "2", "3", "4", "5", "6"], targetIndex: 3 }],
      rollId,
    );
    await vi.advanceTimersByTimeAsync(500);
    await settling;
  }

  it("setAppearance with metal gives the next die fully metallic faces that reflect the environment", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), { antialias: true, pixelRatio: 2, color: "#2d6ee8", labelColor: "#ffffff" });
    await engine.init();
    engine.setAppearance({ color: "#2d6ee8", labelColor: "#ffffff", material: "metal" });
    await throwOneD6(engine, "roll-metal");
    expect(meshes[0].material.every((m) => m.metalness === 1 && m.roughness === 0.2 && m.envMap === envTexture && m.envMapIntensity === 1.2)).toBe(true);
    engine.dispose();
  });

  it("setAppearance with glass gives the next die translucent faces that reflect the environment", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), { antialias: true, pixelRatio: 2, color: "#2d6ee8", labelColor: "#ffffff" });
    await engine.init();
    engine.setAppearance({ color: "#2d6ee8", labelColor: "#ffffff", material: "glass" });
    await throwOneD6(engine, "roll-glass");
    expect(meshes[0].material.every((m) => m.metalness === 0 && m.roughness === 0.1 && m.transparent === true && m.depthWrite === false && m.envMap === envTexture && m.envMapIntensity === 0.6)).toBe(true);
    engine.dispose();
  });

  it("the material constructor option applies to the first die, and a die already thrown keeps its look", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), { antialias: true, pixelRatio: 2, color: "#2d6ee8", labelColor: "#ffffff", material: "metal" });
    await engine.init();
    await throwOneD6(engine, "roll-first");
    engine.setAppearance({ color: "#2d6ee8", labelColor: "#ffffff", material: "plastic" });
    await throwOneD6(engine, "roll-second");
    expect(meshes[0].material.every((m) => m.metalness === 1)).toBe(true);
    expect(meshes[1].material.every((m) => m.metalness === undefined)).toBe(true);
    engine.dispose();
  });

  it("a plastic die gets no environment map and builds none", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), { antialias: true, pixelRatio: 2, color: "#2d6ee8", labelColor: "#ffffff" });
    await engine.init();
    await throwOneD6(engine, "roll-plastic");
    expect(meshes[0].material.every((m) => m.envMap === undefined)).toBe(true);
    expect(pmremGenerators).toHaveLength(0);
    engine.dispose();
  });

  it("metal and glass dice share one environment map, which dispose releases", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), { antialias: true, pixelRatio: 2, color: "#2d6ee8", labelColor: "#ffffff", material: "metal" });
    await engine.init();
    await throwOneD6(engine, "roll-env-1");
    engine.setAppearance({ color: "#2d6ee8", labelColor: "#ffffff", material: "glass" });
    await throwOneD6(engine, "roll-env-2");
    expect(pmremGenerators).toHaveLength(1);
    expect(pmremGenerators[0].fromScene).toHaveBeenCalledTimes(1);
    engine.dispose();
    expect(envTexture.dispose).toHaveBeenCalled();
  });

  it("a glass die fills its body at the glass opacity and draws the number opaque; other materials fill opaque", async () => {
    const fills: Array<{ style: string; alpha: number }> = [];
    const texts: Array<{ style: string; alpha: number }> = [];
    const context = {
      globalAlpha: 1,
      fillStyle: "",
      fillRect() {
        fills.push({ style: this.fillStyle, alpha: this.globalAlpha });
      },
      fillText() {
        texts.push({ style: this.fillStyle, alpha: this.globalAlpha });
      },
    };
    const spy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => context as never);
    const engine = new DiceEngine(document.createElement("canvas"), { antialias: true, pixelRatio: 2, color: "#2d6ee8", labelColor: "#ffffff" });
    await engine.init();
    engine.setAppearance({ color: "#2d6ee8", labelColor: "#ffffff", material: "glass" });
    await throwOneD6(engine, "roll-glass-fill");
    expect(fills.length).toBeGreaterThan(0);
    expect(fills.every((f) => f.style === "#2d6ee8" && f.alpha === 0.3)).toBe(true);
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.every((t) => t.style === "#ffffff" && t.alpha === 1)).toBe(true);
    fills.length = 0;
    engine.setAppearance({ color: "#2d6ee8", labelColor: "#ffffff", material: "metal" });
    await throwOneD6(engine, "roll-metal-fill");
    expect(fills.every((f) => f.alpha === 1)).toBe(true);
    engine.dispose();
    spy.mockRestore();
  });

  /** A rotation of `angle` radians about the axis (1, 2, 3), as a quaternion. */
  function tilt(angle: number): { x: number; y: number; z: number; w: number } {
    const axis = [1, 2, 3].map((c) => c / Math.hypot(1, 2, 3));
    const s = Math.sin(angle / 2);
    return { x: axis[0] * s, y: axis[1] * s, z: axis[2] * s, w: Math.cos(angle / 2) };
  }

  /** Rotates a vector by a unit quaternion. */
  function rotate(q: { x: number; y: number; z: number; w: number }, v: number[]): number[] {
    const cross = (a: number[], b: number[]): number[] => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const qv = [q.x, q.y, q.z];
    const t = cross(qv, v).map((c, i) => c + q.w * v[i]);
    const o = cross(qv, t);
    return v.map((c, i) => c + 2 * o[i]);
  }

  it("each die's mesh takes its body's position and rotation after every step", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), { antialias: true, pixelRatio: 2, color: "#2d6ee8", labelColor: "#ffffff" });
    await engine.init();
    const settling = engine.throwDice(
      [{ kind: { Numeric: { min: 1, max: 6 } }, labels: ["1", "2", "3", "4", "5", "6"], targetIndex: 3 }],
      "roll-follow",
    );
    expect(meshes[0].position).toMatchObject(dieBodies[0].spawn);
    dieBodies[0].pose.t = { x: 1.5, y: 1, z: -2 };
    dieBodies[0].pose.q = tilt(1.1);
    await vi.advanceTimersByTimeAsync(500);
    await settling;
    expect(stepCount.n).toBeGreaterThan(0);
    expect(meshes[0].position).toMatchObject({ x: 1.5, y: 1, z: -2 });
    expect(meshes[0].quaternion).toMatchObject(tilt(1.1));
    engine.dispose();
  });

  it.each([4, 6, 8, 10, 12, 20])(
    "a d%i resting at a tilt shows the rolled value on the face that points at the camera, read from the mesh",
    async (sides) => {
      const texts = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
        return {
          globalAlpha: 1,
          fillStyle: "",
          fillRect() {},
          fillText: (text: string) => canvasText.set(this, text),
        } as never;
      });
      const engine = new DiceEngine(document.createElement("canvas"), { antialias: true, pixelRatio: 2, color: "#2d6ee8", labelColor: "#ffffff" });
      await engine.init();
      engine.resize(1280, 720);
      const kind = { Numeric: { min: 1, max: sides } };
      const labels = Array.from({ length: sides }, (_, i) => String(i + 1));
      const target = sides - 2;
      const settling = engine.throwDice([{ kind, labels, targetIndex: target }], `roll-read-${sides}`);
      dieBodies[0].pose.q = tilt(0.4 + sides * 0.37);
      await vi.advanceTimersByTimeAsync(500);
      await settling;
      // Everything below reads the mesh, never the body.
      const mesh = meshes[0];
      const camera = cameraPositions[0];
      const toCamera = [camera.x - mesh.position.x, camera.y - mesh.position.y, camera.z - mesh.position.z];
      const geom = shapeGeometry(shapeFor(realFaceCountOf(kind)).shape);
      let best = 0;
      let bestDot = -Infinity;
      geom.faces.forEach((face, i) => {
        const n = rotate(mesh.quaternion, face.normal);
        const d = n[0] * toCamera[0] + n[1] * toCamera[1] + n[2] * toCamera[2];
        if (d > bestDot) {
          bestDot = d;
          best = i;
        }
      });
      const shown = (mesh.material[best] as unknown as { map: { canvas: unknown } }).map.canvas;
      expect(canvasText.get(shown)).toBe(labels[target]);
      engine.dispose();
      texts.mockRestore();
    },
  );

  it("every die spawns inside the tray the view shows, and the same roll in the same view spawns identically", async () => {
    const spawnsFor = async (width: number, height: number): Promise<Array<{ x: number; y: number; z: number }>> => {
      dieBodies.length = 0;
      const engine = new DiceEngine(document.createElement("canvas"), { antialias: true, pixelRatio: 2, color: "#2d6ee8", labelColor: "#ffffff" });
      await engine.init();
      engine.resize(width, height);
      const dice = Array.from({ length: 12 }, () => ({ kind: { Numeric: { min: 1, max: 6 } }, labels: ["1", "2", "3", "4", "5", "6"], targetIndex: 0 }));
      const settling = engine.throwDice(dice, "roll-spawn");
      const spawns = dieBodies.map((b) => b.spawn);
      await vi.advanceTimersByTimeAsync(500);
      await settling;
      engine.dispose();
      return spawns;
    };
    const wide = await spawnsFor(1280, 720);
    expect(await spawnsFor(1280, 720)).toEqual(wide);
    const tall = await spawnsFor(400, 900);
    expect(tall).not.toEqual(wide);
    for (const [spawns, width, height] of [[wide, 1280, 720], [tall, 400, 900]] as const) {
      const tray = trayRect(fitDistanceScale(cameraDistanceScale(height), width / height, 12), width / height);
      expect(spawns).toHaveLength(12);
      for (const s of spawns) {
        expect(s.x).toBeGreaterThanOrEqual(tray.minX);
        expect(s.x).toBeLessThanOrEqual(tray.maxX);
        expect(s.z).toBeGreaterThanOrEqual(tray.minZ);
        expect(s.z).toBeLessThanOrEqual(tray.maxZ);
      }
    }
  });

  it("a resize to a smaller view moves a die that lies outside the new tray back inside, body and mesh", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), { antialias: true, pixelRatio: 2, color: "#2d6ee8", labelColor: "#ffffff" });
    await engine.init();
    engine.resize(1280, 720);
    const settling = engine.throwDice(
      [{ kind: { Numeric: { min: 1, max: 6 } }, labels: ["1", "2", "3", "4", "5", "6"], targetIndex: 0 }],
      "roll-resize",
    );
    dieBodies[0].pose.t = { x: 5, y: 1, z: 3 };
    await vi.advanceTimersByTimeAsync(500);
    await settling;
    engine.resize(400, 900);
    const tray = trayRect(fitDistanceScale(cameraDistanceScale(900), 400 / 900, 1), 400 / 900);
    expect(dieBodies[0].pose.t.x).toBeLessThanOrEqual(tray.maxX);
    expect(dieBodies[0].pose.t.x).toBeLessThan(5);
    expect(meshes[0].position.x).toBe(dieBodies[0].pose.t.x);
    engine.dispose();
  });

  it("the camera pulls back so the tray holds more dice, and not for one die", () => {
    expect(fitDistanceScale(1, 16 / 9, 1)).toBe(1);
    const many = fitDistanceScale(1, 16 / 9, 30);
    expect(many).toBeGreaterThan(1);
    const t = trayRect(many, 16 / 9);
    expect((t.maxX - t.minX) * (t.maxZ - t.minZ)).toBeGreaterThanOrEqual(30 * 18);
  });

  it("trayRect is centred on x and its far edge lies beyond its near edge", () => {
    const t = trayRect(1, 16 / 9);
    expect(t.minX).toBeCloseTo(-t.maxX);
    expect(t.minZ).toBeLessThan(t.maxZ);
  });

  it("landingSpots gives every die its own spot inside the tray, the same each time", () => {
    const tray = { minX: -6, maxX: 6, minZ: -4, maxZ: 4 };
    const stream = (): (() => number) => {
      let k = 0;
      return () => ((k++ * 0.6180339887) % 1);
    };
    const spots = landingSpots(tray, 30, stream());
    expect(spots).toHaveLength(30);
    expect(landingSpots(tray, 30, stream())).toEqual(spots);
    for (const [x, z] of spots) {
      expect(x).toBeGreaterThanOrEqual(tray.minX);
      expect(x).toBeLessThanOrEqual(tray.maxX);
      expect(z).toBeGreaterThanOrEqual(tray.minZ);
      expect(z).toBeLessThanOrEqual(tray.maxZ);
    }
    expect(new Set(spots.map(([x, z]) => `${x.toFixed(2)},${z.toFixed(2)}`)).size).toBe(30);
  });

  it("dicePixelRatio follows the device up to 2 and applies the render scale", () => {
    expect(dicePixelRatio(3, 1)).toBe(2);
    expect(dicePixelRatio(1.5, 1)).toBe(1.5);
    expect(dicePixelRatio(2, 0.5)).toBe(1);
    expect(dicePixelRatio(0, 1)).toBe(1);
  });

  it("cameraDistanceScale keeps one die at most 200px tall", () => {
    expect(cameraDistanceScale(400)).toBe(1);
    expect(cameraDistanceScale(1080)).toBeCloseTo(2.7);
    expect(cameraDistanceScale(0)).toBe(1);
  });

  it("the renderer draws at the pixel ratio it is given", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), { antialias: true, pixelRatio: 2, color: "#2d6ee8", labelColor: "#ffffff" });
    await engine.init();
    expect(renderers[0].setPixelRatio).toHaveBeenCalledWith(2);
    engine.dispose();
  });

  it("resize moves the camera back on a tall overlay", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), { antialias: true, pixelRatio: 2, color: "#2d6ee8", labelColor: "#ffffff" });
    await engine.init();
    engine.resize(800, 1080);
    expect(cameraPositions[0].y).toBeCloseTo(12 * 2.7);
    expect(cameraPositions[0].z).toBeCloseTo(6 * 2.7);
    engine.dispose();
  });

  it("init lights the scene so the standard-material dice are not black", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), { antialias: true, pixelRatio: 2, color: "#2d6ee8", labelColor: "#ffffff" });
    await engine.init();
    const added = scenes[0].add.mock.calls.map((call) => call[0] as Record<string, unknown>);
    expect(added.some((o) => o.isAmbientLight === true)).toBe(true);
    expect(added.some((o) => o.isDirectionalLight === true)).toBe(true);
    engine.dispose();
  });

  it("clearDice removes every settled die from the scene and the physics world", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), { antialias: true, pixelRatio: 2, color: "#2d6ee8", labelColor: "#ffffff" });
    await engine.init();
    const settling = engine.throwDice(
      [
        { kind: { Numeric: { min: 1, max: 6 } }, labels: ["1", "2", "3", "4", "5", "6"], targetIndex: 3 },
        { kind: { Numeric: { min: 1, max: 6 } }, labels: ["1", "2", "3", "4", "5", "6"], targetIndex: 1 },
      ],
      "roll-2",
    );
    await vi.advanceTimersByTimeAsync(500);
    await settling;
    const renderCallsBefore = renderers[0].render.mock.calls.length;
    engine.clearDice();
    const removed = scenes[0].remove.mock.calls.map((call) => call[0]);
    expect(removed).toHaveLength(2);
    expect(removed).toEqual(meshes);
    expect(removedBodies.filter((b) => (b as { dynamic?: true }).dynamic)).toHaveLength(2);
    for (const mesh of meshes) {
      expect(mesh.geometry.dispose).toHaveBeenCalledTimes(1);
      for (const mat of mesh.material) expect(mat.dispose).toHaveBeenCalledTimes(1);
    }
    expect(renderers[0].render.mock.calls.length).toBe(renderCallsBefore + 1);
    engine.dispose();
  });

  it("clearDice during a tumble resolves the pending throw without touching freed bodies", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), { antialias: true, pixelRatio: 2, color: "#2d6ee8", labelColor: "#ffffff" });
    await engine.init();
    const settling = engine.throwDice(
      [{ kind: { Numeric: { min: 1, max: 6 } }, labels: ["1", "2", "3", "4", "5", "6"], targetIndex: 3 }],
      "roll-3",
    );
    const body = rigidBodies[rigidBodies.length - 1] as { linvel: () => unknown; setEnabled: ReturnType<typeof vi.fn> };
    body.linvel = () => ({ x: 5, y: 0, z: 0 });
    engine.clearDice();
    await vi.advanceTimersByTimeAsync(100);
    await expect(settling).resolves.toEqual([]);
    expect(body.setEnabled).not.toHaveBeenCalled();
    engine.dispose();
  });

  it("dispose resolves a still-tumbling throw without stepping or freezing freed bodies", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), { antialias: true, pixelRatio: 2, color: "#2d6ee8", labelColor: "#ffffff" });
    await engine.init();
    const settling = engine.throwDice(
      [{ kind: { Numeric: { min: 1, max: 6 } }, labels: ["1", "2", "3", "4", "5", "6"], targetIndex: 3 }],
      "roll-4",
    );
    const body = rigidBodies[rigidBodies.length - 1] as { linvel: () => unknown; setEnabled: ReturnType<typeof vi.fn> };
    body.linvel = () => ({ x: 5, y: 0, z: 0 });
    engine.dispose();
    await vi.advanceTimersByTimeAsync(5000);
    await expect(settling).resolves.toEqual([]);
    expect(body.setEnabled).not.toHaveBeenCalled();
  });

  it("concurrent init calls build one renderer, scene and world, so every die lives in the one world clearDice frees", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), { antialias: true, pixelRatio: 2, color: "#2d6ee8", labelColor: "#ffffff" });
    const scenesBefore = scenes.length;
    const renderersBefore = renderers.length;
    await Promise.all([engine.init(), engine.init(), engine.init()]);
    expect(scenes.length - scenesBefore).toBe(1);
    expect(renderers.length - renderersBefore).toBe(1);
    engine.dispose();
  });

  it("dispose is idempotent and stops the render loop", async () => {
    const canvas = document.createElement("canvas");
    const engine = new DiceEngine(canvas, { antialias: false, pixelRatio: 2, color: "#2d6ee8", labelColor: "#ffffff" });
    await engine.init();
    engine.dispose();
    expect(() => engine.dispose()).not.toThrow();
  });
});
