import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { ContributionRegistry, SETTINGS_SECTION_CONTRACT } from "@shadowcat/core";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import { BUILTIN_THEMES, DEFAULT_THEME_ID, theme, confirmDialog } from "@shadowcat/ui-kit";
import Settings from "./Settings.svelte";
import SectionProbe from "./__fixtures__/SectionProbe.svelte";
import { registerSetting } from "./registerSetting";

vi.mock("@shadowcat/ui-kit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/ui-kit")>();
  return { ...actual, confirmDialog: vi.fn() };
});

// The fixture's `t` is an identity echo (every key resolves to itself), so
// assertions pin keys and structure rather than resolved English.
describe("Settings theme picker", () => {
  afterEach(() => {
    theme.setActive(DEFAULT_THEME_ID);
    for (const id of Object.keys(theme.customThemes)) theme.deleteCustom(id);
  });

  it("renders a theme select listing every built-in theme by its label key", () => {
    render(Settings, { context: setAppContextForTest({ role: "player" }) });

    const select = screen.getByLabelText("settings.theme.label") as HTMLSelectElement;
    const options = Array.from(select.options).map((o) => ({ value: o.value, text: o.textContent }));
    for (const builtin of BUILTIN_THEMES) {
      expect(options).toContainEqual({ value: builtin.id, text: builtin.labelKey });
    }
    expect(select.value).toBe(DEFAULT_THEME_ID);
  });

  it("lists saved custom themes with their verbatim labels", () => {
    theme.saveCustom("mine", { label: "My Theme", base: "slate-dark", tokens: {} });
    render(Settings, { context: setAppContextForTest({ role: "player" }) });

    const select = screen.getByLabelText("settings.theme.label") as HTMLSelectElement;
    const values = Array.from(select.options).map((o) => o.value);
    expect(values).toContain("custom:mine");
    const option = Array.from(select.options).find((o) => o.value === "custom:mine")!;
    expect(option.textContent).toBe("My Theme");
  });

  it("changing the selection calls through to the theme controller", async () => {
    render(Settings, { context: setAppContextForTest({ role: "player" }) });

    const select = screen.getByLabelText("settings.theme.label") as HTMLSelectElement;
    await fireEvent.change(select, { target: { value: "slate-light" } });
    expect(theme.active).toBe("slate-light");
  });
});

describe("Settings language picker", () => {
  it("labels each locale option with its own-language name", () => {
    render(Settings, { context: setAppContextForTest({ role: "player" }) });
    const select = screen.getByLabelText("settings.language") as HTMLSelectElement;
    const en = Array.from(select.options).find((o) => o.value === "en");
    expect(en?.textContent).toBe("English");
  });
});

describe("Settings trash section", () => {
  it("mounts the trash manager for a server admin and not for a plain user", () => {
    const admin = render(Settings, {
      context: setAppContextForTest({ role: "player", serverRole: "admin" }),
    });
    expect(admin.container.querySelector(".trash-manager")).not.toBeNull();
    admin.unmount();
    const user = render(Settings, {
      context: setAppContextForTest({ role: "gm", serverRole: "user" }),
    });
    expect(user.container.querySelector(".trash-manager")).toBeNull();
  });
});

describe("Settings custom theme management", () => {
  afterEach(() => {
    theme.previewCustom(null);
    theme.setActive(DEFAULT_THEME_ID);
    for (const id of Object.keys(theme.customThemes)) theme.deleteCustom(id);
  });

  it("opens the theme editor from the new-theme button", async () => {
    render(Settings, { context: setAppContextForTest({ role: "player" }) });
    expect(screen.queryByText("settings.theme.editor.heading")).toBeNull();
    await fireEvent.click(screen.getByRole("button", { name: "settings.theme.editor.new" }));
    expect(screen.getByText("settings.theme.editor.heading")).toBeTruthy();
  });

  it("lists each custom theme with edit and delete buttons", () => {
    theme.saveCustom("mine", { label: "My Theme", base: "slate-dark", tokens: {} });
    render(Settings, { context: setAppContextForTest({ role: "player" }) });
    expect(screen.getByRole("button", { name: "settings.theme.editor.edit" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "settings.theme.editor.delete" })).toBeTruthy();
  });

  it("the edit button opens the editor seeded with that theme", async () => {
    theme.saveCustom("mine", { label: "My Theme", base: "slate-dark", tokens: {} });
    render(Settings, { context: setAppContextForTest({ role: "player" }) });
    await fireEvent.click(screen.getByRole("button", { name: "settings.theme.editor.edit" }));
    expect(
      (screen.getByLabelText("settings.theme.editor.name") as HTMLInputElement).value,
    ).toBe("My Theme");
  });

  it("delete asks for confirmation, then removes the theme and falls back when active", async () => {
    theme.saveCustom("mine", { label: "My Theme", base: "slate-dark", tokens: {} });
    theme.setActive("custom:mine");
    vi.mocked(confirmDialog).mockResolvedValue(true);
    render(Settings, { context: setAppContextForTest({ role: "player" }) });
    await fireEvent.click(screen.getByRole("button", { name: "settings.theme.editor.delete" }));
    expect(confirmDialog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        messageKey: "settings.theme.editor.deleteConfirm",
        messageParams: { label: "My Theme" },
        danger: true,
      }),
    );
    await vi.waitFor(() => expect(theme.customThemes).toEqual({}));
    expect(theme.active).toBe(DEFAULT_THEME_ID);
    expect(screen.queryByRole("button", { name: "settings.theme.editor.delete" })).toBeNull();
  });

  it("a declined confirm leaves the theme in place", async () => {
    theme.saveCustom("mine", { label: "My Theme", base: "slate-dark", tokens: {} });
    vi.mocked(confirmDialog).mockResolvedValue(false);
    render(Settings, { context: setAppContextForTest({ role: "player" }) });
    await fireEvent.click(screen.getByRole("button", { name: "settings.theme.editor.delete" }));
    await vi.waitFor(() => expect(confirmDialog).toHaveBeenCalled());
    // Let the resolved `false` reach the handler before asserting the theme survived.
    await new Promise((r) => setTimeout(r, 0));
    expect(Object.keys(theme.customThemes)).toEqual(["mine"]);
  });
});

describe("Settings contributed sections", () => {
  it("renders a contributed section's heading and component after the built-in Modules slot", () => {
    const contributions = new ContributionRegistry();
    contributions.contribute({
      id: "example:settings",
      contract: SETTINGS_SECTION_CONTRACT,
      component: SectionProbe,
      settingsSection: { labelKey: "example.sectionTitle" },
    });
    render(Settings, { context: setAppContextForTest({ role: "player", contributions }) });
    const heading = screen.getByText("example.sectionTitle");
    const logoutButton = screen.getByRole("button", { name: "settings.logout" });
    // DOM order: the contributed section renders after Modules and BEFORE the built-in
    // leave/logout buttons.
    expect(
      logoutButton.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy();
    expect(screen.getByTestId("section-probe")).toBeTruthy();
  });

  it("renders a serverAdminOnly section, heading included, for an admin and neither for anyone else", () => {
    const contributions = new ContributionRegistry();
    contributions.contribute({
      id: "example:admin-settings",
      contract: SETTINGS_SECTION_CONTRACT,
      component: SectionProbe,
      settingsSection: { labelKey: "example.adminTitle", serverAdminOnly: true },
    });
    const admin = render(Settings, {
      context: setAppContextForTest({ role: "player", serverRole: "admin", contributions }),
    });
    expect(screen.getByText("example.adminTitle")).toBeTruthy();
    expect(screen.getByTestId("section-probe")).toBeTruthy();
    admin.unmount();
    render(Settings, {
      context: setAppContextForTest({ role: "gm", serverRole: "user", contributions }),
    });
    expect(screen.queryByText("example.adminTitle")).toBeNull();
    expect(screen.queryByTestId("section-probe")).toBeNull();
  });

  it("renders a registerSetting contribution through the same loop as a hand-built one", async () => {
    const contributions = new ContributionRegistry();
    let on = false;
    registerSetting(
      { contributions },
      { id: "example:flag", labelKey: "example.flag", field: { kind: "toggle", get: () => on, set: (v) => (on = v) } },
    );
    render(Settings, { context: setAppContextForTest({ role: "player", contributions }) });
    expect(screen.getByRole("heading", { name: "example.flag" })).toBeTruthy();
    await fireEvent.click(screen.getByRole("checkbox", { name: "example.flag" }));
    expect(on).toBe(true);
  });
});

describe("Settings buttons and titles", () => {
  afterEach(() => {
    for (const id of Object.keys(theme.customThemes)) theme.deleteCustom(id);
  });

  it("Theme editor has no primary button", async () => {
    theme.saveCustom("mine", { label: "My Theme", base: "slate-dark", tokens: {} });
    const { container } = render(Settings, { context: setAppContextForTest({ role: "player" }) });
    await fireEvent.click(screen.getByText("settings.theme.editor.edit"));
    expect(container.querySelectorAll(".theme-editor button").length).toBeGreaterThan(0);
    expect(container.querySelectorAll(".theme-editor .btn-primary, .custom-themes .btn-primary")).toHaveLength(0);
  });

  it("Theme editor's delete button is the danger outline", () => {
    theme.saveCustom("mine", { label: "My Theme", base: "slate-dark", tokens: {} });
    render(Settings, { context: setAppContextForTest({ role: "player" }) });
    expect(screen.getByText("settings.theme.editor.delete").classList.contains("btn-danger")).toBe(true);
  });

  it("the Settings heading carries panel-title", () => {
    render(Settings, { context: setAppContextForTest({ role: "player" }) });
    expect(screen.getByRole("heading", { level: 2, name: "settings.title" }).classList.contains("panel-title")).toBe(true);
  });
});
