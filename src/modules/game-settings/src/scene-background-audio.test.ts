import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import {
  DocumentStore,
  buildSceneDoc,
  type WireDocument,
  type WireOperation,
  type WireSearchHit,
} from "@shadowcat/core";
import { listAssets } from "@shadowcat/core";
import GameSettingsPanel from "./GameSettingsPanel.svelte";
import { buildWorldSettingsDoc } from "@shadowcat/core/test";

// Suppress listAssets fetch: GameSettingsPanel's dice-sound-picker $effect calls listAssets
// unconditionally on mount, which hits /api/... in jsdom (EmissionEditor.test.ts precedent).
vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return {
    ...actual,
    listAssets: vi.fn().mockResolvedValue([{ id: "snd1", original_name: "rain.ogg", content_type: "audio/ogg" }]),
  };
});

function gmStoreWith(...docs: WireDocument[]) {
  const s = new DocumentStore();
  s.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: docs.map((doc) => ({ op: "create", doc })) });
  return s;
}

function playlistHit(id: string, name: string): WireSearchHit {
  return {
    document: {
      id,
      scope: { kind: "world", world_id: "w1" },
      doc_type: "playlist",
      schema_version: 1,
      name,
      source: null,
      owner: null,
      permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
      embedded: {},
      parent_id: null,
      engine: { tracks: [], mode: "sequential", channel: "music", fadeMs: 0 },
      system: {},
      created_at: 0,
      updated_at: 0,
    } as WireDocument,
    snippet: "",
    score: 1,
  } as WireSearchHit;
}

/** The one `update` op that sets the scene's list from `old` to `next`. */
function listUpdate(old: unknown, next: unknown) {
  return [{ op: "update", doc_id: "scene1", changes: [{ path: "/engine/backgroundAudio", old, new: next }] }];
}

/** A store-backed `dispatchIntent` so a later edit reads the earlier edit's stored list. */
function applying(documents: DocumentStore) {
  let seq = 1;
  return vi.fn().mockImplementation((ops: WireOperation[]) => {
    const updates = ops.filter((op): op is Extract<WireOperation, { op: "update" }> => op.op === "update");
    if (updates.length > 0) documents.applyCommand({ seq: ++seq, world_id: "w1", author: "a", ts: 0, ops: updates });
  });
}

describe("scene background audio list", () => {
  it("typing a query searches playlists; clicking a hit appends the playlist at full volume with the real pre-image", async () => {
    const dispatchIntent = vi.fn();
    const searchDocuments = vi.fn().mockImplementation((_q, _o, onUpdate) => {
      onUpdate([playlistHit("pl1", "Tavern Loop")]);
      return Promise.resolve({ unsubscribe: () => {} });
    });
    const scene = buildSceneDoc("w1", {}, "scene1");
    const ws = buildWorldSettingsDoc("w1", { activeScene: "scene1" }, "ws1");
    render(GameSettingsPanel, {
      context: setAppContextForTest({
        role: "gm",
        world: "w1",
        documents: gmStoreWith(scene, ws),
        dispatchIntent,
        searchDocuments: searchDocuments as never,
      }),
    });

    await fireEvent.input(screen.getByLabelText("gameSettings.scene.backgroundAudioSearch"), { target: { value: "tav" } });
    await waitFor(() =>
      expect(searchDocuments).toHaveBeenCalledWith("tav", expect.objectContaining({ docTypes: ["playlist"] }), expect.anything()),
    );
    await fireEvent.click(await screen.findByRole("button", { name: "Tavern Loop" }));
    expect(dispatchIntent).toHaveBeenCalledWith(listUpdate([], [{ kind: "playlist", playlist: "pl1", gain: 1 }]));
  });

  it("Add sound opens the audio picker for several files and appends only the ones not on the list", async () => {
    const existing = { kind: "sound", asset: "snd1", gain: 0.5 } as const;
    const scene = buildSceneDoc("w1", { backgroundAudio: [existing] }, "scene1");
    const ws = buildWorldSettingsDoc("w1", { activeScene: "scene1" }, "ws1");
    const dispatchIntent = vi.fn();
    const pickAsset = vi.fn().mockResolvedValue(["snd1", "snd2"]);
    render(GameSettingsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(scene, ws), dispatchIntent, pickAsset: pickAsset as never }),
    });

    await fireEvent.click(screen.getByRole("button", { name: "gameSettings.scene.backgroundAudioAddSound" }));
    await waitFor(() => expect(dispatchIntent).toHaveBeenCalled());
    expect(pickAsset).toHaveBeenCalledWith({ kind: "audio", multiple: true });
    expect(dispatchIntent).toHaveBeenCalledWith(listUpdate([existing], [existing, { kind: "sound", asset: "snd2", gain: 1 }]));
  });

  it("each item shows its name, not its id, and a volume in percent", async () => {
    const scene = buildSceneDoc(
      "w1",
      { backgroundAudio: [{ kind: "sound", asset: "snd1", gain: 0.4 }, { kind: "playlist", playlist: "pl1", gain: 1 }] },
      "scene1",
    );
    const ws = buildWorldSettingsDoc("w1", { activeScene: "scene1" }, "ws1");
    const playlist = playlistHit("pl1", "Tavern Loop").document;
    render(GameSettingsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(scene, ws, playlist) }),
    });

    expect(await screen.findByText("rain.ogg")).toBeTruthy();
    expect(screen.getByText("Tavern Loop")).toBeTruthy();
    expect(screen.getByText("40%")).toBeTruthy();
    expect(screen.queryByText("snd1")).toBeNull();
  });

  it("an item's slider writes its volume and Remove drops it, each with the stored list as the pre-image", async () => {
    const sound = { kind: "sound", asset: "snd1", gain: 1 } as const;
    const list = [sound, { kind: "playlist", playlist: "pl1", gain: 0.6 } as const];
    const scene = buildSceneDoc("w1", { backgroundAudio: list }, "scene1");
    const ws = buildWorldSettingsDoc("w1", { activeScene: "scene1" }, "ws1");
    const documents = gmStoreWith(scene, ws);
    const dispatchIntent = applying(documents);
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents, dispatchIntent }) });

    await fireEvent.change((await screen.findAllByLabelText("gameSettings.scene.backgroundAudioGain"))[0], { target: { value: "0.4" } });
    const louder = [{ ...sound, gain: 0.4 }, list[1]];
    expect(dispatchIntent).toHaveBeenCalledWith(listUpdate(list, louder));

    await fireEvent.click(screen.getAllByRole("button", { name: "gameSettings.scene.backgroundAudioRemove" })[0]);
    expect(dispatchIntent).toHaveBeenCalledWith(listUpdate(louder, [list[1]]));
  });
});

describe("scene background audio item names", () => {
  const renderOneSound = () => {
    const scene = buildSceneDoc("w1", { backgroundAudio: [{ kind: "sound", asset: "snd1", gain: 1 }] }, "scene1");
    const ws = buildWorldSettingsDoc("w1", { activeScene: "scene1" }, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(scene, ws) }) });
  };

  it("a sound is not called missing while the asset list has not loaded", async () => {
    const listing = vi.mocked(listAssets);
    listing.mockReturnValue(new Promise(() => undefined));
    try {
      renderOneSound();
      await waitFor(() => expect(listing).toHaveBeenCalled());
      expect(screen.queryByText("gameSettings.scene.backgroundAudioMissing")).toBeNull();
    } finally {
      listing.mockResolvedValue([{ id: "snd1", original_name: "rain.ogg", content_type: "audio/ogg" }] as never);
    }
  });

  it("a sound reads missing once the asset list has loaded without it", async () => {
    const listing = vi.mocked(listAssets);
    listing.mockResolvedValue([] as never);
    try {
      renderOneSound();
      expect(await screen.findByText("gameSettings.scene.backgroundAudioMissing")).toBeTruthy();
    } finally {
      listing.mockResolvedValue([{ id: "snd1", original_name: "rain.ogg", content_type: "audio/ogg" }] as never);
    }
  });
});

describe("scene background audio item names after an upload", () => {
  const addSoundWhileTheListReloads = async (reload: () => Promise<never>) => {
    const listing = vi.mocked(listAssets);
    const first = [{ id: "snd1", original_name: "rain.ogg", content_type: "audio/ogg" }];
    let reloading = false;
    listing.mockImplementation(() => (reloading ? reload() : Promise.resolve(first as never)));
    const scene = buildSceneDoc("w1", { backgroundAudio: [{ kind: "sound", asset: "snd1", gain: 1 }] }, "scene1");
    const ws = buildWorldSettingsDoc("w1", { activeScene: "scene1" }, "ws1");
    const documents = gmStoreWith(scene, ws);
    const pickAsset = vi.fn().mockResolvedValue(["snd2"]);
    render(GameSettingsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents, dispatchIntent: applying(documents), pickAsset: pickAsset as never }),
    });
    expect(await screen.findByText("rain.ogg")).toBeTruthy();
    const loads = listing.mock.calls.length;
    reloading = true;
    await fireEvent.click(screen.getByRole("button", { name: "gameSettings.scene.backgroundAudioAddSound" }));
    await waitFor(() => expect(screen.getAllByRole("button", { name: "gameSettings.scene.backgroundAudioRemove" })).toHaveLength(2));
    await waitFor(() => expect(listing.mock.calls.length).toBeGreaterThan(loads));
    listing.mockResolvedValue([{ id: "snd1", original_name: "rain.ogg", content_type: "audio/ogg" }] as never);
  };

  it("a sound just added does not read missing while the asset list is fetched again", async () => {
    await addSoundWhileTheListReloads(() => new Promise(() => undefined));
    expect(screen.queryByText("gameSettings.scene.backgroundAudioMissing")).toBeNull();
  });

  it("a sound just added does not read missing after that fetch failed", async () => {
    await addSoundWhileTheListReloads(() => Promise.reject(new Error("offline")));
    expect(screen.queryByText("gameSettings.scene.backgroundAudioMissing")).toBeNull();
  });
});

describe("scene background audio heading", () => {
  it("the title is a level-4 heading, one level below the page's level-3 title", () => {
    const scene = buildSceneDoc("w1", {}, "scene1");
    const ws = buildWorldSettingsDoc("w1", { activeScene: "scene1" }, "ws1");
    render(GameSettingsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(scene, ws) }),
    });
    expect(screen.getByRole("heading", { level: 2, name: "gameSettings.title" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "All settings" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 4, name: "gameSettings.scene.backgroundAudioTitle" })).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 5 })).toBeNull();
  });
});
