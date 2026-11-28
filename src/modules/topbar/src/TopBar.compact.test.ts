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

test("the compact title keeps no fixed width cap and truncates with an ellipsis only when squeezed", () => {
  // jsdom applies no component styles, so the rules are read from the source. A fixed cap would clip the
  // product name where it fits; the title shrinks through its own `min-width: 0` once the layout's
  // column track no longer grows to the row's minimum width.
  const compactRules = [...topBarSource.matchAll(/\.topbar\.compact \.title\s*\{([^}]*)\}/g)].map((m) => m[1]).join("");
  expect(compactRules).not.toMatch(/max-width/);
  const title = topBarSource.match(/\n\s*\.title\s*\{([^}]*)\}/)?.[1] ?? "";
  expect(title).toContain("min-width: 0");
  const app = topBarSource.match(/\.title \.app\s*\{([^}]*)\}/)?.[1] ?? "";
  expect(app).toContain("text-overflow: ellipsis");
  expect(app).toContain("overflow: hidden");
});
