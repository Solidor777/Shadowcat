import { describe, it, expect, vi } from "vitest";
import { render, fireEvent } from "@testing-library/svelte";
import { ACTOR_SHEET_SECTION_CONTRACT, ContributionRegistry, sheetContract, DocumentStore, envelope } from "@shadowcat/core";
import { pickOption, setAppContextForTest } from "@shadowcat/ui-kit/test";
import { DialogHost } from "@shadowcat/ui-kit";
import ActorSheet from "./ActorSheet.svelte";
import SectionProbe from "./__fixtures__/SectionProbe.svelte";
import SectionProbeAlt from "./__fixtures__/SectionProbeAlt.svelte";
import { sheetActor } from "./index";

// Suppress listAssets fetch: EmissionEditor calls listAssets($effect) which hits /api/... in jsdom.
vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return {
    ...actual,
    listAssets: vi.fn().mockResolvedValue([]),
  };
});

/** Builds an actor doc on the three-band shape: `name` (envelope) is pulled out of the
 * legacy flat fixture object, the rest lands in `engine` (the actor's engine-owned body). */
function storeWith(fields: Record<string, unknown>) {
  const { name, ...engine } = fields;
  const s = new DocumentStore();
  s.applyCommand({
    seq: 1, world_id: "w1", author: "u", ts: 0,
    ops: [{ op: "create", doc: envelope("w1", "actor", null, {}, "a1", engine, (name as string | null) ?? null) }],
  });
  return s;
}

/** Builds a TOKEN doc ("t1") with an embedded, instanced actor copy at `/embedded/actor/0`
 * (mirrors `resolveDocRef`'s instanced-token resolution: `docId` resolves to the token,
 * `systemPrefix` to `/embedded/actor/0/system`). */
function storeWithEmbeddedActor(fields: Record<string, unknown>) {
  const { name, ...engine } = fields;
  const s = new DocumentStore();
  const embeddedActor = envelope("w1", "actor", null, {}, "embedded-a0", engine, (name as string | null) ?? null);
  const token = envelope("w1", "token", "scene1", {}, "t1", { x: 0, y: 0, w: 100, h: 100, rotation: 0, visual: null, actor_id: null, overrides: null, face: null }, null);
  token.embedded = { actor: [embeddedActor] };
  s.applyCommand({ seq: 1, world_id: "w1", author: "u", ts: 0, ops: [{ op: "create", doc: token }] });
  return s;
}

/** Types into a field and leaves it.
 * @param field The input.
 * @param value The text typed.
 * @example
 * ```
 * await fireEvent.change(input, { target: { value: "5" } });
 * ```
 */
async function typeAndLeave(field: Element, value: string): Promise<void> {
  await fireEvent.input(field, { target: { value } });
  await fireEvent.blur(field);
}

describe("module-sheet-actor registration", () => {
  it("registers ActorSheet under shadowcat.sheet:actor at priority 0", () => {
    const contributions = new ContributionRegistry();
    // Mirrors the real ModuleContext.contributions wrapper (`ModuleRegistry.activate`): a
    // 1-arg contribute(c) closure that auto-injects the module id — the module entry never
    // self-declares it, matching every other first-party module.
    sheetActor.register({
      contributions: { contribute: (c: Parameters<typeof contributions.contribute>[0]) => contributions.contribute(c, { module: "sheet-actor" }) },
    } as never);
    const entry = contributions.entriesFor(sheetContract("actor"))[0];
    expect(entry?.contribution.sheet?.priority).toBe(0);
    expect(entry?.module).toBe("sheet-actor");
  });
});

describe("ActorSheet contributed sections", () => {
  const fields = { name: "Goblin", displayName: "Creature", faction: null, shape: "square", size: { w: 1, h: 1 }, conditions: [], prototype: false, visual: { kind: "image", asset: "x" } };

  it("provides the actor-sheet-section contract", () => {
    expect(sheetActor.manifest.provides).toContainEqual({ contract: ACTOR_SHEET_SECTION_CONTRACT, cardinality: "multi" });
  });

  it("renders every contributed section with the sheet's docId and systemPrefix, in order", () => {
    const contributions = new ContributionRegistry();
    contributions.contribute({ id: "late", contract: ACTOR_SHEET_SECTION_CONTRACT, order: 2, component: SectionProbeAlt }, { module: "m2" });
    contributions.contribute({ id: "early", contract: ACTOR_SHEET_SECTION_CONTRACT, order: 1, component: SectionProbe }, { module: "m1" });
    const context = setAppContextForTest({ documents: storeWith(fields), contributions, canEdit: () => true });
    const { getAllByTestId } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });
    expect(getAllByTestId("section-probe").map((n) => n.textContent)).toEqual(["a1|/system", "alt:a1|/system"]);
  });

  it("renders a section contributed after the sheet opened", async () => {
    const contributions = new ContributionRegistry();
    const context = setAppContextForTest({ documents: storeWith(fields), contributions, canEdit: () => true });
    const { findByTestId, queryByTestId } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });
    expect(queryByTestId("section-probe")).toBeNull();
    contributions.contribute({ id: "s", contract: ACTOR_SHEET_SECTION_CONTRACT, component: SectionProbe }, { module: "m" });
    expect((await findByTestId("section-probe")).textContent).toBe("a1|/system");
  });
});

describe("ActorSheet effects", () => {
  it("lists the actor's effects with their origin", () => {
    const documents = storeWith({ name: "Goblin", displayName: "Creature", faction: null, shape: "square", size: { w: 1, h: 1 }, conditions: [], prototype: false, visual: { kind: "image", asset: "x" } });
    const effect = envelope("w1", "effect", null, {}, "eff-1", { active: true, transfer: false, duration: null, origin: { label: "Aldric" } }, "Bless");
    const actor = documents.get("a1")!;
    documents.applyCommand({ seq: 2, world_id: "w1", author: "u", ts: 0, ops: [{ op: "delete", doc: actor }, { op: "create", doc: { ...actor, embedded: { effect: [effect] } } }] });
    const context = setAppContextForTest({ documents, canEdit: () => true, t: (k, p) => (p ? k + ":" + p.origin : k) });
    const { getByTestId } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });
    expect(getByTestId("effects-list:eff-1").textContent).toContain("effects.origin:Aldric");
  });
});

describe("ActorSheet edits", () => {
  it("renders the faction and shape controls as listbox buttons and writes a picked shape", async () => {
    const calls: unknown[] = [];
    const documents = storeWith({ name: "Goblin", displayName: "Creature", faction: null, shape: "square", size: { w: 1, h: 1 }, conditions: [], prototype: false, visual: { kind: "image", asset: "x" } });
    const context = setAppContextForTest({ documents, dispatchIntent: (ops) => calls.push(ops), canEdit: () => true });
    const { getByLabelText } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });
    expect(getByLabelText("sheetActor.faction").getAttribute("aria-haspopup")).toBe("listbox");
    expect(getByLabelText("sheetActor.shape").getAttribute("aria-haspopup")).toBe("listbox");
    await pickOption(getByLabelText("sheetActor.shape"), { value: "circle" });
    expect(calls).toEqual([[{ op: "update", doc_id: "a1", changes: [{ path: "/engine/shape", old: "square", new: "circle" }] }]]);
  });

  it("lets a GM assign the actor's owner with the raw stored owner as old, and hides the control from a player", async () => {
    const calls: unknown[] = [];
    const fields = { name: "Goblin", displayName: "Creature", faction: null, shape: "square", size: { w: 1, h: 1 }, conditions: [], prototype: false, visual: { kind: "image", asset: "x" } };
    const members = new Map([["u1", "Ann"], ["u2", "Bo"]]);
    const gm = render(ActorSheet, {
      props: { docId: "a1", systemPrefix: "/system" },
      context: setAppContextForTest({ role: "gm", documents: storeWith(fields), dispatchIntent: (ops) => calls.push(ops), canEdit: () => true, members }),
    });
    await pickOption(gm.getByLabelText("sheetActor.owner"), { value: "u2" });
    expect(calls).toEqual([[{ op: "update", doc_id: "a1", changes: [{ path: "/owner", old: null, new: "u2" }] }]]);
    gm.unmount();

    const player = render(ActorSheet, {
      props: { docId: "a1", systemPrefix: "/system" },
      context: setAppContextForTest({ role: "player", documents: storeWith(fields), canEdit: () => true, members }),
    });
    expect(player.queryByLabelText("sheetActor.owner")).toBeNull();
  });

  it("edits the name with the real pre-image", async () => {
    const calls: unknown[] = [];
    const documents = storeWith({ name: "Goblin", displayName: "Creature", faction: null, shape: "square", size: { w: 1, h: 1 }, conditions: [], prototype: false, visual: { kind: "image", asset: "x" } });
    const context = setAppContextForTest({ documents, dispatchIntent: (ops) => calls.push(ops), canEdit: () => true });
    const { getByLabelText } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });
    await fireEvent.change(getByLabelText("sheetActor.name"), { target: { value: "Orc" } });
    expect(calls).toEqual([[{ op: "update", doc_id: "a1", changes: [{ path: "/name", old: "Goblin", new: "Orc" }] }]]);
  });

  it("disables controls for a non-editor (canEdit false)", () => {
    const documents = storeWith({ name: "Goblin", displayName: "Creature", faction: null, shape: "square", size: { w: 1, h: 1 }, conditions: [], prototype: false, visual: { kind: "image", asset: "x" } });
    const context = setAppContextForTest({ documents, canEdit: () => false, role: "player" });
    const { getByLabelText } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });
    expect((getByLabelText("sheetActor.name") as HTMLInputElement).disabled).toBe(true);
  });

  it("editing sizeW dispatches the real current {w,h} pair as old, preserving h in new", async () => {
    const calls: unknown[] = [];
    const documents = storeWith({ name: "Goblin", displayName: "Creature", faction: null, shape: "square", size: { w: 2, h: 3 }, conditions: [], prototype: false, visual: { kind: "image", asset: "x" } });
    const context = setAppContextForTest({ documents, dispatchIntent: (ops) => calls.push(ops), canEdit: () => true });
    const { getByLabelText } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });
    await typeAndLeave(getByLabelText("sheetActor.sizeW"), "5");
    expect(calls).toEqual([[{ op: "update", doc_id: "a1", changes: [{ path: "/engine/size", old: { w: 2, h: 3 }, new: { w: 5, h: 3 } }] }]]);
  });

  // Pins: a second edit in the same rendered instance reads the FIRST edit's result as `old`,
  // not the doc snapshot frozen at first render — `ctx.documents.get()` must be re-derived on
  // each dispatch, or the second dispatch's `old` is still the pre-edit doc's field.
  it("a second edit in the same instance dispatches a fresh old reflecting the first edit", async () => {
    const calls: unknown[] = [];
    const documents = storeWith({ name: "Goblin", displayName: "Creature", faction: null, shape: "square", size: { w: 1, h: 1 }, conditions: [], prototype: false, visual: { kind: "image", asset: "x" } });
    const dispatchIntent = (ops: unknown) => {
      calls.push(ops);
      // Simulate the server confirming the intent: apply it back onto the store as an
      // authoritative command so the reactive subscribers (subscribe()-calling deriveds) re-run.
      const changes = (ops as { changes: { path: string; new: unknown }[] }[])[0].changes;
      documents.applyCommand({
        seq: documents.appliedSeq + 1, world_id: "w1", author: "u", ts: 0,
        ops: [{ op: "update", doc_id: "a1", changes }],
      });
    };
    const context = setAppContextForTest({ documents, dispatchIntent, canEdit: () => true });
    const { getByLabelText } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });

    await fireEvent.change(getByLabelText("sheetActor.name"), { target: { value: "Orc" } });
    await fireEvent.change(getByLabelText("sheetActor.name"), { target: { value: "Orc Warlord" } });

    expect(calls).toEqual([
      [{ op: "update", doc_id: "a1", changes: [{ path: "/name", old: "Goblin", new: "Orc" }] }],
      [{ op: "update", doc_id: "a1", changes: [{ path: "/name", old: "Orc", new: "Orc Warlord" }] }],
    ]);
  });

  // Combines the compound-field and repeat-edit scenarios. Pins: editing sizeH after sizeW
  // reads the FIRST edit's w back as old/new from a re-derived doc, not a frozen pre-render
  // snapshot that would revert w to its original value on the second dispatch.
  it("editing sizeH after sizeW preserves the first edit's w, not the frozen pre-render value", async () => {
    const calls: unknown[] = [];
    const documents = storeWith({ name: "Goblin", displayName: "Creature", faction: null, shape: "square", size: { w: 1, h: 1 }, conditions: [], prototype: false, visual: { kind: "image", asset: "x" } });
    const dispatchIntent = (ops: unknown) => {
      calls.push(ops);
      const changes = (ops as { changes: { path: string; new: unknown }[] }[])[0].changes;
      documents.applyCommand({
        seq: documents.appliedSeq + 1, world_id: "w1", author: "u", ts: 0,
        ops: [{ op: "update", doc_id: "a1", changes }],
      });
    };
    const context = setAppContextForTest({ documents, dispatchIntent, canEdit: () => true });
    const { getByLabelText } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });

    await typeAndLeave(getByLabelText("sheetActor.sizeW"), "5");
    await typeAndLeave(getByLabelText("sheetActor.sizeH"), "9");

    expect(calls).toEqual([
      [{ op: "update", doc_id: "a1", changes: [{ path: "/engine/size", old: { w: 1, h: 1 }, new: { w: 5, h: 1 } }] }],
      [{ op: "update", doc_id: "a1", changes: [{ path: "/engine/size", old: { w: 5, h: 1 }, new: { w: 5, h: 9 } }] }],
    ]);
  });

  // An instanced token's embedded actor copy: `docId` resolves to the TOKEN, `systemPrefix`
  // to `/embedded/actor/0/system`. Asserts `basePrefix`'s `/system`-suffix strip correctly
  // derives `/embedded/actor/0/name` as the sibling name path for this shape too.
  it("edits the name of an embedded (instanced-token) actor copy, not a top-level actor", async () => {
    const calls: unknown[] = [];
    const documents = storeWithEmbeddedActor({
      name: "Goblin", displayName: "Creature", faction: null, shape: "square",
      size: { w: 1, h: 1 }, conditions: [], prototype: false, visual: { kind: "image", asset: "x" },
    });
    const context = setAppContextForTest({ documents, dispatchIntent: (ops) => calls.push(ops), canEdit: () => true });
    const { getByLabelText } = render(ActorSheet, {
      props: { docId: "t1", systemPrefix: "/embedded/actor/0/system" },
      context,
    });
    expect((getByLabelText("sheetActor.name") as HTMLInputElement).value).toBe("Goblin");
    await fireEvent.change(getByLabelText("sheetActor.name"), { target: { value: "Orc" } });
    expect(calls).toEqual([
      [{ op: "update", doc_id: "t1", changes: [{ path: "/embedded/actor/0/name", old: "Goblin", new: "Orc" }] }],
    ]);
  });
});

describe("ActorSheet carried light", () => {
  it("toggling the carried-light checkbox writes /engine/light with the raw stored pre-image", async () => {
    const calls: unknown[] = [];
    const documents = storeWith({ name: "Goblin", displayName: "Creature", faction: null, shape: "square", size: { w: 1, h: 1 }, conditions: [], prototype: false, visual: { kind: "image", asset: "x" }, light: null });
    const context = setAppContextForTest({ documents, dispatchIntent: (ops) => calls.push(ops), canEdit: () => true });
    const { getByLabelText } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });
    await fireEvent.click(getByLabelText("actors.carriedLight"));
    expect(calls).toEqual([
      [
        {
          op: "update",
          doc_id: "a1",
          changes: [
            {
              path: "/engine/light",
              old: null,
              new: { color: "#ffd9a0", intensity: 1, brightRadius: 2, dimRadius: 6, falloff: null, enabled: true, rotation: 0, followTokenRotation: false },
            },
          ],
        },
      ],
    ]);
  });

  it("the field editor edits an existing emission through setEngine (whole-payload write)", async () => {
    const calls: unknown[] = [];
    const torch = { color: "#ffcc66", intensity: 1, brightRadius: 2, dimRadius: 4, falloff: null, enabled: true, rotation: 0, followTokenRotation: false };
    const documents = storeWith({ name: "Goblin", displayName: "Creature", faction: null, shape: "square", size: { w: 1, h: 1 }, conditions: [], prototype: false, visual: { kind: "image", asset: "x" }, light: torch });
    const context = setAppContextForTest({ documents, dispatchIntent: (ops) => calls.push(ops), canEdit: () => true });
    const { getByTestId } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });
    await typeAndLeave(getByTestId("emission-bright"), "3");
    expect(calls).toEqual([
      [{ op: "update", doc_id: "a1", changes: [{ path: "/engine/light", old: torch, new: { ...torch, brightRadius: 3 } }] }],
    ]);
  });
});

describe("ActorSheet emissions (aura/sound/vfx)", () => {
  it("a radius typed before the sheet closes is saved", async () => {
    const calls: unknown[] = [];
    const aura = { color: "#ffcc66", opacity: 0.4, radius: 2, enabled: true };
    const documents = storeWith({ name: "Goblin", displayName: "Creature", faction: null, shape: "square", size: { w: 1, h: 1 }, conditions: [], prototype: false, visual: { kind: "image", asset: "x" }, aura });
    const context = setAppContextForTest({ documents, dispatchIntent: (ops) => calls.push(ops), canEdit: () => true });
    const { getByLabelText, unmount } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });
    await fireEvent.input(getByLabelText("actors.auraRadius"), { target: { value: "5" } });
    expect(calls).toEqual([]);
    unmount();
    expect(calls).toEqual([
      [{ op: "update", doc_id: "a1", changes: [{ path: "/engine/aura", old: aura, new: { ...aura, radius: 5 } }] }],
    ]);
  });

  it("toggling aura on dispatches /engine/aura with the raw stored null as old", async () => {
    const calls: unknown[] = [];
    const documents = storeWith({ name: "Goblin", displayName: "Creature", faction: null, shape: "square", size: { w: 1, h: 1 }, conditions: [], prototype: false, visual: { kind: "image", asset: "x" }, aura: null });
    const context = setAppContextForTest({ documents, dispatchIntent: (ops) => calls.push(ops), canEdit: () => true });
    const { getByLabelText } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });
    await fireEvent.click(getByLabelText("actors.aura"));
    expect(calls).toEqual([
      [{ op: "update", doc_id: "a1", changes: [{ path: "/engine/aura", old: null, new: { color: "#ffcc66", opacity: 0.4, radius: 2, enabled: true } }] }],
    ]);
  });

  it("toggling an existing sound emission off dispatches null as new", async () => {
    const calls: unknown[] = [];
    const sound = { asset: "a1", radius: 5, volume: 0.8, loop: true, enabled: true };
    const documents = storeWith({ name: "Goblin", displayName: "Creature", faction: null, shape: "square", size: { w: 1, h: 1 }, conditions: [], prototype: false, visual: { kind: "image", asset: "x" }, sound });
    const context = setAppContextForTest({ documents, dispatchIntent: (ops) => calls.push(ops), canEdit: () => true });
    const { getByLabelText } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });
    await fireEvent.click(getByLabelText("actors.sound"));
    expect(calls).toEqual([
      [{ op: "update", doc_id: "a1", changes: [{ path: "/engine/sound", old: sound, new: null }] }],
    ]);
  });

  it("renders the emission controls disabled for a read-only sheet", () => {
    const documents = storeWith({ name: "Goblin", displayName: "Creature", faction: null, shape: "square", size: { w: 1, h: 1 }, conditions: [], prototype: false, visual: { kind: "image", asset: "x" }, vfx: { asset: "", anchor: "token", loop: true, enabled: true } });
    const context = setAppContextForTest({ documents, canEdit: () => false, role: "player" });
    const { getByLabelText } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });
    expect((getByLabelText("actors.vfx") as HTMLInputElement).disabled).toBe(true);
  });
});

describe("ActorSheet vision assignments", () => {
  it("the list editor writes /engine/vision with the raw stored list as old", async () => {
    const calls: unknown[] = [];
    const stored = [{ mode: "darkvision", range: 12 }];
    const documents = storeWith({ name: "Goblin", displayName: "Creature", faction: null, shape: "square", size: { w: 1, h: 1 }, conditions: [], prototype: false, visual: { kind: "image", asset: "x" }, vision: stored });
    const context = setAppContextForTest({ documents, dispatchIntent: (ops) => calls.push(ops), canEdit: () => true });
    const { getByTestId } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });
    await typeAndLeave(getByTestId("vision-range-0"), "20");
    expect(calls).toEqual([
      [{ op: "update", doc_id: "a1", changes: [{ path: "/engine/vision", old: stored, new: [{ mode: "darkvision", range: 20 }] }] }],
    ]);
  });

  it("removing the only assignment normalizes the write to null", async () => {
    const calls: unknown[] = [];
    const stored = [{ mode: "tremorsense", range: null }];
    const documents = storeWith({ name: "Goblin", displayName: "Creature", faction: null, shape: "square", size: { w: 1, h: 1 }, conditions: [], prototype: false, visual: { kind: "image", asset: "x" }, vision: stored });
    const context = setAppContextForTest({ documents, dispatchIntent: (ops) => calls.push(ops), canEdit: () => true });
    const { getByTestId } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });
    await fireEvent.click(getByTestId("vision-remove-0"));
    expect(calls).toEqual([
      [{ op: "update", doc_id: "a1", changes: [{ path: "/engine/vision", old: stored, new: null }] }],
    ]);
  });
});

describe("ActorSheet movement tags", () => {
  const goblin = (movement?: string[]) => ({
    name: "Goblin", displayName: "Creature", faction: null, shape: "square",
    size: { w: 1, h: 1 }, conditions: [], prototype: false, visual: { kind: "image", asset: "x" },
    ...(movement !== undefined ? { movement } : {}),
  });

  it("a tag toggle writes /engine/movement with the raw stored list as old", async () => {
    const calls: unknown[] = [];
    const documents = storeWith(goblin(["flying"]));
    const context = setAppContextForTest({ documents, dispatchIntent: (ops) => calls.push(ops), canEdit: () => true });
    const { getByTestId } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });
    await fireEvent.click(getByTestId("movement-toggle-incorporeal"));
    expect(calls).toEqual([
      [{ op: "update", doc_id: "a1", changes: [{ path: "/engine/movement", old: ["flying"], new: ["flying", "incorporeal"] }] }],
    ]);
  });

  it("untoggling the last tag writes [] (a required non-null array — never null)", async () => {
    const calls: unknown[] = [];
    const documents = storeWith(goblin(["flying"]));
    const context = setAppContextForTest({ documents, dispatchIntent: (ops) => calls.push(ops), canEdit: () => true });
    const { getByTestId } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });
    await fireEvent.click(getByTestId("movement-toggle-flying"));
    expect(calls).toEqual([
      [{ op: "update", doc_id: "a1", changes: [{ path: "/engine/movement", old: ["flying"], new: [] }] }],
    ]);
  });

  it("a genuinely absent movement key reads as empty and writes with old: null", async () => {
    const calls: unknown[] = [];
    const documents = storeWith(goblin());
    const context = setAppContextForTest({ documents, dispatchIntent: (ops) => calls.push(ops), canEdit: () => true });
    const { getByTestId } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });
    expect(getByTestId("movement-toggle-flying").getAttribute("aria-pressed")).toBe("false");
    await fireEvent.click(getByTestId("movement-toggle-flying"));
    expect(calls).toEqual([
      [{ op: "update", doc_id: "a1", changes: [{ path: "/engine/movement", old: null, new: ["flying"] }] }],
    ]);
  });

  it("disables the tag controls for a non-editor (canEdit false)", () => {
    const documents = storeWith(goblin(["flying"]));
    const context = setAppContextForTest({ documents, canEdit: () => false, role: "player" });
    const { getByTestId } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });
    expect((getByTestId("movement-toggle-flying") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("ActorSheet primary button", () => {
  it("actor sheet has no primary button", () => {
    const documents = storeWith({ name: "Goblin", displayName: "Creature", faction: null, shape: "square", size: { w: 1, h: 1 }, conditions: [], prototype: false, visual: { kind: "image", asset: "x" } });
    const context = setAppContextForTest({ documents, canEdit: () => true });
    const { container, getByLabelText } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });
    expect(getByLabelText("sheetActor.name")).toBeTruthy();
    expect(container.querySelectorAll(".btn-primary").length).toBe(0);
  });
});

describe("ActorSheet landmarks", () => {
  it("has no header element, so no banner landmark nests in the dialog", () => {
    const context = setAppContextForTest({ documents: storeWith({ name: "Goblin" }), canEdit: () => true });
    const { container } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });
    expect(container.querySelector("header")).toBeNull();
    expect(container.querySelector("div.sheet-header")).not.toBeNull();
  });
});

describe("ActorSheet frame", () => {
  it("renders no close control of its own; the panel frame owns closing", () => {
    const documents = storeWith({ name: "Goblin", displayName: "Creature", faction: null, shape: "square", size: { w: 1, h: 1 }, conditions: [], prototype: false, visual: { kind: "image", asset: "x" } });
    const context = setAppContextForTest({ documents, canEdit: () => true });
    const { queryByRole } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context });
    expect(queryByRole("button", { name: /close/i })).toBeNull();
  });
});

describe("ActorSheet inventory delete", () => {
  it("a right click on an inventory row takes the item off the actor once confirmed", async () => {
    const documents = storeWith({ name: "Goblin", displayName: "Creature", faction: null, shape: "square", size: { w: 1, h: 1 }, conditions: [], prototype: false, visual: { kind: "image", asset: "x" } });
    const item = envelope("w1", "item", null, {}, "i1", {}, "Knife");
    documents.get("a1")!.embedded = { item: [item] };
    const dispatchIntent = vi.fn();
    render(DialogHost);
    const { getByRole, getByTestId, findByTestId } = render(ActorSheet, { props: { docId: "a1", systemPrefix: "/system" }, context: setAppContextForTest({ documents, canEdit: () => true, dispatchIntent }) });

    await fireEvent.contextMenu(getByRole("button", { name: "Knife" }));
    await fireEvent.click(getByTestId("context-menu-item-delete"));
    await fireEvent.click(await findByTestId("confirm-dialog-confirm"));
    await vi.waitFor(() => expect(dispatchIntent).toHaveBeenCalledWith([{ op: "update", doc_id: "a1", changes: [{ path: "/embedded/item", old: [item], new: [] }] }]));
  });
});
