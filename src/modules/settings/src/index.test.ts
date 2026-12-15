import { describe, it, expect } from "vitest";
import { ContributionRegistry, PANEL_CONTRACT, SETTINGS_SECTION_CONTRACT } from "@shadowcat/core";
import { settings } from "./index";

describe("settings module", () => {
  it("contributes a panel with panel metadata ahead of game-settings' order (7)", () => {
    expect(settings.manifest.id).toBe("settings");
    expect(settings.manifest.requires).toContain(PANEL_CONTRACT);
    const contributions = new ContributionRegistry();
    settings.register({ contributions } as never);
    const list = contributions.contributionsFor(PANEL_CONTRACT);
    expect(list.length).toBe(2);
    expect(list[0].order).toBe(6);
    expect(list[0].panel).toEqual({
      icon: "settings",
      labelKey: "settings.userTab",
      group: "settings",
    });
  });

  it("contributes a GM-only Modules panel in the settings group", () => {
    const contributions = new ContributionRegistry();
    settings.register({ contributions } as never);
    const modules = contributions.contributionsFor(PANEL_CONTRACT).find((c) => c.id === "settings:modules");
    expect(modules?.panel).toEqual({
      icon: "modules",
      labelKey: "settings.modulesTab",
      gmOnly: true,
      group: "settings",
    });
  });

  it("contributes the backup manager as a server-admin-only settings section", () => {
    const contributions = new ContributionRegistry();
    settings.register({ contributions } as never);
    const backups = contributions
      .contributionsFor(SETTINGS_SECTION_CONTRACT)
      .find((c) => c.id === "settings:backups");
    expect(backups?.settingsSection).toEqual({
      labelKey: "settings.backups.title",
      serverAdminOnly: true,
      category: "server",
    });
  });

  it("contributes the port-forward section as a server-admin-only settings section", () => {
    const contributions = new ContributionRegistry();
    settings.register({ contributions } as never);
    const section = contributions
      .contributionsFor(SETTINGS_SECTION_CONTRACT)
      .find((c) => c.id === "settings:port-forward");
    expect(section?.settingsSection).toEqual({
      labelKey: "settings.portForward.title",
      serverAdminOnly: true,
      category: "server",
    });
  });

  it("contributes the world transfer as a server-admin-only settings section", () => {
    const contributions = new ContributionRegistry();
    settings.register({ contributions } as never);
    const section = contributions
      .contributionsFor(SETTINGS_SECTION_CONTRACT)
      .find((c) => c.id === "settings:world-transfer");
    expect(section?.settingsSection).toEqual({
      labelKey: "settings.worldTransfer.title",
      serverAdminOnly: true,
      category: "server",
    });
  });

  it("provides shadowcat.settings-section for other modules to contribute into", () => {
    expect(settings.manifest.provides).toEqual([
      { contract: "shadowcat.settings-section", cardinality: "multi" },
    ]);
  });
});
