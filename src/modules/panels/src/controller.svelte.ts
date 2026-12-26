// The layout-owning controller for the panel-manager host. Bridges every
// layout-changing input — engine gestures (drag/dock/float/minimize) AND the
// imperative `PanelsApi` any module can invoke via `ctx.panels` — onto the pure
// `applyOp` reducer, then persists the result. `PanelHost` owns the DOM/engine
// adapter and the compact/expanded presentation switch; this class owns
// nothing but layout state, registration visibility, and the persistence
// round-trip, so it is usable and testable without mounting any component.
import { PANEL_CONTRACT, type Contribution, type ContributionRegistry, type Logger, type PanelSize, type PanelMeta } from "@shadowcat/core";
import type { WorldRole } from "@shadowcat/types";
import type { PanelLayoutsApi, PanelPlacement, PanelPosition, PanelsApi, PanelsChipsView } from "@shadowcat/ui-kit";
import { opForMenuCommand, MENU_FLOAT_RECT, type MenuCommand } from "./engine/policy";
import { createSubscriber } from "svelte/reactivity";
import {
  applyOp,
  defaultLayout,
  layoutShape,
  locate,
  placeNewRegistrations,
  placementForShape,
  prune,
  type ResolvedDefaultPlacement,
  type LayoutOp,
  type PanelLayoutV1,
  type PopoutWindowLayout,
  type ViewportSize,
} from "./layout/tree";
import { decodeLayout, encodeLayout } from "./layout/persist";
import { listNamed, removeNamed, saveNamed } from "./layout/namedLayouts";

/** Resolves a registration's declared default placement for `role`: a role-list `startClosed` becomes
 * a boolean, so layout code only sees the resolved form.
 * @param reg The registration whose placement to resolve.
 * @param role The current world session's role.
 * @returns The placement with `startClosed` `true` when `role` is listed and `false` otherwise, the
 * declared placement when `startClosed` is already a boolean or absent, or `undefined` when none is declared.
 * @example
 * ```ts
 * import type { Contribution } from "@shadowcat/core";
 *
 * declare const reg: Contribution;
 * const placement = placementForRole(reg, "player");
 * ```
 */
export function placementForRole(reg: Contribution, role: WorldRole): ResolvedDefaultPlacement | undefined {
  const placement = reg.panel?.defaultPlacement;
  if (placement?.kind !== "docked") return placement;
  const { startClosed, ...rest } = placement;
  if (typeof startClosed === "object") return { ...rest, startClosed: startClosed.includes(role) };
  return startClosed === undefined ? rest : { ...rest, startClosed };
}

/** gmOnly filtering is ADVISORY ONLY: it hides a panel from this client's own
 * UI, exactly like `PanelHost`'s prior inline filter. It is not a security
 * boundary — the server remains the sole authority over any data a gmOnly
 * panel displays or writes.
 * @param regs Candidate `shadowcat.panel` contract registrations to filter.
 * @param role The current world session's role.
 * @returns `regs` with every `gmOnly` registration removed for a non-`"gm"` role.
 * @example
 * ```ts
 * import { regsForRole } from "@shadowcat/module-panels";
 * import type { Contribution } from "@shadowcat/core";
 *
 * declare const regs: readonly Contribution[];
 * const visible = regsForRole(regs, "player");
 * ```
 */
export function regsForRole(regs: readonly Contribution[], role: WorldRole): Contribution[] {
  return regs.filter((c) => !(c.panel?.gmOnly && role !== "gm"));
}

/** The narrow shape this controller needs from the shell's `PanelsBridge` —
 * `bind` is not part of `PanelsApi` itself (a proxy-rebind affordance, not
 * something a terminal implementation like this controller needs to expose),
 * so callers hand it in separately from the `PanelsApi` methods below. */
export interface PanelsBridgeLike {
  /** Installs `impl` as the bridge's live `PanelsApi` implementation.
   * @param impl The implementation to bind.
   */
  bind(impl: PanelsApi): void;
  /** Tells the bridge's close listeners that panel `id` was closed.
   * @param id The id of the panel the layout just closed.
   */
  notifyClosed(id: string): void;
}

/** A call-to-action attached to a controller-originated notice: the caller
 * resolves `labelKey` exactly like the notice's own key and wires the actual
 * behavior itself — the controller holds no engine reference (only `PanelHost`
 * does), so the restore gesture's `run` is assembled host-side from
 * `EngineAdapter.restorePopouts` + `PanelsController.restorablePopouts`. */
export interface PanelsNoticeAction {
  /** The action label's i18n key, resolved by the notice's surfacer. */
  labelKey: string;
}

/** Everything `PanelsController` needs from its host to bridge layout-changing inputs onto
 * `applyOp` and persist the result. */
export interface PanelsControllerDeps {
  /** The registry to read `shadowcat.panel` contract registrations from; keys panels off
   * `Contribution.id` (see `Contribution`'s own doc for the uniqueness caveat this
   * controller does not itself verify). */
  contributions: ContributionRegistry;
  /** The current world session's role, consulted by `regsForRole` to filter `gmOnly`
   * registrations. */
  role: WorldRole;
  /** Reads the persisted layout blob (`unknown` — the shell's `panelLayout` storage is
   * Zod-free by design). */
  getPanelLayout: () => unknown;
  /** Persists a new layout blob, or `null` to remove the stored layout (the layout equals the default). */
  setPanelLayout: (blob: unknown) => void;
  /** Reads the account's saved named layouts: a record of name to `encodeLayout` blob. */
  getNamedLayouts: () => Record<string, unknown>;
  /** Persists the account's saved named layouts, replacing the whole record. */
  setNamedLayouts: (store: Record<string, unknown>) => void;
  /** The shell's `PanelsBridge`, into which this controller binds itself as the live
   * `PanelsApi` implementation. */
  bridge: PanelsBridgeLike;
  /** Diagnostic sink for recoverable failures. */
  logger: Logger;
  /** Reads the current viewport size. The default arrangement (first launch and
   * `PanelsController.resetLayout`) sizes its zones to it, and a portrait viewport docks
   * panels in the bottom zone. Absent keeps the fixed legacy zone sizes and the declared
   * placements. */
  viewport?: () => ViewportSize;
  /** Reads the size of the area floating windows live in (the panel host's engine element, which
   * is smaller than the viewport once zones are docked). `PanelsController.open`
   * clamps a floating placement's size to it. Returns `undefined` before the area has a layout;
   * absent leaves a floating size unclamped. */
  floatingArea?: () => ViewportSize | undefined;
  /** Whether the compact (narrow-viewport) presentation is active. There the shown panel is
   * `PanelLayoutV1.compact.activeView`, not a group's active tab, so `PanelsController.toggle`
   * brings a panel forward by selecting that view. Absent means expanded. */
  compact?: () => boolean;
  /** Fired with the `panels.layoutReset` i18n key when a persisted layout blob
   * was rejected and the default was substituted in its place; the caller
   * resolves + surfaces it (e.g. a statusbar live-region toast). */
  onReset?: (key: string) => void;
  /** Fired with an op and the layout as it stood immediately BEFORE that op,
   * every time `dispatch` actually changes the layout (never for a no-op
   * op) — drag gestures and `PanelMenu` commands both funnel through
   * `dispatch`, so this is the ONE hook that sees every layout-changing op
   * regardless of origin. `PanelHost` uses `prev` to distinguish a real
   * placement change from a focus bump (e.g. `"open"` on an already-docked
   * panel) when it drives the a11y live-region announcement. */
  onOp?: (op: LayoutOp, prev: PanelLayoutV1) => void;
  /** Fired with a user-facing i18n key for a CONTROLLER-originated notice the
   * caller surfaces (live region / toast) — today, only ever
   * `panels.popoutRestoredFloating`, queued by `#rehydratePoppedOut` when
   * dormant pop-out arrangement records exist after rehydration (whether or
   * not this load converted anything — the restore affordance is keyed on
   * dormant-presence) and flushed post-mount via `flushPendingNotice`. The
   * optional `action` declares a call-to-action the caller renders (e.g. the
   * "Reopen windows" restore gesture); the caller supplies the behavior, since
   * the controller holds no engine reference. An
   * ENGINE-originated notice (e.g. `DockviewEngine`'s `panels.popoutBlocked`)
   * is a SEPARATE channel: `PanelHost` subscribes to `EngineAdapter.onNotice`
   * directly and never routes it through this hook. */
  onNotice?: (key: string, action?: PanelsNoticeAction) => void;
}

const EMPTY_LAYOUT: PanelLayoutV1 = {
  version: 1,
  expanded: { zones: { right: { groups: [], size: 320 }, bottom: { groups: [], size: 240 }, left: { groups: [], size: 320 } }, floating: [], minimized: [], popouts: [] },
  compact: { activeView: null, order: [] },
};

// Cascade base/step for the floating rect `#rehydratePoppedOut` assigns a persisted
// popped-out id when it converts that id to floating on reload — an unoffset rect
// would stack every rehydrated panel (and the first-ever floating panel) at the
// identical (x,y). Value kept numerically aligned with
// `layout/tree`'s SHEET_CASCADE_BASE/STEP (not imported — that pair is layout-internal;
// this is the controller's own, deliberately separate constant so the two modules
// stay decoupled) so the SAME logical operation (reload -> float a persisted
// popout) lands at the same screen position regardless of which of the two call
// sites (already-registered vs late-registering panel) handles a given panel.
const REHYDRATE_FLOAT_BASE = { x: 96, y: 96, w: 420, h: 520 };
const REHYDRATE_FLOAT_STEP = 28;

/** The layout-owning controller: reduces every layout-changing input — engine
 * gestures and the `PanelsApi` methods below — onto the pure `applyOp`
 * reducer, then persists the result via `deps.getPanelLayout`/`setPanelLayout`.
 * Implements both `PanelsApi` (the general per-panel surface any module can
 * call through `ctx.panels`) and `PanelsChipsView` (the minimized-chip strip's
 * read/restore surface) — `PanelHost` binds one instance into the shell's
 * `PanelsBridge` at mount (see `PanelsBridgeLike`).
 * @example
 * ```ts
 * import { PanelsController } from "@shadowcat/module-panels";
 * import type { PanelsControllerDeps } from "@shadowcat/module-panels";
 *
 * declare const deps: PanelsControllerDeps;
 * const controller = new PanelsController(deps);
 * ```
 */
export class PanelsController implements PanelsApi, PanelsChipsView {
  /** The host-supplied dependencies this controller bridges layout-changing inputs through. */
  #deps: PanelsControllerDeps;
  /** `createSubscriber`'s notify function for non-rune (`PanelsChipsView`) consumers of
   * `#layout`. */
  #subscribe: () => void;
  /** The live layout state; the sole value every `PanelsApi`/`PanelsChipsView` method reads
   * and every layout-changing input mutates via `applyOp`/`prune`/`placeNewRegistrations`. */
  #layout = $state<PanelLayoutV1>(EMPTY_LAYOUT);
  /** Bumped on every change to the saved names, so a reader of `layouts.list` inside a rune
   * context re-runs. */
  #namedRevision = $state(0);
  /** Listeners registered through `layouts.subscribe`. */
  #namedListeners = new Set<() => void>();
  /** Listeners registered through `onResized`. */
  #resizedListeners = new Set<(panelId: string, size: PanelSize) => void>();
  /** The pre-`prune` structurally-validated blob `#layout` was decoded from at construction
   * (`null` on reset/first-run) — retained so `syncRegistrations` can place a
   * later-registering panel at its ACTUAL persisted location instead of `reg.placement`'s
   * static default. See `decodeLayout`'s `source` field and `placeNewRegistrations`'s
   * `persistedSource` parameter for the mechanism; this is what stops a real saved layout
   * from being silently overwritten with defaults whenever a panel module's own
   * registration happens to run after the `panels` module's (routine, since every panel
   * module `requires` `PANEL_CONTRACT`, which topologically activates `panels` FIRST). */
  #persistedSource: PanelLayoutV1 | null = null;
  /** Finds the panel whose content holds a tour anchor (set by `bindAnchorHolder`). The panel host
   * owns the slot elements, and a background tab's content is out of the page, so only it can search. */
  #anchorHolder: ((anchor: string) => string | null) | null = null;
  /** A notice queued during construction, pending `flushPendingNotice()` —
   * see that method's doc comment for why `#rehydratePoppedOut` cannot call
   * `deps.onNotice` directly. */
  #pendingNotice: {
    /** The notice's i18n key, resolved by the surfacer. */
    key: string;
    /** The declared call-to-action, when the notice carries one. */
    action?: PanelsNoticeAction;
  } | null = null;

  /** Decodes the persisted layout blob (falling back to a fresh
   * `defaultLayout` built from the role-filtered registry on garbage/absence —
   * see `decodeLayout`), rehydrates any persisted popped-out panel to floating
   * (`#rehydratePoppedOut`, since a page load cannot reopen a real popup), and
   * binds this instance into `deps.bridge`.
   * @param deps The controller's dependencies (contribution registry, role,
   * layout persistence hooks, bridge, logger, and the optional
   * reset/op/notice callbacks).
   * @example
   * ```ts
   * import { PanelsController } from "@shadowcat/module-panels";
   * import type { PanelsControllerDeps } from "@shadowcat/module-panels";
   *
   * declare const deps: PanelsControllerDeps;
   * const controller = new PanelsController(deps);
   * ```
   */
  constructor(deps: PanelsControllerDeps) {
    this.#deps = deps;
    this.#subscribe = createSubscriber((update) => deps.contributions.subscribe(update));

    const regs = regsForRole(deps.contributions.contributionsFor(PANEL_CONTRACT), deps.role);
    const known = new Set(regs.map((c) => c.id));
    const buildDefault = () =>
      defaultLayout(
        regs.map((c) => ({ id: c.id, placement: placementForRole(c, deps.role) })),
        deps.viewport?.(),
      );
    const { layout, reset, source } = decodeLayout(deps.getPanelLayout(), known, buildDefault);
    this.#layout = layout;
    this.#persistedSource = source;

    if (reset) {
      this.#persist(layout);
      deps.logger.warn("panels: persisted layout blob was invalid; reset to default");
      deps.onReset?.("panels.layoutReset");
    }

    this.#rehydratePoppedOut();

    deps.bridge.bind(this);
  }

  /** Popouts cannot be reopened without a user gesture (a page load is not one
   * — the browser blocks it), so every persisted pop-out window's panels
   * rehydrate to floating at construction, before the first `apply()`. The
   * tree's `popouts` records persist across sessions; the live `Window` never
   * does. Panels float window-by-window (each window's `panels` in tab order)
   * so one saved window's panels cascade ADJACENTLY, and each converted
   * window's entry is RETAINED — marked `dormant`, rect and panel set intact —
   * as the arrangement record a later restore gesture re-opens (see
   * `PopoutWindowLayout.dormant`).
   * The notice (queued for `flushPendingNotice`, with the restore action
   * declared) fires whenever dormant entries EXIST after rehydration — not
   * only when this load converted something: a blob of already-dormant
   * entries (a prior load's persisted rehydrate output) still offers the
   * restore gesture.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from the
   * // constructor, once, before deps.bridge.bind(this) runs
   * this.#rehydratePoppedOut();
   * ```
   */
  #rehydratePoppedOut(): void {
    const floated = this.#floatLivePopouts(this.#layout);
    if (floated !== this.#layout) {
      this.#layout = floated;
      this.#persist(floated);
    }
    // The restore notice is keyed on the SAVED arrangement, not on what this
    // load converted: a reload whose blob carried only dormant entries (a
    // prior load already converted them) converts nothing — yet the
    // arrangement is still restorable, so the "Reopen windows" affordance
    // must still be offered. The check reads BOTH the post-rehydration live
    // tree and the retained pre-prune source: a panel that registers after
    // this constructor runs is pruned out of the live tree's records by the
    // boot registration trickle before `placeFromPersistedLocation` restores
    // them, so the live tree alone can transiently hold NO record of an
    // arrangement the user genuinely saved.
    // The action's behavior is wired host-side (see
    // `PanelsNoticeAction`); the controller only declares it.
    if (
      this.#layout.expanded.popouts.some((w) => w.dormant === true) ||
      (this.#persistedSource?.expanded.popouts.length ?? 0) > 0
    ) {
      this.#pendingNotice = { key: "panels.popoutRestoredFloating", action: { labelKey: "panels.reopenWindows" } };
    }
  }

  /** Converts every live (non-dormant) pop-out window of `layout` to floating panels, cascading
   * them window by window, and keeps each converted window's record marked dormant. A page load
   * and a loaded saved layout both need this: neither can reopen a real popup without a user
   * gesture.
   * @param layout The layout whose live pop-out windows to convert.
   * @returns `layout` itself when it has no live window, else the converted layout.
   * @example
   * ```
   * // private method; not part of the public API — invoked from the rehydration and loadNamed
   * declare const layout: PanelLayoutV1;
   * this.#floatLivePopouts(layout);
   * ```
   */
  #floatLivePopouts(layout: PanelLayoutV1): PanelLayoutV1 {
    const live = layout.expanded.popouts.filter((w) => w.dormant !== true);
    if (live.length === 0) return layout;
    let l = layout;
    for (const w of live) {
      for (const id of w.panels) {
        // Cascade off the CURRENT floating count each iteration (not the loop
        // index) so rehydrated popouts interleave correctly with any panel
        // that was already floating before rehydration ran.
        const n = l.expanded.floating.length;
        const off = (n % 6) * REHYDRATE_FLOAT_STEP;
        const rect = { x: REHYDRATE_FLOAT_BASE.x + off, y: REHYDRATE_FLOAT_BASE.y + off, w: REHYDRATE_FLOAT_BASE.w, h: REHYDRATE_FLOAT_BASE.h };
        l = applyOp(l, { op: "float", id, rect });
      }
    }
    // Retain the arrangement record: each converted window's entry is written
    // back marked dormant. Its panels are now floating, so `locate` never
    // resolves them through the entry; the entry exists purely as the saved
    // grouping/rect a restore gesture reads. A direct tree write, not an op:
    // this is normalization of a decoded layout (the constructor's own decode
    // assignment, a loaded saved layout), not a user/engine gesture. A same-keyed entry still
    // present above (a crafted blob that listed an already-floating panel —
    // its `float` no-op'd, leaving the window undrained) is replaced by this
    // record, never duplicated.
    const liveKeys = new Set(live.map((w) => w.key));
    const popouts = [
      ...l.expanded.popouts.filter((w) => !liveKeys.has(w.key)),
      ...live.map((w): PopoutWindowLayout => ({ ...w, dormant: true })),
    ];
    l = { ...l, expanded: { ...l.expanded, popouts } };
    return l;
  }

  /** Flushes a notice queued during construction (currently only
   * `#rehydratePoppedOut`'s reload-restore notice) through `deps.onNotice`.
   * MUST be called from a post-mount hook (e.g. `PanelHost`'s `$effect`),
   * never synchronously alongside construction: `PanelsController` is built
   * in the host's `<script>` body, before the DOM is attached, so calling
   * `deps.onNotice` directly from `#rehydratePoppedOut` would set the a11y
   * live region's (`role="status" aria-live="polite"`) text before its FIRST
   * render — a `polite` region only announces content CHANGES, so text
   * already present at initial paint is silently swallowed by assistive
   * tech. No-op when nothing is queued (the common case: most mounts have no
   * persisted popout to rehydrate). Idempotent: a second call after the
   * first is also a no-op, so a caller need not guard re-invocation — and a
   * call that arrives while an action-carrying notice is still waiting on
   * registrations (see the method body) leaves the notice queued, so the
   * host re-invokes this on every registration change.
   * @example
   * ```ts
   * import { PanelsController } from "@shadowcat/module-panels";
   * import type { PanelsControllerDeps } from "@shadowcat/module-panels";
   *
   * declare const deps: PanelsControllerDeps;
   * const controller = new PanelsController(deps);
   * // called from a post-mount effect, e.g. PanelHost's `$effect`
   * controller.flushPendingNotice();
   * ```
   */
  flushPendingNotice(): void {
    const notice = this.#pendingNotice;
    if (notice === null) return;
    // An action-carrying notice is withheld until its gesture can actually do
    // something: panel registrations trickle in after this controller's
    // construction (every panel module `requires` the panels contract, so the
    // panels module activates first), and at first flush no saved window may
    // have a registered panel yet. The host re-calls this on every
    // registration change; the notice stays queued until a window becomes
    // restorable — or forever, when its module is gone entirely (no toast is
    // better than a toast whose button restores nothing).
    if (notice.action && this.restorablePopouts().length === 0) return;
    this.#pendingNotice = null;
    this.#deps.onNotice?.(notice.key, notice.action);
  }

  /** The full saved pop-out arrangement a restore gesture re-opens — read
   * from the retained PRE-PRUNE persisted source (`#persistedSource`), not the
   * live tree: `decodeLayout`'s prune pass and `syncRegistrations`'s `prune`
   * both shrink a dormant entry's `panels` to the currently-registered ids
   * during the boot registration trickle, while the source record keeps the
   * full panel set the user actually saved (a late-registering panel restores
   * with its window instead of being silently dropped from the arrangement).
   * Windows whose ENTIRE panel set is unregistered for this session (module
   * uninstalled, role-filtered) are excluded — a restore gesture could
   * re-open nothing from them; partially-absent windows are returned whole,
   * with the absent panels tolerated (skipped) engine-side at restore time.
   * Empty when there is no persisted source (a fresh or reset layout — which
   * then also has no dormant entries, so no restore notice is ever queued in
   * that state) or when nothing saved is restorable.
   * @returns The saved pop-out window records, with original keys, full panel
   * sets, and last-known rects.
   * @example
   * ```ts
   * import { PanelsController } from "@shadowcat/module-panels";
   * import type { PanelsControllerDeps } from "@shadowcat/module-panels";
   *
   * declare const deps: PanelsControllerDeps;
   * const controller = new PanelsController(deps);
   * const windows = controller.restorablePopouts();
   * ```
   */
  restorablePopouts(): readonly PopoutWindowLayout[] {
    const saved = this.#persistedSource?.expanded.popouts ?? [];
    if (saved.length === 0) return [];
    // A window with no currently-registered panel offers nothing the restore
    // gesture could re-open (its module was uninstalled, or it is filtered
    // for this role) — the engine tolerates partial panel sets within a
    // window, but a wholly-absent window would make the restore action a
    // no-op the user can click.
    const known = new Set(this.visibleRegs.map((c) => c.id));
    return saved.filter((w) => w.panels.some((p) => known.has(p)));
  }

  /** The current `PanelLayoutV1` tree — `$state`, so a reactive reader
   * (template/`$derived`) re-runs on every layout-changing `dispatch`.
   * @returns The current layout tree.
   * @example
   * ```ts
   * import { PanelsController } from "@shadowcat/module-panels";
   * import type { PanelsControllerDeps } from "@shadowcat/module-panels";
   *
   * declare const deps: PanelsControllerDeps;
   * const controller = new PanelsController(deps);
   * const layout = controller.layout;
   * ```
   */
  get layout(): PanelLayoutV1 {
    return this.#layout;
  }

  /** Current registrations, gmOnly-filtered for `deps.role`, reactive to the
   * contribution registry (module install/uninstall).
   * @returns The role-filtered `shadowcat.panel` registrations.
   */
  get visibleRegs(): Contribution[] {
    this.#subscribe();
    return regsForRole(this.#deps.contributions.contributionsFor(PANEL_CONTRACT), this.#deps.role);
  }

  /** Per-panel icon/label/badge metadata for every currently-visible
   * registration, keyed by panel id — the shape `EngineAdapter.apply` and the
   * compact switcher both consume for tab/chip chrome.
   * @returns A map of panel id to its `PanelMeta`.
   */
  get metaMap(): ReadonlyMap<string, PanelMeta> {
    const m = new Map<string, PanelMeta>();
    for (const c of this.visibleRegs) if (c.panel) m.set(c.id, c.panel);
    return m;
  }

  /** Currently minimized panel ids, in `layout` order. `#layout` is `$state`,
   * so a caller reading this inside a Svelte `$derived`/template — even
   * through the `PanelsBridge` indirection `bind()` sets up — establishes a
   * reactive dependency on every later layout change, not just the value at
   * bind time (the `panels:chips` live-props requirement).
   * @returns The minimized panel ids, in layout order.
   */
  get minimized(): readonly string[] {
    return this.#layout.expanded.minimized;
  }

  /** Applies a `LayoutOp` — from an engine gesture (`PanelHost`'s `eng.onOp`)
   * or one of the `PanelsApi` methods below — and persists the result.
   * `applyOp` returns the SAME reference on a no-op (e.g. `open` on an
   * already-focused panel); relying on that reference-equality contract here
   * is what keeps a no-op gesture from re-encoding and re-persisting an
   * unchanged tree on every call.
   * @param op The layout op to apply.
   * @example
   * ```ts
   * import { PanelsController } from "@shadowcat/module-panels";
   * import type { PanelsControllerDeps } from "@shadowcat/module-panels";
   *
   * declare const deps: PanelsControllerDeps;
   * const controller = new PanelsController(deps);
   * controller.dispatch({ op: "minimize", id: "chat" });
   * ```
   */
  dispatch(op: LayoutOp): void {
    const prev = this.#layout;
    // A restore or pop-in without a placement lands in the zone the device shape docks to.
    const routed =
      (op.op === "restore" || op.op === "popIn") && op.placement === undefined
        ? { ...op, placement: this.#openPlacementFor(undefined) }
        : op;
    const next = applyOp(prev, routed);
    if (next === prev) return;
    this.#layout = next;
    this.#persist(next);
    this.#deps.onOp?.(routed, prev);
    if (routed.op === "resizeFloating" && routed.moveOnly !== true) {
      const size = { w: routed.rect.w, h: routed.rect.h };
      for (const listener of [...this.#resizedListeners]) listener(routed.id, size);
    }
  }

  /** Drops any panel id no longer present among current registrations
   * (module uninstalled/renamed since the layout was built), THEN
   * default-places any registration this layout has never recorded —
   * `regsForRole`'s live registry read can (and, per module registration
   * order, routinely does) return more contributions after this controller's
   * own construction than it did when `defaultLayout` first ran, so an id
   * that simply hadn't registered yet at construction time would otherwise
   * sit forever unreachable (no zone, no minimized chip, no compact-switcher
   * tab). Called by `PanelHost`'s registration-change effect on every
   * `visibleRegs` change. Same reference-equality contract as `dispatch`:
   * returns without persisting when neither pass changed anything.
   * @param regs The current, role-filtered registrations to reconcile the
   * layout against.
   * @example
   * ```ts
   * import { PanelsController } from "@shadowcat/module-panels";
   * import type { PanelsControllerDeps } from "@shadowcat/module-panels";
   * import type { Contribution } from "@shadowcat/core";
   *
   * declare const deps: PanelsControllerDeps;
   * declare const regs: readonly Contribution[];
   * const controller = new PanelsController(deps);
   * controller.syncRegistrations(regs);
   * ```
   */
  syncRegistrations(regs: readonly Contribution[]): void {
    const known = new Set(regs.map((c) => c.id));
    let next = prune(this.#layout, known);
    next = placeNewRegistrations(
      next,
      regs.map((c) => ({ id: c.id, placement: this.#placementFor(c) })),
      this.#persistedSource,
      this.#deps.viewport?.(),
    );
    if (next === this.#layout) return;
    this.#layout = next;
    this.#persist(next);
  }

  /** A registration's default placement on the viewport's current shape (see
   * `placementForShape`); the declared placement when no viewport reader is configured.
   * @param reg The registration to place.
   * @returns The placement to hand the reducer.
   * @example
   * ```
   * // private method; not part of the public API — invoked from open/syncRegistrations
   * declare const reg: import("@shadowcat/core").Contribution;
   * this.#placementFor(reg);
   * ```
   */
  #placementFor(reg: Contribution): ResolvedDefaultPlacement | undefined {
    const viewport = this.#deps.viewport?.();
    const declared = placementForRole(reg, this.#deps.role);
    return viewport ? placementForShape(declared, layoutShape(viewport)) : declared;
  }

  /** Where a panel opened from the launcher, restored from a chip or popped back in docks on the
   * viewport's current shape: its declared placement, or zone `"right"` when it declares none,
   * mapped through `placementForShape` (portrait redirects a docked zone to the bottom).
   * @param reg The registration being opened, or `undefined` for a panel with no registration
   * (a restore or pop-in).
   * @returns The placement to hand the reducer.
   * @example
   * ```
   * // private method; not part of the public API — invoked from open and dispatch
   * declare const reg: import("@shadowcat/core").Contribution;
   * this.#openPlacementFor(reg);
   * ```
   */
  #openPlacementFor(reg: Contribution | undefined): ResolvedDefaultPlacement {
    const declared: ResolvedDefaultPlacement = (reg && placementForRole(reg, this.#deps.role)) ?? { kind: "docked", zone: "right" };
    const viewport = this.#deps.viewport?.();
    return (viewport ? placementForShape(declared, layoutShape(viewport)) : declared) ?? declared;
  }

  /** Encodes `l` and hands it to `deps.setPanelLayout` — the sole write path
   * to persisted layout storage. A layout whose encoding equals the encoding of the default
   * layout for the registered panels and the current viewport (with no saved layout still being
   * restored) is stored as `null`, which
   * removes the world's stored layout key: the default is rebuilt on load, so a blob for it only
   * grows the account's UI state.
   * @param l The layout to persist.
   * @example
   * ```
   * // private method; not part of the public API — invoked only from
   * // dispatch/syncRegistrations/#rehydratePoppedOut after a layout change
   * this.#persist(this.#layout);
   * ```
   */
  #persist(l: PanelLayoutV1): void {
    const encoded = encodeLayout(l);
    const regs = regsForRole(this.#deps.contributions.contributionsFor(PANEL_CONTRACT), this.#deps.role);
    const defaults = defaultLayout(
      regs.map((c) => ({ id: c.id, placement: placementForRole(c, this.#deps.role) })),
      this.#deps.viewport?.(),
    );
    // While a saved non-default layout is still being restored (`#persistedSource`), a tree that
    // momentarily equals the default is a partial restore, not the user's arrangement: it is stored
    // as it is. A saved layout that itself equals the default carries nothing to protect.
    const defaultJson = JSON.stringify(encodeLayout(defaults));
    const restoring = this.#persistedSource !== null && JSON.stringify(encodeLayout(this.#persistedSource)) !== defaultJson;
    const isDefault = !restoring && JSON.stringify(encoded) === defaultJson;
    this.#deps.setPanelLayout(isDefault ? null : encoded);
  }

  // --- PanelsApi ---

  /** Puts panel `id` where `placement` says: minimized, floating at a box, docked in a zone or a
   * tab beside a docked panel.
   * @param id The panel.
   * @param placement Where it goes; an absent box field or zone size stays as it is.
   * @example
   * ```ts
   * import { PanelsController } from "@shadowcat/module-panels";
   * import type { PanelsControllerDeps } from "@shadowcat/module-panels";
   *
   * declare const deps: PanelsControllerDeps;
   * const controller = new PanelsController(deps);
   * controller.place("chat:panel", { state: "docked", zone: "left", size: 340 });
   * ```
   */
  place(id: string, placement: PanelPlacement): void {
    // The same ops the panel menu dispatches, so a tool and the menu cannot place a panel
    // differently; a drag's own frame and zone size are the two resize ops.
    if (placement.state === "minimized") {
      this.#dispatchMenu("minimize", id);
      return;
    }
    const where = locate(this.#layout, id);
    if (placement.state === "tab") {
      // The op a drop onto the other panel's tab strip makes.
      const to = locate(this.#layout, placement.beside);
      if (to.where !== "docked" || (where.where === "docked" && where.zone === to.zone && where.group === to.group)) return;
      this.dispatch({ op: "dock", id, zone: to.zone, group: to.group });
      return;
    }
    if (placement.state === "floating") {
      const current = where.where === "floating" ? this.#layout.expanded.floating[where.index].rect : null;
      const rect = { ...(current ?? MENU_FLOAT_RECT), ...placement.rect };
      this.dispatch(current ? { op: "resizeFloating", id, rect } : { op: "float", id, rect });
      return;
    }
    const zone = placement.zone;
    if (where.where !== "docked" || where.zone !== zone) {
      this.#dispatchMenu(zone === "left" ? "dockLeft" : zone === "bottom" ? "dockBottom" : "dockRight", id);
    }
    if (placement.size !== undefined) this.dispatch({ op: "resizeZone", zone, size: placement.size });
    if (placement.share !== undefined) this.#shareZone(id, placement.share);
    if (placement.collapsed !== undefined) this.dispatch({ op: "collapseZone", zone, collapsed: placement.collapsed });
  }

  /** Gives the group of the docked panel `id` the fraction `share` of its zone; the zone's other
   * groups keep their proportions in the rest. A zone with one group is left alone.
   * @param id The panel.
   * @param share The fraction, above 0 and below 1.
   * @example
   * ```
   * // private method
   * this.#shareZone("chat:panel", 0.7);
   * ```
   */
  #shareZone(id: string, share: number): void {
    const at = locate(this.#layout, id);
    if (at.where !== "docked") return;
    const { groups } = this.#layout.expanded.zones[at.zone];
    const others = groups.reduce((sum, group, i) => (i === at.group ? sum : sum + group.size), 0);
    if (groups.length < 2) return;
    groups.forEach((group, i) => {
      this.dispatch({ op: "resizeGroup", zone: at.zone, group: i, size: i === at.group ? share : ((1 - share) * group.size) / others });
    });
  }

  /** Dispatches what the panel menu's `command` does to panel `id`; the stage is no subject.
   * @param command The menu command.
   * @param id The panel.
   * @example
   * ```
   * // private method
   * this.#dispatchMenu("minimize", "chat:panel");
   * ```
   */
  #dispatchMenu(command: Exclude<MenuCommand, "popOut">, id: string): void {
    const op = opForMenuCommand(command, id);
    if (!("veto" in op)) this.dispatch(op);
  }

  /** Where panel `id` is now.
   * @param id The panel.
   * @returns Its zone, tab group and share of the zone, its floating box, or the state it is in.
   * @example
   * ```ts
   * import { PanelsController } from "@shadowcat/module-panels";
   * import type { PanelsControllerDeps } from "@shadowcat/module-panels";
   *
   * declare const deps: PanelsControllerDeps;
   * const controller = new PanelsController(deps);
   * const { state } = controller.position("chat:panel");
   * ```
   */
  position(id: string): PanelPosition {
    const where = locate(this.#layout, id);
    if (where.where === "docked") {
      const zone = this.#layout.expanded.zones[where.zone];
      const group = zone.groups[where.group];
      return { state: "docked", zone: where.zone, size: zone.size, tabs: [...group.tabs], share: group.size, collapsed: zone.collapsed === true };
    }
    if (where.where === "floating") return { state: "floating", rect: { ...this.#layout.expanded.floating[where.index].rect } };
    return { state: where.where };
  }

  /** Surfaces a panel using its OWN `PanelMeta.defaultPlacement` — the same
   * placement `defaultLayout` would have used at first launch (a panel declaring none docks in
   * the device shape's zone) — regardless
   * of whether it is currently closed, minimized, or already docked/floating
   * (in the latter two cases `applyOp`'s `open` op is a focus operation:
   * activates its tab, or bumps a floating window to the front).
   * @param id The panel id to open/focus.
   * @example
   * ```ts
   * import { PanelsController } from "@shadowcat/module-panels";
   * import type { PanelsControllerDeps } from "@shadowcat/module-panels";
   *
   * declare const deps: PanelsControllerDeps;
   * const controller = new PanelsController(deps);
   * controller.open("chat");
   * ```
   */
  open(id: string): void {
    const reg = this.visibleRegs.find((c) => c.id === id);
    const container = this.#deps.floatingArea?.();
    this.dispatch({ op: "open", id, placement: this.#openPlacementFor(reg), ...(container ? { container } : {}) });
  }

  /** Registers a listener for floating-window resizes: it is called with the panel id and the
   * new size after every `resizeFloating` op the layout accepts, except one marked `moveOnly`.
   * @param listener Called with the resized panel's id and its new size in CSS px.
   * @returns A function that removes the listener.
   * @example
   * ```ts
   * import { PanelsController } from "@shadowcat/module-panels";
   * import type { PanelsControllerDeps } from "@shadowcat/module-panels";
   *
   * declare const deps: PanelsControllerDeps;
   * const controller = new PanelsController(deps);
   * const off = controller.onResized((id, size) => console.warn(id, size.w, size.h));
   * off();
   * ```
   */
  onResized(listener: (panelId: string, size: PanelSize) => void): () => void {
    this.#resizedListeners.add(listener);
    return () => {
      this.#resizedListeners.delete(listener);
    };
  }

  /** Closes a panel — removes it from whatever zone/floating/minimized
   * location it currently occupies, back to `"closed"` (absent from the
   * layout tree entirely, reopenable only via the topbar launcher).
   * @param id The panel id to close.
   * @example
   * ```ts
   * import { PanelsController } from "@shadowcat/module-panels";
   * import type { PanelsControllerDeps } from "@shadowcat/module-panels";
   *
   * declare const deps: PanelsControllerDeps;
   * const controller = new PanelsController(deps);
   * controller.close("chat");
   * ```
   */
  close(id: string): void {
    this.dispatch({ op: "close", id });
  }

  /** Brings a panel to the foreground via `applyOp`'s `open` op — the
   * layout-tree's own focus operation (activates its tab if docked, or bumps
   * a floating window's z-order). `PanelHost`'s `onOp` callback additionally
   * calls the active engine's `EngineAdapter.focus(id)` for every `"open"`
   * op this dispatches (imperative DOM-level focus, e.g. raising a floating
   * window), so this method's effect is the `dispatch`ed `open` op above PLUS
   * that engine-level focus, not the tree state alone.
   * @param id The panel id to bring to the foreground.
   * @example
   * ```ts
   * import { PanelsController } from "@shadowcat/module-panels";
   * import type { PanelsControllerDeps } from "@shadowcat/module-panels";
   *
   * declare const deps: PanelsControllerDeps;
   * const controller = new PanelsController(deps);
   * controller.focus("chat");
   * ```
   */
  focus(id: string): void {
    this.open(id);
  }

  /** Minimizes an open/docked/floating/popped-out panel; opens (per its own
   * `defaultPlacement`) a minimized or closed one. A panel that is open but not in front — a
   * docked tab behind its group's active tab, or a floating window under another — is brought
   * forward instead of minimized, so choosing it always shows it. In the compact presentation
   * (`PanelsControllerDeps.compact`) a panel other than the shown view is selected as the shown
   * view (opened first when minimized or closed).
   * @param id The panel id to toggle.
   * @example
   * ```ts
   * import { PanelsController } from "@shadowcat/module-panels";
   * import type { PanelsControllerDeps } from "@shadowcat/module-panels";
   *
   * declare const deps: PanelsControllerDeps;
   * const controller = new PanelsController(deps);
   * controller.toggle("chat");
   * ```
   */
  toggle(id: string): void {
    const loc = locate(this.#layout, id);
    if (this.#deps.compact?.() === true && this.#layout.compact.activeView !== id) {
      this.#bringForward(id);
      return;
    }
    if (loc.where === "minimized" || loc.where === "closed" || this.#isBehind(id)) {
      this.open(id);
    } else {
      this.dispatch({ op: "minimize", id });
    }
  }

  /** Gives the controller the panel host's search over panel content, which `revealAnchor` uses.
   * @param holder Returns the id of the panel whose content holds the anchor, or `null`.
   * @example
   * ```ts
   * import { PanelsController } from "@shadowcat/module-panels";
   * import type { PanelsControllerDeps } from "@shadowcat/module-panels";
   *
   * declare const deps: PanelsControllerDeps;
   * const controller = new PanelsController(deps);
   * controller.bindAnchorHolder(() => null);
   * ```
   */
  bindAnchorHolder(holder: (anchor: string) => string | null): void {
    this.#anchorHolder = holder;
  }

  /** Brings forward the open panel whose content holds the tour anchor `anchor` (see
   * `PanelsApi.revealAnchor`). Only a docked or floating panel is brought forward — a
   * minimized, closed or popped-out panel is never opened or docked by a lookup.
   * @param anchor The tour anchor id.
   * @returns `true` iff a docked or floating panel holds the anchor and is now in front.
   * @example
   * ```ts
   * import { PanelsController } from "@shadowcat/module-panels";
   * import type { PanelsControllerDeps } from "@shadowcat/module-panels";
   *
   * declare const deps: PanelsControllerDeps;
   * const controller = new PanelsController(deps);
   * controller.revealAnchor("chat-composer.input");
   * ```
   */
  revealAnchor(anchor: string): boolean {
    const id = this.#anchorHolder?.(anchor) ?? null;
    if (id === null) return false;
    const where = locate(this.#layout, id).where;
    if (where !== "docked" && where !== "floating") return false;
    this.#bringForward(id);
    return true;
  }

  /** Makes `id` the visible panel: the compact view's shown panel while compact, else the active
   * tab of its group or the top floating window.
   * @param id The panel id to show.
   * @example
   * ```
   * // private method; not part of the public API — invoked from toggle and revealAnchor
   * this.#bringForward("chat");
   * ```
   */
  #bringForward(id: string): void {
    if (this.#deps.compact?.() === true) this.dispatch({ op: "compactView", id });
    this.open(id);
  }

  /** Whether `id` is docked behind its group's active tab, or floating under a window with a
   * higher z — open, but hidden from the user. A popped-out panel is never behind: it lives in
   * its own window, and an `open` op would dock it back.
   * @param id The panel id to test.
   * @returns `true` iff `id` is docked or floating and an `open` op would change the layout (a focus move).
   * @example
   * ```
   * // private method; not part of the public API — invoked only from toggle
   * this.#isBehind("chat");
   * ```
   */
  #isBehind(id: string): boolean {
    const where = locate(this.#layout, id).where;
    if (where !== "docked" && where !== "floating") return false;
    return applyOp(this.#layout, { op: "open", id }) !== this.#layout;
  }

  /** Whether `id` is placed anywhere visible in `#layout` — docked, floating, or
   * popped-out — rather than minimized or closed. Reads `#layout` directly (`$state`),
   * so a caller reading this inside a Svelte `$derived`/template tracks layout changes.
   * @param id The panel id to query.
   * @returns `true` iff `locate` resolves `id` to a visible location.
   * @example
   * ```ts
   * import { PanelsController } from "@shadowcat/module-panels";
   * import type { PanelsControllerDeps } from "@shadowcat/module-panels";
   *
   * declare const deps: PanelsControllerDeps;
   * const controller = new PanelsController(deps);
   * controller.isOpen("chat");
   * ```
   */
  isOpen(id: string): boolean {
    const where = locate(this.#layout, id).where;
    return where !== "minimized" && where !== "closed";
  }

  /** Replaces the whole arrangement — docked, floating, minimized and popped-out panels and
   * the compact order — with the default for the viewport's current shape, and persists it.
   * The retained persisted source is dropped, so a panel that registers later is placed by
   * its default rather than restored to a spot the discarded arrangement had given it.
   * @example
   * ```ts
   * import { PanelsController } from "@shadowcat/module-panels";
   * import type { PanelsControllerDeps } from "@shadowcat/module-panels";
   *
   * declare const deps: PanelsControllerDeps;
   * const controller = new PanelsController(deps);
   * controller.resetLayout();
   * ```
   */
  resetLayout(): void {
    const regs = this.visibleRegs;
    const next = defaultLayout(
      regs.map((c) => ({ id: c.id, placement: placementForRole(c, this.#deps.role) })),
      this.#deps.viewport?.(),
    );
    this.#persistedSource = null;
    this.#pendingNotice = null;
    this.#layout = next;
    this.#persist(next);
  }

  /** The account's named layouts. `list` is reactive (it reads a revision counter that every
   * save and removal bumps); `subscribe` serves callers outside a rune context. */
  readonly layouts: PanelLayoutsApi = {
    list: () => {
      void this.#namedRevision;
      return listNamed(this.#deps.getNamedLayouts());
    },
    save: (name) => {
      const store = this.#deps.getNamedLayouts();
      const next = saveNamed(store, name.trim(), this.#layout);
      if (next !== store) this.#writeNamed(next);
    },
    load: (name) => this.loadNamed(name),
    remove: (name) => {
      const store = this.#deps.getNamedLayouts();
      const next = removeNamed(store, name);
      if (next !== store) this.#writeNamed(next);
    },
    subscribe: (cb) => {
      this.#namedListeners.add(cb);
      return () => {
        this.#namedListeners.delete(cb);
      };
    },
  };

  /** Stores a changed named-layout record and tells every reader the names changed.
   * @param next The record to persist.
   * @example
   * ```
   * // private method; not part of the public API — invoked from layouts.save and layouts.remove
   * this.#writeNamed({});
   * ```
   */
  #writeNamed(next: Record<string, unknown>): void {
    this.#deps.setNamedLayouts(next);
    this.#namedRevision++;
    for (const cb of [...this.#namedListeners]) cb();
  }

  /** Replaces the live layout with the saved layout `name`, dropping panels that are not
   * registered now (the pruning a stale per-world layout gets) and floating any saved pop-out
   * window (a load is not a gesture that can reopen one). The replacement goes through the
   * reducer, so it persists as the world's last layout like any change. An unknown name, or a
   * blob that no longer decodes, changes nothing. The retained persisted source is dropped, as
   * in `resetLayout`, so a panel that registers later is placed by its default.
   * @param name The saved name to load.
   * @example
   * ```ts
   * import { PanelsController } from "@shadowcat/module-panels";
   * import type { PanelsControllerDeps } from "@shadowcat/module-panels";
   *
   * declare const deps: PanelsControllerDeps;
   * const controller = new PanelsController(deps);
   * controller.loadNamed("Mock layout");
   * ```
   */
  loadNamed(name: string): void {
    const store = this.#deps.getNamedLayouts();
    if (!Object.hasOwn(store, name)) return;
    const known = new Set(this.visibleRegs.map((c) => c.id));
    const { layout, reset } = decodeLayout(store[name], known, () => this.#layout);
    if (reset) {
      this.#deps.logger.warn("panels: saved layout blob was invalid; not loaded");
      return;
    }
    this.#persistedSource = null;
    this.#pendingNotice = null;
    this.dispatch({ op: "replace", layout: this.#floatLivePopouts(layout) });
  }

  // --- PanelsChipsView ---

  /** Restores a minimized panel (docks it as a focused tab of the first group of the zone the
   * device shape docks to, mirroring `applyOp`'s `restore` op) — the `panel-dock` chip strip's click handler.
   * @param id The panel id to restore.
   * @example
   * ```ts
   * import { PanelsController } from "@shadowcat/module-panels";
   * import type { PanelsControllerDeps } from "@shadowcat/module-panels";
   *
   * declare const deps: PanelsControllerDeps;
   * const controller = new PanelsController(deps);
   * controller.restore("chat");
   * ```
   */
  restore(id: string): void {
    this.dispatch({ op: "restore", id });
  }
}
