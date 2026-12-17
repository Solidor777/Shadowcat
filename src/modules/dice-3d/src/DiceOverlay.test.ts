import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { Dice3DBridge } from "@shadowcat/ui-kit";
import { DocumentStore, type WireDocument } from "@shadowcat/core";
import DiceOverlay from "./DiceOverlay.svelte";
import { DiceEngine, dicePixelRatio } from "./DiceEngine";
import { writeDice3DSettings } from "./settings";
import { bannerHeightPx } from "./banner";

vi.mock("./DiceEngine", () => ({
  // `DiceOverlay.svelte` invokes this as `new DiceEngine(...)` — the mock implementation must
  // be a real (non-arrow) function, since an arrow function is never constructible in JS and
  // `new` on one throws `TypeError: ... is not a constructor`.
  DiceEngine: vi.fn().mockImplementation(function () {
    return {
      init: vi.fn().mockResolvedValue(undefined),
      throwDice: vi.fn().mockResolvedValue([]),
      resize: vi.fn(),
      setReservedTop: vi.fn(),
      setAppearance: vi.fn(),
      clearDice: vi.fn(),
      dispose: vi.fn(),
    };
  }),
  dicePixelRatio: vi.fn().mockReturnValue(2),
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

  it("constructs the engine with the pixel ratio dicePixelRatio computes", async () => {
    vi.mocked(DiceEngine).mockClear();
    const store = new DocumentStore();
    render(DiceOverlay, { context: setAppContextForTest({ documents: store }) });
    store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: messageDoc("m1", "r1") }] });
    await new Promise((r) => setTimeout(r, 0));
    expect(vi.mocked(DiceEngine).mock.calls[0][1]).toMatchObject({ pixelRatio: 2 });
    expect(dicePixelRatio).toHaveBeenCalledWith(globalThis.devicePixelRatio, expect.any(Number));
  });

  it("sizes a new engine to the host right after init", async () => {
    vi.mocked(DiceEngine).mockClear();
    const store = new DocumentStore();
    render(DiceOverlay, { context: setAppContextForTest({ documents: store }) });
    store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: messageDoc("m1", "r1") }] });
    await new Promise((r) => setTimeout(r, 0));
    const engine = vi.mocked(DiceEngine).mock.results[0].value as { init: ReturnType<typeof vi.fn>; resize: ReturnType<typeof vi.fn> };
    expect(engine.resize).toHaveBeenCalledTimes(1);
    expect(engine.init.mock.invocationCallOrder[0]).toBeLessThan(engine.resize.mock.invocationCallOrder[0]);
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
      localStorage.clear();
    });

    /** Delivers one roll message to a store the mounted overlay is subscribed to. */
    function deliver(store: DocumentStore, seq: number, rollId: string): void {
      store.applyCommand({ seq, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc: messageDoc(`m${seq}`, rollId) }] });
    }

    it("a roll with full motion is thrown animated", async () => {
      const store = new DocumentStore();
      render(DiceOverlay, { context: setAppContextForTest({ documents: store }) });
      deliver(store, 1, "r-full");
      await vi.advanceTimersByTimeAsync(10);
      const engine = vi.mocked(DiceEngine).mock.results[0].value as { throwDice: ReturnType<typeof vi.fn> };
      expect(engine.throwDice.mock.calls[0][2]).toEqual({ animate: true });
    });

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

    it("with reduced motion the dice are thrown already at rest and held for the normal time", async () => {
      const store = new DocumentStore();
      const performance = { current: { dice3d: true, reducedMotion: true, antialias: true, renderScale: 1 } };
      const { container } = render(DiceOverlay, {
        context: setAppContextForTest({ documents: store, performance: performance as never }),
      });
      const el = container.querySelector(".dice3d-overlay")!;
      deliver(store, 1, "r-reduced");
      await vi.advanceTimersByTimeAsync(10);
      const engine = vi.mocked(DiceEngine).mock.results[0].value as { throwDice: ReturnType<typeof vi.fn> };
      expect(engine.throwDice).toHaveBeenCalledTimes(1);
      expect(engine.throwDice.mock.calls[0][2]).toEqual({ animate: false });
      expect(el.getAttribute("data-dice3d-state")).toBe("settled");
      await vi.advanceTimersByTimeAsync(2000);
      expect(el.getAttribute("data-dice3d-state")).toBe("settled");
      await vi.advanceTimersByTimeAsync(600);
      expect(el.getAttribute("data-dice3d-state")).toBe("idle");
    });

    it("a dismiss click clears the dice and a throw resolving afterwards stays idle", async () => {
      let resolveThrow: () => void = () => {};
      vi.mocked(DiceEngine).mockImplementationOnce(function () {
        return {
          init: vi.fn().mockResolvedValue(undefined),
          throwDice: vi.fn().mockReturnValue(new Promise<unknown[]>((resolve) => { resolveThrow = () => resolve([]); })),
          resize: vi.fn(),
          setReservedTop: vi.fn(),
          setAppearance: vi.fn(),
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

    /** Dispatches a pointer event of `type` the way the browser would for pointer `id` and button `button`.
     * @returns The event, so a caller can read `defaultPrevented`. */
    function pointer(target: EventTarget, type: string, id: number, button = 0): Event {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, "pointerId", { value: id });
      Object.defineProperty(ev, "button", { value: button });
      target.dispatchEvent(ev);
      return ev;
    }

    /** The stage hosts a test mounted, removed after each test. */
    const stages: HTMLElement[] = [];
    afterEach(() => {
      for (const stage of stages) stage.remove();
      stages.length = 0;
    });

    /** Mounts the overlay inside a stage host holding a canvas, counting what reaches the canvas. */
    function mountOnStage(store: DocumentStore): {
      container: HTMLElement;
      stageCanvas: HTMLCanvasElement;
      reached: { pointerdown: number; contextmenu: number; click: number };
    } {
      const { container } = render(DiceOverlay, { context: setAppContextForTest({ documents: store }) });
      const stage = document.createElement("div");
      stage.className = "stage-host";
      const stageCanvas = document.createElement("canvas");
      stage.append(stageCanvas, container.querySelector(".dice3d-overlay")!);
      document.body.append(stage);
      stages.push(stage);
      const reached = { pointerdown: 0, contextmenu: 0, click: 0 };
      for (const type of ["pointerdown", "contextmenu", "click"] as const) {
        stageCanvas.addEventListener(type, () => { reached[type] += 1; });
      }
      return { container: stage, stageCanvas, reached };
    }

    /** A click as a pointer release synthesizes it. */
    function pointerClick(target: EventTarget): void {
      target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    }

    /** Whether the dice are still showing. */
    function showing(container: HTMLElement): boolean {
      return container.querySelector(".dice3d-dismiss") !== null;
    }

    it("a left press on the stage dismisses the dice, never reaches the stage, and its click is swallowed", async () => {
      const store = new DocumentStore();
      const { container, stageCanvas, reached } = mountOnStage(store);
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      expect(showing(container)).toBe(true);
      const down = pointer(stageCanvas, "pointerdown", 1);
      pointer(stageCanvas, "pointerup", 1);
      pointerClick(stageCanvas);
      await vi.advanceTimersByTimeAsync(0);
      expect(showing(container)).toBe(false);
      expect(down.defaultPrevented).toBe(true);
      expect(reached).toEqual({ pointerdown: 0, contextmenu: 0, click: 0 });
    });

    it("a taken press still reaches a document capture listener, such as an open popover's outside-press closer", async () => {
      const store = new DocumentStore();
      const { container, stageCanvas, reached } = mountOnStage(store);
      let closerSaw = 0;
      const closer = (): void => { closerSaw += 1; };
      document.addEventListener("pointerdown", closer, true);
      try {
        deliver(store, 1, "r1");
        await vi.advanceTimersByTimeAsync(10);
        pointer(stageCanvas, "pointerdown", 1);
        await vi.advanceTimersByTimeAsync(0);
      } finally {
        document.removeEventListener("pointerdown", closer, true);
      }
      expect(closerSaw).toBe(1);
      expect(reached.pointerdown).toBe(0);
      expect(showing(container)).toBe(false);
    });

    it("a keyboard click that follows a taken press is not swallowed", async () => {
      const store = new DocumentStore();
      const { stageCanvas, reached } = mountOnStage(store);
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      pointer(stageCanvas, "pointerdown", 1);
      stageCanvas.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }));
      await vi.advanceTimersByTimeAsync(0);
      expect(reached.click).toBe(1);
    });

    it("a right or middle press and the contextmenu reach the stage untouched and the dice stay", async () => {
      const store = new DocumentStore();
      const { container, stageCanvas, reached } = mountOnStage(store);
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      for (const button of [2, 1]) {
        const down = pointer(stageCanvas, "pointerdown", 1, button);
        expect(down.defaultPrevented).toBe(false);
        pointer(stageCanvas, "pointerup", 1, button);
      }
      const menu = new Event("contextmenu", { bubbles: true, cancelable: true });
      stageCanvas.dispatchEvent(menu);
      await vi.advanceTimersByTimeAsync(0);
      expect(menu.defaultPrevented).toBe(false);
      expect(reached).toEqual({ pointerdown: 2, contextmenu: 1, click: 0 });
      expect(showing(container)).toBe(true);
    });

    it("a right press never holds back a later left press", async () => {
      const store = new DocumentStore();
      const { container, stageCanvas } = mountOnStage(store);
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      pointer(stageCanvas, "pointerdown", 1, 2);
      pointer(stageCanvas, "pointerdown", 2);
      await vi.advanceTimersByTimeAsync(0);
      expect(showing(container)).toBe(false);
    });

    it("a press that lands off the stage is left alone and the dice stay", async () => {
      const store = new DocumentStore();
      const { container } = mountOnStage(store);
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      const down = pointer(document.body, "pointerdown", 1);
      await vi.advanceTimersByTimeAsync(0);
      expect(down.defaultPrevented).toBe(false);
      expect(showing(container)).toBe(true);
    });

    it("a gesture begun before the dice appear is left to the stage until it ends", async () => {
      const store = new DocumentStore();
      const { container, stageCanvas, reached } = mountOnStage(store);
      pointer(stageCanvas, "pointerdown", 1);
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      pointer(stageCanvas, "pointerdown", 2);
      expect(showing(container)).toBe(true);
      expect(reached.pointerdown).toBe(2);
      pointer(stageCanvas, "pointerup", 1);
      pointer(stageCanvas, "pointerup", 2);
      pointer(stageCanvas, "pointerdown", 3);
      await vi.advanceTimersByTimeAsync(0);
      expect(showing(container)).toBe(false);
      expect(reached.pointerdown).toBe(2);
    });

    it("a second pointer that goes down during an early gesture keeps the dice out of it after the first lifts", async () => {
      const store = new DocumentStore();
      const { container, stageCanvas } = mountOnStage(store);
      pointer(stageCanvas, "pointerdown", 1);
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      pointer(stageCanvas, "pointerdown", 2);
      pointer(stageCanvas, "pointerup", 1);
      pointer(stageCanvas, "pointerdown", 3);
      await vi.advanceTimersByTimeAsync(0);
      expect(showing(container)).toBe(true);
    });

    it("a pointercancel ends an early gesture", async () => {
      const store = new DocumentStore();
      const { container, stageCanvas } = mountOnStage(store);
      pointer(stageCanvas, "pointerdown", 1);
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      pointer(stageCanvas, "pointercancel", 1);
      pointer(stageCanvas, "pointerdown", 2);
      await vi.advanceTimersByTimeAsync(0);
      expect(showing(container)).toBe(false);
    });

    it("a window blur forgets every early gesture whose release never arrives", async () => {
      const store = new DocumentStore();
      const { container, stageCanvas } = mountOnStage(store);
      pointer(stageCanvas, "pointerdown", 1);
      pointer(stageCanvas, "pointerdown", 2);
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      window.dispatchEvent(new Event("blur"));
      pointer(stageCanvas, "pointerdown", 3);
      await vi.advanceTimersByTimeAsync(0);
      expect(showing(container)).toBe(false);
    });

    it("the synthesized click of a gesture that began before the dice appear is not swallowed", async () => {
      const store = new DocumentStore();
      const { container, stageCanvas, reached } = mountOnStage(store);
      pointer(stageCanvas, "pointerdown", 1);
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      pointer(stageCanvas, "pointerup", 1);
      pointerClick(stageCanvas);
      await vi.advanceTimersByTimeAsync(0);
      expect(reached.click).toBe(1);
      expect(showing(container)).toBe(true);
    });

    it("skips the overlay quietly when 3D rendering fails, and does not retry", async () => {
      const failing = {
        init: vi.fn().mockRejectedValue(new Error("no webgl")),
        throwDice: vi.fn(),
        resize: vi.fn(),
        setReservedTop: vi.fn(),
        setAppearance: vi.fn(),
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
        setReservedTop: vi.fn(),
        setAppearance: vi.fn(),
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
        setReservedTop: vi.fn(),
        setAppearance: vi.fn(),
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

    it("a roll after a change of the device look gives the still-alive engine the new look", async () => {
      const store = new DocumentStore();
      render(DiceOverlay, { context: setAppContextForTest({ documents: store }) });
      writeDice3DSettings({ color: "#112233", labelColor: "#ffffff", material: "plastic" });
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      writeDice3DSettings({ color: "#112233", labelColor: "#ffffff", material: "metal" });
      deliver(store, 2, "r2");
      await vi.advanceTimersByTimeAsync(10);
      expect(vi.mocked(DiceEngine)).toHaveBeenCalledTimes(1);
      const engine = vi.mocked(DiceEngine).mock.results[0].value as { setAppearance: ReturnType<typeof vi.fn> };
      expect(engine.setAppearance).toHaveBeenLastCalledWith({ color: "#112233", labelColor: "#ffffff", material: "metal" });
    });

    it("with no number colour chosen, each roll gets the number colour that reads on the body colour, and a chosen one is kept", async () => {
      const store = new DocumentStore();
      render(DiceOverlay, { context: setAppContextForTest({ documents: store }) });
      writeDice3DSettings({ color: "#e8e8e8", labelColor: "", material: "plastic" });
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      const engine = vi.mocked(DiceEngine).mock.results[0].value as { setAppearance: ReturnType<typeof vi.fn> };
      expect(engine.setAppearance).toHaveBeenLastCalledWith({ color: "#e8e8e8", labelColor: "#000000", material: "plastic" });
      writeDice3DSettings({ color: "#202830", labelColor: "", material: "plastic" });
      deliver(store, 2, "r2");
      await vi.advanceTimersByTimeAsync(10);
      expect(engine.setAppearance).toHaveBeenLastCalledWith({ color: "#202830", labelColor: "#ffffff", material: "plastic" });
      writeDice3DSettings({ color: "#202830", labelColor: "#ff00ff", material: "plastic" });
      deliver(store, 3, "r3");
      await vi.advanceTimersByTimeAsync(10);
      expect(engine.setAppearance).toHaveBeenLastCalledWith({ color: "#202830", labelColor: "#ff00ff", material: "plastic" });
    });

    it("tells the engine how tall the stage's control bar and the roll's banner are before a roll, and just the banner when the stage has no bar", async () => {
      const store = new DocumentStore();
      const stage = document.createElement("div");
      stage.className = "stage-host";
      const bar = document.createElement("div");
      bar.className = "stage-controls";
      bar.getBoundingClientRect = () => ({ bottom: 62 }) as DOMRect;
      stage.appendChild(bar);
      document.body.appendChild(stage);
      render(DiceOverlay, { target: stage, context: setAppContextForTest({ documents: store }) });
      deliver(store, 1, "r1");
      await vi.advanceTimersByTimeAsync(10);
      const engine = vi.mocked(DiceEngine).mock.results[0].value as { setReservedTop: ReturnType<typeof vi.fn> };
      // The roll's banner shows its formula as a caption and has no roller or target.
      const banner = bannerHeightPx({ rollId: "r1", total: 1, target: null, verdict: null, caption: "1d20", roller: null });
      expect(engine.setReservedTop).toHaveBeenLastCalledWith(62 + banner);
      bar.remove();
      deliver(store, 2, "r2");
      await vi.advanceTimersByTimeAsync(10);
      expect(engine.setReservedTop).toHaveBeenLastCalledWith(banner);
      stage.remove();
    });

    it("leaving the world with rolls waiting starts nothing new", async () => {
      const store = new DocumentStore();
      const { unmount } = render(DiceOverlay, { context: setAppContextForTest({ documents: store }) });
      for (let seq = 1; seq <= 5; seq++) deliver(store, seq, "r" + seq);
      await vi.advanceTimersByTimeAsync(10);
      const engine = vi.mocked(DiceEngine).mock.results[0].value as { throwDice: ReturnType<typeof vi.fn> };
      const thrown = engine.throwDice.mock.calls.length;
      expect(thrown).toBeLessThan(5);
      unmount();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(engine.throwDice).toHaveBeenCalledTimes(thrown);
      expect(vi.mocked(DiceEngine)).toHaveBeenCalledTimes(1);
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
