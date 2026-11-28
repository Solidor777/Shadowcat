import { render, screen } from "@testing-library/svelte";
import { test, expect, vi } from "vitest";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import * as api from "@shadowcat/core";

// The breakpoint lives in ui-kit's `sizeClass`, read once at import from `matchMedia`, which jsdom
// lacks; the stand-in renders the narrow-screen branch.
vi.mock("@shadowcat/ui-kit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@shadowcat/ui-kit")>()),
  sizeClass: () => "compact",
}));

import AssetBrowser from "./AssetBrowser.svelte";

test("the narrow layout's folder-tree toggle draws an svg icon and keeps an accessible name", async () => {
  vi.spyOn(api, "queryAssets").mockResolvedValue({ items: [], next_cursor: null } as never);
  render(AssetBrowser, { props: { mode: "manage" }, context: setAppContextForTest() });
  const toggle = await screen.findByTestId("tree-toggle");
  expect(toggle.querySelector("svg")).not.toBeNull();
  expect(toggle.textContent?.trim()).toBe("");
  expect(toggle.getAttribute("aria-label")).toBe("assetBrowser.folders");
});
