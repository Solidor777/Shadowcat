import { describe, it, expect, vi } from "vitest";
import { render, fireEvent, waitFor } from "@testing-library/svelte";
import {
  DocumentStore,
  buildPlaylistDoc,
  type AudioApi,
  type PlaylistEngine,
  type WireDocument,
  type WireOperation,
} from "@shadowcat/core";
import { pickOption, setAppContextForTest } from "@shadowcat/ui-kit/test";
import PlaylistSheet from "./PlaylistSheet.svelte";
import { buildWorldSettingsDoc } from "@shadowcat/core/test";


/** Types into a field, then leaves it, the gesture that saves it.
 * @param field The input.
 * @param value The text typed.
 * @returns Resolves once both events are handled.
 * @example
 * await typeAndLeave(input, "5");
 */
async function typeAndLeave(field: Element, value: string): Promise<void> {
  await fireEvent.input(field, { target: { value } });
  await fireEvent.blur(field);
}
function engine(tracks: PlaylistEngine["tracks"] = []): PlaylistEngine {
  return { tracks, mode: "sequential", channel: "music" };
}

function storeWith(...docs: WireDocument[]) {
  const s = new DocumentStore();
  s.applyCommand({
    seq: 1,
    world_id: "w1",
    author: "u",
    ts: 0,
    ops: docs.map((doc) => ({ op: "create" as const, doc })),
  });
  return s;
}

/** Records dispatch calls AND applies updates back onto the store (server-confirm mirror). */
function confirmingDispatch(documents: DocumentStore, calls: unknown[]) {
  let seq = 1;
  return (ops: WireOperation[]) => {
    calls.push(ops);
    const updates = ops.filter((op): op is Extract<WireOperation, { op: "update" }> => op.op === "update");
    if (updates.length === 0) return;
    documents.applyCommand({ seq: ++seq, world_id: "w1", author: "u", ts: 0, ops: updates });
  };
}

const TRACK_A = { asset: "a1", name: null, gain: 1, loop: false, synced: false };
const TRACK_B = { asset: "b2", name: "Second", gain: 0.5, loop: true, synced: false };

describe("PlaylistSheet landmarks", () => {
  it("has no header element, so no banner landmark nests in the dialog", () => {
    const doc = buildPlaylistDoc("w1", "Mock Ambience", engine(), { id: "p1" });
    const context = setAppContextForTest({ documents: storeWith(doc), canEdit: () => true });
    const { container } = render(PlaylistSheet, { props: { docId: "p1", systemPrefix: "/system" }, context });
    expect(container.querySelector("header")).toBeNull();
    expect(container.querySelector("div.sheet-header")).not.toBeNull();
  });
});

describe("PlaylistSheet", () => {
  it("shows each track's volume in percent on the shared slider", () => {
    const doc = buildPlaylistDoc("w1", "Tavern", engine([TRACK_A, TRACK_B]));
    const context = setAppContextForTest({ documents: storeWith(doc), canEdit: () => true });
    const { getAllByTestId } = render(PlaylistSheet, { props: { docId: doc.id, systemPrefix: "/system" }, context });
    expect(getAllByTestId("track-gain-value").map((el) => el.textContent)).toEqual(["100%", "50%"]);
  });

  it("every track row has a mute button that toggles this user's own mute for that track's sound and leaves the slider alone", async () => {
    const doc = buildPlaylistDoc("w1", "Tavern", engine([TRACK_A, TRACK_B]));
    const setSound = vi.fn();
    const context = setAppContextForTest({
      documents: storeWith(doc),
      canEdit: () => false,
      audio: { sounds: { b2: { muted: true } }, setSound } as unknown as AudioApi,
    });
    const { getAllByTestId } = render(PlaylistSheet, { props: { docId: doc.id, systemPrefix: "/system" }, context });
    const mutes = getAllByTestId("track-own-mute");
    expect(mutes).toHaveLength(2);
    expect(mutes.map((el) => el.getAttribute("aria-label"))).toEqual(["audio.muteSound", "audio.unmuteSound"]);
    await fireEvent.click(mutes[0]);
    expect(setSound).toHaveBeenLastCalledWith("a1", { muted: true });
    await fireEvent.click(mutes[1]);
    expect(setSound).toHaveBeenLastCalledWith("b2", { muted: false });
    expect(setSound).toHaveBeenCalledTimes(2);
    expect(getAllByTestId("track-gain-value").map((el) => el.textContent)).toEqual(["100%", "50%"]);
  });

  it("the starting volume shows the world's for the channel until set, and only tracks added later get it", async () => {
    const calls: unknown[] = [];
    const doc = buildPlaylistDoc("w1", "Tavern", engine([TRACK_A]));
    const ws = buildWorldSettingsDoc("w1", { audio: { spatial: null, occlusion: null, throughWallGain: null, musicStartGain: 0.4, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null } }, "ws1");
    const documents = storeWith(doc, ws);
    const context = setAppContextForTest({
      documents,
      dispatchIntent: confirmingDispatch(documents, calls),
      canEdit: () => true,
      pickAsset: vi.fn().mockResolvedValue("picked-asset") as never,
    });
    const { getByTestId } = render(PlaylistSheet, { props: { docId: doc.id, systemPrefix: "/system" }, context });
    const field = getByTestId("playlist-start-gain") as HTMLInputElement;
    expect(field.value).toBe("40");
    await typeAndLeave(field, "25");
    expect(calls).toEqual([[{ op: "update", doc_id: doc.id, changes: [{ path: "/engine/startGain", old: null, new: 0.25 }] }]]);
    await fireEvent.click(getByTestId("playlist-add-track"));
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect((documents.get(doc.id)!.engine as PlaylistEngine).tracks.map((t) => t.gain)).toEqual([TRACK_A.gain, 0.25]);
    await typeAndLeave(field, "");
    expect(field.value).toBe("40");
    expect((documents.get(doc.id)!.engine as PlaylistEngine).startGain).toBeNull();
  });

  it("edits scalar fields with the real pre-image", async () => {
    const calls: unknown[] = [];
    const doc = buildPlaylistDoc("w1", "Tavern", engine());
    const documents = storeWith(doc);
    const context = setAppContextForTest({
      documents,
      dispatchIntent: confirmingDispatch(documents, calls),
      canEdit: () => true,
    });
    const { getByTestId } = render(PlaylistSheet, {
      props: { docId: doc.id, systemPrefix: "/system" },
      context,
    });
    expect(getByTestId("playlist-mode").getAttribute("aria-haspopup")).toBe("listbox");
    expect(getByTestId("playlist-channel").getAttribute("aria-haspopup")).toBe("listbox");
    await pickOption(getByTestId("playlist-mode"), { value: "shuffle" });
    expect(calls).toEqual([
      [{ op: "update", doc_id: doc.id, changes: [{ path: "/engine/mode", old: "sequential", new: "shuffle" }] }],
    ]);
  });

  it("shows and sets a playlist's two fades in seconds, starting at its channel's default", async () => {
    const calls: unknown[] = [];
    const doc = buildPlaylistDoc("w1", "Tavern", engine());
    const documents = storeWith(doc);
    const context = setAppContextForTest({ documents, dispatchIntent: confirmingDispatch(documents, calls), canEdit: () => true });
    const { getByTestId } = render(PlaylistSheet, { props: { docId: doc.id, systemPrefix: "/system" }, context });
    const fades = ["playlist-fade-in", "playlist-fade-out"].map((id) => getByTestId(id) as HTMLInputElement);
    expect(fades.map((el) => el.value)).toEqual(["2.0", "2.0"]);
    await pickOption(getByTestId("playlist-channel"), { value: "sfx" });
    expect(fades.map((el) => el.value)).toEqual(["0.0", "0.0"]);
    await typeAndLeave(fades[0], "1.5");
    await typeAndLeave(fades[1], "60");
    expect(calls.slice(1)).toEqual([
      [{ op: "update", doc_id: doc.id, changes: [{ path: "/engine/fadeInMs", old: null, new: 1500 }] }],
      [{ op: "update", doc_id: doc.id, changes: [{ path: "/engine/fadeOutMs", old: null, new: 10_000 }] }],
    ]);
    await typeAndLeave(fades[0], "");
    expect(fades[0].value).toBe("0.0");
  });

  it("a track's fades are blank over the playlist's times until they are set, 0 included, and can be cleared", async () => {
    const calls: unknown[] = [];
    const doc = buildPlaylistDoc("w1", "Tavern", { ...engine([TRACK_A]), fadeInMs: 3_000 });
    const documents = storeWith(doc);
    const context = setAppContextForTest({ documents, dispatchIntent: confirmingDispatch(documents, calls), canEdit: () => true });
    const { getByTestId } = render(PlaylistSheet, { props: { docId: doc.id, systemPrefix: "/system" }, context });
    const [fadeIn, fadeOut] = ["track-fade-in", "track-fade-out"].map((id) => getByTestId(id) as HTMLInputElement);
    expect([fadeIn.value, fadeIn.placeholder, fadeOut.value, fadeOut.placeholder]).toEqual(["", "3.0", "", "2.0"]);
    await typeAndLeave(getByTestId("playlist-fade-in"), "4");
    expect(fadeIn.placeholder).toBe("4.0");
    const stored = (): unknown => (documents.get(doc.id)!.engine as PlaylistEngine).tracks[0];
    await typeAndLeave(fadeIn, "0");
    expect(fadeIn.value).toBe("0.0");
    expect(stored()).toEqual({ ...TRACK_A, fadeInMs: 0 });
    await typeAndLeave(fadeIn, "");
    expect(fadeIn.value).toBe("");
    expect(stored()).toEqual({ ...TRACK_A, fadeInMs: null });
  });

  it("a track mutation replaces the WHOLE tracks array with the correct old/new pair", async () => {
    const calls: unknown[] = [];
    const doc = buildPlaylistDoc("w1", "Tavern", engine([TRACK_A, TRACK_B]));
    const documents = storeWith(doc);
    const context = setAppContextForTest({
      documents,
      dispatchIntent: confirmingDispatch(documents, calls),
      canEdit: () => true,
    });
    const { getAllByTestId } = render(PlaylistSheet, {
      props: { docId: doc.id, systemPrefix: "/system" },
      context,
    });
    await fireEvent.click(getAllByTestId("track-up")[1]);
    expect(calls[0]).toEqual([
      {
        op: "update",
        doc_id: doc.id,
        changes: [{ path: "/engine/tracks", old: [TRACK_A, TRACK_B], new: [TRACK_B, TRACK_A] }],
      },
    ]);
    await fireEvent.click(getAllByTestId("track-remove")[1]);
    expect(calls[1]).toEqual([
      {
        op: "update",
        doc_id: doc.id,
        changes: [{ path: "/engine/tracks", old: [TRACK_B, TRACK_A], new: [TRACK_B] }],
      },
    ]);
  });

  it("the move controls draw svg icons, hold no glyph text and keep their names", () => {
    const doc = buildPlaylistDoc("w1", "Tavern", engine([TRACK_A, TRACK_B]));
    const documents = storeWith(doc);
    const context = setAppContextForTest({ documents, canEdit: () => true });
    const { getAllByTestId } = render(PlaylistSheet, {
      props: { docId: doc.id, systemPrefix: "/system" },
      context,
    });
    for (const [id, label] of [["track-up", "sheetPlaylist.trackUp"], ["track-down", "sheetPlaylist.trackDown"]] as const) {
      const button = getAllByTestId(id)[0];
      expect(button.querySelector("svg"), id).not.toBeNull();
      expect(button.textContent?.trim(), id).toBe("");
      expect(button.getAttribute("aria-label"), id).toBe(label);
    }
  });

  it("the sheet has no close control of its own (the panel frame carries it) and the remove-track control draws an svg icon with an accessible name", () => {
    const doc = buildPlaylistDoc("w1", "Tavern", engine([TRACK_A]));
    const documents = storeWith(doc);
    const context = setAppContextForTest({ documents, canEdit: () => true });
    const { getByTestId, queryByLabelText } = render(PlaylistSheet, {
      props: { docId: doc.id, systemPrefix: "/system" },
      context,
    });
    expect(queryByLabelText("sheetPlaylist.close")).toBeNull();
    const remove = getByTestId("track-remove");
    expect(remove.querySelector("svg")).not.toBeNull();
    expect(remove.textContent?.trim()).toBe("");
    expect(remove.getAttribute("aria-label")).toBe("sheetPlaylist.trackRemove");
  });

  it("the preview button plays the track on this device only, at the track's volume", async () => {
    const playOneShot = vi.fn();
    const doc = buildPlaylistDoc("w1", "Tavern", engine([TRACK_B]));
    const documents = storeWith(doc);
    const context = setAppContextForTest({
      documents,
      dispatchIntent: () => {},
      canEdit: () => true,
      audio: {
        channels: { master: { gain: 1, muted: false } },
        setChannel: () => {},
        sounds: {},
        unlock: async () => {},
        duck: { addSource: () => ({ set: () => {} }), removeSource: () => {}, gain: 1, depth: 0.7, setDepth: () => {} },
        playOneShot,
        serverNow: () => 0,
        transport: () => {},
      } as unknown as AudioApi,
    });
    const { getByTestId } = render(PlaylistSheet, {
      props: { docId: doc.id, systemPrefix: "/system" },
      context,
    });
    await fireEvent.click(getByTestId("track-preview"));
    expect(playOneShot).toHaveBeenCalledWith("b2", { preview: true, channel: "music", gain: 0.5, source: { asset: "b2", playlist: doc.id, trackIndex: 0 } });
  });

  it.each(["sequential", "shuffle", "soundboard"] as const)("a GM starts a track for everyone in a %s playlist, through the server and not on this device only", async (mode) => {
    const playOneShot = vi.fn();
    const transport = vi.fn();
    const doc = buildPlaylistDoc("w1", "Board", { ...engine([TRACK_A, TRACK_B]), mode });
    const audio = { sounds: {}, playOneShot, transport } as unknown as AudioApi;
    const show = (role: "gm" | "player") =>
      render(PlaylistSheet, {
        props: { docId: doc.id, systemPrefix: "/system" },
        context: setAppContextForTest({ documents: storeWith(doc), canEdit: () => true, role, audio }),
      });
    const { getAllByTestId, unmount } = show("gm");
    const button = getAllByTestId("track-trigger")[1];
    expect(button.getAttribute("aria-label")).toBe("sheetPlaylist.trackTrigger");
    expect(getAllByTestId("track-preview")[1].getAttribute("aria-label")).toBe("sheetPlaylist.trackPreview");
    await fireEvent.click(button);
    expect(transport).toHaveBeenCalledWith({ type: "play", playlist: doc.id, asset: null, track_index: 1, channel: null, gain: null, loop: null });
    expect(playOneShot).not.toHaveBeenCalled();
    unmount();
    // Only a GM may start a playlist, so nobody else gets the button.
    expect(show("player").queryAllByTestId("track-trigger")).toHaveLength(0);
  });

  it("the asset picker is scoped to the audio kind", async () => {
    const calls: unknown[] = [];
    const pickAsset = vi.fn().mockResolvedValue("picked-asset");
    const doc = buildPlaylistDoc("w1", "Tavern", engine([TRACK_A]));
    const documents = storeWith(doc);
    const context = setAppContextForTest({
      documents,
      dispatchIntent: confirmingDispatch(documents, calls),
      canEdit: () => true,
      pickAsset: pickAsset as never,
    });
    const { getByTestId } = render(PlaylistSheet, {
      props: { docId: doc.id, systemPrefix: "/system" },
      context,
    });
    expect(getByTestId("track-asset").getAttribute("aria-label")).toBe("sheetPlaylist.trackAsset");
    await fireEvent.click(getByTestId("track-asset"));
    expect(pickAsset).toHaveBeenCalledWith({ kind: "audio" });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual([
      {
        op: "update",
        doc_id: doc.id,
        changes: [
          {
            path: "/engine/tracks",
            old: [TRACK_A],
            new: [{ ...TRACK_A, asset: "picked-asset" }],
          },
        ],
      },
    ]);
  });

  it("a track added to a channel starts at that channel's starting volume; existing tracks keep theirs", async () => {
    const calls: unknown[] = [];
    const pickAsset = vi.fn().mockResolvedValue("picked-asset");
    const doc = buildPlaylistDoc("w1", "Tavern", engine([TRACK_A]));
    const ws = buildWorldSettingsDoc("w1", { audio: { spatial: null, occlusion: null, throughWallGain: null, musicStartGain: 0.4, ambienceStartGain: null, sfxStartGain: 0.1, lateSoundWaitSecs: null } }, "ws1");
    const documents = storeWith(doc, ws);
    const context = setAppContextForTest({
      documents,
      dispatchIntent: confirmingDispatch(documents, calls),
      canEdit: () => true,
      pickAsset: pickAsset as never,
    });
    const { getByTestId } = render(PlaylistSheet, { props: { docId: doc.id, systemPrefix: "/system" }, context });
    await fireEvent.click(getByTestId("playlist-add-track"));
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual([
      {
        op: "update",
        doc_id: doc.id,
        changes: [
          {
            path: "/engine/tracks",
            old: [TRACK_A],
            new: [TRACK_A, { asset: "picked-asset", name: null, gain: 0.4, loop: false, synced: false }],
          },
        ],
      },
    ]);
  });

  it("add track picks an asset first, then appends a row for the pick", async () => {
    const calls: unknown[] = [];
    const pickAsset = vi.fn().mockResolvedValue("picked-asset");
    const doc = buildPlaylistDoc("w1", "Tavern", engine([TRACK_A]));
    const documents = storeWith(doc);
    const context = setAppContextForTest({
      documents,
      dispatchIntent: confirmingDispatch(documents, calls),
      canEdit: () => true,
      pickAsset: pickAsset as never,
    });
    const { getByTestId } = render(PlaylistSheet, {
      props: { docId: doc.id, systemPrefix: "/system" },
      context,
    });
    await fireEvent.click(getByTestId("playlist-add-track"));
    expect(pickAsset).toHaveBeenCalledWith({ kind: "audio" });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual([
      {
        op: "update",
        doc_id: doc.id,
        changes: [
          {
            path: "/engine/tracks",
            old: [TRACK_A],
            new: [TRACK_A, { asset: "picked-asset", name: null, gain: 1, loop: false, synced: false }],
          },
        ],
      },
    ]);
  });

  it("the array shrinking below the picked index during the await drops the patch, no throw", async () => {
    const calls: unknown[] = [];
    let resolvePick!: (v: string) => void;
    const pickAsset = vi.fn().mockReturnValue(new Promise<string>((res) => (resolvePick = res)));
    const doc = buildPlaylistDoc("w1", "Tavern", engine([TRACK_A, TRACK_B]));
    const documents = storeWith(doc);
    const context = setAppContextForTest({
      documents,
      dispatchIntent: confirmingDispatch(documents, calls),
      canEdit: () => true,
      pickAsset: pickAsset as never,
    });
    const { getAllByTestId } = render(PlaylistSheet, {
      props: { docId: doc.id, systemPrefix: "/system" },
      context,
    });
    // Pick the SECOND track (index 1), but don't resolve the pick yet.
    await fireEvent.click(getAllByTestId("track-asset")[1]);
    expect(pickAsset).toHaveBeenCalledWith({ kind: "audio" });

    // The array shrinks to one track (a confirmed remove from elsewhere) while the pick is
    // still in flight — index 1 no longer names a row.
    documents.applyCommand({
      seq: 2,
      world_id: "w1",
      author: "u2",
      ts: 0,
      ops: [{ op: "update", doc_id: doc.id, changes: [{ path: "/engine/tracks", old: [TRACK_A, TRACK_B], new: [TRACK_A] }] }],
    });

    resolvePick("picked-asset");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toHaveLength(0);
  });

  it("a cancelled add-track pick dispatches nothing (an unassigned row can never be staged)", async () => {
    const calls: unknown[] = [];
    const pickAsset = vi.fn().mockResolvedValue(null);
    const doc = buildPlaylistDoc("w1", "Tavern", engine());
    const documents = storeWith(doc);
    const context = setAppContextForTest({
      documents,
      dispatchIntent: confirmingDispatch(documents, calls),
      canEdit: () => true,
      pickAsset: pickAsset as never,
    });
    const { getByTestId } = render(PlaylistSheet, {
      props: { docId: doc.id, systemPrefix: "/system" },
      context,
    });
    await fireEvent.click(getByTestId("playlist-add-track"));
    expect(pickAsset).toHaveBeenCalledWith({ kind: "audio" });
    // Let any (unexpected) resolve-then-dispatch microtask chain settle.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls).toHaveLength(0);
  });
});

describe("PlaylistSheet primary button", () => {
  it("playlist sheet has no primary button", () => {
    const doc = buildPlaylistDoc("w1", "Tavern", engine([TRACK_A]));
    const context = setAppContextForTest({ documents: storeWith(doc), canEdit: () => true });
    const { container, getByTestId } = render(PlaylistSheet, { props: { docId: doc.id, systemPrefix: "/system" }, context });
    expect(getByTestId("playlist-add-track")).toBeTruthy();
    expect(container.querySelectorAll(".btn-primary").length).toBe(0);
  });
});

describe("PlaylistSheet headings", () => {
  it("titles the tracks section with an h3, not a level-skipping h4", () => {
    const doc = buildPlaylistDoc("w1", "Tavern", engine());
    const context = setAppContextForTest({ documents: storeWith(doc), canEdit: () => true });
    const { container } = render(PlaylistSheet, { props: { docId: doc.id, systemPrefix: "/system" }, context });
    expect(container.querySelector("h4")).toBeNull();
    expect(container.querySelector("h3.section-title")).not.toBeNull();
  });
});

describe("PlaylistSheet display", () => {
  it("a track shows its asset's file name on the asset button and the name placeholder, never the asset id", async () => {
    const doc = buildPlaylistDoc("w1", "Tavern", engine([TRACK_A]));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => ({ ok: true, json: async () => ({ id: url.split("/")[3], original_name: "rain.ogg", duration_ms: 1000 }) })),
    );
    try {
      const context = setAppContextForTest({ documents: storeWith(doc), canEdit: () => true });
      const { getByTestId } = render(PlaylistSheet, { props: { docId: doc.id, systemPrefix: "/system" }, context });
      expect(getByTestId("track-asset").textContent?.trim()).toBe("audio.untitledTrack");
      expect((getByTestId("track-name") as HTMLInputElement).placeholder).toBe("audio.untitledTrack");
      await waitFor(() => expect(getByTestId("track-asset").textContent?.trim()).toBe("rain.ogg"));
      expect((getByTestId("track-name") as HTMLInputElement).placeholder).toBe("rain.ogg");
      expect(getByTestId("track-row").textContent).not.toContain("a1");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("a track whose asset is gone keeps the untitled label, never the asset id", async () => {
    const doc = buildPlaylistDoc("w1", "Tavern", engine([TRACK_A]));
    const fetchMock = vi.fn().mockRejectedValue(new Error("gone"));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const context = setAppContextForTest({ documents: storeWith(doc), canEdit: () => true });
      const { getByTestId } = render(PlaylistSheet, { props: { docId: doc.id, systemPrefix: "/system" }, context });
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      expect(getByTestId("track-asset").textContent?.trim()).toBe("audio.untitledTrack");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("the Loop checkbox has a visible label", () => {
    const doc = buildPlaylistDoc("w1", "Tavern", engine([TRACK_A]));
    const context = setAppContextForTest({ documents: storeWith(doc), canEdit: () => true });
    const { getByTestId } = render(PlaylistSheet, { props: { docId: doc.id, systemPrefix: "/system" }, context });
    const label = getByTestId("track-loop").closest("label");
    expect(label?.textContent?.trim()).toBe("sheetPlaylist.loop");
  });

  it("the Synced checkbox is off by default and has a visible label", () => {
    const doc = buildPlaylistDoc("w1", "Tavern", engine([TRACK_A]));
    const context = setAppContextForTest({ documents: storeWith(doc), canEdit: () => true });
    const { getByTestId } = render(PlaylistSheet, { props: { docId: doc.id, systemPrefix: "/system" }, context });
    const box = getByTestId("track-synced") as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(box.closest("label")?.textContent?.trim()).toBe("sheetPlaylist.synced");
  });
});
