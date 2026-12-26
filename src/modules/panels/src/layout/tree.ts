// Pure layout tree + reducer for the panel-manager host. Engine-agnostic: no Svelte,
// no dockview, no ui-kit — a host component maps this state onto whatever docking widget
// it renders (dockview-core, in this codebase). All mutating functions return a NEW object;
// unchanged-input calls return the SAME reference so a host can cheaply skip a re-render.
import type { ZoneId, PanelSize } from "@shadowcat/core";

/** A `DefaultPlacement` whose docked `startClosed` is a plain boolean. A contribution may declare
 * a role list there; the controller resolves it against the session role, and every layout
 * function takes this resolved form so an unresolved list is a type error rather than a value
 * read as "closed for everyone". */
export type ResolvedDefaultPlacement =
  | {
      /** Starts docked into a `ZoneId`. */
      kind: "docked";
      /** The dock zone to start docked into. */
      zone: ZoneId;
      /** Ascending sort key among panels docked in the same zone; default 0. */
      order?: number;
      /** Id of the dock group, within the zone, the panel's tab joins; absent joins `"main"`. */
      group?: string;
      /** Leaves the panel out of the default layout when `true`; opening it then places it here. */
      startClosed?: boolean;
    }
  | {
      /** Starts minimized. */
      kind: "minimized";
    }
  | {
      /** Starts floating. */
      kind: "floating";
      /** The window's starting size in CSS px; absent opens it at the panel manager's default size. */
      size?: PanelSize;
    };

/** A floating panel's position and size, in CSS px relative to the panel host's own
 * container (not the viewport). Carried on `floating` entries and on the `float`/
 * `resizeFloating` ops; the reducer never reads a viewport, so these stay whatever the
 * caller supplied. `x`/`y` may be negative (a panel legitimately dragged partway
 * off-screen); `w`/`h` are never negative (see `isRect`, which enforces
 * this on decode). */
export interface Rect {
  /** Host-relative CSS px (see this interface's own doc); may be negative (dragged partway off-screen). */
  x: number;
  /** Host-relative CSS px (see this interface's own doc); may be negative (dragged partway off-screen). */
  y: number;
  /** CSS px; never negative — enforced by `isRect` on decode. */
  w: number;
  /** CSS px; never negative — enforced by `isRect` on decode. */
  h: number;
}

/** A popped-out window's screen position and size, in `window.open` feature
 * semantics (screen-absolute CSS px, unlike `Rect`'s host-relative
 * coordinates). Carried on `popouts` entries and on the `popOut`/
 * `updatePopoutGeometry` ops. `left`/`top` may be negative (a monitor left
 * of/above the primary); `width`/`height` are always positive (see
 * `isScreenRect`, which enforces this on decode). */
export interface ScreenRect {
  /** Screen-absolute CSS px (see this interface's own doc); may be negative (multi-monitor). */
  left: number;
  /** Screen-absolute CSS px (see this interface's own doc); may be negative (multi-monitor). */
  top: number;
  /** CSS px; always positive — enforced by `isScreenRect` on decode. */
  width: number;
  /** CSS px; always positive — enforced by `isScreenRect` on decode. */
  height: number;
}

/** One popped-out child window's arrangement record: which panels it holds
 * (tab order) and its last known screen rect. PERSISTED as data only — the
 * live `Window` handle is the engine's, never serialized. INVARIANT: `panels`
 * is never empty — a window whose last panel leaves is dropped from
 * `ExpandedLayout.popouts` entirely (see `detach`). */
export interface PopoutWindowLayout {
  /** Engine-agnostic window identity, minted by the engine at pop-out time
   * (see `LayoutOp.popOut`). The tree never interprets it; ops address a
   * window by it. */
  key: string;
  /** Panels in this window, in tab order. */
  panels: string[];
  /** Last known screen rect, or null when never observed (e.g. a window
   * migrated from a blob that recorded no geometry). */
  rect: ScreenRect | null;
  /** True on an entry retained after reload-rehydration floated its panels
   * (see `PanelsController.#rehydratePoppedOut`): the window is NOT live — its
   * panels are located wherever they actually live — and the entry exists
   * purely as the arrangement record a later restore gesture re-opens.
   * `locate` skips dormant entries, so a listed panel is never resolved
   * through one. Absent/false on a live window. */
  dormant?: boolean;
}

/** One tab strip within a zone. `size` is this group's fraction (0..1) of the zone. */
export interface GroupNode {
  /** Panel ids in this group, in tab-strip order. */
  tabs: string[];
  /** The currently-selected tab. INVARIANT: must be a member of `tabs` — checked by
   * `isReferentiallyConsistent` on decode; the type does not enforce it. */
  active: string;
  /** This group's fraction (0..1) of the zone; see this interface's own doc. */
  size: number;
  /** The `DefaultPlacement` docked `group` id this group was created for; absent on a group no
   * grouped placement created. A placement naming a group joins the group carrying that key. */
  key?: string;
  /** Lowest `DefaultPlacement` `order` among the panels placed into this group; absent reads as 0.
   * Groups of a zone stack top to bottom in ascending `order` at creation. */
  order?: number;
}

/** A dock zone. `size` is the zone's own px basis (independent of its groups' fractions). */
export interface ZoneNode {
  /** The zone's tab groups, in display order. */
  groups: GroupNode[];
  /** True while the zone renders at its tab-strip height only; `size` is kept for the expand.
   * Absent means expanded. */
  collapsed?: boolean;
  /** The zone's own px basis, independent of its groups' fractions; see this interface's
   * own doc. */
  size: number;
}

/** The "expanded" (non-compact) view's full layout state: the three dock zones, floating
 * panels, minimized panels, and popped-out windows. `locate` treats these four locations plus
 * "closed" as mutually exclusive and exhaustive for a given panel id (see `detach`'s own doc
 * comment). */
export interface ExpandedLayout {
  /** All three `ZoneId` keys are always present, even with empty groups — callers never
   * guard a missing zone. */
  zones: Record<ZoneId, ZoneNode>;
  /** Floating (undocked, freely positioned) panels; order is not display-significant, z is
   * carried per-entry. */
  floating: {
    /** The floating panel's id. */
    id: string;
    /** Its on-screen position and size. */
    rect: Rect;
    /** Stacking order among floating panels; kept contiguous 0..n-1 by `compactZ`. */
    z: number;
  }[];
  /** Minimized panel ids; order is not display-significant. */
  minimized: string[];
  /** Popped-out child windows (dockview popouts), one `PopoutWindowLayout` per
   * window. A page load cannot reopen a popup (no user gesture), so a
   * persisted entry rehydrates to floating at controller construction; during
   * a live session an entry lands here only after a gesture-time
   * `addPopoutGroup` succeeds. */
  popouts: PopoutWindowLayout[];
}

/** The narrow-viewport (<48rem) view's layout state: a single-column `order` of panel ids
 * and which one is currently shown. Independent of `ExpandedLayout` — a panel's docked/
 * floating/minimized/popped-out location does not change when the host switches views. */
export interface CompactLayout {
  /** The currently-shown panel id; `null` when `order` is empty or nothing is selected. */
  activeView: string | null;
  /** Panel ids in display order for the compact (narrow-viewport) view. */
  order: string[];
}

/** The persisted root: a fixed schema `version` tag (for future migrations) plus the
 * expanded and compact views' independent state. The sole value type every reducer
 * function (`applyOp`, `prune`, `placeNewRegistrations`) and the persistence codec
 * (`encodeLayout`/`decodeLayout`) operate on. */
export interface PanelLayoutV1 {
  /** Fixed schema tag (see this interface's own doc) — a marker for a future migration path
   * to key off, not evidence one exists yet. */
  version: 1;
  /** The non-compact (wide-viewport) view's state. */
  expanded: ExpandedLayout;
  /** The compact (narrow-viewport) view's state; independent of `expanded` — see
   * `CompactLayout`'s own doc. */
  compact: CompactLayout;
}

/** Every state change `applyOp` can make. A host never mutates `PanelLayoutV1` directly —
 * it translates a gesture (engine event, menu command, persisted rehydration) into one of
 * these and dispatches it through `applyOp`. */
export type LayoutOp =
  | {
      /** Surface `id`: activates it if already docked, bumps it to front if already
       * floating, otherwise detaches (if minimized) and places it — see `applyOp`'s
       * `"open"` case. */
      op: "open";
      /** The panel to surface. */
      id: string;
      /** Where to place `id` when it is currently minimized or closed; ignored when `id`
       * is already docked or floating. Absent docks it in zone `"right"`, joining that
       * zone's first group as a focused tab (see `placeByPlacement`). */
      placement?: ResolvedDefaultPlacement;
      /** The size of the area floating windows live in. A floating `placement.size` is clamped
       * to it, leaving `FLOAT_MARGIN` px on every side. Absent leaves the size as given. */
      container?: ViewportSize;
    }
  | {
      /** Detach `id` from wherever it currently lives. */
      op: "close";
      /** The panel to close. */
      id: string;
    }
  | {
      /** Move `id` into a docked group. The one case with no no-op path: it always
       * reconstructs its target zone, even when nothing actually moved. */
      op: "dock";
      /** The panel to dock. */
      id: string;
      /** The target dock zone. */
      zone: ZoneId;
      /** The target group's index in `zone` AS IT STOOD BEFORE this op runs — see
       * `applyOp`'s `"dock"` case for why pre-detach indexing matters — or `"new"` to
       * open a fresh group. */
      group: number | "new";
      /** Insertion index within the target group's `tabs`; absent appends at the end. */
      tabIndex?: number;
    }
  | {
      /** Float `id`; a no-op (same-reference) if `id` is already floating — see
       * `applyOp`'s `"float"` case. */
      op: "float";
      /** The panel to float. */
      id: string;
      /** The floating position/size to place it at. */
      rect: Rect;
    }
  | {
      /** Minimize `id`; a no-op if already minimized. */
      op: "minimize";
      /** The panel to minimize. */
      id: string;
    }
  | {
      /** Restore a minimized `id` into a docked zone (joining the zone's first group as a
       * focused tab); a no-op if `id` is not currently minimized. */
      op: "restore";
      /** The panel to restore. */
      id: string;
      /** Where to dock `id`. Absent docks it in zone `"right"`; the controller fills in the
       * zone for the device shape. */
      placement?: ResolvedDefaultPlacement;
    }
  | {
      /** Activate one tab within a docked group; a no-op if `id` is not a member of that
       * group or already active. */
      op: "activeTab";
      /** The zone containing the target group. */
      zone: ZoneId;
      /** The target group's index within `zone`. */
      group: number;
      /** The tab within that group to activate. */
      id: string;
    }
  | {
      /** Set a zone's own px basis; a no-op if unchanged. */
      op: "resizeZone";
      /** The zone to resize. */
      zone: ZoneId;
      /** The zone's new px basis. */
      size: number;
    }
  | {
      /** Collapse a zone to its tab strip or expand it again, keeping the zone's `size`; a no-op
       * if the zone is already in the requested state. */
      op: "collapseZone";
      /** The zone to collapse or expand. */
      zone: ZoneId;
      /** True to collapse, false to expand. */
      collapsed: boolean;
    }
  | {
      /** Set one group's fraction of its zone; a no-op if unchanged. */
      op: "resizeGroup";
      /** The zone containing the target group. */
      zone: ZoneId;
      /** The target group's index within `zone`. */
      group: number;
      /** The group's new fraction (0..1) of the zone. */
      size: number;
    }
  | {
      /** Live re-drag/resize sync of an ALREADY-floating panel (mirrors `"resizeZone"`/
       * `"resizeGroup"`'s in-place update, not `"float"`'s detach-and-reinsert); a no-op
       * if `id` is not currently floating. */
      op: "resizeFloating";
      /** The floating panel to update. */
      id: string;
      /** The panel's new position/size. */
      rect: Rect;
      /** `true` when the gesture only moved the window: its size is the size it was already shown at
       * (possibly clamped smaller than its stored size), not a size the user chose, so a listener
       * remembering user-chosen sizes ignores it. Absent for a resize. */
      moveOnly?: boolean;
    }
  | {
      /** Select `id` as the compact view's shown panel; a no-op if `id` is not in
       * `CompactLayout.order` or already active. */
      op: "compactView";
      /** The panel to show. */
      id: string;
    }
  | {
      /** Mark `id` as rendered in popped-out window `key`; a no-op if already
       * popped-out — see `applyOp`'s `"popOut"` case. */
      op: "popOut";
      /** The panel being popped out. */
      id: string;
      /** The window's identity, minted by the engine at pop-out time (a fresh
       * key per gesture; a repeat key revives the retained dormant record —
       * see `applyOp`'s `"popOut"` case). */
      key: string;
      /** The window's screen rect as known at pop-out time, or null when not
       * (yet) observed. */
      rect: ScreenRect | null;
    }
  | {
      /** Record popped-out window `key`'s latest observed screen rect; a no-op
       * when no window `key` exists or the stored rect deep-equals `rect` —
       * see `applyOp`'s `"updatePopoutGeometry"` case. */
      op: "updatePopoutGeometry";
      /** The window whose rect is updated. */
      key: string;
      /** The window's new screen rect (null clears the record). */
      rect: ScreenRect | null;
    }
  | {
      /** Move `id` into EXISTING live window `key`'s panel list (a drag into an
       * already-open pop-out window); a no-op when no such window exists, when
       * the entry is dormant (a retained record has no live window to join), or
       * when `id` is already one of its panels — see `applyOp`'s
       * `"popOutInto"` case. */
      op: "popOutInto";
      /** The panel joining the window. */
      id: string;
      /** The window to join. */
      key: string;
    }
  | {
      /** Return a popped-out `id` into a docked zone (joining the zone's first group as a
       * focused tab); a no-op if `id` is not currently popped-out. */
      op: "popIn";
      /** The panel returning from a popped-out window. */
      id: string;
      /** Where to dock `id`. Absent docks it in zone `"right"`; the controller fills in the
       * zone for the device shape. */
      placement?: ResolvedDefaultPlacement;
    }
  | {
      /** Replace the whole arrangement with `layout` (loading a saved layout). The caller
       * supplies a layout already pruned to the registered panels. */
      op: "replace";
      /** The layout that becomes the live one. */
      layout: PanelLayoutV1;
    };

/** Where a single panel id currently lives, as returned by `locate`. Mutually exclusive
 * and exhaustive: a panel is in exactly one of these five states at any time (see
 * `detach`'s own doc comment for the invariant this relies on). */
export type PanelLocation =
  | {
      /** The panel is docked. */
      where: "docked";
      /** The zone it is docked in. */
      zone: ZoneId;
      /** Its group's index within `zone`. */
      group: number;
      /** Its tab's index within that group. */
      tabIndex: number;
    }
  | {
      /** The panel is floating. */
      where: "floating";
      /** Its index into `ExpandedLayout.floating`. */
      index: number;
    }
  | {
      /** The panel is minimized. */
      where: "minimized";
    }
  | {
      /** The panel is rendered in a popped-out child window. */
      where: "popped-out";
    }
  | {
      /** The panel is not present anywhere in the layout. */
      where: "closed";
    };

// The fixed dock-zone set every `ExpandedLayout.zones` record always has an entry for
// (see `ExpandedLayout`'s own doc comment) — an iteration order for the reducer's loops,
// not a priority. Mirrored (not shared) by `DockviewEngine`'s own `ZONE_IDS`, which walks the
// same three zones for its dockview-side reconciliation.
const ZONE_IDS: readonly ZoneId[] = ["right", "bottom", "left"];

// Px-basis defaults for a fresh zone. Arbitrary but stable; a host persists real sizes
// via `resizeZone` once the user drags a splitter.
const ZONE_DEFAULT_SIZE: Record<ZoneId, number> = { right: 320, bottom: 240, left: 320 };

// Floating-sheet cascade: a fixed base rect, offset a step per already-floating panel,
// wrapping every 6 so a burst of sheets never marches off-screen. Deterministic + pure
// so the reducer stays unit-testable (no viewport read). Value aligned with
// `PanelsController`'s own `REHYDRATE_FLOAT_BASE`/`REHYDRATE_FLOAT_STEP` (kept as a separate constant, not a
// shared import, so the two modules stay decoupled) — the same logical operation
// (reload -> float a persisted popout) must land at the same screen position
// regardless of which of the two call sites handles a given panel's registration timing.
// Nothing in either constant's type enforces this pairing; the two can drift
// silently unless something exercises both call sites and compares their output. That
// enforcement is the "cascade parity at index %i: a floating placement and
// a rehydrated popout land on the identical rect" test, not a runtime assertion here.
const SHEET_CASCADE_BASE: Rect = { x: 96, y: 96, w: 420, h: 520 };
const SHEET_CASCADE_STEP = 28;
/** Space in px kept free on every side of a floating window whose size is clamped to its container. */
const FLOAT_MARGIN = 16;

/** The rect a new floating window opens at: the cascade slot for the `n`th floating window at
 * `size` (the cascade base size when absent). With a `container`, the size is clamped to the
 * container minus `FLOAT_MARGIN` on each side and the window is shifted back inside that margin,
 * so a large window never hangs off the container's bottom or right edge.
 * @param n How many windows are already floating; picks the cascade slot.
 * @param size The requested size, or `undefined` for the cascade base size.
 * @param container The area floating windows live in, or `undefined` to leave the size unclamped.
 * @returns The rect to float the new window at.
 * @example
 * ```
 * // private function; not part of the public API — called by placeByPlacement
 * floatingRect(0, { w: 760, h: 820 }, { width: 1280, height: 800 });
 * ```
 */
function floatingRect(n: number, size: PanelSize | undefined, container: ViewportSize | undefined): Rect {
  const off = (n % 6) * SHEET_CASCADE_STEP;
  let w = size?.w ?? SHEET_CASCADE_BASE.w;
  let h = size?.h ?? SHEET_CASCADE_BASE.h;
  let x = SHEET_CASCADE_BASE.x + off;
  let y = SHEET_CASCADE_BASE.y + off;
  if (container) {
    w = Math.min(w, container.width - 2 * FLOAT_MARGIN);
    h = Math.min(h, container.height - 2 * FLOAT_MARGIN);
    x = Math.max(FLOAT_MARGIN, Math.min(x, container.width - FLOAT_MARGIN - w));
    y = Math.max(FLOAT_MARGIN, Math.min(y, container.height - FLOAT_MARGIN - h));
  }
  return { x, y, w, h };
}

/** Builds the zones sub-tree for a brand-new `PanelLayoutV1` — every zone
 * present with no groups, at its `ZONE_DEFAULT_SIZE` px basis.
 * @returns A fresh `right`/`bottom`/`left` record of empty `ZoneNode`s.
 * @example
 * ```
 * // private function; not part of the public API — used only by
 * // defaultLayout's initial-layout construction
 * emptyZones();
 * ```
 */
function emptyZones(): Record<ZoneId, ZoneNode> {
  return {
    right: { groups: [], size: ZONE_DEFAULT_SIZE.right },
    bottom: { groups: [], size: ZONE_DEFAULT_SIZE.bottom },
    left: { groups: [], size: ZONE_DEFAULT_SIZE.left },
  };
}

/** Equal-share renormalization of a zone's groups after a structural insert/remove.
 * Manual `resizeGroup` calls are NOT renormalized — only insert/remove touches sizes.
 * @param groups The zone's groups AFTER the structural insert/remove, in their final
 * membership.
 * @returns `groups` itself (the same reference) only for an empty input; for any non-empty
 * `groups`, `Array.prototype.map` always allocates a new array here, even when every member's
 * `size` already equals `1 / groups.length` — in that case only the individual `GroupNode`
 * elements are reused (`g.size === size ? g : ...`), not the outer array.
 * @example
 * ```
 * // private function; not part of the public API — called only by detach,
 * // placeByPlacement, dock, and prune after a group is added or removed
 * renormalize([{ tabs: ["chat"], active: "chat", size: 1 }]);
 * ```
 */
function renormalize(groups: GroupNode[]): GroupNode[] {
  if (groups.length === 0) return groups;
  const size = 1 / groups.length;
  return groups.map((g) => (g.size === size ? g : { ...g, size }));
}

/** Reassigns floating z to a contiguous 0..n-1 range (ascending by current z), bounding
 * growth — repeated `open`/`float` focus-bumps never inflate z without limit.
 * @param floating The floating entries to reassign z for, in any order.
 * @returns A copy sorted ascending by z with each entry's z rewritten to its position in
 * that sort; an entry already at its correct z is reused untouched (not a whole-array
 * same-reference contract — the returned array is always a new one when reordering, but
 * unaffected entries keep their own object reference).
 * @example
 * ```
 * // private function; not part of the public API — called after every op that adds,
 * // removes, or re-orders a floating panel
 * compactZ([{ id: "chat", rect: { x: 0, y: 0, w: 1, h: 1 }, z: 3 }]);
 * ```
 */
function compactZ(
  floating: ExpandedLayout["floating"],
): ExpandedLayout["floating"] {
  return [...floating]
    .sort((a, b) => a.z - b.z)
    .map((f, i) => (f.z === i ? f : { ...f, z: i }));
}

/** Finds `id`'s current location in `l`. Every mutating op that relocates a panel calls
 * this first, then passes the result to `detach`.
 * @param l The layout to search.
 * @param id The panel id to locate.
 * @returns `id`'s location: `docked` (zone/group index/tabIndex), `floating` (index into
 * `expanded.floating`), `minimized`, `popped-out`, or `closed` when `id` is absent from
 * every one of those.
 * @example
 * ```ts
 * import { locate, defaultLayout } from "@shadowcat/module-panels";
 *
 * const layout = defaultLayout([]);
 * locate(layout, "chat"); // { where: "closed" }
 * ```
 */
export function locate(l: PanelLayoutV1, id: string): PanelLocation {
  for (const zone of ZONE_IDS) {
    const groups = l.expanded.zones[zone].groups;
    for (let g = 0; g < groups.length; g++) {
      const tabIndex = groups[g].tabs.indexOf(id);
      if (tabIndex !== -1) return { where: "docked", zone, group: g, tabIndex };
    }
  }
  const fi = l.expanded.floating.findIndex((f) => f.id === id);
  if (fi !== -1) return { where: "floating", index: fi };
  if (l.expanded.minimized.includes(id)) return { where: "minimized" };
  // Dormant entries are skipped: they are retained arrangement records, not
  // live windows — their panels are located wherever they actually live.
  if (l.expanded.popouts.some((w) => w.dormant !== true && w.panels.includes(id))) return { where: "popped-out" };
  return { where: "closed" };
}

/** Removes `id` from wherever it currently lives (INVARIANT: at most one location holds
 * it, so this is exhaustive). Used by every mutating op that relocates a panel; total —
 * a "closed" location is a no-op that returns the SAME reference.
 * @param l The layout to detach `id` from.
 * @param id The panel id to detach.
 * @returns A tuple of the resulting layout (`l` itself if `id` was already closed) and the
 * `PanelLocation` `id` was detached FROM, which callers use to decide where to re-place it.
 * @example
 * ```
 * // private function; not part of the public API — called by every op in applyOp
 * // that relocates a panel (open, dock, float, minimize, popOut, popOutInto, popIn)
 * declare const layout: import("./tree").PanelLayoutV1;
 * detach(layout, "chat");
 * ```
 */
function detach(l: PanelLayoutV1, id: string): [PanelLayoutV1, PanelLocation] {
  const loc = locate(l, id);
  switch (loc.where) {
    case "closed":
      return [l, loc];
    case "minimized": {
      const minimized = l.expanded.minimized.filter((m) => m !== id);
      return [{ ...l, expanded: { ...l.expanded, minimized } }, loc];
    }
    case "floating": {
      const floating = compactZ(l.expanded.floating.filter((_, i) => i !== loc.index));
      return [{ ...l, expanded: { ...l.expanded, floating } }, loc];
    }
    case "popped-out": {
      // Remove `id` from its (non-dormant — `locate` never resolves through a
      // dormant one) window's panel list; an emptied window entry is dropped
      // entirely (`PopoutWindowLayout`'s never-empty `panels` invariant).
      const popouts = l.expanded.popouts
        .map((w) => (w.dormant === true || !w.panels.includes(id) ? w : { ...w, panels: w.panels.filter((p) => p !== id) }))
        .filter((w) => w.panels.length > 0);
      return [{ ...l, expanded: { ...l.expanded, popouts } }, loc];
    }
    case "docked": {
      const zoneNode = l.expanded.zones[loc.zone];
      const group = zoneNode.groups[loc.group];
      const tabs = group.tabs.filter((t) => t !== id);
      const groups =
        tabs.length === 0
          ? renormalize(zoneNode.groups.filter((_, i) => i !== loc.group))
          : zoneNode.groups.map((g, i) =>
              i === loc.group ? { ...g, tabs, active: group.active === id ? tabs[0] : group.active } : g,
            );
      return [
        { ...l, expanded: { ...l.expanded, zones: { ...l.expanded.zones, [loc.zone]: { ...zoneNode, groups } } } },
        loc,
      ];
    }
  }
}

/** The group key a docked placement that names no `group` belongs to. */
const MAIN_GROUP = "main";

/** Inserts `node` into a zone's groups before the first group with a strictly greater `order`
 * (an absent `order` reads as 0), else last: groups with equal `order` keep creation order.
 * @param groups The zone's groups, without `node`.
 * @param node The group to insert.
 * @returns A new array with `node` inserted.
 * @example
 * ```
 * // private function; not part of the public API — called only by placeByPlacement
 * insertGroupByOrder([], { tabs: ["chat"], active: "chat", size: 1 });
 * ```
 */
function insertGroupByOrder(groups: GroupNode[], node: GroupNode): GroupNode[] {
  const at = groups.findIndex((g) => (g.order ?? 0) > (node.order ?? 0));
  return at === -1 ? [...groups, node] : [...groups.slice(0, at), node, ...groups.slice(at)];
}

/** Places a detached panel per an explicit or defaulted placement. Falls back to the
 * "right" zone when no zone is given — used by op-driven `open`/`restore`,
 * where the caller is actively surfacing the panel (unlike `defaultLayout`, where an
 * absent `PanelMeta.defaultPlacement` means launcher-only/closed).
 * A docked placement joins the zone's group for its `group` key as a focused tab, or starts
 * that group, ordered among the zone's groups by `order`.
 * @param l The layout to place `id` into. Caller guarantees `id` is already detached (not
 * present in any zone/floating/minimized/popped-out location).
 * @param id The panel id to place.
 * @param placement The explicit or defaulted placement; `undefined` docks the panel in zone
 * "right" (a focused tab of that zone's main group, or a new group when the zone has none).
 * @param container The area floating windows live in; a floating placement's size is clamped to it. Absent leaves the size as given.
 * @returns The resulting layout, with `id` placed per `placement`.
 * @example
 * ```
 * // private function; not part of the public API — called by applyOp's "open"/"restore"/
 * // "popIn" cases after detach, and by placeNewRegistrations for a new registration
 * declare const layout: import("./tree").PanelLayoutV1;
 * placeByPlacement(layout, "chat", { kind: "docked", zone: "right" });
 * ```
 */
function placeByPlacement(l: PanelLayoutV1, id: string, placement?: ResolvedDefaultPlacement, container?: ViewportSize): PanelLayoutV1 {
  if (placement?.kind === "floating") {
    const rect = floatingRect(l.expanded.floating.length, placement.size, container);
    const maxZ = l.expanded.floating.reduce((m, f) => Math.max(m, f.z), -1);
    const floating = compactZ([...l.expanded.floating, { id, rect, z: maxZ + 1 }]);
    return { ...l, expanded: { ...l.expanded, floating } };
  }
  if (placement?.kind === "minimized") {
    return { ...l, expanded: { ...l.expanded, minimized: [...l.expanded.minimized, id] } };
  }
  const docked = placement?.kind === "docked" ? placement : undefined;
  const zone: ZoneId = docked?.zone ?? "right";
  const zoneNode = l.expanded.zones[zone];
  const key = docked?.group ?? MAIN_GROUP;
  const order = docked?.order ?? 0;
  // A panel joins the zone's group for its `group` key as a focused tab: a new group per opened
  // panel would split the zone into slivers. The "main" key (the default for a panel that names
  // none) also matches the first group no grouped placement created, so a layout built before
  // groups existed keeps its single shared group. A key with no group yet starts one, inserted
  // by ascending `order` (an explicit `dock` op with `group: "new"` is the way to ask for an
  // unkeyed separate one).
  const gi = zoneNode.groups.findIndex((g) => (key === MAIN_GROUP ? g.key === undefined || g.key === MAIN_GROUP : g.key === key));
  let groups: GroupNode[];
  if (gi === -1) {
    const created: GroupNode = {
      tabs: [id],
      active: id,
      size: 0,
      ...(key === MAIN_GROUP ? {} : { key }),
      ...(order === 0 ? {} : { order }),
    };
    groups = renormalize(insertGroupByOrder(zoneNode.groups, created));
  } else {
    const joined = zoneNode.groups[gi];
    const lowered = order < (joined.order ?? 0);
    const node: GroupNode = { ...joined, tabs: [...joined.tabs, id], active: id, ...(lowered ? { order } : {}) };
    groups = lowered
      ? insertGroupByOrder(
          zoneNode.groups.filter((_, i) => i !== gi),
          node,
        )
      : zoneNode.groups.map((g, i) => (i === gi ? node : g));
  }
  return { ...l, expanded: { ...l.expanded, zones: { ...l.expanded.zones, [zone]: { ...zoneNode, groups } } } };
}

/** The `open` op's expanded-tree effect: surfaces `o.id` wherever it lives (raising a docked
 * tab or the top floating window, or detaching a minimized/closed/popped-out panel and
 * placing it). Same-reference no-op when the panel is already in front.
 * @param l The layout to open the panel in.
 * @param id The panel id to open.
 * @param placement Where to place the panel when it is not already docked or floating; absent docks it in zone "right".
 * @param container The area floating windows live in, forwarded to `placeByPlacement`.
 * @returns The resulting layout, or `l` itself when the panel is already in front.
 * @example
 * ```
 * // private function; not part of the public API — called only by applyOp's "open" case
 * declare const layout: import("./tree").PanelLayoutV1;
 * openPanel(layout, "chat");
 * ```
 */
function openPanel(l: PanelLayoutV1, id: string, placement?: ResolvedDefaultPlacement, container?: ViewportSize): PanelLayoutV1 {
  const loc = locate(l, id);
  if (loc.where === "docked") {
    const zoneNode = l.expanded.zones[loc.zone];
    const group = zoneNode.groups[loc.group];
    if (group.active === id) return l;
    const groups = zoneNode.groups.map((g, i) => (i === loc.group ? { ...g, active: id } : g));
    return {
      ...l,
      expanded: { ...l.expanded, zones: { ...l.expanded.zones, [loc.zone]: { ...zoneNode, groups } } },
    };
  }
  if (loc.where === "floating") {
    const maxZ = l.expanded.floating.reduce((m, f) => Math.max(m, f.z), -1);
    const current = l.expanded.floating[loc.index];
    if (current.z === maxZ) return l;
    const floating = compactZ(
      l.expanded.floating.map((f, i) => (i === loc.index ? { ...f, z: maxZ + 1 } : f)),
    );
    return { ...l, expanded: { ...l.expanded, floating } };
  }
  // minimized, closed, or popped-out: detach (no-op if already closed), then surface it.
  const [l1] = detach(l, id);
  return placeByPlacement(l1, id, placement, container);
}

/** Makes `id` the compact view's shown panel when it is a member of `compact.order`.
 * @param l The layout to update.
 * @param id The panel id to show.
 * @returns The resulting layout, or `l` itself when `id` is not in `compact.order` or is already shown.
 * @example
 * ```
 * // private function; not part of the public API — called by applyOp's "open" case
 * declare const layout: import("./tree").PanelLayoutV1;
 * showInCompact(layout, "chat");
 * ```
 */
function showInCompact(l: PanelLayoutV1, id: string): PanelLayoutV1 {
  if (!l.compact.order.includes(id) || l.compact.activeView === id) return l;
  return { ...l, compact: { ...l.compact, activeView: id } };
}

/** Moves the compact view off `id` after it closes: to the nearest open panel after it in
 * `compact.order`, else the nearest before it, else none. `compact.order` itself is left
 * alone: it records every panel the layout has seen, so a closed panel stays known and is
 * never re-placed by a registration sync.
 * @param l The layout, with `id` already detached.
 * @param id The panel id that closed.
 * @returns The resulting layout, or `l` itself when `id` was not the shown view.
 * @example
 * ```
 * // private function; not part of the public API — called by applyOp's "close" case
 * declare const layout: import("./tree").PanelLayoutV1;
 * leaveCompact(layout, "chat");
 * ```
 */
function leaveCompact(l: PanelLayoutV1, id: string): PanelLayoutV1 {
  if (l.compact.activeView !== id) return l;
  const at = l.compact.order.indexOf(id);
  const isOpen = (other: string): boolean => {
    const where = locate(l, other).where;
    return where !== "closed" && where !== "minimized";
  };
  const after = l.compact.order.slice(at + 1).find(isOpen);
  const before = l.compact.order.slice(0, Math.max(at, 0)).reverse().find(isOpen);
  return { ...l, compact: { ...l.compact, activeView: after ?? before ?? null } };
}

/** The sole mutator of `PanelLayoutV1` — every panel-manager state change is a `LayoutOp`
 * dispatched through this reducer. SAME-REFERENCE NO-OP CONTRACT: when `o` would produce no
 * observable change to `l`, this returns `l` itself (not a structurally-equal copy) — see
 * each case's own guard above for what counts as a no-op there. `dock` is the one case with
 * no no-op path: it always reconstructs its target zone, even when detach found nothing to
 * move. Callers (persistence debounce, tests) rely on `toBe`, not deep equality, to detect
 * whether anything changed.
 * @param l The layout to apply `o` to.
 * @param o The op to apply.
 * @returns The resulting layout, or `l` itself when `o` changes nothing.
 * @example
 * ```ts
 * import { applyOp, defaultLayout } from "@shadowcat/module-panels";
 *
 * const layout = defaultLayout([]);
 * const next = applyOp(layout, { op: "open", id: "chat" });
 * ```
 */
export function applyOp(l: PanelLayoutV1, o: LayoutOp): PanelLayoutV1 {
  switch (o.op) {
    case "open": {
      const opened = openPanel(l, o.id, o.placement, o.container);
      // An already-in-front panel leaves `l` untouched; only a real open changes the compact view.
      return opened === l ? l : showInCompact(opened, o.id);
    }

    case "close": {
      const [l1] = detach(l, o.id);
      return leaveCompact(l1, o.id);
    }

    case "dock": {
      // CONTRACT: a numeric `o.group` indexes the target zone as it stood in `l`, the
      // layout passed INTO this op — not post-detach state. If `id` was the sole tab of
      // an earlier group in the SAME target zone, `detach` removes that group and shifts
      // every later index down by one; resolving `o.group` after `detach` would then land
      // one group too far. Resolve the target group's IDENTITY here, before `detach` runs,
      // and re-find that identity in the post-detach array. Identity is keyed on the
      // group's `tabs` array reference rather than the `GroupNode` object itself: when a
      // whole group elsewhere in the zone is removed, `detach`'s `renormalize` rebuilds
      // every surviving `GroupNode` (equal-share resize touches every group's `size`) but
      // reuses each one's original `tabs` array untouched.
      const preZoneNode = l.expanded.zones[o.zone];
      const preLen = preZoneNode.groups.length;
      const preGi = o.group !== "new" && preLen > 0 ? Math.min(Math.max(o.group, 0), preLen - 1) : -1;
      const targetTabs = preGi !== -1 ? preZoneNode.groups[preGi].tabs : null;

      const [l1] = detach(l, o.id);
      const zoneNode = l1.expanded.zones[o.zone];

      let gi = targetTabs ? zoneNode.groups.findIndex((g) => g.tabs === targetTabs) : -1;
      if (gi === -1 && targetTabs && zoneNode.groups.length === preLen) {
        // `detach` mutated the group's OWN `tabs` array in place — this only happens when
        // `id` was detached from WITHIN the target group itself (multi-tab group, still
        // present, just a new `tabs` array). Array length is unchanged, so the index is
        // still valid even though the `tabs` reference is not.
        gi = preGi;
      }

      let groups: GroupNode[];
      if (gi === -1) {
        groups = renormalize([...zoneNode.groups, { tabs: [o.id], active: o.id, size: 0 }]);
      } else {
        groups = zoneNode.groups.map((g, i) => {
          if (i !== gi) return g;
          const at = o.tabIndex === undefined ? g.tabs.length : Math.min(Math.max(o.tabIndex, 0), g.tabs.length);
          const tabs = [...g.tabs.slice(0, at), o.id, ...g.tabs.slice(at)];
          return { ...g, tabs, active: o.id };
        });
      }
      return {
        ...l1,
        expanded: { ...l1.expanded, zones: { ...l1.expanded.zones, [o.zone]: { ...zoneNode, groups } } },
      };
    }

    case "float": {
      // Same-reference no-op for an already-floating id, mirroring
      // "minimize"'s already-minimized guard below: a menu "Float" command on
      // a panel already floating would otherwise `detach` + re-add it at
      // `o.rect` (always `MENU_FLOAT_RECT` for a menu trigger — see
      // `opForMenuCommand`), silently discarding whatever rect the user
      // already dragged/resized it to. Drag gestures never reach this branch
      // for an already-floating panel in the first place: `classifyDrop`'s
      // `kind: "floating"` case has no producer in `DockviewEngine.#toDropSite`'s
      // translation (only `"edge"`/`"group"` sites are ever
      // built from a real drag), so every `float` op in this codebase is
      // menu-originated — this guard changes no drag-originated behavior.
      const loc = locate(l, o.id);
      if (loc.where === "floating") return l;
      const [l1] = detach(l, o.id);
      const maxZ = l1.expanded.floating.reduce((m, f) => Math.max(m, f.z), -1);
      const floating = compactZ([...l1.expanded.floating, { id: o.id, rect: o.rect, z: maxZ + 1 }]);
      return { ...l1, expanded: { ...l1.expanded, floating } };
    }

    case "minimize": {
      const loc = locate(l, o.id);
      if (loc.where === "minimized") return l;
      const [l1] = detach(l, o.id);
      return { ...l1, expanded: { ...l1.expanded, minimized: [...l1.expanded.minimized, o.id] } };
    }

    case "restore": {
      const loc = locate(l, o.id);
      if (loc.where !== "minimized") return l;
      const [l1] = detach(l, o.id);
      return placeByPlacement(l1, o.id, o.placement ?? { kind: "docked", zone: "right" });
    }

    case "activeTab": {
      const zoneNode = l.expanded.zones[o.zone];
      const group = zoneNode?.groups[o.group];
      if (!group || !group.tabs.includes(o.id) || group.active === o.id) return l;
      const groups = zoneNode.groups.map((g, i) => (i === o.group ? { ...g, active: o.id } : g));
      return { ...l, expanded: { ...l.expanded, zones: { ...l.expanded.zones, [o.zone]: { ...zoneNode, groups } } } };
    }

    case "resizeZone": {
      const zoneNode = l.expanded.zones[o.zone];
      if (zoneNode.size === o.size) return l;
      return { ...l, expanded: { ...l.expanded, zones: { ...l.expanded.zones, [o.zone]: { ...zoneNode, size: o.size } } } };
    }

    case "collapseZone": {
      const { collapsed: wasCollapsed, ...rest } = l.expanded.zones[o.zone];
      if ((wasCollapsed ?? false) === o.collapsed) return l;
      const zoneNode = o.collapsed ? { ...rest, collapsed: true } : rest;
      return { ...l, expanded: { ...l.expanded, zones: { ...l.expanded.zones, [o.zone]: zoneNode } } };
    }

    case "resizeGroup": {
      const zoneNode = l.expanded.zones[o.zone];
      const group = zoneNode?.groups[o.group];
      if (!group || group.size === o.size) return l;
      const groups = zoneNode.groups.map((g, i) => (i === o.group ? { ...g, size: o.size } : g));
      return { ...l, expanded: { ...l.expanded, zones: { ...l.expanded.zones, [o.zone]: { ...zoneNode, groups } } } };
    }

    case "resizeFloating": {
      // Live re-drag/resize sync of an ALREADY-floating panel (mirrors
      // "resizeZone"/"resizeGroup"'s in-place update, not "float"'s
      // detach-and-reinsert). No-ops for an id not currently floating —
      // engine-side, this op is only ever emitted for a panel the engine
      // itself already has open in a floating dockview group.
      const index = l.expanded.floating.findIndex((f) => f.id === o.id);
      if (index === -1) return l;
      const current = l.expanded.floating[index];
      if (
        current.rect.x === o.rect.x &&
        current.rect.y === o.rect.y &&
        current.rect.w === o.rect.w &&
        current.rect.h === o.rect.h
      ) {
        return l;
      }
      const floating = l.expanded.floating.map((f, i) => (i === index ? { ...f, rect: o.rect } : f));
      return { ...l, expanded: { ...l.expanded, floating } };
    }

    case "compactView": {
      if (!l.compact.order.includes(o.id) || l.compact.activeView === o.id) return l;
      return { ...l, compact: { ...l.compact, activeView: o.id } };
    }

    case "popOut": {
      // Same-reference no-op for an already-popped-out id, mirroring "float"'s
      // already-floating guard. The gesture-time `addPopoutGroup` in
      // `DockviewEngine` only emits this op AFTER a successful async open, so a
      // popped-out id here is always backed by a live child window.
      const loc = locate(l, o.id);
      if (loc.where === "popped-out") return l;
      const [l1] = detach(l, o.id);
      // A repeat `key` REPLACES that window's entry: the engine mints a fresh
      // key per gesture-time pop-out, so an entry already carrying the key is
      // the retained dormant record a restore gesture re-opens — its panel
      // list is redefined to `[o.id]` (the other recorded panels are placed by
      // their own ops) and the dormant marker clears.
      const entry: PopoutWindowLayout = { key: o.key, panels: [o.id], rect: o.rect };
      const existing = l1.expanded.popouts.findIndex((w) => w.key === o.key);
      const popouts =
        existing === -1 ? [...l1.expanded.popouts, entry] : l1.expanded.popouts.map((w, i) => (i === existing ? entry : w));
      return { ...l1, expanded: { ...l1.expanded, popouts } };
    }

    case "updatePopoutGeometry": {
      const index = l.expanded.popouts.findIndex((w) => w.key === o.key);
      if (index === -1) return l;
      const current = l.expanded.popouts[index].rect;
      const next = o.rect;
      const unchanged =
        (current === null && next === null) ||
        (current !== null &&
          next !== null &&
          current.left === next.left &&
          current.top === next.top &&
          current.width === next.width &&
          current.height === next.height);
      if (unchanged) return l;
      const popouts = l.expanded.popouts.map((w, i) => (i === index ? { ...w, rect: next } : w));
      return { ...l, expanded: { ...l.expanded, popouts } };
    }

    case "popOutInto": {
      const window = l.expanded.popouts.find((w) => w.key === o.key);
      // A dormant entry is a retained arrangement record, not a live window —
      // there is nothing to join until a `popOut` op revives it.
      if (!window || window.dormant === true || window.panels.includes(o.id)) return l;
      const [l1] = detach(l, o.id);
      // Re-find by key post-detach: detaching `id` from another window may
      // have rebuilt (or dropped) entries, but never the target — `id` is not
      // one of its panels (checked above).
      const popouts = l1.expanded.popouts.map((w) => (w.key === o.key ? { ...w, panels: [...w.panels, o.id] } : w));
      return { ...l1, expanded: { ...l1.expanded, popouts } };
    }

    case "popIn": {
      // Returns a popped-out panel to a docked zone (mirrors "restore"). Emitted by the engine
      // when a popout window closes; the menu's dock/float/minimize commands pop a panel in via their own ops
      // (detach handles the "popped-out" source location, dropping the window
      // entry entirely when its `panels` list empties).
      const loc = locate(l, o.id);
      if (loc.where !== "popped-out") return l;
      const [l1] = detach(l, o.id);
      return placeByPlacement(l1, o.id, o.placement ?? { kind: "docked", zone: "right" });
    }

    case "replace":
      return o.layout;
  }
}

/** Drops every id not in `known` from all four locations (zones/floating/minimized/popout
 * windows) plus
 * `compact.order`, repairing `active`/`activeView` to a surviving member (or the group's/
 * order's new first entry). A popout window whose `panels` list is emptied by
 * pruning is dropped entirely (`PopoutWindowLayout`'s never-empty invariant),
 * dormant entries included. A zone's groups are renormalized — ALL surviving groups in
 * that zone get an equal-share `size`, not just the affected one — whenever pruning drops
 * a whole group from it; a group that merely lost one of several tabs (but is not itself
 * dropped) keeps every group's manually-set size untouched.
 * SAME-REFERENCE NO-OP CONTRACT: when `known` already contains every id anywhere in `l`,
 * this returns `l` itself (not a structurally-equal copy) — every zone/group/floating-
 * entry/compact-order reference is reused untouched. Callers (e.g. `PanelsController`)
 * rely on this to decide whether a prune pass actually changed anything worth persisting,
 * exactly like every no-op branch of `applyOp` above.
 * A null `compact.activeView` is kept as null (no panel is shown); only a non-null view whose
 * panel was dropped falls back to the first surviving panel.
 * @param l The layout to prune.
 * @param known The set of panel ids still registered; anything else is dropped.
 * @returns The pruned layout, or `l` itself when nothing needed dropping or repairing.
 * @example
 * ```ts
 * import { prune, defaultLayout } from "@shadowcat/module-panels";
 *
 * const layout = defaultLayout([{ id: "chat" }]);
 * prune(layout, new Set(["chat"])); // no-op: chat is still known
 * ```
 */
export function prune(l: PanelLayoutV1, known: ReadonlySet<string>): PanelLayoutV1 {
  let changed = false;
  const zones = {} as Record<ZoneId, ZoneNode>;
  for (const zone of ZONE_IDS) {
    const zoneNode = l.expanded.zones[zone];
    const groups: GroupNode[] = [];
    let zoneChanged = false;
    for (const g of zoneNode.groups) {
      const tabs = g.tabs.filter((t) => known.has(t));
      if (tabs.length === 0) {
        zoneChanged = true;
        continue;
      }
      if (tabs.length === g.tabs.length) {
        groups.push(g);
      } else {
        const active = tabs.includes(g.active) ? g.active : tabs[0];
        groups.push({ ...g, tabs, active });
        zoneChanged = true;
      }
    }
    if (!zoneChanged) {
      zones[zone] = zoneNode;
      continue;
    }
    changed = true;
    zones[zone] = groups.length === zoneNode.groups.length ? { ...zoneNode, groups } : { ...zoneNode, groups: renormalize(groups) };
  }

  const floatingKept = l.expanded.floating.filter((f) => known.has(f.id));
  const floatingChanged = floatingKept.length !== l.expanded.floating.length;
  const floating = floatingChanged ? compactZ(floatingKept) : l.expanded.floating;
  if (floatingChanged) changed = true;

  const minimizedKept = l.expanded.minimized.filter((id) => known.has(id));
  const minimizedChanged = minimizedKept.length !== l.expanded.minimized.length;
  if (minimizedChanged) changed = true;

  const popoutsKept = l.expanded.popouts
    .map((w) => {
      const panels = w.panels.filter((id) => known.has(id));
      return panels.length === w.panels.length ? w : { ...w, panels };
    })
    .filter((w) => w.panels.length > 0);
  const popoutsChanged =
    popoutsKept.length !== l.expanded.popouts.length || popoutsKept.some((w, i) => w !== l.expanded.popouts[i]);
  if (popoutsChanged) changed = true;

  const orderKept = l.compact.order.filter((id) => known.has(id));
  const orderChanged = orderKept.length !== l.compact.order.length;
  if (orderChanged) changed = true;

  // A null `activeView` is kept: it is how `leaveCompact` records that no panel is shown after the
  // last open one closed, and a fresh layout also starts null until its first registration places.
  // A non-null view whose panel was dropped falls back to the first surviving panel.
  const activeView =
    l.compact.activeView === null
      ? null
      : orderKept.includes(l.compact.activeView)
        ? l.compact.activeView
        : (orderKept[0] ?? null);
  if (activeView !== l.compact.activeView) changed = true;

  if (!changed) return l;

  return {
    ...l,
    expanded: {
      ...l.expanded,
      zones,
      floating,
      minimized: minimizedChanged ? minimizedKept : l.expanded.minimized,
      popouts: popoutsChanged ? popoutsKept : l.expanded.popouts,
    },
    compact: { activeView, order: orderChanged ? orderKept : l.compact.order },
  };
}

/** Places `id` into `l` at the EXACT location `loc` recorded for it in `source` — the
 * persisted-history counterpart to `placeByPlacement` (which uses only a static
 * `PanelMeta.defaultPlacement`). Docked groups have no stable identity across a session
 * (a `GroupNode` is a plain array), so a persisted group is matched by TAB MEMBERSHIP: if
 * some other member of `source`'s group for `id` is already live in the same zone, `id`
 * joins that exact live group — re-sorted to the persisted `tabs` order restricted to the
 * ids actually present — and inherits the persisted `active` tab when it is among them;
 * otherwise a fresh single-tab group opens for `id` alone, ready for later persisted
 * groupmates to join by this same rule (order-of-registration independent). Caller
 * guarantees `loc.where !== "closed"` — a closed-in-source id has nothing to place.
 * @param l The layout to place `id` into. Caller guarantees `id` is already detached.
 * @param id The panel id to place.
 * @param source The persisted (pre-prune) layout `loc` was located in — see
 * `decodeLayout`'s `source` field.
 * @param loc `id`'s location in `source`, as returned by `locate(source, id)`.
 * @returns The resulting layout, with `id` placed to reconstruct its persisted location.
 * @example
 * ```
 * // private function; not part of the public API — called only by
 * // placeNewRegistrations for a registration `locate` finds in `persistedSource`
 * declare const layout: import("./tree").PanelLayoutV1;
 * declare const source: import("./tree").PanelLayoutV1;
 * placeFromPersistedLocation(layout, "chat", source, { where: "minimized" });
 * ```
 */
function placeFromPersistedLocation(l: PanelLayoutV1, id: string, source: PanelLayoutV1, loc: PanelLocation): PanelLayoutV1 {
  switch (loc.where) {
    case "minimized":
      return { ...l, expanded: { ...l.expanded, minimized: [...l.expanded.minimized, id] } };

    case "floating": {
      const persisted = source.expanded.floating[loc.index];
      const maxZ = l.expanded.floating.reduce((m, f) => Math.max(m, f.z), -1);
      const floating = compactZ([...l.expanded.floating, { id, rect: persisted.rect, z: maxZ + 1 }]);
      return { ...l, expanded: { ...l.expanded, floating } };
    }

    case "docked": {
      const savedGroups = source.expanded.zones[loc.zone].groups;
      const persistedGroup = savedGroups[loc.group];
      const zoneNode = l.expanded.zones[loc.zone];
      const gi = zoneNode.groups.findIndex(
        (g) => g.tabs.length > 0 && g.tabs.every((t) => persistedGroup.tabs.includes(t)),
      );
      let groups: GroupNode[];
      if (gi === -1) {
        const { key, order } = persistedGroup;
        // The group goes above the first live group saved below it, so the zone keeps its saved
        // stacking order however late this panel registers. A live group the source does not
        // hold stays where it is.
        const savedAt = (g: GroupNode) => savedGroups.findIndex((saved) => g.tabs.every((t) => saved.tabs.includes(t)));
        const below = zoneNode.groups.findIndex((g) => savedAt(g) > loc.group);
        const at = below === -1 ? zoneNode.groups.length : below;
        const created = { tabs: [id], active: id, size: 0, ...(key === undefined ? {} : { key }), ...(order === undefined ? {} : { order }) };
        const placed = [...zoneNode.groups.slice(0, at), created, ...zoneNode.groups.slice(at)];
        // Each group takes its saved share, and a group the source does not hold an equal one.
        // Scaling by their sum makes the groups present fill the zone while a saved one is absent.
        const shares = placed.map((g) => savedGroups[savedAt(g)]?.size ?? 1 / placed.length);
        const total = shares.reduce((sum, share) => sum + share, 0);
        groups = placed.map((g, i) => ({ ...g, size: shares[i] / total }));
      } else {
        // Reorder to the persisted tab order, restricted to ids actually live (`id` plus
        // whatever of the persisted group's other members already joined this group).
        const tabs = persistedGroup.tabs.filter((t) => t === id || zoneNode.groups[gi].tabs.includes(t));
        const active = tabs.includes(persistedGroup.active) ? persistedGroup.active : zoneNode.groups[gi].active;
        groups = zoneNode.groups.map((g, i) => (i === gi ? { ...g, tabs, active } : g));
      }
      return { ...l, expanded: { ...l.expanded, zones: { ...l.expanded.zones, [loc.zone]: { ...zoneNode, groups } } } };
    }

    case "popped-out": {
      // Popouts never survive reload (no gesture to reopen the window); a
      // persisted popped-out panel comes back as floating. Same rule as
      // `PanelsController.#rehydratePoppedOut`, applied to the not-yet-
      // registered-panel path. Cascade-offsets the rect the same way
      // `placeByPlacement`'s floating branch does — an unoffset rect would
      // stack every rehydrated popout (and the first-ever floating panel) on
      // the identical (x,y), an invisible overlap distinguishable only by
      // z-order.
      const n = l.expanded.floating.length;
      const off = (n % 6) * SHEET_CASCADE_STEP;
      const rect: Rect = { x: SHEET_CASCADE_BASE.x + off, y: SHEET_CASCADE_BASE.y + off, w: SHEET_CASCADE_BASE.w, h: SHEET_CASCADE_BASE.h };
      const maxZ = l.expanded.floating.reduce((m, f) => Math.max(m, f.z), -1);
      const floating = compactZ([...l.expanded.floating, { id, rect, z: maxZ + 1 }]);
      // The window's arrangement record comes back too: decode-time and
      // `syncRegistrations` pruning drop a not-yet-registered panel from
      // `popouts` during the boot registration trickle, and without this
      // repair the next persist of the pruned tree would erase the saved
      // window's grouping/rect for good. The SOURCE's record is the truth —
      // it keeps the full panel set even when some panels have not registered
      // yet (a same-keyed dormant entry left by an earlier panel's placement
      // is refreshed back to it). A same-keyed LIVE entry is never touched:
      // the user already re-opened that window this session, and the record
      // would clobber its live panel set.
      const win = source.expanded.popouts.find((w) => w.panels.includes(id));
      if (!win) return { ...l, expanded: { ...l.expanded, floating } };
      const existing = l.expanded.popouts.find((w) => w.key === win.key);
      if (existing && existing.dormant !== true) {
        return { ...l, expanded: { ...l.expanded, floating } };
      }
      const record: PopoutWindowLayout = { ...win, panels: [...win.panels], rect: win.rect ? { ...win.rect } : null, dormant: true };
      const popouts = existing
        ? l.expanded.popouts.map((w) => (w.key === win.key ? record : w))
        : [...l.expanded.popouts, record];
      return { ...l, expanded: { ...l.expanded, floating, popouts } };
    }

    case "closed":
      return l;
  }
}

/** Inserts `id` (not yet in `order`) preserving its RELATIVE order against every other id
 * already in `order` that also appears in `persistedSource.compact.order` — i.e. among ids
 * `persistedSource` has an opinion on, the final order converges to the persisted order
 * regardless of registration arrival order. An id absent from `persistedSource` (or with no
 * `persistedSource` at all) is simply appended, matching pre-persistence-aware behavior.
 * @param order The current `compact.order` array, not yet containing `id`.
 * @param id The panel id to insert.
 * @param persistedSource The persisted (pre-prune) layout to source a relative order from,
 * or `null` when there is none (a fresh layout).
 * @returns A new array with `id` inserted at the position `persistedSource` implies, or
 * appended when `persistedSource` is `null` or has no opinion on `id`.
 * @example
 * ```
 * // private function; not part of the public API — called only by
 * // placeNewRegistrations for every newly-seen registration
 * insertPersistedOrder(["chat"], "assets", null); // ["chat", "assets"]
 * ```
 */
function insertPersistedOrder(order: string[], id: string, persistedSource: PanelLayoutV1 | null): string[] {
  const srcOrder = persistedSource?.compact.order;
  if (!srcOrder || !srcOrder.includes(id)) return [...order, id];
  const idPos = srcOrder.indexOf(id);
  let at = order.length;
  for (let i = 0; i < order.length; i++) {
    const otherPos = srcOrder.indexOf(order[i]);
    if (otherPos !== -1 && otherPos > idPos) {
      at = i;
      break;
    }
  }
  return [...order.slice(0, at), id, ...order.slice(at)];
}

/** Incrementally places every registration in `regs` not yet present in `compact.order` —
 * i.e. never seen by this layout before. Used both by `defaultLayout` (a fresh layout,
 * where every id is "new", `persistedSource` always `null`) and by
 * `PanelsController.syncRegistrations` (a live layout catching up contributions that
 * register AFTER this controller's own construction — module registration order does not
 * guarantee every panel-contract module is present before the panel host itself mounts, or
 * even before construction completes).
 *
 * When `persistedSource` is non-null (the PRE-`prune` structurally-validated blob this
 * session's user actually saved — see `decodeLayout`'s `source` field) and records a real
 * location for a registration's id, that persisted location is reconstructed exactly via
 * `placeFromPersistedLocation` INSTEAD of `reg.placement`'s static default — this prevents a
 * boot race where every panel beyond the first-registering ones would race
 * `defaultLayout` against their own module's registration and get default-placed (and
 * `#persist`ed), silently discarding the user's saved layout on every reload. An id present
 * in `persistedSource.compact.order` but located nowhere (closed-but-known) is added to
 * `compact.order` and left otherwise unplaced — never re-opened via `reg.placement`. An id
 * genuinely absent from `persistedSource` (never seen by the user's saved session) falls
 * back to `reg.placement` exactly as before. A docked default joins the zone's group for its
 * `group` key (see `placeByPlacement`); one with `startClosed` is recorded as known and left closed.
 * A null compact view stays null when `l` already has panels, or when `persistedSource` records a
 * null `activeView` over a non-empty order (the user closed every panel). Otherwise a placed
 * registration seeds it from `persistedSource`'s view when that view survives, else the first
 * panel in `compact.order` that is docked or floating, else the first id. A view seeded that way
 * onto a closed panel, with no saved view, moves to the first panel a later call places docked or
 * floating; a saved view, a saved all-closed view and a view on an open panel never move.
 * Same-reference no-op contract: returns `l` itself when every `regs` id is already in
 * `compact.order` — a registration once placed here is never re-defaulted/re-persisted-over
 * even if the user later closes/moves it, since this only catches ids this layout has NEVER
 * recorded.
 * PRECONDITION: `regs` ids are unique (registry-guaranteed).
 * @param l The layout to place new registrations into.
 * @param regs The panel registrations to check for and place, in contribution order.
 * @param persistedSource The persisted (pre-prune) layout to reconstruct positions from, or
 * `null` for a fresh layout with no persisted history.
 * @param viewport The viewport to arrange for. With no persisted history, a viewport gives the
 * right zone's main group `MAIN_GROUP_SHARE` of its height after a pass that placed registrations,
 * provided the zone's groups still share its height equally (a resized group keeps its size).
 * Absent leaves the equal split.
 * @returns The resulting layout, or `l` itself when every `regs` id is already known.
 * @example
 * ```ts
 * import { placeNewRegistrations, defaultLayout } from "@shadowcat/module-panels";
 *
 * const layout = defaultLayout([{ id: "chat" }]);
 * placeNewRegistrations(layout, [{ id: "chat" }, { id: "assets" }]);
 * ```
 */
export function placeNewRegistrations(
  l: PanelLayoutV1,
  regs: {
    /** The panel id being registered. */
    id: string;
    /** Its static default placement; see `placeByPlacement`. Consulted only when `id` is
     * genuinely absent from `persistedSource` (never seen by the user's saved session). */
    placement?: ResolvedDefaultPlacement;
  }[],
  persistedSource: PanelLayoutV1 | null = null,
  viewport?: ViewportSize,
): PanelLayoutV1 {
  let out = l;
  let changed = false;
  const placedHere: string[] = [];
  // A null `activeView` over known panels records that every panel was closed, and a later
  // registration must not bring one back. The layout itself may know none yet (it was pruned
  // against a registry that had not filled), so the persisted source's own order and null view
  // carry that record.
  const hadKnownPanels =
    l.compact.order.length > 0 || (persistedSource != null && persistedSource.compact.activeView === null && persistedSource.compact.order.length > 0);
  for (const reg of regs) {
    if (out.compact.order.includes(reg.id)) continue;
    changed = true;
    out = { ...out, compact: { ...out.compact, order: insertPersistedOrder(out.compact.order, reg.id, persistedSource) } };

    placedHere.push(reg.id);
    const persistedLoc = persistedSource ? locate(persistedSource, reg.id) : null;
    const knownToPersistedSource = persistedSource != null && (persistedSource.compact.order.includes(reg.id) || persistedLoc?.where !== "closed");
    // A panel an explicit `open` already placed before its registration reached this pass (a
    // sheet registers and opens in one call) keeps that spot; placing it again would add a second
    // floating entry or tab for the same id.
    if (locate(out, reg.id).where !== "closed") continue;
    if (knownToPersistedSource) {
      if (persistedLoc && persistedLoc.where !== "closed") out = placeFromPersistedLocation(out, reg.id, persistedSource!, persistedLoc);
      // else: closed-but-known in the persisted blob — stays closed, never re-defaulted.
    } else if (reg.placement && !(reg.placement.kind === "docked" && reg.placement.startClosed)) {
      out = placeByPlacement(out, reg.id, reg.placement);
    }
  }
  if (changed && !hadKnownPanels && out.compact.activeView === null && out.compact.order.length > 0) {
    const preferred = persistedSource?.compact.activeView;
    // The compact view shows what the expanded layout shows: the first panel placed docked or
    // floating, so a fresh layout never opens on a closed-but-known panel that merely registered first.
    const firstOpen = out.compact.order.find((id) => {
      const where = locate(out, id).where;
      return where === "docked" || where === "floating";
    });
    out = {
      ...out,
      compact: {
        ...out.compact,
        activeView: preferred && out.compact.order.includes(preferred) ? preferred : (firstOpen ?? out.compact.order[0]),
      },
    };
  }
  // A view seeded by the fallback alone (no saved view, nothing open at the time) rests on a closed
  // panel; the first panel a later registration opens replaces it, so a module registering after the
  // first batch does not leave the compact view parked on whichever panel registered first. A saved
  // view never moves, and a view on an open panel is the user's or the seed's real choice.
  if (changed && hadKnownPanels && persistedSource?.compact.activeView == null) {
    const shown = out.compact.activeView;
    if (shown !== null && locate(out, shown).where === "closed") {
      const opened = placedHere.find((id) => {
        const where = locate(out, id).where;
        return where === "docked" || where === "floating";
      });
      if (opened !== undefined) out = { ...out, compact: { ...out.compact, activeView: opened } };
    }
  }
  if (!changed) return l;
  return persistedSource === null && viewport ? giveMainGroupShare(out) : out;
}

/** A viewport's size in CSS px — the only environment input the default arrangement reads. */
export interface ViewportSize {
  /** Viewport width in CSS px. */
  width: number;
  /** Viewport height in CSS px. */
  height: number;
}

/** The device shape the default arrangement is built for: `landscape` keeps the side zone
 * beside the stage, `portrait` stacks a bottom zone below it. */
export type LayoutShape = "landscape" | "portrait";

// Share of the viewport the default side zone takes: the stage keeps the rest (~70% wide).
const SIDE_ZONE_FRACTION = 0.3;
// Bounds for the default side zone's px width: narrow enough to leave the stage its share on a
// 1024 px tablet, wide enough to stay usable on a 4K desktop.
const SIDE_ZONE_MIN = 320;
const SIDE_ZONE_MAX = 640;
// Share of the viewport height the default bottom zone takes in portrait: the stage keeps the
// larger share above it.
const BOTTOM_ZONE_FRACTION = 0.35;
const BOTTOM_ZONE_MIN = 240;

/** Classifies a viewport as portrait (strictly taller than wide) or landscape.
 * @param viewport The viewport to classify.
 * @returns `"portrait"` when `height > width`, else `"landscape"`.
 * @example
 * ```ts
 * import { layoutShape } from "@shadowcat/module-panels";
 *
 * layoutShape({ width: 768, height: 1024 }); // "portrait"
 * ```
 */
export function layoutShape(viewport: ViewportSize): LayoutShape {
  return viewport.height > viewport.width ? "portrait" : "landscape";
}

/** Maps a panel's declared placement onto the device shape: in portrait every docked zone
 * becomes `bottom` (the only side a portrait stage leaves room for); every other placement,
 * and every landscape placement, is returned as given.
 * @param placement The panel's declared placement, if any.
 * @param shape The device shape to place for.
 * @returns The placement to use on that shape.
 * @example
 * ```ts
 * import { placementForShape } from "@shadowcat/module-panels";
 *
 * placementForShape({ kind: "docked", zone: "right" }, "portrait"); // { kind: "docked", zone: "bottom" }
 * ```
 */
export function placementForShape(placement: ResolvedDefaultPlacement | undefined, shape: LayoutShape): ResolvedDefaultPlacement | undefined {
  if (shape === "portrait" && placement?.kind === "docked" && placement.zone !== "bottom") {
    return { ...placement, zone: "bottom" };
  }
  return placement;
}

/** The px basis each dock zone starts at for `viewport`: ~30% of the width (clamped) for the
 * side zones, ~35% of the height for the bottom zone.
 * @param viewport The viewport to size against.
 * @returns A fresh size per zone.
 * @example
 * ```
 * // private function; not part of the public API — used only by defaultLayout
 * viewportZoneSizes({ width: 1920, height: 1080 });
 * ```
 */
function viewportZoneSizes(viewport: ViewportSize): Record<ZoneId, number> {
  const side = Math.min(SIDE_ZONE_MAX, Math.max(SIDE_ZONE_MIN, Math.round(viewport.width * SIDE_ZONE_FRACTION)));
  const bottom = Math.max(BOTTOM_ZONE_MIN, Math.round(viewport.height * BOTTOM_ZONE_FRACTION));
  return { right: side, bottom, left: side };
}

// Largest share of the host's extent along a zone's split axis a persisted zone size may take:
// the stage keeps at least the other half.
const MAX_ZONE_SHARE = 0.5;

/** Clamps a zone's px size to the host it is applied to, so a size saved on a wide window cannot
 * crowd out the stage on a narrow one: at least the zone's minimum, at most half the host's
 * extent along the zone's split axis (width for a side zone, height for the bottom zone), and
 * never below the minimum even on a host smaller than twice that minimum.
 * @param zone The zone whose size is clamped.
 * @param size The px size to clamp.
 * @param host The host container's size in CSS px.
 * @returns The size to apply.
 * @example
 * ```ts
 * import { clampZoneSize } from "@shadowcat/module-panels";
 *
 * clampZoneSize("right", 960, { width: 1024, height: 640 }); // 512
 * ```
 */
export function clampZoneSize(zone: ZoneId, size: number, host: ViewportSize): number {
  const floor = zone === "bottom" ? BOTTOM_ZONE_MIN : SIDE_ZONE_MIN;
  const extent = zone === "bottom" ? host.height : host.width;
  return Math.min(Math.max(floor, Math.round(extent * MAX_ZONE_SHARE)), Math.max(floor, size));
}

/** Share of the right zone's height the default main group (the group chat, actors and combat
 * share) takes; the zone's other groups divide the rest equally. The other group is the Options
 * panel, whose tallest fixed-size tool options (the place tool) need a 187px panel plus the 32px tab
 * strip; one third of the 696px zone a 1366x768 viewport leaves is 232px, which holds them. */
export const MAIN_GROUP_SHARE = 2 / 3;

/** Gives the right zone's main group `MAIN_GROUP_SHARE` of the zone's height, the other groups
 * dividing the rest equally. The split changes only while every group still holds the equal share a
 * group insert leaves, so a group the user resized keeps its size.
 * @param l The layout to adjust.
 * @returns A new layout with the split applied, or `l` itself when the zone has fewer than two
 * groups or no main group, or its groups are not an equal split.
 * @example
 * ```ts
 * import { defaultLayout } from "@shadowcat/module-panels";
 *
 * defaultLayout([{ id: "chat", placement: { kind: "docked", zone: "right" } }], { width: 1024, height: 640 });
 * ```
 */
function giveMainGroupShare(l: PanelLayoutV1): PanelLayoutV1 {
  const right = l.expanded.zones.right;
  const mainAt = right.groups.findIndex((g) => g.key === undefined || g.key === MAIN_GROUP);
  if (mainAt === -1 || right.groups.length < 2) return l;
  const equal = 1 / right.groups.length;
  if (right.groups.some((g) => Math.abs(g.size - equal) > 1e-9)) return l;
  const rest = (1 - MAIN_GROUP_SHARE) / (right.groups.length - 1);
  const groups = right.groups.map((g, i) => ({ ...g, size: i === mainAt ? MAIN_GROUP_SHARE : rest }));
  return { ...l, expanded: { ...l.expanded, zones: { ...l.expanded.zones, right: { ...right, groups } } } };
}

/** Builds the initial layout for a module set at first launch — every `regs` entry is
 * "new" against an empty layout, so this is `placeNewRegistrations` applied to the empty
 * starting tree.
 * @param regs The panel registrations to seed the fresh layout with.
 * @param viewport The viewport to arrange for: sizes the zones to it and, in portrait, redirects
 * docked placements to the bottom zone. Absent keeps the fixed legacy zone sizes and the declared
 * placements. The right zone's main group takes `MAIN_GROUP_SHARE` of its height when other groups
 * share the zone.
 * @returns A new `PanelLayoutV1` with every one of `regs` placed per its `placement`.
 * @example
 * ```ts
 * import { defaultLayout } from "@shadowcat/module-panels";
 *
 * defaultLayout([{ id: "chat", placement: { kind: "docked", zone: "right" } }]);
 * ```
 */
export function defaultLayout(
  regs: {
    /** The panel id being registered. */
    id: string;
    /** Its static default placement; see `placeByPlacement`. */
    placement?: ResolvedDefaultPlacement;
  }[],
  viewport?: ViewportSize,
): PanelLayoutV1 {
  const zones = emptyZones();
  if (viewport) {
    const sizes = viewportZoneSizes(viewport);
    for (const z of ZONE_IDS) zones[z] = { ...zones[z], size: sizes[z] };
  }
  const empty: PanelLayoutV1 = {
    version: 1,
    expanded: { zones, floating: [], minimized: [], popouts: [] },
    compact: { activeView: null, order: [] },
  };
  const shape = viewport ? layoutShape(viewport) : "landscape";
  return placeNewRegistrations(
    empty,
    regs.map((r) => ({ ...r, placement: placementForShape(r.placement, shape) })),
    null,
    viewport,
  );
}
