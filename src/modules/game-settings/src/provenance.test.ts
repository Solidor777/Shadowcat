import { render, screen, fireEvent } from "@testing-library/svelte";
import { describe, it, expect, vi } from "vitest";
import { DocumentStore, deterministicId, SYSTEM_DEFAULTS_DOC_TYPE, type WireDocument } from "@shadowcat/core";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { i18n } from "@shadowcat/ui-kit";
import GameSettingsPanel from "./GameSettingsPanel.svelte";
import { buildWorldSettingsDoc, buildSystemDefaultsDoc } from "@shadowcat/core/test";

// Suppress listAssets fetch: the panel's dice-sound picker calls listAssets in an $effect
// which hits /api/... in jsdom.
vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return {
    ...actual,
    listAssets: vi.fn().mockResolvedValue([]),
  };
});

function gmStoreWith(...docs: WireDocument[]) {
  const s = new DocumentStore();
  s.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: docs.map((doc) => ({ op: "create", doc })) });
  return s;
}

// The reset button's accessible name carries the setting it resets, which only the catalog-backed
// `t` can render (the fixture's identity-echo `t` drops interpolation params), so these tests read
// the panel exactly as a user does.
const t = (k: string, p?: Parameters<typeof i18n.t>[1]) => i18n.t(k, p);

describe("settings reset arrows", () => {
  it("shows a reset arrow beside a world value that differs from the system default", () => {
    const sd = buildSystemDefaultsDoc("w1", { scene: { fog: false } }, deterministicId("w1", SYSTEM_DEFAULTS_DOC_TYPE));
    const ws = buildWorldSettingsDoc("w1", { scene: { fog: true } }, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(sd, ws), dispatchIntent: vi.fn(), t }) });
    expect(screen.getByRole("button", { name: "Reset Fog" })).toBeTruthy();
  });

  it("reset clears the world leaf (writes null) so resolution falls through to the system layer", async () => {
    const dispatchIntent = vi.fn();
    const sd = buildSystemDefaultsDoc("w1", { scene: { fog: false } }, deterministicId("w1", SYSTEM_DEFAULTS_DOC_TYPE));
    const ws = buildWorldSettingsDoc("w1", { scene: { fog: true } }, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(sd, ws), dispatchIntent, t }) });
    await fireEvent.click(screen.getByRole("button", { name: "Reset Fog" }));
    // A CLEAR, never a client-resolved literal: null and absent are
    // wire-equivalent, so the leaf falls through to the system layer.
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "ws1", changes: [{ path: "/engine/scene/fog", old: true, new: null }] },
    ]);
  });

  it("shows no reset arrow when the world doc authors no leaf", () => {
    // The seeded world doc is the empty overlay: it authors nothing, so the
    // system layer supplies the value and there is no stored leaf to clear.
    const sd = buildSystemDefaultsDoc("w1", { scene: { fog: true } }, deterministicId("w1", SYSTEM_DEFAULTS_DOC_TYPE));
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(sd, ws), dispatchIntent: vi.fn(), t }) });
    expect(screen.queryByRole("button", { name: "Reset Fog" })).toBeNull();
  });

  it("shows no reset arrow when the world fog equals the system default", () => {
    const sd = buildSystemDefaultsDoc("w1", { scene: { fog: true } }, deterministicId("w1", SYSTEM_DEFAULTS_DOC_TYPE));
    const ws = buildWorldSettingsDoc("w1", { scene: { fog: true } }, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(sd, ws), dispatchIntent: vi.fn(), t }) });
    expect(screen.queryByRole("button", { name: "Reset Fog" })).toBeNull();
  });

  it("names the fog row with its own visible label", () => {
    const ws = buildWorldSettingsDoc("w1", undefined, "ws1");
    render(GameSettingsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: gmStoreWith(ws), dispatchIntent: vi.fn(), t }) });
    expect(screen.getAllByText("Fog").length).toBeGreaterThan(0);
  });
});
