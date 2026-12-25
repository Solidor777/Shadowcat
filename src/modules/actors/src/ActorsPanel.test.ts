import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/svelte";
import { tick } from "svelte";
import { setAppContextForTest, fakeSceneHost, pickOption, selectedLabel } from "@shadowcat/ui-kit/test";
import { DocumentStore, buildActorDoc, buildTokenDoc, buildTokenFromActor, type WireDocument, type WireOperation } from "@shadowcat/core";
import { TokenSelection, SceneInteractionBridge, ActorSelection, DialogHost } from "@shadowcat/ui-kit";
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
    const shapeSelect = screen.getByLabelText(/^actors\.shape(: .*)?$/);
    expect(shapeSelect.getAttribute("aria-haspopup")).toBe("listbox");
    expect(selectedLabel(shapeSelect)).toBe("actors.shapeSquare");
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

    const shapeSelect = screen.getByLabelText(/^actors\.shape(: .*)?$/);
    const widthInput = screen.getByLabelText("actors.width");
    const heightInput = screen.getByLabelText("actors.height");

    await pickOption(shapeSelect, "actors.shapeCircle");
    await fireEvent.input(widthInput, { target: { value: "2" } });
    await fireEvent.input(heightInput, { target: { value: "2" } });

    expect(selectedLabel(shapeSelect)).toBe("actors.shapeCircle");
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
    const shapeSelect = screen.getByLabelText(/^actors\.shape(: .*)?$/);
    await pickOption(shapeSelect, "actors.shapeCircle");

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
    await pickOption(screen.getByTestId("vision-mode-0"), "Tremorsense");
    await typeAndLeave(screen.getByTestId("vision-range-0"), "12");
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
    await typeAndLeave(screen.getByLabelText("actors.auraRadius"), "3");
    await fireEvent.click(screen.getByText("actors.create"));
    const engine = dispatchIntent.mock.calls[0][0][0].doc.engine;
    expect(engine.aura).toEqual({ color: "#ffcc66", opacity: 0.4, radius: 3, enabled: true });
    expect(engine.sound).toBeNull();
    expect(engine.vfx).toBeNull();
    // The form reset after create clears the pending emissions too.
    expect((screen.getByLabelText("actors.aura") as HTMLInputElement).checked).toBe(false);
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
    await pickOption(screen.getByLabelText(/^actors\.visualKind(: .*)?$/), "actors.visualKindAnimated");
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
    await pickOption(screen.getByLabelText(/^actors\.visualKind(: .*)?$/), "actors.visualKindFaces");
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
    await pickOption(screen.getByLabelText(/^actors\.faceDefault(: .*)?$/), "normal");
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
    await pickOption(screen.getByLabelText(/^actors\.visualKind(: .*)?$/), "actors.visualKindFaces");
    await fireEvent.click(screen.getByText("actors.faceAdd"));
    const nameInputs = screen.getAllByLabelText("actors.faceName");
    await fireEvent.input(nameInputs[0], { target: { value: "normal" } });
    // Leave the row on kind "image" with no asset picked, then set defaultFace.
    await pickOption(screen.getByLabelText(/^actors\.faceDefault(: .*)?$/), "normal");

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
    await pickOption(screen.getByLabelText(/^actors\.visualKind(: .*)?$/), "actors.visualKindFaces");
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
    await pickOption(screen.getByLabelText(/^actors\.faceDefault(: .*)?$/), "normal");

    const submitBtn = screen.getByText("actors.create");
    expect((submitBtn as HTMLButtonElement).disabled).toBe(true);
    await fireEvent.click(submitBtn);
    expect(dispatchIntent).not.toHaveBeenCalled();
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

  /** Opens the first row's menu through its actions button and returns the item named `label`. */
  async function openRowMenuItem(label: string): Promise<HTMLElement> {
    await fireEvent.click(screen.getAllByRole("button", { name: "actors.rowActions" })[0]);
    return screen.getByRole("menuitem", { name: label });
  }

  it("pans the camera to the actor's token on the viewed scene", async () => {
    const pans: string[] = [];
    const flashes: (boolean | undefined)[] = [];
    const scene = new SceneInteractionBridge();
    scene.attach(fakeSceneHost({ panToToken: (id, opts) => { pans.push(id); flashes.push(opts?.flash); } }));
    const store = storeWith(actor("a1"), token("t-other-scene", "S2", "a1"), token("t-here", "S1", "a1"));
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "player", world: "w1", documents: store, store, scene, viewedSceneId: "S1", t: realT }),
    });
    const button = await openRowMenuItem("Locate on scene");
    expect(button.hasAttribute("disabled")).toBe(false);
    await fireEvent.click(button);
    expect(pans).toEqual(["t-here"]); // the token on the viewed scene, never the one on S2
    expect(flashes).toEqual([true]); // the pan also flashes the token's highlight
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
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "player", world: "w1", documents: store, store, scene, viewedSceneId: "S1", t: realT }),
    });
    const button = await openRowMenuItem("Locate on scene");
    expect(button.hasAttribute("disabled")).toBe(true);
    await fireEvent.click(button);
    expect(pans).toEqual([]);
  });
});

describe("ActorsPanel — live search + open sheet", () => {
  // Real (not identity) `t` for the search label, which the search input is queried by.
  const realT = (k: string): string => ({ "actors.search": "Search actors" })[k as "actors.search"] ?? k;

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

  it("opens a sheet when an actor row's name is pressed, via ctx.openDocument", async () => {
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
    await fireEvent.click(getByRole("button", { name: "Goblin" }));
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
  it("the create form stamps a carried light when its toggle is on", async () => {
    const dispatchIntent = vi.fn();
    const { listAssets } = await import("@shadowcat/core");
    vi.mocked(listAssets).mockResolvedValue([
      { id: "asset-1", world_id: "w1", original_name: "hero.png", content_type: "image/png", byte_size: 100n, created_by: "u-self", modified_at: 0n, storage_key: "k1", version: 1n, folder_id: null, tags: [], derived_tags: [], width: null, height: null, has_alpha: false, animated: false, original_content_type: "image/png", original_byte_size: 100n, original_retained: false, conversion_note: null, duration_ms: null, sample_rate: null, loudness_gain_db: null, sheet: null },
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
    await typeAndLeave(screen.getByTestId("emission-dim"), "9");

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

describe("ActorsPanel — token controls live in the inspector", () => {
  const goblin = () =>
    buildActorDoc(
      "w1",
      "Goblin",
      { displayName: "Goblin", visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
      "act1",
    );

  it("mounts none of the per-token controls, whatever is selected", () => {
    const actor = goblin();
    const token = buildTokenFromActor("w1", "scene1", actor, "link", { x: 0, y: 0 }, { w: 100, h: 100 }, "tok1");
    const tokenSelection = new TokenSelection();
    tokenSelection.set(["tok1"]);
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(actor, token), dispatchIntent: vi.fn(), tokenSelection, canEdit: () => true, canDelete: () => true }),
    });
    expect(screen.queryByTestId("token-quick-edit")).toBeNull();
    expect(screen.queryByTestId("token-delete")).toBeNull();
    expect(screen.queryByTestId("token-inspector-section")).toBeNull();
  });
});

describe("ActorsPanel — row menu", () => {
  const owned = (owner: string | null): WireDocument => ({
    ...buildActorDoc(
      "w1",
      "Goblin",
      { displayName: "Goblin", visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null },
      "act1",
    ),
    owner,
  });
  const openMenu = async () => fireEvent.click(screen.getByRole("button", { name: "actors.rowActions" }));

  it("a row is a portrait, a name button and an actions button, with none of the old per-actor controls", () => {
    render(ActorsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(owned(null)), dispatchIntent: vi.fn() }) });
    const row = screen.getByRole("listitem");
    expect(within(row).getAllByRole("button")).toHaveLength(3);
    expect(within(row).queryByRole("spinbutton")).toBeNull();
    expect(within(row).queryByRole("combobox")).toBeNull();
    expect(within(row).queryByRole("checkbox")).toBeNull();
  });

  it("the actions button, right-click and long press all open the same menu", async () => {
    render(ActorsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(owned(null)), dispatchIntent: vi.fn() }) });
    await openMenu();
    const menuLabels = (): (string | undefined)[] =>
      Array.from(screen.getByRole("menu").querySelectorAll('[role^="menuitem"]')).map((el) => el.textContent?.trim());
    const viaButton = menuLabels();
    await fireEvent.keyDown(document, { key: "Escape" });
    await fireEvent.contextMenu(screen.getByTestId("actor-row"));
    expect(menuLabels()).toEqual(viaButton);
    expect(viaButton).toEqual(["Locate on scene", "Hide name from players", "Back up", "Restore", "Delete"]);
  });

  it("the GM's Hide name item toggles the name's owner-or-GM override", async () => {
    const dispatchIntent = vi.fn();
    render(ActorsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(owned(null)), dispatchIntent }) });
    await openMenu();
    const item = screen.getByRole("menuitemcheckbox", { name: "Hide name from players" });
    expect(item.getAttribute("aria-checked")).toBe("false");
    await fireEvent.click(item);
    expect(dispatchIntent).toHaveBeenCalledTimes(1);
    expect(dispatchIntent.mock.calls[0][0][0].changes[0]).toMatchObject({ path: "/permissions/property_overrides", new: { "/name": "owner_or_gm" } });
  });

  it("a player's Default item sets and clears defaultActor on an actor they own", async () => {
    const stored: { id: string | null } = { id: null };
    const defaultActor = { get: () => stored.id, set: (id: string | null) => { stored.id = id; } };
    render(ActorsPanel, { context: setAppContextForTest({ role: "player", selfId: "u-self", world: "w1", documents: storeWith(owned("u-self")), defaultActor }) });
    await openMenu();
    const item = screen.getByRole("menuitemcheckbox", { name: "Default" });
    expect(item.getAttribute("aria-checked")).toBe("false");
    await fireEvent.click(item);
    expect(stored.id).toBe("act1");

    await openMenu();
    expect(screen.getByRole("menuitemcheckbox", { name: "Default" }).getAttribute("aria-checked")).toBe("true");
    await fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Default" }));
    expect(stored.id).toBeNull();
  });

  it("the menu's Delete removes the actor once confirmed", async () => {
    const dispatchIntent = vi.fn();
    const doc = owned(null);
    render(DialogHost);
    render(ActorsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(doc), dispatchIntent, canDelete: () => true }) });
    await fireEvent.contextMenu(screen.getByTestId("actor-row"));
    await fireEvent.click(screen.getByTestId("context-menu-item-delete"));
    await fireEvent.click(await screen.findByTestId("confirm-dialog-confirm"));
    await vi.waitFor(() => expect(dispatchIntent).toHaveBeenCalledWith([{ op: "delete", doc }]));
  });

  it("a player gets no Default item on an actor they do not own, and no GM-only item", async () => {
    render(ActorsPanel, { context: setAppContextForTest({ role: "player", selfId: "u-self", world: "w1", documents: storeWith(owned("u-other")) }) });
    await openMenu();
    expect(screen.queryByRole("menuitemcheckbox")).toBeNull();
    expect(screen.getAllByRole("menuitem").map((el) => el.textContent?.trim())).toEqual(["Locate on scene"]);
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

  it("selecting an actor sets aria-pressed on that actor's portrait button only", async () => {
    const mk = (id: string, name: string) =>
      buildActorDoc("w1", name, { displayName: name, visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null }, id);
    const actorSelection = new ActorSelection();
    render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: storeWith(mk("act1", "Goblin"), mk("act2", "Ogre")), dispatchIntent: vi.fn(), actorSelection }),
    });
    const [goblin, ogre] = screen.getAllByTestId("actor-select");
    expect(goblin.getAttribute("aria-pressed")).toBe("false");
    await fireEvent.click(ogre);
    expect(ogre.getAttribute("aria-pressed")).toBe("true");
    expect(goblin.getAttribute("aria-pressed")).toBe("false");
  });

  it("actors panel title carries the panel-title class", () => {
    const { container } = render(ActorsPanel, {
      context: setAppContextForTest({ role: "gm", world: "w1", documents: new DocumentStore(), dispatchIntent: vi.fn() }),
    });
    expect(container.querySelector("h2")?.classList.contains("panel-title")).toBe(true);
  });
});

describe("ActorsPanel — list arrow keys", () => {
  it("makes the actor name buttons one Tab stop and ArrowDown moves to the next actor", async () => {
    const store = storeWith(buildActorDoc("w1", "Aria", {} as never, "a1"), buildActorDoc("w1", "Borin", {} as never, "a2"));
    render(ActorsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", documents: store, dispatchIntent: vi.fn() }) });
    const names = screen.getAllByTestId("actor-open");
    expect(names).toHaveLength(2);
    expect(names.filter((n) => n.getAttribute("tabindex") === "0")).toHaveLength(1);
    names[0]!.focus();
    await fireEvent.keyDown(names[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(names[1]);
  });
});

describe("ActorsPanel — order and ownership", () => {
  const docs = (): WireDocument[] => [
    { ...buildActorDoc("w1", "Mock Foe", { displayName: "Mock Foe", visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null }, "f"), owner: null },
    { ...buildActorDoc("w1", "Mock Hero B", { displayName: "Mock Hero B", visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null }, "b"), owner: "u2" },
    { ...buildActorDoc("w1", "Mock Hero A", { displayName: "Mock Hero A", visual: { kind: "image", asset: "a1" }, size: { w: 1, h: 1 }, shape: "square", faction: null, conditions: [], prototype: false, vision: null, light: null, movement: [], aura: null, sound: null, vfx: null }, "a"), owner: "u1" },
  ];
  const names = (): (string | undefined)[] => screen.getAllByTestId("actor-open").map((el) => el.textContent?.trim());

  it("lists the viewer's own actors first, then the rest by name, whatever the store order", () => {
    render(ActorsPanel, { context: setAppContextForTest({ role: "player", world: "w1", selfId: "u1", documents: storeWith(...docs()), dispatchIntent: vi.fn() }) });
    expect(names()).toEqual(["Mock Hero A", "Mock Foe", "Mock Hero B"]);
  });

  it("marks only the viewer's own actors with a You badge", () => {
    render(ActorsPanel, { context: setAppContextForTest({ role: "player", world: "w1", selfId: "u1", documents: storeWith(...docs()), dispatchIntent: vi.fn() }) });
    const rows = screen.getAllByTestId("actor-row");
    expect(within(rows[0]).getByTestId("actor-owned").textContent?.trim()).toBe("actors.owned");
    expect(screen.getAllByTestId("actor-owned")).toHaveLength(1);
  });

  it("a GM with no owned actors sees them all by name", () => {
    render(ActorsPanel, { context: setAppContextForTest({ role: "gm", world: "w1", selfId: "gm1", documents: storeWith(...docs()), dispatchIntent: vi.fn() }) });
    expect(names()).toEqual(["Mock Foe", "Mock Hero A", "Mock Hero B"]);
    expect(screen.queryByTestId("actor-owned")).toBeNull();
  });
});
