// @vitest-environment node
// Exercises plain state and pure functions: no component render and no DOM API use, so
// the package-default jsdom environment would be constructed per file and never touched.
import { describe, it, expect, vi, beforeEach } from "vitest";
import * as api from "@shadowcat/core";
import { ChunkedUploadError } from "@shadowcat/core";
import { UploadQueue, DONE_LINGER_MS } from "./uploadQueueModel.svelte";

beforeEach(() => vi.restoreAllMocks());

function file(name: string): File {
  return new File([new Uint8Array([1, 2, 3])], name);
}

/** Waits until `cond` holds (microtask-driven queues settle fast). */
async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(cond()).toBe(true);
}

/** A recording `notifyProgress` seam: every handle's updates and dismissals land in `log`. */
function progressSeam() {
  const log: string[] = [];
  const updates: Array<{ message?: string; value: number | null | undefined; max?: number }> = [];
  const ctx = {
    t: (key: string, params?: Record<string, string | number>) => `${key}:${params?.name ?? ""}`,
    notifyProgress: vi.fn((message: string, progress: { value: number | null; max: number }) => {
      log.push(`push ${message} ${progress.value}/${progress.max}`);
      return {
        id: "p",
        update: (patch: { message?: string; progress?: { value: number | null; max: number } }) => {
          updates.push({ message: patch.message, value: patch.progress?.value, max: patch.progress?.max });
        },
        dismiss: () => log.push("dismiss"),
      };
    }),
  };
  return { ctx, log, updates };
}

describe("UploadQueue done-entry linger", () => {
  it("drops a done entry after the linger delay, and keeps an error entry and a partial entry", async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(api, "startChunkedUpload")
        .mockResolvedValueOnce({ id: "a1" } as never)
        .mockRejectedValueOnce(new Error("network down"))
        .mockRejectedValueOnce(new ChunkedUploadError("placement failed after upload", 503, { id: "a3" } as never));
      const q = new UploadQueue("w1", vi.fn(), progressSeam().ctx);
      q.enqueue([file("ok.png"), file("bad.png"), file("part.png")], null);
      await vi.advanceTimersByTimeAsync(10);
      expect(q.entries.map((e) => e.status)).toEqual(["done", "error", "done"]);
      await vi.advanceTimersByTimeAsync(DONE_LINGER_MS + 10);
      expect(q.entries.map((e) => e.file.name)).toEqual(["bad.png", "part.png"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("UploadQueue", () => {
  it("shows one progress notification per file: pushed at 0, updated per chunk, dismissed on completion", async () => {
    vi.spyOn(api, "startChunkedUpload").mockImplementation(async (_w, f, opts) => {
      opts?.onProgress?.(1, 3);
      opts?.onProgress?.(3, 3);
      return { id: "a-" + f.name } as never;
    });
    const { ctx, log, updates } = progressSeam();
    const q = new UploadQueue("w1", vi.fn(), ctx);
    q.enqueue([file("one.png"), file("two.png")], null);
    await until(() => q.entries.every((e) => e.status === "done"));
    expect(log).toEqual([
      "push assetBrowser.uploadProgress:one.png 0/3",
      "dismiss",
      "push assetBrowser.uploadProgress:two.png 0/3",
      "dismiss",
    ]);
    expect(updates.filter((u) => u.max === 3).map((u) => u.value)).toEqual([1, 3, 1, 3]);
  });

  it("dismisses the progress notification when the upload fails or is aborted", async () => {
    vi.spyOn(api, "startChunkedUpload").mockRejectedValue(new Error("network down"));
    const { ctx, log } = progressSeam();
    const q = new UploadQueue("w1", vi.fn(), ctx);
    q.enqueue([file("x.png")], null);
    await until(() => q.entries[0].status === "error");
    expect(log).toEqual(["push assetBrowser.uploadProgress:x.png 0/3", "dismiss"]);
  });

  it("dismisses the progress notification when only the placement step failed", async () => {
    vi.spyOn(api, "startChunkedUpload").mockRejectedValue(
      new ChunkedUploadError("placement failed after upload", 503, { id: "a1" } as never),
    );
    const { ctx, log } = progressSeam();
    const q = new UploadQueue("w1", vi.fn(), ctx);
    q.enqueue([file("x.png")], null);
    await until(() => q.entries[0].status === "done");
    expect(log).toEqual(["push assetBrowser.uploadProgress:x.png 0/3", "dismiss"]);
  });

  it("threads the audio container selection into the upload options", async () => {
    const start = vi.spyOn(api, "startChunkedUpload").mockResolvedValue({ id: "a1" } as never);
    const q = new UploadQueue("w1", vi.fn(), progressSeam().ctx);
    q.enqueue([file("loop.wav")], null, "ogg");
    await until(() => q.entries[0].status === "done");
    expect(start).toHaveBeenCalledWith(
      "w1",
      expect.anything(),
      expect.objectContaining({ audioContainers: "ogg" }),
    );
  });

  it("runs sequentially and mirrors per-chunk progress", async () => {
    const seen: string[] = [];
    vi.spyOn(api, "startChunkedUpload").mockImplementation(async (_w, f, opts) => {
      seen.push(f.name);
      opts?.onProgress?.(1, 3);
      opts?.onProgress?.(3, 3);
      return { id: "a-" + f.name } as never;
    });
    const done = vi.fn();
    const q = new UploadQueue("w1", done, progressSeam().ctx);
    q.enqueue([file("one.png"), file("two.png")], "folder-1");
    await until(() => q.entries.every((e) => e.status === "done"));
    expect(seen).toEqual(["one.png", "two.png"]);
    expect(q.entries[0].sent).toBe(3);
    expect(q.entries[0].total).toBe(3);
    expect(done).toHaveBeenCalledTimes(2);
  });

  it("passes the target folder and marks a failure retryable", async () => {
    const start = vi
      .spyOn(api, "startChunkedUpload")
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce({ id: "a1" } as never);
    const q = new UploadQueue("w1", vi.fn(), progressSeam().ctx);
    q.enqueue([file("x.png")], "folder-9");
    await until(() => q.entries[0].status === "error");
    expect(q.entries[0].error).toContain("network down");
    expect(start).toHaveBeenCalledWith("w1", expect.anything(), expect.objectContaining({ folderId: "folder-9" }));

    q.retry(0);
    await until(() => q.entries[0].status === "done");
  });

  it("surfaces a partial-placement failure as done-with-warning, never re-uploading", async () => {
    vi.spyOn(api, "startChunkedUpload").mockRejectedValue(
      new ChunkedUploadError("placement failed after upload", 503, { id: "a1" } as never),
    );
    const done = vi.fn();
    const q = new UploadQueue("w1", done, progressSeam().ctx);
    q.enqueue([file("x.png")], null);
    await until(() => q.entries[0].status === "done");
    expect(q.entries[0].partial).toBeTruthy();
    expect(q.entries[0].error).toContain("placement failed");
    // The asset exists server-side; the listing refresh must fire.
    expect(done).toHaveBeenCalled();
  });

  it("cancelling a queued entry removes it; cancelling an active one aborts", async () => {
    let abortSignal: AbortSignal | undefined;
    vi.spyOn(api, "startChunkedUpload").mockImplementation(
      (_w, _f, opts) =>
        new Promise((_res, rej) => {
          abortSignal = opts?.signal;
          opts?.signal?.addEventListener("abort", () => rej(new Error("aborted")));
        }),
    );
    const q = new UploadQueue("w1", vi.fn(), progressSeam().ctx);
    q.enqueue([file("active.png"), file("waiting.png")], null);
    await until(() => q.entries[0].status === "uploading");
    // Remove the queued one outright.
    q.cancel(1);
    expect(q.entries).toHaveLength(1);
    // Abort the active one.
    q.cancel(0);
    await until(() => q.entries[0].status === "error");
    expect(abortSignal?.aborted).toBe(true);
  });
});
