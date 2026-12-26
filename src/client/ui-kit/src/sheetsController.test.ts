// @vitest-environment node
// Exercises plain state and pure functions: no component render and no DOM API use, so
// the package-default jsdom environment would be constructed per file and never touched.
import { describe, it, expect } from "vitest";
import { DocumentStore, ContributionRegistry, PANEL_CONTRACT, silentLogger, envelope, sheetContract, type PanelSize } from "@shadowcat/core";
import { SheetsController } from "./sheetsController.svelte";
import SheetHost from "./SheetHost.svelte";
import type { PanelsApi, PanelCloseEvents } from "./panelsBridge.svelte";

/** A panel host double; `emitClosed` simulates the frame closing a panel (tab menu, close button, Escape). */
function fakePanels(): PanelsApi & PanelCloseEvents & { opened: string[]; closed: string[]; focused: string[]; emitClosed: (id: string) => void; emitResized: (id: string, size: PanelSize) => void } {
  const opened: string[] = [], closed: string[] = [], focused: string[] = [];
  const listeners = new Set<(id: string) => void>();
  const resized = new Set<(id: string, size: PanelSize) => void>();
  return { opened, closed, focused, onResized: (cb) => { resized.add(cb); return () => resized.delete(cb); }, emitResized: (id, size) => { for (const cb of resized) cb(id, size); }, onClosed: (cb) => { listeners.add(cb); return () => listeners.delete(cb); }, emitClosed: (id) => { for (const cb of listeners) cb(id); }, open: (id) => opened.push(id), close: (id) => closed.push(id), focus: (id) => focused.push(id), toggle: () => {}, isOpen: () => false, place: () => {}, position: () => ({ state: "closed" as const }), resetLayout: () => {}, layouts: { list: () => [], save: () => {}, load: () => {}, remove: () => {}, subscribe: () => () => {} }, revealAnchor: () => false };
}

function seed() {
  const contributions = new ContributionRegistry();
  contributions.contribute({ id: "actor-sheet", contract: sheetContract("actor"), component: "ACTOR", sheet: { priority: 0, defaultSize: { pc: { w: 760, h: 820 } } } }, { module: "sheet-actor" });
  contributions.contribute({ id: "note-sheet", contract: sheetContract("note"), component: "NOTE", sheet: { priority: 0, defaultSize: { pc: { w: 600, h: 700 } } } }, { module: "sheet-note" });
  const documents = new DocumentStore();
  documents.applyCommand({ seq: 1, world_id: "w1", author: "u", ts: 0, ops: [{ op: "create", doc: envelope("w1", "actor", null, { name: "A" }, "a1") }] });
  const panels = fakePanels();
  documents.applyCommand({ seq: 9, world_id: "w1", author: "u", ts: 0, ops: [{ op: "create", doc: envelope("w1", "actor", null, { name: "B" }, "a3") }, { op: "create", doc: envelope("w1", "note", null, { name: "N" }, "n1") }] });
  const sizes: Record<string, PanelSize> = {};
  const ctrl = new SheetsController({ contributions, documents, panels, logger: silentLogger, getSheetSizes: () => sizes, setSheetSize: (key, size) => { sizes[key] = size; } });
  return { contributions, documents, panels, ctrl, sizes };
}

describe("SheetsController.openDocument", () => {
  it("registers a sheet:<docId> panel contribution and opens it floating", () => {
    const { contributions, panels, ctrl } = seed();
    ctrl.openDocument({ docId: "a1" });
    const reg = contributions.contributionsFor(PANEL_CONTRACT).find((c) => c.id === "sheet:a1");
    expect(reg?.component).toBe(SheetHost);
    expect((reg?.props as { inner: unknown }).inner).toBe("ACTOR");
    expect(reg?.panel?.defaultPlacement).toEqual({ kind: "floating", size: { w: 760, h: 820 } });
    expect(reg?.panel?.icon).toBe("fileText");
    expect((reg?.props as { systemPrefix: string }).systemPrefix).toBe("/system");
    expect(panels.opened).toEqual(["sheet:a1"]);
  });

  it("focuses (does not re-register) an already-open document", () => {
    const { contributions, panels, ctrl } = seed();
    ctrl.openDocument({ docId: "a1" });
    ctrl.openDocument({ docId: "a1" });
    expect(contributions.contributionsFor(PANEL_CONTRACT).filter((c) => c.id === "sheet:a1")).toHaveLength(1);
    expect(panels.focused).toEqual(["sheet:a1"]);
  });

  it("logs and no-ops a dangling ref", () => {
    const { contributions, panels, ctrl } = seed();
    ctrl.openDocument({ docId: "gone" });
    expect(contributions.contributionsFor(PANEL_CONTRACT).some((c) => c.id.startsWith("sheet:"))).toBe(false);
    expect(panels.opened).toEqual([]);
  });

  it("closeDocument disposes the contribution and closes the panel", () => {
    const { contributions, panels, ctrl } = seed();
    ctrl.openDocument({ docId: "a1" });
    ctrl.closeDocument("sheet:a1");
    expect(contributions.contributionsFor(PANEL_CONTRACT).some((c) => c.id === "sheet:a1")).toBe(false);
    expect(panels.closed).toEqual(["sheet:a1"]);
  });
});

describe("SheetsController sheet sizes", () => {
  it("opens an actor at the provider's pc default when nothing is remembered", () => {
    const { contributions, ctrl } = seed();
    ctrl.openDocument({ docId: "a1" });
    expect(contributions.contributionsFor(PANEL_CONTRACT).find((c) => c.id === "sheet:a1")?.panel?.defaultPlacement).toEqual({ kind: "floating", size: { w: 760, h: 820 } });
  });

  it("reopens at the size a sheet was resized to, per sheet kind", () => {
    const { contributions, panels, ctrl, sizes } = seed();
    ctrl.openDocument({ docId: "a1" });
    panels.emitResized("sheet:a1", { w: 500, h: 600 });
    expect(sizes["actor-sheet|pc"]).toEqual({ w: 500, h: 600 });
    ctrl.openDocument({ docId: "a3" });
    ctrl.openDocument({ docId: "n1" });
    const placement = (id: string) => contributions.contributionsFor(PANEL_CONTRACT).find((c) => c.id === id)?.panel?.defaultPlacement;
    expect(placement("sheet:a3")).toEqual({ kind: "floating", size: { w: 500, h: 600 } });
    expect(placement("sheet:n1")).toEqual({ kind: "floating", size: { w: 600, h: 700 } });
  });

  it("ignores the resize of a panel that is not a sheet", () => {
    const { panels, ctrl, sizes } = seed();
    ctrl.openDocument({ docId: "a1" });
    panels.emitResized("chat", { w: 1, h: 1 });
    expect(sizes).toEqual({});
  });
});

describe("SheetsController frame closes", () => {
  it("a frame close of a sheet panel disposes its contribution so no launcher entry is left", () => {
    const { contributions, panels, ctrl } = seed();
    ctrl.openDocument({ docId: "a1" });
    panels.emitClosed("sheet:a1");
    expect(contributions.contributionsFor(PANEL_CONTRACT).some((c) => c.id === "sheet:a1")).toBe(false);
  });

  it("a frame close of a panel that is not a sheet is ignored", () => {
    const { contributions, panels, ctrl } = seed();
    ctrl.openDocument({ docId: "a1" });
    panels.emitClosed("chat");
    expect(contributions.contributionsFor(PANEL_CONTRACT).some((c) => c.id === "sheet:a1")).toBe(true);
  });

  it("closeDocument reached through a frame close does not loop", () => {
    const { panels, ctrl } = seed();
    ctrl.openDocument({ docId: "a1" });
    panels.emitClosed("sheet:a1");
    expect(panels.closed).toEqual(["sheet:a1"]);
  });
});

describe("SheetsController.restoreFromPersisted", () => {
  it("re-registers a resolvable sheet id found anywhere in the persisted blob, WITHOUT re-opening (panels restore its spot)", () => {
    const { contributions, panels, ctrl } = seed();
    ctrl.restoreFromPersisted({ expanded: { floating: [{ id: "sheet:a1", rect: {}, z: 0 }] } });
    expect(contributions.contributionsFor(PANEL_CONTRACT).some((c) => c.id === "sheet:a1")).toBe(true);
    expect(panels.opened).toEqual([]); // restoration is via late-registration, not open()
  });

  it("skips an unresolvable sheet id and is idempotent", () => {
    const { contributions, ctrl } = seed();
    const blob = { expanded: { minimized: ["sheet:gone", "sheet:a1"] } };
    ctrl.restoreFromPersisted(blob);
    ctrl.restoreFromPersisted(blob);
    const regs = contributions.contributionsFor(PANEL_CONTRACT).filter((c) => c.id.startsWith("sheet:"));
    expect(regs.map((r) => r.id)).toEqual(["sheet:a1"]);
  });

  it("re-registers an instanced token's self-describing embedded panel id (sheet:<tokenId>/embedded/actor/0)", () => {
    const { contributions, documents, panels, ctrl } = seed();
    const embedded = envelope("w1", "actor", null, { name: "Copy" }, "e1");
    const token = envelope("w1", "token", "sc1", { x: 0, y: 0 }, "t2");
    token.embedded = { actor: [embedded] };
    documents.applyCommand({ seq: 2, world_id: "w1", author: "u", ts: 0, ops: [{ op: "create", doc: token }] });
    ctrl.restoreFromPersisted({ expanded: { floating: [{ id: "sheet:t2/embedded/actor/0", rect: {}, z: 0 }] } });
    const reg = contributions.contributionsFor(PANEL_CONTRACT).find((c) => c.id === "sheet:t2/embedded/actor/0");
    expect(reg?.component).toBe(SheetHost);
    expect((reg?.props as { inner: unknown }).inner).toBe("ACTOR");
    expect(panels.opened).toEqual([]);
  });
});

describe("SheetsController panel title", () => {
  it("shows the document name and follows a rename", () => {
    const { contributions, documents, ctrl } = seed();
    documents.applyCommand({ seq: 2, world_id: "w1", author: "u", ts: 0, ops: [{ op: "create", doc: envelope("w1", "actor", null, {}, "a2", undefined, "Mock Actor") }] });
    ctrl.openDocument({ docId: "a2" });
    const title = contributions.contributionsFor(PANEL_CONTRACT).find((c) => c.id === "sheet:a2")?.panel?.title;
    expect(title?.get()).toBe("Mock Actor");
    let calls = 0;
    title?.subscribe(() => calls++);
    documents.applyCommand({ seq: 3, world_id: "w1", author: "u", ts: 0, ops: [{ op: "update", doc_id: "a2", changes: [{ path: "/name", old: "Mock Actor", new: "Mock Renamed" }] }] });
    expect(calls).toBeGreaterThan(0);
    expect(title?.get()).toBe("Mock Renamed");
  });

  it("titles an embedded item with its own name, not the parent actor's", () => {
    const { contributions, documents, ctrl } = seed();
    const parent = envelope("w1", "actor", null, {}, "a4", undefined, "Mock Parent");
    parent.embedded = { item: [envelope("w1", "item", null, {}, "i1", undefined, "Mock Sword")] };
    documents.applyCommand({ seq: 2, world_id: "w1", author: "u", ts: 0, ops: [{ op: "create", doc: parent }] });
    contributions.contribute({ id: "item-sheet", contract: sheetContract("item"), component: "ITEM", sheet: { priority: 0 } }, { module: "sheet-item" });
    ctrl.openDocument({ docId: "a4", embeddedPath: "/embedded/item/0" });
    const title = contributions.contributionsFor(PANEL_CONTRACT).find((c) => c.id === "sheet:a4/embedded/item/0")?.panel?.title;
    expect(title?.get()).toBe("Mock Sword");
  });

  it("titles an instanced token's sheet with its embedded actor's name, not the token's", () => {
    const { contributions, documents, ctrl } = seed();
    const embedded = envelope("w1", "actor", null, {}, "e2", undefined, "Mock Copy");
    const token = envelope("w1", "token", "sc1", { x: 0, y: 0 }, "t3", undefined, "Mock Token");
    token.embedded = { actor: [embedded] };
    documents.applyCommand({ seq: 2, world_id: "w1", author: "u", ts: 0, ops: [{ op: "create", doc: token }] });
    ctrl.openDocument({ tokenId: "t3" });
    const title = contributions.contributionsFor(PANEL_CONTRACT).find((c) => c.id === "sheet:t3/embedded/actor/0")?.panel?.title;
    expect(title?.get()).toBe("Mock Copy");
  });

  it("returns null for an unnamed document so the host falls back to the label", () => {
    const { contributions, ctrl } = seed();
    ctrl.openDocument({ docId: "a1" });
    expect(contributions.contributionsFor(PANEL_CONTRACT).find((c) => c.id === "sheet:a1")?.panel?.title?.get()).toBeNull();
  });
});
