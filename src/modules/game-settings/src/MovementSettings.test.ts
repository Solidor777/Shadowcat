import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { DocumentStore, resolveSettingProvenance, type SettingPath, type WorldSettingsEngine } from "@shadowcat/core";
import MovementSettings from "./MovementSettings.svelte";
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
/** Renders the category over a world with no authored leaves.
 * @returns The seeded store's world-settings document.
 * @example
 * ```
 * renderCategory();
 * ```
 */
function renderCategory(engine?: Parameters<typeof buildWorldSettingsDoc>[1]) {
  const documents = new DocumentStore();
  const doc = buildWorldSettingsDoc("w1", engine, "ws1");
  documents.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc }] });
  const prov = (path: SettingPath) => resolveSettingProvenance(documents, undefined, path);
  const set = vi.fn();
  const resetToSystem = vi.fn();
  render(MovementSettings, {
    context: setAppContextForTest({ role: "gm", world: "w1", documents }),
    props: { ws: doc, wsys: doc.engine as WorldSettingsEngine, set, prov, resetToSystem },
  });
  return { set, resetToSystem };
}

describe("MovementSettings", () => {
  it("draws one two-column settings row per control", () => {
    renderCategory();
    expect(document.querySelectorAll(".sc-settings-row")).toHaveLength(6);
    expect(screen.getByText("gameSettings.movementRestriction")).toBeTruthy();
    expect(screen.getByText("gameSettings.movementModel")).toBeTruthy();
    expect(screen.getByText("gameSettings.diagonalRule")).toBeTruthy();
    expect(screen.getByText("gameSettings.animSpeed")).toBeTruthy();
    expect(screen.getByText("gameSettings.animEasing")).toBeTruthy();
  });

  it("shows the partial cell switch on while nothing is set, and turning it off writes false", async () => {
    const { set } = renderCategory();
    const box = screen.getByLabelText("gameSettings.movement.partialCellLeniency") as HTMLInputElement;
    expect(box.checked).toBe(true);
    await fireEvent.click(box);
    expect(set).toHaveBeenCalledWith("ws1", "/engine/scene/partialCellLeniency", undefined, false);
  });

  it("resets the partial cell switch to the system value", async () => {
    const { resetToSystem } = renderCategory({ scene: { partialCellLeniency: false } });
    await fireEvent.click(screen.getByRole("button", { name: "Reset gameSettings.movement.partialCellLeniency" }));
    expect(resetToSystem).toHaveBeenCalledWith("scene.partialCellLeniency", false);
  });

  it("sets the animation speed once, on leaving the field", async () => {
    const { set } = renderCategory();
    const speed = screen.getByLabelText("gameSettings.animSpeed");
    await fireEvent.input(speed, { target: { value: "1" } });
    expect(set).not.toHaveBeenCalled();
    await typeAndLeave(speed, "12");
    expect(set.mock.calls).toEqual([["ws1", "/engine/animation/speedCellsPerSec", undefined, 12]]);
  });

  it("explains in the restriction row's tooltip that walls still block", () => {
    renderCategory();
    expect(screen.getByTitle("gameSettings.movementRestrictionHint")).toBeTruthy();
  });

  it("draws no source line and no reset arrow while every value is its default", () => {
    renderCategory();
    expect(document.querySelector('[data-testid^="provenance:"]')).toBeNull();
    expect(document.querySelector(".sc-settings-row-reset")).toBeNull();
  });
});