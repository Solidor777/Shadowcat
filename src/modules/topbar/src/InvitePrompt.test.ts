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

/** Mounts a fixed-box element carrying a `data-tour` anchor id.
 * @param id The anchor id.
 * @param box The element's box in viewport pixels.
 * @returns The mounted element, which the caller removes.
 * @example const canvas = anchor("stage.canvas", { left: 100, top: 50, width: 800, height: 600 });
 */
function anchor(id: string, box: { left: number; top: number; width: number; height: number }): HTMLElement {
  const el = document.createElement("div");
  el.setAttribute("data-tour", id);
  el.getBoundingClientRect = () => ({ ...box, right: box.left + box.width, bottom: box.top + box.height, x: box.left, y: box.top }) as DOMRect;
  document.body.append(el);
  return el;
}

test("the invite prompt sits in the stage canvas's bottom-left corner, beside the notice stack at its bottom-right", () => {
  window.innerWidth = 1000;
  window.innerHeight = 800;
  const canvas = anchor("stage.canvas", { left: 100, top: 50, width: 800, height: 600 });
  try {
    const { container } = render(InvitePrompt, {
      props: { oncreate: () => {}, onlater: () => {} },
      context: setAppContextForTest({}),
    });
    const card = container.querySelector<HTMLElement>("[data-testid='invite-prompt']");
    // The 0x0 card sits one default edge offset (12px) inside the canvas's left and bottom edges.
    expect([card?.style.left, card?.style.top]).toEqual(["112px", "638px"]);
  } finally {
    canvas.remove();
  }
});

test("on the phone layout the invite prompt sits just below the stage's Open Scenes button so it never covers it", () => {
  window.innerWidth = 1000;
  window.innerHeight = 800;
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const button = anchor("stage.open-scenes", { left: 400, top: 300, width: 100, height: 40 });
  try {
    const { container } = render(InvitePrompt, {
      props: { oncreate: () => {}, onlater: () => {} },
      context: setAppContextForTest({}),
    });
    const card = container.querySelector<HTMLElement>("[data-testid='invite-prompt']");
    // The 0x0 card is centred under the button (x 450) and starts below its bottom edge (340) plus the default gap.
    expect(card?.style.left).toBe("450px");
    expect(Number.parseFloat(card?.style.top ?? "0")).toBeGreaterThanOrEqual(340);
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
