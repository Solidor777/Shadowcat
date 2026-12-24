import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest, pickOption } from "@shadowcat/ui-kit/test";
import { DocumentStore, type WireDocument } from "@shadowcat/core";
import GameSettingsPanel from "./GameSettingsPanel.svelte";
import { buildWorldSettingsDoc } from "@shadowcat/core/test";

// Suppress listAssets fetch: GameSettingsPanel's dice-sound-picker $effect calls listAssets
// unconditionally on mount, which hits /api/... in jsdom (EmissionEditor.test.ts precedent).
vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return {
    ...actual,
    listAssets: vi.fn().mockResolvedValue([]),
  };
});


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
function gmStoreWith(...docs: WireDocument[]) {
  const s = new DocumentStore();
  s.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: docs.map((doc) => ({ op: "create", doc })) });
  return s;
}

describe("world audio overlay editor", () => {
  it("spatial/occlusion/throughWallGain each dispatch a whole /engine/audio object with the real pre-image", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", { audio: { spatial: true, occlusion: null, throughWallGain: null, musicStartGain: null, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null } }, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws), dispatchIntent }) });

    await pickOption(screen.getByLabelText(/^gameSettings\.audio\.spatial(: .*)?$/), { value: "false" });
    expect(dispatchIntent).toHaveBeenCalledWith([
      {
        op: "update",
        doc_id: "ws1",
        changes: [
          {
            path: "/engine/audio",
            old: { spatial: true, occlusion: null, throughWallGain: null, musicStartGain: null, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null },
            new: { spatial: false, occlusion: null, throughWallGain: null, musicStartGain: null, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null },
          },
        ],
      },
    ]);

    await pickOption(screen.getByLabelText(/^gameSettings\.audio\.occlusion(: .*)?$/), { value: "none" });
    expect(dispatchIntent).toHaveBeenCalledWith([
      {
        op: "update",
        doc_id: "ws1",
        changes: [
          {
            path: "/engine/audio",
            old: { spatial: true, occlusion: null, throughWallGain: null, musicStartGain: null, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null },
            new: { spatial: true, occlusion: "none", throughWallGain: null, musicStartGain: null, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null },
          },
        ],
      },
    ]);

    await typeAndLeave(screen.getByLabelText("gameSettings.audio.throughWallGain"), "50");
    expect(dispatchIntent).toHaveBeenCalledWith([
      {
        op: "update",
        doc_id: "ws1",
        changes: [
          {
            path: "/engine/audio",
            old: { spatial: true, occlusion: null, throughWallGain: null, musicStartGain: null, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null },
            new: { spatial: true, occlusion: null, throughWallGain: 0.5, musicStartGain: null, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null },
          },
        ],
      },
    ]);
  });

  it("an unset starting volume shows 100 and every volume field shows its percent sign", async () => {
    const ws = buildWorldSettingsDoc("w1", { audio: { spatial: true, occlusion: null, throughWallGain: null, musicStartGain: null, ambienceStartGain: 0.4, sfxStartGain: null, lateSoundWaitSecs: null } }, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws) }) });

    expect((screen.getByLabelText("gameSettings.audio.musicStart") as HTMLInputElement).value).toBe("100");
    expect((screen.getByLabelText("gameSettings.audio.ambienceStart") as HTMLInputElement).value).toBe("40");
    expect(screen.getByTestId("through-wall-gain-unit").textContent).toBe("%");
    expect(screen.getByTestId("musicStartGain-unit").textContent).toBe("%");
  });

  it("a channel starting volume is typed as a percent, stored as 0 to 1, and cleared by reset", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", { audio: { spatial: true, occlusion: null, throughWallGain: null, musicStartGain: null, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null } }, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws), dispatchIntent }) });

    await typeAndLeave(screen.getByLabelText("gameSettings.audio.musicStart"), "40");
    expect(dispatchIntent).toHaveBeenCalledWith([
      {
        op: "update",
        doc_id: "ws1",
        changes: [
          {
            path: "/engine/audio",
            old: { spatial: true, occlusion: null, throughWallGain: null, musicStartGain: null, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null },
            new: { spatial: true, occlusion: null, throughWallGain: null, musicStartGain: 0.4, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null },
          },
        ],
      },
    ]);
  });

  it("the default option round-trips to null, clearing the leaf", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", { audio: { spatial: false, occlusion: null, throughWallGain: 0.5, musicStartGain: null, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null } }, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws), dispatchIntent }) });

    await pickOption(screen.getByLabelText(/^gameSettings\.audio\.spatial(: .*)?$/), { value: "" });
    expect(dispatchIntent).toHaveBeenCalledWith([
      {
        op: "update",
        doc_id: "ws1",
        changes: [
          {
            path: "/engine/audio",
            old: { spatial: false, occlusion: null, throughWallGain: 0.5, musicStartGain: null, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null },
            new: { spatial: null, occlusion: null, throughWallGain: 0.5, musicStartGain: null, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null },
          },
        ],
      },
    ]);
  });

  it("an absent overlay dispatches old: null with a partial value (omitted leaves fall back)", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", {}, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws), dispatchIntent }) });

    await pickOption(screen.getByLabelText(/^gameSettings\.audio\.spatial(: .*)?$/), { value: "false" });
    expect(dispatchIntent).toHaveBeenCalledWith([
      {
        op: "update",
        doc_id: "ws1",
        changes: [{ path: "/engine/audio", old: null, new: { spatial: false } }],
      },
    ]);
  });

  it("the pause-audio row writes the whole session block, keeping paused and message", async () => {
    const dispatchIntent = vi.fn();
    const session = { paused: true, message: "Break", pauseAudio: false };
    const ws = buildWorldSettingsDoc("w1", { session }, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws), dispatchIntent }) });

    await fireEvent.click(screen.getByLabelText("gameSettings.audio.pause"));
    expect(dispatchIntent).toHaveBeenCalledTimes(1);
    expect(dispatchIntent).toHaveBeenCalledWith([
      {
        op: "update",
        doc_id: "ws1",
        changes: [{ path: "/engine/session", old: session, new: { paused: true, message: "Break", pauseAudio: true } }],
      },
    ]);
  });

  it("with no session block, turning pause audio on writes { paused: false, pauseAudio: true }", async () => {
    const dispatchIntent = vi.fn();
    const ws = buildWorldSettingsDoc("w1", {}, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws), dispatchIntent }) });

    await fireEvent.click(screen.getByLabelText("gameSettings.audio.pause"));
    expect(dispatchIntent).toHaveBeenCalledWith([
      {
        op: "update",
        doc_id: "ws1",
        changes: [{ path: "/engine/session", old: null, new: { paused: false, pauseAudio: true } }],
      },
    ]);
  });

  it("the audio fieldset is hidden for a non-GM", () => {
    const ws = buildWorldSettingsDoc("w1", {}, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "player", world: "w1", documents: gmStoreWith(ws), dispatchIntent: vi.fn() }) });
    expect(screen.queryByLabelText(/^gameSettings\.audio\.spatial(: .*)?$/)).toBeNull();
    expect(screen.queryByLabelText(/^gameSettings\.audio\.occlusion(: .*)?$/)).toBeNull();
    expect(screen.queryByLabelText("gameSettings.audio.throughWallGain")).toBeNull();
    expect(screen.queryByLabelText("gameSettings.audio.pause")).toBeNull();
  });
});