import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/svelte";
import { tick } from "svelte";
import { setAppContextForTest, fakeSceneHost } from "@shadowcat/ui-kit/test";
import { DocumentStore, buildActorDoc, buildTokenDoc, buildTokenFromActor, type WireDocument, type WireOperation } from "@shadowcat/core";
import { TokenSelection, SceneInteractionBridge, ActorSelection } from "@shadowcat/ui-kit";
import ActorsPanel from "./ActorsPanel.svelte";

// Suppress listAssets fetch: EmissionEditor calls listAssets($effect) which hits /api/... in jsdom.
vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return {
    ...actual,
    listAssets: vi.fn().mockResolvedValue([]),
  };
});

const cmd = (ops: WireOperation[]) => ({ seq: 1, world_id: "w1", author: "a", ts: 0, ops });
function storeWith(...docs: WireDocument[]): DocumentStore {
  const s = new DocumentStore();
  s.applyCommand(cmd(docs.map((doc) => ({ op: "create" as const, doc }))));
  return s;
}

describe("ActorsPanel — create-form gated by canCreate", () => {
  it("hides the create form for a player without a create grant", () => {
    render(ActorsPanel, {
      context: setAppContextForTest({
        role: "player",
        world: "w1",
        documents: new DocumentStore(),
        dispatchIntent: vi.fn(),
        canCreate: () => false,
      }),
    });
    expect(screen.queryByPlaceholderText("actors.name")).toBeNull();
    expect(screen.queryByText("actors.create")).toBeNull();
  });

  it("shows the create form for a player holding a by_type[actor] create grant", () => {
    render(ActorsPanel, {
      context: setAppContextForTest({
        role: "player",
        world: "w1",
        documents: new DocumentStore(),
        dispatchIntent: vi.fn(),
        canCreate: () => true,
      }),
    });
    expect(screen.getByPlaceholderText("actors.name")).toBeTruthy();
  });
});

describe("ActorsPanel — shape + size", () => {
  it("renders a Shape select with square/circle options in the create form", async () => {
    render(ActorsPanel, {
      context: setAppContextForTest({
        role: "gm",
        world: "w1",
        documents: new DocumentStore(),
        dispatchIntent: vi.fn(),
      }),
    });

    // The create-form shape select (aria-label = "actors.shape")
    const shapeSelect = screen.getByLabelText("actors.shape");
    expect(shapeSelect.tagName).toBe("SELECT");
    expect((shapeSelect as HTMLSelectElement).value).toBe("square");
  });

  it("create form reflects chosen shape (circle) and size (2x2) values", async () => {
    render(ActorsPanel, {
      context: setAppContextForTest({
        role: "gm",
        world: "w1",
        documents: new DocumentStore(),
        dispatchIntent: vi.fn(),
      }),
    });

    const shapeSelect = screen.getByLabelText("actors.shape");
    const widthInput = screen.getByLabelText("actors.width");
    const heightInput = screen.getByLabelText("actors.height");

    await fireEvent.change(shapeSelect, { target: { value: "circle" } });
    await fireEvent.input(widthInput, { target: { value: "2" } });
    await fireEvent.input(heightInput, { target: { value: "2" } });

    expect((shapeSelect as HTMLSelectElement).value).toBe("circle");
    expect((widthInput as HTMLInputElement).value).toBe("2");
    expect((heightInput as HTMLInputElement).value).toBe("2");
  });

  it("create dispatches an actor with the chosen shape and size", async () => {
    const dispatchIntent = vi.fn();
    const pickAsset = vi.fn().mockResolvedValue("asset-1");

    render(ActorsPanel, {
      context: setAppContextForTest({
        role: "gm",
        world: "w1",
        documents: new DocumentStore(),
        dispatchIntent,
        pickAsset: pickAsset as never,
        assets: { url: (id: string) => `/assets/${id}`, reconcile: () => {} } as never,
      }),
    });

    // Wait for the asset list to populate via the $effect

    // Fill in name
    const nameInput = screen.getByPlaceholderText("actors.name");
    await fireEvent.input(nameInput, { target: { value: "Ogre" } });
    await fireEvent.change(nameInput, { target: { value: "Ogre" } });

    // Pick the asset via the browser pick seam (enables the create button)
    await fireEvent.click(screen.getByTestId("visual-pick"));
    await vi.waitFor(() => expect(pickAsset).toHaveBeenCalled());

    // Choose circle shape
    const shapeSelect = screen.getByLabelText("actors.shape");
    await fireEvent.change(shapeSelect, { target: { value: "circle" } });

    // Set size 2x2 — bind:value on number inputs updates on the input event in Svelte 5.
    const widthInput = screen.getByLabelText("actors.width");
    const heightInput = screen.getByLabelText("actors.height");
    await fireEvent.input(widthInput, { target: { value: "2" } });
    await fireEvent.input(heightInput, { target: { value: "2" } });

    // Submit
    const submitBtn = screen.getByText("actors.create");
    await fireEvent.click(submitBtn);

    expect(dispatchIntent).toHaveBeenCalledTimes(1);
    const ops = dispatchIntent.mock.calls[0][0] as WireOperation[];
    const op = ops[0] as { op: string; doc: WireDocument };
    expect(op.op).toBe("create");
    const sys = op.doc.engine as { shape: string; size: { w: number; h: number } };
    expect(sys.shape).toBe("circle");
    expect(sys.size).toEqual({ w: 2, h: 2 });
  });

  it("per-row GM shape edit dispatches update to /system/shape", async () => {
    const dispatchIntent = vi.fn();
    const actor = buildActorDoc(
      "w1",
      "Troll",
      { displayName: "Troll", visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
      "act1",
    );
    const store = storeWith(actor);

    render(ActorsPanel, {
      context: setAppContextForTest({
        role: "gm",
        world: "w1",
        documents: store,
        dispatchIntent,
      }),
    });

    // Scope to the list item so we get the per-row control, not the create-form control.
    const listItem = screen.getByRole("listitem");
    const rowSelect = within(listItem).getByLabelText("actors.shape");

    await fireEvent.change(rowSelect, { target: { value: "circle" } });

    expect(dispatchIntent).toHaveBeenCalledTimes(1);
    const ops = dispatchIntent.mock.calls[0][0] as WireOperation[];
    expect(ops[0]).toMatchObject({
      op: "update",
      doc_id: "act1",
      changes: [{ path: "/engine/shape", old: "square", new: "circle" }],
    });
  });

  it("per-row GM width edit dispatches update to /system/size", async () => {
    const dispatchIntent = vi.fn();
    const actor = buildActorDoc(
      "w1",
      "Troll",
      { displayName: "Troll", visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
      "act1",
    );
    const store = storeWith(actor);

    render(ActorsPanel, {
      context: setAppContextForTest({
        role: "gm",
        world: "w1",
        documents: store,
        dispatchIntent,
      }),
    });

    // Scope to the list item so we get the per-row control, not the create-form control.
    const listItem = screen.getByRole("listitem");
    const rowWidthInput = within(listItem).getByLabelText("actors.width");

    await fireEvent.change(rowWidthInput, { target: { value: "3" } });

    expect(dispatchIntent).toHaveBeenCalledTimes(1);
    const ops = dispatchIntent.mock.calls[0][0] as WireOperation[];
    expect(ops[0]).toMatchObject({
      op: "update",
      doc_id: "act1",
      changes: [{ path: "/engine/size", old: { w: 1, h: 1 }, new: { w: 3, h: 1 } }],
    });
  });

  it("per-row GM height edit dispatches update to /system/size preserving width", async () => {
    const dispatchIntent = vi.fn();
    const actor = buildActorDoc(
      "w1",
      "Troll",
      { displayName: "Troll", visual: { kind: "image", asset: "a1" }, size: { w: 2, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
      "act1",
    );
    const store = storeWith(actor);

    render(ActorsPanel, {
      context: setAppContextForTest({
        role: "gm",
        world: "w1",
        documents: store,
        dispatchIntent,
      }),
    });

    // Scope to the list item so we get the per-row control, not the create-form control.
    const listItem = screen.getByRole("listitem");
    const rowHeightInput = within(listItem).getByLabelText("actors.height");

    await fireEvent.change(rowHeightInput, { target: { value: "3" } });

    expect(dispatchIntent).toHaveBeenCalledTimes(1);
    const ops = dispatchIntent.mock.calls[0][0] as WireOperation[];
    expect(ops[0]).toMatchObject({
      op: "update",
      doc_id: "act1",
      changes: [{ path: "/engine/size", old: { w: 2, h: 1 }, new: { w: 2, h: 3 } }],
    });
  });
});

describe("ActorsPanel — vision-assignment authoring", () => {
  it("create includes the vision assignments built in the form's list editor", async () => {
    const dispatchIntent = vi.fn();
    const pickAsset = vi.fn().mockResolvedValue("asset-1");
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: new DocumentStore(), dispatchIntent, pickAsset: pickAsset as never, assets: { url: (id: string) => `/assets/${id}`, reconcile: () => {} } as never }),
    });
    await fireEvent.input(screen.getByPlaceholderText("actors.name"), { target: { value: "Drow" } });
    await fireEvent.click(screen.getByTestId("visual-pick"));
    await vi.waitFor(() => expect(pickAsset).toHaveBeenCalled());
    // The create form's editor: one row, switched to tremorsense with an explicit range.
    await fireEvent.click(screen.getByTestId("vision-add"));
    await fireEvent.change(screen.getByTestId("vision-mode-0"), { target: { value: "tremorsense" } });
    await fireEvent.change(screen.getByTestId("vision-range-0"), { target: { value: "12" } });
    await fireEvent.click(screen.getByText("actors.create"));

    const ops = dispatchIntent.mock.calls[0][0];
    expect(ops[0].doc.engine).toMatchObject({ vision: [{ mode: "tremorsense", range: 12 }] });
  });

  it("create omits vision when no assignments were added", async () => {
    const dispatchIntent = vi.fn();
    const pickAsset = vi.fn().mockResolvedValue("asset-1");
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: new DocumentStore(), dispatchIntent, pickAsset: pickAsset as never, assets: { url: (id: string) => `/assets/${id}`, reconcile: () => {} } as never }),
    });
    await fireEvent.input(screen.getByPlaceholderText("actors.name"), { target: { value: "Human" } });
    await fireEvent.click(screen.getByTestId("visual-pick"));
    await vi.waitFor(() => expect(pickAsset).toHaveBeenCalled());
    await fireEvent.click(screen.getByText("actors.create"));
    // `vision` is required-nullable on the generated `ActorEngine` — omitted becomes an
    // explicit `null` (never `undefined`, and never a genuinely-absent key).
    expect(dispatchIntent.mock.calls[0][0][0].doc.engine.vision).toBeNull();
  });

  it("create dispatches the emission editor's pending emissions (and null when untouched)", async () => {
    const dispatchIntent = vi.fn();
    const pickAsset = vi.fn().mockResolvedValue("asset-1");
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: new DocumentStore(), dispatchIntent, pickAsset: pickAsset as never, assets: { url: (id: string) => `/assets/${id}`, reconcile: () => {} } as never }),
    });
    await fireEvent.input(screen.getByPlaceholderText("actors.name"), { target: { value: "Wisp" } });
    await fireEvent.click(screen.getByTestId("visual-pick"));
    await vi.waitFor(() => expect(pickAsset).toHaveBeenCalled());
    // Toggle the aura section on and set its radius; sound/vfx stay null.
    await fireEvent.click(screen.getByLabelText("actors.aura"));
    await fireEvent.change(screen.getByLabelText("actors.auraRadius"), { target: { value: "3" } });
    await fireEvent.click(screen.getByText("actors.create"));
    const engine = dispatchIntent.mock.calls[0][0][0].doc.engine;
    expect(engine.aura).toEqual({ color: "#ffcc66", opacity: 0.4, radius: 3, enabled: true });
    expect(engine.sound).toBeNull();
    expect(engine.vfx).toBeNull();
    // The form reset after create clears the pending emissions too.
    expect((screen.getByLabelText("actors.aura") as HTMLInputElement).checked).toBe(false);
  });

  it("per-row editor shows an empty range for a range: null assignment (inherits the mode default)", async () => {
    // `VisionAssignment.range` is `number | null` on the wire (an omitted/null range inherits the
    // mode's own default) — the row's range input renders it as an empty string, guarding against
    // exactly this case.
    const actor = buildActorDoc(
      "w1",
      "Troll",
      {
        displayName: "Troll",
        visual: { kind: "image", asset: "a1" },
        size: { w: 1, h: 1 },
        shape: "square",
        faction: null,
        conditions: [],
        prototype: false,
        vision: [{ mode: "darkvision", range: null }],
        light: null,
        movement: [],
        aura: null,
        sound: null,
        vfx: null,
      },
      "act1",
    );
    const store = storeWith(actor);

    render(ActorsPanel, {
      context: setAppContextForTest({
        role: "gm",
        world: "w1",
        documents: store,
        dispatchIntent: vi.fn(),
      }),
    });

    const listItem = screen.getByRole("listitem");
    const rangeInput = within(listItem).getByTestId("vision-range-0");
    expect((rangeInput as HTMLInputElement).value).toBe("");
    expect((within(listItem).getByTestId("vision-mode-0") as HTMLSelectElement).value).toBe("darkvision");
  });

  it("per-row range edit commits the whole /engine/vision payload with the raw stored list as old", async () => {
    const dispatchIntent = vi.fn();
    const stored = [{ mode: "darkvision", range: null }, { mode: "tremorsense", range: 12 }];
    const actor = buildActorDoc(
      "w1",
      "Troll",
      {
        displayName: "Troll",
        visual: { kind: "image", asset: "a1" },
        size: { w: 1, h: 1 },
        shape: "square",
        faction: null,
        conditions: [],
        prototype: false,
        vision: stored,
        light: null,
        movement: [],
        aura: null,
        sound: null,
        vfx: null,
      },
      "act1",
    );
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(actor), dispatchIntent }),
    });

    const listItem = screen.getByRole("listitem");
    await fireEvent.change(within(listItem).getByTestId("vision-range-1"), { target: { value: "20" } });
    expect(dispatchIntent).toHaveBeenCalledWith([
      {
        op: "update",
        doc_id: "act1",
        changes: [{ path: "/engine/vision", old: stored, new: [stored[0], { mode: "tremorsense", range: 20 }] }],
      },
    ]);
  });

  it("removing the last row normalizes the write to null (canonical absent)", async () => {
    const dispatchIntent = vi.fn();
    const stored = [{ mode: "darkvision", range: 8 }];
    const actor = buildActorDoc(
      "w1",
      "Troll",
      {
        displayName: "Troll",
        visual: { kind: "image", asset: "a1" },
        size: { w: 1, h: 1 },
        shape: "square",
        faction: null,
        conditions: [],
        prototype: false,
        vision: stored,
        light: null,
        movement: [],
        aura: null,
        sound: null,
        vfx: null,
      },
      "act1",
    );
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(actor), dispatchIntent }),
    });

    const listItem = screen.getByRole("listitem");
    await fireEvent.click(within(listItem).getByTestId("vision-remove-0"));
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "act1", changes: [{ path: "/engine/vision", old: stored, new: null }] },
    ]);
  });
});

describe("ActorsPanel — visual kind editor", () => {
  it("defaults to the image kind and creates an image visual as before", async () => {
    const dispatchIntent = vi.fn();
    const pickAsset = vi.fn().mockResolvedValue("asset-1");
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: new DocumentStore(), dispatchIntent, pickAsset: pickAsset as never, assets: { url: (id: string) => `/assets/${id}`, reconcile: () => {} } as never }),
    });
    await fireEvent.input(screen.getByPlaceholderText("actors.name"), { target: { value: "Ogre" } });
    await fireEvent.click(screen.getByTestId("visual-pick"));
    await vi.waitFor(() => expect(pickAsset).toHaveBeenCalled());
    await fireEvent.click(screen.getByText("actors.create"));
    const ops = dispatchIntent.mock.calls[0][0] as WireOperation[];
    const op = ops[0] as { doc: WireDocument };
    expect(op.doc.engine).toMatchObject({ visual: { kind: "image", asset: "asset-1" } });
  });

  it("switching to the animated kind and choosing frames + fps creates an animated visual", async () => {
    const dispatchIntent = vi.fn();
    const pickAsset = vi.fn().mockResolvedValue(["f1", "f2"]);
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: new DocumentStore(), dispatchIntent, pickAsset: pickAsset as never, assets: { url: (id: string) => `/assets/${id}`, reconcile: () => {} } as never }),
    });
    await fireEvent.input(screen.getByPlaceholderText("actors.name"), { target: { value: "Wisp" } });
    await fireEvent.change(screen.getByLabelText("actors.visualKind"), { target: { value: "animated" } });
    await fireEvent.click(screen.getByTestId("visual-pick-frames"));
    await vi.waitFor(() => expect(pickAsset).toHaveBeenCalledWith({ kind: "image", multiple: true }));
    await fireEvent.change(screen.getByLabelText("actors.animFps"), { target: { value: "10" } });
    await fireEvent.click(screen.getByText("actors.create"));
    const ops = dispatchIntent.mock.calls[0][0] as WireOperation[];
    const op = ops[0] as { doc: WireDocument };
    expect(op.doc.engine).toMatchObject({ visual: { kind: "animated", source: { type: "frames", frames: ["f1", "f2"] }, fps: 10, loop: true } });
  });

  it("switching to the faces kind with two image faces + a default creates a faces visual", async () => {
    const dispatchIntent = vi.fn();
    const pickAsset = vi.fn().mockResolvedValueOnce("n1").mockResolvedValueOnce("b1");
    const { container } = render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: new DocumentStore(), dispatchIntent, pickAsset: pickAsset as never, assets: { url: (id: string) => `/assets/${id}`, reconcile: () => {} } as never }),
    });
    await fireEvent.input(screen.getByPlaceholderText("actors.name"), { target: { value: "Goblin" } });
    await fireEvent.change(screen.getByLabelText("actors.visualKind"), { target: { value: "faces" } });
    await fireEvent.click(screen.getByText("actors.faceAdd"));
    await fireEvent.click(screen.getByText("actors.faceAdd"));
    const nameInputs = screen.getAllByLabelText("actors.faceName");
    await fireEvent.input(nameInputs[0], { target: { value: "normal" } });
    await fireEvent.input(nameInputs[1], { target: { value: "bloodied" } });
    // Each face row renders its own pick button; scope to the row's subtree.
    const faceRowEls = container.querySelectorAll(".face-row");
    await fireEvent.click(within(faceRowEls[0] as HTMLElement).getByTestId("visual-pick"));
    await fireEvent.click(within(faceRowEls[1] as HTMLElement).getByTestId("visual-pick"));
    await vi.waitFor(() => expect(pickAsset).toHaveBeenCalledTimes(2));
    await fireEvent.change(screen.getByLabelText("actors.faceDefault"), { target: { value: "normal" } });
    await fireEvent.click(screen.getByText("actors.create"));
    const ops = dispatchIntent.mock.calls[0][0] as WireOperation[];
    const op = ops[0] as { doc: WireDocument };
    expect(op.doc.engine).toMatchObject({
      visual: { kind: "faces", faces: { normal: { kind: "image", asset: "n1" }, bloodied: { kind: "image", asset: "b1" } }, default: "normal" },
    });
  });

  it("an incomplete face row (kind image, no asset picked) keeps the create button disabled", async () => {
    const dispatchIntent = vi.fn();
    const pickAsset = vi.fn();
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: new DocumentStore(), dispatchIntent, pickAsset: pickAsset as never, assets: { url: (id: string) => `/assets/${id}`, reconcile: () => {} } as never }),
    });
    await fireEvent.input(screen.getByPlaceholderText("actors.name"), { target: { value: "Goblin" } });
    await fireEvent.change(screen.getByLabelText("actors.visualKind"), { target: { value: "faces" } });
    await fireEvent.click(screen.getByText("actors.faceAdd"));
    const nameInputs = screen.getAllByLabelText("actors.faceName");
    await fireEvent.input(nameInputs[0], { target: { value: "normal" } });
    // Leave the row on kind "image" with no asset picked, then set defaultFace.
    await fireEvent.change(screen.getByLabelText("actors.faceDefault"), { target: { value: "normal" } });

    const submitBtn = screen.getByText("actors.create");
    expect((submitBtn as HTMLButtonElement).disabled).toBe(true);
    await fireEvent.click(submitBtn);
    expect(dispatchIntent).not.toHaveBeenCalled();
  });

  it("duplicate face-row names keep the create button disabled", async () => {
    const dispatchIntent = vi.fn();
    const pickAsset = vi.fn().mockResolvedValueOnce("n1").mockResolvedValueOnce("b1");
    const { container } = render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: new DocumentStore(), dispatchIntent, pickAsset: pickAsset as never, assets: { url: (id: string) => `/assets/${id}`, reconcile: () => {} } as never }),
    });
    await fireEvent.input(screen.getByPlaceholderText("actors.name"), { target: { value: "Goblin" } });
    await fireEvent.change(screen.getByLabelText("actors.visualKind"), { target: { value: "faces" } });
    await fireEvent.click(screen.getByText("actors.faceAdd"));
    await fireEvent.click(screen.getByText("actors.faceAdd"));
    const nameInputs = screen.getAllByLabelText("actors.faceName");
    // Both rows get the SAME name — this must be rejected, not silently collapsed.
    await fireEvent.input(nameInputs[0], { target: { value: "normal" } });
    await fireEvent.input(nameInputs[1], { target: { value: "normal" } });
    const faceRowEls = container.querySelectorAll(".face-row");
    await fireEvent.click(within(faceRowEls[0] as HTMLElement).getByTestId("visual-pick"));
    await fireEvent.click(within(faceRowEls[1] as HTMLElement).getByTestId("visual-pick"));
    await vi.waitFor(() => expect(pickAsset).toHaveBeenCalledTimes(2));
    await fireEvent.change(screen.getByLabelText("actors.faceDefault"), { target: { value: "normal" } });

    const submitBtn = screen.getByText("actors.create");
    expect((submitBtn as HTMLButtonElement).disabled).toBe(true);
    await fireEvent.click(submitBtn);
    expect(dispatchIntent).not.toHaveBeenCalled();
  });
});

describe("ActorsPanel — per-token face swap", () => {
  function facesActor(): WireDocument {
    return buildActorDoc(
      "w1",
      "Goblin",
      { displayName: "Goblin", visual: { kind: "faces", faces: { normal: { kind: "image", asset: "n1" }, bloodied: { kind: "image", asset: "b1" } }, default: "normal", faceMap: null }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
      "act1",
    );
  }

  it("shows no face palette when no token is selected", async () => {
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(facesActor()), dispatchIntent: vi.fn(), tokenSelection: new TokenSelection(), canEdit: () => true }),
    });
    expect(screen.queryByText("actors.faceSwapHint")).toBeNull();
  });

  it("shows the face palette for a selected token whose visual is 'faces', not for a plain image token", async () => {
    const actor = facesActor();
    const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
    const store = storeWith(actor, token);
    const tokenSelection = new TokenSelection();
    tokenSelection.set(["tok1"]);
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: store, dispatchIntent: vi.fn(), tokenSelection, canEdit: () => true }),
    });
    expect(screen.getByText("actors.faceSwapHint")).toBeTruthy();
    expect(screen.getByRole("button", { name: "normal" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "bloodied" })).toBeTruthy();
  });

  it("clicking a face dispatches a /system/face update reading the raw stored value for `old`", async () => {
    const dispatchIntent = vi.fn();
    const actor = facesActor();
    const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
    const store = storeWith(actor, token);
    const tokenSelection = new TokenSelection();
    tokenSelection.set(["tok1"]);
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: store, dispatchIntent, tokenSelection, canEdit: () => true }),
    });
    await fireEvent.click(screen.getByRole("button", { name: "bloodied" }));
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "tok1", changes: [{ path: "/engine/face", old: null, new: "bloodied" }] },
    ]);
  });
});

describe("ActorsPanel — post-create visual editing", () => {
  function imageActor(): WireDocument {
    return buildActorDoc(
      "w1",
      "Troll",
      { displayName: "Troll", visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
      "act1",
    );
  }

  it("opens the row editor initialized from the actor's current visual and applies a raw-`old` update", async () => {
    const dispatchIntent = vi.fn();
    const pickAsset = vi.fn().mockResolvedValue("a2");
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(imageActor()), dispatchIntent, pickAsset: pickAsset as never, assets: { url: (id: string) => `/assets/${id}`, reconcile: () => {} } as never }),
    });

    const listItem = screen.getByRole("listitem");
    await fireEvent.click(within(listItem).getByText("actors.editVisual"));

    // The row's editor initializes FROM the actor's current visual (kind + picked asset).
    expect((within(listItem).getByLabelText("actors.visualKind") as HTMLSelectElement).value).toBe("image");

    // Pick a replacement art asset, then apply.
    await fireEvent.click(within(listItem).getByTestId("visual-pick"));
    await vi.waitFor(() => expect(pickAsset).toHaveBeenCalledWith({ kind: "image" }));
    await fireEvent.click(within(listItem).getByText("actors.applyVisual"));

    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "act1", changes: [{ path: "/engine/visual", old: { kind: "image", asset: "a1" }, new: { kind: "image", asset: "a2" } }] },
    ]);
    // The row editor closes on apply.
    expect(within(listItem).queryByLabelText("actors.visualKind")).toBeNull();
  });

  it("cancel closes the row editor without dispatching", async () => {
    const dispatchIntent = vi.fn();
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(imageActor()), dispatchIntent, assets: { url: (id: string) => `/assets/${id}`, reconcile: () => {} } as never }),
    });

    const listItem = screen.getByRole("listitem");
    await fireEvent.click(within(listItem).getByText("actors.editVisual"));
    expect(within(listItem).getByLabelText("actors.visualKind")).toBeTruthy();

    await fireEvent.click(within(listItem).getByText("actors.cancelVisual"));
    expect(within(listItem).queryByLabelText("actors.visualKind")).toBeNull();
    expect(dispatchIntent).not.toHaveBeenCalled();
  });

  it("the row editor builds a generated visual and applies it wholesale", async () => {
    const dispatchIntent = vi.fn();
    const pickAsset = vi.fn().mockResolvedValue("art-1");
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(imageActor()), dispatchIntent, pickAsset: pickAsset as never, assets: { url: (id: string) => `/assets/${id}`, reconcile: () => {} } as never }),
    });

    const listItem = screen.getByRole("listitem");
    await fireEvent.click(within(listItem).getByText("actors.editVisual"));
    await fireEvent.change(within(listItem).getByLabelText("actors.visualKind"), { target: { value: "generated" } });
    await fireEvent.click(within(listItem).getByTestId("visual-pick"));
    await vi.waitFor(() => expect(pickAsset).toHaveBeenCalledWith({ kind: "image" }));
    await fireEvent.click(within(listItem).getByText("actors.applyVisual"));

    expect(dispatchIntent).toHaveBeenCalledWith([
      {
        op: "update",
        doc_id: "act1",
        changes: [
          {
            path: "/engine/visual",
            old: { kind: "image", asset: "a1" },
            new: { kind: "generated", art: { kind: "image", asset: "art-1" }, crop: "circle", border: null, background: null },
          },
        ],
      },
    ]);
  });
});

describe("ActorsPanel — locate on scene", () => {
  const actor = (id: string): WireDocument =>
    buildActorDoc(
      "w1",
      "Goblin",
      { displayName: "Goblin", visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
      id,
    );
  const token = (id: string, sceneId: string, actorId: string | null): WireDocument =>
    buildTokenDoc(
      "w1", sceneId,
      { x: 10, y: 20, w: 1, h: 1, rotation: 0, visual: { kind: "image", asset: "a" }, actor_id: actorId, overrides: null, face: null, elevation: null, lock_rotation: false, identity_hidden: false },
      id,
    );
  const realT = (k: string): string => ({ "actors.locateOnScene": "Locate on scene" })[k as "actors.locateOnScene"] ?? k;

  it("pans the camera to the actor's token on the viewed scene", async () => {
    const pans: string[] = [];
    const scene = new SceneInteractionBridge();
    scene.attach(fakeSceneHost({ panToToken: (id) => pans.push(id) }));
    const store = storeWith(actor("a1"), token("t-other-scene", "S2", "a1"), token("t-here", "S1", "a1"));
    const { getByRole } = render(ActorsPanel, {
      context: setAppContextForTest({ role: "player", world: "w1", documents: store, store, scene, viewedSceneId: "S1", t: realT }),
    });
    const button = getByRole("button", { name: /locate on scene/i });
    expect(button.hasAttribute("disabled")).toBe(false);
    await fireEvent.click(button);
    expect(pans).toEqual(["t-here"]); // the token on the viewed scene, never the one on S2
  });

  it("reads the viewed scene's tokens once per render, however many actors are listed", () => {
    const queriesFor = (actorCount: number): number => {
      const ids = Array.from({ length: actorCount }, (_, i) => `a${i}`);
      const store = storeWith(...ids.map(actor), ...ids.map((id) => token(`t-${id}`, "S1", id)));
      const spy = vi.spyOn(store, "query");
      const { unmount } = render(ActorsPanel, {
        context: setAppContextForTest({ role: "player", world: "w1", documents: store, store, viewedSceneId: "S1", t: realT }),
      });
      const calls = spy.mock.calls.filter(([type]) => type === "token").length;
      unmount();
      return calls;
    };
    expect(queriesFor(12)).toBe(queriesFor(2));
  });

  it("disables the action when the actor has no token on the viewed scene", async () => {
    const pans: string[] = [];
    const scene = new SceneInteractionBridge();
    scene.attach(fakeSceneHost({ panToToken: (id) => pans.push(id) }));
    const store = storeWith(actor("a1"), token("t-other-scene", "S2", "a1"), token("unlinked", "S1", null));
    const { getByRole } = render(ActorsPanel, {
      context: setAppContextForTest({ role: "player", world: "w1", documents: store, store, scene, viewedSceneId: "S1", t: realT }),
    });
    const button = getByRole("button", { name: /locate on scene/i });
    expect(button.hasAttribute("disabled")).toBe(true);
    await fireEvent.click(button);
    expect(pans).toEqual([]);
  });
});

describe("ActorsPanel — live search + open sheet", () => {  // Real (not identity) `t` for this describe block: the "Open sheet" assertion below matches
  // the actual rendered label text, not the raw i18n key (the identity default the other
  // `describe` blocks rely on has no space between "open" and "Sheet").
  const realT = (k: string): string => ({ "actors.openSheet": "Open sheet", "actors.search": "Search actors" })[k as "actors.openSheet" | "actors.search"] ?? k;

  function actorDoc(id: string, name = "Goblin"): WireDocument {
    return buildActorDoc(
      "w1",
      name,
      { displayName: name, visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
      id,
    );
  }

  // A search hit's `document` is a full `WireDocument` clone, permissions envelope included —
  // the panel reads `permissions.property_overrides` off every row it renders, search-sourced
  // or store-resolved alike. Fixtures go through the real builders so they cannot describe a
  // document shape the wire never produces.
  const hit = (document: WireDocument) => ({ document, score: 1, snippet: "" });

  it("opens a sheet for an actor row via ctx.openDocument", async () => {
    const opened: unknown[] = [];
    const store = storeWith(actorDoc("a1"));
    const { getByRole } = render(ActorsPanel, {
      context: setAppContextForTest({
        role: "gm",
        world: "w1",
        documents: store,
        store,
        dispatchIntent: vi.fn(),
        openDocument: (ref) => opened.push(ref),
        t: realT,
      }),
    });
    await fireEvent.click(getByRole("button", { name: /open sheet/i }));
    expect(opened).toEqual([{ docId: "a1" }]);
  });

  it("runs a live search filtered to actors server-side, with no client-side re-filter", async () => {
    let capturedOnUpdate: ((hits: unknown[]) => void) | null = null;
    let capturedOpts: unknown = null;
    const emptyStore = new DocumentStore();
    const { getByLabelText, findByText } = render(ActorsPanel, {
      context: setAppContextForTest({
        role: "gm",
        world: "w1",
        documents: emptyStore,
        store: emptyStore,
        dispatchIntent: vi.fn(),
        searchDocuments: (_q, o, onUpdate) => {
          capturedOpts = o;
          capturedOnUpdate = onUpdate as (hits: unknown[]) => void;
          return Promise.resolve({ unsubscribe() {} });
        },
      }),
    });
    await fireEvent.input(getByLabelText(/search/i), { target: { value: "gob" } });
    expect(capturedOpts).toMatchObject({ docTypes: ["actor"] });
    // The server already filtered to actors — the panel renders whatever it sends,
    // with no second `doc_type === "actor"` re-filter (that would be the forked
    // decision shape).
    capturedOnUpdate!([hit(actorDoc("a9"))]);
    await findByText("Goblin");
  });

  it("ignores a stale query's onUpdate firing after a newer query's subscription is active", async () => {
    // Regression: WsClient.subscribeSearch's initial page fires `onUpdate` SYNCHRONOUSLY inside
    // the pending-resolve handler, before `resolve({unsubscribe})` — so it beats the search
    // effect's own `.then()`-based cancellation. Capture both queries' `onUpdate` callbacks and
    // invoke the FIRST (stale) one only after the SECOND (current) query's subscription is
    // already live and has already delivered results; the rendered list must reflect the
    // second query, never the first's late-arriving stale hits.
    const capturedOnUpdate: Array<{ q: string; onUpdate: (hits: unknown[]) => void }> = [];
    const emptyStore = new DocumentStore();
    render(ActorsPanel, {
      context: setAppContextForTest({
        role: "gm",
        world: "w1",
        documents: emptyStore,
        store: emptyStore,
        dispatchIntent: vi.fn(),
        searchDocuments: (q, _o, onUpdate) => {
          capturedOnUpdate.push({ q, onUpdate: onUpdate as (hits: unknown[]) => void });
          return Promise.resolve({ unsubscribe() {} });
        },
      }),
    });

    const searchInput = screen.getByLabelText(/search/i);
    await fireEvent.input(searchInput, { target: { value: "g" } });
    await fireEvent.input(searchInput, { target: { value: "go" } });

    expect(capturedOnUpdate).toHaveLength(2);
    const [first, second] = capturedOnUpdate;
    expect(first.q).toBe("g");
    expect(second.q).toBe("go");

    // Second (current) query's results arrive first.
    second.onUpdate([hit(actorDoc("a-go", "Goliath"))]);
    await screen.findByText("Goliath");

    // First (stale, abandoned) query's results arrive late. Flush reactivity via `tick()` after
    // the call: without it, a still-in-flight DOM update could mask a re-introduced
    // `searchHits`-overwritten-but-not-yet-rendered bug and pass this assertion for the wrong
    // reason.
    first.onUpdate([hit(actorDoc("a-g", "Ghoul"))]);
    await tick();

    expect(screen.queryByText("Ghoul")).toBeNull();
    expect(screen.getByText("Goliath")).toBeTruthy();
  });
});

describe("ActorsPanel — carried light", () => {
  const torchActor = () =>
    buildActorDoc(
      "w1",
      "Troll",
      { displayName: "Troll", visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
      "act1",
    );

  it("the per-row toggle stamps the shared default emission; the row editor commits whole-payload updates with the raw stored old", async () => {
    const dispatchIntent = vi.fn();
    const store = storeWith(torchActor());
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: store, dispatchIntent }),
    });

    const listItem = screen.getByRole("listitem");
    const toggle = within(listItem).getByLabelText("actors.carriedLight");
    await fireEvent.click(toggle); // enable
    expect(dispatchIntent).toHaveBeenCalledWith([
      {
        op: "update",
        doc_id: "act1",
        changes: [
          {
            path: "/engine/light",
            old: null, // raw stored value: absent
            new: { color: "#ffd9a0", intensity: 1, brightRadius: 2, dimRadius: 6, falloff: null, enabled: true, rotation: 0, followTokenRotation: false },
          },
        ],
      },
    ]);
  });

  it("a row with an emission renders the field editor, which dispatches /engine/light with the raw stored emission as old", async () => {
    const dispatchIntent = vi.fn();
    const torch = { color: "#ffcc66", intensity: 1, brightRadius: 2, dimRadius: 4, falloff: null, enabled: true, rotation: 0, followTokenRotation: false };
    const actor = buildActorDoc(
      "w1",
      "Troll",
      { displayName: "Troll", visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: torch, movement: [], aura: null, sound: null, vfx: null },
      "act1",
    );
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(actor), dispatchIntent }),
    });

    const listItem = screen.getByRole("listitem");
    await fireEvent.change(within(listItem).getByTestId("emission-dim"), { target: { value: "9" } });
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "act1", changes: [{ path: "/engine/light", old: torch, new: { ...torch, dimRadius: 9 } }] },
    ]);
    // Disabling via the editor's enabled checkbox keeps the payload (suppress ≠ remove).
    await fireEvent.click(within(listItem).getByTestId("emission-enabled"));
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "act1", changes: [{ path: "/engine/light", old: torch, new: { ...torch, enabled: false } }] },
    ]);
    // Toggling the row's carried-light checkbox OFF removes the emission (`new: null`).
    await fireEvent.click(within(listItem).getByLabelText("actors.carriedLight"));
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "act1", changes: [{ path: "/engine/light", old: torch, new: null }] },
    ]);
  });

  it("the create form stamps a carried light when its toggle is on", async () => {
    const dispatchIntent = vi.fn();
    const { listAssets } = await import("@shadowcat/core");
    vi.mocked(listAssets).mockResolvedValue([
      { id: "asset-1", world_id: "w1", original_name: "hero.png", content_type: "image/png", byte_size: 100n, created_by: "u-self", created_at: 0n, storage_key: "k1", version: 1n, folder_id: null, tags: [], derived_tags: [], width: null, height: null, has_alpha: false, animated: false, original_content_type: "image/png", original_byte_size: 100n, original_retained: false, conversion_note: null, duration_ms: null, sample_rate: null, sheet: null },
    ]);
    const pickAsset = vi.fn().mockResolvedValue("asset-1");
    render(ActorsPanel, {
      context: setAppContextForTest({
        role: "gm",
        world: "w1",
        documents: new DocumentStore(),
        dispatchIntent,
        pickAsset: pickAsset as never,
        assets: { url: (id: string) => `/assets/${id}`, reconcile: () => {} } as never,
      }),
    });
    await fireEvent.input(screen.getByPlaceholderText("actors.name"), { target: { value: "Torchbearer" } });
    await fireEvent.click(screen.getByTestId("visual-pick"));
    await vi.waitFor(() => expect(pickAsset).toHaveBeenCalled());
    // The create-form carried-light toggle (no rows exist here, so this is unambiguous).
    await fireEvent.click(screen.getByLabelText("actors.carriedLight"));
    // The field editor appears once pendingLight is set.
    await fireEvent.change(screen.getByTestId("emission-dim"), { target: { value: "9" } });

    await fireEvent.click(screen.getByText("actors.create"));
    const ops = dispatchIntent.mock.calls.at(-1)![0] as WireOperation[];
    const op = ops[0] as { op: string; doc: WireDocument };
    expect(op.op).toBe("create");
    expect((op.doc.engine as { light: unknown }).light).toEqual({
      color: "#ffd9a0", intensity: 1, brightRadius: 2, dimRadius: 9, falloff: null, enabled: true, rotation: 0, followTokenRotation: false,
    });
  });
});


describe("ActorsPanel — movement tags", () => {
  const flyingActor = () =>
    buildActorDoc(
      "w1",
      "Troll",
      { displayName: "Troll", visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: ["flying"], aura: null, sound: null, vfx: null },
      "act1",
    );

  it("per-row toggle commits the whole /engine/movement array with the raw stored list as old", async () => {
    const dispatchIntent = vi.fn();
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(flyingActor()), dispatchIntent }),
    });

    const listItem = screen.getByRole("listitem");
    await fireEvent.click(within(listItem).getByTestId("movement-toggle-incorporeal"));
    expect(dispatchIntent).toHaveBeenCalledWith([
      {
        op: "update",
        doc_id: "act1",
        changes: [{ path: "/engine/movement", old: ["flying"], new: ["flying", "incorporeal"] }],
      },
    ]);
  });

  it("untoggling the last tag writes [] (a required non-null array — never null)", async () => {
    const dispatchIntent = vi.fn();
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(flyingActor()), dispatchIntent }),
    });

    const listItem = screen.getByRole("listitem");
    await fireEvent.click(within(listItem).getByTestId("movement-toggle-flying"));
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "act1", changes: [{ path: "/engine/movement", old: ["flying"], new: [] }] },
    ]);
  });

  it("a free-form tag added in the row editor appends to the whole-array write", async () => {
    const dispatchIntent = vi.fn();
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(flyingActor()), dispatchIntent }),
    });

    const listItem = screen.getByRole("listitem");
    await fireEvent.input(within(listItem).getByTestId("movement-input"), { target: { value: "burrowing" } });
    await fireEvent.click(within(listItem).getByTestId("movement-add"));
    expect(dispatchIntent).toHaveBeenCalledWith([
      { op: "update", doc_id: "act1", changes: [{ path: "/engine/movement", old: ["flying"], new: ["flying", "burrowing"] }] },
    ]);
  });

  it("create carries the tags chosen in the form's editor", async () => {
    const dispatchIntent = vi.fn();
    const { listAssets } = await import("@shadowcat/core");
    vi.mocked(listAssets).mockResolvedValue([
      { id: "asset-1", world_id: "w1", original_name: "hero.png", content_type: "image/png" } as never,
    ]);
    const pickAsset = vi.fn().mockResolvedValue("asset-1");
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: new DocumentStore(), dispatchIntent, pickAsset: pickAsset as never, assets: { url: (id: string) => `/assets/${id}`, reconcile: () => {} } as never }),
    });
    await fireEvent.input(screen.getByPlaceholderText("actors.name"), { target: { value: "Wraith" } });
    await fireEvent.click(screen.getByTestId("visual-pick"));
    await vi.waitFor(() => expect(pickAsset).toHaveBeenCalled());
    // No actor rows exist here, so the form's editor is the only movement-toggle in the DOM.
    await fireEvent.click(screen.getByTestId("movement-toggle-incorporeal"));
    await fireEvent.click(screen.getByText("actors.create"));

    const ops = dispatchIntent.mock.calls[0][0];
    expect(ops[0].doc.engine).toMatchObject({ movement: ["incorporeal"] });
  });

  it("create defaults movement to [] when no tags were chosen", async () => {
    const dispatchIntent = vi.fn();
    const { listAssets } = await import("@shadowcat/core");
    vi.mocked(listAssets).mockResolvedValue([
      { id: "asset-1", world_id: "w1", original_name: "hero.png", content_type: "image/png" } as never,
    ]);
    const pickAsset = vi.fn().mockResolvedValue("asset-1");
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: new DocumentStore(), dispatchIntent, pickAsset: pickAsset as never, assets: { url: (id: string) => `/assets/${id}`, reconcile: () => {} } as never }),
    });
    await fireEvent.input(screen.getByPlaceholderText("actors.name"), { target: { value: "Human" } });
    await fireEvent.click(screen.getByTestId("visual-pick"));
    await vi.waitFor(() => expect(pickAsset).toHaveBeenCalled());
    await fireEvent.click(screen.getByText("actors.create"));
    // `movement` is a required non-null array on the generated `ActorEngine` — an untouched
    // form creates an explicit empty list (never null, never a genuinely-absent key).
    expect(dispatchIntent.mock.calls[0][0][0].doc.engine.movement).toEqual([]);
  });
});

describe("ActorsPanel — token quick-edit section", () => {
  function twoTokens() {
    const actor = buildActorDoc(
      "w1",
      "Goblin",
      { displayName: "Goblin", visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
      "act1",
    );
    const t1 = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
    const t2 = buildTokenFromActor("w1", "scene1", actor, "link", { x: 100, y: 0 }, { w: 100, h: 100 }, "tok2");
    return storeWith(actor, t1, t2);
  }

  it("shows for exactly one selected token and for no other selection size", () => {
    for (const [ids, shown] of [[[], false], [["tok1"], true], [["tok1", "tok2"], false]] as const) {
      const tokenSelection = new TokenSelection();
      tokenSelection.set([...ids]);
      const { unmount } = render(ActorsPanel, {
        context: setAppContextForTest({ role: "gm", world: "w1", documents: twoTokens(), dispatchIntent: vi.fn(), tokenSelection, canEdit: () => true }),
      });
      expect(screen.queryByTestId("token-quick-edit") !== null, ids.join()).toBe(shown);
      unmount();
    }
  });
});

describe("ActorsPanel — buttons and title", () => {
  it("actors panel has exactly one primary button", () => {
    const { container } = render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: new DocumentStore(), dispatchIntent: vi.fn() }),
    });
    const primary = container.querySelectorAll(".btn-primary");
    expect(primary).toHaveLength(1);
    expect(primary[0].textContent?.trim()).toBe("actors.create");
  });

  it("actors panel keeps exactly one primary button with a token selected and its quick edit mounted", () => {
    const actor = buildActorDoc(
      "w1",
      "Goblin",
      { displayName: "Goblin", visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
      "act1",
    );
    const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
    const tokenSelection = new TokenSelection();
    tokenSelection.set(["tok1"]);
    const { container } = render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(actor, token), dispatchIntent: vi.fn(), tokenSelection, canEdit: () => true, canDelete: () => true }),
    });
    expect(screen.getByTestId("token-quick-edit")).toBeTruthy();
    expect(screen.getByTestId("token-delete")).toBeTruthy();
    const primary = container.querySelectorAll(".btn-primary");
    expect(primary).toHaveLength(1);
    expect(primary[0].textContent?.trim()).toBe("actors.create");
  });

  it("selecting an actor sets aria-pressed on that actor's button only", async () => {
    const mk = (id: string, name: string) =>
      buildActorDoc("w1", name, { displayName: name, visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null }, id);
    const actorSelection = new ActorSelection();
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(mk("act1", "Goblin"), mk("act2", "Ogre")), dispatchIntent: vi.fn(), actorSelection }),
    });
    const goblin = screen.getByRole("button", { name: /^Goblin$/ });
    const ogre = screen.getByRole("button", { name: /^Ogre$/ });
    expect(goblin.getAttribute("aria-pressed")).toBe("false");
    await fireEvent.click(ogre);
    expect(ogre.getAttribute("aria-pressed")).toBe("true");
    expect(goblin.getAttribute("aria-pressed")).toBe("false");
  });

  it("actors panel title carries the panel-title class", () => {
    const { container } = render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: new DocumentStore(), dispatchIntent: vi.fn() }),
    });
    expect(container.querySelector("h3")?.classList.contains("panel-title")).toBe(true);
  });
});
