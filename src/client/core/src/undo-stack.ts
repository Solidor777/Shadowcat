import type { ChangeRef, RejectReason, UndoWarning } from "@shadowcat/types";
import { randomUuid } from "./uuid";
import type { UndoLabel } from "./undo-label";

/** How many changes the history holds; the oldest goes when another is added. */
export const UNDO_LIMIT = 100;

/** One change of the person, as the history holds it. */
export interface UndoItem {
  /** The item's own id, stable while it is in the history. */
  id: string;
  /** When it was added, Unix epoch milliseconds. */
  at: number;
  /** What the change did. */
  label: UndoLabel;
  /** The item's newest command: the one an undo or redo puts back. */
  change: ChangeRef;
  /** `true` when its last undo or redo had nothing to write. */
  empty: boolean;
  /** The token, when a player moved it; `null` otherwise. */
  playerMoveOf: string | null;
}

/** Why an undo or redo did not happen. Only `"impossible"` takes the item out of the history. */
export type UndoReason = "empty" | "offline" | "paused" | "forbidden" | "failed" | "impossible";

/** The outcome of an undo, a redo or a jump. */
export type UndoResult =
  | {
      /** It happened. */
      ok: true;
      /** The item that was put back or done again; the last one of a jump. */
      item: UndoItem;
      /** What did not go back as it was; of a jump, gathered. */
      warnings: UndoWarning[];
    }
  | {
      /** It did not happen, or a jump stopped part way. */
      ok: false;
      /** Why. */
      reason: UndoReason;
      /** The server's text, when it gave one. */
      detail: string | null;
      /** The item that was refused; `null` when none was tried. */
      item: UndoItem | null;
      /** What did not go back as it was in the steps of a jump that did happen. */
      warnings: UndoWarning[];
    };

/** The history as it stands. */
export interface UndoHistory {
  /** Oldest first. */
  items: UndoItem[];
  /** How many of them are applied. */
  current: number;
}

/** The server's answer to one request to put a change back. */
export type PutBackAnswer =
  | {
      /** The server put it back. */
      ok: true;
      /** The command that did it; `null` when there was nothing to write. */
      now: ChangeRef | null;
      /** What did not go back as it was. */
      warnings: UndoWarning[];
    }
  | {
      /** Nothing was written, or no answer came. */
      ok: false;
      /** The server's reason; `"lost"` when the connection did not carry an answer. */
      reason: RejectReason | "lost";
      /** The server's text, when it gave one. */
      detail: string | null;
    };

/** What `UndoStack` needs from the session it serves. */
export interface UndoDeps {
  /** Reads the clock.
   * @returns The time, Unix epoch milliseconds. */
  now(): number;
  /** Waits for the person's own changes under way.
   * @returns A promise that resolves once they are answered. */
  settled(): Promise<void>;
  /** Reads the connection and the session pause.
   * @returns Whether a request to put a change back can be made now. */
  state(): "ready" | "offline" | "paused";
  /** Asks the server to put `change` back.
   * @param change The command to put back.
   * @returns The server's answer. */
  putBack(change: ChangeRef): Promise<PutBackAnswer>;
}

/** The reason an item's refusal is reported as. */
const REASONS: Record<RejectReason | "lost", UndoReason> = {
  paused: "paused",
  forbidden: "forbidden",
  conflict: "failed",
  invalid: "impossible",
  lost: "offline",
};

/** The person's changes in this tab, newest last, with the point up to which they are applied.
 * Undo and redo run one after another. While one waits for the server, additions and removals are
 * held back and made once it has answered, so a change made meanwhile drops what was undone. */
export class UndoStack {
  /** The items, oldest first. */
  #items: UndoItem[] = [];
  /** How many of `#items` are applied. */
  #current = 0;
  /** The end of the chain of undos and redos. */
  #queue: Promise<unknown> = Promise.resolve();
  /** Additions and removals waiting for the server's answer; `null` when none is awaited. */
  #held: (() => void)[] | null = null;
  /** Called after every change of the history. */
  #listeners = new Set<() => void>();

  /** Makes an empty history.
   * @param deps The session's side.
   * @example
   * ```
   * new UndoStack({ now: Date.now, settled: async () => {}, state: () => "ready", putBack: async () => ({ ok: true, now: null, warnings: [] }) });
   * ```
   */
  constructor(private readonly deps: UndoDeps) {}

  /** Adds a change the server has confirmed. What was undone is dropped.
   * @param item The change.
   * @example
   * ```
   * declare const stack: UndoStack;
   * stack.push({ label: { verb: "changed", docType: "wall", name: null, count: 1 }, change: { seq: 4, change: "intent-1" }, playerMoveOf: null });
   * ```
   */
  push(item: Omit<UndoItem, "id" | "at" | "empty">): void {
    const added: UndoItem = { ...item, id: randomUuid(), at: this.deps.now(), empty: false };
    this.#afterAnswer(() => {
      this.#items = [...this.#items.slice(0, this.#current), added].slice(-UNDO_LIMIT);
      this.#current = this.#items.length;
    });
  }

  /** Takes out every item that is a player's move of `token`, applied or undone.
   * @param token The token.
   * @example
   * ```
   * declare const stack: UndoStack;
   * stack.dropMovesOf("token-1");
   * ```
   */
  dropMovesOf(token: string): void {
    this.#afterAnswer(() => {
      const applied = this.#items.slice(0, this.#current).filter((i) => i.playerMoveOf === token).length;
      this.#items = this.#items.filter((i) => i.playerMoveOf !== token);
      this.#current -= applied;
    });
  }

  /** Puts the newest applied change back.
   * @returns The outcome.
   * @example
   * ```
   * declare const stack: UndoStack;
   * const result = await stack.undo();
   * ```
   */
  undo(): Promise<UndoResult> {
    return this.#run((current) => current - 1);
  }

  /** Does the oldest undone change again.
   * @returns The outcome.
   * @example
   * ```
   * declare const stack: UndoStack;
   * const result = await stack.redo();
   * ```
   */
  redo(): Promise<UndoResult> {
    return this.#run((current) => current + 1);
  }

  /** Undoes or redoes one change at a time until `index` of them are applied, and stops at the first
   * that does not happen.
   * @param index How many items are to be applied.
   * @returns The outcome.
   * @example
   * ```
   * declare const stack: UndoStack;
   * await stack.jump(0); // everything in the history is taken back
   * ```
   */
  jump(index: number): Promise<UndoResult> {
    return this.#run(() => index);
  }

  /** Reads the history.
   * @returns A copy of the items and the current point.
   * @example
   * ```
   * declare const stack: UndoStack;
   * const { items, current } = stack.history();
   * ```
   */
  history(): UndoHistory {
    return { items: [...this.#items], current: this.#current };
  }

  /** Empties the history.
   * @example
   * ```
   * declare const stack: UndoStack;
   * stack.clear();
   * ```
   */
  clear(): void {
    this.#items = [];
    this.#current = 0;
    this.#held?.splice(0);
    this.#emit();
  }

  /** Listens for changes of the history.
   * @param listener Called after each one.
   * @returns A function that removes the listener.
   * @example
   * ```
   * declare const stack: UndoStack;
   * const off = stack.subscribe(() => {});
   * off();
   * ```
   */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Tells the listeners.
   * @example
   * ```
   * // private method; not part of the public API
   * this.#emit();
   * ```
   */
  #emit(): void {
    for (const listener of this.#listeners) listener();
  }

  /** Makes a change of the list now, or after the answer that is awaited.
   * @param change The change.
   * @example
   * ```
   * // private method; not part of the public API
   * this.#afterAnswer(() => {});
   * ```
   */
  #afterAnswer(change: () => void): void {
    if (this.#held) {
      this.#held.push(change);
      return;
    }
    change();
    this.#emit();
  }

  /** Queues the steps from the current point to the one `target` names.
   * @param target The wanted number of applied items, from the number when the run starts.
   * @returns The outcome.
   * @example
   * ```
   * // private method; not part of the public API
   * this.#run((current) => current - 1);
   * ```
   */
  #run(target: (current: number) => number): Promise<UndoResult> {
    const state = this.deps.state();
    if (state !== "ready") return Promise.resolve({ ok: false, reason: state, detail: null, item: null, warnings: [] });
    const run = this.#queue.then(async (): Promise<UndoResult> => {
      await this.deps.settled();
      const to = target(this.#current);
      const warnings: UndoWarning[] = [];
      let result: UndoResult = { ok: false, reason: "empty", detail: null, item: null, warnings };
      if (to < 0 || to > this.#items.length) return result;
      this.#held = [];
      try {
        // The second test ends the run when the history was emptied while an answer was awaited.
        while (this.#current !== to && to <= this.#items.length) {
          result = await this.#step(to < this.#current ? -1 : 1);
          warnings.push(...result.warnings);
          if (!result.ok) break;
        }
        return { ...result, warnings };
      } finally {
        const held = this.#held;
        this.#held = null;
        for (const change of held) this.#afterAnswer(change);
      }
    });
    this.#queue = run.catch(() => undefined);
    return run;
  }

  /** Moves the current point by one, asking the server when there is something to write.
   * @param by `-1` to undo, `1` to redo.
   * @returns The outcome of this step.
   * @example
   * ```
   * // private method; not part of the public API
   * await this.#step(-1);
   * ```
   */
  async #step(by: -1 | 1): Promise<UndoResult> {
    const at = by < 0 ? this.#current - 1 : this.#current;
    const item = this.#items[at];
    const answer: PutBackAnswer = item.empty
      ? { ok: true, now: item.change, warnings: [] }
      : await this.deps.putBack(item.change);
    // `clear` may have emptied the history while the answer was awaited.
    const held = this.#items[at] === item;
    if (!answer.ok) {
      const reason = REASONS[answer.reason];
      if (held && reason === "impossible") {
        this.#items.splice(at, 1);
        if (by < 0) this.#current -= 1;
        this.#emit();
      }
      return { ok: false, reason, detail: answer.detail, item, warnings: [] };
    }
    const moved: UndoItem = { ...item, change: answer.now ?? item.change, empty: answer.now === null };
    if (held) {
      this.#items[at] = moved;
      this.#current += by;
      this.#emit();
    }
    return { ok: true, item: moved, warnings: answer.warnings };
  }
}
