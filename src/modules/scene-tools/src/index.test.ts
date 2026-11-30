import { describe, it, expect } from "vitest";
import { ContributionRegistry, SETTINGS_SECTION_CONTRACT } from "@shadowcat/core";
import { sceneTools } from "./index";

describe("scene-tools module", () => {
  it("requires the settings section contract", () => {
    expect(sceneTools.manifest.requires).toContain(SETTINGS_SECTION_CONTRACT);
  });

  it("registers scene-tools.toolLabels as a user appearance select of names and hold, names by default", () => {
    const contributions = new ContributionRegistry();
    sceneTools.register({ contributions } as never);
    const section = contributions.contributionsFor(SETTINGS_SECTION_CONTRACT).find((c) => c.id === "scene-tools.toolLabels");
    expect(section).toBeDefined();
    expect(section!.settingsSection).toMatchObject({ labelKey: "tools.labels", category: "appearance", scope: "user" });
    const field = (section!.props as { field: { kind: string; get: () => string; options: { value: string; labelKey: string }[] } }).field;
    expect(field.kind).toBe("select");
    expect(field.get()).toBe("names");
    expect(field.options).toEqual([
      { value: "names", labelKey: "tools.labelsNames" },
      { value: "hold", labelKey: "tools.labelsHold" },
    ]);
  });
});
