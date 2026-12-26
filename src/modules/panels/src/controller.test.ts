// @vitest-environment node
// Exercises plain state and pure functions: no component render and no DOM API use, so
// the package-default jsdom environment would be constructed per file and never touched.
import { test, expect, vi } from "vitest";
import { ContributionRegistry, PANEL_CONTRACT, silentLogger } from "@shadowcat/core";
import { MAX_NAMED_LAYOUTS, type PanelsApi } from "@shadowcat/ui-kit";
import { PanelsController, regsForRole, type PanelsBridgeLike } from "./controller.svelte";
import { applyOp, defaultLayout, locate, type Rect, type ViewportSize } from "./layout/tree";
import { encodeLayout } from "./layout/persist";

function registry(): ContributionRegistry {
  const r = new ContributionRegistry();
  r.contribute({
    id: "a:panel",
    contract: PANEL_CONTRACT,
    component: {},
    panel: { icon: "a", labelKey: "a.tab", defaultPlacement: { kind: "docked", zone: "bottom" } },
  });
  r.contribute({
    id: "b:panel",
    contract: PANEL_CONTRACT,
    component: {},
    panel: { icon: "b", labelKey: "b.tab", defaultPlacement: { kind: "docked", zone: "right" } },
  });
  return r;
}

function fakeBridge(): PanelsBridgeLike & { bind: ReturnType<typeof vi.fn<(impl: PanelsApi) => void>> } {
  return { bind: vi.fn<(impl: PanelsApi) => void>(), notifyClosed: () => {} };
}

test("open on a closed reg uses its defaultPlacement", () => {
  const contributions = registry();
  const setPanelLayout = vi.fn();
  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => null,
    setPanelLayout,
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
  });

  // "a:panel" starts docked (its defaultPlacement); close it, then re-open —
  // the reopen must land back on "bottom" (its OWN defaultPlacement), not the
  // "right" fallback `placeByPlacement` uses when no placement is given.
  ctrl.close("a:panel");
  expect(locate(ctrl.layout, "a:panel").where).toBe("closed");

  ctrl.open("a:panel");
  const loc = locate(ctrl.layout, "a:panel");
  expect(loc.where).toBe("docked");
  expect(loc.where === "docked" && loc.zone).toBe("bottom");
});

/** Builds a controller whose two panels both dock into the right zone's one group.
 * @returns The controller; "b:panel" is the group's active tab, "a:panel" a background tab.
 * @example
 * ```
 * // private test helper; not part of the public API
 * const ctrl = sharedGroupController();
 * ```
 */
function sharedGroupController(): PanelsController {
  const contributions = new ContributionRegistry();
  for (const id of ["a:panel", "b:panel"]) {
    contributions.contribute({
      id,
      contract: PANEL_CONTRACT,
      component: {},
      panel: { icon: id, labelKey: `${id}.tab`, defaultPlacement: { kind: "docked", zone: "right" } },
    });
  }
  return new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => null,
    setPanelLayout: vi.fn(),
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
  });
}

/** The active tab id of the right zone's first group.
 * @param ctrl The controller to read.
 * @returns The active tab id.
 * @example
 * ```
 * // private test helper; not part of the public API
 * declare const ctrl: PanelsController;
 * activeRightTab(ctrl);
 * ```
 */
function activeRightTab(ctrl: PanelsController): string {
  return ctrl.layout.expanded.zones.right.groups[0].active;
}

test("toggle on a docked background tab makes it the active tab instead of minimizing it", () => {
  const ctrl = sharedGroupController();
  expect(locate(ctrl.layout, "a:panel").where).toBe("docked");
  expect(locate(ctrl.layout, "b:panel").where).toBe("docked");
  expect(ctrl.layout.expanded.zones.right.groups[0].tabs).toEqual(["a:panel", "b:panel"]);
  expect(activeRightTab(ctrl)).toBe("b:panel");

  ctrl.toggle("a:panel");

  expect(activeRightTab(ctrl)).toBe("a:panel");
  expect(locate(ctrl.layout, "a:panel").where).toBe("docked");
});

test("toggle on the docked active tab still minimizes it", () => {
  const ctrl = sharedGroupController();

  ctrl.toggle("b:panel");

  expect(locate(ctrl.layout, "b:panel").where).toBe("minimized");
});

test("toggle on a floating panel under another floating panel raises it; on the top one it minimizes", () => {
  const ctrl = sharedGroupController();
  const rect = { x: 10, y: 10, w: 200, h: 200 };
  ctrl.dispatch({ op: "float", id: "a:panel", rect });
  ctrl.dispatch({ op: "float", id: "b:panel", rect });
  const zOf = (id: string): number => ctrl.layout.expanded.floating.find((f) => f.id === id)!.z;
  expect(zOf("b:panel")).toBeGreaterThan(zOf("a:panel"));

  ctrl.toggle("a:panel");
  expect(locate(ctrl.layout, "a:panel").where).toBe("floating");
  expect(zOf("a:panel")).toBeGreaterThan(zOf("b:panel"));

  ctrl.toggle("a:panel");
  expect(locate(ctrl.layout, "a:panel").where).toBe("minimized");
});

test("toggle on a popped-out panel minimizes it and never docks it back", () => {
  const ctrl = sharedGroupController();
  ctrl.dispatch({ op: "popOut", id: "a:panel", key: "w-a", rect: null });
  expect(locate(ctrl.layout, "a:panel").where).toBe("popped-out");

  ctrl.toggle("a:panel");

  expect(locate(ctrl.layout, "a:panel").where).toBe("minimized");
});

test("in the compact view toggle brings a panel that is not the shown view forward and keeps minimizing the shown one", () => {
  const contributions = new ContributionRegistry();
  for (const id of ["a:panel", "b:panel"]) {
    contributions.contribute({
      id,
      contract: PANEL_CONTRACT,
      component: {},
      panel: { icon: id, labelKey: `${id}.tab`, defaultPlacement: { kind: "docked", zone: "right" } },
    });
  }
  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => null,
    setPanelLayout: vi.fn(),
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
    compact: () => true,
  });
  expect(ctrl.layout.compact.activeView).toBe("a:panel");
  // "b:panel" is the active tab of the shared group, yet the compact view shows "a:panel".
  expect(activeRightTab(ctrl)).toBe("b:panel");

  ctrl.toggle("b:panel");

  expect(ctrl.layout.compact.activeView).toBe("b:panel");
  expect(locate(ctrl.layout, "b:panel").where).toBe("docked");

  ctrl.toggle("b:panel");
  expect(locate(ctrl.layout, "b:panel").where).toBe("minimized");
});

/** The panel host's anchor search, as a lookup table.
 * @param anchor The anchor id.
 * @returns The id of the panel holding it, or `null`.
 * @example
 * ```
 * // private test helper; not part of the public API
 * holder("example.a");
 * ```
 */
function holder(anchor: string): string | null {
  return ({ "example.a": "a:panel", "example.b": "b:panel" } as Record<string, string>)[anchor] ?? null;
}

test("revealAnchor makes the docked background tab holding the anchor the active tab", () => {
  const ctrl = sharedGroupController();
  ctrl.bindAnchorHolder(holder);
  expect(activeRightTab(ctrl)).toBe("b:panel");

  expect(ctrl.revealAnchor("example.a")).toBe(true);

  expect(activeRightTab(ctrl)).toBe("a:panel");
});

test("revealAnchor is false when no panel holds the anchor", () => {
  const ctrl = sharedGroupController();
  ctrl.bindAnchorHolder(holder);
  expect(ctrl.revealAnchor("example.missing")).toBe(false);
  expect(activeRightTab(ctrl)).toBe("b:panel");
});

test("revealAnchor leaves a minimized panel and a popped-out panel as they are", () => {
  const ctrl = sharedGroupController();
  ctrl.bindAnchorHolder(holder);
  ctrl.dispatch({ op: "minimize", id: "a:panel" });
  ctrl.dispatch({ op: "popOut", id: "b:panel", key: "w-b", rect: null });

  expect(ctrl.revealAnchor("example.a")).toBe(false);
  expect(ctrl.revealAnchor("example.b")).toBe(false);

  expect(locate(ctrl.layout, "a:panel").where).toBe("minimized");
  expect(locate(ctrl.layout, "b:panel").where).toBe("popped-out");
});

test("revealAnchor raises a covered floating window", () => {
  const ctrl = sharedGroupController();
  ctrl.bindAnchorHolder(holder);
  const rect = { x: 10, y: 10, w: 200, h: 200 };
  ctrl.dispatch({ op: "float", id: "a:panel", rect });
  ctrl.dispatch({ op: "float", id: "b:panel", rect });
  const zOf = (id: string): number => ctrl.layout.expanded.floating.find((f) => f.id === id)!.z;

  expect(ctrl.revealAnchor("example.a")).toBe(true);

  expect(zOf("a:panel")).toBeGreaterThan(zOf("b:panel"));
});

test("an op (engine gesture or PanelsApi call) persists the encoded new tree", () => {
  const contributions = registry();
  const setPanelLayout = vi.fn();
  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => null,
    setPanelLayout,
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
  });
  setPanelLayout.mockClear(); // ignore any construction-time persistence

  ctrl.dispatch({ op: "minimize", id: "b:panel" });

  expect(setPanelLayout).toHaveBeenCalledTimes(1);
  expect(setPanelLayout).toHaveBeenCalledWith(encodeLayout(ctrl.layout));
  expect(locate(ctrl.layout, "b:panel").where).toBe("minimized");
});

test("a no-op dispatch (same-reference contract) never re-persists", () => {
  const contributions = registry();
  const setPanelLayout = vi.fn();
  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => null,
    setPanelLayout,
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
  });
  setPanelLayout.mockClear();

  // "a:panel" is already the active (sole) tab in its group: `open` is a focus
  // no-op per `applyOp`'s same-reference contract.
  ctrl.dispatch({ op: "open", id: "a:panel" });

  expect(setPanelLayout).not.toHaveBeenCalled();
});

test("an absent persisted blob builds the default without firing the reset callback", () => {
  const onReset = vi.fn();
  const ctrl = new PanelsController({
    contributions: registry(),
    role: "gm",
    getPanelLayout: () => null,
    setPanelLayout: vi.fn(),
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
    onReset,
  });

  expect(onReset).not.toHaveBeenCalled();
  expect(locate(ctrl.layout, "a:panel").where).toBe("docked");
});

test("an invalid persisted blob resets to default, fires the reset callback, and clears the stored layout", () => {
  const contributions = registry();
  const setPanelLayout = vi.fn();
  const onReset = vi.fn();
  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => ({ version: 2, garbage: true }),
    setPanelLayout,
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
    onReset,
  });

  expect(onReset).toHaveBeenCalledTimes(1);
  expect(onReset).toHaveBeenCalledWith("panels.layoutReset");
  // The default layout is stored as nothing: the world's stored layout is cleared.
  expect(setPanelLayout).toHaveBeenCalledTimes(1);
  expect(setPanelLayout).toHaveBeenCalledWith(null);
  // The default places both regs per their own defaultPlacement.
  expect(locate(ctrl.layout, "a:panel").where).toBe("docked");
  expect(locate(ctrl.layout, "b:panel").where).toBe("docked");
});

// Reproduces the real-world gap this fixes: a module-registration order where NOT every
// panel-contract module has contributed yet by the time `PanelHost` constructs its
// controller (`defaultLayout` then only sees a partial `regs` list). Without
// `syncRegistrations` catching up, a late-registering panel is default-placed nowhere —
// no zone, no minimized chip, no compact-switcher tab — for the rest of the session.
test("syncRegistrations default-places a panel that registers AFTER construction", () => {
  const contributions = new ContributionRegistry();
  contributions.contribute({
    id: "a:panel",
    contract: PANEL_CONTRACT,
    component: {},
    panel: { icon: "a", labelKey: "a.tab", defaultPlacement: { kind: "docked", zone: "bottom" } },
  });
  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => null,
    setPanelLayout: () => {}, getNamedLayouts: () => ({}), setNamedLayouts: () => {},
    bridge: fakeBridge(),
    logger: silentLogger,
  });

  // "b:panel" was absent from the registry at construction time — it must start
  // reachable nowhere yet (this controller has never seen it).
  expect(locate(ctrl.layout, "b:panel")).toEqual({ where: "closed" });
  expect(ctrl.layout.compact.order).toEqual(["a:panel"]);

  // It registers late (mirrors PanelHost's `visibleRegs` growing after mount).
  contributions.contribute({
    id: "b:panel",
    contract: PANEL_CONTRACT,
    component: {},
    panel: { icon: "b", labelKey: "b.tab", defaultPlacement: { kind: "minimized" } },
  });
  ctrl.syncRegistrations(ctrl.visibleRegs);

  expect(locate(ctrl.layout, "b:panel").where).toBe("minimized");
  expect(ctrl.layout.compact.order).toEqual(["a:panel", "b:panel"]);
});

test("syncRegistrations persists only when something actually changed", () => {
  const contributions = registry();
  const setPanelLayout = vi.fn();
  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => null,
    setPanelLayout,
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
  });
  setPanelLayout.mockClear();

  ctrl.syncRegistrations(ctrl.visibleRegs); // same regs as construction — no-op

  expect(setPanelLayout).not.toHaveBeenCalled();
});

test("syncRegistrations keeps the compact view empty after the last open panel closes", () => {
  const contributions = registry();
  const setPanelLayout = vi.fn();
  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => null,
    setPanelLayout,
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
    compact: () => true,
  });
  ctrl.close("a:panel");
  ctrl.close("b:panel");
  expect(ctrl.layout.compact.activeView).toBeNull();
  setPanelLayout.mockClear();

  ctrl.syncRegistrations(ctrl.visibleRegs);

  expect(ctrl.layout.compact.activeView).toBeNull();
  expect(setPanelLayout).not.toHaveBeenCalled();
});

test("regsForRole: a gmOnly registration is invisible to a non-GM role", () => {
  const regs = [
    { id: "chat:panel", contract: PANEL_CONTRACT, component: {}, panel: { icon: "c", labelKey: "chat.tab" } },
    {
      id: "game-settings:panel",
      contract: PANEL_CONTRACT,
      component: {},
      panel: { icon: "g", labelKey: "gameSettings.tab", gmOnly: true },
    },
  ];

  expect(regsForRole(regs, "player").map((r) => r.id)).toEqual(["chat:panel"]);
  expect(regsForRole(regs, "gm").map((r) => r.id)).toEqual(["chat:panel", "game-settings:panel"]);
});

// `panels` (which requires PANEL_CONTRACT) topologically activates BEFORE any
// panel-contract module, so `PanelHost`'s controller is routinely constructed against an
// EMPTY (or partial) registry — this reproduces that exact condition and asserts a saved,
// customized layout survives it instead of being silently overwritten with defaults.
test("late registrations against an empty-registry construction restore their SAVED positions, not defaults", () => {
  // A saved, customized layout: assets docked left alone, actors floating, chat docked
  // right, settings minimized, factions closed-but-known (never placed).
  const saved = {
    version: 1 as const,
    expanded: {
      zones: {
        right: { groups: [{ tabs: ["chat"], active: "chat", size: 1 }], size: 320 },
        bottom: { groups: [], size: 240 },
        left: { groups: [{ tabs: ["assets"], active: "assets", size: 1 }], size: 320 },
      },
      floating: [{ id: "actors", rect: { x: 40, y: 60, w: 400, h: 300 }, z: 0 }],
      minimized: ["settings"],
    },
    compact: { activeView: "chat", order: ["chat", "assets", "actors", "settings", "factions"] },
  };

  const contributions = new ContributionRegistry(); // EMPTY at construction.
  const setPanelLayout = vi.fn();
  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => saved,
    setPanelLayout,
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
  });

  // Registrations arrive incrementally, in an order that does not match `saved.compact.order`.
  const reg = (id: string, defaultPlacement?: { kind: "docked"; zone: "left" | "right" | "bottom" } | { kind: "minimized" }) =>
    contributions.contribute({
      id,
      contract: PANEL_CONTRACT,
      component: {},
      panel: { icon: id, labelKey: `${id}.tab`, defaultPlacement },
    });

  reg("settings", { kind: "minimized" });
  ctrl.syncRegistrations(ctrl.visibleRegs);
  reg("factions", { kind: "minimized" });
  ctrl.syncRegistrations(ctrl.visibleRegs);
  reg("actors", { kind: "docked", zone: "right" }); // default would be docked right, NOT floating
  ctrl.syncRegistrations(ctrl.visibleRegs);
  reg("chat", { kind: "docked", zone: "right" });
  ctrl.syncRegistrations(ctrl.visibleRegs);
  reg("assets", { kind: "minimized" }); // default would be minimized, NOT docked left
  ctrl.syncRegistrations(ctrl.visibleRegs);

  expect(locate(ctrl.layout, "assets")).toEqual({ where: "docked", zone: "left", group: 0, tabIndex: 0 });
  expect(locate(ctrl.layout, "actors")).toEqual({ where: "floating", index: 0 });
  expect(ctrl.layout.expanded.floating[0]).toEqual({ id: "actors", rect: { x: 40, y: 60, w: 400, h: 300 }, z: 0 });
  expect(locate(ctrl.layout, "chat")).toEqual({ where: "docked", zone: "right", group: 0, tabIndex: 0 });
  expect(locate(ctrl.layout, "settings")).toEqual({ where: "minimized" });
  // factions was closed-but-known in the saved blob — stays closed, never re-defaulted.
  expect(locate(ctrl.layout, "factions")).toEqual({ where: "closed" });
  expect(ctrl.layout.compact.order).toEqual(["chat", "assets", "actors", "settings", "factions"]);

  // No call along the way persisted a defaults-shaped tree that discarded the customization
  // — every persisted snapshot must already carry the restored (non-default) positions.
  for (const call of setPanelLayout.mock.calls) {
    const blob = call[0] as typeof saved;
    const assetsLoc = locate(blob as never, "assets");
    if (assetsLoc.where === "docked") expect(assetsLoc.zone).toBe("left");
  }
});

test("rehydratePoppedOut: a persisted popped-out id comes back as floating + a notice", () => {
  let saved = defaultLayout([{ id: "chat", placement: { kind: "docked", zone: "right" } }]);
  saved = applyOp(saved, { op: "dock", id: "chat", zone: "right", group: "new" });
  saved = applyOp(saved, { op: "popOut", id: "chat", key: "w-chat", rect: { left: 500, top: 100, width: 900, height: 700 } });

  const contributions = new ContributionRegistry();
  contributions.contribute({
    id: "chat",
    contract: PANEL_CONTRACT,
    component: {},
    panel: { icon: "c", labelKey: "chat.tab", defaultPlacement: { kind: "docked", zone: "right" } },
  });

  const notices: string[] = [];
  const setPanelLayout = vi.fn();
  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => saved,
    setPanelLayout,
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
    onNotice: (key) => notices.push(key),
  });

  expect(ctrl.layout.expanded.floating.map((f) => f.id)).toEqual(["chat"]);
  // The window entry is RETAINED, marked dormant (rect and panel set intact) —
  // the arrangement record a later restore gesture re-opens.
  expect(ctrl.layout.expanded.popouts).toEqual([
    { key: "w-chat", panels: ["chat"], rect: { left: 500, top: 100, width: 900, height: 700 }, dormant: true },
  ]);
  // A dormant entry is a record, not a live window: the panel locates floating.
  expect(locate(ctrl.layout, "chat").where).toBe("floating");
  // The notice is QUEUED, not fired, at construction
  // — `deps.onNotice` must not be invoked until a post-mount caller (`PanelHost`'s
  // `$effect`) calls `flushPendingNotice()`. Firing it here, synchronously
  // alongside construction, would set the a11y live region's text before its
  // first paint; a `polite` live region only announces CHANGES.
  expect(notices).toEqual([]);
  // The converted layout must be PERSISTED, not just held in memory — otherwise
  // this notice would fire again on every subsequent page load.
  expect(setPanelLayout).toHaveBeenCalledWith(encodeLayout(ctrl.layout));

  ctrl.flushPendingNotice();
  expect(notices).toEqual(["panels.popoutRestoredFloating"]);

  // Idempotent: a second flush must not re-announce.
  ctrl.flushPendingNotice();
  expect(notices).toEqual(["panels.popoutRestoredFloating"]);
});

// A fixed (unoffset) rehydration rect would stack every rehydrated popout at
// the identical (x,y) — this asserts the cascade offset actually differs
// across two rehydrated ids.
test("rehydratePoppedOut: two persisted popped-out ids cascade to distinct floating rects", () => {
  const contributions = new ContributionRegistry();
  for (const id of ["chat", "assets"]) {
    contributions.contribute({
      id,
      contract: PANEL_CONTRACT,
      component: {},
      panel: { icon: id, labelKey: `${id}.tab`, defaultPlacement: { kind: "docked", zone: "right" } },
    });
  }

  let saved = defaultLayout([
    { id: "chat", placement: { kind: "docked", zone: "right" } },
    { id: "assets", placement: { kind: "docked", zone: "right" } },
  ]);
  saved = applyOp(saved, { op: "dock", id: "chat", zone: "right", group: "new" });
  saved = applyOp(saved, { op: "popOut", id: "chat", key: "w-chat", rect: null });
  saved = applyOp(saved, { op: "dock", id: "assets", zone: "right", group: "new" });
  saved = applyOp(saved, { op: "popOut", id: "assets", key: "w-assets", rect: null });

  const setPanelLayout = vi.fn();
  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => saved,
    setPanelLayout,
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
  });

  expect(ctrl.layout.expanded.popouts).toEqual([
    { key: "w-chat", panels: ["chat"], rect: null, dormant: true },
    { key: "w-assets", panels: ["assets"], rect: null, dormant: true },
  ]);
  const rects = ctrl.layout.expanded.floating.map((f) => ({ x: f.rect.x, y: f.rect.y }));
  expect(rects).toHaveLength(2);
  expect(rects[0]).not.toEqual(rects[1]);
  expect(setPanelLayout).toHaveBeenCalledWith(encodeLayout(ctrl.layout));
});

// Panels that shared ONE saved pop-out window must rehydrate to ADJACENT
// cascade steps (nothing interleaved between them), so the reload's floating
// stack still reads as that window's group. Offsets below are the cascade
// base + step already pinned by the "cascade parity at index %i" gate.
test("rehydratePoppedOut: one saved window's panels cascade adjacently, behind an already-floating panel", () => {
  const contributions = new ContributionRegistry();
  for (const id of ["pre", "chat", "assets", "actors"]) {
    contributions.contribute({
      id,
      contract: PANEL_CONTRACT,
      component: {},
      panel: { icon: id, labelKey: `${id}.tab`, defaultPlacement: { kind: "docked", zone: "right" } },
    });
  }

  let saved = defaultLayout([]);
  saved = applyOp(saved, { op: "open", id: "pre", placement: { kind: "floating" } });
  saved = applyOp(saved, { op: "open", id: "chat", placement: { kind: "docked", zone: "right" } });
  saved = applyOp(saved, { op: "open", id: "assets", placement: { kind: "docked", zone: "right" } });
  saved = applyOp(saved, { op: "open", id: "actors", placement: { kind: "docked", zone: "right" } });
  // One window holding chat+assets (tab order), a second holding actors.
  saved = applyOp(saved, { op: "popOut", id: "chat", key: "w1", rect: null });
  saved = applyOp(saved, { op: "popOutInto", id: "assets", key: "w1" });
  saved = applyOp(saved, { op: "popOut", id: "actors", key: "w2", rect: { left: 40, top: 50, width: 600, height: 500 } });

  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => saved,
    setPanelLayout: () => {}, getNamedLayouts: () => ({}), setNamedLayouts: () => {},
    bridge: fakeBridge(),
    logger: silentLogger,
  });

  // "pre" already floated at cascade index 0; rehydration continues from
  // index 1: chat (w1's first panel), assets (w1's second — the ADJACENT
  // step), then actors (w2).
  const rectOf = (id: string) => ctrl.layout.expanded.floating.find((f) => f.id === id)!.rect;
  expect(rectOf("pre")).toEqual({ x: 96, y: 96, w: 420, h: 520 });
  expect(rectOf("chat")).toEqual({ x: 124, y: 124, w: 420, h: 520 });
  expect(rectOf("assets")).toEqual({ x: 152, y: 152, w: 420, h: 520 });
  expect(rectOf("actors")).toEqual({ x: 180, y: 180, w: 420, h: 520 });
  // Both windows retained as dormant arrangement records, rects intact.
  expect(ctrl.layout.expanded.popouts).toEqual([
    { key: "w1", panels: ["chat", "assets"], rect: null, dormant: true },
    { key: "w2", panels: ["actors"], rect: { left: 40, top: 50, width: 600, height: 500 }, dormant: true },
  ]);
});

// A blob saved before the tree tracked window grouping (legacy `poppedOut`
// id array) decodes via the deterministic migration, then rehydrates exactly
// like a current-shape blob: floated panels, retained dormant records.
test("rehydratePoppedOut: a legacy poppedOut blob migrates, floats, and retains dormant windows", () => {
  const contributions = new ContributionRegistry();
  for (const id of ["chat", "assets"]) {
    contributions.contribute({
      id,
      contract: PANEL_CONTRACT,
      component: {},
      panel: { icon: id, labelKey: `${id}.tab`, defaultPlacement: { kind: "docked", zone: "right" } },
    });
  }
  const legacy = {
    version: 1,
    expanded: {
      zones: {
        right: { groups: [], size: 320 },
        bottom: { groups: [], size: 240 },
        left: { groups: [], size: 320 },
      },
      floating: [],
      minimized: [],
      poppedOut: ["chat", "assets"],
    },
    compact: { activeView: null, order: ["chat", "assets"] },
  };

  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => legacy,
    setPanelLayout: () => {}, getNamedLayouts: () => ({}), setNamedLayouts: () => {},
    bridge: fakeBridge(),
    logger: silentLogger,
  });

  expect(ctrl.layout.expanded.floating.map((f) => f.id)).toEqual(["chat", "assets"]);
  expect(ctrl.layout.expanded.popouts).toEqual([
    { key: "legacy-chat", panels: ["chat"], rect: null, dormant: true },
    { key: "legacy-assets", panels: ["assets"], rect: null, dormant: true },
  ]);
});

// The restore affordance is keyed on dormant-PRESENCE, not on conversion: a
// second reload's blob carries ONLY dormant entries (the first reload's
// rehydrate already converted and persisted them), so nothing converts — yet
// the arrangement is still restorable, so the notice (with its "Reopen
// windows" action) must still fire.
test("rehydratePoppedOut: a blob carrying only dormant entries converts nothing but still queues the restore notice, with its action", () => {
  const contributions = new ContributionRegistry();
  contributions.contribute({
    id: "chat",
    contract: PANEL_CONTRACT,
    component: {},
    panel: { icon: "c", labelKey: "chat.tab", defaultPlacement: { kind: "docked", zone: "right" } },
  });

  // Session 1's blob: chat popped out in a live window.
  let saved = defaultLayout([{ id: "chat", placement: { kind: "docked", zone: "right" } }]);
  saved = applyOp(saved, { op: "dock", id: "chat", zone: "right", group: "new" });
  saved = applyOp(saved, { op: "popOut", id: "chat", key: "w-chat", rect: { left: 500, top: 100, width: 900, height: 700 } });

  // Session 1's rehydrate converts + persists; its OUTPUT is session 2's blob.
  const first = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => saved,
    setPanelLayout: () => {}, getNamedLayouts: () => ({}), setNamedLayouts: () => {},
    bridge: fakeBridge(),
    logger: silentLogger,
  });
  const secondBlob = encodeLayout(first.layout);

  const notices: { key: string; action?: { labelKey: string } }[] = [];
  const setPanelLayout = vi.fn();
  const second = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => secondBlob,
    setPanelLayout,
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
    onNotice: (key, action) => notices.push({ key, ...(action ? { action } : {}) }),
  });

  // Nothing converted (the panel was already floating in the blob), and
  // nothing needed re-persisting.
  expect(second.layout.expanded.floating.map((f) => f.id)).toEqual(["chat"]);
  expect(second.layout.expanded.popouts).toEqual([
    { key: "w-chat", panels: ["chat"], rect: { left: 500, top: 100, width: 900, height: 700 }, dormant: true },
  ]);
  expect(setPanelLayout).not.toHaveBeenCalled();

  second.flushPendingNotice();
  expect(notices).toEqual([{ key: "panels.popoutRestoredFloating", action: { labelKey: "panels.reopenWindows" } }]);
});

// The restore gesture's arrangement record is the retained PRE-PRUNE persisted
// source: a window's panel that registers only after construction (the boot
// registration trickle) is pruned out of the live tree's dormant entry at
// decode/`syncRegistrations` time, but the restore must still know the full
// saved panel set.
test("restorablePopouts returns the full pre-prune arrangement across the boot registration trickle", () => {
  const contributions = new ContributionRegistry();
  contributions.contribute({
    id: "chat",
    contract: PANEL_CONTRACT,
    component: {},
    panel: { icon: "c", labelKey: "chat.tab", defaultPlacement: { kind: "docked", zone: "right" } },
  });

  // chat + assets shared ONE saved window — but only chat is registered at
  // construction time.
  let saved = defaultLayout([{ id: "chat", placement: { kind: "docked", zone: "right" } }]);
  saved = applyOp(saved, { op: "dock", id: "chat", zone: "right", group: "new" });
  saved = applyOp(saved, { op: "popOut", id: "chat", key: "w1", rect: { left: 40, top: 50, width: 600, height: 500 } });
  saved = {
    ...saved,
    expanded: {
      ...saved.expanded,
      popouts: [{ key: "w1", panels: ["chat", "assets"], rect: { left: 40, top: 50, width: 600, height: 500 } }],
    },
  };

  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => saved,
    setPanelLayout: () => {}, getNamedLayouts: () => ({}), setNamedLayouts: () => {},
    bridge: fakeBridge(),
    logger: silentLogger,
  });

  // The live tree's dormant record was pruned to the registered panel…
  expect(ctrl.layout.expanded.popouts).toEqual([
    { key: "w1", panels: ["chat"], rect: { left: 40, top: 50, width: 600, height: 500 }, dormant: true },
  ]);
  // …but the restore surface reads the full saved arrangement.
  expect(ctrl.restorablePopouts()).toEqual([
    { key: "w1", panels: ["chat", "assets"], rect: { left: 40, top: 50, width: 600, height: 500 } },
  ]);

  // The late registration floats the panel (persisted popped-out location →
  // floating) and the restore record stays complete.
  contributions.contribute({
    id: "assets",
    contract: PANEL_CONTRACT,
    component: {},
    panel: { icon: "a", labelKey: "assets.tab", defaultPlacement: { kind: "docked", zone: "right" } },
  });
  ctrl.syncRegistrations(regsForRole(contributions.contributionsFor(PANEL_CONTRACT), "gm"));
  expect(locate(ctrl.layout, "assets").where).toBe("floating");
  // The live tree's record heals back to the full saved set, so the next
  // persist no longer carries the trickle-shrunken record.
  expect(ctrl.layout.expanded.popouts).toEqual([
    { key: "w1", panels: ["chat", "assets"], rect: { left: 40, top: 50, width: 600, height: 500 }, dormant: true },
  ]);
  expect(ctrl.restorablePopouts()).toEqual([
    { key: "w1", panels: ["chat", "assets"], rect: { left: 40, top: 50, width: 600, height: 500 } },
  ]);
});

// The notice offers the restore gesture whenever an arrangement was SAVED —
// the boot registration trickle can prune the live tree's records to empty
// before the panel ever registers, so keying the notice on the live tree
// alone would lose the gesture exactly when a registration lags.
test("the restore notice keys on the saved arrangement even when the panel has not registered yet", () => {
  const contributions = new ContributionRegistry(); // nothing registered at construction
  let saved = defaultLayout([{ id: "chat", placement: { kind: "docked", zone: "right" } }]);
  saved = applyOp(saved, { op: "dock", id: "chat", zone: "right", group: "new" });
  saved = applyOp(saved, { op: "popOut", id: "chat", key: "w-chat", rect: { left: 500, top: 100, width: 900, height: 700 } });

  const notices: { key: string; action?: { labelKey: string } }[] = [];
  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => saved,
    setPanelLayout: () => {}, getNamedLayouts: () => ({}), setNamedLayouts: () => {},
    bridge: fakeBridge(),
    logger: silentLogger,
    onNotice: (key, action) => notices.push({ key, ...(action ? { action } : {}) }),
  });

  // "chat" is unknown at construction: pruned out of the live tree entirely…
  expect(locate(ctrl.layout, "chat").where).toBe("closed");
  expect(ctrl.layout.expanded.popouts).toEqual([]);
  // …and nothing is restorable while no panel of the window is registered.
  expect(ctrl.restorablePopouts()).toEqual([]);
  // The action notice is WITHHELD (not dropped) while the gesture could
  // restore nothing — the host re-flushes on every registration change.
  ctrl.flushPendingNotice();
  expect(notices).toEqual([]);

  // The panel's late registration (the boot trickle) makes the saved window
  // restorable, and the next flush delivers the notice.
  contributions.contribute({
    id: "chat",
    contract: PANEL_CONTRACT,
    component: {},
    panel: { icon: "c", labelKey: "chat.tab", defaultPlacement: { kind: "docked", zone: "right" } },
  });
  ctrl.syncRegistrations(regsForRole(contributions.contributionsFor(PANEL_CONTRACT), "gm"));
  ctrl.flushPendingNotice();
  expect(notices).toEqual([{ key: "panels.popoutRestoredFloating", action: { labelKey: "panels.reopenWindows" } }]);
});

// No persisted history (or a reset blob) means no arrangement to restore.
test("restorablePopouts is empty with no persisted source", () => {
  const ctrl = new PanelsController({
    contributions: registry(),
    role: "gm",
    getPanelLayout: () => null,
    setPanelLayout: () => {}, getNamedLayouts: () => ({}), setNamedLayouts: () => {},
    bridge: fakeBridge(),
    logger: silentLogger,
  });
  expect(ctrl.restorablePopouts()).toEqual([]);
});

// Anti-drift gate for a deliberately-forked constant pair. `layout/tree`'s
// SHEET_CASCADE_BASE/STEP and `PanelsController`'s own REHYDRATE_FLOAT_BASE/STEP
// are intentionally NOT a shared import (the pure layout tree stays decoupled
// from the controller), so nothing structural stops one from drifting; both
// comments promise only that they stay numerically identical. Every other
// cascade test — here, in `layout/tree`'s own test suite, and `engine/fake`'s —
// asserts only that
// a given side's own offsets differ FROM EACH OTHER, which stays green if
// either pair changes. This is the one test that fails on divergence: it drives
// both call sites to the same floating index and demands the identical rect.
// Index choice is load-bearing. n=0 pins BASE (offset is 0 whatever STEP is);
// n=1 pins STEP; n=7 exercises the wrap. Those three alone do NOT pin the
// MODULUS: 0,1,7 have identical residues under `% 6`, `% 3` and `% 2`, so a
// one-side edit to `% 3` passes every one of them while diverging at n=2..6.
// n=3 and n=5 disagree across those divisors (3 -> 3/0/1, 5 -> 5/2/1) and are
// what actually gate the `% 6`.
function rectViaPlacement(alreadyFloating: number): Rect {
  let l = defaultLayout([]);
  for (let i = 0; i < alreadyFloating; i++) {
    l = applyOp(l, { op: "open", id: `pre${i}`, placement: { kind: "floating" } });
  }
  l = applyOp(l, { op: "open", id: "probe", placement: { kind: "floating" } });
  return l.expanded.floating.find((f) => f.id === "probe")!.rect;
}

function rectViaRehydration(alreadyFloating: number): Rect {
  const ids = Array.from({ length: alreadyFloating }, (_, i) => `pre${i}`);
  const contributions = new ContributionRegistry();
  for (const id of [...ids, "probe"]) {
    contributions.contribute({
      id,
      contract: PANEL_CONTRACT,
      component: {},
      panel: { icon: id, labelKey: `${id}.tab` },
    });
  }
  let saved = defaultLayout([]);
  for (const id of ids) saved = applyOp(saved, { op: "open", id, placement: { kind: "floating" } });
  saved = applyOp(saved, { op: "open", id: "probe", placement: { kind: "docked", zone: "right" } });
  saved = applyOp(saved, { op: "popOut", id: "probe", key: "w-probe", rect: null });

  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => saved,
    setPanelLayout: () => {}, getNamedLayouts: () => ({}), setNamedLayouts: () => {},
    bridge: fakeBridge(),
    logger: silentLogger,
  });
  return ctrl.layout.expanded.floating.find((f) => f.id === "probe")!.rect;
}

test.each([0, 1, 3, 5, 7])(
  "cascade parity at index %i: a floating placement and a rehydrated popout land on the identical rect",
  (alreadyFloating) => {
    expect(rectViaRehydration(alreadyFloating)).toEqual(rectViaPlacement(alreadyFloating));
  },
);

test("the controller binds itself into the supplied bridge at construction", () => {
  const bridge = fakeBridge();
  const ctrl = new PanelsController({
    contributions: registry(),
    role: "gm",
    getPanelLayout: () => null,
    setPanelLayout: () => {}, getNamedLayouts: () => ({}), setNamedLayouts: () => {},
    bridge,
    logger: silentLogger,
  });

  expect(bridge.bind).toHaveBeenCalledTimes(1);
  expect(bridge.bind).toHaveBeenCalledWith(ctrl);
});

test("isOpen tracks every PanelLocation the layout can produce, driven through the controller's own operations", () => {
  const ctrl = new PanelsController({
    contributions: registry(),
    role: "gm",
    getPanelLayout: () => null,
    setPanelLayout: () => {}, getNamedLayouts: () => ({}), setNamedLayouts: () => {},
    bridge: fakeBridge(),
    logger: silentLogger,
  });

  // Docked: "a:panel"'s defaultPlacement, already in effect at construction.
  expect(locate(ctrl.layout, "a:panel").where).toBe("docked");
  expect(ctrl.isOpen("a:panel")).toBe(true);

  // Floating.
  const rect: Rect = { x: 10, y: 10, w: 300, h: 300 };
  ctrl.dispatch({ op: "float", id: "a:panel", rect });
  expect(locate(ctrl.layout, "a:panel").where).toBe("floating");
  expect(ctrl.isOpen("a:panel")).toBe(true);

  // Popped-out.
  ctrl.dispatch({ op: "popOut", id: "a:panel", key: "w-a", rect: null });
  expect(locate(ctrl.layout, "a:panel").where).toBe("popped-out");
  expect(ctrl.isOpen("a:panel")).toBe(true);

  // Minimized.
  ctrl.dispatch({ op: "minimize", id: "a:panel" });
  expect(locate(ctrl.layout, "a:panel").where).toBe("minimized");
  expect(ctrl.isOpen("a:panel")).toBe(false);

  // Closed.
  ctrl.close("a:panel");
  expect(locate(ctrl.layout, "a:panel").where).toBe("closed");
  expect(ctrl.isOpen("a:panel")).toBe(false);
});

/** Builds a controller over `registry()` with an injectable viewport.
 * @param viewport The viewport the controller arranges for.
 * @param blob The persisted layout blob to start from (`null` for a first launch).
 * @returns The controller and its persistence spy.
 */
function controllerAt(viewport: ViewportSize, blob: unknown = null) {
  const setPanelLayout = vi.fn();
  const ctrl = new PanelsController({
    contributions: registry(),
    role: "gm",
    getPanelLayout: () => blob,
    setPanelLayout,
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
    viewport: () => viewport,
  });
  return { ctrl, setPanelLayout };
}

test("a first launch sizes the side zone to the viewport", () => {
  const { ctrl } = controllerAt({ width: 1920, height: 1080 });
  expect(ctrl.layout.expanded.zones.right.size).toBe(576);
});

test("a first launch in portrait docks every default panel as a tab of the bottom zone", () => {
  const { ctrl } = controllerAt({ width: 768, height: 1024 });
  expect(ctrl.layout.expanded.zones.right.groups).toEqual([]);
  expect(ctrl.layout.expanded.zones.bottom.groups.map((g) => g.tabs)).toEqual([["a:panel", "b:panel"]]);
});

test("a launcher open in portrait lands as a tab of the bottom zone, not in a right group", () => {
  const { ctrl } = controllerAt({ width: 768, height: 1024 });
  ctrl.close("b:panel");
  ctrl.open("b:panel");
  const loc = locate(ctrl.layout, "b:panel");
  expect(loc.where === "docked" && loc.zone).toBe("bottom");
  expect(ctrl.layout.expanded.zones.right.groups).toEqual([]);
});

test("a launcher open in landscape joins the existing right group as the focused tab", () => {
  const { ctrl } = controllerAt({ width: 1366, height: 768 });
  ctrl.close("b:panel");
  ctrl.open("b:panel");
  expect(ctrl.layout.expanded.zones.right.groups).toEqual([{ tabs: ["b:panel"], active: "b:panel", size: 1 }]);
  ctrl.open("a:panel");
  expect(ctrl.layout.expanded.zones.bottom.groups).toEqual([{ tabs: ["a:panel"], active: "a:panel", size: 1 }]);
});

test("a saved layout is not touched by the viewport", () => {
  const saved = applyOp(defaultLayout([{ id: "a:panel" }, { id: "b:panel", placement: { kind: "docked", zone: "left" } }]), {
    op: "resizeZone",
    zone: "left",
    size: 555,
  });
  const { ctrl, setPanelLayout } = controllerAt({ width: 768, height: 1024 }, encodeLayout(saved));
  expect(ctrl.layout.expanded.zones.left.groups.map((g) => g.tabs)).toEqual([["b:panel"]]);
  expect(ctrl.layout.expanded.zones.left.size).toBe(555);
  expect(setPanelLayout).not.toHaveBeenCalled();
});

test("resetLayout replaces the user's arrangement with the default for the current shape and clears the stored layout", () => {
  const { ctrl, setPanelLayout } = controllerAt({ width: 1366, height: 768 });
  const rect: Rect = { x: 10, y: 10, w: 300, h: 300 };
  ctrl.dispatch({ op: "float", id: "a:panel", rect });
  ctrl.dispatch({ op: "minimize", id: "b:panel" });
  setPanelLayout.mockClear();

  ctrl.resetLayout();

  const expected = defaultLayout(
    [
      { id: "a:panel", placement: { kind: "docked", zone: "bottom" } },
      { id: "b:panel", placement: { kind: "docked", zone: "right" } },
    ],
    { width: 1366, height: 768 },
  );
  expect(ctrl.layout).toEqual(expected);
  expect(setPanelLayout).toHaveBeenCalledTimes(1);
  expect(setPanelLayout).toHaveBeenCalledWith(null);
});

test("stores no layout while the world's layout equals the default", () => {
  const { ctrl, setPanelLayout } = controllerAt({ width: 1366, height: 768 });
  const original = ctrl.layout.expanded.zones.right.size;
  ctrl.dispatch({ op: "resizeZone", zone: "right", size: original + 100 });
  expect(setPanelLayout).toHaveBeenLastCalledWith(encodeLayout(ctrl.layout));
  ctrl.dispatch({ op: "resizeZone", zone: "right", size: original });
  const defaults = defaultLayout(
    [
      { id: "a:panel", placement: { kind: "docked", zone: "bottom" } },
      { id: "b:panel", placement: { kind: "docked", zone: "right" } },
    ],
    { width: 1366, height: 768 },
  );
  expect(ctrl.layout).toEqual(defaults);
  expect(setPanelLayout).toHaveBeenLastCalledWith(null);
});

test("a world that loaded a stored layout equal to the default stores nothing on its next save", () => {
  const viewport = { width: 1366, height: 768 };
  const stored = encodeLayout(
    defaultLayout(
      [
        { id: "a:panel", placement: { kind: "docked", zone: "bottom" } },
        { id: "b:panel", placement: { kind: "docked", zone: "right" } },
      ],
      viewport,
    ),
  );
  const { ctrl, setPanelLayout } = controllerAt(viewport, stored);
  const original = ctrl.layout.expanded.zones.right.size;
  ctrl.dispatch({ op: "resizeZone", zone: "right", size: original + 100 });
  expect(setPanelLayout).toHaveBeenLastCalledWith(encodeLayout(ctrl.layout));
  ctrl.dispatch({ op: "resizeZone", zone: "right", size: original });
  expect(setPanelLayout).toHaveBeenLastCalledWith(null);
});

test("a stored non-default layout is never stored as nothing while panels register at boot", () => {
  const base = defaultLayout([{ id: "a:panel", placement: { kind: "docked", zone: "right" } }]);
  const stored = encodeLayout(applyOp(base, { op: "float", id: "a:panel", rect: { x: 40, y: 60, w: 400, h: 300 } }));
  const contributions = new ContributionRegistry(); // empty at construction
  const setPanelLayout = vi.fn();
  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => stored,
    setPanelLayout,
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
  });
  contributions.contribute({
    id: "a:panel",
    contract: PANEL_CONTRACT,
    component: {},
    panel: { icon: "a", labelKey: "a.tab", defaultPlacement: { kind: "docked", zone: "right" } },
  });
  ctrl.syncRegistrations(ctrl.visibleRegs);
  expect(locate(ctrl.layout, "a:panel")).toEqual({ where: "floating", index: 0 });
  expect(setPanelLayout).not.toHaveBeenCalledWith(null);
});

test("stores the layout once it differs from the default", () => {
  const { ctrl, setPanelLayout } = controllerAt({ width: 1366, height: 768 });
  setPanelLayout.mockClear();
  ctrl.dispatch({ op: "float", id: "a:panel", rect: { x: 10, y: 10, w: 300, h: 300 } });
  expect(setPanelLayout).toHaveBeenLastCalledWith(encodeLayout(ctrl.layout));
});

test("resetLayout builds the arrangement for the shape the viewport has now", () => {
  let viewport: ViewportSize = { width: 1366, height: 768 };
  const ctrl = new PanelsController({
    contributions: registry(),
    role: "gm",
    getPanelLayout: () => null,
    setPanelLayout: vi.fn(),
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
    viewport: () => viewport,
  });
  expect(ctrl.layout.expanded.zones.right.groups).toHaveLength(1);
  viewport = { width: 768, height: 1024 };
  ctrl.resetLayout();
  expect(ctrl.layout.expanded.zones.right.groups).toEqual([]);
  expect(ctrl.layout.expanded.zones.bottom.groups.map((g) => g.tabs)).toEqual([["a:panel", "b:panel"]]);
});

test("resetLayout drops the saved arrangement a late registration would otherwise restore", () => {
  const saved = defaultLayout([{ id: "a:panel" }, { id: "b:panel", placement: { kind: "docked", zone: "left" } }]);
  const contributions = new ContributionRegistry();
  contributions.contribute({
    id: "a:panel",
    contract: PANEL_CONTRACT,
    component: {},
    panel: { icon: "a", labelKey: "a.tab", defaultPlacement: { kind: "minimized" } },
  });
  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => encodeLayout(saved),
    setPanelLayout: vi.fn(),
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
    viewport: () => ({ width: 1366, height: 768 }),
  });
  ctrl.resetLayout();
  contributions.contribute({
    id: "b:panel",
    contract: PANEL_CONTRACT,
    component: {},
    panel: { icon: "b", labelKey: "b.tab", defaultPlacement: { kind: "docked", zone: "right" } },
  });
  ctrl.syncRegistrations(ctrl.visibleRegs);
  const loc = locate(ctrl.layout, "b:panel");
  expect(loc.where === "docked" && loc.zone).toBe("right");
});

/** Builds a controller over a registry whose second panel declares no placement.
 * @param viewport The viewport the controller arranges for.
 * @returns The controller.
 */
function controllerWithUndeclared(viewport: ViewportSize) {
  const r = registry();
  r.contribute({
    id: "u:panel",
    contract: PANEL_CONTRACT,
    component: {},
    panel: { icon: "u", labelKey: "u.tab" },
  });
  return new PanelsController({
    contributions: r,
    role: "gm",
    getPanelLayout: () => null,
    setPanelLayout: vi.fn(),
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
    viewport: () => viewport,
  });
}

test("a launcher open of a panel with no declared placement joins the bottom group in portrait", () => {
  const ctrl = controllerWithUndeclared({ width: 768, height: 1024 });
  ctrl.open("u:panel");
  const loc = locate(ctrl.layout, "u:panel");
  expect(loc.where === "docked" && loc.zone).toBe("bottom");
  expect(ctrl.layout.expanded.zones.right.groups).toEqual([]);
  expect(ctrl.layout.expanded.zones.bottom.groups).toHaveLength(1);
});

test("a launcher open of a panel with no declared placement joins the right group in landscape", () => {
  const ctrl = controllerWithUndeclared({ width: 1366, height: 768 });
  ctrl.open("u:panel");
  const loc = locate(ctrl.layout, "u:panel");
  expect(loc.where === "docked" && loc.zone).toBe("right");
  expect(ctrl.layout.expanded.zones.right.groups).toHaveLength(1);
});

test("restoring a minimized panel in portrait docks it in the bottom group, not a new right column", () => {
  const ctrl = controllerWithUndeclared({ width: 768, height: 1024 });
  ctrl.dispatch({ op: "minimize", id: "b:panel" });
  ctrl.restore("b:panel");
  const loc = locate(ctrl.layout, "b:panel");
  expect(loc.where === "docked" && loc.zone).toBe("bottom");
  expect(ctrl.layout.expanded.zones.right.groups).toEqual([]);
  expect(ctrl.layout.expanded.zones.bottom.groups).toHaveLength(1);
});

test("a pop-in in portrait docks the panel in the bottom group", () => {
  const ctrl = controllerWithUndeclared({ width: 768, height: 1024 });
  ctrl.dispatch({ op: "popOut", id: "b:panel", key: "w-b", rect: null });
  ctrl.dispatch({ op: "popIn", id: "b:panel" });
  const loc = locate(ctrl.layout, "b:panel");
  expect(loc.where === "docked" && loc.zone).toBe("bottom");
  expect(ctrl.layout.expanded.zones.right.groups).toEqual([]);
});

/** Registers the two test panels on a registry that starts empty.
 * @param r The registry to fill.
 * @example
 * ```
 * // private test helper; not part of the public API
 * registerBoth(new ContributionRegistry());
 * ```
 */
function registerBoth(r: ContributionRegistry): void {
  for (const id of ["a:panel", "b:panel"]) {
    r.contribute({ id, contract: PANEL_CONTRACT, component: {}, panel: { icon: id, labelKey: `${id}.tab`, defaultPlacement: { kind: "minimized" } } });
  }
}

test("a saved layout with every panel closed stays closed when panels register after construction", () => {
  const saved = { ...defaultLayout([{ id: "a:panel" }, { id: "b:panel" }]), compact: { activeView: null, order: ["a:panel", "b:panel"] } };
  const contributions = new ContributionRegistry();
  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => encodeLayout(saved),
    setPanelLayout: vi.fn(),
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
  });
  registerBoth(contributions);
  ctrl.syncRegistrations(ctrl.visibleRegs);
  expect(ctrl.layout.compact.order).toEqual(["a:panel", "b:panel"]);
  expect(ctrl.layout.compact.activeView).toBeNull();
});

test("a never-saved layout gets a compact view when its first panels register", () => {
  const contributions = new ContributionRegistry();
  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => null,
    setPanelLayout: vi.fn(),
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
  });
  registerBoth(contributions);
  ctrl.syncRegistrations(ctrl.visibleRegs);
  expect(ctrl.layout.compact.activeView).toBe("a:panel");
});

test("onResized hears a resizeFloating op's new size, and not after it unsubscribes", () => {
  const ctrl = new PanelsController({
    contributions: registry(),
    role: "gm",
    getPanelLayout: () => null,
    setPanelLayout: vi.fn(),
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
  });
  ctrl.dispatch({ op: "float", id: "a:panel", rect: { x: 10, y: 10, w: 300, h: 200 } });
  const heard: Array<[string, { w: number; h: number }]> = [];
  const off = ctrl.onResized((id, size) => heard.push([id, size]));
  ctrl.dispatch({ op: "resizeFloating", id: "a:panel", rect: { x: 10, y: 10, w: 500, h: 400 } });
  off();
  ctrl.dispatch({ op: "resizeFloating", id: "a:panel", rect: { x: 10, y: 10, w: 520, h: 420 } });
  expect(heard).toEqual([["a:panel", { w: 500, h: 400 }]]);
});

test("onResized ignores a resizeFloating op marked moveOnly, which keeps the window's shown size", () => {
  const ctrl = new PanelsController({
    contributions: registry(),
    role: "gm",
    getPanelLayout: () => null,
    setPanelLayout: vi.fn(),
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
  });
  ctrl.dispatch({ op: "float", id: "a:panel", rect: { x: 10, y: 10, w: 300, h: 200 } });
  const heard: string[] = [];
  ctrl.onResized((id) => heard.push(id));
  ctrl.dispatch({ op: "resizeFloating", id: "a:panel", rect: { x: 40, y: 50, w: 280, h: 180 }, moveOnly: true });
  expect(heard).toEqual([]);
  expect(ctrl.layout.expanded.floating[0]?.rect).toEqual({ x: 40, y: 50, w: 280, h: 180 });
});

test("open hands the floating area to the reducer so a floating size is clamped to it", () => {
  const contributions = new ContributionRegistry();
  contributions.contribute({
    id: "sheet:x",
    contract: PANEL_CONTRACT,
    component: {},
    panel: { icon: "x", labelKey: "x.tab", defaultPlacement: { kind: "floating", size: { w: 760, h: 820 } } },
  });
  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => null,
    setPanelLayout: vi.fn(),
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
    floatingArea: () => ({ width: 1280, height: 800 }),
  });
  ctrl.close("sheet:x");
  ctrl.open("sheet:x");
  const rect = ctrl.layout.expanded.floating.find((f) => f.id === "sheet:x")?.rect;
  expect(rect?.w).toBe(760);
  expect(rect?.h).toBe(768);
});

/** Builds a controller whose named layouts live in the returned mutable holder.
 * @param contributions The registry whose panels the controller manages.
 * @param holder The shared named-layout store, so two controllers can see one account's layouts.
 * @returns The controller and the persisted-layout spy.
 * @example
 * ```
 * // private test helper; not part of the public API
 * declare const contributions: ContributionRegistry;
 * namedController(contributions, { store: {} });
 * ```
 */
function namedController(
  contributions: ContributionRegistry,
  holder: { store: Record<string, unknown> },
): { ctrl: PanelsController; setPanelLayout: ReturnType<typeof vi.fn> } {
  const setPanelLayout = vi.fn();
  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => null,
    setPanelLayout,
    getNamedLayouts: () => holder.store,
    setNamedLayouts: (store) => {
      holder.store = store;
    },
    bridge: fakeBridge(),
    logger: silentLogger,
  });
  return { ctrl, setPanelLayout };
}

test("loading a saved layout restores it after the layout changed", () => {
  const holder = { store: {} };
  const { ctrl } = namedController(registry(), holder);
  ctrl.layouts.save("Mock layout");
  const saved = ctrl.layout;
  ctrl.dispatch({ op: "float", id: "a:panel", rect: { x: 10, y: 10, w: 300, h: 200 } });
  expect(ctrl.layout).not.toEqual(saved);

  ctrl.layouts.load("Mock layout");

  expect(ctrl.layout).toEqual(saved);
});

test("loading a saved layout persists it as the world's last layout", () => {
  const { ctrl, setPanelLayout } = namedController(registry(), { store: {} });
  ctrl.dispatch({ op: "float", id: "a:panel", rect: { x: 10, y: 10, w: 300, h: 300 } });
  ctrl.layouts.save("Mock layout");
  ctrl.dispatch({ op: "minimize", id: "a:panel" });
  setPanelLayout.mockClear();

  ctrl.layouts.load("Mock layout");

  expect(setPanelLayout).toHaveBeenCalledTimes(1);
  expect(setPanelLayout).toHaveBeenCalledWith(encodeLayout(ctrl.layout));
});

test("a loaded layout drops panels that are no longer registered", () => {
  const holder = { store: {} };
  namedController(registry(), holder).ctrl.layouts.save("Mock layout");
  const onlyA = new ContributionRegistry();
  onlyA.contribute({
    id: "a:panel",
    contract: PANEL_CONTRACT,
    component: {},
    panel: { icon: "a", labelKey: "a.tab", defaultPlacement: { kind: "docked", zone: "bottom" } },
  });
  const { ctrl } = namedController(onlyA, holder);
  ctrl.dispatch({ op: "minimize", id: "a:panel" });

  ctrl.layouts.load("Mock layout");

  expect(locate(ctrl.layout, "b:panel").where).toBe("closed");
  expect(locate(ctrl.layout, "a:panel").where).toBe("docked");
});

test("loading an unknown name changes nothing", () => {
  const { ctrl } = namedController(registry(), { store: {} });
  const before = ctrl.layout;
  ctrl.layouts.load("Missing");
  expect(ctrl.layout).toBe(before);
});

test("list, save and remove keep the named layouts sorted and notify subscribers", () => {
  const { ctrl } = namedController(registry(), { store: {} });
  let heard = 0;
  const off = ctrl.layouts.subscribe(() => heard++);
  ctrl.layouts.save("beta");
  ctrl.layouts.save("Alpha");
  expect(ctrl.layouts.list()).toEqual(["Alpha", "beta"]);
  ctrl.layouts.remove("Alpha");
  expect(ctrl.layouts.list()).toEqual(["beta"]);
  expect(heard).toBe(3);
  off();
  ctrl.layouts.remove("beta");
  expect(heard).toBe(3);
});

test("saving past the limit leaves the list unchanged", () => {
  const { ctrl } = namedController(registry(), { store: {} });
  for (let i = 0; i < MAX_NAMED_LAYOUTS; i++) ctrl.layouts.save(`Mock ${i}`);
  ctrl.layouts.save("One more");
  expect(ctrl.layouts.list()).toHaveLength(MAX_NAMED_LAYOUTS);
  expect(ctrl.layouts.list()).not.toContain("One more");
});

/** Builds a controller over one always-docked panel and one `startClosed` panel with the given value.
 * @param startClosed - The inspector panel's `startClosed` declaration.
 * @param role - The session role.
 * @returns The controller.
 * @example
 * roleController(["player"], "player");
 */
function roleController(startClosed: boolean | readonly ("gm" | "player" | "spectator")[], role: "gm" | "player" | "spectator"): PanelsController {
  const contributions = new ContributionRegistry();
  contributions.contribute({
    id: "a:panel",
    contract: PANEL_CONTRACT,
    component: {},
    panel: { icon: "a", labelKey: "a.tab", defaultPlacement: { kind: "docked", zone: "right" } },
  });
  contributions.contribute({
    id: "options:panel",
    contract: PANEL_CONTRACT,
    component: {},
    panel: { icon: "o", labelKey: "o.tab", defaultPlacement: { kind: "docked", zone: "right", group: "options", order: -10, startClosed } },
  });
  return new PanelsController({
    contributions,
    role,
    getPanelLayout: () => null,
    setPanelLayout: vi.fn(),
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
  });
}

test("a role-list startClosed leaves the panel open for a role not listed and closed, but listed, for a listed role", () => {
  const gm = roleController(["player", "spectator"], "gm");
  expect(locate(gm.layout, "options:panel").where).toBe("docked");
  for (const role of ["player", "spectator"] as const) {
    const ctrl = roleController(["player", "spectator"], role);
    expect(ctrl.visibleRegs.map((c) => c.id)).toContain("options:panel");
    expect(locate(ctrl.layout, "options:panel").where).toBe("closed");
    ctrl.open("options:panel");
    expect(locate(ctrl.layout, "options:panel").where).toBe("docked");
  }
});

test("startClosed true closes the panel for every role, and false opens it", () => {
  for (const role of ["gm", "player"] as const) {
    expect(locate(roleController(true, role).layout, "options:panel").where).toBe("closed");
    expect(locate(roleController(false, role).layout, "options:panel").where).toBe("docked");
  }
});

test("a startClosed panel is listed but not in the default layout, and open docks it into its own group", () => {
  const contributions = new ContributionRegistry();
  contributions.contribute({
    id: "a:panel",
    contract: PANEL_CONTRACT,
    component: {},
    panel: { icon: "a", labelKey: "a.tab", defaultPlacement: { kind: "docked", zone: "right" } },
  });
  contributions.contribute({
    id: "inspector:panel",
    contract: PANEL_CONTRACT,
    component: {},
    panel: {
      icon: "i",
      labelKey: "i.tab",
      defaultPlacement: { kind: "docked", zone: "right", group: "inspector", order: 100, startClosed: true },
    },
  });
  const ctrl = new PanelsController({
    contributions,
    role: "gm",
    getPanelLayout: () => null,
    setPanelLayout: vi.fn(),
    getNamedLayouts: () => ({}),
    setNamedLayouts: vi.fn(),
    bridge: fakeBridge(),
    logger: silentLogger,
  });
  expect(ctrl.visibleRegs.map((c) => c.id)).toContain("inspector:panel");
  expect(locate(ctrl.layout, "inspector:panel").where).toBe("closed");

  ctrl.open("inspector:panel");
  expect(locate(ctrl.layout, "inspector:panel").where).toBe("docked");
  expect(ctrl.layout.expanded.zones.right.groups.map((g) => g.tabs)).toEqual([["a:panel"], ["inspector:panel"]]);
});

test("place floats, docks and minimizes a panel, and position says where it is", () => {
  const ctrl = sharedGroupController();

  ctrl.place("a:panel", { state: "floating", rect: { x: 40, w: 320 } });
  expect(ctrl.position("a:panel")).toMatchObject({ state: "floating", rect: { x: 40, w: 320 } });
  ctrl.place("a:panel", { state: "floating", rect: { y: 60 } });
  expect(ctrl.position("a:panel")).toMatchObject({ state: "floating", rect: { x: 40, y: 60, w: 320 } });
  ctrl.place("a:panel", { state: "docked", zone: "left", size: 260 });
  expect(ctrl.position("a:panel")).toEqual({ state: "docked", zone: "left", size: 260, tabs: ["a:panel"], share: 1, collapsed: false });
  ctrl.place("a:panel", { state: "minimized" });
  expect(ctrl.position("a:panel")).toEqual({ state: "minimized" });
});

test("place puts a tab beside a panel, shares a stacked zone and folds the bottom zone", () => {
  const ctrl = sharedGroupController();
  ctrl.place("a:panel", { state: "docked", zone: "bottom", share: 0.5 });
  // Alone in the zone, so there is nothing to share it with.
  expect(ctrl.position("a:panel")).toMatchObject({ tabs: ["a:panel"], share: 1 });
  ctrl.place("b:panel", { state: "docked", zone: "bottom", share: 0.75 });
  expect(ctrl.position("b:panel")).toMatchObject({ zone: "bottom", share: 0.75 });
  expect(ctrl.position("a:panel")).toMatchObject({ share: 0.25 });
  ctrl.place("b:panel", { state: "tab", beside: "a:panel" });
  expect(ctrl.position("a:panel")).toMatchObject({ tabs: ["a:panel", "b:panel"], share: 1 });
  ctrl.place("a:panel", { state: "docked", zone: "bottom", collapsed: true });
  expect(ctrl.position("b:panel")).toMatchObject({ collapsed: true });
});
