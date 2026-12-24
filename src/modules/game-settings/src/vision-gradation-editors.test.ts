import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/svelte";
import { setAppContextForTest, pickOption, readOptions } from "@shadowcat/ui-kit/test";
import { i18n } from "@shadowcat/ui-kit";
import {
  DocumentStore,
  ContributionRegistry,
  VISION_TREATMENT_CONTRACT,
  buildSceneDoc,
  type LightGradationEngine,
  type VisionModesEngine,
  type WireDocument,
  type WireOperation,
} from "@shadowcat/core";
import GameSettingsPanel from "./GameSettingsPanel.svelte";
import { buildLightGradationDoc, buildVisionModesDoc, buildWorldSettingsDoc, buildDiceSettingsDoc, buildChatSettingsDoc } from "@shadowcat/core/test";

// Suppress listAssets fetch: the panel's dice-sound picker calls listAssets in an $effect
// which hits /api/... in jsdom.
vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return {
    ...actual,
    listAssets: vi.fn().mockResolvedValue([]),
  };
});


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
function storeWith(...docs: WireDocument[]): DocumentStore {
  const s = new DocumentStore();
  s.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: docs.map((doc) => ({ op: "create" as const, doc })) });
  return s;
}

// Every per-row control is named by its field AND its row ("Default range (cells) for vision mode
// darkvision"), which only the catalog-backed `t` renders — the fixture's identity-echo `t` drops
// interpolation params, so every row would share one name.
const t = (k: string, p?: Parameters<typeof i18n.t>[1]) => i18n.t(k, p);

/** The seeded gradation doc's raw stored band array (unsorted, as stored). */
const seedBands = () => [
  { name: "bright", minIllumination: 0.67 },
  { name: "dim", minIllumination: 0.34 },
  { name: "dark", minIllumination: 0.0 },
];

function renderPanel(dispatchIntent: (ops: WireOperation[]) => void, docs: WireDocument[]) {
  // The server seeds the world-settings document at world creation, and the vision page needs it.
  const seeded = docs.some((doc) => doc.doc_type === "world-settings") ? docs : [buildWorldSettingsDoc("w1", undefined, "ws-seed"), ...docs];
  return render(GameSettingsPanel, {
    context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(...seeded), dispatchIntent, t }),
  });
}

describe("gradation band editor", () => {
  it("game settings has no primary button in any section", () => {
    const chatEngine = { markdown: null, html: null, images: null, hyperlinks: null, emails: null, link_previews: null, blind_visible_to_players: null, blind_visible_to_actor_owner: null };
    const { container } = renderPanel(vi.fn(), [
      buildWorldSettingsDoc("w1", { activeScene: "scene1" }, "ws1"),
      buildSceneDoc("w1", {}, "scene1"),
      buildLightGradationDoc("w1", undefined, "lg1"),
      buildVisionModesDoc("w1", undefined, "vm1"),
      buildDiceSettingsDoc("w1", { mode: "total", direction: "high_wins", channel_overrides: {} }, "dice1"),
      buildChatSettingsDoc("w1", chatEngine, "chat1"),
    ]);
    // World defaults, gradation, vision modes, dice, chat, audio and scene all render as sections.
    expect(container.querySelectorAll(".sc-settings-section").length).toBeGreaterThanOrEqual(6);
    expect(container.querySelector('[aria-haspopup="listbox"][aria-label^="Restriction: "]')).not.toBeNull();
    expect(container.querySelectorAll("button").length).toBeGreaterThan(3);
    expect(container.querySelectorAll(".btn-primary")).toHaveLength(0);
  });

  it("add appends a uniquely-named band via a whole-array write with the raw stored bands as old", async () => {
    const dispatchIntent = vi.fn();
    renderPanel(dispatchIntent, [buildLightGradationDoc("w1", undefined, "lg1")]);
    await fireEvent.click(screen.getByLabelText("Add band"));
    expect(dispatchIntent).toHaveBeenCalledWith([
      {
        op: "update",
        doc_id: "lg1",
        changes: [{ path: "/engine/bands", old: seedBands(), new: [...seedBands(), { name: "band-1", minIllumination: 0.5 }] }],
      },
    ]);
  });

  it("remove drops the band via a whole-array write", async () => {
    const dispatchIntent = vi.fn();
    renderPanel(dispatchIntent, [buildLightGradationDoc("w1", undefined, "lg1")]);
    await fireEvent.click(screen.getByLabelText("Remove band dim"));
    expect(dispatchIntent).toHaveBeenCalledWith([
      {
        op: "update",
        doc_id: "lg1",
        changes: [{ path: "/engine/bands", old: seedBands(), new: [seedBands()[0], seedBands()[2]] }],
      },
    ]);
  });

  it("a threshold edit still writes the indexed pointer with the raw stored value as old", async () => {
    const dispatchIntent = vi.fn();
    renderPanel(dispatchIntent, [buildLightGradationDoc("w1", undefined, "lg1")]);
    await typeAndLeave(screen.getByLabelText("Floor for band dark"), "0.1");
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "lg1", changes: [{ path: "/engine/bands/2/minIllumination", old: 0, new: 0.1 }] },
    ]);
  });
});

describe("vision-mode editor", () => {
  const seededModes = () => (buildVisionModesDoc("w1").engine as VisionModesEngine).modes;

  it("the floor dropdown options derive from the resolved gradation, not a hardcoded list", async () => {
    const gradation: LightGradationEngine = { bands: [{ name: "gloom", minIllumination: 0.2 }, { name: "noon", minIllumination: 0.9 }] };
    renderPanel(vi.fn(), [buildLightGradationDoc("w1", gradation, "lg1"), buildVisionModesDoc("w1", undefined, "vm1")]);
    const select = screen.getByLabelText(/^Illumination floor for vision mode normal(: .*)?$/);
    // resolveGradation sorts brightest-first; the seeded "dim"/"dark" floors are absent from a
    // custom gradation, so "dim" (normal's stored floor) appears once as the raw-value fallback.
    expect((await readOptions(select)).values).toEqual(["noon", "gloom", "dim"]);
  });

  it("floor, range, perceives, requiresLos, and name edits write per-field pointers with raw olds", async () => {
    const dispatchIntent = vi.fn();
    renderPanel(dispatchIntent, [buildLightGradationDoc("w1", undefined, "lg1"), buildVisionModesDoc("w1", undefined, "vm1")]);

    await pickOption(screen.getByLabelText(/^Illumination floor for vision mode darkvision(: .*)?$/), { value: "dim" });
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "vm1", changes: [{ path: "/engine/modes/darkvision/illuminationFloor", old: "dark", new: "dim" }] },
    ]);

    await typeAndLeave(screen.getByLabelText("Default range (cells) for vision mode darkvision"), "24");
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "vm1", changes: [{ path: "/engine/modes/darkvision/defaultRange", old: 12, new: 24 }] },
    ]);

    await pickOption(screen.getByLabelText(/^Perceives for vision mode tremorsense(: .*)?$/), { value: "terrain" });
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "vm1", changes: [{ path: "/engine/modes/tremorsense/perceives", old: "creatures", new: "terrain" }] },
    ]);

    await fireEvent.click(screen.getByLabelText("Sight line for vision mode tremorsense"));
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "vm1", changes: [{ path: "/engine/modes/tremorsense/requiresLos", old: false, new: true }] },
    ]);

    await fireEvent.change(screen.getByLabelText("Name for vision mode normal"), { target: { value: "Normal sight" } });
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "vm1", changes: [{ path: "/engine/modes/normal/name", old: "Normal", new: "Normal sight" }] },
    ]);
  });

  it("a render-hint kind switch writes a tagged hint object with that kind's defaults, and none writes null", async () => {
    const dispatchIntent = vi.fn();
    renderPanel(dispatchIntent, [buildVisionModesDoc("w1", undefined, "vm1")]);

    await pickOption(screen.getByLabelText(/^Render hint for vision mode normal(: .*)?$/), { value: "colorWash" });
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "vm1", changes: [{ path: "/engine/modes/normal/renderHint", old: null, new: { kind: "colorWash", color: "#808080", opacity: 0.25 } }] },
    ]);

    await pickOption(screen.getByLabelText(/^Render hint for vision mode normal(: .*)?$/), { value: "outline" });
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "vm1", changes: [{ path: "/engine/modes/normal/renderHint", old: null, new: { kind: "outline", color: "#ffffff" } }] },
    ]);

    await pickOption(screen.getByLabelText(/^Render hint for vision mode darkvision(: .*)?$/), { value: "" });
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "vm1", changes: [{ path: "/engine/modes/darkvision/renderHint", old: { kind: "desaturate" }, new: null }] },
    ]);
  });

  it("the seeded darkvision hint shows as desaturate and no hint shows as none", async () => {
    renderPanel(vi.fn(), [buildVisionModesDoc("w1", undefined, "vm1")]);
    expect((await readOptions(screen.getByLabelText(/^Render hint for vision mode darkvision(: .*)?$/))).selected).toBe("desaturate");
    expect((await readOptions(screen.getByLabelText(/^Render hint for vision mode normal(: .*)?$/))).selected).toBe("");
  });

  it("color wash colour and opacity edits replace the whole hint, keeping the other field", async () => {
    const dispatchIntent = vi.fn();
    const wash = { kind: "colorWash", color: "#00aa00", opacity: 0.25 };
    const modes = { normal: { ...seededModes().normal, renderHint: wash } };
    renderPanel(dispatchIntent, [buildVisionModesDoc("w1", { modes } as VisionModesEngine, "vm1")]);

    await fireEvent.change(screen.getByLabelText("Render hint color for vision mode normal"), { target: { value: "#112233" } });
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "vm1", changes: [{ path: "/engine/modes/normal/renderHint", old: wash, new: { ...wash, color: "#112233" } }] },
    ]);

    await typeAndLeave(screen.getByLabelText("Render hint opacity for vision mode normal"), "0.5");
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "vm1", changes: [{ path: "/engine/modes/normal/renderHint", old: wash, new: { ...wash, opacity: 0.5 } }] },
    ]);
  });

  it("the custom option appears only with a registered treatment, defaults to it, and edits treatment and params", async () => {
    const dispatchIntent = vi.fn();
    const contributions = new ContributionRegistry();
    contributions.contribute(
      { id: "m:bs", contract: VISION_TREATMENT_CONTRACT, component: null, visionTreatment: { kind: "blood-sense", resolve: () => ({ shape: "none" }) } },
      { module: "m" },
    );
    const custom = { kind: "custom", treatment: "blood-sense", params: { a: 1 } };
    const modes = { ...seededModes(), normal: { ...seededModes().normal, renderHint: custom } };
    render(GameSettingsPanel, {
      context: setAppContextForTest({
        role: "gm", world: "w1", dispatchIntent, t, contributions,
        documents: storeWith(buildWorldSettingsDoc("w1", undefined, "ws-seed"), buildVisionModesDoc("w1", { modes } as VisionModesEngine, "vm1")),
      }),
    });

    await fireEvent.change(screen.getByLabelText("Render hint parameters for vision mode normal"), { target: { value: '{"a":2}' } });
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "vm1", changes: [{ path: "/engine/modes/normal/renderHint", old: custom, new: { ...custom, params: { a: 2 } } }] },
    ]);

    await fireEvent.change(screen.getByLabelText("Render hint treatment for vision mode normal"), { target: { value: "other" } });
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "vm1", changes: [{ path: "/engine/modes/normal/renderHint", old: custom, new: { ...custom, treatment: "other" } }] },
    ]);

    dispatchIntent.mockClear();
    await fireEvent.change(screen.getByLabelText("Render hint parameters for vision mode normal"), { target: { value: "{nope" } });
    expect(dispatchIntent).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("not valid JSON");

    await pickOption(screen.getByLabelText(/^Render hint for vision mode darkvision(: .*)?$/), { value: "custom" });
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "vm1", changes: [{ path: "/engine/modes/darkvision/renderHint", old: { kind: "desaturate" }, new: { kind: "custom", treatment: "blood-sense", params: null } }] },
    ]);
  });

  it("without a registered treatment the render-hint select offers no custom option", async () => {
    renderPanel(vi.fn(), [buildVisionModesDoc("w1", undefined, "vm1")]);
    const select = screen.getByLabelText(/^Render hint for vision mode normal(: .*)?$/);
    expect((await readOptions(select)).values).toEqual(["", "desaturate", "colorWash", "outline"]);
  });

  it("a treatment registered after the panel mounted makes the custom option appear", async () => {
    const contributions = new ContributionRegistry();
    render(GameSettingsPanel, {
      context: setAppContextForTest({
        role: "gm", world: "w1", dispatchIntent: vi.fn(), t, contributions,
        documents: storeWith(buildWorldSettingsDoc("w1", undefined, "ws-seed"), buildVisionModesDoc("w1", undefined, "vm1")),
      }),
    });
    const select = screen.getByLabelText(/^Render hint for vision mode normal(: .*)?$/);
    expect((await readOptions(select)).values).not.toContain("custom");

    contributions.contribute(
      { id: "m:bs", contract: VISION_TREATMENT_CONTRACT, component: null, visionTreatment: { kind: "blood-sense", resolve: () => ({ shape: "none" }) } },
      { module: "m" },
    );
    await waitFor(async () => expect((await readOptions(select)).values).toContain("custom"));
  });

  it("add creates a custom-N mode with a full descriptor literal (old: null); a second add picks the next free N", async () => {
    const dispatchIntent = vi.fn((ops: WireOperation[]) => {
      // Apply the intent back so the panel re-derives from the confirmed state.
      const change = ops[0];
      if (change.op === "update") {
        store.applyCommand({ seq: store.appliedSeq + 1, world_id: "w1", author: "a", ts: 0, ops: [change] });
      }
    });
    const store = storeWith(buildWorldSettingsDoc("w1", undefined, "ws-seed"), buildLightGradationDoc("w1", undefined, "lg1"), buildVisionModesDoc("w1", undefined, "vm1"));
    render(GameSettingsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: store, dispatchIntent, t }),
    });

    const expected = (id: string) => ({
      id, name: id, illuminationFloor: "dark", defaultRange: 12, perceives: "terrain", requiresLos: true, renderHint: null,
    });
    await fireEvent.click(screen.getByLabelText("Add mode"));
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "vm1", changes: [{ path: "/engine/modes/custom-1", old: null, new: expected("custom-1") }] },
    ]);
    await fireEvent.click(screen.getByLabelText("Add mode"));
    expect(dispatchIntent).toHaveBeenLastCalledWith([
      { op: "update", doc_id: "vm1", changes: [{ path: "/engine/modes/custom-2", old: null, new: expected("custom-2") }] },
    ]);
  });

  it("remove replaces the whole modes map minus the removed id", async () => {
    const dispatchIntent = vi.fn();
    renderPanel(dispatchIntent, [buildVisionModesDoc("w1", undefined, "vm1")]);
    await fireEvent.click(screen.getByLabelText("Remove vision mode tremorsense"));
    const next = seededModes();
    delete next.tremorsense;
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "vm1", changes: [{ path: "/engine/modes", old: seededModes(), new: next }] },
    ]);
  });

  it("a blank name edit dispatches nothing", async () => {
    const dispatchIntent = vi.fn();
    renderPanel(dispatchIntent, [buildVisionModesDoc("w1", undefined, "vm1")]);
    await fireEvent.change(screen.getByLabelText("Name for vision mode normal"), { target: { value: "   " } });
    expect(dispatchIntent).not.toHaveBeenCalled();
  });

  it("a mode entry predating the descriptor-v2 fields displays the server's defaults (terrain, LOS-gated)", async () => {
    // A legacy stored entry lacks `perceives`/`requiresLos` keys entirely; the server resolves
    // them as `terrain`/`true` (the serde defaults), so the controls must display exactly that.
    const legacy = {
      id: "normal", name: "Normal", illuminationFloor: "dim", defaultRange: 0, renderHint: null,
    } as unknown as VisionModesEngine["modes"][string];
    renderPanel(vi.fn(), [buildVisionModesDoc("w1", { modes: { normal: legacy } }, "vm1")]);
    expect((screen.getByLabelText("Sight line for vision mode normal") as HTMLInputElement).checked).toBe(true);
    expect((await readOptions(screen.getByLabelText(/^Perceives for vision mode normal(: .*)?$/))).selected).toBe("terrain");
  });
});

describe("remove buttons", () => {
  it("every band and vision-mode remove button is a danger button", () => {
    const { container } = renderPanel(vi.fn(), [
      buildLightGradationDoc("w1", undefined, "lg1"),
      buildVisionModesDoc("w1", undefined, "vm1"),
    ]);
    const removes = [...container.querySelectorAll("button")].filter((x) => /^Remove (band|vision mode) /.test(x.getAttribute("aria-label") ?? ""));
    expect(removes.length).toBeGreaterThan(1);
    for (const btn of removes) expect(btn.classList.contains("btn-danger")).toBe(true);
  });
});
