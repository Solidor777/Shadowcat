import { describe, it, expect } from "vitest";
import { render, fireEvent, waitFor } from "@testing-library/svelte";
import MergeConflictModal from "./MergeConflictModal.svelte";
import { setAppContextForTest } from "./__fixtures__/appContextTest";
import type { WireMergeConflict } from "@shadowcat/core";

const conflicts: WireMergeConflict[] = [
  { path: "/system/hp", base: 1, parent: 5, child: 9, parentKind: "set" },
  { path: "/system/name", base: "x", parent: "y", child: "z", parentKind: "set" },
];

describe("MergeConflictModal", () => {
  it("renders one row per conflict with base/template/mine values", () => {
    const context = setAppContextForTest();
    const { getByText } = render(MergeConflictModal, {
      props: { groups: [{ key: "C", label: null, conflicts }], onApply: () => {}, onCancel: () => {} },
      context,
    });
    expect(getByText("/system/hp")).toBeTruthy();
    expect(getByText("5")).toBeTruthy(); // template value
    expect(getByText("9")).toBeTruthy(); // mine value
  });

  it("Apply reports only the fields switched to 'take template'", async () => {
    const applied: Map<string, Set<string>>[] = [];
    const context = setAppContextForTest();
    const { getByText, getAllByRole } = render(MergeConflictModal, {
      props: {
        groups: [{ key: "C", label: null, conflicts }],
        onApply: (m: Map<string, Set<string>>) => { applied.push(m); },
        onCancel: () => {},
      },
      context,
    });
    // radios come in pairs (keep mine / take template) per row; switch row 0 to template.
    const radios = getAllByRole("radio") as HTMLInputElement[];
    const takeTemplateRow0 = radios.find((r) => r.value === "theirs" && r.name === "C /system/hp")!;
    await fireEvent.click(takeTemplateRow0);
    await fireEvent.click(getByText("templates.conflict.apply"));
    expect(applied).toHaveLength(1);
    expect([...applied[0].get("C")!]).toEqual(["/system/hp"]);
  });

  it("Cancel reports nothing applied", async () => {
    let cancelled = false;
    const context = setAppContextForTest();
    const { getByText } = render(MergeConflictModal, {
      props: { groups: [{ key: "C", label: null, conflicts }], onApply: () => {}, onCancel: () => { cancelled = true; } },
      context,
    });
    await fireEvent.click(getByText("templates.conflict.cancel"));
    expect(cancelled).toBe(true);
  });

  it("moves focus into the dialog on mount and closes on Escape from the document", async () => {
    let cancelled = false;
    const context = setAppContextForTest();
    const { getByRole } = render(MergeConflictModal, {
      props: { groups: [{ key: "C", label: null, conflicts }], onApply: () => {}, onCancel: () => { cancelled = true; } },
      context,
    });
    const dialog = getByRole("dialog");
    expect(dialog.contains(document.activeElement)).toBe(true);

    await fireEvent.keyDown(document, { key: "Escape" });
    expect(cancelled).toBe(true);
  });

  it("disables Apply/Cancel while an async onApply is in flight, and re-enables on settle", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const context = setAppContextForTest();
    const { getByText } = render(MergeConflictModal, {
      props: {
        groups: [{ key: "C", label: null, conflicts }],
        onApply: () => pending,
        onCancel: () => {},
      },
      context,
    });
    const applyBtn = getByText("templates.conflict.apply") as HTMLButtonElement;
    const cancelBtn = getByText("templates.conflict.cancel") as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(false);

    await fireEvent.click(applyBtn);
    expect(applyBtn.disabled).toBe(true);
    expect(cancelBtn.disabled).toBe(true);

    release();
    await waitFor(() => expect(applyBtn.disabled).toBe(false));
    expect(cancelBtn.disabled).toBe(false);
  });

  it("re-enables Apply/Cancel when the async onApply rejects", async () => {
    let reject!: (err: Error) => void;
    const pending = new Promise<void>((_resolve, r) => {
      reject = r;
    });
    const context = setAppContextForTest();
    const { getByText } = render(MergeConflictModal, {
      props: {
        groups: [{ key: "C", label: null, conflicts }],
        onApply: () => pending,
        onCancel: () => {},
      },
      context,
    });
    const applyBtn = getByText("templates.conflict.apply") as HTMLButtonElement;
    await fireEvent.click(applyBtn);
    expect(applyBtn.disabled).toBe(true);

    reject(new Error("dispatch failed"));
    await waitFor(() => expect(applyBtn.disabled).toBe(false));
  });

  it("apply is the primary button and cancel is quiet", () => {
    const context = setAppContextForTest();
    const { getByText } = render(MergeConflictModal, {
      props: { groups: [{ key: "C", label: null, conflicts }], onApply: () => {}, onCancel: () => {} },
      context,
    });
    expect(getByText("templates.conflict.apply").classList.contains("btn-primary")).toBe(true);
    expect(getByText("templates.conflict.cancel").className).not.toMatch(/btn-/);
  });

  it("the merge dialog enters with the shared fade", () => {
    const context = setAppContextForTest();
    const { getByRole } = render(MergeConflictModal, {
      props: { groups: [{ key: "C", label: null, conflicts }], onApply: () => {}, onCancel: () => {} },
      context,
    });
    expect(getByRole("dialog").classList.contains("sc-enter")).toBe(true);
  });

  it("groups rows under a per-instance label when provided (push)", () => {
    const context = setAppContextForTest();
    const { getByText } = render(MergeConflictModal, {
      props: {
        groups: [
          { key: "i1", label: "Goblin A", conflicts: [conflicts[0]] },
          { key: "i2", label: "Goblin B", conflicts: [conflicts[1]] },
        ],
        onApply: () => {}, onCancel: () => {},
      },
      context,
    });
    expect(getByText("Goblin A")).toBeTruthy();
    expect(getByText("Goblin B")).toBeTruthy();
  });
});
