import { describe, it, expect, vi } from "vitest";
import { ContributionRegistry, SETTINGS_SECTION_CONTRACT } from "@shadowcat/core";
import { registerSetting, type SettingField } from "./registerSetting";
import SettingRow from "./SettingRow.svelte";

describe("registerSetting", () => {
  const field: SettingField = { kind: "toggle", get: () => false, set: () => {} };

  it("contributes exactly one settings-section entry carrying the id, label key and field", () => {
    const contributions = new ContributionRegistry();
    registerSetting({ contributions }, { id: "example:flag", labelKey: "example.flag", field });
    const entries = contributions.contributionsFor(SETTINGS_SECTION_CONTRACT);
    expect(entries).toHaveLength(1);
    expect(entries[0].id).toBe("example:flag");
    expect(entries[0].component).toBe(SettingRow);
    expect(entries[0].settingsSection).toEqual({ labelKey: "example.flag" });
    expect(entries[0].props).toEqual({ field, labelKey: "example.flag" });
  });

  it("carries the optional category, scope and description into the section metadata", () => {
    const contributions = new ContributionRegistry();
    registerSetting(
      { contributions },
      { id: "example:flag", labelKey: "example.flag", field, category: "appearance", scope: "world", description: "example.flagHelp" },
    );
    expect(contributions.contributionsFor(SETTINGS_SECTION_CONTRACT)[0]!.settingsSection).toEqual({
      labelKey: "example.flag",
      category: "appearance",
      scope: "world",
      description: "example.flagHelp",
    });
  });

  describe("world scope", () => {
    /** A `ModuleContext.settings` stand-in over one in-memory world slice. */
    function worldStorage(slice: Record<string, unknown>) {
      const setWorld = vi.fn(async (patch: Record<string, unknown>) => {
        Object.assign(slice, patch);
      });
      return { settings: { getWorld: () => slice, setWorld, getUser: () => ({}), setUser: async () => {} }, setWorld };
    }

    it("reads the stored world value, falling back to the field's own value while none is stored", () => {
      const contributions = new ContributionRegistry();
      const { settings } = worldStorage({ "example:flag": true });
      registerSetting({ contributions, settings }, { id: "example:flag", labelKey: "example.flag", field, scope: "world" });
      const props = contributions.contributionsFor(SETTINGS_SECTION_CONTRACT)[0]!.props as { field: SettingField };
      expect(props.field.get()).toBe(true);

      const empty = new ContributionRegistry();
      registerSetting({ contributions: empty, settings: worldStorage({}).settings }, { id: "example:flag", labelKey: "example.flag", field, scope: "world" });
      expect((empty.contributionsFor(SETTINGS_SECTION_CONTRACT)[0]!.props as { field: SettingField }).field.get()).toBe(false);
    });

    it("writes through world storage under the given key and then calls the field's setter", () => {
      const contributions = new ContributionRegistry();
      const { settings, setWorld } = worldStorage({});
      const set = vi.fn();
      registerSetting(
        { contributions, settings },
        { id: "example:flag", labelKey: "example.flag", field: { kind: "toggle", get: () => false, set }, scope: "world", key: "flag" },
      );
      const props = contributions.contributionsFor(SETTINGS_SECTION_CONTRACT)[0]!.props as { field: { set(v: boolean): void } };
      props.field.set(true);
      expect(setWorld).toHaveBeenCalledWith({ flag: true });
      expect(set).toHaveBeenCalledWith(true);
    });

    it("leaves a user-scope field untouched", () => {
      const contributions = new ContributionRegistry();
      const { settings, setWorld } = worldStorage({ "example:flag": true });
      registerSetting({ contributions, settings }, { id: "example:flag", labelKey: "example.flag", field });
      expect(contributions.contributionsFor(SETTINGS_SECTION_CONTRACT)[0]!.props).toEqual({ field, labelKey: "example.flag" });
      expect(setWorld).not.toHaveBeenCalled();
    });
  });

  it("returns a dispose function that removes the contribution", () => {
    const contributions = new ContributionRegistry();
    const dispose = registerSetting({ contributions }, { id: "example:flag", labelKey: "example.flag", field });
    dispose();
    expect(contributions.contributionsFor(SETTINGS_SECTION_CONTRACT)).toHaveLength(0);
  });
});
