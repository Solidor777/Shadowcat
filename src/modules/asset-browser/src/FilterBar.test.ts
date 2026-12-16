import { render, screen, fireEvent } from "@testing-library/svelte";
import { test, expect, vi } from "vitest";
import { pickOption, readOptions, setAppContextForTest } from "@shadowcat/ui-kit/test";
import FilterBar from "./FilterBar.svelte";
import type { FilterState } from "./filterState";

/** Opens the Filters popover, which holds every control but the search field. */
async function openFilters(): Promise<void> {
  await fireEvent.click(screen.getByTestId("filter-toggle"));
}

const BASE: FilterState = { query: "", queryIsRegex: false, tags: [], kind: undefined, sort: "modified", sortDir: "desc", favoritesOnly: false };

test("the favorites toggle flips favoritesOnly", async () => {
  const onChange = vi.fn();
  render(FilterBar, { props: { filter: BASE, onChange }, context: setAppContextForTest() });
  await openFilters();
  await fireEvent.click(screen.getByTestId("filter-favorites"));
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ favoritesOnly: true }));
});

test("the view-mode buttons report the chosen layout and mark the active one", async () => {
  const onViewModeChange = vi.fn();
  render(FilterBar, {
    props: { filter: BASE, onChange: vi.fn(), viewMode: "list", onViewModeChange },
    context: setAppContextForTest(),
  });
  await openFilters();
  expect(screen.getByTestId("view-mode-list").getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByTestId("view-mode-grid").getAttribute("aria-pressed")).toBe("false");
  await fireEvent.click(screen.getByTestId("view-mode-grid"));
  expect(onViewModeChange).toHaveBeenCalledWith("grid");
});

test("the list-view button draws an svg icon and keeps its accessible name", async () => {
  render(FilterBar, {
    props: { filter: BASE, onChange: vi.fn(), viewMode: "list", onViewModeChange: vi.fn() },
    context: setAppContextForTest(),
  });
  await openFilters();
  const button = screen.getByTestId("view-mode-list");
  expect(button.querySelector("svg")).not.toBeNull();
  expect(button.textContent?.trim()).toBe("");
  expect(button.getAttribute("aria-label")).toBe("assetBrowser.viewList");
});

test("the grid-view button draws an svg icon and keeps its accessible name", async () => {
  render(FilterBar, {
    props: { filter: BASE, onChange: vi.fn(), viewMode: "grid", onViewModeChange: vi.fn() },
    context: setAppContextForTest(),
  });
  await openFilters();
  const button = screen.getByTestId("view-mode-grid");
  expect(button.querySelector("svg")).not.toBeNull();
  expect(button.textContent?.trim()).toBe("");
  expect(button.getAttribute("aria-label")).toBe("assetBrowser.viewGrid");
});

test("the favorites toggle draws a star svg icon beside its text label, with no glyph", async () => {
  render(FilterBar, { props: { filter: BASE, onChange: vi.fn() }, context: setAppContextForTest() });
  await openFilters();
  const button = screen.getByTestId("filter-favorites");
  expect(button.querySelector("svg")).not.toBeNull();
  expect(button.textContent?.trim()).toBe("assetBrowser.favoritesOnly");
});

test("typing a query emits the updated filter state", async () => {
  const onChange = vi.fn();
  render(FilterBar, { props: { filter: BASE, onChange }, context: setAppContextForTest() });
  await fireEvent.input(screen.getByTestId("filter-query"), { target: { value: "drag" } });
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ query: "drag" }));
});

test("the regex toggle flips queryIsRegex", async () => {
  const onChange = vi.fn();
  render(FilterBar, { props: { filter: BASE, onChange }, context: setAppContextForTest() });
  await fireEvent.click(screen.getByTestId("filter-regex-toggle"));
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ queryIsRegex: true }));
});

test("committing the tag input adds a chip; its remove button drops it", async () => {
  const onChange = vi.fn();
  render(FilterBar, {
    props: { filter: { ...BASE, tags: ["map"] }, onChange },
    context: setAppContextForTest(),
  });
  await openFilters();
  const input = screen.getByTestId("filter-tag-input");
  await fireEvent.input(input, { target: { value: "hero" } });
  await fireEvent.keyDown(input, { key: "Enter" });
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ tags: ["map", "hero"] }));

  await fireEvent.click(screen.getByTestId("filter-tag-remove-map"));
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ tags: [] }));
});

test("the kind and sort selects carry accessible names", async () => {
  render(FilterBar, { props: { filter: BASE, onChange: vi.fn() }, context: setAppContextForTest() });
  await openFilters();
  expect(screen.getByLabelText(/^assetBrowser\.filterKind(: .*)?$/)).toBe(screen.getByTestId("filter-kind"));
  expect(screen.getByLabelText(/^assetBrowser\.filterSort(: .*)?$/)).toBe(screen.getByTestId("filter-sort"));
});

test("the kind and sort controls render as listbox buttons", async () => {
  render(FilterBar, { props: { filter: BASE, onChange: vi.fn() }, context: setAppContextForTest() });
  await openFilters();
  expect(screen.getByTestId("filter-kind").getAttribute("aria-haspopup")).toBe("listbox");
  expect(screen.getByTestId("filter-sort").getAttribute("aria-haspopup")).toBe("listbox");
});

test("kind and sort selects emit their values", async () => {
  const onChange = vi.fn();
  render(FilterBar, { props: { filter: BASE, onChange }, context: setAppContextForTest() });
  await openFilters();
  await pickOption(screen.getByTestId("filter-kind"), { value: "image" });
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ kind: "image" }));
  await pickOption(screen.getByTestId("filter-kind"), { value: "pdf" });
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "pdf" }));
  await pickOption(screen.getByTestId("filter-kind"), { value: "video" });
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "video" }));
  await pickOption(screen.getByTestId("filter-sort"), { value: "size" });
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ sort: "size" }));
});

test("the row holds the search field and the Filters button; the filter groups wait inside the popover", async () => {
  render(FilterBar, { props: { filter: BASE, onChange: vi.fn(), viewMode: "grid", onViewModeChange: vi.fn() }, context: setAppContextForTest() });
  expect(screen.getByTestId("filter-query")).toBeTruthy();
  expect(screen.getByTestId("filter-regex-toggle")).toBeTruthy();
  expect(screen.getByTestId("filter-toggle").textContent).toContain("assetBrowser.filters");
  for (const id of ["filter-tag-input", "filter-kind", "filter-sort", "filter-favorites", "view-mode-grid", "filter-vfx"]) {
    expect(screen.queryByTestId(id), id).toBeNull();
  }
  await openFilters();
  for (const id of ["filter-tag-input", "filter-kind", "filter-sort", "filter-favorites", "view-mode-grid", "filter-vfx"]) {
    expect(screen.getByTestId(id), id).toBeTruthy();
  }
  expect(screen.getByRole("dialog").contains(screen.getByTestId("filter-kind"))).toBe(true);
});

test("the Filters button shows a count of the filter groups that differ from their defaults", () => {
  const { unmount } = render(FilterBar, { props: { filter: BASE, onChange: vi.fn() }, context: setAppContextForTest() });
  expect(screen.queryByTestId("filter-count")).toBeNull();
  unmount();
  render(FilterBar, {
    props: { filter: { ...BASE, tags: ["map"], kind: "image", sort: "name", favoritesOnly: true }, onChange: vi.fn() },
    context: setAppContextForTest(),
  });
  expect(screen.getByTestId("filter-count").textContent).toBe("4");
});

test("the layout select reports the chosen layout", async () => {
  const onLayoutChange = vi.fn();
  render(FilterBar, { props: { filter: BASE, onChange: vi.fn(), layout: "auto", onLayoutChange }, context: setAppContextForTest() });
  await openFilters();
  const trigger = screen.getByTestId("filter-layout");
  expect(trigger.getAttribute("aria-haspopup")).toBe("listbox");
  await pickOption(trigger, { value: "horizontal" });
  expect(onLayoutChange).toHaveBeenCalledWith("horizontal");
});

test("the regex toggle is announced by name, not only by its hover title", () => {
  render(FilterBar, { props: { filter: BASE, onChange: vi.fn() }, context: setAppContextForTest() });
  const toggle = screen.getByRole("button", { name: "assetBrowser.filterRegex" });
  expect(toggle).toBe(screen.getByTestId("filter-regex-toggle"));
  expect(toggle.getAttribute("aria-label")).toBe("assetBrowser.filterRegex");
});

test("offers Date modified, Name and Size", async () => {
  render(FilterBar, { props: { filter: BASE, onChange: vi.fn() }, context: setAppContextForTest() });
  await openFilters();
  const { values, labels } = await readOptions(screen.getByTestId("filter-sort"));
  expect(values).toEqual(["modified", "name", "size"]);
  expect(labels[0]).toBe("assetBrowser.sortModified");
});

test("choosing a sort sets that sort's default direction", async () => {
  const onChange = vi.fn();
  render(FilterBar, { props: { filter: BASE, onChange }, context: setAppContextForTest() });
  await openFilters();
  await pickOption(screen.getByTestId("filter-sort"), { value: "name" });
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ sort: "name", sortDir: "asc" }));
  await pickOption(screen.getByTestId("filter-sort"), { value: "size" });
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ sort: "size", sortDir: "desc" }));
});

test("the direction button flips the direction and names the current one", async () => {
  const onChange = vi.fn();
  render(FilterBar, { props: { filter: BASE, onChange }, context: setAppContextForTest() });
  await openFilters();
  const button = screen.getByTestId("filter-sort-dir");
  expect(button.getAttribute("title")).toBe("assetBrowser.sortDescending");
  expect(button.getAttribute("aria-label")).toBe("assetBrowser.sortDirection");
  await fireEvent.click(button);
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ sortDir: "asc" }));
});
