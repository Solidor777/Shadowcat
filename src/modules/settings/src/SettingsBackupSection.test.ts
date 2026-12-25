import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { BackupNav } from "@shadowcat/ui-kit";
import { createWorldBackup } from "@shadowcat/core";
import SettingsBackupSection from "./SettingsBackupSection.svelte";

vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return { ...actual, createWorldBackup: vi.fn(async () => ({ row: { kind: "settings", name: "Settings" }, unchanged: false })) };
});

describe("SettingsBackupSection", () => {
  it("backs up the settings", async () => {
    render(SettingsBackupSection, { context: setAppContextForTest() });
    await fireEvent.click(screen.getByRole("button", { name: "settings.backups.backUp" }));
    expect(createWorldBackup).toHaveBeenCalledWith("w1", { scope: { kind: "settings" }, name: undefined });
  });

  it("opens the backup browser filtered to settings", async () => {
    const backupNav = new BackupNav();
    render(SettingsBackupSection, { context: setAppContextForTest({ backupNav }) });
    await fireEvent.click(screen.getByRole("button", { name: "settings.backups.restore" }));
    expect(backupNav.pending()).toEqual({ scope: "settings" });
  });
});
