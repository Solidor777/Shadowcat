import { describe, it, expect, vi } from "vitest";
import { render, fireEvent, within } from "@testing-library/svelte";
import { DocumentStore, buildNoteDoc, type WireDocument, type WireSearchHit } from "@shadowcat/core";
import { pickOption, setAppContextForTest } from "@shadowcat/ui-kit/test";
import NotesPanel from "./NotesPanel.svelte";
import panelSource from "./NotesPanel.svelte?raw";

const SELF = "u-self";

function storeWith(...docs: WireDocument[]) {
  const s = new DocumentStore();
  s.applyCommand({
    seq: 1, world_id: "w1", author: "u", ts: 0,
    ops: docs.map((doc) => ({ op: "create" as const, doc })),
  });
  return s;
}

describe("NotesPanel tree", () => {
  it("renders every note the caller can see, promoting a hidden-parent child to root", () => {
    const root = buildNoteDoc("w1", "Root", "", { id: "r1", owner: SELF });
    const orphan = buildNoteDoc("w1", "Orphan", "", { id: "o1", parentId: "unreadable-parent" });
    const documents = storeWith(root, orphan);
    const context = setAppContextForTest({ documents, role: "gm" });
    const { getAllByTestId } = render(NotesPanel, { context });
    const rows = getAllByTestId("note-row");
    expect(rows.map((r) => r.dataset.noteId)).toEqual(expect.arrayContaining(["r1", "o1"]));
  });

  it("shows the empty message when there are no notes", () => {
    const context = setAppContextForTest({ documents: storeWith() });
    const { getByText } = render(NotesPanel, { context });
    expect(getByText("notes.empty")).toBeTruthy();
  });
});

describe("NotesPanel search", () => {
  it("sends docTypes: [\"note\"] and replaces the tree with the hit list", async () => {
    const treeNote = buildNoteDoc("w1", "Tree note", "", { id: "n1", owner: SELF });
    const hitDoc = buildNoteDoc("w1", "Found note", "", { id: "n2", owner: SELF });
    const documents = storeWith(treeNote);
    const searchDocuments = vi.fn((_q: string, _opts: unknown, onUpdate: (hits: WireSearchHit[]) => void) => {
      onUpdate([{ document: hitDoc, score: 1, snippet: "" }]);
      return Promise.resolve({ unsubscribe: () => {} });
    });
    const context = setAppContextForTest({ documents, searchDocuments });
    const { getByTestId, getAllByTestId } = render(NotesPanel, { context });
    await fireEvent.input(getByTestId("notes-search"), { target: { value: "found" } });
    expect(searchDocuments).toHaveBeenCalledWith(
      "found",
      expect.objectContaining({ docTypes: ["note"] }),
      expect.any(Function),
    );
    const rows = getAllByTestId("note-row");
    expect(rows.map((r) => r.dataset.noteId)).toEqual(["n2"]);
  });
});

describe("NotesPanel create", () => {
  it("builds a private note owned by the caller and opens it, gated by canCreate", async () => {
    const calls: unknown[] = [];
    const opened: unknown[] = [];
    const context = setAppContextForTest({
      documents: storeWith(),
      canCreate: () => true,
      selfId: SELF,
      world: "w1",
      dispatchIntent: (ops) => calls.push(ops),
      openDocument: (ref) => opened.push(ref),
    });
    const { getByTestId } = render(NotesPanel, { context });
    await fireEvent.input(getByTestId("notes-name"), { target: { value: "Session 1" } });
    await fireEvent.click(getByTestId("notes-create"));
    expect(calls).toHaveLength(1);
    const created = (calls[0] as [{ op: string; doc: WireDocument }])[0];
    expect(created.op).toBe("create");
    expect(created.doc.name).toBe("Session 1");
    expect(created.doc.permissions.default).toBe("none");
    expect(created.doc.permissions.capabilities.by_role.owner).toEqual(
      expect.arrayContaining(["core:delete", "core:edit_permissions"]),
    );
    expect(opened).toEqual([{ docId: created.doc.id }]);
  });

  /** Mounts the panel with a recording `dispatchIntent` and the given asset picker.
   * @param pickAsset The picker stand-in.
   * @returns The render result plus the dispatched op batches.
   * @example
   * ```
   * const { calls } = mountForMedia(() => Promise.resolve("a1"));
   * ```
   */
  function mountForMedia(pickAsset: (opts: unknown) => Promise<string | null>) {
    const calls: unknown[] = [];
    const context = setAppContextForTest({
      documents: storeWith(),
      canCreate: () => true,
      selfId: SELF,
      world: "w1",
      dispatchIntent: (ops) => calls.push(ops),
      pickAsset: pickAsset as never,
    });
    return { ...render(NotesPanel, { context }), calls };
  }

  it("Image kind opens the image picker, then creates a note whose page kind is that asset", async () => {
    const picks: unknown[] = [];
    const r = mountForMedia((opts) => { picks.push(opts); return Promise.resolve("a1"); });
    await pickOption(r.getByTestId("notes-kind"), { value: "image" });
    await fireEvent.input(r.getByTestId("notes-name"), { target: { value: "Poster" } });
    await fireEvent.click(r.getByTestId("notes-create"));
    await vi.waitFor(() => expect(r.calls).toHaveLength(1));
    expect(picks).toEqual([{ kind: "image" }]);
    const created = (r.calls[0] as [{ doc: WireDocument }])[0];
    expect((created.doc.engine as { kind: unknown }).kind).toEqual({ kind: "image", asset_id: "a1" });
  });

  it("PDF and Video kinds ask the picker for only PDFs and only videos", async () => {
    const picks: unknown[] = [];
    const r = mountForMedia((opts) => { picks.push(opts); return Promise.resolve("a2"); });
    await fireEvent.input(r.getByTestId("notes-name"), { target: { value: "Handout" } });
    await pickOption(r.getByTestId("notes-kind"), { value: "pdf" });
    await fireEvent.click(r.getByTestId("notes-create"));
    await vi.waitFor(() => expect(r.calls).toHaveLength(1));
    await pickOption(r.getByTestId("notes-kind"), { value: "video" });
    await fireEvent.input(r.getByTestId("notes-name"), { target: { value: "Clip" } });
    await fireEvent.click(r.getByTestId("notes-create"));
    await vi.waitFor(() => expect(r.calls).toHaveLength(2));
    expect(picks).toEqual([{ kind: "pdf" }, { kind: "video" }]);
    const second = (r.calls[1] as [{ doc: WireDocument }])[0];
    expect((second.doc.engine as { kind: unknown }).kind).toEqual({ kind: "video", asset_id: "a2" });
  });

  it("closing the picker without a choice creates nothing and keeps the typed name", async () => {
    const r = mountForMedia(() => Promise.resolve(null));
    await pickOption(r.getByTestId("notes-kind"), { value: "image" });
    await fireEvent.input(r.getByTestId("notes-name"), { target: { value: "Poster" } });
    await fireEvent.click(r.getByTestId("notes-create"));
    await new Promise((res) => setTimeout(res, 20));
    expect(r.calls).toHaveLength(0);
    expect((r.getByTestId("notes-name") as HTMLInputElement).value).toBe("Poster");
  });

  it("hides the create form when canCreate is false", () => {
    const context = setAppContextForTest({ documents: storeWith(), canCreate: () => false });
    const { queryByTestId } = render(NotesPanel, { context });
    expect(queryByTestId("notes-name")).toBeNull();
  });
});

/** Opens the actions menu of the note row `id` by clicking that row's actions button.
 * @param r The render result holding the panel.
 * @param id The note's document id.
 * @example
 * ```
 * await openRowMenu(render(NotesPanel, { context }), "n1");
 * ```
 */
async function openRowMenu(r: { getAllByTestId: (id: string) => HTMLElement[] }, id: string): Promise<void> {
  const row = r.getAllByTestId("note-row").find((el) => el.dataset.noteId === id) as HTMLElement;
  await fireEvent.click(within(row).getAllByRole("button", { name: "notes.actions" })[0]);
}

describe("NotesPanel row gating", () => {
  it("shows Delete in the row menu for a player whose fixture canDelete returns true, never keyed on raw owner", async () => {
    const doc = buildNoteDoc("w1", "Shared", "", { id: "n1" }); // no owner stamped
    const context = setAppContextForTest({ documents: storeWith(doc), role: "player", canDelete: () => true });
    const r = render(NotesPanel, { context });
    await openRowMenu(r, "n1");
    expect(r.getByRole("menuitem", { name: "Delete" })).toBeTruthy();
  });

  it("shows no row menu button for a player whose fixture canDelete returns false, as the menu would be empty", () => {
    const doc = buildNoteDoc("w1", "Shared", "", { id: "n1", owner: "someone-else" });
    const context = setAppContextForTest({ documents: storeWith(doc), role: "player", canDelete: () => false });
    const r = render(NotesPanel, { context });
    const row = r.getAllByTestId("note-row").find((el) => el.dataset.noteId === "n1") as HTMLElement;
    expect(within(row).queryAllByRole("button", { name: "notes.actions" })).toHaveLength(0);
  });

  it("shows Move-to in the row menu for a GM", async () => {
    const doc = buildNoteDoc("w1", "A", "", { id: "n1" });
    const gmCtx = setAppContextForTest({ documents: storeWith(doc), role: "gm" });
    const r = render(NotesPanel, { context: gmCtx });
    await openRowMenu(r, "n1");
    expect(r.getByRole("menuitem", { name: "Move to" })).toBeTruthy();
  });

  it("hides Move-to from the row menu for a non-GM", async () => {
    const doc = buildNoteDoc("w1", "A", "", { id: "n1" });
    const playerCtx = setAppContextForTest({ documents: storeWith(doc), role: "player", canDelete: () => true });
    const r = render(NotesPanel, { context: playerCtx });
    await openRowMenu(r, "n1");
    expect(r.queryByRole("menuitem", { name: "Move to" })).toBeNull();
  });

  it("Move-to dispatches buildMoveOp's payload with the raw stored parent", async () => {
    const calls: unknown[] = [];
    const a = buildNoteDoc("w1", "A", "", { id: "n1" });
    const b = buildNoteDoc("w1", "B", "", { id: "n2" });
    const context = setAppContextForTest({
      documents: storeWith(a, b),
      role: "gm",
      dispatchIntent: (ops) => calls.push(ops),
    });
    const r = render(NotesPanel, { context });
    await openRowMenu(r, "n1");
    await fireEvent.click(r.getByRole("menuitem", { name: "Move to" }));
    expect(r.getByTestId("note-move-target").getAttribute("aria-haspopup")).toBe("listbox");
    await pickOption(r.getByTestId("note-move-target"), { value: "n2" });
    expect(calls).toEqual([[{ op: "move", doc_id: "n1", parent_id: "n2", old_parent_id: null }]]);
  });
});

describe("NotesPanel primary button", () => {
  it("notes panel has exactly one primary button", () => {
    const context = setAppContextForTest({ documents: storeWith(), canCreate: () => true });
    const { container } = render(NotesPanel, { context });
    const primaries = container.querySelectorAll(".btn-primary");
    expect(primaries.length).toBe(1);
    expect(primaries[0]?.textContent).toBe("notes.newNote");
  });
});

describe("NotesPanel layout", () => {
  it("caps the content width so the search field and rows do not span a wide panel", () => {
    expect(panelSource).toMatch(/\.notes \{[^}]*max-width: 40rem;/);
  });
});
