import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup } from "@testing-library/svelte";
import combatTrackerPanelSource from "./CombatTrackerPanel.svelte?raw";
import iconButtonSource from "./IconButton.svelte?raw";
import combatHeaderSource from "./CombatHeader.svelte?raw";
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

const { render } = await import("@testing-library/svelte");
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

  it("the body keeps one 44px row, and the panel is the size container the header's short-dock query reads", () => {
    expect(combatTrackerPanelSource).toMatch(/\.body\s*\{[^{}]*min-height:\s*var\(--input-height-coarse\)/);
    expect(combatTrackerPanelSource).toMatch(/container:\s*combat-tracker\s*\/\s*size/);
  });

  it("a short panel packs the header's control lines into one wrapping flow, keeping the turn line on its own row", () => {
    const query = combatHeaderSource.match(/@container combat-tracker \(max-height:\s*[\d.]+rem\)\s*\{([\s\S]*?)\n {2}\}\n/)?.[1] ?? "";
    expect(query).toMatch(/header\s*\{[^{}]*flex-flow:\s*row wrap/);
    expect(query).toMatch(/\.line,\s*\.slot,\s*\.switcher\s*\{[^{}]*display:\s*contents/);
    expect(query).toMatch(/\.round\s*\{[^{}]*max-width:\s*3rem/);
    expect(query).toMatch(/\.switcher > span\s*\{[^{}]*max-width:\s*6em/);
    expect(query).toMatch(/\.meta\s*\{[^{}]*display:\s*grid;[^{}]*flex:\s*1 1 100%/);
  });

  it("the icon button holds a 44px tap area on every pointer", () => {
    expect(iconButtonSource).toMatch(/min-width:\s*var\(--input-height-coarse\)/);
    expect(iconButtonSource).toMatch(/min-height:\s*var\(--input-height-coarse\)/);
  });
});
