import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { DocumentStore, resolveSettingProvenance, type SettingPath, type WorldSettingsEngine } from "@shadowcat/core";
import TokenSettings from "./TokenSettings.svelte";
import { buildWorldSettingsDoc } from "@shadowcat/core/test";

/** Renders the category over a world with no authored leaves.
 * @returns The `set` spy the rows write through.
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
  const set = vi.fn();
  render(TokenSettings, {
    context: setAppContextForTest({ role: "gm", world: "w1", documents }),
    props: { ws: doc, wsys: doc.engine as WorldSettingsEngine, set, prov, resetToSystem: vi.fn() },
  });
  return set;
}

describe("TokenSettings", () => {
  it("draws one two-column settings row per control", () => {
    renderCategory();
    expect(document.querySelectorAll(".sc-settings-row")).toHaveLength(7);
    expect(screen.getByText("gameSettings.autoRotateTokens")).toBeTruthy();
    expect(screen.getByText("gameSettings.facingVision")).toBeTruthy();
    expect(screen.getByText("gameSettings.facingTurnRule")).toBeTruthy();
  });

  it("draws one row per owner token control, each on until the GM switches it off", () => {
    renderCategory();
    for (const key of ["ownerVision", "ownerMovement", "ownerDisposition", "ownerEffects"]) {
      const box = screen.getByLabelText(`gameSettings.${key}`) as HTMLInputElement;
      expect(box.checked).toBe(true);
    }
  });

  it("states the owner control hint once above the four switches, not under each row", () => {
    renderCategory();
    expect(screen.getByRole("heading", { name: "gameSettings.ownerControls" }).title).toBe("gameSettings.ownerControlHint");
    expect(screen.getAllByTitle("gameSettings.ownerControlHint")).toHaveLength(1);
    expect(document.querySelector(".sc-settings-row-description")).toBeNull();
  });

  it("writes each owner control to its own /engine/ownerTokenControls leaf", async () => {
    const set = renderCategory();
    const leaves = { ownerVision: "vision", ownerMovement: "movement", ownerDisposition: "disposition", ownerEffects: "effects" };
    for (const [key, leaf] of Object.entries(leaves)) {
      await fireEvent.click(screen.getByLabelText(`gameSettings.${key}`));
      expect(set).toHaveBeenLastCalledWith("ws1", `/engine/ownerTokenControls/${leaf}`, undefined, false);
    }
  });

  it("draws no source line and no reset arrow while every value is its default", () => {
    renderCategory();
    expect(document.querySelector('[data-testid^="provenance:"]')).toBeNull();
    expect(document.querySelector(".sc-settings-row-reset")).toBeNull();
  });
});
