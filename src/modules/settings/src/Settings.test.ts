import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/svelte";
import { ContributionRegistry, HookBus, KeybindingsController, SETTINGS_SECTION_CONTRACT, silentLogger, type ModuleContext } from "@shadowcat/core";
import { setAppContextForTest, pickOption, selectedLabel } from "@shadowcat/ui-kit/test";
import { BUILTIN_THEMES, DEFAULT_THEME_ID, theme, confirmDialog, i18n } from "@shadowcat/ui-kit";
import Settings from "./Settings.svelte";
import SectionProbe from "./__fixtures__/SectionProbe.svelte";
import KeybindingsSection from "./KeybindingsSection.svelte";
import { registerSetting } from "./registerSetting";

vi.mock("@shadowcat/ui-kit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@shadowcat/ui-kit")>();
  return { ...actual, confirmDialog: vi.fn() };
});

/** A keybindings slice that holds no bindings, for the tests that do not exercise key rebinding. */
const keybindings: ModuleContext["keybindings"] = {
  register: () => ({ dispose() {}, conflictsWith: null }),
  rebind: () => {},
  bindingsFor: () => [],
  allBindings: () => [],
  subscribe: () => () => {},
};

// The fixture's `t` is an identity echo (every key resolves to itself), so
// assertions pin keys and structure rather than resolved English.
describe("Settings theme picker", () => {
  afterEach(() => {
    theme.setActive(DEFAULT_THEME_ID);
    for (const id of Object.keys(theme.customThemes)) theme.deleteCustom(id);
  });

  it("renders a theme listbox listing every built-in theme by its label key", async () => {
    render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player" }) });

    const select = screen.getByLabelText(/^settings\.theme\.label(: .*)?$/);
    expect(select.getAttribute("aria-haspopup")).toBe("listbox");
    const builtinLabel = BUILTIN_THEMES.find((b) => b.id === DEFAULT_THEME_ID)!.labelKey;
    expect(selectedLabel(select)).toBe(builtinLabel);
    await fireEvent.click(select);
    const labels = (await screen.findAllByRole("option")).map((o) => o.textContent?.trim());
    for (const builtin of BUILTIN_THEMES) expect(labels).toContain(builtin.labelKey);
  });

  it("lists saved custom themes with their verbatim labels", async () => {
    theme.saveCustom("mine", { label: "My Theme", base: "slate-dark", tokens: {} });
    render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player" }) });

    await fireEvent.click(screen.getByLabelText(/^settings\.theme\.label(: .*)?$/));
    const labels = (await screen.findAllByRole("option")).map((o) => o.textContent?.trim());
    expect(labels).toContain("My Theme");
  });

  it("changing the selection calls through to the theme controller", async () => {
    render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player" }) });

    await pickOption(screen.getByLabelText(/^settings\.theme\.label(: .*)?$/), BUILTIN_THEMES.find((b) => b.id === "slate-light")!.labelKey);
    expect(theme.active).toBe("slate-light");
  });
});

describe("Settings saved note", () => {
  afterEach(() => theme.setActive(DEFAULT_THEME_ID));

  it("shows no note until a setting changes", () => {
    render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player" }) });
    expect(screen.getAllByRole("status").map((el) => el.textContent)).not.toContain("Saved");
  });

  it("shows Saved after the theme changes", async () => {
    render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player" }) });
    await pickOption(screen.getByLabelText(/^settings\.theme\.label(: .*)?$/), BUILTIN_THEMES.find((b) => b.id === "slate-light")!.labelKey);
    expect(screen.getAllByRole("status").map((el) => el.textContent)).toContain("Saved");
  });

  it("shows Saved after a performance setting changes", async () => {
    render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player" }) });
    await fireEvent.click(screen.getByTestId("perf-vfx"));
    expect(screen.getAllByRole("status").map((el) => el.textContent)).toContain("Saved");
  });
});

describe("Settings saved note for button actions", () => {
  afterEach(() => {
    for (const id of Object.keys(theme.customThemes)) theme.deleteCustom(id);
  });

  /** Renders Settings with the keybindings section contributed over a real controller holding one binding. */
  function renderWithKeybinding(): KeybindingsController {
    const controller = new KeybindingsController(new HookBus(silentLogger), new EventTarget());
    controller.register("example", "ping", { defaultCombo: "KeyK", labelKey: "example.ping", action: () => {} });
    const keybindings = {
      register: () => ({ dispose() {}, conflictsWith: null }),
      rebind: (m: string, b: string, c: string | null) => controller.rebind(m, b, c),
      bindingsFor: (m: string) => controller.bindingsFor(m),
      allBindings: () => controller.allBindings(),
      subscribe: (l: () => void) => controller.subscribe(l),
    };
    const contributions = new ContributionRegistry();
    contributions.contribute({
      id: "settings:keybindings",
      contract: SETTINGS_SECTION_CONTRACT,
      component: KeybindingsSection,
      props: { keybindings },
      settingsSection: { labelKey: "settings.keybindings.title", category: "keys" },
    });
    render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player", contributions }) });
    return controller;
  }

  it("shows Saved after a key is rebound", async () => {
    const controller = renderWithKeybinding();
    await fireEvent.click(screen.getByRole("button", { name: "settings.keybindings.rebind" }));
    expect(screen.getAllByRole("status").map((el) => el.textContent)).not.toContain("Saved");
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyJ", key: "j", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(screen.getAllByRole("status").map((el) => el.textContent)).toContain("Saved"));
    controller.dispose();
  });

  it("shows Saved after a key binding is cleared", async () => {
    const controller = renderWithKeybinding();
    await fireEvent.click(screen.getByRole("button", { name: "settings.keybindings.clear" }));
    expect(screen.getAllByRole("status").map((el) => el.textContent)).toContain("Saved");
    controller.dispose();
  });

  it("shows Saved after a custom theme is deleted, and not when the delete is declined", async () => {
    theme.saveCustom("mine", { label: "My Theme", base: "slate-dark", tokens: {} });
    render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player" }) });
    vi.mocked(confirmDialog).mockResolvedValue(false);
    await fireEvent.click(screen.getByRole("button", { name: "settings.theme.editor.delete" }));
    await vi.waitFor(() => expect(confirmDialog).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.getAllByRole("status").map((el) => el.textContent)).not.toContain("Saved");
    vi.mocked(confirmDialog).mockResolvedValue(true);
    await fireEvent.click(screen.getByRole("button", { name: "settings.theme.editor.delete" }));
    await vi.waitFor(() => expect(screen.getAllByRole("status").map((el) => el.textContent)).toContain("Saved"));
  });
});

describe("Settings language picker", () => {
  it("labels each locale option with its own-language name", async () => {
    render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player" }) });
    const select = screen.getByLabelText(/^settings\.language(: .*)?$/);
    expect(select.getAttribute("aria-haspopup")).toBe("listbox");
    await fireEvent.click(select);
    const labels = (await screen.findAllByRole("option")).map((o) => o.textContent?.trim());
    expect(labels).toContain("English");
  });
});

describe("Settings trash section", () => {
  it("mounts the trash manager for a server admin and not for a plain user", () => {
    const admin = render(Settings, { props: { keybindings },
      context: setAppContextForTest({ role: "player", serverRole: "admin" }),
    });
    expect(admin.container.querySelector(".trash-manager")).not.toBeNull();
    admin.unmount();
    const user = render(Settings, { props: { keybindings },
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
    render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player" }) });
    expect(screen.queryByText("settings.theme.editor.heading")).toBeNull();
    await fireEvent.click(screen.getByRole("button", { name: "settings.theme.editor.new" }));
    expect(screen.getByText("settings.theme.editor.heading")).toBeTruthy();
  });

  it("lists each custom theme with edit and delete buttons", () => {
    theme.saveCustom("mine", { label: "My Theme", base: "slate-dark", tokens: {} });
    render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player" }) });
    expect(screen.getByRole("button", { name: "settings.theme.editor.edit" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "settings.theme.editor.delete" })).toBeTruthy();
  });

  it("the edit button opens the editor seeded with that theme", async () => {
    theme.saveCustom("mine", { label: "My Theme", base: "slate-dark", tokens: {} });
    render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player" }) });
    await fireEvent.click(screen.getByRole("button", { name: "settings.theme.editor.edit" }));
    expect(
      (screen.getByLabelText("settings.theme.editor.name") as HTMLInputElement).value,
    ).toBe("My Theme");
  });

  it("delete asks for confirmation, then removes the theme and falls back when active", async () => {
    theme.saveCustom("mine", { label: "My Theme", base: "slate-dark", tokens: {} });
    theme.setActive("custom:mine");
    vi.mocked(confirmDialog).mockResolvedValue(true);
    render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player" }) });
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
    render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player" }) });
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
    render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player", contributions }) });
    const heading = screen.getByText("example.sectionTitle");
    const logoutButton = screen.getByRole("button", { name: "settings.logout" });
    // DOM order: a section outside every built-in category sits in its module's category, after
    // the built-in categories (and so after the logout button).
    expect(
      logoutButton.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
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
    const admin = render(Settings, { props: { keybindings },
      context: setAppContextForTest({ role: "player", serverRole: "admin", contributions }),
    });
    expect(screen.getByText("example.adminTitle")).toBeTruthy();
    expect(screen.getByTestId("section-probe")).toBeTruthy();
    admin.unmount();
    render(Settings, { props: { keybindings },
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
    render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player", contributions }) });
    expect(screen.getByText("example.flag", { selector: "summary" })).toBeTruthy();
    await fireEvent.click(screen.getByRole("checkbox", { name: "example.flag" }));
    expect(on).toBe(true);
  });
});

describe("Settings module categories", () => {
  /** Contributes one user-scope section from `module`. */
  function contributeFrom(contributions: ContributionRegistry, module: string): void {
    contributions.contribute(
      { id: module + ":settings", contract: SETTINGS_SECTION_CONTRACT, component: SectionProbe, settingsSection: { labelKey: "example.sectionTitle" } },
      { module },
    );
  }

  it("names a module's category by its manifest name", () => {
    const contributions = new ContributionRegistry();
    contributeFrom(contributions, "mock-mod");
    const { container } = render(Settings, { props: { keybindings },
      context: setAppContextForTest({
        role: "player",
        contributions,
        activeModuleManifests: () => [{ id: "mock-mod", version: "0.1.0", name: "Mock module", dependencies: {}, requires: [], provides: [] }],
      }),
    });
    expect(container.querySelector("[data-category='module:mock-mod']")?.textContent?.trim()).toBe("Mock module");
  });

  it("names a module's category by its id when the manifest declares no name", () => {
    const contributions = new ContributionRegistry();
    contributeFrom(contributions, "mock-mod");
    const { container } = render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player", contributions }) });
    expect(container.querySelector("[data-category='module:mock-mod']")?.textContent?.trim()).toBe("mock-mod");
  });
});

describe("Settings search over manager sections", () => {
  it("keeps a manager section whole while its heading matches the query", async () => {
    const { container } = render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player", serverRole: "admin" }) });
    await fireEvent.input(screen.getByRole("searchbox", { name: "Search settings" }), { target: { value: "trash" } });
    const matched = [...container.querySelectorAll(".sc-settings-section.matched summary")].map((el) => el.textContent?.trim());
    expect(matched).toEqual(["settings.trash.title"]);
    expect(container.querySelector(".trash-manager")).not.toBeNull();
  });
});

describe("Settings layout", () => {
  /** The category names in the category list, `All settings` excluded. */
  function categoryIds(container: HTMLElement): string[] {
    return [...container.querySelectorAll<HTMLElement>("[data-category]")].map((el) => el.dataset.category!).filter((id) => id !== "all");
  }

  it("renders the nine core categories for a GM server admin", () => {
    const contributions = new ContributionRegistry();
    contributions.contribute({
      id: "example:keys",
      contract: SETTINGS_SECTION_CONTRACT,
      component: SectionProbe,
      settingsSection: { labelKey: "example.keys", category: "keys" },
    });
    const { container } = render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "gm", serverRole: "admin", contributions }) });
    expect(categoryIds(container)).toEqual(["general", "appearance", "performance", "account", "keys", "invites", "agents", "backups", "server"]);
    expect(screen.getByText("settings.group.core")).toBeTruthy();
  });

  it("leaves out the invites and server categories for a player who is not a server admin", () => {
    const { container } = render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player", serverRole: "user" }) });
    expect(categoryIds(container)).toEqual(["general", "appearance", "performance", "account"]);
  });

  it("gives a GM who is no server admin the world and settings backups only", async () => {
    const { container } = render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "gm", serverRole: "user" }) });
    await fireEvent.click(container.querySelector<HTMLElement>("[data-category='backups']")!);
    expect([...container.querySelectorAll<HTMLElement>("[data-section]")].map((el) => el.dataset.section)).toEqual(["world", "settings"]);
  });

  it("passes a user settings transfer to the layout", () => {
    render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player" }) });
    expect(screen.getByTestId("settings-transfer")).toBeTruthy();
  });

  it("opens a category and shows only its sections", async () => {
    const { container } = render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player" }) });
    await fireEvent.click(container.querySelector("[data-category='appearance']")!);
    expect(screen.getByLabelText(/^settings\.theme\.label(: .*)?$/)).toBeTruthy();
    expect(screen.queryByLabelText(/^settings\.language(: .*)?$/)).toBeNull();
  });

  it("does not show a world-scoped setting in User Settings", () => {
    const contributions = new ContributionRegistry();
    registerSetting(
      { contributions },
      { id: "example:world", labelKey: "example.world", scope: "world", field: { kind: "toggle", get: () => false, set: () => {} } },
    );
    render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player", contributions }) });
    expect(screen.queryByText("example.world", { selector: "summary" })).toBeNull();
  });

  it("puts a section into the built-in category its metadata names", async () => {
    const contributions = new ContributionRegistry();
    registerSetting(
      { contributions },
      { id: "example:look", labelKey: "example.look", category: "appearance", field: { kind: "toggle", get: () => false, set: () => {} } },
    );
    const { container } = render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player", contributions }) });
    expect(categoryIds(container)).not.toContain("module:");
    await fireEvent.click(container.querySelector("[data-category='appearance']")!);
    expect(screen.getByText("example.look", { selector: "summary" })).toBeTruthy();
  });
});

describe("Settings buttons and titles", () => {
  afterEach(() => {
    for (const id of Object.keys(theme.customThemes)) theme.deleteCustom(id);
  });

  it("Theme editor has no primary button", async () => {
    theme.saveCustom("mine", { label: "My Theme", base: "slate-dark", tokens: {} });
    const { container } = render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player" }) });
    await fireEvent.click(screen.getByText("settings.theme.editor.edit"));
    expect(container.querySelectorAll(".theme-editor button").length).toBeGreaterThan(0);
    expect(container.querySelectorAll(".theme-editor .btn-primary, .custom-themes .btn-primary")).toHaveLength(0);
  });

  it("Theme editor's delete button is the danger outline", () => {
    theme.saveCustom("mine", { label: "My Theme", base: "slate-dark", tokens: {} });
    render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player" }) });
    expect(screen.getByText("settings.theme.editor.delete").classList.contains("btn-danger")).toBe(true);
  });

  it("the Settings heading carries panel-title", () => {
    render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player" }) });
    expect(screen.getByRole("heading", { level: 2, name: "settings.title" }).classList.contains("panel-title")).toBe(true);
  });
});

describe("Settings role and module manager", () => {
  it("does not render the module manager", () => {
    const { container } = render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "gm" }) });
    expect(container.querySelector(".module-manager")).toBeNull();
  });

  it("shows the translated role name, not the raw role value", () => {
    const t = (key: string) => (key === "role.gm" ? "GM" : key === "settings.role" ? "Role: {role}" : key);
    const { container } = render(Settings, { props: { keybindings },
      context: setAppContextForTest({
        role: "gm",
        t: (key: string, params?: Record<string, string | number>) =>
          key === "settings.role" ? `Role: ${params?.role}` : t(key),
      }),
    });
    expect(container.textContent).toContain("Role: GM");
  });

  it("shows a readable name for a spectator, not the raw key", () => {
    const { container } = render(Settings, { props: { keybindings },
      context: setAppContextForTest({ role: "spectator", t: (key: string, params?: Record<string, string | number>) => i18n.t(key, params) }),
    });
    expect(container.textContent).toContain("Role: Spectator");
    expect(container.textContent).not.toContain("role.spectator");
  });
});

describe("Settings language list follows the registered locales", () => {
  afterEach(() => i18n.removeModule("mock-mod"));

  it("lists a locale a mod adds after Settings mounted, without a remount", async () => {
    render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player" }) });
    i18n.addMessages("fr", { "mock.key": "Bonjour" }, { module: "mock-mod" });
    await fireEvent.click(screen.getByLabelText(/^settings\.language(: .*)?$/));
    const labels = (await screen.findAllByRole("option")).map((o) => o.textContent?.trim());
    expect(labels).toContain("français");
  });

  it("keeps the panel rendered when a mod adds an unparseable language code", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    render(Settings, { props: { keybindings }, context: setAppContextForTest({ role: "player" }) });
    i18n.addMessages("en_@@", { "mock.key": "Hi" }, { module: "mock-mod" });
    await fireEvent.click(screen.getByLabelText(/^settings\.language(: .*)?$/));
    expect(await screen.findAllByRole("option")).toBeTruthy();
  });
});
