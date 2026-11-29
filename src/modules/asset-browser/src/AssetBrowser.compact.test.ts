import { render, screen, fireEvent, waitFor } from "@testing-library/svelte";
import { test, expect, vi, beforeEach, afterEach } from "vitest";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import * as api from "@shadowcat/core";
import AssetBrowser from "./AssetBrowser.svelte";
import { assetLayoutPreference } from "./layoutPreference.svelte";
import { buildFolderDoc } from "./folderOps";

beforeEach(() => {
  assetLayoutPreference.set("auto");
  vi.spyOn(api, "queryAssets").mockResolvedValue({ items: [], next_cursor: null } as never);
});
afterEach(() => vi.restoreAllMocks());

/** Stubs the box every element measures as, which the browser reads for its automatic layout. */
function stubSize(width: number, height: number): void {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(height);
}

/** Renders the browser over a store holding one folder. */
function mount() {
  const store = new api.DocumentStore();
  store.seedDocuments([{ ...buildFolderDoc("w1", "maps", null), id: "f1" }]);
  return render(AssetBrowser, {
    props: { mode: "manage" },
    context: setAppContextForTest({ store, documents: store }),
  });
}

test("a tall tablet-sized panel on Auto stacks vertically and shows the folder drop-down", async () => {
  stubSize(834, 1194);
  mount();
  const root = await screen.findByTestId("asset-browser");
  expect(root.classList.contains("vertical")).toBe(true);
  expect(root.classList.contains("horizontal")).toBe(false);
  expect(screen.getByTestId("folder-dropdown")).toBeTruthy();
  expect(screen.queryByTestId("folder-node-all")).toBeNull();
  expect(screen.queryByTestId("tree-toggle")).toBeNull();
});

test("a wide desktop panel on Auto sits the folder tree and controls in a side column", async () => {
  stubSize(1200, 700);
  mount();
  const root = await screen.findByTestId("asset-browser");
  expect(root.classList.contains("horizontal")).toBe(true);
  expect(screen.getByTestId("folder-node-f1")).toBeTruthy();
  expect(screen.queryByTestId("folder-dropdown")).toBeNull();
  const side = screen.getByTestId("asset-browser-tree");
  expect(side.contains(screen.getByTestId("filter-query"))).toBe(true);
  expect(side.contains(screen.getByTestId("folder-node-all"))).toBe(true);
});

test("the Filters layout setting forces a layout whatever the size", async () => {
  stubSize(1200, 700);
  mount();
  await screen.findByTestId("folder-node-all");
  await fireEvent.click(screen.getByTestId("filter-toggle"));
  await fireEvent.click(screen.getByTestId("filter-layout"));
  const vertical = Array.from(document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')).find((o) => o.dataset.value === "vertical");
  await fireEvent.click(vertical as HTMLElement);
  await waitFor(() => expect(screen.getByTestId("asset-browser").classList.contains("vertical")).toBe(true));
  expect(screen.getByTestId("folder-dropdown")).toBeTruthy();
  expect(assetLayoutPreference.value).toBe("vertical");
});
