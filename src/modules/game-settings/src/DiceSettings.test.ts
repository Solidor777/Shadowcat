import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { DocumentStore } from "@shadowcat/core";
import DiceSettings from "./DiceSettings.svelte";
import { type DiceSettingsEngine } from "@shadowcat/core";
import { buildDiceSettingsDoc } from "@shadowcat/core/test";

/** Renders the category over a dice document.
 * @returns The `set` spy.
 * @example
 * renderCategory({ sound: "a1" });
 */
function renderCategory(over: Partial<DiceSettingsEngine> = {}, channels = true) {
  const set = vi.fn();
  const doc = buildDiceSettingsDoc("w1", { mode: "total", direction: "high_wins", channel_overrides: {}, ...over }, "dice1");
  render(DiceSettings, {
    context: setAppContextForTest({ role: "gm", world: "w1", documents: new DocumentStore() }),
    props: {
      diceDoc: doc,
      dicesys: doc.engine as DiceSettingsEngine,
      channelEntries: channels ? [["general", { name: "General" } as never]] : [],
      soundAssets: [],
      set,
    },
  });
  return set;
}

describe("DiceSettings", () => {
  it("draws one settings row per control and no source line", () => {
    renderCategory();
    expect(document.querySelectorAll(".sc-settings-row")).toHaveLength(4);
    expect(document.querySelector('[data-testid^="provenance:"]')).toBeNull();
  });

  it("shows a reset arrow for a chosen sound only, and the arrow clears it", async () => {
    expect(document.querySelector(".sc-settings-row-reset")).toBeNull();
    const set = renderCategory({ sound: "a1" });
    await fireEvent.click(screen.getByRole("button", { name: "Reset gameSettings.dice.sound" }));
    expect(set).toHaveBeenCalledWith("dice1", "/engine/sound", "a1", null);
  });

  it("draws no channel rows without channels", () => {
    renderCategory({}, false);
    expect(document.querySelectorAll(".sc-settings-row")).toHaveLength(3);
  });
});
