import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/svelte";
import { setAppContextForTest, pickOption, readOptions } from "@shadowcat/ui-kit/test";
import { createWorldBackup } from "@shadowcat/core";
import { BackupNav } from "@shadowcat/ui-kit";
import WorldBackupSection from "./WorldBackupSection.svelte";

vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return {
    ...actual,
    listBackupTypes: vi.fn(async () => [
      { doc_type: "example.widget", count: 3, standalone: true },
      { doc_type: "actor", count: 24, standalone: true },
    ]),
    createWorldBackup: vi.fn(async () => ({ row: { kind: "type", name: "Actors" }, unchanged: false })),
  };
});

/** Renders a message's parameters, and knows the plural name of one module's type only. */
function t(key: string, params?: Record<string, unknown>): string {
  if (key === "docTypes.example.widget") return "widgets";
  return params && "count" in params ? `${params.type} (${params.count})` : key;
}

describe("WorldBackupSection", () => {
  it("Restore beside a chosen type asks the browser for that type", async () => {
    const backupNav = new BackupNav();
    render(WorldBackupSection, { context: setAppContextForTest({ t, backupNav }) });
    const choice = screen.getByRole("button", { name: /^settings\.backups\.what/ });
    await waitFor(async () => expect((await readOptions(choice)).labels).toHaveLength(3));
    await pickOption(choice, { value: "actor" });
    await fireEvent.click(screen.getByRole("button", { name: "settings.backups.restore" }));
    expect(backupNav.pending()).toEqual({ docType: "actor" });
  });

  it("lists the types the server gave and backs up the chosen one", async () => {
    render(WorldBackupSection, { context: setAppContextForTest({ t }) });
    const choice = screen.getByRole("button", { name: /^settings\.backups\.what/ });
    await waitFor(async () =>
      expect((await readOptions(choice)).labels).toEqual(["settings.backups.all", "Widgets (3)", "Actor (24)"]),
    );

    await pickOption(choice, { value: "actor" });
    await fireEvent.click(screen.getByRole("button", { name: "settings.backups.backUp" }));
    expect(createWorldBackup).toHaveBeenCalledWith("w1", { scope: { kind: "type", doc_type: "actor" }, name: undefined });
  });
});
