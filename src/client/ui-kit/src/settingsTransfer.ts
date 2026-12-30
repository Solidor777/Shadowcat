/** The window a settings file belongs to: the Settings window or the world-settings window. */
export type SettingsScope = "user" | "world";

/** The `format` member every settings file carries. */
export const SETTINGS_FILE_FORMAT = "shadowcat-settings";

/** A settings file: the core keys plus one entry per module. */
export interface SettingsFile {
  /** Always `SETTINGS_FILE_FORMAT`. */
  format: typeof SETTINGS_FILE_FORMAT;
  /** The file layout version; only 1 exists. */
  formatVersion: 1;
  /** The window the file was exported from. */
  scope: SettingsScope;
  /** The settings the platform itself owns, keyed by setting name. */
  core: Record<string, unknown>;
  /** One entry per module: the module's manifest version on the exporting side (`null` when no manifest was found) and its values keyed by setting key. */
  modules: Record<string, SettingsFileModule>;
}

/** One module's entry in a settings file. */
export interface SettingsFileModule {
  /** The module's manifest version on the exporting side; `null` when no manifest was found. */
  version: string | null;
  /** The module's values keyed by setting key. */
  values: Record<string, unknown>;
}

/** A module as the importing side knows it. */
export interface InstalledModule {
  /** The module id. */
  id: string;
  /** The installed manifest version. */
  version: string;
  /** Whether the module is active in this session. */
  enabled: boolean;
}

/** Values of a module that were kept but applied to nothing live. */
export interface UnusedModuleSettings {
  /** The module id, or `"scene:<sceneId>"` for a scene absent from the target world. */
  moduleId: string;
  /** The version the file recorded for the module. */
  version: string | null;
  /** Why nothing was applied. */
  reason: "not-installed" | "not-enabled" | "not-present";
}

/** A value the import dropped because the importing side rejects it. */
export interface SkippedSetting {
  /** The module id, or `"core"` for a core key. */
  moduleId: string;
  /** The setting key. */
  key: string;
  /** Why the value was dropped. */
  reason: "invalid";
}

/** What an import will do, computed before anything is written. */
export interface ImportPlan {
  /** The core keys to apply. */
  core: Record<string, unknown>;
  /** The module values to apply or keep, by module id. */
  modules: Record<string, Record<string, unknown>>;
  /** The modules whose values are kept but applied to nothing live. */
  unused: UnusedModuleSettings[];
  /** The values dropped as invalid. */
  skipped: SkippedSetting[];
  /** The count of kept keys of enabled modules plus kept core keys. */
  appliedCount: number;
}

/** The export, import and reset operations of one settings window. */
export interface SettingsTransfer {
  /** The window this transfer serves. */
  scope: SettingsScope;
  /** Returns the download name of the exported file.
   * @returns The file name. */
  fileName(): string;
  /** Reads the window's settings into a file.
   * @returns The file. */
  exportFile(): Promise<SettingsFile>;
  /** Applies a parsed file, replacing only what it holds.
   * @param file The parsed file.
   * @returns What was applied, kept unused and skipped; `null` when it was not stored, in which
   * case the transfer has said so itself and no summary is shown. */
  importFile(file: SettingsFile): Promise<ImportPlan | null>;
  /** Returns every setting of the window to its default.
   * @returns Resolves once the defaults are applied. */
  resetAll(): Promise<void>;
  /** Returns the settings of one category page to their defaults.
   * @param categoryId The category page id.
   * @returns Resolves once the defaults are applied. */
  resetSection(categoryId: string): Promise<void>;
  /** Says whether a category page holds any setting a reset can restore.
   * @param categoryId The category page id.
   * @returns `true` when `resetSection` would change something. */
  canResetSection(categoryId: string): boolean;
}

/** The reason a settings file was refused. */
export type SettingsFileErrorCode = "not-json" | "wrong-format" | "wrong-scope" | "bad-shape";

/** Thrown by `parseSettingsFile` for a file that cannot be imported.
 * @example
 * ```ts
 * import { SettingsFileError } from "./settingsTransfer";
 *
 * const error = new SettingsFileError("not-json");
 * ```
 */
export class SettingsFileError extends Error {
  /** Which check failed. */
  readonly code: SettingsFileErrorCode;

  /**
   * Creates the error.
   * @param code Which check failed.
   * @example
   * new SettingsFileError("bad-shape");
   */
  constructor(code: SettingsFileErrorCode) {
    super(`Settings file refused: ${code}`);
    this.name = "SettingsFileError";
    this.code = code;
  }
}

/**
 * Deep-copies a JSON-safe value so a file never shares objects with live state.
 * @param value The value to copy.
 * @returns The copy.
 * @example
 * copyJson({ a: 1 });
 */
function copyJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Whether a value is a non-null, non-array object.
 * @param value The value to test.
 * @returns `true` for a plain record.
 * @example
 * isRecord({});
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Builds a settings file from exported values, copying them.
 * @param scope The window the values come from.
 * @param core The core keys.
 * @param modules The module entries.
 * @returns The file.
 * @example
 * const file = buildSettingsFile("user", { locale: "en" }, {});
 */
export function buildSettingsFile(scope: SettingsScope, core: Record<string, unknown>, modules: SettingsFile["modules"]): SettingsFile {
  return { format: SETTINGS_FILE_FORMAT, formatVersion: 1, scope, core: copyJson(core), modules: copyJson(modules) };
}

/**
 * Parses and checks a settings file's text.
 * @param text The file's text.
 * @param scope The scope of the window importing it.
 * @returns The file.
 * @throws SettingsFileError When the text is not JSON, not a settings file of format version 1, of the other scope, or malformed.
 * @example
 * const file = parseSettingsFile(JSON.stringify(buildSettingsFile("user", {}, {})), "user");
 */
export function parseSettingsFile(text: string, scope: SettingsScope): SettingsFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new SettingsFileError("not-json");
  }
  if (!isRecord(parsed)) throw new SettingsFileError("bad-shape");
  if (parsed.format !== SETTINGS_FILE_FORMAT || parsed.formatVersion !== 1) throw new SettingsFileError("wrong-format");
  if (parsed.scope !== scope) throw new SettingsFileError("wrong-scope");
  const { core, modules } = parsed;
  if (!isRecord(core) || !isRecord(modules)) throw new SettingsFileError("bad-shape");
  for (const entry of Object.values(modules)) {
    if (!isRecord(entry) || !(typeof entry.version === "string" || entry.version === null) || !isRecord(entry.values)) {
      throw new SettingsFileError("bad-shape");
    }
  }
  return parsed as unknown as SettingsFile;
}

/**
 * Works out what an import will do. A module not installed or not enabled here is kept unused. An
 * enabled module at the same version keeps every value; at another version a value is kept only when
 * `isValid` accepts it. Core keys are kept only when `isValid("core", key, value)` accepts them.
 * @param file The parsed file.
 * @param installed The modules known here.
 * @param isValid Whether the importing side accepts a value for a module (or `"core"`) and key.
 * @returns What the import will do.
 * @example
 * const plan = planImport(buildSettingsFile("user", {}, {}), [], () => true);
 */
export function planImport(
  file: SettingsFile,
  installed: readonly InstalledModule[],
  isValid: (moduleId: string, key: string, value: unknown) => boolean,
): ImportPlan {
  const plan: ImportPlan = { core: {}, modules: {}, unused: [], skipped: [], appliedCount: 0 };
  for (const [key, value] of Object.entries(file.core)) {
    if (isValid("core", key, value)) {
      plan.core[key] = value;
      plan.appliedCount += 1;
    } else {
      plan.skipped.push({ moduleId: "core", key, reason: "invalid" });
    }
  }
  for (const [moduleId, entry] of Object.entries(file.modules)) {
    const module = installed.find((candidate) => candidate.id === moduleId);
    if (module === undefined || !module.enabled) {
      plan.modules[moduleId] = { ...entry.values };
      plan.unused.push({ moduleId, version: entry.version, reason: module === undefined ? "not-installed" : "not-enabled" });
      continue;
    }
    const sameVersion = entry.version === module.version;
    const kept: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(entry.values)) {
      if (sameVersion || isValid(moduleId, key, value)) {
        kept[key] = value;
        plan.appliedCount += 1;
      } else {
        plan.skipped.push({ moduleId, key, reason: "invalid" });
      }
    }
    plan.modules[moduleId] = kept;
  }
  return plan;
}
