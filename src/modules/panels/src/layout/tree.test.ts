// @vitest-environment node
// Exercises plain state and pure functions: no component render and no DOM API use, so
// the package-default jsdom environment would be constructed per file and never touched.
import { describe, expect, it } from "vitest";
import {
  applyOp,
  clampZoneSize,
  defaultLayout,
  layoutShape,
  locate,
  placementForShape,
  placeNewRegistrations,
  prune,
  MAIN_GROUP_SHARE,
  type LayoutOp,
  type PanelLayoutV1,
} from "./tree";
import { decodeLayout } from "./persist";

const REGS = [
  { id: "chat", placement: { kind: "docked" as const, zone: "right" as const } },
  { id: "assets", placement: { kind: "minimized" as const } },
  { id: "actors", placement: { kind: "minimized" as const } },
  { id: "factions", placement: { kind: "minimized" as const } },
  { id: "conditions", placement: { kind: "minimized" as const } },
  { id: "game-settings", placement: { kind: "minimized" as const } },
  { id: "settings", placement: { kind: "minimized" as const } },
];

function base(): PanelLayoutV1 {
  return defaultLayout(REGS);
}

describe("defaultLayout", () => {
  it("docks chat alone in a right-zone group and minimizes the rest", () => {
    const l = base();
    expect(l.expanded.zones.right.groups).toEqual([{ tabs: ["chat"], active: "chat", size: 1 }]);
    expect(l.expanded.minimized).toEqual(["assets", "actors", "factions", "conditions", "game-settings", "settings"]);
    expect(l.expanded.minimized).toHaveLength(6);
  });

  it("orders compact.order by registration order and defaults activeView to the first", () => {
    const l = base();
    expect(l.compact.order).toEqual(REGS.map((r) => r.id));
    expect(l.compact.activeView).toBe("chat");
  });

  it("leaves a placement-less registration closed (not docked/floating/minimized) but still in compact.order", () => {
    const l = defaultLayout([{ id: "chat" }]);
    expect(locate(l, "chat")).toEqual({ where: "closed" });
    expect(l.compact.order).toEqual(["chat"]);
  });

  it("all three zone keys are always present, even empty", () => {
    const l = defaultLayout([]);
    expect(l.expanded.zones.right.groups).toEqual([]);
    expect(l.expanded.zones.bottom.groups).toEqual([]);
    expect(l.expanded.zones.left.groups).toEqual([]);
  });
});

// A live PanelHost's `visibleRegs` can grow AFTER `defaultLayout` already ran at
// controller construction (module registration order is not guaranteed) — this is the
// incremental catch-up that reconciles that gap.
describe("placeNewRegistrations", () => {
  it("places a registration never seen before, exactly like defaultLayout would", () => {
    const l0 = defaultLayout([{ id: "chat", placement: { kind: "docked", zone: "right" } }]);
    const l1 = placeNewRegistrations(l0, [
      { id: "chat", placement: { kind: "docked", zone: "right" } },
      { id: "assets", placement: { kind: "minimized" } },
    ]);
    expect(l1.expanded.minimized).toEqual(["assets"]);
    expect(l1.compact.order).toEqual(["chat", "assets"]);
  });

  it("is a same-reference no-op when every id is already in compact.order", () => {
    const l0 = base();
    const l1 = placeNewRegistrations(l0, REGS);
    expect(l1).toBe(l0);
  });

  it("does not re-place an id the user already relocated away from its default", () => {
    let l = defaultLayout([{ id: "assets", placement: { kind: "minimized" } }]);
    l = applyOp(l, { op: "restore", id: "assets" }); // user docks it
    const l2 = placeNewRegistrations(l, [{ id: "assets", placement: { kind: "minimized" } }]);
    expect(l2).toBe(l); // already in compact.order — untouched, stays docked
    expect(locate(l2, "assets").where).toBe("docked");
  });

  it("seeds compact.activeView from the first newly-placed id when the layout started with none", () => {
    const l0 = defaultLayout([]);
    const l1 = placeNewRegistrations(l0, [{ id: "chat", placement: { kind: "docked", zone: "right" } }]);
    expect(l1.compact.activeView).toBe("chat");
  });

  it("seeds a fresh compact view with the first panel the default layout opens, not the first registered", () => {
    // Registration order puts closed panels (no placement) ahead of the docked chat.
    const l = defaultLayout([
      { id: "settings" },
      { id: "game-settings" },
      { id: "chat", placement: { kind: "docked", zone: "right" } },
    ]);
    expect(l.compact.order[0]).toBe("settings");
    expect(l.compact.activeView).toBe("chat");
  });

  it("seeds a fresh compact view with a floating default when no panel is docked", () => {
    const l = defaultLayout([
      { id: "settings" },
      { id: "notes", placement: { kind: "floating" } },
    ]);
    expect(l.compact.activeView).toBe("notes");
  });

  it("falls back to the first registered id when no default placement opens a panel", () => {
    const l = defaultLayout([{ id: "settings" }, { id: "assets", placement: { kind: "minimized" } }]);
    expect(l.compact.activeView).toBe("settings");
  });

  it("keeps a null activeView after every compact panel closed, when a later registration arrives", () => {
    let l = defaultLayout([
      { id: "chat", placement: { kind: "docked", zone: "right" } },
      { id: "assets", placement: { kind: "minimized" } },
    ]);
    l = applyOp(l, { op: "close", id: "chat" });
    l = applyOp(l, { op: "close", id: "assets" });
    expect(l.compact.activeView).toBeNull();
    const l1 = placeNewRegistrations(l, [
      { id: "chat" },
      { id: "assets" },
      { id: "actors", placement: { kind: "minimized" } },
    ]);
    expect(l1.compact.order).toEqual(["chat", "assets", "actors"]);
    expect(l1.compact.activeView).toBeNull();
  });

  it("moves a fallback-seeded compact view to the first open panel that registers later", () => {
    const l0 = defaultLayout([{ id: "settings" }]);
    expect(l0.compact.activeView).toBe("settings");
    const l1 = placeNewRegistrations(l0, [{ id: "settings" }, { id: "chat", placement: { kind: "docked", zone: "right" } }]);
    expect(l1.compact.activeView).toBe("chat");
  });

  it("keeps a saved compact view when a later registration opens a panel", () => {
    const l0 = defaultLayout([{ id: "settings" }]);
    const source = { ...l0, compact: { activeView: "settings", order: ["settings", "chat"] } };
    const l1 = placeNewRegistrations(l0, [{ id: "settings" }, { id: "chat", placement: { kind: "docked", zone: "right" } }], source);
    expect(l1.compact.activeView).toBe("settings");
  });

  it("keeps a saved all-closed compact view when a later registration would open a panel", () => {
    const l0 = defaultLayout([]);
    const source = { ...l0, compact: { activeView: null, order: ["chat", "settings"] } };
    const l1 = placeNewRegistrations(l0, [{ id: "settings" }, { id: "chat", placement: { kind: "docked", zone: "right" } }], source);
    expect(l1.compact.activeView).toBeNull();
  });

  it("keeps the shown view when a later registration opens nothing", () => {
    const l0 = defaultLayout([{ id: "settings" }]);
    const l1 = placeNewRegistrations(l0, [{ id: "settings" }, { id: "notes" }]);
    expect(l1.compact.activeView).toBe("settings");
  });
});

// A `persistedSource` (the pre-prune blob a user actually saved) reconstructs a
// late-registering panel's REAL prior position instead of falling back to its static
// `reg.placement` default — the boot-race fix (see `placeNewRegistrations`'s doc
// comment for the full mechanism).
describe("placeNewRegistrations with a persistedSource", () => {
  it("places a persisted docked id into its correct zone/group/tab-order", () => {
    const source = defaultLayout([{ id: "assets", placement: { kind: "docked", zone: "left" } }]);
    const l0 = defaultLayout([]);
    const l1 = placeNewRegistrations(l0, [{ id: "assets", placement: { kind: "minimized" } }], source);
    expect(locate(l1, "assets")).toEqual({ where: "docked", zone: "left", group: 0, tabIndex: 0 });
  });

  it("places a persisted floating id at its saved rect/z", () => {
    let source = defaultLayout([]);
    source = applyOp(source, { op: "float", id: "assets", rect: { x: 10, y: 20, w: 300, h: 200 } });
    const l0 = defaultLayout([]);
    const l1 = placeNewRegistrations(l0, [{ id: "assets", placement: { kind: "minimized" } }], source);
    const loc = locate(l1, "assets");
    expect(loc.where).toBe("floating");
    expect(loc.where === "floating" && l1.expanded.floating[loc.index]).toEqual({ id: "assets", rect: { x: 10, y: 20, w: 300, h: 200 }, z: 0 });
  });

  it("places a persisted minimized id as minimized even when reg.placement defaults it docked", () => {
    let source = defaultLayout([{ id: "assets", placement: { kind: "docked", zone: "right" } }]);
    source = applyOp(source, { op: "minimize", id: "assets" });
    const l0 = defaultLayout([]);
    const l1 = placeNewRegistrations(l0, [{ id: "assets", placement: { kind: "docked", zone: "right" } }], source);
    expect(locate(l1, "assets")).toEqual({ where: "minimized" });
  });

  it("stacks persisted groups in their saved order regardless of registration order", () => {
    let source = defaultLayout([{ id: "options", placement: { kind: "docked", zone: "right" } }]);
    source = applyOp(source, { op: "dock", id: "chat", zone: "right", group: "new" });
    source = applyOp(source, { op: "dock", id: "assets", zone: "right", group: "new" });

    let l = defaultLayout([]);
    for (const id of ["assets", "options", "chat"]) l = placeNewRegistrations(l, [{ id }], source);
    expect(l.expanded.zones.right.groups.map((g) => g.tabs)).toEqual([["options"], ["chat"], ["assets"]]);
  });

  it("gives persisted groups their saved heights, and the present ones the whole column", () => {
    let source = defaultLayout([{ id: "options", placement: { kind: "docked", zone: "right" } }]);
    source = applyOp(source, { op: "dock", id: "chat", zone: "right", group: "new" });
    source = applyOp(source, { op: "dock", id: "assets", zone: "right", group: "new" });
    for (const [group, size] of [0.2, 0.5, 0.3].entries()) source = applyOp(source, { op: "resizeGroup", zone: "right", group, size });
    const sizes = (ids: string[]) => {
      let l = defaultLayout([]);
      for (const id of ids) l = placeNewRegistrations(l, [{ id }], source);
      return l.expanded.zones.right.groups.map((g) => g.size.toFixed(4));
    };

    expect(sizes(["assets", "chat", "options"])).toEqual(["0.2000", "0.5000", "0.3000"]);
    // "assets" never registers: the other two keep their proportion and fill the zone.
    expect(sizes(["chat", "options"])).toEqual(["0.2857", "0.7143"]);
  });

  it("two ids sharing a persisted group reunite regardless of registration order", () => {
    let source = defaultLayout([{ id: "assets", placement: { kind: "docked", zone: "left" } }]);
    source = applyOp(source, { op: "dock", id: "actors", zone: "left", group: 0 });
    expect(locate(source, "assets")).toEqual({ where: "docked", zone: "left", group: 0, tabIndex: 0 });
    expect(locate(source, "actors")).toEqual({ where: "docked", zone: "left", group: 0, tabIndex: 1 });

    // "actors" registers first, then "assets" — order reversed from the persisted tabs.
    let l = defaultLayout([]);
    l = placeNewRegistrations(l, [{ id: "actors", placement: { kind: "minimized" } }], source);
    expect(l.expanded.zones.left.groups).toEqual([{ tabs: ["actors"], active: "actors", size: 1 }]);

    l = placeNewRegistrations(l, [{ id: "assets", placement: { kind: "minimized" } }], source);
    expect(l.expanded.zones.left.groups).toEqual([{ tabs: ["assets", "actors"], active: "actors", size: 1 }]);
    expect(locate(l, "assets")).toEqual({ where: "docked", zone: "left", group: 0, tabIndex: 0 });
    expect(locate(l, "actors")).toEqual({ where: "docked", zone: "left", group: 0, tabIndex: 1 });
  });

  it("an id absent from persistedSource falls back to its own reg.placement", () => {
    const source = defaultLayout([{ id: "assets", placement: { kind: "docked", zone: "left" } }]);
    const l0 = defaultLayout([]);
    const l1 = placeNewRegistrations(l0, [{ id: "chat", placement: { kind: "docked", zone: "right" } }], source);
    expect(locate(l1, "chat")).toEqual({ where: "docked", zone: "right", group: 0, tabIndex: 0 });
  });

  it("an id closed-but-known in persistedSource's compact.order stays closed, not re-defaulted", () => {
    const source = defaultLayout([{ id: "settings" }]); // no placement — closed but recorded
    expect(source.compact.order).toEqual(["settings"]);
    expect(locate(source, "settings")).toEqual({ where: "closed" });

    const l0 = defaultLayout([]);
    const l1 = placeNewRegistrations(l0, [{ id: "settings", placement: { kind: "minimized" } }], source);
    expect(locate(l1, "settings")).toEqual({ where: "closed" });
    expect(l1.compact.order).toEqual(["settings"]);
  });

  it("is a same-reference no-op when nothing new, even with a persistedSource present", () => {
    const source = defaultLayout([{ id: "assets", placement: { kind: "docked", zone: "left" } }]);
    const l0 = defaultLayout(REGS);
    const l1 = placeNewRegistrations(l0, REGS, source);
    expect(l1).toBe(l0);
  });

  it("places a persisted popped-out id as floating AND restores the window's dormant arrangement record", () => {
    // chat + assets shared one saved window; only chat registers here. The
    // record carries the FULL saved panel set so the restore gesture can
    // re-open the window as saved.
    let source = defaultLayout([
      { id: "chat", placement: { kind: "docked", zone: "right" } },
      { id: "assets", placement: { kind: "docked", zone: "right" } },
    ]);
    source = applyOp(source, { op: "popOut", id: "chat", key: "w1", rect: { left: 40, top: 50, width: 600, height: 500 } });
    source = applyOp(source, { op: "popOutInto", id: "assets", key: "w1" });

    const l1 = placeNewRegistrations(
      defaultLayout([]),
      [{ id: "chat", placement: { kind: "docked", zone: "right" } }],
      source,
    );
    expect(locate(l1, "chat").where).toBe("floating");
    expect(l1.expanded.popouts).toEqual([
      { key: "w1", panels: ["chat", "assets"], rect: { left: 40, top: 50, width: 600, height: 500 }, dormant: true },
    ]);
  });

  it("leaves a same-keyed LIVE window record untouched when a late panel of that window registers", () => {
    let source = defaultLayout([
      { id: "chat", placement: { kind: "docked", zone: "right" } },
      { id: "assets", placement: { kind: "docked", zone: "right" } },
    ]);
    source = applyOp(source, { op: "popOut", id: "chat", key: "w1", rect: { left: 40, top: 50, width: 600, height: 500 } });
    source = applyOp(source, { op: "popOutInto", id: "assets", key: "w1" });

    // The live tree: chat already re-opened w1 this session (live record,
    // fresher rect). The late registration of assets must float assets
    // WITHOUT reverting w1's record to the stale saved one.
    let l = defaultLayout([{ id: "chat", placement: { kind: "docked", zone: "right" } }]);
    l = applyOp(l, { op: "popOut", id: "chat", key: "w1", rect: { left: 1, top: 1, width: 300, height: 200 } });
    const l1 = placeNewRegistrations(l, [{ id: "assets", placement: { kind: "docked", zone: "right" } }], source);
    expect(locate(l1, "assets").where).toBe("floating");
    expect(l1.expanded.popouts).toEqual([
      { key: "w1", panels: ["chat"], rect: { left: 1, top: 1, width: 300, height: 200 } },
    ]);
  });

  it("restores the persisted activeView when the layout started with none", () => {
    let source = defaultLayout([{ id: "assets", placement: { kind: "docked", zone: "right" } }]);
    source = applyOp(source, { op: "dock", id: "chat", zone: "right", group: "new" });
    source = { ...source, compact: { ...source.compact, activeView: "chat" } };

    const l0 = defaultLayout([]);
    const l1 = placeNewRegistrations(
      l0,
      [
        { id: "assets", placement: { kind: "docked", zone: "right" } },
        { id: "chat", placement: { kind: "docked", zone: "right" } },
      ],
      source,
    );
    expect(l1.compact.activeView).toBe("chat");
  });
});

describe("locate", () => {
  it("finds a docked panel's zone/group/tabIndex", () => {
    const l = base();
    expect(locate(l, "chat")).toEqual({ where: "docked", zone: "right", group: 0, tabIndex: 0 });
  });

  it("finds a minimized panel", () => {
    expect(locate(base(), "assets")).toEqual({ where: "minimized" });
  });

  it("returns closed for an unknown id (total, no throw)", () => {
    expect(locate(base(), "nope")).toEqual({ where: "closed" });
  });
});

describe("invariant: at most one location", () => {
  it("dock removes the panel from wherever it was last placed", () => {
    let l = base();
    l = applyOp(l, { op: "dock", id: "assets", zone: "bottom", group: "new" });
    expect(locate(l, "assets")).toEqual({ where: "docked", zone: "bottom", group: 0, tabIndex: 0 });
    expect(l.expanded.minimized).not.toContain("assets");
  });

  it("float removes the panel from wherever it was last placed", () => {
    let l = base();
    l = applyOp(l, { op: "float", id: "assets", rect: { x: 0, y: 0, w: 100, h: 100 } });
    expect(l.expanded.minimized).not.toContain("assets");
    expect(locate(l, "assets")).toEqual({ where: "floating", index: 0 });
  });

  it("random op sequences never place an id in two locations at once", () => {
    const ops: Array<() => LayoutOp> = [
      () => ({ op: "dock", id: "assets", zone: "right", group: "new" }),
      () => ({ op: "dock", id: "assets", zone: "bottom", group: 0 }),
      () => ({ op: "float", id: "assets", rect: { x: 1, y: 2, w: 3, h: 4 } }),
      () => ({ op: "minimize", id: "assets" }),
      () => ({ op: "close", id: "assets" }),
      () => ({ op: "open", id: "assets", placement: { kind: "docked", zone: "left" } }),
      () => ({ op: "restore", id: "assets" }),
    ];
    let l = base();
    // Deterministic pseudo-random walk (seeded index sequence) — reproducible, not corpus-based.
    const seq = [0, 3, 1, 2, 4, 5, 6, 3, 2, 4, 0, 5, 1, 6, 3];
    for (const i of seq) {
      l = applyOp(l, ops[i]());
      const loc = locate(l, "assets");
      const count =
        (loc.where === "docked" ? 1 : 0) +
        (loc.where === "floating" ? 1 : 0) +
        (loc.where === "minimized" ? 1 : 0) +
        (loc.where === "closed" ? 1 : 0);
      expect(count).toBe(1);
      // Cross-check against the raw structures: assets appears in exactly one of them.
      const inZones = Object.values(l.expanded.zones).some((z) => z.groups.some((g) => g.tabs.includes("assets")));
      const inFloating = l.expanded.floating.some((f) => f.id === "assets");
      const inMinimized = l.expanded.minimized.includes("assets");
      const total = [inZones, inFloating, inMinimized].filter(Boolean).length;
      expect(total).toBeLessThanOrEqual(1);
    }
  });
});

describe("op: close/minimize/float detach first", () => {
  it("close from docked removes the tab and, being the only tab, removes the group (zone keeps its size)", () => {
    let l = base();
    const beforeZoneSize = l.expanded.zones.right.size;
    l = applyOp(l, { op: "close", id: "chat" });
    expect(l.expanded.zones.right.groups).toEqual([]);
    expect(l.expanded.zones.right.size).toBe(beforeZoneSize);
    expect(locate(l, "chat")).toEqual({ where: "closed" });
  });

  it("close on an already-closed id is a total no-op returning the SAME reference", () => {
    const l = base();
    const l2 = applyOp(l, { op: "close", id: "does-not-exist" });
    expect(l2).toBe(l);
  });

  it("minimize from docked detaches then adds to minimized", () => {
    let l = base();
    l = applyOp(l, { op: "minimize", id: "chat" });
    expect(l.expanded.zones.right.groups).toEqual([]);
    expect(l.expanded.minimized).toContain("chat");
  });

  it("float from minimized detaches then adds a floating entry", () => {
    let l = base();
    l = applyOp(l, { op: "float", id: "assets", rect: { x: 10, y: 20, w: 300, h: 200 } });
    expect(l.expanded.minimized).not.toContain("assets");
    expect(l.expanded.floating).toEqual([{ id: "assets", rect: { x: 10, y: 20, w: 300, h: 200 }, z: 0 }]);
  });

  it("float on an already-floating id is a same-reference no-op — its current rect/z is untouched, mirroring the already-minimized guard", () => {
    let l = base();
    l = applyOp(l, { op: "float", id: "assets", rect: { x: 10, y: 20, w: 300, h: 200 } });
    const l2 = applyOp(l, { op: "float", id: "assets", rect: { x: 999, y: 999, w: 1, h: 1 } });
    expect(l2).toBe(l);
    expect(l2.expanded.floating).toEqual([{ id: "assets", rect: { x: 10, y: 20, w: 300, h: 200 }, z: 0 }]);
  });
});

describe("op: open is a focus no-op when already open", () => {
  it("docked: sets group active, does not move the panel", () => {
    let l = base();
    l = applyOp(l, { op: "dock", id: "assets", zone: "right", group: 0 });
    expect(l.expanded.zones.right.groups[0]).toEqual({ tabs: ["chat", "assets"], active: "assets", size: 1 });
    l = applyOp(l, { op: "open", id: "chat" });
    expect(l.expanded.zones.right.groups[0].active).toBe("chat");
    expect(l.expanded.zones.right.groups[0].tabs).toEqual(["chat", "assets"]);
  });

  it("floating: bumps z to the top instead of moving zones", () => {
    let l = base();
    l = applyOp(l, { op: "float", id: "assets", rect: { x: 0, y: 0, w: 1, h: 1 } });
    l = applyOp(l, { op: "float", id: "actors", rect: { x: 0, y: 0, w: 1, h: 1 } });
    // actors is now on top (z=1); re-open assets and it should become top instead.
    l = applyOp(l, { op: "open", id: "assets" });
    const assetsEntry = l.expanded.floating.find((f) => f.id === "assets")!;
    const maxZ = Math.max(...l.expanded.floating.map((f) => f.z));
    expect(assetsEntry.z).toBe(maxZ);
  });

  it("floating: no-op (same reference) when already on top", () => {
    let l = base();
    l = applyOp(l, { op: "float", id: "assets", rect: { x: 0, y: 0, w: 1, h: 1 } });
    const l2 = applyOp(l, { op: "open", id: "assets" });
    expect(l2).toBe(l);
  });

  it("minimized: places per the given placement", () => {
    let l = base();
    l = applyOp(l, { op: "open", id: "assets", placement: { kind: "docked", zone: "bottom" } });
    expect(locate(l, "assets")).toEqual({ where: "docked", zone: "bottom", group: 0, tabIndex: 0 });
  });
});

describe("op: dock", () => {
  it("group: 'new' inserts at end with equal-share size renormalization", () => {
    let l = base();
    l = applyOp(l, { op: "dock", id: "assets", zone: "right", group: "new" });
    expect(l.expanded.zones.right.groups.map((g) => g.size)).toEqual([0.5, 0.5]);
    l = applyOp(l, { op: "dock", id: "actors", zone: "right", group: "new" });
    l.expanded.zones.right.groups.forEach((g) => expect(g.size).toBeCloseTo(1 / 3));
  });

  it("group: N inserts into the existing group's tabs and activates it", () => {
    let l = base();
    l = applyOp(l, { op: "dock", id: "assets", zone: "right", group: 0 });
    expect(l.expanded.zones.right.groups).toHaveLength(1);
    expect(l.expanded.zones.right.groups[0].tabs).toEqual(["chat", "assets"]);
    expect(l.expanded.zones.right.groups[0].active).toBe("assets");
  });

  it("group: N resolves against the PRE-op zone state, not post-detach — docking a panel " +
    "that was the sole tab of an EARLIER group in the same zone must not shift the target " +
    "index onto the wrong group", () => {
    // Build right = [{A}, {B}, {C}, {D}] (four solo-tab groups), then dock A at numeric
    // group 2 (pre-op index of C). Detaching A removes A's own (now-empty) group first,
    // which — if resolved AFTER detach — would shift index 2 onto D instead of C.
    let l = defaultLayout([]);
    l = applyOp(l, { op: "dock", id: "A", zone: "right", group: "new" });
    l = applyOp(l, { op: "dock", id: "B", zone: "right", group: "new" });
    l = applyOp(l, { op: "dock", id: "C", zone: "right", group: "new" });
    l = applyOp(l, { op: "dock", id: "D", zone: "right", group: "new" });
    expect(l.expanded.zones.right.groups.map((g) => g.tabs)).toEqual([["A"], ["B"], ["C"], ["D"]]);

    l = applyOp(l, { op: "dock", id: "A", zone: "right", group: 2 });

    // A must land tabbed into the group that CONTAINS C (assert by member id, not index —
    // the group's array position may itself have shifted after A's own group vanished).
    const groupWithC = l.expanded.zones.right.groups.find((g) => g.tabs.includes("C"));
    expect(groupWithC).toBeDefined();
    expect(groupWithC!.tabs).toEqual(["C", "A"]);
    expect(groupWithC!.active).toBe("A");
    // The other two groups (B, D) are untouched singles.
    expect(l.expanded.zones.right.groups.filter((g) => g.tabs.length === 1).map((g) => g.tabs[0]).sort()).toEqual([
      "B",
      "D",
    ]);
  });

  it("group: N targeting the LAST group still resolves correctly after an earlier group vanishes", () => {
    let l = defaultLayout([]);
    l = applyOp(l, { op: "dock", id: "A", zone: "right", group: "new" });
    l = applyOp(l, { op: "dock", id: "B", zone: "right", group: "new" });
    l = applyOp(l, { op: "dock", id: "C", zone: "right", group: "new" });
    // Pre-op index of the last group (C) is 2.
    l = applyOp(l, { op: "dock", id: "A", zone: "right", group: 2 });
    const groupWithC = l.expanded.zones.right.groups.find((g) => g.tabs.includes("C"));
    expect(groupWithC!.tabs).toEqual(["C", "A"]);
  });

  it("group: N in a DIFFERENT zone from the panel's current location is unaffected by detach shifting", () => {
    let l = defaultLayout([]);
    l = applyOp(l, { op: "dock", id: "A", zone: "bottom", group: "new" });
    l = applyOp(l, { op: "dock", id: "B", zone: "right", group: "new" });
    l = applyOp(l, { op: "dock", id: "C", zone: "right", group: "new" });
    // A lives in "bottom"; docking it into "right" group 1 (C) must be unaffected by any
    // shift, since detaching A touches "bottom", not "right".
    l = applyOp(l, { op: "dock", id: "A", zone: "right", group: 1 });
    const groupWithC = l.expanded.zones.right.groups.find((g) => g.tabs.includes("C"));
    expect(groupWithC!.tabs).toEqual(["C", "A"]);
    expect(l.expanded.zones.bottom.groups).toEqual([]);
  });
});

describe("op: activeTab", () => {
  it("sets active for a member id", () => {
    let l = base();
    l = applyOp(l, { op: "dock", id: "assets", zone: "right", group: 0 });
    l = applyOp(l, { op: "activeTab", zone: "right", group: 0, id: "chat" });
    expect(l.expanded.zones.right.groups[0].active).toBe("chat");
  });

  it("is a total no-op returning the SAME reference for a non-member id", () => {
    const l = base();
    const l2 = applyOp(l, { op: "activeTab", zone: "right", group: 0, id: "not-a-tab" });
    expect(l2).toBe(l);
  });

  it("is a total no-op for an out-of-range group index (no throw)", () => {
    const l = base();
    const l2 = applyOp(l, { op: "activeTab", zone: "right", group: 99, id: "chat" });
    expect(l2).toBe(l);
  });
});

describe("op: resizeZone / resizeGroup", () => {
  it("resizeZone updates the zone px size and no-ops on an unchanged value", () => {
    const l = base();
    const l2 = applyOp(l, { op: "resizeZone", zone: "right", size: 400 });
    expect(l2.expanded.zones.right.size).toBe(400);
    const l3 = applyOp(l2, { op: "resizeZone", zone: "right", size: 400 });
    expect(l3).toBe(l2);
  });

  it("resizeGroup does not renormalize sibling groups (manual resize is not structural)", () => {
    let l = base();
    l = applyOp(l, { op: "dock", id: "assets", zone: "right", group: "new" });
    l = applyOp(l, { op: "resizeGroup", zone: "right", group: 0, size: 0.8 });
    expect(l.expanded.zones.right.groups[0].size).toBe(0.8);
    expect(l.expanded.zones.right.groups[1].size).toBe(0.5);
  });

  it("resizeGroup on an out-of-range group is a total no-op (no throw)", () => {
    const l = base();
    const l2 = applyOp(l, { op: "resizeGroup", zone: "right", group: 99, size: 0.8 });
    expect(l2).toBe(l);
  });
});

describe("op: collapseZone", () => {
  it("sets and clears collapsed on a zone and keeps its size", () => {
    const l = applyOp(base(), { op: "resizeZone", zone: "bottom", size: 300 });
    const collapsed = applyOp(l, { op: "collapseZone", zone: "bottom", collapsed: true });
    expect(collapsed.expanded.zones.bottom.collapsed).toBe(true);
    expect(collapsed.expanded.zones.bottom.size).toBe(300);
    const expanded = applyOp(collapsed, { op: "collapseZone", zone: "bottom", collapsed: false });
    expect(expanded.expanded.zones.bottom.collapsed).toBeFalsy();
    expect(expanded.expanded.zones.bottom.size).toBe(300);
  });

  it("returns the same reference when the zone is already in the requested state", () => {
    const l = base();
    expect(applyOp(l, { op: "collapseZone", zone: "bottom", collapsed: false })).toBe(l);
    const collapsed = applyOp(l, { op: "collapseZone", zone: "bottom", collapsed: true });
    expect(applyOp(collapsed, { op: "collapseZone", zone: "bottom", collapsed: true })).toBe(collapsed);
  });
});

describe("op: resizeFloating", () => {
  it("updates an already-floating panel's rect in place (no detach/z churn)", () => {
    let l = base();
    l = applyOp(l, { op: "float", id: "assets", rect: { x: 10, y: 20, w: 300, h: 200 } });
    const zBefore = l.expanded.floating.find((f) => f.id === "assets")!.z;
    l = applyOp(l, { op: "resizeFloating", id: "assets", rect: { x: 50, y: 60, w: 220, h: 160 } });
    const entry = l.expanded.floating.find((f) => f.id === "assets")!;
    expect(entry.rect).toEqual({ x: 50, y: 60, w: 220, h: 160 });
    expect(entry.z).toBe(zBefore);
    expect(l.expanded.floating).toHaveLength(1);
  });

  it("no-ops (same reference) when the rect is unchanged", () => {
    let l = base();
    l = applyOp(l, { op: "float", id: "assets", rect: { x: 10, y: 20, w: 300, h: 200 } });
    const l2 = applyOp(l, { op: "resizeFloating", id: "assets", rect: { x: 10, y: 20, w: 300, h: 200 } });
    expect(l2).toBe(l);
  });

  it("no-ops on an id that is not currently floating", () => {
    const l = base();
    const l2 = applyOp(l, { op: "resizeFloating", id: "assets", rect: { x: 0, y: 0, w: 1, h: 1 } });
    expect(l2).toBe(l);
  });
});

describe("compact view follows close and open", () => {
  it("closing the shown panel moves activeView to the next open panel and keeps it in compact.order", () => {
    let l = base();
    l = applyOp(l, { op: "open", id: "assets" });
    expect(l.compact.activeView).toBe("assets");
    l = applyOp(l, { op: "open", id: "actors" });
    l = applyOp(l, { op: "compactView", id: "assets" });
    const order = [...l.compact.order];
    l = applyOp(l, { op: "close", id: "assets" });
    expect(l.compact.activeView).toBe("actors");
    expect(l.compact.order).toEqual(order);
  });

  it("closing the shown panel falls back to the previous open panel when none follows it", () => {
    let l = base();
    l = applyOp(l, { op: "open", id: "settings" });
    l = applyOp(l, { op: "compactView", id: "settings" });
    l = applyOp(l, { op: "close", id: "settings" });
    expect(l.compact.activeView).toBe("chat");
  });

  it("closing the only open panel leaves no shown view", () => {
    let l = base();
    l = applyOp(l, { op: "close", id: "chat" });
    expect(l.compact.activeView).toBeNull();
  });

  it("closing a panel that is not the shown view leaves compact untouched", () => {
    let l = base();
    l = applyOp(l, { op: "open", id: "assets" });
    l = applyOp(l, { op: "compactView", id: "chat" });
    const compact = l.compact;
    l = applyOp(l, { op: "close", id: "assets" });
    expect(l.compact).toBe(compact);
  });

  it("opening a closed panel makes it the shown view again", () => {
    let l = base();
    l = applyOp(l, { op: "close", id: "chat" });
    expect(l.compact.activeView).toBeNull();
    l = applyOp(l, { op: "open", id: "chat" });
    expect(l.compact.activeView).toBe("chat");
    expect(locate(l, "chat").where).toBe("docked");
  });

  it("a closed panel is not re-placed by a registration sync", () => {
    let l = base();
    l = applyOp(l, { op: "close", id: "chat" });
    expect(placeNewRegistrations(l, REGS)).toBe(l);
  });
});

describe("op: compactView", () => {
  it("sets activeView for a known id", () => {
    let l = base();
    l = applyOp(l, { op: "compactView", id: "assets" });
    expect(l.compact.activeView).toBe("assets");
  });

  it("no-ops on an id absent from compact.order", () => {
    const l = base();
    const l2 = applyOp(l, { op: "compactView", id: "unregistered" });
    expect(l2).toBe(l);
  });
});

describe("prune", () => {
  it("drops unknown ids from zones, floating, minimized, and compact.order", () => {
    let l = base();
    l = applyOp(l, { op: "float", id: "actors", rect: { x: 0, y: 0, w: 1, h: 1 } });
    const known = new Set(["chat", "settings"]);
    l = prune(l, known);
    expect(locate(l, "actors")).toEqual({ where: "closed" });
    expect(l.expanded.minimized).toEqual(["settings"]);
    expect(l.compact.order).toEqual(["chat", "settings"]);
  });

  it("fixes a group's active id to a surviving member after pruning the prior active", () => {
    let l = base();
    l = applyOp(l, { op: "dock", id: "assets", zone: "right", group: 0 }); // active becomes assets
    l = prune(l, new Set(["chat", "assets", "actors", "factions", "conditions", "game-settings", "settings"].filter((x) => x !== "assets")));
    expect(l.expanded.zones.right.groups[0].tabs).toEqual(["chat"]);
    expect(l.expanded.zones.right.groups[0].active).toBe("chat");
  });

  it("fixes compact.activeView to a surviving order member, or null if none survive", () => {
    let l = base();
    l = applyOp(l, { op: "compactView", id: "assets" });
    l = prune(l, new Set(["settings"]));
    expect(l.compact.order).toEqual(["settings"]);
    expect(l.compact.activeView).toBe("settings");

    const l2 = prune(l, new Set());
    expect(l2.compact.order).toEqual([]);
    expect(l2.compact.activeView).toBeNull();
  });

  it("only renormalizes a zone's groups when a whole group was dropped, not on partial-tab pruning", () => {
    let l = base();
    l = applyOp(l, { op: "dock", id: "assets", zone: "right", group: "new" });
    l = applyOp(l, { op: "resizeGroup", zone: "right", group: 0, size: 0.7 });
    // Prune nothing away: sizes must be untouched.
    const known = new Set(REGS.map((r) => r.id));
    const pruned = prune(l, known);
    expect(pruned.expanded.zones.right.groups[0].size).toBe(0.7);
  });

  it("re-equalizes ALL surviving groups' sizes in a zone when a whole group is dropped, not just the pruned one", () => {
    let l = defaultLayout([]);
    l = applyOp(l, { op: "dock", id: "solo1", zone: "right", group: "new" });
    l = applyOp(l, { op: "dock", id: "solo2", zone: "right", group: "new" });
    l = applyOp(l, { op: "dock", id: "solo3", zone: "right", group: "new" });
    l = applyOp(l, { op: "resizeGroup", zone: "right", group: 0, size: 0.7 });
    l = applyOp(l, { op: "resizeGroup", zone: "right", group: 1, size: 0.2 });
    l = applyOp(l, { op: "resizeGroup", zone: "right", group: 2, size: 0.1 });
    expect(l.expanded.zones.right.groups.map((g) => g.size)).toEqual([0.7, 0.2, 0.1]);

    // Prune away solo2's only tab: its whole group drops. Survivors (solo1, solo3) must
    // be re-equalized to 0.5/0.5, not left at their old manually-set 0.7/0.1.
    const pruned = prune(l, new Set(["solo1", "solo3"]));
    expect(pruned.expanded.zones.right.groups.map((g) => g.size)).toEqual([0.5, 0.5]);
  });

  it("same-reference no-op: returns the SAME layout when `known` already covers every id", () => {
    const l = base();
    const known = new Set(REGS.map((r) => r.id));
    expect(prune(l, known)).toBe(l);
  });
});

describe("every op is total (no throw on any prior location)", () => {
  const ALL_OPS: LayoutOp[] = [
    { op: "open", id: "ghost" },
    { op: "close", id: "ghost" },
    { op: "dock", id: "ghost", zone: "right", group: "new" },
    { op: "dock", id: "ghost", zone: "right", group: 5 },
    { op: "float", id: "ghost", rect: { x: 0, y: 0, w: 1, h: 1 } },
    { op: "minimize", id: "ghost" },
    { op: "restore", id: "ghost" },
    { op: "activeTab", zone: "right", group: 5, id: "ghost" },
    { op: "resizeZone", zone: "right", size: 100 },
    { op: "resizeGroup", zone: "right", group: 5, size: 0.5 },
    { op: "resizeFloating", id: "ghost", rect: { x: 0, y: 0, w: 1, h: 1 } },
    { op: "compactView", id: "ghost" },
    { op: "popOut", id: "ghost", key: "w", rect: null },
    { op: "popOutInto", id: "ghost", key: "w" },
    { op: "updatePopoutGeometry", key: "w", rect: { left: 0, top: 0, width: 1, height: 1 } },
    { op: "popIn", id: "ghost" },
  ];

  it("applies every op against a fresh empty layout without throwing", () => {
    for (const o of ALL_OPS) {
      const l = defaultLayout([]);
      expect(() => applyOp(l, o)).not.toThrow();
    }
  });
});

describe("every op is total against a POPULATED layout (not just a fresh empty one)", () => {
  // 2 zones (right, bottom); right has 2 groups incl. a 2-tab group; one floating; one
  // minimized. Exercises activeTab/resizeZone/resizeGroup/compactView and out-of-bounds
  // group/tabIndex clamp paths from real, non-empty state — a fresh-empty-only walk never
  // reaches these branches.
  function populated(): PanelLayoutV1 {
    let l = defaultLayout([]);
    l = applyOp(l, { op: "dock", id: "p1", zone: "right", group: "new" });
    l = applyOp(l, { op: "dock", id: "p2", zone: "right", group: "new" });
    l = applyOp(l, { op: "dock", id: "p3", zone: "right", group: 1 }); // p2's group -> 2 tabs
    l = applyOp(l, { op: "dock", id: "p4", zone: "bottom", group: "new" });
    l = applyOp(l, { op: "float", id: "p5", rect: { x: 0, y: 0, w: 10, h: 10 } });
    l = applyOp(l, { op: "minimize", id: "p6" });
    return l;
  }

  const ALL_IDS = ["p1", "p2", "p3", "p4", "p5", "p6"];

  function assertOneLocationInvariant(l: PanelLayoutV1) {
    for (const id of ALL_IDS) {
      const inZones = Object.values(l.expanded.zones).some((z) => z.groups.some((g) => g.tabs.includes(id)));
      const inFloating = l.expanded.floating.some((f) => f.id === id);
      const inMinimized = l.expanded.minimized.includes(id);
      expect([inZones, inFloating, inMinimized].filter(Boolean).length).toBeLessThanOrEqual(1);
    }
  }

  const OPS_ON_POPULATED: LayoutOp[] = [
    { op: "open", id: "p6" },
    { op: "close", id: "p3" },
    { op: "dock", id: "p5", zone: "right", group: "new" },
    { op: "dock", id: "p4", zone: "right", group: 1 },
    { op: "float", id: "p2", rect: { x: 0, y: 0, w: 1, h: 1 } },
    { op: "minimize", id: "p1" },
    { op: "restore", id: "p6" },
    { op: "activeTab", zone: "right", group: 1, id: "p3" },
    { op: "resizeZone", zone: "right", size: 500 },
    { op: "resizeGroup", zone: "right", group: 1, size: 0.9 },
    { op: "resizeFloating", id: "p5", rect: { x: 5, y: 5, w: 50, h: 50 } },
    { op: "compactView", id: "p2" },
    // Out-of-bounds / negative clamp paths against a POPULATED (non-empty) zone.
    { op: "dock", id: "p5", zone: "right", group: 99 },
    { op: "activeTab", zone: "right", group: 99, id: "p1" },
    { op: "resizeGroup", zone: "right", group: 99, size: 0.5 },
    { op: "resizeGroup", zone: "right", group: -3, size: 0.5 },
    { op: "dock", id: "p4", zone: "right", group: 0, tabIndex: 99 },
    { op: "dock", id: "p4", zone: "right", group: 0, tabIndex: -5 },
  ];

  it("applies every op against a populated fixture without throwing, preserving the one-location invariant", () => {
    for (const o of OPS_ON_POPULATED) {
      const l = populated();
      let l2!: PanelLayoutV1;
      expect(() => (l2 = applyOp(l, o))).not.toThrow();
      assertOneLocationInvariant(l2);
    }
  });
});

describe("floating default placement (sheets)", () => {
  it("open with floating placement floats a closed panel with a base rect and a fresh z", () => {
    const l0 = defaultLayout([]);
    const l1 = applyOp(l0, { op: "open", id: "sheet:d1", placement: { kind: "floating" } });
    expect(l1.expanded.floating).toHaveLength(1);
    expect(l1.expanded.floating[0].id).toBe("sheet:d1");
    expect(l1.expanded.floating[0].z).toBe(0);
    expect(l1.expanded.floating[0].rect.w).toBeGreaterThan(0);
    expect(l1.expanded.floating[0].rect.h).toBeGreaterThan(0);
  });

  it("cascades each subsequent floating sheet by a fixed step", () => {
    let l = defaultLayout([]);
    l = applyOp(l, { op: "open", id: "sheet:a", placement: { kind: "floating" } });
    l = applyOp(l, { op: "open", id: "sheet:b", placement: { kind: "floating" } });
    const a = l.expanded.floating.find((f) => f.id === "sheet:a")!;
    const b = l.expanded.floating.find((f) => f.id === "sheet:b")!;
    expect(b.rect.x).toBeGreaterThan(a.rect.x);
    expect(b.rect.y).toBeGreaterThan(a.rect.y);
  });
});

describe("floating placement size", () => {
  it("opens at the given size, clamped to the container minus a 16px margin on every side", () => {
    const l = applyOp(defaultLayout([]), {
      op: "open",
      id: "sheet:d1",
      placement: { kind: "floating", size: { w: 760, h: 820 } },
      container: { width: 1280, height: 800 },
    });
    const rect = l.expanded.floating[0].rect;
    expect(rect.w).toBe(760);
    expect(rect.h).toBe(768);
    expect(rect.y).toBeGreaterThanOrEqual(16);
    expect(rect.y + rect.h).toBeLessThanOrEqual(800 - 16);
    expect(rect.x + rect.w).toBeLessThanOrEqual(1280 - 16);
  });

  it("clamps the width the same way", () => {
    const l = applyOp(defaultLayout([]), {
      op: "open",
      id: "sheet:d1",
      placement: { kind: "floating", size: { w: 760, h: 400 } },
      container: { width: 500, height: 800 },
    });
    expect(l.expanded.floating[0].rect.w).toBe(468);
    expect(l.expanded.floating[0].rect.x).toBe(16);
  });

  it("keeps the cascade offset when the window fits", () => {
    let l = applyOp(defaultLayout([]), { op: "open", id: "a", placement: { kind: "floating", size: { w: 300, h: 300 } }, container: { width: 1280, height: 800 } });
    l = applyOp(l, { op: "open", id: "b", placement: { kind: "floating", size: { w: 300, h: 300 } }, container: { width: 1280, height: 800 } });
    const a = l.expanded.floating.find((f) => f.id === "a")!.rect;
    const b = l.expanded.floating.find((f) => f.id === "b")!.rect;
    expect(b.x - a.x).toBeGreaterThan(0);
    expect(b.y - a.y).toBeGreaterThan(0);
  });

  it("without a size the base size is used", () => {
    const l = applyOp(defaultLayout([]), { op: "open", id: "sheet:d1", placement: { kind: "floating" }, container: { width: 1280, height: 800 } });
    expect(l.expanded.floating[0].rect.w).toBe(420);
    expect(l.expanded.floating[0].rect.h).toBe(520);
  });
});

describe("placeNewRegistrations after an explicit open", () => {
  it("leaves a panel an open op already floated at that one floating entry", () => {
    const opened = applyOp(defaultLayout([]), { op: "open", id: "sheet:d1", placement: { kind: "floating", size: { w: 500, h: 400 } } });
    const placed = placeNewRegistrations(opened, [{ id: "sheet:d1", placement: { kind: "floating", size: { w: 500, h: 400 } } }]);
    expect(placed.expanded.floating).toHaveLength(1);
    expect(placed.expanded.floating[0].rect).toEqual(opened.expanded.floating[0].rect);
    expect(placed.compact.order).toContain("sheet:d1");
  });
});

describe("popOut / popIn", () => {
  function docked(): PanelLayoutV1 {
    const l = defaultLayout([{ id: "chat" }]);
    return applyOp(l, { op: "dock", id: "chat", zone: "right", group: "new" });
  }

  it("popOut detaches from its zone and records a single-panel window under the op's key", () => {
    const l = applyOp(docked(), { op: "popOut", id: "chat", key: "w1", rect: null });
    expect(l.expanded.popouts).toEqual([{ key: "w1", panels: ["chat"], rect: null }]);
    expect(l.expanded.zones.right.groups).toEqual([]);
    expect(locate(l, "chat")).toEqual({ where: "popped-out" });
  });

  it("popOut carries the window's screen rect when the engine observed one", () => {
    const rect = { left: 100, top: 200, width: 800, height: 600 };
    const l = applyOp(docked(), { op: "popOut", id: "chat", key: "w1", rect });
    expect(l.expanded.popouts[0].rect).toEqual(rect);
  });

  it("popOut on an already-popped-out id is a same-reference no-op", () => {
    const l1 = applyOp(docked(), { op: "popOut", id: "chat", key: "w1", rect: null });
    const l2 = applyOp(l1, { op: "popOut", id: "chat", key: "w1", rect: null });
    expect(l2).toBe(l1);
  });

  it("popOut under an existing key replaces that entry — the restore gesture reviving a retained dormant record", () => {
    let l = defaultLayout([{ id: "chat" }, { id: "assets" }]);
    l = applyOp(l, { op: "dock", id: "chat", zone: "right", group: "new" });
    l = {
      ...l,
      expanded: {
        ...l.expanded,
        popouts: [{ key: "w1", panels: ["chat", "assets"], rect: { left: 1, top: 2, width: 3, height: 4 }, dormant: true }],
      },
    };
    const out = applyOp(l, { op: "popOut", id: "chat", key: "w1", rect: null });
    // The stale record's panel list is redefined to the panel actually popped
    // out; the other recorded panels are placed by their own ops. Dormant clears.
    expect(out.expanded.popouts).toEqual([{ key: "w1", panels: ["chat"], rect: null }]);
    expect(locate(out, "chat")).toEqual({ where: "popped-out" });
    expect(locate(out, "assets")).toEqual({ where: "closed" });
  });

  it("popIn removes the id from its window and docks it right; a window with surviving panels is kept", () => {
    let l = defaultLayout([{ id: "chat" }, { id: "assets" }]);
    l = applyOp(l, { op: "dock", id: "chat", zone: "right", group: "new" });
    l = applyOp(l, { op: "dock", id: "assets", zone: "right", group: "new" });
    l = applyOp(l, { op: "popOut", id: "chat", key: "w1", rect: null });
    l = applyOp(l, { op: "popOutInto", id: "assets", key: "w1" });
    const l2 = applyOp(l, { op: "popIn", id: "chat" });
    expect(l2.expanded.popouts).toEqual([{ key: "w1", panels: ["assets"], rect: null }]);
    expect(l2.expanded.zones.right.groups[0].tabs).toEqual(["chat"]);
  });

  it("popIn of a window's last panel drops the emptied window entry", () => {
    const l1 = applyOp(docked(), { op: "popOut", id: "chat", key: "w1", rect: null });
    const l2 = applyOp(l1, { op: "popIn", id: "chat" });
    expect(l2.expanded.popouts).toEqual([]);
    expect(l2.expanded.zones.right.groups[0].tabs).toEqual(["chat"]);
  });

  it("popIn on a non-popped-out id is a same-reference no-op", () => {
    const l = docked();
    expect(applyOp(l, { op: "popIn", id: "chat" })).toBe(l);
  });

  it("float on a popped-out id detaches it from its window", () => {
    const l1 = applyOp(docked(), { op: "popOut", id: "chat", key: "w1", rect: null });
    const l2 = applyOp(l1, { op: "float", id: "chat", rect: { x: 1, y: 2, w: 3, h: 4 } });
    expect(l2.expanded.popouts).toEqual([]);
    expect(l2.expanded.floating.map((f) => f.id)).toEqual(["chat"]);
  });

  it("a dormant window entry is an arrangement record only — its panels do not locate as popped-out", () => {
    const base = docked();
    const l: PanelLayoutV1 = {
      ...base,
      expanded: { ...base.expanded, popouts: [{ key: "w", panels: ["chat"], rect: null, dormant: true }] },
    };
    // chat is docked; the dormant entry listing it changes nothing.
    expect(locate(l, "chat")).toEqual({ where: "docked", zone: "right", group: 0, tabIndex: 0 });
  });

  it("prune drops an unknown id from a window's panels, keeping the window for its surviving members", () => {
    let l = defaultLayout([{ id: "chat" }, { id: "assets" }]);
    l = applyOp(l, { op: "dock", id: "chat", zone: "right", group: "new" });
    l = applyOp(l, { op: "dock", id: "assets", zone: "right", group: "new" });
    l = applyOp(l, { op: "popOut", id: "chat", key: "w1", rect: null });
    l = applyOp(l, { op: "popOutInto", id: "assets", key: "w1" });
    const pruned = prune(l, new Set(["chat"]));
    expect(pruned.expanded.popouts).toEqual([{ key: "w1", panels: ["chat"], rect: null }]);
  });

  it("prune drops an unknown popped-out id, dropping the emptied window entry", () => {
    const l = applyOp(docked(), { op: "popOut", id: "chat", key: "w1", rect: null });
    const pruned = prune(l, new Set());
    expect(pruned.expanded.popouts).toEqual([]);
  });

  it("prune with all ids known is a same-reference no-op", () => {
    const l = applyOp(docked(), { op: "popOut", id: "chat", key: "w1", rect: null });
    expect(prune(l, new Set(["chat"]))).toBe(l);
  });

  it("rehydrating two persisted popped-out ids cascades their floating rects (never the identical (x,y))", () => {
    let source = defaultLayout([{ id: "chat" }, { id: "assets" }]);
    source = applyOp(source, { op: "dock", id: "chat", zone: "right", group: "new" });
    source = applyOp(source, { op: "dock", id: "assets", zone: "right", group: "new" });
    source = applyOp(source, { op: "popOut", id: "chat", key: "w1", rect: null });
    source = applyOp(source, { op: "popOut", id: "assets", key: "w2", rect: null });

    const rehydrated = placeNewRegistrations(defaultLayout([]), [{ id: "chat" }, { id: "assets" }], source);
    // Each restored window's arrangement record is retained as dormant — see
    // `placeFromPersistedLocation`'s popped-out branch.
    expect(rehydrated.expanded.popouts).toEqual([
      { key: "w1", panels: ["chat"], rect: null, dormant: true },
      { key: "w2", panels: ["assets"], rect: null, dormant: true },
    ]);
    const rects = rehydrated.expanded.floating;
    expect(rects).toHaveLength(2);
    const [a, b] = rects;
    expect(a.rect).not.toEqual(b.rect);
    expect(b.rect.x).toBeGreaterThan(a.rect.x);
    expect(b.rect.y).toBeGreaterThan(a.rect.y);
  });
});

describe("op: popOutInto", () => {
  function twoDocked(): PanelLayoutV1 {
    let l = defaultLayout([{ id: "chat" }, { id: "assets" }]);
    l = applyOp(l, { op: "dock", id: "chat", zone: "right", group: "new" });
    l = applyOp(l, { op: "dock", id: "assets", zone: "right", group: "new" });
    return l;
  }

  it("moves a docked panel into an existing window's panels (appended in tab order)", () => {
    let l = twoDocked();
    l = applyOp(l, { op: "popOut", id: "chat", key: "w1", rect: null });
    l = applyOp(l, { op: "popOutInto", id: "assets", key: "w1" });
    expect(l.expanded.popouts).toEqual([{ key: "w1", panels: ["chat", "assets"], rect: null }]);
    expect(l.expanded.zones.right.groups).toEqual([]);
    expect(locate(l, "assets")).toEqual({ where: "popped-out" });
  });

  it("is a same-reference no-op when the panel is already in that window", () => {
    let l = twoDocked();
    l = applyOp(l, { op: "popOut", id: "chat", key: "w1", rect: null });
    expect(applyOp(l, { op: "popOutInto", id: "chat", key: "w1" })).toBe(l);
  });

  it("is a same-reference no-op for an unknown window key", () => {
    const l = twoDocked();
    expect(applyOp(l, { op: "popOutInto", id: "chat", key: "nope" })).toBe(l);
  });

  it("is a same-reference no-op on a dormant entry (a retained record has no live window to join)", () => {
    const base = twoDocked();
    const l: PanelLayoutV1 = {
      ...base,
      expanded: { ...base.expanded, popouts: [{ key: "w1", panels: ["chat"], rect: null, dormant: true }] },
    };
    expect(applyOp(l, { op: "popOutInto", id: "assets", key: "w1" })).toBe(l);
  });

  it("moving a panel out of its current window shrinks the source entry", () => {
    let l = twoDocked();
    l = applyOp(l, { op: "popOut", id: "chat", key: "w1", rect: null });
    l = applyOp(l, { op: "popOutInto", id: "assets", key: "w1" });
    l = applyOp(l, { op: "popOut", id: "actors", key: "w2", rect: null });
    l = applyOp(l, { op: "popOutInto", id: "assets", key: "w2" });
    expect(l.expanded.popouts).toEqual([
      { key: "w1", panels: ["chat"], rect: null },
      { key: "w2", panels: ["actors", "assets"], rect: null },
    ]);
  });

  it("moving a window's last panel out drops the emptied source entry", () => {
    let l = twoDocked();
    l = applyOp(l, { op: "popOut", id: "chat", key: "w1", rect: null });
    l = applyOp(l, { op: "popOut", id: "assets", key: "w2", rect: null });
    l = applyOp(l, { op: "popOutInto", id: "chat", key: "w2" });
    expect(l.expanded.popouts).toEqual([{ key: "w2", panels: ["assets", "chat"], rect: null }]);
  });
});

describe("op: updatePopoutGeometry", () => {
  const RECT = { left: 10, top: 20, width: 300, height: 400 };

  it("records a window's observed screen rect", () => {
    let l = applyOp(defaultLayout([{ id: "chat" }]), { op: "popOut", id: "chat", key: "w1", rect: null });
    l = applyOp(l, { op: "updatePopoutGeometry", key: "w1", rect: RECT });
    expect(l.expanded.popouts[0].rect).toEqual(RECT);
  });

  it("is a same-reference no-op when the stored rect deep-equals the new one", () => {
    const l = applyOp(defaultLayout([{ id: "chat" }]), { op: "popOut", id: "chat", key: "w1", rect: RECT });
    expect(applyOp(l, { op: "updatePopoutGeometry", key: "w1", rect: { ...RECT } })).toBe(l);
  });

  it("is a same-reference no-op for an unknown window key", () => {
    const l = applyOp(defaultLayout([{ id: "chat" }]), { op: "popOut", id: "chat", key: "w1", rect: null });
    expect(applyOp(l, { op: "updatePopoutGeometry", key: "nope", rect: RECT })).toBe(l);
  });

  it("null-to-null is a same-reference no-op; rect-to-null clears the record", () => {
    let l = applyOp(defaultLayout([{ id: "chat" }]), { op: "popOut", id: "chat", key: "w1", rect: null });
    expect(applyOp(l, { op: "updatePopoutGeometry", key: "w1", rect: null })).toBe(l);
    l = applyOp(l, { op: "updatePopoutGeometry", key: "w1", rect: RECT });
    const l2 = applyOp(l, { op: "updatePopoutGeometry", key: "w1", rect: null });
    expect(l2.expanded.popouts[0].rect).toBeNull();
  });
});

describe("docked open joins the zone's existing group as a tab", () => {
  it("open of a closed panel adds a focused tab to the zone's first group instead of a new group", () => {
    let l = defaultLayout([{ id: "chat", placement: { kind: "docked", zone: "right" } }, { id: "settings" }]);
    l = applyOp(l, { op: "open", id: "settings", placement: { kind: "docked", zone: "right" } });
    expect(l.expanded.zones.right.groups).toEqual([{ tabs: ["chat", "settings"], active: "settings", size: 1 }]);
  });

  it("three launcher opens stack as three tabs in one full-height group", () => {
    let l = defaultLayout([{ id: "chat", placement: { kind: "docked", zone: "right" } }]);
    for (const id of ["assets", "actors", "settings"]) {
      l = applyOp(l, { op: "open", id, placement: { kind: "docked", zone: "right" } });
    }
    expect(l.expanded.zones.right.groups).toHaveLength(1);
    expect(l.expanded.zones.right.groups[0].tabs).toEqual(["chat", "assets", "actors", "settings"]);
    expect(l.expanded.zones.right.groups[0].active).toBe("settings");
  });

  it("open into an empty zone still creates its first group", () => {
    const l = applyOp(defaultLayout([{ id: "settings" }]), { op: "open", id: "settings", placement: { kind: "docked", zone: "right" } });
    expect(l.expanded.zones.right.groups).toEqual([{ tabs: ["settings"], active: "settings", size: 1 }]);
  });

  it("restore of a minimized panel joins the right zone's existing group", () => {
    let l = defaultLayout([{ id: "chat", placement: { kind: "docked", zone: "right" } }, { id: "assets", placement: { kind: "minimized" } }]);
    l = applyOp(l, { op: "restore", id: "assets" });
    expect(l.expanded.zones.right.groups).toEqual([{ tabs: ["chat", "assets"], active: "assets", size: 1 }]);
  });

  it("an explicit dock op with group \"new\" still opens a fresh group", () => {
    let l = defaultLayout([{ id: "chat", placement: { kind: "docked", zone: "right" } }, { id: "assets", placement: { kind: "minimized" } }]);
    l = applyOp(l, { op: "dock", id: "assets", zone: "right", group: "new" });
    expect(l.expanded.zones.right.groups.map((g) => g.tabs)).toEqual([["chat"], ["assets"]]);
  });
});

describe("defaultLayout for a viewport", () => {
  const regs = [
    { id: "chat", placement: { kind: "docked" as const, zone: "right" as const } },
    { id: "assets", placement: { kind: "minimized" as const } },
  ];

  it("landscape: the right zone is about 30% of the width, so the stage keeps about 70%", () => {
    const l = defaultLayout(regs, { width: 1920, height: 1080 });
    expect(l.expanded.zones.right.size).toBe(576);
    expect(l.expanded.zones.right.groups.map((g) => g.tabs)).toEqual([["chat"]]);
  });

  it("landscape: the side zone never drops below 320 px", () => {
    expect(defaultLayout(regs, { width: 1024, height: 640 }).expanded.zones.right.size).toBe(320);
  });

  it("landscape: the side zone never passes 640 px", () => {
    expect(defaultLayout(regs, { width: 3840, height: 2160 }).expanded.zones.right.size).toBe(640);
  });

  it("portrait: right-docked panels land in the bottom zone, which is 35% of the height", () => {
    const l = defaultLayout(regs, { width: 768, height: 1024 });
    expect(l.expanded.zones.right.groups).toEqual([]);
    expect(l.expanded.zones.bottom.groups.map((g) => g.tabs)).toEqual([["chat"]]);
    expect(l.expanded.zones.bottom.size).toBe(358);
  });

  it("without a viewport the legacy zone sizes stay", () => {
    expect(defaultLayout(regs).expanded.zones.right.size).toBe(320);
  });
});

describe("layoutShape / placementForShape", () => {
  it("is portrait only when the viewport is taller than wide", () => {
    expect(layoutShape({ width: 768, height: 1024 })).toBe("portrait");
    expect(layoutShape({ width: 1024, height: 768 })).toBe("landscape");
    expect(layoutShape({ width: 800, height: 800 })).toBe("landscape");
  });

  it("portrait redirects every docked zone to bottom and leaves other kinds alone", () => {
    expect(placementForShape({ kind: "docked", zone: "right" }, "portrait")).toEqual({ kind: "docked", zone: "bottom" });
    expect(placementForShape({ kind: "docked", zone: "left" }, "portrait")).toEqual({ kind: "docked", zone: "bottom" });
    expect(placementForShape({ kind: "floating" }, "portrait")).toEqual({ kind: "floating" });
    expect(placementForShape(undefined, "portrait")).toBeUndefined();
  });

  it("landscape returns the placement unchanged", () => {
    const p = { kind: "docked" as const, zone: "left" as const };
    expect(placementForShape(p, "landscape")).toBe(p);
  });
});

describe("clampZoneSize", () => {
  it("caps a side zone at half the host width and keeps the zone minimum", () => {
    expect(clampZoneSize("right", 960, { width: 1024, height: 768 })).toBe(512);
    expect(clampZoneSize("right", 400, { width: 1920, height: 1080 })).toBe(400);
    expect(clampZoneSize("left", 100, { width: 1920, height: 1080 })).toBe(320);
    expect(clampZoneSize("right", 960, { width: 500, height: 800 })).toBe(320);
  });

  it("caps the bottom zone at half the host height and keeps its minimum", () => {
    expect(clampZoneSize("bottom", 900, { width: 768, height: 1024 })).toBe(512);
    expect(clampZoneSize("bottom", 100, { width: 768, height: 1024 })).toBe(240);
  });
});

describe("docked placement groups", () => {
  it("stacks groups by ascending order whatever the registration order", () => {
    const l = defaultLayout([
      { id: "chat", placement: { kind: "docked", zone: "right" } },
      { id: "options", placement: { kind: "docked", zone: "right", group: "tool-options", order: -10 } },
      { id: "inspector", placement: { kind: "docked", zone: "right", group: "inspector", order: 100 } },
    ]);
    expect(l.expanded.zones.right.groups.map((g) => g.tabs)).toEqual([["options"], ["chat"], ["inspector"]]);
  });

  it("puts panels naming the same group into one group, and ungrouped panels into the main group", () => {
    const l = defaultLayout([
      { id: "a", placement: { kind: "docked", zone: "right", group: "tools" } },
      { id: "chat", placement: { kind: "docked", zone: "right" } },
      { id: "b", placement: { kind: "docked", zone: "right", group: "tools" } },
      { id: "notes", placement: { kind: "docked", zone: "right", group: "main" } },
    ]);
    expect(l.expanded.zones.right.groups.map((g) => g.tabs)).toEqual([["a", "b"], ["chat", "notes"]]);
  });

  it("keeps a layout whose groups carry no key as one main group", () => {
    const base = defaultLayout([{ id: "chat", placement: { kind: "docked", zone: "right" } }]);
    const next = placeNewRegistrations(base, [{ id: "chat" }, { id: "assets", placement: { kind: "docked", zone: "right" } }]);
    expect(next.expanded.zones.right.groups.map((g) => g.tabs)).toEqual([["chat", "assets"]]);
  });

  it("inserts a late grouped registration above the existing main group", () => {
    const base = defaultLayout([{ id: "chat", placement: { kind: "docked", zone: "right" } }]);
    const next = placeNewRegistrations(base, [
      { id: "chat" },
      { id: "options", placement: { kind: "docked", zone: "right", group: "tool-options", order: -10 } },
    ]);
    expect(next.expanded.zones.right.groups.map((g) => g.tabs)).toEqual([["options"], ["chat"]]);
  });

  it("keeps the group when the placement is mapped onto the portrait shape", () => {
    expect(placementForShape({ kind: "docked", zone: "right", group: "tools", order: -1, startClosed: true }, "portrait")).toEqual({
      kind: "docked",
      zone: "bottom",
      group: "tools",
      order: -1,
      startClosed: true,
    });
  });
});

describe("startClosed placement", () => {
  const regs = [
    { id: "chat", placement: { kind: "docked" as const, zone: "right" as const } },
    { id: "inspector", placement: { kind: "docked" as const, zone: "right" as const, group: "inspector", order: 100, startClosed: true } },
  ];

  it("leaves a startClosed panel out of the default layout but records it as known", () => {
    const l = defaultLayout(regs);
    expect(locate(l, "inspector").where).toBe("closed");
    expect(l.compact.order).toContain("inspector");
    expect(placeNewRegistrations(l, regs)).toBe(l);
  });

  it("places the panel at its own placement once opened", () => {
    const l = defaultLayout(regs);
    const opened = applyOp(l, { op: "open", id: "inspector", placement: regs[1].placement });
    expect(locate(opened, "inspector").where).toBe("docked");
    expect(opened.expanded.zones.right.groups.map((g) => g.tabs)).toEqual([["chat"], ["inspector"]]);
  });
});

/** Right-zone registrations: tool options above chat and the inspector below it, chat having no named group. */
const RIGHT_ZONE_REGS = [
  { id: "options", placement: { kind: "docked" as const, zone: "right" as const, group: "tool-options", order: -10 } },
  { id: "chat", placement: { kind: "docked" as const, zone: "right" as const } },
  { id: "inspector", placement: { kind: "docked" as const, zone: "right" as const, group: "inspector", order: 10 } },
];

/** Reads each right-zone group's tabs and size.
 * @param l The layout to read.
 * @returns One `{ tabs, size }` per right-zone group, top to bottom.
 * @example
 * ```
 * rightGroups(defaultLayout([]));
 * ```
 */
function rightGroups(l: PanelLayoutV1): { tabs: string[]; size: number }[] {
  return l.expanded.zones.right.groups.map((g) => ({ tabs: g.tabs, size: g.size }));
}

describe("default split of the right zone", () => {
  it("gives the chat group two thirds of the right zone at every landscape height", () => {
    for (const height of [600, 699, 700, 768, 1080]) {
      const groups = rightGroups(defaultLayout(RIGHT_ZONE_REGS, { width: 1366, height }));
      const chat = groups.find((g) => g.tabs.includes("chat"))!;
      expect(chat.size, String(height)).toBeCloseTo(2 / 3, 5);
      for (const other of groups.filter((g) => g !== chat)) expect(other.size, String(height)).toBeCloseTo(1 / 6, 5);
      expect(groups).toHaveLength(3);
    }
  });

  it("leaves the portrait shape alone", () => {
    const portrait = defaultLayout(RIGHT_ZONE_REGS, { width: 400, height: 600 });
    const taller = defaultLayout(RIGHT_ZONE_REGS, { width: 400, height: 900 });
    expect(portrait.expanded.zones.right.groups).toEqual([]);
    expect(portrait.expanded.zones.bottom.groups.map((g) => g.size)).toEqual(taller.expanded.zones.bottom.groups.map((g) => g.size));
  });

  it("gives the main group two thirds when the panels register after the layout was built", () => {
    const viewport = { width: 1366, height: 768 };
    const layout = placeNewRegistrations(defaultLayout([], viewport), RIGHT_ZONE_REGS, null, viewport);
    const groups = rightGroups(layout);
    expect(groups.find((g) => g.tabs.includes("chat"))!.size).toBeCloseTo(2 / 3, 5);
    expect(groups).toHaveLength(3);
  });

  it("keeps a dragged group size when a later registration joins an existing group", () => {
    const viewport = { width: 1366, height: 600 };
    let layout = defaultLayout(RIGHT_ZONE_REGS, viewport);
    layout = applyOp(layout, { op: "resizeGroup", zone: "right", group: 1, size: 0.5 });
    const before = rightGroups(layout).map((g) => g.size);
    const joined = placeNewRegistrations(layout, [...RIGHT_ZONE_REGS, { id: "actors", placement: { kind: "docked" as const, zone: "right" as const } }], null, viewport);
    expect(rightGroups(joined).map((g) => g.size)).toEqual(before);
  });

  it("never resizes a decoded layout", () => {
    const viewport = { width: 1366, height: 600 };
    let saved = defaultLayout(RIGHT_ZONE_REGS, viewport);
    saved = applyOp(saved, { op: "resizeGroup", zone: "right", group: 1, size: 0.5 });
    const known = new Set(RIGHT_ZONE_REGS.map((r) => r.id));
    const { layout } = decodeLayout(saved, known, () => defaultLayout(RIGHT_ZONE_REGS, viewport));
    expect(rightGroups(layout)).toEqual(rightGroups(saved));
    expect(layout.expanded.zones.right.groups[1]!.size).toBe(0.5);
  });

  it("exports the share", () => {
    expect(MAIN_GROUP_SHARE).toBe(2 / 3);
  });
});
