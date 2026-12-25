import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/svelte";
import { listBackupDocuments, listWorldBackups } from "@shadowcat/core";
import { BackupNav } from "@shadowcat/ui-kit";
import { pickOption, setAppContextForTest } from "@shadowcat/ui-kit/test";
import BackupBrowserPanel from "./BackupBrowserPanel.svelte";

vi.mock("@shadowcat/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@shadowcat/core")>()),
  listWorldBackups: vi.fn().mockResolvedValue({ rows: [], next_offset: null }),
  listBackupDocuments: vi.fn(),
  listBackupTypes: vi.fn().mockResolvedValue([{ doc_type: "actor", count: 1, standalone: 1 }]),
}));

/** The query of the latest list request. */
const lastQuery = () => vi.mocked(listWorldBackups).mock.lastCall?.[1];

describe("BackupBrowserPanel", () => {
  it("sends the search, type and scope filters to the server", async () => {
    render(BackupBrowserPanel, { context: setAppContextForTest({}) });
    await fireEvent.input(screen.getByRole("searchbox"), { target: { value: "cry" } });
    await waitFor(() => expect(lastQuery()?.q).toBe("cry"));
    await fireEvent.click(screen.getByRole("button", { name: "backupBrowser.filters" }));
    await waitFor(() => screen.getByTestId("backup-filter-type"));
    await pickOption(screen.getByTestId("backup-filter-type"), { value: "actor" });
    await pickOption(screen.getByTestId("backup-filter-scope"), { value: "documents" });
    await waitFor(() => expect(lastQuery()).toMatchObject({ q: "cry", doc_type: "actor", scope: "documents" }));
  });

  it("uses a waiting document request once and shows a chip that removes it", async () => {
    const backupNav = new BackupNav();
    backupNav.open({ document: "d1", name: "Ayla" });
    render(BackupBrowserPanel, { context: setAppContextForTest({ backupNav }) });
    await waitFor(() => expect(lastQuery()?.document).toBe("d1"));
    expect(backupNav.pending()).toBeNull();
    await fireEvent.click(screen.getByText("Ayla ×"));
    await waitFor(() => expect(lastQuery()?.document).toBeUndefined());
    expect(screen.queryByText("Ayla ×")).toBeNull();
  });

  it("sets the scope filter from a waiting settings request", async () => {
    const backupNav = new BackupNav();
    render(BackupBrowserPanel, { context: setAppContextForTest({ backupNav }) });
    backupNav.open({ scope: "settings" });
    await waitFor(() => expect(lastQuery()?.scope).toBe("settings"));
  });

  it("narrows to a type from a waiting settings request", async () => {
    const backupNav = new BackupNav();
    render(BackupBrowserPanel, { context: setAppContextForTest({ backupNav }) });
    backupNav.open({ docType: "actor" });
    await waitFor(() => expect(lastQuery()).toMatchObject({ doc_type: "actor" }));
    expect(lastQuery()?.scope).toBeUndefined();
  });

  it("opens the checkpoint that holds a version, with the document and what was in it ticked", async () => {
    const version = {
      kind: "backup" as const,
      id: "hall.00",
      doc_type: "scene",
      document_name: "Hall",
      name: "Hall",
      tags: [],
      made_at: 0,
      made_by: null,
      automatic: null,
      bytes: 0,
      alone: false,
      checkpoints: [{ id: "c1", name: "Friday" }],
    };
    const checkpoint = {
      kind: "checkpoint" as const,
      id: "c1",
      name: "Friday",
      tags: [],
      scope: { kind: "world" as const },
      made_at: 0,
      made_by: null,
      automatic: null,
      types: { scene: 1, wall: 1, actor: 1 },
      bytes: 1,
      server: null,
    };
    vi.mocked(listWorldBackups).mockImplementation(async (_world, query) => ({
      rows: query?.document ? [version] : [checkpoint],
      next_offset: null,
    }));
    const entry = (document: string, parent_id: string | null) => ({
      backup: `${document}.00`,
      document,
      doc_type: "scene",
      name: document,
      parent_id,
      named: false,
    });
    vi.mocked(listBackupDocuments).mockResolvedValue({
      entries: [entry("hall", null), entry("north", "hall"), entry("crypt", null)],
      next_offset: null,
      settings: null,
    });
    const backupNav = new BackupNav();
    backupNav.open({ document: "hall", name: "Hall" });
    render(BackupBrowserPanel, { context: setAppContextForTest({ backupNav }) });
    await fireEvent.click(await screen.findByRole("button", { name: "Friday" }));
    await waitFor(() => expect(screen.getAllByRole<HTMLInputElement>("checkbox").map((box) => box.checked)).toEqual([true, true, false]));
  });

  it("offers no Tags or Delete for a version that lies only in a checkpoint", async () => {
    vi.mocked(listWorldBackups).mockResolvedValue({
      rows: [
        {
          kind: "backup",
          id: "d1.00",
          doc_type: "actor",
          document_name: "Ayla",
          name: "Ayla",
          tags: [],
          made_at: 0,
          made_by: null,
          automatic: null,
          bytes: 0,
          alone: false,
          checkpoints: [{ id: "c1", name: "Friday" }],
        },
      ],
      next_offset: null,
    });
    render(BackupBrowserPanel, { context: setAppContextForTest({}) });
    await fireEvent.click(await screen.findByRole("button", { name: "backupBrowser.actions" }));
    expect(screen.getByTestId("context-menu-item-rename")).toBeTruthy();
    expect(screen.queryByTestId("context-menu-item-tags")).toBeNull();
    expect(screen.queryByTestId("context-menu-item-delete")).toBeNull();
    // Nor a size, since it has no file of its own.
    expect(screen.queryByText(/ 0 B/)).toBeNull();
  });

  it("shows why a file is damaged and offers only Delete", async () => {
    vi.mocked(listWorldBackups).mockResolvedValue({
      rows: [{ kind: "damaged", id: "c9", file: "c9.json", reason: "cut short" }],
      next_offset: null,
    });
    render(BackupBrowserPanel, { context: setAppContextForTest({}) });
    await waitFor(() => screen.getByText("cut short"));
    await fireEvent.click(screen.getByRole("button", { name: "backupBrowser.actions" }));
    expect(screen.getByTestId("context-menu-item-delete")).toBeTruthy();
    expect(screen.queryByTestId("context-menu-item-restore")).toBeNull();
  });
});
