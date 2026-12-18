import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/** The text each label canvas had drawn onto it, in drawing order, by canvas. */
const canvasText = new Map<unknown, string[]>();
/** How many rectangles each label canvas had filled: the body colour, plus one per underline. */
const canvasRects = new Map<unknown, number>();
/** The colour each label canvas drew its text in, in drawing order, by canvas. */
const canvasInk = new Map<unknown, string[]>();
/** The fill colour and alpha of each label canvas's body rectangle (its first filled rectangle). */
const canvasBody = new Map<unknown, { style: string; alpha: number }>();
/** The fill colour of each disc drawn on a label canvas, by canvas. */
const canvasDiscs = new Map<unknown, string[]>();
/** Every scene the mocked renderer stack constructed, in construction order. */
const scenes: Array<{ add: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> }> = [];
/** One mocked material: its texture map and the parameters the engine gave it. */
interface MockMaterial {
  /** The label texture, which holds its canvas. */
  map: { canvas: unknown };
  /** Releases the material. */
  dispose: ReturnType<typeof vi.fn>;
  /** Metalness parameter. */
  metalness?: number;
  /** Roughness parameter. */
  roughness?: number;
  /** Transparency parameter. */
  transparent?: boolean;
  /** Depth-write parameter. */
  depthWrite?: boolean;
  /** Reflection map parameter. */
  envMap?: unknown;
  /** Reflection strength parameter. */
  envMapIntensity?: number;
  /** Glow map parameter; only the lit face of a die has one. */
  emissiveMap?: unknown;
  /** Body colour parameter; a lit face is black so only its glow shows. */
  color?: unknown;
  /** Glow colour parameter. */
  emissive?: unknown;
  /** Glow strength parameter. */
  emissiveIntensity?: number;
}
/** One mocked mesh the engine constructed. */
interface MockMesh {
  /** Mesh position. */
  position: { x: number; y: number; z: number };
  /** Mesh rotation. */
  quaternion: { x: number; y: number; z: number; w: number };
  /** The mesh geometry. */
  geometry: { dispose: ReturnType<typeof vi.fn> };
  /** One material per face. */
  material: MockMaterial[];
}
/** Every mesh the mocked three constructed. */
const meshes: MockMesh[] = [];
/** Every renderer the mocked three constructed. */
const renderers: Array<{ render: ReturnType<typeof vi.fn>; setPixelRatio: ReturnType<typeof vi.fn> }> = [];
/** The texture every mocked `PMREMGenerator.fromScene` call returns. */
const envTexture = {};
/** Every render target the mocked `PMREMGenerator.fromScene` returned. */
const envTargets: Array<{ texture: object; dispose: ReturnType<typeof vi.fn> }> = [];
/** Every `PMREMGenerator` the mocked three constructed. */
const pmremGenerators: Array<{ fromScene: ReturnType<typeof vi.fn> }> = [];
/** Every camera the mocked three constructed. */
const cameras: Array<{ position: { x: number; y: number; z: number }; far: number; up: { set: ReturnType<typeof vi.fn> } }> = [];

// Every mock implementation below is invoked as `new THREE.X(...)` by `DiceEngine`, so each
// must be a real (non-arrow) function: `new` on an arrow function throws.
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
  PerspectiveCamera: vi.fn().mockImplementation(function (_fov: number, _aspect: number, _near: number, far: number) {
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
    const camera = { position, far, up: { set: vi.fn() }, lookAt: vi.fn(), aspect: 1, updateProjectionMatrix: vi.fn() };
    cameras.push(camera);
    return camera;
  }),
  Mesh: vi.fn().mockImplementation(function (geometry: unknown, material: unknown) {
    const mesh = {
      geometry,
      material,
      position: { x: 0, y: 0, z: 0, set(x: number, y: number, z: number) { Object.assign(mesh.position, { x, y, z }); } },
      quaternion: { x: 0, y: 0, z: 0, w: 1, set(x: number, y: number, z: number, w: number) { Object.assign(mesh.quaternion, { x, y, z, w }); } },
    };
    meshes.push(mesh as MockMesh);
    return mesh;
  }),
  PMREMGenerator: vi.fn().mockImplementation(function () {
    const generator = {
      fromScene: vi.fn(() => {
        const target = { texture: envTexture, dispose: vi.fn() };
        envTargets.push(target);
        return target;
      }),
      dispose: vi.fn(),
    };
    pmremGenerators.push(generator);
    return generator;
  }),
  MeshStandardMaterial: vi.fn().mockImplementation(function (opts: object) {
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

import {
  DiceEngine,
  CAMERA_FOV,
  BASE_CAMERA_HEIGHT,
  AREA_PER_DIE,
  type DieThrowSpec,
  dicePixelRatio,
  cameraDistanceScale,
  trayRect,
  fitDistanceScale,
  landingSpots,
} from "./DiceEngine";
import { shapeFor, realFaceCountOf } from "./shapes";
import { highestFace, lowestFace } from "./restPose";
import { highlightColorFor, readableNumberColor } from "./dieColors";
import { shapeGeometry } from "./geometry";

/** The look every test engine starts with. */
const LOOK = { antialias: true, pixelRatio: 2, color: "#2d6ee8", labelColor: "#ffffff" };

/** The distance from a d6's centre to a face. */
const D6_INNER = (() => {
  const g = shapeGeometry("d6");
  const v = g.faces[0].indices[0];
  return g.faces[0].normal[0] * g.vertices[v * 3] + g.faces[0].normal[1] * g.vertices[v * 3 + 1] + g.faces[0].normal[2] * g.vertices[v * 3 + 2];
})();

/** One numeric die with faces 1..sides, rolling the label at `targetIndex`.
 * @param sides The die's faces.
 * @param targetIndex The index into the labels that is rolled.
 * @returns The throw request.
 */
function spec(sides: number, targetIndex: number): DieThrowSpec {
  return {
    kind: { Numeric: { min: 1, max: sides } },
    labels: Array.from({ length: sides }, (_, i) => String(i + 1)),
    targetIndex,
  };
}

/** Rotates a vector by a unit quaternion.
 * @param q The rotation.
 * @param v The vector.
 * @returns The rotated vector.
 */
function rotate(q: { x: number; y: number; z: number; w: number }, v: number[]): number[] {
  const cross = (a: number[], b: number[]): number[] => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const qv = [q.x, q.y, q.z];
  const t = cross(qv, v).map((c, i) => c + q.w * v[i]);
  const o = cross(qv, t);
  return v.map((c, i) => c + 2 * o[i]);
}

/** The largest normalised screen coordinate (1 is the edge of the view) any corner of a die reaches, seen from a
 * camera straight above the table.
 * @param sides The die's face count.
 * @param mesh The die's mesh, at its pose.
 * @param cameraY The camera's height.
 * @param aspect The view's width over its height.
 * @returns The largest absolute normalised x or y over the die's corners.
 */
function screenReach(sides: number, mesh: MockMesh, cameraY: number, aspect: number): number {
  const geom = shapeGeometry(shapeFor(realFaceCountOf({ Numeric: { min: 1, max: sides } })).shape);
  const half = Math.tan((CAMERA_FOV * Math.PI) / 360);
  let reach = 0;
  for (let i = 0; i < geom.vertices.length; i += 3) {
    const v = rotate(mesh.quaternion, [geom.vertices[i], geom.vertices[i + 1], geom.vertices[i + 2]]);
    const depth = cameraY - (mesh.position.y + v[1]);
    reach = Math.max(reach, Math.abs(mesh.position.x + v[0]) / (depth * half * aspect), Math.abs(mesh.position.z + v[2]) / (depth * half));
  }
  return reach;
}

/** Installs a clock the test steps by hand and an animation-frame hook it fires by hand.
 * @returns `advance(ms)`, which moves the clock and fires one frame.
 */
function manualClock(): { advance: (ms: number) => Promise<void> } {
  let clock = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  let frame: (() => void) | null = null;
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
    frame = cb;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  return {
    advance: async (ms: number): Promise<void> => {
      clock += ms;
      frame?.();
      await new Promise((r) => setTimeout(r, 0));
    },
  };
}

/** Installs a canvas context that records the text and rectangles drawn on each canvas. */
function recordCanvases(): ReturnType<typeof vi.spyOn> {
  return vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return recordingContext(this);
  } as never);
}

/** A 2D context stand-in that records what is drawn on one canvas.
 * @param canvas The canvas the context belongs to.
 * @returns The recording context.
 */
function recordingContext(canvas: HTMLCanvasElement): never {
  {
    const context = {
      globalAlpha: 1,
      fillStyle: "",
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      beginPath() {},
      fill() {},
      arc() {
        canvasDiscs.set(canvas, [...(canvasDiscs.get(canvas) ?? []), context.fillStyle]);
      },
      measureText: () => ({ width: 40 }),
      fillRect() {
        if (!canvasBody.has(canvas)) canvasBody.set(canvas, { style: context.fillStyle, alpha: context.globalAlpha });
        canvasRects.set(canvas, (canvasRects.get(canvas) ?? 0) + 1);
      },
      fillText(text: string) {
        canvasText.set(canvas, [...(canvasText.get(canvas) ?? []), text]);
        canvasInk.set(canvas, [...(canvasInk.get(canvas) ?? []), context.fillStyle]);
      },
    };
    return context as never;
  }
}

/** The text drawn on each face of a mesh, in face order.
 * @param mesh The die mesh.
 * @returns One list of drawn strings per face.
 */
function faceTexts(mesh: MockMesh): string[][] {
  return mesh.material.map((m) => canvasText.get(m.map.canvas) ?? []);
}

/** Throws one d6 already at rest.
 * @param engine The engine.
 * @param rollId The roll id.
 */
async function throwOneD6(engine: DiceEngine, rollId: string): Promise<void> {
  await engine.throwDice([spec(6, 3)], rollId, { animate: false });
}

describe("DiceEngine", () => {
  beforeEach(() => {
    canvasText.clear();
    canvasRects.clear();
    canvasInk.clear();
    canvasBody.clear();
    canvasDiscs.clear();
    scenes.length = 0;
    meshes.length = 0;
    renderers.length = 0;
    cameras.length = 0;
    pmremGenerators.length = 0;
    envTargets.length = 0;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("setAppearance with metal gives the next die fully metallic faces that reflect the environment", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    await engine.init();
    engine.setAppearance({ color: "#2d6ee8", labelColor: "#ffffff", material: "metal" });
    await throwOneD6(engine, "roll-metal");
    expect(meshes[0].material.filter((m) => !m.emissiveMap).every((m) => m.metalness === 1 && m.roughness === 0.4 && m.envMap === envTexture && m.envMapIntensity === 0.6)).toBe(true);
    engine.dispose();
  });

  it("setAppearance with glass gives the next die translucent faces that reflect the environment", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    await engine.init();
    engine.setAppearance({ color: "#2d6ee8", labelColor: "#ffffff", material: "glass" });
    await throwOneD6(engine, "roll-glass");
    expect(meshes[0].material.filter((m) => !m.emissiveMap).every((m) => m.metalness === 0 && m.roughness === 0.1 && m.transparent === true && m.depthWrite === false && m.envMap === envTexture && m.envMapIntensity === 0.6)).toBe(true);
    engine.dispose();
  });

  it("the material constructor option applies to the first die, and a die already thrown keeps its look", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), { ...LOOK, material: "metal" });
    await engine.init();
    await throwOneD6(engine, "roll-first");
    engine.setAppearance({ color: "#2d6ee8", labelColor: "#ffffff", material: "plastic" });
    await throwOneD6(engine, "roll-second");
    expect(meshes[0].material.filter((m) => !m.emissiveMap).every((m) => m.metalness === 1)).toBe(true);
    expect(meshes[1].material.filter((m) => !m.emissiveMap).every((m) => m.metalness === undefined)).toBe(true);
    engine.dispose();
  });

  it("a plastic die gets no environment map and builds none", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    await engine.init();
    await throwOneD6(engine, "roll-plastic");
    expect(meshes[0].material.every((m) => m.envMap === undefined)).toBe(true);
    expect(pmremGenerators).toHaveLength(0);
    engine.dispose();
  });

  it("metal and glass dice share one environment map, and dispose frees its render target", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), { ...LOOK, material: "metal" });
    await engine.init();
    await throwOneD6(engine, "roll-env-1");
    engine.setAppearance({ color: "#2d6ee8", labelColor: "#ffffff", material: "glass" });
    await throwOneD6(engine, "roll-env-2");
    expect(pmremGenerators).toHaveLength(1);
    expect(envTargets).toHaveLength(1);
    expect(envTargets[0].dispose).not.toHaveBeenCalled();
    engine.dispose();
    expect(envTargets[0].dispose).toHaveBeenCalledTimes(1);
  });

  it.each(["dispose", "clearDice"] as const)(
    "%s during the first metal throw leaves no dice and no unhandled error, and frees the reflection data",
    async (how) => {
      const engine = new DiceEngine(document.createElement("canvas"), { ...LOOK, material: "metal" });
      await engine.init();
      const throwing = engine.throwDice([spec(6, 3)], "roll-early", { animate: false });
      engine[how]();
      await expect(throwing).resolves.toEqual([]);
      // A little later, so a build that finishes after the dismissal has run.
      await new Promise((r) => setTimeout(r, 50));
      expect(meshes).toHaveLength(0);
      expect(scenes[0].add.mock.calls.filter((call) => (call[0] as { geometry?: unknown }).geometry)).toHaveLength(0);
      if (how === "dispose") {
        expect(envTargets.every((t) => t.dispose.mock.calls.length === 1)).toBe(true);
      }
      engine.dispose();
      expect(envTargets.every((t) => t.dispose.mock.calls.length === 1)).toBe(true);
    },
  );

  it("a glass die fills its body at the glass opacity and draws the number opaque; other materials fill opaque", async () => {
    const fills: Array<{ style: string; alpha: number }> = [];
    const texts: Array<{ style: string; alpha: number }> = [];
    const context = {
      globalAlpha: 1,
      fillStyle: "",
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      measureText: () => ({ width: 40 }),
      fillRect() {
        fills.push({ style: this.fillStyle, alpha: this.globalAlpha });
      },
      fillText() {
        texts.push({ style: this.fillStyle, alpha: this.globalAlpha });
      },
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => context as never);
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    await engine.init();
    engine.setAppearance({ color: "#2d6ee8", labelColor: "#ffffff", material: "glass" });
    await throwOneD6(engine, "roll-glass-fill");
    expect(fills.length).toBeGreaterThan(0);
    expect(fills.filter((f) => f.style === "#2d6ee8").length).toBe(6);
    expect(fills.filter((f) => f.style === "#2d6ee8").every((f) => f.alpha === 0.3)).toBe(true);
    expect(texts.filter((t) => t.style === "#ffffff").length).toBe(6);
    expect(texts.every((t) => t.alpha === 1)).toBe(true);
    fills.length = 0;
    engine.setAppearance({ color: "#2d6ee8", labelColor: "#ffffff", material: "metal" });
    await throwOneD6(engine, "roll-metal-fill");
    expect(fills.every((f) => f.alpha === 1)).toBe(true);
    engine.dispose();
  });

  it.each([4, 6, 8, 10, 12, 20])(
    "30 d%i come to rest flat and apart, each showing its rolled value on top, in a wide and a narrow view",
    async (sides) => {
      recordCanvases();
      const geom = shapeGeometry(shapeFor(realFaceCountOf({ Numeric: { min: 1, max: sides } })).shape);
      let inner = Infinity;
      let outer = 0;
      for (const f of geom.faces) {
        const v = f.indices[0];
        inner = Math.min(inner, f.normal[0] * geom.vertices[v * 3] + f.normal[1] * geom.vertices[v * 3 + 1] + f.normal[2] * geom.vertices[v * 3 + 2]);
      }
      for (let i = 0; i < geom.vertices.length; i += 3) outer = Math.max(outer, Math.hypot(geom.vertices[i], geom.vertices[i + 1], geom.vertices[i + 2]));
      for (const [width, height] of [[1280, 720], [400, 800]]) {
        meshes.length = 0;
        canvasText.clear();
        const engine = new DiceEngine(document.createElement("canvas"), LOOK);
        await engine.init();
        engine.resize(width, height);
        const dice = Array.from({ length: 30 }, (_, i) => spec(sides, (i * 7) % sides));
        await engine.throwDice(dice, "roll-top-" + sides + "-" + width, { animate: false });
        expect(meshes).toHaveLength(30);
        meshes.forEach((mesh, i) => {
          const expected = String(((i * 7) % sides) + 1);
          // Flat: the face pointing down lies on the table, so the face pointing up is its mirror-opposite
          // only for even shapes; the check below is that some face normal is straight up or the corner is.
          const normals = geom.faces.map((f) => rotate(mesh.quaternion, f.normal));
          const lowest = normals.reduce((best, n, k) => (n[1] < normals[best][1] ? k : best), 0);
          expect(normals[lowest][1]).toBeLessThan(-Math.cos((3 * Math.PI) / 180));
          expect(mesh.position.y).toBeLessThan(outer * 1.1);
          if (sides === 4) {
            // A d4 is read at the corner opposite the face it rests on: the corner number on each of the
            // three faces meeting at that corner is the rolled value.
            const corner = lowest; // vertex i is opposite face i in the d4 construction
            const faces = geom.faces.map((f, k) => ({ f, k })).filter(({ f }) => f.indices.includes(corner));
            expect(faces).toHaveLength(3);
            for (const { f, k } of faces) {
              expect(faceTexts(mesh)[k][f.indices.indexOf(corner)]).toBe(expected);
            }
          } else {
            const top = normals.reduce((best, n, k) => (n[1] > normals[best][1] ? k : best), 0);
            expect(normals[top][1]).toBeGreaterThan(Math.cos((3 * Math.PI) / 180));
            expect(faceTexts(mesh)[top]).toEqual([expected]);
          }
        });
        let closest = Infinity;
        for (let i = 0; i < meshes.length; i++) {
          for (let j = i + 1; j < meshes.length; j++) {
            closest = Math.min(closest, Math.hypot(meshes[i].position.x - meshes[j].position.x, meshes[i].position.z - meshes[j].position.z));
          }
        }
        expect(closest).toBeGreaterThanOrEqual(2 * inner * 0.95);
        engine.dispose();
      }
    },
    120000,
  );

  it("a die with custom labels shows the rolled label on its top face, underlining a 6 only beside a 9", async () => {
    recordCanvases();
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    await engine.init();
    const custom = (labels: string[], targetIndex: number): DieThrowSpec => ({
      kind: { Faces: { faces: labels.map((symbols) => ({ symbols: [symbols] })) } },
      labels,
      targetIndex,
    });
    await engine.throwDice([custom(["A", "B", "C", "D", "E", "F"], 4), custom(["6", "9", "x", "y", "z", "w"], 0), custom(["6", "7", "x", "y", "z", "w"], 0)], "roll-custom", { animate: false });
    const d6 = shapeGeometry("d6");
    const top = (mesh: MockMesh): number => {
      const normals = d6.faces.map((f) => rotate(mesh.quaternion, f.normal));
      return normals.reduce((best, n, k) => (n[1] > normals[best][1] ? k : best), 0);
    };
    expect(faceTexts(meshes[0])[top(meshes[0])]).toEqual(["E"]);
    expect(canvasRects.get(meshes[1].material[top(meshes[1])].map.canvas)).toBe(2);
    expect(canvasRects.get(meshes[2].material[top(meshes[2])].map.canvas)).toBe(1);
    engine.dispose();
  }, 60000);

  it("a later roll's dice land around the dice still lying on the table", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    await engine.init();
    engine.resize(1280, 720);
    await engine.throwDice(Array.from({ length: 20 }, () => spec(6, 0)), "roll-table-1", { animate: false });
    await engine.throwDice(Array.from({ length: 20 }, () => spec(6, 1)), "roll-table-2", { animate: false });
    expect(meshes).toHaveLength(40);
    for (let i = 0; i < 40; i++) {
      expect(meshes[i].position.y).toBeLessThan(2);
      for (let j = i + 1; j < 40; j++) {
        const d = Math.hypot(meshes[i].position.x - meshes[j].position.x, meshes[i].position.z - meshes[j].position.z);
        expect(d).toBeGreaterThanOrEqual(2 * D6_INNER * 0.95);
      }
    }
    engine.dispose();
  }, 60000);

  it("a die never changes its number while it is visible", async () => {
    recordCanvases();
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    await engine.init();
    let shownTexts: string[][] | null = null;
    scenes[0].add.mockImplementation((obj: { geometry?: unknown }) => {
      if (obj.geometry) shownTexts = faceTexts(obj as MockMesh);
    });
    await engine.throwDice([spec(20, 11)], "roll-stable", { animate: false });
    expect(shownTexts).not.toBeNull();
    expect(faceTexts(meshes[0])).toEqual(shownTexts);
    engine.dispose();
  });

  it("a 6 on a d20 is underlined and a 6 on a d6 is not", async () => {
    recordCanvases();
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    await engine.init();
    await engine.throwDice([spec(20, 5)], "roll-ul-20", { animate: false });
    await engine.throwDice([spec(6, 5)], "roll-ul-6", { animate: false });
    const topFaceRects = (mesh: MockMesh): number => {
      const normals = shapeGeometry(shapeFor(realFaceCountOf({ Numeric: { min: 1, max: 20 } })).shape).faces.map((f) => rotate(mesh.quaternion, f.normal));
      const top = normals.reduce((best, n, k) => (n[1] > normals[best][1] ? k : best), 0);
      return canvasRects.get(mesh.material[top].map.canvas) ?? 0;
    };
    expect(topFaceRects(meshes[0])).toBe(2);
    const d6Normals = shapeGeometry("d6").faces.map((f) => rotate(meshes[1].quaternion, f.normal));
    const d6Top = d6Normals.reduce((best, n, k) => (n[1] > d6Normals[best][1] ? k : best), 0);
    expect(canvasRects.get(meshes[1].material[d6Top].map.canvas)).toBe(1);
    engine.dispose();
  });

  it("with animate off a throw shows the dice at rest at once and resolves without a frame", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    await engine.init();
    await engine.throwDice([spec(6, 2), spec(6, 4)], "roll-instant", { animate: false });
    expect(scenes[0].add.mock.calls.filter((call) => (call[0] as { geometry?: unknown }).geometry)).toHaveLength(2);
    engine.dispose();
  });

  it("two rolls in the air at once each move at normal speed", async () => {
    let clock = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    let frame: (() => void) | null = null;
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
      frame = cb;
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const tick = async (): Promise<void> => {
      frame?.();
      await new Promise((r) => setTimeout(r, 0));
    };
    // Alone: how long the first roll plays.
    const solo = new DiceEngine(document.createElement("canvas"), LOOK);
    await solo.init();
    let soloDone = false;
    void solo.throwDice([spec(6, 1)], "roll-pace-a").then(() => {
      soloDone = true;
    });
    await vi.waitFor(() => expect(meshes.length).toBe(1));
    let soloEnd = 0;
    while (!soloDone && soloEnd < 20000) {
      clock += 10;
      soloEnd += 10;
      await tick();
    }
    expect(soloDone).toBe(true);
    solo.dispose();
    // Together with a second roll: the first still ends at the same time.
    clock = 1000;
    meshes.length = 0;
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    await engine.init();
    let firstDone = false;
    void engine.throwDice([spec(6, 1)], "roll-pace-a").then(() => {
      firstDone = true;
    });
    void engine.throwDice([spec(6, 2)], "roll-pace-b");
    await vi.waitFor(() => expect(meshes.length).toBe(2));
    clock = 1000 + soloEnd - 200;
    await tick();
    expect(firstDone).toBe(false);
    clock = 1000 + soloEnd + 20;
    await tick();
    expect(firstDone).toBe(true);
    engine.dispose();
  }, 60000);

  it("the camera looks straight down, from a height its far limit stays beyond at every size", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    await engine.init();
    for (const [width, height, count] of [[400, 300, 1], [1280, 720, 30], [3840, 2160, 30], [800, 8000, 30]]) {
      engine.resize(width, height);
      await engine.throwDice(Array.from({ length: count }, () => spec(6, 0)), "roll-far-" + width, { animate: false });
      const camera = cameras[0];
      expect(camera.position.x).toBe(0);
      expect(camera.position.z).toBe(0);
      expect(camera.far).toBeGreaterThan(camera.position.y + 3.2);
      engine.clearDice();
    }
    expect(cameras[0].up.set).toHaveBeenCalledWith(0, 0, -1);
    engine.dispose();
  }, 60000);

  it("every die lies inside the tray the view shows, and the same roll in the same view lies the same", async () => {
    const restFor = async (width: number, height: number): Promise<Array<{ x: number; z: number }>> => {
      meshes.length = 0;
      const engine = new DiceEngine(document.createElement("canvas"), LOOK);
      await engine.init();
      engine.resize(width, height);
      await engine.throwDice(Array.from({ length: 12 }, () => spec(6, 0)), "roll-spawn", { animate: false });
      const rest = meshes.map((m) => ({ x: m.position.x, z: m.position.z }));
      engine.dispose();
      return rest;
    };
    const wide = await restFor(1280, 720);
    expect(await restFor(1280, 720)).toEqual(wide);
    const tall = await restFor(400, 900);
    expect(tall).not.toEqual(wide);
    for (const [rest, width, height] of [[wide, 1280, 720], [tall, 400, 900]] as const) {
      const tray = trayRect(fitDistanceScale(cameraDistanceScale(height), width / height, 12), width / height);
      for (const s of rest) {
        expect(s.x).toBeGreaterThanOrEqual(tray.minX - 0.5);
        expect(s.x).toBeLessThanOrEqual(tray.maxX + 0.5);
        expect(s.z).toBeGreaterThanOrEqual(tray.minZ - 0.5);
        expect(s.z).toBeLessThanOrEqual(tray.maxZ + 0.5);
      }
    }
  }, 60000);

  it("a resize to a smaller view moves a die that lies outside the new tray back inside, body and mesh", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    await engine.init();
    engine.resize(1280, 720);
    await engine.throwDice(Array.from({ length: 12 }, () => spec(6, 0)), "roll-resize", { animate: false });
    engine.resize(400, 900);
    const tray = trayRect(fitDistanceScale(cameraDistanceScale(900), 400 / 900, 12), 400 / 900);
    for (const mesh of meshes) {
      expect(mesh.position.x).toBeLessThanOrEqual(tray.maxX);
      expect(mesh.position.x).toBeGreaterThanOrEqual(tray.minX);
    }
    engine.dispose();
  }, 60000);

  it("the camera pulls back so the tray holds more dice, and not for one die", () => {
    expect(fitDistanceScale(1, 16 / 9, 1)).toBe(1);
    const many = fitDistanceScale(1, 16 / 9, 30);
    expect(many).toBeGreaterThan(1);
    const t = trayRect(many, 16 / 9);
    expect((t.maxX - t.minX) * (t.maxZ - t.minZ)).toBeGreaterThanOrEqual(30 * AREA_PER_DIE);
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

  it("landingSpots keeps clear of the dice already resting on the table while it has room", () => {
    const tray = { minX: -12, maxX: 12, minZ: -8, maxZ: 8 };
    const stream = (): (() => number) => {
      let k = 0;
      return () => ((k++ * 0.6180339887) % 1);
    };
    const occupied: Array<[number, number]> = [[0, 0], [4, 2], [-5, -3]];
    const spots = landingSpots(tray, 10, stream(), occupied);
    for (const [x, z] of spots) {
      for (const [ox, oz] of occupied) expect(Math.hypot(x - ox, z - oz)).toBeGreaterThanOrEqual(2); // cells are 3 clear of a resting die, a spot jitters within its cell
    }
  });

  it("dicePixelRatio follows the device up to 2 and applies the render scale", () => {
    expect(dicePixelRatio(3, 1)).toBe(2);
    expect(dicePixelRatio(1.5, 1)).toBe(1.5);
    expect(dicePixelRatio(2, 0.5)).toBe(1);
    expect(dicePixelRatio(0, 1)).toBe(1);
  });

  it("cameraDistanceScale keeps one die at most 100px tall", () => {
    const perPx = 1 / (BASE_CAMERA_HEIGHT * Math.tan((CAMERA_FOV * Math.PI) / 360) * 100);
    expect(cameraDistanceScale(400)).toBe(1);
    expect(cameraDistanceScale(4000)).toBeCloseTo(4000 * perPx);
    expect(cameraDistanceScale(0)).toBe(1);
  });

  it("the renderer draws at the pixel ratio it is given", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    await engine.init();
    expect(renderers[0].setPixelRatio).toHaveBeenCalledWith(2);
    engine.dispose();
  });

  it("resize puts the camera straight above the table, higher on a tall overlay", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    await engine.init();
    engine.resize(800, 4000);
    expect(cameras[0].position.x).toBe(0);
    expect(cameras[0].position.z).toBe(0);
    expect(cameras[0].position.y).toBeCloseTo(BASE_CAMERA_HEIGHT * cameraDistanceScale(4000));
    engine.dispose();
  });

  it("init lights the scene so the standard-material dice are not black", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    await engine.init();
    const added = scenes[0].add.mock.calls.map((call) => call[0] as Record<string, unknown>);
    expect(added.some((o) => o.isAmbientLight === true)).toBe(true);
    expect(added.some((o) => o.isDirectionalLight === true)).toBe(true);
    engine.dispose();
  });

  it("clearDice removes every die from the scene, releases their graphics data and resolves a throw still playing", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    await engine.init();
    await engine.throwDice([spec(6, 3), spec(6, 1)], "roll-2", { animate: false });
    const renderCallsBefore = renderers[0].render.mock.calls.length;
    engine.clearDice();
    const removed = scenes[0].remove.mock.calls.map((call) => call[0]);
    expect(removed).toHaveLength(2);
    expect(removed).toEqual(meshes);
    for (const mesh of meshes) {
      expect(mesh.geometry.dispose).toHaveBeenCalledTimes(1);
      for (const mat of mesh.material) expect(mat.dispose).toHaveBeenCalledTimes(1);
    }
    expect(renderers[0].render.mock.calls.length).toBe(renderCallsBefore + 1);
    engine.dispose();
  });

  it("clearDice and dispose resolve a throw that is still being worked out", async () => {
    for (const how of ["clearDice", "dispose"] as const) {
      const engine = new DiceEngine(document.createElement("canvas"), LOOK);
      await engine.init();
      const throwing = engine.throwDice(Array.from({ length: 30 }, () => spec(20, 3)), "roll-cancel", { animate: false });
      await new Promise((r) => setTimeout(r, 0));
      engine[how]();
      await expect(throwing).resolves.toEqual([]);
      engine.dispose();
    }
  }, 60000);

  it("concurrent init calls build one renderer, scene and world", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    const scenesBefore = scenes.length;
    const renderersBefore = renderers.length;
    await Promise.all([engine.init(), engine.init(), engine.init()]);
    expect(scenes.length - scenesBefore).toBe(1);
    expect(renderers.length - renderersBefore).toBe(1);
    engine.dispose();
  });

  it("dispose is idempotent and stops the render loop", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), { ...LOOK, antialias: false });
    await engine.init();
    engine.dispose();
    expect(() => engine.dispose()).not.toThrow();
  });

it.each([1, 3, 6, 30])("%i dice in flight stay under half the camera's height, from the first frame to rest", async (count) => {
    const clock = manualClock();
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    await engine.init();
    engine.resize(1280, 720);
    let done = false;
    void engine.throwDice(Array.from({ length: count }, (_, i) => spec(20, i % 20)), "roll-flight-" + count).then(() => {
      done = true;
    });
    await vi.waitFor(() => expect(meshes.length).toBe(count));
    const cameraY = cameras[cameras.length - 1].position.y;
    const outer = Math.max(...Array.from(shapeGeometry("d20").vertices.reduce<number[]>((acc, _, i, all) => (i % 3 === 0 ? [...acc, Math.hypot(all[i], all[i + 1], all[i + 2])] : acc), [])));
    let highest = 0;
    for (let t = 0; !done && t < 600; t++) {
      for (const mesh of meshes) highest = Math.max(highest, mesh.position.y + outer);
      await clock.advance(16);
    }
    expect(done).toBe(true);
    expect(highest).toBeLessThanOrEqual(cameraY * 0.5 + 0.05);
    engine.dispose();
  }, 120000);

  it("a resize while a roll is being worked out lands the whole roll in the new view", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    await engine.init();
    engine.resize(1280, 720);
    const throwing = engine.throwDice(Array.from({ length: 30 }, (_, i) => spec(20, i % 20)), "roll-midresize", { animate: false });
    await new Promise((r) => setTimeout(r, 0));
    engine.resize(400, 800);
    await throwing;
    expect(meshes).toHaveLength(30);
    const cameraY = cameras[cameras.length - 1].position.y;
    for (const mesh of meshes) expect(screenReach(20, mesh, cameraY, 400 / 800)).toBeLessThanOrEqual(1);
    engine.dispose();
  }, 60000);

  it.each([6, 12, 20])("no resting d%i is cut by the edge of the view, wide or narrow", async (sides) => {
    for (const [width, height] of [[1280, 720], [900, 600], [400, 800]]) {
      meshes.length = 0;
      const engine = new DiceEngine(document.createElement("canvas"), LOOK);
      await engine.init();
      engine.resize(width, height);
      await engine.throwDice(Array.from({ length: 30 }, (_, i) => spec(sides, i % sides)), "roll-edge-" + sides + "-" + width, { animate: false });
      const cameraY = cameras[cameras.length - 1].position.y;
      meshes.forEach((mesh, i) => expect(screenReach(sides, mesh, cameraY, width / height), `d${sides} ${width}x${height} die ${i} at ${mesh.position.x.toFixed(1)},${mesh.position.y.toFixed(1)},${mesh.position.z.toFixed(1)} camera ${cameraY.toFixed(1)}`).toBeLessThanOrEqual(1));
      engine.dispose();
    }
  }, 120000);

  /** A mesh's rotation as the tuple the rest-pose helpers take.
   * @param mesh The die's mesh.
   * @returns The quaternion as x, y, z, w.
   */
  function quatOf(mesh: MockMesh): [number, number, number, number] {
    const q = mesh.quaternion;
    return [q.x, q.y, q.z, q.w];
  }

  /** The faces of a mesh whose material glows: the lit ones.
   * @param mesh The die's mesh.
   * @returns The indices of the lit faces.
   */
  function litFaceIndices(mesh: MockMesh): number[] {
    return mesh.material.flatMap((m, i) => (m.emissiveMap ? [i] : []));
  }

  it("nothing is lit while a die rolls, and only the face that holds the result is lit once it rests", async () => {
    recordCanvases();
    const clock = manualClock();
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    await engine.init();
    engine.resize(1280, 720);
    let done = false;
    void engine.throwDice([spec(20, 6), spec(20, 11), spec(20, 0)], "roll-lit-flight").then(() => {
      done = true;
    });
    await vi.waitFor(() => expect(meshes.length).toBe(3));
    for (let t = 0; !done && t < 600; t++) {
      if (!done) for (const mesh of meshes) expect(litFaceIndices(mesh), "lit while rolling").toEqual([]);
      await clock.advance(16);
    }
    expect(done).toBe(true);
    const geom = shapeGeometry("d20");
    [6, 11, 0].forEach((target, i) => {
      const mesh = meshes[i];
      const up = highestFace(quatOf(mesh), geom);
      expect(litFaceIndices(mesh)).toEqual([up]);
      expect(faceTexts(mesh)[up]).toEqual([String(target + 1)]);
    });
    engine.dispose();
  }, 60000);

  it.each(["plastic", "metal", "glass"] as const)(
    "a %s die lights its rolled face in a highlight that stands out from the body, with a number that reads on it, for any colour",
    async (material) => {
      recordCanvases();
      for (const color of ["#2d6ee8", "#e8e8e8", "#202830", "#ffd23f", "#7df9ff"]) {
        meshes.length = 0;
        const engine = new DiceEngine(document.createElement("canvas"), LOOK);
        await engine.init();
        engine.setAppearance({ color, labelColor: readableNumberColor(color), material });
        await engine.throwDice([spec(12, 7)], "roll-lit-" + material + color, { animate: false });
        const mesh = meshes[0];
        const [face] = litFaceIndices(mesh);
        expect(litFaceIndices(mesh)).toHaveLength(1);
        const lit = mesh.material[face].map.canvas;
        expect(canvasBody.get(lit)).toEqual({ style: highlightColorFor(color), alpha: 1 });
        expect(highlightColorFor(color)).not.toBe(color);
        expect(canvasInk.get(lit)).toEqual([readableNumberColor(highlightColorFor(color))]);
        const neighbour = mesh.material.findIndex((_, i) => i !== face);
        expect(canvasBody.get(mesh.material[neighbour].map.canvas)?.style).toBe(color);
        engine.dispose();
      }
    },
  );

  it.each(["plastic", "metal", "glass"] as const)("a %s die's lit face is unlit: it shows its texture alone, opaque, with no reflection", async (material) => {
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    await engine.init();
    engine.setAppearance({ color: "#2d6ee8", labelColor: "#ffffff", material });
    for (const sides of [6, 4]) {
      meshes.length = 0;
      await engine.throwDice([spec(sides, 1)], "roll-lit-unlit-" + material + sides, { animate: false });
      const lit = meshes[0].material.filter((m) => m.emissiveMap);
      expect(lit.length).toBeGreaterThan(0);
      for (const m of lit) {
        expect(m.color).toBe("#000000");
        expect(m.emissive).toBe("#ffffff");
        expect(m.emissiveIntensity).toBe(1);
        expect(m.metalness).toBe(0);
        expect(m.roughness).toBe(1);
        expect(m.envMap).toBeUndefined();
        expect(m.transparent).toBeUndefined();
      }
    }
    engine.dispose();
  });

  it("a d4 lights the three faces that meet its corner, each with the rolled number on a highlight disc", async () => {
    recordCanvases();
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    await engine.init();
    await engine.throwDice([spec(4, 2)], "roll-lit-d4", { animate: false });
    const mesh = meshes[0];
    expect(litFaceIndices(mesh)).toHaveLength(3);
    const geom = shapeGeometry("d4");
    const resting = lowestFace(quatOf(mesh), geom);
    const discs = mesh.material.map((m) => canvasDiscs.get(m.map.canvas) ?? []);
    mesh.material.forEach((_, i) => expect(discs[i], "face " + i).toEqual(i === resting ? [] : [highlightColorFor(LOOK.color)]));
    const rolled = mesh.material.map((m) => canvasInk.get(m.map.canvas) ?? []).filter((ink) => ink.includes(readableNumberColor(highlightColorFor(LOOK.color))));
    expect(rolled).toHaveLength(3);
    engine.dispose();
  });

  it("clearing the dice while a throw is still playing releases the lit materials too", async () => {
    const clock = manualClock();
    const engine = new DiceEngine(document.createElement("canvas"), LOOK);
    await engine.init();
    void engine.throwDice([spec(6, 3)], "roll-lit-clear");
    await vi.waitFor(() => expect(meshes.length).toBe(1));
    await clock.advance(16);
    const attached = meshes[0].material.length;
    engine.clearDice();
    expect(attached).toBe(6);
    expect(meshes[0].material.every((m) => m.dispose.mock.calls.length === 1)).toBe(true);
    engine.dispose();
  });


  it.each([1, 3, 6, 30])("%i d20 in flight stay in view: none is cut by the edge of the stage for more than a few frames", async (count) => {
    for (const [width, height] of [[1280, 720], [843, 648]]) {
      meshes.length = 0;
      const clock = manualClock();
      const engine = new DiceEngine(document.createElement("canvas"), LOOK);
      await engine.init();
      engine.resize(width, height);
      let done = false;
      void engine.throwDice(Array.from({ length: count }, (_, i) => spec(20, i % 20)), "roll-view-" + count).then(() => {
        done = true;
      });
      await vi.waitFor(() => expect(meshes.length).toBe(count));
      const cameraY = cameras[cameras.length - 1].position.y;
      const cutRun = new Array<number>(count).fill(0);
      const longest = new Array<number>(count).fill(0);
      for (let t = 0; !done && t < 700; t++) {
        meshes.forEach((mesh, i) => {
          cutRun[i] = screenReach(20, mesh, cameraY, width / height) > 1.02 ? cutRun[i] + 1 : 0;
          longest[i] = Math.max(longest[i], cutRun[i]);
        });
        await clock.advance(16);
      }
      expect(done).toBe(true);
      expect(Math.max(...longest), width + "x" + height).toBeLessThanOrEqual(3);
      engine.dispose();
    }
  }, 180000);

  it("a die never rests in the strip at the top of the view that the stage's controls cover", async () => {
    for (const [width, height, strip] of [[1280, 720, 70], [843, 648, 60], [400, 800, 90]]) {
      meshes.length = 0;
      const engine = new DiceEngine(document.createElement("canvas"), LOOK);
      await engine.init();
      engine.setReservedTop(strip);
      engine.resize(width, height);
      await engine.throwDice(Array.from({ length: 20 }, (_, i) => spec(20, i % 20)), "roll-strip-" + width, { animate: false });
      const cameraY = cameras[cameras.length - 1].position.y;
      const half = Math.tan((CAMERA_FOV * Math.PI) / 360);
      const geom = shapeGeometry("d20");
      for (const mesh of meshes) {
        // The highest point of the die, as the camera sees it, measured down from the view's top edge.
        let top = Infinity;
        for (let i = 0; i < geom.vertices.length; i += 3) {
          const v = rotate(mesh.quaternion, [geom.vertices[i], geom.vertices[i + 1], geom.vertices[i + 2]]);
          const ndc = (mesh.position.z + v[2]) / ((cameraY - (mesh.position.y + v[1])) * half);
          top = Math.min(top, ((ndc + 1) / 2) * height);
        }
        expect(top, width + "x" + height).toBeGreaterThanOrEqual(strip);
      }
      engine.dispose();
    }
  }, 120000);

  it("reserving the top of the view moves only the tray's top edge down, and a bigger strip leaves less room", () => {
    const open = trayRect(1, 16 / 9);
    const reserved = trayRect(1, 16 / 9, 0.1);
    expect(reserved.minX).toBe(open.minX);
    expect(reserved.maxX).toBe(open.maxX);
    expect(reserved.maxZ).toBe(open.maxZ);
    expect(reserved.minZ).toBeGreaterThan(open.minZ);
    expect(trayRect(1, 16 / 9, 0.2).minZ).toBeGreaterThan(reserved.minZ);
    expect(fitDistanceScale(1, 16 / 9, 60, 0.1)).toBeGreaterThan(fitDistanceScale(1, 16 / 9, 60, 0));
  });

});
