import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { AnimatedSprite, Assets, CanvasTextMetrics, Container, Graphics, Text, Texture } from "pixi.js";
import type { Application } from "pixi.js";
import { PixiBackend } from "./pixi-backend";
import { NAMEPLATE_GAP, nameplateClearance } from "./nameplate";
import type { LightingFrame } from "./lighting";
import type { ResolvedArtVisual, TokenNodeSpec, VisibilityInput } from "./types";
import type { TextureCacheManager } from "./texture-cache";

vi.mock("pixi.js", async (importActual) => {
  const actual = await importActual<typeof import("pixi.js")>();
  /** Headless stand-in for the real `ColorMatrixFilter` (whose constructor compiles shader
   * programs and so needs a GL context): records the assigned matrix verbatim and latches
   * `_destroyed` on `destroy`, so `PixiBackend.updateTokenFx`'s plumbing is testable here. The
   * matrix math itself is the REAL `composeTokenFxMatrix` — only filter construction is stubbed. */
  class StubColorMatrixFilter {
    /** The last assigned `matrix`, recorded verbatim. */
    matrix: number[] = [];
    /** Latch set by `destroy` — mirrors `Shader.destroy`'s private `_destroyed`. */
    _destroyed = false;
    /** Record destruction (see `_destroyed`). */
    destroy(): void {
      this._destroyed = true;
    }
  }
  return { ...actual, ColorMatrixFilter: StubColorMatrixFilter };
});

/** A stub `Application` for the headless backend; callers pass the parts their test reads. */
function fakeApp(extra: Record<string, unknown> = {}): Application {
  return { stage: new Container(), ...extra } as unknown as Application;
}

/** A minimal stand-in satisfying `PixiBackend`'s constructor: it reads only `app.stage.addChild`.
 * `Container` is GL-free (a pure scene-graph node), so this constructs a real `PixiBackend`
 * without a WebGL context or `Application.init()`.
 * @param app The stub `Application` to wrap — `fakeApp()` by default.
 * @returns A `PixiBackend` constructed over a stub `Application`.
 */
function headlessBackend(app: Application = fakeApp()): PixiBackend {
  return new PixiBackend(app);
}

/** A headless backend whose `app.renderer.render` is a counting stub instead of a real GPU
 * call — enough for `setVisibilityBlend`'s `captureFog` path to run (it only needs
 * `app.screen`/`app.renderer.resolution`/`app.renderer.render`/`RenderTexture.create`, none of
 * which need a live GL context) while exposing how many full render-to-texture passes it
 * performed.
 * @returns The backend plus a `renderCalls` counter incremented once per `app.renderer.render`.
 */
function headlessBackendWithRenderCounter(): { backend: PixiBackend; renderCalls: { count: number } } {
  const renderCalls = { count: 0 };
  const fakeApp = {
    stage: new Container(),
    screen: { width: 800, height: 600 },
    renderer: {
      resolution: 1,
      render: () => {
        renderCalls.count++;
      },
    },
  } as unknown as Application;
  return { backend: new PixiBackend(fakeApp), renderCalls };
}

interface GraphicsInstructionLog {
  context: {
    instructions: { data: { path: { instructions: { action: string; data: unknown[] }[] } } }[];
  };
}

/** Extracts the flat point arrays passed to every `poly(...)` draw call recorded on one of the
 * backend's lighting-layer Graphics — the same instruction log `Graphics` builds without a GL
 * context, so this reads what `setLighting` actually drew.
 * @param backend A `PixiBackend`; only the named private Graphics field is read.
 * @param field Which lighting Graphics to read: the per-cell fills, the darkness sheet, or
 * the lit-cell holes cut from it.
 * @returns One flat `[x0,y0,x1,y1,…]` array per `poly(...)` call, in draw order.
 */
function polyDraws(backend: PixiBackend, field: "lightingGraphics" | "darknessGraphics" | "litHoles" = "lightingGraphics"): number[][] {
  // Reads a private field to inspect the recorded draw instructions — no public accessor
  // exists, and this test's whole point is pinning what the backend actually draws.
  const graphics = (backend as unknown as Record<typeof field, GraphicsInstructionLog>)[field];
  return graphics.context.instructions
    .map((i) => i.data.path.instructions.find((pi) => pi.action === "poly"))
    .filter((pi): pi is { action: string; data: unknown[] } => pi !== undefined)
    .map((pi) => pi.data[0] as number[]);
}

describe("PixiBackend.setLighting", () => {
  test("with no lit cell the darkness sheet paints whole and UNMASKED; with one it is inverse-masked by the holes", () => {
    const backend = headlessBackend();
    const priv = backend as unknown as { darknessGraphics: Container; litHoles: Container };
    const dark = { points: [0, 0, 300, 0, 300, 300, 0, 300] };
    backend.setLighting({ cell: 100, cells: [], darkness: [dark] });
    expect(polyDraws(backend, "darknessGraphics")).toEqual([dark.points]);
    // Pixi reports a cleared mask as `undefined` (no mask effect attached), never a Graphics.
    expect(priv.darknessGraphics.mask ?? null).toBeNull();
    const corners = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
    backend.setLighting({ cell: 100, cells: [{ i: 0, j: 0, alpha: 0, tint: 0, tintAlpha: 0, desaturate: false, corners }], darkness: [dark] });
    expect(priv.darknessGraphics.mask).toBe(priv.litHoles);
    // A degenerate cell cuts no hole, so it counts as "nothing lit" too.
    backend.setLighting({ cell: 100, cells: [{ i: 0, j: 0, alpha: 0, tint: 0, tintAlpha: 0, desaturate: false, corners: corners.slice(0, 2) }], darkness: [dark] });
    expect(priv.darknessGraphics.mask ?? null).toBeNull();
  });

  test("draws each cell's own poly geometry from LitDrawCell.corners, not an index*cellSize rect", () => {
    const backend = headlessBackend();
    // i=5, j=3 at cell=70 would rect-anchor at (350,210) under an index*cellSize scheme; these
    // corners are deliberately offset from that so the two paint strategies produce different
    // draw calls.
    const corners = [{ x: 111, y: 222 }, { x: 333, y: 222 }, { x: 333, y: 444 }];
    const frame: LightingFrame = {
      cell: 70,
      cells: [{ i: 5, j: 3, alpha: 0.4, tint: 0x112233, tintAlpha: 0.25, desaturate: false, corners }],
      darkness: [],
    };
    backend.setLighting(frame);
    const draws = polyDraws(backend);
    expect(draws.length).toBeGreaterThan(0);
    const expected = corners.flatMap((p) => [p.x, p.y]);
    for (const d of draws) expect(d).toEqual(expected);
    expect(polyDraws(backend, "darknessGraphics")).toEqual([]);
    expect(polyDraws(backend, "litHoles")).toEqual([expected]);
  });

  test("paints the darkness regions as a sheet with every lit cell cut out as a hole", () => {
    const backend = headlessBackend();
    const corners = [{ x: 0, y: 0 }, { x: 70, y: 0 }, { x: 70, y: 70 }, { x: 0, y: 70 }];
    const los = [0, 0, 700, 0, 700, 700, 0, 700];
    backend.setLighting({
      cell: 70,
      cells: [
        { i: 0, j: 0, alpha: 0, tint: 0, tintAlpha: 0, desaturate: false, corners },
        { i: 9, j: 9, alpha: 0, tint: 0, tintAlpha: 0, desaturate: false, corners: [{ x: 1, y: 1 }] }, // degenerate: no hole
      ],
      darkness: [{ points: los }, { points: [5, 5, 6, 6] }], // the 2-vertex region is skipped
    });
    expect(polyDraws(backend, "darknessGraphics")).toEqual([los]);
    expect(polyDraws(backend, "litHoles")).toEqual([corners.flatMap((p) => [p.x, p.y])]);
    const sheet = (backend as unknown as { darknessGraphics: { mask: unknown }; litHoles: unknown });
    expect(sheet.darknessGraphics.mask).toBe(sheet.litHoles);
    // A later frame with no darkness clears the sheet and the holes.
    backend.setLighting({ cell: 70, cells: [], darkness: [] });
    expect(polyDraws(backend, "darknessGraphics")).toEqual([]);
    expect(polyDraws(backend, "litHoles")).toEqual([]);
  });
});

describe("PixiBackend grid opacity and background placement", () => {
  test("drawGrid strokes the lines at the given opacity", () => {
    const backend = headlessBackend();
    backend.drawGrid([{ x1: 0, y1: 0, x2: 100, y2: 0 }], 0x3a3a4a, 0.3);
    const grid = (backend as unknown as { grid: GraphicsInstructionLog }).grid;
    expect(styleOf(grid, "stroke")?.alpha).toBeCloseTo(0.3);
  });

  test("setBackground places the sprite at the offset and scale, and re-places it for the same url", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    backend.ensureLayers(["background"]);
    const internals = backend as unknown as { background: { position: { x: number; y: number }; scale: { x: number; y: number } } | null };
    backend.setBackground({ url: "/bg/map", x: 20, y: 10, scale: 1.1 });
    await vi.waitFor(() => expect(internals.background).not.toBeNull());
    expect(internals.background!.position.x).toBe(20);
    expect(internals.background!.position.y).toBe(10);
    expect(internals.background!.scale.x).toBeCloseTo(1.1);
    backend.setBackground({ url: "/bg/map", x: 5, y: 6, scale: 2 });
    expect(internals.background!.position.x).toBe(5);
    expect(internals.background!.position.y).toBe(6);
    expect(internals.background!.scale.y).toBe(2);
    loadSpy.mockRestore();
  });
});

test("setClearColor writes the renderer's background clear color", () => {
  const fakeApp = {
    stage: new Container(),
    renderer: { background: { color: 0x000000 } },
  } as unknown as Application;
  const backend = new PixiBackend(fakeApp);
  backend.setClearColor(0x123456);
  expect(fakeApp.renderer.background.color).toBe(0x123456);
});

interface TokenNodeLike {
  /** Mirror of `TokenNode.container` — read to assert the aura's child order. */
  container: Container;
  /** Mirror of `TokenNode.visualContainer` — read to assert the frame's child order + fx slot. */
  visualContainer: Container;
  /** Mirror of `TokenNode.visual` — read to assert mask assignment. */
  visual: { mask: unknown; anchor: { x: number; y: number }; width: number; height: number; tint: number; angle: number };
  /** Mirror of `TokenNode.generated` — read to assert frame lifetime. */
  generated: { background: GraphicsInstructionLog; mask: GraphicsInstructionLog; ring: GraphicsInstructionLog; glyph: { graphics: Graphics & { position: { x: number }; scale: { x: number } }; key: string } | null } | null;
  /** Mirror of `TokenNode.border` — read to assert the faction border and the "mine" ring. */
  border: GraphicsInstructionLog;
  /** Mirror of `TokenNode.aura` — read to assert the disc's draw + lifetime. */
  aura: (GraphicsInstructionLog & { destroyed: boolean }) | null;
  /** Mirror of `TokenNode.auraKey` — read to assert the redraw memo. */
  auraKey: string;
  /** Mirror of `TokenNode.fx` — read to assert the filter's matrix + lifetime (`_destroyed` is
   * `Shader.destroy`'s private latch; `Filter` extends `Shader` and exposes no public getter). */
  fx: { matrix: number[]; _destroyed: boolean } | null;
  /** Mirror of `TokenNode.fxKey` — read to assert the rebuild memo. */
  fxKey: string;
  /** Mirror of `TokenNode.sourceKey` — read to assert the visual-change memo. */
  sourceKey: string | null;
  /** Mirror of `TokenNode.anim` — read to assert no animation state survives. */
  anim: unknown;
}

interface PixiBackendTokenInternals {
  /** Mirror of the private `PixiBackend.createTokenNode`. */
  createTokenNode(id: string): TokenNodeLike;
  /** Mirror of the private `PixiBackend.frameTokenArt`. */
  frameTokenArt(node: TokenNodeLike, art: ResolvedArtVisual, spec: TokenNodeSpec): void;
  /** Mirror of the private `PixiBackend.updateTokenGeneratedFrame`. */
  updateTokenGeneratedFrame(node: TokenNodeLike, spec: TokenNodeSpec): void;
  /** Mirror of the private `PixiBackend.updateTokenVisual`. */
  updateTokenVisual(id: string, node: TokenNodeLike, spec: TokenNodeSpec): void;
  /** Mirror of the private `PixiBackend.updateTokenBorder`. */
  updateTokenBorder(node: TokenNodeLike, spec: TokenNodeSpec): void;
  /** Mirror of the private `PixiBackend.updateTokenAura`. */
  updateTokenAura(node: TokenNodeLike, spec: TokenNodeSpec): void;
  /** Mirror of the private `PixiBackend.updateTokenFx`. */
  updateTokenFx(node: TokenNodeLike, spec: TokenNodeSpec): void;
}

/** Reads the flat draw-call action list recorded on a Graphics' context — the same instruction
 * log `polyDraws` reads for `setLighting`, widened to every path action (`ellipse`/`rect`/…).
 * @param g A Graphics (via its instruction-log mirror); only its private `context` is read.
 * @returns One action name per path instruction, in draw order.
 */
function pathActions(g: GraphicsInstructionLog): string[] {
  return g.context.instructions.flatMap((i) => i.data.path.instructions.map((pi) => pi.action));
}

/** Reads the arguments of the first `roundRect` path instruction recorded on a Graphics.
 * @param g A Graphics (via its instruction-log mirror); only its private `context` is read.
 * @returns The `data` array of the first `roundRect` instruction, in Pixi's argument order `[x, y, width, height, radius]`.
 * @example
 * ```
 * declare const g: GraphicsInstructionLog;
 * const [, y, , height] = roundRectData(g);
 * ```
 */
function roundRectData(g: GraphicsInstructionLog): number[] {
  const found = g.context.instructions.flatMap((i) => i.data.path.instructions).find((pi) => pi.action === "roundRect");
  return found ? (found.data as number[]) : [];
}

/** Reads the style recorded on a Graphics' fill/stroke context instruction of the given action.
 * @param g A Graphics (via its instruction-log mirror); only its private `context` is read.
 * @param action The instruction action to find (`"fill"` or `"stroke"`).
 * @returns The instruction's converted style, or `null` when no such instruction exists.
 */
function styleOf(g: GraphicsInstructionLog, action: "fill" | "stroke"): { width?: number; color?: number; alpha?: number } | null {
  const instr = g.context.instructions.find((i) => (i as unknown as { action?: string }).action === action);
  return instr ? (instr.data as unknown as { style: { width?: number; color?: number; alpha?: number } }).style : null;
}

describe("PixiBackend shape stroke dash", () => {
  /** Draws one open two-point shape through `drawOverlay` and returns its overlay Graphics log. */
  function overlayLog(dash: { on: number; off: number } | undefined): GraphicsInstructionLog {
    const backend = headlessBackend();
    backend.drawOverlay([{ points: [0, 0, 10, 0], closed: false, stroke: { color: 0xff0000, width: 2, ...(dash ? { dash } : {}) }, fill: null }]);
    return (backend as unknown as { toolOverlay: GraphicsInstructionLog }).toolOverlay;
  }

  test("a dashed stroke paints one subpath per dash and strokes once", () => {
    const log = overlayLog({ on: 2, off: 2 });
    expect(pathActions(log).filter((a) => a === "moveTo")).toHaveLength(3);
    expect(styleOf(log, "stroke")?.width).toBeCloseTo(2);
  });

  test("a solid stroke paints a single subpath", () => {
    expect(pathActions(overlayLog(undefined)).filter((a) => a === "moveTo")).toHaveLength(1);
  });
});

describe("PixiBackend.setVisibilityBlend", () => {
  test("reuses both captured RenderTextures across many ticks holding the same (from, to) sample pair — only the blend factor moves", () => {
    // Mirrors RenderEngine.applyVisionSweep's per-tick call shape: a sweep holds the same
    // (from, to) sample pair for many consecutive ticks, only `factor` advancing.
    const { backend, renderCalls } = headlessBackendWithRenderCounter();
    const from: VisibilityInput = { mode: "masked", visible: [{ points: [0, 0, 10, 0, 10, 10, 0, 10] }], explored: [], perceived: [] };
    const to: VisibilityInput = { mode: "masked", visible: [{ points: [0, 0, 20, 0, 20, 20, 0, 20] }], explored: [], perceived: [] };
    for (let i = 0; i < 30; i++) backend.setVisibilityBlend(from, to, i / 30);
    // One GPU render-to-texture pass per endpoint (from, to) — never one pair per tick.
    expect(renderCalls.count).toBeLessThan(5);
  });

  test("captures a fresh pair whenever the (from, to) content actually changes — render count scales with DISTINCT pairs, not tick count", () => {
    // A cache that stops discriminating (e.g. a key collapsed to a constant) would pass the
    // "holds the same pair" test above and show an even LARGER render-count reduction here,
    // while silently reusing a stale rasterized texture for content that genuinely changed —
    // exactly the failure `visibilityInputKey`'s own discrimination tests guard against.
    const { backend, renderCalls } = headlessBackendWithRenderCounter();
    const endpoints: VisibilityInput[] = Array.from({ length: 6 }, (_, i) => ({
      mode: "masked",
      visible: [{ points: [0, 0, (i + 1) * 10, 0, (i + 1) * 10, (i + 1) * 10, 0, (i + 1) * 10] }],
      explored: [],
      perceived: [],
    }));
    const ticksPerPair = 6;
    const pairCount = endpoints.length - 1;
    for (let pair = 0; pair < pairCount; pair++) {
      for (let tick = 0; tick < ticksPerPair; tick++) {
        backend.setVisibilityBlend(endpoints[pair], endpoints[pair + 1], tick / ticksPerPair);
      }
    }
    // Exactly one fresh capture per endpoint (2 per pair transition), never per tick: a
    // content-blind cache would report far fewer than 2*pairCount; a never-caching one would
    // report 2*pairCount*ticksPerPair (60).
    expect(renderCalls.count).toBe(2 * pairCount);
  });
});

describe("PixiBackend.frameTokenArt", () => {
  const spec: TokenNodeSpec = { x: 0, y: 0, w: 100, h: 50, rotation: 0, borderColor: null, badges: [], shape: "square", perceived: false, visual: { kind: "image", url: "u" } };

  test("an art without a transform is centered, sized to the token extent and untinted", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    backend.frameTokenArt(node, { kind: "image", url: "u" }, spec);
    expect([node.visual.anchor.x, node.visual.anchor.y]).toEqual([0.5, 0.5]);
    expect([node.visual.width, node.visual.height]).toEqual([100, 50]);
    expect(node.visual.tint).toBe(0xffffff);
  });

  test("a transform sets the anchor, multiplies the extent by its scale and tints the sprite", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    backend.frameTokenArt(node, { kind: "image", url: "u", transform: { anchorX: 0.25, anchorY: 1, scale: 2, tint: 0xff8800 } }, spec);
    expect([node.visual.anchor.x, node.visual.anchor.y]).toEqual([0.25, 1]);
    expect([node.visual.width, node.visual.height]).toEqual([200, 100]);
    expect(node.visual.tint).toBe(0xff8800);
  });

  test("art facing up on a token rotated 90 degrees is drawn turned by rotation minus facing", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    // `setToken` assigns the token rotation to `visualContainer.angle` before framing the art.
    node.visualContainer.angle = 90;
    backend.frameTokenArt(node, { kind: "image", url: "u", transform: { anchorX: 0.5, anchorY: 0.5, scale: 1, facing: 270 } }, spec);
    // Up is 270 in the bearing convention; the art ends 90 - 270 = -180 from as-drawn (upside down,
    // pointing down). Dropping the facing term leaves 90; flipping its sign gives 360.
    expect(node.visualContainer.angle + node.visual.angle).toBeCloseTo(-180);
    // Art facing down (90) on a token rotated 90 is already aligned: net 0.
    backend.frameTokenArt(node, { kind: "image", url: "u", transform: { anchorX: 0.5, anchorY: 0.5, scale: 1, facing: 90 } }, spec);
    expect(node.visualContainer.angle + node.visual.angle).toBeCloseTo(0);
  });

  test("an art with no facing is drawn at the token rotation alone", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    node.visualContainer.angle = 90;
    backend.frameTokenArt(node, { kind: "image", url: "u", transform: { anchorX: 0.5, anchorY: 0.5, scale: 1, facing: 270 } }, spec);
    backend.frameTokenArt(node, { kind: "image", url: "u" }, spec);
    expect(node.visual.angle).toBeCloseTo(0);
    expect(node.visualContainer.angle + node.visual.angle).toBeCloseTo(90);
  });

  test("re-framing an untransformed art restores the defaults", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    backend.frameTokenArt(node, { kind: "image", url: "u", transform: { anchorX: 0, anchorY: 0, scale: 3, tint: 0x00ff00 } }, spec);
    backend.frameTokenArt(node, { kind: "image", url: "u" }, spec);
    expect([node.visual.anchor.x, node.visual.anchor.y]).toEqual([0.5, 0.5]);
    expect([node.visual.width, node.visual.height]).toEqual([100, 50]);
    expect(node.visual.tint).toBe(0xffffff);
  });
});

describe("PixiBackend.updateTokenGeneratedFrame", () => {
  const base: Omit<TokenNodeSpec, "visual"> = { x: 0, y: 0, w: 100, h: 50, rotation: 0, borderColor: null, badges: [], shape: "square", perceived: false };

  test("composes background → masked art → ring inside visualContainer, under the faction border", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    backend.updateTokenGeneratedFrame(node, {
      ...base,
      visual: { kind: "generated", art: { kind: "image", url: "u" }, crop: "circle", border: { color: 0xff8800, width: 0.1 }, background: { color: 0x102030 } },
    });
    const frame = node.generated!;
    expect(frame).not.toBeNull();
    // Child order: background under the art, mask + ring above it, faction border topmost.
    expect(node.visualContainer.children[0]).toBe(frame.background);
    expect(node.visualContainer.children[1]).toBe(node.visual);
    expect(node.visualContainer.children[2]).toBe(frame.mask);
    expect(node.visualContainer.children[3]).toBe(frame.ring);
    expect(node.visual.mask).toBe(frame.mask);
    // Circle crop: every frame shape is the inscribed ellipse of the extent.
    expect(pathActions(frame.mask)).toContain("ellipse");
    expect(pathActions(frame.background)).toContain("ellipse");
    expect(pathActions(frame.ring)).toContain("ellipse");
    // Background fill color passes through; ring width scales the authored fraction by the
    // token's smaller extent (0.1 × min(100, 50)).
    expect(styleOf(frame.background, "fill")?.color).toBe(0x102030);
    expect(styleOf(frame.ring, "stroke")?.width).toBeCloseTo(5);
    expect(styleOf(frame.ring, "stroke")?.color).toBe(0xff8800);
  });

  test("square crop draws the extent rect; omitted border/background leave their Graphics empty", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    backend.updateTokenGeneratedFrame(node, {
      ...base,
      visual: { kind: "generated", art: { kind: "image", url: "u" }, crop: "square" },
    });
    const frame = node.generated!;
    expect(pathActions(frame.mask)).toContain("rect");
    expect(pathActions(frame.mask)).not.toContain("ellipse");
    expect(styleOf(frame.background, "fill")).toBeNull();
    expect(styleOf(frame.ring, "stroke")).toBeNull();
  });

  test("redraws against the current extent on a size-only re-push", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    const visual: TokenNodeSpec["visual"] = { kind: "generated", art: { kind: "image", url: "u" }, crop: "circle", border: { color: 0xff8800, width: 0.1 } };
    backend.updateTokenGeneratedFrame(node, { ...base, visual });
    backend.updateTokenGeneratedFrame(node, { ...base, w: 200, h: 200, visual });
    expect(styleOf(node.generated!.ring, "stroke")?.width).toBeCloseTo(20);
  });

  test("swapping to a non-generated visual drops the mask and destroys the frame", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    backend.updateTokenGeneratedFrame(node, {
      ...base,
      visual: { kind: "generated", art: { kind: "image", url: "u" }, crop: "circle" },
    });
    const frame = node.generated!;
    backend.updateTokenGeneratedFrame(node, { ...base, visual: { kind: "image", url: "u" } });
    expect(node.generated).toBeNull();
    // Pixi's mask getter returns `undefined` (not `null`) once the mask effect is removed.
    expect(node.visual.mask).toBeUndefined();
    expect((frame.mask as unknown as { destroyed: boolean }).destroyed).toBe(true);
  });
});

describe("PixiBackend.updateTokenVisual with a frame-only generated visual", () => {
  const base: Omit<TokenNodeSpec, "visual"> = { x: 0, y: 0, w: 100, h: 50, rotation: 0, borderColor: null, badges: [], shape: "square", perceived: false };
  const frameOnly: TokenNodeSpec["visual"] = { kind: "generated", crop: "circle", background: { color: 0x6b6b6b } };

  test("loads no texture: the sprite is emptied, the memo set, and the frame still draws", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    const spec: TokenNodeSpec = { ...base, visual: frameOnly };
    backend.updateTokenVisual("t1", node, spec);
    backend.updateTokenGeneratedFrame(node, spec);
    expect(node.sourceKey).toContain("frame-only");
    expect(node.anim).toBeNull();
    expect((node.visual as unknown as { texture: unknown }).texture).toBe(Texture.EMPTY);
    expect(styleOf(node.generated!.background, "fill")?.color).toBe(0x6b6b6b);
  });

  test("swapping an animated visual for the frame-only one drops the animation sprite", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    backend.updateTokenVisual("t1", node, { ...base, visual: { kind: "animated", source: { type: "frames", urls: [] }, fps: 4, loop: true } });
    expect(node.visual).toBeInstanceOf(AnimatedSprite);
    backend.updateTokenVisual("t1", node, { ...base, visual: frameOnly });
    expect(node.visual).not.toBeInstanceOf(AnimatedSprite);
    expect(node.anim).toBeNull();
  });
});

describe("PixiBackend.updateTokenAura", () => {
  const base: Omit<TokenNodeSpec, "visual"> = { x: 0, y: 0, w: 100, h: 50, rotation: 0, borderColor: null, badges: [], shape: "square", perceived: false };
  const imageVisual: TokenNodeSpec["visual"] = { kind: "image", url: "u" };

  test("draws the disc as the container's bottom-most child with the given color + opacity", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    backend.updateTokenAura(node, { ...base, visual: imageVisual, aura: { color: 0xffcc66, opacity: 0.4, radius: 140 } });
    const aura = node.aura!;
    expect(aura).not.toBeNull();
    // Child order: aura first (the art's visualContainer draws over it; badges stay on top).
    expect(node.container.children[0]).toBe(aura);
    expect(pathActions(aura)).toContain("ellipse");
    const fill = styleOf(aura, "fill");
    expect(fill?.color).toBe(0xffcc66);
    expect(fill?.alpha).toBeCloseTo(0.4);
  });

  test("an unchanged aura key skips the redraw; a changed one redraws in place", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    backend.updateTokenAura(node, { ...base, visual: imageVisual, aura: { color: 0xffcc66, opacity: 0.4, radius: 140 } });
    const aura = node.aura!;
    // Memoized: a same-key re-push leaves the recorded instructions untouched (still one pass).
    backend.updateTokenAura(node, { ...base, visual: imageVisual, aura: { color: 0xffcc66, opacity: 0.4, radius: 140 } });
    expect(node.aura).toBe(aura);
    expect(aura.context.instructions.length).toBe(1);
    // A changed key redraws on the SAME Graphics (clear + re-fill — still one fill instruction set).
    backend.updateTokenAura(node, { ...base, visual: imageVisual, aura: { color: 0x0000ff, opacity: 0.4, radius: 140 } });
    expect(node.aura).toBe(aura);
    expect(styleOf(aura, "fill")?.color).toBe(0x0000ff);
    expect(node.auraKey).toBe(`${0x0000ff}:0.4:140`);
  });

  test("an absent aura destroys the disc and drops the reference", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    backend.updateTokenAura(node, { ...base, visual: imageVisual, aura: { color: 0xffcc66, opacity: 0.4, radius: 140 } });
    const aura = node.aura!;
    backend.updateTokenAura(node, { ...base, visual: imageVisual });
    expect(node.aura).toBeNull();
    expect(aura.destroyed).toBe(true);
    // And a token that never had an aura leaves no Graphics behind.
    const node2 = backend.createTokenNode("t2");
    backend.updateTokenAura(node2, { ...base, visual: imageVisual });
    expect(node2.aura).toBeNull();
    expect(node2.container.children.length).toBe(1); // visualContainer only
  });
});

describe("PixiBackend.updateTokenOverlay", () => {
  const base: Omit<TokenNodeSpec, "visual"> = { x: 0, y: 0, w: 100, h: 50, rotation: 0, borderColor: null, badges: [], shape: "square", perceived: false };
  const imageVisual: TokenNodeSpec["visual"] = { kind: "image", url: "u" };
  interface OverlayNode extends TokenNodeLike {
    /** Mirror of `TokenNode.overlay` — read to assert the glyph's text, size, order and lifetime. */
    overlay: { text: string; style: { fontSize: number }; destroyed: boolean } | null;
  }
  const run = (backend: PixiBackendTokenInternals, node: TokenNodeLike, spec: TokenNodeSpec): void =>
    (backend as unknown as { updateTokenOverlay(n: TokenNodeLike, s: TokenNodeSpec): void }).updateTokenOverlay(node, spec);

  test("draws the glyph directly above the art, sized to 60% of the smaller side", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1") as OverlayNode;
    run(backend, node, { ...base, visual: imageVisual, overlayIcon: "💫" });
    const overlay = node.overlay!;
    expect(overlay.text).toBe("💫");
    expect(overlay.style.fontSize).toBe(30);
    expect(node.container.children.indexOf(overlay as never)).toBe(node.container.children.indexOf(node.visualContainer) + 1);
  });

  test("a later aura insert keeps the glyph directly above the art", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1") as OverlayNode;
    run(backend, node, { ...base, visual: imageVisual, overlayIcon: "💫" });
    backend.updateTokenAura(node, { ...base, visual: imageVisual, aura: { color: 0xffcc66, opacity: 0.4, radius: 140 } });
    expect(node.container.children.indexOf(node.overlay as never)).toBe(node.container.children.indexOf(node.visualContainer) + 1);
  });

  test("an absent overlayIcon destroys the glyph and drops the reference", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1") as OverlayNode;
    run(backend, node, { ...base, visual: imageVisual, overlayIcon: "💫" });
    const overlay = node.overlay!;
    run(backend, node, { ...base, visual: imageVisual });
    expect(node.overlay).toBeNull();
    expect(overlay.destroyed).toBe(true);
    expect(node.container.children.length).toBe(1); // visualContainer only
  });

  test("an unchanged glyph and size keeps the same Text; a changed glyph rebuilds it", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1") as OverlayNode;
    run(backend, node, { ...base, visual: imageVisual, overlayIcon: "💫" });
    const first = node.overlay;
    run(backend, node, { ...base, visual: imageVisual, overlayIcon: "💫" });
    expect(node.overlay).toBe(first);
    run(backend, node, { ...base, visual: imageVisual, overlayIcon: "💀" });
    expect(node.overlay).not.toBe(first);
    expect(node.overlay!.text).toBe("💀");
  });
});

describe("PixiBackend.updateTokenFx", () => {
  const base: Omit<TokenNodeSpec, "visual"> = { x: 0, y: 0, w: 100, h: 50, rotation: 0, borderColor: null, badges: [], shape: "square", perceived: false };
  const imageVisual: TokenNodeSpec["visual"] = { kind: "image", url: "u" };

  test("composes the fx list into one ColorMatrixFilter on the visualContainer", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    backend.updateTokenFx(node, { ...base, visual: imageVisual, fx: [{ kind: "tint", color: 0xff0000, strength: 0.5 }] });
    const fx = node.fx!;
    expect(fx).not.toBeNull();
    expect(node.visualContainer.filters).toEqual([fx]);
    // A half-strength red tint: the red row stays identity, the green/blue diagonals drop to 0.5.
    expect(fx.matrix[0]).toBeCloseTo(1);
    expect(fx.matrix[6]).toBeCloseTo(0.5);
    expect(fx.matrix[12]).toBeCloseTo(0.5);
  });

  test("desaturate collapses every RGB output row to the equal-thirds mean; highlight scales and offsets", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    backend.updateTokenFx(node, { ...base, visual: imageVisual, fx: [{ kind: "desaturate" }] });
    const m = node.fx!.matrix;
    for (const row of [0, 1, 2]) {
      expect(m[row * 5]).toBeCloseTo(1 / 3);
      expect(m[row * 5 + 1]).toBeCloseTo(1 / 3);
      expect(m[row * 5 + 2]).toBeCloseTo(1 / 3);
    }
    backend.updateTokenFx(node, { ...base, visual: imageVisual, fx: [{ kind: "highlight", color: 0xffd400, strength: 0.4 }] });
    const h = node.fx!.matrix;
    expect(h[0]).toBeCloseTo(0.6); // scale: 1 - strength
    expect(h[4]).toBeCloseTo(0.4 * (0xff / 255)); // offset: strength × red channel
    expect(h[9]).toBeCloseTo(0.4 * (0xd4 / 255));
    expect(h[14]).toBeCloseTo(0); // blue channel of 0xffd400
  });

  test("alpha scales only the alpha-row diagonal, leaving R/G/B rows identity", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    backend.updateTokenFx(node, { ...base, visual: imageVisual, fx: [{ kind: "alpha", strength: 0.3 }] });
    const m = node.fx!.matrix;
    expect(m[0]).toBeCloseTo(1); // red row: identity
    expect(m[6]).toBeCloseTo(1); // green row: identity
    expect(m[12]).toBeCloseTo(1); // blue row: identity
    expect(m[18]).toBeCloseTo(0.3); // alpha row: scaled by strength
  });

  test("later entries transform the output of earlier ones (array order)", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    // Desaturate first, then a full-strength green tint: the composed green/blue diagonals
    // read (1/3, 0) — the tint scaling the desaturated mean — not the tint's own (1, 0).
    backend.updateTokenFx(node, { ...base, visual: imageVisual, fx: [{ kind: "desaturate" }, { kind: "tint", color: 0x00ff00, strength: 1 }] });
    const m = node.fx!.matrix;
    expect(m[0]).toBeCloseTo(0); // red row scaled to 0 by the full green tint
    expect(m[6]).toBeCloseTo(1 / 3); // green row keeps the desaturated mean of green
    expect(m[7]).toBeCloseTo(1 / 3); // green row keeps the desaturated mean of blue
    expect(m[12]).toBeCloseTo(0); // blue row scaled to 0
  });

  test("an unchanged fx key skips the rebuild; a changed one rebuilds the SAME filter instance in place", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    const spec = { ...base, visual: imageVisual, fx: [{ kind: "tint" as const, color: 0xff0000, strength: 0.5 }] };
    backend.updateTokenFx(node, spec);
    const fx = node.fx!;
    backend.updateTokenFx(node, { ...spec, fx: [{ kind: "tint" as const, color: 0xff0000, strength: 0.5 }] });
    expect(node.fx).toBe(fx); // memoized: same instance, no rebuild
    backend.updateTokenFx(node, { ...spec, fx: [{ kind: "tint" as const, color: 0x00ff00, strength: 0.5 }] });
    expect(node.fx).toBe(fx); // rebuilt in place, not swapped
    expect(fx.matrix[6]).toBeCloseTo(1);
    expect(fx.matrix[0]).toBeCloseTo(0.5);
  });

  test("an absent fx list destroys the filter, clears the slot, and drops the reference", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    backend.updateTokenFx(node, { ...base, visual: imageVisual, fx: [{ kind: "desaturate" }] });
    const fx = node.fx!;
    backend.updateTokenFx(node, { ...base, visual: imageVisual });
    expect(node.fx).toBeNull();
    expect(fx._destroyed).toBe(true);
    expect(node.visualContainer.filters).toEqual([]);
    // And a token that never had fx leaves no filter behind (the filters slot is never touched —
    // a fresh Container's `filters` getter reads `undefined`).
    const node2 = backend.createTokenNode("t2");
    backend.updateTokenFx(node2, { ...base, visual: imageVisual });
    expect(node2.fx).toBeNull();
    expect(node2.visualContainer.filters ?? []).toEqual([]);
  });

  test("removeToken destroys the fx filter (it is not a display-list child)", () => {
    const backend = headlessBackend();
    const internals = backend as unknown as PixiBackendTokenInternals;
    const node = internals.createTokenNode("t1");
    internals.updateTokenFx(node, { ...base, visual: imageVisual, fx: [{ kind: "desaturate" }] });
    const fx = node.fx!;
    backend.removeToken("t1");
    expect(fx._destroyed).toBe(true);
  });
});

interface VfxNodeLike {
  /** Mirror of `VfxRenderNode.visual` — read to assert the current frame. */
  visual: AnimatedSprite;
  /** Mirror of `VfxRenderNode.anim` — read to assert load state and per-frame timings. */
  anim: { frameMs: number[]; loop: boolean; elapsedMs: number; frameCount: number | null };
  /** Mirror of `VfxRenderNode.textureUrls` — read to assert texture-cache bookkeeping. */
  textureUrls: string[];
}

/** Reads the backend's private `vfxNodes` map (no public accessor exists; the tests pin the
 * playback state the backend actually drives).
 * @param backend A `PixiBackend`; only the private map is read.
 * @returns The live `vfxNodes` map. */
function vfxNodesOf(backend: PixiBackend): Map<string, VfxNodeLike> {
  return (backend as unknown as { vfxNodes: Map<string, VfxNodeLike> }).vfxNodes;
}

describe("PixiBackend VFX playback", () => {
  test("a spritesheet source loads the atlas image AND the sidecar JSON, honoring its per-frame durations", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    const sheetJson = {
      frames: {
        f0: { frame: { x: 0, y: 0, w: 1, h: 1 }, duration: 250 },
        f1: { frame: { x: 0, y: 0, w: 1, h: 1 } }, // no duration: the 100ms default applies
      },
      animations: { default: ["f0", "f1"] },
      meta: {},
    };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(sheetJson), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    backend.ensureLayers(["vfx"]);
    backend.setVfx("oneshot:1", {
      layer: "vfx", x: 0, y: 0, scale: 1, rotation: 0,
      source: { kind: "sheet", imageUrl: "/atlas.png", sheetUrl: "/atlas.json", animation: "default" },
      loop: true, anchor: "point",
    });
    await vi.waitFor(() => expect(vfxNodesOf(backend).get("oneshot:1")!.anim.frameCount).toBe(2));
    expect(loadSpy).toHaveBeenCalledWith({ src: "/atlas.png", parser: "loadTextures" });
    expect(fetchMock).toHaveBeenCalledWith("/atlas.json");
    const node = vfxNodesOf(backend).get("oneshot:1")!;
    expect(node.anim.frameMs).toEqual([250, 100]);
    // 150ms in: still frame 0 under the sidecar's 250ms first frame (the uniform 100ms
    // default would already have advanced to frame 1).
    backend.tickVfx(150, () => {});
    expect(node.visual.currentFrame).toBe(0);
    vi.unstubAllGlobals();
    loadSpy.mockRestore();
  });

  test("tickVfx advances the frame index by per-frame timings", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    backend.ensureLayers(["vfx"]);
    backend.setVfx("emitter:t1", {
      layer: "vfx", x: 0, y: 0, scale: 1, rotation: 0,
      source: { type: "sheet", url: "/fx.webp", rows: 1, cols: 2, frameMs: [100, 200] },
      loop: true, anchor: "token", token: "t1",
    });
    await vi.waitFor(() => expect(vfxNodesOf(backend).get("emitter:t1")!.anim.frameCount).toBe(2));
    const node = vfxNodesOf(backend).get("emitter:t1")!;
    backend.tickVfx(150, () => {});
    expect(node.visual.currentFrame).toBe(1);
    backend.tickVfx(150, () => {}); // 300ms: wraps to frame 0 of the 300ms loop
    expect(node.visual.currentFrame).toBe(0);
    loadSpy.mockRestore();
  });

  test("a completed non-looping node fires onDone exactly once, on the crossing tick only", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    backend.ensureLayers(["vfx"]);
    backend.setVfx("oneshot:1", {
      layer: "vfx", x: 0, y: 0, scale: 1, rotation: 0,
      source: { type: "sheet", url: "/fx.webp", rows: 1, cols: 2, frameMs: [100, 100] },
      loop: false, anchor: "point",
    });
    await vi.waitFor(() => expect(vfxNodesOf(backend).get("oneshot:1")!.anim.frameCount).toBe(2));
    const done: string[] = [];
    backend.tickVfx(150, (id) => done.push(id)); // 150ms < 200ms total: not yet
    expect(done).toEqual([]);
    backend.tickVfx(100, (id) => done.push(id)); // 250ms: crosses the 200ms total
    expect(done).toEqual(["oneshot:1"]);
    backend.tickVfx(100, (id) => done.push(id)); // already fired: no repeat
    expect(done).toEqual(["oneshot:1"]);
    loadSpy.mockRestore();
  });

  test("removeVfx destroys the node; an unknown id is a no-op", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    backend.ensureLayers(["vfx"]);
    backend.setVfx("oneshot:1", {
      layer: "vfx", x: 0, y: 0, scale: 1, rotation: 0,
      source: { type: "sheet", url: "/fx.webp", rows: 1, cols: 2 },
      loop: false, anchor: "point",
    });
    await vi.waitFor(() => expect(vfxNodesOf(backend).get("oneshot:1")!.anim.frameCount).toBe(2));
    backend.removeVfx("oneshot:1");
    expect(vfxNodesOf(backend).has("oneshot:1")).toBe(false);
    expect(() => backend.removeVfx("oneshot:nope")).not.toThrow();
    loadSpy.mockRestore();
  });

  test("a startAtEnd node loads already frozen at its final frame and never fires onDone", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    backend.ensureLayers(["vfx"]);
    backend.setVfx("emitter:t1", {
      layer: "vfx", x: 0, y: 0, scale: 1, rotation: 0,
      source: { type: "sheet", url: "/fx.webp", rows: 1, cols: 2, frameMs: [100, 100] },
      loop: false, anchor: "token", token: "t1", startAtEnd: true,
    });
    await vi.waitFor(() => expect(vfxNodesOf(backend).get("emitter:t1")!.anim.frameCount).toBe(2));
    const node = vfxNodesOf(backend).get("emitter:t1")!;
    // Born at the sequence's end: the LAST frame renders from the first tick, never a
    // play-through.
    expect(node.visual.currentFrame).toBe(1);
    const done: string[] = [];
    backend.tickVfx(500, (id) => done.push(id)); // far past the 200ms total: no completion
    expect(done).toEqual([]);
    expect(node.visual.currentFrame).toBe(1);
    loadSpy.mockRestore();
  });

  test("a failed sidecar fetch destroys the node and surfaces completion on the next tick", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    const fetchMock = vi.fn().mockResolvedValue(new Response("nope", { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    backend.ensureLayers(["vfx"]);
    backend.setVfx("oneshot:1", {
      layer: "vfx", x: 0, y: 0, scale: 1, rotation: 0,
      source: { kind: "sheet", imageUrl: "/atlas.png", sheetUrl: "/atlas.json", animation: "default" },
      loop: false, anchor: "point",
    });
    await vi.waitFor(() => expect(vfxNodesOf(backend).has("oneshot:1")).toBe(false));
    const done: string[] = [];
    backend.tickVfx(16, (id) => done.push(id));
    expect(done).toEqual(["oneshot:1"]); // the view drains its bookkeeping through this call
    backend.tickVfx(16, (id) => done.push(id));
    expect(done).toEqual(["oneshot:1"]); // drained once, not every tick
    vi.unstubAllGlobals();
    loadSpy.mockRestore();
  });

  test("a re-push without a tint clears the tint an earlier push assigned", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    backend.ensureLayers(["vfx"]);
    const spec = {
      layer: "vfx" as const, x: 0, y: 0, scale: 1, rotation: 0,
      source: { type: "sheet" as const, url: "/fx.webp", rows: 1, cols: 2 },
      loop: false, anchor: "point" as const,
    };
    backend.setVfx("oneshot:1", { ...spec, tint: 0xff0000 });
    expect(vfxNodesOf(backend).get("oneshot:1")!.visual.tint).toBe(0xff0000);
    backend.setVfx("oneshot:1", spec);
    expect(vfxNodesOf(backend).get("oneshot:1")!.visual.tint).toBe(0xffffff);
    loadSpy.mockRestore();
  });

  test("a same-source re-push with a flipped loop updates the flag WITHOUT reloading", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    backend.ensureLayers(["vfx"]);
    const spec = {
      layer: "vfx" as const, x: 0, y: 0, scale: 1, rotation: 0,
      source: { type: "sheet" as const, url: "/fx.webp", rows: 1, cols: 2 },
      loop: false, anchor: "point" as const,
    };
    backend.setVfx("emitter:t1", { ...spec, startAtEnd: true });
    await vi.waitFor(() => expect(vfxNodesOf(backend).get("emitter:t1")!.anim.frameCount).toBe(2));
    // A reduced-motion toggle-off re-pushes the same source with the loop restored: the flag
    // must land even though the source key is unchanged (a frozen emitter resumes looping).
    backend.setVfx("emitter:t1", { ...spec, loop: true });
    expect(vfxNodesOf(backend).get("emitter:t1")!.anim.loop).toBe(true);
    expect(loadSpy).toHaveBeenCalledTimes(1);
    loadSpy.mockRestore();
  });
});

describe("PixiBackend VFX texture budget", () => {
  /** Waits until `id`'s VFX render node has actually acquired a texture-cache reference — mirrors
   * `waitForTextureAcquired` above, for `vfxNodes` instead of `tokens`. */
  async function waitForVfxTextureAcquired(backend: PixiBackend, id: string): Promise<void> {
    await vi.waitFor(() => {
      expect(vfxNodesOf(backend).get(id)?.textureUrls.length).toBeGreaterThan(0);
    });
  }

  test("a removed VFX node's texture is unloaded once over budget", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    const unloadSpy = vi.spyOn(Assets, "unload").mockResolvedValue(undefined);
    backend.ensureLayers(["vfx"]);
    backend.setVfx("oneshot:1", {
      layer: "vfx", x: 0, y: 0, scale: 1, rotation: 0,
      source: { type: "sheet", url: "/vfx/gone", rows: 1, cols: 2 },
      loop: false, anchor: "point",
    });
    await waitForVfxTextureAcquired(backend, "oneshot:1");
    backend.removeVfx("oneshot:1");
    backend.setTextureBudget(0);
    backend.tickTokenAnimations(5_000);
    expect(unloadSpy).toHaveBeenCalledWith("/vfx/gone");
    loadSpy.mockRestore();
    unloadSpy.mockRestore();
  });

  test("a live VFX node's texture is never unloaded, however far over budget", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    const unloadSpy = vi.spyOn(Assets, "unload").mockResolvedValue(undefined);
    backend.ensureLayers(["vfx"]);
    backend.setVfx("emitter:t1", {
      layer: "vfx", x: 0, y: 0, scale: 1, rotation: 0,
      source: { type: "sheet", url: "/vfx/live", rows: 1, cols: 2 },
      loop: true, anchor: "token", token: "t1",
    });
    await waitForVfxTextureAcquired(backend, "emitter:t1");
    backend.setTextureBudget(0); // far below even a single texture's estimated size
    backend.tickTokenAnimations(5_000);
    expect(unloadSpy).not.toHaveBeenCalled();
    loadSpy.mockRestore();
    unloadSpy.mockRestore();
  });
});

describe("frame cap and render scale", () => {
  test("setFrameCap forwards to ticker.maxFPS (0 = uncapped)", () => {
    const app = fakeApp({ ticker: { maxFPS: 0, add: vi.fn(), remove: vi.fn() } });
    const backend = headlessBackend(app);
    backend.setFrameCap(30);
    expect((app as unknown as { ticker: { maxFPS: number } }).ticker.maxFPS).toBe(30);
    backend.setFrameCap(0);
    expect((app as unknown as { ticker: { maxFPS: number } }).ticker.maxFPS).toBe(0);
  });
  test("setRenderScale sets renderer.resolution to dpr*scale and calls resize", () => {
    const renderer = { resolution: 1, resize: vi.fn(), render: vi.fn() };
    const backend = headlessBackend(fakeApp({ renderer }));
    vi.stubGlobal("devicePixelRatio", 2);
    try {
      backend.setRenderScale(0.5);
      expect(renderer.resolution).toBe(1);
      expect(renderer.resize).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  test("render() calls renderer.render once with the stage", () => {
    const renderer = { resolution: 1, resize: vi.fn(), render: vi.fn() };
    const app = fakeApp({ renderer });
    const backend = headlessBackend(app);
    backend.render();
    expect(renderer.render).toHaveBeenCalledWith({ container: app.stage });

  });
});

describe("PixiBackend texture budget", () => {
  const base: Omit<TokenNodeSpec, "visual"> = { x: 0, y: 0, w: 100, h: 50, rotation: 0, borderColor: null, badges: [], shape: "square", perceived: false };

  /** Advances the sweep-interval accumulator past its threshold in one call — the sweep is
   * driven off the same `tickTokenAnimations` call `RenderEngine` already makes every frame,
   * throttled internally so a real session doesn't re-run eviction 60x/s. */
  const SWEEP_INTERVAL_MS = 5_000;

  /** Waits until `id`'s render node has actually acquired a texture-cache reference — a load
   * spy having been CALLED only proves the request started; the texture is applied (and the
   * cache entry created) one microtask hop later, in the load's own `.then()`. Reading the
   * private `tokens` map (no public accessor exists) is what makes the wait precise instead of
   * timing-fragile.
   * @param backend The backend under test.
   * @param id The token id whose texture acquisition to await.
   */
  async function waitForTextureAcquired(backend: PixiBackend, id: string): Promise<void> {
    await vi.waitFor(() => {
      const node = (backend as unknown as { tokens: Map<string, { textureUrls: string[] }> }).tokens.get(id);
      expect(node?.textureUrls.length).toBeGreaterThan(0);
    });
  }

  test("never unloads a texture a live token still references, however far over budget", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    const unloadSpy = vi.spyOn(Assets, "unload").mockResolvedValue(undefined);
    backend.setToken("t1", { ...base, visual: { kind: "image", url: "/tex/live" } });
    await waitForTextureAcquired(backend, "t1");
    backend.setTextureBudget(0); // far below even a single texture's estimated size
    backend.tickTokenAnimations(SWEEP_INTERVAL_MS);
    expect(unloadSpy).not.toHaveBeenCalled();
    loadSpy.mockRestore();
    unloadSpy.mockRestore();
  });

  test("a texture reporting a non-finite width still contributes a finite, budget-comparable byte estimate", async () => {
    // A NaN dimension must fail closed to the fixed minimum estimate (1) rather than propagating
    // through Math.max, which would poison TextureCacheManager.totalBytes()'s running sum for
    // every entry, not just this one.
    // A real Texture.EMPTY clone (so Sprite's texture setter still finds every property/method it
    // needs) with width/height overridden as own properties shadowing the class's getters.
    const nanTexture = Object.create(Texture.EMPTY) as typeof Texture.EMPTY;
    Object.defineProperty(nanTexture, "width", { value: Number.NaN, configurable: true });
    Object.defineProperty(nanTexture, "height", { value: 10, configurable: true });
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(nanTexture as never);
    const backend = headlessBackend();
    backend.setToken("t1", { ...base, visual: { kind: "image", url: "/tex/nan-width" } });
    await waitForTextureAcquired(backend, "t1");
    const cache = (backend as unknown as { textureCache: TextureCacheManager }).textureCache;
    expect(Number.isFinite(cache.totalBytes())).toBe(true);
    expect(cache.totalBytes()).toBe(1 * 10 * 4); // width floors to 1, height stays 10
    loadSpy.mockRestore();
  });

  test("unloads a texture once its token is removed and the budget is exceeded", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    const unloadSpy = vi.spyOn(Assets, "unload").mockResolvedValue(undefined);
    backend.setToken("t1", { ...base, visual: { kind: "image", url: "/tex/gone" } });
    await waitForTextureAcquired(backend, "t1");
    backend.removeToken("t1");
    backend.setTextureBudget(0);
    backend.tickTokenAnimations(SWEEP_INTERVAL_MS);
    expect(unloadSpy).toHaveBeenCalledWith("/tex/gone");
    loadSpy.mockRestore();
    unloadSpy.mockRestore();
  });

  test("does not unload a removed token's texture while still within budget", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    const unloadSpy = vi.spyOn(Assets, "unload").mockResolvedValue(undefined);
    backend.setToken("t1", { ...base, visual: { kind: "image", url: "/tex/kept" } });
    await waitForTextureAcquired(backend, "t1");
    backend.removeToken("t1");
    backend.setTextureBudget(1024 * 1024 * 1024); // 1 GiB — a 1x1 stub texture fits comfortably
    backend.tickTokenAnimations(SWEEP_INTERVAL_MS);
    expect(unloadSpy).not.toHaveBeenCalled();
    loadSpy.mockRestore();
    unloadSpy.mockRestore();
  });

  test("the sweep is throttled: a burst of small ticks under the interval never sweeps", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    const unloadSpy = vi.spyOn(Assets, "unload").mockResolvedValue(undefined);
    backend.setToken("t1", { ...base, visual: { kind: "image", url: "/tex/throttled" } });
    await waitForTextureAcquired(backend, "t1");
    backend.removeToken("t1");
    backend.setTextureBudget(0);
    for (let i = 0; i < 10; i++) backend.tickTokenAnimations(16); // 160ms total, well under the interval
    expect(unloadSpy).not.toHaveBeenCalled();
    loadSpy.mockRestore();
    unloadSpy.mockRestore();
  });

  test("an in-flight load can never be evicted: it is untracked until it resolves", () => {
    const backend = headlessBackend();
    const unloadSpy = vi.spyOn(Assets, "unload").mockResolvedValue(undefined);
    const loadSpy = vi.spyOn(Assets, "load").mockReturnValue(new Promise(() => {})); // never resolves
    backend.setToken("t1", { ...base, visual: { kind: "image", url: "/tex/pending" } });
    backend.setTextureBudget(0);
    backend.tickTokenAnimations(SWEEP_INTERVAL_MS);
    expect(unloadSpy).not.toHaveBeenCalled();
    loadSpy.mockRestore();
    unloadSpy.mockRestore();
  });

  test("a reload reusing an already-held url is TOUCHED, not re-acquired — a second load resolving with an overlapping URL set leaves the count at 1 after removeToken", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    const unloadSpy = vi.spyOn(Assets, "unload").mockResolvedValue(undefined);
    const cache = (backend as unknown as { textureCache: TextureCacheManager }).textureCache;
    const acquireSpy = vi.spyOn(cache, "acquire");
    const touchSpy = vi.spyOn(cache, "touch");
    const animatedVisual = (fps: number): TokenNodeSpec["visual"] => ({
      kind: "animated",
      source: { type: "frames", urls: ["/tex/shared"] },
      fps,
      loop: true,
    });
    backend.setToken("t1", { ...base, visual: animatedVisual(2) });
    await waitForTextureAcquired(backend, "t1");
    expect(acquireSpy).toHaveBeenCalledTimes(1);
    // Same url, different fps: a new `visualSourceKey` (so a new load fires) resolving to the
    // SAME url set the node already holds a reference for.
    backend.setToken("t1", { ...base, visual: animatedVisual(4) });
    await vi.waitFor(() => expect(loadSpy).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(touchSpy).toHaveBeenCalledWith("/tex/shared", expect.any(Number)));
    expect(acquireSpy).toHaveBeenCalledTimes(1); // still exactly one acquire — the reload only touched
    backend.removeToken("t1");
    backend.setTextureBudget(0);
    backend.tickTokenAnimations(SWEEP_INTERVAL_MS);
    expect(unloadSpy).toHaveBeenCalledWith("/tex/shared");
    loadSpy.mockRestore();
    unloadSpy.mockRestore();
  });

  test("a background load superseded before it resolves is still fed into the cache, so a later sweep can evict it", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load");
    const unloadSpy = vi.spyOn(Assets, "unload").mockResolvedValue(undefined);
    let resolveFirst!: (t: typeof Texture.EMPTY) => void;
    loadSpy.mockReturnValueOnce(new Promise((r) => (resolveFirst = r)) as never);
    loadSpy.mockResolvedValueOnce(Texture.EMPTY as never);
    backend.setBackground({ url: "/bg/superseded" });
    backend.setBackground({ url: "/bg/current" }); // supersedes the first load before it resolves
    await vi.waitFor(() => {
      const bgUrl = (backend as unknown as { backgroundTextureUrl: string | null }).backgroundTextureUrl;
      expect(bgUrl).toBe("/bg/current");
    });
    resolveFirst(Texture.EMPTY);
    await vi.waitFor(() => {
      const cache = (backend as unknown as { textureCache: TextureCacheManager }).textureCache;
      expect(cache.has("/bg/superseded")).toBe(true);
    });
    backend.setTextureBudget(0);
    backend.tickTokenAnimations(SWEEP_INTERVAL_MS);
    expect(unloadSpy).toHaveBeenCalledWith("/bg/superseded");
    loadSpy.mockRestore();
    unloadSpy.mockRestore();
  });

  test("a token visual load superseded before it resolves is still fed into the cache, so a later sweep can evict it", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load");
    const unloadSpy = vi.spyOn(Assets, "unload").mockResolvedValue(undefined);
    let resolveFirst!: (t: typeof Texture.EMPTY) => void;
    loadSpy.mockReturnValueOnce(new Promise((r) => (resolveFirst = r)) as never);
    loadSpy.mockResolvedValueOnce(Texture.EMPTY as never);
    backend.setToken("t1", { ...base, visual: { kind: "image", url: "/tex/superseded" } });
    backend.setToken("t1", { ...base, visual: { kind: "image", url: "/tex/current" } }); // supersedes before resolve
    await waitForTextureAcquired(backend, "t1");
    resolveFirst(Texture.EMPTY);
    await vi.waitFor(() => {
      const cache = (backend as unknown as { textureCache: TextureCacheManager }).textureCache;
      expect(cache.has("/tex/superseded")).toBe(true);
    });
    backend.setTextureBudget(0);
    backend.tickTokenAnimations(SWEEP_INTERVAL_MS);
    expect(unloadSpy).toHaveBeenCalledWith("/tex/superseded");
    loadSpy.mockRestore();
    unloadSpy.mockRestore();
  });

  test("an ANIMATED token visual load superseded before it resolves is still fed into the cache, so a later sweep can evict it", async () => {
    // Mirrors the image-branch test above: `loadAssetTexture` registers every url it loads with
    // `TextureCacheManager` at load completion, regardless of what the caller does with the
    // result — so a lost-race frame texture (`updateTokenVisual`'s animated arm, via
    // `loadAnimatedTextures`) is already tracked and sweep-eligible with no per-site bookkeeping.
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load");
    const unloadSpy = vi.spyOn(Assets, "unload").mockResolvedValue(undefined);
    let resolveFirst!: (t: typeof Texture.EMPTY) => void;
    loadSpy.mockReturnValueOnce(new Promise((r) => (resolveFirst = r)) as never);
    loadSpy.mockResolvedValueOnce(Texture.EMPTY as never);
    const animatedVisual = (url: string): TokenNodeSpec["visual"] => ({
      kind: "animated",
      source: { type: "frames", urls: [url] },
      fps: 2,
      loop: true,
    });
    backend.setToken("t1", { ...base, visual: animatedVisual("/tex/anim-superseded") });
    backend.setToken("t1", { ...base, visual: animatedVisual("/tex/anim-current") }); // supersedes before resolve
    await waitForTextureAcquired(backend, "t1");
    resolveFirst(Texture.EMPTY);
    await vi.waitFor(() => {
      const cache = (backend as unknown as { textureCache: TextureCacheManager }).textureCache;
      expect(cache.has("/tex/anim-superseded")).toBe(true);
    });
    backend.setTextureBudget(0);
    backend.tickTokenAnimations(SWEEP_INTERVAL_MS);
    expect(unloadSpy).toHaveBeenCalledWith("/tex/anim-superseded");
    loadSpy.mockRestore();
    unloadSpy.mockRestore();
  });

  test("a VFX sheet+sidecar load superseded before it resolves is still fed into the cache, so a later sweep can evict it", async () => {
    // Same loader-owned-registration shape as the token/background tests above, exercised
    // through `setVfx`'s `imageUrl` (spritesheet + JSON sidecar) branch: this branch has no
    // per-site acquire/release compensation of its own — `loadAssetTexture` (the one loader
    // every branch goes through) registers the atlas url on load completion regardless of
    // whether this branch's own stale-guard discards the result.
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load");
    const unloadSpy = vi.spyOn(Assets, "unload").mockResolvedValue(undefined);
    let resolveFirst!: (t: typeof Texture.EMPTY) => void;
    loadSpy.mockReturnValueOnce(new Promise((r) => (resolveFirst = r)) as never);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ frames: {}, animations: { play: [] }, meta: { size: { w: 1, h: 1 }, scale: "1" } }),
    } as never);
    backend.setVfx("oneshot:1", {
      layer: "vfx", x: 0, y: 0, scale: 1, rotation: 0,
      source: { kind: "sheet", imageUrl: "/tex/vfx-superseded", sheetUrl: "/sidecar.json", animation: "play" },
      loop: false, anchor: "point",
    });
    backend.removeVfx("oneshot:1"); // supersedes before the imageUrl load resolves
    resolveFirst(Texture.EMPTY);
    await vi.waitFor(() => {
      const cache = (backend as unknown as { textureCache: TextureCacheManager }).textureCache;
      expect(cache.has("/tex/vfx-superseded")).toBe(true);
    });
    backend.setTextureBudget(0);
    backend.tickTokenAnimations(SWEEP_INTERVAL_MS);
    expect(unloadSpy).toHaveBeenCalledWith("/tex/vfx-superseded");
    loadSpy.mockRestore();
    unloadSpy.mockRestore();
    fetchSpy.mockRestore();
  });

  test("a NEW caller that loads and discards a texture through the loader directly still leaves it evictable — the registration duty lives in the loader, not in any current or future call site", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    const unloadSpy = vi.spyOn(Assets, "unload").mockResolvedValue(undefined);
    // A hypothetical caller with no acquire/release of its own — it drives the private loader
    // seam directly and discards the result immediately.
    const loader = backend as unknown as { loadAssetTexture(url: string): Promise<unknown> };
    await loader.loadAssetTexture("/tex/loaded-and-discarded");
    const cache = (backend as unknown as { textureCache: TextureCacheManager }).textureCache;
    expect(cache.has("/tex/loaded-and-discarded")).toBe(true);
    backend.setTextureBudget(0);
    backend.tickTokenAnimations(SWEEP_INTERVAL_MS);
    expect(unloadSpy).toHaveBeenCalledWith("/tex/loaded-and-discarded");
    loadSpy.mockRestore();
    unloadSpy.mockRestore();
  });

  test("a sweep landing while a texture's load is still in flight never evicts it, even at refCount 0 and over budget", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load");
    const unloadSpy = vi.spyOn(Assets, "unload").mockResolvedValue(undefined);
    let resolveLoad!: (t: typeof Texture.EMPTY) => void;
    loadSpy.mockReturnValueOnce(new Promise((r) => (resolveLoad = r)) as never);
    const loader = backend as unknown as { loadAssetTexture(url: string): Promise<unknown> };
    const pending = loader.loadAssetTexture("/tex/in-flight");
    // The load has started but not yet resolved: `beginLoad` has fired, `register` has not.
    // A sweep landing in this exact window must not be able to unload the url once it lands
    // (there is nothing to unload yet, but nothing must misfire either).
    backend.setTextureBudget(0);
    backend.tickTokenAnimations(SWEEP_INTERVAL_MS);
    expect(unloadSpy).not.toHaveBeenCalled();
    resolveLoad(Texture.EMPTY);
    await pending;
    const cache = (backend as unknown as { textureCache: TextureCacheManager }).textureCache;
    expect(cache.has("/tex/in-flight")).toBe(true);
    // Now unreferenced and load-complete: the NEXT sweep (past the throttle interval again) may
    // evict it.
    backend.tickTokenAnimations(SWEEP_INTERVAL_MS);
    expect(unloadSpy).toHaveBeenCalledWith("/tex/in-flight");
    loadSpy.mockRestore();
    unloadSpy.mockRestore();
  });
});

describe("PixiBackend.drawRulers", () => {
  /** The backend's remote-ruler overlay `Graphics`. */
  function rulerLayer(backend: PixiBackend): Graphics {
    return (backend as unknown as { rulerGraphics: Graphics }).rulerGraphics;
  }

  test("a polyline ruler paints its extent, a lone vertex paints a dot, and an empty list clears the overlay", () => {
    const backend = headlessBackend();
    const layer = rulerLayer(backend);

    backend.drawRulers([{ user: "a", origin: "o1", points: [[0, 0], [100, 0]], color: 0x4fc3f7 }]);
    // `getLocalBounds` returns a shared object, so each reading is copied out at once.
    const lineWidth = layer.getLocalBounds().width;
    expect(lineWidth).toBeGreaterThanOrEqual(100);

    backend.drawRulers([{ user: "a", origin: "o1", points: [[40, 40]], color: 0x4fc3f7 }]);
    const dotWidth = layer.getLocalBounds().width;
    expect(dotWidth).toBeGreaterThan(0);
    expect(dotWidth).toBeLessThan(lineWidth);

    backend.drawRulers([]);
    expect(layer.getLocalBounds().width).toBe(0);
  });

  test("every sender's ruler is painted in the same pass, not only the last", () => {
    const backend = headlessBackend();
    backend.drawRulers([
      { user: "a", origin: "o1", points: [[0, 0], [10, 0]], color: 0x4fc3f7 },
      { user: "b", origin: "o2", points: [[500, 500], [510, 500]], color: 0xba68c8 },
    ]);
    const { width, height } = rulerLayer(backend).getLocalBounds();
    expect(width).toBeGreaterThanOrEqual(510);
    expect(height).toBeGreaterThanOrEqual(500);
  });
});

describe("PixiBackend.drawEmotes", () => {
  test("a \"caption\"-kind overlay's Text node is configured to word-wrap, centered, at the shared wrap width", () => {
    const backend = headlessBackend();
    backend.drawEmotes([{ x: 0, y: 0, emote: "A very long region-triggered scrolling-text overlay line that must wrap.", kind: "caption", alpha: 1 }]);
    const layer = (backend as unknown as { emoteLayer: Container }).emoteLayer;
    expect(layer.children).toHaveLength(1);
    const text = layer.children[0] as Text;
    // Pins the exact style configuration, not just visual output — a mutation removing
    // `wordWrap: true` (or `wordWrapWidth`) leaves this failing since PixiJS's default style
    // has `wordWrap: false`, which this assertion would then catch immediately.
    expect(text.style.wordWrap).toBe(true);
    expect(text.style.wordWrapWidth).toBeGreaterThan(0);
    expect(text.style.align).toBe("center");
    // Pinned exactly, not merely "smaller than the glyph size": the height budget in
    // `MAX_OVERLAY_DISPLAY_CHARS`'s doc is derived from this exact value together with
    // `EMOTE_WRAP_WIDTH`, so any other value silently invalidates that derivation.
    expect(text.style.fontSize).toBe(20);
    // A run with no whitespace must still wrap rather than extend past the wrap width.
    expect(text.style.breakWords).toBe(true);
  });

  test("a \"glyph\"-kind overlay's Text node is NEVER word-wrapped and keeps the original 48-unit font size", () => {
    const backend = headlessBackend();
    backend.drawEmotes([{ x: 0, y: 0, emote: "😀", kind: "glyph", alpha: 1 }]);
    const layer = (backend as unknown as { emoteLayer: Container }).emoteLayer;
    const text = layer.children[0] as Text;
    // A player's short emoji cluster must render exactly as it always has — no wrapping.
    // Mutation: applying the caption's wrap style unconditionally (regardless of `kind`) would
    // flip `wordWrap` to `true` here and fail this assertion.
    expect(text.style.wordWrap).toBe(false);
    expect(text.style.fontSize).toBe(48);
  });

  test("every overlay kind anchors bottom-center so a multi-line block grows upward from the token's top edge", () => {
    const backend = headlessBackend();
    backend.drawEmotes([
      { x: 10, y: 20, emote: "😀", kind: "glyph", alpha: 1 },
      { x: 30, y: 40, emote: "A caption.", kind: "caption", alpha: 1 },
    ]);
    const layer = (backend as unknown as { emoteLayer: Container }).emoteLayer;
    for (const child of layer.children as Text[]) {
      // Mutation: setting the anchor to `(0.5, 0.5)` here fails this assertion — the block's
      // BOTTOM, not its center, sits at the token's recorded top-edge y, so a block whose
      // height varies grows upward instead of spreading down over the token.
      expect(child.anchor.x).toBeCloseTo(0.5);
      expect(child.anchor.y).toBeCloseTo(1);
    }
  });
});

describe("PixiBackend.updateTokenPlate", () => {
  const base: TokenNodeSpec = { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: { kind: "image", url: "https://example.test/t.png" } as never, borderColor: null, badges: [], shape: "square", perceived: false };
  const plateOf = (node: TokenNodeLike): Container | null => (node as unknown as { plate: Container | null }).plate;
  // Text width needs a canvas to measure; the node environment has none, so every string measures 8 units per character.
  beforeEach(() => {
    vi.spyOn(CanvasTextMetrics, "measureText").mockImplementation(
      (text) => ({ width: text.length * 8, height: 20, lines: [text], lineWidths: [text.length * 8], lineHeight: 20, maxLineWidth: text.length * 8, fontProperties: { ascent: 16, descent: 4, fontSize: 20 } }) as unknown as CanvasTextMetrics,
    );
  });
  afterEach(() => vi.restoreAllMocks());
  const callPlate = (backend: unknown, node: TokenNodeLike, spec: TokenNodeSpec): void =>
    (backend as { updateTokenPlate(n: TokenNodeLike, s: TokenNodeSpec): void }).updateTokenPlate(node, spec);

  test("a spec with a nameplate and two bars draws a backdrop pill, the text, and a track plus label per bar", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    callPlate(backend, node, { ...base, nameplate: "Goblin", bars: [{ label: "HP", fraction: 0.5, color: 0xff0000 }, { label: "MP", fraction: 0, color: 0x0000ff }] });
    const plate = plateOf(node)!;
    expect(plate.parent).toBe(node.container);
    expect(plate.children).toHaveLength(6);
    expect(pathActions(plate.children[0] as unknown as GraphicsInstructionLog)).toContain("roundRect");
    expect((plate.children[1] as Text).text).toBe("Goblin");
    expect((plate.children[1] as Text).anchor.y).toBeCloseTo(1);
    // The first bar's fill is the track plus one fill rect; the empty bar draws the track only.
    expect(pathActions(plate.children[2] as unknown as GraphicsInstructionLog).filter((a) => a === "rect")).toHaveLength(2);
    expect(pathActions(plate.children[4] as unknown as GraphicsInstructionLog).filter((a) => a === "rect")).toHaveLength(1);
  });

  test("the drawn pill and the exported clearance agree", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    callPlate(backend, node, { ...base, nameplate: "Goblin" });
    const plate = plateOf(node)!;
    const [, y, , height] = roundRectData(plate.children[0] as unknown as GraphicsInstructionLog);
    expect(height + NAMEPLATE_GAP).toBeCloseTo(nameplateClearance(base.w, base.h));
    expect(y + height).toBeCloseTo(-base.h / 2 - NAMEPLATE_GAP);
  });

  test("an unchanged spec keeps the same container; a changed one rebuilds it; absent plates destroy it", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    const spec = { ...base, nameplate: "Goblin" };
    callPlate(backend, node, spec);
    const first = plateOf(node)!;
    callPlate(backend, node, { ...spec });
    expect(plateOf(node)).toBe(first);
    callPlate(backend, node, { ...spec, nameplate: "Orc" });
    expect(plateOf(node)).not.toBe(first);
    expect(first.destroyed).toBe(true);
    const second = plateOf(node)!;
    callPlate(backend, node, base);
    expect(plateOf(node)).toBeNull();
    expect(second.destroyed).toBe(true);
  });

  test("a token that never had a plate leaves nothing behind", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    callPlate(backend, node, base);
    expect(plateOf(node)).toBeNull();
  });
});

describe("PixiBackend.setContentChangedListener", () => {
  const base: Omit<TokenNodeSpec, "visual"> = { x: 0, y: 0, w: 100, h: 50, rotation: 0, borderColor: null, badges: [], shape: "square", perceived: false };

  test("a background texture that resolves signals a content change once its sprite is attached", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    const listener = vi.fn();
    backend.setContentChangedListener(listener);
    backend.ensureLayers(["background"]);
    backend.setBackground({ url: "/bg/map" });
    expect(listener).not.toHaveBeenCalled(); // the load is still in flight
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
    loadSpy.mockRestore();
  });

  test("a background load that yields no texture, or loses the supersession race, signals nothing", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load");
    let resolveFirst!: (t: typeof Texture.EMPTY) => void;
    loadSpy.mockReturnValueOnce(new Promise((r) => (resolveFirst = r)) as never);
    loadSpy.mockRejectedValueOnce(new Error("decode failed"));
    const listener = vi.fn();
    backend.setContentChangedListener(listener);
    backend.ensureLayers(["background"]);
    backend.setBackground({ url: "/bg/superseded" });
    backend.setBackground({ url: "/bg/broken" }); // supersedes the first; itself resolves null
    await vi.waitFor(() => expect(loadSpy).toHaveBeenCalledTimes(2));
    resolveFirst(Texture.EMPTY);
    await vi.waitFor(() => {
      const cache = (backend as unknown as { textureCache: TextureCacheManager }).textureCache;
      expect(cache.has("/bg/superseded")).toBe(true);
    });
    expect(listener).not.toHaveBeenCalled();
    loadSpy.mockRestore();
  });

  test("clearing the background while its load is in flight leaves no sprite once the load resolves", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load");
    let resolveLoad!: (t: typeof Texture.EMPTY) => void;
    loadSpy.mockReturnValueOnce(new Promise((r) => (resolveLoad = r)) as never);
    const listener = vi.fn();
    backend.setContentChangedListener(listener);
    backend.ensureLayers(["background"]);
    const internals = backend as unknown as {
      background: unknown;
      textureCache: TextureCacheManager;
      layers: Map<string, { children: unknown[] }>;
    };
    backend.setBackground({ url: "/bg/cleared" });
    backend.setBackground(null);
    resolveLoad(Texture.EMPTY);
    await vi.waitFor(() => expect(internals.textureCache.has("/bg/cleared")).toBe(true));
    expect(internals.background).toBeNull();
    expect(internals.layers.get("background")?.children).toHaveLength(0);
    expect(listener).not.toHaveBeenCalled();
    loadSpy.mockRestore();
  });

  test("a background load that yields no texture clears the previous background and signals once", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load");
    loadSpy.mockResolvedValueOnce(Texture.EMPTY as never);
    loadSpy.mockRejectedValueOnce(new Error("decode failed"));
    const listener = vi.fn();
    backend.setContentChangedListener(listener);
    backend.ensureLayers(["background"]);
    const internals = backend as unknown as { background: unknown };
    backend.setBackground({ url: "/bg/a" });
    await vi.waitFor(() => expect(internals.background).not.toBeNull());
    listener.mockClear();
    backend.setBackground({ url: "/bg/b" }); // resolves null
    await vi.waitFor(() => expect(internals.background).toBeNull());
    expect(listener).toHaveBeenCalledTimes(1);
    loadSpy.mockRestore();
  });

  test("an image token visual that resolves signals a content change", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    const listener = vi.fn();
    backend.setContentChangedListener(listener);
    backend.setToken("t1", { ...base, visual: { kind: "image", url: "/tex/art" } });
    expect(listener).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
    loadSpy.mockRestore();
  });

  test("an image token visual replaced before its load resolves signals only for the surviving load", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load");
    let resolveFirst!: (t: typeof Texture.EMPTY) => void;
    loadSpy.mockReturnValueOnce(new Promise((r) => (resolveFirst = r)) as never);
    loadSpy.mockResolvedValueOnce(Texture.EMPTY as never);
    const listener = vi.fn();
    backend.setContentChangedListener(listener);
    backend.setToken("t1", { ...base, visual: { kind: "image", url: "/tex/old" } });
    backend.setToken("t1", { ...base, visual: { kind: "image", url: "/tex/new" } });
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
    resolveFirst(Texture.EMPTY);
    await vi.waitFor(() => {
      const cache = (backend as unknown as { textureCache: TextureCacheManager }).textureCache;
      expect(cache.has("/tex/old")).toBe(true);
    });
    expect(listener).toHaveBeenCalledTimes(1);
    loadSpy.mockRestore();
  });

  test("an animated token visual whose frames resolve signals a content change", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    const listener = vi.fn();
    backend.setContentChangedListener(listener);
    backend.setToken("t1", { ...base, visual: { kind: "animated", source: { type: "frames", urls: ["/tex/f0"] }, fps: 4, loop: true } });
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
    loadSpy.mockRestore();
  });

  test("a vfx spritesheet whose frames attach signals a content change", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    const sheetJson = { frames: { f0: { frame: { x: 0, y: 0, w: 1, h: 1 } } }, animations: { default: ["f0"] }, meta: {} };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(sheetJson), { status: 200 })));
    const listener = vi.fn();
    backend.setContentChangedListener(listener);
    backend.ensureLayers(["vfx"]);
    backend.setVfx("oneshot:1", {
      layer: "vfx", x: 0, y: 0, scale: 1, rotation: 0,
      source: { kind: "sheet", imageUrl: "/atlas.png", sheetUrl: "/atlas.json", animation: "default" },
      loop: true, anchor: "point",
    });
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
    vi.unstubAllGlobals();
    loadSpy.mockRestore();
  });

  test("a vfx frames source whose textures attach signals a content change", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    const listener = vi.fn();
    backend.setContentChangedListener(listener);
    backend.ensureLayers(["vfx"]);
    backend.setVfx("oneshot:2", {
      layer: "vfx", x: 0, y: 0, scale: 1, rotation: 0,
      source: { type: "frames", urls: ["/tex/f0"] },
      loop: true, anchor: "point",
    });
    expect(listener).not.toHaveBeenCalled(); // the load is still in flight
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
    loadSpy.mockRestore();
  });

  test("a backend with no listener set resolves its loads without error", async () => {
    const backend = headlessBackend();
    const loadSpy = vi.spyOn(Assets, "load").mockResolvedValue(Texture.EMPTY as never);
    backend.ensureLayers(["background"]);
    backend.setBackground({ url: "/bg/map" });
    await vi.waitFor(() => {
      const bgUrl = (backend as unknown as { backgroundTextureUrl: string | null }).backgroundTextureUrl;
      expect(bgUrl).toBe("/bg/map");
    });
    loadSpy.mockRestore();
  });
});

describe("PixiBackend default token image", () => {
  const base: Omit<TokenNodeSpec, "visual"> = { x: 0, y: 0, w: 100, h: 50, rotation: 0, borderColor: null, badges: [], shape: "square", perceived: false };
  const ART = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" fill="currentColor"><circle cx="128" cy="128" r="64"/></svg>';
  /** A backend that has been handed the default token image, as `RenderEngine` does. */
  const artBackend = (): PixiBackendTokenInternals => {
    const backend = headlessBackend();
    backend.setDefaultTokenArt(ART);
    return backend as unknown as PixiBackendTokenInternals;
  };
  const withArt = (color: number): TokenNodeSpec => ({ ...base, visual: { kind: "generated", crop: "circle", defaultArt: { key: "sc-default-token", color } } });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("draws the supplied icon in the given colour, centred at 60% of the smaller extent", () => {
    const svg = vi.spyOn(Graphics.prototype, "svg").mockImplementation(function (this: Graphics) { return this; });
    const backend = artBackend();
    const node = backend.createTokenNode("t1");
    backend.updateTokenGeneratedFrame(node, withArt(0x112233));
    const glyph = node.generated!.glyph!;
    expect(svg).toHaveBeenCalledTimes(1);
    const markup = svg.mock.calls[0][0];
    expect(markup).toContain(ART.slice(0, 40));
    expect(markup).toContain("#112233");
    expect(markup).not.toContain("currentColor");
    // 0.6 * min(100, 50) = 30 box units over a 256-unit icon.
    expect(glyph.graphics.scale.x).toBeCloseTo(30 / 256);
    expect(glyph.graphics.position.x).toBeCloseTo(-15);
    // Above the decorative ring, below the faction border.
    expect(node.visualContainer.children.indexOf(glyph.graphics)).toBe(node.visualContainer.children.indexOf(node.generated!.ring as unknown as Container) + 1);
  });

  test("a size-only re-push rescales without reparsing; a colour change rebuilds", () => {
    const svg = vi.spyOn(Graphics.prototype, "svg").mockImplementation(function (this: Graphics) { return this; });
    const backend = artBackend();
    const node = backend.createTokenNode("t1");
    backend.updateTokenGeneratedFrame(node, withArt(0x112233));
    backend.updateTokenGeneratedFrame(node, { ...withArt(0x112233), w: 200, h: 200 });
    expect(svg).toHaveBeenCalledTimes(1);
    expect(node.generated!.glyph!.graphics.scale.x).toBeCloseTo(120 / 256);
    backend.updateTokenGeneratedFrame(node, withArt(0x445566));
    expect(svg).toHaveBeenCalledTimes(2);
  });

  test("draws no glyph until the host supplies the art", () => {
    const svg = vi.spyOn(Graphics.prototype, "svg").mockImplementation(function (this: Graphics) { return this; });
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    backend.updateTokenGeneratedFrame(node, withArt(0x112233));
    expect(svg).not.toHaveBeenCalled();
    expect(node.generated!.glyph).toBeNull();
  });

  test("a frame without defaultArt carries no glyph", () => {
    vi.spyOn(Graphics.prototype, "svg").mockImplementation(function (this: Graphics) { return this; });
    const backend = artBackend();
    const node = backend.createTokenNode("t1");
    backend.updateTokenGeneratedFrame(node, withArt(0x112233));
    backend.updateTokenGeneratedFrame(node, { ...base, visual: { kind: "generated", crop: "circle" } });
    expect(node.generated!.glyph).toBeNull();
  });
});

describe("PixiBackend failed token picture", () => {
  const ART = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" fill="currentColor"><circle cx="128" cy="128" r="64"/></svg>';
  const fallbackVisual: TokenNodeSpec["visual"] = {
    kind: "generated",
    crop: "circle",
    background: { color: 0x6b6b6b },
    border: { color: 0x2b2b2b, width: 0.06 },
    defaultArt: { key: "sc-default-token", color: 0x2b2b2b },
  };
  const failing: TokenNodeSpec = {
    x: 0, y: 0, w: 100, h: 50, rotation: 0,
    visual: { kind: "image", url: "/api/assets/missing" },
    fallbackVisual,
    borderColor: null, badges: [], shape: "square", perceived: false,
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The backend's render node for token `id`. */
  const nodeOf = (backend: PixiBackend, id: string) => (backend as unknown as { tokens: Map<string, ReturnType<PixiBackendTokenInternals["createTokenNode"]>> }).tokens.get(id)!;

  test("a picture that fails to load draws the same silhouette and default image as a token with no picture", async () => {
    vi.spyOn(Assets, "load").mockRejectedValue(new Error("404"));
    const svg = vi.spyOn(Graphics.prototype, "svg").mockImplementation(function (this: Graphics) { return this; });
    const backend = headlessBackend();
    backend.setDefaultTokenArt(ART);
    backend.setToken("t1", failing);
    const node = nodeOf(backend, "t1");
    expect(node.generated).toBeNull();
    await vi.waitFor(() => expect(node.generated?.glyph).toBeTruthy());
    expect(svg).toHaveBeenCalledTimes(1);
    expect(svg.mock.calls[0][0]).toContain("#2b2b2b");
    expect(styleOf(node.generated!.ring, "stroke")?.color).toBe(0x2b2b2b);
    expect(styleOf(node.generated!.background, "fill")?.color).toBe(0x6b6b6b);
  });

  test("a later push of the same failed picture keeps the fallback, at the new size", async () => {
    vi.spyOn(Assets, "load").mockRejectedValue(new Error("404"));
    vi.spyOn(Graphics.prototype, "svg").mockImplementation(function (this: Graphics) { return this; });
    const backend = headlessBackend();
    backend.setDefaultTokenArt(ART);
    backend.setToken("t1", failing);
    const node = nodeOf(backend, "t1");
    await vi.waitFor(() => expect(node.generated?.glyph).toBeTruthy());
    backend.setToken("t1", { ...failing, w: 200, h: 200 });
    expect(node.generated?.glyph?.graphics.scale.x).toBeCloseTo(120 / 256);
  });

  test("a new picture url clears the fallback", async () => {
    vi.spyOn(Assets, "load").mockRejectedValueOnce(new Error("404")).mockResolvedValue(Texture.EMPTY as never);
    vi.spyOn(Graphics.prototype, "svg").mockImplementation(function (this: Graphics) { return this; });
    const backend = headlessBackend();
    backend.setDefaultTokenArt(ART);
    backend.setToken("t1", failing);
    const node = nodeOf(backend, "t1");
    await vi.waitFor(() => expect(node.generated?.glyph).toBeTruthy());
    backend.setToken("t1", { ...failing, visual: { kind: "image", url: "/api/assets/found" } });
    expect(node.generated).toBeNull();
  });

  test("an animated picture whose frames fail to load draws the fallback", async () => {
    vi.spyOn(Assets, "load").mockRejectedValue(new Error("404"));
    const svg = vi.spyOn(Graphics.prototype, "svg").mockImplementation(function (this: Graphics) { return this; });
    const backend = headlessBackend();
    backend.setDefaultTokenArt(ART);
    backend.setToken("t1", { ...failing, visual: { kind: "animated", source: { type: "frames", urls: ["/api/assets/missing"] }, fps: 4, loop: true } });
    const node = nodeOf(backend, "t1");
    expect(node.generated).toBeNull();
    await vi.waitFor(() => expect(node.generated?.glyph).toBeTruthy());
    expect(svg).toHaveBeenCalledTimes(1);
    expect(styleOf(node.generated!.background, "fill")?.color).toBe(0x6b6b6b);
  });

  test("a generated frame around a failed picture is replaced by the fallback frame", async () => {
    vi.spyOn(Assets, "load").mockRejectedValue(new Error("404"));
    vi.spyOn(Graphics.prototype, "svg").mockImplementation(function (this: Graphics) { return this; });
    const backend = headlessBackend();
    backend.setDefaultTokenArt(ART);
    const authored: TokenNodeSpec["visual"] = { kind: "generated", crop: "square", background: { color: 0x112233 }, art: { kind: "image", url: "/api/assets/missing" } };
    backend.setToken("t1", { ...failing, visual: authored });
    const node = nodeOf(backend, "t1");
    expect(styleOf(node.generated!.background, "fill")?.color).toBe(0x112233);
    expect(node.generated!.glyph).toBeNull();
    await vi.waitFor(() => expect(node.generated?.glyph).toBeTruthy());
    expect(styleOf(node.generated!.background, "fill")?.color).toBe(0x6b6b6b);
  });
});

describe("PixiBackend mine ring", () => {
  const base: TokenNodeSpec = { x: 0, y: 0, w: 100, h: 50, rotation: 0, visual: { kind: "image", url: "u" }, borderColor: 0x00ff00, badges: [], shape: "square", perceived: false };
  /** Every stroke style recorded on the border Graphics, in draw order. */
  const strokes = (g: GraphicsInstructionLog): { width?: number; color?: number }[] =>
    g.context.instructions
      .filter((i) => (i as unknown as { action?: string }).action === "stroke")
      .map((i) => (i.data as unknown as { style: { width?: number; color?: number } }).style);

  test("strokes 3px outside the faction border, in the ring colour", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    backend.updateTokenBorder(node, { ...base, ownerRing: { color: 0xaa00ff } });
    const s = strokes(node.border);
    expect(s.map((x) => x.color)).toEqual([0x00ff00, 0xaa00ff]);
    expect(s[1].width).toBe(3);
    const rects = node.border.context.instructions.flatMap((i) => i.data.path.instructions).filter((pi) => pi.action === "rect").map((pi) => (pi.data as number[]).slice(0, 4));
    expect(rects).toEqual([[-50, -25, 100, 50], [-53, -28, 106, 56]]);
  });

  test("draws the ring alone when there is no faction border, and nothing when no ring", () => {
    const backend = headlessBackend() as unknown as PixiBackendTokenInternals;
    const node = backend.createTokenNode("t1");
    backend.updateTokenBorder(node, { ...base, borderColor: null, ownerRing: { color: 0xaa00ff } });
    expect(strokes(node.border).map((x) => x.color)).toEqual([0xaa00ff]);
    backend.updateTokenBorder(node, { ...base, borderColor: null });
    expect(strokes(node.border)).toEqual([]);
  });
});

describe("PixiBackend.drawPings", () => {
  test("strokes a 6px dark outline under a 4px ring, both fading with the ring", () => {
    const backend = headlessBackend();
    backend.drawPings([{ x: 0, y: 0, radius: 20, alpha: 0.5 }]);
    const g = (backend as unknown as { pingGraphics: GraphicsInstructionLog }).pingGraphics;
    const s = g.context.instructions
      .filter((i) => (i as unknown as { action?: string }).action === "stroke")
      .map((i) => (i.data as unknown as { style: { width: number; color: number; alpha: number } }).style);
    expect(s.map((x) => x.width)).toEqual([6, 4]);
    expect(s[0].color).toBe(0x000000);
    expect(s[0].alpha).toBeCloseTo(0.3);
    expect(s[1].alpha).toBeCloseTo(0.5);
  });
});
