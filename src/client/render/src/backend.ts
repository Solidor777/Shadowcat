import type { LineSeg, CameraTransform, VisibilityInput, TokenNodeSpec, ShapeNodeSpec, Point, VfxNodeSpec } from "./types";
import type { LightingFrame } from "./lighting";
import type { PingRing } from "./ping-view";
import type { EmoteGlyph } from "./emote-view";
import type { RemoteRulerPath } from "./remote-ruler-view";

/** The background-layer sprite spec — the statement of record for this shape; every
 * implementation/recording site (`PixiBackend`, `MockBackend`) references this type rather
 * than restating its field. */
export interface BackgroundSpec {
  /** Background image serve URL. */
  url: string;
  /** Scene x of the picture's top-left corner; absent = 0. */
  x?: number;
  /** Scene y of the picture's top-left corner; absent = 0. */
  y?: number;
  /** Uniform scale about the top-left corner; absent = 1. */
  scale?: number;
}

/** The narrow GL abstraction the render model drives. The real implementation is
 * `PixiBackend` (Playwright-covered); `MockBackend` covers it in unit tests. */
export interface DisplayBackend {
  /** Create/parent the core layer containers in the given z-order (idempotent).
   * @param orderedIds Layer ids, back-to-front — see the `layers` module's `CORE_LAYERS`. */
  ensureLayers(orderedIds: string[]): void;
  /** Set or clear the background-layer sprite.
   * @param spec The background image, or `null` to clear it. */
  setBackground(spec: BackgroundSpec | null): void;
  /** Set the renderer's clear color (the background fill behind every layer) at
   * runtime, packed `0xRRGGBB` — the canvas half of a theme swap, alongside a
   * `RenderEngine.setThemeColors` grid recolor.
   * @param color The new clear color, `0xRRGGBB`. */
  setClearColor(color: number): void;
  /** Optional: supply the SVG document drawn as the default token image (a `TokenNodeSpec` visual whose
   * `defaultArt` names `defaultTokenTextureKey`). Its `currentColor` fill takes the colour the token's `defaultArt` names.
   * Until it is supplied, or on a backend that does not implement it, no default image is drawn.
   * @param svg The SVG text, with a `viewBox="0 0 256 256"`. */
  setDefaultTokenArt?(svg: string): void;
  /** Replace the grid-layer line set (scene coords) with the given color (0xRRGGBB).
   * @param lines The grid line segments to draw, in scene coordinates.
   * @param color Line color, `0xRRGGBB`.
   * @param alpha Line opacity, `0..1`. */
  drawGrid(lines: LineSeg[], color: number, alpha: number): void;
  /** Replace the scene-bounds outline (scene coords), drawn in the grid layer above the grid lines
   * and separately from them so a camera-driven grid redraw never erases it.
   * @param lines The outline segments to draw, in scene coordinates; empty clears the outline.
   * @param color Line color, `0xRRGGBB`. */
  drawBoundsOutline(lines: LineSeg[], color: number): void;
  /** Apply the visibility mask (the mask slot). Empty `visible` = identity
   * (full visibility → transparent overlay).
   * @param input The fog/mask state to render — see `VisibilityInput`. */
  setVisibility(input: VisibilityInput): void;
  /** Cross-fade the visibility mask between two consecutive vision samples — a mover's own
   * vision sweep interpolates between samples instead of snapping. `factor` in `[0,1]`: 0 =
   * fully `from`, 1 = fully `to`. Optional: a backend
   * without cross-fade support may omit it; `Compositor.setVisibilityBlend` falls back to a
   * plain `setVisibility` nearest-sample snap when absent.
   * @param from The outgoing (older) vision sample.
   * @param to The incoming (newer) vision sample.
   * @param factor Blend position in `[0,1]`; 0 = fully `from`, 1 = fully `to`. */
  setVisibilityBlend?(from: VisibilityInput, to: VisibilityInput, factor: number): void;
  /** Apply the camera transform to the world container.
   * @param t The camera transform to apply. */
  setCameraTransform(t: CameraTransform): void;
  /** Module-facing shader-filter seam: attach an opaque filter to a layer; returns a
   * dispose. No engine consumer currently forwards through this seam.
   * @param layerId Target core-layer id.
   * @param filter Backend-specific filter object (opaque to the render model).
   * @returns A dispose callback that removes the filter. */
  addLayerFilter(layerId: string, filter: unknown): () => void;
  /** Upsert a token render node (create if new; update transform/size/texture otherwise).
   * @param id The token document id.
   * @param spec The resolved render node to draw. */
  setToken(id: string, spec: TokenNodeSpec): void;
  /** Remove a token render node.
   * @param id The token document id to remove. */
  removeToken(id: string): void;
  /** Advance any tick-driven animated token visuals by `dtMs`. Called once per frame
   * alongside the `startTicker` callback; a no-op backend when nothing has an `animated` visual.
   * @param dtMs Elapsed time since the previous tick, in ms. */
  tickTokenAnimations(dtMs: number): void;
  /** Upsert a drawn shape node in `spec.layer` (drawings/templates reconcilers).
   * @param id The shape document id.
   * @param spec The shape to draw, including its target layer. */
  setShape(id: string, spec: ShapeNodeSpec): void;
  /** Remove a drawn shape node.
   * @param id The shape document id to remove. */
  removeShape(id: string): void;
  /** Replace the ephemeral overlay (in the `overlays` layer) with these shapes — the
   * tool preview / measurement; never document-backed.
   * @param shapes The overlay shapes to draw. */
  drawOverlay(shapes: Omit<ShapeNodeSpec, "layer">[]): void;
  /** Clear the ephemeral overlay. */
  clearOverlay(): void;
  /** Draw the measurement overlay: a segment `from`→`to` + a centered distance label.
   * @param from The segment's start point, in scene coordinates.
   * @param to The segment's end point, in scene coordinates.
   * @param label The distance label text to center on the segment. */
  drawMeasure(from: Point, to: Point, label: string): void;
  /** Clear the measurement overlay. */
  clearMeasure(): void;
  /** Redraw the transient ping rings (expanding/fading outline circles).
   * @param rings The ping rings to draw — see `PingRing`. */
  drawPings(rings: PingRing[]): void;
  /** Redraw the transient emote glyphs (rising/fading emoji over tokens).
   * @param glyphs The emote glyphs to draw — see `EmoteGlyph`. */
  drawEmotes(glyphs: EmoteGlyph[]): void;
  /** Redraw the remote shared rulers (other users' live measured routes).
   * @param rulers The live rulers to draw — see `RemoteRulerPath`. */
  drawRulers(rulers: RemoteRulerPath[]): void;
  /** Paint the lighting overlay (the `lighting` layer): per-cell darkening + tint + desaturate hint.
   * @param frame The resolved lighting overlay to paint. */
  setLighting(frame: LightingFrame): void;
  /** Register the per-frame render ticker callback (drives tweens).
   * @param cb Called once per frame with the elapsed time since the previous frame, in ms. */
  startTicker(cb: (dtMs: number) => void): void;
  /** Upsert a VFX render node (create if new; update transform/source otherwise).
   * @param id The node id (`emitter:<token>` or `oneshot:<uuid>`).
   * @param spec The resolved node to draw. */
  setVfx(id: string, spec: VfxNodeSpec): void;
  /** Remove a VFX render node.
   * @param id The node id to remove. */
  removeVfx(id: string): void;
  /** Advance every VFX node's frame-index playback by `dtMs`, calling `onDone(id)` for any
   * non-looping node whose animation just completed.
   * @param dtMs Elapsed time since the previous tick, in ms.
   * @param onDone Called once per node whose non-looping animation completed this tick. */
  tickVfx(dtMs: number, onDone: (id: string) => void): void;
  /** Resize the renderer/viewport to CSS pixels (HiDPI handled by the backend).
   * @param width New viewport width, in CSS pixels.
   * @param height New viewport height, in CSS pixels. */
  resize(width: number, height: number): void;
  /** Cap the render ticker's rate; `0` = uncapped (Pixi's `Ticker.maxFPS = 0` convention).
   * @param fps The new cap in frames per second, or `0` for uncapped. */
  setFrameCap(fps: number): void;
  /** Set the renderer's resolution (device-pixel-ratio × the given scale) and re-apply the last
   * known viewport size at the new resolution.
   * @param scale The render-scale fraction, already clamped by the caller. */
  setRenderScale(scale: number): void;
  /** Set the GPU texture-cache byte budget (`PerformanceSettings.textureBudgetBytes`) — the
   * backend's own periodic sweep (driven off `tickTokenAnimations`) evicts least-recently-used,
   * unreferenced texture sources once tracked bytes exceed this. Never evicts a texture a live
   * sprite or an in-flight load still references, regardless of budget.
   * @param bytes The new byte budget. */
  setTextureBudget(bytes: number): void;
  /** Draw exactly one frame now — the idle-skip ticker's render call. */
  render(): void;
  /** Register the one callback a backend invokes when a texture load that resolved after the
   * draw call that requested it changes what the next frame shows (a background, token art or
   * vfx frames attached asynchronously). The idle-skip ticker skips a frame no synchronous
   * draw call marked dirty, so without this signal a late attach stays undrawn until something
   * else dirties the frame. A later call replaces the earlier listener. Optional: a backend with
   * no asynchronous attach never needs it.
   * @param listener Called with no arguments, after the attached content is in the scene graph. */
  setContentChangedListener?(listener: () => void): void;
  /** Show or hide everything the scene draws (every layer, token and overlay under the camera
   * transform) without touching the canvas clear colour. Optional: a backend without it always
   * shows its content.
   * @param visible `false` hides the scene content; `true` shows it. */
  setSceneVisible?(visible: boolean): void;
  /** Wait for the image loads in flight at this moment (the background and the token art the
   * latest reconcile requested) to settle. Optional: a backend that loads nothing never needs it.
   * @returns `null` when nothing is in flight; otherwise a promise that resolves `true` when all
   * of those loads produced a texture and `false` when any produced none. It never rejects. */
  settleLoads?(): Promise<boolean> | null;
  /** Release all GPU resources and detach the canvas. */
  destroy(): void;
}
