import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { Dice3DBridge } from "@shadowcat/ui-kit";
import { DocumentStore, type WireDocument } from "@shadowcat/core";
import DiceOverlay from "./DiceOverlay.svelte";
import { DiceEngine } from "./DiceEngine";

vi.mock("./DiceEngine", () => ({
  // `DiceOverlay.svelte` invokes this as `new DiceEngine(...)` — the mock implementation must
  // be a real (non-arrow) function, since an arrow function is never constructible in JS and
  // `new` on one throws `TypeError: ... is not a constructor`.
  DiceEngine: vi.fn().mockImplementation(function () {
    return {
      init: vi.fn().mockResolvedValue(undefined),
      throwDice: vi.fn().mockResolvedValue([]),
      resize: vi.fn(),
      clearDice: vi.fn(),
      dispose: vi.fn(),
    };
  }),
}));

function messageDoc(id: string, rollId: string): WireDocument {
  return {
    id, scope: { kind: "world", world_id: "w1" }, doc_type: "message", schema_version: 1,
    name: null, source: null, owner: "u1",
    permissions: { default: "observer", users: {} } as WireDocument["permissions"],
    embedded: {}, parent_id: null,
    engine: {
      channel: "general", user_owner: "u1", kind: "roll", audience: { kind: "public" },
      content: [{ kind: "roll_embed", formula: "1d20", roll_id: rollId, outcome: {
        total: 1, records: [{ value: 1, natural: 1, kept: true, exploded: false, crit_success: false, crit_fail: false, expertise: 0, group_index: 0, symbols: [], kind: { Numeric: { min: 1, max: 20 } } }],
        crit_successes: 0, crit_fails: 0, positive_counter: 0, negative_counter: 0, symbol_counts: {}, labeled_consts: [],
      } }],
    },
    system: {}, created_at: 1, updated_at: 1,
  };
}

describe("DiceOverlay", () => {
  it("registers a data-dice3d-state host attribute, idle at mount with no rolls", () => {
    const { container } = render(DiceOverlay, { context: setAppContextForTest({}) });
    const el = container.querySelector(".dice3d-overlay");
    expect(el?.getAttribute("data-dice3d-state")).toBe("idle");
  });

  it("a message present at mount never plays (stays idle)", async () => {
    const store = new DocumentStore();
    store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: messageDoc("m1", "r1") }] });
    const { container } = render(DiceOverlay, { context: setAppContextForTest({ documents: store }) });
    await Promise.resolve();
    expect(container.querySelector(".dice3d-overlay")?.getAttribute("data-dice3d-state")).toBe("idle");
  });

  it("a message arriving after mount transitions to tumbling then settled", async () => {
    const store = new DocumentStore();
    const { container } = render(DiceOverlay, { context: setAppContextForTest({ documents: store }) });
    store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: messageDoc("m1", "r1") }] });
    await new Promise((r) => setTimeout(r, 0));
    const el = container.querySelector(".dice3d-overlay");
    expect(["tumbling", "settled"]).toContain(el?.getAttribute("data-dice3d-state"));
  });

  it("AppContext.dice3d.roll attaches to this overlay instance", async () => {
    const bridge = new Dice3DBridge();
    render(DiceOverlay, { context: setAppContextForTest({ dice3d: bridge }) });
    await Promise.resolve();
    expect(() => bridge.roll({
      total: 1, records: [], crit_successes: 0, crit_fails: 0, positive_counter: 0,
      negative_counter: 0, symbol_counts: {}, labeled_consts: [],
    }, "r-ext")).not.toThrow();
  });

  describe("lifecycle", () => {
    beforeEach(() => {
      vi.mocked(DiceEngine).mockClear();
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    /** Delivers one roll message to a store the mounted overlay is subscribed to. */
    function deliver(store: DocumentStore, seq: number, rollId: string): void {
      store.applyCommand({ seq, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: messageDoc(`m${seq}`, rollId) }] });
    }

    it("unmounts the dismiss layer and clears the dice after the settled hold", async () => {
      const store = new DocumentStore();
      const { container } = render(DiceOverlay, { context: setAppContextForTest({ documents: store }) });
      const el = container.querySelector(".dice3d-overlay")!;
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      expect(el.getAttribute("data-dice3d-state")).toBe("settled");
      expect(container.querySelector(".dice3d-dismiss")).not.toBeNull();
      await vi.advanceTimersByTimeAsync(2500);
      expect(el.getAttribute("data-dice3d-state")).toBe("idle");
      expect(container.querySelector(".dice3d-dismiss")).toBeNull();
      const engine = vi.mocked(DiceEngine).mock.results[0].value as { clearDice: ReturnType<typeof vi.fn> };
      expect(engine.clearDice).toHaveBeenCalledTimes(1);
    });

    it("a dismiss click clears the dice and a throw resolving afterwards stays idle", async () => {
      let resolveThrow: () => void = () => {};
      vi.mocked(DiceEngine).mockImplementationOnce(function () {
        return {
          init: vi.fn().mockResolvedValue(undefined),
          throwDice: vi.fn().mockReturnValue(new Promise<unknown[]>((resolve) => { resolveThrow = () => resolve([]); })),
          resize: vi.fn(),
          clearDice: vi.fn(),
          dispose: vi.fn(),
        };
      } as never);
      const store = new DocumentStore();
      const { container } = render(DiceOverlay, { context: setAppContextForTest({ documents: store }) });
      const el = container.querySelector(".dice3d-overlay")!;
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      expect(el.getAttribute("data-dice3d-state")).toBe("tumbling");
      (container.querySelector(".dice3d-dismiss") as HTMLButtonElement).click();
      await vi.advanceTimersByTimeAsync(0);
      const engine = vi.mocked(DiceEngine).mock.results[0].value as { clearDice: ReturnType<typeof vi.fn> };
      expect(engine.clearDice).toHaveBeenCalled();
      resolveThrow();
      await vi.advanceTimersByTimeAsync(3000);
      expect(el.getAttribute("data-dice3d-state")).toBe("idle");
      expect(container.querySelector(".dice3d-dismiss")).toBeNull();
    });

    /** Dispatches a window-bound pointer event the way the browser would for pointer `id`. */
    function pointer(target: EventTarget, type: string, id: number): void {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, "pointerId", { value: id });
      target.dispatchEvent(ev);
    }

    it("a gesture begun before the dice appear passes through the dismiss layer until it ends", async () => {
      const store = new DocumentStore();
      const { container } = render(DiceOverlay, { context: setAppContextForTest({ documents: store }) });
      pointer(document.body, "pointerdown", 1);
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      const layer = container.querySelector(".dice3d-dismiss")!;
      expect(layer.classList.contains("dice3d-dismiss-passthrough")).toBe(true);
      pointer(document.body, "pointerup", 1);
      await vi.advanceTimersByTimeAsync(0);
      expect(layer.classList.contains("dice3d-dismiss-passthrough")).toBe(false);
      (layer as HTMLButtonElement).click();
      await vi.advanceTimersByTimeAsync(0);
      expect(container.querySelector(".dice3d-overlay")?.getAttribute("data-dice3d-state")).toBe("idle");
    });

    it("a pointer that goes down on the visible layer never passes through", async () => {
      const store = new DocumentStore();
      const { container } = render(DiceOverlay, { context: setAppContextForTest({ documents: store }) });
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      const layer = container.querySelector(".dice3d-dismiss")!;
      pointer(layer, "pointerdown", 2);
      await vi.advanceTimersByTimeAsync(0);
      expect(layer.classList.contains("dice3d-dismiss-passthrough")).toBe(false);
      (layer as HTMLButtonElement).click();
      await vi.advanceTimersByTimeAsync(0);
      expect(container.querySelector(".dice3d-dismiss")).toBeNull();
    });

    it("a second pointer that goes down on the stage during pass-through keeps the layer pass-through after the first lifts", async () => {
      const store = new DocumentStore();
      const { container } = render(DiceOverlay, { context: setAppContextForTest({ documents: store }) });
      pointer(document.body, "pointerdown", 1);
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      const layer = container.querySelector(".dice3d-dismiss")!;
      pointer(document.body, "pointerdown", 2);
      pointer(document.body, "pointerup", 1);
      await vi.advanceTimersByTimeAsync(0);
      expect(layer.classList.contains("dice3d-dismiss-passthrough")).toBe(true);
      pointer(document.body, "pointerup", 2);
      await vi.advanceTimersByTimeAsync(0);
      expect(layer.classList.contains("dice3d-dismiss-passthrough")).toBe(false);
    });

    it("a pointercancel ends an early gesture", async () => {
      const store = new DocumentStore();
      const { container } = render(DiceOverlay, { context: setAppContextForTest({ documents: store }) });
      pointer(document.body, "pointerdown", 1);
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      const layer = container.querySelector(".dice3d-dismiss")!;
      expect(layer.classList.contains("dice3d-dismiss-passthrough")).toBe(true);
      pointer(document.body, "pointercancel", 1);
      await vi.advanceTimersByTimeAsync(0);
      expect(layer.classList.contains("dice3d-dismiss-passthrough")).toBe(false);
    });

    it("a window blur forgets every early gesture whose release never arrives", async () => {
      const store = new DocumentStore();
      const { container } = render(DiceOverlay, { context: setAppContextForTest({ documents: store }) });
      pointer(document.body, "pointerdown", 1);
      pointer(document.body, "pointerdown", 2);
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      const layer = container.querySelector(".dice3d-dismiss")!;
      expect(layer.classList.contains("dice3d-dismiss-passthrough")).toBe(true);
      window.dispatchEvent(new Event("blur"));
      await vi.advanceTimersByTimeAsync(0);
      expect(layer.classList.contains("dice3d-dismiss-passthrough")).toBe(false);
    });

    it("the synthesized click of a pointer that went down off the layer does not dismiss", async () => {
      const store = new DocumentStore();
      const { container } = render(DiceOverlay, { context: setAppContextForTest({ documents: store }) });
      pointer(document.body, "pointerdown", 1);
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      const layer = container.querySelector(".dice3d-dismiss")!;
      pointer(document.body, "pointerup", 1);
      layer.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      await vi.advanceTimersByTimeAsync(0);
      expect(container.querySelector(".dice3d-dismiss")).not.toBeNull();
      pointer(layer, "pointerdown", 3);
      layer.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      await vi.advanceTimersByTimeAsync(0);
      expect(container.querySelector(".dice3d-dismiss")).toBeNull();
    });

    it("skips the overlay quietly when 3D rendering fails, and does not retry", async () => {
      const failing = {
        init: vi.fn().mockRejectedValue(new Error("no webgl")),
        throwDice: vi.fn(),
        resize: vi.fn(),
        clearDice: vi.fn(),
        dispose: vi.fn(),
      };
      vi.mocked(DiceEngine).mockImplementationOnce(function () {
        return failing;
      } as never);
      const store = new DocumentStore();
      const { container } = render(DiceOverlay, { context: setAppContextForTest({ documents: store }) });
      const el = container.querySelector(".dice3d-overlay")!;
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      expect(el.getAttribute("data-dice3d-state")).toBe("idle");
      expect(container.querySelector(".dice3d-dismiss")).toBeNull();
      deliver(store, 2, "r2");
      await vi.advanceTimersByTimeAsync(10);
      expect(vi.mocked(DiceEngine)).toHaveBeenCalledTimes(1);
      expect(failing.dispose).toHaveBeenCalled();
      expect(el.getAttribute("data-dice3d-state")).toBe("idle");
    });

    it("skips the overlay quietly when a throw rejects", async () => {
      const failing = {
        init: vi.fn().mockResolvedValue(undefined),
        throwDice: vi.fn().mockRejectedValue(new Error("context lost")),
        resize: vi.fn(),
        clearDice: vi.fn(),
        dispose: vi.fn(),
      };
      vi.mocked(DiceEngine).mockImplementationOnce(function () {
        return failing;
      } as never);
      const store = new DocumentStore();
      const { container } = render(DiceOverlay, { context: setAppContextForTest({ documents: store }) });
      const el = container.querySelector(".dice3d-overlay")!;
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      expect(el.getAttribute("data-dice3d-state")).toBe("idle");
      expect(container.querySelector(".dice3d-dismiss")).toBeNull();
      expect(failing.dispose).toHaveBeenCalled();
      deliver(store, 2, "r2");
      await vi.advanceTimersByTimeAsync(10);
      expect(failing.throwDice).toHaveBeenCalledTimes(1);
    });

    it("a dismissal while the engine is still loading spawns no dice and clears the stage", async () => {
      let finishInit: () => void = () => {};
      const loading = {
        init: vi.fn().mockReturnValue(new Promise<void>((resolve) => { finishInit = resolve; })),
        throwDice: vi.fn().mockResolvedValue([]),
        resize: vi.fn(),
        clearDice: vi.fn(),
        dispose: vi.fn(),
      };
      vi.mocked(DiceEngine).mockImplementationOnce(function () {
        return loading;
      } as never);
      const store = new DocumentStore();
      const { container } = render(DiceOverlay, { context: setAppContextForTest({ documents: store }) });
      const el = container.querySelector(".dice3d-overlay")!;
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      (container.querySelector(".dice3d-dismiss") as HTMLButtonElement).click();
      loading.clearDice.mockClear();
      finishInit();
      await vi.advanceTimersByTimeAsync(10);
      expect(loading.throwDice).not.toHaveBeenCalled();
      expect(loading.clearDice).toHaveBeenCalled();
      expect(el.getAttribute("data-dice3d-state")).toBe("idle");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(loading.dispose).toHaveBeenCalled();
    });

    it("keeps the dice while another roll is still active when the first hold ends", async () => {
      const store = new DocumentStore();
      render(DiceOverlay, { context: setAppContextForTest({ documents: store }) });
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(1000);
      deliver(store, 2, "r2");
      await vi.advanceTimersByTimeAsync(1700);
      const engine = vi.mocked(DiceEngine).mock.results[0].value as { clearDice: ReturnType<typeof vi.fn> };
      expect(engine.clearDice).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(engine.clearDice).toHaveBeenCalledTimes(1);
    });
  });
});
