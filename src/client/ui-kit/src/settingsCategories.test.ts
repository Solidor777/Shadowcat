import { describe, it, expect } from "vitest";
import type { Contribution } from "@shadowcat/core";
import { groupSections, type SettingsCategory } from "./settingsCategories";

/** Builds a settings-section contribution under test. */
function section(id: string, category?: string): Contribution {
  return { id, contract: "shadowcat.settings-section", component: null, settingsSection: { labelKey: id, category } };
}

const builtins: SettingsCategory[] = [
  { id: "appearance", label: "Appearance", description: "", group: "core", sections: [] },
  { id: "general", label: "General", description: "", group: "core", sections: [] },
];

describe("groupSections", () => {
  it("joins a section whose category matches a built-in id to that category", () => {
    const result = groupSections([{ contribution: section("mock:a", "appearance"), module: "mock-mod" }], builtins, (id) => id);
    expect(result.find((c) => c.id === "appearance")!.sections.map((s) => s.id)).toEqual(["mock:a"]);
    expect(result).toHaveLength(2);
  });

  it("collects the sections of one module into one Modules category", () => {
    const result = groupSections(
      [
        { contribution: section("mock:a"), module: "mock-mod" },
        { contribution: section("mock:b", "own-id"), module: "mock-mod" },
      ],
      builtins,
      (id) => "Name of " + id,
    );
    const modules = result.filter((c) => c.group === "modules");
    expect(modules).toHaveLength(1);
    expect(modules[0]!.label).toBe("Name of mock-mod");
    expect(modules[0]!.sections.map((s) => s.id)).toEqual(["mock:a", "mock:b"]);
  });

  it("translates section labels with the given function and leaves the built-ins untouched", () => {
    const result = groupSections([{ contribution: section("mock:a", "general"), module: "m" }], builtins, (id) => id, (key) => "T:" + key);
    expect(result.find((c) => c.id === "general")!.sections[0]!.label).toBe("T:mock:a");
    expect(builtins[1]!.sections).toHaveLength(0);
  });
});
