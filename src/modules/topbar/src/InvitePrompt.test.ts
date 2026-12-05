import { test, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import InvitePrompt from "./InvitePrompt.svelte";

afterEach(() => cleanup());

test("the invite prompt has exactly one primary button", () => {
  const { container } = render(InvitePrompt, {
    props: { oncreate: () => {}, onlater: () => {} },
    context: setAppContextForTest({}),
  });
  const primaries = container.querySelectorAll(".btn-primary");
  expect(primaries.length).toBe(1);
  expect(primaries[0]?.textContent?.trim()).toBe("topbar.invitePrompt.create");
});

test("the invite prompt sits at the screen's centre, not in the top-left card stack", () => {
  window.innerWidth = 1000;
  window.innerHeight = 800;
  const { container } = render(InvitePrompt, {
    props: { oncreate: () => {}, onlater: () => {} },
    context: setAppContextForTest({}),
  });
  const card = container.querySelector<HTMLElement>("[data-testid='invite-prompt']");
  // jsdom reports a 0x0 card, so the centred corner is the viewport's middle.
  expect([card?.style.left, card?.style.top]).toEqual(["500px", "400px"]);
});

test("the invite prompt's title takes the shared panel title class", () => {
  const { container } = render(InvitePrompt, {
    props: { oncreate: () => {}, onlater: () => {} },
    context: setAppContextForTest({}),
  });
  expect(container.querySelector("h2")?.classList.contains("panel-title")).toBe(true);
});
