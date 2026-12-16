import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { i18n } from "@shadowcat/ui-kit";
import {
  DocumentStore,
  ContributionRegistry,
  VISION_TREATMENT_CONTRACT,
  type Resource,
  type VisionModesEngine,
  type WireDocument,
} from "@shadowcat/core";
import GameSettingsPanel from "./GameSettingsPanel.svelte";
import { buildResourceRegistryDoc, buildVisionModesDoc, buildWorldSettingsDoc } from "@shadowcat/core/test";

// Suppress listAssets fetch: the panel's dice-sound picker calls listAssets in an $effect
// which hits /api/... in jsdom.
vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return {
    ...actual,
    listAssets: vi.fn().mockResolvedValue([]),
  };
});

/** Builds a store holding `docs`. */
function storeWith(...docs: WireDocument[]): DocumentStore {
  const s = new DocumentStore();
  s.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: docs.map((doc) => ({ op: "create" as const, doc })) });
  return s;
}

// Per-row controls are named by field and key, which only the catalog-backed `t` renders.
const t = (k: string, p?: Parameters<typeof i18n.t>[1]) => i18n.t(k, p);

/** One tracked and one mirror resource, so a formula input and a plain row both exist. */
const RESOURCES: Record<string, Resource> = {
  hp: { name: "HP", order: 0, binding: { kind: "tracked", max: 20, recover: { turn_start: 0, turn_end: 0, round_start: 0, round_end: 0 } } },
};

/** Renders the panel over a resource registry and the world-settings document. */
function renderPanel(extra: Record<string, unknown> = {}, docs: WireDocument[] = []) {
  const dispatchIntent = vi.fn();
  render(GameSettingsPanel, {
    context: setAppContextForTest({
      role: "gm",
      world: "w1",
      dispatchIntent,
      t,
      documents: storeWith(buildWorldSettingsDoc("w1", undefined, "ws1"), buildResourceRegistryDoc("w1", RESOURCES, "rr1"), ...docs),
      ...extra,
    }),
  });
  return dispatchIntent;
}

/** The text of every live status region, where the "Saved" note renders. */
function statuses(): (string | null)[] {
  return screen.getAllByRole("status").map((el) => el.textContent);
}

describe("game settings saved note", () => {
  it("shows no Saved note for a draft new-resource key, or an add the checks refuse", async () => {
    const dispatchIntent = renderPanel();
    await fireEvent.change(screen.getByLabelText("Key"), { target: { value: "Bad Key!" } });
    expect(statuses()).not.toContain("Saved");
    await fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(dispatchIntent).not.toHaveBeenCalled();
    expect(statuses()).not.toContain("Saved");
  });

  it("shows Saved once an added resource key is dispatched", async () => {
    const dispatchIntent = renderPanel();
    await fireEvent.change(screen.getByLabelText("Key"), { target: { value: "mana" } });
    await fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(dispatchIntent).toHaveBeenCalled();
    expect(statuses()).toContain("Saved");
  });

  it("shows no Saved note for an invalid formula, and Saved for a valid one", async () => {
    const dispatchIntent = renderPanel();
    const max = screen.getByLabelText("Max for resource hp");
    await fireEvent.change(max, { target: { value: "1 +" } });
    expect(dispatchIntent).not.toHaveBeenCalled();
    expect(statuses()).not.toContain("Saved");
    await fireEvent.change(max, { target: { value: "speed" } });
    expect(dispatchIntent).toHaveBeenCalled();
    expect(statuses()).toContain("Saved");
  });

  it("shows no Saved note for invalid render-hint parameter JSON, and Saved for valid JSON", async () => {
    const contributions = new ContributionRegistry();
    contributions.contribute(
      { id: "m:bs", contract: VISION_TREATMENT_CONTRACT, component: null, visionTreatment: { kind: "blood-sense", resolve: () => ({ shape: "none" }) } },
      { module: "m" },
    );
    const seeded = (buildVisionModesDoc("w1").engine as VisionModesEngine).modes;
    const custom = { kind: "custom", treatment: "blood-sense", params: { a: 1 } };
    const modes = { ...seeded, normal: { ...seeded.normal, renderHint: custom } };
    const dispatchIntent = renderPanel({ contributions }, [buildVisionModesDoc("w1", { modes } as VisionModesEngine, "vm1")]);
    const params = screen.getByLabelText("Render hint parameters for vision mode normal");
    await fireEvent.change(params, { target: { value: "{nope" } });
    expect(dispatchIntent).not.toHaveBeenCalled();
    expect(statuses()).not.toContain("Saved");
    await fireEvent.change(params, { target: { value: '{"a":2}' } });
    expect(dispatchIntent).toHaveBeenCalled();
    expect(statuses()).toContain("Saved");
  });
});
