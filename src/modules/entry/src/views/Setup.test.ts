import { render, screen, fireEvent } from "@testing-library/svelte";
import { test, expect, vi, afterEach } from "vitest";
import Setup from "./Setup.svelte";

afterEach(() => vi.restoreAllMocks());

test("the password field offers a show/hide toggle", () => {
  render(Setup, { props: { onDone: vi.fn() } });
  expect(screen.getByRole("button", { name: "Show password" })).toBeTruthy();
});

test("focusing the token input scrolls the submit button into view", async () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
  render(Setup, { props: { onDone: vi.fn() } });
  await fireEvent.focusIn(screen.getByLabelText(/Setup token/));
  expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
  vi.unstubAllGlobals();
});
