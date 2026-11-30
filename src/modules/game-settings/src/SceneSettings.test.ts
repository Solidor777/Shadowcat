import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { DocumentStore, buildSceneDoc, buildWorldSettingsDoc, type SceneEngine } from "@shadowcat/core";
import SceneSettings from "./SceneSettings.svelte";

/** Renders the category over one scene.
 * @returns The `dispatchIntent` spy.
 * @example
 * renderCategory({ vision: { fog: true } });
 */
function renderCategory(engine: Partial<SceneEngine> = {}) {
  const dispatchIntent = vi.fn();
  const scene = buildSceneDoc("w1", engine, "s1");
  const documents = new DocumentStore();
  documents.applyCommand({
    seq: 1, world_id: "w1", author: "a", ts: 0,
    ops: [{ op: "create", doc: buildWorldSettingsDoc("w1", undefined, "ws1") }, { op: "create", doc: scene }],
  });
  render(SceneSettings, {
    context: setAppContextForTest({ role: "gm", world: "w1", documents, dispatchIntent }),
    props: { scenes: [scene], scene, ssys: scene.engine as SceneEngine, onpick: vi.fn() },
  });
  return dispatchIntent;
}

describe("SceneSettings", () => {
  it("draws settings rows with no reset arrow or source line while the scene overrides nothing", () => {
    renderCategory();
    expect(document.querySelectorAll(".sc-settings-row").length).toBeGreaterThan(20);
    expect(document.querySelector(".sc-settings-row-reset")).toBeNull();
    expect(document.querySelector('[data-testid^="provenance:"]')).toBeNull();
  });

  it("shows a reset arrow for an overridden value, and the arrow writes null with the stored pre-image", async () => {
    const dispatchIntent = renderCategory({ vision: { fog: true } } as Partial<SceneEngine>);
    await fireEvent.click(screen.getByRole("button", { name: "Reset gameSettings.scene.fog" }));
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "s1", changes: [{ path: "/engine/vision/fog", old: true, new: null }] },
    ]);
  });
});
