import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { DocumentStore, resolveSettingProvenance, type SettingPath, type WorldSettingsEngine } from "@shadowcat/core";
import VisionSettings from "./VisionSettings.svelte";
import { buildVisionModesDoc, buildWorldSettingsDoc } from "@shadowcat/core/test";

/** Renders the category over a world with no authored leaves.
 * @returns The seeded store's world-settings document.
 * @example
 * ```
 * renderCategory();
 * ```
 */
function renderCategory(withModes = false) {
  const documents = new DocumentStore();
  const doc = buildWorldSettingsDoc("w1", undefined, "ws1");
  const docs = withModes ? [doc, buildVisionModesDoc("w1", undefined, "vm1")] : [doc];
  documents.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: docs.map((d) => ({ op: "create" as const, doc: d })) });
  const prov = (path: SettingPath) => resolveSettingProvenance(documents, undefined, path);
  render(VisionSettings, {
    context: setAppContextForTest({ role: "gm", world: "w1", documents }),
    props: { ws: doc, wsys: doc.engine as WorldSettingsEngine, set: vi.fn(), prov, resetToSystem: vi.fn() },
  });
}

describe("VisionSettings", () => {
  it("draws one two-column settings row per control", () => {
    renderCategory();
    expect(document.querySelectorAll(".sc-settings-row")).toHaveLength(1);
    expect(screen.getByText("gameSettings.fogPooling")).toBeTruthy();
  });

  it("draws every vision-mode field as a settings row", () => {
    renderCategory(true);
    const modes = [...document.querySelectorAll<HTMLElement>(".mode")];
    expect(modes.length).toBeGreaterThan(0);
    for (const mode of modes) {
      const controls = [...mode.querySelectorAll<HTMLElement>("input, textarea, [aria-haspopup='listbox']")];
      expect(controls.length).toBeGreaterThanOrEqual(5);
      for (const control of controls) expect(control.closest(".sc-settings-row")).not.toBeNull();
      expect(mode.querySelectorAll("label:not(.sc-settings-row-label)")).toHaveLength(0);
    }
  });

  it("draws no source line and no reset arrow while every value is its default", () => {
    renderCategory();
    expect(document.querySelector('[data-testid^="provenance:"]')).toBeNull();
    expect(document.querySelector(".sc-settings-row-reset")).toBeNull();
  });
});
