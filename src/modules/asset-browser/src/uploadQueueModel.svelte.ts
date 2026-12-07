// Headless, sequential upload queue over `startChunkedUpload`. Stable-ref
// (constructed once per browser instance, mutated in place); the rendering
// half is `UploadQueue.svelte`.

import { startChunkedUpload, ChunkedUploadError } from "@shadowcat/core";
import type { Asset } from "@shadowcat/types";
import type { AppContext } from "@shadowcat/ui-kit";

/** How long a successfully uploaded entry stays listed before it is dropped, in milliseconds. */
export const DONE_LINGER_MS = 4000;

/** One queued file's lifecycle state. */
export type UploadStatus = "queued" | "uploading" | "done" | "error";

/** One file in the queue. */
export interface UploadEntry {
  /** Stable per-entry id, unique within its queue; cancel and retry address entries by it so a
   * removed entry above never shifts the target. */
  id: string;
  /** The file being uploaded. */
  file: File;
  /** Destination folder (`null` = world root). */
  folderId: string | null;
  /** Which Opus derivative container(s) this file emits when it is audio; absent = the
   * server's default (`"both"`). */
  audioContainers?: "ogg" | "webm" | "both";
  /** Bytes the server has accepted so far. */
  sent: number;
  /** The file's size. */
  total: number;
  /** Lifecycle state. */
  status: UploadStatus;
  /** Failure text (an `error` entry) or the done-with-warning note. */
  error?: string;
  /** The asset created when only the placement step failed — it exists
   * server-side; repair or delete it, never re-upload. */
  partial?: Asset;
  /** Aborts the in-flight upload (an `uploading` entry only). */
  controller?: AbortController;
}

/** The slice of the app context an `UploadQueue` reads. */
export type UploadQueueContext = Pick<AppContext, "t" | "notifyProgress">;

/** Sequential upload queue: one in-flight upload, per-entry progress/retry/
 * abort, listing refresh after every server-side creation. */
export class UploadQueue {
  /** The queue, oldest first; error and partial entries persist for the UI; a done entry is dropped after `DONE_LINGER_MS`. */
  entries = $state<UploadEntry[]>([]);

  /** The owning world id. */
  readonly world: string;
  /** Called whenever an asset was created server-side (success OR partial). */
  readonly onCreated: () => void;
  /** Source of the next entry id; ids come from a counter, so no browser id API is needed. */
  #nextId = 0;
  /** Whether the sequential runner loop is active. */
  #running = false;
  /** The shell seams the queue reports through: translation and progress notifications. */
  readonly #ctx: UploadQueueContext;

  /** Builds the queue for one world.
   * @param world - The owning world id.
   * @param onCreated - Listing-refresh callback.
   * @param ctx - The app context's `t` and `notifyProgress`; each uploading file shows one
   * progress notification, dismissed when the upload settles.
   * @example
   * ```ts
   * import { UploadQueue } from "@shadowcat/module-asset-browser";
   * import type { AppContext } from "@shadowcat/ui-kit";
   *
   * declare const ctx: AppContext;
   * const q = new UploadQueue("w1", () => {}, ctx);
   * q.entries.length; // 0
   * ```
   */
  constructor(world: string, onCreated: () => void, ctx: UploadQueueContext) {
    this.world = world;
    this.onCreated = onCreated;
    this.#ctx = ctx;
  }

  /** Appends files and starts the runner if idle.
   * @param files - The files to upload, in order.
   * @param folderId - Their destination folder (`null` = root).
   * @param audioContainers - Which Opus derivative container(s) an audio file emits;
   * absent = the server's default (`"both"`). Ignored for non-audio files.
   * @example
   * ```ts
   * import { UploadQueue } from "@shadowcat/module-asset-browser";
   * import type { AppContext } from "@shadowcat/ui-kit";
   *
   * declare const ctx: AppContext;
   * const q = new UploadQueue("w1", () => {}, ctx);
   * q.enqueue([new File([new Uint8Array([1])], "x.png")], null);
   * ```
   */
  enqueue(files: File[], folderId: string | null, audioContainers?: "ogg" | "webm" | "both"): void {
    for (const file of files) {
      this.entries.push({
        id: `upload-${this.#nextId++}`,
        file,
        folderId,
        audioContainers,
        sent: 0,
        total: file.size,
        status: "queued",
      });
    }
    void this.#run();
  }

  /** Re-queues a failed entry (no-op for any other state, and for a partial —
   * that asset exists server-side and must not be uploaded again).
   * @param id - The entry's `UploadEntry.id`; an id no longer listed is a no-op.
   * @example
   * ```ts
   * import { UploadQueue } from "@shadowcat/module-asset-browser";
   * import type { AppContext } from "@shadowcat/ui-kit";
   *
   * declare const ctx: AppContext;
   * const q = new UploadQueue("w1", () => {}, ctx);
   * q.retry("upload-0"); // no-op on an empty queue
   * ```
   */
  retry(id: string): void {
    const e = this.entries.find((x) => x.id === id);
    if (!e || e.status !== "error" || e.partial) return;
    e.status = "queued";
    e.error = undefined;
    e.sent = 0;
    void this.#run();
  }

  /** Removes a queued entry, or aborts an uploading one (which then settles
   * as an `error` entry).
   * @param id - The entry's `UploadEntry.id`; an id no longer listed is a no-op.
   * @example
   * ```ts
   * import { UploadQueue } from "@shadowcat/module-asset-browser";
   * import type { AppContext } from "@shadowcat/ui-kit";
   *
   * declare const ctx: AppContext;
   * const q = new UploadQueue("w1", () => {}, ctx);
   * q.cancel("upload-0"); // no-op on an empty queue
   * ```
   */
  cancel(id: string): void {
    const e = this.entries.find((x) => x.id === id);
    if (!e) return;
    if (e.status === "queued") {
      this.entries = this.entries.filter((x) => x !== e);
      return;
    }
    if (e.status === "uploading") e.controller?.abort();
  }

  /** The sequential runner: one queued entry at a time, in order.
   * @example
   * ```
   * // private method; kicked by enqueue/retry above
   * declare const q: UploadQueue;
   * void q.enqueue([], null);
   * ```
   */
  async #run(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      for (;;) {
        const entry = this.entries.find((e) => e.status === "queued");
        if (!entry) break;
        entry.status = "uploading";
        const controller = new AbortController();
        entry.controller = controller;
        // The toast keeps the upload visible while the asset browser panel is closed; the
        // panel's own progress UI is unchanged.
        const toast = this.#ctx.notifyProgress(
          this.#ctx.t("assetBrowser.uploadProgress", { name: entry.file.name }),
          { value: 0, max: entry.total },
        );
        try {
          await startChunkedUpload(this.world, entry.file, {
            folderId: entry.folderId,
            audioContainers: entry.audioContainers,
            onProgress: (sent, total) => {
              entry.sent = sent;
              entry.total = total;
              toast.update({ progress: { value: sent, max: total } });
            },
            signal: controller.signal,
          });
          entry.status = "done";
          entry.sent = entry.total;
          this.onCreated();
          setTimeout(() => {
            this.entries = this.entries.filter((e) => e !== entry);
          }, DONE_LINGER_MS);
        } catch (err) {
          if (err instanceof ChunkedUploadError && err.partial) {
            // The asset WAS created; only placement failed. Surface it as
            // done-with-warning — re-uploading would duplicate it.
            entry.status = "done";
            entry.partial = err.partial;
            entry.error = err.message;
            this.onCreated();
          } else {
            entry.status = "error";
            entry.error = String(err instanceof Error ? err.message : err);
          }
        } finally {
          entry.controller = undefined;
          toast.dismiss();
        }
      }
    } finally {
      this.#running = false;
    }
  }
}
