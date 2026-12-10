import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup } from "@testing-library/svelte";
import combatTrackerPanelSource from "./CombatTrackerPanel.svelte?raw";
import iconButtonSource from "./IconButton.svelte?raw";
import combatantRowSource from "./CombatantRow.svelte?raw";

/** Minimal fake `MediaQueryList` (mirrors `PanelHost.test.ts`'s own) so `sizeClass()`'s
 * `(min-width: 48rem)` query is deterministic under jsdom, which has no real `matchMedia`. Must
 * be stubbed before any static import of `@shadowcat/ui-kit` (including transitively, via the
 * component under test), since `sizeClass()`'s module reads `matchMedia` once at module load. */
class FakeMediaQueryList {
  matches: boolean;
  constructor(matches: boolean) {
    this.matches = matches;
  }
  addEventListener(): void {}
  removeEventListener(): void {}
}
const mql = new FakeMediaQueryList(false); // start compact (query does not match)
vi.stubGlobal("matchMedia", () => mql);

const { render, fireEvent } = await import("@testing-library/svelte");
const { setAppContextForTest } = await import("@shadowcat/ui-kit/test");
const { DocumentStore, buildCombatDoc, buildCombatantDoc, newCombatEngine } = await import("@shadowcat/core");
const { default: CombatTrackerPanel } = await import("./CombatTrackerPanel.svelte");
const { TurnBadge } = await import("./turnBadge");
const { fakeCombatApi } = await import("./__fixtures__/fakeCombatApi");
import type { CombatantEngine } from "@shadowcat/core";

afterEach(() => cleanup());

// The source-regex tests below pin the declarations; the scroll-fade e2e spec proves the rendered layout.
describe("CombatTrackerPanel compact sizing", () => {
  it("applies the compact class to the panel and rows under a narrow viewport", () => {
    const store = new DocumentStore();
    const combatEngine = newCombatEngine("scene-1");
    combatEngine.active = true;
    const combat = buildCombatDoc("w1", combatEngine, "c1");
    const combatantEngine: CombatantEngine = { kind: { type: "actor", token_id: null, actor_id: null }, initiative: null, tiebreak: 0, defeated: false, group: null, resources: {} };
    (combat.engine as { order: string[] }).order = ["a"];
    const combatant = buildCombatantDoc("w1", "c1", combatantEngine, { id: "a", name: "a" });
    store.applyCommand({ seq: 1, world_id: "w1", author: "x", ts: 0, ops: [{ op: "create", doc: combat }, { op: "create", doc: combatant }] });
    const combatApi = fakeCombatApi(store, { role: "gm" });
    const { container } = render(CombatTrackerPanel, {
      props: { badge: new TurnBadge() },
      context: setAppContextForTest({ store, documents: store, combat: combatApi, viewedSceneId: "scene-1", role: "gm" }),
    });
    expect(container.querySelector("section.combat-tracker.compact")).toBeTruthy();
    expect(container.querySelector("header .icon-button")).toBeTruthy();
    expect(container.querySelector(".row.compact")).toBeTruthy();
  });

  it("the header follows the panel's height live: a panel shorter than 19.75rem gets the More actions menu, and the menu closes on a switch", async () => {
    const store = new DocumentStore();
    const combatEngine = newCombatEngine("scene-1");
    combatEngine.active = true;
    const combat = buildCombatDoc("w1", combatEngine, "c1");
    store.applyCommand({
      seq: 1,
      world_id: "w1",
      author: "x",
      ts: 0,
      ops: [{ op: "create", doc: combat }],
    });
    let height = 400;
    const observed: Array<() => void> = [];
    class FakeResizeObserver {
      constructor(callback: () => void) {
        observed.push(callback);
      }
      observe(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const spy = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(() => ({ height }) as DOMRect);
    /** Reports the new panel height to every observer the panel registered. */
    const resizeTo = (next: number): void => {
      height = next;
      for (const callback of observed) callback();
    };
    try {
      const utils = render(CombatTrackerPanel, {
        props: { badge: new TurnBadge() },
        context: setAppContextForTest({
          store,
          documents: store,
          combat: fakeCombatApi(store, { role: "gm" }),
          viewedSceneId: "scene-1",
          role: "gm",
        }),
      });
      const isShort = (): boolean =>
        utils.queryByLabelText("combatTracker.moreActions") !== null;
      await vi.waitFor(() => expect(utils.getByTestId("combat-tracker:delete")).toBeTruthy());
      expect(isShort()).toBe(false);
      for (const [next, short] of [
        [315, true],
        [316, false],
        [100, true],
        [1000, false],
      ] as const) {
        resizeTo(next);
        await vi.waitFor(() => expect(isShort()).toBe(short));
        expect(utils.queryByTestId("combat-tracker:delete") === null).toBe(short);
      }
      resizeTo(200);
      await vi.waitFor(() => expect(isShort()).toBe(true));
      await fireEvent.click(utils.getByLabelText("combatTracker.moreActions"));
      expect(utils.getByTestId("context-menu-item-create")).toBeTruthy();
      resizeTo(500);
      await vi.waitFor(() => expect(isShort()).toBe(false));
      resizeTo(200);
      await vi.waitFor(() => expect(isShort()).toBe(true));
      expect(utils.queryByTestId("context-menu-item-create")).toBeNull();
    } finally {
      spy.mockRestore();
      Reflect.deleteProperty(globalThis, "ResizeObserver");
    }
  });

  it("every button/input carries the 44px coarse-target rule in the compact branch of each component's own styles", () => {
    for (const source of [combatTrackerPanelSource, combatantRowSource]) {
      const ruleMatch = source.match(/&\.compact\s*\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/);
      expect(ruleMatch, source.slice(0, 40)).toBeTruthy();
      expect(ruleMatch?.[1]).toMatch(/min-height:\s*44px/);
    }
  });

  it("the row is a wrapping flex whose identity column takes the first line", () => {
    const rowDeclarations = combatantRowSource.match(/\n {2}\.row\s*\{([^{}]*)\{/)?.[1] ?? "";
    expect(rowDeclarations).toMatch(/display:\s*flex/);
    expect(rowDeclarations).toMatch(/flex-wrap:\s*wrap/);
    expect(combatantRowSource).toMatch(/\.identity\s*\{[^{}]*flex:\s*1 1 8em;[^{}]*min-width:\s*0/);
  });

  it("the 32px floor of the rows sits inside a fine-pointer query, so the global coarse rule sets the touch size", () => {
    for (const source of [combatantRowSource]) {
      const fine = source.match(/@media \(pointer: fine\)\s*\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/);
      expect(fine, source.slice(0, 40)).toBeTruthy();
      expect(fine?.[1]).toMatch(/min-height:\s*32px/);
      expect(source.replace(fine![0], "")).not.toMatch(/min-height:\s*32px/);
    }
  });

  it("the row's no-select rule is overridden for its inputs so WebKit can type into the number boxes", () => {
    expect(combatantRowSource).toMatch(/\n {4}input\s*\{[^{}]*-webkit-user-select:\s*text;[^{}]*user-select:\s*text/);
  });

  it("the body keeps one 44px row", () => {
    expect(combatTrackerPanelSource).toMatch(/\.body\s*\{[^{}]*min-height:\s*var\(--input-height-coarse\)/);
  });

  it("the icon button holds a 44px tap area on every pointer", () => {
    expect(iconButtonSource).toMatch(/min-width:\s*var\(--input-height-coarse\)/);
    expect(iconButtonSource).toMatch(/min-height:\s*var\(--input-height-coarse\)/);
  });
});
