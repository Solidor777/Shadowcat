import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/svelte";
import {
  DocumentStore,
  buildPlaylistDoc,
  type AudioApi,
  type AudioStateEngine,
  type PlayingTrack,
  type WireDocument,
} from "@shadowcat/core";
import { pickOption, readOptions, setAppContextForTest } from "@shadowcat/ui-kit/test";
import { gainToSliderPosition, sliderPositionToGain } from "@shadowcat/audio";
import AudioPanel from "./AudioPanel.svelte";

/** The asset id the playing-track naming test plays. */
const ASSET_ID = "asset-9";

function track(id: string, over: Partial<PlayingTrack> = {}): PlayingTrack {
  return {
    id,
    playlist: "pl1",
    trackIndex: 0,
    asset: "asset-1",
    channel: "music",
    gain: 1,
    loop: false,
    synced: false,
    startedAt: 0,
    pausedAt: null,
    sessionPaused: false,
    ...over,
  };
}

function audioStateDoc(playing: PlayingTrack[]): WireDocument {
  return {
    id: "as1",
    scope: { kind: "world", world_id: "w1" },
    doc_type: "audio-state",
    schema_version: 1,
    name: null,
    source: null,
    owner: null,
    permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
    embedded: {},
    parent_id: null,
    engine: { playing, shuffleSeed: 0 } satisfies AudioStateEngine as unknown,
    system: {},
    created_at: 0,
    updated_at: 0,
  } as WireDocument;
}

function storeWith(...docs: WireDocument[]) {
  const s = new DocumentStore();
  if (docs.length > 0) {
    s.applyCommand({
      seq: 1,
      world_id: "w1",
      author: "u",
      ts: 0,
      ops: docs.map((doc) => ({ op: "create" as const, doc })),
    });
  }
  return s;
}

function audioFixture(over: Partial<AudioApi> = {}): AudioApi {
  return {
    channels: {
      master: { gain: 1, muted: false },
      music: { gain: 1, muted: false },
      ambience: { gain: 1, muted: false },
      sfx: { gain: 1, muted: false },
      ui: { gain: 1, muted: false },
    },
    setChannel: vi.fn(),
    sounds: {},
    setSound: vi.fn(),
    recent: [],
    recentSize: 5,
    setRecentSize: vi.fn(),
    unlock: vi.fn().mockResolvedValue(undefined),
    duck: { addSource: () => ({ set: () => {} }), removeSource: () => {}, gain: 1, depth: 0.7, setDepth: () => {} },
    playOneShot: vi.fn(),
    serverNow: () => 10_000,
    transport: vi.fn(),
    listenAs: vi.fn(),
    ...over,
  } as unknown as AudioApi;
}

describe("AudioPanel channel rows", () => {
  it("lays every channel row out on the shared label-slider-mute grid", () => {
    const { container } = render(AudioPanel, {
      context: setAppContextForTest({ documents: storeWith(), role: "gm", audio: audioFixture() }),
    });
    const rows = container.querySelectorAll(".channel-row");
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      expect(row.querySelector(":scope > label.channel-label input[type=range]")).not.toBeNull();
      expect(row.querySelector(":scope > button")).not.toBeNull();
    }
  });
});

describe("AudioPanel channel values and listen-as", () => {
  it("shows each channel's volume as a percentage in the row's value column", () => {
    const audio = audioFixture({
      channels: {
        master: { gain: 1, muted: false },
        music: { gain: 0.5, muted: false },
        ambience: { gain: 0.25, muted: true },
        sfx: { gain: 0, muted: false },
        ui: { gain: 1, muted: false },
      },
    });
    const { container } = render(AudioPanel, { context: setAppContextForTest({ documents: storeWith(), role: "gm", audio }) });
    expect(screen.getByTestId("channel-value-music").textContent).toBe("50%");
    expect(screen.getByTestId("channel-value-ambience").textContent).toBe("25%");
    expect(screen.getByTestId("channel-value-sfx").textContent).toBe("0%");
    for (const row of container.querySelectorAll(".channel-row")) {
      expect(row.querySelector(":scope > output.channel-value")).not.toBeNull();
    }
  });

  it("wraps the GM listen-as picker in the shrinkable listen-as row", () => {
    const { container } = render(AudioPanel, { context: setAppContextForTest({ documents: storeWith(), role: "gm", audio: audioFixture() }) });
    expect(container.querySelector("label.listen-as [data-testid=audio-listen-as]")).not.toBeNull();
  });
});

describe("AudioPanel", () => {
  it("renders transport buttons for a GM and hides them for a player", () => {
    const documents = storeWith(audioStateDoc([track("e1")]));
    const { unmount } = render(AudioPanel, {
      context: setAppContextForTest({ role: "gm", documents, audio: audioFixture() }),
    });
    expect(screen.getByTestId("playing-pause")).toBeTruthy();
    expect(screen.getByTestId("playing-stop")).toBeTruthy();
    expect(screen.getByTestId("stop-all")).toBeTruthy();
    unmount();
    render(AudioPanel, {
      context: setAppContextForTest({ role: "player", documents, audio: audioFixture() }),
    });
    expect(screen.getByTestId("playing-row")).toBeTruthy();
    expect(screen.queryByTestId("playing-pause")).toBeNull();
    expect(screen.queryByTestId("playing-stop")).toBeNull();
    expect(screen.queryByTestId("stop-all")).toBeNull();
  });

  it("data-audio-playing counts only unpaused entries", () => {
    const { unmount } = render(AudioPanel, {
      context: setAppContextForTest({ role: "gm", documents: storeWith(), audio: audioFixture() }),
    });
    expect(screen.getByTestId("audio-panel").getAttribute("data-audio-playing")).toBe("0");
    unmount();

    render(AudioPanel, {
      context: setAppContextForTest({
        role: "gm",
        documents: storeWith(audioStateDoc([track("e1"), track("e2", { pausedAt: 5_000 })])),
        audio: audioFixture(),
      }),
    });
    // One live (unpaused) of two — a paused entry never raises the count.
    expect(screen.getByTestId("audio-panel").getAttribute("data-audio-playing")).toBe("1");
  });

  it("channel slider and mute call setChannel with the expected patches", async () => {
    const audio = audioFixture();
    render(AudioPanel, {
      context: setAppContextForTest({ role: "gm", documents: storeWith(), audio }),
    });
    // The slider position goes through the perceptual cubic taper: 0.5 of travel is 0.125 gain.
    await fireEvent.change(screen.getByTestId("channel-gain-music"), { target: { value: "0.5" } });
    expect(audio.setChannel).toHaveBeenCalledWith("music", { gain: 0.125 });
    await fireEvent.click(screen.getByTestId("channel-mute-sfx"));
    expect(audio.setChannel).toHaveBeenCalledWith("sfx", { muted: true });
  });

  it("the seek slider spans the stored track length in seconds, so the control reaches the last seconds of a long track", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: "asset-1", duration_ms: 1_200_000 }) });
    vi.stubGlobal("fetch", fetchMock);
    try {
      render(AudioPanel, {
        context: setAppContextForTest({
          role: "gm",
          documents: storeWith(audioStateDoc([track("e1")])),
          audio: audioFixture(),
        }),
      });
      await waitFor(() => expect(screen.getByTestId("playing-seek").getAttribute("max")).toBe("1200"));
      expect(fetchMock).toHaveBeenCalledWith("/api/assets/asset-1/meta");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("a playing track shows its playlist track name, then the asset's file name, never the asset id", async () => {
    const playlist = buildPlaylistDoc(
      "w1",
      "Weather",
      { tracks: [{ asset: "asset-1", name: "Rain loop", gain: 1, loop: false, synced: false }], mode: "sequential", channel: "music", fadeMs: 0 },
      { id: "pl1" },
    );
    const fetchMock = vi.fn(async (url: string) => ({
      ok: true,
      json: async () => ({ id: url.split("/")[3], original_name: `${url.split("/")[3]}.ogg`, duration_ms: 1000 }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      render(AudioPanel, {
        context: setAppContextForTest({
          role: "gm",
          documents: storeWith(playlist, audioStateDoc([track("e1"), track("e2", { playlist: null, asset: ASSET_ID })])),
          audio: audioFixture(),
        }),
      });
      expect(await screen.findByText("Rain loop")).toBeTruthy();
      expect(await screen.findByText(`${ASSET_ID}.ogg`)).toBeTruthy();
      expect(screen.queryByText(ASSET_ID)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("a playing track with no playlist name and no readable file name shows the untitled label, never the asset id", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    try {
      render(AudioPanel, {
        context: setAppContextForTest({
          role: "gm",
          documents: storeWith(audioStateDoc([track("e2", { playlist: null, asset: ASSET_ID })])),
          audio: audioFixture(),
        }),
      });
      expect(await screen.findByText("audio.untitledTrack")).toBeTruthy();
      expect(screen.queryByText(ASSET_ID)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("transport buttons send the expected ops; seek reports position_ms", async () => {
    const audio = audioFixture();
    render(AudioPanel, {
      context: setAppContextForTest({
        role: "gm",
        documents: storeWith(audioStateDoc([track("e1")])),
        audio,
      }),
    });
    await fireEvent.click(screen.getByTestId("playing-pause"));
    expect(audio.transport).toHaveBeenCalledWith({ type: "pause", id: "e1" });
    await fireEvent.click(screen.getByTestId("playing-next"));
    expect(audio.transport).toHaveBeenCalledWith({ type: "next", id: "e1" });
    await fireEvent.change(screen.getByTestId("playing-seek"), { target: { value: "30" } });
    expect(audio.transport).toHaveBeenCalledWith({ type: "seek", id: "e1", position_ms: 30_000 });
    await fireEvent.click(screen.getByTestId("stop-all"));
    expect(audio.transport).toHaveBeenCalledWith({ type: "stop_all" });
  });

  it("Previous and Next work on a looping row and on a paused row", async () => {
    const audio = audioFixture();
    render(AudioPanel, {
      context: setAppContextForTest({
        role: "gm",
        documents: storeWith(audioStateDoc([track("loop1", { loop: true }), track("pause1", { pausedAt: 5 })])),
        audio,
      }),
    });
    const rows = screen.getAllByTestId("playing-row");
    expect(rows).toHaveLength(2);
    const [looping, paused] = rows;
    await fireEvent.click(within(looping).getByTestId("playing-next"));
    expect(audio.transport).toHaveBeenCalledWith({ type: "next", id: "loop1" });
    await fireEvent.click(within(paused).getByTestId("playing-prev"));
    expect(audio.transport).toHaveBeenCalledWith({ type: "prev", id: "pause1" });
  });

  it("the volume slider of a playing track sends set_gain on release, for a GM only, and follows another GM's change", async () => {
    const audio = audioFixture();
    const documents = storeWith(audioStateDoc([track("t1", { gain: 0.5 })]));
    const { unmount } = render(AudioPanel, { context: setAppContextForTest({ role: "gm", documents, audio }) });
    const slider = screen.getByTestId("playing-gain") as HTMLInputElement;
    expect(slider.closest("label")?.textContent).toContain("audio.nowGain");
    expect(Number(slider.value)).toBeCloseTo(gainToSliderPosition(0.5));
    await fireEvent.change(slider, { target: { value: "0.5" } });
    expect(audio.transport).toHaveBeenCalledWith({ type: "set_gain", id: "t1", gain: sliderPositionToGain(0.5) });
    documents.applyCommand({
      seq: 2,
      world_id: "w1",
      author: "u",
      ts: 0,
      ops: [{ op: "update", doc_id: "as1", changes: [{ path: "/engine/playing/0/gain", old: 0.5, new: 1 }] }],
    });
    await waitFor(() => expect(Number((screen.getByTestId("playing-gain") as HTMLInputElement).value)).toBeCloseTo(1));
    unmount();
    render(AudioPanel, { context: setAppContextForTest({ role: "player", documents, audio }) });
    expect(screen.queryByTestId("playing-gain")).toBeNull();
  });

  it("a GM's Default slider saves the track's volume to its playlist and moves the playing sound, and a direct play has none", async () => {
    const playlist = buildPlaylistDoc(
      "w1",
      "Weather",
      { tracks: [{ asset: "asset-1", name: "Rain", gain: 0.6, loop: false, synced: false }], mode: "sequential", channel: "music", fadeMs: 0 },
      { id: "pl1" },
    );
    const audio = audioFixture();
    const ops: unknown[] = [];
    const documents = storeWith(playlist, audioStateDoc([track("t1", { gain: 0.6 }), track("t2", { playlist: null, asset: "asset-2" })]));
    render(AudioPanel, { context: setAppContextForTest({ role: "gm", documents, audio, dispatchIntent: (o: unknown[]) => ops.push(...o) }) });
    const defaults = screen.getAllByTestId("playing-default-gain") as HTMLInputElement[];
    expect(defaults).toHaveLength(1);
    expect(Number(defaults[0].value)).toBeCloseTo(gainToSliderPosition(0.6));
    await fireEvent.change(defaults[0], { target: { value: "0.5" } });
    expect(ops).toEqual([
      expect.objectContaining({ op: "update", doc_id: "pl1", changes: [{ path: "/engine/tracks/0/gain", old: 0.6, new: sliderPositionToGain(0.5) }] }),
    ]);
    expect(audio.transport).toHaveBeenCalledWith({ type: "set_gain", id: "t1", gain: sliderPositionToGain(0.5) });
  });

  it("the Default slider keeps a background item's volume: the playing sound moves to the track's volume times the item's", async () => {
    const playlist = buildPlaylistDoc(
      "w1",
      "Weather",
      { tracks: [{ asset: "asset-1", name: "Rain", gain: 0.6, loop: false, synced: false }], mode: "sequential", channel: "ambience", fadeMs: 0 },
      { id: "pl1" },
    );
    const audio = audioFixture();
    const documents = storeWith(playlist, audioStateDoc([track("t1", { gain: 0.3, backgroundGain: 0.5, channel: "ambience" })]));
    render(AudioPanel, { context: setAppContextForTest({ role: "gm", documents, audio, dispatchIntent: () => undefined }) });
    await fireEvent.change(screen.getByTestId("playing-default-gain"), { target: { value: "0.5" } });
    expect(audio.transport).toHaveBeenCalledWith({ type: "set_gain", id: "t1", gain: sliderPositionToGain(0.5) * 0.5 });
  });

  it("the Default slider stays on the playing sound when its track moved within the playlist, and acts on it at its new place", async () => {
    const playlist = buildPlaylistDoc(
      "w1",
      "Weather",
      {
        tracks: [
          { asset: "asset-2", name: "Wind", gain: 0.4, loop: false, synced: false },
          { asset: "asset-1", name: "Rain", gain: 0.6, loop: false, synced: false },
        ],
        mode: "sequential",
        channel: "music",
        fadeMs: 0,
      },
      { id: "pl1" },
    );
    const documents = storeWith(playlist, audioStateDoc([track("t1", { gain: 0.6, trackIndex: 0, asset: "asset-1" })]));
    const ops: unknown[] = [];
    render(AudioPanel, { context: setAppContextForTest({ role: "gm", documents, audio: audioFixture(), dispatchIntent: (o: unknown[]) => ops.push(...o) }) });
    const slider = screen.getByTestId("playing-default-gain") as HTMLInputElement;
    expect(Number(slider.value)).toBeCloseTo(gainToSliderPosition(0.6));
    await fireEvent.change(slider, { target: { value: "0.5" } });
    expect(ops).toEqual([
      expect.objectContaining({ op: "update", doc_id: "pl1", changes: [{ path: "/engine/tracks/1/gain", old: 0.6, new: sliderPositionToGain(0.5) }] }),
    ]);
  });

  it("the Default slider is gone when the playing sound is no longer in its playlist", () => {
    const playlist = buildPlaylistDoc(
      "w1",
      "Weather",
      { tracks: [{ asset: "asset-2", name: "Wind", gain: 0.4, loop: false, synced: false }], mode: "sequential", channel: "music", fadeMs: 0 },
      { id: "pl1" },
    );
    const documents = storeWith(playlist, audioStateDoc([track("t1", { gain: 0.6, trackIndex: 0, asset: "asset-1" })]));
    render(AudioPanel, { context: setAppContextForTest({ role: "gm", documents, audio: audioFixture() }) });
    expect(screen.queryByTestId("playing-default-gain")).toBeNull();
  });

  it("the Now slider changes only the playback: it sends set_gain and never edits the playlist", async () => {
    const playlist = buildPlaylistDoc(
      "w1",
      "Weather",
      { tracks: [{ asset: "asset-1", name: "Rain", gain: 0.6, loop: false, synced: false }], mode: "sequential", channel: "music", fadeMs: 0 },
      { id: "pl1" },
    );
    const audio = audioFixture();
    const ops: unknown[] = [];
    render(AudioPanel, {
      context: setAppContextForTest({ role: "gm", documents: storeWith(playlist, audioStateDoc([track("t1", { gain: 0.6 })])), audio, dispatchIntent: (o: unknown[]) => ops.push(...o) }),
    });
    await fireEvent.change(screen.getByTestId("playing-gain"), { target: { value: "0.5" } });
    expect(audio.transport).toHaveBeenCalledWith({ type: "set_gain", id: "t1", gain: sliderPositionToGain(0.5) });
    expect(ops).toEqual([]);
  });

  it("every user gets an own volume slider, a mute and a reset per playing sound", async () => {
    const audio = audioFixture({ sounds: { "asset-1": { gain: 0.3 } } });
    render(AudioPanel, { context: setAppContextForTest({ role: "player", documents: storeWith(audioStateDoc([track("t1", { gain: 0.8 })])), audio }) });
    const own = screen.getByTestId("playing-own-gain") as HTMLInputElement;
    expect(Number(own.value)).toBeCloseTo(gainToSliderPosition(0.3));
    expect(screen.getByTestId("playing-own-gain-value").textContent).toBe("30%");
    await fireEvent.change(own, { target: { value: "0.5" } });
    expect(audio.setSound).toHaveBeenCalledWith("asset-1", { gain: sliderPositionToGain(0.5) });
    await fireEvent.click(screen.getByTestId("playing-own-mute"));
    expect(audio.setSound).toHaveBeenCalledWith("asset-1", { muted: true });
    await fireEvent.click(screen.getByTestId("playing-own-reset"));
    expect(audio.setSound).toHaveBeenCalledWith("asset-1", { gain: null });
    expect(screen.queryByTestId("playing-gain")).toBeNull();
    expect(screen.queryByTestId("playing-default-gain")).toBeNull();
  });

  it("without an own volume the slider shows the GM's volume, the reset is off, and a muted sound offers unmute", async () => {
    const audio = audioFixture({ sounds: { "asset-1": { muted: true } } });
    render(AudioPanel, { context: setAppContextForTest({ role: "player", documents: storeWith(audioStateDoc([track("t1", { gain: 0.8 })])), audio }) });
    expect(Number((screen.getByTestId("playing-own-gain") as HTMLInputElement).value)).toBeCloseTo(gainToSliderPosition(0.8));
    expect(screen.getByTestId("playing-own-gain-value").textContent).toBe("80%");
    expect((screen.getByTestId("playing-own-reset") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("playing-own-mute").getAttribute("aria-label")).toBe("audio.unmuteSound");
    await fireEvent.click(screen.getByTestId("playing-own-mute"));
    expect(audio.setSound).toHaveBeenCalledWith("asset-1", { muted: false });
  });

  it("the recently played menu lists sounds with own volume and replays one on this device only, and is hidden at size 0", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    try {
      const recent = [
        { asset: "fx-1", channel: "sfx" as const, gain: 0.7 },
        { asset: "t-2", channel: "music" as const, gain: 1 },
      ];
      const audio = audioFixture({ recent, sounds: { "fx-1": { gain: 0.2 } } });
      const { unmount } = render(AudioPanel, { context: setAppContextForTest({ role: "player", documents: storeWith(), audio }) });
      const rows = screen.getAllByTestId("recent-row");
      expect(rows.map((r) => r.getAttribute("data-recent-asset"))).toEqual(["fx-1", "t-2"]);
      expect(Number((screen.getAllByTestId("recent-own-gain")[0] as HTMLInputElement).value)).toBeCloseTo(gainToSliderPosition(0.2));
      expect(Number((screen.getAllByTestId("recent-own-gain")[1] as HTMLInputElement).value)).toBeCloseTo(gainToSliderPosition(1));
      await fireEvent.click(screen.getAllByTestId("recent-replay")[0]);
      expect(audio.playOneShot).toHaveBeenCalledWith("fx-1", { channel: "sfx", gain: 0.7 });
      expect(audio.transport).not.toHaveBeenCalled();
      unmount();
      render(AudioPanel, { context: setAppContextForTest({ role: "player", documents: storeWith(), audio: audioFixture({ recent, recentSize: 0 }) }) });
      expect(screen.queryByTestId("recent-row")).toBeNull();
      expect(screen.queryByText("audio.recent")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("live search sends docTypes: [playlist] and create dispatches a playlist document then opens its sheet", async () => {
    const searchDocuments = vi.fn().mockResolvedValue({ unsubscribe: () => {} });
    const calls: unknown[] = [];
    const openDocument = vi.fn();
    render(AudioPanel, {
      context: setAppContextForTest({
        role: "gm",
        world: "w1",
        documents: storeWith(),
        audio: audioFixture(),
        searchDocuments: searchDocuments as never,
        canCreate: () => true,
        canDelete: () => false,
        openDocument,
        dispatchIntent: (ops) => calls.push(ops),
      }),
    });
    await fireEvent.input(screen.getByTestId("playlists-search"), { target: { value: "tavern" } });
    await waitFor(() =>
      expect(searchDocuments).toHaveBeenCalledWith(
        "tavern",
        expect.objectContaining({ docTypes: ["playlist"] }),
        expect.anything(),
      ),
    );

    await fireEvent.input(screen.getByTestId("playlists-name"), { target: { value: "Tavern Loop" } });
    await fireEvent.click(screen.getByTestId("playlists-create"));
    expect(calls).toHaveLength(1);
    const [ops] = calls as [[{ op: string; doc: WireDocument }]];
    expect(ops[0].op).toBe("create");
    expect(ops[0].doc.doc_type).toBe("playlist");
    expect(ops[0].doc.name).toBe("Tavern Loop");
    expect(openDocument).toHaveBeenCalledWith({ docId: ops[0].doc.id });
  });

  it("hides create when canCreate is false and delete when canDelete is false", async () => {
    const searchDocuments = vi.fn().mockImplementation((_q, _o, onUpdate) => {
      onUpdate([
        {
          document: {
            id: "pl1",
            scope: { kind: "world", world_id: "w1" },
            doc_type: "playlist",
            schema_version: 1,
            name: "Tavern",
            source: null,
            owner: null,
            permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
            embedded: {},
            parent_id: null,
            engine: { tracks: [], mode: "sequential", channel: "music", fadeMs: 0 },
            system: {},
            created_at: 0,
            updated_at: 0,
          },
        },
      ]);
      return Promise.resolve({ unsubscribe: () => {} });
    });
    render(AudioPanel, {
      context: setAppContextForTest({
        role: "gm",
        documents: storeWith(),
        audio: audioFixture(),
        searchDocuments: searchDocuments as never,
        canCreate: () => false,
        canDelete: () => false,
      }),
    });
    await fireEvent.input(screen.getByTestId("playlists-search"), { target: { value: "tav" } });
    await screen.findByTestId("playlist-row");
    expect(screen.queryByTestId("playlists-create")).toBeNull();
    expect(screen.queryByTestId("playlist-delete")).toBeNull();
    // The Play and Open affordances are permission-independent for a GM.
    expect(screen.getByTestId("playlist-play")).toBeTruthy();
    expect(screen.getByTestId("playlist-open")).toBeTruthy();
  });

  it("a channel slider's handle sits at the inverse-curve position of the stored gain", () => {
    const audio = audioFixture({
      channels: {
        master: { gain: 1, muted: false },
        music: { gain: 0.125, muted: false },
        ambience: { gain: 1, muted: false },
        sfx: { gain: 1, muted: false },
        ui: { gain: 1, muted: false },
      },
    });
    render(AudioPanel, { context: setAppContextForTest({ role: "gm", documents: storeWith(), audio }) });
    expect(Number((screen.getByTestId("channel-gain-music") as HTMLInputElement).value)).toBeCloseTo(0.5, 5);
  });

  it("a soundboard playlist shows Play all, which plays the whole playlist; other modes keep Play", async () => {
    const playlistHit = (id: string, mode: string) => ({
      document: {
        id,
        scope: { kind: "world", world_id: "w1" },
        doc_type: "playlist",
        schema_version: 1,
        name: id,
        source: null,
        owner: null,
        permissions: { default: "observer", users: {}, property_overrides: {}, capabilities: { by_role: {}, by_user: {} }, gm_role: null },
        embedded: {},
        parent_id: null,
        engine: { tracks: [], mode, channel: "music", fadeMs: 0 },
        system: {},
        created_at: 0,
        updated_at: 0,
      },
    });
    const searchDocuments = vi.fn().mockImplementation((_q, _o, onUpdate) => {
      onUpdate([playlistHit("layers", "soundboard"), playlistHit("plain", "sequential")]);
      return Promise.resolve({ unsubscribe: () => {} });
    });
    const audio = audioFixture();
    render(AudioPanel, {
      context: setAppContextForTest({
        role: "gm",
        documents: storeWith(),
        audio,
        searchDocuments: searchDocuments as never,
        canCreate: () => false,
        canDelete: () => false,
      }),
    });
    await fireEvent.input(screen.getByTestId("playlists-search"), { target: { value: "x" } });
    await screen.findAllByTestId("playlist-row");
    expect(screen.getAllByTestId("playlist-play-all")).toHaveLength(1);
    expect(screen.getAllByTestId("playlist-play")).toHaveLength(1);
    await fireEvent.click(screen.getByTestId("playlist-play-all"));
    expect(audio.transport).toHaveBeenCalledWith({
      type: "play",
      playlist: "layers",
      asset: null,
      track_index: null,
      channel: null,
      gain: null,
      loop: null,
    });
  });

  it("channel sliders and mute icons re-render on an external channel-state change", async () => {
    // A fixture mirroring the shell wrapper's bridge (`AudioEngine.subscribe` behind a
    // createSubscriber): `channels` reads register the render effect, fired mutations re-run it.
    const { createSubscriber } = await import("svelte/reactivity");
    const listeners = new Set<() => void>();
    const state = {
      master: { gain: 1, muted: false },
      music: { gain: 1, muted: false },
      ambience: { gain: 1, muted: false },
      sfx: { gain: 1, muted: false },
      ui: { gain: 1, muted: false },
    };
    const bridge = createSubscriber((update) => {
      listeners.add(update);
      return () => listeners.delete(update);
    });
    const audio = {
      ...audioFixture(),
      get channels() {
        bridge();
        return state;
      },
    } as unknown as AudioApi;
    render(AudioPanel, {
      context: setAppContextForTest({ role: "gm", documents: storeWith(), audio }),
    });
    const mute = screen.getByTestId("channel-mute-sfx");
    const unmuted = mute.querySelector("svg")?.outerHTML;
    expect(unmuted).toBeTruthy();
    expect(mute.textContent?.trim()).toBe("");
    // An external change (another surface, the mirror restore) flips the state; the panel
    // must re-render without any action of its own.
    state.sfx = { gain: 1, muted: true };
    for (const fn of [...listeners]) fn();
    await waitFor(() => expect(mute.querySelector("svg")?.outerHTML).not.toBe(unmuted));
    expect(mute.querySelector("svg")).not.toBeNull();
  });

  it("the GM listen-as picker sends the selected token id, or null for follow-my-own", async () => {
    const tokenDoc = (id: string, name: string | null, scene: string | null): WireDocument =>
      ({
        ...audioStateDoc([]),
        id,
        doc_type: "token",
        name,
        parent_id: scene,
        engine: { x: 0, y: 0, w: 100, h: 100, rotation: 0 },
      }) as WireDocument;
    const listenAs = vi.fn();
    const documents = storeWith(
      tokenDoc("tok-1", "Fighter", "scene-1"),
      tokenDoc("tok-2", null, "scene-1"),
      tokenDoc("tok-9", "Elsewhere", "scene-2"),
    );
    const { unmount } = render(AudioPanel, {
      context: setAppContextForTest({
        role: "gm",
        documents,
        viewedSceneId: "scene-1",
        audio: audioFixture({ listenAs }),
      }),
    });
    const select = screen.getByTestId("audio-listen-as");
    // Only the viewed scene's tokens are candidates (tok-9 of scene-2 is absent).
    expect(select.getAttribute("aria-haspopup")).toBe("listbox");
    expect((await readOptions(select)).values).toEqual(["", "tok-1", "tok-2"]);
    await pickOption(select, { value: "tok-1" });
    expect(listenAs).toHaveBeenCalledWith("tok-1");
    await pickOption(select, { value: "" });
    expect(listenAs).toHaveBeenCalledWith(null);
    unmount();

    // A player never sees the picker.
    render(AudioPanel, {
      context: setAppContextForTest({ role: "player", documents: storeWith(), audio: audioFixture() }),
    });
    expect(screen.queryByTestId("audio-listen-as")).toBeNull();
  });

  it("the now-playing position readout advances after time passes with playback active", async () => {
    vi.useFakeTimers();
    try {
      let now = 10_000;
      const documents = storeWith(audioStateDoc([track("e1", { startedAt: 0 })]));
      const { container } = render(AudioPanel, {
        context: setAppContextForTest({
          role: "gm",
          documents,
          audio: audioFixture({ serverNow: () => now }),
        }),
      });
      const readout = () => container.querySelector(".playing-pos")?.textContent;
      const before = readout();
      now += 5_000;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(readout()).not.toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("AudioPanel buttons", () => {
  it("audio panel has exactly one primary button", () => {
    const { container } = render(AudioPanel, {
      context: setAppContextForTest({ role: "gm", documents: storeWith(audioStateDoc([track("e1")])), audio: audioFixture() }),
    });
    const primary = container.querySelectorAll(".btn-primary");
    expect(primary).toHaveLength(1);
    expect(primary[0].textContent?.trim()).toBe("audio.create");
  });
});

describe("AudioPanel playlist list and token labels", () => {
  const baseDoc = (id: string, docType: string, name: string | null, engine: unknown, parent: string | null = null): WireDocument =>
    ({ ...audioStateDoc([]), id, doc_type: docType, name, parent_id: parent, engine }) as WireDocument;
  const playlistDoc = (id: string, name: string): WireDocument =>
    baseDoc(id, "playlist", name, { tracks: [], mode: "sequential", channel: "music", fadeMs: 0 });

  it("lists every playlist document while the search query is empty", () => {
    render(AudioPanel, {
      context: setAppContextForTest({ role: "gm", documents: storeWith(playlistDoc("pl-a", "Mock Ambience")), audio: audioFixture() }),
    });
    const rows = screen.getAllByTestId("playlist-row");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("Mock Ambience");
    expect(screen.queryByTestId("playlists-empty")).toBeNull();
  });

  it("shows the empty lines when no playlist exists and nothing plays", () => {
    render(AudioPanel, {
      context: setAppContextForTest({ role: "gm", documents: storeWith(), audio: audioFixture() }),
    });
    expect(screen.queryByTestId("playlist-row")).toBeNull();
    expect(screen.getByTestId("playlists-empty").textContent).toBe("audio.noPlaylists");
    expect(screen.getByTestId("playing-empty").textContent).toBe("audio.nothingPlaying");
    expect(screen.getByTestId("stop-all")).toBeTruthy();
  });

  it("labels a token without a name by its actor's name, never its id", async () => {
    const documents = storeWith(
      baseDoc("actor-1", "actor", "Goblin", {}),
      baseDoc("tok-1", "token", null, { x: 0, y: 0, w: 100, h: 100, rotation: 0, actor_id: "actor-1" }, "scene-1"),
      baseDoc("tok-2", "token", null, { x: 0, y: 0, w: 100, h: 100, rotation: 0 }, "scene-1"),
    );
    render(AudioPanel, {
      context: setAppContextForTest({
        role: "gm",
        documents,
        viewedSceneId: "scene-1",
        audio: audioFixture(),
        t: (key: string, params?: Record<string, unknown>) => (params?.n === undefined ? key : `${key}|${params.n}`),
      }),
    });
    const { labels } = await readOptions(screen.getByTestId("audio-listen-as"));
    expect(labels[1]).toBe("Goblin");
    // The unnamed, unlinked token is the second candidate, so its fallback label carries n = 2.
    expect(labels[2]).toBe("audio.listenAsToken|2");
    expect(labels.join("|")).not.toContain("tok-");
  });

  it("never shows a hidden-identity token's actor name, since the listen-as picker is GM-only", () => {
    const documents = storeWith(
      baseDoc("actor-1", "actor", "Goblin", {}),
      baseDoc("tok-1", "token", null, { x: 0, y: 0, w: 100, h: 100, rotation: 0, actor_id: "actor-1", identity_hidden: true }, "scene-1"),
    );
    const { container } = render(AudioPanel, {
      context: setAppContextForTest({ role: "player", documents, viewedSceneId: "scene-1", audio: audioFixture() }),
    });
    expect(screen.queryByTestId("audio-listen-as")).toBeNull();
    expect(container.textContent).not.toContain("Goblin");
  });
});
