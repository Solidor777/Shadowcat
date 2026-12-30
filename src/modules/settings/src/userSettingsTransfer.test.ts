import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  ContributionRegistry,
  HookBus,
  KeybindingsController,
  SETTINGS_SECTION_CONTRACT,
  defaultUiState,
  getUiState,
  putUiState,
  silentLogger,
  type ModuleContext,
  type ModuleManifest,
  type SettingsSectionTransfer,
} from "@shadowcat/core";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { __APP_CONTEXT_KEY__, DEFAULT_THEME_ID, buildSettingsFile, i18n, theme, type AppContext, type SettingsTransfer } from "@shadowcat/ui-kit";
import SectionProbe from "./__fixtures__/SectionProbe.svelte";
import { createUserSettingsTransfer } from "./userSettingsTransfer";
import type { SettingField } from "./registerSetting";

vi.mock("@shadowcat/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/core")>();
  return { ...actual, getUiState: vi.fn(), putUiState: vi.fn() };
});

/** The saved layout blob the fake UI-state seam starts with. */
const CURRENT_LAYOUT = { version: 1, tree: "current" };

/** The saved named layouts the fake UI-state seam starts with. */
const NAMED_LAYOUTS = { keep: { version: 1, tree: "keep" }, replace: { version: 1, tree: "old" } };

/** Everything one test needs: the adapter, the context it reads and the spies behind it. */
interface Rig {
  /** The adapter under test. */
  transfer: SettingsTransfer;
  /** The context the adapter reads. */
  ctx: AppContext;
  /** The real controller behind the keybindings slice. */
  controller: KeybindingsController;
  /** The registry the settings rows are contributed into. */
  contributions: ContributionRegistry;
  /** The live values behind the registered rows. */
  values: { flag: boolean; mode: string; look: boolean };
  /** The setter spies of the registered rows. */
  setters: { flag: ReturnType<typeof vi.fn>; mode: ReturnType<typeof vi.fn>; look: ReturnType<typeof vi.fn> };
  /** The `uiState.setPanelLayout` spy. */
  setPanelLayout: ReturnType<typeof vi.fn>;
  /** The `uiState.setNamedLayouts` spy. */
  setNamedLayouts: ReturnType<typeof vi.fn>;
  /** The `panels.resetLayout` spy. */
  resetLayout: ReturnType<typeof vi.fn>;
}

/**
 * Contributes a user-scope or world-scope settings row for a module.
 * @param contributions The registry to contribute into.
 * @param moduleId The registering module's id.
 * @param id The contribution id, which is also the row's key in a file.
 * @param field The row's value binding.
 * @param meta The category and scope the row declares.
 * @example
 * addRow(new ContributionRegistry(), "mod-a", "mod-a:flag", { kind: "toggle", get: () => false, set: () => {} });
 */
function addRow(
  contributions: ContributionRegistry,
  moduleId: string,
  id: string,
  field: SettingField,
  meta: { category?: string; scope?: "user" | "world" } = {},
): void {
  contributions.contribute(
    { id, contract: SETTINGS_SECTION_CONTRACT, component: SectionProbe, props: { field, labelKey: id }, settingsSection: { labelKey: id, ...meta } },
    { module: moduleId },
  );
}

/**
 * Builds the adapter over a real keybindings controller holding two bindings, the first rebound, a fake
 * UI-state seam, a fake panel host and three user rows plus one world row of one active module.
 * @returns The adapter and its collaborators.
 * @example
 * const { transfer } = makeRig();
 */
function makeRig(): Rig {
  const controller = new KeybindingsController(new HookBus(silentLogger), new EventTarget());
  controller.register("example", "ping", { defaultCombo: "KeyK", labelKey: "example.ping", action: () => {} });
  controller.register("example", "pong", { defaultCombo: "KeyL", labelKey: "example.pong", action: () => {} });
  controller.rebind("example", "ping", "KeyJ");
  const keybindings = {
    register: () => ({ dispose() {}, conflictsWith: null }),
    rebind: (moduleId: string, bindingId: string, combo: string | null) => controller.rebind(moduleId, bindingId, combo),
    bindingsFor: (moduleId: string) => controller.bindingsFor(moduleId),
    allBindings: () => controller.allBindings(),
    subscribe: (listener: () => void) => controller.subscribe(listener),
  } as unknown as ModuleContext["keybindings"];

  const values = { flag: false, mode: "x", look: false };
  const setters = {
    flag: vi.fn((value: boolean) => void (values.flag = value)),
    mode: vi.fn((value: string) => void (values.mode = value)),
    look: vi.fn((value: boolean) => void (values.look = value)),
  };
  const contributions = new ContributionRegistry();
  addRow(contributions, "mod-a", "mod-a:flag", { kind: "toggle", get: () => values.flag, set: setters.flag, default: true } as SettingField);
  addRow(contributions, "mod-a", "mod-a:mode", {
    kind: "select",
    get: () => values.mode,
    set: setters.mode,
    options: [
      { value: "x", labelKey: "mode.x" },
      { value: "y", labelKey: "mode.y" },
    ],
  });
  addRow(contributions, "mod-a", "mod-a:look", { kind: "toggle", get: () => values.look, set: setters.look, default: true } as SettingField, { category: "appearance" });
  addRow(contributions, "mod-a", "mod-a:world", { kind: "toggle", get: () => false, set: () => {} }, { scope: "world" });

  const setPanelLayout = vi.fn();
  const setNamedLayouts = vi.fn();
  const resetLayout = vi.fn();
  const manifests = [{ id: "mod-a", version: "1.2.0", dependencies: {}, requires: [], provides: [] } as ModuleManifest];
  const ctx = setAppContextForTest({
    contributions,
    activeModuleManifests: () => manifests,
    uiState: {
      getPanelLayout: () => CURRENT_LAYOUT,
      setPanelLayout,
      getNamedLayouts: () => NAMED_LAYOUTS,
      setNamedLayouts,
    } as unknown as AppContext["uiState"],
    panels: { resetLayout } as unknown as AppContext["panels"],
  }).get(__APP_CONTEXT_KEY__) as AppContext;
  return { transfer: createUserSettingsTransfer(ctx, keybindings), ctx, controller, contributions, values, setters, setPanelLayout, setNamedLayouts, resetLayout };
}

/**
 * Reads one binding's combo from the controller.
 * @param controller The controller to read.
 * @param bindingId The binding's id within the `example` module.
 * @returns The combo in force.
 * @example
 * comboOf(controller, "ping");
 */
function comboOf(controller: KeybindingsController, bindingId: string): string | null | undefined {
  return controller.allBindings().find((binding) => binding.moduleId === "example" && binding.bindingId === bindingId)?.combo;
}

beforeEach(() => {
  vi.mocked(getUiState).mockResolvedValue(defaultUiState());
  vi.mocked(putUiState).mockResolvedValue(undefined);
});

afterEach(() => {
  vi.clearAllMocks();
  theme.setActive(DEFAULT_THEME_ID);
  for (const id of Object.keys(theme.customThemes)) theme.deleteCustom(id);
  i18n.setLocale("en");
  i18n.removeModule("mock-mod");
});

describe("userSettingsTransfer export", () => {
  it("exports the six core keys read from the context and the keybindings slice", async () => {
    const rig = makeRig();
    const file = await rig.transfer.exportFile();
    expect(file.format).toBe("shadowcat-settings");
    expect(file.scope).toBe("user");
    expect(Object.keys(file.core).sort()).toEqual(["keybindings", "locale", "panelLayout", "panelLayouts", "performance", "theme"]);
    expect(file.core.locale).toBe("en");
    expect(file.core.theme).toEqual(theme.serialize());
    expect(file.core.keybindings).toEqual({ "example:ping": "keyj" });
    expect(file.core.performance).toEqual(rig.ctx.performance.serialize());
    expect(file.core.panelLayout).toEqual(CURRENT_LAYOUT);
    expect(file.core.panelLayouts).toEqual(NAMED_LAYOUTS);
    rig.controller.dispose();
  });

  it("exports one module entry per module with a user row, valued by field.get and versioned by the manifest", async () => {
    const rig = makeRig();
    const file = await rig.transfer.exportFile();
    expect(Object.keys(file.modules)).toEqual(["mod-a"]);
    expect(file.modules["mod-a"]).toEqual({ version: "1.2.0", values: { "mod-a:flag": false, "mod-a:mode": "x", "mod-a:look": false } });
    rig.controller.dispose();
  });

  it("exports a module slice that holds unusedSettings with the version saved there", async () => {
    vi.mocked(getUiState).mockResolvedValue({
      ...defaultUiState(),
      modules: { "mod-z": { unusedSettings: { version: "0.5.0", values: { "mod-z:flag": true } } } },
    } as never);
    const rig = makeRig();
    const file = await rig.transfer.exportFile();
    expect(file.modules["mod-z"]).toEqual({ version: "0.5.0", values: { "mod-z:flag": true } });
    rig.controller.dispose();
  });

  it("exports a section that carries a transfer under its module, valued by transfer.read", async () => {
    const rig = makeRig();
    const section = fakeSectionTransfer();
    addTransferSection(rig.contributions, "mod-a", "mod-a:ducking", section);
    const file = await rig.transfer.exportFile();
    expect(file.modules["mod-a"]!.values["mod-a:ducking"]).toEqual({ depth: 0.5 });
    rig.controller.dispose();
  });

  it("names its file shadowcat-user-settings.json", () => {
    const rig = makeRig();
    expect(rig.transfer.fileName()).toBe("shadowcat-user-settings.json");
    rig.controller.dispose();
  });
});

describe("userSettingsTransfer import", () => {
  it("writes only the keys the file holds", async () => {
    theme.setActive("slate-light");
    const rig = makeRig();
    const preset = rig.ctx.performance.preset;
    await rig.transfer.importFile(buildSettingsFile("user", { panelLayouts: { extra: { version: 1 } } }, {}));
    expect(rig.setPanelLayout).not.toHaveBeenCalled();
    expect(theme.active).toBe("slate-light");
    expect(i18n.locale).toBe("en");
    expect(rig.ctx.performance.preset).toBe(preset);
    expect(comboOf(rig.controller, "ping")).toBe("keyj");
    expect(rig.setNamedLayouts).toHaveBeenCalledTimes(1);
    rig.controller.dispose();
  });

  it("rebinds a registered binding the file names, leaves an unnamed one alone and applies no key that names no binding", async () => {
    const rig = makeRig();
    rig.controller.rebind("example", "pong", "KeyM");
    await rig.transfer.importFile(buildSettingsFile("user", { keybindings: { "example:ping": "KeyU", "ghost:none": "KeyZ" } }, {}));
    expect(comboOf(rig.controller, "ping")).toBe("keyu");
    expect(comboOf(rig.controller, "pong")).toBe("keym");
    expect(rig.controller.serializeOverrides()).toEqual({ "example:ping": "keyu", "example:pong": "keym" });
    rig.controller.dispose();
  });

  it("merges panelLayouts by name and keeps the names the file does not hold", async () => {
    const rig = makeRig();
    const file = buildSettingsFile("user", { panelLayouts: { replace: { version: 1, tree: "new" }, add: { version: 1, tree: "add" } } }, {});
    await rig.transfer.importFile(file);
    expect(rig.setNamedLayouts).toHaveBeenCalledWith({
      keep: NAMED_LAYOUTS.keep,
      replace: { version: 1, tree: "new" },
      add: { version: 1, tree: "add" },
    });
    rig.controller.dispose();
  });

  it("writes the layout, the theme, the locale and the performance preset the file holds", async () => {
    i18n.addMessages("fr", { "mock.key": "Bonjour" }, { module: "mock-mod" });
    const rig = makeRig();
    const file = buildSettingsFile(
      "user",
      { locale: "fr", theme: { active: "slate-light", custom: {} }, performance: { preset: "quality", overrides: {} }, panelLayout: { version: 2, tree: "next" } },
      {},
    );
    await rig.transfer.importFile(file);
    expect(i18n.locale).toBe("fr");
    expect(theme.active).toBe("slate-light");
    expect(rig.ctx.performance.preset).toBe("quality");
    expect(rig.setPanelLayout).toHaveBeenCalledWith({ version: 2, tree: "next" });
    rig.controller.dispose();
  });

  it("sets rows through field.set and returns the import result", async () => {
    const rig = makeRig();
    const file = buildSettingsFile("user", {}, { "mod-a": { version: "1.2.0", values: { "mod-a:flag": true, "mod-a:mode": "y" } } });
    const plan = await rig.transfer.importFile(file);
    expect(rig.setters.flag).toHaveBeenCalledWith(true);
    expect(rig.setters.mode).toHaveBeenCalledWith("y");
    expect(rig.setters.look).not.toHaveBeenCalled();
    expect(plan?.appliedCount).toBe(2);
    rig.controller.dispose();
  });

  it("skips a row whose value is invalid for its field kind", async () => {
    const rig = makeRig();
    const file = buildSettingsFile("user", {}, { "mod-a": { version: "0.9.0", values: { "mod-a:flag": "yes", "mod-a:mode": "zzz", "mod-a:look": true } } });
    const plan = await rig.transfer.importFile(file);
    expect(rig.setters.flag).not.toHaveBeenCalled();
    expect(rig.setters.mode).not.toHaveBeenCalled();
    expect(rig.setters.look).toHaveBeenCalledWith(true);
    expect(plan?.skipped).toEqual([
      { moduleId: "mod-a", key: "mod-a:flag", reason: "invalid" },
      { moduleId: "mod-a", key: "mod-a:mode", reason: "invalid" },
    ]);
    rig.controller.dispose();
  });

  it("keeps the values of a module that is not active in its own ui_state slice and lists it unused", async () => {
    const rig = makeRig();
    const file = buildSettingsFile("user", {}, { "mod-gone": { version: "3.0.0", values: { "mod-gone:flag": true } } });
    const plan = await rig.transfer.importFile(file);
    expect(putUiState).toHaveBeenCalledWith({ modules: { "mod-gone": { unusedSettings: { version: "3.0.0", values: { "mod-gone:flag": true } } } } });
    expect(plan?.unused).toEqual([{ moduleId: "mod-gone", version: "3.0.0", reason: "not-installed" }]);
    rig.controller.dispose();
  });

  it("imports a section that carries a transfer through accepts then write", async () => {
    const rig = makeRig();
    const section = fakeSectionTransfer();
    addTransferSection(rig.contributions, "mod-a", "mod-a:ducking", section);
    const value = { depth: 0.25 };
    await rig.transfer.importFile(buildSettingsFile("user", {}, { "mod-a": { version: "1.0.0", values: { "mod-a:ducking": value } } }));
    expect(section.accepts).toHaveBeenCalledWith(value);
    expect(section.write).toHaveBeenCalledWith(value);
    expect(section.accepts.mock.invocationCallOrder[0]).toBeLessThan(section.write.mock.invocationCallOrder[0]!);
    rig.controller.dispose();
  });

  it("keeps a transfer section's value in its module's slice when the module is not active", async () => {
    const rig = makeRig();
    const section = fakeSectionTransfer();
    addTransferSection(rig.contributions, "mod-t", "mod-t:ducking", section);
    const value = { depth: 0.25 };
    await rig.transfer.importFile(buildSettingsFile("user", {}, { "mod-t": { version: "2.0.0", values: { "mod-t:ducking": value } } }));
    expect(section.write).not.toHaveBeenCalled();
    expect(putUiState).toHaveBeenCalledWith({ modules: { "mod-t": { unusedSettings: { version: "2.0.0", values: { "mod-t:ducking": value } } } } });
    rig.controller.dispose();
  });
});

describe("userSettingsTransfer reset", () => {
  it("resetAll returns locale, bindings, performance, layout and rows with a default, and keeps named layouts and custom themes", async () => {
    i18n.addMessages("fr", { "mock.key": "Bonjour" }, { module: "mock-mod" });
    i18n.setLocale("fr");
    theme.saveCustom("mine", { label: "My Theme", base: "slate-dark", tokens: {} });
    theme.setActive("custom:mine");
    const rig = makeRig();
    rig.ctx.performance.setPreset("quality");
    await rig.transfer.resetAll();
    expect(i18n.locale).toBe("en");
    expect(theme.active).toBe(DEFAULT_THEME_ID);
    expect(Object.keys(theme.customThemes)).toEqual(["mine"]);
    expect(comboOf(rig.controller, "ping")).toBe("keyk");
    expect(rig.ctx.performance.preset).toBe("auto");
    expect(rig.resetLayout).toHaveBeenCalledTimes(1);
    expect(rig.setNamedLayouts).not.toHaveBeenCalled();
    expect(rig.setters.flag).toHaveBeenCalledWith(true);
    expect(rig.setters.look).toHaveBeenCalledWith(true);
    expect(rig.setters.mode).not.toHaveBeenCalled();
    rig.controller.dispose();
  });

  it("resetAll resets a section that carries a transfer through transfer.reset", async () => {
    const rig = makeRig();
    const section = fakeSectionTransfer();
    addTransferSection(rig.contributions, "mod-a", "mod-a:ducking", section);
    await rig.transfer.resetAll();
    expect(section.reset).toHaveBeenCalledTimes(1);
    rig.controller.dispose();
  });

  it("resetSection(appearance) touches only the theme and the rows registered in appearance", async () => {
    i18n.addMessages("fr", { "mock.key": "Bonjour" }, { module: "mock-mod" });
    i18n.setLocale("fr");
    theme.setActive("slate-light");
    const rig = makeRig();
    rig.ctx.performance.setPreset("quality");
    await rig.transfer.resetSection("appearance");
    expect(theme.active).toBe(DEFAULT_THEME_ID);
    expect(rig.setters.look).toHaveBeenCalledWith(true);
    expect(rig.setters.flag).not.toHaveBeenCalled();
    expect(i18n.locale).toBe("fr");
    expect(comboOf(rig.controller, "ping")).toBe("keyj");
    expect(rig.ctx.performance.preset).toBe("quality");
    expect(rig.resetLayout).not.toHaveBeenCalled();
    rig.controller.dispose();
  });

  it("canResetSection is false for account, invites, backups, server and all, and true for appearance", () => {
    const rig = makeRig();
    for (const id of ["account", "invites", "backups", "server", "all"]) expect(rig.transfer.canResetSection(id), id).toBe(false);
    expect(rig.transfer.canResetSection("appearance")).toBe(true);
    rig.controller.dispose();
  });

  it("a section that carries a transfer resets through reset() and makes its module's category resettable", async () => {
    const rig = makeRig();
    const section = fakeSectionTransfer();
    addTransferSection(rig.contributions, "mod-t", "mod-t:ducking", section);
    expect(rig.transfer.canResetSection("module:mod-t")).toBe(true);
    await rig.transfer.resetSection("module:mod-t");
    expect(section.reset).toHaveBeenCalledTimes(1);
    rig.controller.dispose();
  });
});

/** A fake section transfer: four spies, one snapshot, and an `accepts` that takes any value. */
type FakeSectionTransfer = {
  /** Returns the snapshot. */
  read: ReturnType<typeof vi.fn>;
  /** Accepts every value. */
  accepts: ReturnType<typeof vi.fn>;
  /** Records the written value. */
  write: ReturnType<typeof vi.fn>;
  /** Records the reset. */
  reset: ReturnType<typeof vi.fn>;
} & SettingsSectionTransfer;

/**
 * Builds a section transfer made of spies.
 * @returns The fake.
 * @example
 * const section = fakeSectionTransfer();
 */
function fakeSectionTransfer(): FakeSectionTransfer {
  return { read: vi.fn(() => ({ depth: 0.5 })), accepts: vi.fn(() => true), write: vi.fn(), reset: vi.fn() } as FakeSectionTransfer;
}

/**
 * Contributes a section that draws its own controls and carries a transfer.
 * @param contributions The registry to contribute into.
 * @param moduleId The registering module's id.
 * @param id The contribution id, which is also the section's key in a file.
 * @param transfer The section's transfer.
 * @example
 * addTransferSection(new ContributionRegistry(), "mod-t", "mod-t:ducking", fakeSectionTransfer());
 */
function addTransferSection(contributions: ContributionRegistry, moduleId: string, id: string, transfer: SettingsSectionTransfer): void {
  contributions.contribute(
    { id, contract: SETTINGS_SECTION_CONTRACT, component: SectionProbe, settingsSection: { labelKey: id, transfer } },
    { module: moduleId },
  );
}
