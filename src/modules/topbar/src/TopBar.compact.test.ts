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
import topBarSource from "./TopBar.svelte?raw";

afterEach(() => cleanup());

test("the compact invite control draws an svg icon and keeps its accessible name", () => {
  render(TopBar, { context: setAppContextForTest({ role: "gm" }) });
  const invite = screen.getByTestId("topbar-invite");
  expect(invite.querySelector("svg")).not.toBeNull();
  expect(invite.textContent?.trim()).toBe("");
  expect(invite.getAttribute("aria-label")).toBe("topbar.invite");
});

test("the compact title drops the app mark so the row fits a 360 px phone", () => {
  const { container } = render(TopBar, { context: setAppContextForTest({ role: "gm" }) });
  expect(container.querySelector(".app-mark")).toBeNull();
  expect(screen.getByTestId("topbar-title").textContent).toContain("app.name");
});

test("the compact title is width-capped and truncates with an ellipsis", () => {
  // jsdom applies no component styles, so the rule is read from the source. The cap bounds the title's
  // contribution to the row's minimum width, which the layout grid's 1fr track would otherwise grow to.
  const rule = topBarSource.match(/\.topbar\.compact \.title\s*\{([^}]*)\}/)?.[1] ?? "";
  expect(rule).toMatch(/max-width:\s*[\d.]+rem/);
  const app = topBarSource.match(/\.title \.app\s*\{([^}]*)\}/)?.[1] ?? "";
  expect(app).toContain("text-overflow: ellipsis");
  expect(app).toContain("overflow: hidden");
});
