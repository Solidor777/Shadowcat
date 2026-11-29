import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { DocumentStore, buildWorldSettingsDoc, resolveSettingProvenance, type SettingPath, type WorldSettingsEngine } from "@shadowcat/core";
import TokenSettings from "./TokenSettings.svelte";

/** Renders the category over a world with no authored leaves.
 * @returns The seeded store's world-settings document.
 * @example
 * ```
 * renderCategory();
 * ```
 */
function renderCategory() {
  const documents = new DocumentStore();
  const doc = buildWorldSettingsDoc("w1", undefined, "ws1");
  documents.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc }] });
  const prov = (path: SettingPath) => resolveSettingProvenance(documents, undefined, path);
  render(TokenSettings, {
    context: setAppContextForTest({ role: "gm", world: "w1", documents }),
    props: { ws: doc, wsys: doc.engine as WorldSettingsEngine, set: vi.fn(), prov, resetToSystem: vi.fn() },
  });
}

describe("TokenSettings", () => {
  it("draws one two-column settings row per control", () => {
    renderCategory();
    expect(document.querySelectorAll(".sc-settings-row")).toHaveLength(3);
    expect(screen.getByText("gameSettings.autoRotateTokens")).toBeTruthy();
    expect(screen.getByText("gameSettings.facingVision")).toBeTruthy();
    expect(screen.getByText("gameSettings.facingTurnRule")).toBeTruthy();
  });

  it("draws no source line and no reset arrow while every value is its default", () => {
    renderCategory();
    expect(document.querySelector('[data-testid^="provenance:"]')).toBeNull();
    expect(document.querySelector(".sc-settings-row-reset")).toBeNull();
  });
});
