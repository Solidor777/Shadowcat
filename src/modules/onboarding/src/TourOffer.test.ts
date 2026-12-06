import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { placeCard } from "@shadowcat/core";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import TourOffer from "./TourOffer.svelte";
import offerSource from "./TourOffer.svelte?raw";
import hintSource from "./TourHint.svelte?raw";
import { makeController, tour } from "./__fixtures__/harness";

afterEach(cleanup);

/** Renders the toast over a controller that has made its offer.
 * @returns The render result, controller and settings.
 * @example
 * ```ts
 * const { view } = await offered();
 * ```
 */
async function offered() {
  const handle = makeController({ tours: [tour()], mounted: ["example.a"] });
  await handle.controller.evaluate();
  const view = render(TourOffer, { props: { controller: handle.controller }, context: setAppContextForTest() });
  return { ...handle, view };
}

describe("TourOffer", () => {
  it("shows the three choices and takes no focus", async () => {
    const { view } = await offered();
    expect(view.getByTestId("tour-offer-start")).toBeTruthy();
    expect(view.getByTestId("tour-offer-later")).toBeTruthy();
    expect(view.getByTestId("tour-offer-never")).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });

  it("Start runs the tour", async () => {
    const { view, controller } = await offered();
    await fireEvent.click(view.getByTestId("tour-offer-start"));
    expect(controller.active?.tour.id).toBe("example.intro");
  });

  it("Not now dismisses and records the tour as done", async () => {
    const { view, controller, settings } = await offered();
    await fireEvent.click(view.getByTestId("tour-offer-later"));
    expect(controller.offer).toBeNull();
    expect(settings.writes).toEqual([{ "g:example.intro": 1 }]);
  });

  it("Turn off tours records the switch and the tour as done", async () => {
    const { view, controller, settings } = await offered();
    await fireEvent.click(view.getByTestId("tour-offer-never"));
    expect(controller.offer).toBeNull();
    expect(settings.slice).toEqual({ disabled: true, "g:example.intro": 1 });
  });

  it("Turn off tours is the quiet ghost button and the other two are not", async () => {
    const { view } = await offered();
    expect(view.getByTestId("tour-offer-never").classList.contains("btn-ghost")).toBe(true);
    expect(view.getByTestId("tour-offer-later").classList.contains("btn-ghost")).toBe(false);
    expect(view.getByTestId("tour-offer-start").classList.contains("btn-ghost")).toBe(false);
  });

  it("labels the three buttons Take the tour, Not now and Turn off tours", async () => {
    const { view } = await offered();
    expect(view.getByTestId("tour-offer-start").textContent?.trim()).toBe("onboarding.offer.start");
    expect(view.getByTestId("tour-offer-later").textContent?.trim()).toBe("onboarding.offer.later");
    expect(view.getByTestId("tour-offer-never").textContent?.trim()).toBe("onboarding.offer.never");
  });
});

describe("TourOffer placement", () => {
  it("the offer and the hint take the default card placement from the shared action and set no position of their own", () => {
    for (const source of [offerSource, hintSource]) {
      expect(source).toMatch(/use:placedCard(\s|>)/);
      expect(source).not.toMatch(/\b(top|left|right|bottom):/);
      expect(source).not.toMatch(/--notify-stack-extent/);
      expect(source).not.toMatch(/top:\s*50%/);
    }
  });

  it("on a narrow screen the offer and the hint span the width", () => {
    for (const [source, selector] of [[offerSource, "offer"], [hintSource, "hint"]]) {
      const narrow = new RegExp(`@media not all and \\(min-width: 48rem\\) \\{\\s*\\.${selector} \\{([^}]*)\\}`).exec(source)?.[1] ?? "";
      expect(narrow).toMatch(/width:\s*calc\(100vw - var\(--space-3\) \* 2\)/);
      expect(narrow).toMatch(/max-width:\s*none/);
    }
  });

  it("the offer and the hint are narrower than a notice and carry no copy of the rail's width formula", () => {
    for (const [source, width] of [[offerSource, "15rem"], [hintSource, "18rem"]]) {
      expect(source).toMatch(new RegExp(`max-width:\\s*min\\(${width},\\s*calc\\(100vw - var\\(--space-3\\) \\* 2\\)\\)`));
      expect(source).not.toMatch(/--toolrail-width/);
    }
  });

  it("a tour offer with no placement of its own stands in the stage canvas's bottom-right corner", async () => {
    const box = { left: 100, top: 50, width: 800, height: 600 };
    const anchor = document.createElement("div");
    anchor.setAttribute("data-tour", "stage.canvas");
    anchor.getBoundingClientRect = () => ({ ...box, right: box.left + box.width, bottom: box.top + box.height, x: box.left, y: box.top }) as DOMRect;
    document.body.append(anchor);
    try {
      const { view } = await offered();
      const card = view.getByTestId("tour-offer");
      const corner = placeCard(
        { screen: "bottom-right", element: { spot: "bottom-right", box, inside: true } },
        { width: card.offsetWidth, height: card.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
        16,
      );
      expect([card.style.left, card.style.top]).toEqual([`${corner.left}px`, `${corner.top}px`]);
      expect(corner.left).toBeLessThanOrEqual(box.left + box.width);
      expect(corner.top).toBeLessThanOrEqual(box.top + box.height);
    } finally {
      anchor.remove();
    }
  });

  it("the offer is positioned on screen when it mounts", async () => {
    const { view } = await offered();
    const card = view.getByTestId("tour-offer");
    expect(card.style.left).not.toBe("");
    expect(card.style.top).not.toBe("");
  });
});

describe("TourOffer primary", () => {
  it("Tour offer has exactly one primary button", async () => {
    const { view } = await offered();
    const primary = view.container.querySelectorAll(".btn-primary");
    expect(primary).toHaveLength(1);
    expect(primary[0].textContent?.trim()).toBe("onboarding.offer.start");
  });
});
