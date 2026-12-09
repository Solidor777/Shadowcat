import { test, expect, afterEach, vi } from "vitest";
import { render, cleanup } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import InvitePrompt from "./InvitePrompt.svelte";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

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
  // jsdom reports a 0x0 card, so the centred corner is the viewport's middle, shifted left by 6em (96px).
  expect([card?.style.left, card?.style.top]).toEqual(["404px", "400px"]);
});

test("the invite prompt sits just below the stage's Open scenes button so it never covers it", () => {
  window.innerWidth = 1000;
  window.innerHeight = 800;
  const button = document.createElement("button");
  button.setAttribute("data-tour", "stage.open-scenes");
  const box = { left: 400, top: 300, width: 100, height: 40 };
  button.getBoundingClientRect = () => ({ ...box, right: 500, bottom: 340, x: 400, y: 300 }) as DOMRect;
  document.body.append(button);
  try {
    const { container } = render(InvitePrompt, {
      props: { oncreate: () => {}, onlater: () => {} },
      context: setAppContextForTest({}),
    });
    const card = container.querySelector<HTMLElement>("[data-testid='invite-prompt']");
    // The 0x0 card is centred under the button (x 450) less the 6em (96px) shift and starts below its bottom edge (340) plus the default gap.
    expect(card?.style.left).toBe("354px");
    expect(Number.parseFloat(card?.style.top ?? "0")).toBeGreaterThanOrEqual(340);
  } finally {
    button.remove();
  }
});

test("on the phone layout the invite prompt stays centred under the Open scenes button, with no shift", () => {
  window.innerWidth = 1000;
  window.innerHeight = 800;
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const button = document.createElement("button");
  button.setAttribute("data-tour", "stage.open-scenes");
  button.getBoundingClientRect = () => ({ left: 400, top: 300, width: 100, height: 40, right: 500, bottom: 340, x: 400, y: 300 }) as DOMRect;
  document.body.append(button);
  try {
    const { container } = render(InvitePrompt, {
      props: { oncreate: () => {}, onlater: () => {} },
      context: setAppContextForTest({}),
    });
    expect(container.querySelector<HTMLElement>("[data-testid='invite-prompt']")?.style.left).toBe("450px");
  } finally {
    button.remove();
  }
});

test("the invite prompt's title takes the shared panel title class", () => {
  const { container } = render(InvitePrompt, {
    props: { oncreate: () => {}, onlater: () => {} },
    context: setAppContextForTest({}),
  });
  expect(container.querySelector("h2")?.classList.contains("panel-title")).toBe(true);
});
