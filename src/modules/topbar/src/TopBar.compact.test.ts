import { test, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/svelte";
import { tick } from "svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";

// The breakpoint lives in ui-kit's `sizeClass`, read once at import from `matchMedia`, which jsdom
// lacks; the stand-in renders the narrow-screen branch.
vi.mock("@shadowcat/ui-kit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@shadowcat/ui-kit")>()),
  sizeClass: () => "compact",
}));

import TopBar from "./TopBar.svelte";
import topBarSource from "./TopBar.svelte?raw";

/** The jsdom width getter, put back after each test. */
const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")!;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", originalOffsetWidth);
});

/** Stubs a ResizeObserver that reports one fixed width as soon as it observes, and sizes measured buttons:
 * 150px with a label, 40px as an icon alone.
 * @param width The bar width the observer reports. */
function stubBar(width: number): void {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      /** The observer callback. */
      cb: ResizeObserverCallback;
      /** Stores the callback.
       * @param cb The callback. */
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      /** Reports the fixed width at once.
       * @param target The observed element. */
      observe(target: Element): void {
        this.cb([{ target, contentRect: { width } } as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      /** No-op. */
      unobserve(): void {}
      /** No-op. */
      disconnect(): void {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.closest('[data-measure="full"]') ? 150 : 40;
    },
  });
}

test("at 300px the GM's buttons collapse to icons and keep their accessible names", async () => {
  stubBar(300);
  render(TopBar, { context: setAppContextForTest({ role: "gm" }) });
  await tick();
  for (const [id, name] of [["topbar-pause-toggle", "topbar.pause.pause"], ["topbar-invite", "topbar.invite"], ["topbar-settings", "settings.tab"]]) {
    const button = screen.getByTestId(id);
    expect(button.querySelector("svg")).not.toBeNull();
    expect(button.textContent?.trim()).toBe("");
    expect(button.getAttribute("aria-label")).toBe(name);
  }
  expect(screen.queryByRole("button", { name: "More" })).toBeNull();
});

test("at 100px the buttons that do not fit move into a More flyout and still work", async () => {
  stubBar(100);
  render(TopBar, { context: setAppContextForTest({ role: "gm" }) });
  await tick();
  expect(screen.getByTestId("topbar-pause-toggle")).toBeTruthy();
  expect(screen.queryByTestId("topbar-settings")).toBeNull();
  await fireEvent.click(screen.getByRole("button", { name: "More" }));
  expect(screen.getByTestId("topbar-settings").getAttribute("role")).toBe("menuitem");
  expect(screen.getByTestId("topbar-invite").getAttribute("data-tour")).toBe("topbar.invite");
});

test("the compact invite control draws an svg icon and keeps its accessible name", async () => {
  stubBar(300);
  render(TopBar, { context: setAppContextForTest({ role: "gm" }) });
  await tick();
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
