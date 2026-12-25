import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/svelte";
import SceneBrowserPanel from "./SceneBrowserPanel.svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { DocumentStore, type WireDocument, buildSceneDoc, DEFAULT_WORLD_SETTINGS, listAssets } from "@shadowcat/core";
import { SceneInteractionBridge, SceneSelection, SettingsNav, DialogHost } from "@shadowcat/ui-kit";
import { buildWorldSettingsDoc } from "@shadowcat/core/test";

// Suppress listAssets fetch: the panel calls listAssets in an $effect which hits /api/... in jsdom.
vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return {
    ...actual,
    listAssets: vi.fn().mockResolvedValue([]),
  };
});

/**
 * Opens the context menu of the nth scene row through its menu button and clicks one item.
 * @param utils The render result.
 * @param row Zero-based row index.
 * @param itemId The menu item id, as in the `context-menu-item-<id>` test id.
 */
async function chooseFromMenu(
  utils: {
    getAllByRole: (role: string, opts: { name: string }) => HTMLElement[];
    getByTestId: (id: string) => HTMLElement;
  },
  row: number,
  itemId: string,
): Promise<void> {
  await fireEvent.click(utils.getAllByRole("button", { name: "sceneBrowser.actions" })[row]);
  await fireEvent.click(utils.getByTestId("context-menu-item-" + itemId));
}

function seed(): DocumentStore {
  const s = new DocumentStore();
  s.applyCommand({ seq: 1, world_id: "w1", author: "u", ts: 0, ops: [
    { op: "create", doc: buildSceneDoc("w1", {}, "sA") },
    { op: "create", doc: buildSceneDoc("w1", { background: "existing-asset-id" }, "sB") },
    { op: "create", doc: buildWorldSettingsDoc("w1", { ...structuredClone(DEFAULT_WORLD_SETTINGS), activeScene: "sA" }) },
  ] });
  return s;
}

describe("SceneBrowserPanel", () => {
  it("lists scenes in creation order, not store (id) order", async () => {
    const s = new DocumentStore();
    // Store order and id order both put "a-newer" first; creation order puts "z-older" first.
    s.applyCommand({ seq: 1, world_id: "w1", author: "u", ts: 0, ops: [
      { op: "create", doc: { ...buildSceneDoc("w1", {}, "a-newer"), created_at: 200 } },
      { op: "create", doc: { ...buildSceneDoc("w1", {}, "z-older"), created_at: 100 } },
    ] });
    const roams: (string | null)[] = [];
    const context = setAppContextForTest({ documents: s, store: s, role: "gm", viewedSceneId: "elsewhere", setGmViewedScene: (id) => roams.push(id) });
    const { container } = render(SceneBrowserPanel, { context });
    const rows = container.querySelectorAll(".row");
    await fireEvent.click(rows[0]);
    await fireEvent.click(rows[1]);
    expect(roams).toEqual(["z-older", "a-newer"]);
  });

  it("names a scene by its own name, else by its list position", () => {
    const s = new DocumentStore();
    s.applyCommand({ seq: 1, world_id: "w1", author: "u", ts: 0, ops: [
      { op: "create", doc: { ...buildSceneDoc("w1", {}, "sA"), name: "The Sunken Temple", created_at: 1 } },
      { op: "create", doc: { ...buildSceneDoc("w1", {}, "sB"), created_at: 2 } },
    ] });
    const context = setAppContextForTest({ documents: s, store: s, role: "gm" });
    const { container } = render(SceneBrowserPanel, { context });
    const labels = [...container.querySelectorAll(".row .label")].map((el) => el.textContent?.trim());
    expect(labels).toEqual(["The Sunken Temple", "sceneBrowser.sceneLabel"]);
  });

  it("draws a scene with no background as an svg placeholder icon, not a glyph", () => {
    const store = seed();
    const context = setAppContextForTest({ documents: store, store, role: "gm" });
    const { container } = render(SceneBrowserPanel, { context });
    const placeholder = container.querySelector(".placeholder") as HTMLElement;
    expect(placeholder.querySelector("svg")).not.toBeNull();
    expect(placeholder.textContent?.trim()).toBe("");
  });

  it("lists every scene as a compact row with one menu button and no action buttons", () => {
    const store = seed();
    const context = setAppContextForTest({ documents: store, store, role: "gm" });
    const { container, getAllByRole, queryAllByRole } = render(SceneBrowserPanel, { context });
    expect(container.querySelectorAll(".row")).toHaveLength(2);
    expect(getAllByRole("button", { name: "sceneBrowser.actions" })).toHaveLength(2);
    expect(queryAllByRole("button", { name: /^sceneBrowser\.(activate|view|configure)$/ })).toHaveLength(0);
  });

  it("the menu lists Activate, View, Configure, Background and Levels", async () => {
    const store = seed();
    const context = setAppContextForTest({ documents: store, store, role: "gm" });
    const utils = render(SceneBrowserPanel, { context });
    await fireEvent.click(utils.getAllByRole("button", { name: "sceneBrowser.actions" })[1]);
    const names = within(utils.getByRole("menu")).getAllByRole("menuitem").map((b) => b.textContent);
    // ContextMenu resolves labels through the real catalog, not the fixture's identity stub.
    expect(names).toEqual(["Activate", "View", "Configure", "Background…", "Levels…", "Back up", "Restore", "Delete"]);
  });

  it("the menu shows Activate as a disabled Already active entry for the active scene", async () => {
    const store = seed();
    const context = setAppContextForTest({ documents: store, store, role: "gm" });
    const utils = render(SceneBrowserPanel, { context });
    await fireEvent.click(utils.getAllByRole("button", { name: "sceneBrowser.actions" })[0]);
    const item = utils.getByTestId("context-menu-item-activate") as HTMLButtonElement;
    expect(item.textContent).toBe("Already active");
    expect(item.disabled).toBe(true);
  });

  it("a right-click on a row opens the menu", async () => {
    const store = seed();
    const context = setAppContextForTest({ documents: store, store, role: "gm" });
    const { container, getByRole } = render(SceneBrowserPanel, { context });
    await fireEvent.contextMenu(container.querySelectorAll(".row")[0]);
    expect(getByRole("menu")).not.toBeNull();
  });

  it("a click views a scene that is not the viewed one and does nothing on the viewed one", async () => {
    const store = seed();
    const roams: (string | null)[] = [];
    const context = setAppContextForTest({ documents: store, store, role: "gm", viewedSceneId: "sA", setGmViewedScene: (id) => roams.push(id) });
    const { container } = render(SceneBrowserPanel, { context });
    const rows = container.querySelectorAll(".row");
    await fireEvent.click(rows[0]);
    expect(roams).toEqual([]);
    await fireEvent.click(rows[1]);
    expect(roams).toEqual(["sB"]);
  });

  it("a double-click activates the scene for a GM and does nothing for a player", async () => {
    const store = seed();
    const gmSent: unknown[] = [];
    const gm = render(SceneBrowserPanel, { context: setAppContextForTest({ documents: store, store, role: "gm", dispatchIntent: (ops) => gmSent.push(ops) }) });
    await fireEvent.dblClick(gm.container.querySelectorAll(".row")[1]);
    expect(gmSent).toHaveLength(1);
    gm.unmount();

    const playerSent: unknown[] = [];
    const player = render(SceneBrowserPanel, { context: setAppContextForTest({ documents: store, store, role: "player", dispatchIntent: (ops) => playerSent.push(ops) }) });
    await fireEvent.dblClick(player.container.querySelectorAll(".row")[1]);
    expect(playerSent).toEqual([]);
  });

  it("clicking the menu button does not also view the scene", async () => {
    const store = seed();
    const roams: (string | null)[] = [];
    const context = setAppContextForTest({ documents: store, store, role: "gm", setGmViewedScene: (id) => roams.push(id) });
    const { getAllByRole } = render(SceneBrowserPanel, { context });
    await fireEvent.click(getAllByRole("button", { name: "sceneBrowser.actions" })[1]);
    expect(roams).toEqual([]);
  });

  it("a thumbnail is aria-busy until its image loads, then shows the picture", async () => {
    const store = seed();
    const context = setAppContextForTest({ documents: store, store, role: "gm" });
    const { container } = render(SceneBrowserPanel, { context });
    const tile = container.querySelectorAll(".thumb")[1];
    expect(tile.getAttribute("aria-busy")).toBe("true");
    expect(tile.querySelector(".spinner")).not.toBeNull();
    await fireEvent.load(tile.querySelector("img") as HTMLImageElement);
    expect(tile.getAttribute("aria-busy")).toBeNull();
    expect(tile.querySelector("img")?.classList.contains("hidden")).toBe(false);
  });

  it("an image error shows the error tile and Retry loads the image from a new src", async () => {
    const store = seed();
    const context = setAppContextForTest({ documents: store, store, role: "gm" });
    const { container, getByRole } = render(SceneBrowserPanel, { context });
    const tile = container.querySelectorAll(".thumb")[1];
    const before = tile.querySelector("img")!.getAttribute("src");
    await fireEvent.error(tile.querySelector("img") as HTMLImageElement);
    expect(tile.getAttribute("aria-busy")).toBeNull();
    await fireEvent.click(getByRole("button", { name: "sceneBrowser.retry" }));
    const after = tile.querySelector("img")!.getAttribute("src");
    expect(after).not.toBe(before);
    expect(tile.getAttribute("aria-busy")).toBe("true");
  });

  it("a scene with no background shows the icon only, not busy", () => {
    const store = seed();
    const context = setAppContextForTest({ documents: store, store, role: "gm" });
    const { container } = render(SceneBrowserPanel, { context });
    const tile = container.querySelectorAll(".thumb")[0];
    expect(tile.getAttribute("aria-busy")).toBeNull();
    expect(tile.querySelector("img")).toBeNull();
    expect(tile.querySelector(".spinner")).toBeNull();
  });

  it("Activate writes world-settings.activeScene with the real pre-image as old", async () => {
    const store = seed();
    const sent: unknown[] = [];
    const context = setAppContextForTest({ documents: store, store, role: "gm", dispatchIntent: (ops) => sent.push(ops) });
    const utils = render(SceneBrowserPanel, { context });
    await chooseFromMenu(utils, 1, "activate"); // activate sB
    const op = (sent[0] as { op: string; doc_id: string; changes: { path: string; old: unknown; new: unknown }[] }[])[0];
    expect(op.op).toBe("update");
    expect(op.changes[0].path).toBe("/engine/activeScene");
    expect(op.changes[0].old).toBe("sA"); // REAL current value, not null
    expect(op.changes[0].new).toBe("sB");
  });

  it("Activate shows a notice with an Undo button that re-activates the scene that was active", async () => {
    const store = seed();
    const sent: unknown[] = [];
    const notices: { message: string; level: unknown; action?: { label: string; run: () => void } }[] = [];
    const context = setAppContextForTest({
      documents: store, store, role: "gm", dispatchIntent: (ops) => sent.push(ops),
      notify: (message, level, _placement, action) => { notices.push({ message, level, action }); return { dismiss() {} }; },
    });
    const utils = render(SceneBrowserPanel, { context });
    await chooseFromMenu(utils, 1, "activate"); // activate sB while sA is active
    expect(notices).toHaveLength(1);
    expect(notices[0].message).toBe("sceneBrowser.activated");
    expect(notices[0].action?.label).toBe("sceneBrowser.undo");
    notices[0].action!.run();
    const undo = (sent[1] as { changes: { path: string; old: unknown; new: unknown }[] }[])[0];
    expect(undo.changes[0]).toMatchObject({ path: "/engine/activeScene", old: "sA", new: "sA" });
  });

  it("Undo when the earlier active scene has been deleted dispatches nothing", async () => {
    const store = seed();
    const sent: unknown[] = [];
    const notices: { action?: { label: string; run: () => void } }[] = [];
    const context = setAppContextForTest({
      documents: store, store, role: "gm", dispatchIntent: (ops) => sent.push(ops),
      notify: (_message, _level, _placement, action) => { notices.push({ action }); return { dismiss() {} }; },
    });
    const utils = render(SceneBrowserPanel, { context });
    await chooseFromMenu(utils, 1, "activate");
    store.applyCommand({ seq: 2, world_id: "w1", author: "u", ts: 1, ops: [{ op: "delete", doc: store.get("sA")! }] } as never);
    notices[0].action!.run();
    expect(sent).toHaveLength(1);
  });

  it("the activation and creation notices carry replacement keys, so a newer one supersedes an older one", async () => {
    const store = seed();
    const notices: { action?: { key?: string } }[] = [];
    const context = setAppContextForTest({
      documents: store, store, role: "gm", world: "w1", dispatchIntent: () => {},
      notify: (_message, _level, _placement, action) => { notices.push({ action }); return { dismiss() {} }; },
    });
    const utils = render(SceneBrowserPanel, { context });
    await chooseFromMenu(utils, 1, "activate");
    await fireEvent.click(utils.getByRole("button", { name: /create/i }));
    expect(notices.map((n) => n.action?.key)).toEqual(["scene-activated", "scene-created"]);
  });

  it("Create shows a notice whose View button views the new scene", async () => {
    const store = seed();
    const sent: { op: string; doc: WireDocument }[][] = [];
    const roams: (string | null)[] = [];
    const notices: { message: string; action?: { label: string; run: () => void } }[] = [];
    const context = setAppContextForTest({
      documents: store, store, role: "gm", world: "w1", dispatchIntent: (ops) => sent.push(ops as never),
      setGmViewedScene: (id) => roams.push(id),
      notify: (message, _level, _placement, action) => { notices.push({ message, action }); return { dismiss() {} }; },
    });
    const { getByRole } = render(SceneBrowserPanel, { context });
    await fireEvent.click(getByRole("button", { name: /create/i }));
    expect(notices[0].message).toBe("sceneBrowser.created");
    expect(notices[0].action?.label).toBe("sceneBrowser.view");
    notices[0].action!.run();
    expect(roams).toEqual([sent[0][0].doc.id]);
  });

  it("the creation notice names the new scene by the list position its row shows, though the store applies the create at once", async () => {
    Element.prototype.scrollIntoView = function () {};
    const store = seed();
    const notices: string[] = [];
    const context = setAppContextForTest({
      documents: store, store, role: "gm", world: "w1",
      t: (key, params) => (params?.n !== undefined ? key + ":" + params.n : params?.name !== undefined ? key + "|" + params.name : key),
      // The live session applies an optimistic create to the store before dispatchIntent returns.
      dispatchIntent: (ops) => store.applyCommand({ seq: 2, world_id: "w1", author: "u", ts: 1, ops } as never),
      notify: (message) => { notices.push(message); return { dismiss() {} }; },
    });
    const { getByRole, container } = render(SceneBrowserPanel, { context });
    await fireEvent.click(getByRole("button", { name: /create/i }));
    const labels = [...container.querySelectorAll(".row .label")].map((el) => el.textContent?.trim());
    expect(labels.at(-1)).toBe("sceneBrowser.sceneLabel:3");
    expect(notices[0]).toBe("sceneBrowser.created|sceneBrowser.sceneLabel:3");
  });

  it("View sets the GM local roam via ctx.setGmViewedScene", async () => {
    const store = seed();
    const roams: (string | null)[] = [];
    const context = setAppContextForTest({ documents: store, store, role: "gm", setGmViewedScene: (id) => roams.push(id) });
    const utils = render(SceneBrowserPanel, { context });
    // The default test-fixture `t()` returns the raw i18n key (identity stub, matching the
    // convention every other module test in this repo relies on, e.g. GameSettingsPanel's
    // getByLabelText(/^gameSettings\.movementRestriction(: .*)?$/)) — match the key substring, not
    // translated English text.
    await chooseFromMenu(utils, 1, "view");
    expect(roams).toEqual(["sB"]);
  });

  it("Configure focuses the scene in game-settings and opens it", async () => {
    const store = seed();
    const selection = new SceneSelection();
    const opened: string[] = [];
    const context = setAppContextForTest({
      documents: store, store, role: "gm", sceneSelection: selection,
      panels: { open: (id: string) => opened.push(id), close() {}, focus() {}, toggle() {}, minimized: [], metaMap: new Map(), restore() {} } as never,
    });
    const utils = render(SceneBrowserPanel, { context });
    await chooseFromMenu(utils, 1, "configure");
    expect(selection.configureSceneId).toBe("sB");
    expect(opened).toEqual(["game-settings:panel"]);
  });

  it("Configure also asks game-settings for its scene category", async () => {
    const store = seed();
    const settingsNav = new SettingsNav();
    const context = setAppContextForTest({ documents: store, store, role: "gm", settingsNav });
    const utils = render(SceneBrowserPanel, { context });
    await chooseFromMenu(utils, 1, "configure");
    expect(settingsNav.pending("game-settings:panel")).toBe("scene");
  });

  it("Create scrolls the new row into view and highlights it, then clears the highlight", async () => {
    vi.useFakeTimers();
    const scrolled: (string | undefined)[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push((this as HTMLElement).dataset.sceneId);
    };
    const store = seed();
    const sent: { op: string; doc: WireDocument }[][] = [];
    const context = setAppContextForTest({ documents: store, store, role: "gm", world: "w1", dispatchIntent: (ops) => sent.push(ops as never) });
    const { getByRole, container } = render(SceneBrowserPanel, { context });
    await fireEvent.click(getByRole("button", { name: /create/i }));
    const created = sent[0][0].doc;
    store.applyCommand({ seq: 2, world_id: "w1", author: "u", ts: 1, ops: [{ op: "create", doc: created }] });
    await vi.advanceTimersByTimeAsync(0);
    const row = container.querySelector(`li[data-scene-id="${created.id}"]`) as HTMLElement;
    expect(row.classList.contains("fresh")).toBe(true);
    expect(scrolled).toEqual([created.id]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(row.classList.contains("fresh")).toBe(false);
    vi.useRealTimers();
  });

  it("Create dispatches a new scene document", async () => {
    const store = seed();
    const sent: unknown[] = [];
    const context = setAppContextForTest({ documents: store, store, role: "gm", world: "w1", dispatchIntent: (ops) => sent.push(ops) });
    const { getByRole } = render(SceneBrowserPanel, { context });
    await fireEvent.click(getByRole("button", { name: /create/i }));
    const op = (sent[0] as { op: string; doc: { doc_type: string } }[])[0];
    expect(op.op).toBe("create");
    expect(op.doc.doc_type).toBe("scene");
  });

  it("clicking a scene's thumbnail opens the picker and picking an asset dispatches /engine/background with old: null for a scene with no background", async () => {
    const store = seed();
    const { listAssets } = await import("@shadowcat/core");
    vi.mocked(listAssets).mockResolvedValue([
      { id: "asset-1", world_id: "w1", original_name: "bg.png", content_type: "image/png" } as never,
    ]);
    const sent: unknown[] = [];
    const context = setAppContextForTest({ documents: store, store, role: "gm", dispatchIntent: (ops) => sent.push(ops) });
    const utils = render(SceneBrowserPanel, { context });
    const { getAllByRole } = utils;

    // sA (no background) is the first row.
    await chooseFromMenu(utils, 0, "background");
    await vi.waitFor(() => expect(getAllByRole("button", { name: "bg.png" }).length).toBeGreaterThan(0));
    await fireEvent.click(getAllByRole("button", { name: "bg.png" })[0]);

    const op = (sent[0] as { op: string; doc_id: string; changes: { path: string; old: unknown; new: unknown }[] }[])[0];
    expect(op.op).toBe("update");
    expect(op.changes[0].path).toBe("/engine/background");
    expect(op.changes[0].old).toBe(null);
    expect(op.changes[0].new).toBe("asset-1");
  });

  it("picking a picture of known size writes the scene bounds in cells and removes a stale offset and scale in the same update", async () => {
    const store = new DocumentStore();
    store.applyCommand({ seq: 1, world_id: "w1", author: "u", ts: 0, ops: [
      { op: "create", doc: buildSceneDoc("w1", { grid: { kind: "square", size: 50, distance: null }, bounds: { width: 20, height: 20 }, backgroundOffset: { x: 5, y: 7 }, backgroundScale: 2 }, "sA") },
    ] });
    const { listAssets } = await import("@shadowcat/core");
    vi.mocked(listAssets).mockResolvedValue([
      { id: "asset-1", world_id: "w1", original_name: "bg.png", content_type: "image/png", width: 1400, height: 1050 } as never,
    ]);
    const sent: unknown[] = [];
    const context = setAppContextForTest({ documents: store, store, role: "gm", dispatchIntent: (ops) => sent.push(ops) });
    const utils = render(SceneBrowserPanel, { context });
    await chooseFromMenu(utils, 0, "background");
    await vi.waitFor(() => expect(utils.getAllByRole("button", { name: "bg.png" }).length).toBeGreaterThan(0));
    await fireEvent.click(utils.getAllByRole("button", { name: "bg.png" })[0]);

    const ops = sent[0] as { changes: { path: string; old: unknown; new: unknown }[] }[];
    expect(ops).toHaveLength(1);
    expect(ops[0].changes).toEqual([
      { path: "/engine/background", old: null, new: "asset-1" },
      { path: "/engine/bounds", old: { width: 20, height: 20 }, new: { width: 28, height: 21 } },
      { path: "/engine/backgroundOffset", old: { x: 5, y: 7 }, new: null, remove: true },
      { path: "/engine/backgroundScale", old: 2, new: null, remove: true },
    ]);
  });

  it("a picture with no known pixel size changes only the background", async () => {
    const store = seed();
    const { listAssets } = await import("@shadowcat/core");
    vi.mocked(listAssets).mockResolvedValue([
      { id: "asset-1", world_id: "w1", original_name: "bg.png", content_type: "image/png", width: null, height: null } as never,
    ]);
    const sent: unknown[] = [];
    const context = setAppContextForTest({ documents: store, store, role: "gm", dispatchIntent: (ops) => sent.push(ops) });
    const utils = render(SceneBrowserPanel, { context });
    await chooseFromMenu(utils, 0, "background");
    await vi.waitFor(() => expect(utils.getAllByRole("button", { name: "bg.png" }).length).toBeGreaterThan(0));
    await fireEvent.click(utils.getAllByRole("button", { name: "bg.png" })[0]);
    expect((sent[0] as { changes: unknown[] }[])[0].changes).toHaveLength(1);
  });

  it("picking an asset on a scene that already has a background dispatches with old equal to the existing value", async () => {
    const store = seed();
    const { listAssets } = await import("@shadowcat/core");
    vi.mocked(listAssets).mockResolvedValue([
      { id: "asset-2", world_id: "w1", original_name: "new-bg.png", content_type: "image/png" } as never,
    ]);
    const sent: unknown[] = [];
    const context = setAppContextForTest({ documents: store, store, role: "gm", dispatchIntent: (ops) => sent.push(ops) });
    const utils = render(SceneBrowserPanel, { context });
    const { getAllByRole } = utils;

    // sB already has a background.
    await chooseFromMenu(utils, 1, "background");
    await vi.waitFor(() => expect(getAllByRole("button", { name: "new-bg.png" }).length).toBeGreaterThan(0));
    await fireEvent.click(getAllByRole("button", { name: "new-bg.png" })[0]);

    const op = (sent[0] as { op: string; doc_id: string; changes: { path: string; old: unknown; new: unknown }[] }[])[0];
    expect(op.op).toBe("update");
    expect(op.changes[0].path).toBe("/engine/background");
    expect(op.changes[0].old).toBe("existing-asset-id");
    expect(op.changes[0].new).toBe("asset-2");
  });

  it("picking the clear choice on a scene with a background dispatches new: null with old equal to the existing value", async () => {
    const store = seed();
    const sent: unknown[] = [];
    const context = setAppContextForTest({ documents: store, store, role: "gm", dispatchIntent: (ops) => sent.push(ops) });
    const utils = render(SceneBrowserPanel, { context });
    const { getByText } = utils;

    await chooseFromMenu(utils, 1, "background");
    await fireEvent.click(getByText("sceneBrowser.backgroundClear"));

    const op = (sent[0] as { op: string; doc_id: string; changes: { path: string; old: unknown; new: unknown }[] }[])[0];
    expect(op.op).toBe("update");
    expect(op.changes[0].path).toBe("/engine/background");
    expect(op.changes[0].old).toBe("existing-asset-id");
    expect(op.changes[0].new).toBe(null);
  });

  it("closes the picker after a pick — its asset buttons are no longer in the document", async () => {
    const store = seed();
    const { listAssets } = await import("@shadowcat/core");
    vi.mocked(listAssets).mockResolvedValue([
      { id: "asset-1", world_id: "w1", original_name: "bg.png", content_type: "image/png" } as never,
    ]);
    const context = setAppContextForTest({ documents: store, store, role: "gm", dispatchIntent: () => {} });
    const utils = render(SceneBrowserPanel, { context });
    const { getAllByRole, queryAllByRole } = utils;

    await chooseFromMenu(utils, 0, "background");
    await vi.waitFor(() => expect(getAllByRole("button", { name: "bg.png" }).length).toBeGreaterThan(0));
    await fireEvent.click(getAllByRole("button", { name: "bg.png" })[0]);

    expect(queryAllByRole("button", { name: "bg.png" })).toHaveLength(0);
  });

  it("the Levels entry asks for the levels tool, viewing a scene that is not the viewed one first", async () => {
    const store = seed();
    const scene = new SceneInteractionBridge();
    const requestTool = vi.spyOn(scene, "requestTool");
    const roams: (string | null)[] = [];
    const context = setAppContextForTest({ documents: store, store, role: "gm", scene, viewedSceneId: "sA", setGmViewedScene: (id) => roams.push(id) });
    const utils = render(SceneBrowserPanel, { context });

    await chooseFromMenu(utils, 0, "levels");
    expect(requestTool).toHaveBeenCalledWith("levels");
    expect(roams).toEqual([]);

    await chooseFromMenu(utils, 1, "levels");
    expect(roams).toEqual(["sB"]);
    expect(requestTool).toHaveBeenCalledTimes(2);
  });
});

describe("SceneBrowserPanel row chips and roam slot", () => {
  it("the viewing badge carries the viewing class and the active badge does not", () => {
    const store = seed();
    const context = setAppContextForTest({ documents: store, store, role: "gm", viewedSceneId: "sB" });
    const { container } = render(SceneBrowserPanel, { context });
    const badges = [...container.querySelectorAll(".badge")];
    const active = badges.find((b) => b.textContent === "sceneBrowser.activeBadge");
    const viewing = badges.find((b) => b.textContent === "sceneBrowser.viewingBadge");
    expect(active?.classList.contains("viewing")).toBe(false);
    expect(viewing?.classList.contains("viewing")).toBe(true);
  });

  it("renders the roam slot while following the active scene (empty) and while roaming (hint)", () => {
    const store = seed();
    const following = render(SceneBrowserPanel, {
      context: setAppContextForTest({ documents: store, store, role: "gm", viewedSceneId: "sA" }),
    });
    const idle = following.container.querySelector(".roam-slot");
    expect(idle).not.toBeNull();
    expect(idle?.querySelector(".hint")).toBeNull();
    following.unmount();

    const roaming = render(SceneBrowserPanel, {
      context: setAppContextForTest({ documents: store, store, role: "gm", viewedSceneId: "sB" }),
    });
    const slot = roaming.container.querySelector(".roam-slot");
    expect(slot).not.toBeNull();
    expect(slot?.querySelector(".hint")).not.toBeNull();
  });

  it("omits the roam slot when the world has one scene", () => {
    const s = new DocumentStore();
    s.applyCommand({ seq: 1, world_id: "w1", author: "u", ts: 0, ops: [{ op: "create", doc: buildSceneDoc("w1", {}, "sA") }] });
    const context = setAppContextForTest({ documents: s, store: s, role: "gm" });
    const { container } = render(SceneBrowserPanel, { context });
    expect(container.querySelector(".roam-slot")).toBeNull();
  });
});

describe("SceneBrowserPanel delete", () => {
  it("the row menu's Delete removes the scene once confirmed", async () => {
    const store = seed();
    const dispatchIntent = vi.fn();
    render(DialogHost);
    const utils = render(SceneBrowserPanel, { context: setAppContextForTest({ documents: store, store, role: "gm", canDelete: () => true, dispatchIntent }) });
    await chooseFromMenu(utils, 0, "delete");
    await fireEvent.click(await screen.findByTestId("confirm-dialog-confirm"));
    await vi.waitFor(() => expect(dispatchIntent).toHaveBeenCalledWith([{ op: "delete", doc: store.get("sA") }]));
  });
});

describe("SceneBrowserPanel buttons", () => {
  it("scene browser has exactly one primary button", () => {
    const store = seed();
    const context = setAppContextForTest({ documents: store, store, role: "gm" });
    const { container } = render(SceneBrowserPanel, { context });
    const primaries = container.querySelectorAll(".btn-primary");
    expect(primaries).toHaveLength(1);
    expect(primaries[0].textContent?.trim()).toMatch(/^(New scene|sceneBrowser\.create)$/);
  });

  it("the background picker marks the scene's current image with aria-pressed and leaves its buttons quiet", async () => {
    vi.mocked(listAssets).mockResolvedValueOnce([
      { id: "existing-asset-id", content_type: "image/png", original_name: "one.png" },
      { id: "other-asset-id", content_type: "image/png", original_name: "two.png" },
    ] as unknown as Awaited<ReturnType<typeof listAssets>>);
    const store = seed();
    const context = setAppContextForTest({ documents: store, store, role: "gm" });
    const utils = render(SceneBrowserPanel, { context });
    const { container, findByTitle } = utils;
    // The second scene (sB) has background "existing-asset-id"; open its picker.
    await chooseFromMenu(utils, 1, "background");
    const current = await findByTitle("one.png");
    const other = await findByTitle("two.png");
    expect(current.getAttribute("aria-pressed")).toBe("true");
    expect(other.getAttribute("aria-pressed")).toBe("false");
    expect(container.querySelectorAll(".picker .btn-ghost")).toHaveLength(0);
  });

  it("an open background picker keeps one primary button and offers a clear button", async () => {
    const store = seed();
    const context = setAppContextForTest({ documents: store, store, role: "gm" });
    const utils = render(SceneBrowserPanel, { context });
    const { container } = utils;
    await chooseFromMenu(utils, 0, "background");
    expect(container.querySelectorAll(".btn-primary")).toHaveLength(1);
    expect(container.querySelector(".picker .clear")).not.toBeNull();
  });
});

describe("SceneBrowserPanel arrow keys", () => {
  it("makes the scene name buttons one Tab stop and ArrowDown moves to the next scene", async () => {
    const store = seed();
    const { container } = render(SceneBrowserPanel, { context: setAppContextForTest({ documents: store, store, role: "gm" }) });
    const names = [...container.querySelectorAll<HTMLElement>(".row .name")];
    expect(names).toHaveLength(2);
    expect(names.filter((n) => n.getAttribute("tabindex") === "0")).toHaveLength(1);
    names[0]!.focus();
    await fireEvent.keyDown(names[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(names[1]);
  });
});
