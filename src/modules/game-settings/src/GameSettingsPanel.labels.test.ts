import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/svelte";
import { setAppContextForTest, readOptions } from "@shadowcat/ui-kit/test";
import { DocumentStore, buildSceneDoc, type WireDocument } from "@shadowcat/core";
import GameSettingsPanel from "./GameSettingsPanel.svelte";
import enSource from "../../../client/ui-kit/src/locales/en.ts?raw";
import { en } from "../../../client/ui-kit/src/locales/en";
import { buildWorldSettingsDoc } from "@shadowcat/core/test";

// The dice-sound picker lists assets in an effect, which would hit the network in jsdom.
vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return { ...actual, listAssets: vi.fn().mockResolvedValue([]) };
});

/** The stored values of the movement, grid, light, diagonal and easing choices; none may be shown to a user. */
const RAW = [
  "visible", "revealed", "unrestricted", "square", "hex", "grid-stepped", "continuous",
  "environmentLight", "globalIllumination", "chebyshev", "alternating", "euclidean", "manhattan",
  "approximate", "orthogonal", "easeInOut", "linear",
];

/** A world store holding the given documents.
 * @param docs The documents to create.
 * @returns The seeded store.
 * @example
 * ```
 * storeWith(buildSceneDoc("w1", {}, "scene1"));
 * ```
 */
function storeWith(...docs: WireDocument[]): DocumentStore {
  const s = new DocumentStore();
  s.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: docs.map((doc) => ({ op: "create" as const, doc })) });
  return s;
}

describe("GameSettingsPanel heading", () => {
  it("the in-panel heading reads World settings, the same as the tab", () => {
    expect(en["gameSettings.title"]).toBe("World settings");
    expect(en["gameSettings.title"]).toBe(en["gameSettings.tab"]);
  });
});

describe("GameSettingsPanel choice labels", () => {
  it("every movement, grid, light, diagonal and easing choice shows a plain label, never its stored value", async () => {
    const documents = storeWith(buildWorldSettingsDoc("w1", undefined, "ws1"), buildSceneDoc("w1", {}, "scene1"));
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents }) });
    const options: { value: string; label: string }[] = [];
    for (const trigger of document.querySelectorAll<HTMLElement>('[aria-haspopup="listbox"]')) {
      const read = await readOptions(trigger);
      read.values.forEach((value, i) => options.push({ value, label: read.labels[i] }));
    }
    const shown = options.filter((o) => RAW.includes(o.value));
    expect(shown.length).toBeGreaterThanOrEqual(RAW.length);
    for (const o of shown) {
      const label = o.label;
      expect(RAW).not.toContain(label);
      // The test translator echoes keys, so the shown text is the key: it must be a catalog entry.
      expect(enSource).toContain(`"${label}":`);
    }
  });
});
