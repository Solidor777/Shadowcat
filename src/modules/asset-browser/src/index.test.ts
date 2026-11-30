// @vitest-environment node
// Exercises plain state and pure functions: no component render and no DOM API use, so
// the package-default jsdom environment would be constructed per file and never touched.
import { describe, it, expect } from "vitest";
import { ContributionRegistry, PANEL_CONTRACT, SETTINGS_SECTION_CONTRACT } from "@shadowcat/core";
import { assetBrowser } from "./index";

describe("asset-browser module", () => {
  it("contributes a GM-only panel with panel metadata", () => {
    expect(assetBrowser.manifest.id).toBe("asset-browser");
    expect(assetBrowser.manifest.requires).toContain(PANEL_CONTRACT);
    const contributions = new ContributionRegistry();
    assetBrowser.register({ contributions } as never);
    const list = contributions.contributionsFor(PANEL_CONTRACT);
    expect(list.length).toBe(1);
    expect(list[0].id).toBe("asset-browser:panel");
    expect(list[0].panel).toEqual({
      icon: "assetBrowser",
      labelKey: "assetBrowser.tab",
      group: "content",
      gmOnly: true,
    });
  });

  it("requires the settings-section contract and contributes the layout setting", () => {
    expect(assetBrowser.manifest.requires).toContain(SETTINGS_SECTION_CONTRACT);
    const contributions = new ContributionRegistry();
    assetBrowser.register({ contributions } as never);
    const sections = contributions.contributionsFor(SETTINGS_SECTION_CONTRACT);
    expect(sections.map((c) => c.id)).toEqual(["asset-browser:layout"]);
    expect(sections[0].settingsSection).toEqual({ labelKey: "assetBrowser.layoutSetting", category: "appearance" });
  });
});
