import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAssetMeta, listWorldBackups, TabToolRegistry, type UndoResult, type WireDocument } from "@shadowcat/core";
import { __APP_CONTEXT_KEY__, type AppContext } from "@shadowcat/ui-kit";
import { fakeSceneHost, setAppContextForTest } from "@shadowcat/ui-kit/test";
import { registerCoreTabTools } from "./coreTabTools";

vi.mock("@shadowcat/core", async (importActual) => ({
  ...(await importActual<typeof import("@shadowcat/core")>()),
  getAssetMeta: vi.fn(),
  listWorldBackups: vi.fn(),
}));

/** A document with only what the tools read. */
function doc(id: string, doc_type: string, parent_id: string | null = null, engine: object = {}): WireDocument {
  return { id, doc_type, parent_id, engine, name: id, system: {}, embedded: {} } as unknown as WireDocument;
}

const docs = new Map(
  [
    doc("s1", "scene", null, { levels: [{ id: "cellar" }] }),
    doc("s2", "scene"),
    doc("t1", "token", "s1"),
    doc("t2", "token", "s2"),
    doc("a1", "actor"),
  ].map((d) => [d.id, d]),
);

/** A context whose writers are watched, with the tools of a tab registered on it. */
function setup(over: Partial<AppContext> = {}) {
  const calls = {
    open: vi.fn(),
    close: vi.fn(),
    focus: vi.fn(),
    save: vi.fn(),
    setGmViewedScene: vi.fn(),
    setViewedLevel: vi.fn(),
    openDocument: vi.fn(),
    leaveWorld: vi.fn(),
    panToToken: vi.fn(),
    requestTool: vi.fn((id: string) => id === "measure"),
    playOneShot: vi.fn(),
    setChannel: vi.fn(),
  };
  const saved: string[] = [];
  const panelIds = ["chat:panel", "game-settings:panel", "backup-browser:panel"];
  const context = setAppContextForTest({
    documents: {
      get: (id: string) => docs.get(id),
      query: (type: string) => [...docs.values()].filter((d) => d.doc_type === type),
    } as unknown as AppContext["documents"],
    viewedSceneId: "s1",
    panels: {
      metaMap: new Map(panelIds.map((id) => [id, {}])),
      minimized: [],
      isOpen: () => false,
      open: calls.open,
      close: calls.close,
      focus: calls.focus,
      resetLayout: () => {},
      layouts: {
        list: () => saved,
        save: (name: string) => {
          calls.save(name);
          saved.push(name);
        },
        load: () => {},
        remove: () => {},
      },
    } as unknown as AppContext["panels"],
    setGmViewedScene: calls.setGmViewedScene,
    setViewedLevel: calls.setViewedLevel,
    openDocument: calls.openDocument,
    leaveWorld: calls.leaveWorld,
    ...over,
  }).get(__APP_CONTEXT_KEY__) as AppContext;
  context.scene.attach({
    ...fakeSceneHost(),
    panToToken: calls.panToToken,
    tokenBadges: (id: string) => (id === "t1" ? ["↑3"] : null),
  });
  context.scene.onToolRequest(calls.requestTool);
  Object.assign(context.audio, { playOneShot: calls.playOneShot, setChannel: calls.setChannel });
  const tools = new TabToolRegistry();
  const withdraw = registerCoreTabTools(context, tools, () => ["select", "measure"]);
  return { context, tools, calls, withdraw };
}

beforeEach(() => {
  vi.mocked(getAssetMeta).mockImplementation(async (id) => {
    if (id !== "snd") throw new Error("404");
    return { id, content_type: "audio/ogg" } as Awaited<ReturnType<typeof getAssetMeta>>;
  });
  vi.mocked(listWorldBackups).mockResolvedValue({ rows: [] } as unknown as Awaited<ReturnType<typeof listWorldBackups>>);
});

type Setup = ReturnType<typeof setup>;

/** Per tool: a call that works, what it must have done, and a call naming something that is not
 * there (or, for a tool that names nothing, one that says nothing usable). */
const rows: [string, unknown, (s: Setup, value: unknown) => void, unknown, string][] = [
  ["tab_state", {}, (_, v) => expect(v).toMatchObject({ viewed_scene: "s1", panels: { open: [] } }), { x: 1 }, "invalid"],
  ["token_badges", { token: "t1" }, (_, v) => expect(v).toEqual({ badges: ["↑3"] }), { token: "no" }, "not_found"],
  ["sheet_open", { docId: "a1" }, (s) => expect(s.calls.openDocument).toHaveBeenCalledWith({ docId: "a1" }), { docId: "no" }, "not_found"],
  ["panel_set", { panel: "chat:panel", state: "focused" }, (s) => expect(s.calls.focus).toHaveBeenCalledWith("chat:panel"), { panel: "no", state: "open" }, "not_found"],
  ["panel_layout", { action: "save", name: "mine" }, (s) => expect(s.calls.save).toHaveBeenCalledWith("mine"), { action: "load", name: "no" }, "not_found"],
  ["settings_open", { category: "audio" }, (s) => expect(s.calls.open).toHaveBeenCalledWith("game-settings:panel"), { category: "no" }, "not_found"],
  [
    "scene_view",
    { scene: "s1", level: "cellar" },
    (s) => {
      expect(s.calls.setGmViewedScene).toHaveBeenCalledWith("s1");
      expect(s.calls.setViewedLevel).toHaveBeenCalledWith("cellar");
    },
    { scene: "no" },
    "not_found",
  ],
  ["stage_pan", { token: "t1" }, (s) => expect(s.calls.panToToken).toHaveBeenCalledWith("t1", { durationMs: 0 }), { token: "t2" }, "not_found"],
  ["stage_tool", { tool: "measure" }, (s) => expect(s.calls.requestTool).toHaveBeenCalledWith("measure"), { tool: "no" }, "not_found"],
  [
    "selection_set",
    { tokens: ["t1"], actor: "a1" },
    (s) => {
      expect([...s.context.tokenSelection.ids]).toEqual(["t1"]);
      expect(s.context.actorSelection.selectedId).toBe("a1");
    },
    { tokens: ["t2"] },
    "not_found",
  ],
  ["speaker_set", { token: "t1" }, (s) => expect(s.context.speakAsToken.tokenId).toBe("t1"), { actor: "no" }, "not_found"],
  [
    "preference_set",
    { snap_mode: "vertex", performance: { fpsCap: 30 } },
    (s) => {
      expect(s.context.snapModePreference.mode).toBe("vertex");
      expect(s.context.performance.current.fpsCap).toBe(30);
    },
    { performance: { noSuch: true } },
    "invalid",
  ],
  ["mixer_set", { channel: "music", patch: { gain: 0.3 } }, (s) => expect(s.calls.setChannel).toHaveBeenCalledWith("music", { gain: 0.3 }), { channel: "no", patch: {} }, "not_found"],
  ["sound_preview", { asset: "snd" }, (s) => expect(s.calls.playOneShot).toHaveBeenCalledWith("snd", { preview: true }), { asset: "no" }, "not_found"],
  ["world_leave", {}, () => {}, { world: "w1" }, "invalid"],
  [
    "backup_browse",
    { document: "a1" },
    (s) => {
      expect(s.context.backupNav.pending).not.toBeNull();
      expect(s.calls.open).toHaveBeenCalledWith("backup-browser:panel");
    },
    { document: "no" },
    "not_found",
  ],
];

describe("registerCoreTabTools", () => {
  it.each(rows)("%s does its work and refuses what is not there", async (name, input, check, bad, reason) => {
    const s = setup();
    const done = await s.tools.call(name, input);
    expect(done).toMatchObject({ ok: true });
    check(s, (done as { value: unknown }).value);
    expect(await s.tools.call(name, bad)).toMatchObject({ ok: false, reason });
  });

  it("leaves the world only after it has answered", async () => {
    const s = setup();
    expect(await s.tools.call("world_leave", {})).toEqual({ ok: true, value: { left: true } });
    expect(s.calls.leaveWorld).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(s.calls.leaveWorld).toHaveBeenCalled());
  });

  it.each(["undo", "redo", "history"])("%s calls the person's undo, passes warnings on and names why it is refused", async (name) => {
    const done = { ok: true, item: null, warnings: ["gone"] } as unknown as UndoResult;
    const paused: UndoResult = { ok: false, reason: "paused", detail: null, item: null, warnings: [] };
    const step = vi.fn<() => Promise<UndoResult>>().mockResolvedValueOnce(done).mockResolvedValueOnce(paused);
    const undo = { history: { items: [{}, {}], current: 2 }, canUndo: true, canRedo: true, undo: step, redo: step, jump: step };
    const s = setup({ undo: undo as unknown as AppContext["undo"] });
    const input = name === "history" ? { go_to: 0 } : {};
    const first = await s.tools.call(name, input);
    expect(first).toMatchObject({ ok: true, value: name === "history" ? { current: 2 } : { warnings: ["gone"] } });
    expect(await s.tools.call(name, input)).toMatchObject({ ok: false, reason: "paused" });
    expect(step).toHaveBeenCalledTimes(2);
  });

  it("takes its tools out again", () => {
    const s = setup();
    expect(s.tools.list()).toHaveLength(19);
    s.withdraw();
    expect(s.tools.list()).toEqual([]);
  });
});
