import { describe, it, expect, afterEach, vi } from "vitest";
import { render, fireEvent, cleanup, screen, waitFor } from "@testing-library/svelte";
import Select from "./Select.svelte";
import { SELECT_MENU_MAX_OPTIONS } from "./selectOptions";
import { i18n } from "./i18n.svelte";

// The module tag scopes the test-only locale entry to this file's cleanup.
const TEST_MODULE = "test-select";

afterEach(() => {
  cleanup();
  i18n.setLocale("en");
  i18n.removeModule(TEST_MODULE);
});

/**
 * Builds `n` options labelled "Option 1" ... "Option n" with values "v1" ... "vn".
 * @param n - How many options to build.
 * @returns The option list.
 * @example
 * ```
 * const options = makeOptions(3);
 * ```
 */
function makeOptions(n: number): { value: string; label: string }[] {
  return Array.from({ length: n }, (_, i) => ({ value: `v${i + 1}`, label: `Option ${i + 1}` }));
}

/**
 * Renders a short-list select and opens it with Enter; resolves once an option holds focus.
 * @param onchange - The change callback.
 * @param options - The options to offer.
 * @returns The trigger button.
 * @example
 * ```
 * const button = await openSelect(vi.fn(), makeOptions(3));
 * ```
 */
async function openSelect(
  onchange: (v: string) => void,
  options = makeOptions(3),
): Promise<HTMLElement> {
  render(Select, { props: { options, value: options[0].value, onchange, label: "Pick" } });
  const button = screen.getByRole("button", { name: `Pick: ${options[0].label}` });
  button.focus();
  await fireEvent.keyDown(button, { key: "Enter" });
  await waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("option"));
  return button;
}

describe("Select", () => {
  it("renders a listbox button for a short list", () => {
    const { container } = render(Select, {
      props: { options: makeOptions(3), value: "v2", onchange: vi.fn(), label: "Pick" },
    });
    const button = screen.getByRole("button", { name: "Pick: Option 2" });
    expect(button.getAttribute("aria-haspopup")).toBe("listbox");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.textContent).toContain("Option 2");
    expect(container.querySelector("select")).toBeNull();
  });

  it("names the trigger with its label and the shown value so the visible text is in the name", () => {
    render(Select, {
      props: { options: makeOptions(3), value: "v2", onchange: vi.fn(), label: "Pick" },
    });
    const button = screen.getByRole("button", { name: "Pick: Option 2" });
    expect(button.getAttribute("aria-label")).toBe("Pick: Option 2");
  });

  it("builds the trigger name through the locale's pattern, so word order follows the language", () => {
    i18n.addMessages("zz", { "ui.labelWithValue": "{value} <- {label}" }, { module: TEST_MODULE });
    i18n.setLocale("zz");
    render(Select, {
      props: { options: makeOptions(3), value: "v2", onchange: vi.fn(), label: "Pick" },
    });
    expect(screen.getByRole("button", { name: "Option 2 <- Pick" }).getAttribute("aria-label")).toBe("Option 2 <- Pick");
  });

  it("keeps the bare label as the name of the native select", () => {
    const { container } = render(Select, {
      props: { options: makeOptions(SELECT_MENU_MAX_OPTIONS + 1), value: "v1", onchange: vi.fn(), label: "Pick" },
    });
    expect(container.querySelector("select")?.getAttribute("aria-label")).toBe("Pick");
  });

  it("renders a native select for a long list", () => {
    const { container } = render(Select, {
      props: {
        options: makeOptions(SELECT_MENU_MAX_OPTIONS + 1),
        value: "v1",
        onchange: vi.fn(),
        label: "Pick",
      },
    });
    expect(container.querySelector("select")).not.toBeNull();
    expect(container.querySelector("button")).toBeNull();
  });

  it("picks with the keyboard", async () => {
    const onchange = vi.fn();
    await openSelect(onchange);
    await fireEvent.keyDown(document.activeElement as Element, { key: "ArrowDown" });
    await fireEvent.keyDown(document.activeElement as Element, { key: "ArrowDown" });
    await fireEvent.keyDown(document.activeElement as Element, { key: "Enter" });
    expect(onchange).toHaveBeenCalledWith("v3");
  });

  it("type-ahead jumps by first letter", async () => {
    const onchange = vi.fn();
    await openSelect(onchange, [
      { value: "a", label: "Apple" },
      { value: "b", label: "Banana" },
      { value: "c", label: "Cherry" },
    ]);
    await fireEvent.keyDown(document.activeElement as Element, { key: "c" });
    expect(document.activeElement?.textContent).toContain("Cherry");
    await fireEvent.keyDown(document.activeElement as Element, { key: "Enter" });
    expect(onchange).toHaveBeenCalledWith("c");
  });

  it("jumps with Home and End", async () => {
    await openSelect(vi.fn());
    await fireEvent.keyDown(document.activeElement as Element, { key: "End" });
    expect(document.activeElement?.textContent).toContain("Option 3");
    await fireEvent.keyDown(document.activeElement as Element, { key: "Home" });
    expect(document.activeElement?.textContent).toContain("Option 1");
  });

  it("marks the chosen option selected", async () => {
    render(Select, { props: { options: makeOptions(3), value: "v2", onchange: vi.fn(), label: "Pick" } });
    await fireEvent.click(screen.getByRole("button", { name: "Pick: Option 2" }));
    expect(screen.getByRole("option", { name: "Option 2" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("option", { name: "Option 1" }).getAttribute("aria-selected")).toBe("false");
  });

  it("carries each option's value as data-value", async () => {
    render(Select, { props: { options: makeOptions(3), value: "v1", onchange: vi.fn(), label: "Pick" } });
    await fireEvent.click(screen.getByRole("button", { name: "Pick: Option 1" }));
    const values = screen.getAllByRole("option").map((o) => o.getAttribute("data-value"));
    expect(values).toEqual(["v1", "v2", "v3"]);
  });

  it("cancels an option click so an enclosing label does not re-click the trigger", async () => {
    // Browsers re-click a label's control for a click inside the label unless the click is
    // cancelled; jsdom has no label activation, so the test checks the cancellation itself.
    const onchange = vi.fn();
    render(Select, { props: { options: makeOptions(3), value: "v1", onchange, label: "Pick" } });
    await fireEvent.click(screen.getByRole("button", { name: "Pick: Option 1" }));
    const notCancelled = await fireEvent.click(screen.getByRole("option", { name: "Option 2" }));
    expect(onchange).toHaveBeenCalledWith("v2");
    expect(notCancelled).toBe(false);
  });

  it("Escape closes and focuses the button", async () => {
    const button = await openSelect(vi.fn());
    await fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });
});
