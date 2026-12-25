import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { confirmDialog } from "@shadowcat/ui-kit";
import { restoreServerBackup } from "@shadowcat/core";
import ServerBackupSection from "./ServerBackupSection.svelte";

vi.mock("@shadowcat/ui-kit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/ui-kit")>();
  return { ...actual, confirmDialog: vi.fn() };
});

vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return {
    ...actual,
    listServerBackups: vi.fn(async () => [{ id: "b1", name: "Friday", made_at: 1000, bytes: 2048, worlds: [] }]),
    restoreServerBackup: vi.fn(async () => [
      { world: "w1", name: "Alpha", refused: null },
      { world: "w2", name: "Beta", refused: "disk full" },
    ]),
  };
});

/** Renders a refused world's parameters. */
function t(key: string, params?: Record<string, unknown>): string {
  return key === "settings.backups.refused" ? `${params?.name}: ${params?.reason}` : key;
}

/** Renders the section and presses "Restore" on its one backup. */
async function pressRestore(): Promise<void> {
  render(ServerBackupSection, { context: setAppContextForTest({ serverRole: "admin", t }) });
  await fireEvent.click(await screen.findByRole("button", { name: "settings.backups.restoreRow" }));
}

describe("ServerBackupSection", () => {
  beforeEach(() => vi.clearAllMocks());

  it("asks before it restores, then names a refused world with its reason", async () => {
    vi.mocked(confirmDialog).mockResolvedValue(true);
    await pressRestore();
    expect(await screen.findByText("Beta: disk full")).toBeTruthy();
    expect(confirmDialog).toHaveBeenCalledOnce();
    expect(restoreServerBackup).toHaveBeenCalledWith("b1");
  });

  it("sends nothing when the admin cancels", async () => {
    vi.mocked(confirmDialog).mockResolvedValue(false);
    await pressRestore();
    expect(confirmDialog).toHaveBeenCalledOnce();
    expect(restoreServerBackup).not.toHaveBeenCalled();
  });
});
