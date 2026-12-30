import { beforeEach, describe, expect, it, vi } from "vitest";
import { ContributionRegistry, getAssetMeta, getUiState, listWorldBackups, putUiState, TabToolRegistry, type UndoResult, type WireDocument } from "@shadowcat/core";
import { registerSetting } from "@shadowcat/module-settings";
import { __APP_CONTEXT_KEY__, buildSettingsFile, theme, type AppContext } from "@shadowcat/ui-kit";
import { fakeSceneHost, setAppContextForTest } from "@shadowcat/ui-kit/test";
import { registerCoreTabTools } from "./coreTabTools";

// jsdom lays nothing out and paints nothing, so the drawing itself is stood in.
vi.mock("modern-screenshot", () => ({
  domToCanvas: vi.fn(async () => ({ width: 40, height: 20, toDataURL: () => "data:image/png;base64,aGk=" })),
}));

vi.mock("@shadowcat/core", async (importActual) => ({
  ...(await importActual<typeof import("@shadowcat/core")>()),
  getAssetMeta: vi.fn(),
  listWorldBackups: vi.fn(),
  getUiState: vi.fn(async () => ({ modules: {} })),
  putUiState: vi.fn(async () => {}),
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
    place: vi.fn(),
    replay: vi.fn(() => true),
    listenAs: vi.fn(),
    rebind: vi.fn(),
    resetLayout: vi.fn(),
  };
  const saved: string[] = [];
  const panelIds = ["chat:panel", "game-settings:panel", "backup-browser:panel", "settings:panel"];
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
      place: calls.place,
      position: () => ({ state: "closed" }),
      resetLayout: calls.resetLayout,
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
    tours: { list: () => [{ id: "core:welcome", labelKey: "welcome" }], replay: calls.replay } as unknown as AppContext["tours"],
    ...over,
  }).get(__APP_CONTEXT_KEY__) as AppContext;
  context.scene.attach({
    ...fakeSceneHost(),
    panToToken: calls.panToToken,
    tokenBadges: (id: string) => (id === "t1" ? ["↑3"] : null),
  });
  context.scene.onToolRequest(calls.requestTool);
  Object.assign(context.audio, { playOneShot: calls.playOneShot, setChannel: calls.setChannel, listenAs: calls.listenAs });
  const tools = new TabToolRegistry();
  const bound = [{ moduleId: "core", bindingId: "undo", labelKey: "undo", combo: "ctrl+keyz", defaultCombo: "ctrl+keyz" }];
  const keybindings = { allBindings: () => bound, rebind: calls.rebind };
  const withdraw = registerCoreTabTools(context, tools, () => ["select", "measure"], keybindings);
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
  ["settings_export", {}, (_, v) => expect(v).toMatchObject({ scope: "user" }), { page: "keys" }, "invalid"],
  ["settings_reset", { page: "all" }, (s) => expect(s.calls.resetLayout).toHaveBeenCalled(), { page: "no" }, "not_found"],
  ["mixer_set", { channel: "music", patch: { gain: 0.3 } }, (s) => expect(s.calls.setChannel).toHaveBeenCalledWith("music", { gain: 0.3 }), { channel: "no", patch: {} }, "not_found"],
  ["sound_preview", { asset: "snd" }, (s) => expect(s.calls.playOneShot).toHaveBeenCalledWith("snd", { preview: true }), { asset: "no" }, "not_found"],
  ["tour_replay", { tour: "core:welcome" }, (s) => expect(s.calls.replay).toHaveBeenCalledWith("core:welcome"), { tour: "no" }, "not_found"],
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

  it("floats, docks and minimizes a panel, and refuses fields of another state", async () => {
    const s = setup();
    for (const [input, placement] of [
      [{ state: "floating", rect: { x: 10, w: 300 } }, { state: "floating", rect: { x: 10, w: 300 } }],
      [{ state: "docked", zone: "left", size: 250 }, { state: "docked", zone: "left", size: 250 }],
      [{ state: "minimized" }, { state: "minimized" }],
    ]) {
      expect(await s.tools.call("panel_set", { panel: "chat:panel", ...input })).toMatchObject({ ok: true });
      expect(s.calls.place).toHaveBeenLastCalledWith("chat:panel", placement);
    }
    for (const bad of [{ state: "docked" }, { state: "open", zone: "left" }, { state: "floating", rect: { w: 0 } }]) {
      expect(await s.tools.call("panel_set", { panel: "chat:panel", ...bad })).toMatchObject({ ok: false, reason: "invalid" });
    }
    expect(s.calls.place).toHaveBeenCalledTimes(3);
  });

  it("opens a page of the person's own settings", async () => {
    const s = setup();
    expect(await s.tools.call("settings_open", { window: "mine", category: "appearance" })).toMatchObject({ ok: true });
    expect(s.calls.open).toHaveBeenCalledWith("settings:panel");
    expect(s.context.settingsNav.pending("settings:panel")).toBe("appearance");
  });

  it("sets what the GM sees the scene as, and checks a level against the scene it goes to", async () => {
    const world = doc("w1", "world-settings", null, { activeScene: "s2" });
    const all = [...docs.values(), world];
    const s = setup({
      documents: {
        get: (id: string) => all.find((d) => d.id === id),
        query: (type: string) => all.filter((d) => d.doc_type === type),
      } as unknown as AppContext["documents"],
    });
    expect(await s.tools.call("scene_view", { vision: "fog", other_levels: true })).toMatchObject({ ok: true });
    expect(s.context.stageView).toMatchObject({ vision: "fog", otherLevels: true });
    expect(await s.tools.call("scene_view", { vision: "as:nobody" })).toMatchObject({ ok: false, reason: "not_found" });
    expect(await s.tools.call("scene_view", { scene: null, level: "cellar" })).toMatchObject({ ok: false, reason: "not_found" });
    expect(s.calls.setGmViewedScene).not.toHaveBeenCalled();
  });

  it("sets the theme, a theme of one's own, a shortcut and a module's setting, or nothing", async () => {
    const contributions = new ContributionRegistry();
    const set = vi.fn();
    registerSetting({ contributions }, { id: "demo:loud", labelKey: "loud", field: { kind: "toggle", get: () => false, set } });
    const s = setup({ contributions });
    const own = { id: "mine", label: "Mine", base: "slate-dark", tokens: { accent: "#112233" } };

    expect(await s.tools.call("preference_set", { save_theme: own })).toMatchObject({ ok: true });
    expect(theme.active).toBe("custom:mine");
    expect(await s.tools.call("preference_set", { theme: "slate-light", delete_theme: "mine" })).toMatchObject({ ok: true });
    expect(theme.active).toBe("slate-light");
    expect(theme.customThemes).toEqual({});
    expect(await s.tools.call("preference_set", { shortcut: { binding: "core:undo", combo: "Ctrl+KeyU" }, module_setting: { id: "demo:loud", value: true } })).toMatchObject({ ok: true });
    expect(s.calls.rebind).toHaveBeenCalledWith("core", "undo", "ctrl+keyu");
    expect(set).toHaveBeenCalledWith(true);

    for (const [bad, reason] of [
      [{ theme: "slate-dark", language: "xx" }, "not_found"],
      [{ theme: "slate-dark", shortcut: { binding: "core:undo", combo: "ctrl" } }, "invalid"],
      // A letter is no key code: the press reports "keyk", so this would never fire.
      [{ theme: "slate-dark", shortcut: { binding: "core:undo", combo: "ctrl+shift+k" } }, "invalid"],
      [{ theme: "slate-dark", module_setting: { id: "demo:loud", value: "yes" } }, "invalid"],
      [{ save_theme: { ...own, tokens: { accent: "red" } } }, "invalid"],
    ] as const) {
      expect(await s.tools.call("preference_set", bad)).toMatchObject({ ok: false, reason });
    }
    expect(theme.active).toBe("slate-light");
  });

  it("stars an asset and picks the asset browser's view, or nothing", async () => {
    vi.mocked(getAssetMeta).mockImplementation(async (id) => {
      if (id === "no") throw new Error("404");
      return { id } as Awaited<ReturnType<typeof getAssetMeta>>;
    });
    const s = setup();
    expect(await s.tools.call("preference_set", { asset_view: "list", asset_favorite: { asset: "a1", favorite: true } })).toMatchObject({ ok: true });
    expect(putUiState).toHaveBeenCalledWith({ modules: { "asset-browser": { viewMode: "list" } } });
    expect(putUiState).toHaveBeenCalledWith({ modules: { "asset-browser": { favorites: ["a1"] } } });

    vi.mocked(putUiState).mockClear();
    vi.mocked(getUiState).mockResolvedValueOnce({ modules: { "asset-browser": { favorites: ["gone"] } } } as unknown as Awaited<ReturnType<typeof getUiState>>);
    expect(await s.tools.call("preference_set", { asset_favorite: { asset: "gone", favorite: false } })).toMatchObject({ ok: true });
    expect(putUiState).toHaveBeenCalledWith({ modules: { "asset-browser": { favorites: [] } } });

    vi.mocked(putUiState).mockClear();
    expect(await s.tools.call("preference_set", { asset_view: "grid", asset_favorite: { asset: "no", favorite: true } })).toMatchObject({ ok: false, reason: "not_found" });
    expect(putUiState).not.toHaveBeenCalled();
  });

  it("draws one element, lists several matches and never draws personal information", async () => {
    document.body.innerHTML =
      '<p class="row">first</p><p class="row">second<span data-private>code-555</span></p><div data-private><p class="secret">key</p></div><p id="gone">x</p>';
    const sized = (selector: string) => {
      document.querySelector(selector)!.getBoundingClientRect = () => ({ width: 80, height: 40 }) as DOMRect;
    };
    sized(".row");
    const s = setup();

    expect(await s.tools.call("element_picture", { selector: ".row" })).toMatchObject({
      ok: true,
      value: { matches: [{ match: 0, tag: "p", text: "first" }, { match: 1, tag: "p", text: "second" }] },
    });
    expect(await s.tools.call("element_picture", { selector: ".row", match: 0 })).toEqual({
      ok: true,
      value: { width: 40, height: 20, scale: 0.5 },
      image: { mime_type: "image/png", data: "aGk=" },
    });
    for (const [input, reason] of [
      [{ selector: ".secret" }, "private"],
      [{ selector: ".none" }, "not_found"],
      [{ selector: "#gone" }, "hidden"],
      [{ selector: ".row[" }, "invalid"],
      [{ panel: "no" }, "forbidden"],
      [{ panel: "chat:panel" }, "hidden"],
      [{}, "invalid"],
    ] as const) {
      expect(await s.tools.call("element_picture", input)).toMatchObject({ ok: false, reason });
    }
    document.body.innerHTML = "";
  });

  it("answers audio_listen_as without declaring it", async () => {
    const s = setup();
    expect(await s.tools.call("audio_listen_as", { token: "t1" })).toEqual({ ok: true, value: null });
    expect(s.calls.listenAs).toHaveBeenCalledWith("t1");
    await s.tools.call("audio_listen_as", { token: null });
    expect(s.calls.listenAs).toHaveBeenLastCalledWith(null);
    expect(s.tools.list().map((t) => t.name)).not.toContain("audio_listen_as");
  });

  it("imports a settings file and reloads the tab only after it has answered", async () => {
    vi.useFakeTimers();
    try {
      const s = setup();
      const file = buildSettingsFile("user", { keybindings: { "core:undo": "ctrl+keyu" } }, {});
      expect(await s.tools.call("settings_import", { file })).toMatchObject({ ok: true, value: { skipped: [] } });
      expect(s.calls.rebind).toHaveBeenCalledWith("core", "undo", "ctrl+keyu");
      expect(vi.getTimerCount()).toBe(1);
      expect(await s.tools.call("settings_import", { file: { core: {} } })).toMatchObject({ ok: false, reason: "invalid" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("puts a panel as a tab beside a docked one, and shares only a stacked zone", async () => {
    const s = setup();
    s.context.panels.position = (id) =>
      id === "settings:panel" ? { state: "docked", zone: "right", size: 300, tabs: [id], share: 1, collapsed: false } : { state: "closed" };
    expect(await s.tools.call("panel_set", { panel: "chat:panel", state: "tab", beside: "settings:panel" })).toMatchObject({ ok: true });
    expect(s.calls.place).toHaveBeenLastCalledWith("chat:panel", { state: "tab", beside: "settings:panel" });
    expect(await s.tools.call("panel_set", { panel: "chat:panel", state: "docked", zone: "right", share: 0.7 })).toMatchObject({ ok: true });
    expect(s.calls.place).toHaveBeenLastCalledWith("chat:panel", { state: "docked", zone: "right", share: 0.7 });
    for (const bad of [
      { panel: "chat:panel", state: "tab" },
      { panel: "chat:panel", state: "tab", beside: "game-settings:panel" },
      { panel: "settings:panel", state: "docked", zone: "right", share: 0.7 },
      { panel: "chat:panel", state: "docked", zone: "right", collapsed: true },
    ]) {
      expect(await s.tools.call("panel_set", bad)).toMatchObject({ ok: false, reason: "invalid" });
    }
  });

  it("takes its tools out again", async () => {
    const s = setup();
    expect(s.tools.list()).toHaveLength(24);
    s.withdraw();
    expect(s.tools.list()).toEqual([]);
    expect(await s.tools.call("audio_listen_as", { token: null })).toMatchObject({ ok: false, reason: "not_found" });
  });
});
