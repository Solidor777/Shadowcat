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

  it("the layout follows what fits the panel: full header with two rows, menu header with one row, else one scrolling column, live and in both directions, and the menu closes on a switch", async () => {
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
    // Other children = the rows region's 44px minimum + the 44px bottom bar + the 0px-high title,
    // with 3 gaps of 12px. The full layout needs its copy + those + one more 44px row and a gap;
    // the menu layout needs its copy + those; below that the panel scrolls as one column.
    let panelHeight = 400;
    let probeHeight = 200;
    let shortProbeHeight = 100;
    const observers = new Set<() => void>();
    class FakeResizeObserver {
      callback: () => void;
      constructor(callback: () => void) {
        this.callback = callback;
        observers.add(callback);
      }
      observe(): void {}
      disconnect(): void {
        observers.delete(this.callback);
      }
    }
    const originalObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
    const rectSpy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.classList.contains("combat-tracker")) return { height: panelHeight } as DOMRect;
      if (this.classList.contains("short-probe")) return { height: shortProbeHeight } as DOMRect;
      if (this.classList.contains("probe")) return { height: probeHeight } as DOMRect;
      if (this.classList.contains("bar")) return { height: 44 } as DOMRect;
      return { height: 0 } as DOMRect;
    });
    const realStyle = window.getComputedStyle.bind(window);
    const styleSpy = vi.spyOn(window, "getComputedStyle").mockImplementation((element: Element, pseudo?: string | null) => {
      const style = realStyle(element, pseudo);
      return new Proxy(style, {
        get(target, key) {
          if (key === "rowGap") return "12px";
          if (key === "minHeight" && element.classList.contains("body")) return "44px";
          const value = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    });
    /** Reports the changed sizes to every observer that is connected. */
    const resized = (): void => {
      for (const callback of [...observers]) callback();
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
      const isShort = (): boolean => utils.queryByLabelText("combatTracker.moreActions") !== null;
      const isColumn = (): boolean => utils.container.querySelector("section.combat-tracker")?.classList.contains("column") ?? false;
      await vi.waitFor(() => expect(utils.getByTestId("combat-tracker:delete")).toBeTruthy());
      expect(isShort()).toBe(false);
      expect(isColumn()).toBe(false);
      // The full header is 200px and the menu header 100px: 380px is the exact fit of the full
      // header with two rows, 224px the exact fit of the menu header with one row.
      for (const [next, short, column] of [
        [379, true, false],
        [380, false, false],
        [224, true, false],
        [223, true, true],
        [100, true, true],
        [1000, false, false],
        [223, true, true],
        [224, true, false],
        [380, false, false],
      ] as const) {
        panelHeight = next;
        resized();
        await vi.waitFor(() => expect(isShort()).toBe(short));
        expect(isColumn()).toBe(column);
        expect(utils.queryByTestId("combat-tracker:delete") === null).toBe(short);
      }
      // The menu header's own height decides the column: a 120px copy needs 244px.
      panelHeight = 243;
      shortProbeHeight = 120;
      resized();
      await vi.waitFor(() => expect(isColumn()).toBe(true));
      panelHeight = 244;
      resized();
      await vi.waitFor(() => expect(isColumn()).toBe(false));
      shortProbeHeight = 100;
      // The same panel height fits a wider tracker's shorter full header (150px) and not a narrow one's (200px).
      panelHeight = 340;
      probeHeight = 150;
      resized();
      await vi.waitFor(() => expect(isShort()).toBe(false));
      probeHeight = 200;
      resized();
      await vi.waitFor(() => expect(isShort()).toBe(true));
      await fireEvent.click(utils.getByLabelText("combatTracker.moreActions"));
      expect(utils.getByTestId("context-menu-item-create")).toBeTruthy();
      panelHeight = 500;
      resized();
      await vi.waitFor(() => expect(isShort()).toBe(false));
      panelHeight = 200;
      resized();
      await vi.waitFor(() => expect(isShort()).toBe(true));
      expect(isColumn()).toBe(true);
      expect(utils.queryByTestId("context-menu-item-create")).toBeNull();
    } finally {
      cleanup();
      rectSpy.mockRestore();
      styleSpy.mockRestore();
      globalThis.ResizeObserver = originalObserver;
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

  it("the root scrolls with a reserved gutter and the column layout makes the body take its natural height", () => {
    expect(combatTrackerPanelSource).toMatch(/\.combat-tracker\s*\{[^]*?overflow-y:\s*auto;\s*scrollbar-gutter:\s*stable/);
    expect(combatTrackerPanelSource).toMatch(/&\.column\s*\{[^]*?\.body\s*\{[^{}]*flex:\s*none;[^{}]*overflow:\s*visible/);
  });

  it("the icon button holds a 44px tap area on every pointer", () => {
    expect(iconButtonSource).toMatch(/min-width:\s*var\(--input-height-coarse\)/);
    expect(iconButtonSource).toMatch(/min-height:\s*var\(--input-height-coarse\)/);
  });
});
