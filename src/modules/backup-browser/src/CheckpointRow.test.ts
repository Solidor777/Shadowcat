import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/svelte";
import { listBackupDocuments, restoreWorldBackup } from "@shadowcat/core";
import type { CheckpointEntry } from "@shadowcat/types";
import { DialogHost } from "@shadowcat/ui-kit";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import CheckpointRow from "./CheckpointRow.svelte";

vi.mock("@shadowcat/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@shadowcat/core")>()),
  listBackupDocuments: vi.fn(),
  restoreWorldBackup: vi.fn(),
}));

/** A synthetic entry of the checkpoint. */
const entry = (document: string, doc_type: string, parent_id: string | null): CheckpointEntry => ({
  backup: `${document}.00`,
  document,
  doc_type,
  name: document,
  parent_id,
  named: false,
});

const row = {
  kind: "checkpoint" as const,
  id: "c1",
  name: "Friday",
  tags: [],
  scope: { kind: "world" as const },
  made_at: 0,
  made_by: "u",
  automatic: null,
  types: { scene: 1, wall: 1, actor: 1 },
  bytes: 10,
  server: null,
};

/** Renders the row, opens it and waits for its documents. */
async function open() {
  render(DialogHost);
  render(CheckpointRow, { props: { row, onopen: () => {}, onchanged: () => {} }, context: setAppContextForTest({}) });
  expect(listBackupDocuments).not.toHaveBeenCalled();
  await fireEvent.click(screen.getByRole("button", { name: /Friday.*backupBrowser.scopeWorld/ }));
  await waitFor(() => screen.getAllByRole("checkbox"));
}

/** The checkbox of the nth document, in tree order. */
const box = (nth: number) => screen.getAllByRole<HTMLInputElement>("checkbox")[nth];

/** Chooses "Restore" from the checkpoint's own menu. */
async function restoreFromMenu() {
  await fireEvent.click(screen.getAllByRole("button", { name: "backupBrowser.actions" })[0]);
  await fireEvent.click(screen.getByTestId("context-menu-item-restore"));
  await waitFor(() => screen.getByTestId("confirm-dialog-confirm"));
}

describe("CheckpointRow", () => {
  beforeEach(() => {
    vi.mocked(listBackupDocuments).mockReset().mockResolvedValue({
      entries: [entry("hall", "scene", null), entry("north", "wall", "hall"), entry("ayla", "actor", null)],
      next_offset: null,
      settings: null,
    });
    vi.mocked(restoreWorldBackup)
      .mockReset()
      .mockResolvedValue({ changed: 1, created: 0, removed: 0, moved_to_top: [], left_out: [], safety: null, seq: 1 });
  });

  it("reads the documents when opened, checks what is under a scene and restores just the checked", async () => {
    await open();
    await fireEvent.click(box(0));
    expect([box(0).checked, box(1).checked, box(2).checked]).toEqual([true, true, false]);
    await restoreFromMenu();
    await fireEvent.click(screen.getByTestId("confirm-dialog-confirm"));
    await waitFor(() =>
      expect(restoreWorldBackup).toHaveBeenCalledWith("w1", "c1", { documents: ["hall", "north"], children: false }),
    );
  });

  it("gives a settings document no menu of its own", async () => {
    render(CheckpointRow, {
      props: { row: { ...row, scope: { kind: "settings" as const } }, onopen: () => {}, onchanged: () => {} },
      context: setAppContextForTest({}),
    });
    await fireEvent.click(screen.getByRole("button", { name: /Friday.*backupBrowser.scopeSettings/ }));
    await waitFor(() => screen.getByRole("button", { name: /hall/ }));
    expect(screen.getAllByRole("button", { name: "backupBrowser.actions" })).toHaveLength(1);
  });

  it("sends nothing when the question is cancelled", async () => {
    await open();
    await restoreFromMenu();
    await fireEvent.click(screen.getByTestId("confirm-dialog-cancel"));
    await waitFor(() => expect(screen.queryByTestId("confirm-dialog-cancel")).toBeNull());
    expect(restoreWorldBackup).not.toHaveBeenCalled();
  });
});
