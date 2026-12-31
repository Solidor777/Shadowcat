import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { DocumentStore, type WorldSettingsEngine } from "@shadowcat/core";
import AudioSettings from "./AudioSettings.svelte";
import { buildWorldSettingsDoc } from "@shadowcat/core/test";

/** Renders the category over a world-settings document.
 * @returns The `setAudio` spy.
 * @example
 * renderCategory({ audio: { spatial: false } });
 */
function renderCategory(engine: Partial<WorldSettingsEngine> = {}) {
  const setAudio = vi.fn();
  const doc = buildWorldSettingsDoc("w1", engine, "ws1");
  render(AudioSettings, {
    context: setAppContextForTest({ role: "gm", world: "w1", documents: new DocumentStore() }),
    props: { target: "ws1", wsys: doc.engine as WorldSettingsEngine, setAudio, setPauseAudio: vi.fn() },
  });
  return setAudio;
}

describe("AudioSettings", () => {
  it("draws one settings row per control, with no reset arrow or source line while nothing is set", () => {
    renderCategory();
    expect(document.querySelectorAll(".sc-settings-row")).toHaveLength(8);
    expect(document.querySelector(".sc-settings-row-reset")).toBeNull();
    expect(document.querySelector('[data-testid^="provenance:"]')).toBeNull();
  });

  it("shows a reset arrow for a set value, and the arrow clears just that leaf", async () => {
    const setAudio = renderCategory({ audio: { spatial: true, occlusion: null, throughWallGain: null, musicStartGain: null, ambienceStartGain: null, sfxStartGain: null, lateSoundWaitSecs: null } });
    expect(document.querySelectorAll(".sc-settings-row-reset")).toHaveLength(1);
    await fireEvent.click(screen.getByRole("button", { name: "Reset gameSettings.audio.spatial" }));
    expect(setAudio).toHaveBeenCalledWith({ spatial: null });
  });

  it("shows the effect wait as 5 seconds by default and saves a changed value", async () => {
    const setAudio = renderCategory();
    const input = screen.getByRole("spinbutton", { name: "gameSettings.audio.lateSoundWait" }) as HTMLInputElement;
    expect(input.value).toBe("5");
    expect(screen.getByTitle("gameSettings.audio.lateSoundWaitHint")).toBeTruthy();
    await fireEvent.input(input, { target: { value: "8" } });
    await fireEvent.blur(input);
    expect(setAudio).toHaveBeenCalledWith({ lateSoundWaitSecs: 8 });
  });
});