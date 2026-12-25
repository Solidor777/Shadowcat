import { SETTINGS_SECTION_CONTRACT, getUiState, putUiState, type Contribution, type ModuleContext, type PerformancePreset, type SettingsSectionTransfer } from "@shadowcat/core";
import {
  DEFAULT_THEME_ID,
  i18n,
  locales,
  planImport,
  theme,
  buildSettingsFile,
  type AppContext,
  type ImportPlan,
  type InstalledModule,
  type SettingsFile,
  type SettingsTransfer,
} from "@shadowcat/ui-kit";
import type { SettingField } from "./registerSetting";

/** The built-in category page ids a row's `settingsSection.category` may name; any other row joins its module's own page. */
const BUILTIN_CATEGORIES: ReadonlySet<string> = new Set(["general", "appearance", "performance", "account", "keys", "invites", "agents", "backups", "server"]);

/** The performance presets a file may name. */
const PERFORMANCE_PRESETS: readonly PerformancePreset[] = ["auto", "mobile", "balanced", "quality", "custom"];

/** One registered user-scope row or transfer-carrying section. */
interface TransferEntry {
  /** The registering module's id. */
  moduleId: string;
  /** The contribution id, which is the entry's key in a file. */
  id: string;
  /** The category page the entry sits on, resolved as the settings layout resolves it. */
  category: string;
  /** The row's value binding, when the entry is a row. */
  field?: SettingField;
  /** The section's transfer, when the entry draws its own controls. */
  transfer?: SettingsSectionTransfer;
}

/**
 * Whether a contribution prop is a settings row's value binding.
 * @param value The `props.field` value.
 * @returns `true` when it is a `SettingField`.
 * @example
 * isField({ kind: "toggle", get: () => true, set: () => {} });
 */
function isField(value: unknown): value is SettingField {
  const field = value as Partial<Record<"kind" | "get" | "set", unknown>> | null;
  return typeof field === "object" && field !== null && typeof field.get === "function" && typeof field.set === "function" && ["toggle", "select", "text"].includes(field.kind as string);
}

/**
 * Whether a value is a plain object.
 * @param value The value to test.
 * @returns `true` for a non-null, non-array object.
 * @example
 * isObject({});
 */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether a registered field accepts a value.
 * @param field The field.
 * @param value The candidate value.
 * @returns `true` for a boolean on a toggle, one of the options on a select, a string on a text field.
 * @example
 * fieldAccepts({ kind: "toggle", get: () => true, set: () => {} }, false);
 */
function fieldAccepts(field: SettingField, value: unknown): boolean {
  if (field.kind === "toggle") return typeof value === "boolean";
  if (field.kind === "select") return field.options.some((option) => option.value === value);
  return typeof value === "string";
}

/**
 * Whether a value is a keybinding override record.
 * @param value The candidate.
 * @returns `true` for an object whose values are strings or `null`.
 * @example
 * isKeybindingRecord({ "mod:bind": "KeyK" });
 */
function isKeybindingRecord(value: unknown): value is Record<string, string | null> {
  return isObject(value) && Object.values(value).every((combo) => combo === null || typeof combo === "string");
}

/**
 * Builds the user-settings transfer: export, import and reset over the settings the Settings panel shows plus the panel layouts.
 * @param ctx The app context.
 * @param keybindings The settings module's own keybindings slice; it offers `allBindings` and `rebind` only.
 * @returns The transfer.
 * @example
 * const transfer = createUserSettingsTransfer(ctx, keybindings);
 */
export function createUserSettingsTransfer(ctx: AppContext, keybindings: ModuleContext["keybindings"]): SettingsTransfer {
  /**
   * Lists the registered user-scope rows and transfer-carrying sections.
   * @returns The entries in display order.
   * @example
   * entries();
   */
  const entries = (): TransferEntry[] => {
    const result: TransferEntry[] = [];
    for (const { contribution, module } of ctx.contributions.entriesFor(SETTINGS_SECTION_CONTRACT)) {
      const meta = (contribution as Contribution).settingsSection;
      if ((meta?.scope ?? "user") !== "user") continue;
      const field = (contribution.props as Partial<Record<"field", unknown>> | undefined)?.field;
      const transfer = meta?.transfer;
      if (!isField(field) && transfer === undefined) continue;
      const moduleId = module ?? "";
      const category = meta?.category !== undefined && BUILTIN_CATEGORIES.has(meta.category) ? meta.category : "module:" + moduleId;
      result.push({ moduleId, id: contribution.id, category, ...(isField(field) ? { field } : {}), ...(transfer === undefined ? {} : { transfer }) });
    }
    return result;
  };

  /**
   * The modules active in this session as the import planner sees them, plus modules that failed to activate.
   * @returns The known modules.
   * @example
   * installedModules();
   */
  const installedModules = (): InstalledModule[] => {
    const active: InstalledModule[] = ctx.activeModuleManifests().map((manifest) => ({ id: manifest.id, version: manifest.version, enabled: true }));
    const failed = [...ctx.moduleStatus.keys()].filter((id) => !active.some((module) => module.id === id));
    return [...active, ...failed.map((id) => ({ id, version: "", enabled: false }))];
  };

  /**
   * Whether the importing side accepts a value for a module (or `"core"`) and key.
   * @param moduleId The module id, or `"core"`.
   * @param key The setting key.
   * @param value The candidate value.
   * @returns `true` when the value is valid.
   * @example
   * isValid("core", "locale", "en");
   */
  const isValid = (moduleId: string, key: string, value: unknown): boolean => {
    if (moduleId === "core") {
      switch (key) {
        case "locale":
          return typeof value === "string" && locales().includes(value);
        case "theme":
        case "panelLayouts":
          return isObject(value);
        case "keybindings":
          return isKeybindingRecord(value);
        case "performance":
          return isObject(value) && PERFORMANCE_PRESETS.includes(value.preset as PerformancePreset);
        case "panelLayout":
          return value === null || (isObject(value) && typeof value.version === "number");
        default:
          return false;
      }
    }
    const entry = entries().find((candidate) => candidate.moduleId === moduleId && candidate.id === key);
    if (entry === undefined) return false;
    if (entry.field !== undefined) return fieldAccepts(entry.field, value);
    return entry.transfer?.accepts(value) ?? false;
  };

  /**
   * The keybinding overrides in force.
   * @returns A record from `"<moduleId>:<bindingId>"` to the combo, for every binding whose combo differs from its default.
   * @example
   * keybindingOverrides();
   */
  const keybindingOverrides = (): Record<string, string | null> =>
    Object.fromEntries(
      keybindings
        .allBindings()
        .filter((binding) => binding.combo !== binding.defaultCombo)
        .map((binding) => [binding.moduleId + ":" + binding.bindingId, binding.combo]),
    );

  /**
   * Sets a performance snapshot live.
   * @param value A validated `{ preset, overrides }` snapshot.
   * @example
   * applyPerformance({ preset: "auto" });
   */
  const applyPerformance = (value: Record<string, unknown>): void => {
    ctx.performance.setPreset(value.preset as PerformancePreset);
    if (value.preset === "custom" && isObject(value.overrides)) ctx.performance.set(value.overrides);
  };

  /**
   * Reads each module's stashed settings of modules that are not active here.
   * @returns The stashed entries by module id.
   * @example
   * await storedUnused();
   */
  const storedUnused = async (): Promise<SettingsFile["modules"]> => {
    const stored = (await getUiState()).modules;
    const result: SettingsFile["modules"] = {};
    for (const [moduleId, slice] of Object.entries(stored)) {
      const unused = slice.unusedSettings as Partial<Record<"version" | "values", unknown>> | undefined;
      if (unused === undefined || !isObject(unused.values)) continue;
      result[moduleId] = { version: typeof unused.version === "string" ? unused.version : null, values: unused.values };
    }
    return result;
  };

  /**
   * Resets the entries of the given category predicate.
   * @param include Which entries to reset.
   * @example
   * resetEntries(() => true);
   */
  const resetEntries = (include: (entry: TransferEntry) => boolean): void => {
    for (const entry of entries().filter(include)) {
      if (entry.transfer !== undefined) entry.transfer.reset();
      else if (entry.field?.default !== undefined) (entry.field.set as (value: boolean | string) => void)(entry.field.default);
    }
  };

  /**
   * Restores each binding that differs from its default to the default.
   * @example
   * resetKeybindings();
   */
  const resetKeybindings = (): void => {
    for (const binding of keybindings.allBindings()) {
      if (binding.combo !== binding.defaultCombo) keybindings.rebind(binding.moduleId, binding.bindingId, binding.defaultCombo);
    }
  };

  /**
   * Sets the active theme to the default, keeping the custom themes.
   * @example
   * resetTheme();
   */
  const resetTheme = (): void => {
    theme.setActive(DEFAULT_THEME_ID);
  };

  /**
   * Whether an entry can be reset.
   * @param entry The entry.
   * @returns `true` for a transfer section or a row with a default.
   * @example
   * isResettable(entry);
   */
  const isResettable = (entry: TransferEntry): boolean => entry.transfer !== undefined || entry.field?.default !== undefined;

  return {
    scope: "user",
    fileName: () => "shadowcat-user-settings.json",

    async exportFile(): Promise<SettingsFile> {
      const core: Record<string, unknown> = {
        locale: i18n.locale,
        theme: theme.serialize(),
        keybindings: keybindingOverrides(),
        performance: ctx.performance.serialize(),
        panelLayout: ctx.uiState.getPanelLayout(),
        panelLayouts: ctx.uiState.getNamedLayouts(),
      };
      const versions = new Map(ctx.activeModuleManifests().map((manifest) => [manifest.id, manifest.version]));
      const modules: SettingsFile["modules"] = {};
      for (const entry of entries()) {
        const slot = (modules[entry.moduleId] ??= { version: versions.get(entry.moduleId) ?? null, values: {} });
        slot.values[entry.id] = entry.transfer !== undefined ? entry.transfer.read() : entry.field!.get();
      }
      for (const [moduleId, kept] of Object.entries(await storedUnused())) {
        if (modules[moduleId] === undefined) modules[moduleId] = kept;
      }
      return buildSettingsFile("user", core, modules);
    },

    async importFile(file: SettingsFile): Promise<ImportPlan> {
      const plan = planImport(file, installedModules(), isValid);
      const { core } = plan;
      if ("locale" in core) i18n.setLocale(core.locale as string);
      if ("theme" in core) theme.load(core.theme as Parameters<typeof theme.load>[0]);
      if ("keybindings" in core) {
        const named = core.keybindings as Record<string, string | null>;
        for (const binding of keybindings.allBindings()) {
          const key = binding.moduleId + ":" + binding.bindingId;
          if (key in named) keybindings.rebind(binding.moduleId, binding.bindingId, named[key]!);
        }
      }
      if ("performance" in core) applyPerformance(core.performance as Record<string, unknown>);
      if ("panelLayout" in core) ctx.uiState.setPanelLayout(core.panelLayout);
      if ("panelLayouts" in core) ctx.uiState.setNamedLayouts({ ...ctx.uiState.getNamedLayouts(), ...(core.panelLayouts as Record<string, unknown>) });
      const stash: Record<string, Record<string, unknown>> = {};
      const unusedIds = new Set(plan.unused.map((unused) => unused.moduleId));
      for (const [moduleId, values] of Object.entries(plan.modules)) {
        if (unusedIds.has(moduleId)) {
          const version = plan.unused.find((unused) => unused.moduleId === moduleId)!.version;
          stash[moduleId] = { unusedSettings: { version, values } };
          continue;
        }
        for (const [key, value] of Object.entries(values)) {
          const entry = entries().find((candidate) => candidate.moduleId === moduleId && candidate.id === key);
          if (entry?.transfer !== undefined) entry.transfer.write(value);
          else if (entry?.field !== undefined) (entry.field.set as (value: unknown) => void)(value);
        }
      }
      if (Object.keys(stash).length > 0) await putUiState({ modules: stash });
      return plan;
    },

    async resetAll(): Promise<void> {
      i18n.setLocale("en");
      resetTheme();
      resetKeybindings();
      ctx.performance.setPreset("auto");
      ctx.panels.resetLayout();
      resetEntries(isResettable);
    },

    async resetSection(categoryId: string): Promise<void> {
      if (categoryId === "general") i18n.setLocale("en");
      if (categoryId === "appearance") resetTheme();
      if (categoryId === "performance") ctx.performance.setPreset("auto");
      if (categoryId === "keys") resetKeybindings();
      resetEntries((entry) => entry.category === categoryId);
    },

    canResetSection(categoryId: string): boolean {
      if (["general", "appearance", "performance", "keys"].includes(categoryId)) return true;
      return entries().some((entry) => entry.category === categoryId && isResettable(entry));
    },
  };
}
