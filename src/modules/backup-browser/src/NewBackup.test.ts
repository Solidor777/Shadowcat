import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/svelte";
import { DocumentStore, createWorldBackup, buildSceneDoc } from "@shadowcat/core";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import NewBackup from "./NewBackup.svelte";

vi.mock("@shadowcat/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@shadowcat/core")>()),
  createWorldBackup: vi.fn(),
  listBackupTypes: vi.fn().mockResolvedValue([
    { doc_type: "actor", count: 1, standalone: true },
    { doc_type: "note", count: 1, standalone: true },
    { doc_type: "wall", count: 1, standalone: false },
    { doc_type: "message", count: 1, standalone: true },
  ]),
}));

/** A world with an actor, a note and a wall. */
function world(): DocumentStore {
  const store = new DocumentStore();
  const doc = (id: string, doc_type: string, name: string | null) => ({ ...buildSceneDoc("w1", {}, id), doc_type, name });
  store.seedDocuments([doc("a1", "actor", "Ayla"), doc("n1", "note", "Rumours"), doc("wl", "wall", "North wall"), doc("m1", "message", "Hello all")]);
  return store;
}

describe("NewBackup", () => {
  it("backs up the documents chosen across a search, and lists nothing that sits inside another", async () => {
    vi.mocked(createWorldBackup).mockResolvedValue({
      row: { kind: "damaged", id: null, file: "f", reason: "r" },
      unchanged: false,
    });
    const onmade = vi.fn();
    render(NewBackup, {
      props: { onback: () => {}, onmade },
      context: setAppContextForTest({ documents: world() }),
    });
    await waitFor(() => screen.getByText("Ayla"));
    expect(screen.queryByText("North wall")).toBeNull();
    expect(screen.queryByText("Hello all")).toBeNull();
    const submit = screen.getByRole<HTMLButtonElement>("button", { name: "backupBrowser.backUpCount" });
    expect(submit.disabled).toBe(true);

    await fireEvent.click(screen.getAllByRole("checkbox")[0]);
    await fireEvent.input(screen.getByRole("searchbox"), { target: { value: "rum" } });
    expect(screen.queryByText("Ayla")).toBeNull();
    await fireEvent.click(screen.getByRole("checkbox"));
    await fireEvent.input(screen.getByRole("textbox"), { target: { value: " Friday " } });
    await fireEvent.click(submit);

    expect(createWorldBackup).toHaveBeenCalledWith("w1", { scope: { kind: "documents", ids: ["a1", "n1"] }, name: "Friday" });
    await waitFor(() => expect(onmade).toHaveBeenCalled());
  });
});
