import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest, pickOption } from "@shadowcat/ui-kit/test";
import { __APP_CONTEXT_KEY__, DialogHost, type AppContext, type SettingsFile } from "@shadowcat/ui-kit";
import {
  ContributionRegistry,
  DocumentStore,
  SETTINGS_SECTION_CONTRACT,
  buildSceneDoc,
  envelope,
  type ChatSettingsEngine,
  type ModuleManifest,
  type WireDocument,
  type WireOperation,
} from "@shadowcat/core";
import { createWorldSettingsTransfer } from "./worldSettingsTransfer";
import MockSection from "./__fixtures__/MockSection.svelte";
import GameSettingsPanel from "./GameSettingsPanel.svelte";
import { buildChatSettingsDoc, buildDiceSettingsDoc, buildLightGradationDoc, buildResourceRegistryDoc, buildVisionModesDoc, buildWorldSettingsDoc } from "@shadowcat/core/test";

// The panel's dice-sound picker lists assets in an effect, which would hit the network in jsdom.
vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return { ...actual, listAssets: vi.fn().mockResolvedValue([]) };
});

/** One field change of an Update, as the wire carries it. */
interface Change {
  /** The JSON pointer written. */
  path: string;
  /** The stored value the write expects. */
  old: unknown;
  /** The value written. */
  new: unknown;
  /** Whether the key is removed instead of set. */
  remove?: boolean;
}

/** The stored chat settings: every field present, two of them set.
 * @example
 * chatEngine();
 */
function chatEngine(): ChatSettingsEngine {
  return { markdown: true, html: false, images: null, hyperlinks: true, emails: true, link_previews: false, blind_visible_to_players: null, blind_visible_to_actor_owner: null };
}

/** The manifest of an enabled module.
 * @param id The module id.
 * @param version The module's version.
 * @returns The manifest.
 * @example
 * manifest("mod-a", "1.2.0");
 */
function manifest(id: string, version: string): ModuleManifest {
  return { id, version, name: id, dependencies: {}, requires: [], provides: [] };
}

/** Builds a world-settings window's data: the documents each page edits, a world row of an enabled
 * module, a dispatch spy and the adapter over them.
 * @returns The context, the dispatch spy, the stored documents and the adapter.
 * @example
 * const { transfer } = setup();
 */
function setup() {
  const dice = buildDiceSettingsDoc("w1", { mode: "success_count", direction: "low_wins", channel_overrides: { chan1: { mode: "success_count", direction: "high_wins" }, chan2: { mode: "total", direction: "low_wins" } }, sound: "snd-1" }, "dice1");
  const chat = buildChatSettingsDoc("w1", chatEngine(), "chat1");
  const registry = buildResourceRegistryDoc("w1", { gold: { name: "Gold", order: 0, binding: { kind: "mirror", value: 0 } } }, "rr1");
  const gradation = buildLightGradationDoc("w1", undefined, "lg1");
  const modes = buildVisionModesDoc("w1", undefined, "vm1");
  const worldSettings = buildWorldSettingsDoc(
    "w1",
    {
      scene: { movementRestriction: "revealed", fog: true, partialCellLeniency: false },
      pathfinding: { diagonalRule: "alternating" },
      animation: { easing: "linear" },
      ownerTokenControls: { vision: true },
      combat: { effectCleanup: true },
      audio: { spatial: true, occlusion: "walls", throughWallGain: 0.4, musicStartGain: null, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null },
      session: { paused: true, message: "Back soon", pauseAudio: true },
      activeScene: "s1",
    },
    "ws1",
  );
  const sceneOne = buildSceneDoc(
    "w1",
    {
      grid: { kind: "hex", size: 80, distance: null },
      padding: 1,
      wallsVisible: false,
      backgroundAudio: [{ kind: "sound", asset: "snd1", gain: 0.5 }],
      vision: { losRestriction: null, fog: true, observerVision: null, movementRestriction: null, movementModel: null, fogPooling: null },
    },
    "s1",
  );
  const sceneTwo = buildSceneDoc("w1", { vision: { losRestriction: null, fog: false, observerVision: null, movementRestriction: null, movementModel: null, fogPooling: null } }, "s2");
  const moduleSettings = envelope("w1", "module-settings", null, { "mod-a": { flag: true }, "mod-z": { x: 1 } }, "ms1", {}, null);
  const docs: WireDocument[] = [worldSettings, dice, chat, registry, gradation, modes, sceneOne, sceneTwo, moduleSettings];
  const documents = new DocumentStore();
  documents.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: docs.map((doc) => ({ op: "create" as const, doc })) });
  const contributions = new ContributionRegistry();
  contributions.contribute(
    {
      id: "flag",
      contract: SETTINGS_SECTION_CONTRACT,
      component: MockSection,
      props: { label: "Flag", field: { kind: "toggle", get: () => false, set: () => {} } },
      settingsSection: { labelKey: "Flag", scope: "world" },
    },
    { module: "mod-a" },
  );
  const dispatchIntent = vi.fn();
  // An import waits for the server's answer; the spy records it beside the fire-and-forget writes.
  const commitIntent = vi.fn(async (ops: WireOperation[]): Promise<boolean | null> => {
    dispatchIntent(ops);
    return true;
  });
  const notify = vi.fn(() => ({ dismiss: () => {} }));
  const map = setAppContextForTest({
    role: "gm",
    world: "w1",
    documents,
    dispatchIntent,
    commitIntent,
    notify,
    t: (key: string) => key,
    contributions,
    activeModuleManifests: () => [manifest("mod-a", "1.2.0")],
  });
  const ctx = map.get(__APP_CONTEXT_KEY__) as AppContext;
  return { ctx, dispatchIntent, commitIntent, notify, docs: { dice, chat, registry, gradation, modes }, transfer: createWorldSettingsTransfer(ctx) };
}

/** Builds a world settings file around the given contents.
 * @param core The file's core keys.
 * @param modules The file's module slices.
 * @returns The file.
 * @example
 * fileOf({ "scene.fog": false });
 */
function fileOf(core: Record<string, unknown>, modules: SettingsFile["modules"] = {}): SettingsFile {
  return { format: "shadowcat-settings", formatVersion: 1, scope: "world", core, modules };
}

/** Every Update operation the spy was called with, in call order.
 * @param spy The dispatch spy.
 * @returns The Update operations.
 * @example
 * updatesOf(vi.fn());
 */
function updatesOf(spy: ReturnType<typeof vi.fn>): Extract<WireOperation, { op: "update" }>[] {
  return (spy.mock.calls as WireOperation[][][]).flatMap((call) => call[0]).filter((op): op is Extract<WireOperation, { op: "update" }> => op.op === "update");
}

/** The changes written to one document across every Update.
 * @param spy The dispatch spy.
 * @param docId The document's id.
 * @returns The changes, in write order.
 * @example
 * changesTo(vi.fn(), "ws1");
 */
function changesTo(spy: ReturnType<typeof vi.fn>, docId: string): Change[] {
  return updatesOf(spy)
    .filter((op) => op.doc_id === docId)
    .flatMap((op) => op.changes as Change[]);
}

describe("world settings export", () => {
  it("exports the stored settings of every page under the contract's keys", async () => {
    const { transfer, docs } = setup();
    const file = await transfer.exportFile();
    expect(file.format).toBe("shadowcat-settings");
    expect(file.scope).toBe("world");
    expect(file.core["scene.movementRestriction"]).toBe("revealed");
    expect(file.core["scene.fog"]).toBe(true);
    expect(file.core["scene.partialCellLeniency"]).toBe(false);
    expect(file.core["pathfinding.diagonalRule"]).toBe("alternating");
    expect(file.core["animation.easing"]).toBe("linear");
    expect(file.core["ownerTokenControls.vision"]).toBe(true);
    expect(file.core.combat).toEqual({ effectCleanup: true });
    expect(file.core.audio).toEqual({ spatial: true, occlusion: "walls", throughWallGain: 0.4, musicStartGain: null, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null });
    expect(file.core["session.pauseAudio"]).toBe(true);
    expect(file.core["dice-settings"]).toEqual(docs.dice.engine);
    expect(file.core["chat-settings"]).toEqual(chatEngine());
    expect(file.core["resource-registry"]).toEqual((docs.registry.engine as { resources: unknown }).resources);
    expect(file.core["light-gradation"]).toEqual((docs.gradation.engine as { bands: unknown }).bands);
    expect(file.core["vision-modes"]).toEqual((docs.modes.engine as { modes: unknown }).modes);
    const scenes = file.core.scenes as Record<string, unknown>;
    expect(Object.keys(scenes).sort()).toEqual(["s1", "s2"]);
    expect(scenes.s1).toMatchObject({
      grid: { kind: "hex", size: 80, distance: null },
      padding: 1,
      wallsVisible: false,
      vision: { fog: true },
    });
  });

  it("exports a scene's background audio list", async () => {
    const { transfer } = setup();
    const file = await transfer.exportFile();
    const scenes = file.core.scenes as Record<string, { backgroundAudio?: unknown }>;
    expect(scenes.s1.backgroundAudio).toEqual([{ kind: "sound", asset: "snd1", gain: 0.5 }]);
  });

  it("leaves out a leaf that is not stored", async () => {
    const { transfer } = setup();
    const file = await transfer.exportFile();
    expect(file.core).not.toHaveProperty("animation.speedCellsPerSec");
    expect(file.core).not.toHaveProperty("ownerTokenControls.movement");
    expect(file.core).not.toHaveProperty("scene.lightMode");
  });

  it("never exports the session's paused flag and message or the active scene", async () => {
    const { transfer } = setup();
    const file = await transfer.exportFile();
    const keys = Object.keys(file.core);
    expect(keys).not.toContain("session");
    expect(keys).not.toContain("session.paused");
    expect(keys).not.toContain("session.message");
    expect(keys).not.toContain("activeScene");
    expect(JSON.stringify(file)).not.toContain("Back soon");
  });

  it("exports a module's world slice as stored with its version, also when the module is not active", async () => {
    const { transfer } = setup();
    const file = await transfer.exportFile();
    expect(file.modules["mod-a"]).toEqual({ version: "1.2.0", values: { flag: true } });
    expect(file.modules["mod-z"]).toEqual({ version: null, values: { x: 1 } });
  });

  it("names the file shadowcat-world-settings.json", () => {
    const { transfer } = setup();
    expect(transfer.scope).toBe("world");
    expect(transfer.fileName()).toBe("shadowcat-world-settings.json");
  });
});

describe("world settings import", () => {
  it("writes one Update per document touched, one change per key, with the stored value as the pre-image", async () => {
    const { transfer, dispatchIntent } = setup();
    await transfer.importFile(
      fileOf({
        "scene.movementRestriction": "unrestricted",
        "scene.fog": false,
        "pathfinding.diagonalRule": "manhattan",
        "chat-settings": { hyperlinks: false },
      }),
    );
    const updates = updatesOf(dispatchIntent);
    expect(updates.map((op) => op.doc_id).sort()).toEqual(["chat1", "ws1"]);
    expect(changesTo(dispatchIntent, "ws1")).toHaveLength(3);
    expect(changesTo(dispatchIntent, "ws1")).toEqual(
      expect.arrayContaining([
        { path: "/engine/scene/movementRestriction", old: "revealed", new: "unrestricted" },
        { path: "/engine/scene/fog", old: true, new: false },
        { path: "/engine/pathfinding/diagonalRule", old: "alternating", new: "manhattan" },
      ]),
    );
    expect(changesTo(dispatchIntent, "chat1")).toEqual([{ path: "/engine/hyperlinks", old: true, new: false }]);
  });

  it("sends the whole import as one change, and reports a refused one instead of its summary", async () => {
    const { transfer, commitIntent, notify } = setup();
    const file = fileOf({ "scene.fog": false, "chat-settings": { hyperlinks: false } });
    expect(await transfer.importFile(file)).not.toBeNull();
    expect(commitIntent).toHaveBeenCalledTimes(1);
    expect(commitIntent.mock.calls[0][0]).toHaveLength(2);
    expect(notify).not.toHaveBeenCalled();
    commitIntent.mockResolvedValueOnce(false);
    expect(await transfer.importFile(file)).toBeNull();
    expect(notify).toHaveBeenCalledWith("ui.settingsImportFailed", "error");
  });

  it("writes each leaf at the pointer its editor uses", async () => {
    const { transfer, dispatchIntent } = setup();
    await transfer.importFile(
      fileOf({
        "scene.movementRestriction": "visible",
        "ownerTokenControls.vision": false,
        combat: { effectCleanup: false },
        audio: { spatial: false, occlusion: "none", throughWallGain: 0.1, musicStartGain: null, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null },
      }),
    );
    const changes = changesTo(dispatchIntent, "ws1");
    expect(changes).toEqual(
      expect.arrayContaining([
        { path: "/engine/scene/movementRestriction", old: "revealed", new: "visible" },
        { path: "/engine/ownerTokenControls/vision", old: true, new: false },
        { path: "/engine/combat", old: { effectCleanup: true }, new: { effectCleanup: false } },
        { path: "/engine/audio", old: { spatial: true, occlusion: "walls", throughWallGain: 0.4, musicStartGain: null, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null }, new: { spatial: false, occlusion: "none", throughWallGain: 0.1, musicStartGain: null, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null } },
      ]),
    );
  });

  it("writes the session whole, keeping paused and message and setting pauseAudio", async () => {
    const { transfer, dispatchIntent } = setup();
    await transfer.importFile(fileOf({ "session.pauseAudio": false }));
    expect(changesTo(dispatchIntent, "ws1")).toEqual([
      {
        path: "/engine/session",
        old: { paused: true, message: "Back soon", pauseAudio: true },
        new: { paused: true, message: "Back soon", pauseAudio: false },
      },
    ]);
  });

  it("writes a scenes entry onto the scene with that id", async () => {
    const { transfer, dispatchIntent } = setup();
    await transfer.importFile(fileOf({ scenes: { s1: { wallsVisible: true, padding: 3 } } }));
    expect(changesTo(dispatchIntent, "s1")).toEqual(
      expect.arrayContaining([
        { path: "/engine/wallsVisible", old: false, new: true },
        { path: "/engine/padding", old: 1, new: 3 },
      ]),
    );
    expect(changesTo(dispatchIntent, "s2")).toEqual([]);
  });

  it("writes a scene's background audio list from the file", async () => {
    const { transfer, dispatchIntent } = setup();
    const list = [{ kind: "playlist", playlist: "pl1", gain: 0.3 }];
    await transfer.importFile(fileOf({ scenes: { s1: { backgroundAudio: list } } }));
    expect(changesTo(dispatchIntent, "s1")).toEqual([
      { path: "/engine/backgroundAudio", old: [{ kind: "sound", asset: "snd1", gain: 0.5 }], new: list },
    ]);
  });

  it("lists a scene this world lacks as unused with reason not-present and writes nothing for it", async () => {
    const { transfer, dispatchIntent } = setup();
    const plan = await transfer.importFile(fileOf({ scenes: { "scene-elsewhere": { padding: 2 } } }));
    expect(plan?.unused).toContainEqual(expect.objectContaining({ moduleId: "scene:scene-elsewhere", reason: "not-present" }));
    expect(dispatchIntent).not.toHaveBeenCalled();
  });

  it("skips a value whose type does not match the stored setting", async () => {
    const { transfer, dispatchIntent } = setup();
    const plan = await transfer.importFile(fileOf({ "animation.speedCellsPerSec": "fast" }));
    expect(plan?.skipped).toContainEqual({ moduleId: "core", key: "animation.speedCellsPerSec", reason: "invalid" });
    expect(dispatchIntent).not.toHaveBeenCalled();
  });

  it("replaces only what the file holds", async () => {
    const { transfer, dispatchIntent } = setup();
    await transfer.importFile(fileOf({ "scene.fog": false }));
    expect(updatesOf(dispatchIntent).map((op) => op.doc_id)).toEqual(["ws1"]);
    expect(changesTo(dispatchIntent, "ws1")).toEqual([{ path: "/engine/scene/fog", old: true, new: false }]);
  });

  it("keeps a module slice of a module that is not active unused and writes its slice as it is", async () => {
    const { transfer, dispatchIntent } = setup();
    const plan = await transfer.importFile(fileOf({}, { "mod-y": { version: "2.0.0", values: { x: 1 } } }));
    expect(plan?.unused).toContainEqual(expect.objectContaining({ moduleId: "mod-y", reason: "not-installed" }));
    expect(changesTo(dispatchIntent, "ms1")).toEqual([{ path: "/system/mod-y", old: null, new: { x: 1 } }]);
  });
});

describe("world settings reset", () => {
  it("resets each setting exactly as its editor's own reset does", async () => {
    const { transfer, dispatchIntent } = setup();
    await transfer.resetAll();
    expect(changesTo(dispatchIntent, "ws1")).toEqual(
      expect.arrayContaining([
        { path: "/engine/scene/movementRestriction", old: "revealed", new: null },
        { path: "/engine/animation/easing", old: "linear", new: null },
        { path: "/engine/ownerTokenControls/vision", old: true, new: null },
        { path: "/engine/combat", old: { effectCleanup: true }, new: null },
        {
          path: "/engine/audio",
          old: { spatial: true, occlusion: "walls", throughWallGain: 0.4, musicStartGain: null, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null },
          new: { spatial: null, occlusion: null, throughWallGain: null, musicStartGain: null, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null },
        },
        {
          path: "/engine/session",
          old: { paused: true, message: "Back soon", pauseAudio: true },
          new: { paused: true, message: "Back soon", pauseAudio: false },
        },
      ]),
    );
    expect(changesTo(dispatchIntent, "chat1")).toEqual(
      expect.arrayContaining([
        { path: "/engine/hyperlinks", old: true, new: null },
        { path: "/engine/link_previews", old: false, new: null },
      ]),
    );
    expect(changesTo(dispatchIntent, "dice1")).toEqual(expect.arrayContaining([{ path: "/engine/sound", old: "snd-1", new: null }]));
    expect(changesTo(dispatchIntent, "s1")).toEqual(expect.arrayContaining([{ path: "/engine/vision/fog", old: true, new: null }]));
    expect(changesTo(dispatchIntent, "ms1")).toEqual(expect.arrayContaining([{ path: "/system/mod-a/flag", old: true, new: null, remove: true }]));
  });

  it("the Dice page's reset also clears every per-channel override and returns the roll mode to the engine default", async () => {
    const { transfer, dispatchIntent } = setup();
    await transfer.resetSection("dice");
    expect(changesTo(dispatchIntent, "dice1")).toEqual(
      expect.arrayContaining([
        { path: "/engine/sound", old: "snd-1", new: null },
        {
          path: "/engine/channel_overrides",
          old: { chan1: { mode: "success_count", direction: "high_wins" }, chan2: { mode: "total", direction: "low_wins" } },
          new: {},
        },
        { path: "/engine/mode", old: "success_count", new: "total" },
      ]),
    );
    expect([...new Set(updatesOf(dispatchIntent).map((op) => op.doc_id))]).toEqual(["dice1"]);
  });

  it("leaves the registries, the dice direction, and the grid kind and size as they are", async () => {
    const { transfer, dispatchIntent } = setup();
    await transfer.resetAll();
    const touched = updatesOf(dispatchIntent).map((op) => op.doc_id);
    for (const id of ["rr1", "lg1", "vm1"]) expect(touched).not.toContain(id);
    const paths = updatesOf(dispatchIntent).flatMap((op) => (op.changes as Change[]).map((change) => change.path));
    for (const path of ["/engine/direction", "/engine/grid", "/engine/grid/kind", "/engine/grid/size"]) {
      expect(paths).not.toContain(path);
    }
  });

  it("resets a scene's background audio list to the empty list, never null", async () => {
    const { transfer, dispatchIntent } = setup();
    await transfer.resetAll();
    expect(changesTo(dispatchIntent, "s1")).toEqual(
      expect.arrayContaining([{ path: "/engine/backgroundAudio", old: [{ kind: "sound", asset: "snd1", gain: 0.5 }], new: [] }]),
    );
    expect(changesTo(dispatchIntent, "s2").map((c) => c.path)).not.toContain("/engine/backgroundAudio");
  });

  it("resetSection resets only that page's settings", async () => {
    const { transfer, dispatchIntent } = setup();
    await transfer.resetSection("chat");
    expect([...new Set(updatesOf(dispatchIntent).map((op) => op.doc_id))]).toEqual(["chat1"]);
    expect(changesTo(dispatchIntent, "chat1")).toEqual(expect.arrayContaining([
      { path: "/engine/hyperlinks", old: true, new: null },
      { path: "/engine/markdown", old: true, new: null },
      { path: "/engine/html", old: false, new: null },
      { path: "/engine/emails", old: true, new: null },
    ]));
  });

  it("resetSection on the movement page clears the partial cell switch", async () => {
    const { transfer, dispatchIntent } = setup();
    await transfer.resetSection("movement");
    expect(changesTo(dispatchIntent, "ws1")).toEqual(expect.arrayContaining([{ path: "/engine/scene/partialCellLeniency", old: false, new: null }]));
  });

  it("canResetSection is true for a built-in page and for a module page holding a world row", () => {
    const { transfer } = setup();
    for (const page of ["movement", "tokens", "vision", "lighting", "combat", "dice", "chat", "audio", "scene"]) {
      expect(transfer.canResetSection(page), page).toBe(true);
    }
    expect(transfer.canResetSection("module:mod-a")).toBe(true);
  });
});

describe("scene page reset in the panel", () => {
  /** Opens the world settings panel on its Scene page, showing the scene `shown`.
   * @param shown The id of the scene to pick in the page's scene picker.
   * @returns The dispatch spy.
   * @example
   * const dispatchIntent = await openScenePage("s2");
   */
  async function openScenePage(shown: string): Promise<ReturnType<typeof vi.fn>> {
    const { ctx, dispatchIntent } = setup();
    render(DialogHost);
    const { container } = render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: ctx.documents, dispatchIntent }) });
    await fireEvent.click(container.querySelector("[data-category='scene']")!);
    await pickOption(screen.getByLabelText(/^gameSettings\.scene\.pick(: .*)?$/), { value: shown });
    return dispatchIntent;
  }

  it("Reset section resets only the scene the page shows", async () => {
    const dispatchIntent = await openScenePage("s2");
    await fireEvent.click(screen.getByTestId("settings-reset-section"));
    await fireEvent.click(await screen.findByTestId("confirm-dialog-confirm"));
    await vi.waitFor(() => expect(changesTo(dispatchIntent, "s2")).toEqual(expect.arrayContaining([{ path: "/engine/vision/fog", old: false, new: null }])));
    expect(changesTo(dispatchIntent, "s1")).toEqual([]);
  });
});
