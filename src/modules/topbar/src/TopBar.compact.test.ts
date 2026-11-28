import { test, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";

// The breakpoint lives in ui-kit's `sizeClass`, read once at import from `matchMedia`, which jsdom
// lacks; the stand-in renders the narrow-screen branch.
vi.mock("@shadowcat/ui-kit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@shadowcat/ui-kit")>()),
  sizeClass: () => "compact",
}));

import TopBar from "./TopBar.svelte";

afterEach(() => cleanup());

test("the compact invite control draws an svg icon and keeps its accessible name", () => {
  render(TopBar, { context: setAppContextForTest({ role: "gm" }) });
  const invite = screen.getByTestId("topbar-invite");
  expect(invite.querySelector("svg")).not.toBeNull();
  expect(invite.textContent?.trim()).toBe("");
  expect(invite.getAttribute("aria-label")).toBe("topbar.invite");
});
