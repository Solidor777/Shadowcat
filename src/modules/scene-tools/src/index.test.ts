import { describe, it, expect, vi } from "vitest";
import { ContributionRegistry, SETTINGS_SECTION_CONTRACT } from "@shadowcat/core";
import { sceneTools } from "./index";
import { toolControllerHost } from "./toolControllerHost.svelte";

describe("scene-tools module", () => {
  it("requires the settings section contract", () => {
    expect(sceneTools.manifest.requires).toContain(SETTINGS_SECTION_CONTRACT);
  });

  it("registers scene-tools.toolLabels as a user appearance select of names and hold, names by default", () => {
    const contributions = new ContributionRegistry();
    sceneTools.register({ contributions, keybindings: { register: () => ({ dispose() {}, conflictsWith: null }) } } as never);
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

  it("registers the grid edit keys, and each one steps the mounted controller's grid draft", () => {
    const registered = new Map<string, { defaultCombo: string; labelKey: string; action: () => void; when?: () => boolean }>();
    const keybindings = { register: (id: string, opts: { defaultCombo: string; labelKey: string; action: () => void; when?: () => boolean }) => (registered.set(id, opts), { dispose() {}, conflictsWith: null }) };
    sceneTools.register({ contributions: new ContributionRegistry(), keybindings } as never);
    expect(registered.size).toBe(17);
    expect(registered.get("grid-right")?.defaultCombo).toBe("ArrowRight");
    expect(registered.get("grid-sizeUp-big")?.defaultCombo).toBe("Shift+Equal");
    expect(registered.get("grid-keep")?.defaultCombo).toBe("Enter");
    const stepGrid = vi.fn();
    const keepGrid = vi.fn();
    toolControllerHost.current = { stepGrid, keepGrid, active: "select" } as never;
    expect(registered.get("grid-right")!.when!()).toBe(false);
    toolControllerHost.current = { stepGrid, keepGrid, active: "grid" } as never;
    expect(registered.get("grid-right")!.when!()).toBe(true);
    registered.get("grid-scaleDown-big")!.action();
    registered.get("grid-keep")!.action();
    toolControllerHost.current = null;
    expect(stepGrid).toHaveBeenCalledWith("scaleDown", true);
    expect(keepGrid).toHaveBeenCalledTimes(1);
  });
});
