import { describe, it, expect, vi, afterEach } from "vitest";
import { render, fireEvent, cleanup } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { confirmDialog } from "@shadowcat/ui-kit";
import { DocumentStore, buildCombatDoc, newCombatEngine, type WireDocument } from "@shadowcat/core";
import CombatHeader from "./CombatHeader.svelte";
import { fakeCombatApi } from "./__fixtures__/fakeCombatApi";
import type { Row } from "./model";
import { buildChannelRegistryDoc } from "@shadowcat/core/test";

vi.mock("@shadowcat/ui-kit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/ui-kit")>();
  return { ...actual, confirmDialog: vi.fn() };
});

afterEach(() => {
  cleanup();
  vi.mocked(confirmDialog).mockReset();
});

/** A translator that keeps the parameters in its output, so a test can read the values a label is built from. */
const paramsTranslator = (key: string, params?: Record<string, string | number>): string => (params ? `${key}:${JSON.stringify(params)}` : key);

function combat(id = "c1", active = false, round = 0): WireDocument {
  const engine = newCombatEngine("scene-1");
  engine.active = active;
  engine.round = round;
  return buildCombatDoc("w1", engine, id);
}

function seeded(...docs: WireDocument[]): DocumentStore {
  const store = new DocumentStore();
  store.applyCommand({ seq: 1, world_id: "w1", author: "a", ts: 0, ops: docs.map((doc) => ({ op: "create" as const, doc })) });
  return store;
}

function actorRow(id: string, owner: string | null, initiative: number | null = null): Row {
  return {
    doc: {
      ...combat(),
      id,
      doc_type: "combatant",
      engine: { kind: { type: "actor", token_id: null, actor_id: null }, initiative, tiebreak: 0, defeated: false, group: null, resources: {} },
      owner,
    },
    kind: "actor",
    view: null,
    name: id,
    group: null,
    art: {},
  };
}

function renderHeader(opts: {
  combat: WireDocument;
  store: DocumentStore;
  role?: "gm" | "player";
  selfId?: string;
  busy?: boolean;
  rows?: Row[];
  combats?: WireDocument[];
  onPick?: (id: string) => void;
  onCreate?: () => void;
  settingsOpen?: (panel: string, section: string) => void;
  panelsOpen?: (id: string) => void;
  notify?: (m: string, level?: string) => void;
  short?: boolean;
  /** Replaces the identity translator, so a test can assert the parameters a label is built from. */
  t?: (key: string, params?: Record<string, string | number>) => string;
}) {
  const combatApi = fakeCombatApi(opts.store, { role: opts.role ?? "gm" });
  const utils = render(CombatHeader, {
    props: {
      combat: opts.combat,
      rows: opts.rows ?? [],
      busy: opts.busy ?? false,
      run: async (fn: () => Promise<void>) => {
        await fn();
      },
      notation: "1d20",
      combats: opts.combats ?? [opts.combat],
      onPick: opts.onPick ?? (() => {}),
      onCreate: opts.onCreate ?? (() => {}),
      short: opts.short ?? false,
    },
    context: setAppContextForTest({
      store: opts.store,
      documents: opts.store,
      combat: combatApi,
      role: opts.role ?? "gm",
      selfId: opts.selfId,
      notify: opts.notify as never,
      ...(opts.t ? { t: opts.t as never } : {}),
      settingsNav: opts.settingsOpen ? ({ open: opts.settingsOpen } as never) : undefined,
      panels: opts.panelsOpen ? ({ open: opts.panelsOpen } as never) : undefined,
    }),
  });
  return { ...utils, combatApi };
}

describe("CombatHeader visibility", () => {
  it("a GM sees every header control on the two rows", () => {
    const c = combat();
    const { getByTestId } = renderHeader({ combat: c, store: seeded(c) });
    for (const id of ["reset-initiative", "settings", "create", "roll-npcs", "roll-all", "sort", "delete"]) {
      expect(getByTestId("combat-tracker:" + id)).toBeTruthy();
    }
    expect(getByTestId("combat-tracker:round").textContent).toBe("combatTracker.combatRound");
  });

  it("the measuring copy is inert, hidden from assistive technology and carries no test ids or names, so it adds no second control", () => {
    const c = combat();
    const { container } = renderHeader({ combat: c, store: seeded(c) });
    const probe = container.querySelector(".probe-clip");
    expect(probe?.getAttribute("aria-hidden")).toBe("true");
    expect(probe?.hasAttribute("inert")).toBe(true);
    expect(probe?.querySelectorAll("[data-testid]").length).toBe(0);
    for (const button of Array.from(probe?.querySelectorAll("button") ?? [])) expect(button.getAttribute("aria-label")).toBe("");
    expect(probe?.querySelectorAll("button").length).toBe(container.querySelectorAll<HTMLButtonElement>("header button").length);
  });

  it("the short-layout measuring copy is inert, carries no test ids or names and holds the same buttons as the live short header", () => {
    const c = combat();
    const { container } = renderHeader({ combat: c, store: seeded(c), short: true });
    const probe = container.querySelector(".short-probe")?.closest(".probe-clip");
    expect(probe?.getAttribute("aria-hidden")).toBe("true");
    expect(probe?.hasAttribute("inert")).toBe(true);
    expect(probe?.querySelectorAll("[data-testid]").length).toBe(0);
    for (const button of Array.from(probe?.querySelectorAll("button") ?? [])) expect(button.getAttribute("aria-label")).toBe("");
    expect(probe?.querySelectorAll("button").length).toBe(container.querySelectorAll<HTMLButtonElement>("header button").length);
  });

  it("a player sees the round, the turn label, the notation field and Roll all, and nothing else", () => {
    const c = combat();
    const { container, getByTestId } = renderHeader({ combat: c, store: seeded(c), role: "player" });
    expect(Array.from(container.querySelectorAll<HTMLButtonElement>("header button")).map((b) => b.dataset.testid)).toEqual(["combat-tracker:roll-all"]);
    expect(getByTestId("combat-tracker:notation")).toBeTruthy();
    expect(getByTestId("combat-tracker:round")).toBeTruthy();
    expect(getByTestId("combat-tracker:turn")).toBeTruthy();
  });

  it("every role sees the turn label, naming the combatant whose turn it is", () => {
    const c = combat("c1", true, 1);
    (c.engine as { turn: string | null }).turn = "a";
    const own = actorRow("a", null);
    const named = renderHeader({ combat: c, store: seeded(c), role: "player", rows: [own] });
    expect(named.getByTestId("combat-tracker:turn").textContent).toBe("combatTracker.turnOf");
    cleanup();
    (c.engine as { turn: string | null }).turn = null;
    const none = renderHeader({ combat: c, store: seeded(c), role: "player", rows: [own] });
    expect(none.getByTestId("combat-tracker:turn").textContent).toBe("combatTracker.noTurn");
    cleanup();
    (c.engine as { turn: string | null }).turn = "a";
    const gm = renderHeader({ combat: c, store: seeded(c), rows: [own] });
    expect(gm.getByTestId("combat-tracker:turn").textContent).toBe("combatTracker.turnOf");
    cleanup();
    (c.engine as { turn: string | null }).turn = null;
    const gmNone = renderHeader({ combat: c, store: seeded(c), rows: [] });
    expect(gmNone.getByTestId("combat-tracker:turn").textContent).toBe("combatTracker.noTurn");
  });

  it("a player with one encounter has no empty first control line, and a player with several has the switcher line", () => {
    const a = combat("a");
    const b = combat("b");
    const one = renderHeader({ combat: a, store: seeded(a), role: "player", combats: [a] });
    expect(one.container.querySelectorAll("header .line").length).toBe(2);
    cleanup();
    const several = renderHeader({ combat: a, store: seeded(a, b), role: "player", combats: [a, b] });
    expect(several.container.querySelectorAll("header .line").length).toBe(3);
    cleanup();
    const gm = renderHeader({ combat: a, store: seeded(a), combats: [a] });
    expect(gm.container.querySelectorAll("header .line").length).toBe(3);
  });

  it("a player's Roll all rolls only their own combatants with the shared notation", async () => {
    const c = combat();
    const registry = buildChannelRegistryDoc("w1", { general: { name: "General" } });
    const { getByTestId, combatApi } = renderHeader({
      combat: c,
      store: seeded(c, registry),
      role: "player",
      selfId: "self",
      rows: [actorRow("mine", "self"), actorRow("other", "u2"), actorRow("npc", null)],
    });
    await fireEvent.click(getByTestId("combat-tracker:roll-all"));
    expect(combatApi.calls.roll).toEqual([["c1", "general", [{ combatant_id: "mine", notation: "1d20" }]]]);
  });

  it("delete is offered to a GM while the combat is running, and to no player", () => {
    const c = combat("c1", true, 1);
    const gm = renderHeader({ combat: c, store: seeded(c) });
    expect(gm.getByTestId("combat-tracker:delete")).toBeTruthy();
    cleanup();
    const player = renderHeader({ combat: c, store: seeded(c), role: "player" });
    expect(player.queryByTestId("combat-tracker:delete")).toBeNull();
  });

  it("a GM edits the initiative notation and every roll uses it", async () => {
    const c = combat();
    const registry = buildChannelRegistryDoc("w1", { general: { name: "General" } });
    const { getByTestId, combatApi } = renderHeader({ combat: c, store: seeded(c, registry), rows: [actorRow("npc", null)] });
    await fireEvent.input(getByTestId("combat-tracker:notation"), { target: { value: "1d20+3" } });
    await fireEvent.click(getByTestId("combat-tracker:roll-npcs"));
    expect(combatApi.calls.roll).toEqual([["c1", "general", [{ combatant_id: "npc", notation: "1d20+3" }]]]);
  });

  it("a player edits the initiative notation and their rolls use it", async () => {
    const c = combat();
    const registry = buildChannelRegistryDoc("w1", { general: { name: "General" } });
    const { getByTestId, combatApi } = renderHeader({
      combat: c,
      store: seeded(c, registry),
      role: "player",
      selfId: "self",
      rows: [actorRow("mine", "self")],
    });
    await fireEvent.input(getByTestId("combat-tracker:notation"), { target: { value: "1d20+2" } });
    await fireEvent.click(getByTestId("combat-tracker:roll-all"));
    expect(combatApi.calls.roll).toEqual([["c1", "general", [{ combatant_id: "mine", notation: "1d20+2" }]]]);
  });

  it("every header button is an icon with an accessible name", () => {
    const c = combat();
    const { container } = renderHeader({ combat: c, store: seeded(c) });
    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>("header button"));
    expect(buttons.length).toBeGreaterThan(0);
    for (const b of buttons) expect(b.getAttribute("aria-label")).toBeTruthy();
  });

  it("busy disables every intent control but not Tracker configuration", () => {
    const c = combat();
    const { container } = renderHeader({ combat: c, store: seeded(c), busy: true });
    for (const b of Array.from(container.querySelectorAll<HTMLButtonElement>("header button")) as HTMLButtonElement[]) {
      expect(b.disabled).toBe(b.dataset.testid !== "combat-tracker:settings");
    }
  });
});

describe("CombatHeader encounter switcher", () => {
  it("is hidden with one encounter, in both the full and the short layout", () => {
    const c = combat();
    for (const short of [false, true]) {
      const { queryByTestId, queryByRole } = renderHeader({ combat: c, store: seeded(c), short });
      expect(queryByTestId("combat-tracker:encounter")).toBeNull();
      expect(queryByTestId("combat-tracker:encounter-prev")).toBeNull();
      expect(queryByTestId("combat-tracker:encounter-next")).toBeNull();
      expect(queryByRole("group")).toBeNull();
      cleanup();
    }
  });

  it("shows the position without the word Encounter and names it 'Encounter n of m' for assistive technology and hover", () => {
    const a = combat("a");
    const b = combat("b");
    const { getByTestId, getByRole } = renderHeader({ combat: b, store: seeded(a, b), combats: [a, b], t: paramsTranslator });
    expect(getByTestId("combat-tracker:encounter").textContent).toBe('combatTracker.encounterPosition:{"n":2,"m":2}');
    const group = getByRole("group");
    expect(group.getAttribute("aria-label")).toBe('combatTracker.encounter:{"n":2,"m":2}');
    expect(group.getAttribute("title")).toBe('combatTracker.encounter:{"n":2,"m":2}');
    expect(group.contains(getByTestId("combat-tracker:encounter"))).toBe(true);
  });

  it("previous and next pick the neighbouring encounter, and stop at the ends", async () => {
    const a = combat("a");
    const b = combat("b");
    const c = combat("c");
    const onPick = vi.fn();
    const { getByTestId } = renderHeader({ combat: b, store: seeded(a, b, c), combats: [a, b, c], onPick });
    await fireEvent.click(getByTestId("combat-tracker:encounter-prev"));
    await fireEvent.click(getByTestId("combat-tracker:encounter-next"));
    expect(onPick.mock.calls).toEqual([["a"], ["c"]]);
    cleanup();
    const first = renderHeader({ combat: a, store: seeded(a, b, c), combats: [a, b, c] });
    expect((first.getByTestId("combat-tracker:encounter-prev") as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    const last = renderHeader({ combat: c, store: seeded(a, b, c), combats: [a, b, c] });
    expect((last.getByTestId("combat-tracker:encounter-next") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("CombatHeader encounter arrows for a player", () => {
  it("a player gets the arrows with several encounters, as the encounter picker showed before", () => {
    const a = combat("a");
    const b = combat("b");
    const { getByTestId } = renderHeader({ combat: a, store: seeded(a, b), combats: [a, b], role: "player" });
    expect(getByTestId("combat-tracker:encounter-next")).toBeTruthy();
  });
});

describe("CombatHeader actions", () => {
  it("Create encounter calls onCreate", async () => {
    const c = combat();
    const onCreate = vi.fn();
    const { getByTestId } = renderHeader({ combat: c, store: seeded(c), onCreate });
    await fireEvent.click(getByTestId("combat-tracker:create"));
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it("Tracker configuration opens the game-settings panel on its combat section", async () => {
    const c = combat();
    const settingsOpen = vi.fn();
    const panelsOpen = vi.fn();
    const { getByTestId } = renderHeader({ combat: c, store: seeded(c), settingsOpen, panelsOpen });
    await fireEvent.click(getByTestId("combat-tracker:settings"));
    expect(settingsOpen).toHaveBeenCalledWith("game-settings:panel", "combat");
    expect(panelsOpen).toHaveBeenCalledWith("game-settings:panel");
  });

  it("Reset initiative clears every row's initiative once confirmed, and nothing when declined", async () => {
    const c = combat();
    const rows = [actorRow("a", null, 12), actorRow("b", "u1", 4)];
    vi.mocked(confirmDialog).mockResolvedValue(false);
    const declined = renderHeader({ combat: c, store: seeded(c), rows });
    await fireEvent.click(declined.getByTestId("combat-tracker:reset-initiative"));
    await vi.waitFor(() => expect(confirmDialog).toHaveBeenCalled());
    expect(declined.combatApi.calls.clearInitiative).toBeUndefined();
    cleanup();
    vi.mocked(confirmDialog).mockResolvedValue(true);
    const accepted = renderHeader({ combat: c, store: seeded(c), rows });
    await fireEvent.click(accepted.getByTestId("combat-tracker:reset-initiative"));
    await vi.waitFor(() => expect(accepted.combatApi.calls.clearInitiative).toEqual([["c1", ["a", "b"]]]));
  });

  it("Delete encounter deletes only once confirmed", async () => {
    const c = combat();
    vi.mocked(confirmDialog).mockResolvedValue(false);
    const declined = renderHeader({ combat: c, store: seeded(c) });
    await fireEvent.click(declined.getByTestId("combat-tracker:delete"));
    await vi.waitFor(() => expect(confirmDialog).toHaveBeenCalled());
    expect(declined.combatApi.calls.deleteCombat).toBeUndefined();
    cleanup();
    vi.mocked(confirmDialog).mockResolvedValue(true);
    const accepted = renderHeader({ combat: c, store: seeded(c) });
    await fireEvent.click(accepted.getByTestId("combat-tracker:delete"));
    await vi.waitFor(() => expect(accepted.combatApi.calls.deleteCombat).toEqual([["c1"]]));
  });

  it("Delete encounter on a started combat ends it, which runs the combat-end cleanup, instead of deleting the document", async () => {
    const c = combat("c1", true, 1);
    (c.engine as { turn: string | null }).turn = "a";
    vi.mocked(confirmDialog).mockResolvedValue(true);
    const { getByTestId, combatApi } = renderHeader({ combat: c, store: seeded(c) });
    await fireEvent.click(getByTestId("combat-tracker:delete"));
    await vi.waitFor(() => expect(combatApi.calls.end).toEqual([["c1"]]));
    expect(combatApi.calls.deleteCombat).toBeUndefined();
    expect(vi.mocked(confirmDialog).mock.lastCall?.[1].messageKey).toBe("combatTracker.endBody");
  });

  it("a right click on the header offers the encounter's Delete, to no player", async () => {
    const c = combat();
    vi.mocked(confirmDialog).mockResolvedValue(true);
    const gm = renderHeader({ combat: c, store: seeded(c) });
    await fireEvent.contextMenu(gm.container.querySelector("header")!);
    await fireEvent.click(gm.getByTestId("context-menu-item-delete"));
    await vi.waitFor(() => expect(gm.combatApi.calls.deleteCombat).toEqual([["c1"]]));
    cleanup();
    const player = renderHeader({ combat: c, store: seeded(c), role: "player" });
    await fireEvent.contextMenu(player.container.querySelector("header")!);
    expect(player.queryByTestId("context-menu")).toBeNull();
  });

  it("Sort calls CombatApi.sort", async () => {
    const c = combat();
    const { getByTestId, combatApi } = renderHeader({ combat: c, store: seeded(c) });
    await fireEvent.click(getByTestId("combat-tracker:sort"));
    expect(combatApi.calls.sort).toEqual([["c1"]]);
  });
});

describe("CombatHeader rolls", () => {
  const registry = () => buildChannelRegistryDoc("w1", { general: { name: "General" } });

  it("Roll all combatants rolls every combatant without an initiative, NPC or not", async () => {
    const c = combat();
    const rows = [actorRow("npc", null), actorRow("pc", "u1"), actorRow("done", null, 3)];
    const { getByTestId, combatApi } = renderHeader({ combat: c, store: seeded(c, registry()), rows });
    await fireEvent.click(getByTestId("combat-tracker:roll-all"));
    expect(combatApi.calls.roll).toEqual([
      ["c1", "general", [{ combatant_id: "npc", notation: "1d20" }, { combatant_id: "pc", notation: "1d20" }]],
    ]);
  });

  it("Roll NPCs rolls only combatants no player owns", async () => {
    const c = combat();
    const rows = [actorRow("npc", null), actorRow("pc", "u1")];
    const { getByTestId, combatApi } = renderHeader({ combat: c, store: seeded(c, registry()), rows });
    await fireEvent.click(getByTestId("combat-tracker:roll-npcs"));
    expect(combatApi.calls.roll).toEqual([["c1", "general", [{ combatant_id: "npc", notation: "1d20" }]]]);
  });

  it("a roll button notifies instead of rolling when no channel is configured", async () => {
    const c = combat();
    const notify = vi.fn(() => ({ dismiss() {} }));
    const { getByTestId, combatApi } = renderHeader({ combat: c, store: seeded(c), rows: [actorRow("npc", null)], notify });
    await fireEvent.click(getByTestId("combat-tracker:roll-npcs"));
    expect(combatApi.calls.roll).toBeUndefined();
    expect(notify).toHaveBeenCalledWith("combatTracker.noChannel", "warning");
  });
});

describe("CombatHeader on a short panel", () => {
  const registry = () =>
    buildChannelRegistryDoc("w1", { general: { name: "General" } });
  // In the order the menu lists them.
  const MOVED = [
    "roll-npcs",
    "sort",
    "reset-initiative",
    "create",
    "settings",
    "delete",
  ];

  /** Opens the More actions menu. */
  async function openMenu(
    utils: ReturnType<typeof renderHeader>,
  ): Promise<void> {
    await fireEvent.click(utils.getByLabelText("combatTracker.moreActions"));
  }

  it("keeps the switcher, the round and Roll all as buttons and moves the rest into one menu button", () => {
    const c = combat();
    const a = combat("a");
    const utils = renderHeader({
      combat: c,
      store: seeded(c, a),
      combats: [c, a],
      short: true,
    });
    for (const id of MOVED)
      expect(utils.queryByTestId("combat-tracker:" + id)).toBeNull();
    for (const id of ["roll-all", "encounter-next", "encounter", "round"])
      expect(utils.getByTestId("combat-tracker:" + id)).toBeTruthy();
    expect(
      utils
        .getByLabelText("combatTracker.moreActions")
        .getAttribute("aria-haspopup"),
    ).toBe("menu");
  });

  it("offers every moved control as a menu entry, with delete drawn as danger", async () => {
    const c = combat();
    const utils = renderHeader({ combat: c, store: seeded(c), short: true });
    await openMenu(utils);
    for (const id of MOVED)
      expect(utils.getByTestId("context-menu-item-" + id)).toBeTruthy();
    expect(utils.getByTestId("context-menu-item-delete").className).toMatch(
      /danger/,
    );
  });

  it("names and gates each menu entry as its full-header button", async () => {
    // The button's name is its i18n key (the test context's translator echoes keys); the menu
    // translates through the real catalog, so each entry carries the English text of that key.
    const NAMES: Record<string, [string, string]> = {
      "reset-initiative": ["combatTracker.resetInitiative", "Reset initiative"],
      settings: ["combatTracker.settings", "Tracker configuration"],
      create: ["combatTracker.createEncounter", "Create encounter"],
      "roll-npcs": ["combatTracker.rollNpcs", "Roll NPCs"],
      sort: ["combatTracker.sort", "Sort"],
      delete: ["combatTracker.delete", "Delete encounter"],
    };
    const c = combat();
    const full = renderHeader({ combat: c, store: seeded(c), busy: true });
    const buttons = MOVED.map((id) => full.getByTestId("combat-tracker:" + id) as HTMLButtonElement);
    cleanup();
    const utils = renderHeader({ combat: c, store: seeded(c), busy: true, short: true });
    await openMenu(utils);
    MOVED.forEach((id, i) => {
      const entry = utils.getByTestId("context-menu-item-" + id) as HTMLButtonElement;
      expect(buttons[i].getAttribute("aria-label"), id).toBe(NAMES[id][0]);
      expect(entry.textContent, id).toBe(NAMES[id][1]);
      expect(entry.disabled, id).toBe(buttons[i].disabled);
    });
  });

  it("lists the entries in the agreed order and divides them into three groups, Delete last", async () => {
    const c = combat();
    const utils = renderHeader({ combat: c, store: seeded(c), short: true });
    await openMenu(utils);
    const menuEl = utils.getByTestId("context-menu");
    const sequence = Array.from(menuEl.children).map((el) => (el.getAttribute("role") === "separator" ? "|" : el.getAttribute("data-testid")?.replace("context-menu-item-", "")));
    expect(sequence).toEqual(["roll-npcs", "sort", "reset-initiative", "|", "create", "settings", "|", "back-up", "restore", "delete"]);
  });

  it("runs each entry's action", async () => {
    const c = combat();
    const onCreate = vi.fn();
    const settingsOpen = vi.fn();
    const panelsOpen = vi.fn();
    const rows = [actorRow("npc", null)];
    const utils = renderHeader({
      combat: c,
      store: seeded(c, registry()),
      rows,
      short: true,
      onCreate,
      settingsOpen,
      panelsOpen,
    });
    await openMenu(utils);
    await fireEvent.click(utils.getByTestId("context-menu-item-create"));
    expect(onCreate).toHaveBeenCalledTimes(1);
    await openMenu(utils);
    await fireEvent.click(utils.getByTestId("context-menu-item-settings"));
    expect(settingsOpen).toHaveBeenCalledWith("game-settings:panel", "combat");
    expect(panelsOpen).toHaveBeenCalledWith("game-settings:panel");
    await openMenu(utils);
    await fireEvent.click(utils.getByTestId("context-menu-item-roll-npcs"));
    expect(utils.combatApi.calls.roll).toEqual([
      ["c1", "general", [{ combatant_id: "npc", notation: "1d20" }]],
    ]);
    await openMenu(utils);
    await fireEvent.click(utils.getByTestId("context-menu-item-sort"));
    expect(utils.combatApi.calls.sort).toEqual([["c1"]]);
  });

  it("keeps the confirmation on Delete and on Reset initiative", async () => {
    const c = combat();
    vi.mocked(confirmDialog).mockResolvedValue(false);
    const utils = renderHeader({
      combat: c,
      store: seeded(c),
      rows: [actorRow("a", null, 3)],
      short: true,
    });
    await openMenu(utils);
    await fireEvent.click(utils.getByTestId("context-menu-item-delete"));
    await vi.waitFor(() => expect(confirmDialog).toHaveBeenCalledTimes(1));
    await openMenu(utils);
    await fireEvent.click(
      utils.getByTestId("context-menu-item-reset-initiative"),
    );
    await vi.waitFor(() => expect(confirmDialog).toHaveBeenCalledTimes(2));
    expect(utils.combatApi.calls.deleteCombat).toBeUndefined();
    expect(utils.combatApi.calls.clearInitiative).toBeUndefined();
  });

  it("disables every entry but Tracker configuration while busy", async () => {
    const c = combat();
    const utils = renderHeader({
      combat: c,
      store: seeded(c),
      busy: true,
      short: true,
    });
    await openMenu(utils);
    for (const id of MOVED) {
      expect(
        (utils.getByTestId("context-menu-item-" + id) as HTMLButtonElement)
          .disabled,
        id,
      ).toBe(id !== "settings");
    }
  });

  it("gives a player Roll all and no menu button", () => {
    const c = combat();
    const utils = renderHeader({
      combat: c,
      store: seeded(c),
      role: "player",
      short: true,
    });
    expect(
      Array.from(utils.container.querySelectorAll<HTMLButtonElement>("header button")).map(
        (b) => b.dataset.testid,
      ),
    ).toEqual(["combat-tracker:roll-all"]);
    expect(utils.queryByLabelText("combatTracker.moreActions")).toBeNull();
  });

  it("a tall panel has no menu button", () => {
    const c = combat();
    const utils = renderHeader({ combat: c, store: seeded(c) });
    expect(utils.queryByLabelText("combatTracker.moreActions")).toBeNull();
  });
});

describe("CombatHeader turn label", () => {
  const LONG = "Captain Aurelia Vandermeer of the Third Harbour Watch";

  it("holds the whole turn name in the page and on its title", () => {
    const engine = newCombatEngine("scene-1");
    engine.active = true;
    engine.turn = "row-1";
    const c = buildCombatDoc("w1", engine, "c1");
    const row = { ...actorRow("row-1", null), name: LONG };
    const { getByTestId } = renderHeader({ combat: c, store: seeded(c), rows: [row], t: paramsTranslator });
    const label = getByTestId("combat-tracker:turn");
    const expected = `combatTracker.turnOf:{"name":"${LONG}"}`;
    expect(label.textContent).toBe(expected);
    expect(label.getAttribute("title")).toBe(expected);
  });
});
