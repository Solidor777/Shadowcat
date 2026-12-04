import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/svelte";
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

  it("labels the three buttons Take the tour, Not now and Turn off tours", async () => {
    const { view } = await offered();
    expect(view.getByTestId("tour-offer-start").textContent?.trim()).toBe("onboarding.offer.start");
    expect(view.getByTestId("tour-offer-later").textContent?.trim()).toBe("onboarding.offer.later");
    expect(view.getByTestId("tour-offer-never").textContent?.trim()).toBe("onboarding.offer.never");
  });
});

describe("TourOffer placement", () => {
  it("the offer sits above the notice stack and never centres in the viewport", () => {
    expect(offerSource).toMatch(/bottom:\s*calc\(var\(--statusbar-height\)[^;]*var\(--notify-stack-extent, 0px\)\)/);
    expect(offerSource).toMatch(/@media \(pointer: coarse\) \{\s*bottom:\s*calc\(max\(var\(--statusbar-height\)[^;]*var\(--notify-stack-extent, 0px\)\)/);
    expect(offerSource).not.toMatch(/top:\s*50%/);
  });

  it("on a narrow screen the offer spans the width under the top bar and under the notice stack, clear of the bottom switcher tabs and the mid-screen composer", () => {
    const narrow = /@media not all and \(min-width: 48rem\) \{\s*\.offer \{([^}]*)\}/.exec(offerSource)?.[1] ?? "";
    expect(narrow).toMatch(/top:\s*calc\(var\(--topbar-height\)[^;]*var\(--notify-stack-extent, 0px\)\)/);
    expect(narrow).toMatch(/bottom:\s*auto/);
    expect(narrow).toMatch(/max-width:\s*none/);
  });

  it("the hint sits above the notice stack, except on a narrow screen where the stack is at the top", () => {
    expect(hintSource).toMatch(/--stack-offset:\s*var\(--notify-stack-extent, 0px\)/);
    expect(hintSource).toMatch(/bottom:\s*calc\(var\(--statusbar-height\)[^;]*var\(--stack-offset\)\)/);
    expect(hintSource).toMatch(/bottom:\s*calc\(max\(var\(--statusbar-height\)[^;]*var\(--stack-offset\)\)/);
    const narrow = /@media not all and \(min-width: 48rem\) \{\s*\.hint \{([^}]*)\}/.exec(hintSource)?.[1] ?? "";
    expect(narrow).toMatch(/--stack-offset:\s*0px/);
  });
});

describe("tour toast placement against the tool rail", () => {
  it("the offer and the hint both start right of --toolrail-width and carry no copy of the rail's width formula", () => {
    for (const source of [offerSource, hintSource]) {
      expect(source).toMatch(/left:\s*calc\(var\(--toolrail-width\)\s*\+\s*var\(--space-3\)\)/);
      expect(source).toMatch(/max-width:\s*min\(24rem,\s*calc\(100vw - calc\(var\(--toolrail-width\)/);
      expect(source).not.toMatch(/--space-1\) \* 2/);
    }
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
