import { describe, it, expect, vi } from "vitest";
import {
  SETTINGS_FILE_FORMAT,
  SettingsFileError,
  buildSettingsFile,
  parseSettingsFile,
  planImport,
  type InstalledModule,
  type SettingsFile,
} from "./settingsTransfer";

/** One enabled and one disabled module, both at version 1.0.0. */
const installed: InstalledModule[] = [
  { id: "a", version: "1.0.0", enabled: true },
  { id: "b", version: "1.0.0", enabled: false },
];

/**
 * Accepts only boolean values, standing in for a registered field's own check.
 * @param _moduleId The module id; ignored.
 * @param _key The setting key; ignored.
 * @param value The candidate value.
 * @returns Whether the value is a boolean.
 * @example
 * isValid("a", "on", true);
 */
const isValid = (_moduleId: string, _key: string, value: unknown): boolean => typeof value === "boolean";

/**
 * Builds a user file holding the given modules.
 * @param modules The file's module entries.
 * @param core The file's core keys.
 * @returns The file.
 * @example
 * const file = fileWith({ a: { version: "1.0.0", values: {} } });
 */
function fileWith(modules: SettingsFile["modules"], core: Record<string, unknown> = {}): SettingsFile {
  return buildSettingsFile("user", core, modules);
}

/**
 * Runs `run` and reports the code of the `SettingsFileError` it throws.
 * @param run The call expected to throw.
 * @returns The error's code, `"other"` for any other throw, or `undefined` when nothing was thrown.
 * @example
 * codeOf(() => parseSettingsFile("{", "user"));
 */
function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof SettingsFileError ? error.code : "other";
  }
  return undefined;
}

describe("buildSettingsFile", () => {
  it("sets the format, the format version and the scope, and copies core and modules", () => {
    const core = { theme: "x" };
    const modules = { a: { version: "1.0.0", values: { on: true } } };
    const file = buildSettingsFile("world", core, modules);
    expect(file).toEqual({ format: SETTINGS_FILE_FORMAT, formatVersion: 1, scope: "world", core, modules });
    expect(file.format).toBe("shadowcat-settings");
    core.theme = "changed";
    modules.a.values.on = false;
    expect(file.core).toEqual({ theme: "x" });
    expect(file.modules.a!.values).toEqual({ on: true });
  });
});

describe("parseSettingsFile", () => {
  it("returns the file it was given as text", () => {
    const file = fileWith({ a: { version: "1.0.0", values: { on: true } } }, { theme: "x" });
    expect(parseSettingsFile(JSON.stringify(file), "user")).toEqual(file);
  });

  it("rejects text that is not JSON with not-json", () => {
    expect(codeOf(() => parseSettingsFile("{", "user"))).toBe("not-json");
  });

  it("rejects another format with wrong-format", () => {
    expect(codeOf(() => parseSettingsFile('{"format":"other"}', "user"))).toBe("wrong-format");
  });

  it("rejects a file of the other scope with wrong-scope", () => {
    expect(codeOf(() => parseSettingsFile(JSON.stringify(fileWith({})), "world"))).toBe("wrong-scope");
  });

  it("rejects a file whose modules member is not a record with bad-shape", () => {
    const text = JSON.stringify({ ...fileWith({}), modules: [] });
    expect(codeOf(() => parseSettingsFile(text, "user"))).toBe("bad-shape");
  });
});

describe("planImport", () => {
  it("keeps every value of an enabled module at the same version", () => {
    const check = vi.fn(isValid);
    const plan = planImport(fileWith({ a: { version: "1.0.0", values: { label: "text" } } }), installed, check);
    expect(plan.modules).toEqual({ a: { label: "text" } });
    expect(plan.skipped).toEqual([]);
    expect(plan.unused).toEqual([]);
    expect(check).not.toHaveBeenCalled();
  });

  it("keeps a version-mismatched value only when isValid accepts it", () => {
    const plan = planImport(fileWith({ a: { version: "0.9.0", values: { on: true, bad: "x" } } }), installed, isValid);
    expect(plan.modules).toEqual({ a: { on: true } });
    expect(plan.skipped).toEqual([{ moduleId: "a", key: "bad", reason: "invalid" }]);
  });

  it("keeps a disabled module's values unused and lists it with reason not-enabled", () => {
    const plan = planImport(fileWith({ b: { version: "1.0.0", values: { on: true } } }), installed, isValid);
    expect(plan.modules).toEqual({ b: { on: true } });
    expect(plan.unused).toEqual([{ moduleId: "b", version: "1.0.0", reason: "not-enabled" }]);
    expect(plan.appliedCount).toBe(0);
  });

  it("keeps a module that is not installed unused with reason not-installed and its file version", () => {
    const plan = planImport(fileWith({ c: { version: "2.0.0", values: { on: true } } }), installed, isValid);
    expect(plan.modules).toEqual({ c: { on: true } });
    expect(plan.unused).toEqual([{ moduleId: "c", version: "2.0.0", reason: "not-installed" }]);
  });

  it("validates core keys with the module id core", () => {
    const check = vi.fn(isValid);
    const plan = planImport(fileWith({}, { theme: true, locale: "x" }), installed, check);
    expect(check).toHaveBeenCalledWith("core", "theme", true);
    expect(check).toHaveBeenCalledWith("core", "locale", "x");
    expect(plan.core).toEqual({ theme: true });
    expect(plan.skipped).toEqual([{ moduleId: "core", key: "locale", reason: "invalid" }]);
  });

  it("counts applied keys of enabled modules and core", () => {
    const file = fileWith(
      {
        a: { version: "1.0.0", values: { label: "text", count: 1 } },
        b: { version: "1.0.0", values: { on: true } },
      },
      { theme: true, locale: "x" },
    );
    expect(planImport(file, installed, isValid).appliedCount).toBe(3);
  });
});
