<script lang="ts">
  import { createArrowGroup, getAppContext, activeTheme, ICONS, Surface, Select, ownedTokenIds, ContextMenu, createContextMenuTrigger, backupMenuItems, deleteMenuItems, CONTEXT_MENU_SLOP_PX, type ContextMenuItem, type ContextMenuRequest } from "@shadowcat/ui-kit";
  import { noticeOncePerGesture, ownerFloorApplies, resolveSceneSettings, resolveTokenVisual, resolveTokenActor, effectiveOwner, consoleLogger, fpsCapToTickerValue, AssetMetaCache, resolveVfxSource, STAGE_OVERLAY_CONTRACT, VISION_TREATMENT_CONTRACT, type Logger, type SceneEngine, type RegionGeometry } from "@shadowcat/core";
  import {
    RenderEngine,
    createPixiBackend,
    sceneScopedDocs,
    viewedBackground,
    parseColor,
    type DisplayBackend,
    type Point,
  } from "@shadowcat/render";
  import { untrack } from "svelte";
  import { createSubscriber } from "svelte/reactivity";
  import LevelSwitcher from "./LevelSwitcher.svelte";
  import { facingWedgeVisibleTo } from "./facing-wedge";

  /** Options every `createBackend` call carries — declared once so the prop's type annotation
   * and its default's parameter share one shape (an inline copy in each would drift). */
  interface CreateBackendOpts {
    /** The per-device antialias budget at mount (`ctx.performance.current.antialias`) — fixed
     * at Pixi init (`PixiBackendOptions.antialias`). */
    antialias: boolean;
  }

  /** Backend factory; defaults to the real Pixi backend. Tests inject a fake
   * (jsdom has no WebGL — real GL is covered by Playwright).
   *
   * `VITE_SC_ANTIALIAS=0` turns multisampling off at build time, for a host that renders WebGL in
   * software and does not judge visual output. Absent or any other value keeps it on, so every
   * shipped build is multisampled. It trims a per-pixel term rather than making a canvas cheap —
   * see `PixiBackendOptions.antialias` for what it does not fix. */
  let {
    createBackend = (canvas: HTMLCanvasElement, opts: CreateBackendOpts): Promise<DisplayBackend> =>
      createPixiBackend(canvas, {
        background: readColor("--surface-base", 0x101014),
        antialias: import.meta.env.VITE_SC_ANTIALIAS !== "0" && opts.antialias,
      }),
    logger,
  }: {
    /** See the doc comment on the destructured default above. */
    createBackend?: (canvas: HTMLCanvasElement, opts: CreateBackendOpts) => Promise<DisplayBackend>;
    /** Diagnostic sink for a backend-init failure; no logger seam exists on
     * AppContext (mirrors `PanelHost`'s identical pattern), so this component
     * accepts one as an optional prop and falls back to the production
     * console logger. */
    logger?: Logger;
  } = $props();
  const log = untrack(() => logger ?? consoleLogger());

  // `ctx` is a live object (AppContext.viewedSceneId reads the session's reactive
  // `gmViewedScene` $state) — kept intact rather than destructured so reads through it
  // stay live; the other fields are stable references, safe to destructure.
  const ctx = getAppContext();
  const { documents, assets, onAssetChanged, subscribeScene, scene, onPing, onEmote, onRuler, onScrollingText, vfx, audio, onMoveOutcome, role, members, t, compare } = ctx;

  // Reactive bridge (mandatory, mirrors `SceneBrowserPanel`'s convention): register a dependency
  // on the doc store so `<LevelSwitcher>`'s `levels` prop re-derives when a level is
  // added/edited/removed via `LevelsEditor` — a plain `documents.query(...)` read is untracked
  // (manual pub/sub, not `$state`-backed) and would otherwise evaluate once at mount and never
  // again.
  const subscribe = createSubscriber((update) => documents.subscribe(update));
  const viewedSceneLevels = $derived.by((): SceneEngine["levels"] => {
    subscribe();
    const vsid = ctx.viewedSceneId;
    const doc = vsid ? documents.get(vsid) : undefined;
    return (doc?.engine as SceneEngine | undefined)?.levels ?? [];
  });

  // The no-active-scene block reads the viewed scene id through the same store subscription as
  // `viewedSceneLevels`: `ctx.viewedSceneId` reads the optimistic store without registering a
  // dependency, so it is re-derived whenever a scene is created or deleted.
  const noActiveScene = $derived.by((): boolean => {
    subscribe();
    return ctx.viewedSceneId === null;
  });

  // A viewed scene with no background picture and no token on the viewed level draws as a bare grid;
  // the stage names that state instead. Reads go through `subscribe()` for the same reason as above.
  const emptyScene = $derived.by((): boolean => {
    subscribe();
    const vsid = ctx.viewedSceneId;
    if (vsid === null) return false;
    if (viewedBackground(documents, vsid, ctx.viewedLevel) !== null) return false;
    return sceneScopedDocs(documents, "token", () => vsid, () => ctx.viewedLevel).length === 0;
  });

  /** Per-world-session cache of asset metadata for VFX resolution (never bytes). Module
   * scope, so it survives an `$effect` re-run and warms are never re-fetched needlessly. */
  const vfxAssetCache = new AssetMetaCache();

  // Live render-budget signals are Svelte-OWNED markup attributes (never an effect writer):
  // any re-render carries them, and there is exactly one path that can produce them.
  const perfBudget = $derived(ctx.performance.current);
  // The one budget Pixi cannot change post-init (`PixiBackendOptions.antialias`), read through a
  // `$derived` so the mount $effect below re-runs only when this VALUE flips: any other
  // performance edit re-derives `current` without changing the derived's boolean, so the
  // backend is never torn down for a setting the engine applies live through its getter.
  const antialiasBudget = $derived(ctx.performance.current.antialias);

  /** Id of the caption that names the GM view-controls group (`aria-labelledby`). */
  const viewCaptionId = $props.id();

  let host: HTMLDivElement;
  /** The stage canvas, replaced whenever the antialias budget re-keys it. */
  let canvas = $state() as HTMLCanvasElement;
  /** Live engine handle for the GM vision control and the theme-swap recolor
   * (set after async init; `$state` so the recolor effect below observes it). */
  let engineRef = $state<RenderEngine | null>(null);
  /** Whether the engine is holding the scene content hidden while its pictures load; drives the
   * spinner. Starts `true` so the spinner shows from mount, before the backend exists. */
  let loading = $state(true);
  /** GM vision mode: "all" (no fog), "fog" (client-only full-fog preview), or "as:<userId>"
   * (see-as-player: re-subscribe vision as that user — server-gated to GMs). */
  let gmView = $state("all");
  /** Candidate see-as targets: distinct effective token owners (the token's own override, else its
   * linked actor's owner). Each is labelled from `members`, falling back to a short id. */
  let playerOptions = $state<string[]>([]);
  /** The see-as entries of the GM view dropdown: one per `playerOptions` owner, ordered by display
   * name under the active locale's collation (`compare`), ties broken by user id. */
  const seeAsOptions = $derived(
    playerOptions
      .map((owner) => ({ owner, name: members.get(owner) ?? owner.slice(0, 8) }))
      .sort((a, b) => compare(a.name, b.name) || compare(a.owner, b.owner))
      .map(({ owner, name }) => ({ value: `as:${owner}`, label: t("stage.gmView.seeAs", { name }) })),
  );
  /** GM-only ghost-other-levels toggle (`ghost-other-levels` control below): forwarded into
   * `RenderEngineOpts.ghostOtherLevels`, read fresh via the getter so flipping it re-renders
   * immediately without a manual reconcile call. Gated to GM-only at the control itself — this
   * flag carries no server round-trip and is never read for a non-GM (the control never mounts). */
  let ghostOtherLevels = $state(false);

  /** Writes a `data-*` observability marker on the stage host only when its value differs: a
   * dataset write is a DOM attribute mutation even when the value is unchanged, and the walls
   * and regions markers are recomputed on every document commit.
   * @param key The `dataset` key (camelCase).
   * @param value The marker's new value.
   * @example
   * ```
   * // private function; not part of the public API
   * setWhenChanged("wallSegments", "0,0>10,0");
   * ```
   */
  function setWhenChanged(key: string, value: string): void {
    if (host.dataset[key] !== value) host.dataset[key] = value;
  }

  /** Applies the current `gmView` selection to the live engine. `"all"` and `"fog"` are
   * client-only — `"fog"` layers a local full-fog preview overlay, no server round-trip —
   * while `"as:<userId>"` re-subscribes the vision channel as that user and is a
   * server-gated operation: `egress_loop`'s `SceneSubscribe` arm rejects an `as_user`
   * from a non-GM connection outright. Called again after an `$effect` re-run (below,
   * `if (gmView !== "all") applyGmView()`) so a non-default view survives teardown/re-init.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the GM-view Select's
   * // onchange handler and from the mount $effect
   * applyGmView();
   * ```
   */
  function applyGmView(): void {
    const v = gmView;
    if (v.startsWith("as:")) {
      engineRef?.setFogPreview(false);
      engineRef?.setViewAsUser(v.slice(3));
    } else {
      // "all" or "fog": the GM's own subscription (no see-as); "fog" adds the full-fog preview.
      engineRef?.setViewAsUser(null);
      engineRef?.setFogPreview(v === "fog");
    }
    host.dataset.gmView = v;
  }

  /** Resolves a CSS custom property NAME (a design token — e.g. `--surface-base`,
   * `--grid-line` — not a game/dice token) to a 0xRRGGBB number, by reading the computed
   * `color` off a throwaway probe span rather than calling `getPropertyValue` directly:
   * `getPropertyValue` returns the unresolved `var(...)` string for an ALIASED custom
   * property, and resolving through the computed style is the only way to get the final
   * color — that indirection is the entire reason this function exists. Falls back to
   * `fallback` in two independent cases: no `getComputedStyle` function or no `host`
   * element yet (SSR / not yet mounted); or a computed `color` string that doesn't parse
   * as `rgb()`/`rgba()`.
   * @param token The CSS custom property name to resolve, e.g. `"--grid-line"`.
   * @param fallback The 0xRRGGBB value returned when resolution fails.
   * @returns The resolved 0xRRGGBB color, or `fallback`.
   * @example
   * ```
   * // private function; not part of the public API
   * readColor("--grid-line", 0x363645);
   * ```
   */
  function readColor(token: string, fallback: number): number {
    if (typeof getComputedStyle !== "function" || !host) return fallback;
    const probe = document.createElement("span");
    probe.style.color = `var(${token})`;
    probe.style.display = "none";
    host.appendChild(probe);
    const rgb = getComputedStyle(probe).color; // "rgb(r, g, b)" or ""
    host.removeChild(probe);
    const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(rgb);
    if (!m) return fallback;
    return (Number(m[1]) << 16) | (Number(m[2]) << 8) | Number(m[3]);
  }

  $effect(() => {
    // Tracked FIRST (the script-level `antialiasBudget` derived): antialias cannot change after
    // Pixi init (`PixiBackendOptions.antialias`'s doc), so a flip re-runs this whole effect,
    // tearing down and rebuilding both the engine and the backend (the destroy() path below is
    // exercised, never leaked).
    const antialias = antialiasBudget;
    let engine: RenderEngine | null = null;
    let disposed = false;
    let observer: ResizeObserver | null = null;
    let offAsset: (() => void) | null = null;
    let offGrid: (() => void) | null = null;
    let offPing: (() => void) | null = null;
    let offEmote: (() => void) | null = null;
    let offRuler: (() => void) | null = null;
    let offScrollingText: (() => void) | null = null;
    let offVfx: (() => void) | null = null;
    let offMoveOutcome: (() => void) | null = null;
    let offViewed: (() => void) | null = null;
    let detachScene: (() => void) | null = null;
    let detachReveal: (() => void) | null = null;
    // Aborts all pointer/wheel listeners on teardown (and on any $effect re-run),
    // so a stale listener set can never call into a destroyed engine.
    const controller = new AbortController();

    void (async () => {
      // Untracked: the canvas rebinds on the same antialias flip that already re-runs this effect.
      const backend = await createBackend(untrack(() => canvas), { antialias });
      if (disposed) { backend.destroy(); return; } // teardown raced the async init
      engine = new RenderEngine({
        store: documents,
        assets,
        backend,
        grid: { kind: "square", size: 100 },
        gridColor: readColor("--grid-line", 0x363645),
        mutedColor: readColor("--text-muted", 0x9a9aa8),
        defaultTokenArtSvg: ICONS.defaultToken,
        subscribeScene,
        viewedSceneId: () => ctx.viewedSceneId,
        viewedLevel: () => ctx.viewedLevel,
        footprints: () => ctx.footprints,
        bars: () => ctx.bars,
        nameplateFallbackLabel: () => ctx.t("token.nameplateFallback"),
        selectedTokens: () => ctx.tokenSelection.ids,
        ghostOtherLevels: () => ghostOtherLevels,
        ownedTokenIds: () => ownedTokenIds(documents, ctx.selfId, ctx.viewedSceneId),
        // A GM is never fogged, so its first fit cannot wait on a vision frame.
        fitWaitsForVision: role !== "gm",
        // A token's facing is shown only to the GM and the token's owner, so another creature's
        // facing never reaches a player's canvas.
        facingWedgeVisible: (doc) => facingWedgeVisibleTo(role, ctx.selfId, doc, documents),
        // The "mine" ring marks a player's own tokens; a GM owns everything, so it would mark every token.
        ownerRing: {
          owns: (doc) => role !== "gm" && ownerFloorApplies(doc, ctx.selfId, documents),
          color: () => {
            const colour = ctx.memberProfiles.get(ctx.selfId)?.colour;
            return colour ? parseColor(colour) : null;
          },
        },
        performance: () => ctx.performance.current,
        onStats: (s) => ctx.performance.recordStats(s),
        vfxAssets: (id) => {
          const meta = vfxAssetCache.get(id);
          return meta ? resolveVfxSource(meta, assets) : null;
        },
        onVfxChanged: (count) => { host.dataset.vfxCount = String(count); },
        onDerivedApplied: (input) => {
          host.dataset.sceneDerived = "1";
          host.dataset.visionMode = input.mode;
          // Read-only observability signal: the applied frame's creature-sense token ids,
          // id-sorted so the string is order-independent. This is the set `TokenView` raises
          // above the fog mask — empty under `mode: "all"` and whenever nothing is perceived.
          host.dataset.perceivedTokens = [...input.perceived].sort().join(";");
          // Level observability: written here too (not just in the store-commit reconcile
          // below) so a level SWITCH — which resubscribes vision (`reapplyViewedLevel`) and
          // thus fires a fresh derived frame without necessarily committing a document — still
          // updates both attributes promptly.
          host.dataset.level = ctx.viewedLevel ?? "";
          host.dataset.tokenCount = String(
            sceneScopedDocs(documents, "token", () => ctx.viewedSceneId, () => ctx.viewedLevel).length,
          );
          // A level switch changes the drawn picture without a document commit.
          const sceneId = ctx.viewedSceneId;
          host.dataset.background = (sceneId ? viewedBackground(documents, sceneId, ctx.viewedLevel) : null) ?? "";
        },
        // Mirrors a scene tool's route-preview label (a combat movement-budget overage/stop
        // suffix, or a plain distance) — the label otherwise exists only as canvas-drawn
        // content with no other DOM presence.
        onMeasureDrawn: (label) => { host.dataset.measureLabel = label; },
        // Read-only observability signal: the scene point at the viewport center, as "x,y".
        // Mirrors the applied transform into `ctx.stageView` so stage overlays stay anchored.
        onTransformApplied: (t) => {
          ctx.stageView.set(t);
          host.dataset.cameraScale = String(t.scale);
        },
        // Re-runs every overlay reader of `ctx.stageView.isTokenRevealed` on each applied fog mask.
        onVisibilityApplied: () => ctx.stageView.noteMaskApplied(),
        onCameraApplied: (c) => { host.dataset.cameraCenter = `${c.x},${c.y}`; },
        visionTreatments: (kind) =>
          ctx.contributions
            .contributionsFor(VISION_TREATMENT_CONTRACT)
            .find((c) => c.visionTreatment?.kind === kind)?.visionTreatment,
        onLightingApplied: (frame, sweeping) => {
          // Read-only observability signals: the painted lighting overlay's cell count and
          // whether a carried-light sweep is driving it — an e2e can see a torch light a
          // corridor mid-walk (the count rises while `data-light-sweep` is "1") without
          // reading WebGL pixels. Each attribute is written only when its value changes:
          // the engine paints on every fade tick and sweep step, and a dataset write is a
          // DOM attribute mutation each time.
          const litCells = String(frame.cells.length);
          const lightSweep = sweeping ? "1" : "0";
          // Axial bounding box of the lit cells ("minI,minJ,maxI,maxJ"; "" when nothing is lit)
          // — how far along a corridor the glow currently reaches.
          let minI = Infinity, minJ = Infinity, maxI = -Infinity, maxJ = -Infinity;
          for (const c of frame.cells) {
            if (c.i < minI) minI = c.i;
            if (c.j < minJ) minJ = c.j;
            if (c.i > maxI) maxI = c.i;
            if (c.j > maxJ) maxJ = c.j;
          }
          const litBbox = frame.cells.length === 0 ? "" : `${minI},${minJ},${maxI},${maxJ}`;
          if (host.dataset.litCells !== litCells) host.dataset.litCells = litCells;
          if (host.dataset.lightSweep !== lightSweep) host.dataset.lightSweep = lightSweep;
          if (host.dataset.litBbox !== litBbox) host.dataset.litBbox = litBbox;
          // Cells carrying a render-hint treatment, "wash,outline" counts — an e2e sees a vision
          // mode's treatment reach the painted frame without pixel diffing.
          const treatment = `${frame.cells.filter((c) => c.colorWash).length},${frame.cells.filter((c) => c.outline).length}`;
          if (host.dataset.lightTreatment !== treatment) host.dataset.lightTreatment = treatment;
        },
      });
      const e = engine;
      // setViewport (resize + initial grid) then start (camera + reconcile +
      // store subscription). start's applyCamera redraws the grid once more with
      // identical inputs — idempotent initial-frame work, intentional.
      e.setViewport(host.clientWidth, host.clientHeight);
      // Registered before `start`, which can hold or reveal synchronously.
      e.onHold(() => { loading = true; });
      e.onReveal((outcome) => {
        loading = false;
        if (outcome !== "loaded") ctx.notify(t("stage.imagesFailed"), "warning");
      });
      e.start();
      // Tools reach this engine via the AppContext scene bridge.
      detachScene = scene.attach(e);
      detachReveal = ctx.stageView.attachReveal((id, at) => e.isTokenRevealed(id, at));
      engineRef = e;
      if (gmView !== "all") applyGmView(); // survive an $effect re-run with a non-default view
      // Survive an $effect re-run with a non-center snap mode (same window as the gmView
      // line above): the watcher below also pushes the preference, but its first run is
      // async, so a fresh engine gets the session's mode synchronously at attach.
      e.setSnapMode(ctx.snapModePreference.mode);
      // Re-project on a client-local viewed-scene switch (activeScene flip or GM roam). Neither
      // carries a new server frame, so the engine must re-filter its views + last vision payload.
      let lastViewed = ctx.viewedSceneId;
      // A level change alters what the SERVER computes for explored-fog accumulation/emission
      // (unlike a scene switch), so it re-issues the "vision" wire subscription itself, not just
      // a client-local re-filter.
      let lastViewedLevel = ctx.viewedLevel;
      // A "footprints" frame likewise carries no store commit, so the token views need an
      // explicit re-projection when the server states new extents.
      let lastFootprints = ctx.footprints;
      // A "bars" frame is the same kind of commit-less change as a footprints frame.
      let lastBars = ctx.bars;
      // Token selection is client-local UI state (no document write either) — same explicit
      // re-projection so the selection highlight fx tracks the click.
      let lastSelectionKey = [...ctx.tokenSelection.ids].sort().join(" ");
      const vsSub = createSubscriber((update) => documents.subscribe(update));
      offViewed = $effect.root(() => {
        $effect(() => {
          vsSub(); // track store changes (activeScene doc edits)
          const now = ctx.viewedSceneId; // tracks gmViewedScene $state
          if (now !== lastViewed) {
            lastViewed = now;
            e.reapplyViewedScene();
          }
          const nowLevel = ctx.viewedLevel;
          if (nowLevel !== lastViewedLevel) {
            lastViewedLevel = nowLevel;
            e.reapplyViewedLevel();
          }
          const fp = ctx.footprints; // tracks the session's footprints $state
          if (fp !== lastFootprints) {
            lastFootprints = fp;
            e.reapplyFootprints();
          }
          const barsNow = ctx.bars; // tracks the session's bars $state
          if (barsNow !== lastBars) {
            lastBars = barsNow;
            e.reapplyBars();
          }
          // Iterating the SvelteSet tracks it; a membership change re-projects the tokens.
          const selKey = [...ctx.tokenSelection.ids].sort().join(" ");
          if (selKey !== lastSelectionKey) {
            lastSelectionKey = selKey;
            e.reapplyTokenSelection();
          }
          // Snap mode is session-scoped client state (ctx.snapModePreference), not a
          // document: pushed unconditionally, the same cheap-flag-write discipline
          // `setSnapEnabled` gets in onDocs. Reading `.mode` here is what tracks the
          // preference, so a ToolRail toggle re-runs this effect and reaches the engine.
          e.setSnapMode(ctx.snapModePreference.mode);
        });
      });
      wirePointer(e, controller.signal);
      // Drive the grid from the viewed scene's `engine.grid`, updating only on
      // a real change so a token drag does not rebuild the grid each frame; also expose
      // the rendered token count as a test/observability signal (mirrors render-ready).
      let lastGridKey = "";
      let lastAnimKey = "";
      let lastOutlineKey = "";
      const onDocs = (): void => {
        const vsid = ctx.viewedSceneId;
        const activeSceneDoc = vsid ? documents.get(vsid) : undefined;
        // Resolved once so both diagonalRule and animation read from the same snapshot.
        const settings = resolveSceneSettings(activeSceneDoc, documents);
        const g = (activeSceneDoc?.engine as {
          /** Mirrors the server's `data::engine::scene::Grid`; absent on a scene doc that
           * predates a grid write, falling back to the square/100 default below. */
          grid?: {
            /** `"square"` or `"hex"` — kept a string in v1, mirroring `Grid.kind`. */
            kind: "square" | "hex";
            /** Cell size in scene units; for hex grids the OUTER radius
             * (center-to-vertex circumradius), mirroring `Grid.size`. */
            size: number;
            /** Line opacity `0..1`, mirroring `Grid.opacity`; absent = the engine default. */
            opacity?: number | null;
          };
        } | undefined)?.grid;
        // Diagonal rule is world-scoped (world-settings.pathfinding.diagonalRule); resolved
        // here so the ruler reflects the GM's active rule choice without requiring a page reload.
        const diagonalRule = settings.diagonalRule;
        const opacity = g?.opacity ?? undefined;
        const spec = { ...(g ?? { kind: "square" as const, size: 100 }), diagonalRule, opacity };
        const key = `${spec.kind}:${spec.size}:${diagonalRule}:${opacity ?? ""}`;
        if (key !== lastGridKey) {
          lastGridKey = key;
          e.setGrid(spec);
        }
        // The authored-rectangle outline is a GM aid for telling the margin from the play area:
        // only the GM, only with a margin. Pushed only on change so a token drag does not redraw
        // it each frame; setGrid redraws it itself when the grid changes.
        const outline = role === "gm" && settings.padding > 0 ? settings.bounds : null;
        const outlineKey = outline ? `${outline.width}x${outline.height}` : "";
        if (outlineKey !== lastOutlineKey) {
          lastOutlineKey = outlineKey;
          e.setAuthoredBounds(outline ? { width: outline.width, height: outline.height } : null);
        }
        // Snap-to-grid is per-scene. Pushed unconditionally each pass — a
        // cheap flag assignment (unlike setGrid's Grid rebuild or setAnimation's config
        // object), so no change-detection gate is needed here.
        e.setSnapEnabled(settings.snapToGrid);
        // Animation config is world-scoped (world-settings.animation); only push to the
        // engine on change so a token drag does not re-push config each frame.
        const anim = settings.animation;
        const animKey = `${anim.speedCellsPerSec}:${anim.easing}`;
        if (animKey !== lastAnimKey) {
          lastAnimKey = animKey;
          e.setAnimation({ speedCellsPerSec: anim.speedCellsPerSec, easing: anim.easing });
        }
        const sceneTokens = documents.query("token").filter((t) => !vsid || t.parent_id === vsid);
        // Level-scoped, mirroring `onDerivedApplied`'s own write of the same two attributes —
        // both sites stay in sync so a level switch OR a document commit (e.g. a token's
        // elevation moving it across the viewed level's boundary) updates them promptly.
        host.dataset.level = ctx.viewedLevel ?? "";
        host.dataset.tokenCount = String(
          sceneScopedDocs(documents, "token", () => ctx.viewedSceneId, () => ctx.viewedLevel).length,
        );
        // Read-only observability signal: each viewed-scene token's COMMITTED
        // `/engine/x,y` as `id:x,y`, id-sorted so the string is order-independent of
        // the store's iteration. Mirrors data-token-count/data-last-ping. Because the
        // canvas renders the optimistic view, a server-rejected move reverts this
        // string to its pre-drag value — the only DOM-visible signal of a rollback,
        // which a position-less count cannot express.
        host.dataset.tokenPositions = sceneTokens
          .map((t) => {
            const e = t.engine as {
              /** Committed center X in scene units, mirroring `TokenEngine.x`; absent on
               * a token doc that predates placement. */
              x?: number;
              /** Committed center Y in scene units, mirroring `TokenEngine.y`. */
              y?: number;
            } | undefined;
            return `${t.id}:${e?.x ?? 0},${e?.y ?? 0}`;
          })
          .sort()
          .join(";");
        // Read-only observability signal: each viewed-scene token's RESOLVED visual kind
        // (`resolveTokenVisual` — the same read the render layer draws from) as `id:kind`,
        // id-sorted like data-token-positions; `none` when the visual fails closed (the token
        // then also doesn't draw). Lets an assertion confirm an authored visual shape reaches
        // the render boundary without inspecting WebGL pixels directly.
        host.dataset.tokenVisuals = sceneTokens
          .map((t) => `${t.id}:${resolveTokenVisual(t, documents)?.kind ?? "none"}`)
          .sort()
          .join(";");
        host.dataset.shapeCount = String(
          documents.query("drawing").length + documents.query("template").length,
        );
        host.dataset.wallCount = String(documents.query("wall").length);
        // Read-only observability signal: each viewed-scene wall's committed `seg` endpoints
        // as `x1,y1>x2,y2`, sorted so the string is order-independent — the exact geometry a
        // wall-tool drag stored, so an e2e can confirm which snap resolution a placement ran
        // under (cell center vs vertex) without inspecting WebGL pixels.
        setWhenChanged("wallSegments", documents
          .query("wall")
          .filter((w) => !vsid || w.parent_id === vsid)
          .map((w) => {
            const seg = (w.engine as {
              /** Mirrors `WallEngine.seg`; absent only on a doc that predates its geometry. */
              seg?: {
                /** Segment start x, scene units. */
                x1: number;
                /** Segment start y, scene units. */
                y1: number;
                /** Segment end x, scene units. */
                x2: number;
                /** Segment end y, scene units. */
                y2: number;
              };
            } | undefined)?.seg;
            return seg ? `${seg.x1},${seg.y1}>${seg.x2},${seg.y2}` : null;
          })
          .filter((s): s is string => s !== null)
          .sort()
          .join(";"));
        // Read-only observability signal: each viewed-scene region's committed geometry as
        // `id:part+part` in authored order (a `!` prefix marks a hole part), id-sorted like
        // data-wall-segments — lets an e2e confirm which shape form (a bare kind for the
        // legacy singular form, a `+`-joined part list for a compound) and which parts are
        // holes a region doc stored, without inspecting WebGL pixels.
        setWhenChanged("regionShapes", documents
          .query("region")
          .filter((r) => !vsid || r.parent_id === vsid)
          .map((r) => {
            const geometry = (r.engine as {
              /** Mirrors `RegionEngine.shape`: a bare shape object (legacy singular form) or
               * an array of `{shape, hole}` parts (compound form). */
              shape?: RegionGeometry;
            } | undefined)?.shape;
            const parts = Array.isArray(geometry) ? geometry : geometry ? [{ shape: geometry, hole: false }] : [];
            const summary = parts.map((p) => `${p.hole === true ? "!" : ""}${p.shape.kind}`).join("+");
            return `${r.id}:${summary}`;
          })
          .sort()
          .join(";"));
        // Read-only observability signal: each viewed-scene token's last-projected badge chips
        // (condition glyphs, then the elevation chip) as `id:chip,chip`, id-sorted — the same
        // string list `PixiBackend` turns into the canvas's upright Text nodes, so an e2e can
        // confirm a badge reached the render layer without inspecting WebGL pixels. Reads AFTER
        // the engine's own store subscription (registered in `start`, before this one) has
        // reconciled the specs this commit.
        host.dataset.tokenBadges = sceneTokens
          .map((t) => `${t.id}:${(e.badgesForTest(t.id) ?? []).join(",")}`)
          .sort()
          .join(";");
        // Warm the metadata cache for every emitter's asset proactively, then re-run the VFX
        // reconcile once each warm settles: the store-commit reconcile that would resolve the
        // emission ran against a COLD cache (the warm is an out-of-band fetch), so without
        // the re-projection the emitter would never appear until an unrelated commit.
        for (const t of sceneTokens) {
          const eff = resolveTokenActor(t, documents);
          if (eff?.vfx?.enabled) void vfxAssetCache.warm(eff.vfx.asset).then(() => e.reapplyVfx());
        }
        // Read-only observability signal holding the picture the reconciler resolves through
        // `viewedBackground` (the viewed level's picture, else the scene's `engine.background`) —
        // "" when neither is set, so an e2e assertion can confirm the authored background reached
        // the render layer without inspecting WebGL pixels directly.
        host.dataset.background = (vsid ? viewedBackground(documents, vsid, ctx.viewedLevel) : null) ?? "";
        // See-as-player candidates: distinct effective token owners (the token's own override, else
        // its linked actor's owner), so a linked token without an override still lists its player.
        playerOptions = [...new Set(documents.query("token").map((t) => effectiveOwner(t, documents)).filter((o): o is string => !!o))];
        // If the selected see-as target's token left, fall back to "See all" (drops the stale sub).
        if (gmView.startsWith("as:") && !playerOptions.includes(gmView.slice(3))) {
          gmView = "all";
          applyGmView();
        }
      };
      onDocs();
      offGrid = documents.subscribe(onDocs);
      // Relayed pings (incl. our own echo) spawn a transient ring at scene coords.
      offPing = onPing((m) => {
        e.addPing(m.x, m.y);
        host.dataset.lastPing = `${m.x},${m.y}`;
      });
      // Relayed emotes (incl. our own echo) spawn a transient glyph over the token.
      offEmote = onEmote((m) => {
        e.addEmote(m.token, m.emote);
        host.dataset.lastEmote = `${m.token}:${m.emote}`;
      });
      // Shared rulers (never this connection's own frame): each sending CONNECTION's ruler is
      // keyed by user id plus origin token, so one user measuring on two devices shows two
      // rulers; an `active: false` frame clears exactly that connection's.
      offRuler = onRuler((m) => {
        if (m.active) e.setRemoteRuler(m.from, m.origin, m.points);
        else e.clearRemoteRuler(m.from, m.origin);
        host.dataset.lastRuler = `${m.from}:${m.active}:${m.points.length}`;
      });
      // Region-triggered scrolling-text overlays reuse the SAME floating-overlay lifecycle
      // as a player-fired emote (`EmoteView.addEmote`) — never a second renderer — but declare
      // the "caption" draw treatment (smaller, wrapped, multi-line) rather than the emoji
      // "glyph" one, since server-authored prose is not a 1-4-character cluster.
      offScrollingText = onScrollingText((m) => {
        e.addEmote(m.token, m.text, "caption");
        host.dataset.lastScrollingText = `${m.token}:${m.text}`;
      });
      // Relayed VFX one-shots (incl. our own echo) play through the engine. Warm the asset's
      // metadata BEFORE calling engine.playVfx so the render layer's own synchronous
      // vfxAssets(id) lookup always hits on this exact arrival — a cold cache would otherwise
      // fail the node closed for the FIRST one-shot of any asset a client has never seen.
      offVfx = vfx.onVfx((m) => {
        void vfxAssetCache.warm(m.asset).then(() => {
          e.playVfx({
            scene: m.scene, asset: m.asset, x: m.x, y: m.y,
            scale: m.scale ?? undefined, rotation: m.rotation ?? undefined,
            durationMs: m.durationMs ?? undefined, sound: m.sound ?? undefined,
            elevation: m.elevation ?? undefined, id: m.id,
          });
        });
        if (m.sound) audio.playOneShot(m.sound, { channel: "sfx", recent: true });
      });
      // The ONE consumer of the local player's own move outcomes: it mirrors the outcome onto the
      // host for observability and raises the player-visible notice for a rejection (a refused
      // move, the correlated-request timeout, a dropped socket). Every move-issuing path
      // (`makeMeasureTool`'s commit, the select tool's drag release) reaches it through
      // `WorldSession.moveRequest`, so none raises its own rejection notice.
      // One notice per gesture: a multi-token drag issues one request per token, and every
      // request of the same gesture shares its `gesture` identity. `noticeOncePerGesture` is the
      // same owner the tools raise their own route-failure notices through, so a drag whose tokens
      // fail differently still raises one notice. A request with no gesture is its own gesture.
      offMoveOutcome = onMoveOutcome((m) => {
        host.dataset.lastMoveOutcome = m.outcome;
        if (m.outcome !== "rejected") return;
        noticeOncePerGesture(m.gesture, () =>
          ctx.notify(t(m.paused ? "intent.rejected.paused" : "tools.moveRejected"), "warning"),
        );
      });
      // AssetChanged mutates the AssetResolver (cache-bust / placeholder) without a
      // document mutation, so the store-subscription reconcile never fires for it.
      // Re-reconcile explicitly so a replaced/deleted background re-resolves. The VFX
      // metadata cache is invalidated the same way: a replaced animated asset derives a NEW
      // grid sheet, and the stale SheetMeta would slice it with the old geometry.
      offAsset = onAssetChanged((m) => {
        vfxAssetCache.invalidate(m.uuid);
        e.reconcileNow();
      });
      observer = new ResizeObserver(() => {
        e.setViewport(host.clientWidth, host.clientHeight);
      });
      observer.observe(host);
      host.dataset.gmView = gmView;
      host.dataset.renderReady = "true";
    })().catch((e) => {
      // Pixi init failed (e.g. no WebGL context). Log through the project logger so
      // this is distinguishable from a timeout in e2e output/bug reports, and mark
      // the host so the failure is also observable in the DOM; real-GL init is
      // covered by the Playwright suite.
      log.error("Stage backend init failed", e);
      if (host) host.dataset.renderError = "true";
    });

    return () => {
      disposed = true;
      engineRef = null;
      detachScene?.();
      detachReveal?.();
      offGrid?.();
      offPing?.();
      offEmote?.();
      offRuler?.();
      offScrollingText?.();
      offVfx?.();
      offMoveOutcome?.();
      offAsset?.();
      offViewed?.();
      controller.abort();
      observer?.disconnect();
      engine?.destroy();
    };
  });

  /** Theme-swap recolor: `activeTheme()` is the ui-kit theme controller's
   * `createSubscriber`-backed reactive read, so this effect re-runs on any theme
   * change and pushes the re-read canvas colors into the live engine via
   * `RenderEngine.setThemeColors`. The construction-time reads (the backend
   * factory's `--surface-base`, the `gridColor` opt) remain the initial values;
   * this effect only handles post-construction swaps. */
  $effect(() => {
    activeTheme();
    const e = engineRef;
    if (!e) return;
    e.setThemeColors({
      background: readColor("--surface-base", 0x101014),
      gridColor: readColor("--grid-line", 0x363645),
      mutedColor: readColor("--text-muted", 0x9a9aa8),
    });
  });

  /** Pointer/wheel gestures → the engine's tool-aware dispatcher (active tool first,
   * camera pan as the no-tool fallback). Unified pointer events (#10); listeners are
   * bound to `signal` so teardown removes them all in one `abort()`.
   * @param engine The live render engine to dispatch pointer/wheel gestures into.
   * @param signal Aborted on `$effect` teardown/re-run; removes every listener this
   * function registers in one `abort()` call.
   * @example
   * ```
   * declare const engine: RenderEngine;
   * declare const controller: AbortController;
   * // private function; not part of the public API — invoked once per mount $effect run
   * wirePointer(engine, controller.signal);
   * ```
   */
  function wirePointer(engine: RenderEngine, signal: AbortSignal): void {
    const local = (e: PointerEvent): Point => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    /** The press that may open a context menu: where it started, whether it became a drag, and
     * whether holding it already opened the menu. */
    let press: {
      /** The pointer's id. */
      id: number;
      /** Where it went down, in canvas coordinates. */
      at: Point;
      /** Where it went down, in viewport coordinates. */
      start: Point;
      /** It has travelled past the menu's slop, so it is a drag. */
      dragged: boolean;
      /** Holding it opened the menu. */
      held: boolean;
    } | null = null;
    /** The menu entries for what the active tool picks at a canvas point.
     * @param at The point, in canvas coordinates.
     * @returns The backup entries and Delete for the picked documents; empty when nothing is picked or
     * the user may do neither.
     * @example
     * ```
     * declare const itemsAt: (at: { x: number; y: number }) => unknown[];
     * itemsAt({ x: 100, y: 200 });
     * ```
     */
    const itemsAt = (at: Point): ContextMenuItem[] => {
      const [first, ...rest] = engine.contextTargetsAt(at).flatMap((id) => documents.get(id) ?? []);
      return first ? [...backupMenuItems(ctx, first, rest), ...deleteMenuItems(ctx, first, rest)] : [];
    };
    const hold = createContextMenuTrigger({
      getItems: () => (press ? itemsAt(press.at) : []),
      onOpen: (request) => {
        contextMenu = request;
        if (press) press.held = true;
      },
    });
    canvas.addEventListener("pointerdown", (e) => {
      canvas.setPointerCapture(e.pointerId);
      engine.dispatchPointerDown(local(e), e);
      if (press) return;
      press = { id: e.pointerId, at: local(e), start: { x: e.clientX, y: e.clientY }, dragged: false, held: false };
      hold.onpointerdown(e);
    }, { signal });
    canvas.addEventListener("pointermove", (e) => {
      if (press?.id === e.pointerId) {
        hold.onpointermove(e);
        if (!press.dragged && Math.hypot(e.clientX - press.start.x, e.clientY - press.start.y) > CONTEXT_MENU_SLOP_PX) {
          press.dragged = true;
          if (press.held) contextMenu = null; // the held press moved on: it is a drag
        }
      }
      engine.dispatchPointerMove(local(e), e);
    }, { signal });
    canvas.addEventListener("pointerleave", () => engine.clearHoveredToken(), { signal });
    // The native menu never opens one here: the right button opens ours on release, as a
    // right-button drag keeps its own meaning. It is only kept away from what ours answers.
    canvas.addEventListener("contextmenu", (e) => {
      const r = canvas.getBoundingClientRect();
      if (contextMenu || itemsAt({ x: e.clientX - r.left, y: e.clientY - r.top }).length > 0) e.preventDefault();
    }, { signal });
    const up = (e: PointerEvent): void => {
      if (press?.id === e.pointerId) {
        hold.onpointerup(e);
        const { at, dragged, held } = press;
        press = null;
        if (!dragged && held) return engine.cancelPointer(e);
        const items = !dragged && e.button === 2 ? itemsAt(at) : [];
        if (items.length > 0) {
          engine.cancelPointer(e);
          // Opened a task later: the browser's own contextmenu event follows the release, and it
          // would close a menu already under the pointer.
          const request = { x: e.clientX, y: e.clientY, items };
          setTimeout(() => (contextMenu = request));
          return;
        }
      }
      engine.dispatchPointerUp(local(e), e);
    };
    canvas.addEventListener("pointerup", up, { signal });
    canvas.addEventListener("pointercancel", up, { signal });
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      engine.camera.zoomAt(factor, e.clientX - rect.left, e.clientY - rect.top);
      engine.applyCamera();
    }, { passive: false, signal });
  }

  /** The open context menu of the thing right-clicked or held on the scene, or `null`. */
  let contextMenu = $state<ContextMenuRequest | null>(null);

  /** The GM view controls row, for the arrow-key group. */
  let controlsEl = $state<HTMLElement | null>(null);
  // The ghost toggle and the vision select are one Tab stop; arrow keys move between them.
  $effect(() => {
    const controls = controlsEl;
    if (controls === null) return;
    return createArrowGroup({ getItems: () => [...controls.querySelectorAll<HTMLElement>("input, button.sc-select, select")], orientation: "horizontal" }).attach(controls);
  });
</script>

<div
  class="stage-host"
  id="sc-stage"
  data-tour="stage.canvas"
  bind:this={host}
  data-fps-cap={String(fpsCapToTickerValue(perfBudget.fpsCap))}
  data-render-scale={String(perfBudget.renderScale)}
  data-idle-skip={perfBudget.idleSkip ? "1" : "0"}
>
  <!-- Keyed canvas: a WebGL context cannot be re-initialized on a canvas whose renderer was
       destroyed (the mount effect's backend re-create on an antialias flip), so the element
       itself is replaced and the mount effect's `canvas` binding always points at a pristine
       element. Only the canvas is keyed — the host div (and its data-* observability
       attributes) must remain one stable element. -->
  {#key antialiasBudget}
    <canvas bind:this={canvas} data-testid="stage-canvas"></canvas>
  {/key}
  <div class="stage-overlays" class:has-levels={viewedSceneLevels.length > 0}>
    <Surface contract={STAGE_OVERLAY_CONTRACT} />
    {#if role === "gm"}
      <div class="stage-controls" role="group" aria-labelledby={viewCaptionId} bind:this={controlsEl}>
        <span class="view-caption" id={viewCaptionId}>{t("stage.viewGroup")}</span>
        <label class="ghost-toggle">
          <input type="checkbox" data-testid="ghost-other-levels" bind:checked={ghostOtherLevels} />
          {t("levels.ghostOtherLevels")}
        </label>
        <span class="gm-view" data-tour="stage.gm-view">
          <Select
            testid="gm-view-select"
            label={t("stage.gmView.label")}
            options={[
              { value: "all", label: t("stage.gmView.all") },
              { value: "fog", label: t("stage.gmView.fog") },
              ...seeAsOptions,
            ]}
            value={gmView}
            onchange={(next) => {
              gmView = next;
              applyGmView();
            }}
          />
        </span>
      </div>
    {/if}
  </div>
  <LevelSwitcher
    levels={viewedSceneLevels}
    active={ctx.viewedLevel}
    onSelect={(id) => ctx.setViewedLevel(id)}
  />
  <div
    class="stage-spinner"
    role="status"
    aria-label={t("stage.loading")}
    aria-hidden={loading ? undefined : "true"}
    data-state={loading ? "loading" : "done"}
  ></div>
  {#if noActiveScene}
    <div class="stage-empty" role="status">
      <p>{t("stage.noActiveScene")}</p>
      {#if role === "gm"}
        <button type="button" class="btn-primary" data-tour="stage.open-scenes" onclick={() => ctx.panels.open("scene-browser:panel")}>
          {t("stage.openScenes")}
        </button>
      {/if}
    </div>
  {:else if emptyScene}
    <div class="stage-empty" role="status" data-testid="stage-empty-scene">
      <p>{t("stage.emptyScene")}</p>
      <p class="stage-empty-hint">{role === "gm" ? t("stage.emptySceneHintGm") : t("stage.emptySceneHintPlayer")}</p>
      {#if role === "gm"}
        <button type="button" class="btn-primary" data-tour="stage.open-scenes" onclick={() => ctx.panels.open("scene-browser:panel")}>
          {t("stage.openScenes")}
        </button>
      {/if}
    </div>
  {/if}
</div>
{#if contextMenu}
  <ContextMenu items={contextMenu.items} x={contextMenu.x} y={contextMenu.y} onClose={() => (contextMenu = null)} />
{/if}

<style lang="scss">
  .stage-host {
    position: relative;
    height: 100%;
    width: 100%;
    overflow: hidden;
    background: var(--surface-base);
    touch-action: none; /* let pointer gestures drive pan/zoom on touch (#10) */
  }
  /* A subtle 24px ring centred over the canvas; it fades out when the scene is revealed. */
  .stage-spinner {
    position: absolute;
    top: 50%;
    left: 50%;
    width: 24px;
    height: 24px;
    margin: -12px 0 0 -12px;
    box-sizing: border-box;
    border: 2px solid var(--border);
    border-top-color: var(--accent);
    border-radius: 50%;
    pointer-events: none;
    opacity: 0.8;
  }
  .stage-spinner[data-state="done"] {
    opacity: 0;
  }
  @keyframes sc-stage-spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: no-preference) {
    :global(:root:not([data-reduced-motion])) .stage-spinner {
      animation: sc-stage-spin 0.8s linear infinite;
      transition: opacity var(--motion-out) ease-out;
    }
    /* Hidden: the ring holds its pose while it fades, then costs no animation frames. */
    :global(:root:not([data-reduced-motion])) .stage-spinner[data-state="done"] {
      animation-play-state: paused;
    }
  }
  /* A column: an overlay that flows (the pause banner) takes the top, and the GM control row sits
   * below it instead of over it. Overlays that must cover the stage position themselves absolutely. */
  .stage-overlays {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    pointer-events: none;
    /* The vertical space the level buttons (absolute, top-left, painted after this host) occupy,
     * `--stage-level-row`. An in-flow overlay such as the pause banner starts below it
     * (margin-top: var(--stage-level-inset)) so the buttons never cover it. */
    --stage-level-inset: 0px;
  }
  .stage-overlays.has-levels {
    --stage-level-inset: var(--stage-level-row);
  }
  canvas {
    display: block;
  }
  /* The GM's control row: one right-aligned flex row, so a long select label pushes the toggle
   * left instead of overlapping it. */
  .stage-controls {
    position: relative;
    align-self: flex-end;
    margin: var(--space-2) var(--space-2) 0 0;
    max-width: calc(100% - var(--space-4));
    pointer-events: auto;
    display: flex;
    align-items: center;
    gap: var(--gap-group);
    padding: var(--space-1) var(--space-2);
    background: var(--surface-raised);
    border: 1px solid var(--border);
    border-radius: var(--radius-1);
  }
  .stage-controls > * {
    min-width: 0;
  }
  .view-caption {
    font-size: var(--font-size-label);
    color: var(--text-muted);
  }
  .ghost-toggle {
    display: flex;
    align-items: center;
    gap: var(--gap-group);
    font-size: var(--font-size-label);
    color: var(--text-primary);
    cursor: pointer;
  }
  /* Centred over the canvas; the block itself ignores the pointer so a pan drag still reaches the
   * canvas, and only the button takes it. */
  .stage-empty {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--gap-group);
    color: var(--text-muted);
    pointer-events: none;
  }
  .stage-empty p {
    margin: 0;
  }
  .stage-empty-hint {
    font-size: var(--font-size-sm);
  }
  .stage-empty button {
    pointer-events: auto;
  }
  .gm-view :global(.sc-select) {
    @media (pointer: fine) {
      min-height: 2.25rem;
    }
  }
</style>
