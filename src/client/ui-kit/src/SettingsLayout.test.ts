import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, fireEvent, cleanup, screen } from "@testing-library/svelte";
import { tick } from "svelte";
import Harness from "./__fixtures__/SettingsLayoutHarness.svelte";
import SavedHarness from "./__fixtures__/SettingsSavedHarness.svelte";

const device = vi.hoisted(() => ({ value: "pc" as "pc" | "tablet" | "phone" }));
vi.mock("./deviceClass.svelte", () => ({ deviceClass: () => device.value }));

/** The jsdom `scrollIntoView` (absent in jsdom, so usually undefined) captured before any test replaces it. */
const originalScrollIntoView = Element.prototype.scrollIntoView;
/** Records each element a section scrolled into view. */
const scrolledSections: { el: Element; options: unknown }[] = [];

beforeEach(() => {
  scrolledSections.length = 0;
  Element.prototype.scrollIntoView = function (this: Element, options?: boolean | ScrollIntoViewOptions) {
    scrolledSections.push({ el: this, options });
  };
});

afterEach(() => {
  cleanup();
  device.value = "pc";
  if (originalScrollIntoView === undefined) Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  else Element.prototype.scrollIntoView = originalScrollIntoView;
});

/** The category names in the category list or tab row, in order. */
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

  it("renders the categories as tabs with arrow-key movement on a touch device", async () => {
    device.value = "tablet";
    const { container } = render(Harness);
    const tabs = screen.getAllByRole("tab");
    expect(screen.getByRole("tablist")).toBeTruthy();
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual(["All settings", "General", "Appearance", "Languages"]);
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    tabs[0]!.focus();
    await fireEvent.keyDown(tabs[0]!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(tabs[1]);
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
    expect(container.querySelector("[role='tabpanel']")).not.toBeNull();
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
