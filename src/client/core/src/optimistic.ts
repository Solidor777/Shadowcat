// Optimistic-apply + rollback over the authoritative stream.
//
// The visible state is `view = base + ordered pending intents`:
//   base    — everything applied from confirmed authoritative commands.
//   pending — intents applied locally but not yet confirmed/rejected.
//   view    — base with all pending ops applied, in order (what callers read).
//
// applyIntent predicts locally (push pending, rebuild view). An event the server
// sends back with the id of a pending intent (it carries the id only to the
// author of the command) confirms exactly that intent — its effect is now in
// base, so it leaves pending. An event with no id (another user's, or one no
// intent of ours caused, such as a chat send or a token move) leaves every
// pending intent alone. A reject simply drops the pending entry. Rollback is
// therefore "recompute view from base + remaining pending"; no inverse ops are
// needed on the client (a reversible operation representation backs server-side
// rollback / undo, not this local prediction). The server stays authoritative:
// optimism is a prediction, replaced by `base` on confirm or discarded on reject.
import { applyOperation, type Listener, type ReadableDocuments } from "./store";
import type { WireCommand, WireDocument, WireOperation } from "./wire";
import { silentLogger, type Logger } from "./logger";

/** One unconfirmed local prediction, queued awaiting the event that carries its id, or a reject. */
interface Pending {
  /** The id the matching Intent frame was sent under. */
  intentId: string;
  /** The predicted operations, applied in order to build the view. */
  ops: WireOperation[];
}

/** The optimistic (predicted) document view: `base` (confirmed authoritative commands)
 * plus every `pending` intent applied in FIFO order. This is the `ReadableDocuments`
 * the canvas/render engine reads from (`AppContext.documents`) — the UI renders the
 * OPTIMISTIC view, not the raw authoritative `DocumentStore`, so a locally-predicted
 * create/move/edit is visible immediately, before server confirmation. `appliedSeq` is
 * kept identical to the authoritative watermark (set only from confirmed `WireCommand.seq`,
 * never from a pending prediction), so a consumer deriving a frame from `appliedSeq` sees
 * the same watermark regardless of which `ReadableDocuments` it reads.
 * @example
 * ```ts
 * import { OptimisticClient } from "@shadowcat/core";
 *
 * const client = new OptimisticClient();
 * client.query("actor"); // []
 * ```
 */
export class OptimisticClient implements ReadableDocuments {
  /** Documents built from confirmed authoritative commands only. */
  private base = new Map<string, WireDocument>();
  /** `base` with every remaining `pending` intent applied, in order — what callers read. */
  private view = new Map<string, WireDocument>();
  /** Unconfirmed local predictions, oldest first. */
  private pending: Pending[] = [];
  /** Registered view-change subscribers. */
  private listeners = new Set<Listener>();
  /** The highest confirmed-seq applied to `base`; never advanced by a pending prediction. */
  appliedSeq = 0;

  /** Creates an empty client.
   * @param logger Diagnostic sink for a dropped optimistic intent; defaults to `silentLogger`.
   * @example
   * ```ts
   * import { OptimisticClient } from "@shadowcat/core";
   *
   * const client = new OptimisticClient();
   * ```
   */
  constructor(private readonly logger: Logger = silentLogger) {}

  /** Apply an authoritative command (wire `WsClient.onCommand` to this).
   * @param cmd An authoritative, server-sequenced command.
   * @param intentId The id of the pending intent that caused `cmd`, as the server sent it with the
   * event; `null` when no intent of ours did. Removes only the pending entry with this id.
   * @example
   * ```ts
   * import { OptimisticClient } from "@shadowcat/core";
   * import type { WireCommand } from "@shadowcat/core";
   *
   * const client = new OptimisticClient();
   * declare const cmd: WireCommand;
   * client.applyCommand(cmd, null);
   * ```
   */
  applyCommand(cmd: WireCommand, intentId: string | null): void {
    for (const op of cmd.ops) applyOperation(this.base, op);
    this.appliedSeq = cmd.seq;
    // The event names the intent that caused it, so confirm exactly that one: its effect is now
    // in base, so drop the prediction. An id that is no longer pending (already rejected, or
    // undone after a reconnect) matches nothing.
    if (intentId !== null) {
      const i = this.pending.findIndex((p) => p.intentId === intentId);
      if (i >= 0) this.pending.splice(i, 1);
    }
    this.rebuildView();
  }

  /** Bulk-loads a current-state snapshot into `base`, bypassing the operation-log abstraction
   * (this is a LOAD, not a sequence of operations that occurred) — replaces `base` wholesale
   * rather than merging, then rebuilds `view` on top of it so any already-pending prediction
   * still applies over the seeded state. Fires listeners once at the end, not once per document.
   * Does not touch `appliedSeq`: the snapshot's own seq feeds `WsClient.seedWatermark` instead,
   * a separate watermark from the document contents.
   * @param documents Every document to seed, already per-recipient filtered by the server.
   * @example
   * ```ts
   * import { OptimisticClient } from "@shadowcat/core";
   * import type { WireDocument } from "@shadowcat/core";
   *
   * const client = new OptimisticClient();
   * declare const documents: WireDocument[];
   * client.seedDocuments(documents);
   * ```
   */
  seedDocuments(documents: WireDocument[]): void {
    this.base = new Map(documents.map((d) => [d.id, d]));
    this.rebuildView();
  }

  /** Discard a rejected intent's prediction (wire `WsClient.onReject` to this).
   * @param intentId The id of the intent the server rejected.
   * @example
   * ```ts
   * import { OptimisticClient } from "@shadowcat/core";
   *
   * const client = new OptimisticClient();
   * client.reject("intent-1"); // no-op if intentId isn't (or is no longer) pending
   * ```
   */
  reject(intentId: string): void {
    const i = this.pending.findIndex((p) => p.intentId === intentId);
    // No match means a correlation/reconnect mismatch (the echo already shifted
    // it); nothing to roll back, and no view change to broadcast.
    if (i < 0) return;
    this.pending.splice(i, 1);
    this.rebuildView();
  }

  /** Predict `ops` locally under `intentId` (the caller sends the Intent).
   * @param intentId The id the caller is sending the matching Intent frame under.
   * @param ops The operations to predict; applied in order, queued FIFO behind any
   * already-pending intents.
   * @example
   * ```ts
   * import { OptimisticClient } from "@shadowcat/core";
   * import type { WireOperation } from "@shadowcat/core";
   *
   * const client = new OptimisticClient();
   * declare const ops: WireOperation[];
   * client.applyIntent("intent-1", ops);
   * ```
   */
  applyIntent(intentId: string, ops: WireOperation[]): void {
    this.pending.push({ intentId, ops });
    this.rebuildView();
  }

  /** Outstanding (unconfirmed) intent ids, oldest first.
   * @returns The pending intent ids, oldest first.
   * @example
   * ```ts
   * import { OptimisticClient } from "@shadowcat/core";
   *
   * const client = new OptimisticClient();
   * client.pendingIntents(); // []
   * ```
   */
  pendingIntents(): string[] {
    return this.pending.map((p) => p.intentId);
  }

  /** Look up one document in the optimistic view (base + pending intents applied).
   * @param id The document id.
   * @returns The document, or `undefined` if not present in the current view.
   * @example
   * ```ts
   * import { OptimisticClient } from "@shadowcat/core";
   *
   * const client = new OptimisticClient();
   * client.get("00000000-0000-0000-0000-000000000001"); // undefined until applyCommand/applyIntent creates it
   * ```
   */
  get(id: string): WireDocument | undefined {
    return this.view.get(id);
  }

  /** All documents of one `doc_type` in the optimistic view.
   * @param docType The `doc_type` string to filter on (e.g. `"actor"`, `"scene"`).
   * @returns Every document in the current view whose `doc_type` matches, in no particular order.
   * @example
   * ```ts
   * import { OptimisticClient } from "@shadowcat/core";
   *
   * const client = new OptimisticClient();
   * client.query("actor"); // []
   * ```
   */
  query(docType: string): WireDocument[] {
    return [...this.view.values()].filter((d) => d.doc_type === docType);
  }

  /** Every document currently in the optimistic view.
   * @returns All documents in the current view, in no particular order.
   * @example
   * ```ts
   * import { OptimisticClient } from "@shadowcat/core";
   *
   * const client = new OptimisticClient();
   * client.snapshot(); // []
   * ```
   */
  snapshot(): WireDocument[] {
    return [...this.view.values()];
  }

  /** Subscribe to any view change (confirm, reject, or new prediction); returns an unsubscribe.
   * @param listener Called (with no arguments) after every `applyCommand`/`reject`/`applyIntent`.
   * @returns A function that removes `listener`.
   * @example
   * ```ts
   * import { OptimisticClient } from "@shadowcat/core";
   *
   * const client = new OptimisticClient();
   * const unsubscribe = client.subscribe(() => console.log("view changed"));
   * unsubscribe();
   * ```
   */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Recompute `view` from `base` + every remaining `pending` intent, in order. Shares
   * unchanged doc refs with `base`; `applyOperation` clones on update, so pending updates
   * never mutate `base`. Each pending intent is applied to a scratch copy of the running
   * view and adopted ONLY if every one of its ops succeeds — a throwing op (e.g. a
   * stale/malformed path) is isolated to its own intent rather than aborting the whole
   * rebuild, which would otherwise wedge every later `applyIntent`/`applyCommand`/`reject`
   * call on this instance (they all route through `rebuildView`). The failed intent stays
   * in `pending`; only the server's confirm/reject removes it — this method never mutates
   * `pending`. Private: called from `applyCommand`, `reject`, and `applyIntent`.
   * @example
   * ```
   * // internal; not part of the public API — invoked after every base/pending change
   * this.rebuildView();
   * ```
   */
  private rebuildView(): void {
    let view = new Map(this.base);
    for (const p of this.pending) {
      const scratch = new Map(view);
      try {
        for (const op of p.ops) applyOperation(scratch, op);
        view = scratch;
      } catch (err) {
        this.logger.warn("dropping optimistic intent that failed to apply", {
          intentId: p.intentId,
          err,
        });
      }
    }
    this.view = view;
    for (const fn of this.listeners) fn();
  }
}
