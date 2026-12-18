import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { Dice3DBridge } from "@shadowcat/ui-kit";
import { DocumentStore, type RollOutcome, type WireDocument } from "@shadowcat/core";
import DiceOverlay from "./DiceOverlay.svelte";
import { DiceEngine } from "./DiceEngine";
import { bannerHeightPx, bannerFor } from "./banner";

vi.mock("./DiceEngine", () => ({
  // A constructible mock: `DiceOverlay.svelte` calls `new DiceEngine(...)`.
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

/** An outcome with the given fields on top of a one-die roll. */
function outcome(extra: Partial<RollOutcome> = {}): RollOutcome {
  return {
    total: 21,
    records: [{ value: 18, natural: 18, kept: true, exploded: false, crit_success: false, crit_fail: false, expertise: 0, group_index: 0, symbols: [], kind: { Numeric: { min: 1, max: 20 } } }],
    crit_successes: 0, crit_fails: 0, positive_counter: 0, negative_counter: 0, symbol_counts: {}, labeled_consts: [],
    ...extra,
  };
}

/** A roll message whose single roll embed is `embed` merged over a plain one. */
function messageDoc(id: string, embed: Record<string, unknown>): WireDocument {
  return {
    id, scope: { kind: "world", world_id: "w1" }, doc_type: "message", schema_version: 1,
    name: null, source: null, owner: "u1",
    permissions: { default: "observer", users: {} } as WireDocument["permissions"],
    embedded: {}, parent_id: null,
    engine: {
      channel: "general", user_owner: "u1", kind: "roll", audience: { kind: "public" },
      content: [{ kind: "roll_embed", formula: "1d20+3", roll_id: id, outcome: outcome(), ...embed }],
    },
    system: {}, created_at: 1, updated_at: 1,
  };
}

describe("result banner", () => {
  beforeEach(() => {
    vi.mocked(DiceEngine).mockClear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  /** Mounts the overlay on a fresh store, with a member name for the roller. */
  function mount(extra: Record<string, unknown> = {}): { store: DocumentStore; container: HTMLElement } {
    const store = new DocumentStore();
    const { container } = render(DiceOverlay, {
      context: setAppContextForTest({ documents: store, members: new Map([["u1", "Ada"]]), ...extra }),
    });
    return { store, container };
  }

  /** Delivers one message document to the store. */
  function deliver(store: DocumentStore, seq: number, doc: WireDocument): void {
    store.applyCommand({ seq, world_id: "w1", author: "a", ts: 0, ops: [{ op: "create", doc }] });
  }

  it("shows the total, caption, verdict and roller once the dice are at rest", async () => {
    const { store, container } = mount();
    deliver(store, 1, messageDoc("r1", { flavor: "Stealth", outcome: outcome({ pass: true, margin: 6 }) }));
    await vi.advanceTimersByTimeAsync(10);
    const banner = container.querySelector("[data-testid=dice3d-banner]")!;
    expect(banner.querySelector(".total")?.textContent).toBe("21");
    expect(banner.querySelector(".caption")?.textContent).toBe("Stealth");
    expect(banner.classList.contains("success")).toBe(true);
    expect(banner.querySelector(".roller")).not.toBeNull();
  });

  it("shows a failure in the failure colour class", async () => {
    const { store, container } = mount();
    deliver(store, 1, messageDoc("r1", { outcome: outcome({ pass: false, margin: -3 }) }));
    await vi.advanceTimersByTimeAsync(10);
    expect(container.querySelector("[data-testid=dice3d-banner]")?.classList.contains("failure")).toBe(true);
  });

  it("shows neither verdict nor colour class for a roll without a target", async () => {
    const { store, container } = mount();
    deliver(store, 1, messageDoc("r1", {}));
    await vi.advanceTimersByTimeAsync(10);
    const banner = container.querySelector("[data-testid=dice3d-banner]")!;
    expect(banner.classList.contains("success") || banner.classList.contains("failure")).toBe(false);
    expect(banner.querySelector(".verdict")).toBeNull();
    expect(banner.querySelector(".emblem")).toBeNull();
    expect(banner.querySelector(".caption")?.textContent).toBe("1d20+3");
  });

  it("shows the target the roll's outcome carries, to any reader", async () => {
    const { store, container } = mount();
    deliver(store, 1, messageDoc("r1", { outcome: outcome({ target: 15, pass: true, margin: 6 }) }));
    await vi.advanceTimersByTimeAsync(10);
    expect(container.querySelector(".dice3d-banner .emblem-value")?.textContent).toBe("15");
  });

  it("is hidden from a screen reader and never takes a click", async () => {
    const { store, container } = mount();
    deliver(store, 1, messageDoc("r1", {}));
    await vi.advanceTimersByTimeAsync(10);
    const banner = container.querySelector("[data-testid=dice3d-banner]")!;
    expect(banner.getAttribute("aria-hidden")).toBe("true");
    expect(banner.querySelector("button, a, input")).toBeNull();
  });

  it("does not show while the dice are still tumbling", async () => {
    vi.mocked(DiceEngine).mockImplementationOnce(function () {
      return {
        init: vi.fn().mockResolvedValue(undefined),
        throwDice: vi.fn().mockReturnValue(new Promise(() => {})),
        resize: vi.fn(), setReservedTop: vi.fn(), setAppearance: vi.fn(), clearDice: vi.fn(), dispose: vi.fn(),
      };
    } as never);
    const { store, container } = mount();
    deliver(store, 1, messageDoc("r1", {}));
    await vi.advanceTimersByTimeAsync(10);
    expect(container.querySelector("[data-testid=dice3d-banner]")).toBeNull();
  });

  it("leaves with the dice after the settled hold", async () => {
    const { store, container } = mount();
    deliver(store, 1, messageDoc("r1", {}));
    await vi.advanceTimersByTimeAsync(10);
    expect(container.querySelector("[data-testid=dice3d-banner]")).not.toBeNull();
    await vi.advanceTimersByTimeAsync(2600);
    expect(container.querySelector("[data-testid=dice3d-banner]")).toBeNull();
  });

  it("leaves when the dice are dismissed with a click", async () => {
    const { store, container } = mount();
    deliver(store, 1, messageDoc("r1", {}));
    await vi.advanceTimersByTimeAsync(10);
    (container.querySelector(".dice3d-dismiss") as HTMLButtonElement).click();
    await vi.advanceTimersByTimeAsync(0);
    expect(container.querySelector("[data-testid=dice3d-banner]")).toBeNull();
  });

  it("shows the roll that came to rest last when several are on the stage", async () => {
    const { store, container } = mount();
    deliver(store, 1, messageDoc("r1", { flavor: "First", outcome: outcome({ total: 5 }) }));
    await vi.advanceTimersByTimeAsync(10);
    deliver(store, 2, messageDoc("r2", { flavor: "Second", outcome: outcome({ total: 9 }) }));
    await vi.advanceTimersByTimeAsync(10);
    expect(container.querySelectorAll("[data-testid=dice3d-banner]")).toHaveLength(1);
    expect(container.querySelector(".dice3d-banner .caption")?.textContent).toBe("Second");
    expect(container.querySelector(".dice3d-banner .total")?.textContent).toBe("9");
  });

  it("shows the new result of a recalculated roll that plays again", async () => {
    const { store, container } = mount();
    deliver(store, 1, messageDoc("r1", { outcome: outcome({ total: 5 }) }));
    await vi.advanceTimersByTimeAsync(10);
    const again = messageDoc("r1", {
      outcome: outcome({ total: 17 }),
      recalc_history: [{ previous_outcome: outcome({ total: 5 }), recalculated_by: "gm", recalculated_at: 0 }],
    });
    deliver(store, 2, again);
    await vi.advanceTimersByTimeAsync(10);
    expect(container.querySelector(".dice3d-banner .total")?.textContent).toBe("17");
  });

  it("shows no banner when 3D dice are off", async () => {
    const performance = { current: { dice3d: false, reducedMotion: false, antialias: true, renderScale: 1 } };
    const { store, container } = mount({ performance: performance as never });
    deliver(store, 1, messageDoc("r1", {}));
    await vi.advanceTimersByTimeAsync(10);
    expect(container.querySelector("[data-testid=dice3d-banner]")).toBeNull();
  });

  it("shows no banner when the engine cannot draw", async () => {
    vi.mocked(DiceEngine).mockImplementationOnce(function () {
      return {
        init: vi.fn().mockRejectedValue(new Error("no webgl")),
        throwDice: vi.fn(), resize: vi.fn(), setReservedTop: vi.fn(), setAppearance: vi.fn(), clearDice: vi.fn(), dispose: vi.fn(),
      };
    } as never);
    const { store, container } = mount();
    deliver(store, 1, messageDoc("r1", {}));
    await vi.advanceTimersByTimeAsync(10);
    expect(container.querySelector("[data-testid=dice3d-banner]")).toBeNull();
  });

  it("shows no banner for a roll withheld from this reader", async () => {
    const { store, container } = mount();
    deliver(store, 1, messageDoc("r1", { outcome: undefined, formula: undefined }));
    await vi.advanceTimersByTimeAsync(10);
    expect(container.querySelector("[data-testid=dice3d-banner]")).toBeNull();
  });

  it("with reduced motion the banner does not animate", async () => {
    const performance = { current: { dice3d: true, reducedMotion: true, antialias: true, renderScale: 1 } };
    const { store, container } = mount({ performance: performance as never });
    deliver(store, 1, messageDoc("r1", {}));
    await vi.advanceTimersByTimeAsync(10);
    expect(container.querySelector("[data-testid=dice3d-banner]")?.classList.contains("animate")).toBe(false);
  });

  it("with full motion the banner animates", async () => {
    const { store, container } = mount();
    deliver(store, 1, messageDoc("r1", {}));
    await vi.advanceTimersByTimeAsync(10);
    expect(container.querySelector("[data-testid=dice3d-banner]")?.classList.contains("animate")).toBe(true);
  });

  it("keeps the dice out from under the banner by telling the engine its height before the throw", async () => {
    const { store } = mount();
    deliver(store, 1, messageDoc("r1", { flavor: "Stealth", outcome: outcome({ pass: true, margin: 6 }) }));
    await vi.advanceTimersByTimeAsync(10);
    const engine = vi.mocked(DiceEngine).mock.results[0].value as {
      setReservedTop: ReturnType<typeof vi.fn>; throwDice: ReturnType<typeof vi.fn>;
    };
    const expected = bannerHeightPx(bannerFor({ rollId: "r1", outcome: outcome({ pass: true, margin: 6 }), flavor: "Stealth", formula: "1d20+3" }, "Ada"));
    expect(engine.setReservedTop).toHaveBeenCalledWith(expected);
    expect(Math.min(...engine.setReservedTop.mock.invocationCallOrder)).toBeLessThan(engine.throwDice.mock.invocationCallOrder[0]);
  });

  it("keeps the dice below the tallest banner of the rolls on the table, whichever roll was thrown last", async () => {
    const { store } = mount();
    const withTarget = outcome({ target: 15, pass: true, margin: 6 });
    deliver(store, 1, messageDoc("r1", { flavor: "Stealth", outcome: withTarget }));
    await vi.advanceTimersByTimeAsync(10);
    // The first roll's banner is still showing when the second roll is thrown.
    deliver(store, 2, messageDoc("r2", { outcome: outcome() }));
    await vi.advanceTimersByTimeAsync(10);
    const engine = vi.mocked(DiceEngine).mock.results[0].value as { setReservedTop: ReturnType<typeof vi.fn> };
    const tall = bannerHeightPx(bannerFor({ rollId: "r1", outcome: withTarget, flavor: "Stealth", formula: "1d20+3" }, "Ada"));
    const short = bannerHeightPx(bannerFor({ rollId: "r2", outcome: outcome(), flavor: undefined, formula: "1d20+3" }, "Ada"));
    expect(tall).toBeGreaterThan(short);
    expect(engine.setReservedTop).toHaveBeenLastCalledWith(tall);
  });

  it("shows the total of a module's roll, with no caption and no roller", async () => {
    const bridge = new Dice3DBridge();
    const { container } = mount({ dice3d: bridge });
    bridge.roll(outcome({ total: 12 }), "r-ext");
    await vi.advanceTimersByTimeAsync(10);
    const banner = container.querySelector("[data-testid=dice3d-banner]")!;
    expect(banner.querySelector(".total")?.textContent).toBe("12");
    expect(banner.querySelector(".ribbon")).toBeNull();
    expect(banner.querySelector(".roller")).toBeNull();
  });
});
