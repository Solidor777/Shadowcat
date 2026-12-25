// The canvas interaction bridge. A stable handle owned by WorldSession and
// exposed on AppContext, so tool components reach the engine's tool API even though the
// RenderEngine is created lazily inside the Stage effect. Stage attaches the engine on
// mount; before/after attachment every call no-ops (snap is identity) so a tool
// component never crashes when no canvas is mounted. Render types are type-only imports
// (zero runtime dependency on @shadowcat/render here).
import type { GridPreview, SceneTool, SceneToolHost, SnapMode, PanToOptions, Point, ShapeNodeSpec, MoveVisionSample, MoveLightSample, EmoteKind } from "@shadowcat/render";

/** The host-facing seam plus late-attachment. */
export interface SceneInteraction extends SceneToolHost {
  /** Attach the live engine (a SceneToolHost); returns a detach that only clears the
   * host if it is still the current one (a stale detach after re-attach is a no-op).
   * @param host - The live engine implementing `SceneToolHost`.
   * @returns A detach function; safe to call multiple times or after superseded. */
  attach(host: SceneToolHost): () => void;
  /** Ask the module that owns the scene tools to turn on the tool with this id. Works before
   * the Stage mounts: it never touches the attached host.
   * @param id - The tool id, as the scene-tools module names it (for example `"wall"`).
   * @returns `true` when the handler turned the tool on; `false` when no handler is set or it refused.
   * @example const ok = ctx.scene.requestTool("wall");
   */
  requestTool(id: string): boolean;
  /** Set the one handler that answers `requestTool`. A later call replaces it.
   * @param handler - Receives the requested tool id; returns whether the tool is now on.
   * @returns A remove function that clears the handler only while it is still the current one.
   * @example const remove = ctx.scene.onToolRequest((id) => id === "wall");
   */
  onToolRequest(handler: (id: string) => boolean): () => void;
}

/**
 * Late-binding {@link SceneInteraction}: every method forwards to the attached host when
 * one is present, and falls back to a harmless default (identity for `snap`, `0` for
 * `gridDistance`, a no-op for everything else) before attach / after detach — so a tool
 * component can call these unconditionally without checking whether the Stage has mounted
 * a `RenderEngine` yet.
 */
export class SceneInteractionBridge implements SceneInteraction {
  /** The attached live engine, or `null` before attach / after detach. */
  #host: SceneToolHost | null = null;
  /** The last tool handed to `setActiveTool`, replayed to a host attached afterwards: a tool
   * controller can choose its starting tool before the lazily created engine attaches. */
  #tool: SceneTool | null = null;
  /** The handler that answers `requestTool`, or `null` when none is registered. */
  #toolRequest: ((id: string) => boolean) | null = null;

  /** Attach `host` as the live engine. A later `attach` replaces the current host outright
   * (no stacking). The returned detach only clears `#host` if `host` is STILL the current
   * one — a stale detach captured before a later `attach` is a no-op, so an out-of-order
   * teardown can never clear a newer host.
   * @param host - The live engine implementing `SceneToolHost`.
   * @returns A detach function; safe to call multiple times or after superseded.
   * @example const detach = sceneInteraction.attach(renderEngine);
   */
  attach(host: SceneToolHost): () => void {
    this.#host = host;
    if (this.#tool) host.setActiveTool(this.#tool);
    return () => {
      if (this.#host === host) this.#host = null;
    };
  }

  /** Answer a tool request through the registered handler; the host is not involved.
   * @param id - The tool id to turn on.
   * @returns The handler's result, or `false` when no handler is set.
   * @example sceneInteraction.requestTool("wall");
   */
  requestTool(id: string): boolean {
    return this.#toolRequest ? this.#toolRequest(id) : false;
  }

  /** Store `handler` as the one tool-request handler, replacing any earlier one. The returned
   * remove clears the handler only if `handler` is still the current one, so a stale remove
   * never clears a newer handler.
   * @param handler - Receives the requested tool id; returns whether the tool is now on.
   * @returns A remove function; safe to call multiple times or after superseded.
   * @example const remove = sceneInteraction.onToolRequest((id) => id === "wall");
   */
  onToolRequest(handler: (id: string) => boolean): () => void {
    this.#toolRequest = handler;
    return () => {
      if (this.#toolRequest === handler) this.#toolRequest = null;
    };
  }

  /** Forward to the attached host; a no-op when detached.
   * @param tool - The tool to activate, or `null` to fall back to camera pan/zoom.
   * @example sceneInteraction.setActiveTool(null);
   */
  setActiveTool(tool: SceneTool | null): void {
    this.#tool = tool;
    this.#host?.setActiveTool(tool);
  }

  /** Forward to the attached host's grid snap; identity (`p` unchanged) when detached.
   * @param p - The scene point to snap.
   * @returns The snapped point, or `p` itself when no host is attached.
   * @example sceneInteraction.snap({ x: 12.3, y: 4.1 });
   */
  snap(p: Point): Point {
    return this.#host ? this.#host.snap(p) : p;
  }

  /** Forward to the attached host; a no-op when detached.
   * @param enabled - Whether grid snapping is active for the scene.
   * @example sceneInteraction.setSnapEnabled(false);
   */
  setSnapEnabled(enabled: boolean): void {
    this.#host?.setSnapEnabled(enabled);
  }

  /** Forward to the attached host; a no-op when detached.
   * @param mode - Which lattice point `snap` resolves to (`"center"`, `"vertex"` or `"edge"`).
   * @example sceneInteraction.setSnapMode("vertex");
   */
  setSnapMode(mode: SnapMode): void {
    this.#host?.setSnapMode(mode);
  }

  /** Forward to the attached host; a no-op when detached.
   * @param x - The scene x coordinate to center the camera on.
   * @param y - The scene y coordinate to center the camera on.
   * @param opts - Optional tween duration.
   * @example sceneInteraction.panToPoint(500, 300);
   */
  panToPoint(x: number, y: number, opts?: PanToOptions): void {
    this.#host?.panToPoint(x, y, opts);
  }

  /** Forward to the attached host; a no-op when detached.
   * @param tokenId - The token id to center the camera on and follow.
   * @param opts - Optional tween duration.
   * @example sceneInteraction.panToToken("tok1");
   */
  panToToken(tokenId: string, opts?: PanToOptions): void {
    this.#host?.panToToken(tokenId, opts);
  }

  /** Forward to the attached host; a no-op when detached.
   * @example sceneInteraction.fitToVisible();
   */
  fitToVisible(): void {
    this.#host?.fitToVisible();
  }

  /** Forward to the attached host; a no-op when detached.
   * @param draft - The draft cell size, map offset and map scale to draw, or `null` to end the preview.
   * @example sceneInteraction.previewGrid({ size: 70, offsetX: 4, offsetY: 0, scale: 1 });
   */
  previewGrid(draft: GridPreview | null): void {
    this.#host?.previewGrid(draft);
  }

  /** Forward to the attached host; `null` when detached.
   * @param id - The token document id.
   * @returns The badge chips drawn on the token, or `null` when the host does not show it.
   * @example sceneInteraction.tokenBadges("tok1");
   */
  tokenBadges(id: string): string[] | null {
    return this.#host?.tokenBadges(id) ?? null;
  }

  /** Forward to the attached host; a no-op when detached.
   * @param id - The dragging token's id, or `null` to clear.
   * @example sceneInteraction.setDraggingToken("tok1");
   */
  setDraggingToken(id: string | null): void {
    this.#host?.setDraggingToken(id);
  }

  /** Forward to the attached host; a no-op when detached.
   * @param shapes - The ephemeral preview shapes to draw.
   * @example sceneInteraction.previewOverlay([]);
   */
  previewOverlay(shapes: Omit<ShapeNodeSpec, "layer">[]): void {
    this.#host?.previewOverlay(shapes);
  }

  /** Forward to the attached host; a no-op when detached.
   * @example sceneInteraction.clearOverlay();
   */
  clearOverlay(): void {
    this.#host?.clearOverlay();
  }

  /** Forward to the attached host's grid distance; `0` when detached.
   * @param a - The first scene point.
   * @param b - The second scene point.
   * @returns The whole-cell grid distance, or `0` when no host is attached.
   * @example sceneInteraction.gridDistance({ x: 0, y: 0 }, { x: 5, y: 0 });
   */
  gridDistance(a: Point, b: Point): number {
    return this.#host ? this.#host.gridDistance(a, b) : 0;
  }

  /** Forward to the attached host; a no-op when detached.
   * @param from - The measurement segment's start point.
   * @param to - The measurement segment's end point.
   * @param label - The distance label to render alongside the segment.
   * @example sceneInteraction.drawMeasure(a, b, "5 ft");
   */
  drawMeasure(from: Point, to: Point, label: string): void {
    this.#host?.drawMeasure(from, to, label);
  }

  /** Forward to the attached host; a no-op when detached.
   * @example sceneInteraction.clearMeasure();
   */
  clearMeasure(): void {
    this.#host?.clearMeasure();
  }

  /** Forward to the attached host; a no-op when detached.
   * @param x - The ping's scene x coordinate.
   * @param y - The ping's scene y coordinate.
   * @example sceneInteraction.addPing(10, 20);
   */
  addPing(x: number, y: number): void {
    this.#host?.addPing(x, y);
  }

  /** Forward to the attached host; a no-op when detached. The host display-caps the text per
   * kind, so a long string renders truncated rather than as an oversized node.
   * @param tokenId - The token id the emote plays over.
   * @param emote - The emote glyph(s), or prose when `kind` is `"caption"`.
   * @param kind - Which draw treatment to use: `"glyph"` (default, one unwrapped line at glyph
   * size) or `"caption"` (smaller, wrapped, for prose).
   * @example sceneInteraction.addEmote("tok1", "😀");
   */
  addEmote(tokenId: string, emote: string, kind?: EmoteKind): void {
    this.#host?.addEmote(tokenId, emote, kind);
  }

  /** Forward to the attached host; a no-op when detached.
   * @param id - The token id to animate.
   * @param path - The scene-coord waypoints to walk through, in order.
   * @example sceneInteraction.animateAlongPath("tok1", [[0, 0], [5, 5]]);
   */
  animateAlongPath(id: string, path: [number, number][]): void {
    this.#host?.animateAlongPath(id, path);
  }

  /** Forward to the attached host; a no-op when detached.
   * @param id - The token id to animate.
   * @param samples - The server-broadcast position samples to interpolate between.
   * @param durationMs - The total playback duration in milliseconds.
   * @param startServerMs - The server clock time the move started, for catch-up elapsed.
   * @param serverNow - Optional current-server-time getter for catch-up; omitted means no catch-up.
   * @param moverVision - Mover-only progressive fog-sweep samples; `null`/omitted for observers.
   * @param moverLight - Carried-light sweep samples admitted to this viewer; `null`/omitted when none.
   * @example sceneInteraction.animateSamples("tok1", samples, 1000, startMs);
   */
  animateSamples(
    id: string,
    samples: {
      /** Milliseconds since the move started that `pos` applies at. */
      tMs: number;
      /** The scene-coord position at `tMs`. */
      pos: [number, number];
    }[],
    durationMs: number,
    startServerMs: number,
    serverNow?: () => number,
    moverVision?: MoveVisionSample[] | null,
    moverLight?: MoveLightSample[] | null,
  ): void {
    this.#host?.animateSamples(id, samples, durationMs, startServerMs, serverNow, moverVision, moverLight);
  }
}
