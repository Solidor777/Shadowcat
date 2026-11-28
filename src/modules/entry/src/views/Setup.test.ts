import { render, screen, fireEvent } from "@testing-library/svelte";
import { test, expect, vi, afterEach } from "vitest";
import Setup from "./Setup.svelte";

/** The jsdom `scrollIntoView` (absent in jsdom, so usually undefined) captured before any test replaces it. */
const originalScrollIntoView = Element.prototype.scrollIntoView;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalScrollIntoView === undefined) Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  else Element.prototype.scrollIntoView = originalScrollIntoView;
});

test("the password field offers a show/hide toggle", () => {
  render(Setup, { props: { onDone: vi.fn() } });
  expect(screen.getByRole("button", { name: "Show password" })).toBeTruthy();
});

test("focusing the token input scrolls the submit button into view", async () => {
  Element.prototype.scrollIntoView = vi.fn();
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
  render(Setup, { props: { onDone: vi.fn() } });
  await fireEvent.focusIn(screen.getByLabelText(/Setup token/));
  expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
  expect(scroll.mock.contexts[0]).toBe(screen.getByRole("button", { name: "Create admin" }));
});