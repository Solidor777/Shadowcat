import { describe, it, expect, vi } from "vitest";
import { render, fireEvent } from "@testing-library/svelte";
import { buildTableDoc, TABLE_DOC_TYPE, type TableEngine, type WireSearchHit } from "@shadowcat/core";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import EntryEditor from "./EntryEditor.svelte";
import entryEditorSource from "./EntryEditor.svelte?raw";

function engine(): TableEngine {
  return { draw: { kind: "weighted" }, rows: [], description: "" };
}

describe("EntryEditor kind control", () => {
  it("renders the entry kind as a listbox button", () => {
    const { getByTestId } = render(EntryEditor, {
      props: { entry: { kind: "text", text: "" }, onChange: () => {}, onRemove: () => {}, disabled: false },
      context: setAppContextForTest({}),
    });
    expect(getByTestId("entry-kind").getAttribute("aria-haspopup")).toBe("listbox");
  });
});

describe("EntryEditor disabled", () => {
  it("disables every doc-hit button when disabled is true", async () => {
    const hitDoc = buildTableDoc("w1", "Rusty Key Table", engine(), { id: "hit1" });
    const searchDocuments = vi.fn((_q: string, _opts: unknown, onUpdate: (hits: WireSearchHit[]) => void) => {
      onUpdate([{ document: hitDoc, score: 1, snippet: "" }]);
      return Promise.resolve({ unsubscribe: () => {} });
    });
    const context = setAppContextForTest({ searchDocuments });
    const { getByTestId, getAllByRole } = render(EntryEditor, {
      props: {
        entry: { kind: "doc", target: { kind: "doc", doc_id: "", embedded_path: null }, label: "" },
        onChange: () => {},
        onRemove: () => {},
        disabled: true,
      },
      context,
    });
    await fireEvent.input(getByTestId("entry-pick-doc"), { target: { value: "rusty" } });
    const hitButtons = getAllByRole("button").filter((b) => b.textContent === "Rusty Key Table");
    expect(hitButtons.length).toBeGreaterThan(0);
    for (const b of hitButtons) {
      expect((b as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it("disables every table-hit button when disabled is true", async () => {
    const hitDoc = buildTableDoc("w1", "Loot Table", engine(), { id: "hit2" });
    const searchDocuments = vi.fn((_q: string, _opts: unknown, onUpdate: (hits: WireSearchHit[]) => void) => {
      onUpdate([{ document: hitDoc, score: 1, snippet: "" }]);
      return Promise.resolve({ unsubscribe: () => {} });
    });
    const context = setAppContextForTest({ searchDocuments });
    const { getByTestId, getAllByRole } = render(EntryEditor, {
      props: {
        entry: { kind: "draw", table_id: "", count: 1 },
        onChange: () => {},
        onRemove: () => {},
        disabled: true,
      },
      context,
    });
    await fireEvent.input(getByTestId("entry-pick-table"), { target: { value: "loot" } });
    const hitButtons = getAllByRole("button").filter((b) => b.textContent === "Loot Table");
    expect(hitButtons.length).toBeGreaterThan(0);
    for (const b of hitButtons) {
      expect((b as HTMLButtonElement).disabled).toBe(true);
    }
    expect(searchDocuments).toHaveBeenCalledWith(
      "loot",
      expect.objectContaining({ docTypes: [TABLE_DOC_TYPE] }),
      expect.any(Function),
    );
  });

  it("disables the kind select, entry-kind-specific controls, and the remove button", () => {
    const context = setAppContextForTest({});
    const { getByTestId } = render(EntryEditor, {
      props: {
        entry: { kind: "text", text: "" },
        onChange: () => {},
        onRemove: () => {},
        disabled: true,
      },
      context,
    });
    expect((getByTestId("entry-kind") as HTMLButtonElement).disabled).toBe(true);
    expect((getByTestId("entry-text") as HTMLTextAreaElement).disabled).toBe(true);
    expect((getByTestId("entry-remove") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("EntryEditor touch sizing", () => {
  it("the hit buttons yield their 32px floor to the coarse-pointer height", () => {
    // jsdom doesn't evaluate @media (pointer: coarse), so assert the rule in the component's source styles.
    expect(entryEditorSource).toMatch(/\.hits button\s*\{[^}]*min-height:\s*32px/);
    expect(entryEditorSource).toMatch(/@media \(pointer: coarse\)\s*\{\s*\.hits button\s*\{\s*min-height:\s*var\(--input-height-coarse\);\s*\}\s*\}/);
  });
});
