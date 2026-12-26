// The panel-host bridge. A stable handle owned by the shell and exposed
// on AppContext, so module/tool components reach the panel host's imperative
// API (open/close/focus/toggle a panel by id) even though the host mounts
// later than callers may first invoke it. Mirrors `SceneInteractionBridge`'s
// late-attachment shape, but the panel host attaches via `bind` (a single
// swap-in, not attach/detach), so calls before `bind` warn once (not silently
// forever) rather than passing an undetected no-op through the whole session.
import type { Logger, PanelMeta, PanelSize } from "@shadowcat/core";

/** The most named layouts one account keeps. Saving a new name past it is refused. */
export const MAX_NAMED_LAYOUTS = 20;

/** The longest named-layout name, in characters. */
export const MAX_LAYOUT_NAME_CHARS = 40;

/** Whether `name` is a storable layout name: 1 to {@link MAX_LAYOUT_NAME_CHARS} characters. The
 * launcher's name prompt and the panel manager's save both decide through this one function.
 * @param name - The candidate name, already trimmed.
 * @returns `true` iff the name may be saved.
 * @example isValidLayoutName("Mock layout");
 */
export function isValidLayoutName(name: string): boolean {
  return name.length >= 1 && name.length <= MAX_LAYOUT_NAME_CHARS;
}

/** The account's named panel layouts: saved arrangements the user can load back later. */
export interface PanelLayoutsApi {
  /** The saved names, sorted with the shared locale compare.
   * @returns The names; empty when none are saved. */
  list(): string[];
  /** Saves the current arrangement under `name`, replacing a layout of that name. Refused (nothing
   * changes) when the name is not valid or the account already keeps {@link MAX_NAMED_LAYOUTS}
   * other names.
   * @param name - The name to save under. */
  save(name: string): void;
  /** Replaces the live arrangement with the saved one. Panels that are not registered now are
   * left out, and the result persists as the world's last layout. An unknown name changes nothing.
   * @param name - The saved name to load. */
  load(name: string): void;
  /** Deletes a saved layout; an unknown name changes nothing.
   * @param name - The saved name to delete. */
  remove(name: string): void;
  /** Listens for changes to the saved names (a save that added or replaced one, or a removal).
   * @param cb - Called after each change.
   * @returns A function that removes the listener.
   * @example const off = panelsBridge.layouts.subscribe(() => refresh()); off(); */
  subscribe(cb: () => void): () => void;
}

/** A dock zone of the panel layout. */
export type PanelDockZone = "left" | "right" | "bottom";

/** A floating panel's frame, in CSS px from the panel area's top-left corner. */
export interface PanelRect {
  /** Left edge. */
  x: number;
  /** Top edge. */
  y: number;
  /** Width. */
  w: number;
  /** Height. */
  h: number;
}

/** A panel put into a docked zone. */
export interface DockedPanelPlacement {
  /** Discriminant. */
  state: "docked";
  /** The zone. */
  zone: PanelDockZone;
  /** The zone's width (left and right) or height (bottom) in CSS px; absent keeps it. */
  size?: number;
  /** The fraction of the zone's height the panel's group takes among the zone's stacked groups,
   * above 0 and below 1; absent keeps it. A zone with one group gives it everything. */
  share?: number;
  /** Folds the bottom zone to its tab strip, or unfolds it; only that zone folds. */
  collapsed?: boolean;
}

/** A panel put as a tab beside another, docked one. */
export interface TabbedPanelPlacement {
  /** Discriminant. */
  state: "tab";
  /** The panel whose tab group it joins. */
  beside: string;
}

/** Where a docked panel is. */
export interface DockedPanelPosition {
  /** Discriminant. */
  state: "docked";
  /** The zone. */
  zone: PanelDockZone;
  /** The zone's width (left and right) or height (bottom) in CSS px. */
  size: number;
  /** The panels of its tab group, in tab order. */
  tabs: string[];
  /** The fraction of the zone's height its group takes. */
  share: number;
  /** Whether the zone is folded to its tab strip. */
  collapsed: boolean;
}

/** A panel floating over the layout. */
export interface FloatingPanelPlacement<Frame = Partial<PanelRect>> {
  /** Discriminant. */
  state: "floating";
  /** The parts of the frame to set; the others keep their value, or take the Float menu entry's. */
  rect?: Frame;
}

/** A panel minimized to its chip. */
export interface MinimizedPanelPlacement {
  /** Discriminant. */
  state: "minimized";
}

/** Where the panel menu and a drag can put a panel. Popping out needs a click in the browser and
 * is not among them. */
export type PanelPlacement = DockedPanelPlacement | TabbedPanelPlacement | FloatingPanelPlacement | MinimizedPanelPlacement;

/** Where a panel is now. */
export type PanelPosition =
  | DockedPanelPosition
  | Required<FloatingPanelPlacement<PanelRect>>
  | MinimizedPanelPlacement
  | OffScreenPanelPosition;

/** A panel in its own window, or closed. */
export interface OffScreenPanelPosition {
  /** Discriminant. */
  state: "popped-out" | "closed";
}

/** Imperative panel-host control by panel id. */
export interface PanelsApi {
  /** Put panel `id` where the panel menu or a drag would: minimized, floating (moved and sized),
   * docked (with the zone's size, its share of the zone and the zone's fold) or a tab beside a
   * docked panel. A panel that is closed is opened there.
   * @param id - The panel id.
   * @param placement - Where it goes. */
  place(id: string, placement: PanelPlacement): void;
  /** Where panel `id` is.
   * @param id - The panel id to query.
   * @returns Its position; `closed` for a panel that is nowhere. */
  position(id: string): PanelPosition;
  /** The account's named layouts. */
  readonly layouts: PanelLayoutsApi;
  /** Open (docking/floating per the panel's persisted layout) the panel `id`.
   * @param id - The panel id to open. */
  open(id: string): void;
  /** Close the panel `id`.
   * @param id - The panel id to close. */
  close(id: string): void;
  /** Bring the panel `id` to the front / make it the active tab in its group.
   * @param id - The panel id to focus. */
  focus(id: string): void;
  /** Show the panel `id` when it is closed, minimized, or open but hidden (a background tab,
   * a covered floating window, or not the compact view's shown panel); minimize it when it is
   * already in front.
   * @param id - The panel id to toggle. */
  toggle(id: string): void;
  /** Whether panel `id` is currently placed anywhere visible (docked, floating, or
   * popped-out) rather than minimized or closed.
   * @param id - The panel id to query.
   * @returns `true` iff `id` is open. */
  isOpen(id: string): boolean;
  /** Replace the whole panel arrangement with the default for the current device shape. */
  resetLayout(): void;
  /** Bring forward the open panel whose content holds the `data-tour` anchor `anchor`, so the
   * anchor is on screen: a background tab becomes the active tab, a covered floating window
   * rises, and in the compact view the panel becomes the shown view. A minimized, closed or
   * popped-out panel is left as it is.
   * @param anchor - The tour anchor id, as a tour step's `target`.
   * @returns `true` iff an open panel holds the anchor and is now in front. */
  revealAnchor(anchor: string): boolean;
  /** Listen for floating windows being resized (a drag of the frame's edge, or the same through
   * the API). Called after the layout accepts the new size.
   * @param listener - Called with the resized panel's id and its new size in CSS px.
   * @returns A function that removes the listener.
   * @example const off = panelsBridge.onResized((id, size) => console.warn(id, size.w)); off(); */
  onResized(listener: (panelId: string, size: PanelSize) => void): () => void;
}

/** Subscription to panels the host closed, whatever the gesture: the tab menu's Close, a frame
 * close button, Escape on a floating panel, the compact view's close control, or an API close. */
export interface PanelCloseEvents {
  /** Listen for panels leaving the layout through a close.
   * @param listener - Called with the id of each panel the host closed.
   * @returns A function that removes the listener.
   * @example const off = panelsBridge.onClosed((id) => console.log(id)); off(); */
  onClosed(listener: (id: string) => void): () => void;
}

/** Read-only live view of the bound panel host's layout, for a surface that
 * renders somewhere else entirely (e.g. the statusbar's `panel-dock` chip
 * strip) — the panel-manager module's `PanelsController` implements this
 * alongside `PanelsApi`, and both are bound in the same `bind()` call. */
export interface PanelsChipsView {
  /** Ids of the currently minimized panels. */
  readonly minimized: readonly string[];
  /** Panel metadata (icon/labelKey), gmOnly-filtered, keyed by panel id. */
  readonly metaMap: ReadonlyMap<string, PanelMeta>;
  /** Restore a minimized panel `id` to its prior placement.
   * @param id - The minimized panel id to restore. */
  restore(id: string): void;
}

/**
 * Late-binding {@link PanelsApi}/{@link PanelsChipsView} implementation: every call and read
 * delegates to the bound host once {@link PanelsBridge.bind} runs. Before that, the two are
 * treated differently — the imperative METHODS no-op with a one-time logged warning (not a
 * silent forever no-op), while the READS (`minimized`, `metaMap`) return an empty value
 * silently, since an unbound read is the ordinary pre-bind render state rather than a
 * misuse worth warning about.
 */
export class PanelsBridge implements PanelsApi, PanelsChipsView, PanelCloseEvents {
  /** Listeners registered through {@link PanelsBridge.onClosed}; held here, not on the bound host,
   * so a listener added before {@link PanelsBridge.bind} still hears closes after it. */
  #closedListeners = new Set<(id: string) => void>();
  /** Listeners registered through {@link PanelsBridge.onResized}; held here so a listener added
   * before {@link PanelsBridge.bind} still hears resizes after it. */
  #resizedListeners = new Set<(panelId: string, size: PanelSize) => void>();
  /** The bound host, or `null` before {@link PanelsBridge.bind} runs. `$state`: a reader that
   * evaluates `minimized`/`metaMap` inside a Svelte `$derived`/template BEFORE `bind()` runs
   * (the panel host mounts later than callers that read AppContext.panels) must still see the
   * bound implementation once it arrives — a plain field carries no reactive signal, so a
   * derived that already ran with `#impl === null` would stay frozen at `[]`/empty forever. */
  #impl = $state<(PanelsApi & PanelsChipsView) | null>(null);
  /** Listeners registered through `layouts.subscribe`; held here so a listener added before
   * {@link PanelsBridge.bind} still hears changes after it. */
  #layoutListeners = new Set<() => void>();
  /** Whether `#warnOnce` has already logged for this instance. */
  #warned = false;

  /** The named layouts, forwarded to the bound host. Reads are empty and silent before
   * {@link PanelsBridge.bind}; the mutators warn once and no-op, like the rest of the bridge. */
  readonly layouts: PanelLayoutsApi = {
    list: () => this.#impl?.layouts.list() ?? [],
    save: (name) => {
      if (!this.#impl) return this.#warnOnce();
      this.#impl.layouts.save(name);
    },
    load: (name) => {
      if (!this.#impl) return this.#warnOnce();
      this.#impl.layouts.load(name);
    },
    remove: (name) => {
      if (!this.#impl) return this.#warnOnce();
      this.#impl.layouts.remove(name);
    },
    subscribe: (cb) => {
      this.#layoutListeners.add(cb);
      return () => {
        this.#layoutListeners.delete(cb);
      };
    },
  };

  /** Build an unbound bridge; every call/read no-ops until {@link PanelsBridge.bind} runs.
   * @param logger - Used to emit the one-time "used before bind()" warning.
   * @example new PanelsBridge(logger);
   */
  constructor(private readonly logger: Logger) {}

  /** Bind the real panel-host implementation; subsequent calls delegate.
   * @param impl - The panel-manager module's controller, implementing both interfaces.
   * @example panelsBridge.bind(panelsController);
   */
  bind(impl: PanelsApi & PanelsChipsView): void {
    this.#impl = impl;
    impl.onResized((panelId, size) => {
      for (const listener of [...this.#resizedListeners]) listener(panelId, size);
    });
    impl.layouts.subscribe(() => {
      for (const listener of [...this.#layoutListeners]) listener();
    });
  }

  /** Register a listener for floating-window resizes; works before and after {@link PanelsBridge.bind}.
   * @param listener - Called with the resized panel's id and its new size in CSS px.
   * @returns A function that removes the listener.
   * @example const off = panelsBridge.onResized((id, size) => console.warn(id, size.h)); off();
   */
  onResized(listener: (panelId: string, size: PanelSize) => void): () => void {
    this.#resizedListeners.add(listener);
    return () => {
      this.#resizedListeners.delete(listener);
    };
  }

  /** Log the "used before bind()" warning exactly once per instance; subsequent calls no-op.
   * @example this.#warnOnce();
   */
  #warnOnce(): void {
    if (this.#warned) return;
    this.#warned = true;
    this.logger.warn("PanelsBridge used before bind(); calls are no-ops until the panel host binds");
  }

  /** Register a listener for panels the host closed.
   * @param listener - Called with the id of each panel the host closed.
   * @returns A function that removes the listener.
   * @example const off = panelsBridge.onClosed((id) => sheets.closeDocument(id)); off();
   */
  onClosed(listener: (id: string) => void): () => void {
    this.#closedListeners.add(listener);
    return () => {
      this.#closedListeners.delete(listener);
    };
  }

  /** Tell every {@link PanelsBridge.onClosed} listener that the host closed panel `id`. The panel
   * host calls this for each close op that changed the layout.
   * @param id - The id of the panel that was closed.
   * @example panelsBridge.notifyClosed("sheet:doc1");
   */
  notifyClosed(id: string): void {
    for (const listener of [...this.#closedListeners]) listener(id);
  }

  /** Forward to the bound host; warns once and no-ops before `bind()`.
   * @param id - The panel id.
   * @param placement - Where it goes.
   * @example panelsBridge.place("chat:panel", { state: "floating", rect: { x: 40, y: 40 } });
   */
  place(id: string, placement: PanelPlacement): void {
    if (this.#impl) this.#impl.place(id, placement);
    else this.#warnOnce();
  }

  /** Forward to the bound host; `closed` and silent before `bind()`, like
   * {@link PanelsBridge.isOpen}.
   * @param id - The panel id to query.
   * @returns Where the panel is.
   * @example panelsBridge.position("chat:panel");
   */
  position(id: string): PanelPosition {
    return this.#impl?.position(id) ?? { state: "closed" };
  }

  /** Forward to the bound host; warns once (see `#warnOnce`) and no-ops
   * before `bind()`.
   * @param id - The panel id to open.
   * @returns Nothing.
   * @example panelsBridge.open("chat:panel");
   */
  open(id: string): void {
    if (!this.#impl) return this.#warnOnce();
    this.#impl.open(id);
  }

  /** Forward to the bound host; warns once and no-ops before `bind()`.
   * @param id - The panel id to close.
   * @returns Nothing.
   * @example panelsBridge.close("chat:panel");
   */
  close(id: string): void {
    if (!this.#impl) return this.#warnOnce();
    this.#impl.close(id);
  }

  /** Forward to the bound host; warns once and no-ops before `bind()`.
   * @param id - The panel id to focus.
   * @returns Nothing.
   * @example panelsBridge.focus("chat:panel");
   */
  focus(id: string): void {
    if (!this.#impl) return this.#warnOnce();
    this.#impl.focus(id);
  }

  /** Forward to the bound host; warns once and no-ops before `bind()`. The host shows a hidden
   * panel and minimizes one that is already in front (see {@link PanelsApi.toggle}).
   * @param id - The panel id to toggle.
   * @returns Nothing.
   * @example panelsBridge.toggle("chat:panel");
   */
  toggle(id: string): void {
    if (!this.#impl) return this.#warnOnce();
    this.#impl.toggle(id);
  }

  /** Forward to the bound host; warns once and no-ops before `bind()`.
   * @returns Nothing.
   * @example panelsBridge.resetLayout();
   */
  resetLayout(): void {
    if (!this.#impl) return this.#warnOnce();
    this.#impl.resetLayout();
  }

  /** Forward to the bound host; `false` and silent (no warning) before `bind()`, like
   * {@link PanelsBridge.isOpen}.
   * @param anchor - The tour anchor id to bring forward.
   * @returns Whether an open panel holding the anchor is now in front, or `false` if unbound.
   * @example panelsBridge.revealAnchor("chat-composer.input");
   */
  revealAnchor(anchor: string): boolean {
    return this.#impl?.revealAnchor(anchor) ?? false;
  }

  /** Read-through to the bound host's live layout, like `minimized`/`metaMap` below —
   * `false` and silent (no warning) before `bind()`, since an unbound read is the
   * ordinary pre-bind render state rather than a misuse worth warning about. Reading
   * this inside a Svelte `$derived`/template establishes a reactive dependency on the
   * bound controller's layout the same way `minimized`/`metaMap` do.
   * @param id - The panel id to query.
   * @returns Whether `id` is open, or `false` if unbound.
   * @example panelsBridge.isOpen("chat:panel");
   */
  isOpen(id: string): boolean {
    return this.#impl?.isOpen(id) ?? false;
  }

  /** Live minimized-panel ids; reads through to the bound controller's `$state`
   * so a caller reading this inside a Svelte `$derived`/template establishes a
   * reactive dependency on layout changes made after `bind()`, from any
   * surface. Empty until bound.
   * @returns The bound host's minimized-panel ids, or `[]` if unbound.
   */
  get minimized(): readonly string[] {
    return this.#impl?.minimized ?? [];
  }

  /** Live panel metadata map (icon/labelKey), gmOnly-filtered by the bound
   * controller. Empty until bound.
   * @returns The bound host's panel metadata map, or an empty map if unbound.
   */
  get metaMap(): ReadonlyMap<string, PanelMeta> {
    return this.#impl?.metaMap ?? new Map();
  }

  /** Forward to the bound host; warns once and no-ops before `bind()`.
   * @param id - The minimized panel id to restore.
   * @returns Nothing.
   * @example panelsBridge.restore("chat:panel");
   */
  restore(id: string): void {
    if (!this.#impl) return this.#warnOnce();
    this.#impl.restore(id);
  }
}
