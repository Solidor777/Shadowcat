import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import WorldTransfer from "./WorldTransfer.svelte";

vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return { ...actual, exportWorld: vi.fn(), importWorld: vi.fn() };
});

/** The id of the open world in these tests. */
const WORLD = "00000000-0000-0000-0000-000000000042";

/** Renders the section for a server admin in world {@link WORLD}; `t` appends the message param so a test sees the server's text. */
function renderAdmin() {
  const t = (key: string, params?: Record<string, unknown>) =>
    params?.message === undefined ? key : `${key}: ${String(params.message)}`;
  return render(WorldTransfer, {
    context: setAppContextForTest({ serverRole: "admin", world: WORLD, t: t as never }),
  });
}

/** The visible (not live-region) text of the error line, or null. */
function errorText(): string | null {
  return document.querySelector(".error")?.textContent ?? null;
}

/** Chooses `file` in the section's file field.
 * @param file The file the user picks.
 * @returns The file field.
 */
function choose(file: File): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
  fireEvent.change(input, { target: { files: [file] } });
  return input;
}

describe("WorldTransfer", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const core = await import("@shadowcat/core");
    vi.mocked(core.exportWorld).mockResolvedValue(new Blob([new Uint8Array([1])]));
    vi.mocked(core.importWorld).mockResolvedValue({ world_id: WORLD, skipped_members: 0, skipped_fog: 0, left_out: [] });
  });
  afterEach(() => vi.restoreAllMocks());

  it("renders nothing and calls nothing for a non-admin, even a world GM", async () => {
    const { exportWorld, importWorld } = await import("@shadowcat/core");
    const { container } = render(WorldTransfer, {
      context: setAppContextForTest({ role: "gm", serverRole: "user" }),
    });
    expect(container.querySelector(".world-transfer")).toBeNull();
    expect(vi.mocked(exportWorld)).not.toHaveBeenCalled();
    expect(vi.mocked(importWorld)).not.toHaveBeenCalled();
  });

  it("warns that the file holds hidden notes and secrets", () => {
    renderAdmin();
    expect(screen.getByText("settings.worldTransfer.exportWarning")).toBeTruthy();
  });

  it("export saves world-<id>.tar through a temporary link and releases the object URL", async () => {
    const { exportWorld } = await import("@shadowcat/core");
    const created = vi.fn(() => "blob:mock-url");
    const revoked = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: created, revokeObjectURL: revoked }));
    const downloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(`${this.download}|${this.href}`);
    });
    // The revoke is delayed (Safari cancels a download revoked at once); capture that timer.
    const realSetTimeout = globalThis.setTimeout;
    const delayed: Array<() => void> = [];
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms === 60_000) {
        delayed.push(fn);
        return 0;
      }
      return realSetTimeout(fn, ms, ...rest);
    }) as never);

    renderAdmin();
    await fireEvent.click(screen.getByText("settings.worldTransfer.export"));
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(vi.mocked(exportWorld)).toHaveBeenCalledWith(WORLD);
    expect(downloads[0]).toBe(`world-${WORLD}.tar|blob:mock-url`);
    expect(document.querySelector("a[download]")).toBeNull();
    expect(revoked).not.toHaveBeenCalled();
    delayed.forEach((run) => run());
    expect(revoked).toHaveBeenCalledWith("blob:mock-url");
    vi.unstubAllGlobals();
  });

  it("a failed export shows the message and the page stays", async () => {
    const { exportWorld } = await import("@shadowcat/core");
    vi.mocked(exportWorld).mockRejectedValue(new Error("forbidden"));
    renderAdmin();
    await fireEvent.click(screen.getByText("settings.worldTransfer.export"));
    await waitFor(() => expect(errorText()).toBe("settings.worldTransfer.exportError: forbidden"));
    const button = screen.getByText("settings.worldTransfer.export") as HTMLButtonElement;
    expect(button.disabled).toBe(false);
  });

  it("import is disabled while one runs, then reports success without skipped counts", async () => {
    const { importWorld } = await import("@shadowcat/core");
    let finish!: (v: { world_id: string; skipped_members: number; skipped_fog: number; left_out: [] }) => void;
    vi.mocked(importWorld).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    renderAdmin();
    const input = choose(new File([new Uint8Array([1])], "world.tar"));
    await waitFor(() => expect(input.disabled).toBe(true));
    finish({ world_id: WORLD, skipped_members: 0, skipped_fog: 0, left_out: [] });
    await waitFor(() => expect(document.querySelector(".ok")?.textContent).toBe("settings.worldTransfer.imported"));
    expect(input.disabled).toBe(false);
    expect(screen.queryByText("settings.worldTransfer.skippedMembers")).toBeNull();
    expect(screen.queryByText("settings.worldTransfer.skippedFog")).toBeNull();
  });

  it("import shows the skipped member and fog counts when they are not zero", async () => {
    const { importWorld } = await import("@shadowcat/core");
    vi.mocked(importWorld).mockResolvedValue({ world_id: WORLD, skipped_members: 2, skipped_fog: 3, left_out: [] });
    renderAdmin();
    choose(new File([new Uint8Array([1])], "world.tar"));
    expect(await screen.findByText("settings.worldTransfer.skippedMembers")).toBeTruthy();
    expect(screen.getByText("settings.worldTransfer.skippedFog")).toBeTruthy();
  });

  it("import lists each left-out file with its name and reason", async () => {
    const { importWorld } = await import("@shadowcat/core");
    vi.mocked(importWorld).mockResolvedValue({
      world_id: WORLD,
      skipped_members: 0,
      skipped_fog: 0,
      left_out: [
        { name: "tavern.ogg", reason: "The length of this sound is missing." },
        { name: "map.png", reason: "This image file is damaged and cannot be read." },
      ],
    });
    renderAdmin();
    choose(new File([new Uint8Array([1])], "world.tar"));
    expect(await screen.findByText("settings.worldTransfer.leftOut")).toBeTruthy();
    expect(screen.getAllByText("settings.worldTransfer.leftOutItem")).toHaveLength(2);
  });

  it("import lists every left-out file even when two share a name and a reason", async () => {
    const { importWorld } = await import("@shadowcat/core");
    const twin = { name: "tavern.ogg", reason: "The length of this sound is missing." };
    vi.mocked(importWorld).mockResolvedValue({
      world_id: WORLD,
      skipped_members: 0,
      skipped_fog: 0,
      left_out: [twin, { ...twin }],
    });
    renderAdmin();
    choose(new File([new Uint8Array([1])], "world.tar"));
    expect(await screen.findByText("settings.worldTransfer.leftOut")).toBeTruthy();
    expect(screen.getAllByText("settings.worldTransfer.leftOutItem")).toHaveLength(2);
  });

  it("a refused import shows the server's text and a file can be chosen again", async () => {
    const { importWorld } = await import("@shadowcat/core");
    vi.mocked(importWorld).mockRejectedValueOnce(new Error("world already exists"));
    renderAdmin();
    const file = new File([new Uint8Array([1])], "world.tar");
    const input = choose(file);
    await waitFor(() => expect(errorText()).toBe("settings.worldTransfer.importError: world already exists"));
    expect(input.disabled).toBe(false);
    choose(file);
    await waitFor(() => expect(vi.mocked(importWorld)).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(document.querySelector(".ok")).not.toBeNull());
    expect(errorText()).toBeNull();
  });
});
