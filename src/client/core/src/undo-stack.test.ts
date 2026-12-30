// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { ChangeRef, RejectReason } from "@shadowcat/types";
import { UndoStack, UNDO_LIMIT, type PutBackAnswer, type UndoDeps } from "./undo-stack";

const label = { verb: "changed" as const, docType: "actor", name: null, count: 1 };

/** A stack over a server that accepts every request, naming a new command each time, unless a test
 * gives `putBack` another answer. */
function make(settled: () => Promise<void> = async () => {}) {
  let seq = 100;
  let state: ReturnType<UndoDeps["state"]> = "ready";
  const putBack = vi.fn(async (change: ChangeRef): Promise<PutBackAnswer> => ({
    ok: true,
    now: { seq: ++seq, change: change.change },
    warnings: [],
  }));
  const stack = new UndoStack({ now: () => 0, settled, state: () => state, putBack });
  const push = (name: string, playerMoveOf: string[] | null = null) =>
    stack.push({ label, change: { seq: ++seq, change: name }, playerMoveOf });
  const names = () => stack.history().items.map((i) => i.change.change);
  const refuse = (reason: RejectReason) => putBack.mockResolvedValueOnce({ ok: false, reason, detail: null });
  return { stack, push, putBack, names, refuse, set: (s: typeof state) => (state = s) };
}

describe("UndoStack", () => {
  it("undo then redo names the command the undo made", async () => {
    const h = make();
    h.stack.push({ label, change: { seq: 5, change: "a" }, playerMoveOf: null });
    h.putBack.mockResolvedValueOnce({ ok: true, now: { seq: 6, change: "u" }, warnings: [] });
    h.putBack.mockResolvedValueOnce({ ok: true, now: { seq: 7, change: "r" }, warnings: [] });
    await h.stack.undo();
    await h.stack.redo();
    expect(h.putBack.mock.calls.map(([c]) => c.seq)).toEqual([5, 6]);
    expect(h.stack.history()).toMatchObject({ current: 1, items: [{ change: { seq: 7, change: "r" } }] });
  });

  it("a new item after an undo drops the redos", async () => {
    const h = make();
    h.push("a");
    h.push("b");
    await h.stack.undo();
    h.push("c");
    expect(h.names()).toEqual(["a", "c"]);
    expect(h.stack.history().current).toBe(2);
  });

  it("the 101st item drops the oldest", () => {
    const h = make();
    for (let i = 0; i <= UNDO_LIMIT; i++) h.push(`c${i}`);
    expect(h.names()).toHaveLength(100);
    expect(h.names()[0]).toBe("c1");
  });

  it("paused, offline, forbidden and conflict leave the item", async () => {
    const h = make();
    h.push("a");
    for (const state of ["paused", "offline"] as const) {
      h.set(state);
      expect(await h.stack.undo()).toMatchObject({ ok: false, reason: state });
    }
    h.set("ready");
    h.refuse("forbidden");
    expect(await h.stack.undo()).toMatchObject({ reason: "forbidden" });
    h.refuse("conflict");
    expect(await h.stack.undo()).toMatchObject({ reason: "failed" });
    expect((await h.stack.undo()).ok).toBe(true);
    expect(h.putBack.mock.calls.map(([c]) => c.change)).toEqual(["a", "a", "a"]);
  });

  it("an impossible one leaves the stack and the older one can still be undone", async () => {
    const h = make();
    h.push("a");
    h.push("b");
    h.refuse("invalid");
    expect(await h.stack.undo()).toMatchObject({ ok: false, reason: "impossible" });
    expect(h.names()).toEqual(["a"]);
    expect((await h.stack.undo()).ok).toBe(true);
    expect(h.stack.history().current).toBe(0);
  });

  it("an undo with nothing to write can be redone without a call", async () => {
    const h = make();
    h.push("a");
    h.putBack.mockResolvedValueOnce({ ok: true, now: null, warnings: [] });
    await h.stack.undo();
    expect((await h.stack.redo()).ok).toBe(true);
    expect(h.putBack).toHaveBeenCalledOnce();
    expect(h.stack.history().current).toBe(1);
  });

  it("jump goes one at a time and stops at the first refusal", async () => {
    const h = make();
    for (const name of ["a", "b", "c", "d", "e"]) h.push(name);
    const accept = h.putBack.getMockImplementation()!;
    h.putBack.mockImplementation((change) =>
      change.change === "c" ? Promise.resolve({ ok: false, reason: "conflict", detail: null }) : accept(change),
    );
    expect(await h.stack.jump(0)).toMatchObject({ ok: false, reason: "failed", item: { change: { change: "c" } } });
    expect(h.putBack).toHaveBeenCalledTimes(3);
    expect(h.stack.history().current).toBe(3);
  });

  it("undo waits for a change that is under way", async () => {
    let answer!: () => void;
    const h = make(() => new Promise<void>((resolve) => (answer = resolve)));
    h.push("a");
    const undone = h.stack.undo();
    await Promise.resolve();
    h.push("b");
    expect(h.putBack).not.toHaveBeenCalled();
    answer();
    await undone;
    expect(h.putBack.mock.calls[0][0].change).toBe("b");
  });

  it("a token someone else moved leaves every move, and a move with no token left goes", async () => {
    const h = make();
    h.push("move A", ["A"]);
    h.push("rename");
    h.push("move A and B", ["A", "B"]);
    h.push("move A again", ["A"]);
    await h.stack.undo();
    h.stack.dropMovesOf("A");
    expect(h.names()).toEqual(["rename", "move A and B"]);
    expect(h.stack.history().current).toBe(2);
    h.stack.dropMovesOf("B");
    expect(h.names()).toEqual(["rename"]);
  });
});
