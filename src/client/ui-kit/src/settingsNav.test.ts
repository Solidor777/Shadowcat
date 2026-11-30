import { describe, it, expect } from "vitest";
import { SettingsNav } from "./settingsNav.svelte";

describe("SettingsNav", () => {
  it("returns the category recorded for a panel", () => {
    const nav = new SettingsNav();
    nav.open("a:panel", "combat");
    expect(nav.pending("a:panel")).toBe("combat");
  });

  it("returns null when nothing is waiting", () => {
    expect(new SettingsNav().pending("a:panel")).toBeNull();
  });

  it("replaces an earlier request for the same panel", () => {
    const nav = new SettingsNav();
    nav.open("a:panel", "combat");
    nav.open("a:panel", "dice");
    expect(nav.pending("a:panel")).toBe("dice");
  });

  it("clears a request on consume", () => {
    const nav = new SettingsNav();
    nav.open("a:panel", "combat");
    nav.consume("a:panel");
    expect(nav.pending("a:panel")).toBeNull();
  });

  it("keeps one panel's request out of another panel's reads", () => {
    const nav = new SettingsNav();
    nav.open("a:panel", "combat");
    expect(nav.pending("b:panel")).toBeNull();
    nav.consume("b:panel");
    expect(nav.pending("a:panel")).toBe("combat");
  });
});
