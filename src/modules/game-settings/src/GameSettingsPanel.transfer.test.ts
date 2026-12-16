import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { DocumentStore, type WireDocument } from "@shadowcat/core";
import GameSettingsPanel from "./GameSettingsPanel.svelte";
import { buildWorldSettingsDoc } from "@shadowcat/core/test";

// The panel's dice-sound picker fetches the asset list in an effect; jsdom has no server for it.
vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return { ...actual, listAssets: vi.fn().mockResolvedValue([]) };
});

/** A store holding the given documents.
 * @param docs The documents to seed.
 * @returns The seeded store.
 * @example
 * storeWith(buildWorldSettingsDoc("w1", undefined, "ws1"));
 */
function storeWith(...docs: WireDocument[]): DocumentStore {
  const store = new DocumentStore();
  store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: docs.map((doc) => ({ op: "create" as const, doc })) });
  return store;
}

describe("world settings transfer in the panel", () => {
  it("passes a world settings transfer to the layout", () => {
    const documents = storeWith(buildWorldSettingsDoc("w1", undefined, "ws1"));
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents, dispatchIntent: vi.fn() }) });
    expect(screen.getByTestId("settings-transfer")).toBeTruthy();
    expect(screen.getByTestId("settings-export")).toBeTruthy();
  });

  it("a player sees no settings and no transfer toolbar", () => {
    const documents = storeWith(buildWorldSettingsDoc("w1", undefined, "ws1"));
    const { container } = render(GameSettingsPanel, { context: setAppContextForTest({ role: "player", world: "w1", documents, dispatchIntent: vi.fn() }) });
    expect(screen.queryByTestId("settings-transfer")).toBeNull();
    const pages = Array.from(container.querySelectorAll("[data-category]")).map((el) => el.getAttribute("data-category"));
    expect(pages.filter((id) => id !== "all")).toEqual([]);
  });
});
