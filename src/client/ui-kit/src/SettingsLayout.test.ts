import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, fireEvent, cleanup, screen, within } from "@testing-library/svelte";
import { tick } from "svelte";
import Harness from "./__fixtures__/SettingsLayoutHarness.svelte";
import SavedHarness from "./__fixtures__/SettingsSavedHarness.svelte";
import { setAppContextForTest } from "./__fixtures__/appContextTest";
import { i18n } from "./i18n.svelte";
import { dialogQueue } from "./dialogQueue.svelte";
import type { ImportPlan, SettingsFile, SettingsScope, SettingsTransfer } from "./settingsTransfer";

/** The jsdom `clientWidth` descriptor captured before any test replaces it. */
const originalClientWidth = Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth");

/** The jsdom `scrollIntoView` (absent in jsdom, so usually undefined) captured before any test replaces it. */
const originalScrollIntoView = Element.prototype.scrollIntoView;
/** Records each element a section scrolled into view. */
const scrolledSections: { el: Element; options: unknown }[] = [];

beforeEach(() => {
  scrolledSections.length = 0;
  // jsdom reports a clientWidth of 0 for every element, so the layout root reads the width the harness
  // declares on its wrapper; an undeclared width stays 0, the "not measured yet" reading.
  Object.defineProperty(Element.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      if (this.dataset.testid !== "settings-layout") return 0;
      return parseFloat(this.closest<HTMLElement>("[data-testid='settings-harness']")?.style.width ?? "") || 0;
    },
  });
  Element.prototype.scrollIntoView = function (this: Element, options?: boolean | ScrollIntoViewOptions) {
    scrolledSections.push({ el: this, options });
  };
});

afterEach(() => {
  cleanup();
  // The dialog queue is module-level, so a dialog a test leaves open would render in the next test.
  for (const request of [...dialogQueue.items]) dialogQueue.close(request.id);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalClientWidth === undefined) Reflect.deleteProperty(Element.prototype, "clientWidth");
  else Object.defineProperty(Element.prototype, "clientWidth", originalClientWidth);
  Reflect.deleteProperty(URL, "createObjectURL");
  Reflect.deleteProperty(URL, "revokeObjectURL");
  if (originalScrollIntoView === undefined) Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  else Element.prototype.scrollIntoView = originalScrollIntoView;
});

/** The category names in the category list, in order. */
function categoryNames(container: HTMLElement): string[] {
  return [...container.querySelectorAll("[data-category]")].map((el) => el.textContent?.trim() ?? "");
}

describe("SettingsLayout", () => {
  it("lists All settings first, selects it and shows every section", () => {
    const { container } = render(Harness);
    expect(categoryNames(container)).toEqual(["All settings", "General", "Appearance", "Languages"]);
    expect(container.querySelector("[data-category='all']")!.getAttribute("aria-current")).toBe("page");
    expect(screen.getByLabelText("Role")).toBeTruthy();
    expect(screen.getByLabelText("Theme")).toBeTruthy();
    expect(screen.getByLabelText("Language")).toBeTruthy();
  });

  it("shows the group heading in the desktop list", () => {
    render(Harness);
    expect(screen.getByRole("heading", { level: 3, name: "Core" })).toBeTruthy();
  });

  it("opens one category with its title, description and only its sections", async () => {
    const { container } = render(Harness);
    await fireEvent.click(container.querySelector("[data-category='appearance']")!);
    expect(screen.getByRole("heading", { level: 3, name: "Appearance" })).toBeTruthy();
    expect(screen.getByText("Looks")).toBeTruthy();
    expect(screen.queryByLabelText("Role")).toBeNull();
    expect(screen.getByLabelText("Theme")).toBeTruthy();
  });

  it("puts a category's explanation on its button, and none on a category without one", () => {
    const { container } = render(Harness);
    expect(container.querySelector("[data-category='appearance']")!.getAttribute("title")).toBe("Theme choices");
    expect(container.querySelector("[data-category='general']")!.hasAttribute("title")).toBe(false);
  });

  it("filters the category list by a case-insensitive label substring", async () => {
    const { container } = render(Harness);
    await fireEvent.input(screen.getByRole("searchbox", { name: "Search categories" }), { target: { value: "LANG" } });
    expect(categoryNames(container)).toEqual(["All settings", "Languages"]);
  });

  it("hides rows that do not match the settings search", async () => {
    const { container } = render(Harness);
    await fireEvent.input(screen.getByRole("searchbox", { name: "Search settings" }), { target: { value: "theme" } });
    const rows = [...container.querySelectorAll<HTMLElement>(".sc-settings-row")];
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.hidden)).toEqual([true, false, true]);
  });

  it("keeps a section whole while its heading matches the settings search", async () => {
    const { container } = render(Harness);
    await fireEvent.input(screen.getByRole("searchbox", { name: "Search settings" }), { target: { value: "SESSION" } });
    const rows = [...container.querySelectorAll<HTMLElement>(".sc-settings-row")];
    expect(rows.map((row) => row.hidden)).toEqual([false, true, true]);
    const sections = [...container.querySelectorAll(".sc-settings-section")];
    expect(sections.map((section) => section.classList.contains("matched"))).toEqual([true, false, false, false]);
  });

  it("matches a section that holds no setting row by its heading", async () => {
    const { container } = render(Harness);
    await fireEvent.input(screen.getByRole("searchbox", { name: "Search settings" }), { target: { value: "password" } });
    const matched = [...container.querySelectorAll(".sc-settings-section.matched summary")].map((el) => el.textContent?.trim());
    expect(matched).toEqual(["Change password"]);
    expect(screen.getByRole("button", { name: "Submit password" })).toBeTruthy();
  });

  it("keeps a section's mounted state when the category and section objects are rebuilt", async () => {
    render(Harness);
    const input = screen.getByLabelText("Role") as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "half typed" } });
    await fireEvent.click(screen.getByRole("button", { name: "Rebuild" }));
    await tick();
    expect(screen.getByLabelText("Role")).toBe(input);
    expect(input.value).toBe("half typed");
  });

  it("opens the requested category and reports it shown once", async () => {
    const onCategoryShown = vi.fn();
    const { container } = render(Harness, { props: { requestedCategory: "appearance", onCategoryShown } });
    await tick();
    expect(container.querySelector("[data-category='appearance']")!.getAttribute("aria-current")).toBe("page");
    expect(screen.queryByLabelText("Role")).toBeNull();
    expect(onCategoryShown).toHaveBeenCalledTimes(1);
  });

  it("highlights the sections of a requested category until another page opens", async () => {
    const { container } = render(Harness, { props: { requestedCategory: "appearance" } });
    await tick();
    const section = container.querySelector(".sc-settings-section")!;
    expect(section.getAttribute("data-landed")).toBe("true");
    expect(section.classList.contains("landed")).toBe(true);
    await fireEvent.click(container.querySelector("[data-category='general']")!);
    expect(container.querySelector("[data-landed]")).toBeNull();
    await fireEvent.click(container.querySelector("[data-category='appearance']")!);
    expect(container.querySelector("[data-landed]")).toBeNull();
  });

  it("scrolls the landed section into view, and scrolls nothing when no category was requested", async () => {
    const { container } = render(Harness, { props: { requestedCategory: "appearance" } });
    await tick();
    const section = container.querySelector(".sc-settings-section")!;
    expect(scrolledSections).toEqual([{ el: section, options: { block: "nearest" } }]);
    cleanup();
    scrolledSections.length = 0;
    const plain = render(Harness);
    await fireEvent.click(plain.container.querySelector("[data-category='appearance']")!);
    expect(scrolledSections).toEqual([]);
  });

  it("scrolls the landed section again on a second request for the same section", async () => {
    const { container, rerender } = render(Harness, { props: { requestedCategory: "appearance" } });
    await tick();
    const section = container.querySelector(".sc-settings-section")!;
    expect(scrolledSections).toEqual([{ el: section, options: { block: "nearest" } }]);
    // The requester clears the request once it is handled; the next request names the same section.
    await rerender({ requestedCategory: null });
    await tick();
    expect(scrolledSections).toHaveLength(1);
    await rerender({ requestedCategory: "appearance" });
    await tick();
    expect(scrolledSections).toEqual([
      { el: section, options: { block: "nearest" } },
      { el: section, options: { block: "nearest" } },
    ]);
  });

  it("highlights nothing when no category was requested", async () => {
    const { container } = render(Harness);
    await fireEvent.click(container.querySelector("[data-category='appearance']")!);
    expect(container.querySelector("[data-landed]")).toBeNull();
  });

  it("keeps All settings for an unknown requested category and still reports it shown", async () => {
    const onCategoryShown = vi.fn();
    const { container } = render(Harness, { props: { requestedCategory: "nope", onCategoryShown } });
    await tick();
    expect(container.querySelector("[data-category='all']")!.getAttribute("aria-current")).toBe("page");
    expect(onCategoryShown).toHaveBeenCalledTimes(1);
  });
});

describe("SettingsLayout arrow keys", () => {
  it("makes the category list one Tab stop and ArrowDown moves to the next category", async () => {
    const { container } = render(Harness);
    const buttons = [...container.querySelectorAll<HTMLElement>("[data-category]")];
    expect(buttons.filter((b) => b.getAttribute("tabindex") === "0")).toHaveLength(1);
    buttons[0]!.focus();
    await fireEvent.keyDown(buttons[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(buttons[1]);
  });
});

describe("SettingsLayout saved note", () => {
  it("shows no note before anything is applied", () => {
    render(SavedHarness);
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("shows Saved after a native control reports its change applied", async () => {
    render(SavedHarness);
    await fireEvent.click(screen.getByLabelText("Toggle"));
    expect(screen.getByRole("status").textContent).toBe("Saved");
  });

  it("shows Saved after a Select reports its pick applied", async () => {
    render(SavedHarness);
    await fireEvent.click(screen.getByRole("button", { name: /Choice/ }));
    await fireEvent.click(screen.getByRole("option", { name: "Option B" }));
    expect(screen.getByRole("status").textContent).toBe("Saved");
  });

  it("shows Saved after a row's reset button runs", async () => {
    render(SavedHarness);
    await fireEvent.click(screen.getByRole("button", { name: "Reset Resettable" }));
    expect(screen.getByRole("status").textContent).toBe("Saved");
  });

  it("shows Saved when code outside the layout raises the bound note", async () => {
    render(SavedHarness);
    await fireEvent.click(screen.getByRole("button", { name: "Apply outside" }));
    expect(screen.getByRole("status").textContent).toBe("Saved");
  });

  it("shows nothing for a change inside a row that applies nothing", async () => {
    render(SavedHarness);
    await fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "x" } });
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("clears when another page opens", async () => {
    const { container } = render(SavedHarness);
    await fireEvent.click(screen.getByLabelText("Toggle"));
    await fireEvent.click(container.querySelector("[data-category='other']")!);
    expect(screen.getByRole("status").textContent).toBe("");
  });
});

/**
 * Makes `el` report more content below its visible box, then fires a scroll so the scroll-fade action
 * re-reads its edges.
 * @param el The scroller to give overflow.
 * @example
 * overflowBottom(screen.getByTestId("settings-content"));
 */
function overflowBottom(el: HTMLElement): void {
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: 1000 });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: 100 });
  Object.defineProperty(el, "scrollTop", { configurable: true, writable: true, value: 0 });
  el.dispatchEvent(new Event("scroll"));
}

describe("SettingsLayout wide", () => {
  it("wide: the section search and the settings search are outside their scrollers", () => {
    render(Harness);
    const list = screen.getByTestId("settings-section-list");
    const content = screen.getByTestId("settings-content");
    const sectionSearch = screen.getByTestId("settings-section-search");
    const settingsSearch = screen.getByTestId("settings-search");
    expect(list.contains(sectionSearch)).toBe(false);
    expect(content.contains(settingsSearch)).toBe(false);
    expect(content.contains(sectionSearch)).toBe(false);
    expect(list.contains(settingsSearch)).toBe(false);
  });

  it("wide: the section list and the settings content are separate scrollers with scroll fade", async () => {
    render(Harness);
    const list = screen.getByTestId("settings-section-list");
    const content = screen.getByTestId("settings-content");
    expect(list.contains(content)).toBe(false);
    expect(content.contains(list)).toBe(false);
    overflowBottom(list);
    overflowBottom(content);
    await vi.waitFor(() => expect(list.getAttribute("data-fade-bottom")).toBe("true"));
    await vi.waitFor(() => expect(content.getAttribute("data-fade-bottom")).toBe("true"));
  });

  it("the section search keeps a category whose section label matches", async () => {
    const { container } = render(Harness);
    await fireEvent.input(screen.getByTestId("settings-section-search"), { target: { value: "PASSWORD" } });
    expect(categoryNames(container)).toEqual(["All settings", "General"]);
  });

  it("choosing a section button scrolls the content to that section", async () => {
    const { container } = render(Harness);
    expect(container.querySelectorAll("button[data-subsection]")).toHaveLength(0);
    await fireEvent.click(container.querySelector("[data-category='general']")!);
    const subsections = [...container.querySelectorAll<HTMLElement>("button[data-subsection]")];
    expect(subsections.map((el) => el.textContent?.trim())).toEqual(["Session", "Change password"]);
    scrolledSections.length = 0;
    await fireEvent.click(subsections[1]!);
    const sections = [...container.querySelectorAll(".sc-settings-section")];
    expect(scrolledSections.map((s) => s.el)).toEqual([sections[1]]);
    await fireEvent.click(container.querySelector("[data-category='appearance']")!);
    expect([...container.querySelectorAll("button[data-subsection]")].map((el) => el.textContent?.trim())).toEqual(["Theme section"]);
  });

  it("a width of 0 is wide", () => {
    render(Harness);
    expect(screen.getByTestId("settings-section-list")).toBeTruthy();
    expect(screen.queryByTestId("settings-section-button")).toBeNull();
  });

});

describe("SettingsLayout narrow", () => {
  it("narrow: shows a section button reading category and section, above the settings search", async () => {
    render(Harness, { props: { width: 500, requestedCategory: "appearance" } });
    await tick();
    const button = screen.getByTestId("settings-section-button");
    expect(button.textContent).toContain("Appearance");
    expect(button.textContent).toContain("Theme section");
    expect(button.getAttribute("aria-label")).toBe("Choose section, now Appearance › Theme section");
    expect(button.compareDocumentPosition(screen.getByTestId("settings-search")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByTestId("settings-section-list")).toBeNull();
  });

  it("narrow: the breadcrumb separators are padded spans, not text spaces Svelte trims", async () => {
    render(Harness, { props: { width: 500, requestedCategory: "appearance" } });
    await tick();
    const button = screen.getByTestId("settings-section-button");
    const separators = [...button.querySelectorAll(".sc-settings-sep")];
    expect(separators.map((el) => el.textContent)).toEqual(["›", "▾"]);
    expect(button.textContent).toBe("Appearance›Theme section▾");
  });

  it("narrow: the section button opens a popover with the section search and list, and choosing closes it", async () => {
    const { container } = render(Harness, { props: { width: 500 } });
    expect(screen.queryByTestId("settings-section-popover")).toBeNull();
    await fireEvent.click(screen.getByTestId("settings-section-button"));
    const popover = await screen.findByTestId("settings-section-popover");
    expect(within(popover).getByTestId("settings-section-search")).toBeTruthy();
    expect(within(popover).getByTestId("settings-section-list")).toBeTruthy();
    await fireEvent.click(popover.querySelector("[data-category='general']")!);
    await vi.waitFor(() => expect(screen.queryByTestId("settings-section-popover")).toBeNull());
    expect(screen.getByTestId("settings-section-button").textContent).toContain("General");
    scrolledSections.length = 0;
    await fireEvent.click(screen.getByTestId("settings-section-button"));
    const reopened = await screen.findByTestId("settings-section-popover");
    await fireEvent.click(reopened.querySelector("button[data-subsection]:not(:first-of-type)")!);
    await vi.waitFor(() => expect(screen.queryByTestId("settings-section-popover")).toBeNull());
    expect(screen.getByTestId("settings-section-button").textContent).toContain("Change password");
    expect(scrolledSections.map((s) => s.el)).toEqual([container.querySelectorAll(".sc-settings-section")[1]]);
  });

  it("has no tablist", () => {
    render(Harness);
    expect(screen.queryByRole("tablist")).toBeNull();
    cleanup();
    render(Harness, { props: { width: 500 } });
    expect(screen.queryByRole("tablist")).toBeNull();
  });
});

/** The pieces a toolbar test needs from a fake transfer. */
interface FakeTransfer {
  /** The transfer handed to the layout. */
  transfer: SettingsTransfer;
  /** The `exportFile` spy. */
  exportFile: ReturnType<typeof vi.fn>;
  /** The `importFile` spy. */
  importFile: ReturnType<typeof vi.fn>;
  /** The `resetAll` spy. */
  resetAll: ReturnType<typeof vi.fn>;
  /** The `resetSection` spy. */
  resetSection: ReturnType<typeof vi.fn>;
}

/** The result every fake `importFile` returns: three applied keys, one module kept unused, one key skipped. */
const IMPORT_PLAN: ImportPlan = {
  core: {},
  modules: {},
  unused: [{ moduleId: "mod-x", version: "1.0.0", reason: "not-enabled" }],
  skipped: [{ moduleId: "core", key: "theme", reason: "invalid" }],
  appliedCount: 3,
};

/**
 * Builds the settings file a fake transfer exports for `scope`.
 * @param scope The scope the file names.
 * @returns A well-formed file holding one core key.
 * @example
 * const file = fileFor("user");
 */
function fileFor(scope: SettingsScope): SettingsFile {
  return { format: "shadowcat-settings", formatVersion: 1, scope, core: { theme: "slate-dark" }, modules: {} };
}

/**
 * Builds a fake transfer whose methods are spies; only the Appearance category can reset a section.
 * @param scope The scope the fake covers.
 * @returns The transfer and its spies.
 * @example
 * const { transfer, importFile } = fakeTransfer("user");
 */
function fakeTransfer(scope: SettingsScope = "user"): FakeTransfer {
  const exportFile = vi.fn(async () => fileFor(scope));
  const importFile = vi.fn(async (_file: SettingsFile) => IMPORT_PLAN);
  const resetAll = vi.fn(async () => {});
  const resetSection = vi.fn(async (_categoryId: string) => {});
  const transfer: SettingsTransfer = {
    scope,
    fileName: () => "shadowcat-" + scope + "-settings.json",
    exportFile,
    importFile,
    resetAll,
    resetSection,
    canResetSection: (categoryId) => categoryId === "appearance",
  };
  return { transfer, exportFile, importFile, resetAll, resetSection };
}

/**
 * Renders the harness with a transfer inside a context that translates to English and records notices.
 * @param transfer The transfer the layout gets.
 * @returns The render result and the `notify` spy.
 * @example
 * const { notify } = renderWithTransfer(fakeTransfer().transfer);
 */
function renderWithTransfer(transfer: SettingsTransfer) {
  const notify = vi.fn();
  const context = setAppContextForTest({ t: (key, params) => i18n.t(key, params), notify });
  return { ...render(Harness, { props: { transfer }, context }), notify };
}

/**
 * Chooses `text` as the file in the import input.
 * @param text The file's content.
 * @example
 * await chooseFile("{}");
 */
async function chooseFile(text: string): Promise<void> {
  const file = new File([text], "settings.json", { type: "application/json" });
  await fireEvent.change(screen.getByTestId("settings-import-input"), { target: { files: [file] } });
}

/**
 * Reads a blob as text.
 * @param blob The blob to read.
 * @returns The blob's text.
 * @example
 * const text = await readBlob(new Blob(["x"]));
 */
function readBlob(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

/**
 * Finds the open confirm dialog and returns its title text.
 * @returns The dialog's heading.
 * @example
 * expect(await dialogTitle()).toBe("Import settings?");
 */
async function dialogTitle(): Promise<string> {
  const dialog = await screen.findByTestId("confirm-dialog");
  return within(dialog).getByRole("heading").textContent ?? "";
}

describe("SettingsLayout transfer toolbar", () => {
  it("shows Export, Import and Reset all, and Reset section only when the section can reset", async () => {
    const { container } = renderWithTransfer(fakeTransfer().transfer);
    expect(screen.getByTestId("settings-transfer")).toBeTruthy();
    expect(screen.getByTestId("settings-export").textContent?.trim()).toBe("Export");
    expect(screen.getByTestId("settings-import").textContent?.trim()).toBe("Import");
    expect(screen.getByTestId("settings-reset-all").textContent?.trim()).toBe("Reset all");
    expect(screen.queryByTestId("settings-reset-section")).toBeNull();
    await fireEvent.click(container.querySelector("[data-category='appearance']")!);
    expect(screen.getByTestId("settings-reset-section").textContent?.trim()).toBe("Reset section");
    await fireEvent.click(container.querySelector("[data-category='general']")!);
    expect(screen.queryByTestId("settings-reset-section")).toBeNull();
  });

  it("Export downloads a file named by fileName() holding the exported file", async () => {
    const blobs: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => (blobs.push(blob), "blob:settings"));
    URL.revokeObjectURL = vi.fn();
    const clicked: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this);
    });
    const fake = fakeTransfer();
    renderWithTransfer(fake.transfer);
    await fireEvent.click(screen.getByTestId("settings-export"));
    await vi.waitFor(() => expect(clicked).toHaveLength(1));
    expect(clicked[0]!.download).toBe(fake.transfer.fileName());
    expect(JSON.parse(await readBlob(blobs[0]!))).toEqual(fileFor("user"));
  });

  it("Import asks for confirmation before it changes anything", async () => {
    const fake = fakeTransfer();
    renderWithTransfer(fake.transfer);
    await chooseFile(JSON.stringify(fileFor("user")));
    expect(await dialogTitle()).toBe("Import settings?");
    expect(fake.importFile).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByTestId("confirm-dialog-confirm"));
    await vi.waitFor(() => expect(fake.importFile).toHaveBeenCalledTimes(1));
    expect(fake.importFile).toHaveBeenCalledWith(fileFor("user"));
  });

  it("Import cancelled changes nothing", async () => {
    const fake = fakeTransfer();
    renderWithTransfer(fake.transfer);
    await chooseFile(JSON.stringify(fileFor("user")));
    await screen.findByTestId("confirm-dialog");
    await fireEvent.click(screen.getByTestId("confirm-dialog-cancel"));
    await vi.waitFor(() => expect(screen.queryByTestId("confirm-dialog")).toBeNull());
    expect(fake.importFile).not.toHaveBeenCalled();
    expect(screen.queryByTestId("settings-transfer-summary")).toBeNull();
  });

  it("Import shows a summary of applied, unused and skipped, and a user import reloads the page on Done", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    renderWithTransfer(fakeTransfer("user").transfer);
    await chooseFile(JSON.stringify(fileFor("user")));
    await fireEvent.click(await screen.findByTestId("confirm-dialog-confirm"));
    const summary = await screen.findByTestId("settings-transfer-summary");
    expect(summary.textContent).toContain("3 applied");
    expect(screen.getByTestId("settings-summary-unused").textContent).toContain("mod-x");
    expect(screen.getByTestId("settings-summary-skipped").textContent).toContain("theme");
    expect(reload).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByTestId("settings-summary-close"));
    expect(screen.queryByTestId("settings-transfer-summary")).toBeNull();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("a world import closes the summary without reloading the page", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    renderWithTransfer(fakeTransfer("world").transfer);
    await chooseFile(JSON.stringify(fileFor("world")));
    await fireEvent.click(await screen.findByTestId("confirm-dialog-confirm"));
    await screen.findByTestId("settings-transfer-summary");
    await fireEvent.click(screen.getByTestId("settings-summary-close"));
    expect(screen.queryByTestId("settings-transfer-summary")).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  it("a bad file shows the import error notice and changes nothing", async () => {
    const fake = fakeTransfer();
    const { notify } = renderWithTransfer(fake.transfer);
    await chooseFile("this is not json");
    await vi.waitFor(() => expect(notify).toHaveBeenCalledWith("This file cannot be imported here", "error"));
    expect(fake.importFile).not.toHaveBeenCalled();
    expect(screen.queryByTestId("settings-transfer-summary")).toBeNull();
  });

  it("Reset all and Reset section each ask for confirmation, then call resetAll or resetSection(activeId)", async () => {
    const fake = fakeTransfer();
    const { container } = renderWithTransfer(fake.transfer);
    await fireEvent.click(screen.getByTestId("settings-reset-all"));
    expect(await dialogTitle()).toBe("Reset all settings?");
    expect(fake.resetAll).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByTestId("confirm-dialog-confirm"));
    await vi.waitFor(() => expect(fake.resetAll).toHaveBeenCalledTimes(1));

    await fireEvent.click(container.querySelector("[data-category='appearance']")!);
    await fireEvent.click(screen.getByTestId("settings-reset-section"));
    expect(await dialogTitle()).toBe("Reset this section?");
    expect(fake.resetSection).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByTestId("confirm-dialog-confirm"));
    await vi.waitFor(() => expect(fake.resetSection).toHaveBeenCalledWith("appearance"));
    expect(fake.resetSection).toHaveBeenCalledTimes(1);
  });
});
