import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import type { TourPlacement } from "@shadowcat/core";
import TourOverlay from "./TourOverlay.svelte";
import { domController, mountAnchor } from "./__fixtures__/dom";
import { threeStepTour, tour } from "./__fixtures__/harness";
import overlaySource from "./TourOverlay.svelte?raw";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

/** Renders the overlay over a started tour.
 * @param over The tour to run.
 * @returns The render result, the controller and its settings.
 * @example
 * ```ts
 * const { controller } = open(tour());
 * ```
 */
function open(over = threeStepTour()) {
  const handle = domController([over]);
  expect(handle.controller.start(over)).toBe(true);
  const view = render(TourOverlay, {
    props: { controller: handle.controller },
    context: setAppContextForTest(),
  });
  return { ...handle, view };
}

describe("TourOverlay content", () => {
  it("shows the step's title, body and position as an accessible dialog", () => {
    mountAnchor("example.a");
    mountAnchor("example.b");
    const { view } = open();
    const card = view.getByTestId("tour-card");
    expect(card.getAttribute("role")).toBe("dialog");
    expect(card.getAttribute("aria-modal")).toBe("true");
    expect(view.getByText("example.a.title")).toBeTruthy();
    expect(view.getByText("example.a.body")).toBeTruthy();
    expect(view.getByTestId("tour-count").textContent).toBe("onboarding.step");
  });

  it("walks the shown steps with Next and Back and offers Done on the last", async () => {
    mountAnchor("example.a");
    mountAnchor("example.c");
    const { view, controller } = open();
    expect(view.getByTestId("tour-next").textContent?.trim()).toBe("onboarding.next");
    expect((view.getByTestId("tour-back") as HTMLButtonElement).disabled).toBe(true);
    await fireEvent.click(view.getByTestId("tour-next"));
    expect(controller.active?.stepIndex).toBe(2);
    expect(view.getByText("example.c.title")).toBeTruthy();
    expect(view.getByTestId("tour-next").textContent?.trim()).toBe("onboarding.done");
    await fireEvent.click(view.getByTestId("tour-back"));
    expect(controller.active?.stepIndex).toBe(0);
  });

  it("Done ends the tour and records it", async () => {
    mountAnchor("example.a");
    const { view, controller, settings } = open(tour({ version: 2 }));
    await fireEvent.click(view.getByTestId("tour-next"));
    expect(controller.active).toBeNull();
    expect(settings.writes).toEqual([{ "g:example.intro": 2 }]);
  });

  it("Skip ends the tour and records it", async () => {
    mountAnchor("example.a");
    mountAnchor("example.b");
    const { view, controller, settings } = open();
    await fireEvent.click(view.getByTestId("tour-skip"));
    expect(controller.active).toBeNull();
    expect(settings.writes).toEqual([{ "g:example.intro": 1 }]);
  });
});

describe("TourOverlay spotlight", () => {
  it("surrounds the anchor's first element child with padding", () => {
    const target = mountAnchor("example.a");
    target.getBoundingClientRect = () => ({ left: 10, top: 20, width: 30, height: 40 }) as DOMRect;
    const { view } = open(tour());
    const hole = view.getByTestId("tour-spotlight");
    expect(hole.style.left).toBe("6px");
    expect(hole.style.top).toBe("16px");
    expect(hole.style.width).toBe("38px");
    expect(hole.style.height).toBe("48px");
  });

  it("dims around the target with four scrim parts and leaves the spotlight without a shadow", () => {
    const target = mountAnchor("example.a");
    target.getBoundingClientRect = () => ({ left: 10, top: 20, width: 30, height: 40 }) as DOMRect;
    const { view } = open(tour());
    expect(view.getAllByTestId("tour-scrim")).toHaveLength(4);
    expect(view.getByTestId("tour-spotlight")).toBeTruthy();
    // jsdom applies no component styles, so the stylesheet text is read directly: the dimming
    // must come from the scrim boxes, never from a box-shadow spread.
    expect(overlaySource).not.toMatch(/box-shadow:\s*0 0 0 100vmax/);
    // The padded hole spans x 6..44 and y 16..64 of the viewport, so the boxes are the strips
    // above, below, left of and right of it.
    const box = (el: HTMLElement) => [el.style.left, el.style.top, el.style.width, el.style.height];
    const { innerWidth: w, innerHeight: h } = window;
    expect(view.getAllByTestId("tour-scrim").map(box)).toEqual([
      ["0px", "0px", `${w}px`, "16px"],
      ["0px", "64px", `${w}px`, `${h - 64}px`],
      ["0px", "16px", "6px", "48px"],
      ["44px", "16px", `${w - 44}px`, "48px"],
    ]);
  });

  it("clamps an off-screen target to zero-size scrim boxes, never negative ones", () => {
    const target = mountAnchor("example.a");
    target.getBoundingClientRect = () => ({ left: -300, top: -300, width: 30, height: 40 }) as DOMRect;
    const { view } = open(tour());
    for (const part of view.getAllByTestId("tour-scrim")) {
      expect(parseFloat(part.style.width)).toBeGreaterThanOrEqual(0);
      expect(parseFloat(part.style.height)).toBeGreaterThanOrEqual(0);
    }
    const [, , left, right] = view.getAllByTestId("tour-scrim");
    expect([left.style.width, left.style.height, right.style.height]).toEqual(["0px", "0px", "0px"]);
  });

  it("moves the scrim boxes with the same transition as the outline", () => {
    const rule = /:global\(:root:not\(\[data-reduced-motion\]\)\) \.scrim,/;
    expect(overlaySource).toMatch(rule);
  });

  it("draws no scrim parts when the step has no target", async () => {
    mountAnchor("example.a");
    const { view } = open(tour());
    document.querySelector("[data-tour]")?.remove();
    await fireEvent(window, new Event("resize"));
    expect(view.queryAllByTestId("tour-scrim")).toHaveLength(0);
  });

  it("drops the spotlight when the anchor unmounts and the window resizes", async () => {
    mountAnchor("example.a");
    const { view } = open(tour());
    expect(view.queryByTestId("tour-spotlight")).not.toBeNull();
    document.querySelector("[data-tour]")?.remove();
    await fireEvent(window, new Event("resize"));
    expect(view.queryByTestId("tour-spotlight")).toBeNull();
    expect(view.getByTestId("tour-card")).toBeTruthy();
  });
});

describe("TourOverlay keyboard and focus", () => {
  it("focuses the primary button when it opens", () => {
    mountAnchor("example.a");
    const { view } = open(tour());
    expect(document.activeElement).toBe(view.getByTestId("tour-next"));
  });

  it("Escape ends the tour like Skip", async () => {
    mountAnchor("example.a");
    const { controller, settings } = open(tour());
    await fireEvent.keyDown(window, { key: "Escape" });
    expect(controller.active).toBeNull();
    expect(settings.writes).toEqual([{ "g:example.intro": 1 }]);
  });

  it("traps Tab inside the card", async () => {
    mountAnchor("example.a");
    mountAnchor("example.b");
    const { view } = open();
    const card = view.getByTestId("tour-card");
    const next = view.getByTestId("tour-next");
    expect(document.activeElement).toBe(next);
    await fireEvent.keyDown(card, { key: "Tab" });
    expect(document.activeElement).toBe(view.getByTestId("tour-skip"));
    const skip = view.getByTestId("tour-skip");
    skip.focus();
    await fireEvent.keyDown(card, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(next);
  });

  it("returns focus to the element that had it before the tour opened", () => {
    mountAnchor("example.a");
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const { view } = open(tour());
    expect(document.activeElement).not.toBe(opener);
    view.unmount();
    expect(document.activeElement).toBe(opener);
  });
});

describe("TourOverlay shared styles", () => {
  it("Tour card has exactly one primary button", () => {
    mountAnchor("example.a");
    mountAnchor("example.b");
    const { view } = open();
    const primary = view.container.querySelectorAll(".btn-primary");
    expect(primary).toHaveLength(1);
    expect(primary[0].textContent?.trim()).toBe("onboarding.next");
  });

  it("the tour card enters with the shared drop entrance", () => {
    mountAnchor("example.a");
    const { view } = open(tour());
    expect(view.getByTestId("tour-card").classList.contains("sc-enter-drop")).toBe(true);
  });
});

describe("TourOverlay card placement", () => {
  /** A one-step tour whose card goes where `placement` says.
   * @param placement The step's placement.
   * @returns The tour.
   * @example const t = placed({ spot: "bottom-middle" });
   */
  function placed(placement: TourPlacement) {
    const base = tour();
    return tour({ steps: [{ ...base.steps[0], placement }] });
  }

  it("puts the card the offset below the target when the step names a spot around it", () => {
    const target = mountAnchor("example.a");
    target.getBoundingClientRect = () => ({ left: 400, top: 300, width: 100, height: 40 }) as DOMRect;
    const { view } = open(placed({ spot: "bottom-middle", offset: { y: 20 } }));
    const card = view.getByTestId("tour-card");
    expect(card.style.top).toBe("360px");
  });

  it("centres the card on the screen when the step names no spot", () => {
    const target = mountAnchor("example.a");
    target.getBoundingClientRect = () => ({ left: 400, top: 300, width: 100, height: 40 }) as DOMRect;
    const { view } = open(placed({ screen: "centre" }));
    const card = view.getByTestId("tour-card");
    expect([card.style.left, card.style.top]).toEqual([`${window.innerWidth / 2}px`, `${window.innerHeight / 2}px`]);
  });

  it("puts the card above the target on the phone layout when the step gives a compact spot", () => {
    const real = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: false, media: query }) as MediaQueryList) as typeof window.matchMedia;
    const target = mountAnchor("example.a");
    target.getBoundingClientRect = () => ({ left: 400, top: 700, width: 100, height: 40 }) as DOMRect;
    const { view } = open(placed({ spot: "bottom-middle", offset: { y: 20 }, compact: { spot: "top-middle", offset: { y: 20 } } }));
    expect(view.getByTestId("tour-card").style.top).toBe("680px");
    window.matchMedia = real;
  });

  it("uses the step's screen spot when the target has no box on screen", () => {
    const target = mountAnchor("example.a");
    target.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 }) as DOMRect;
    const { view } = open(placed({ spot: "bottom-middle", screen: "top-left", offset: { x: 0, y: 0 } }));
    const card = view.getByTestId("tour-card");
    expect([card.style.left, card.style.top]).toEqual(["0px", "0px"]);
  });
});
